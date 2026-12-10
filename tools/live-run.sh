#!/usr/bin/env bash
# Live proof on Aevum testnet: the whole story in real transactions, against the deployed contracts.
# Prints a table of every transaction for the README.
#
#   tools/live-run.sh --account aevdoor-deployer                 # asks for the keystore password once
#   tools/live-run.sh --private-key 0x... --rpc http://127.0.0.1:8545   # rehearsal on a local fork
#
# Needs about 3.2 tUSD8 and 0.02 tQDAY in the account. Most of it comes back to the same account
# (it is the demo merchant and every refund address); 0.05 tUSD8 stays in the Checkout, as step 1
# shows, and gas is spent. Two throwaway wallets are made for the run (a keeper, and a payer with
# no tQDAY); their keys live only in this process, and what's left in them is swept back at the end.
set -euo pipefail

RPC=https://rpc-test.qday.info
DOOR=${AEVDOOR:-0xF2FDb8800D428A6d713B03c500C7338C12c82Ae8}
CHECKOUT=${CHECKOUT:-0xa73F4fd8a2E66d8EA14E6A181aB21E96b064F705}
TUSD8=0x456569838f1d43009A91ebA4263147Afd7233483
EXPLORER=https://explorer-test.qday.info
AUTH=()
while [ $# -gt 0 ]; do
  case "$1" in
    --account) ACCOUNT=$2; shift 2 ;;
    --private-key) AUTH=(--private-key "$2"); shift 2 ;;
    --rpc) RPC=$2; shift 2 ;;
    *) echo "unknown argument $1" >&2; exit 1 ;;
  esac
done
if [ -n "${ACCOUNT:-}" ]; then
  PWFILE=$(mktemp)
  chmod 600 "$PWFILE"
  trap 'rm -f "$PWFILE"' EXIT
  read -rsp "Keystore password for $ACCOUNT: " PW && echo
  printf '%s' "$PW" > "$PWFILE"
  unset PW
  AUTH=(--account "$ACCOUNT" --password-file "$PWFILE")
