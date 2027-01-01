// Zero-value token copy attacks (A9 / XC5 and the same mistake in other contracts/readers):
// In Lotus consensus a 0-value token output adds 0 to token balance, so any transaction
// can emit a 0-value output carrying any token_id (and any state_root authorized by another
// input). Both stateful controllers and off-chain / on-chain token readers must require the
// real value (1 for singleton authority coins, >0 for oracle feed and stateful token coins).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha2';
import { hex, unhex } from '../dist/compiler.js';
import { compileContract } from '../dist/generic.js';
import {
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  ammPoolTemplateBindings,
  compileStandardContract,
} from '../dist/std.js';
import { recoverOutputState, stateHash, vmNumber } from '../dist/vm.js';
import { contractMintIntent, finalizeTransactionCall, prepareTransactionCall } from '../dist/transaction-runtime.js';
import { MockChain, TestWallet, assetOutputToVmOutput, expectReject, expectSuccess } from '../dist/testing.js';

const NONE = '00'.repeat(32);
const R = UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT;
const user = TestWallet.fromSeed('zero-value user');
const issuer = TestWallet.fromSeed('zero-value issuer');
const attacker = TestWallet.fromSeed('zero-value attacker');
const alice = TestWallet.fromSeed('zero-value alice');
const bob = TestWallet.fromSeed('zero-value bob');
const carol = TestWallet.fromSeed('zero-value carol');

const std = (id, bindings = {}) => compileStandardContract(id, bindings).artifact;
const gallerySrc = name => readFileSync(new URL(`../examples/gallery/${name}`, import.meta.url), 'utf8');
const stdSrc = rel => readFileSync(new URL(`../std/${rel}`, import.meta.url), 'utf8');
const stdPkgSrc = rel => readFileSync(new URL(`../std-pkg/src/${rel}`, import.meta.url), 'utf8');
const stateOf = (...nums) => hex(stateHash(nums.map(n => vmNumber(BigInt(n), 16))));

const native = (root, value) => ({ flags: 0, value, branches: [root], paths: [[0]] });
const held = (tokenId, root, value) => ({ flags: 1, value, tokenId, branches: [R, root], paths: [[0, 1]] });
const authCoin = (tokenId, ctrl, stateRoot) => stateRoot
  ? { flags: 5, value: 1n, tokenId, branches: [ctrl.policy.root], paths: [[0]], stateRoot }
  : { flags: 1, value: 1n, tokenId, branches: [ctrl.policy.root], paths: [[0]] };

const spend = (utxo, ...witnesses) => ({
  kind: 'spend',
  prevTxid: utxo.txid,
  prevIndex: utxo.vout,
  sequence: 0xffffffff,
  coin: utxo.output,
  pathIndex: 0,
  witnesses,
});

// Helper contract that authorizes any raw stateRoot on any output (XC5 attack shape).
const STAMP_RAW = compileContract(
  `pragma edition "2026.2";
pragma optimizer "v2";
contract StampRaw<owner: PublicKey> {
  function stamp(sig: Signature, root: Bytes32) {
    require(checksig(sig, owner));
    let a: Bytes(8192) = cat(num2bin(0, 1), num2bin(0, 5));
    let t: Bytes(8192) = cat(cat(a, num2bin(1, 2)), root);
    require(enforce_output(t, 0));
  }
}`,
  { contract: 'StampRaw', bindings: { StampRaw: { owner: attacker.publicKeyHex } } },
);

// Helper contract that computes STATEHASH(a, b, c) and authorizes it on output 0 so
// even a full STATEHASH preimage recovery sees plausible-looking false reserves.
const STAMP_RESERVES = compileContract(
  `pragma edition "2026.2";
pragma optimizer "v2";
contract StampReserves<owner: PublicKey> {
  function stamp3(sig: Signature, a: Amount, b: Amount, c: Amount) {
    require(checksig(sig, owner));
    let root: StateRoot = state_hash(num2bin(a, 16), num2bin(b, 16), num2bin(c, 16));
    let hdr: Bytes(8192) = cat(num2bin(0, 1), num2bin(0, 5));
    let tpl: Bytes(8192) = cat(cat(hdr, num2bin(1, 2)), bytes32(root));
    require(enforce_output(tpl, 0));
  }
  function stamp2(sig: Signature, a: Int, b: Int) {
    require(checksig(sig, owner));
    let root: StateRoot = state_hash(num2bin(a, 16), num2bin(b, 16));
    let hdr: Bytes(8192) = cat(num2bin(0, 1), num2bin(0, 5));
    let tpl: Bytes(8192) = cat(cat(hdr, num2bin(1, 2)), bytes32(root));
    require(enforce_output(tpl, 0));
  }
}`,
  { contract: 'StampReserves', bindings: { StampReserves: { owner: attacker.publicKeyHex } } },
);

const rules = std('std/tokens/standard-transfer-rules');
const meta1 = hex(sha256(new TextEncoder().encode('zero-value copy token1')));
const tok1 = std('std/tokens/lrc20', { issuer: issuer.publicKeyHex, metadata_hash: meta1, transfer_rules: R });
const tok1Id = tok1.policy.root;
const ammCtrl = std('std/defi/amm-pool-v2', {
  token0: NONE,
  token0_rules: NONE,
  token1: tok1Id,
  token1_rules: R,
  fee_bps: 30n,
  min_liquidity: 1000n,
  ...ammPoolTemplateBindings(R),
});

