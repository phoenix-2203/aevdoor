import {
  bytesToHex,
  decodeAbiParameters,
  hexToBytes,
  decodeFunctionData,
  defineChain,
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  getAddress,
  getContractAddress,
  isAddress,
  isHex,
  keccak256,
  toHex,
} from "viem";
import { aevdoorAbi, checkoutAbi, LANDER_CODE_HASH } from "./abi.js";

export { aevdoorAbi, checkoutAbi, LANDER_CODE_HASH };

// ------------------------------------------------------------------ network

/** QDay Aevum testnet and its stablecoin. */
export const AEVUM = Object.freeze({
  chainId: 44005,
  rpcUrl: "https://rpc-test.qday.info",
  explorer: "https://explorer-test.qday.info",
  token: getAddress("0x456569838f1d43009A91ebA4263147Afd7233483"),
  tokenSymbol: "tUSD8",
  tokenDecimals: 6,
  /** eth_getLogs fails over more than 1,000 blocks on Aevum. */
  maxLogRange: 1000n,
});

/** viem chain definition for Aevum testnet. */
export const aevum = defineChain({
  id: AEVUM.chainId,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [AEVUM.rpcUrl] } },
  blockExplorers: { default: { name: "Aevum Explorer", url: AEVUM.explorer } },
  testnet: true,
});

// ------------------------------------------------------------------ which contracts to point at

/**
 * Every target sees the Aevdoor contract as msg.sender. Only point a link at a contract that settles to
 * a party fixed in advance (a merchant, an invoice's payee) and gives the caller nothing it could use
 * later: no NFT or ticket minted to the caller, no escrow buyer role, no deposit credited to the caller.
 * Anything a target gives Aevdoor can be taken by whoever writes an intent to take it.
 */
export const REVIEW_RULE =
  "Only contracts that pay a party fixed in advance and give the caller no rights (no tickets, NFTs, escrow roles or credited deposits).";

// ------------------------------------------------------------------ intents

/** `amountOffset` value meaning "don't write the amount into the call". Matches Aevdoor.NO_AMOUNT. */
export const NO_AMOUNT = 0xffffffff;

const INTENT_TUPLE = {
  type: "tuple",
  components: [
    { name: "target", type: "address" },
    { name: "callData", type: "bytes" },
    { name: "amountOffset", type: "uint32" },
    { name: "refundTo", type: "address" },
    { name: "minAmount", type: "uint256" },
    { name: "maxAmount", type: "uint256" },
    { name: "keeperFee", type: "uint256" },
    { name: "expiry", type: "uint64" },
    { name: "ref", type: "bytes32" },
  ],
};

const ZERO32 = `0x${"0".repeat(64)}`;

/**
 * Returns a copy of an intent with checksummed addresses, bigint amounts and a 32-byte ref, or throws
 * if a field has the wrong shape. Doesn't apply the contract's rules: see validateIntent.
 */
export function normalizeIntent(intent) {
  if (!intent || typeof intent !== "object") throw new TypeError("intent must be an object");
  for (const k of ["target", "refundTo"]) {
    if (!isAddress(intent[k], { strict: false })) throw new TypeError(`intent.${k} is not an address`);
  }
  if (!isHex(intent.callData)) throw new TypeError("intent.callData must be 0x-prefixed hex");
  const ref = intent.ref ?? ZERO32;
  if (!isHex(ref) || ref.length !== 66) throw new TypeError("intent.ref must be 32 bytes of hex");
  const amountOffset = Number(intent.amountOffset);
  if (!Number.isInteger(amountOffset) || amountOffset < 0 || amountOffset > NO_AMOUNT) {
    throw new TypeError("intent.amountOffset must be a uint32");
  }
  const big = (k) => {
    const v = BigInt(intent[k]);
    if (v < 0n) throw new TypeError(`intent.${k} must not be negative`);
    return v;
  };
  const expiry = big("expiry");
  if (expiry >= 2n ** 64n) throw new TypeError("intent.expiry must fit in uint64");
  const minAmount = big("minAmount");
  // Left out, the most a landing delivers is the minimum: anything above it goes back.
  const maxAmount = intent.maxAmount === undefined || intent.maxAmount === null ? minAmount : big("maxAmount");
  if (maxAmount >= 2n ** 256n) throw new TypeError("intent.maxAmount must fit in uint256");
  return {
    target: getAddress(intent.target),
    callData: intent.callData.toLowerCase(),
    amountOffset,
    refundTo: getAddress(intent.refundTo),
    minAmount,
    maxAmount,
    keeperFee: big("keeperFee"),
    expiry,
    ref: ref.toLowerCase(),
  };
}

