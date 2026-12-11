#!/usr/bin/env bash
# Two live transactions through the agent's current allowance, signed with the agent's own key:
#   1. a payment inside the limits, delivered by the live keeper
#   2. a link whose keeper fee is most of the payment, refused on chain with FeeTooHigh
# The agent key is read from Claude Desktop's config (or AGENT_KEY) and never printed.
#   tools/agent-allowance-proof.sh
set -euo pipefail
RPC=https://rpc-test.qday.info
DOOR=0xF173f2648bA53E11319bAF2bBd23331100e596AC
CHECKOUT=0x10042f6A36562eD085495219C61939d644302286
ALLOW=${ALLOWANCE:-0x417f93A78aA7Cb87Fdf809De53e7b520B0924560}
OWNER=0xc107Fa271Cb24912Ff8FeA1EDC9e4c7CDF94F9D4
EXPLORER=https://explorer-test.qday.info
SIG="(address,bytes,uint32,address,uint256,uint256,uint256,uint64,bytes32)"
fail() { echo "FAIL: $*" >&2; exit 1; }
AK=${AGENT_KEY:-}
CFG="$HOME/Library/Application Support/Claude/claude_desktop_config.json"
[ -z "$AK" ] && [ -f "$CFG" ] && AK=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["mcpServers"]["aevdoor"]["env"]["AGENT_PRIVATE_KEY"])' "$CFG")
[ -n "$AK" ] || fail "no agent key: set AGENT_KEY or run on the Mac with Claude Desktop set up"
AGENT=$(cast wallet address --private-key "$AK")
[ "$(cast call $ALLOW 'agent()(address)' --rpc-url $RPC)" = "$AGENT" ] || fail "the allowance's agent isn't $AGENT"
intent() { echo "($CHECKOUT,$(cast calldata 'pay(bytes32,uint256)' "$1" "$2"),4294967295,$OWNER,$(( $2 + $3 )),$(( $2 + $3 )),$3,$4,$1)"; }
TS=$(cast block latest -f timestamp --rpc-url $RPC)
tx() { cast send "$@" --private-key "$AK" --rpc-url $RPC --legacy --gas-price 1gwei --rpc-timeout 180 --json | python3 -c 'import json,sys;r=json.load(sys.stdin);print(r["transactionHash"], r["status"])'; }

echo "1. The agent pays order A through allowance $ALLOW (0.21 tUSD8, fee 0.01 = under 5%)"
OA=$(cast keccak "aevdoor-allowance-v2-order-a-$TS"); IA=$(intent "$OA" 200000 10000 $((TS + 604800)))
read -r H S <<<"$(tx $ALLOW "pay($SIG,uint256)" "$IA" 210000)"
[ "$S" = "0x1" ] || [ "$S" = "1" ] || fail "payment reverted: $H"
echo "   paid: $EXPLORER/tx/$H"
echo "   waiting for the live keeper to deliver it..."
for i in $(seq 1 40); do [ "$(cast call $CHECKOUT 'isPaid(bytes32)(bool)' "$OA" --rpc-url $RPC)" = "true" ] && break; sleep 10; done
[ "$(cast call $CHECKOUT 'isPaid(bytes32)(bool)' "$OA" --rpc-url $RPC)" = "true" ] || fail "not delivered in 400s"
echo "   delivered: order A is paid (the delivery transaction is on the Aevdoor contract's page)"

echo "2. A link whose fee is most of the payment (0.10 of 0.20): refused on chain"
OB=$(cast keccak "aevdoor-allowance-v2-order-b-$TS"); IB=$(intent "$OB" 100000 100000 $((TS + 604800)))
read -r H2 S2 <<<"$(cast send $ALLOW "pay($SIG,uint256)" "$IB" 200000 --private-key "$AK" --rpc-url $RPC --legacy --gas-price 1gwei --rpc-timeout 180 --gas-limit 300000 --json 2>/dev/null | python3 -c 'import json,sys;r=json.load(sys.stdin);print(r["transactionHash"], r["status"])')"
[ "$S2" = "0x0" ] || [ "$S2" = "0" ] || fail "expected a refusal: $H2"
echo "   refused (FeeTooHigh): $EXPLORER/tx/$H2"
echo
echo "Paste these two lines back:"
echo "PAY $H"
echo "FEE $H2"