function setupPool(chain) {
  chain.fund(user, 50_000_000n);
  chain.fund(attacker, 50_000_000n);
  const seed = chain.fund(user, 1_000_000n);
  const userTok = chain.fund(held(tok1Id, user.payoutRoot, 2_000_000n));
  const stampCoin = chain.fund(native(STAMP_RAW.policy.root, 500_000n));
  const stampResCoin = chain.fund(native(STAMP_RESERVES.policy.root, 500_000n));

  const auth = std('std/tokens/authority-token', {
    seed_txid: seed.txid,
    seed_vout: BigInt(seed.vout),
    controller_root: ammCtrl.policy.root,
  });
  const authId = auth.policy.root;
  const res = std('std/defi/amm-reserve', { authority_token: authId });
  const lp = std('std/defi/amm-lp-token', { authority_token: authId, transfer_rules: R });
  const lpId = lp.policy.root;

  // Genesis
  const genPlan = prepareTransactionCall({
    profile: user.artifact.target,
    chainId: chain.chainId,
    inputs: [user.spendInput(seed), { kind: 'mint', artifact: auth, methodName: 'genesis', args: {} }],
    outputs: [authCoin(authId, ammCtrl)],
    change: { output: native(user.payoutRoot, 0n) },
    fee: { parameters: chain.feeParameters },
  });
  const genRes = expectSuccess(
    chain.submit(finalizeTransactionCall(genPlan, user.signPlan(genPlan)), { artifacts: [auth, user.artifact] }),
    'pool genesis',
  );
  const genesisCtrl = genRes.createdUtxos[0];
  return { auth, authId, res, lp, lpId, genesisCtrl, userTok, stampCoin, stampResCoin };
}

function submitTx(chain, inputs, outputs, signerMap = new Map(), artifacts = []) {
  const plan = prepareTransactionCall({
    profile: user.artifact.target,
    chainId: chain.chainId,
    inputs,
    outputs,
    change: { output: native(user.payoutRoot, 0n) },
    fee: { parameters: chain.feeParameters },
  });
  const byRoot = new Map([
    [user.payoutRoot, user],
    [attacker.payoutRoot, attacker],
    [issuer.payoutRoot, issuer],
    [STAMP_RAW.policy.root, attacker],
    [STAMP_RESERVES.policy.root, attacker],
    ...signerMap,
  ]);
  const sigs = Object.fromEntries(
    plan.requests.map(req => {
      const inp = plan.intent.inputs[req.inputIndex];
      const wit = inp.kind === 'mint' ? inp : inp.witnesses[req.witnessIndex];
      const signer = byRoot.get(wit.artifact.policy.root);
      assert.ok(signer, `missing test signer for ${wit.artifact.contract}.${wit.methodName}`);
      return [req.key, signer.signDigest(req.digest)];
    }),
  );
  return {
    plan,
    result: chain.submit(finalizeTransactionCall(plan, sigs), { artifacts }),
  };
}