/** abi.encode(intent), exactly as the contract hashes it. */
export function encodeIntent(intent) {
  return encodeAbiParameters([INTENT_TUPLE], [normalizeIntent(intent)]);
}

/** Inverse of encodeIntent. */
export function decodeIntent(data) {
  const [i] = decodeAbiParameters([INTENT_TUPLE], data);
  return normalizeIntent(i);
}

/** keccak256(abi.encode(intent)): the CREATE2 salt. */
export function intentHash(intent) {
  return keccak256(encodeIntent(intent));
}

/**
 * The deposit address for an intent: CREATE2(factory, intentHash, landerCodeHash). Pass the
 * landerCodeHash read from the deployed factory (readLanderCodeHash) when you have a client.
 */
export function depositAddress({ factory, intent, landerCodeHash = LANDER_CODE_HASH }) {
  return getContractAddress({
    opcode: "CREATE2",
    from: getAddress(factory),
    salt: intentHash(intent),
    bytecodeHash: landerCodeHash,
  });
}

/**
 * The contract's own rules (Aevdoor._validate), so a bad intent is caught before anyone pays it.
 * @returns {string[]} problems; empty when the intent is valid
 */
export function validateIntent(intent, { factory, token = AEVUM.token, landerCodeHash = LANDER_CODE_HASH } = {}) {
  const i = normalizeIntent(intent);
  const problems = [];
  const same = (a, b) => a && b && getAddress(a) === getAddress(b);
  const zero = "0x0000000000000000000000000000000000000000";
  if (same(i.target, zero)) problems.push("target is the zero address");
  if (same(i.refundTo, zero)) problems.push("refundTo is the zero address");
  if (same(i.target, token)) problems.push("target can't be the token");
  if (factory && same(i.target, factory)) problems.push("target can't be the Aevdoor factory");
  if (factory && (same(i.refundTo, factory) || same(i.refundTo, token))) {
    problems.push("refundTo can't be the factory or the token");
  }
  if (factory) {
    const a = depositAddress({ factory, intent: i, landerCodeHash });
    if (same(i.target, a) || same(i.refundTo, a)) problems.push("target or refundTo is the deposit address itself");
  }
  const callBytes = (i.callData.length - 2) / 2;
  if (i.amountOffset !== NO_AMOUNT && i.amountOffset + 32 > callBytes) problems.push("amountOffset is past the end of callData");
  if (i.keeperFee >= i.minAmount) problems.push("keeperFee must be below minAmount");
  if (i.maxAmount < i.minAmount) problems.push("maxAmount must not be below minAmount");
  return problems;
}

/**
 * Byte offset of a top-level uint256 argument in a call's data: 4-byte selector + one 32-byte head
 * per argument before it (dynamic arguments also take one 32-byte head).
 */
export function amountOffsetForArg(argIndex) {
  if (!Number.isInteger(argIndex) || argIndex < 0) throw new TypeError("argIndex must be a non-negative integer");
  return 4 + 32 * argIndex;
}

/**
 * An intent that pays one order on a starter-kit Checkout for exactly `price`. It waits until
 * price + keeperFee has arrived; anything above that goes back to refundTo.
 */
export function checkoutIntent({ checkout, orderId, price, refundTo, keeperFee = 0n, expiry, ref }) {
  const p = BigInt(price);
  if (p <= 0n) throw new TypeError("price must be positive");
  return normalizeIntent({
    target: checkout,
    callData: encodeFunctionData({ abi: checkoutAbi, functionName: "pay", args: [orderId, p] }),
    amountOffset: NO_AMOUNT,
    refundTo,
    minAmount: p + BigInt(keeperFee),
    maxAmount: p + BigInt(keeperFee),
    keeperFee,
    expiry,
    ref: ref ?? orderId,
  });
}

/** An intent that calls any function, with what arrives (minus the fee) written into one uint256 argument. */
export function callIntent({ target, abi, functionName, args, amountArg, refundTo, minAmount, maxAmount, keeperFee = 0n, expiry, ref }) {
  const callData = encodeFunctionData({ abi, functionName, args });
  return normalizeIntent({
    target,
    callData,
    amountOffset: amountArg === undefined ? NO_AMOUNT : amountOffsetForArg(amountArg),
    refundTo,
    minAmount,
    maxAmount,
    keeperFee,
    expiry,
    ref,
  });
}

// ------------------------------------------------------------------ explaining and verifying

