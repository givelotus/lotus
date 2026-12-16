import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import { hex, unhex } from '../dist/compiler.js';
import {
  CONTRACT_SEMANTICS_SCHEMA,
  DEFAULT_COMPILER_EDITION,
  SUPPORTED_COMPILER_EDITIONS,
  compileContract,
  computeSemanticsHash,
  lintContract,
  parseModuleSource,
  verifyArtifactSource,
} from '../dist/generic.js';
import {
  assertContractArtifact,
  finalizeContractCall,
  prepareContractCall,
} from '../dist/call-runtime.js';
import { diffContractArtifacts, formatContractDiff } from '../dist/diff.js';
import {
  CONTRACT_ATTESTATION_SCHEMA,
  attestContractArtifact,
  computeArtifactSemanticsHash,
  createContractAttestation,
  verifyContractAttestation,
} from '../dist/attestation.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const COMPILER_ROOT = resolve(HERE, '..');
const REPO_ROOT = resolve(COMPILER_ROOT, '../..');

const priv1 = unhex('00'.repeat(31) + '01');
const priv2 = unhex('00'.repeat(31) + '02');
const priv3 = unhex('00'.repeat(31) + '03');
const pub1 = hex(schnorr.getPublicKey(priv1));
const pub2 = hex(schnorr.getPublicKey(priv2));
const pub3 = hex(schnorr.getPublicKey(priv3));