test('AmmPoolV2 refuses a 0-value decoy controller coin in every transition', () => {
  const chain = new MockChain({ height: 200 });
  const { authId, res, lp, lpId, genesisCtrl, userTok, stampCoin } = setupPool(chain);
  const ownTok = u => spend(u, { artifact: rules, methodName: 'transfer', args: {} }, { artifact: user.artifact, methodName: 'spend', args: { sig: null } });
  const stampIn = root => spend(stampCoin, { artifact: STAMP_RAW, methodName: 'stamp', args: { sig: null, root: unhex(root) } });
  const fake = stateOf(9_000_000_000n, 1n, 9n);

  const r0 = 1_000_000n, r1 = 400_000n, lpTotal = 632_455n, lpMinted = 631_455n;
  const st0 = stateOf(r0, r1, lpTotal);
  const fee = () => user.spendInput(chain.utxosOf(user).find(u => u.output.flags === 0 && u.output.value > 5_000_000n));

  // 1. first_deposit with 0-value decoy controller coin at output 0 and real one at output 4.
  const snapFd = chain.snapshot();
  const fdDecoy = submitTx(
    chain,
    [
      spend(genesisCtrl, { artifact: ammCtrl, methodName: 'first_deposit', args: { x: r0, y: r1 } }),
      ownTok(userTok),
      stampIn(fake),
      fee(),
      { kind: 'mint', artifact: lp, methodName: 'issue', args: {} },
    ],
    [
      { ...authCoin(authId, ammCtrl, fake), value: 0n },
      native(res.policy.root, r0),
      held(tok1Id, res.policy.root, r1),
      held(lpId, user.payoutRoot, lpMinted),
      authCoin(authId, ammCtrl, st0),
      held(tok1Id, user.payoutRoot, 2_000_000n - r1),
    ],
  );
  assert.equal(fdDecoy.result.ok, false, 'first_deposit: 0-value decoy controller coin at output 0 was accepted');
  expectReject(fdDecoy.result, /VERIFY/);
  chain.restore(snapFd);

  // Also V16 shape on first_deposit: real controller at output 0 + 0-value authority coin to attacker at output 5.
  const fdV16 = submitTx(
    chain,
    [
      spend(genesisCtrl, { artifact: ammCtrl, methodName: 'first_deposit', args: { x: r0, y: r1 } }),
      ownTok(userTok),
      fee(),
      { kind: 'mint', artifact: lp, methodName: 'issue', args: {} },
    ],
    [
      authCoin(authId, ammCtrl, st0),
      native(res.policy.root, r0),
      held(tok1Id, res.policy.root, r1),
      held(lpId, user.payoutRoot, lpMinted),
      held(tok1Id, user.payoutRoot, 2_000_000n - r1),
      { flags: 1, value: 0n, tokenId: authId, branches: [attacker.payoutRoot], paths: [[0]] },
    ],
  );
  assert.equal(fdV16.result.ok, false, 'first_deposit: extra 0-value authority coin was accepted');
  expectReject(fdV16.result, /VERIFY/);
  chain.restore(snapFd);

  // Honest first_deposit succeeds.
  const fdOk = expectSuccess(
    submitTx(
      chain,
      [
        spend(genesisCtrl, { artifact: ammCtrl, methodName: 'first_deposit', args: { x: r0, y: r1 } }),
        ownTok(userTok),
        fee(),
        { kind: 'mint', artifact: lp, methodName: 'issue', args: {} },
      ],
      [
        authCoin(authId, ammCtrl, st0),
        native(res.policy.root, r0),
        held(tok1Id, res.policy.root, r1),
        held(lpId, user.payoutRoot, lpMinted),
        held(tok1Id, user.payoutRoot, 2_000_000n - r1),
      ],
    ).result,
    'honest first_deposit',
  );
  const [poolCtrl0, poolR0, poolR1, userLp, userTokRest] = fdOk.createdUtxos;

  // 2. XC5 exact attack on swap_0_for_1: 0-value decoy controller coin at output 0, real one at output 4.
  const dx = 100_000n, dy = 36_264n;
  const x1 = r0 + dx, y1 = r1 - dy;
  const st1 = stateOf(x1, y1, lpTotal);
  const snapSw = chain.snapshot();
  const swInputs = (...extra) => [
    spend(poolCtrl0, { artifact: ammCtrl, methodName: 'swap_0_for_1', args: { old_x: r0, old_y: r1, total_lp: lpTotal, dx, dy, min_out: dy } }),
    spend(poolR0, { artifact: res, methodName: 'authorize', args: {} }),
    spend(poolR1, { artifact: rules, methodName: 'transfer', args: {} }, { artifact: res, methodName: 'authorize', args: {} }),
    ...extra,
  ];
  const xc5 = submitTx(
    chain,
    swInputs(stampIn(fake), fee()),
    [
      { ...authCoin(authId, ammCtrl, fake), value: 0n },
      native(res.policy.root, x1),
      held(tok1Id, res.policy.root, y1),
      held(tok1Id, attacker.payoutRoot, dy),
      authCoin(authId, ammCtrl, st1),
    ],
  );
  assert.equal(xc5.result.ok, false, 'XC5 swap_0_for_1: 0-value decoy controller coin at output 0 was accepted');
  expectReject(xc5.result, /VERIFY/);
  chain.restore(snapSw);

  // XC5 variant: real controller at output 0 + 0-value decoy at output 4, and 0-value burn copy at output 4.
  for (const [label, extraOut] of [
    ['0-value stamped decoy after real coin', { ...authCoin(authId, ammCtrl, fake), value: 0n }],
    ['0-value unstamped copy to attacker', { flags: 1, value: 0n, tokenId: authId, branches: [attacker.payoutRoot], paths: [[0]] }],
    ['0-value burn copy', { flags: 3, value: 0n, tokenId: authId, branches: [attacker.payoutRoot], paths: [] }],
  ]) {
    const resAttack = submitTx(
      chain,
      swInputs(stampIn(fake), fee()),
      [
        authCoin(authId, ammCtrl, st1),
        native(res.policy.root, x1),
        held(tok1Id, res.policy.root, y1),
        held(tok1Id, attacker.payoutRoot, dy),
        extraOut,
      ],
    );
    assert.equal(resAttack.result.ok, false, `swap_0_for_1 (${label}): 0-value copy was accepted`);
    expectReject(resAttack.result, /VERIFY/);
    chain.restore(snapSw);
  }

  // Honest swap_0_for_1 succeeds with controller at output 0, and also at output 4 when no decoy exists.
  expectSuccess(
    submitTx(
      chain,
      swInputs(fee()),
      [
        held(tok1Id, attacker.payoutRoot, dy),
        native(res.policy.root, x1),
        held(tok1Id, res.policy.root, y1),
        authCoin(authId, ammCtrl, st1),
      ],
    ).result,
    'honest swap_0_for_1 with controller at output 3 (no decoy)',
  );
  chain.restore(snapSw);

  const swOk = expectSuccess(
    submitTx(
      chain,
      swInputs(fee()),
      [
        authCoin(authId, ammCtrl, st1),
        native(res.policy.root, x1),
        held(tok1Id, res.policy.root, y1),
        held(tok1Id, attacker.payoutRoot, dy),
      ],
    ).result,
    'honest swap_0_for_1',
  );
  const [poolCtrl1, poolR0_1, poolR1_1] = swOk.createdUtxos;

  // 3. swap_1_for_0 with 0-value decoy at output 0.
  const dy2 = 10_000n, dx2 = 29_000n;
  const x2 = x1 - dx2, y2 = y1 + dy2;
  const st2 = stateOf(x2, y2, lpTotal);
  const snap10 = chain.snapshot();
  const s10Decoy = submitTx(
    chain,
    [
      spend(poolCtrl1, { artifact: ammCtrl, methodName: 'swap_1_for_0', args: { old_x: x1, old_y: y1, total_lp: lpTotal, dy: dy2, dx: dx2, min_out: dx2 } }),
      spend(poolR0_1, { artifact: res, methodName: 'authorize', args: {} }),
      spend(poolR1_1, { artifact: rules, methodName: 'transfer', args: {} }, { artifact: res, methodName: 'authorize', args: {} }),
      ownTok(userTokRest),
      stampIn(fake),
      fee(),
    ],
    [
      { ...authCoin(authId, ammCtrl, fake), value: 0n },
      native(res.policy.root, x2),
      held(tok1Id, res.policy.root, y2),
      held(tok1Id, user.payoutRoot, userTokRest.output.value - dy2),
      authCoin(authId, ammCtrl, st2),
    ],
  );
  assert.equal(s10Decoy.result.ok, false, 'swap_1_for_0: 0-value decoy controller coin at output 0 was accepted');
  expectReject(s10Decoy.result, /VERIFY/);
  chain.restore(snap10);

  // 4. add_liquidity with 0-value decoy at output 0.
  const addX = 110_000n, addY = 36_374n, mintLp = 63_245n;
  const x3 = x1 + addX, y3 = y1 + addY, lp3 = lpTotal + mintLp;
  const st3 = stateOf(x3, y3, lp3);
  const addDecoy = submitTx(
    chain,
    [
      spend(poolCtrl1, { artifact: ammCtrl, methodName: 'add_liquidity', args: { old_x: x1, old_y: y1, total_lp: lpTotal, add_x: addX, add_y: addY, min_lp: mintLp } }),
      spend(poolR0_1, { artifact: res, methodName: 'authorize', args: {} }),
      spend(poolR1_1, { artifact: rules, methodName: 'transfer', args: {} }, { artifact: res, methodName: 'authorize', args: {} }),
      ownTok(userTokRest),
      stampIn(fake),
      fee(),
      { kind: 'mint', artifact: lp, methodName: 'issue', args: {} },
    ],
    [
      { ...authCoin(authId, ammCtrl, fake), value: 0n },
      native(res.policy.root, x3),
      held(tok1Id, res.policy.root, y3),
      held(lpId, user.payoutRoot, mintLp),
      held(tok1Id, user.payoutRoot, userTokRest.output.value - addY),
      authCoin(authId, ammCtrl, st3),
    ],
  );
  assert.equal(addDecoy.result.ok, false, 'add_liquidity: 0-value decoy controller coin at output 0 was accepted');
  expectReject(addDecoy.result, /VERIFY/);
  chain.restore(snap10);

  // 5. remove_liquidity with 0-value decoy at output 0.
  const burnLp = 100_000n;
  const outX = (burnLp * x1) / lpTotal;
  const outY = (burnLp * y1) / lpTotal;
  const x4 = x1 - outX, y4 = y1 - outY, lp4 = lpTotal - burnLp;
  const st4 = stateOf(x4, y4, lp4);
  const remDecoy = submitTx(
    chain,
    [
      spend(poolCtrl1, { artifact: ammCtrl, methodName: 'remove_liquidity', args: { old_x: x1, old_y: y1, total_lp: lpTotal, burn_lp: burnLp, min_x: outX, min_y: outY } }),
      spend(poolR0_1, { artifact: res, methodName: 'authorize', args: {} }),
      spend(poolR1_1, { artifact: rules, methodName: 'transfer', args: {} }, { artifact: res, methodName: 'authorize', args: {} }),
      ownTok(userLp),
      stampIn(fake),
      fee(),
    ],
    [
      { ...authCoin(authId, ammCtrl, fake), value: 0n },
      native(res.policy.root, x4),
      held(tok1Id, res.policy.root, y4),
      held(lpId, user.payoutRoot, userLp.output.value - burnLp),
      held(tok1Id, user.payoutRoot, outY),
      authCoin(authId, ammCtrl, st4),
    ],
  );
  assert.equal(remDecoy.result.ok, false, 'remove_liquidity: 0-value decoy controller coin at output 0 was accepted');
  expectReject(remDecoy.result, /VERIFY/);
});

