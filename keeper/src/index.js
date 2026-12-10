#!/usr/bin/env node
// Aevdoor keeper: watches deposit addresses on Aevum and lands them when they're ready.
//
// Environment:
//   AEVDOOR             the Aevdoor contract (required)
//   FROM_BLOCK          its deploy block (required)
//   RPC_URL             default https://rpc-test.qday.info
//   KEEPER_PRIVATE_KEY  testnet-only key that sends land() and is paid the keeper fees. Without it the
//                       keeper only watches. Use a fresh wallet holding a little tQDAY and nothing else.
//   PORT                HTTP API port, default 8787
//   STATE_PATH          default ./keeper-state.json
//   POLL_MS             default 4000
import { createPublicClient, createWalletClient, http, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, AEVUM } from "aevdoor";
import { Keeper } from "./keeper.js";
import { createApi } from "./server.js";

const need = (k) => {
  const v = process.env[k];
  if (!v) {
    console.error(`missing ${k}`);
    process.exit(1);
  }
  return v;
};

const rpc = process.env.RPC_URL ?? AEVUM.rpcUrl;
const factory = getAddress(need("AEVDOOR"));
const fromBlock = BigInt(need("FROM_BLOCK"));
const publicClient = createPublicClient({ chain: aevum, transport: http(rpc) });

const chainId = await publicClient.getChainId();
if (chainId !== AEVUM.chainId && chainId !== 440050 && chainId !== 31337) {
  console.error(`refusing to run on chain ${chainId}: Aevum testnet (44005) or a local fork only`);
  process.exit(1);
}

let walletClient;
if (process.env.KEEPER_PRIVATE_KEY) {
  const account = privateKeyToAccount(process.env.KEEPER_PRIVATE_KEY);
  walletClient = createWalletClient({ account, chain: { ...aevum, id: chainId }, transport: http(rpc) });
  console.log(`keeper ${account.address} on chain ${chainId}`);
} else {
  console.log(`watch-only (no KEEPER_PRIVATE_KEY) on chain ${chainId}`);
}

const keeper = await new Keeper({
  publicClient,
  walletClient,
  factory,
  fromBlock,
  statePath: process.env.STATE_PATH ?? "./keeper-state.json",
}).init();

const port = Number(process.env.PORT ?? 8787);
createApi(keeper, { chainId }).listen(port, () => console.log(`API on :${port}, Aevdoor ${factory}`));
const stop = keeper.start(Number(process.env.POLL_MS ?? 4000));
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    stop();
    keeper.save();
    process.exit(0);
  });
}
