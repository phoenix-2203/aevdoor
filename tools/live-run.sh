#!/usr/bin/env bash
# Live proof on Aevum testnet: the whole story in real transactions, against Aevdoor v2.
# Prints a table of every transaction for the README.
#
#   AEVDOOR=0x... CHECKOUT=0x... ALLOWANCE=0x... tools/live-run.sh --account aevdoor-deployer
#   ALLOW_FORK=1 AEVDOOR=... tools/live-run.sh --private-key 0x... --rpc http://127.0.0.1:8545   # rehearsal
#
# The account is the demo merchant, every refund address and the allowance's owner, so most of the
# money comes back to it. Needs about 0.9 tUSD8 and 0.02 tQDAY. Two throwaway wallets are made (a
# keeper, and a payer with no tQDAY); their keys live only in this process and what's left is swept back.
# The agent's steps (6-7) sign with the agent's own key, read from Claude Desktop's config on a Mac or
# from AGENT_KEY. It is never printed. Without it, those steps are skipped.
set -euo pipefail
# Aevum charges 1 gwei; passing it (and a long RPC timeout) avoids eth_gasPrice, which can hang when the RPC is busy.

RPC=https://rpc-test.qday.info
DOOR=${AEVDOOR:?set AEVDOOR to the v2 contract}
CHECKOUT=${CHECKOUT:?set CHECKOUT}
ALLOW=${ALLOWANCE:-}
V1_CHECKOUT=0xa73F4fd8a2E66d8EA14E6A181aB21E96b064F705 # a contract the agent's owner never allowed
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

SIG="(address,bytes,uint32,address,uint256,uint256,uint256,uint64,bytes32)"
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
  local out; out=$(cast send "$@" "${who[@]}" --rpc-url "$RPC" --legacy --gas-price 1gwei --rpc-timeout 180 --json) || fail "cast send $*"
  python3 -c 'import json,sys; r=json.loads(sys.argv[1]); sys.exit(0 if r["status"] in ("0x1",1) else 1)' "$out" || fail "reverted: $*"
  python3 -c 'import json,sys; print(json.loads(sys.argv[1])["transactionHash"])' "$out"
}
# refused <auth...> -- <cast send args>: sent with a fixed gas limit so it is mined even though it
# reverts; fails unless it reverted. The failed transaction is the on-chain record of the refusal.
refused() {
  local who=() ; while [ "$1" != "--" ]; do who+=("$1"); shift; done; shift
  local out; out=$(cast send "$@" "${who[@]}" --rpc-url "$RPC" --legacy --gas-price 1gwei --rpc-timeout 180 --gas-limit 400000 --json 2>/dev/null) || fail "could not send: $*"
  python3 -c 'import json,sys; r=json.loads(sys.argv[1]); sys.exit(0 if r["status"] in ("0x0",0) else 1)' "$out" || fail "expected a refusal: $*"
  python3 -c 'import json,sys; print(json.loads(sys.argv[1])["transactionHash"])' "$out"
}
topic_in() { cast receipt "$1" --rpc-url "$RPC" --json | python3 -c 'import json,sys; t=sys.argv[1].lower(); print(any(l["topics"][0].lower()==t for l in json.load(sys.stdin)["logs"]))' "$2"; }
# intent <orderId> <price> <fee> <expiry> [checkout]: pays exactly price; min = max = price + fee
intent() { local t=${5:-$CHECKOUT}; echo "($t,$(cast calldata 'pay(bytes32,uint256)' "$1" "$2"),4294967295,$ME,$(( $2 + $3 )),$(( $2 + $3 )),$3,$4,$1)"; }
address_of() { cast call "$DOOR" "addressOf($SIG)(address)" "$1" --rpc-url "$RPC"; }