test('SupplyController and NFTCollectionAuthority refuse a 0-value decoy controller coin', () => {
  const chain = new MockChain({ height: 200 });
  chain.fund(user, 50_000_000n);
  const stampCoin = chain.fund(native(STAMP_RAW.policy.root, 500_000n));
  const stampIn = root => spend(stampCoin, { artifact: STAMP_RAW, methodName: 'stamp', args: { sig: null, root: unhex(root) } });
  const fee = () => user.spendInput(chain.utxosOf(user).find(u => u.output.flags === 0 && u.output.value > 5_000_000n));

  // SupplyController.lock_mint + standalone mint with 0-value decoy at output 0.
  const supCtrl = std('std/tokens/supply-controller', { issuer: issuer.publicKeyHex, max_supply: 1_000_000n });
  const supSigners = new Map([[supCtrl.policy.root, issuer]]);
  const supAuthId = 'aa'.repeat(32);
  const supCoin = chain.fund(authCoin(supAuthId, supCtrl));
  const fakeSupState = stateOf(0n, 0n);
  const realLockState = stateOf(0n, 1n);
  const realMintState = stateOf(500n, 0n);

  const snapSup = chain.snapshot();
  const lockDecoy = submitTx(
    chain,
    [
      spend(supCoin, { artifact: supCtrl, methodName: 'lock_mint', args: { sig: null, prev_issued: 0n } }),
      stampIn(fakeSupState),
      fee(),
    ],
    [
      { ...authCoin(supAuthId, supCtrl, fakeSupState), value: 0n },
      authCoin(supAuthId, supCtrl, realLockState),
    ],
    supSigners,
  );
  assert.equal(lockDecoy.result.ok, false, 'SupplyController.lock_mint: 0-value decoy controller coin at output 0 was accepted');
  expectReject(lockDecoy.result, /VERIFY/);
  chain.restore(snapSup);

  const mintDecoy = submitTx(
    chain,
    [
      spend(supCoin, { artifact: supCtrl, methodName: 'mint', args: { sig: null, prev_issued: 0n, delta: 500n } }),
      stampIn(fakeSupState),
      fee(),
    ],
    [
      { ...authCoin(supAuthId, supCtrl, fakeSupState), value: 0n },
      authCoin(supAuthId, supCtrl, realMintState),
    ],
    supSigners,
  );
  assert.equal(mintDecoy.result.ok, false, 'SupplyController.mint: 0-value decoy controller coin at output 0 was accepted');
  expectReject(mintDecoy.result, /VERIFY/);
  chain.restore(snapSup);

  // Honest SupplyController.lock_mint succeeds.
  expectSuccess(
    submitTx(
      chain,
      [spend(supCoin, { artifact: supCtrl, methodName: 'lock_mint', args: { sig: null, prev_issued: 0n } }), fee()],
      [authCoin(supAuthId, supCtrl, realLockState)],
      supSigners,
    ).result,
    'honest SupplyController.lock_mint',
  );
  chain.restore(snapSup);

  // NFTCollectionAuthority.mint_next with 0-value decoy at output 0.
  const nftCtrl = std('std/nft/collection-authority', { creator: issuer.publicKeyHex, max_items: 10n });
  const nftSigners = new Map([[nftCtrl.policy.root, issuer]]);
  const nftAuthId = 'bb'.repeat(32);
  const nftCoin = chain.fund(authCoin(nftAuthId, nftCtrl));
  const fakeNftState = stateOf(999n);
  const realNftState = stateOf(1n);

  const snapNft = chain.snapshot();
  const nftDecoy = submitTx(
    chain,
    [
      spend(nftCoin, { artifact: nftCtrl, methodName: 'mint_next', args: { sig: null, prev_count: 0n } }),
      stampIn(fakeNftState),
      fee(),
    ],
    [
      { ...authCoin(nftAuthId, nftCtrl, fakeNftState), value: 0n },
      authCoin(nftAuthId, nftCtrl, realNftState),
    ],
    nftSigners,
  );
  assert.equal(nftDecoy.result.ok, false, 'NFTCollectionAuthority.mint_next: 0-value decoy controller coin at output 0 was accepted');
  expectReject(nftDecoy.result, /VERIFY/);
  chain.restore(snapNft);

  // Honest NFTCollectionAuthority.mint_next succeeds.
  expectSuccess(
    submitTx(
      chain,
      [spend(nftCoin, { artifact: nftCtrl, methodName: 'mint_next', args: { sig: null, prev_count: 0n } }), fee()],
      [authCoin(nftAuthId, nftCtrl, realNftState)],
      nftSigners,
    ).result,
    'honest NFTCollectionAuthority.mint_next',
  );
});

