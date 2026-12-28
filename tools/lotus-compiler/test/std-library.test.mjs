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
  identifyStandardTemplate,
  readStandardContractSource,
  verifyAuthorityGenesis,
  verifyCanonicalControllerRoot,
} from '../dist/std.js';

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
