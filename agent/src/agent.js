import { formatUnits, getAbiItem, getAddress, isAddress, parseUnits } from "viem";
import {
  AEVUM,
  aevdoorAbi,
  depositAddress,
  describeCall,
  getLogsChunked,
  intentFromParam,
  intentHash,
  readLanderCodeHash,
  readStatus,
  verifyDepositAddress,
} from "aevdoor";

const erc20Abi = [
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
];
const LANDED = getAbiItem({ abi: aevdoorAbi, name: "Landed" });
const BOUNCED = getAbiItem({ abi: aevdoorAbi, name: "Bounced" });
const fmt = (v) => `${formatUnits(BigInt(v), AEVUM.tokenDecimals)} tUSD8`;

const INTENT_INPUT = aevdoorAbi.find((x) => x.type === "function" && x.name === "announce").inputs[0];
const allowanceAbi = [
  { type: "function", name: "pay", stateMutability: "nonpayable", inputs: [INTENT_INPUT, { name: "amount", type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "agent", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "allowedTarget", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "remaining", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }, { type: "uint256" }] },
];

/**
 * Reads the intent out of a payment link (a full pay-page URL or the bare `i` value). The link's own
 * `door` parameter is deliberately ignored: the agent only trusts the Aevdoor its operator configured,
 * so a link can't point it at a lookalike contract.
 */
export function parseLink(link) {
  const s = String(link).trim();
  let param = s;
  if (/^https?:\/\//i.test(s)) {
    const u = new URL(s);
    param = u.searchParams.get("i");
    if (!param) throw new Error("that URL has no payment details (no i= parameter)");
  }
  return { intent: intentFromParam(param), note: /^https?:/i.test(s) ? new URL(s).searchParams.get("l") : null };
}

/**
 * The agent's tools, as plain functions. Every payment is checked first; the wallet only ever calls
 * tUSD8 `transfer`, so it needs no ABI or approval for the contract being paid.
 *
 * limits: { maxPerPayment, dailyCap } in token units, allowedTargets: optional address list.
 * allowance: optional AevdoorAllowance address. With it, the money sits in that contract, not in the
 * agent's wallet, and the chain enforces the limits: allowed contracts, refunds to the owner, a
 * per-payment cap, a daily cap, an expiry and revocation. The checks here run first, to explain a
 * refusal before anything is sent.
 */