ME=$(cast wallet address "${AUTH[@]}")
CHAIN=$(cast chain-id --rpc-url "$RPC")
[ "$CHAIN" = "44005" ] || [ "${ALLOW_FORK:-}" = "1" ] || fail "not Aevum testnet (chain $CHAIN)"
[ "$(cast call "$DOOR" 'TOKEN()(address)' --rpc-url "$RPC")" = "$TUSD8" ] || fail "no Aevdoor at $DOOR"
echo "Aevdoor $DOOR, Checkout $CHECKOUT, account $ME on chain $CHAIN"
echo "  $(bal "$ME") tUSD8 units, $(cast balance "$ME" --rpc-url "$RPC" --ether) tQDAY"
[ "$(bal "$ME")" -ge 900000 ] || fail "need at least 0.9 tUSD8"
TS=$(now)

echo "   throwaway keeper wallet (lands deposits, earns the fee)"
KJ=$(cast wallet new --json); K=$(echo "$KJ" | python3 -c 'import json,sys;print(json.load(sys.stdin)[0]["address"])'); KK=$(echo "$KJ" | python3 -c 'import json,sys;print(json.load(sys.stdin)[0]["private_key"])')
send "${AUTH[@]}" -- "$K" --value 0.006ether >/dev/null

echo "1. A plain transfer to an Aevdoor address pays the order"
O1=$(cast keccak "aevdoor-v2-order-1-$TS"); I1=$(intent "$O1" 200000 10000 $((TS + 604800))); A1=$(address_of "$I1")
H=$(send "${AUTH[@]}" -- "$DOOR" "announce($SIG)" "$I1"); row "1a" "Payment link announced: order 1, 0.20 tUSD8, delivery fee 0.01, address \`$A1\`" "$H"
H=$(send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$A1" 250000); row "1b" "A plain transfer of 0.25 tUSD8 to the deposit address (0.04 more than due)" "$H"
K0=$(bal "$K")
H=$(send --private-key "$KK" -- "$DOOR" "land($SIG)" "$I1" --gas-limit 1500000)
[ "$(paid "$O1")" = "true" ] || fail "order 1 not paid"; [ "$(topic_in "$H" "$LANDED")" = "True" ] || fail "no Landed event"
[ $(( $(bal "$K") - K0 )) -eq 10000 ] || fail "keeper fee"; [ "$(bal "$A1")" = "0" ] || fail "money left at the address"
row "1c" "Landed: the Checkout marks order 1 paid with exactly 0.20, 0.04 goes back to the refund address, the keeper earns 0.01" "$H"
[ "$(cast code "$A1" --rpc-url "$RPC")" = "0x" ] || fail "lander code left"

echo "2. The same address paid again: it comes back"
H=$(send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$A1" 210000); row "2a" "The same address paid again by mistake (0.21 tUSD8)" "$H"
H=$(send --private-key "$KK" -- "$DOOR" "land($SIG)" "$I1" --gas-limit 1500000)
[ "$(topic_in "$H" "$BOUNCED")" = "True" ] || fail "expected Bounced"; [ "$(bal "$A1")" = "0" ] || fail "money left at the address"
row "2b" "Same address, later transaction: the Checkout refuses a second payment, so 0.20 goes back (the address was reused)" "$H"

echo "3. Gasless: a wallet with no tQDAY pays by signing once"
PJ=$(cast wallet new --json); P=$(echo "$PJ" | python3 -c 'import json,sys;print(json.load(sys.stdin)[0]["address"])'); PK=$(echo "$PJ" | python3 -c 'import json,sys;print(json.load(sys.stdin)[0]["private_key"])')
send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$P" 210000 >/dev/null
O2=$(cast keccak "aevdoor-v2-order-2-$TS"); I2=$(intent "$O2" 200000 10000 $((TS + 604800))); A2=$(address_of "$I2")
NONCE=$(cast keccak "$(cast abi-encode 'f(bytes32,uint256)' "$(cast call "$DOOR" "intentHash($SIG)(bytes32)" "$I2" --rpc-url "$RPC")" 1)")
VB=$(( $(now) + 3600 ))
TD=$(mktemp)
python3 - "$TD" "$TUSD8" "$P" "$A2" "$VB" "$NONCE" "$CHAIN" <<'PY'
import json, sys
path, token, frm, to, vb, nonce, chain = sys.argv[1:]
json.dump({
  "types": {
    "EIP712Domain": [{"name": "name", "type": "string"}, {"name": "version", "type": "string"}, {"name": "chainId", "type": "uint256"}, {"name": "verifyingContract", "type": "address"}],
    "TransferWithAuthorization": [{"name": "from", "type": "address"}, {"name": "to", "type": "address"}, {"name": "value", "type": "uint256"}, {"name": "validAfter", "type": "uint256"}, {"name": "validBefore", "type": "uint256"}, {"name": "nonce", "type": "bytes32"}],
  },
  "primaryType": "TransferWithAuthorization",
  "domain": {"name": "tUSD8", "version": "2", "chainId": int(chain), "verifyingContract": token},
  "message": {"from": frm, "to": to, "value": "210000", "validAfter": "0", "validBefore": vb, "nonce": nonce},
}, open(path, "w"))
PY
S=$(cast wallet sign --data --from-file "$TD" --private-key "$PK"); rm -f "$TD"
R=0x${S:2:64}; SS=0x${S:66:64}; V=$((16#${S:130:2}))
[ "$(cast balance "$P" --rpc-url "$RPC")" = "0" ] || fail "payer should hold no tQDAY"
H=$(send "${AUTH[@]}" -- $TUSD8 'transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)' "$P" "$A2" 210000 0 "$VB" "$NONCE" "$V" "$R" "$SS")
row "3a" "Gasless: a wallet holding no tQDAY signed one EIP-3009 message; it was submitted for it, 0.21 tUSD8 to the deposit address" "$H"
H=$(send --private-key "$KK" -- "$DOOR" "land($SIG)" "$I2" --gas-limit 1500000)
[ "$(paid "$O2")" = "true" ] || fail "order 2 not paid"; [ "$(cast balance "$P" --rpc-url "$RPC")" = "0" ] || fail "payer spent gas"
row "3b" "Landed: order 2 paid; the payer never held tQDAY" "$H"

echo "4. An expired link refunds instead of paying"
O3=$(cast keccak "aevdoor-v2-order-3-$TS"); EXP=$(( $(now) + 40 )); I3=$(intent "$O3" 200000 10000 $EXP); A3=$(address_of "$I3")
H=$(send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$A3" 100000); row "4a" "0.10 tUSD8 sent to a link that expires 40 seconds later" "$H"
while [ "$(now)" -le "$EXP" ]; do sleep 5; done
H=$(send --private-key "$KK" -- "$DOOR" "land($SIG)" "$I3" --gas-limit 1500000)
[ "$(topic_in "$H" "$BOUNCED")" = "True" ] || fail "expected Bounced"; [ "$(paid "$O3")" = "false" ] || fail "expired order paid"
row "4b" "After expiry: returned to the refund address, the Checkout was never called" "$H"

echo "5. The refund address cancels"
O4=$(cast keccak "aevdoor-v2-order-4-$TS"); I4=$(intent "$O4" 200000 10000 $((TS + 604800))); A4=$(address_of "$I4")
H=$(send "${AUTH[@]}" -- $TUSD8 'transfer(address,uint256)' "$A4" 50000); row "5a" "0.05 tUSD8 sent, below the 0.21 minimum, so it waits" "$H"
H=$(send "${AUTH[@]}" -- "$DOOR" "cancel($SIG)" "$I4")
[ "$(topic_in "$H" "$BOUNCED")" = "True" ] || fail "expected Bounced"; [ "$(bal "$A4")" = "0" ] || fail "money left"
row "5b" "Cancelled by the refund address: all 0.05 back, no fee" "$H"

# ---------------------------------------------------------------- the agent's on-chain allowance
AK=${AGENT_KEY:-}
CFG="$HOME/Library/Application Support/Claude/claude_desktop_config.json"
if [ -z "$AK" ] && [ -f "$CFG" ]; then
  AK=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["mcpServers"]["aevdoor"]["env"]["AGENT_PRIVATE_KEY"])' "$CFG" 2>/dev/null || true)
fi
if [ -n "$ALLOW" ] && [ -n "$AK" ]; then
  AGENT=$(cast wallet address --private-key "$AK")
  [ "$(cast call "$ALLOW" 'agent()(address)' --rpc-url "$RPC")" = "$AGENT" ] || fail "the allowance's agent isn't $AGENT"
  echo "6. The agent pays through its on-chain allowance (agent $AGENT)"
  O5=$(cast keccak "aevdoor-v2-agent-5-$TS"); I5=$(intent "$O5" 200000 10000 $((TS + 604800))); A5=$(address_of "$I5")
  H=$(send --private-key "$AK" -- "$ALLOW" "pay($SIG,uint256)" "$I5" 210000)
  row "6a" "The agent pays order 5 from its allowance: 0.21 tUSD8 to the deposit address, announced, inside its 0.50 per-payment cap" "$H"
  H=$(send --private-key "$KK" -- "$DOOR" "land($SIG)" "$I5" --gas-limit 1500000)
  [ "$(paid "$O5")" = "true" ] || fail "order 5 not paid"
  row "6b" "Delivered: order 5 paid; the agent's key never held the money" "$H"

  echo "7. The allowance refuses, on chain"
  O6=$(cast keccak "aevdoor-v2-agent-6-$TS"); I6=$(intent "$O6" 200000 10000 $((TS + 604800)) "$V1_CHECKOUT")
  H=$(refused --private-key "$AK" -- "$ALLOW" "pay($SIG,uint256)" "$I6" 210000)
  row "7a" "Refused on chain: the agent tries to pay a contract its owner never allowed (TargetNotAllowed)" "$H"
  O7=$(cast keccak "aevdoor-v2-agent-7-$TS"); I7=$(intent "$O7" 600000 10000 $((TS + 604800)))
  H=$(refused --private-key "$AK" -- "$ALLOW" "pay($SIG,uint256)" "$I7" 610000)
  row "7b" "Refused on chain: 0.61 tUSD8 is over the agent's 0.50 per-payment cap (OverPerPayment)" "$H"
  H=$(send "${AUTH[@]}" -- "$ALLOW" 'revoke()')
  row "7c" "The owner revokes the agent in one call" "$H"
  O8=$(cast keccak "aevdoor-v2-agent-8-$TS"); I8=$(intent "$O8" 100000 10000 $((TS + 604800)))
  H=$(refused --private-key "$AK" -- "$ALLOW" "pay($SIG,uint256)" "$I8" 110000)
  row "7d" "Refused on chain: after the revoke, the agent can't pay at all (NotAgent)" "$H"
  PP=$(cast call "$ALLOW" 'perPayment()(uint256)' --rpc-url "$RPC" | awk '{print $1}')
  PD=$(cast call "$ALLOW" 'perDay()(uint256)' --rpc-url "$RPC" | awk '{print $1}')
  EX=$(cast call "$ALLOW" 'expiresAt()(uint64)' --rpc-url "$RPC" | awk '{print $1}')
  H=$(send "${AUTH[@]}" -- "$ALLOW" 'setLimits(address,uint256,uint256,uint64)' "$AGENT" "$PP" "$PD" "$EX")
  row "7e" "The owner gives the agent back the same limits" "$H"
else
  echo "6-7. skipped: set ALLOWANCE, and AGENT_KEY or Claude Desktop's config, to include the agent"
fi

echo "   sweeping the throwaway keeper's fees and tQDAY back"
KB=$(bal "$K"); [ "$KB" -gt 0 ] && send --private-key "$KK" -- $TUSD8 'transfer(address,uint256)' "$ME" "$KB" >/dev/null
GP=1000000000; LEFT=$(cast balance "$K" --rpc-url "$RPC"); FEE=$((GP * 21000))
[ "$LEFT" -gt "$FEE" ] && send --private-key "$KK" -- "$ME" --value $((LEFT - FEE)) --gas-limit 21000 >/dev/null || true
[ "$(bal "$DOOR")" = "0" ] || fail "Aevdoor holds tUSD8 after the run"

OUT="live-run-v2-$TS.md"
{
  echo "| Step | What happened | Transaction |"
  echo "| --- | --- | --- |"
  printf '%s\n' "${ROWS[@]}"
} | tee "$OUT"
echo
echo "All steps passed. Table saved to $OUT. Aevdoor holds nothing."
