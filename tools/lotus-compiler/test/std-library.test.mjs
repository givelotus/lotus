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
  compileStandardContract,
  identifyStandardTemplate,
  readStandardContractSource,
  verifyAuthorityGenesis,
} from '../dist/std.js';

const PK1 = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const PK2 = 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
const PK3 = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
const HASH32 = '11'.repeat(32);
const TOKEN32 = '22'.repeat(32);

const AUTH32 = '33'.repeat(32);
const LP32 = '44'.repeat(32);
const NONE32 = '00'.repeat(32);

const SAMPLE_BINDINGS = {
  'std/tokens/authority-token': { seed_txid: HASH32, seed_vout: 0n },
  'std/tokens/standard-transfer-rules': {},
  'std/tokens/fixed-supply-token': { seed_txid: HASH32, seed_vout: 0n, total_supply: 21000000n, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/supply-controller': { issuer: PK1, authority_token: AUTH32, token_id: TOKEN32, max_supply: 1000000n },
  'std/tokens/capped-supply-token': { authority_token: AUTH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/voucher-mint-token': { issuer: PK1, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/lrc20': { issuer: PK1, metadata_hash: HASH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/stateful-token-rules': {},
  'std/tokens/stateful-token': { issuer: PK1 },
  'std/tokens/upgradable-rules': { governance: PK1 },
  'std/tokens/upgradable-token': { issuer: PK1, initial_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/nft/unique-nft': { seed_txid: HASH32, seed_vout: 0n, metadata_hash: HASH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/nft/collection-authority': { creator: PK1, authority_token: AUTH32, collection_token: TOKEN32, max_items: 1000n },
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
    authority_token: AUTH32,
    token0: NONE32,
    token0_rules: NONE32,
    token1: TOKEN32,
    token1_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
    reserve_branch: HASH32,
    lp_token: LP32,
    fee_bps: 30n,
    min_liquidity: 1000n,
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
    const auth = compileStandardContract('std/tokens/authority-token', { seed_txid: HASH32, seed_vout: 0n }).artifact.policy.root;
    const reserve = compileStandardContract('std/defi/amm-reserve', { authority_token: auth }).artifact.policy.root;
    const lp = compileStandardContract('std/defi/amm-lp-token', { authority_token: auth, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT }).artifact.policy.root;
    const ctrl = compileStandardContract('std/defi/amm-pool-v2', {
      authority_token: auth,
      token0: NONE32,
      token0_rules: NONE32,
      token1: TOKEN32,
      token1_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
      reserve_branch: reserve,
      lp_token: lp,
      fee_bps: 30n,
      min_liquidity: 1000n,
    }).artifact.policy.root;
    return { auth, reserve, lp, ctrl };
  };
  assert.deepEqual(deriveAmm(), deriveAmm());

  const deriveCapped = () => {
    const auth = compileStandardContract('std/tokens/authority-token', { seed_txid: HASH32, seed_vout: 1n }).artifact.policy.root;
    const tok = compileStandardContract('std/tokens/capped-supply-token', { authority_token: auth, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT }).artifact.policy.root;
    const ctrl = compileStandardContract('std/tokens/supply-controller', { issuer: PK1, authority_token: auth, token_id: tok, max_supply: 1000000n }).artifact.policy.root;
    return { auth, tok, ctrl };
  };
  assert.deepEqual(deriveCapped(), deriveCapped());

  const deriveNft = () => {
    const auth = compileStandardContract('std/tokens/authority-token', { seed_txid: HASH32, seed_vout: 2n }).artifact.policy.root;
    const mint = compileStandardContract('std/nft/collection-mint', { authority_token: auth, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT }).artifact.policy.root;
    const ctrl = compileStandardContract('std/nft/collection-authority', { creator: PK1, authority_token: auth, collection_token: mint, max_items: 100n }).artifact.policy.root;
    return { auth, mint, ctrl };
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
      authorityTokenId: vectors.authorityTokenId,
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