function compileExpectError(source, options, expectedCode) {
  let caught;
  try {
    compileContract(source, options);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected CompileError ${expectedCode}`);
  const codes = (caught.diagnostics ?? []).map(d => d.code);
  assert.ok(
    codes.includes(expectedCode) || String(caught.message).includes(expectedCode),
    `expected diagnostic ${expectedCode}, got ${JSON.stringify(codes)} (${caught.message})`,
  );
  return caught;
}

test('1. 0-byte BranchRoot & consensus scriptHex invariance across /// edits and wallet clauses', () => {
  assert.deepEqual(SUPPORTED_COMPILER_EDITIONS, ['2026.2', '2026.3', '2026.4', '2026.5']);
  assert.equal(DEFAULT_COMPILER_EDITION, '2026.2');

  const baseSource = `pragma edition "2026.3";
contract Vault<owner: PublicKey, min_val: Amount> {
  invariant {
    require(min_val > 0);
  }
  function spend(signature: Signature, amount: Amount)
    in {
      require(amount >= min_val);
    }
    out {
      require(tx.outputs[0].value >= amount);
    }
  {
    require(checksig(signature, owner));
  }
}`;

  const annotatedAndWalletSource = `pragma edition "2026.3";
/// @entity lotus:test/vault
/// @supersedes ${'aa'.repeat(32)}
/// @intent Initial custody release.
/// @assumption fee_model = external_wallet (vault preserves coin value)
/// @notice Custody vault with minimum threshold.
contract Vault<owner: PublicKey, min_val: Amount> {
  invariant {
    require(min_val > 0);
  }
  wallet invariant {
    require(this.coin.value >= min_val);
  }
  /// @notice Spend vault funds above threshold.
  /// @param signature Owner BIP-340 signature.
  /// @param amount Amount to authorize.
  function spend(signature: Signature, amount: Amount)
    in {
      require(amount >= min_val);
    }
    wallet in {
      require(amount <= this.coin.value);
    }
    out {
      require(tx.outputs[0].value >= amount);
    }
    wallet out {
      require(tx.outputs[0].continues_branch(this.root));
    }
  {
    require(checksig(signature, owner));
  }
}`;

  const editedMetadataAndWalletSource = `pragma edition "2026.3";
/// @entity lotus:test/vault
/// @supersedes ${'bb'.repeat(32)}
/// @intent Updated documentation and stricter wallet sanity check.
/// @assumption fee_model = sponsor_pays (changed assumption note and value)
/// @assumption audit_status = verified (second assumption)
/// @notice Revised vault notice for wallets.
contract Vault<owner: PublicKey, min_val: Amount> {
  invariant {
    require(min_val > 0);
  }
  wallet invariant {
    require(this.coin.value >= min_val + 10);
  }
  /// @notice Spend vault funds (updated notice).
  /// @param signature Schnorr signature from owner key.
  /// @param amount Spend amount in base units.
  function spend(signature: Signature, amount: Amount)
    in {
      require(amount >= min_val);
    }
    wallet in {
      require(amount + 1 <= this.coin.value);
    }
    out {
      require(tx.outputs[0].value >= amount);
    }
    wallet out {
      require(tx.outputs[0].value == amount);
    }
  {
    require(checksig(signature, owner));
  }
}`;

  const bindings = { Vault: { owner: pub1, min_val: 100n } };
  const a0 = compileContract(baseSource, { contract: 'Vault', bindings });
  const a1 = compileContract(annotatedAndWalletSource, { contract: 'Vault', bindings });
  const a2 = compileContract(editedMetadataAndWalletSource, { contract: 'Vault', bindings });

  assert.equal(a0.compiler.edition, '2026.3');
  assert.equal(a1.compiler.edition, '2026.3');
  assert.equal(a2.compiler.edition, '2026.3');

  // Byte-for-byte consensus BranchRoot, scriptHex, leaf, proof, and staticResources invariance
  assert.equal(a1.policy.root, a0.policy.root);
  assert.equal(a2.policy.root, a0.policy.root);
  assert.equal(a1.methods.length, a0.methods.length);
  for (let i = 0; i < a0.methods.length; i++) {
    assert.equal(a1.methods[i].scriptHex, a0.methods[i].scriptHex);
    assert.equal(a2.methods[i].scriptHex, a0.methods[i].scriptHex);
    assert.equal(a1.methods[i].leaf, a0.methods[i].leaf);
    assert.equal(a2.methods[i].leaf, a0.methods[i].leaf);
    assert.deepEqual(a1.methods[i].proof, a0.methods[i].proof);
    assert.deepEqual(a2.methods[i].proof, a0.methods[i].proof);
    assert.deepEqual(a1.methods[i].staticResources, a0.methods[i].staticResources);
    assert.deepEqual(a2.methods[i].staticResources, a0.methods[i].staticResources);
  }

  // Semantics are emitted and hash changes when /// or wallet clauses change
  assert.equal(a0.semantics?.schema, CONTRACT_SEMANTICS_SCHEMA);
  assert.equal(a1.semantics?.schema, CONTRACT_SEMANTICS_SCHEMA);
  assert.equal(a2.semantics?.schema, CONTRACT_SEMANTICS_SCHEMA);
  assert.notEqual(computeSemanticsHash(a1.semantics), computeSemanticsHash(a2.semantics));
});

test('1b. Edition 2026.2 rejects DbC clauses (E0145) and /// tag validation enforces E0141-E0144', () => {
  const err20262 = compileExpectError(
    `pragma edition "2026.2";
contract Legacy {
  invariant { require(true); }
  function f() { require(true); }
}`,
    { contract: 'Legacy', bindings: { Legacy: {} } },
    'E0145',
  );
  assert.match(err20262.message, /2026\.3/);

  // E0141 duplicate @entity
  compileExpectError(
    `pragma edition "2026.3";
/// @entity lotus:a
/// @entity lotus:b
contract DupEntity { function f() { require(true); } }`,
    { contract: 'DupEntity', bindings: { DupEntity: {} } },
    'E0141',
  );

  // E0142 invalid @supersedes hex (uppercase or wrong length)
  compileExpectError(
    `pragma edition "2026.3";
/// @supersedes ${'AA'.repeat(32)}
contract BadSupersedes { function f() { require(true); } }`,
    { contract: 'BadSupersedes', bindings: { BadSupersedes: {} } },
    'E0142',
  );

  // E0143 > 32 @assumption tags
  const assumptions = Array.from({ length: 33 }, (_, i) => `/// @assumption k${i} = v${i}`).join('\n');
  compileExpectError(
    `pragma edition "2026.3";
${assumptions}
contract TooManyAssumptions { function f() { require(true); } }`,
    { contract: 'TooManyAssumptions', bindings: { TooManyAssumptions: {} } },
    'E0143',
  );

  // E0144 @param name mismatch
  compileExpectError(
    `pragma edition "2026.3";
contract BadParamDoc {
  /// @param nonexistent Wrong parameter name.
  function f(sig: Signature) { require(checksig(sig, ${`'${pub1}'` === '' ? 'sig' : 'sig'})); }
}`.replace('checksig(sig, sig)', 'true'),
    { contract: 'BadParamDoc', bindings: { BadParamDoc: {} } },
    'E0144',
  );
});

