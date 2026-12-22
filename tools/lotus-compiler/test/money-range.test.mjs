const testRates = { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 546n };
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { schnorr } from "@noble/curves/secp256k1";
import { compileContract } from "../dist/generic.js";
import { hex, unhex, compilePayment, PAYMENT_SOURCE } from "../dist/compiler.js";
import { prepareContractCall } from "../dist/call-runtime.js";
import { preparePayment } from "../dist/runtime.js";
import { MAX_MONEY, prepareTransactionCall } from "../dist/transaction-runtime.js";
import { pythonWith } from "./support.mjs";

// C16a bounds each amount and each asset's input and output totals at 2^62.
const here = dirname(fileURLToPath(import.meta.url));
const owner = hex(schnorr.getPublicKey(unhex("00".repeat(31) + "03")));
const wallet = compileContract(
  "contract Wallet<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }",
  { contract: "Wallet", bindings: { Wallet: { owner } } });
const issuer = compileContract(
  "token Issuer<owner: PublicKey> { function issue(amount: Amount, signature: Signature) { require(amount > 0); require(checksig(signature, owner)); } }",
  { contract: "Issuer", bindings: { Issuer: { owner } } });
const root = wallet.policy.root, tokenId = issuer.policy.root;
const native = (value, flags = 0) => ({ flags, value, branches: [root], paths: flags & 2 ? [] : [[0]] });
const token = (value, flags = 1) => ({ flags, value, tokenId, branches: [root], paths: flags & 2 ? [] : [[0]] });
const spend = (coin, prevIndex = 0) => ({ kind: "spend", prevTxid: "11".repeat(32), prevIndex, sequence: 0xffffffff, coin, pathIndex: 0,
  witnesses: [{ artifact: wallet, methodName: "spend", args: { signature: null } }] });
const mint = { kind: "mint", artifact: issuer, methodName: "issue", args: { signature: null } };
const intent = (inputs, outputs) => ({ profile: "P01-P02-P03-candidate-2026-10-14", chainId: "44".repeat(32),
  fee: { parameters: testRates, maxFeeAtoms: MAX_MONEY + 1n }, inputs, outputs });
const big = MAX_MONEY + 1n;

const cases = [
  ["native output", [spend(native(MAX_MONEY))], [native(big)], /output 0 value .* outside MoneyRange/],
  ["native burn output", [spend(native(MAX_MONEY))], [native(1000n), native(big, 2)], /output 1 value .* outside MoneyRange/],
  ["token output", [spend(token(10n)), spend(native(100_000n), 1), mint], [token(big), native(1000n)], /output 0 value .* outside MoneyRange/],
  ["token burn output", [spend(token(10n)), spend(native(100_000n), 1)], [token(big, 3), native(1000n)], /output 0 value .* outside MoneyRange/],
  ["spent native coin", [spend(native(big))], [native(1000n)], /input 0 coin value .* outside MoneyRange/],
  ["spent token coin", [spend(token(big)), spend(native(100_000n), 1)], [token(1n), native(1000n)], /input 0 coin value .* outside MoneyRange/],
  ["native input total", [spend(native(MAX_MONEY - 999n)), spend(native(1000n), 1)],
    [native(MAX_MONEY - 10_000n)], /native input total .* outside MoneyRange/],
  ["native output total includes a burn", [spend(native(MAX_MONEY))],
    [native(MAX_MONEY - 499n), native(500n, 2)], /native output total .* outside MoneyRange/],
  ["token input total", [spend(token(MAX_MONEY)), spend(token(1n), 1), spend(native(100_000n), 2)],
    [token(MAX_MONEY), native(1000n)], /input total for token .* outside MoneyRange/],
  ["token output total exceeds the cap even if its mint delta fits", [spend(token(1n)), spend(native(100_000n), 1), mint],
    [token(MAX_MONEY), token(1n, 3), native(1000n)], /output total for token .* outside MoneyRange/],
];

const otherToken = (value) => ({ ...token(value), tokenId: "22".repeat(32) });
const validTotals = intent([
  spend(native(MAX_MONEY - 1000n)), spend(native(1000n), 1),
  spend(token(MAX_MONEY - 1n), 2), spend(token(1n), 3), spend(otherToken(MAX_MONEY), 4),
], [native(MAX_MONEY - 10_000n), token(MAX_MONEY - 1n), token(1n, 3), otherToken(MAX_MONEY)]);