const fmt = (v, decimals = AEVUM.tokenDecimals) => `${formatUnits(BigInt(v), decimals)} ${AEVUM.tokenSymbol}`;
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** What the call does, if it's a call this SDK knows (the starter kit's Checkout.pay). */
export function describeCall(intent) {
  const i = normalizeIntent(intent);
  try {
    const { functionName, args } = decodeFunctionData({ abi: checkoutAbi, data: i.callData });
    if (functionName === "pay") {
      const [orderId, amount] = args;
      return { kind: "checkout.pay", orderId, amount, exact: i.amountOffset === NO_AMOUNT };
    }
  } catch {
    // not a Checkout call
  }
  return { kind: "call", selector: i.callData.slice(0, 10) };
}

/**
 * The intent in plain words, for the pay page and for agents. Everything it says comes from the
 * intent itself; `labels` can name known addresses.
 */
export function explain(intent, { labels = {} } = {}) {
  const i = normalizeIntent(intent);
  const name = (a) => labels[getAddress(a)] ?? short(a);
  const call = describeCall(i);
  const lines = [];
  if (call.kind === "checkout.pay" && call.exact) {
    lines.push(`Pays order ${short(call.orderId)} on the checkout ${name(i.target)} for exactly ${fmt(call.amount)}.`);
  } else if (call.kind === "checkout.pay") {
    lines.push(`Pays order ${short(call.orderId)} on the checkout ${name(i.target)} with everything that arrives, minus the keeper fee.`);
  } else if (i.amountOffset === NO_AMOUNT) {
    lines.push(`Calls ${name(i.target)} (function ${call.selector}) with a fixed amount.`);
  } else {
    lines.push(`Deposits everything that arrives, minus the keeper fee, into ${name(i.target)} (function ${call.selector}).`);
  }
  lines.push(`It waits until at least ${fmt(i.minAmount)} has arrived.`);
  if (i.amountOffset !== NO_AMOUNT && i.maxAmount < 2n ** 255n) {
    lines.push(`It delivers at most ${fmt(i.maxAmount - i.keeperFee)}; anything above that goes back.`);
  }
  lines.push(
    i.keeperFee === 0n
      ? "No delivery fee."
      : `Whoever delivers it is paid ${fmt(i.keeperFee)}, unless the refund address delivers it itself.`,
  );
  lines.push(`Anything the contract doesn't take goes back to ${name(i.refundTo)}, who can also cancel at any time.`);
  lines.push(`After ${new Date(Number(i.expiry) * 1000).toISOString().replace(".000Z", "Z")}, anything that arrives goes back to ${name(i.refundTo)}.`);
  return lines.join(" ");
}

/**
 * What an agent runs before paying: does this address really do what the invoice says? Recomputes
 * the address from the intent and checks the intent against what the payer expects.
 * @param {object} p
 * @param {string} p.factory      the Aevdoor contract the agent trusts
 * @param {object} p.intent       the intent the invoice came with
 * @param {string} p.address      the address the invoice says to pay
 * @param {object} [p.expect]     what the payer expects: target, allowedTargets (reviewed contracts
 *                                 only: see REVIEW_RULE), refundTo, orderId, maxAmount, maxKeeperFee
 * @param {string} [p.landerCodeHash] read from the deployed factory when possible
 */
export function verifyDepositAddress({ factory, intent, address, expect = {}, landerCodeHash = LANDER_CODE_HASH, now }) {
  const problems = [];
  let i;
  try {
    i = normalizeIntent(intent);
  } catch (e) {
    return { ok: false, problems: [`the intent is malformed: ${e.message}`] };
  }
  const computed = depositAddress({ factory, intent: i, landerCodeHash });
  if (!isAddress(address, { strict: false }) || getAddress(address) !== computed) {
    problems.push(`the address doesn't match the intent (the intent's address is ${computed})`);
  }
  problems.push(...validateIntent(i, { factory, landerCodeHash }));
  const call = describeCall(i);
  if (expect.target && getAddress(expect.target) !== i.target) problems.push(`it pays ${i.target}, not ${getAddress(expect.target)}`);
  if (expect.allowedTargets && !expect.allowedTargets.some((t) => getAddress(t) === i.target)) {
    problems.push(`it pays ${i.target}, which isn't on the list of reviewed contracts`);
  }
  if (expect.refundTo && getAddress(expect.refundTo) !== i.refundTo) {
    problems.push(`refunds go to ${i.refundTo}, not ${getAddress(expect.refundTo)}`);
  }
  if (expect.orderId && (call.kind !== "checkout.pay" || call.orderId.toLowerCase() !== expect.orderId.toLowerCase())) {
    problems.push("it doesn't pay the expected order");
  }
  if (expect.maxAmount !== undefined && i.minAmount > BigInt(expect.maxAmount)) {
    problems.push(`it needs ${fmt(i.minAmount)} before it delivers, more than the expected ${fmt(expect.maxAmount)}`);
  }
  if (expect.maxAmount !== undefined && i.amountOffset !== NO_AMOUNT && i.maxAmount > BigInt(expect.maxAmount)) {
    problems.push(`it could deliver up to ${fmt(i.maxAmount)}, more than the expected ${fmt(expect.maxAmount)}`);
  }
  if (expect.maxKeeperFee !== undefined && i.keeperFee > BigInt(expect.maxKeeperFee)) {
    problems.push(`the delivery fee ${fmt(i.keeperFee)} is above ${fmt(expect.maxKeeperFee)}`);
  }
  const t = BigInt(now ?? Math.floor(Date.now() / 1000));
  if (i.expiry <= t) problems.push("the intent has expired: a payment now would only be refunded");
  return { ok: problems.length === 0, address: computed, problems, explanation: explain(i) };
}