test('2. Consensus invariant/in/out equivalence, universal enforcement, token vs contract context, and isolated scope', () => {
  // 2a. Equivalence: invariant -> in -> body -> out lowers identically to explicit sequential code
  const dbcSrc = `pragma edition "2026.3";
contract Seq<owner: PublicKey, backup: PublicKey, floor: Amount> {
  invariant {
    require(this.coin.value >= floor);
  }
  function spend(sig: Signature, payout: Amount)
    in {
      require(payout > 0);
      total = payout + 10;
    }
    out {
      require(tx.outputs[0].value >= total);
    }
  {
    require(checksig(sig, owner));
  }
  function recover(sig: Signature) {
    require(checksig(sig, backup));
  }
}`;

  const inlineSrc = `pragma edition "2026.3";
contract Seq<owner: PublicKey, backup: PublicKey, floor: Amount> {
  function spend(sig: Signature, payout: Amount) {
    require(this.coin.value >= floor);
    require(payout > 0);
    total = payout + 10;
    require(checksig(sig, owner));
    require(tx.outputs[0].value >= total);
  }
  function recover(sig: Signature) {
    require(this.coin.value >= floor);
    require(checksig(sig, backup));
  }
}`;

  const bindings = { Seq: { owner: pub1, backup: pub2, floor: 500n } };
  const dbcArt = compileContract(dbcSrc, { contract: 'Seq', bindings });
  const inlineArt = compileContract(inlineSrc, { contract: 'Seq', bindings });

  assert.equal(dbcArt.policy.root, inlineArt.policy.root);
  for (let i = 0; i < dbcArt.methods.length; i++) {
    assert.equal(dbcArt.methods[i].scriptHex, inlineArt.methods[i].scriptHex);
    assert.equal(dbcArt.methods[i].leaf, inlineArt.methods[i].leaf);
  }

  // 2b. Universal enforcement: invariant without the method check must fail compilation/change BOTH methods
  const withoutInv = compileContract(
    `pragma edition "2026.3";
contract Seq<owner: PublicKey, backup: PublicKey, floor: Amount> {
  function spend(sig: Signature, payout: Amount)
    in { require(payout > 0); total = payout + 10; }
    out { require(tx.outputs[0].value >= total); }
  { require(checksig(sig, owner)); }
  function recover(sig: Signature) { require(checksig(sig, backup)); }
}`,
    { contract: 'Seq', bindings },
  );
  assert.notEqual(dbcArt.methods[0].scriptHex, withoutInv.methods[0].scriptHex);
  assert.notEqual(dbcArt.methods[1].scriptHex, withoutInv.methods[1].scriptHex);

  // 2c. Isolated invariant scope: locals in invariant are dropped and do NOT shadow or leak into methods
  const isolatedSrc = `pragma edition "2026.3";
contract Isolated<owner: PublicKey> {
  invariant {
    temp = this.coin.value;
    require(temp >= 100);
  }
  function spend(sig: Signature)
    in {
      temp = 42;
      require(temp == 42);
    }
    out {
      require(temp == 42);
    }
  {
    require(checksig(sig, owner));
  }
}`;
  const isoArt = compileContract(isolatedSrc, { contract: 'Isolated', bindings: { Isolated: { owner: pub1 } } });
  verifyArtifactSource(isoArt);

  // Leaking invariant local into method body must fail with E0301 (unbound name)
  compileExpectError(
    `pragma edition "2026.3";
contract LeakCheck {
  invariant {
    hidden = 7;
    require(hidden == 7);
  }
  function spend() {
    require(hidden == 7);
  }
}`,
    { contract: 'LeakCheck', bindings: { LeakCheck: {} } },
    'E0301',
  );

  // 2d. Token vs contract invocation context inside invariant
  compileExpectError(
    `pragma edition "2026.3";
token BadMintInv {
  invariant {
    require(this.coin.value > 0);
  }
  function issue(amount: Amount) {
    require(amount > 0);
  }
}`,
    { contract: 'BadMintInv', bindings: { BadMintInv: {} } },
    'E0411',
  );

  // Token invariant gets TokenId for this.root (rejected when compared to ContractRootHash)
  compileExpectError(
    `pragma edition "2026.3";
token TokenRootType<expected: ContractRootHash> {
  invariant {
    require(this.root == expected);
  }
  function issue(amount: Amount) {
    require(amount > 0);
  }
}`,
    { contract: 'TokenRootType', bindings: { TokenRootType: { expected: '11'.repeat(32) } } },
    'E0401',
  );

  const validToken = compileContract(
    `pragma edition "2026.3";
token GoodMintInv<expected: TokenId> {
  invariant {
    require(this.root == expected);
  }
  function issue(amount: Amount) {
    require(amount > 0);
  }
}`,
    { contract: 'GoodMintInv', bindings: { GoodMintInv: { expected: '11'.repeat(32) } } },
  );
  verifyArtifactSource(validToken);
});