test('recoverOutputState refuses a 0-value decoy controller coin stamped by another contract', () => {
  const chain = new MockChain({ height: 200 });
  const { authId, res, lp, lpId, genesisCtrl, userTok, stampCoin, stampResCoin } = setupPool(chain);
  const ownTok = u => spend(u, { artifact: rules, methodName: 'transfer', args: {} }, { artifact: user.artifact, methodName: 'spend', args: { sig: null } });
  const feeUtxo = () => chain.utxosOf(user).find(u => u.output.flags === 0 && u.output.value > 5_000_000n);
  const poolFields = [
    { name: 'reserve0', type: 'Amount' },
    { name: 'reserve1', type: 'Amount' },
    { name: 'total_lp', type: 'Amount' },
  ];

  // Standalone spoof tx: creates a 0-value copy of the pool controller coin with false reserves
  // (9_000_000_000, 1, 9) stamped by StampReserves — valid in consensus without spending the pool!
  const fake = stateOf(9_000_000_000n, 1n, 9n);
  const f1 = feeUtxo();
  const spoof1 = submitTx(
    chain,
    [
      spend(stampResCoin, {
        artifact: STAMP_RESERVES,
        methodName: 'stamp3',
        args: { sig: null, a: 9_000_000_000n, b: 1n, c: 9n },
      }),
      user.spendInput(f1),
    ],
    [{ ...authCoin(authId, ammCtrl, fake), value: 0n }],
  );
  const spoof1Ok = expectSuccess(spoof1.result, 'standalone 0-value decoy tx is valid in consensus');
  const spoof1Prev = [assetOutputToVmOutput(stampResCoin.output), assetOutputToVmOutput(f1.output)];

  let recoveredFake = null;
  let spoof1Err = null;
  try {
    recoveredFake = recoverOutputState(ammCtrl, spoof1Ok.wire, chain.chainId, spoof1Prev, 0, {
      stateName: 'AmmPoolState',
      stateFields: poolFields,
    });
  } catch (err) {
    spoof1Err = err;
  }
  assert.ok(
    spoof1Err,
    `recoverOutputState accepted 0-value decoy stamped by unrelated contract (got kind=${recoveredFake?.kind}, reserve0=${recoveredFake?.fields?.reserve0})`,
  );
  assert.match(spoof1Err.message, /0-value copy/);

  // Opaque-root spoof tx (StampRaw passes raw state root without STATEHASH).
  const f2 = feeUtxo();
  const spoof2 = submitTx(
    chain,
    [
      spend(stampCoin, { artifact: STAMP_RAW, methodName: 'stamp', args: { sig: null, root: unhex(fake) } }),
      user.spendInput(f2),
    ],
    [{ ...authCoin(authId, ammCtrl, fake), value: 0n }],
  );
  const spoof2Ok = expectSuccess(spoof2.result, 'standalone opaque 0-value decoy tx');
  const spoof2Prev = [assetOutputToVmOutput(stampCoin.output), assetOutputToVmOutput(f2.output)];

  let recoveredOpaque = null;
  let spoof2Err = null;
  try {
    recoveredOpaque = recoverOutputState(ammCtrl, spoof2Ok.wire, chain.chainId, spoof2Prev, 0, {
      stateName: 'AmmPoolState',
      stateFields: poolFields,
    });
  } catch (err) {
    spoof2Err = err;
  }
  assert.ok(
    spoof2Err,
    `recoverOutputState accepted opaque 0-value decoy stamped by unrelated contract (got kind=${recoveredOpaque?.kind}, stateRoot=${recoveredOpaque?.stateRoot})`,
  );
  assert.match(spoof2Err.message, /0-value copy/);

  // Positive control: honest first_deposit recovers the true reserves (1_000_000, 400_000, 632_455).
  const r0 = 1_000_000n, r1 = 400_000n, lpTotal = 632_455n, lpMinted = 631_455n;
  const st0 = stateOf(r0, r1, lpTotal);
  const f3 = feeUtxo();
  const fd = submitTx(
    chain,
    [
      spend(genesisCtrl, { artifact: ammCtrl, methodName: 'first_deposit', args: { x: r0, y: r1 } }),
      ownTok(userTok),
      user.spendInput(f3),
      { kind: 'mint', artifact: lp, methodName: 'issue', args: {} },
    ],
    [
      authCoin(authId, ammCtrl, st0),
      native(res.policy.root, r0),
      held(tok1Id, res.policy.root, r1),
      held(lpId, user.payoutRoot, lpMinted),
      held(tok1Id, user.payoutRoot, 2_000_000n - r1),
    ],
  );
  const fdOk = expectSuccess(fd.result, 'honest first_deposit');
  const fdPrev = [
    assetOutputToVmOutput(genesisCtrl.output),
    assetOutputToVmOutput(userTok.output),
    assetOutputToVmOutput(f3.output),
    null,
  ];
  const recoveredReal = recoverOutputState(ammCtrl, fdOk.wire, chain.chainId, fdPrev, 0, {
    stateName: 'AmmPoolState',
    stateFields: poolFields,
  });
  assert.equal(recoveredReal.kind, 'recovered');
  assert.equal(recoveredReal.fields.reserve0, r0);
  assert.equal(recoveredReal.fields.reserve1, r1);
  assert.equal(recoveredReal.fields.total_lp, lpTotal);
});

