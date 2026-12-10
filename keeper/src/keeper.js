import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { getAbiItem, getAddress, decodeEventLog } from "viem";
import {
  AEVUM,
  aevdoorAbi,
  tokenTransferWithAuthorizationAbi,
  depositAddress,
  getLogsChunked,
  intentHash,
  normalizeIntent,
  readLanderCodeHash,
  validateIntent,
} from "aevdoor";

const ANNOUNCED = getAbiItem({ abi: aevdoorAbi, name: "Announced" });
const LANDED = getAbiItem({ abi: aevdoorAbi, name: "Landed" });
const BOUNCED = getAbiItem({ abi: aevdoorAbi, name: "Bounced" });
const BOUNCE_REASONS = ["expired", "call failed", "cancelled"];

const jsonSafe = (v) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));

/**
 * The delivery bot. Holds no one's money: it only calls Aevdoor.land, which pays it the intent's
 * keeper fee out of the deposit. Every decision to send is checked by simulating the call first.
 */
export class Keeper {
  /**
   * @param {object} o
   * @param {import("viem").PublicClient} o.publicClient
   * @param {import("viem").WalletClient} [o.walletClient]  without one, the keeper only watches
   * @param {string} o.factory          the Aevdoor contract
   * @param {bigint} o.fromBlock        where to start reading logs (the deploy block)
   * @param {string} [o.statePath]      JSON file to persist intents and outcomes across restarts
   * @param {boolean} [o.landZeroFee]   also land intents that pay no keeper fee (default true: it's a public service)
   * @param {(msg: string) => void} [o.log]
   */
  constructor({ publicClient, walletClient, factory, fromBlock, statePath, landZeroFee = true, log = console.log }) {
    this.pc = publicClient;
    this.wc = walletClient;
    this.factory = getAddress(factory);
    this.fromBlock = BigInt(fromBlock);
    this.statePath = statePath;
    this.landZeroFee = landZeroFee;
    this.log = log;
    /** @type {Map<string, {intent: object, hash: string, address: string, source: string, outcomes: object[]}>} */
    this.intents = new Map(); // keyed by deposit address
    this.nextBlock = this.fromBlock;
    this.landing = new Set();
    this.landerCodeHash = undefined;
  }

  async init() {
    this.landerCodeHash = await readLanderCodeHash(this.pc, this.factory);
    if (this.statePath && existsSync(this.statePath)) {
      const s = JSON.parse(readFileSync(this.statePath, "utf8"));
      if (getAddress(s.factory) === this.factory) {
        this.nextBlock = BigInt(s.nextBlock);
        for (const e of s.intents) this.intents.set(e.address, { ...e, intent: normalizeIntent(e.intent) });
        this.log(`restored ${this.intents.size} intents, resuming at block ${this.nextBlock}`);
      }
    }
    return this;
  }

