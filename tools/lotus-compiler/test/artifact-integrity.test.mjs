const testRates = { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 546n };
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1";
import { COMPILER_VERSION } from "../dist/version.js";
import { compileContract, verifyArtifactSource } from "../dist/generic.js";
import { assertContractArtifact } from "../dist/call-runtime.js";
import { hex, unhex } from "../dist/compiler.js";
import { prepareTransactionCall } from "../dist/transaction-runtime.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const key = (n) => hex(schnorr.getPublicKey(unhex(n.toString(16).padStart(64, "0"))));
const source = `contract Htlc<recipient: PublicKey, sender: PublicKey, digest: Bytes32, refundHeight: Int> {
  function claim(signature: Signature, preimage: Bytes32) { require(sha256(preimage) == digest); require(checksig(signature, recipient)); }
  function refund(signature: Signature) { require(check_lock(1, refundHeight)); require(checksig(signature, sender)); }
}`;
const bindings = { Htlc: { recipient: key(1), sender: key(2), digest: "11".repeat(32), refundHeight: "100" } };
const htlc = compileContract(source, { contract: "Htlc", bindings });

test("artifacts record the compiler, its version, edition and optimizer", () => {
  assert.deepEqual(htlc.compiler, { name: pkg.name, version: pkg.version, edition: "2026.2", optimizerVersion: "v1" });
  const plain = compileContract(source, { contract: "Htlc", bindings, optimize: false });
  assert.equal(plain.compiler.optimizerVersion, "none");
  assert.notEqual(plain.policy.root, htlc.policy.root);
  assert.equal(compileContract(source, { contract: "Htlc", bindings, optimizerVersion: "none" }).compiler.optimizerVersion, "none");
});

test("artifacts carry the source and options that reproduce them", () => {
  assert.equal(htlc.source.text, source);
  assert.deepEqual(htlc.source.bindings, { Htlc: { recipient: key(1), sender: key(2), digest: "11".repeat(32), refundHeight: "100" } });
  assertContractArtifact(htlc);
});

const plan = (artifact) => prepareTransactionCall({
  profile: "P01-P02-P03-candidate-2026-10-14", chainId: "44".repeat(32),
  fee: { parameters: testRates },
  inputs: [{ kind: "spend", prevTxid: "11".repeat(32), prevIndex: 0, sequence: 0xffffffff, pathIndex: 0,
    coin: { flags: 0, value: 100_000n, branches: [htlc.policy.root], paths: [[0]] },
    witnesses: [{ artifact, methodName: "claim", args: { signature: null, preimage: new Uint8Array(32) } }] }],
  outputs: [{ flags: 0, value: 98_000n, branches: [htlc.policy.root], paths: [[0]] }],
});

test("a changed script is refused at run time: it no longer gives the root the coin commits to", () => {
  plan(htlc);
  const script = structuredClone(htlc);
  script.methods[0].scriptHex = script.methods[0].scriptHex.replace(/b8/, "b9");
  assert.throws(() => plan(script), /method proof or root mismatch/);
  // With the tree made right again the file is consistent, but its root is not in the coin.
  const other = compileContract(source, { contract: "Htlc", bindings: { Htlc: { ...bindings.Htlc, recipient: key(3) } } });
  assert.notEqual(other.policy.root, htlc.policy.root);
  assertContractArtifact(other);
  assert.throws(() => plan(other), /branch|root/i);
});

test("the runtimes take a file of any compiler version, with or without source", () => {
  const old = structuredClone(htlc);
  old.compiler.version = "0.5.0";
  plan(old);
  verifyArtifactSource(old);
  const bare = structuredClone(htlc);
  delete bare.source;
  plan(bare);
  assert.throws(() => verifyArtifactSource(bare), /artifact has no source/);
});

test("verifyArtifactSource compares everything but the compiler version with the source", () => {
  for (const [mutate, message] of [
    [(a) => { a.bindings[0].value = key(3); }, /does not match its source: bindings$/],
    [(a) => { a.methods.find((m) => m.name === "claim").args.reverse(); }, /does not match its source: methods$/],
    [(a) => { a.source.bindings.Htlc.recipient = key(3); a.bindings[0].value = key(3); }, /does not match its source/],
    [(a) => { a.compiler.optimizerVersion = "none"; }, /does not match its source/],
    [(a) => { a.constructor.reverse(); a.bindings.reverse(); }, /does not match its source: constructor$/],
    [(a) => { a.methods[0].staticResources.scriptBytes++; }, /does not match its source: methods$/],
  ]) {
    const changed = structuredClone(htlc);
    mutate(changed);
    assert.throws(() => verifyArtifactSource(changed), message);
  }
  // When another compiler built the file, its version may be the reason.
  const old = structuredClone(htlc);
  old.compiler.version = "0.5.0";
  old.methods[0].staticResources.scriptBytes++;
  assert.throws(() => verifyArtifactSource(old), (error) =>
    error.message === `artifact does not match its source: methods (built by compiler 0.5.0, checked with ${COMPILER_VERSION})`);
});
