#!/usr/bin/env bash
# End-to-end on an anvil fork of Aevum testnet (Shanghai rules), with the real tUSD8, in real and
# separate transactions. This is the authoritative check that a deposit address can be reused: the
# lander self-destructs in one transaction and the same address lands again in a later one.
#
# Usage: tools/e2e-fork.sh [foundry-bin-dir] [port]   (defaults: foundry on PATH, port 8545)
# Fork only: it impersonates a tUSD8 holder inside the local fork. Nothing touches the real chain.
set -euo pipefail
BIN=${1:-$(dirname "$(command -v forge)")}
PORT=${2:-8545}
RPC=http://127.0.0.1:$PORT
TUSD8=0x456569838f1d43009A91ebA4263147Afd7233483
HOLDER=0x4551B2a3dE4F43e6613E23edf798Ab4FB0211564 # holds tUSD8 on Aevum testnet; impersonated in the fork
KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 # anvil's public dev key 0
ME=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
MERCHANT=0x000000000000000000000000000000000000bEEF
SIG="(address,bytes,uint32,address,uint256,uint256,uint256,uint64,bytes32)"
cd "$(dirname "$0")/.."

fail() { echo "FAIL: $*" >&2; exit 1; }
num() { awk '{print $1}'; }
bal() { "$BIN/cast" call $TUSD8 'balanceOf(address)(uint256)' "$1" --rpc-url $RPC | num; }
send() { "$BIN/cast" send "$@" --rpc-url $RPC --legacy --json | python3 -c 'import json,sys; s=json.load(sys.stdin)["status"]; sys.exit(0 if s in ("0x1",1,"1") else 1)' || fail "transaction reverted: $*"; }

"$BIN/anvil" --fork-url https://rpc-test.qday.info --hardfork shanghai --port "$PORT" --silent &
APID=$!
trap 'kill $APID 2>/dev/null' EXIT
for _ in $(seq 1 60); do "$BIN/cast" chain-id --rpc-url $RPC >/dev/null 2>&1 && break; sleep 0.5; done
[ "$("$BIN/cast" chain-id --rpc-url $RPC)" = "44005" ] || fail "not a fork of Aevum testnet"
echo "fork of chain 44005 at block $("$BIN/cast" block-number --rpc-url $RPC), $("$BIN/anvil" --version | head -1)"

deploy() { "$BIN/forge" create "$1" --rpc-url $RPC --private-key $KEY --broadcast --legacy --constructor-args "${@:2}" | awk '/Deployed to:/{print $3}'; }
DOOR=$(deploy src/Aevdoor.sol:Aevdoor $TUSD8)
CHECKOUT=$(deploy test/external/Checkout.sol:Checkout $TUSD8 $MERCHANT)
[ -n "$DOOR" ] && [ -n "$CHECKOUT" ] || fail "deploy"
echo "Aevdoor $DOOR, starter-kit Checkout $CHECKOUT"

"$BIN/cast" rpc anvil_impersonateAccount $HOLDER --rpc-url $RPC >/dev/null
"$BIN/cast" rpc anvil_setBalance $HOLDER 0x56BC75E2D63100000 --rpc-url $RPC >/dev/null
send $TUSD8 "transfer(address,uint256)" $ME 20000000 --from $HOLDER --unlocked

ORDER=$("$BIN/cast" keccak "aevdoor-e2e-order")
CALL=$("$BIN/cast" calldata "pay(bytes32,uint256)" "$ORDER" 2000000)
EXPIRY=$(($("$BIN/cast" block --rpc-url $RPC -f timestamp) + 86400))
INTENT="($CHECKOUT,$CALL,4294967295,$ME,2010000,2010000,10000,$EXPIRY,$ORDER)"
ADDR=$("$BIN/cast" call "$DOOR" "addressOf($SIG)(address)" "$INTENT" --rpc-url $RPC)
echo "deposit address $ADDR"
M0=$(bal $MERCHANT)

echo "1. a plain transfer of 2.01 tUSD8 to the deposit address"
send $TUSD8 "transfer(address,uint256)" "$ADDR" 2010000 --private-key $KEY
echo "2. land: pays the order"
send "$DOOR" "land($SIG)" "$INTENT" --private-key $KEY --gas-limit 1500000
[ "$("$BIN/cast" call "$CHECKOUT" 'isPaid(bytes32)(bool)' "$ORDER" --rpc-url $RPC)" = "true" ] || fail "order not paid"
[ $(( $(bal $MERCHANT) - M0 )) -eq 2000000 ] || fail "merchant didn't get exactly 2 tUSD8"
[ "$("$BIN/cast" code "$ADDR" --rpc-url $RPC)" = "0x" ] || fail "lander code left at the address"
[ "$("$BIN/cast" nonce "$ADDR" --rpc-url $RPC)" = "0" ] || fail "nonce left at the address: it can't be reused"

echo "3. a mistaken second payment to the same address"
send $TUSD8 "transfer(address,uint256)" "$ADDR" 2010000 --private-key $KEY
B0=$(bal $ME)
echo "4. land again at the same address: sweeps, bounces (AlreadyPaid), refunds in full"
send "$DOOR" "land($SIG)" "$INTENT" --private-key $KEY --gas-limit 1500000
[ $(( $(bal $ME) - B0 )) -eq 2010000 ] || fail "second payment not refunded in full (refundTo landed it, so no fee)"
[ "$(bal "$ADDR")" = "0" ] || fail "money left at the address"
[ "$(bal "$DOOR")" = "0" ] || fail "money left in the factory"

echo "ok: paid once, same address reused in a later transaction, second payment refunded"
