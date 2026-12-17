// EthKeyVault (examples/gallery/eth-key-vault.lotus):
// Ethereum 0x... address + EIP-712 eth_signTypedData_v4 covenant using
// KECCAK256 (0xb7), SIGHASH (0xc2), and CHECKDATASIGVERIFY profile 3 (secp256k1 ECDSA).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { compileContract } from '../dist/generic.js';
import {
  DEFAULT_ETH_KEY_VAULT_DOMAIN,
  ETH_KEY_VAULT_TYPEHASH,
  SECP256K1_HALF_ORDER,
  SECP256K1_ORDER,
  buildEthKeyVaultTypedData,
  compressSecp256k1Pubkey,
  computeEip712DomainSeparator,
  computeEthKeyVaultDigest,
  ethAddressFromUncompressedPubkey,
  ethKeyVaultBindings,
  normalizeLowS,
  prepareEthKeyVaultSignature,
  stripEcdsaRecoveryByte,
} from '../dist/eth-key-vault.js';
import { VMError, evaluateScript, vmNumber } from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';

const source = readFileSync(new URL('../examples/gallery/eth-key-vault.lotus', import.meta.url), 'utf8');

const priv = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const uncompressed65 = secp256k1.getPublicKey(priv, false);
const uncompressedXY = uncompressed65.slice(1);
const ethAddress = ethAddressFromUncompressedPubkey(uncompressedXY);
const domain = {
  ...DEFAULT_ETH_KEY_VAULT_DOMAIN,
  salt: Buffer.from(keccak_256(new TextEncoder().encode('lotus-mainnet-vault-v1'))).toString('hex'),
};
const domainSeparator = computeEip712DomainSeparator(domain);

const signingCtx = (message, leaf = new Uint8Array(32)) => ({
  selectedLeafHash: leaf,
  messages: { 0: message },
  invocationKind: 'spend',
  inputIndex: 0,
  outputCount: 1,
});

/** Simulate MetaMask `eth_signTypedData_v4`: returns 65-byte `r || s || v` (v in {27, 28}). */
function metaMaskSignTypedDataV4(typedData, privateKey, { forceHighS = false } = {}) {
  const ds = computeEip712DomainSeparator(typedData.domain);
  const digest = computeEthKeyVaultDigest(ds, typedData.message.sighash);
  const sig = secp256k1.sign(digest, privateKey, { lowS: true });
  const raw64 = sig.toCompactRawBytes();
  const r = raw64.subarray(0, 32);
  let sBig = BigInt(`0x${Buffer.from(raw64.subarray(32)).toString('hex')}`);
  let v = 27 + (sig.recovery ?? 0);
  if (forceHighS) {
    sBig = SECP256K1_ORDER - sBig;
    v = v === 27 ? 28 : 27;
  }
  const sBytes = Buffer.from(sBig.toString(16).padStart(64, '0'), 'hex');
  return new Uint8Array([...r, ...sBytes, v]);
}

test('EthKeyVault: compiles, measures exact script bytes & static CU, and verifies EIP-712 MetaMask spend', () => {
  const art = compileContract(source, {
    contract: 'EthKeyVault',
    bindings: ethKeyVaultBindings({ ethAddress, domainSeparator }),
  });
  const method = art.methods[0];
  const script = Buffer.from(method.scriptHex, 'hex');
  const ops = method.sourceMap.map((m) => m.op);

  // 3 KECCAK256: address check, struct_hash, eip712_digest; 1 SIGHASH; 1 CHECKDATASIGVERIFY.
  assert.equal(ops.filter((op) => op === 'KECCAK256').length, 3);
  assert.equal(ops.filter((op) => op === 'SIGHASH').length, 1);
  assert.equal(ops.filter((op) => op === 'CHECKDATASIGVERIFY').length, 1);

  const txSighash = keccak_256(new TextEncoder().encode('lotus-tx-sighash-0'));
  const typedData = buildEthKeyVaultTypedData(txSighash, domain);
  assert.equal(typedData.primaryType, 'LotusSpend');
  assert.equal(typedData.message.sighash, `0x${Buffer.from(txSighash).toString('hex')}`);
  assert.equal(typedData.domain.name, domain.name);
  assert.equal(typedData.domain.version, domain.version);
  assert.equal(typedData.domain.chainId, domain.chainId);

  // 65-byte MetaMask signature -> strip v -> normalizeLowS -> 64-byte witness.
  const metamaskSig65 = metaMaskSignTypedDataV4(typedData, priv);
  assert.equal(metamaskSig65.length, 65);
  const sig64 = prepareEthKeyVaultSignature(metamaskSig65);
  assert.equal(sig64.length, 64);

  const leaf = Buffer.from(method.leaf, 'hex');
  const res = evaluateScript(script, [uncompressedXY, sig64], {
    signing: signingCtx(txSighash, leaf),
    inputCount: 1,
    outputCount: 1,
  });
  assert.deepEqual(res.stack, [vmNumber(1n)]);

  // Also verify high-s MetaMask signature normalizes cleanly to a valid low-s witness.
  const highSMetaMask65 = metaMaskSignTypedDataV4(typedData, priv, { forceHighS: true });
  const highSRaw64 = stripEcdsaRecoveryByte(highSMetaMask65);
  const highSVal = BigInt(`0x${Buffer.from(highSRaw64.subarray(32)).toString('hex')}`);
  assert.ok(highSVal > SECP256K1_HALF_ORDER, 'expected high-s before normalization');
  const normalized64 = normalizeLowS(highSRaw64);
  assert.deepEqual(normalized64, sig64);

  const cu = staticInvocationCu(script, [64, 64], 1, 1);
  assert.ok(cu < 2_000n, `EthKeyVault costs ${cu} cu`);
  console.log(`# EthKeyVault.spend: ${script.length} B, ${cu} cu`);
});

