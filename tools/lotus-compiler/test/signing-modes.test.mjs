const testRates = { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 546n };
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { schnorr } from "@noble/curves/secp256k1";
import { compileContract } from "../dist/generic.js";
import { hex, unhex } from "../dist/compiler.js";
import { finalizeTransactionCall, prepareTransactionCall } from "../dist/transaction-runtime.js";
import { pythonWith, referencePython } from "./support.mjs";

// P01: CHECKSIG takes a 64-byte signature (mode 00) or 64 bytes and a mode byte 01 or 02.
// An empty operand is a script error; a correctly sized invalid signature pushes false.
const here = dirname(fileURLToPath(import.meta.url));
const secret = (n) => unhex(n.toString(16).padStart(64, "0"));
const pub = (n) => hex(schnorr.getPublicKey(secret(n)));
const sign = (digest, n) => schnorr.sign(unhex(digest), secret(n), new Uint8Array(32));
const chainId = "66".repeat(32);
const threshold = compileContract(`contract Threshold<a: PublicKey, b: PublicKey, c: PublicKey> {
  function spend(sa: Signature, sb: Signature, sc: Signature) {
    n = 0;
    if (checksig(sa, a)) { n += 1; }
    if (checksig(sb, b)) { n += 1; }
    if (checksig(sc, c)) { n += 1; }
    require(n >= 2);
  } }`, { contract: "Threshold", bindings: { Threshold: { a: pub(3), b: pub(4), c: pub(5) } } });
const wallet = compileContract(
  "contract Wallet<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }",
  { contract: "Wallet", bindings: { Wallet: { owner: pub(6) } } });
const coin = (a, value) => ({ flags: 0, value, branches: [a.policy.root], paths: [[0]] });
const spend = (a, args, value, prevIndex = 0) => ({ kind: "spend", prevTxid: "11".repeat(32), prevIndex, sequence: 0xffffffff,
  coin: coin(a, value), pathIndex: 0, witnesses: [{ artifact: a, methodName: "spend", args }] });
const fee = { parameters: testRates, maxFeeAtoms: 1_000_000n };
const intent = (inputs, outputs) => ({ profile: wallet.target, chainId, fee, inputs, outputs });

