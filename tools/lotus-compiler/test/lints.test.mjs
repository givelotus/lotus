import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileContract, lintContract } from "../dist/generic.js";

const key = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const lint = (source, contract, bindings = {}, languageVersion = 0) =>
  lintContract(source, { contract, bindings: { [contract]: bindings }, languageVersion });
const codes = (warnings) => warnings.map((w) => w.code);

test("lint W0702: a method anyone can call", () => {
  for (const body of ["require(1 == 1);", "require(true);", "require(2 > 1 && true);"]) {
    const warnings = lint(`contract Open { function take() { ${body} } }`, "Open");
    assert.deepEqual(codes(warnings), ["W0702"], body);
    assert.equal(warnings[0].severity, "warning");
    assert.match(warnings[0].message, /method take always succeeds: anyone can spend a coin under it/);
  }
  const mint = lint("token Free { function issue(amount: Amount) { require(amount > 0 || true); } }", "Free");
  assert.deepEqual(codes(mint), ["W0702"]);
  assert.match(mint[0].message, /method issue always succeeds: anyone can mint this token/);
  const guardedMint = lint("token Free { mint issue(amount: Amount) { require(true); } }", "Free", {}, 1);
  assert.deepEqual(codes(guardedMint), ["W0702"]);
  assert.match(guardedMint[0].message, /anyone can mint this token/);
  assert.deepEqual(codes(lint("contract Open { entry take(amount: Amount) { require(true); } }", "Open", {}, 1)), ["W0702"]);
  assert.deepEqual(codes(lint("contract Open { function take(amount: Amount) { require(amount > 0 || false); } }", "Open")), []);
  assert.deepEqual(codes(lint("contract Open { function take(amount: Amount) { require(amount + 1 > 0 || true); } }", "Open")), []);
  // A method that checks something does not warn, even without a signature.
  assert.deepEqual(lint("contract Lock<d: Bytes32> { function open(p: Bytes32) { require(sha256(p) == d); } }", "Lock", { d: "00".repeat(32) }), []);
  assert.deepEqual(lint(readFileSync(new URL("../examples/gallery/fungible-token.lotus", import.meta.url), "utf8"), "FungibleRules"), []);
  // Compilation is unchanged.
  assert.equal(compileContract("contract Open { function take() { require(1 == 1); } }", { contract: "Open", bindings: { Open: {} } }).methods[0].scriptHex, "4e");
});

test("lint W0703: a Signature argument the method never checks", () => {
  const warnings = lint(`contract W<owner: PublicKey> { function spend(signature: Signature, other: Signature) { require(checksig(signature, owner)); } }`,
    "W", { owner: key });
  assert.deepEqual(codes(warnings), ["W0703"]);
  assert.match(warnings[0].message, /method spend never uses its Signature argument other/);
  const sameName = lint(`function unused(key: PublicKey): Bool { return key == key; }
    contract W<owner: PublicKey> { function spend(unused: Signature) { require(unused(owner)); } }`, "W", { owner: key });
  assert.ok(codes(sameName).includes("W0703"));
  // A signature passed to a helper counts as used.
  assert.deepEqual(lint(`function ok(s: Signature, k: PublicKey): Bool { return checksig(s, k); }
    contract W<owner: PublicKey> { function spend(signature: Signature) { require(ok(signature, owner)); } }`, "W", { owner: key }), []);
});

test("lint W0705: a checkdatasig result used as a value", () => {
  const contract = (body) => `contract D<pk: Bytes(32), msg: Bytes32> { function m(sig: Bytes(64), other: Bytes(64)) { ${body} } }`;
  const bindings = { pk: key, msg: "00".repeat(32) };
  const check = "checkdatasig(sig, msg, pk, 0)";
  // A requirement fails whether the signature is wrong or empty: no warning.
  for (const body of [`require(${check});`, `require(${check} && checkdatasig(other, msg, pk, 0));`,
    `require(msg == msg && ${check});`]) assert.deepEqual(codes(lint(contract(body), "D", bindings)), [], body);
  // Its false path is reached only by an empty signature: a wrong one aborts.
  for (const body of [`require(!${check});`, `require(${check} || checkdatasig(other, msg, pk, 0));`,
    `if (${check}) { require(true); } else { require(checkdatasig(other, msg, pk, 0)); }`,
    `require(${check} == false);`]) {
    const warnings = lint(contract(body), "D", bindings);
    assert.ok(codes(warnings).includes("W0705"), body);
    const w = warnings.find((d) => d.code === "W0705");
    assert.equal(w.severity, "warning");
    assert.match(w.message, /uses the result of checkdatasig as a value/);
    assert.match(w.notes.join(" "), /only an empty signature gives false/);
  }
  // A helper that returns the result carries it to its callers.
  const helper = (body) => `function ok(s: Bytes(64), m: Bytes32, k: Bytes(32)): Bool { return checkdatasig(s, m, k, 0); }
    function nested(s: Bytes(64), m: Bytes32, k: Bytes(32)): Bool { return ok(s, m, k); }
    ${contract(body)}`;
  for (const body of ["require(ok(sig, msg, pk));", "require(nested(sig, msg, pk) && ok(other, msg, pk));"])
    assert.deepEqual(codes(lint(helper(body), "D", bindings)), [], body);
  for (const body of ["require(!ok(sig, msg, pk));", "require(nested(sig, msg, pk) || ok(other, msg, pk));"]) {
    const warnings = lint(helper(body), "D", bindings).filter((d) => d.code === "W0705");
    assert.ok(warnings.length > 0, body);
    assert.match(warnings[0].message, /through (ok|nested)/);
  }
  // A misuse inside a helper is flagged there.
  const inside = `function bad(s: Bytes(64), m: Bytes32, k: Bytes(32)): Bool { return !checkdatasig(s, m, k, 0); }
    ${contract("require(bad(sig, msg, pk));")}`;
  assert.ok(lint(inside, "D", bindings).some((d) => d.code === "W0705" && /function bad/.test(d.message)));
});