// ------------------------------------------------------------------ links

// Browser- and Node-safe (btoa/atob exist in both); no Buffer.
const b64url = {
  encode: (hex) => {
    const bytes = hexToBytes(hex);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  decode: (s) => {
    if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new TypeError("not a base64url string");
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    const bytes = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
    return bytesToHex(bytes);
  },
};

/** A compact, URL-safe string carrying the whole intent (for pay links and QR codes). */
export function intentToParam(intent) {
  return b64url.encode(encodeIntent(intent));
}

export function intentFromParam(param) {
  return decodeIntent(b64url.decode(param));
}

// ------------------------------------------------------------------ chain helpers (viem clients)

export async function readLanderCodeHash(publicClient, factory) {
  return publicClient.readContract({ address: getAddress(factory), abi: aevdoorAbi, functionName: "LANDER_CODE_HASH" });
}

/** { waiting, expired, ready } as the contract reports it. */
export async function readStatus(publicClient, factory, intent) {
  const [waiting, expired, ready] = await publicClient.readContract({
    address: getAddress(factory),
    abi: aevdoorAbi,
    functionName: "status",
    args: [normalizeIntent(intent)],
  });
  return { waiting, expired, ready };
}

// Aevum's own tooling sends legacy (type 0) transactions.
const write = (walletClient, factory, functionName, intent, opts = {}) =>
  walletClient.writeContract({
    address: getAddress(factory),
    abi: aevdoorAbi,
    functionName,
    args: [normalizeIntent(intent)],
    chain: walletClient.chain ?? aevum,
    type: "legacy",
    ...opts,
  });

export const land = (walletClient, factory, intent, opts) => write(walletClient, factory, "land", intent, opts);
export const cancel = (walletClient, factory, intent, opts) => write(walletClient, factory, "cancel", intent, opts);
export const announce = (walletClient, factory, intent, opts) => write(walletClient, factory, "announce", intent, opts);

/** eth_getLogs in spans the RPC accepts (Aevum: at most 1,000 blocks). */
export async function getLogsChunked(publicClient, { address, event, args, fromBlock, toBlock, step = 950n }) {
  // cacheTime 0: viem otherwise reuses a block number up to ~4 s old, which hides the newest logs.
  const end = toBlock ?? (await publicClient.getBlockNumber({ cacheTime: 0 }));
  const logs = [];
  for (let from = BigInt(fromBlock); from <= end; from += BigInt(step)) {
    const to = from + BigInt(step) - 1n > end ? end : from + BigInt(step) - 1n;
    logs.push(...(await publicClient.getLogs({ address, event, args, fromBlock: from, toBlock: to })));
  }
  return logs;
}

// ------------------------------------------------------------------ gasless payment (EIP-3009)

/**
 * Typed data for tUSD8's transferWithAuthorization to a deposit address. The payer signs it (no gas);
 * anyone submits it. The nonce is tied to the intent, so one signature can only fund that intent once.
 */
export function gaslessTransferTypedData({ from, intent, factory, value, validAfter = 0n, validBefore, salt = 0n, landerCodeHash = LANDER_CODE_HASH }) {
  const to = depositAddress({ factory, intent, landerCodeHash });
  const nonce = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [intentHash(intent), BigInt(salt)]));
  return {
    domain: { name: "tUSD8", version: "2", chainId: AEVUM.chainId, verifyingContract: AEVUM.token },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { from: getAddress(from), to, value: BigInt(value), validAfter: BigInt(validAfter), validBefore: BigInt(validBefore), nonce },
  };
}

export const tokenTransferWithAuthorizationAbi = [
  {
    type: "function",
    name: "transferWithAuthorization",
    stateMutability: "nonpayable",
    inputs: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
      { name: "v", type: "uint8" },
      { name: "r", type: "bytes32" },
      { name: "s", type: "bytes32" },
    ],
    outputs: [],
  },
];

export { toHex };