test('3. Contextual keyword compatibility: params and locals named wallet, out, invariant still compile', () => {
  const ctorSrc = `pragma edition "2026.3";
contract ContextualCtor<wallet: PublicKey, out: Int, invariant: Int> {
  invariant {
    require(out > 0);
    require(invariant >= 0);
  }
  function spend(signature: Signature, out_amt: Amount)
    in {
      require(out_amt > 0);
    }
    out {
      require(tx.outputs[0].value >= out_amt);
    }
  {
    require(checksig(signature, wallet));
  }
}`;

  const art1 = compileContract(ctorSrc, {
    contract: 'ContextualCtor',
    bindings: { ContextualCtor: { wallet: pub1, out: 1n, invariant: 0n } },
  });
  verifyArtifactSource(art1);
  assert.equal(art1.methods.length, 1);

  const methodSrc = `pragma edition "2026.3";
contract ContextualMethod<owner: PublicKey> {
  function spend(signature: Signature, wallet: PublicKey, out: Amount, invariant: Int)
    in {
      require(out > 0);
    }
    out {
      require(tx.outputs[0].value >= out);
    }
  {
    local_wallet = invariant + 1;
    require(local_wallet >= 1);
    require(checksig(signature, wallet) || checksig(signature, owner));
  }
  function localsNamed(signature: Signature) {
    wallet = 1;
    out = 2;
    invariant = 3;
    require(wallet + out + invariant == 6);
    require(checksig(signature, owner));
  }
}`;

  const art2 = compileContract(methodSrc, {
    contract: 'ContextualMethod',
    bindings: { ContextualMethod: { owner: pub1 } },
  });
  verifyArtifactSource(art2);
  assert.equal(art2.methods.length, 2);
});

test('4. wallet clause P03 scriptHex compilation, prepareContractCall().walletChecks, and E0421 body-local rejection', () => {
  const src = `pragma edition "2026.3";
contract WalletChecked<owner: PublicKey> {
  wallet invariant {
    require(this.coin.value >= 1000);
  }
  function spend(signature: Signature, amount: Amount)
    wallet in {
      require(amount >= 500);
    }
    wallet out {
      require(tx.outputs[0].value == amount);
    }
  {
    body_local = amount + 1;
    require(body_local > 0);
    require(checksig(signature, owner));
  }
}`;

  const art = compileContract(src, {
    contract: 'WalletChecked',
    bindings: { WalletChecked: { owner: pub1 } },
  });
  verifyArtifactSource(art);

  assert.equal(art.semantics.invariants.length, 1);
  assert.equal(art.semantics.invariants[0].enforcement, 'wallet');
  assert.ok(art.semantics.invariants[0].scriptHex && art.semantics.invariants[0].scriptHex.length > 0);
  assert.equal(art.semantics.methods.spend.in[0].enforcement, 'wallet');
  assert.ok(art.semantics.methods.spend.in[0].scriptHex);
  assert.equal(art.semantics.methods.spend.out[0].enforcement, 'wallet');
  assert.ok(art.semantics.methods.spend.out[0].scriptHex);

  const output = { value: 2000n, branches: [art.policy.root], paths: [[0]] };
  const ctx = {
    profile: art.target,
    chainId: '44'.repeat(32),
    prevTxid: '11'.repeat(32),
    prevIndex: 0,
    sequence: 0xffffffff,
    coin: { ...output, value: 3000n },
    outputs: [output],
  };

  const plan = prepareContractCall(art, 'spend', ctx, { signature: null, amount: 2000n });
  assert.ok(Array.isArray(plan.walletChecks));
  assert.equal(plan.walletChecks.length, 3);
  assert.deepEqual(
    plan.walletChecks.map(c => c.kind),
    ['invariant', 'in', 'out'],
  );
  assert.equal(plan.walletChecks[0].scriptHex, art.semantics.invariants[0].scriptHex);
  assert.equal(plan.walletChecks[1].scriptHex, art.semantics.methods.spend.in[0].scriptHex);
  assert.equal(plan.walletChecks[2].scriptHex, art.semantics.methods.spend.out[0].scriptHex);

  // Signing and finalizing still works seamlessly with walletChecks present
  const sig = schnorr.sign(unhex(plan.requests[0].digest), priv1, new Uint8Array(32));
  const finalized = finalizeContractCall(plan, { signature: sig });
  assert.equal(finalized.txid, plan.txid);

  // E0421: wallet out referencing a body-local variable
  compileExpectError(
    `pragma edition "2026.3";
contract BadWalletLocal<owner: PublicKey> {
  function spend(signature: Signature, amount: Amount)
    wallet out {
      require(tx.outputs[0].value == computed);
    }
  {
    computed = amount + 10;
    require(computed > 0);
    require(checksig(signature, owner));
  }
}`,
    { contract: 'BadWalletLocal', bindings: { BadWalletLocal: { owner: pub1 } } },
    'E0421',
  );

  // E0421: wallet in referencing a body-local variable
  compileExpectError(
    `pragma edition "2026.3";
contract BadWalletInLocal<owner: PublicKey> {
  function spend(signature: Signature, amount: Amount)
    wallet in {
      require(computed > 0);
    }
  {
    computed = amount + 10;
    require(computed > 0);
    require(checksig(signature, owner));
  }
}`,
    { contract: 'BadWalletInLocal', bindings: { BadWalletInLocal: { owner: pub1 } } },
    'E0421',
  );
});

