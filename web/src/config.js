import { getAddress, isAddress } from "viem";

// Deployment on Aevum testnet. Filled in after `forge script script/Deploy.s.sol`; any value can be
// overridden in the URL (?door=, ?from=, ?keeper=, ?checkout=, ?rpc=) to point the site at another
// deployment, such as a local fork of Aevum for testing.
// Aevdoor v2 (intents carry maxAmount). v1 was 0xF2FD...2Ae8; this build doesn't make or pay v1 links.
const DEPLOYED = {
  aevdoor: "0xF173f2648bA53E11319bAF2bBd23331100e596AC", // deploy tx 0x55d17b99...4490, block 5361825
  fromBlock: "5361812",
  checkout: "0x10042f6A36562eD085495219C61939d644302286", // the starter kit's Checkout, unchanged; demo merchant
  keeper: "", // set once the delivery bot runs v2
};

const q = new URLSearchParams(location.search);
const addr = (v) => (v && isAddress(v, { strict: false }) ? getAddress(v) : undefined);

export const config = {
  aevdoor: addr(q.get("door")) ?? addr(DEPLOYED.aevdoor),
  fromBlock: BigInt(q.get("from") ?? DEPLOYED.fromBlock),
  checkout: addr(q.get("checkout")) ?? addr(DEPLOYED.checkout),
  keeper: (q.get("keeper") ?? DEPLOYED.keeper).replace(/\/$/, ""),
  rpc: q.get("rpc") ?? undefined,
};

/** Query-string overrides to carry into links the site makes, so a test deployment stays consistent. */
export function overrides() {
  const keep = new URLSearchParams();
  for (const k of ["door", "from", "keeper", "checkout", "rpc"]) if (q.get(k)) keep.set(k, q.get(k));
  return keep;
}