function reference(t, final, plan, run) {
  const vm = referencePython(["coincurve", "blake3"]);
  if (!vm) { t.skip("set LOTUS_V2_REFERENCE and LOTUS_V2_PYTHON to check against the reference"); return undefined; }
  const coins = plan.intent.inputs.map((x) => (x.kind === "spend" ? x.coin : null));
  const input = JSON.stringify({ wire: hex(final.wire), chain: chainId, coins,
    messages: plan.requests.map((r) => [r.inputIndex, r.witnessIndex, r.mode, null]), run },
  (_, v) => (typeof v === "bigint" ? v.toString() : v));
  const p = spawnSync(vm.python, [join(here, "reference-signing.py")], { env: { ...process.env, PYTHONPATH: vm.reference }, input, encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr);
  return JSON.parse(p.stdout);
}

test("a k-of-n signer can abstain with 64 zero bytes, and the plan asks only the others", (t) => {
  const plan = prepareTransactionCall(intent([spend(threshold, { sa: null, sb: "ABSTAIN", sc: null }, 100_000n)],
    [coin(wallet, 90_000n)]));
  assert.deepEqual(plan.requests.map((r) => r.key), ["0:0:sa", "0:0:sc"]);
  assert.ok(plan.requests.every((r) => r.mode === 0 && r.signingMode === "FULL"));
  const final = finalizeTransactionCall(plan, { "0:0:sa": sign(plan.requests[0].digest, 3), "0:0:sc": sign(plan.requests[1].digest, 5) });
  assert.equal(final.wire.length, plan.projectedFullBytes);
  assert.ok(hex(final.wire).includes("40" + "00".repeat(64)), "the abstaining slot is 64 zero bytes");
  // A signature for an abstaining slot is refused, and an empty signature is never produced.
  assert.throws(() => finalizeTransactionCall(plan, { "0:0:sa": new Uint8Array(64), "0:0:sb": new Uint8Array(64), "0:0:sc": new Uint8Array(64) }),
    /signature slots mismatch/);
  assert.throws(() => finalizeTransactionCall(plan, { "0:0:sa": new Uint8Array(), "0:0:sc": new Uint8Array(64) }), /64-byte BIP340 signature/);
  const checked = reference(t, final, plan, [[0, 0]]);
  if (!checked) return;
  assert.deepEqual(checked.messages, plan.requests.map((r) => r.digest));
  assert.equal(checked.run[0].status, "accepted", JSON.stringify(checked.run[0]));
});

test("too few signers still fails in the reference VM", (t) => {
  const plan = prepareTransactionCall(intent([spend(threshold, { sa: null, sb: "ABSTAIN", sc: "ABSTAIN" }, 100_000n)],
    [coin(wallet, 90_000n)]));
  const final = finalizeTransactionCall(plan, { "0:0:sa": sign(plan.requests[0].digest, 3) });
  const checked = reference(t, final, plan, [[0, 0]]);
  if (checked) assert.equal(checked.run[0].status, "rejected");
});

test("signing modes 01 and 02 produce the P01 messages and 65-byte signatures", (t) => {
  const plan = prepareTransactionCall(intent([
    spend(wallet, { signature: "OWN_INPUT_ALL_OUTPUTS" }, 100_000n, 0),
    spend(wallet, { signature: "OWN_INPUT_ONE_OUTPUT" }, 50_000n, 1),
    spend(wallet, { signature: null }, 10_000n, 2),
  ], [coin(wallet, 90_000n), coin(wallet, 40_000n), coin(wallet, 20_000n)]));
  assert.deepEqual(plan.requests.map((r) => [r.mode, r.signingMode]),
    [[1, "OWN_INPUT_ALL_OUTPUTS"], [2, "OWN_INPUT_ONE_OUTPUT"], [0, "FULL"]]);
  assert.equal(new Set(plan.requests.map((r) => r.digest)).size, 3);
  const final = finalizeTransactionCall(plan, Object.fromEntries(plan.requests.map((r) => [r.key, sign(r.digest, 6)])));
  assert.equal(final.wire.length, plan.projectedFullBytes);
  const sig1 = hex(sign(plan.requests[0].digest, 6)), sig2 = hex(sign(plan.requests[1].digest, 6));
  assert.ok(hex(final.wire).includes("41" + sig1 + "01"));
  assert.ok(hex(final.wire).includes("41" + sig2 + "02"));
  // The signer passes the 64-byte BIP340 signature; the planner appends the mode byte.
  assert.throws(() => finalizeTransactionCall(plan, { ...Object.fromEntries(plan.requests.map((r) => [r.key, new Uint8Array(64)])),
    "0:0:signature": new Uint8Array(65) }), /64-byte BIP340 signature/);
  const checked = reference(t, final, plan, [[0, 0], [1, 0], [2, 0]]);
  if (!checked) return;
  assert.deepEqual(checked.messages, plan.requests.map((r) => r.digest));
  assert.deepEqual(checked.run.map((r) => r.status), ["accepted", "accepted", "accepted"], JSON.stringify(checked.run));
});

test("a mode 01 signature survives added inputs and outputs; mode 02 survives added outputs elsewhere", () => {
  const base = [spend(wallet, { signature: "OWN_INPUT_ALL_OUTPUTS" }, 100_000n, 0), spend(wallet, { signature: "OWN_INPUT_ONE_OUTPUT" }, 50_000n, 1)];
  const a = prepareTransactionCall(intent(base, [coin(wallet, 90_000n), coin(wallet, 40_000n)]));
  const b = prepareTransactionCall(intent([...base, spend(wallet, { signature: null }, 30_000n, 2)], [coin(wallet, 90_000n), coin(wallet, 40_000n)]));
  assert.equal(b.requests[0].digest, a.requests[0].digest);
  assert.equal(b.requests[1].digest, a.requests[1].digest);
  const c = prepareTransactionCall(intent(base, [coin(wallet, 90_000n), coin(wallet, 40_000n), coin(wallet, 5_000n)]));
  assert.notEqual(c.requests[0].digest, a.requests[0].digest);
  assert.equal(c.requests[1].digest, a.requests[1].digest);
});

test("partial modes are refused where P01 leaves them undefined", () => {
  // Mode 02 pairs input i with output i.
  assert.throws(() => prepareTransactionCall(intent([spend(wallet, { signature: null }, 100_000n, 0),
    spend(wallet, { signature: "OWN_INPUT_ONE_OUTPUT" }, 10_000n, 1)], [coin(wallet, 90_000n)])),
  /input 1 signs mode 02 but the transaction has no output 1/);
  assert.throws(() => prepareTransactionCall(intent([spend(wallet, { signature: "SINGLE" }, 100_000n)], [coin(wallet, 90_000n)])),
    /signature slot signature must be null, "FULL", "OWN_INPUT_ALL_OUTPUTS", "OWN_INPUT_ONE_OUTPUT" or "ABSTAIN"/);
  const issuer = compileContract(
    "token Issuer<owner: PublicKey> { function issue(amount: Amount, signature: Signature) { require(amount > 0); require(checksig(signature, owner)); } }",
    { contract: "Issuer", bindings: { Issuer: { owner: pub(6) } } });
  const mint = { kind: "mint", artifact: issuer, methodName: "issue", args: { signature: "OWN_INPUT_ALL_OUTPUTS" } };
  assert.throws(() => prepareTransactionCall(intent([spend(wallet, { signature: null }, 100_000n), mint],
    [{ flags: 1, value: 5n, tokenId: issuer.policy.root, branches: [wallet.policy.root], paths: [[0]] }, coin(wallet, 90_000n)])),
  /modes 01 and 02 are defined only for spend invocations/);
});

test("the Python planner produces the same requests and wires", (t) => {
  const python = pythonWith(["blake3"]);
  if (!python) return t.skip("set LOTUS_V2_PYTHON to a Python with python/requirements.txt");
  const cases = [
    intent([spend(threshold, { sa: null, sb: "ABSTAIN", sc: null }, 100_000n)], [coin(wallet, 90_000n)]),
    intent([spend(wallet, { signature: "OWN_INPUT_ALL_OUTPUTS" }, 100_000n, 0), spend(wallet, { signature: "OWN_INPUT_ONE_OUTPUT" }, 50_000n, 1),
      spend(wallet, { signature: null }, 10_000n, 2)], [coin(wallet, 90_000n), coin(wallet, 40_000n), coin(wallet, 20_000n)]),
  ];
  const expected = cases.map((c) => {
    const plan = prepareTransactionCall(c);
    const signatures = Object.fromEntries(plan.requests.map((r) => [r.key, hex(sign(r.digest, 3))]));
    const final = finalizeTransactionCall(plan, Object.fromEntries(Object.entries(signatures).map(([k, v]) => [k, unhex(v)])));
    return { requests: plan.requests.map((r) => [r.key, r.mode, r.signingMode, r.digest]), signatures, wire: hex(final.wire) };
  });
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, "..", "python"))})
from lotus_v2_transaction_runtime import finalize_transaction_call, prepare_transaction_call
data = json.loads(sys.stdin.read())
out = []
for intent, want in zip(data["cases"], data["expected"]):
    for item in [*intent["outputs"], *[i["coin"] for i in intent["inputs"]]]:
        item["value"] = int(item["value"])
    plan = prepare_transaction_call(intent)
    final = finalize_transaction_call(plan, {k: bytes.fromhex(v) for k, v in want["signatures"].items()})
    out.append({"requests": [[r["key"], r["mode"], r["signingMode"], r["digest"]] for r in plan.requests], "wire": final["wire"].hex()})
print(json.dumps(out))
`;
  const input = JSON.stringify({ cases, expected }, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  const run = spawnSync(python, ["-c", script], { input, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), expected.map(({ requests, wire }) => ({ requests, wire })));
});
