import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { decodeFunctionData, keccak256, recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import * as door from "../src/index.js";

const FACTORY = "0x00000000000000000000000000000000000aE0D0";
const VECTOR_INTENT = {
  target: "0x1111111111111111111111111111111111111111",
  callData: `0x2c44d3e1${"ab".repeat(32)}${"00".repeat(31)}05`,
  amountOffset: door.NO_AMOUNT,
  refundTo: "0x2222222222222222222222222222222222222222",
  minAmount: 5_010_000n,
  keeperFee: 10_000n,
  expiry: 1_800_000_000n,
  ref: `0x${"cd".repeat(32)}`,
};

test("matches the vector asserted in Solidity (test_sdkVector)", () => {
  assert.equal(door.intentHash(VECTOR_INTENT), "0xb05df7704931ab92ca4a913dbcdeea568967f3b427fa7a9c0af37d8a30fe81aa");
  assert.equal(door.depositAddress({ factory: FACTORY, intent: VECTOR_INTENT }), "0x805A9fDBBA68EAeC31C228d38C7341Ab9D48dfd6");
});

test("bundled LANDER_CODE_HASH matches the current Foundry build", { skip: !existsSync("../out/Aevdoor.sol/AevdoorLander.json") }, () => {
  const lander = JSON.parse(readFileSync("../out/Aevdoor.sol/AevdoorLander.json", "utf8"));
  assert.equal(door.LANDER_CODE_HASH, keccak256(lander.bytecode.object));
});

test("intent round-trips through a link parameter", () => {
  const p = door.intentToParam(VECTOR_INTENT);
  assert.match(p, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(door.intentFromParam(p), door.normalizeIntent(VECTOR_INTENT));
  assert.throws(() => door.intentFromParam("not base64!"));
});

test("normalizeIntent rejects malformed fields", () => {
  assert.throws(() => door.normalizeIntent({ ...VECTOR_INTENT, target: "0x123" }), /target/);
  assert.throws(() => door.normalizeIntent({ ...VECTOR_INTENT, callData: "abcd" }), /callData/);
  assert.throws(() => door.normalizeIntent({ ...VECTOR_INTENT, ref: "0x1234" }), /ref/);
  assert.throws(() => door.normalizeIntent({ ...VECTOR_INTENT, amountOffset: -1 }), /amountOffset/);
  assert.throws(() => door.normalizeIntent({ ...VECTOR_INTENT, minAmount: -1n }), /minAmount/);
  assert.throws(() => door.normalizeIntent({ ...VECTOR_INTENT, expiry: 2n ** 64n }), /expiry/);
});

test("validateIntent mirrors the contract's rules", () => {
  const ok = { ...VECTOR_INTENT };
  assert.deepEqual(door.validateIntent(ok, { factory: FACTORY }), []);
  assert.match(door.validateIntent({ ...ok, target: door.AEVUM.token }, { factory: FACTORY }).join(), /token/);
  assert.match(door.validateIntent({ ...ok, target: FACTORY }, { factory: FACTORY }).join(), /factory/);
  assert.match(door.validateIntent({ ...ok, refundTo: FACTORY }, { factory: FACTORY }).join(), /refundTo/);
  assert.match(door.validateIntent({ ...ok, keeperFee: ok.minAmount }, { factory: FACTORY }).join(), /keeperFee/);
  assert.match(door.validateIntent({ ...ok, amountOffset: 37 }, { factory: FACTORY }).join(), /amountOffset/);
  assert.equal(door.validateIntent({ ...ok, amountOffset: 36 }, { factory: FACTORY }).length, 0);
});

test("checkoutIntent pays one order for exactly the price and waits for price + fee", () => {
  const orderId = `0x${"42".repeat(32)}`;
  const i = door.checkoutIntent({
    checkout: "0x3333333333333333333333333333333333333333",
    orderId,
    price: 7_000_000n,
    refundTo: "0x2222222222222222222222222222222222222222",
    keeperFee: 10_000n,
    expiry: 1_800_000_000n,
  });
  assert.equal(i.amountOffset, door.NO_AMOUNT);
  assert.equal(i.minAmount, 7_010_000n);
  assert.equal(i.ref, orderId);
  const { functionName, args } = decodeFunctionData({ abi: door.checkoutAbi, data: i.callData });
  assert.equal(functionName, "pay");
  assert.deepEqual(args, [orderId, 7_000_000n]);
  const words = door.explain(i);
  assert.match(words, /exactly 7 tUSD8/);
  assert.match(words, /at least 7\.01 tUSD8/);
  assert.match(words, /0\.01 tUSD8/);
});

test("amountOffsetForArg gives the head position of a top-level argument", () => {
  assert.equal(door.amountOffsetForArg(0), 4);
  assert.equal(door.amountOffsetForArg(1), 36); // Checkout.pay(orderId, amount)
  assert.throws(() => door.amountOffsetForArg(-1));
});

test("verifyDepositAddress accepts the real address and catches a swapped one", () => {
  const i = door.checkoutIntent({
    checkout: "0x3333333333333333333333333333333333333333",
    orderId: `0x${"42".repeat(32)}`,
    price: 2_000_000n,
    refundTo: "0x2222222222222222222222222222222222222222",
    keeperFee: 10_000n,
    expiry: 1_800_000_000n,
  });
  const address = door.depositAddress({ factory: FACTORY, intent: i });
  const expect = { target: i.target, orderId: `0x${"42".repeat(32)}`, refundTo: i.refundTo, maxAmount: 2_010_000n, maxKeeperFee: 10_000n };
  const good = door.verifyDepositAddress({ factory: FACTORY, intent: i, address, expect, now: 1_700_000_000 });
  assert.equal(good.ok, true, good.problems.join("; "));

  // A forged invoice: someone swapped the refund address but kept the address the payer saw.
  const forged = { ...i, refundTo: "0x6666666666666666666666666666666666666666" };
  const bad = door.verifyDepositAddress({ factory: FACTORY, intent: forged, address, expect, now: 1_700_000_000 });
  assert.equal(bad.ok, false);
  assert.match(bad.problems.join(), /doesn't match the intent/);
  assert.match(bad.problems.join(), /refunds go to/);

  // An honest-looking invoice for a different order, or with too high a fee, or expired.
  assert.match(door.verifyDepositAddress({ factory: FACTORY, intent: i, address, expect: { orderId: `0x${"43".repeat(32)}` }, now: 1_700_000_000 }).problems.join(), /order/);
  assert.match(door.verifyDepositAddress({ factory: FACTORY, intent: i, address, expect: { maxKeeperFee: 1n }, now: 1_700_000_000 }).problems.join(), /fee/);
  assert.match(door.verifyDepositAddress({ factory: FACTORY, intent: i, address, now: 1_900_000_000 }).problems.join(), /expired/);
});

test("gasless typed data is signed for the deposit address with a nonce tied to the intent", async () => {
  const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
  const td = door.gaslessTransferTypedData({ from: account.address, intent: VECTOR_INTENT, factory: FACTORY, value: 5_010_000n, validBefore: 1_800_000_000n });
  assert.equal(td.message.to, door.depositAddress({ factory: FACTORY, intent: VECTOR_INTENT }));
  assert.equal(td.domain.chainId, 44005);
  assert.equal(td.domain.name, "tUSD8");
  assert.equal(td.domain.version, "2");
  const sig = await account.signTypedData(td);
  assert.equal(await recoverTypedDataAddress({ ...td, signature: sig }), account.address);
  const other = door.gaslessTransferTypedData({ from: account.address, intent: { ...VECTOR_INTENT, keeperFee: 0n }, factory: FACTORY, value: 1n, validBefore: 1n });
  assert.notEqual(other.message.nonce, td.message.nonce);
});