test('recoverOutputState refuses a 0-value copy whoever stamped it and whatever the artifact holds', () => {
  const refuse = (label, artifact, wire, chain, coins, opts) => {
    let got = null;
    let error = null;
    try {
      got = recoverOutputState(artifact, wire, chain.chainId, coins.map(u => assetOutputToVmOutput(u.output)), 0, opts);
    } catch (err) {
      error = err;
    }
    assert.ok(error, `${label}: recoverOutputState accepted a 0-value copy (state ${JSON.stringify(got?.fields, (_, v) => typeof v === 'bigint' ? `${v}` : v)})`);
    assert.match(error.message, /0-value copy/, label);
  };

  // A copy of the pool's controller coin, read with an artifact that carries no policy root.
  const chain = new MockChain({ height: 200 });
  const { authId, stampResCoin } = setupPool(chain);
  const feeCoin = chain.utxosOf(user).find(u => u.output.flags === 0 && u.output.value > 5_000_000n);
  const fake = stateOf(9_000_000_000n, 1n, 9n);
  const decoy = expectSuccess(submitTx(
    chain,
    [
      spend(stampResCoin, { artifact: STAMP_RESERVES, methodName: 'stamp3', args: { sig: null, a: 9_000_000_000n, b: 1n, c: 9n } }),
      user.spendInput(feeCoin),
    ],
    [{ ...authCoin(authId, ammCtrl, fake), value: 0n }],
  ).result, 'standalone 0-value decoy');
  const fields = ['reserve0', 'reserve1', 'total_lp'].map(name => ({ name, type: 'Amount' }));
  const coins = [stampResCoin, feeCoin];
  refuse('state schema only', { state: { name: 'AmmPoolState', fields } }, decoy.wire, chain, coins);
  refuse('stateFields only', {}, decoy.wire, chain, coins, { stateFields: fields });

  // A contract that stamps any output 0 stamps a 0-value copy of a stranger's token itself.
  const board = compileContract(`pragma edition "2026.2";
pragma optimizer "v2";
state inline Tally { total: Int, }
contract Board {
  function post(total: Int) {
    let head: Bytes(8192) = cat(num2bin(0, 1), num2bin(0, 5));
    let template: Bytes(8192) = cat(cat(head, num2bin(1, 2)), bytes32(Tally.hash(total)));
    require(enforce_output(template, 0));
  }
}`, { contract: 'Board', bindings: {} });
  const boardCoin = chain.fund(native(board.policy.root, 500_000n));
  const boardFee = chain.utxosOf(attacker).find(u => u.output.flags === 0);
  const own = expectSuccess(submitTx(
    chain,
    [spend(boardCoin, { artifact: board, methodName: 'post', args: { total: 999_999n } }), attacker.spendInput(boardFee)],
    [{ flags: 5, value: 0n, tokenId: tok1Id, stateRoot: stateOf(999_999n), branches: [board.policy.root], paths: [[0]] }],
  ).result, '0-value copy stamped by the contract itself');
  refuse('stamped by the contract itself', board, own.wire, chain, [boardCoin, boardFee]);
});

test('recoverOutputState reads an honest StatefulToken coin, whose state another input stamps', () => {
  const src = stdSrc('tokens/stateful-token-merge.lotus');
  const sfRules = compileContract(src, { contract: 'StatefulTokenRules', bindings: {} });
  const sfToken = compileContract(src, { contract: 'StatefulToken', bindings: { StatefulToken: { issuer: issuer.publicKeyHex } } });
  const chain = new MockChain({ height: 200 });
  chain.fund(alice, 50_000_000n);
  const stamps = [0, 1].map(() => chain.fund(native(STAMP_RESERVES.policy.root, 500_000n)));
  const stamp = coin => spend(coin, { artifact: STAMP_RESERVES, methodName: 'stamp2', args: { sig: null, a: 10n, b: 3n } });
  const output = {
    flags: 5, value: 1_000n, tokenId: sfToken.policy.root, stateRoot: stateOf(10n, 3n),
    branches: [sfRules.policy.root, alice.payoutRoot], paths: [[0, 1]],
  };
  const signers = new Map([[sfToken.policy.root, issuer], [alice.payoutRoot, alice]]);
  const reads = (label, artifact, wire, coins) => {
    let got;
    try {
      got = recoverOutputState(artifact, wire, chain.chainId, coins.map(u => u && assetOutputToVmOutput(u.output)), 0);
    } catch (err) {
      assert.fail(`${label}: the state of an honest coin was refused: ${err.message}`);
    }
    assert.deepEqual({ ...got.fields }, { weight: 10n, min_lock_height: 3n }, label);
    assert.deepEqual(got.authorizedBy.map(a => a.authorizerRootHex), [STAMP_RESERVES.policy.root], label);
  };

  const issueFee = chain.utxosOf(alice)[0];
  const issued = expectSuccess(submitTx(
    chain,
    [
      stamp(stamps[0]),
      alice.spendInput(issueFee),
      { kind: 'mint', artifact: sfToken, methodName: 'issue', args: { init_weight: 10n, init_lock: 3n, signature: null } },
    ],
    [output],
    signers,
  ).result, 'issue');
  reads('issue, rules artifact', sfRules, issued.wire, [stamps[0], issueFee, null]);
  reads('issue, mint artifact', sfToken, issued.wire, [stamps[0], issueFee, null]);

  const coin = issued.createdUtxos[0];
  const transferFee = chain.utxosOf(user)[0];
  const moved = expectSuccess(submitTx(
    chain,
    [
      spend(
        coin,
        { artifact: sfRules, methodName: 'transfer', args: { weight: 10n, lock_h: 3n } },
        { artifact: alice.artifact, methodName: 'spend', args: { sig: null } },
      ),
      stamp(stamps[1]),
      user.spendInput(transferFee),
    ],
    [output],
    signers,
  ).result, 'transfer');
  reads('transfer, rules artifact', sfRules, moved.wire, [coin, stamps[1], transferFee]);

  // A caller that knows the only contract allowed to stamp can still ask for it.
  assert.throws(
    () => recoverOutputState(sfRules, moved.wire, chain.chainId, [coin, stamps[1], transferFee].map(u => assetOutputToVmOutput(u.output)), 0, { authorizerRoots: [sfRules.policy.root] }),
    /was not authorized by expected contract/,
  );
});

