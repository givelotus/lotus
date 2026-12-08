import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1";
import { hex, unhex } from "../dist/compiler.js";
import {
  DEFAULT_COMPILER_EDITION,
  DEFAULT_OPTIMIZER_VERSION,
  OPTIMIZER_PASSES_BY_VERSION,
  SUPPORTED_COMPILER_EDITIONS,
  SUPPORTED_OPTIMIZER_VERSIONS,
  compileContract,
  compileGenericContract,
} from "../dist/generic.js";
import { optimizeInstructions } from "../dist/optimizer.js";
import {
  PackageError,
  SPEND_BUNDLE_SCHEMA,
  assertSpendBundleReproducibility,
  createSpendBundle,
  verifyBranchRootReproducibility,
  verifySpendBundleReproducibility,
  compilePackage,
  generateLock,
  parseManifest,
  updateLock,
} from "../dist/packages.js";
import {
  APPROVED_COST_SCHEDULE,
  estimateTransactionCuAndFee,
  finalizeTransactionCall,
  indexedByteFee,
  prepareTransactionCall,
  simulateFeeAndAdjustChange,
  SPEC_FEE_PARAMETERS,
  transactionCost,
} from "../dist/transaction-runtime.js";

const secret1 = unhex("00".repeat(31) + "01");
const secret2 = unhex("00".repeat(31) + "02");
const owner1 = hex(schnorr.getPublicKey(secret1));
const owner2 = hex(schnorr.getPublicKey(secret2));

const VAULT_SOURCE = `
function addBonus(base: Amount, bonus: Int): Amount {
  return base + bonus;
}

contract Vault<owner: PublicKey, backup: PublicKey, floor: Amount> {
  function spend(sig: Signature, amount: Amount) {
    require(addBonus(amount, 10) >= floor && checksig(sig, owner));
  }
  function recover(sig: Signature) {
    require(checksig(sig, backup));
  }
}
`;

const VAULT_BINDINGS = {
  Vault: {
    owner: owner1,
    backup: owner2,
    floor: 500n,
  },
};

test("immutable compiler editions and versioned optimizer pass table", () => {
  assert.deepEqual(SUPPORTED_COMPILER_EDITIONS, ["2026.1", "2026.2"]);
  assert.equal(DEFAULT_COMPILER_EDITION, "2026.2");
  assert.deepEqual(SUPPORTED_OPTIMIZER_VERSIONS, ["none", "v1", "v2"]);
  assert.equal(DEFAULT_OPTIMIZER_VERSION, "v1");
  assert.equal(typeof OPTIMIZER_PASSES_BY_VERSION.none, "function");
  assert.equal(typeof OPTIMIZER_PASSES_BY_VERSION.v1, "function");
  assert.equal(typeof OPTIMIZER_PASSES_BY_VERSION.v2, "function");

  const defaultArtifact = compileContract(VAULT_SOURCE, {
    contract: "Vault",
    bindings: VAULT_BINDINGS,
  });
  const explicitDefaultArtifact = compileGenericContract(VAULT_SOURCE, {
    contract: "Vault",
    bindings: VAULT_BINDINGS,
    edition: "2026.2",
    optimizerVersion: "v1",
  });
  assert.deepEqual(explicitDefaultArtifact, defaultArtifact);

  const unoptimizedLegacy = compileContract(VAULT_SOURCE, {
    contract: "Vault",
    bindings: VAULT_BINDINGS,
    optimize: false,
  });
  const explicitNoneArtifact = compileGenericContract(VAULT_SOURCE, {
    contract: "Vault",
    bindings: VAULT_BINDINGS,
    edition: "2026.2",
    optimizerVersion: "none",
  });
  assert.deepEqual(explicitNoneArtifact, unoptimizedLegacy);
  assert.notEqual(explicitNoneArtifact.policy.root, explicitDefaultArtifact.policy.root);
  assert.notEqual(
    explicitNoneArtifact.methods[0].scriptHex,
    explicitDefaultArtifact.methods[0].scriptHex,
  );

  // Unknown edition or optimizerVersion must fail deterministically
  assert.throws(
    () =>
      compileContract(VAULT_SOURCE, {
        contract: "Vault",
        bindings: VAULT_BINDINGS,
        edition: "2099.1",
      }),
    /E0133.*unsupported compiler edition/,
  );
  assert.throws(
    () =>
      compileContract(VAULT_SOURCE, {
        contract: "Vault",
        bindings: VAULT_BINDINGS,
        optimizerVersion: "v99",
      }),
    /E0134.*unsupported optimizerVersion/,
  );
  assert.throws(
    () =>
      compileContract(VAULT_SOURCE, {
        contract: "Vault",
        bindings: VAULT_BINDINGS,
        optimize: false,
        optimizerVersion: "v1",
      }),
    /E0134.*conflicting compile options/,
  );
  assert.throws(
    () =>
      compileContract(VAULT_SOURCE, {
        contract: "Vault",
        bindings: VAULT_BINDINGS,
        optimize: true,
        optimizerVersion: "none",
      }),
    /E0134.*conflicting compile options/,
  );
  assert.throws(
    () => optimizeInstructions([], 0, "v99"),
    /unsupported optimizerVersion/,
  );
});

