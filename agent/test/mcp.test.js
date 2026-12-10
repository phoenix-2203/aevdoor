// The agent through a real MCP client, on an anvil fork of Aevum testnet with the real tUSD8, with the
// keeper delivering. Needs anvil and forge on PATH. Run: AEVUM_FORK=1 npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPublicClient, createTestClient, createWalletClient, http, keccak256, toHex, getAddress, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, AEVUM, checkoutIntent, intentToParam, depositAddress, checkoutAbi } from "aevdoor";
import { createAgent } from "../src/agent.js";
import { createMcpServer } from "../src/server.js";
import { Keeper } from "../../keeper/src/keeper.js";

const RUN = process.env.AEVUM_FORK === "1";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8800 + Math.floor(Math.random() * 50);
const RPC = `http://127.0.0.1:${PORT}`;
const DEV0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const KEEPER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const AGENT = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");
const MERCHANT = "0x000000000000000000000000000000000000bEEF";
const ATTACKER = "0x000000000000000000000000000000000000baDd";
const REFUND = "0x00000000000000000000000000000000000feE0D";
const HOLDER = "0x4551B2a3dE4F43e6613E23edf798Ab4FB0211564";
const erc20 = [
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
];

let anvil, chain, pc, factory, checkout, keeper, client, watchOnly, fromBlock, allowance, allowClient, tc;
const deploy = (contract, args) =>
  getAddress(execFileSync("forge", ["create", contract, "--rpc-url", RPC, "--private-key", DEV0, "--broadcast", "--legacy", "--constructor-args", ...args], { cwd: ROOT, encoding: "utf8" }).match(/Deployed to: (0x[0-9a-fA-F]{40})/)[1]);
const balance = (who) => pc.readContract({ address: AEVUM.token, abi: erc20, functionName: "balanceOf", args: [who] });
const call = async (c, name, args) => JSON.parse((await c.callTool({ name, arguments: args })).content[0].text);
const link = (intent, extra = "") => `https://phoenix-2203.github.io/aevdoor/pay.html?i=${intentToParam(intent)}${extra}`;
const order = async (name, price) =>
  checkoutIntent({ checkout, orderId: keccak256(toHex(name)), price, refundTo: REFUND, keeperFee: 10_000n, expiry: (await pc.getBlock()).timestamp + 86_400n });

async function mcpClientFor(agent) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(agent).connect(a);
  const c = new Client({ name: "test", version: "1.0.0" });
  await c.connect(b);
  return c;
}

before(async () => {
  if (!RUN) return;
  anvil = spawn("anvil", ["--fork-url", AEVUM.rpcUrl, "--hardfork", "shanghai", "--port", String(PORT), "--silent"], { stdio: "ignore" });
  chain = { ...aevum, rpcUrls: { default: { http: [RPC] } } };
  pc = createPublicClient({ chain, transport: http(RPC) });
  for (let k = 0; k < 120; k++) {
    try {
      await pc.getChainId();
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  factory = deploy("src/Aevdoor.sol:Aevdoor", [AEVUM.token]);
  checkout = deploy("test/external/Checkout.sol:Checkout", [AEVUM.token, MERCHANT]);
  fromBlock = await pc.getBlockNumber();
  tc = createTestClient({ mode: "anvil", chain, transport: http(RPC) });
  await tc.impersonateAccount({ address: HOLDER });
  await tc.setBalance({ address: HOLDER, value: 10n ** 20n });
  const holder = createWalletClient({ account: HOLDER, chain, transport: http(RPC) });
  await pc.waitForTransactionReceipt({ hash: await holder.writeContract({ address: AEVUM.token, abi: erc20, functionName: "transfer", args: [AGENT.address, 30_000_000n], type: "legacy" }) });
  await tc.setBalance({ address: AGENT.address, value: 10n ** 18n });

  keeper = await new Keeper({ publicClient: pc, walletClient: createWalletClient({ account: KEEPER, chain, transport: http(RPC) }), factory, fromBlock, log: () => {} }).init();
  const agent = createAgent({
    publicClient: pc,
    walletClient: createWalletClient({ account: AGENT, chain, transport: http(RPC) }),
    factory,
    limits: { maxPerPayment: parseUnits("5", 6), dailyCap: parseUnits("8", 6), allowedTargets: [checkout] },
  });
  client = await mcpClientFor(agent);
  watchOnly = await mcpClientFor(createAgent({ publicClient: pc, factory }));

  // The on-chain allowance: owned by REFUND (so links refunding REFUND are payable), 2 per payment, 3 a day.
  const expiry = String((await pc.getBlock()).timestamp + 7n * 86_400n);
  allowance = deploy("src/AevdoorAllowance.sol:AevdoorAllowance", [factory, REFUND, AGENT.address, "2000000", "3000000", expiry, `[${checkout}]`]);
  await pc.waitForTransactionReceipt({ hash: await holder.writeContract({ address: AEVUM.token, abi: erc20, functionName: "transfer", args: [allowance, 5_000_000n], type: "legacy" }) });
  allowClient = await mcpClientFor(
    createAgent({ publicClient: pc, walletClient: createWalletClient({ account: AGENT, chain, transport: http(RPC) }), factory, allowance, limits: { maxPerPayment: parseUnits("5", 6), dailyCap: parseUnits("20", 6) } }),
  );
});

after(() => anvil?.kill());

test("lists the three tools", { skip: !RUN }, async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["explain_payment", "pay", "payment_status"]);
});

