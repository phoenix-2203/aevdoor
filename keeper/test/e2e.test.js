// End to end on an anvil fork of Aevum testnet (Shanghai rules) with the real tUSD8, in real
// transactions: the HTTP API registers an intent, a plain transfer pays it, the keeper lands it.
// Needs anvil and forge on PATH and network access to the Aevum RPC. Run: AEVUM_FORK=1 npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createTestClient, createWalletClient, http, keccak256, toHex, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, AEVUM, checkoutIntent, intentToParam, depositAddress, aevdoorAbi, checkoutAbi, gaslessTransferTypedData } from "aevdoor";
import { Keeper } from "../src/keeper.js";
import { createApi } from "../src/server.js";

const RUN = process.env.AEVUM_FORK === "1";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8740 + Math.floor(Math.random() * 50);
const RPC = `http://127.0.0.1:${PORT}`;
const HOLDER = "0x4551B2a3dE4F43e6613E23edf798Ab4FB0211564"; // holds tUSD8 on Aevum testnet; impersonated in the fork
const DEPLOYER = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"); // anvil dev keys
const KEEPER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const PAYER = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const GASLESS = privateKeyToAccount(`0x${"7".repeat(64)}`); // gets tUSD8 but never any tQDAY
const MERCHANT = "0x000000000000000000000000000000000000bEEF";
const erc20 = [
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
];

let anvil, chain, pc, testClient, factory, checkout, keeper, server, stateDir, apiUrl;

const deploy = (contract, args) => {
  const out = execFileSync("forge", ["create", contract, "--rpc-url", RPC, "--private-key", "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", "--broadcast", "--legacy", "--constructor-args", ...args], { cwd: ROOT, encoding: "utf8" });
  return getAddress(out.match(/Deployed to: (0x[0-9a-fA-F]{40})/)[1]);
};
const balance = (who) => pc.readContract({ address: AEVUM.token, abi: erc20, functionName: "balanceOf", args: [who] });
const payerWallet = () => createWalletClient({ account: PAYER, chain, transport: http(RPC) });
const sendTokens = async (to, amount) => {
  const hash = await payerWallet().writeContract({ address: AEVUM.token, abi: erc20, functionName: "transfer", args: [to, amount], type: "legacy" });
  assert.equal((await pc.waitForTransactionReceipt({ hash })).status, "success");
};
const now = async () => (await pc.getBlock()).timestamp;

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
  assert.equal(await pc.getChainId(), 44005);
  testClient = createTestClient({ mode: "anvil", chain, transport: http(RPC) });

  factory = deploy("src/Aevdoor.sol:Aevdoor", [AEVUM.token]);
  checkout = deploy("test/external/Checkout.sol:Checkout", [AEVUM.token, MERCHANT]);
  const fromBlock = await pc.getBlockNumber();

  await testClient.impersonateAccount({ address: HOLDER });
  await testClient.setBalance({ address: HOLDER, value: 10n ** 20n });
  const holder = createWalletClient({ account: HOLDER, chain, transport: http(RPC) });
  await pc.waitForTransactionReceipt({ hash: await holder.writeContract({ address: AEVUM.token, abi: erc20, functionName: "transfer", args: [PAYER.address, 50_000_000n], type: "legacy" }) });
  await pc.waitForTransactionReceipt({ hash: await holder.writeContract({ address: AEVUM.token, abi: erc20, functionName: "transfer", args: [GASLESS.address, 5_000_000n], type: "legacy" }) });

  stateDir = mkdtempSync(join(tmpdir(), "aevdoor-keeper-"));
  keeper = await new Keeper({
    publicClient: pc,
    walletClient: createWalletClient({ account: KEEPER, chain, transport: http(RPC) }),
    factory,
    fromBlock,
    statePath: join(stateDir, "state.json"),
    log: () => {},
  }).init();
  server = createApi(keeper, { chainId: 44005 });
  await new Promise((r) => server.listen(0, r));
  apiUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  anvil?.kill();
  if (stateDir) rmSync(stateDir, { recursive: true, force: true });
});