  save() {
    if (!this.statePath) return;
    const tmp = `${this.statePath}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify(jsonSafe({ factory: this.factory, nextBlock: this.nextBlock, intents: [...this.intents.values()] }), null, 2),
    );
    renameSync(tmp, this.statePath); // atomic: a crash never leaves half a file
  }

  /**
   * Adds an intent (from the web app or an agent). Rejects anything the contract would reject.
   * @returns the deposit address
   */
  register(rawIntent, source = "api") {
    const intent = normalizeIntent(rawIntent);
    const problems = validateIntent(intent, { factory: this.factory, landerCodeHash: this.landerCodeHash });
    if (problems.length) throw new Error(`invalid intent: ${problems.join("; ")}`);
    const address = depositAddress({ factory: this.factory, intent, landerCodeHash: this.landerCodeHash });
    if (!this.intents.has(address)) {
      this.intents.set(address, { intent, hash: intentHash(intent), address, source, outcomes: [] });
      this.log(`watching ${address} (${source})`);
      this.save();
    }
    return address;
  }

  get(address) {
    return this.intents.get(getAddress(address));
  }

  /** Reads new Announced, Landed and Bounced logs since the last scan. */
  async scanLogs() {
    // cacheTime 0: viem otherwise reuses a block number up to ~4 s old and the newest logs wait a tick.
    const head = await this.pc.getBlockNumber({ cacheTime: 0 });
    if (this.nextBlock > head) return;
    const range = { address: this.factory, fromBlock: this.nextBlock, toBlock: head };
    const announced = await getLogsChunked(this.pc, { ...range, event: ANNOUNCED });
    for (const l of announced) {
      try {
        this.register(l.args.intent, `announced in block ${l.blockNumber}`);
      } catch (e) {
        this.log(`skipped an announced intent: ${e.message}`);
      }
    }
    for (const event of [LANDED, BOUNCED]) {
      for (const l of await getLogsChunked(this.pc, { ...range, event })) this.recordOutcome(l);
    }
    this.nextBlock = head + 1n;
    this.save();
  }

  recordOutcome(l) {
    const { eventName, args } = decodeEventLog({ abi: aevdoorAbi, data: l.data, topics: l.topics });
    const entry = this.intents.get(getAddress(args.depositAddress));
    if (!entry || entry.outcomes.some((o) => o.tx === l.transactionHash && o.logIndex === l.logIndex)) return;
    const outcome =
      eventName === "Landed"
        ? { kind: "landed", arrived: args.arrived, delivered: args.delivered, refunded: args.refunded, keeperFee: args.keeperFee }
        : { kind: "bounced", reason: BOUNCE_REASONS[args.reason] ?? String(args.reason), arrived: args.arrived, refunded: args.refunded, keeperFee: args.keeperFee };
    entry.outcomes.push({ ...outcome, tx: l.transactionHash, logIndex: l.logIndex, block: l.blockNumber });
    this.log(`${entry.address}: ${outcome.kind}${outcome.reason ? ` (${outcome.reason})` : ""} in ${l.transactionHash}`);
  }

  /** Checks every watched address and lands the ones that are ready. */
  async landReady() {
    if (!this.wc) return [];
    const sent = [];
    for (const entry of this.intents.values()) {
      if (this.landing.has(entry.address)) continue;
      const [waiting, expired, ready] = await this.pc.readContract({
        address: this.factory,
        abi: aevdoorAbi,
        functionName: "status",
        args: [entry.intent],
      });
      if (!ready || waiting === 0n) continue;
      if (!this.landZeroFee && entry.intent.keeperFee === 0n) continue;
      this.landing.add(entry.address);
      try {
        // Simulate first: never broadcast a landing that would revert (e.g. below minimum after a
        // race, or an under-gassed target). The simulation also gives the gas to send with.
        const { request } = await this.pc.simulateContract({
          account: this.wc.account,
          address: this.factory,
          abi: aevdoorAbi,
          functionName: "land",
          args: [entry.intent],
        });
        const gas = await this.pc.estimateContractGas({ ...request, account: this.wc.account });
        const hash = await this.wc.writeContract({ ...request, gas: (gas * 13n) / 10n, type: "legacy" });
        const receipt = await this.pc.waitForTransactionReceipt({ hash });
        for (const l of receipt.logs) {
          if (getAddress(l.address) === this.factory) {
            try {
              this.recordOutcome(l);
            } catch {
              // not an outcome event
            }
          }
        }
        this.log(`${entry.address}: landed ${waiting} (expired: ${expired}) in ${hash}, status ${receipt.status}`);
        sent.push({ address: entry.address, hash, status: receipt.status });
        this.save();
      } catch (e) {
        this.log(`${entry.address}: not landed: ${e.shortMessage ?? e.message}`);
      } finally {
        this.landing.delete(entry.address);
      }
    }
    return sent;
  }

  async tick() {
    await this.scanLogs();
    return this.landReady();
  }

  /** Runs forever, one tick every `intervalMs`. Returns a stop function. */
  start(intervalMs = 4000) {
    let stopped = false;
    let timer;
    const loop = async () => {
      if (stopped) return;
      try {
        await this.tick();
      } catch (e) {
        this.log(`tick failed: ${e.shortMessage ?? e.message}`);
      }
      if (!stopped) timer = setTimeout(loop, intervalMs);
    };
    loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  /**
   * Gasless payment: submits a payer's signed tUSD8 transferWithAuthorization (EIP-3009) to a deposit
   * address, so the payer needs no tQDAY. The keeper pays the gas, so it only relays transfers to an
   * address it is watching, for at most 10x that intent's minimum, valid for at most a day. The token
   * checks the signature; the call is simulated before it is sent.
   */
  async relay({ from, to, value, validAfter, validBefore, nonce, signature }) {
    if (!this.wc) throw new Error("this keeper has no key, so it can't relay");
    const entry = this.get(to);
    if (!entry) throw new Error("not a deposit address this keeper watches; register the intent first");
    const v = BigInt(value);
    if (v <= 0n || v > entry.intent.minAmount * 10n) throw new Error("amount out of range for this intent");
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (BigInt(validBefore) > now + 86_400n) throw new Error("authorization must expire within a day");
    if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new Error("signature must be 65 bytes of hex");
    const r = `0x${signature.slice(2, 66)}`;
    const s = `0x${signature.slice(66, 130)}`;
    let yParity = parseInt(signature.slice(130, 132), 16);
    if (yParity < 27) yParity += 27;
    const { request } = await this.pc.simulateContract({
      account: this.wc.account,
      address: AEVUM.token,
      abi: tokenTransferWithAuthorizationAbi,
      functionName: "transferWithAuthorization",
      args: [getAddress(from), entry.address, v, BigInt(validAfter), BigInt(validBefore), nonce, yParity, r, s],
    });
    const hash = await this.wc.writeContract({ ...request, type: "legacy" });
    const receipt = await this.pc.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`relay reverted in ${hash}`);
    this.log(`${entry.address}: relayed a gasless payment of ${v} from ${from} in ${hash}`);
    return hash;
  }

  /** What the web app and agents read about one address. */
  view(address) {
    const e = this.get(address);
    return e ? jsonSafe({ address: e.address, hash: e.hash, source: e.source, intent: e.intent, outcomes: e.outcomes }) : undefined;
  }
}