test("explains an honest link in plain words", { skip: !RUN }, async () => {
  const intent = await order("agent-honest", 2_000_000n);
  const r = await call(client, "explain_payment", { link: link(intent, "&l=Logo%20design"), expected_amount: "2.01" });
  assert.equal(r.ok, true, r.problems.join("; "));
  assert.equal(r.depositAddress, depositAddress({ factory, intent }));
  assert.match(r.explanation, /exactly 2 tUSD8/);
  assert.match(r.senderNote, /not verified/);
});

test("a forged invoice (address swapped in the message) is refused and nothing moves", { skip: !RUN }, async () => {
  const intent = await order("agent-forged", 2_000_000n);
  const before = await balance(AGENT.address);
  const r = await call(client, "pay", { link: link(intent), address: ATTACKER });
  assert.equal(r.paid, false);
  assert.match(r.reason, /doesn't match the intent/);
  assert.equal(await balance(ATTACKER), 0n);
  assert.equal(await balance(AGENT.address), before);
});

test("a link pointing at a lookalike Aevdoor is checked against the operator's Aevdoor only", { skip: !RUN }, async () => {
  const intent = await order("agent-door-override", 1_000_000n);
  const r = await call(client, "explain_payment", { link: link(intent, `&door=${ATTACKER}`) });
  assert.equal(r.depositAddress, depositAddress({ factory, intent }), "door= in the link is ignored");
});

test("refuses more than it expects, more than the per-payment limit, and contracts not on the list", { skip: !RUN }, async () => {
  const intent = await order("agent-limits", 2_000_000n);
  assert.match((await call(client, "pay", { link: link(intent), expected_amount: "1" })).reason, /more than the expected/);
  const big = await order("agent-big", 6_000_000n);
  assert.match((await call(client, "pay", { link: link(big) })).reason, /per-payment limit/);
  const other = checkoutIntent({ checkout: MERCHANT, orderId: keccak256(toHex("x")), price: 1n, refundTo: REFUND, expiry: (await pc.getBlock()).timestamp + 1000n });
  assert.match((await call(client, "pay", { link: link(other) })).reason, /hasn't allowed/);
});

test("pays with a plain transfer, the keeper delivers it, and status shows the receipt", { skip: !RUN }, async () => {
  const intent = await order("agent-pays", 3_000_000n);
  keeper.register(intent, "test");
  const r = await call(client, "pay", { link: link(intent), expected_amount: "3.01", expected_contract: checkout });
  assert.equal(r.paid, true, r.reason);
  assert.equal(r.amount, "3.01 tUSD8");
  assert.equal((await keeper.tick()).length, 1);
  assert.equal(await pc.readContract({ address: checkout, abi: checkoutAbi, functionName: "isPaid", args: [keccak256(toHex("agent-pays"))] }), true);
  const s = await call(client, "payment_status", { link: link(intent), from_block: Number(fromBlock) });
  assert.equal(s.outcomes.length, 1);
  assert.equal(s.outcomes[0].outcome, "delivered");
  assert.equal(s.outcomes[0].delivered, "3 tUSD8");
  assert.equal(s.waitingAtAddress, "0 tUSD8");
});

test("the daily cap holds across payments", { skip: !RUN }, async () => {
  // 3.01 spent above; cap 8: a 4.01 payment fits, the next 1.01 doesn't.
  const a = await order("agent-cap-1", 4_000_000n);
  assert.equal((await call(client, "pay", { link: link(a) })).paid, true);
  const b = await order("agent-cap-2", 1_000_000n);
  const r = await call(client, "pay", { link: link(b) });
  assert.equal(r.paid, false);
  assert.match(r.reason, /today's limit/);
});

test("watch-only: explains and reports, never pays", { skip: !RUN }, async () => {
  const intent = await order("agent-watch", 1_000_000n);
  assert.equal((await call(watchOnly, "explain_payment", { link: link(intent) })).ok, true);
  assert.match((await call(watchOnly, "pay", { link: link(intent) })).reason, /watch-only/);
});

// ------------------------------------------------------------------ the on-chain allowance

test("allowance: pays from the contract, not the agent's wallet, and the keeper delivers", { skip: !RUN }, async () => {
  const intent = await order("allow-1", 1_000_000n);
  keeper.register(intent, "test");
  const before = await balance(AGENT.address);
  const r = await call(allowClient, "pay", { link: link(intent) });
  assert.equal(r.paid, true, r.reason);
  assert.match(r.paidFrom, /on-chain allowance/);
  assert.equal(await balance(AGENT.address), before, "the agent's own tUSD8 is untouched");
  assert.equal(await balance(allowance), 5_000_000n - 1_010_000n);
  assert.equal((await keeper.tick()).length, 1);
  assert.equal(await pc.readContract({ address: checkout, abi: checkoutAbi, functionName: "isPaid", args: [keccak256(toHex("allow-1"))] }), true);
});

test("allowance: refuses before sending when the chain's cap would refuse", { skip: !RUN }, async () => {
  const intent = await order("allow-big", 2_500_000n);
  const e = await call(allowClient, "explain_payment", { link: link(intent) });
  assert.equal(e.ok, false);
  assert.match(e.problems.join(" "), /permits at most/);
  const r = await call(allowClient, "pay", { link: link(intent) });
  assert.equal(r.paid, false);
  assert.equal(await balance(allowance), 5_000_000n - 1_010_000n, "nothing moved");
});

test("allowance: refuses a link whose refunds would go to someone else", { skip: !RUN }, async () => {
  const intent = checkoutIntent({ checkout, orderId: keccak256(toHex("allow-elsewhere")), price: 500_000n, refundTo: ATTACKER, keeperFee: 10_000n, expiry: (await pc.getBlock()).timestamp + 86_400n });
  const r = await call(allowClient, "pay", { link: link(intent) });
  assert.equal(r.paid, false);
  assert.match(r.reason, /only pays links that refund its owner/);
});

test("allowance: after the owner revokes, the agent can't pay", { skip: !RUN }, async () => {
  await tc.impersonateAccount({ address: REFUND });
  await tc.setBalance({ address: REFUND, value: 10n ** 18n });
  const owner = createWalletClient({ account: REFUND, chain, transport: http(RPC) });
  const revokeAbi = [{ type: "function", name: "revoke", stateMutability: "nonpayable", inputs: [], outputs: [] }];
  await pc.waitForTransactionReceipt({ hash: await owner.writeContract({ address: allowance, abi: revokeAbi, functionName: "revoke", type: "legacy" }) });
  const intent = await order("allow-after-revoke", 500_000n);
  const r = await call(allowClient, "pay", { link: link(intent) });
  assert.equal(r.paid, false);
  assert.match(r.reason, /revoked/);
});

// A link damaged in copying (an AI dropping a character from a long run of "A"s is the usual way).
const damage = (l) => l.replace(/A{12}/, "A".repeat(11));
// The keeper's GET /intents/:address, served from the in-process keeper.
const keeperFetch = (substitute) => async (url) => {
  const addr = url.split("/").pop();
  const view = keeper.view(addr);
  if (!view) return { ok: false, json: async () => ({}) };
  return { ok: true, json: async () => JSON.parse(JSON.stringify(substitute ? { ...view, intent: substitute } : view, (_, v) => (typeof v === "bigint" ? v.toString() : v))) };
};

test("a damaged link fails with a plain reason, not a decoding error", { skip: !RUN }, async () => {
  const intent = await order("agent-damaged", 1_000_000n);
  const agent = createAgent({ publicClient: pc, factory });
  await assert.rejects(agent.explain({ link: damage(link(intent)) }), /changed while being copied/);
});

test("with a damaged link, the deposit address alone finds the payment, and it must recompute exactly", { skip: !RUN }, async () => {
  const intent = await order("agent-by-address", 1_000_000n);
  const addr = depositAddress({ factory, intent });
  keeper.register(intent, "test");
  const agent = createAgent({ publicClient: pc, factory, lookbackBlocks: 200, keeper: "http://keeper.test", fetchFn: keeperFetch() });
  const r = await agent.explain({ link: damage(link(intent)), address: addr, expectedAmount: "1.01" });
  assert.equal(r.ok, true, r.problems.join("; "));
  assert.equal(r.depositAddress, addr);
  assert.match(r.source, /couldn't be read.*the keeper/);
  // A swapped address the keeper doesn't know is refused outright.
  await assert.rejects(agent.explain({ link: damage(link(intent)), address: ATTACKER }), /knows no payment.*Don't pay/);
});

test("a keeper that answers with a different payment is not believed", { skip: !RUN }, async () => {
  const intent = await order("agent-lying-keeper", 1_000_000n);
  const other = await order("agent-lying-keeper-other", 1_000_000n);
  keeper.register(intent, "test");
  const agent = createAgent({ publicClient: pc, factory, lookbackBlocks: 200, keeper: "http://keeper.test", fetchFn: keeperFetch(other) });
  await assert.rejects(agent.explain({ address: depositAddress({ factory, intent }) }), /knows no payment/);
});

test("an announced payment is found on chain by its address, without the keeper", { skip: !RUN }, async () => {
  const intent = await order("agent-announced", 1_000_000n);
  const w = createWalletClient({ account: AGENT, chain, transport: http(RPC) });
  const { announce } = await import("aevdoor");
  await pc.waitForTransactionReceipt({ hash: await announce(w, factory, intent) });
  const agent = createAgent({ publicClient: pc, factory, lookbackBlocks: 200 }); // a fork answers older logs from the public RPC
  const r = await agent.explain({ address: depositAddress({ factory, intent }) });
  assert.equal(r.ok, true, r.problems.join("; "));
  assert.match(r.source, /on-chain announcement/);
  const s = await agent.status({ address: depositAddress({ factory, intent }) });
  assert.equal(s.depositAddress, depositAddress({ factory, intent }));
});

test("a link whose delivery fee is most of the payment is refused", { skip: !RUN }, async () => {
  const intent = checkoutIntent({ checkout, orderId: keccak256(toHex("agent-fee-heavy")), price: 10_000n, refundTo: REFUND, keeperFee: 490_000n, expiry: (await pc.getBlock()).timestamp + 86_400n });
  const r = await call(client, "explain_payment", { link: link(intent) });
  assert.equal(r.ok, false);
  assert.match(r.problems.join("; "), /more than 5% of the payment/);
});
