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
} from '../dist/std.js';

const PK1 = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const PK2 = 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
const PK3 = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
const HASH32 = '11'.repeat(32);
const TOKEN32 = '22'.repeat(32);

const SAMPLE_BINDINGS = {
  'std/tokens/standard-transfer-rules': {},
  'std/tokens/fixed-supply-token': { seed_txid: HASH32, seed_vout: 0n, total_supply: 21000000n, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/supply-controller': { issuer: PK1, token_id: TOKEN32, max_supply: 1000000n },
  'std/tokens/capped-supply-token': { controller: HASH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/voucher-mint-token': { issuer: PK1, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/lrc20': { issuer: PK1, metadata_hash: HASH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/tokens/stateful-token-rules': {},
  'std/tokens/stateful-token': { issuer: PK1 },
  'std/tokens/upgradable-rules': { governance: PK1 },
  'std/tokens/upgradable-token': { issuer: PK1, initial_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/nft/unique-nft': { seed_txid: HASH32, seed_vout: 0n, metadata_hash: HASH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/nft/collection-authority': { creator: PK1, collection_token: TOKEN32, max_items: 1000n },
  'std/nft/collection-mint': { authority: HASH32, transfer_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT },
  'std/nft/royalty-transfer-rules': { creator: PK1, creator_wallet: HASH32, min_royalty_xpi: 1000n },
  'std/custody/single-owner-wallet': { owner: PK1 },
  'std/custody/multisig-2of3': { pk1: PK1, pk2: PK2, pk3: PK3 },
  'std/custody/vault-with-recovery': { owner: PK1, guardian: PK2, recovery_height: 100000n },
  'std/custody/htlc': { recipient: PK1, refund_key: PK2, secret_hash: HASH32, refund_time: 1800000000n },
  'std/custody/arbiter-escrow': { buyer: PK1, seller: PK2, arbiter: PK3, timeout_height: 75000n },
  'std/defi/indexed-limit-order': { maker: PK1, maker_payout: HASH32, quote_token: TOKEN32, quote_rules: UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, price_num: 3n, price_den: 2n, min_fill: 1000n },
  'std/defi/amm-pool-v2': { token0: TOKEN32, token1: HASH32, reserve_branch: HASH32, fee_bps: 30n, min_liquidity: 1000n },
};

test('StandardTransferRules matches universal PadmaSwap BranchRoot exactly', () => {
  const { artifact, warnings } = compileStandardContract('std/tokens/standard-transfer-rules');
  assert.equal(warnings.length, 0);
  assert.equal(artifact.policy.root, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
  assert.equal(identifyStandardTemplate(artifact.policy.root)?.id, 'std/tokens/standard-transfer-rules');
});

test('all 21 canonical standard contracts compile cleanly with zero lint warnings and reproducible SpendBundles', () => {
  assert.equal(STANDARD_CONTRACTS.length, 21);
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
