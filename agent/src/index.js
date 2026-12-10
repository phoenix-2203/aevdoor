#!/usr/bin/env node
// Aevdoor MCP server (stdio). Add it to Claude Desktop, Cursor or any MCP client:
//
//   { "mcpServers": { "aevdoor": { "command": "node", "args": ["/path/to/aevdoor/agent/src/index.js"],
//       "env": { "AEVDOOR": "0x...", "AGENT_PRIVATE_KEY": "0x..." } } } }
//
// Environment:
//   AEVDOOR             the Aevdoor contract this agent trusts (required); links can't override it
//   KEEPER              keeper API used to look a payment up by its deposit address (default: the public one;
//                       set it empty to turn this off). Its answers must recompute to the address.
//   AGENT_PRIVATE_KEY   testnet-only wallet that pays (holds a little tUSD8 and tQDAY). Without it: explain and status only
//   RPC_URL             default https://rpc-test.qday.info
//   MAX_PER_PAYMENT     tUSD8, default 5
//   DAILY_CAP           tUSD8, default 20
//   ALLOWED_CONTRACTS   optional comma-separated list: only these contracts may be paid
//   ALLOWANCE           optional AevdoorAllowance: the money sits there and the chain enforces the limits
//                       (allowed contracts, refunds to the owner, per-payment and daily caps, expiry, revoke)
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createPublicClient, createWalletClient, http, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, AEVUM } from "aevdoor";
import { createAgent } from "./agent.js";
import { createMcpServer } from "./server.js";

if (!process.env.AEVDOOR) {
  console.error("missing AEVDOOR (the Aevdoor contract address)");
  process.exit(1);
}
const rpc = process.env.RPC_URL ?? AEVUM.rpcUrl;
const publicClient = createPublicClient({ chain: aevum, transport: http(rpc) });
const chainId = await publicClient.getChainId();
const chain = { ...aevum, id: chainId };
const walletClient = process.env.AGENT_PRIVATE_KEY
  ? createWalletClient({ account: privateKeyToAccount(process.env.AGENT_PRIVATE_KEY), chain, transport: http(rpc) })
  : undefined;

const agent = createAgent({
  publicClient,
  walletClient,
  factory: process.env.AEVDOOR,
  allowance: process.env.ALLOWANCE || undefined,
  keeper: (process.env.KEEPER ?? "https://aevdoor.duckdns.org/api") || undefined,
  limits: {
    maxPerPayment: parseUnits(process.env.MAX_PER_PAYMENT ?? "5", 6),
    dailyCap: parseUnits(process.env.DAILY_CAP ?? "20", 6),
    allowedTargets: process.env.ALLOWED_CONTRACTS?.split(",").map((s) => s.trim()).filter(Boolean),
  },
});

// stdout carries the MCP protocol; logs go to stderr.
console.error(`aevdoor MCP server: Aevdoor ${agent.factory} on chain ${chainId}, ${walletClient ? (process.env.ALLOWANCE ? `agent ${walletClient.account.address} paying from allowance ${process.env.ALLOWANCE}` : `paying from ${walletClient.account.address}`) : "watch-only"}`);
await createMcpServer(agent).connect(new StdioServerTransport());