test('5. W0701 merge-safety lint recognizes consensus invariant guards and rejects wallet-only guards', () => {
  const unguardedSrc = `pragma edition "2026.3";
contract MergeHazard<owner: PublicKey> {
  function preserve(signature: Signature) {
    require(tx.outputs[0].value == this.coin.value);
    require(checksig(signature, owner));
  }
}`;
  const unguardedWarnings = lintContract(unguardedSrc, {
    contract: 'MergeHazard',
    bindings: { MergeHazard: { owner: pub1 } },
  });
  assert.ok(unguardedWarnings.some(w => w.code === 'W0701'));

  const consensusGuardedSrc = `pragma edition "2026.3";
contract MergeSafe<owner: PublicKey> {
  invariant {
    inputs_with_root = 0;
    for input in tx.inputs {
      if input.is_spend && input.coin.requires_branch(this.root) {
        inputs_with_root += 1;
      }
    }
    require(inputs_with_root == 1);
  }
  function preserve(signature: Signature) {
    require(tx.outputs[0].value == this.coin.value);
    require(checksig(signature, owner));
  }
}`;
  const safeWarnings = lintContract(consensusGuardedSrc, {
    contract: 'MergeSafe',
    bindings: { MergeSafe: { owner: pub1 } },
  });
  assert.deepEqual(safeWarnings, []);

  // A wallet invariant must NOT silence consensus W0701!
  const walletOnlyGuardSrc = `pragma edition "2026.3";
contract WalletGuardNotConsensus<owner: PublicKey> {
  wallet invariant {
    inputs_with_root = 0;
    for input in tx.inputs {
      if input.is_spend && input.coin.requires_branch(this.root) {
        inputs_with_root += 1;
      }
    }
    require(inputs_with_root == 1);
  }
  function preserve(signature: Signature) {
    require(tx.outputs[0].value == this.coin.value);
    require(checksig(signature, owner));
  }
}`;
  const walletOnlyWarnings = lintContract(walletOnlyGuardSrc, {
    contract: 'WalletGuardNotConsensus',
    bindings: { WalletGuardNotConsensus: { owner: pub1 } },
  });
  assert.ok(walletOnlyWarnings.some(w => w.code === 'W0701'));
});

test('6. verifyArtifactSource() and assertContractArtifact() reject tampering of artifact.semantics', () => {
  const src = `pragma edition "2026.3";
/// @entity lotus:test/tamper
/// @intent Tamper detection fixture.
/// @assumption oracle_trust = threshold_2of3 (signed off-chain)
/// @notice Spending requires owner signature.
contract TamperTarget<owner: PublicKey> {
  invariant {
    require(this.coin.value > 0);
  }
  wallet invariant {
    require(this.coin.value >= 100);
  }
  function spend(signature: Signature)
    in {
      require(this.coin.value >= 10);
    }
    wallet out {
      require(tx.outputs[0].value == this.coin.value);
    }
  {
    require(checksig(signature, owner));
  }
}`;
  const art = compileContract(src, { contract: 'TamperTarget', bindings: { TamperTarget: { owner: pub1 } } });
  verifyArtifactSource(art);
  assertContractArtifact(art);

  const mutations = [
    a => { a.semantics.assumptions[0].value = 'untrusted'; },
    a => { a.semantics.entityId = 'lotus:test/evil'; },
    a => { a.semantics.invariants[1].enforcement = 'consensus'; },
    a => { a.semantics.invariants[1].scriptHex = '00'; },
    a => { a.semantics.methods.spend.out = []; },
    a => { delete a.semantics; },
  ];

  for (const mutate of mutations) {
    const tampered = structuredClone(art);
    mutate(tampered);
    assert.throws(() => verifyArtifactSource(tampered), /artifact does not match its source: semantics/);
    assert.throws(() => assertContractArtifact(tampered), /artifact does not match its source: semantics/);
  }
});