test("SpendBundle belongs to packages rather than the generic compiler", async () => {
  const compiler = await import("../dist/generic.js");
  const packages = await import("../dist/packages.js");
  assert.equal(Object.hasOwn(compiler, "createSpendBundle"), false);
  assert.equal(typeof packages.createSpendBundle, "function");
});

test("SpendBundle source & optimizer edition pinning reproduces exact BranchRoot and detects tampering", () => {
  const v1Artifact = compileContract(
    VAULT_SOURCE,
    {
      contract: "Vault",
      bindings: VAULT_BINDINGS,
      edition: "2026.1",
      optimizerVersion: "v1",
    },
    "src/vault.lotus",
  );
  const noneArtifact = compileContract(
    VAULT_SOURCE,
    {
      contract: "Vault",
      bindings: VAULT_BINDINGS,
      edition: "2026.1",
      optimizerVersion: "none",
    },
    "src/vault.lotus",
  );

  const bundleV1 = createSpendBundle(
    v1Artifact,
    { "src/vault.lotus": VAULT_SOURCE },
    { edition: "2026.1", optimizerVersion: "v1", entryFile: "src/vault.lotus" },
  );
  assert.equal(bundleV1.schema, SPEND_BUNDLE_SCHEMA);
  assert.equal(bundleV1.edition, "2026.1");
  assert.equal(bundleV1.optimizerVersion, "v1");
  assert.equal(bundleV1.expectedRoot, v1Artifact.policy.root);
  assert.equal(bundleV1.sources.length, 1);
  assert.equal(bundleV1.sources[0].path, "src/vault.lotus");

  const verifiedV1 = verifyBranchRootReproducibility(bundleV1);
  assert.equal(verifiedV1.ok, true);
  assert.equal(verifiedV1.matchesRoot, true);
  assert.equal(verifiedV1.matchesMethods, true);
  assert.equal(verifiedV1.recomputedRoot, v1Artifact.policy.root);
  assert.deepEqual(assertSpendBundleReproducibility(bundleV1), v1Artifact);

  const bundleNone = createSpendBundle(noneArtifact, VAULT_SOURCE, {
    edition: "2026.1",
    optimizerVersion: "none",
    entryFile: "src/vault.lotus",
  });
  const verifiedNone = verifySpendBundleReproducibility(bundleNone);
  assert.equal(verifiedNone.ok, true);
  assert.equal(verifiedNone.recomputedRoot, noneArtifact.policy.root);

  // Tampering with source content is caught by BLAKE3 file digest verification
  const tamperedSource = {
    ...bundleV1,
    sources: [{ ...bundleV1.sources[0], content: VAULT_SOURCE + "\n// comment\n" }],
  };
  const badSourceRes = verifyBranchRootReproducibility(tamperedSource);
  assert.equal(badSourceRes.ok, false);
  assert.match(badSourceRes.error ?? "", /source digest mismatch/);

  // Changing optimizerVersion without recomputing expectedRoot fails bundle digest or BranchRoot match
  const wrongOptimizerBundle = createSpendBundle(v1Artifact, VAULT_SOURCE, {
    edition: "2026.1",
    optimizerVersion: "none",
    entryFile: "src/vault.lotus",
  });
  const wrongOptRes = verifyBranchRootReproducibility(wrongOptimizerBundle);
  assert.equal(wrongOptRes.ok, false);
  assert.equal(wrongOptRes.matchesRoot, false);
  assert.match(wrongOptRes.error ?? "", /recomputed BranchRoot .* does not match expected/);
});