test("API-registered intent: plain transfer, keeper lands it, order paid, fee earned", { skip: !RUN }, async () => {
  const orderId = keccak256(toHex("keeper-e2e-1"));
  const intent = checkoutIntent({ checkout, orderId, price: 3_000_000n, refundTo: PAYER.address, keeperFee: 10_000n, expiry: (await now()) + 86_400n });

  const r = await fetch(`${apiUrl}/intents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ intent: intentToParam(intent) }) });
  assert.equal(r.status, 200);
  const { address, explanation } = await r.json();
  assert.equal(address, depositAddress({ factory, intent }));
  assert.match(explanation, /exactly 3 tUSD8/);

  assert.deepEqual(await keeper.tick(), [], "nothing to land before payment");
  await sendTokens(address, 3_010_000n);
  const keeperBefore = await balance(KEEPER.address);
  const sent = await keeper.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].status, "success");

  assert.equal(await pc.readContract({ address: checkout, abi: checkoutAbi, functionName: "isPaid", args: [orderId] }), true);
  assert.equal((await balance(KEEPER.address)) - keeperBefore, 10_000n, "keeper earned exactly the fee");
  assert.equal(await balance(address), 0n);

  const view = await (await fetch(`${apiUrl}/intents/${address}`)).json();
  assert.equal(view.outcomes.length, 1);
  assert.equal(view.outcomes[0].kind, "landed");
  assert.equal(view.outcomes[0].delivered, "3000000");
  assert.equal(view.status.waiting, "0");
});

test("announced on-chain: the keeper finds it from logs alone and lands it", { skip: !RUN }, async () => {
  const orderId = keccak256(toHex("keeper-e2e-2"));
  const intent = checkoutIntent({ checkout, orderId, price: 1_000_000n, refundTo: PAYER.address, keeperFee: 10_000n, expiry: (await now()) + 86_400n });
  const hash = await payerWallet().writeContract({ address: factory, abi: aevdoorAbi, functionName: "announce", args: [intent], type: "legacy" });
  assert.equal((await pc.waitForTransactionReceipt({ hash })).status, "success");
  const address = depositAddress({ factory, intent });
  await sendTokens(address, 1_010_000n);
  const sent = await keeper.tick();
  assert.equal(sent.length, 1);
  assert.match(keeper.get(address).source, /announced/);
  assert.equal(await pc.readContract({ address: checkout, abi: checkoutAbi, functionName: "isPaid", args: [orderId] }), true);
});

test("expired intent: the keeper refunds it instead of paying the order", { skip: !RUN }, async () => {
  const orderId = keccak256(toHex("keeper-e2e-3"));
  const intent = checkoutIntent({ checkout, orderId, price: 1_000_000n, refundTo: PAYER.address, keeperFee: 10_000n, expiry: (await now()) + 60n });
  const address = keeper.register(intent, "test");
  await sendTokens(address, 1_010_000n);
  await testClient.increaseTime({ seconds: 120 });
  await testClient.mine({ blocks: 1 });
  const payerBefore = await balance(PAYER.address);
  const sent = await keeper.tick();
  assert.equal(sent.length, 1);
  assert.equal(await pc.readContract({ address: checkout, abi: checkoutAbi, functionName: "isPaid", args: [orderId] }), false);
  assert.equal((await balance(PAYER.address)) - payerBefore, 1_000_000n, "refunded minus the keeper fee");
  assert.equal(keeper.get(address).outcomes.at(-1).reason, "expired");
});

test("restart: state survives, and outcomes are not recorded twice", { skip: !RUN }, async () => {
  const again = await new Keeper({ publicClient: pc, factory, fromBlock: 0n, statePath: keeper.statePath, log: () => {} }).init();
  assert.equal(again.intents.size, keeper.intents.size);
  await again.scanLogs();
  for (const [address, e] of again.intents) assert.equal(e.outcomes.length, keeper.get(address).outcomes.length);
});

test("API refuses invalid and malformed intents", { skip: !RUN }, async () => {
  const bad = checkoutIntent({ checkout: AEVUM.token, orderId: keccak256(toHex("x")), price: 1n, refundTo: PAYER.address, expiry: 2_000_000_000n });
  const post = (body) => fetch(`${apiUrl}/intents`, { method: "POST", headers: { "content-type": "application/json" }, body });
  const r1 = await post(JSON.stringify({ intent: intentToParam(bad) }));
  assert.equal(r1.status, 400);
  assert.match((await r1.json()).error, /token/);
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post(JSON.stringify({ intent: "%%%" }))).status, 400);
  assert.equal((await fetch(`${apiUrl}/intents/0x0000000000000000000000000000000000000001`)).status, 404);
});

test("gasless: a payer with no tQDAY signs once, the keeper relays and lands it", { skip: !RUN }, async () => {
  assert.equal(await pc.getBalance({ address: GASLESS.address }), 0n, "no gas token at all");
  const orderId = keccak256(toHex("keeper-e2e-gasless"));
  const intent = checkoutIntent({ checkout, orderId, price: 2_000_000n, refundTo: GASLESS.address, keeperFee: 10_000n, expiry: (await now()) + 86_400n });
  const post = (path, body) => fetch(`${apiUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)) });
  const { address } = await (await post("/intents", { intent: intentToParam(intent) })).json();

  const td = gaslessTransferTypedData({ from: GASLESS.address, intent, factory, value: 2_010_000n, validBefore: BigInt(Math.floor(Date.now() / 1000) + 3600) });
  const signature = await GASLESS.signTypedData(td);
  assert.equal(td.message.to, address);

  const tampered = `${signature.slice(0, 10)}${signature[10] === "0" ? "1" : "0"}${signature.slice(11)}`;
  assert.equal((await post("/relay", { ...td.message, signature: tampered })).status, 400, "a bad signature is refused");
  const elsewhere = await post("/relay", { ...td.message, to: PAYER.address, signature });
  assert.equal(elsewhere.status, 400, "only watched deposit addresses");
  assert.match((await elsewhere.json()).error, /not a deposit address/);

  const ok = await post("/relay", { ...td.message, signature });
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  assert.equal(await balance(address), 2_010_000n);
  assert.equal((await post("/relay", { ...td.message, signature })).status, 400, "a signature can't be replayed");

  const sent = await keeper.tick();
  assert.equal(sent.length, 1);
  assert.equal(await pc.readContract({ address: checkout, abi: checkoutAbi, functionName: "isPaid", args: [orderId] }), true);
  assert.equal(await pc.getBalance({ address: GASLESS.address }), 0n, "still no gas token: the payer never paid gas");
});
