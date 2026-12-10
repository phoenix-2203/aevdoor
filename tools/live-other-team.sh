#!/usr/bin/env bash
# Pays another team's live contract through Aevdoor, without any change to it: InvoiceLink
# (https://github.com/gempal007/invoicelink, deployed on Aevum testnet at 0xF34b...2da0).
# Its createInvoice is open to anyone (the caller becomes the merchant) and pay(bytes32) settles by
# invoice id, so a plain tUSD8 transfer to an Aevdoor address can pay it.
#
#   tools/live-other-team.sh --account aevdoor-deployer            # asks for the keystore password once
#   tools/live-other-team.sh --private-key 0x... --rpc http://127.0.0.1:8545
#
# Needs about 0.2 tUSD8; the invoice's 0.15 is paid to the same account (it is the merchant).
set -euo pipefail
# Aevum charges 1 gwei; passing it (and a long RPC timeout) avoids eth_gasPrice, which can hang when the RPC is busy.
RPC=https://rpc-test.qday.info
DOOR=${AEVDOOR:?set AEVDOOR to the v2 contract}
INVOICELINK=0xF34b15038D3235BA70E2Da10697E1BFAc4eA2da0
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
  PWFILE=$(mktemp); chmod 600 "$PWFILE"; trap 'rm -f "$PWFILE"' EXIT
  read -rsp "Keystore password for $ACCOUNT: " PW && echo; printf '%s' "$PW" > "$PWFILE"; unset PW
  AUTH=(--account "$ACCOUNT" --password-file "$PWFILE")
fi
[ ${#AUTH[@]} -gt 0 ] || { echo "pass --account <keystore> or --private-key" >&2; exit 1; }
fail() { echo "FAIL: $*" >&2; exit 1; }
send() {
  local out; out=$(cast send "$@" "${AUTH[@]}" --rpc-url "$RPC" --legacy --gas-price 1gwei --rpc-timeout 180 --json) || fail "cast send $*"
  python3 -c 'import json,sys; r=json.loads(sys.argv[1]); sys.exit(0 if r["status"] in ("0x1",1) else 1)' "$out" || fail "reverted: $*"
  python3 -c 'import json,sys; print(json.loads(sys.argv[1])["transactionHash"])' "$out"
}
SIG="(address,bytes,uint32,address,uint256,uint256,uint256,uint64,bytes32)"
[ "$(cast chain-id --rpc-url "$RPC")" = "44005" ] || [ "${ALLOW_FORK:-}" = "1" ] || fail "not Aevum testnet"
[ "$(cast call $INVOICELINK 'token()(address)' --rpc-url "$RPC")" = "$TUSD8" ] || fail "InvoiceLink not found"
ME=$(cast wallet address "${AUTH[@]}")
NOW=$(cast block latest -f timestamp --rpc-url "$RPC")
INV=$(cast keccak "aevdoor-pays-invoicelink-$NOW")

H1=$(send $INVOICELINK 'createInvoice(bytes32,uint256,uint64)' "$INV" 150000 $((NOW + 86400)))
echo "  ok: invoice created on InvoiceLink for 0.15 tUSD8"
INTENT="($INVOICELINK,$(cast calldata 'pay(bytes32)' "$INV"),4294967295,$ME,160000,160000,10000,$((NOW + 86400)),$INV)"
A=$(cast call "$DOOR" "addressOf($SIG)(address)" "$INTENT" --rpc-url "$RPC")
H2=$(send $TUSD8 'transfer(address,uint256)' "$A" 160000)
echo "  ok: plain transfer of 0.16 tUSD8 to the Aevdoor address $A"
H3=$(send "$DOOR" "land($SIG)" "$INTENT" --gas-limit 1500000)
[ "$(cast call $INVOICELINK 'isPaid(bytes32)(bool)' "$INV" --rpc-url "$RPC")" = "true" ] || fail "InvoiceLink invoice not paid"
[ "$(cast call $TUSD8 'balanceOf(address)(uint256)' "$A" --rpc-url "$RPC" | awk '{print $1}')" = "0" ] || fail "money left at the address"
echo "  ok: InvoiceLink marks the invoice paid"
echo
echo "| Step | What happened | Transaction |"
echo "| --- | --- | --- |"
echo "| 8a | An invoice created on InvoiceLink, another team's live contract (0.15 tUSD8) | [\`${H1:0:10}…\`]($EXPLORER/tx/$H1) |"
echo "| 8b | A plain transfer of 0.16 tUSD8 to the Aevdoor address for it | [\`${H2:0:10}…\`]($EXPLORER/tx/$H2) |"
echo "| 8c | Landed: InvoiceLink marks the invoice paid, its code unchanged | [\`${H3:0:10}…\`]($EXPLORER/tx/$H3) |"