test("lotus.toml and lotus.lock pin compiler edition and optimizer version for packages", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lotus-pkg-edition-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    const manifestV1 = [
      "[package]",
      'name = "pinned_vault"',
      'version = "0.1.0"',
      'kind = "contract"',
      'source = "src"',
      'entry = "main"',
      'modules = ["main"]',
      'edition = "2026.1"',
      'optimizer = "v1"',
      "",
    ].join("\n");
    writeFileSync(join(dir, "lotus.toml"), manifestV1);
    writeFileSync(join(dir, "src", "main.lotus"), VAULT_SOURCE);

    const parsed = parseManifest(manifestV1, "lotus.toml");
    assert.equal(parsed.edition, "2026.1");
    assert.equal(parsed.optimizer, "v1");

    const lockText = updateLock(dir);
    const lockJson = JSON.parse(lockText);
    assert.equal(lockJson.root.edition, "2026.1");
    assert.equal(lockJson.root.optimizer, "v1");

    const buildV1 = await compilePackage(dir, {
      contract: "Vault",
      bindings: VAULT_BINDINGS,
    });
    assert.equal(buildV1.artifact.build?.compiler.edition, "2026.1");
    assert.equal(buildV1.artifact.build?.compiler.optimizerVersion, "v1");
    assert.equal(buildV1.artifact.build?.compiler.profile, "optimized");

    // Conflicting compile option vs manifest optimizer is rejected
    await assert.rejects(
      () =>
        compilePackage(dir, {
          contract: "Vault",
          bindings: VAULT_BINDINGS,
          optimizerVersion: "none",
        }),
      (err) => err instanceof PackageError && err.code === "manifest",
    );

    // Changing manifest optimizer to "none" without updating lotus.lock fails with lock-mismatch
    const manifestNone = manifestV1.replace('optimizer = "v1"', 'optimizer = "none"');
    writeFileSync(join(dir, "lotus.toml"), manifestNone);
    await assert.rejects(
      () =>
        compilePackage(dir, {
          contract: "Vault",
          bindings: VAULT_BINDINGS,
        }),
      (err) => err instanceof PackageError && err.code === "lock-mismatch",
    );

    // Updating lotus.lock with optimizer = "none" compiles unoptimized and records optimizerVersion: "none"
    updateLock(dir);
    const buildNone = await compilePackage(dir, {
      contract: "Vault",
      bindings: VAULT_BINDINGS,
    });
    assert.equal(buildNone.artifact.build?.compiler.edition, "2026.1");
    assert.equal(buildNone.artifact.build?.compiler.optimizerVersion, "none");
    assert.equal(buildNone.artifact.build?.compiler.profile, "unoptimized");
    assert.notEqual(buildNone.artifact.policy.root, buildV1.artifact.policy.root);

    // Also support [build] section in lotus.toml
    const manifestBuildTable = [
      "[package]",
      'name = "pinned_vault"',
      'version = "0.1.0"',
      'kind = "contract"',
      'source = "src"',
      'entry = "main"',
      'modules = ["main"]',
      "",
      "[build]",
      'edition = "2026.1"',
      'optimizer_version = "v1"',
      "",
    ].join("\n");
    const parsedBuild = parseManifest(manifestBuildTable, "lotus.toml");
    assert.equal(parsedBuild.edition, "2026.1");
    assert.equal(parsedBuild.optimizer, "v1");

    // Existing diamond fixture lockfile remains 100% byte-identical when edition/optimizer are omitted
    const diamondDir = join(process.cwd(), "examples/packages/diamond");
    assert.equal(
      generateLock(diamondDir),
      readFileSync(join(diamondDir, "lotus.lock"), "utf8"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fee estimator and change adjuster use the approved fee rules", () => {
  // P05/D08 as approved 2026-11-18: 2 cu per wire byte, S_tx_knee = 18.
  assert.equal(APPROVED_COST_SCHEDULE.wireByteCu, 2n);
  assert.equal(APPROVED_COST_SCHEDULE.txKneeShift, 18n);

  const wallet = compileContract(
    "contract Wallet<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }",
    { contract: "Wallet", bindings: { Wallet: { owner: owner1 } } },
  );
  const issuer = compileContract(
    "token Issuer<owner: PublicKey> { function issue(amount: Amount, signature: Signature) { require(amount > 0); require(checksig(signature, owner)); } }",
    { contract: "Issuer", bindings: { Issuer: { owner: owner2 } } },
  );
  const nativeOut = (value) => ({ flags: 0, value, branches: [wallet.policy.root], paths: [[0]] });
  const tokenOut = (value) => ({ flags: 1, value, tokenId: issuer.policy.root, branches: [wallet.policy.root], paths: [[0]] });
  const spendInput = (value, prevTxid = "11".repeat(32)) => ({ kind: "spend", prevTxid, prevIndex: 0, sequence: 0xffffffff,
    coin: nativeOut(value), pathIndex: 0, witnesses: [{ artifact: wallet, methodName: "spend", args: { signature: null } }] });
  const baseIntent = {
    profile: "P01-P02-P03-candidate-2026-10-14",
    chainId: "44".repeat(32),
    fee: { parameters: SPEC_FEE_PARAMETERS },
    inputs: [spendInput(100_000n)],
    outputs: [nativeOut(12_000n), nativeOut(0n)],
  };

  // The estimate is the planner's requirement for the final shape: the byte fee, the
  // token-output burn and the cu share from the transaction's own cost.
  const sim = simulateFeeAndAdjustChange(baseIntent);
  assert.equal(sim.changeOutputIndex, 1);
  assert.equal(sim.totalNativeInputs, 100_000n);
  assert.equal(sim.nonChangeNativeOutputs, 12_000n);
  const plan = prepareTransactionCall(sim.adjustedIntent);
  assert.deepEqual(sim.estimate, plan.feeRequirement);
  assert.deepEqual(estimateTransactionCuAndFee(sim.adjustedIntent), plan.feeRequirement);
  assert.equal(sim.estimate.rule, "cu-share");
  assert.equal(sim.estimate.transactionCostCu, transactionCost(sim.estimate.linearCostCu, SPEC_FEE_PARAMETERS));
  assert.equal(sim.estimate.byteFeeAtoms, indexedByteFee(plan.projectedFullBytes, SPEC_FEE_PARAMETERS));
  assert.equal(sim.requiredFeeAtoms, sim.estimate.requiredFeeAtoms);
  assert.equal(plan.feeAtoms, sim.requiredFeeAtoms);
  assert.equal(sim.changeValue, 100_000n - 12_000n - sim.requiredFeeAtoms);
  assert.equal(sim.adjustedOutputs[1].value, sim.changeValue);
  const finalTx = finalizeTransactionCall(plan, Object.fromEntries(plan.requests.map((r) => [r.key, schnorr.sign(unhex(r.digest), secret1, new Uint8Array(32))])));
  assert.equal(finalTx.wire.length, sim.estimate.wireBytes);
  // Under the consensus rule a one-input payment pays exactly its byte fee.
  const floor = simulateFeeAndAdjustChange({ ...baseIntent, fee: { parameters: SPEC_FEE_PARAMETERS, rule: "consensus" } });
  assert.equal(floor.requiredFeeAtoms, BigInt(floor.estimate.wireBytes));

  // A token mint where the C14a token-output burn dominates.
  const parameters = { ...SPEC_FEE_PARAMETERS, dustLimitAtoms: 1_000n };
  const tokenMintIntent = { ...baseIntent, fee: { parameters, rule: "consensus" },
    inputs: [spendInput(50_000n, "22".repeat(32)), { kind: "mint", artifact: issuer, methodName: "issue", args: { signature: null } }],
    outputs: [tokenOut(500n), tokenOut(500n), nativeOut(10_000n), nativeOut(0n)] };
  const tokenSim = simulateFeeAndAdjustChange(tokenMintIntent);
  assert.equal(tokenSim.estimate.tokenOutputBurnAtoms, 4_000n); // 2 * 1000 * 2
  assert.equal(tokenSim.requiredFeeAtoms, 4_000n);
  assert.equal(tokenSim.changeOutputIndex, 3);
  assert.equal(tokenSim.changeValue, 50_000n - 10_000n - 4_000n);
  assert.equal(prepareTransactionCall(tokenSim.adjustedIntent).feeAtoms, 4_000n);

  assert.throws(() => simulateFeeAndAdjustChange({ ...baseIntent, outputs: [nativeOut(99_800n), nativeOut(0n)] }),
    /native inputs leave 200 atoms after the outputs, but the fee needs \d+ atoms/);
  const nearDust = 100_000n - sim.requiredFeeAtoms - 200n;
  assert.throws(() => simulateFeeAndAdjustChange({ ...baseIntent, outputs: [nativeOut(nearDust), nativeOut(0n)] }),
    /change of 200 atoms is below the dust limit of 546 atoms/);
  assert.throws(() => simulateFeeAndAdjustChange(tokenMintIntent, { changeOutputIndex: 0 }),
    /designated change output must be a native spendable output/);
});
