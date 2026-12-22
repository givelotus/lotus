import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  configFile: 'vite.live.config.js', server: { middlewareMode: true }, appType: 'custom',
});
const storage = new Map();
let failLegacyRemoval = false;
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => {
    if (failLegacyRemoval && key.startsWith('vase-regtest-disposable-seed:')) throw new Error('simulated interrupted plaintext cleanup');
    storage.delete(key);
  },
};
try {
  const {
    RECOVERY_SHARE_PRESETS,
    decodeRecoveryCode,
    encodeRecoveryCode,
    encodeRecoveryShares,
    inspectRecoveryInput,
    nextRecoverySharePresetIndex,
    verifyRecoveryMatchesSeed,
  } = await server.ssrLoadModule('/src/recovery-code.js');
  const cryptoModule = await server.ssrLoadModule('/src/account-wallet-envelope.js');
  const account = await server.ssrLoadModule('/src/account-wallet-local.js');
  const { archiveVault, backup, openVault, vaultStatus } = await server.ssrLoadModule('/src/vault.js');
  const seed = new Uint8Array(32).fill(42);
  const checkpoint = '23'.repeat(32);
  const code = encodeRecoveryCode(seed, checkpoint);
  assert.match(code, /^ms10vases/);
  assert.deepEqual(decodeRecoveryCode(code, checkpoint), seed);
  assert.throws(() => decodeRecoveryCode(code, '32'.repeat(32)), /different Lotus test network/);
  assert.throws(() => decodeRecoveryCode(code.slice(0, -1) + '!', checkpoint), /valid Vase recovery code/);
  const shares = encodeRecoveryShares(seed, checkpoint, 3, 5);
  assert.equal(shares.length, 5);
  assert.deepEqual(decodeRecoveryCode([shares[0], shares[2], shares[4]].join('\n'), checkpoint), seed);
  assert.throws(() => decodeRecoveryCode(shares.slice(0, 2).join('\n'), checkpoint), /valid Vase recovery code/);
  assert.throws(() => decodeRecoveryCode([shares[0], shares[0], shares[2]].join('\n'), checkpoint), /valid Vase recovery code/);
  assert.throws(() => decodeRecoveryCode(shares.slice(0, 3).join('\n'), '32'.repeat(32)), /different Lotus test network/);

  // Tap-to-cycle share presets: 2 of 3 -> 3 of 5 -> 5 of 7 -> 6 of 10 -> 2 of 3
  assert.deepEqual(
    RECOVERY_SHARE_PRESETS.map(p => [p.threshold, p.count, p.label]),
    [
      [2, 3, '2 of 3'],
      [3, 5, '3 of 5'],
      [5, 7, '5 of 7'],
      [6, 10, '6 of 10'],
    ],
  );
  let presetIdx = 0;
  const cycledLabels = [];
  for (let i = 0; i < 5; i++) {
    cycledLabels.push(RECOVERY_SHARE_PRESETS[presetIdx].label);
    presetIdx = nextRecoverySharePresetIndex(presetIdx);
  }
  assert.deepEqual(cycledLabels, ['2 of 3', '3 of 5', '5 of 7', '6 of 10', '2 of 3']);

  // All presets (including 6 of 10) and arbitrary k = 2..9 encode, auto-detect, and recover cleanly.
  for (const { threshold, count } of [...RECOVERY_SHARE_PRESETS, { threshold: 9, count: 10 }]) {
    const presetShares = encodeRecoveryShares(seed, checkpoint, threshold, count);
    assert.equal(presetShares.length, count);
    const partial = inspectRecoveryInput(presetShares.slice(0, threshold - 1).join('\n'), checkpoint);
    assert.equal(partial.state, 'incomplete');
    assert.equal(partial.kind, 'shares');
    assert.equal(partial.threshold, threshold);
    assert.equal(partial.entered, threshold - 1);
    assert.match(partial.message, new RegExp(`^${threshold - 1} of ${threshold} Recovery Shares entered`));

    const ready = inspectRecoveryInput(presetShares.slice(0, threshold).join('\n'), checkpoint);
    assert.equal(ready.state, 'valid');
    assert.equal(ready.kind, 'shares');
    assert.equal(ready.threshold, threshold);
    assert.equal(ready.entered, threshold);
    assert.match(ready.message, new RegExp(`^${threshold} of ${threshold} Recovery Shares ready`));
    assert.deepEqual(decodeRecoveryCode(presetShares.slice(0, threshold).join('\n'), checkpoint), seed);
  }

  // Incremental live auto-detection edge cases
  assert.equal(inspectRecoveryInput('   ', checkpoint).state, 'empty');
  assert.equal(inspectRecoveryInput(code, checkpoint).state, 'valid');
  assert.equal(inspectRecoveryInput(code.toUpperCase(), checkpoint).state, 'valid');
  assert.equal(inspectRecoveryInput(code, '32'.repeat(32)).state, 'invalid');
  assert.match(inspectRecoveryInput(code, '32'.repeat(32)).message, /different Lotus test network/);
  assert.equal(inspectRecoveryInput(code.slice(0, -1) + '!', checkpoint).state, 'invalid');
  assert.match(inspectRecoveryInput(code.slice(0, -1) + '!', checkpoint).message, /Invalid Recovery Code checksum/);
  // Single k=0 code + stray share from same wallet recovers cleanly via the k=0 code
  assert.equal(inspectRecoveryInput([code, shares[0]].join('\n'), checkpoint).state, 'valid');
  assert.deepEqual(decodeRecoveryCode([code, shares[0]].join('\n'), checkpoint), seed);
  // Duplicate share alone (below threshold) is rejected
  assert.equal(inspectRecoveryInput([shares[0], shares[0]].join('\n'), checkpoint).state, 'invalid');
  assert.match(inspectRecoveryInput([shares[0], shares[0]].join('\n'), checkpoint).message, /Duplicate share index/);
  // Mismatched incomplete shares (below threshold in both generations)
  const otherShares = encodeRecoveryShares(seed, checkpoint, 3, 5);
  assert.notEqual(shares[0].slice(4, 8), otherShares[0].slice(4, 8));
  assert.equal(inspectRecoveryInput([shares[0], otherShares[1]].join('\n'), checkpoint).state, 'invalid');
  assert.match(inspectRecoveryInput([shares[0], otherShares[1]].join('\n'), checkpoint).message, /Mismatched share ID/);
  // Extra shares from the same split (4 of 5 for 3-of-5) recover cleanly!
  assert.equal(inspectRecoveryInput(shares.slice(0, 4).join('\n'), checkpoint).state, 'valid');
  assert.deepEqual(decodeRecoveryCode(shares.slice(0, 4).join('\n'), checkpoint), seed);

  // Multi-generation pool: 3 shares of gen 1 + 1 stray share of gen 2 + malformed line -> recovers cleanly
  const mixedPool = [otherShares[0], shares[0], 'ms12invalid', shares[2], shares[4]].join('\n');
  assert.equal(inspectRecoveryInput(mixedPool, checkpoint).state, 'valid');
  assert.deepEqual(decodeRecoveryCode(mixedPool, checkpoint), seed);

  // Both generations complete for the same wallet -> recovers cleanly
  const dualComplete = [...shares.slice(0, 3), ...otherShares.slice(0, 3)].join('\n');
  assert.equal(inspectRecoveryInput(dualComplete, checkpoint).state, 'valid');
  assert.deepEqual(decodeRecoveryCode(dualComplete, checkpoint), seed);

  // Legacy 'vase'-identifier shares remain 100% recoverable, even mixed with a new generation
  const { splitRecoveryCode } = await server.ssrLoadModule('@givelotus/recovery-code');
  const legacyPayload = new Uint8Array(64);
  legacyPayload.set(seed, 0);
  legacyPayload.set(new Uint8Array(32).fill(0x23), 32);
  const legacySplit = splitRecoveryCode({
    threshold: 2,
    identifier: 'vase',
    indices: ['q', 'p', 'z'],
    secret: legacyPayload,
    randomBytes: length => new Uint8Array(length).fill(17),
  });
  assert.equal(legacySplit.ok, true);
  assert.deepEqual(
    decodeRecoveryCode([legacySplit.value[0], otherShares[0], legacySplit.value[2]].join('\n'), checkpoint),
    seed,
  );

  // Conflicting wallets (two valid quorums for different seeds) MUST fail closed!
  const otherSeed = new Uint8Array(32).fill(99);
  const conflictingShares = encodeRecoveryShares(otherSeed, checkpoint, 2, 3);
  const conflictingPool = [...shares.slice(0, 3), ...conflictingShares.slice(0, 2)].join('\n');
  assert.equal(inspectRecoveryInput(conflictingPool, checkpoint).state, 'invalid');
  assert.match(inspectRecoveryInput(conflictingPool, checkpoint).message, /different wallets/i);
  assert.throws(() => decodeRecoveryCode(conflictingPool, checkpoint), /different wallets/i);

  // Constant-time seed match verification
  assert.equal(verifyRecoveryMatchesSeed(code, checkpoint, seed), true);
  assert.equal(verifyRecoveryMatchesSeed(shares.slice(0, 3).join('\n'), checkpoint, seed), true);
  assert.equal(verifyRecoveryMatchesSeed(code, checkpoint, new Uint8Array(32).fill(9)), false);
  assert.equal(verifyRecoveryMatchesSeed('invalid', checkpoint, seed), false);
  const password = 'Disposable test password';
  assert.deepEqual(await openVault(checkpoint, password, 'recover', code), seed);
  assert.equal(vaultStatus(checkpoint), 'unlock');
  assert.ok([...storage.values()].every(value => !value.includes(code) && !value.includes('2a'.repeat(32))));
  await assert.rejects(openVault(checkpoint, password, 'recover', code), /Wallet storage changed/);
  assert.deepEqual(await openVault(checkpoint, password, 'unlock'), seed);

  // Locked backup reads the encrypted ciphertext without unlocking.
  const lockedCiphertext = backup(checkpoint);
  assert.equal(lockedCiphertext, storage.get('vase-vault:wallet:1'));
  assert.ok(!lockedCiphertext.includes('2a'.repeat(32)));

  // archiveVault preserves encrypted ciphertext under vase-vault-archived:1:... and resets active slot to 'create'.
  const archivedKey = archiveVault(checkpoint);
  assert.match(archivedKey, new RegExp(`^vase-vault-archived:1:${checkpoint}:\\d+$`));
  assert.equal(storage.get(archivedKey), lockedCiphertext);
  assert.equal(storage.get('vase-vault:wallet:1'), undefined);
  assert.equal(storage.get(`vase-vault:1:${checkpoint}`), undefined);
  assert.equal(vaultStatus(checkpoint), 'create');
  // Calling archiveVault when no active vault exists is a safe no-op.
  assert.equal(archiveVault(checkpoint), null);
  // Creating a fresh wallet after archiving succeeds and does not overwrite the archived ciphertext.
  const secondSeed = await openVault(checkpoint, 'Another strong test password', 'create');
  assert.equal(secondSeed.length, 32);
  assert.equal(vaultStatus(checkpoint), 'unlock');
  assert.equal(storage.get(archivedKey), lockedCiphertext);
  // Restoring from the archived ciphertext with the original password still recovers the original seed.
  const secondArchiveKey = archiveVault(checkpoint);
  assert.notEqual(secondArchiveKey, archivedKey);
  assert.equal(vaultStatus(checkpoint), 'create');
  assert.deepEqual(await openVault(checkpoint, password, 'restore', storage.get(archivedKey)), seed);

  // Account migration never invents replacement entropy, validates source and
  // scope, and archives the old encrypted file only after new readback.
  const network = { AccountID: '11111111-1111-4111-8111-111111111111', ProfileID: 'synthetic-testnet',
    ChainID: '11'.repeat(32), Genesis: '22'.repeat(32), Checkpoint: checkpoint };
  const scope = { ...network, WalletID: await cryptoModule.deriveAccountWalletId(network, seed) };
  const credential = { kind: 'opaque-export', credentialId: '22222222-2222-4222-8222-222222222222',
    keyEpoch: 1, secret: new Uint8Array(64).fill(25) };
  const old = backup(checkpoint);
  await assert.rejects(account.migrateAccountWallet(checkpoint, 'wrong password', scope, credential), /Incorrect password/);
  await assert.rejects(account.migrateAccountWallet(checkpoint, password, scope, credential, new Uint8Array(32)), /storage changed/);
  assert.equal(backup(checkpoint), old);
  assert.equal(account.inspectAccountWallet(checkpoint), null);
  const migrated = await account.migrateAccountWallet(checkpoint, password, scope, credential, seed);
  assert.deepEqual(migrated.seed, seed);
  assert.equal(account.inspectAccountWallet(checkpoint).revision, 0);
  assert.equal(storage.get(`vase-vault:1:${checkpoint}`), undefined);
  assert.ok([...storage.values()].includes(old));
  migrated.seed.fill(0); migrated.dek.fill(0);

  // Recovery from threshold shares proves identity even after loss/reset of the
  // old OPAQUE credential. The old valid encrypted local copy is archived.
  const reset = { ...credential, credentialId: '33333333-3333-4333-8333-333333333333',
    keyEpoch: 2, secret: new Uint8Array(64).fill(93) };
  const recoveredSeed = decodeRecoveryCode(shares.slice(0, 3).join(' '), checkpoint);
  const recovered = await account.recoverAccountWallet(scope, account.inspectAccountWallet(checkpoint), recoveredSeed, reset);
  assert.deepEqual(recovered.seed, seed);
  recoveredSeed.fill(0); recovered.seed.fill(0); recovered.dek.fill(0);
  // A pre-password legacy key is likewise preserved until verified account
  // storage exists, then removed rather than archived in plaintext.
  storage.clear();
  storage.set(`vase-regtest-disposable-seed:${checkpoint}`, '2a'.repeat(32));
  const plainMigrated = await account.migrateAccountWallet(checkpoint, password, scope, credential, seed);
  assert.deepEqual(plainMigrated.seed, seed);
  assert.ok([...storage.values()].every(value => !value.includes('2a'.repeat(32))));
  plainMigrated.seed.fill(0); plainMigrated.dek.fill(0);

  // Interrupt the actual migration after account ciphertext is durably
  // written and verified, but before legacy plaintext removal.
  storage.clear();
  const legacyKey = `vase-regtest-disposable-seed:${checkpoint}`;
  storage.set(legacyKey, '2a'.repeat(32));
  failLegacyRemoval = true;
  await assert.rejects(account.migrateAccountWallet(checkpoint, password, scope, credential, seed), /interrupted plaintext cleanup/);
  assert.equal(storage.get(legacyKey), '2a'.repeat(32));
  const migratedAfterInterrupt = account.inspectAccountWallet(checkpoint);
  assert.ok(migratedAfterInterrupt);
  failLegacyRemoval = false;
  const resumed = await account.unlockAccountWallet(checkpoint, credential, migratedAfterInterrupt);
  assert.deepEqual(resumed.seed, seed);
  assert.ok(!storage.has(legacyKey));
  assert.ok([...storage.values()].every(value => !value.includes('2a'.repeat(32))));
  resumed.seed.fill(0); resumed.dek.fill(0);

  console.log('Lotus Recovery Code (LRC-1) single and threshold recovery, preset cycling, auto-detection, network/checksum rejection, encrypted restore, non-destructive archive, and account wallet migration/recovery passed');
} finally {
  await server.close();
}