test('7. lotus-compiler diff detects assumption changes with identical BranchRoot, weakened invariants, and consensus -> wallet downgrades', () => {
  const oldSrc = `pragma edition "2026.3";
/// @entity lotus:test/diff-vault
/// @intent Baseline vault policy.
/// @assumption fee_model = external_wallet (vault value conserved)
contract DiffVault<owner: PublicKey, floor: Amount> {
  invariant {
    require(this.coin.value >= floor);
  }
  function spend(signature: Signature, amount: Amount)
    in {
      require(amount >= floor);
    }
    out {
      require(tx.outputs[0].value >= amount);
    }
  {
    require(checksig(signature, owner));
  }
}`;

  const sameRootAssumptionEditSrc = `pragma edition "2026.3";
/// @entity lotus:test/diff-vault
/// @intent Updated environmental assumption without changing scripts.
/// @assumption fee_model = deducted_from_vault (changed assumption!)
/// @assumption network = mainnet
contract DiffVault<owner: PublicKey, floor: Amount> {
  invariant {
    require(this.coin.value >= floor);
  }
  function spend(signature: Signature, amount: Amount)
    in {
      require(amount >= floor);
    }
    out {
      require(tx.outputs[0].value >= amount);
    }
  {
    require(checksig(signature, owner));
  }
}`;

  const bindings = { DiffVault: { owner: pub1, floor: 500n } };
  const oldArt = compileContract(oldSrc, { contract: 'DiffVault', bindings });
  const sameRootArt = compileContract(sameRootAssumptionEditSrc, { contract: 'DiffVault', bindings });

  // 7a. Identical BranchRoot, changed assumptions
  const diffA = diffContractArtifacts(oldArt, sameRootArt);
  assert.equal(diffA.root.changed, false);
  assert.equal(diffA.semanticsHash.changed, true);
  assert.equal(diffA.assumptions.changed, true);
  assert.equal(diffA.assumptions.modified.length, 1);
  assert.equal(diffA.assumptions.added.length, 1);
  assert.ok(diffA.warnings.some(w => w.code === 'ASSUMPTIONS_CHANGED_SAME_ROOT'));
  const formattedA = formatContractDiff(diffA);
  assert.match(formattedA, /changed with identical policy\.root/);

  // 7b. Weakened consensus invariant + consensus -> wallet downgrade
  const downgradedSrc = `pragma edition "2026.3";
/// @entity lotus:test/diff-vault
/// @supersedes ${oldArt.policy.root}
/// @intent Weakened invariant and moved output check to wallet.
/// @assumption fee_model = external_wallet (vault value conserved)
contract DiffVault<owner: PublicKey, floor: Amount> {
  invariant {
    require(this.coin.value >= 1);
  }
  function spend(signature: Signature, amount: Amount)
    in {
      require(amount >= floor);
    }
    wallet out {
      require(tx.outputs[0].value >= amount);
    }
  {
    require(checksig(signature, owner));
  }
}`;
  const downgradedArt = compileContract(downgradedSrc, { contract: 'DiffVault', bindings });
  const diffB = diffContractArtifacts(oldArt, downgradedArt);
  assert.equal(diffB.root.changed, true);
  assert.equal(diffB.lineage.supersedes.matchesOldRoot, true);
  assert.equal(diffB.invariants.changed, true);
  assert.equal(diffB.hasSecurityWarnings, true);
  assert.ok(diffB.warnings.some(w => w.code === 'SECURITY_ENFORCEMENT_DOWNGRADE'));
  const spendDiff = diffB.methods.find(m => m.name === 'spend');
  assert.ok(spendDiff);
  assert.ok(spendDiff.outClauses.enforcementDowngrades.length > 0);
  const formattedB = formatContractDiff(diffB);
  assert.match(formattedB, /SECURITY (WARNING|DOWNGRADE)/);

  // 7c. CLI diff invocation (--json and human-readable)
  const tmpDir = mkdtempSync(join(tmpdir(), 'lotus-diff-cli-'));
  try {
    const oldPath = join(tmpDir, 'old.json');
    const newPath = join(tmpDir, 'new.json');
    writeFileSync(oldPath, JSON.stringify(oldArt));
    writeFileSync(newPath, JSON.stringify(downgradedArt));

    const cliJson = spawnSync(
      process.execPath,
      [join(COMPILER_ROOT, 'dist/generic-cli.js'), 'diff', oldPath, newPath, '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(cliJson.status, 0, cliJson.stderr);
    const parsed = JSON.parse(cliJson.stdout);
    assert.equal(parsed.schema, 'lotus/contract-diff/1');
    assert.equal(parsed.hasSecurityWarnings, true);

    const cliText = spawnSync(
      process.execPath,
      [join(COMPILER_ROOT, 'dist/cli.js'), 'diff', oldPath, newPath],
      { encoding: 'utf8' },
    );
    assert.equal(cliText.status, 0, cliText.stderr);
    assert.match(cliText.stdout, /SECURITY_ENFORCEMENT_DOWNGRADE|SECURITY/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('8. lotus/contract-attestation/1 BIP-340 sign + verify round-trip and tamper rejection (API + CLI)', () => {
  const src = `pragma edition "2026.3";
/// @entity lotus:test/attested
/// @supersedes ${'11'.repeat(32)}
/// @intent Signed provenance check.
contract Attested<owner: PublicKey> {
  invariant { require(this.coin.value > 0); }
  function spend(signature: Signature) { require(checksig(signature, owner)); }
}`;
  const art = compileContract(src, { contract: 'Attested', bindings: { Attested: { owner: pub1 } } });
  const semanticsHash = computeArtifactSemanticsHash(art);

  // 8a. Round-trip for lineage, review, and vectors kinds
  const lineageAtt = attestContractArtifact(art, {
    kind: 'lineage',
    privateKey: priv1,
    issuedAt: '2026-12-09T00:00:00Z',
  });
  assert.equal(lineageAtt.schema, CONTRACT_ATTESTATION_SCHEMA);
  assert.equal(lineageAtt.previousRoot, '11'.repeat(32));
  assert.equal(lineageAtt.signedBy, pub1);
  const resLineage = verifyContractAttestation(lineageAtt, art);
  assert.equal(resLineage.ok, true);
  assert.equal(resLineage.artifactMatched, true);

  const reviewAtt = attestContractArtifact(art, {
    kind: 'review',
    privateKey: priv2,
    review: { reviewer: 'security-team', verdict: 'approved', reportHash: '22'.repeat(32) },
  });
  assert.equal(verifyContractAttestation(reviewAtt, art).ok, true);

  const vectorsAtt = createContractAttestation({
    kind: 'vectors',
    root: art.policy.root,
    semanticsHash,
    entityId: 'lotus:test/attested',
    privateKey: priv3,
    vectors: { suite: 'dbc-vectors', hash: '33'.repeat(32), count: 12, passed: 12 },
  });
  assert.equal(verifyContractAttestation(vectorsAtt, art).ok, true);

  // 8b. Tamper rejection
  for (const mutate of [
    a => { a.intent = 'forged intent'; },
    a => { a.root = 'ff'.repeat(32); },
    a => { a.semanticsHash = 'ee'.repeat(32); },
    a => { a.signature = '00'.repeat(64); },
    a => { a.signedBy = pub2; },
  ]) {
    const bad = structuredClone(lineageAtt);
    mutate(bad);
    assert.throws(() => verifyContractAttestation(bad), /signature|failed|mismatch/i);
  }

  const badReview = structuredClone(reviewAtt);
  badReview.review.verdict = 'rejected';
  assert.throws(() => verifyContractAttestation(badReview), /signature/i);

  // 8c. Mismatched artifact rejection
  const otherArt = compileContract(src.replace('this.coin.value > 0', 'this.coin.value > 1'), {
    contract: 'Attested',
    bindings: { Attested: { owner: pub1 } },
  });
  assert.throws(() => verifyContractAttestation(lineageAtt, otherArt), /root mismatch/);

  const mutatedSemanticsArt = structuredClone(art);
  mutatedSemanticsArt.semantics.lineage.intent = 'tampered';
  assert.throws(() => verifyContractAttestation(lineageAtt, mutatedSemanticsArt), /semanticsHash mismatch/);

  // 8d. CLI attest + verify-attestation round-trip
  const tmpDir = mkdtempSync(join(tmpdir(), 'lotus-attest-cli-'));
  try {
    const artPath = join(tmpDir, 'artifact.json');
    const attPath = join(tmpDir, 'attestation.json');
    writeFileSync(artPath, JSON.stringify(art));

    const signRes = spawnSync(
      process.execPath,
      [
        join(COMPILER_ROOT, 'dist/generic-cli.js'),
        'attest',
        '--kind', 'review',
        '--artifact', artPath,
        '--key', hex(priv2),
        '--verdict', 'approved',
        '--reviewer', 'verifier',
        '--out', attPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(signRes.status, 0, signRes.stderr);

    const verifyRes = spawnSync(
      process.execPath,
      [
        join(COMPILER_ROOT, 'dist/generic-cli.js'),
        'verify-attestation',
        attPath,
        artPath,
        '--json',
      ],
      { encoding: 'utf8' },
    );
    assert.equal(verifyRes.status, 0, verifyRes.stderr);
    const verified = JSON.parse(verifyRes.stdout);
    assert.equal(verified.ok, true);
    assert.equal(verified.artifactMatched, true);
    assert.equal(verified.signedBy, pub2);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('9. examples/gallery/vault-dbc.lotus compiles cleanly with 0 lint warnings and valid walletChecks', () => {
  const vaultPath = join(COMPILER_ROOT, 'examples/gallery/vault-dbc.lotus');
  const source = readFileSync(vaultPath, 'utf8');
  const program = parseModuleSource(source, true, vaultPath);
  assert.ok(program.contracts.has('VaultDbC'));

  const bindings = {
    VaultDbC: {
      owner: pub1,
      guardian: pub2,
      recovery_height: 1000n,
    },
  };
  const art = compileContract(source, { contract: 'VaultDbC', bindings }, vaultPath);
  verifyArtifactSource(art);
  assertContractArtifact(art);

  const warnings = lintContract(source, { contract: 'VaultDbC', bindings }, vaultPath);
  assert.deepEqual(warnings, []);

  assert.equal(art.compiler.edition, '2026.3');
  assert.equal(art.semantics?.entityId, 'lotus:gallery/vault-dbc');
  assert.equal(art.semantics?.assumptions.length, 2);
  assert.equal(art.semantics?.invariants.length, 2);
  assert.deepEqual(
    art.semantics?.invariants.map(i => i.enforcement),
    ['consensus', 'wallet'],
  );

  const coin = { value: 10_000n, branches: [art.policy.root], paths: [[0]] };
  const plan = prepareContractCall(
    art,
    'preserve',
    {
      profile: art.target,
      chainId: '44'.repeat(32),
      prevTxid: '11'.repeat(32),
      prevIndex: 0,
      sequence: 0xffffffff,
      coin,
      outputs: [coin],
    },
    { signature: null },
  );
  assert.equal(plan.walletChecks?.length, 2);
  assert.deepEqual(plan.walletChecks?.map(c => c.kind), ['invariant', 'out']);
});

test('10. docs/lotus/lotus-language.md and web/lotus-net specs.mjs render interactive TS/Python/Dart tabs cleanly', () => {
  const docPath = join(REPO_ROOT, 'docs/lotus/lotus-language.md');
  const docText = readFileSync(docPath, 'utf8');
  assert.match(docText, /pragma edition "2026\.3";/);
  assert.match(docText, /<!--\s*sdk-tabs:start\s*-->/);
  assert.match(docText, /####\s+TypeScript/);
  assert.match(docText, /####\s+Python/);
  assert.match(docText, /####\s+Dart/);

  const specsScript = join(REPO_ROOT, 'web/lotus-net/scripts/specs.mjs');
  const runSpecs = spawnSync(process.execPath, [specsScript], {
    cwd: join(REPO_ROOT, 'web/lotus-net'),
    encoding: 'utf8',
  });
  assert.equal(runSpecs.status, 0, runSpecs.stderr);

  const renderedHtmlPath = join(REPO_ROOT, 'web/lotus-net/.spec-check/developers/specs/lotus-language/index.html');
  const html = readFileSync(renderedHtmlPath, 'utf8');
  assert.match(html, /data-sdk-tabs/);
  assert.match(html, /role="tablist"/);
  assert.match(html, />TypeScript<\/button>/);
  assert.match(html, />Python<\/button>/);
  assert.match(html, />Dart<\/button>/);
  assert.match(html, /Edition .*2026\.3/);
  assert.match(html, /vault-dbc\.lotus/);
});