fi
[ ${#AUTH[@]} -gt 0 ] || { echo "pass --account <keystore> or --private-key" >&2; exit 1; }

SIG="(address,bytes,uint32,address,uint256,uint256,uint64,bytes32)"
LANDED=$(cast keccak "Landed(bytes32,bytes32,address,address,uint256,uint256,uint256,uint256)")
BOUNCED=$(cast keccak "Bounced(bytes32,bytes32,address,address,uint8,uint256,uint256,uint256,bytes)")
fail() { echo "FAIL: $*" >&2; exit 1; }
ROWS=()
row() { ROWS+=("| $1 | $2 | [\`${3:0:10}…\`]($EXPLORER/tx/$3) |"); echo "  ok: $2"; }
bal() { cast call $TUSD8 'balanceOf(address)(uint256)' "$1" --rpc-url "$RPC" | awk '{print $1}'; }
paid() { cast call "$CHECKOUT" 'isPaid(bytes32)(bool)' "$1" --rpc-url "$RPC"; }
now() { cast block latest -f timestamp --rpc-url "$RPC"; }
# send <auth...> -- <cast send args>: sends, waits, fails on revert, prints the hash
send() {
  local who=() ; while [ "$1" != "--" ]; do who+=("$1"); shift; done; shift
  local out; out=$(cast send "$@" "${who[@]}" --rpc-url "$RPC" --legacy --json) || fail "cast send $*"
  python3 -c 'import json,sys; r=json.loads(sys.argv[1]); sys.exit(0 if r["status"] in ("0x1",1) else 1)' "$out" || fail "reverted: $*"
  python3 -c 'import json,sys; print(json.loads(sys.argv[1])["transactionHash"])' "$out"
}
topic_in() { cast receipt "$1" --rpc-url "$RPC" --json | python3 -c 'import json,sys; t=sys.argv[1].lower(); print(any(l["topics"][0].lower()==t for l in json.load(sys.stdin)["logs"]))' "$2"; }
intent() { echo "($CHECKOUT,$(cast calldata 'pay(bytes32,uint256)' "$1" "$2"),4294967295,$ME,$(( $2 + $3 )),$3,$4,$1)"; }
address_of() { cast call "$DOOR" "addressOf($SIG)(address)" "$1" --rpc-url "$RPC"; }

ME=$(cast wallet address "${AUTH[@]}")
CHAIN=$(cast chain-id --rpc-url "$RPC")
[ "$CHAIN" = "44005" ] || fail "not Aevum testnet (chain $CHAIN)"
[ "$(cast call "$DOOR" 'TOKEN()(address)' --rpc-url "$RPC")" = "$TUSD8" ] || fail "no Aevdoor at $DOOR"
echo "Aevdoor $DOOR, Checkout $CHECKOUT, account $ME on chain $CHAIN"
echo "  $(bal "$ME") tUSD8 units, $(cast balance "$ME" --rpc-url "$RPC" --ether) tQDAY"
[ "$(bal "$ME")" -ge 3200000 ] || fail "need at least 3.2 tUSD8"
TS=$(now)

echo "1. The problem: a plain transfer straight to the Checkout"
O0=$(cast keccak "aevdoor-live-problem-$TS")
H=$(send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$CHECKOUT" 50000)
[ "$(paid "$O0")" = "false" ] || fail "expected unpaid"
row "1" "A plain transfer of 0.05 tUSD8 straight to the Checkout: the money arrives, no order is paid" "$H"

echo "   throwaway keeper wallet (lands deposits, earns the fee)"
KJ=$(cast wallet new --json); K=$(echo "$KJ" | python3 -c 'import json,sys;print(json.load(sys.stdin)[0]["address"])'); KK=$(echo "$KJ" | python3 -c 'import json,sys;print(json.load(sys.stdin)[0]["private_key"])')
send "${AUTH[@]}" -- "$K" --value 0.006ether >/dev/null

echo "2. A plain transfer to an Aevdoor address pays the order"
O1=$(cast keccak "aevdoor-live-order-1-$TS"); I1=$(intent "$O1" 1000000 10000 $((TS + 604800))); A1=$(address_of "$I1")
H=$(send "${AUTH[@]}" -- "$DOOR" "announce($SIG)" "$I1"); row "2a" "Payment link announced: order 1, 1 tUSD8, delivery fee 0.01, address \`$A1\`" "$H"
H=$(send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$A1" 1210000); row "2b" "A plain transfer of 1.21 tUSD8 to the deposit address (0.2 more than due)" "$H"
K0=$(bal "$K")
H=$(send --private-key "$KK" -- "$DOOR" "land($SIG)" "$I1" --gas-limit 1500000)
[ "$(paid "$O1")" = "true" ] || fail "order 1 not paid"; [ "$(topic_in "$H" "$LANDED")" = "True" ] || fail "no Landed event"
[ $(( $(bal "$K") - K0 )) -eq 10000 ] || fail "keeper fee"; [ "$(bal "$A1")" = "0" ] || fail "money left at the address"
row "2c" "Landed: the Checkout marks order 1 paid with exactly 1 tUSD8, 0.2 goes back to the refund address, the keeper earns 0.01" "$H"
[ "$(cast code "$A1" --rpc-url "$RPC")" = "0x" ] || fail "lander code left"

echo "3. The same address paid again: it comes back"
H=$(send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$A1" 1010000); row "3a" "Paid the same address again by mistake (1.01 tUSD8)" "$H"
H=$(send --private-key "$KK" -- "$DOOR" "land($SIG)" "$I1" --gas-limit 1500000)
[ "$(topic_in "$H" "$BOUNCED")" = "True" ] || fail "expected Bounced"; [ "$(bal "$A1")" = "0" ] || fail "money left at the address"
row "3b" "Same address, later transaction: the Checkout refuses a second payment, so 1 tUSD8 goes back (the address was reused)" "$H"

echo "4. Gasless: a wallet with no tQDAY pays by signing once"
PJ=$(cast wallet new --json); P=$(echo "$PJ" | python3 -c 'import json,sys;print(json.load(sys.stdin)[0]["address"])'); PK=$(echo "$PJ" | python3 -c 'import json,sys;print(json.load(sys.stdin)[0]["private_key"])')
send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$P" 1010000 >/dev/null
O2=$(cast keccak "aevdoor-live-order-2-$TS"); I2=$(intent "$O2" 1000000 10000 $((TS + 604800))); A2=$(address_of "$I2")
NONCE=$(cast keccak "$(cast abi-encode 'f(bytes32,uint256)' "$(cast call "$DOOR" "intentHash($SIG)(bytes32)" "$I2" --rpc-url "$RPC")" 1)")
VB=$(( $(now) + 3600 ))
TD=$(mktemp); cat > "$TD" <<EOF
{"types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],
"TransferWithAuthorization":[{"name":"from","type":"address"},{"name":"to","type":"address"},{"name":"value","type":"uint256"},{"name":"validAfter","type":"uint256"},{"name":"validBefore","type":"uint256"},{"name":"nonce","type":"bytes32"}]},
"primaryType":"TransferWithAuthorization","domain":{"name":"tUSD8","version":"2","chainId":44005,"verifyingContract":"$TUSD8"},
"message":{"from":"$P","to":"$A2","value":"1010000","validAfter":"0","validBefore":"$VB","nonce":"$NONCE"}}
EOF
S=$(cast wallet sign --data --from-file "$TD" --private-key "$PK"); rm -f "$TD"
R=0x${S:2:64}; SS=0x${S:66:64}; V=$((16#${S:130:2}))
[ "$(cast balance "$P" --rpc-url "$RPC")" = "0" ] || fail "payer should hold no tQDAY"
H=$(send "${AUTH[@]}" -- $TUSD8 'transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)' "$P" "$A2" 1010000 0 "$VB" "$NONCE" "$V" "$R" "$SS")
row "4a" "Gasless: a wallet holding no tQDAY signed one EIP-3009 message; it was submitted for it, 1.01 tUSD8 to the deposit address" "$H"
H=$(send --private-key "$KK" -- "$DOOR" "land($SIG)" "$I2" --gas-limit 1500000)
[ "$(paid "$O2")" = "true" ] || fail "order 2 not paid"; [ "$(cast balance "$P" --rpc-url "$RPC")" = "0" ] || fail "payer spent gas"
row "4b" "Landed: order 2 paid; the payer never held tQDAY" "$H"

echo "5. An expired link refunds instead of paying"
O3=$(cast keccak "aevdoor-live-order-3-$TS"); EXP=$(( $(now) + 40 )); I3=$(intent "$O3" 1000000 10000 $EXP); A3=$(address_of "$I3")
H=$(send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$A3" 500000); row "5a" "0.5 tUSD8 sent to a link that expires 40 seconds later" "$H"
while [ "$(now)" -le "$EXP" ]; do sleep 5; done
H=$(send --private-key "$KK" -- "$DOOR" "land($SIG)" "$I3" --gas-limit 1500000)
[ "$(topic_in "$H" "$BOUNCED")" = "True" ] || fail "expected Bounced"; [ "$(paid "$O3")" = "false" ] || fail "expired order paid"
row "5b" "After expiry: returned to the refund address, the Checkout was never called" "$H"

echo "6. The refund address cancels"
O4=$(cast keccak "aevdoor-live-order-4-$TS"); I4=$(intent "$O4" 1000000 10000 $((TS + 604800))); A4=$(address_of "$I4")
H=$(send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$A4" 300000); row "6a" "0.3 tUSD8 sent, below the 1.01 minimum, so it waits" "$H"
H=$(send "${AUTH[@]}" -- "$DOOR" "cancel($SIG)" "$I4")
[ "$(topic_in "$H" "$BOUNCED")" = "True" ] || fail "expected Bounced"; [ "$(bal "$A4")" = "0" ] || fail "money left"
row "6b" "Cancelled by the refund address: all 0.3 back, no fee" "$H"

echo "   sweeping the throwaway keeper's fees and tQDAY back"
KB=$(bal "$K"); [ "$KB" -gt 0 ] && send --private-key "$KK" -- $TUSD8 'transfer(address,uint256)' "$ME" "$KB" >/dev/null
GP=$(cast gas-price --rpc-url "$RPC"); LEFT=$(cast balance "$K" --rpc-url "$RPC"); FEE=$((GP * 21000))
[ "$LEFT" -gt "$FEE" ] && send --private-key "$KK" -- "$ME" --value $((LEFT - FEE)) --gas-limit 21000 --gas-price "$GP" >/dev/null || true
[ "$(bal "$DOOR")" = "0" ] || fail "Aevdoor holds tUSD8 after the run"

OUT="live-run-$TS.md"
{
  echo "| Step | What happened | Transaction |"
  echo "| --- | --- | --- |"
  printf '%s\n' "${ROWS[@]}"
} | tee "$OUT"
echo
echo "All steps passed. Table saved to $OUT. Aevdoor holds nothing."