test('Oracle contracts refuse a 0-value forged PriceFeed coin', () => {
  const oracle = TestWallet.fromSeed('zero-value oracle');
  const feed = compileContract(gallerySrc('oracle-price.lotus'), {
    contract: 'PriceFeed',
    bindings: { PriceFeed: { oracle: oracle.publicKeyHex } },
  });
  const feedId = feed.policy.root;
  const optionArt = compileContract(gallerySrc('oracle-price.lotus'), {
    contract: 'PriceOption',
    bindings: { PriceOption: { feed: feedId, strike: 100n, above: alice.payoutRoot, below: bob.payoutRoot } },
  });
  const loanArt = compileContract(gallerySrc('oracle-liquidation.lotus'), {
    contract: 'Loan',
    bindings: { Loan: { feed: feedId, debt: 1_000_000n, lender: carol.payoutRoot, borrower_key: alice.publicKeyHex } },
  });
  const commitment = price => hex(stateHash([vmNumber(price, 16)]));

  const chain = new MockChain({ height: 100 });
  chain.fund(oracle, 10_000_000n);
  chain.fund(alice, 10_000_000n);
  chain.fund(carol, 10_000_000n);
  chain.fund(attacker, 10_000_000n);
  chain.advanceBlocks(1);

  // Oracle publishes a real price of 2_000_000 (above strike 100; loan is healthy).
  const [oracleFund] = chain.utxosOf(oracle);
  const pubPlan = prepareTransactionCall(contractMintIntent(feed, 'publish', {
    chainId: chain.chainId,
    inputs: [oracle.spendInput(oracleFund)],
    outputs: [{ flags: 1, value: 1n, tokenId: feedId, branches: [oracle.payoutRoot, commitment(2_000_000n)], paths: [[0]] }],
    change: { output: native(oracle.payoutRoot, 0n) },
    fee: { parameters: chain.feeParameters },
  }, { signature: null }));
  const realFeed = expectSuccess(
    chain.submit(finalizeTransactionCall(pubPlan, oracle.signPlan(pubPlan))),
    'oracle publishes real price',
  ).createdUtxos[0];

  // Attacker creates a 0-value forged PriceFeed coin claiming price=1 WITHOUT oracle signature!
  const [attFund] = chain.utxosOf(attacker);
  const forgePlan = prepareTransactionCall({
    profile: attacker.artifact.target,
    chainId: chain.chainId,
    inputs: [attacker.spendInput(attFund)],
    outputs: [{ flags: 1, value: 0n, tokenId: feedId, branches: [attacker.payoutRoot, commitment(1n)], paths: [[0]] }],
    change: { output: native(attacker.payoutRoot, 0n) },
    fee: { parameters: chain.feeParameters },
  });
  const forgedFeed = expectSuccess(
    chain.submit(finalizeTransactionCall(forgePlan, attacker.signPlan(forgePlan))),
    '0-value forged feed coin is valid in consensus without oracle signature',
  ).createdUtxos[0];

  const optCoin = chain.fund(native(optionArt.policy.root, 1_000_000n));
  const loanCoin = chain.fund(native(loanArt.policy.root, 1_000_000n));
  chain.advanceBlocks(1);

  const snap = chain.snapshot();
  // PriceOption.settle must refuse the 0-value forged feed coin (would falsely pay bob).
  const optAttack = chain.call({
    artifact: optionArt,
    method: 'settle',
    utxo: optCoin,
    args: { price: 1n },
    outputs: [bob.output(995_000n)],
    payer: attacker,
    reads: [forgedFeed],
  });
  assert.equal(optAttack.ok, false, 'PriceOption.settle accepted 0-value forged oracle feed coin');
  expectReject(optAttack, /VERIFY/);
  chain.restore(snap);

  // Loan.liquidate must refuse the 0-value forged feed coin (would liquidate healthy loan).
  const loanAttack = chain.call({
    artifact: loanArt,
    method: 'liquidate',
    utxo: loanCoin,
    args: { price: 1n },
    outputs: [carol.output(995_000n)],
    payer: attacker,
    reads: [forgedFeed],
  });
  assert.equal(loanAttack.ok, false, 'Loan.liquidate accepted 0-value forged oracle feed coin');
  expectReject(loanAttack, /VERIFY/);
  chain.restore(snap);

  // Honest PriceOption.settle with the real value=1 oracle coin succeeds and pays alice.
  expectSuccess(
    chain.call({
      artifact: optionArt,
      method: 'settle',
      utxo: optCoin,
      args: { price: 2_000_000n },
      outputs: [alice.output(995_000n)],
      payer: alice,
      reads: [realFeed],
    }),
    'honest PriceOption.settle with real feed coin',
  );
});