test("the planner enforces MoneyRange on each amount and asset total (C16a)", () => {
  for (const [name, inputs, outputs, pattern] of cases)
    assert.throws(() => prepareTransactionCall(intent(inputs, outputs)), pattern, name);
  // The limit itself is in range.
  prepareTransactionCall(intent([spend(native(MAX_MONEY))], [native(MAX_MONEY - 10_000n)]));
  prepareTransactionCall(intent([spend(native(100_000n)), mint], [token(MAX_MONEY), native(1000n)]));
  const plan = prepareTransactionCall(validTotals);
  assert.equal(plan.feeAtoms, 10_000n);
  assert.equal(plan.tokenBurns[tokenId], 1n);
});

test("the Python planner enforces the same limits", (t) => {
  const python = pythonWith(["blake3"]);
  if (!python) return t.skip("set LOTUS_V2_PYTHON to a Python with python/requirements.txt");
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, "..", "python"))})
from lotus_v2_transaction_runtime import prepare_transaction_call
rows = json.loads(sys.stdin.read())
def ints(o):
    for item in [*o["outputs"], *[i["coin"] for i in o["inputs"] if i["kind"] == "spend"]]:
        item["value"] = int(item["value"])
out = []
for intent in rows:
    ints(intent)
    try:
        prepare_transaction_call(intent); out.append("ok")
    except ValueError as e:
        out.append(str(e))
print(json.dumps(out))
`;
  const rows = [...cases.map(([, i, o]) => intent(i, o)), validTotals];
  const input = JSON.stringify(rows, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  const run = spawnSync(python, ["-c", script], { input, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const results = JSON.parse(run.stdout);
  cases.forEach(([name, , , pattern], i) => assert.match(results[i], pattern, name));
  assert.equal(results.at(-1), "ok");
});

test("the single-input call runtime and the payment runtime enforce MoneyRange", () => {
  const context = {
    profile: "P01-P02-P03-candidate-2026-10-14", chainId: "44".repeat(32), prevTxid: "11".repeat(32), prevIndex: 0,
    sequence: 0xffffffff, coin: { value: big, branches: [root], paths: [[0]] }, outputs: [{ value: 1000n, branches: [root], paths: [[0]] }],
  };
  assert.throws(() => prepareContractCall(wallet, "spend", context, { signature: null }), /coin value .* outside MoneyRange/);
  assert.throws(() => prepareContractCall(wallet, "spend", { ...context, coin: { ...context.coin, value: 10_000n },
    outputs: [{ value: big, branches: [root], paths: [[0]] }] }, { signature: null }), /output 0 value .* outside MoneyRange/);
  const payment = compilePayment(PAYMENT_SOURCE, owner);
  const leaf = payment.policy.leaf;
  const paymentContext = { profile: "payment-fixture-p01-v1", chainId: "44".repeat(32), prevTxid: "33".repeat(32), prevIndex: 0,
    sequence: 0xffffffff, coin: { value: big, branches: [leaf], paths: [[0]] }, outputs: [{ value: 1n, branches: [leaf], paths: [[0]] }] };
  assert.throws(() => preparePayment(payment, paymentContext), /coin value .* outside MoneyRange/);
});

test("the Python call runtime enforces MoneyRange", (t) => {
  const python = pythonWith(["blake3"]);
  if (!python) return t.skip("set LOTUS_V2_PYTHON to a Python with python/requirements.txt");
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(here, "..", "python"))})
from lotus_v2_call_runtime import prepare_call
artifact = json.loads(sys.stdin.read())
out = lambda v: {"value": v, "branches": [artifact["policy"]["root"]], "paths": [[0]]}
for coin, output in ((${big}, 1000), (10000, ${big})):
    try:
        prepare_call(artifact, "spend", {"profile": artifact["target"], "chainId": "44" * 32, "prevTxid": "11" * 32, "prevIndex": 0,
            "sequence": 0xffffffff, "coin": out(coin), "outputs": [out(output)]}, {"signature": None})
        print("ok")
    except ValueError as e:
        print(e)
`;
  const run = spawnSync(python, ["-c", script], { input: JSON.stringify(wallet), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const [coin, output] = run.stdout.trim().split("\n");
  assert.match(coin, /coin value .* outside MoneyRange/);
  assert.match(output, /output 0 value .* outside MoneyRange/);
});
