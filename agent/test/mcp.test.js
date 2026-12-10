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

let anvil, chain, pc, factory, checkout, keeper, client, watchOnly, fromBlock;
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
  const tc = createTestClient({ mode: "anvil", chain, transport: http(RPC) });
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
