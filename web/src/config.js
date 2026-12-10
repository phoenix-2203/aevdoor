import { getAddress, isAddress } from "viem";

// Deployment on Aevum testnet. Filled in after `forge script script/Deploy.s.sol`; any value can be
// overridden in the URL (?door=, ?from=, ?keeper=, ?checkout=, ?rpc=) to point the site at another
// deployment, such as a local fork of Aevum for testing.
const DEPLOYED = {
  aevdoor: "0xF2FDb8800D428A6d713B03c500C7338C12c82Ae8", // deploy tx 0xa59f352f...a963
  fromBlock: "5345785",
  checkout: "0xa73F4fd8a2E66d8EA14E6A181aB21E96b064F705", // the starter kit's Checkout, demo merchant
  keeper: "https://aevdoor.duckdns.org/api",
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
