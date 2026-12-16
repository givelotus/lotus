import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileContract } from '../dist/generic.js';
import { evaluateScript } from '../dist/vm.js';
import { checkShrincsStaticCu, staticInvocationCu } from '../dist/vm-cost.js';
import { verifyShrincsSignature } from '../dist/shrincs.js';

const vectors = JSON.parse(
  readFileSync(new URL('../../lotus-v2-reference/vectors/shrincs_part_b_vectors.json', import.meta.url), 'utf8'),
);
const gallerySource = readFileSync(
  new URL('../examples/gallery/shrincs-wallet.lotus', import.meta.url),
  'utf8',
);

const fromHex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const modeOp = (m) => (m === 0 ? 0x00 : m === 1 ? 0x4e : 0x4f);

test('Part B compiler rejects checkshrincs at genesis (shrincsActive=false)', () => {
  assert.throws(
    () => compileContract(gallerySource, {
      contract: 'ShrincsWallet',
      bindings: { ShrincsWallet: { owner: '00'.repeat(48), ctx: '' } },
    }),
    /NOT active at genesis|shrincsActive/,
  );
});

test('Part B gallery ShrincsWallet compiles cleanly when shrincsActive=true', () => {
  const artifact = compileContract(gallerySource, {
    contract: 'ShrincsWallet',
    bindings: { ShrincsWallet: { owner: vectors.valid[0].pubkey, ctx: '' } },
    shrincsActive: true,
    optimizerVersion: 'v2',
  });
  assert.equal(artifact.methods.length, 2);
  const spend = artifact.methods.find((m) => m.name === 'spend');
  const stateful = artifact.methods.find((m) => m.name === 'spendStateful');
  assert.ok(spend && stateful);
  // Optimizer v2 fuses CHECKSHRINCS + VERIFY -> CHECKSHRINCSVERIFY (0xfc)
  assert.ok(spend.sourceMap.some((e) => e.op === 'CHECKSHRINCSVERIFY'));
  assert.ok(stateful.sourceMap.some((e) => e.op === 'CHECKSHRINCSVERIFY'));
  // Pre-activation static cost (C_account) is structural bytes only; post-activation C_enforce >= C_account
  const spendBytes = fromHex(spend.scriptHex);
  const cAccount = staticInvocationCu(spendBytes, [548], 1, 1, {}, false);
  const cEnforce = staticInvocationCu(spendBytes, [548], 1, 1, {}, true);
  assert.equal(cAccount, BigInt(spendBytes.length));
  assert.ok(cEnforce > cAccount);
});

test('Part B TS VM preserves pre-activation OP_SUCCESS_251 / OP_SUCCESS_252', () => {
  for (const op of [0xfb, 0xfc]) {
    const script = new Uint8Array([op, 0x6c]);
    const res = evaluateScript(script, [], { shrincsActive: false });
    assert.equal(res.success, true);
    assert.equal(res.automatic, true);
    assert.equal(res.chargedCost, 2n);
  }
});

test('Part B TS VM validates all official BIP 363 v0.2.0 vectors', () => {
  for (const v of vectors.valid) {
    const pk = fromHex(v.pubkey);
    const msg = fromHex(v.msg);
    const ctx = fromHex(v.ctx);
    const sig = fromHex(v.sig);
    assert.equal(verifyShrincsSignature(msg, sig, ctx, pk, v.mode), true, v.name);

    const scriptPlain = new Uint8Array([modeOp(v.mode), 0xfb]);
    const resPlain = evaluateScript(scriptPlain, [sig, msg, ctx, pk], { shrincsActive: true });
    assert.equal(resPlain.success, true, v.name);
    assert.equal(resPlain.automatic, false, v.name);
    const expectedOpCost = checkShrincsStaticCu(v.mode, sig.length, msg.length, ctx.length);
    assert.equal(resPlain.chargedCost, 2n + 2n + expectedOpCost, v.name);

    const scriptVerify = new Uint8Array([modeOp(v.mode), 0xfc, 0x4e]);
    const resVerify = evaluateScript(scriptVerify, [sig, msg, ctx, pk], { shrincsActive: true });
    assert.equal(resVerify.success, true, v.name);
  }

  for (const v of vectors.invalid) {
    const pk = fromHex(v.pubkey);
    const msg = fromHex(v.msg);
    const ctx = fromHex(v.ctx);
    const sig = fromHex(v.sig);
    assert.equal(verifyShrincsSignature(msg, sig, ctx, pk, v.mode), false, v.name);

    // 0xfb pushes N(0) -> NOT succeeds
    const resNot = evaluateScript(new Uint8Array([modeOp(v.mode), 0xfb, 0x9c]), [sig, msg, ctx, pk], { shrincsActive: true });
    assert.equal(resNot.success, true, v.name);
    // 0xfc fails
    assert.throws(
      () => evaluateScript(new Uint8Array([modeOp(v.mode), 0xfc, 0x4e]), [sig, msg, ctx, pk], { shrincsActive: true }),
      /CHECKSHRINCSVERIFY false/,
      v.name,
    );
  }
});
