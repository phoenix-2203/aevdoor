#!/usr/bin/env node
// Fails if bytecode compiled from src/ contains an opcode that Aevum (Shanghai EVM) doesn't have.
// A contract compiled for Cancun deploys fine on Aevum and then reverts with "invalid opcode" when that
// path runs, so this check runs on every build in CI.
// Usage: node tools/check-shanghai.mjs [out]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const CANCUN = new Map([
  [0x49, "BLOBHASH"],
  [0x4a, "BLOBBASEFEE"],
  [0x5c, "TLOAD"],
  [0x5d, "TSTORE"],
  [0x5e, "MCOPY"],
]);
const outDir = process.argv[2] ?? "out";

function walk(dir, found = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, found);
    else if (name.endsWith(".json")) found.push(p);
  }
  return found;
}

// The code part of a blob: everything before its trailing CBOR metadata.
function codeEnd(code) {
  if (code.length < 2) return code.length;
  const metadataLength = code.readUInt16BE(code.length - 2) + 2;
  return metadataLength < code.length ? code.length - metadataLength : code.length;
}

// Steps through instructions, skipping PUSH1..PUSH32 immediates, the blob's own metadata tail, and
// any byte ranges in `skip` (other contracts' bytecode embedded as data, which is checked on its own:
// e.g. the runtime inside creation code, or a contract created with `new`). Without the skip, the
// metadata hash of an embedded blob is read as instructions and can look like a Cancun opcode.
function cancunOpcodes(code, skip) {
  const end = codeEnd(code);
  const hits = [];
  for (let pc = 0; pc < end; pc++) {
    const range = skip.find(([from, to]) => pc >= from && pc < to);
    if (range) {
      pc = range[1] - 1;
      continue;
    }
    const op = code[pc];
    if (CANCUN.has(op)) hits.push(`${CANCUN.get(op)} at ${pc}`);
    if (op >= 0x60 && op <= 0x7f) pc += op - 0x5f;
  }
  return hits;
}

function embeddedRanges(code, blobs) {
  const ranges = [];
  for (const blob of blobs) {
    if (blob.length === 0 || blob.length >= code.length) continue;
    for (let at = code.indexOf(blob); at !== -1; at = code.indexOf(blob, at + 1)) {
      ranges.push([at, at + blob.length]);
    }
  }
  return ranges;
}

const blobs = [];
for (const file of walk(outDir)) {
  const artifact = JSON.parse(readFileSync(file, "utf8"));
  const source = Object.keys(artifact.metadata?.settings?.compilationTarget ?? {})[0] ?? "";
  if (!source.startsWith("src/")) continue;
  const name = Object.values(artifact.metadata.settings.compilationTarget)[0];
  for (const [kind, hex] of [
    ["creation", artifact.bytecode?.object],
    ["runtime", artifact.deployedBytecode?.object],
  ]) {
    if (!hex || hex === "0x") continue;
    blobs.push({ label: `${source}:${name} (${kind})`, code: Buffer.from(hex.replace(/^0x/, ""), "hex") });
  }
}

let checked = 0;
let bad = 0;
for (const { label, code } of blobs) {
  checked++;
  const others = blobs.filter((b) => b.code !== code).map((b) => b.code);
  const hits = cancunOpcodes(code, embeddedRanges(code, others));
  if (hits.length) {
    bad++;
    console.error(`x ${label}: ${hits.join(", ")}`);
  }
}
if (checked === 0) {
  console.error(`No artifacts from src/ in ${outDir}. Run forge build first.`);
  process.exit(1);
}
if (bad) process.exit(1);
console.log(`ok: ${checked} bytecode blobs from src/ are Shanghai-safe`);
