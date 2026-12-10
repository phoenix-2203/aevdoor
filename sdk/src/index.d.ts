import type { Abi, Address, Chain, Hex, PublicClient, WalletClient, TypedDataDefinition } from "viem";

export declare const aevdoorAbi: Abi;
export declare const checkoutAbi: Abi;
export declare const tokenTransferWithAuthorizationAbi: Abi;
export declare const LANDER_CODE_HASH: Hex;
export declare const NO_AMOUNT: 4294967295;
export declare const aevum: Chain;
export declare const AEVUM: Readonly<{
  chainId: 44005;
  rpcUrl: string;
  explorer: string;
  token: Address;
  tokenSymbol: "tUSD8";
  tokenDecimals: 6;
  maxLogRange: bigint;
}>;

/** Matches Aevdoor.Intent. Amounts are in tUSD8 base units (6 decimals). */
export interface Intent {
  target: Address;
  callData: Hex;
  amountOffset: number;
  refundTo: Address;
  minAmount: bigint;
  maxAmount: bigint;
  keeperFee: bigint;
  expiry: bigint;
  ref: Hex;
}
export type IntentInput = Omit<Intent, "minAmount" | "maxAmount" | "keeperFee" | "expiry" | "ref" | "amountOffset"> & {
  amountOffset: number | bigint;
  minAmount: bigint | number | string;
  maxAmount?: bigint | number | string;
  keeperFee: bigint | number | string;
  expiry: bigint | number | string;
  ref?: Hex;
};

export declare function normalizeIntent(intent: IntentInput): Intent;
export declare function encodeIntent(intent: IntentInput): Hex;
export declare function decodeIntent(data: Hex): Intent;
export declare function intentHash(intent: IntentInput): Hex;
export declare function depositAddress(p: { factory: Address; intent: IntentInput; landerCodeHash?: Hex }): Address;
export declare function validateIntent(intent: IntentInput, opts?: { factory?: Address; token?: Address; landerCodeHash?: Hex }): string[];
export declare function amountOffsetForArg(argIndex: number): number;
export declare function checkoutIntent(p: {
  checkout: Address;
  orderId: Hex;
  price: bigint | number | string;
  refundTo: Address;
  keeperFee?: bigint | number | string;
  expiry: bigint | number | string;
  ref?: Hex;
}): Intent;
export declare function callIntent(p: {
  target: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
  amountArg?: number;
  refundTo: Address;
  minAmount: bigint | number | string;
  maxAmount?: bigint | number | string;
  keeperFee?: bigint | number | string;
  expiry: bigint | number | string;
  ref?: Hex;
}): Intent;

export type CallDescription =
  | { kind: "checkout.pay"; orderId: Hex; amount: bigint; exact: boolean }
  | { kind: "call"; selector: Hex };
export declare function describeCall(intent: IntentInput): CallDescription;
export declare function explain(intent: IntentInput, opts?: { labels?: Record<Address, string> }): string;
export declare function verifyDepositAddress(p: {
  factory: Address;
  intent: IntentInput;
  address: string;
  expect?: { target?: Address; allowedTargets?: Address[]; refundTo?: Address; orderId?: Hex; maxAmount?: bigint; maxKeeperFee?: bigint };
  landerCodeHash?: Hex;
  now?: number | bigint;
}): { ok: boolean; address?: Address; problems: string[]; explanation?: string };

export declare function intentToParam(intent: IntentInput): string;
export declare function intentFromParam(param: string): Intent;

export declare function readLanderCodeHash(client: PublicClient, factory: Address): Promise<Hex>;
export declare function readStatus(client: PublicClient, factory: Address, intent: IntentInput): Promise<{ waiting: bigint; expired: boolean; ready: boolean }>;
export declare function land(wallet: WalletClient, factory: Address, intent: IntentInput, opts?: object): Promise<Hex>;
export declare function cancel(wallet: WalletClient, factory: Address, intent: IntentInput, opts?: object): Promise<Hex>;
export declare function announce(wallet: WalletClient, factory: Address, intent: IntentInput, opts?: object): Promise<Hex>;
export declare function getLogsChunked(client: PublicClient, p: { address: Address; event: unknown; args?: unknown; fromBlock: bigint | number; toBlock?: bigint; step?: bigint }): Promise<unknown[]>;
export declare function gaslessTransferTypedData(p: {
  from: Address;
  intent: IntentInput;
  factory: Address;
  value: bigint | number | string;
  validAfter?: bigint;
  validBefore: bigint | number | string;
  salt?: bigint;
  landerCodeHash?: Hex;
}): TypedDataDefinition;
export { toHex } from "viem";

export declare const REVIEW_RULE: string;
