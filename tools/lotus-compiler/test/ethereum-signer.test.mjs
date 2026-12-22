// The Ethereum signer gallery contract (examples/gallery/ethereum-signer.lotus)
// and the two raw scripts the contract-gap review of 2026-12-15 measured with
// Keccak-256 emulated in script (55,564 cu in 4,246 bytes for the address
// check, 111,431 cu in 8,569 bytes for personal_sign), rebuilt on KECCAK256.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { compileContract } from '../dist/generic.js';
import { VMError, evaluateScript, vmNumber } from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';

const source = readFileSync(new URL('../examples/gallery/ethereum-signer.lotus', import.meta.url), 'utf8');
const prefix = new TextEncoder().encode('\x19Ethereum Signed Message:\n32');
const priv = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const pubkey = secp256k1.getPublicKey(priv, false).slice(1);
const address = keccak_256(pubkey).slice(12);
const personalSign = (h) => secp256k1.sign(keccak_256(new Uint8Array([...prefix, ...h])), priv, { lowS: true }).toCompactRawBytes();
const signing = (message, leaf = new Uint8Array(32)) => ({ selectedLeafHash: leaf, messages: { 0: message }, invocationKind: 'spend', inputIndex: 0, outputCount: 1 });

test('EthereumSigner: an Ethereum key spends with personal_sign over sighash(0)', () => {
  const art = compileContract(source, { contract: 'EthereumSigner', bindings: { EthereumSigner: { address: Buffer.from(address).toString('hex') } } });
  const method = art.methods[0];
  const script = Buffer.from(method.scriptHex, 'hex');
  const ops = method.sourceMap.map((m) => m.op);
  assert.equal(ops.filter((op) => op === 'KECCAK256').length, 2);
  assert.ok(ops.includes('CHECKDATASIGVERIFY'));
  const sighash = keccak_256(new TextEncoder().encode('a spend'));
  const ok = evaluateScript(script, [pubkey, personalSign(sighash)], { signing: signing(sighash, Buffer.from(method.leaf, 'hex')), inputCount: 1, outputCount: 1 });
  assert.deepEqual(ok.stack, [vmNumber(1n)]);
  // A signature over another spend, and another key, are both refused.
  assert.throws(() => evaluateScript(script, [pubkey, personalSign(keccak_256(sighash))], { signing: signing(sighash, Buffer.from(method.leaf, 'hex')), inputCount: 1, outputCount: 1 }), VMError);
  const other = secp256k1.getPublicKey(Uint8Array.from({ length: 32 }, (_, i) => 32 - i), false).slice(1);
  assert.throws(() => evaluateScript(script, [other, personalSign(sighash)], { signing: signing(sighash, Buffer.from(method.leaf, 'hex')), inputCount: 1, outputCount: 1 }), VMError);
  const cu = staticInvocationCu(script, [64, 64], 1, 1);
  assert.ok(cu < 2_000n, `EthereumSigner costs ${cu} cu`);
  console.log(`# EthereumSigner.spend: ${script.length} B, ${cu} cu`);
});

test('the review\'s raw address and personal_sign scripts on KECCAK256', () => {
  const N = (k) => 0x4d + k;
  const num = (k) => (k <= 16 ? [N(k)] : [16, k, ...new Array(15).fill(0)]);
  const push = (b) => [b.length, ...b];
  // Same layout as the review's raw-keccak.mjs, with the emulated sponge replaced by one opcode.
  const addrScript = Uint8Array.from([N(1), 0x7d, 0xb7, N(12), 0x89, 0x7b, 0x92, 0x79, N(1)]);
  const okA = evaluateScript(addrScript, [pubkey, address]);
  assert.deepEqual(okA.stack, [vmNumber(1n)]);
  assert.throws(() => evaluateScript(addrScript, [pubkey, address.map((b, i) => (i ? b : b ^ 1))]), VMError);
  const ethScript = Uint8Array.from([
    N(1), 0x7d, 0xb7, N(12), 0x89, 0x7b, 0x92, // address check; stack: sig h pub
    0x7a, ...num(32), 0x89, // sig h pub x y
    ...num(31), 0x89, 0x7b, // sig h pub x ylast
    ...push([1]), 0x8e, ...push([2]), 0x8f, // 02|parity
    0x80, 0x88, 0x7b, // sig h ckey
    0x80, ...push(prefix), 0x80, 0x88, 0xb7, // sig ckey digest
    0x80, N(3), 0xbd,
  ]);
  const h = keccak_256(new TextEncoder().encode('hello lotus'));
  const okE = evaluateScript(ethScript, [personalSign(h), h, pubkey, address]);
  assert.deepEqual(okE.stack, [vmNumber(1n)]);
  // A signature over another message leaves false, which fails the script.
  assert.throws(() => evaluateScript(ethScript, [personalSign(h), keccak_256(Uint8Array.of(1)), pubkey, address]), VMError);
  const cuA = staticInvocationCu(addrScript, [64, 20], 0, 0);
  const cuE = staticInvocationCu(ethScript, [64, 32, 64, 20], 0, 0);
  console.log(`# address: ${addrScript.length} B, ${cuA} cu (emulated: 4,246 B, 55,564 cu)`);
  console.log(`# personal_sign: ${ethScript.length} B, ${cuE} cu (emulated: 8,569 B, 111,431 cu)`);
  assert.ok(cuA < 100n && cuE < 1_000n);
});
