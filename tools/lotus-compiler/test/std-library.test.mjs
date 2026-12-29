import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyArtifactSource } from '../dist/generic.js';
import { createSpendBundle, verifySpendBundleReproducibility } from '../dist/packages.js';
import {
  STANDARD_CONTRACTS,
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  ammPoolTemplateBindings,
  compileStandardContract,
  deriveCanonicalControllerRoot,
  findAuthorityControllerOutput,
  identifyStandardTemplate,
  readAmmPoolOutputs,
  readStandardContractSource,
  verifyAuthorityControllerCoin,
  verifyAuthorityGenesis,
  verifyCanonicalControllerRoot,
} from '../dist/std.js';
import { hex } from '../dist/compiler.js';
import { stateHash, vmNumber } from '../dist/vm.js';

const PK1 = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const PK2 = 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
const PK3 = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
const HASH32 = '11'.repeat(32);
const TOKEN32 = '22'.repeat(32);

const AUTH32 = '33'.repeat(32);
const NONE32 = '00'.repeat(32);

const SAMPLE_BINDINGS = {
  'std/tokens/authority-token': { seed_txid: HASH32, seed_vout: 0n, controller_root: HASH32 },
  'std/tokens/standard-transfer-rules': {},
  'std/tokens/fixed-supply-token': { seed_txid: HASH32, seed_vout: 0n, total_supply: 21000000n, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/supply-controller': { issuer: PK1, max_supply: 1000000n },
  'std/tokens/capped-supply-token': { authority_token: AUTH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/voucher-mint-token': { issuer: PK1, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/lrc20': { issuer: PK1, metadata_hash: HASH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/stateful-token-rules': {},
  'std/tokens/stateful-token': { issuer: PK1 },
  'std/tokens/upgradable-rules': { governance: PK1 },
  'std/tokens/upgradable-token': { issuer: PK1, initial_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/nft/unique-nft': { seed_txid: HASH32, seed_vout: 0n, metadata_hash: HASH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/nft/collection-authority': { creator: PK1, max_items: 1000n },
  'std/nft/collection-mint': { authority_token: AUTH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/nft/royalty-transfer-rules': { creator: PK1, creator_wallet: HASH32, min_royalty_xpi: 1000n },
  'std/custody/single-owner-wallet': { owner: PK1 },
  'std/custody/multisig-2of3': { pk1: PK1, pk2: PK2, pk3: PK3 },
  'std/custody/vault-with-recovery': { owner: PK1, guardian: PK2, recovery_height: 100000n },
  'std/custody/htlc': { recipient: PK1, refund_key: PK2, secret_hash: HASH32, refund_time: 1800000000n },
  'std/custody/arbiter-escrow': { buyer: PK1, seller: PK2, arbiter: PK3, timeout_height: 75000n },
  'std/defi/indexed-limit-order': { maker: PK1, maker_payout: HASH32, quote_token: TOKEN32, quote_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, price_num: 3n, price_den: 2n, min_fill: 1000n },
  'std/defi/amm-reserve': { authority_token: AUTH32 },
  'std/defi/amm-lp-token': { authority_token: AUTH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/defi/amm-pool-v2': {
    token0: NONE32,
    token0_rules: NONE32,
    token1: TOKEN32,
    token1_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    fee_bps: 30n,
    min_liquidity: 1000n,
    ...ammPoolTemplateBindings(UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT),
  },
};

test('StandardTransferRules matches universal PadmaSwap BranchRoot exactly', () => {
  const { artifact, warnings } = compileStandardContract('std/tokens/standard-transfer-rules');
  assert.equal(warnings.length, 0);
  assert.equal(artifact.policy.root, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
  assert.equal(identifyStandardTemplate(artifact.policy.root)?.id, 'std/tokens/standard-transfer-rules');
});

test('all 24 canonical standard contracts compile cleanly with zero lint warnings and reproducible SpendBundles', () => {
  assert.equal(STANDARD_CONTRACTS.length, 24);
  assert.deepEqual(STANDARD_CONTRACTS.map(spec => spec.id).sort(), Object.keys(SAMPLE_BINDINGS).sort());
  for (const spec of STANDARD_CONTRACTS) {
    const bindings = SAMPLE_BINDINGS[spec.id];
    assert.ok(bindings !== undefined, `missing sample bindings for ${spec.id}`);
    const { artifact, warnings } = compileStandardContract(spec.id, bindings);
    assert.equal(warnings.length, 0, `${spec.id} emitted lint warnings: ${warnings.map(w => `${w.code}: ${w.message}`).join('; ')}`);
    assert.equal(artifact.kind, spec.kind);
    verifyArtifactSource(artifact);
    // Verify SpendBundle reproducibility round-trip.
    const bundle = createSpendBundle(artifact, readStandardContractSource(spec.id));
    const check = verifySpendBundleReproducibility(bundle);
    assert.equal(check.ok, true, `${spec.id} SpendBundle failed reproducibility: ${check.error}`);
  }
});

test('acyclic bindings for AMM, capped-supply token, and NFT collection converge in one pass', () => {
  // Pass 1: derive from seed outpoint only; Pass 2: re-derive and assert exact fixed point.
  const deriveAmm = () => {
    const ctrl = compileStandardContract('std/defi/amm-pool-v2', {
      token0: NONE32,
      token0_rules: NONE32,
      token1: TOKEN32,
      token1_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
      fee_bps: 30n,
      min_liquidity: 1000n,
      ...ammPoolTemplateBindings(UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT),
    }).artifact.policy.root;
    const auth = compileStandardContract('std/tokens/authority-token', { seed_txid: HASH32, seed_vout: 0n, controller_root: ctrl }).artifact.policy.root;
    const reserve = compileStandardContract('std/defi/amm-reserve', { authority_token: auth }).artifact.policy.root;
    const lp = compileStandardContract('std/defi/amm-lp-token', {
      authority_token: auth,
      transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    }).artifact.policy.root;
    return { ctrl, auth, reserve, lp };
  };
  assert.deepEqual(deriveAmm(), deriveAmm());

  const deriveCapped = () => {
    const ctrl = compileStandardContract('std/tokens/supply-controller', { issuer: PK1, max_supply: 1000000n }).artifact.policy.root;
    const auth = compileStandardContract('std/tokens/authority-token', { seed_txid: HASH32, seed_vout: 1n, controller_root: ctrl }).artifact.policy.root;
    const tok = compileStandardContract('std/tokens/capped-supply-token', { authority_token: auth, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT }).artifact.policy.root;
    return { ctrl, auth, tok };
  };
  assert.deepEqual(deriveCapped(), deriveCapped());

  const deriveNft = () => {
    const ctrl = compileStandardContract('std/nft/collection-authority', { creator: PK1, max_items: 100n }).artifact.policy.root;
    const auth = compileStandardContract('std/tokens/authority-token', { seed_txid: HASH32, seed_vout: 2n, controller_root: ctrl }).artifact.policy.root;
    const mint = compileStandardContract('std/nft/collection-mint', { authority_token: auth, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT }).artifact.policy.root;
    return { ctrl, auth, mint };
  };
  assert.deepEqual(deriveNft(), deriveNft());
});

test('verifyAuthorityGenesis matches canonical authority-genesis.json vectors', () => {
  const vectorsPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'vectors', 'authority-genesis.json');
  const vectors = JSON.parse(readFileSync(vectorsPath, 'utf8'));
  for (const c of vectors.cases) {
    const res = verifyAuthorityGenesis({
      seedTxid: vectors.seedTxid,
      seedVout: vectors.seedVout,
      authorityTokenId: c.authorityTokenId ?? vectors.authorityTokenId,
      controllerRoot: vectors.controllerRoot,
      inputs: c.inputs,
      outputs: c.outputs,
    });
    assert.equal(res.ok, c.expectOk, `${c.name}: ${JSON.stringify(res)}`);
    if (!c.expectOk && c.expectReasonMatch) {
      assert.match(res.reason, new RegExp(c.expectReasonMatch, 'i'), `${c.name}: unexpected reason ${res.reason}`);
    }
  }
});

test('verifyAuthorityGenesis rejects V15 forged/re-mintable authority token at canonical AmmPoolV2 root', () => {
  const ammCtrl = compileStandardContract('std/defi/amm-pool-v2', {
    token0: NONE32,
    token0_rules: NONE32,
    token1: TOKEN32,
    token1_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    fee_bps: 30n,
    min_liquidity: 1000n,
    ...ammPoolTemplateBindings(UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT),
  }).artifact.policy.root;
  const fakeAuthTokenId = '99'.repeat(32);
  const res = verifyAuthorityGenesis({
    seedTxid: HASH32,
    seedVout: 0,
    authorityTokenId: fakeAuthTokenId,
    controllerRoot: ammCtrl,
    inputs: [
      { kind: 'spend', prevTxid: HASH32, prevIndex: 0 },
      { kind: 'mint', tokenId: fakeAuthTokenId },
    ],
    outputs: [
      {
        flags: 1,
        value: 1n,
        tokenId: fakeAuthTokenId,
        branches: [ammCtrl],
        paths: [[0]],
      },
    ],
  });
  assert.equal(res.ok, false, `V15 fake authority token must be rejected, got: ${JSON.stringify(res)}`);
  assert.match(res.reason, /AuthorityToken/i);

  // Genuine AuthorityToken<HASH32, 0, ammCtrl> is accepted.
  const realAuthId = compileStandardContract('std/tokens/authority-token', {
    seed_txid: HASH32,
    seed_vout: 0n,
    controller_root: ammCtrl,
  }).artifact.policy.root;
  const okRes = verifyAuthorityGenesis({
    seedTxid: HASH32,
    seedVout: 0,
    authorityTokenId: realAuthId,
    controllerRoot: ammCtrl,
    inputs: [
      { kind: 'spend', prevTxid: HASH32, prevIndex: 0 },
      { kind: 'mint', tokenId: realAuthId },
    ],
    outputs: [
      {
        flags: 1,
        value: 1n,
        tokenId: realAuthId,
        branches: [ammCtrl],
        paths: [[0]],
      },
    ],
  });
  assert.deepEqual(okRes, { ok: true });
});

test('deriveCanonicalControllerRoot / verifyCanonicalControllerRoot reject V17 tampered-slice AMM pools', () => {
  const canonicalSpec = {
    kind: 'amm-pool-v2',
    token0: NONE32,
    token0Rules: NONE32,
    token1: TOKEN32,
    token1Rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    feeBps: 30n,
    minLiquidity: 1000n,
    lpTransferRules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  };
  const canonicalRoot = deriveCanonicalControllerRoot(canonicalSpec);
  assert.deepEqual(verifyCanonicalControllerRoot(canonicalRoot, canonicalSpec), { ok: true });

  // V17: flip 1 byte in reserve_suffix -> yields a different AmmPoolV2 controller root.
  const b = ammPoolTemplateBindings(UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
  const tamperedSuffix = (b.reserve_suffix.slice(0, 2) === '00' ? '01' : '00') + b.reserve_suffix.slice(2);
  const tamperedCtrlRoot = compileStandardContract('std/defi/amm-pool-v2', {
    token0: NONE32,
    token0_rules: NONE32,
    token1: TOKEN32,
    token1_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    fee_bps: 30n,
    min_liquidity: 1000n,
    ...b,
    reserve_suffix: tamperedSuffix,
  }).artifact.policy.root;
  assert.notEqual(tamperedCtrlRoot, canonicalRoot);

  const v17Check = verifyCanonicalControllerRoot(tamperedCtrlRoot, canonicalSpec);
  assert.equal(v17Check.ok, false, `V17 tampered-slice controller root must be rejected: ${JSON.stringify(v17Check)}`);
  assert.match(v17Check.reason, /canonical amm-pool-v2 root/i);

  // Even with a genuine AuthorityToken for the tampered controller, verifyAuthorityGenesis with
  // expectedController rejects V17.
  const tamperedAuthId = compileStandardContract('std/tokens/authority-token', {
    seed_txid: HASH32,
    seed_vout: 0n,
    controller_root: tamperedCtrlRoot,
  }).artifact.policy.root;
  const genesisV17 = verifyAuthorityGenesis({
    seedTxid: HASH32,
    seedVout: 0,
    authorityTokenId: tamperedAuthId,
    controllerRoot: tamperedCtrlRoot,
    expectedController: canonicalSpec,
    inputs: [
      { kind: 'spend', prevTxid: HASH32, prevIndex: 0 },
      { kind: 'mint', tokenId: tamperedAuthId },
    ],
    outputs: [
      {
        flags: 1,
        value: 1n,
        tokenId: tamperedAuthId,
        branches: [tamperedCtrlRoot],
        paths: [[0]],
      },
    ],
  });
  assert.equal(genesisV17.ok, false);
  assert.match(genesisV17.reason, /canonical amm-pool-v2 root/i);

  // SupplyController and NFTCollectionAuthority canonical root checks also work.
  const supSpec = { kind: 'supply-controller', issuer: PK1, maxSupply: 1_000_000n };
  const supRoot = deriveCanonicalControllerRoot(supSpec);
  assert.deepEqual(verifyCanonicalControllerRoot(supRoot, supSpec), { ok: true });
  assert.equal(verifyCanonicalControllerRoot(HASH32, supSpec).ok, false);

  const nftSpec = { kind: 'nft-collection-authority', creator: PK1, maxItems: 100n };
  const nftRoot = deriveCanonicalControllerRoot(nftSpec);
  assert.deepEqual(verifyCanonicalControllerRoot(nftRoot, nftSpec), { ok: true });
  assert.equal(verifyCanonicalControllerRoot(HASH32, nftSpec).ok, false);
});

test('pool and authority controller readers reject 0-value copies (A9 / XC5)', () => {
  const canonicalSpec = {
    kind: 'amm-pool-v2',
    token0: NONE32,
    token0Rules: NONE32,
    token1: TOKEN32,
    token1Rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    feeBps: 30n,
    minLiquidity: 1000n,
    lpTransferRules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  };
  const ammCtrlRoot = deriveCanonicalControllerRoot(canonicalSpec);
  const authId = compileStandardContract('std/tokens/authority-token', {
    seed_txid: HASH32,
    seed_vout: 0n,
    controller_root: ammCtrlRoot,
  }).artifact.policy.root;
  const reserveBranch = compileStandardContract('std/defi/amm-reserve', {
    authority_token: authId,
  }).artifact.policy.root;
  const attackerRoot = '44'.repeat(32);

  const stateOf = (...nums) => hex(stateHash(nums.map(n => vmNumber(BigInt(n), 16))));
  const fakeState = stateOf(9_000_000_000n, 1n, 9n);
  const realR0 = 1_100_000n, realR1 = 363_736n, realLp = 632_455n;
  const realState = stateOf(realR0, realR1, realLp);

  const zeroDecoy = {
    flags: 5,
    value: 0n,
    tokenId: authId,
    branches: [ammCtrlRoot],
    paths: [[0]],
    stateRoot: fakeState,
  };
  const realCtrl = {
    flags: 5,
    value: 1n,
    tokenId: authId,
    branches: [ammCtrlRoot],
    paths: [[0]],
    stateRoot: realState,
  };
  const reserve0Out = {
    flags: 0,
    value: realR0,
    branches: [reserveBranch],
    paths: [[0]],
  };
  const reserve1Out = {
    flags: 1,
    value: realR1,
    tokenId: TOKEN32,
    branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, reserveBranch],
    paths: [[0, 1]],
  };
  const payoutOut = {
    flags: 1,
    value: 36_264n,
    tokenId: TOKEN32,
    branches: [UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, attackerRoot],
    paths: [[0, 1]],
  };

  // Single-coin check rejects the 0-value copy and accepts the value=1 coin.
  const coinCheckBad = verifyAuthorityControllerCoin({
    authorityTokenId: authId,
    controllerRoot: ammCtrlRoot,
    expectedController: canonicalSpec,
    output: zeroDecoy,
    requireState: true,
  });
  assert.equal(coinCheckBad.ok, false);
  assert.match(coinCheckBad.reason, /value must be 1/i);

  assert.deepEqual(
    verifyAuthorityControllerCoin({
      authorityTokenId: authId,
      controllerRoot: ammCtrlRoot,
      expectedController: canonicalSpec,
      output: realCtrl,
      requireState: true,
      expectedStateRoot: realState,
    }),
    { ok: true },
  );

  // XC5 layout: 0-value decoy at output 0, real value=1 controller at output 4.
  const xc5Outputs = [zeroDecoy, reserve0Out, reserve1Out, payoutOut, realCtrl];
  const found = findAuthorityControllerOutput({
    authorityTokenId: authId,
    controllerRoot: ammCtrlRoot,
    expectedController: canonicalSpec,
    outputs: xc5Outputs,
    requireState: true,
  });
  assert.equal(found.ok, true);
  assert.equal(found.outputIndex, 4);
  assert.equal(found.stateRoot, realState);
  assert.equal(found.skippedZeroValueCopies, 1);

  const poolRead = readAmmPoolOutputs({
    authorityTokenId: authId,
    spec: canonicalSpec,
    outputs: xc5Outputs,
    totalLp: realLp,
  });
  assert.equal(poolRead.ok, true);
  assert.equal(poolRead.controllerIndex, 4);
  assert.equal(poolRead.stateRoot, realState);
  assert.equal(poolRead.reserve0, realR0);
  assert.equal(poolRead.reserve1, realR1);
  assert.equal(poolRead.skippedZeroValueCopies, 1);

  // XC5 with extra attacker path on reserve0 is also rejected by readAmmPoolOutputs.
  const xc5ExtraPath = readAmmPoolOutputs({
    authorityTokenId: authId,
    spec: canonicalSpec,
    outputs: [
      zeroDecoy,
      { ...reserve0Out, branches: [reserveBranch, attackerRoot], paths: [[0], [0, 1]] },
      reserve1Out,
      payoutOut,
      realCtrl,
    ],
    totalLp: realLp,
  });
  assert.equal(xc5ExtraPath.ok, false);
  assert.match(xc5ExtraPath.reason, /reserve0.*exact branches/i);

  // Standalone spoof tx containing ONLY the 0-value decoy is rejected.
  const decoyOnly = findAuthorityControllerOutput({
    authorityTokenId: authId,
    controllerRoot: ammCtrlRoot,
    outputs: [zeroDecoy],
    requireState: true,
  });
  assert.equal(decoyOnly.ok, false);
  assert.match(decoyOnly.reason, /no value-1.*rejected 1 zero-value/i);

  const poolDecoyOnly = readAmmPoolOutputs({
    authorityTokenId: authId,
    spec: canonicalSpec,
    outputs: [zeroDecoy, reserve0Out, reserve1Out],
    totalLp: realLp,
  });
  assert.equal(poolDecoyOnly.ok, false);
  assert.match(poolDecoyOnly.reason, /no value-1.*zero-value/i);

  // Reject value != 1 (2n), burn flag, wrong stateRoot, and multiple value=1 outputs.
  assert.equal(
    findAuthorityControllerOutput({
      authorityTokenId: authId,
      controllerRoot: ammCtrlRoot,
      outputs: [{ ...realCtrl, value: 2n }],
      requireState: true,
    }).ok,
    false,
  );
  assert.equal(
    findAuthorityControllerOutput({
      authorityTokenId: authId,
      controllerRoot: ammCtrlRoot,
      outputs: [{ ...realCtrl, flags: 3 }],
      requireState: true,
    }).ok,
    false,
  );
  assert.equal(
    findAuthorityControllerOutput({
      authorityTokenId: authId,
      controllerRoot: ammCtrlRoot,
      outputs: [realCtrl, realCtrl],
      requireState: true,
    }).ok,
    false,
  );
  assert.equal(
    readAmmPoolOutputs({
      authorityTokenId: authId,
      spec: canonicalSpec,
      outputs: [realCtrl, reserve0Out, reserve1Out],
      totalLp: realLp + 1n,
    }).ok,
    false,
  );

  // Works equally for SupplyController and NFTCollectionAuthority with a 0-value decoy at output 0.
  const supSpec = { kind: 'supply-controller', issuer: PK1, maxSupply: 1_000_000n };
  const supRoot = deriveCanonicalControllerRoot(supSpec);
  const supAuthId = compileStandardContract('std/tokens/authority-token', {
    seed_txid: HASH32,
    seed_vout: 1n,
    controller_root: supRoot,
  }).artifact.policy.root;
  const supFound = findAuthorityControllerOutput({
    authorityTokenId: supAuthId,
    controllerRoot: supRoot,
    expectedController: supSpec,
    outputs: [
      { flags: 5, value: 0n, tokenId: supAuthId, branches: [supRoot], paths: [[0]], stateRoot: stateOf(0n, 0n) },
      { flags: 5, value: 1n, tokenId: supAuthId, branches: [supRoot], paths: [[0]], stateRoot: stateOf(0n, 1n) },
    ],
    requireState: true,
  });
  assert.equal(supFound.ok, true);
  assert.equal(supFound.outputIndex, 1);
  assert.equal(supFound.skippedZeroValueCopies, 1);
});
