import { createPublicClient, createWalletClient, custom, http, getAddress, formatUnits, parseUnits } from "viem";
import { aevum, AEVUM } from "aevdoor";
import { config } from "./config.js";

export const publicClient = createPublicClient({ chain: aevum, transport: http(config.rpc ?? AEVUM.rpcUrl) });

export const erc20Abi = [
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "who", type: "address" }], outputs: [{ type: "uint256" }] },
];

export const tusd8 = (v) => `${formatUnits(BigInt(v), AEVUM.tokenDecimals)} tUSD8`;
export const parseTusd8 = (s) => parseUnits(String(s).trim(), AEVUM.tokenDecimals);
export const explorerTx = (h) => `${AEVUM.explorer}/tx/${h}`;
export const explorerAddress = (a) => `${AEVUM.explorer}/address/${a}`;

/** Connects the browser wallet (MetaMask, Rabby, ...) and puts it on Aevum testnet. */
export async function connectWallet() {
  const eth = window.ethereum;
  if (!eth) throw new Error("No browser wallet found. Install MetaMask or Rabby, or pay from any wallet with the address above.");
  const [account] = await eth.request({ method: "eth_requestAccounts" });
  const want = `0x${AEVUM.chainId.toString(16)}`;
  if ((await eth.request({ method: "eth_chainId" })) !== want) {
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] });
    } catch (e) {
      if (e?.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
      await eth.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: want,
            chainName: "QDay Aevum Testnet",
            nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
            rpcUrls: [AEVUM.rpcUrl],
            blockExplorerUrls: [AEVUM.explorer],
          },
        ],
      });
    }
  }
  return createWalletClient({ account: getAddress(account), chain: aevum, transport: custom(eth) });
}

/** Sends a contract call from the browser wallet as a legacy transaction, the way Aevum's tooling does. */
export async function send(wallet, request) {
  const gasPrice = await publicClient.getGasPrice();
  const hash = await wallet.writeContract({ ...request, account: wallet.account, chain: aevum, type: "legacy", gasPrice });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`The transaction failed on chain: ${hash}`);
  return hash;
}

/** A wallet error in plain words. */
export function plain(e) {
  if (e?.code === 4001 || /rejected|denied/i.test(e?.message ?? "")) return "You cancelled it in your wallet. Nothing was sent.";
  if (/insufficient funds/i.test(e?.message ?? "")) return "This wallet has no tQDAY for gas. Use “Pay without gas” instead, or get tQDAY from the QDay faucet.";
  return e?.shortMessage ?? e?.message ?? String(e);
}
