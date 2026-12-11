#!/usr/bin/env node
// Demo scenarios on Aevum testnet: four test wallets, each paying the demo Checkout a different way,
// with every delivery done by the live keeper (https://aevdoor.duckdns.org/api), not by this script.
// The wallets are throwaway testnet wallets made for the demo, not real customers; the people are
// characters that explain why each payment route matters.
//
//   WALLETS=/path/to/dir node agent/scripts/scenarios.mjs        # dir holds amara.json tunde.json kemi.json bayo.json
//                                                        # (the output of `cast wallet new --json`)
// Prints a README table of every transaction. Keys are read from the files and never printed.

import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, http, keccak256, toHex, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, aevdoorAbi, checkoutIntent, depositAddress, gaslessTransferTypedData } from "aevdoor";

const RPC = process.env.RPC ?? "https://rpc-test.qday.info";
const KEEPER = process.env.KEEPER ?? "https://aevdoor.duckdns.org/api";
const DOOR = process.env.AEVDOOR ?? "0xF173f2648bA53E11319bAF2bBd23331100e596AC";
const CHECKOUT = process.env.CHECKOUT ?? "0x10042f6A36562eD085495219C61939d644302286";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
const EXPLORER = "https://explorer-test.qday.info";
const DIR = process.env.WALLETS ?? fail("set WALLETS to the folder with the wallet files");
const GAS = { gasPrice: 1_000_000_000n, type: "legacy" };

const erc20 = parseAbi(["function transfer(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const checkoutAbi = parseAbi(["function isPaid(bytes32) view returns (bool)"]);
const transport = () => http(RPC, { timeout: 120_000, retryCount: 8, retryDelay: 5_000 });
const pc = createPublicClient({ chain: aevum, transport: transport() });

function fail(m) {
  console.error(`FAIL: ${m}`);
  process.exit(1);
}
function wallet(name) {
  const [{ private_key }] = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), "utf8"));
  const account = privateKeyToAccount(private_key);
  return { name, account, address: account.address, wc: createWalletClient({ account, chain: aevum, transport: transport() }) };
}
const fmt = (u) => (Number(u) / 1e6).toFixed(2);
const rows = [];
const row = (id, what, tx) => {
  rows.push(`| ${id} | ${what} | [\`${tx.slice(0, 10)}…\`](${EXPLORER}/tx/${tx}) |`);
  console.log(`  ok ${id}: ${what}`);
};
const bal = (a) => pc.readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [a] });
async function sent(hash, { expectFail = false } = {}) {
  const r = await pc.waitForTransactionReceipt({ hash, timeout: 300_000 });
  if ((r.status === "success") === expectFail) fail(`${hash} ${expectFail ? "should have failed" : "reverted"}`);
  return hash;
}
const transfer = (w, to, amount) => w.wc.writeContract({ address: TUSD8, abi: erc20, functionName: "transfer", args: [to, amount], ...GAS }).then((h) => sent(h));