export function createAgent({ publicClient, walletClient, factory, allowance, limits = {}, now = () => Math.floor(Date.now() / 1000) }) {
  const allow = allowance ? getAddress(allowance) : null;
  const door = getAddress(factory);
  const maxPerPayment = limits.maxPerPayment ?? parseUnits("5", 6);
  const dailyCap = limits.dailyCap ?? parseUnits("20", 6);
  const allowed = limits.allowedTargets?.length ? new Set(limits.allowedTargets.map(getAddress)) : null;
  const spent = new Map(); // day -> amount
  let landerCodeHash;
  const codeHash = async () => (landerCodeHash ??= await readLanderCodeHash(publicClient, door));

  async function check({ link, address, expectedAmount, expectedTarget }) {
    const { intent, note } = parseLink(link);
    const lch = await codeHash();
    const call = describeCall(intent);
    const expect = {};
    if (expectedTarget) expect.target = expectedTarget;
    if (expectedAmount !== undefined) expect.maxAmount = parseUnits(String(expectedAmount), 6);
    const expectedAddress = depositAddress({ factory: door, intent, landerCodeHash: lch });
    // With no address claimed, compare against the link's own address: then only the other checks can fail.
    const fromIntent = verifyDepositAddress({ factory: door, intent, address: address ?? expectedAddress, expect, landerCodeHash: lch, now: now() });
    const problems = [...fromIntent.problems];
    if (allowed && !allowed.has(intent.target)) problems.push(`the operator hasn't allowed payments to ${intent.target}`);
    if (intent.minAmount > maxPerPayment) problems.push(`it needs ${fmt(intent.minAmount)}, above the per-payment limit of ${fmt(maxPerPayment)}`);
    let onchain = null;
    if (allow) {
      const [owner, agentAddr, targetOk, [thisPayment, today], held] = await Promise.all([
        publicClient.readContract({ address: allow, abi: allowanceAbi, functionName: "owner" }),
        publicClient.readContract({ address: allow, abi: allowanceAbi, functionName: "agent" }),
        publicClient.readContract({ address: allow, abi: allowanceAbi, functionName: "allowedTarget", args: [intent.target] }),
        publicClient.readContract({ address: allow, abi: allowanceAbi, functionName: "remaining" }),
        publicClient.readContract({ address: AEVUM.token, abi: erc20Abi, functionName: "balanceOf", args: [allow] }),
      ]);
      onchain = { owner, thisPayment, today, held };
      if (walletClient && getAddress(agentAddr) !== getAddress(walletClient.account.address)) problems.push("the on-chain allowance has revoked this agent (or names another one)");
      if (!targetOk) problems.push(`the on-chain allowance doesn't allow payments to ${intent.target}`);
      if (getAddress(intent.refundTo) !== getAddress(owner)) problems.push(`refunds would go to ${intent.refundTo}, but the allowance only pays links that refund its owner ${owner}`);
      if (intent.minAmount > thisPayment) problems.push(`it needs ${fmt(intent.minAmount)}, but the allowance permits at most ${fmt(thisPayment)} right now`);
      if (held < intent.minAmount) problems.push(`the allowance holds ${fmt(held)}, less than ${fmt(intent.minAmount)}`);
    }
    return {
      onchain,
      ok: problems.length === 0,
      problems,
      depositAddress: fromIntent.address,
      amountDue: intent.minAmount,
      explanation: fromIntent.explanation,
      note,
      call,
      intent,
    };
  }

  return {
    factory: door,

    /** What a link does and whether it's safe to pay, without paying. */
    async explain({ link, address, expectedAmount, expectedTarget }) {
      const c = await check({ link, address, expectedAmount, expectedTarget });
      return {
        ok: c.ok,
        verdict: c.ok ? `Safe to pay: send ${fmt(c.amountDue)} to ${c.depositAddress}.` : `Don't pay: ${c.problems.join("; ")}.`,
        ...(c.onchain ? { onChainLimits: `allowance ${allow}: up to ${fmt(c.onchain.thisPayment)} for this payment, ${fmt(c.onchain.today)} left today, holds ${fmt(c.onchain.held)}; refunds go to ${c.onchain.owner}` } : {}),
        explanation: c.explanation,
        depositAddress: c.depositAddress,
        amountDue: fmt(c.amountDue),
        senderNote: c.note ? `${c.note} (written by the sender, not verified)` : null,
        problems: c.problems,
      };
    },

    /** Checks, then pays: from the on-chain allowance when there is one, else with one plain transfer. */
    async pay({ link, address, expectedAmount, expectedTarget }) {
      if (!walletClient) return { paid: false, reason: "this agent has no wallet configured (watch-only)" };
      const c = await check({ link, address, expectedAmount, expectedTarget });
      if (!c.ok) return { paid: false, reason: `refused before paying: ${c.problems.join("; ")}` };
      const day = Math.floor(now() / 86_400);
      const today = spent.get(day) ?? 0n;
      if (today + c.amountDue > dailyCap) {
        return { paid: false, reason: `refused: ${fmt(c.amountDue)} would go past today's limit of ${fmt(dailyCap)} (spent ${fmt(today)})` };
      }
      if (!allow) {
        const balance = await publicClient.readContract({ address: AEVUM.token, abi: erc20Abi, functionName: "balanceOf", args: [walletClient.account.address] });
        if (balance < c.amountDue) return { paid: false, reason: `the agent's wallet holds ${fmt(balance)}, less than ${fmt(c.amountDue)}` };
      }
      spent.set(day, today + c.amountDue); // reserve before sending, so two calls can't both pass the cap
      try {
        const hash = allow
          ? await walletClient.writeContract({
              address: allow,
              abi: allowanceAbi,
              functionName: "pay",
              args: [c.intent, c.amountDue],
              type: "legacy",
              chain: walletClient.chain,
            })
          : await walletClient.writeContract({
              address: AEVUM.token,
              abi: erc20Abi,
              functionName: "transfer",
              args: [c.depositAddress, c.amountDue],
              type: "legacy",
              chain: walletClient.chain,
            });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new Error(`payment reverted in ${hash}`);
        return {
          paid: true,
          transferTx: `${AEVUM.explorer}/tx/${hash}`,
          paidFrom: allow ? `the on-chain allowance ${allow} (limits enforced by the contract)` : "the agent's wallet",
          depositAddress: c.depositAddress,
          amount: fmt(c.amountDue),
          next: "Delivery follows within seconds; ask for payment_status to see the receipt.",
        };
      } catch (e) {
        spent.set(day, today); // nothing was sent
        return { paid: false, reason: e.shortMessage ?? e.message };
      }
    },

    /** Where the money is: waiting at the address, delivered, or returned. */
    async status({ link, fromBlock }) {
      const { intent } = parseLink(link);
      const lch = await codeHash();
      const address = depositAddress({ factory: door, intent, landerCodeHash: lch });
      const s = await readStatus(publicClient, door, intent);
      const h = intentHash(intent);
      const head = await publicClient.getBlockNumber({ cacheTime: 0 });
      const start = fromBlock !== undefined ? BigInt(fromBlock) : head > 5000n ? head - 5000n : 0n;
      const outcomes = [];
      for (const event of [LANDED, BOUNCED]) {
        for (const l of await getLogsChunked(publicClient, { address: door, event, args: { intentHash: h }, fromBlock: start, toBlock: head })) {
          outcomes.push({
            outcome: event.name === "Landed" ? "delivered" : "returned",
            arrived: fmt(l.args.arrived),
            ...(event.name === "Landed" ? { delivered: fmt(l.args.delivered) } : { reason: ["expired", "contract refused it", "cancelled"][l.args.reason] }),
            refunded: fmt(l.args.refunded),
            tx: `${AEVUM.explorer}/tx/${l.transactionHash}`,
            block: Number(l.blockNumber),
          });
        }
      }
      outcomes.sort((a, b) => a.block - b.block);
      return { depositAddress: address, waitingAtAddress: fmt(s.waiting), readyToDeliver: s.ready, expired: s.expired, outcomes };
    },
  };
}

export { isAddress };
