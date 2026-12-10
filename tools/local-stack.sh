#!/usr/bin/env bash
# Runs the whole thing locally against a fork of Aevum testnet with the real tUSD8: anvil (Shanghai),
# Aevdoor and the starter kit's Checkout, a funded payer, the keeper, and the built website.
# Prints the site URL with every override it needs. Ctrl-C stops everything.
#
# Usage: tools/local-stack.sh            (needs foundry and node; run `npm ci` in sdk/, keeper/, web/ first)
# Fork only: it impersonates a tUSD8 holder inside the local fork. Nothing touches the real chain.
set -euo pipefail
cd "$(dirname "$0")/.."
ANVIL_PORT=${ANVIL_PORT:-8650}
KEEPER_PORT=${KEEPER_PORT:-8787}
WEB_PORT=${WEB_PORT:-4173}
RPC=http://127.0.0.1:$ANVIL_PORT
TUSD8=0x456569838f1d43009A91ebA4263147Afd7233483
HOLDER=0x4551B2a3dE4F43e6613E23edf798Ab4FB0211564
DEPLOYER_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 # anvil public dev keys
KEEPER_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
PAYER=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC # anvil dev account 2
MERCHANT=0x000000000000000000000000000000000000bEEF

PIDS=()
trap 'kill "${PIDS[@]}" 2>/dev/null' EXIT
anvil --fork-url https://rpc-test.qday.info --hardfork shanghai --port "$ANVIL_PORT" --silent &
PIDS+=($!)
for _ in $(seq 1 60); do cast chain-id --rpc-url $RPC >/dev/null 2>&1 && break; sleep 0.5; done

deploy() { forge create "$1" --rpc-url $RPC --private-key $DEPLOYER_KEY --broadcast --legacy --constructor-args "${@:2}" | awk '/Deployed to:/{print $3}'; }
DOOR=$(deploy src/Aevdoor.sol:Aevdoor $TUSD8)
CHECKOUT=$(deploy test/external/Checkout.sol:Checkout $TUSD8 $MERCHANT)
FROM=$(cast block-number --rpc-url $RPC)
cast rpc anvil_impersonateAccount $HOLDER --rpc-url $RPC >/dev/null
cast rpc anvil_setBalance $HOLDER 0x56BC75E2D63100000 --rpc-url $RPC >/dev/null
cast send $TUSD8 "transfer(address,uint256)" $PAYER 100000000 --from $HOLDER --unlocked --rpc-url $RPC --legacy >/dev/null

(cd keeper && RPC_URL=$RPC AEVDOOR=$DOOR FROM_BLOCK=$FROM KEEPER_PRIVATE_KEY=$KEEPER_KEY PORT=$KEEPER_PORT STATE_PATH=/tmp/aevdoor-local-keeper.json POLL_MS=1500 node src/index.js) &
PIDS+=($!)
(cd web && npx vite preview --port "$WEB_PORT" --strictPort >/dev/null 2>&1) &
PIDS+=($!)
sleep 2

echo "AEVDOOR=$DOOR"
echo "CHECKOUT=$CHECKOUT"
echo "FROM_BLOCK=$FROM"
echo "PAYER=$PAYER (100 tUSD8, anvil dev key 2)"
echo "SITE=http://127.0.0.1:$WEB_PORT/?door=$DOOR&from=$FROM&checkout=$CHECKOUT&keeper=http://127.0.0.1:$KEEPER_PORT&rpc=$RPC"
wait