async function keeperPost(route, body) {
  const r = await fetch(`${KEEPER}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)) });
  const j = await r.json();
  if (!r.ok) fail(`keeper ${route}: ${j.error}`);
  return j;
}
/** Registers a link with the live keeper, the way the pay page does, and returns its deposit address. */
async function newLink(story, payer, price, fee) {
  const { timestamp } = await pc.getBlock();
  const orderId = keccak256(toHex(`aevdoor-scenario-${story}-${timestamp}`));
  const intent = checkoutIntent({ checkout: CHECKOUT, orderId, price, refundTo: payer.address, keeperFee: fee, expiry: timestamp + 604_800n });
  const { address } = await keeperPost("/intents", { intent });
  if (address !== depositAddress({ factory: DOOR, intent })) fail("keeper returned a different address");
  return { intent, orderId, address };
}
/** Waits for the live keeper to deliver (or return) what arrived, and returns that outcome. */
async function keeperOutcome(address, seen = 0) {
  for (let i = 0; i < 40; i++) {
    const r = await fetch(`${KEEPER}/intents/${address}`).then((x) => x.json());
    if (r.outcomes?.length > seen) return r.outcomes[r.outcomes.length - 1];
    await new Promise((s) => setTimeout(s, 10_000));
  }
  fail(`the keeper hasn't acted on ${address} in 400 seconds`);
}
const paid = (orderId) => pc.readContract({ address: CHECKOUT, abi: checkoutAbi, functionName: "isPaid", args: [orderId] });

const [amara, tunde, kemi, bayo] = ["amara", "tunde", "kemi", "bayo"].map(wallet);
if ((await pc.getChainId()) !== 44005) fail("not Aevum testnet");
for (const w of [amara, tunde, kemi, bayo]) {
  console.log(`${w.name.padEnd(6)} ${w.address}  ${fmt(await bal(w.address))} tUSD8, ${(Number(await pc.getBalance({ address: w.address })) / 1e18).toFixed(4)} tQDAY`);
}

// What each wallet needs: tUSD8 for its payments, and tQDAY for gas (Kemi pays gaslessly, so none).
const NEED = { amara: [350_000n, true], tunde: [820_000n, true], kemi: [260_000n, false], bayo: [100_000n, true] };
for (const w of [amara, tunde, kemi, bayo]) {
  const [t, gas] = NEED[w.name];
  if ((await bal(w.address)) < t) fail(`${w.name} needs at least ${fmt(t)} tUSD8`);
  if (gas && (await pc.getBalance({ address: w.address })) < 2_000_000_000_000_000n) fail(`${w.name} needs about 0.002 tQDAY for gas`);
}

console.log("\nAmara pays a print shop with her wallet's Send button, and rounds up");
{
  const l = await newLink("amara-flyers", amara, 300_000n, 10_000n);
  row("S1a", `Amara owes a print shop 0.31 tUSD8 (0.30 for 50 event flyers + 0.01 delivery). Her wallet only has a Send button, so she sends a round 0.35 to the link's address \`${l.address}\``, await transfer(amara, l.address, 350_000n));
  const o = await keeperOutcome(l.address);
  if (o.kind !== "landed" || !(await paid(l.orderId))) fail("S1 not paid");
  row("S1b", `The live keeper delivers it: the order is paid exactly 0.30, the 0.04 extra goes back to Amara, the keeper earns 0.01`, o.tx);
}

console.log("\nTunde pays from a wallet that can only transfer, then the payment is repeated by mistake");
{
  const l = await newLink("tunde-domain", tunde, 400_000n, 10_000n);
  row("S2a", `Tunde renews a domain for 0.41 tUSD8 from a wallet that can only make plain transfers, like an exchange withdrawal`, await transfer(tunde, l.address, 410_000n));
  const o = await keeperOutcome(l.address);
  if (o.kind !== "landed" || !(await paid(l.orderId))) fail("S2 not paid");
  row("S2b", `Delivered by the keeper: the domain order is paid`, o.tx);
  row("S2c", `His bookkeeping tool repeats the payment: another 0.41 to the same address`, await transfer(tunde, l.address, 410_000n));
  const o2 = await keeperOutcome(l.address, 1);
  if (o2.kind !== "bounced") fail("S2 repeat should come back");
  row("S2d", `The Checkout refuses a second payment for the same order, so it comes back: 0.40 to Tunde, and 0.01 to the keeper for returning it (a refund address that returns it itself pays no fee)`, o2.tx);
}

console.log("\nKemi has tUSD8 but no gas token: she signs once and the keeper submits it");
{
  if ((await pc.getBalance({ address: kemi.address })) !== 0n) console.log("  note: Kemi holds some tQDAY; the point is she doesn't spend any");
  const g0 = await pc.getBalance({ address: kemi.address });
  const l = await newLink("kemi-tutoring", kemi, 250_000n, 10_000n);
  const { timestamp } = await pc.getBlock();
  const td = gaslessTransferTypedData({ from: kemi.address, intent: l.intent, factory: DOOR, value: 260_000n, validBefore: timestamp + 3_600n });
  const signature = await kemi.account.signTypedData(td);
  const m = td.message;
  const { hash } = await keeperPost("/relay", { from: m.from, to: m.to, value: m.value, validAfter: m.validAfter, validBefore: m.validBefore, nonce: m.nonce, signature });
  row("S3a", `Kemi pays a 0.26 tUSD8 tutoring session. She holds no gas token, so she signs one message and the live keeper submits it for her`, await sent(hash));
  const o = await keeperOutcome(l.address);
  if (o.kind !== "landed" || !(await paid(l.orderId))) fail("S3 not paid");
  if ((await pc.getBalance({ address: kemi.address })) !== g0) fail("Kemi spent gas");
  row("S3b", `Delivered: the session is paid and Kemi spent no gas at all`, o.tx);
}

console.log("\nBayo starts a deposit, then the shop can't do the job: he cancels and gets it all back");
{
  const l = await newLink("bayo-repair", bayo, 500_000n, 10_000n);
  row("S4a", `Bayo starts paying a 0.51 tUSD8 phone repair with a 0.10 first instalment; below the minimum, so it waits at the address`, await transfer(bayo, l.address, 100_000n));
  const h = await bayo.wc.writeContract({ address: DOOR, abi: aevdoorAbi, functionName: "cancel", args: [l.intent], ...GAS });
  await sent(h);
  if ((await bal(l.address)) !== 0n) fail("money left at the address");
  row("S4b", `The shop says the part is out of stock. Bayo, the link's refund address, cancels: all 0.10 back to him, no fee, and the order was never paid`, h);
}

const out = path.join(process.cwd(), `scenarios-${Date.now()}.md`);
fs.writeFileSync(out, ["| Step | What happened | Transaction |", "| --- | --- | --- |", ...rows].join("\n") + "\n");
console.log(`\nAll scenarios passed. Table written to ${out}`);
for (const w of [amara, tunde, kemi, bayo]) console.log(`${w.name.padEnd(6)} ${fmt(await bal(w.address))} tUSD8 left`);
