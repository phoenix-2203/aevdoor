#!/usr/bin/env bash
# Adds the Aevdoor agent to Claude Desktop (macOS), with its own new testnet wallet.
#   tools/setup-claude-desktop.sh
# - installs the agent's dependencies
# - creates a new wallet for the agent (or keeps the one already configured) and writes its key
#   straight into Claude Desktop's config: the key is never printed
# - backs up the existing config and keeps every other MCP server in it
# Then fund the printed address with a little tQDAY (for gas), and restart Claude Desktop. With ALLOWANCE set,
# the money sits in that on-chain allowance and the chain enforces the agent's limits; without it, the
# agent pays from its own wallet, which then needs tUSD8 too.
# Aevum testnet only: the agent's wallet should never hold anything of value.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG="${CLAUDE_CONFIG:-$HOME/Library/Application Support/Claude/claude_desktop_config.json}"
AEVDOOR="${AEVDOOR:?set AEVDOOR to the Aevdoor v2 contract}"
ALLOWANCE="${ALLOWANCE:-}"
if [ -z "$ALLOWANCE" ]; then
  echo "WARNING: ALLOWANCE is not set. The agent will pay from its own wallet with limits kept only in"
  echo "the MCP process (5 tUSD8 a payment, 20 a day), not enforced on chain. For on-chain limits, deploy an"
  echo "AevdoorAllowance (script/DeployAllowance.s.sol) and run this again with ALLOWANCE=<its address>."
  if [ -t 0 ]; then read -r -p "Continue without on-chain limits? [y/N] " ok; [ "$ok" = "y" ] || exit 1; fi
fi
NODE="$(command -v node || true)"

if [ "$(uname)" != "Darwin" ] && [ -z "${CLAUDE_CONFIG:-}" ]; then
  echo "This is not a Mac. Run it on the computer where Claude Desktop is installed"
  echo "(or set CLAUDE_CONFIG to that app's config path)."; exit 1
fi

[ -n "$NODE" ] || { echo "Node is not installed. Install Node 22 or newer, then run this again."; exit 1; }
MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$MAJOR" -ge 20 ] || { echo "Node $MAJOR is too old: install Node 22 or newer."; exit 1; }

echo "Installing the agent's dependencies..."
(cd "$REPO/sdk" && npm ci --silent) && (cd "$REPO/agent" && npm ci --silent)

mkdir -p "$(dirname "$CONFIG")"
[ -f "$CONFIG" ] && cp "$CONFIG" "$CONFIG.bak-before-aevdoor-$(date +%Y%m%d%H%M%S)"

cd "$REPO/agent"
CONFIG="$CONFIG" AEVDOOR="$AEVDOOR" ALLOWANCE="$ALLOWANCE" NODE_BIN="$NODE" ENTRY="$REPO/agent/src/index.js" "$NODE" --input-type=module -e '
import fs from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
const path = process.env.CONFIG;
let cfg = {};
if (fs.existsSync(path) && fs.readFileSync(path, "utf8").trim()) cfg = JSON.parse(fs.readFileSync(path, "utf8"));
cfg.mcpServers ??= {};
const old = cfg.mcpServers.aevdoor?.env?.AGENT_PRIVATE_KEY;
const key = /^0x[0-9a-fA-F]{64}$/.test(old ?? "") ? old : generatePrivateKey();
cfg.mcpServers.aevdoor = {
  command: process.env.NODE_BIN,
  args: [process.env.ENTRY],
  env: {
    AEVDOOR: process.env.AEVDOOR,
    AGENT_PRIVATE_KEY: key,
    ...(process.env.ALLOWANCE ? { ALLOWANCE: process.env.ALLOWANCE } : {}),
    MAX_PER_PAYMENT: process.env.ALLOWANCE ? "0.5" : "5",
    DAILY_CAP: process.env.ALLOWANCE ? "1" : "20",
  },
};
fs.writeFileSync(path, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
fs.chmodSync(path, 0o600);
console.log((old === key ? "Kept the existing agent wallet: " : "New agent wallet: ") + privateKeyToAccount(key).address);
console.log("MCP servers in the config: " + Object.keys(cfg.mcpServers).join(", "));
' | tee /tmp/aevdoor-agent-setup.txt

ADDR="$(grep -o '0x[0-9a-fA-F]\{40\}' /tmp/aevdoor-agent-setup.txt | head -1)"
rm -f /tmp/aevdoor-agent-setup.txt
cat <<EOF

Done. Config: $CONFIG
Fund the agent from your testnet wallet (replace NAME with your keystore, from: cast wallet list):
  cast send $ADDR --value 0.05ether --legacy --rpc-url https://rpc-test.qday.info --account NAME
  cast send 0x456569838f1d43009A91ebA4263147Afd7233483 "transfer(address,uint256)" $ADDR 3000000 --legacy --rpc-url https://rpc-test.qday.info --account NAME
Then quit Claude Desktop completely (Cmd+Q) and open it again. The agent's tools are
explain_payment, pay and payment_status.
EOF
