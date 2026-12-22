// The compiler's default commitments must be the node's: every tag is "Lotus/<name>".
// Vectors: lotusd src/test/lotus_tagged_hash_tests.cpp and src/test/data/fee_vectors.json
// (byte-identical copy in tools/lotus-v2-reference/vectors/fee_vectors.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { hex, tagged, unhex } from '../dist/compiler.js';
import { compileContract } from '../dist/generic.js';

test('default tagged hashes match the node vectors', () => {
  assert.equal(hex(tagged('output', new TextEncoder().encode('abc'))),
    '408fd9036f47a6df86f6b81c909c5e1dd15fb68b401e179ae281fd2234c88b3e');
  assert.equal(hex(tagged('txroot', new Uint8Array())),
    'aaeafa04bd3527c4214ef0595ce6674640488d79b5cf34664a9e2ceb6f3091d7');
});

test('a contract compiled with default options has the node token id', () => {
  const vectors = JSON.parse(readFileSync(new URL('../../lotus-v2-reference/vectors/fee_vectors.json', import.meta.url)));
  const row = vectors.vectors.find(vector => vector.name === 'token-mint');
  const issuer = hex(schnorr.getPublicKey(unhex('00'.repeat(31) + '03')));
  const mint = compileContract(
    'token Issued<issuer: PublicKey> { function issue(amount: Amount, signature: Signature) { require(checksig(signature, issuer)); } }',
    { contract: 'Issued', bindings: { Issued: { issuer } } },
  );
  assert.ok(row.transaction_hex.includes(mint.methods[0].scriptHex));
  assert.equal(mint.policy.root, row.spent_coins.find(input => input.kind === 'mint').token_id);
  assert.equal(mint.commitmentProfile, 'reset');
});