test('EthKeyVault: negative tests (wrong address, flipped y parity, high-s, wrong tx_sighash, wrong domain_separator)', () => {
  const art = compileContract(source, {
    contract: 'EthKeyVault',
    bindings: ethKeyVaultBindings({ ethAddress, domainSeparator }),
  });
  const method = art.methods[0];
  const script = Buffer.from(method.scriptHex, 'hex');
  const leaf = Buffer.from(method.leaf, 'hex');

  const txSighash = keccak_256(new TextEncoder().encode('lotus-tx-sighash-negative'));
  const typedData = buildEthKeyVaultTypedData(txSighash, domain);
  const sig64 = prepareEthKeyVaultSignature(metaMaskSignTypedDataV4(typedData, priv));

  // 1. Wrong Ethereum address (different keypair signs validly, but keccak256(xy)[12:32] != eth_address).
  const otherPriv = Uint8Array.from({ length: 32 }, (_, i) => 32 - i);
  const otherXY = secp256k1.getPublicKey(otherPriv, false).slice(1);
  const otherSig64 = prepareEthKeyVaultSignature(metaMaskSignTypedDataV4(typedData, otherPriv));
  assert.throws(
    () =>
      evaluateScript(script, [otherXY, otherSig64], {
        signing: signingCtx(txSighash, leaf),
        inputCount: 1,
        outputCount: 1,
      }),
    VMError,
  );

  // 2. Flipped y parity (mutates y[31] LSB -> changes both keccak256(xy) address and compressed prefix).
  const flippedY = uncompressedXY.slice();
  flippedY[63] ^= 1;
  assert.throws(
    () =>
      evaluateScript(script, [flippedY, sig64], {
        signing: signingCtx(txSighash, leaf),
        inputCount: 1,
        outputCount: 1,
      }),
    VMError,
  );

  // 2b. Flipped y parity bound to its own forged address still fails ECDSA verification because (x, -y) doesn't verify sig.
  const negatedY = (0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn -
    BigInt(`0x${Buffer.from(uncompressedXY.subarray(32)).toString('hex')}`))
    .toString(16)
    .padStart(64, '0');
  const negatedXY = new Uint8Array([...uncompressedXY.subarray(0, 32), ...Buffer.from(negatedY, 'hex')]);
  const negatedArt = compileContract(source, {
    contract: 'EthKeyVault',
    bindings: ethKeyVaultBindings({
      ethAddress: ethAddressFromUncompressedPubkey(negatedXY),
      domainSeparator,
    }),
  });
  const negatedScript = Buffer.from(negatedArt.methods[0].scriptHex, 'hex');
  assert.throws(
    () =>
      evaluateScript(negatedScript, [negatedXY, sig64], {
        signing: signingCtx(txSighash, Buffer.from(negatedArt.methods[0].leaf, 'hex')),
        inputCount: 1,
        outputCount: 1,
      }),
    VMError,
  );

  // 3. High-s signature rejection (unnormalized s > n/2 must be rejected by CHECKDATASIGVERIFY profile 3).
  const highSSig64 = stripEcdsaRecoveryByte(metaMaskSignTypedDataV4(typedData, priv, { forceHighS: true }));
  assert.throws(
    () =>
      evaluateScript(script, [uncompressedXY, highSSig64], {
        signing: signingCtx(txSighash, leaf),
        inputCount: 1,
        outputCount: 1,
      }),
    VMError,
  );

  // 4. Wrong tx_sighash (replay of valid signature on a different transaction).
  const otherTxSighash = keccak_256(new TextEncoder().encode('lotus-tx-sighash-replay'));
  assert.throws(
    () =>
      evaluateScript(script, [uncompressedXY, sig64], {
        signing: signingCtx(otherTxSighash, leaf),
        inputCount: 1,
        outputCount: 1,
      }),
    VMError,
  );

  // 5. Wrong domain_separator (signature over another chainId / domain).
  const otherDomain = { ...domain, chainId: 137 };
  const otherDomainTypedData = buildEthKeyVaultTypedData(txSighash, otherDomain);
  const otherDomainSig64 = prepareEthKeyVaultSignature(metaMaskSignTypedDataV4(otherDomainTypedData, priv));
  assert.throws(
    () =>
      evaluateScript(script, [uncompressedXY, otherDomainSig64], {
        signing: signingCtx(txSighash, leaf),
        inputCount: 1,
        outputCount: 1,
      }),
    VMError,
  );
});

test('EthKeyVault helpers: pubkey compression, typehash, and signature validation edge cases', () => {
  const compressed = compressSecp256k1Pubkey(uncompressedXY);
  assert.deepEqual(compressed, secp256k1.getPublicKey(priv, true));
  assert.deepEqual(compressSecp256k1Pubkey(uncompressed65), compressed);
  assert.deepEqual(ethAddressFromUncompressedPubkey(uncompressed65), ethAddress);
  assert.equal(ETH_KEY_VAULT_TYPEHASH.length, 32);

  // Invalid signature lengths and recovery bytes rejected.
  assert.throws(() => stripEcdsaRecoveryByte(new Uint8Array(63)));
  assert.throws(() => stripEcdsaRecoveryByte(new Uint8Array(66)));
  const badV = new Uint8Array(65);
  badV[64] = 99;
  assert.throws(() => stripEcdsaRecoveryByte(badV));
  assert.throws(() => normalizeLowS(new Uint8Array(64))); // r=0, s=0
});
