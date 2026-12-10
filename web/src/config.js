import { getAddress, isAddress } from "viem";

// Deployment on Aevum testnet. Filled in after `forge script script/Deploy.s.sol`; any value can be
// overridden in the URL (?door=, ?from=, ?keeper=, ?checkout=, ?rpc=) to point the site at another
// deployment, such as a local fork of Aevum for testing.
// Paused between v1 (0xF2FD...2Ae8, whose intents have no maxAmount) and v2: this build encodes v2
// intents, so it must not make or pay links against v1. Filled in with v2 once it is deployed.
const DEPLOYED = {
  aevdoor: "",
  fromBlock: "0",
  checkout: "",
  keeper: "",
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