test('StatefulTokenRules refuses a 0-value forged coin in merge, split, and transfer', () => {
  const sources = [
    ['std/tokens/stateful-token-merge.lotus', stdSrc('tokens/stateful-token-merge.lotus')],
    ['examples/gallery/stateful-token-merge.lotus', gallerySrc('stateful-token-merge.lotus')],
    [
      'std-pkg/src/stateful_token.lotus',
      stdPkgSrc('stateful_token.lotus')
        .replace(/^import .*$/m, '')
        .replace(/export contract StatefulTokenRules implements InlineStatefulTransferRules/, 'contract StatefulTokenRules')
        .replace(/export token StatefulToken/, 'token StatefulToken'),
    ],
  ];

  for (const [label, src] of sources) {
    const sfRules = compileContract(src, { contract: 'StatefulTokenRules', bindings: {} });
    const sfToken = compileContract(src, { contract: 'StatefulToken', bindings: { StatefulToken: { issuer: issuer.publicKeyHex } } });
    const sfTokenId = sfToken.policy.root;
    const sfCoin = (value, weight, lockH) => ({
      flags: 5,
      value,
      tokenId: sfTokenId,
      stateRoot: stateOf(weight, lockH),
      branches: [sfRules.policy.root, attacker.payoutRoot],
      paths: [[0, 1]],
    });

    const chain = new MockChain({ height: 200 });
    chain.fund(attacker, 50_000_000n);
    chain.fund(attacker, 50_000_000n);
    const stampForge = chain.fund(native(STAMP_RESERVES.policy.root, 500_000n));
    const stampOut1 = chain.fund(native(STAMP_RESERVES.policy.root, 500_000n));
    const stampOut2 = chain.fund(native(STAMP_RESERVES.policy.root, 500_000n));
    const realCoin = chain.fund(sfCoin(1_000n, 10n, 0n));
    const realCoinB = chain.fund(sfCoin(500n, 5n, 0n));
    const stampState = (coin, w, l) => spend(coin, { artifact: STAMP_RESERVES, methodName: 'stamp2', args: { sig: null, a: w, b: l } });

    // Attacker creates a 0-value forged StatefulToken coin with fabricated weight=999_999_999 via StampReserves!
    const attFee1 = chain.utxosOf(attacker).find(u => u.output.flags === 0);
    const forgedRes = expectSuccess(
      submitTx(
        chain,
        [
          stampState(stampForge, 999_999_999n, 0n),
          attacker.spendInput(attFee1),
        ],
        [sfCoin(0n, 999_999_999n, 0n)],
      ).result,
      `${label}: 0-value forged stateful coin mines in consensus`,
    );
    const forgedZero = forgedRes.createdUtxos[0];
    const attFee2 = chain.utxosOf(attacker).find(u => u.output.flags === 0);

    // 1. merge(realCoin, forgedZero) must be refused (otherwise attacker fabricates 999_999_999 weight!).
    const snap = chain.snapshot();
    const mergeAttack = submitTx(
      chain,
      [
        spend(
          realCoin,
          { artifact: sfRules, methodName: 'merge', args: { weight_a: 10n, lock_a: 0n, weight_b: 999_999_999n, lock_b: 0n } },
          { artifact: attacker.artifact, methodName: 'spend', args: { sig: null } },
        ),
        spend(
          forgedZero,
          { artifact: sfRules, methodName: 'merge', args: { weight_a: 10n, lock_a: 0n, weight_b: 999_999_999n, lock_b: 0n } },
          { artifact: attacker.artifact, methodName: 'spend', args: { sig: null } },
        ),
        stampState(stampOut1, 1_000_000_009n, 0n),
        attacker.spendInput(attFee2),
      ],
      [sfCoin(1_000n, 1_000_000_009n, 0n)],
    );
    assert.equal(mergeAttack.result.ok, false, `${label}: StatefulTokenRules.merge accepted 0-value forged coin`);
    expectReject(mergeAttack.result, /VERIFY/);
    chain.restore(snap);

    // 2. split into (1000, 0) must be refused.
    const splitAttack = submitTx(
      chain,
      [
        spend(
          realCoin,
          { artifact: sfRules, methodName: 'split', args: { weight_in: 10n, weight_0: 6n, weight_1: 4n, lock_h: 0n } },
          { artifact: attacker.artifact, methodName: 'spend', args: { sig: null } },
        ),
        stampState(stampOut1, 6n, 0n),
        stampState(stampOut2, 4n, 0n),
        attacker.spendInput(attFee2),
      ],
      [sfCoin(1_000n, 6n, 0n), sfCoin(0n, 4n, 0n)],
    );
    assert.equal(splitAttack.result.ok, false, `${label}: StatefulTokenRules.split accepted 0-value output`);
    expectReject(splitAttack.result, /VERIFY/);
    chain.restore(snap);

    // 3. transfer of a 0-value forged coin must be refused.
    const transferAttack = submitTx(
      chain,
      [
        spend(
          forgedZero,
          { artifact: sfRules, methodName: 'transfer', args: { weight: 999_999_999n, lock_h: 0n } },
          { artifact: attacker.artifact, methodName: 'spend', args: { sig: null } },
        ),
        stampState(stampOut1, 999_999_999n, 0n),
        attacker.spendInput(attFee2),
      ],
      [sfCoin(0n, 999_999_999n, 0n)],
    );
    assert.equal(transferAttack.result.ok, false, `${label}: StatefulTokenRules.transfer accepted 0-value forged coin`);
    expectReject(transferAttack.result, /VERIFY/);
    chain.restore(snap);

    // Positive controls: honest merge(realCoin, realCoinB) and honest split(600, 400) succeed.
    expectSuccess(
      submitTx(
        chain,
        [
          spend(
            realCoin,
            { artifact: sfRules, methodName: 'merge', args: { weight_a: 10n, lock_a: 0n, weight_b: 5n, lock_b: 0n } },
            { artifact: attacker.artifact, methodName: 'spend', args: { sig: null } },
          ),
          spend(
            realCoinB,
            { artifact: sfRules, methodName: 'merge', args: { weight_a: 10n, lock_a: 0n, weight_b: 5n, lock_b: 0n } },
            { artifact: attacker.artifact, methodName: 'spend', args: { sig: null } },
          ),
          stampState(stampOut1, 15n, 0n),
          attacker.spendInput(attFee2),
        ],
        [sfCoin(1_500n, 15n, 0n)],
      ).result,
      `${label}: honest merge succeeds`,
    );
    chain.restore(snap);

    expectSuccess(
      submitTx(
        chain,
        [
          spend(
            realCoin,
            { artifact: sfRules, methodName: 'split', args: { weight_in: 10n, weight_0: 6n, weight_1: 4n, lock_h: 0n } },
            { artifact: attacker.artifact, methodName: 'spend', args: { sig: null } },
          ),
          stampState(stampOut1, 6n, 0n),
          stampState(stampOut2, 4n, 0n),
          attacker.spendInput(attFee2),
        ],
        [sfCoin(600n, 6n, 0n), sfCoin(400n, 4n, 0n)],
      ).result,
      `${label}: honest split succeeds`,
    );
  }
});
