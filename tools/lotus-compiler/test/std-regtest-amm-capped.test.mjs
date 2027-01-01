// Acyclic std AMM, capped-supply token, and NFT collection on a real regtest lotusd:
// every state transition is mined, every boundary and attack is refused by the node
// (`testmempoolaccept`). Every binding is derived one way from a real seed outpoint.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { hex, unhex } from '../dist/compiler.js';
import { compileContract } from '../dist/generic.js';
import {
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  ammPoolTemplateBindings,
  compileStandardContract,
  findAuthorityControllerOutput,
  readAmmPoolOutputs,
  verifyAuthorityControllerCoin,
  verifyAuthorityGenesis,
} from '../dist/std.js';
import { recoverOutputState, stateHash } from '../dist/vm.js';
import { assetOutputToVmOutput } from '../dist/testing.js';
import { finalizeTransactionCall, prepareTransactionCall } from '../dist/transaction-runtime.js';
import { coinbaseMaturity, openRegtestChain, skipWithoutNode, withRegtest } from './lotusd-regtest-harness.mjs';

const userScalar = unhex('00'.repeat(31) + '01');
const issuerScalar = unhex('00'.repeat(31) + '02');
const attackerScalar = unhex('00'.repeat(31) + '03');
const userKey = hex(schnorr.getPublicKey(userScalar));
const issuerKey = hex(schnorr.getPublicKey(issuerScalar));
const attackerKey = hex(schnorr.getPublicKey(attackerScalar));
const NONE = '00'.repeat(32);
const utf8 = text => new TextEncoder().encode(text);

const num2bin16 = (n) => {
  const out = new Uint8Array(16);
  let v = BigInt(n);
  for (let i = 0; i < 16; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};
const stateOf = (...nums) => hex(stateHash(nums.map(num2bin16)));

const std = (id, bindings = {}) => {
  const { artifact, warnings } = compileStandardContract(id, bindings);
  assert.deepEqual(warnings, [], `${id} lint warnings`);
  return artifact;
};
const wallet = owner => compileContract(
  'contract Payment<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }',
  { contract: 'Payment', bindings: { Payment: { owner } } },
);

const ammVectors = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'vectors', 'amm-formulas.json'), 'utf8'),
);

test('std acyclic AMM, capped-supply token, and NFT collection settle on regtest lotusd and refuse attacks',
  { skip: skipWithoutNode, timeout: 300_000 },
  async () => withRegtest(async (rpc, chronikUrl) => {
    const { sdk, chain, quotedIntent, check, mine: mineTo } = await openRegtestChain(rpc, chronikUrl);
    const user = wallet(userKey);
    const issuer = wallet(issuerKey);
    const attacker = wallet(attackerKey);
    const rules = std('std/tokens/standard-transfer-rules');
    assert.equal(rules.policy.root, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
    const R = rules.policy.root;

    // A regular standard-rules quote token (token1 for the AMM pool; token0 is native XPI).
    const meta1 = hex(sha256(utf8('std regtest amm token1')));
    const tok1 = std('std/tokens/lrc20', { issuer: issuerKey, metadata_hash: meta1, transfer_rules: R });
    const tok1Id = tok1.policy.root;

    const address = sdk.encodeLotusAddress(chain, 0, unhex(user.policy.root));
    const mine = final => mineTo(final, address);
    const signerFor = new Map([
      [user.policy.root, userScalar],
      [issuer.policy.root, issuerScalar],
      [attacker.policy.root, attackerScalar],
      [tok1Id, issuerScalar],
    ]);
    function sign(plan, scalarOf = w => signerFor.get(w.artifact.policy.root)) {
      return finalizeTransactionCall(plan, Object.fromEntries(plan.requests.map(request => {
        const input = plan.intent.inputs[request.inputIndex];
        const witness = input.kind === 'mint' ? input : input.witnesses[request.witnessIndex];
        const scalar = scalarOf(witness);
        assert.ok(scalar, `no test key for ${witness.methodName} (${witness.artifact.policy.root})`);
        return [request.key, schnorr.sign(unhex(request.digest), scalar, new Uint8Array(32))];
      })));
    }
    async function refused(final, reason) {
      const { vm, mempool } = await check(final);
      assert.equal(mempool.allowed, false, JSON.stringify(mempool));
      if (reason) assert.match(mempool['reject-reason'], reason, JSON.stringify(mempool));
      return vm;
    }
    const plan = async (inputs, outputs, extra = {}) => prepareTransactionCall({
      ...await quotedIntent(user.target), inputs, outputs, change: { output: native(user, 0n) }, ...extra,
    });

    const native = (owner, value) => ({ flags: 0, value, branches: [owner.policy.root], paths: [[0]] });
    const held = (tokenId, owner, value) => ({ flags: 1, value, tokenId, branches: [R, owner.policy.root], paths: [[0, 1]] });
    const authCoin = (tokenId, ctrl, stateRoot) => stateRoot
      ? { flags: 5, value: 1n, tokenId, branches: [ctrl.policy.root], paths: [[0]], stateRoot }
      : { flags: 1, value: 1n, tokenId, branches: [ctrl.policy.root], paths: [[0]] };
    const coinAt = (final, prepared, index) => ({ txid: final.txid, index, coin: prepared.intent.outputs[index] });
    const call = (artifact, methodName, args = {}) => ({ artifact, methodName, args });
    const spend = ({ txid, index, coin }, ...witnesses) => ({
      kind: 'spend', prevTxid: txid, prevIndex: index, sequence: sdk.LOTUS_SEQUENCE_FINAL, coin, pathIndex: 0, witnesses,
    });
    const own = (owner, at) => spend(at, ...(at.coin.flags & 1 ? [call(rules, 'transfer')] : []), call(owner, 'spend', { signature: null }));

    // Mature a coinbase and split into fee/seed UTXOs.
    const [firstBlock] = await rpc('generatetoaddress', coinbaseMaturity + 1, address);
    const [{ transaction: coinbase }] = sdk.decodeLotusBlock(chain, unhex(await rpc('getblock', firstBlock, 0))).transactions;
    const reward = coinbase.outputs[0].value;
    const unit = reward / 40n;
    assert.ok(unit > 50_000_000n, `coinbase ${reward} too small`);
    const coinbaseCoin = { txid: hex(sdk.lotusTransactionIdentities(chain, coinbase).txid), index: 0, coin: native(user, reward) };
    const splitPlan = await plan([own(user, coinbaseCoin)], Array.from({ length: 24 }, () => native(user, unit)));
    const split = sign(splitPlan);
    await mine(split);
    const fees = Array.from({ length: 24 }, (_, i) => coinAt(split, splitPlan, i));

    // Mint 2,000,000 units of standard-rules token1 to user.
    const mint1Plan = await plan(
      [own(user, fees.shift()), { kind: 'mint', ...call(tok1, 'issue', { commitment: unhex(meta1), signature: null }) }],
      [held(tok1Id, user, 2_000_000n)],
    );
    const mint1 = sign(mint1Plan);
    await mine(mint1);
    let userTok1 = coinAt(mint1, mint1Plan, 0);

    // =========================================================================
    // 1. ACYCLIC AMM: templates -> controller -> authority -> reserve & LP
    //    (on-chain genesis placement + on-chain reserve_branch & lp_token derivation;
    //     off-chain verifyAuthorityGenesis & verifyCanonicalControllerRoot)
    // =========================================================================
    const ammSeed = fees.shift();
    const ammCtrl = std('std/defi/amm-pool-v2', {
      token0: NONE,
      token0_rules: NONE,
      token1: tok1Id,
      token1_rules: R,
      fee_bps: BigInt(ammVectors.feeBps),
      min_liquidity: BigInt(ammVectors.minLiquidity),
      ...ammPoolTemplateBindings(R),
    });
    const ammAuth = std('std/tokens/authority-token', {
      seed_txid: ammSeed.txid,
      seed_vout: BigInt(ammSeed.index),
      controller_root: ammCtrl.policy.root,
    });
    const ammAuthId = ammAuth.policy.root;
    const ammReserve = std('std/defi/amm-reserve', { authority_token: ammAuthId });
    const ammLp = std('std/defi/amm-lp-token', {
      authority_token: ammAuthId,
      transfer_rules: R,
    });
    const ammLpId = ammLp.policy.root;

    // Pool genesis: mint singleton authority token at output 0 with zero state.
    const ammGenesisPlan = await plan(
      [own(user, ammSeed), { kind: 'mint', ...call(ammAuth, 'genesis') }],
      [authCoin(ammAuthId, ammCtrl)],
    );
    assert.deepEqual(
      verifyAuthorityGenesis({
        seedTxid: ammSeed.txid,
        seedVout: ammSeed.index,
        authorityTokenId: ammAuthId,
        controllerRoot: ammCtrl.policy.root,
        inputs: [
          { kind: 'spend', prevTxid: ammSeed.txid, prevIndex: ammSeed.index },
          { kind: 'mint', tokenId: ammAuthId },
        ],
        outputs: ammGenesisPlan.intent.outputs,
      }),
      { ok: true },
    );
    const ammGenesis = sign(ammGenesisPlan);
    await mine(ammGenesis);
    let poolCtrlCoin = coinAt(ammGenesis, ammGenesisPlan, 0);

    // First deposit: vector [0] accepted, vector [1] (LP + 1) rejected.
    const fdOk = ammVectors.firstDeposit[0];
    const fdBad = ammVectors.firstDeposit[1];
    const r0Init = BigInt(fdOk.x);
    const r1Init = BigInt(fdOk.y);
    const lpTotal0 = BigInt(fdOk.lpTotal);
    const lpMinted0 = BigInt(fdOk.lpMinted);
    const state0 = stateOf(r0Init, r1Init, lpTotal0);

    // Reject: first_deposit minting 1 extra LP atom.
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init })),
        own(user, userTok1),
        own(user, fees[0]),
        { kind: 'mint', ...call(ammLp, 'issue') },
      ],
      [
        authCoin(ammAuthId, ammCtrl, state0),
        native(ammReserve, r0Init),
        held(tok1Id, ammReserve, r1Init),
        held(ammLpId, user, BigInt(fdBad.lpMinted)),
        held(tok1Id, user, 2_000_000n - r1Init),
      ],
    )));

    // Reject: first_deposit sending reserves to attacker while minting real LP token.
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init })),
        own(user, userTok1),
        own(user, fees[0]),
        { kind: 'mint', ...call(ammLp, 'issue') },
      ],
      [
        authCoin(ammAuthId, ammCtrl, state0),
        native(attacker, r0Init),
        held(tok1Id, attacker, r1Init),
        held(ammLpId, user, lpMinted0),
        held(tok1Id, user, 2_000_000n - r1Init),
      ],
    )));

    // Reject: continuing controller coin with a DIFFERENT token (authority coin stolen).
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init })),
        own(user, userTok1),
        own(user, fees[0]),
        { kind: 'mint', ...call(ammLp, 'issue') },
      ],
      [
        authCoin(tok1Id, ammCtrl, state0),
        native(ammReserve, r0Init),
        held(tok1Id, ammReserve, r1Init),
        held(ammLpId, user, lpMinted0),
        held(tok1Id, user, 2_000_000n - r1Init - 1n),
        { flags: 1, value: 1n, tokenId: ammAuthId, branches: [attacker.policy.root], paths: [[0]] },
      ],
    )));

    // Mine honest first_deposit.
    const fdPlan = await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init })),
        own(user, userTok1),
        own(user, fees.shift()),
        { kind: 'mint', ...call(ammLp, 'issue') },
      ],
      [
        authCoin(ammAuthId, ammCtrl, state0),
        native(ammReserve, r0Init),
        held(tok1Id, ammReserve, r1Init),
        held(ammLpId, user, lpMinted0),
        held(tok1Id, user, 2_000_000n - r1Init),
      ],
    );
    const fdTx = sign(fdPlan);
    await mine(fdTx);
    poolCtrlCoin = coinAt(fdTx, fdPlan, 0);
    let poolR0 = coinAt(fdTx, fdPlan, 1);
    let poolR1 = coinAt(fdTx, fdPlan, 2);
    let userLp = coinAt(fdTx, fdPlan, 3);
    userTok1 = coinAt(fdTx, fdPlan, 4);

    // Reject: spending a reserve coin WITHOUT the authority coin in tx.inputs.
    await refused(sign(await plan(
      [spend(poolR0, call(ammReserve, 'authorize')), own(user, fees[0])],
      [native(attacker, r0Init)],
    )));

    // Swap 0 -> 1: vector [0] accepted, vector [1] (dy + 1) rejected.
    const s01Ok = ammVectors.swap0For1[0];
    const s01Bad = ammVectors.swap0For1[1];
    const dx1 = BigInt(s01Ok.dx);
    const dy1 = BigInt(s01Ok.dy);
    const x1 = r0Init + dx1;
    const y1 = r1Init - dy1;
    const state1 = stateOf(x1, y1, lpTotal0);

    // Reject: dy + 1 violates constant product invariant.
    const dy1Bad = BigInt(s01Bad.dy);
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'swap_0_for_1', { old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1Bad, min_out: dy1Bad })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, fees[0]),
      ],
      [
        authCoin(ammAuthId, ammCtrl, stateOf(x1, r1Init - dy1Bad, lpTotal0)),
        native(ammReserve, x1),
        held(tok1Id, ammReserve, r1Init - dy1Bad),
        held(tok1Id, user, dy1Bad),
      ],
    )));

    // Reject: swap that also mints LP tokens (lp_out != lp_in).
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'swap_0_for_1', { old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1, min_out: dy1 })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, fees[0]),
        { kind: 'mint', ...call(ammLp, 'issue') },
      ],
      [
        authCoin(ammAuthId, ammCtrl, state1),
        native(ammReserve, x1),
        held(tok1Id, ammReserve, y1),
        held(tok1Id, user, dy1),
        held(ammLpId, attacker, 1n),
      ],
    )));

    // Create a decoy 3rd reserve-root coin and prove swap with 3 reserve-root inputs is rejected.
    const decoyPlan = await plan([own(user, fees.shift())], [native(ammReserve, 50_000n)]);
    const decoyTx = sign(decoyPlan);
    await mine(decoyTx);
    const decoyReserve = coinAt(decoyTx, decoyPlan, 0);
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'swap_0_for_1', { old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1, min_out: dy1 })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        spend(decoyReserve, call(ammReserve, 'authorize')),
        own(user, fees[0]),
      ],
      [
        authCoin(ammAuthId, ammCtrl, state1),
        native(ammReserve, x1),
        held(tok1Id, ammReserve, y1),
        held(tok1Id, user, dy1),
      ],
    )));

    // Mine honest swap_0_for_1.
    const s01Plan = await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'swap_0_for_1', { old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1, min_out: dy1 })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, fees.shift()),
      ],
      [
        authCoin(ammAuthId, ammCtrl, state1),
        native(ammReserve, x1),
        held(tok1Id, ammReserve, y1),
        held(tok1Id, user, dy1),
      ],
    );
    const s01Tx = sign(s01Plan);
    await mine(s01Tx);
    poolCtrlCoin = coinAt(s01Tx, s01Plan, 0);
    poolR0 = coinAt(s01Tx, s01Plan, 1);
    poolR1 = coinAt(s01Tx, s01Plan, 2);

    // Swap 1 -> 0: vector [0] accepted, vector [1] (dx + 1) rejected.
    const s10Ok = ammVectors.swap1For0[0];
    const s10Bad = ammVectors.swap1For0[1];
    const dy2 = BigInt(s10Ok.dy);
    const dx2 = BigInt(s10Ok.dx);
    const x2 = x1 - dx2;
    const y2 = y1 + dy2;
    const state2 = stateOf(x2, y2, lpTotal0);

    const dx2Bad = BigInt(s10Bad.dx);
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'swap_1_for_0', { old_x: x1, old_y: y1, total_lp: lpTotal0, dy: dy2, dx: dx2Bad, min_out: dx2Bad })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, userTok1),
        own(user, fees[0]),
      ],
      [
        authCoin(ammAuthId, ammCtrl, stateOf(x1 - dx2Bad, y2, lpTotal0)),
        native(ammReserve, x1 - dx2Bad),
        held(tok1Id, ammReserve, y2),
        held(tok1Id, user, userTok1.coin.value - dy2),
      ],
    )));

    // Mine honest swap_1_for_0.
    const s10Plan = await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'swap_1_for_0', { old_x: x1, old_y: y1, total_lp: lpTotal0, dy: dy2, dx: dx2, min_out: dx2 })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, userTok1),
        own(user, fees.shift()),
      ],
      [
        authCoin(ammAuthId, ammCtrl, state2),
        native(ammReserve, x2),
        held(tok1Id, ammReserve, y2),
        held(tok1Id, user, userTok1.coin.value - dy2),
      ],
    );
    const s10Tx = sign(s10Plan);
    await mine(s10Tx);
    poolCtrlCoin = coinAt(s10Tx, s10Plan, 0);
    poolR0 = coinAt(s10Tx, s10Plan, 1);
    poolR1 = coinAt(s10Tx, s10Plan, 2);
    userTok1 = coinAt(s10Tx, s10Plan, 3);

    // Add liquidity: vector [0] accepted, vector [1] (LP + 1) rejected.
    const addOk = ammVectors.addLiquidity[0];
    const addBad = ammVectors.addLiquidity[1];
    const addX = BigInt(addOk.addX);
    const addY = BigInt(addOk.addY);
    const mintLp = BigInt(addOk.mintLp);
    const x3 = x2 + addX;
    const y3 = y2 + addY;
    const lp3 = lpTotal0 + mintLp;
    const state3 = stateOf(x3, y3, lp3);

    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'add_liquidity', { old_x: x2, old_y: y2, total_lp: lpTotal0, add_x: addX, add_y: addY, min_lp: mintLp })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, userTok1),
        own(user, fees[0]),
        { kind: 'mint', ...call(ammLp, 'issue') },
      ],
      [
        authCoin(ammAuthId, ammCtrl, state3),
        native(ammReserve, x3),
        held(tok1Id, ammReserve, y3),
        held(ammLpId, user, BigInt(addBad.mintLp)),
        held(tok1Id, user, userTok1.coin.value - addY),
      ],
    )));

    const addPlan = await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'add_liquidity', { old_x: x2, old_y: y2, total_lp: lpTotal0, add_x: addX, add_y: addY, min_lp: mintLp })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, userTok1),
        own(user, fees.shift()),
        { kind: 'mint', ...call(ammLp, 'issue') },
      ],
      [
        authCoin(ammAuthId, ammCtrl, state3),
        native(ammReserve, x3),
        held(tok1Id, ammReserve, y3),
        held(ammLpId, user, mintLp),
        held(tok1Id, user, userTok1.coin.value - addY),
      ],
    );
    const addTx = sign(addPlan);
    await mine(addTx);
    poolCtrlCoin = coinAt(addTx, addPlan, 0);
    poolR0 = coinAt(addTx, addPlan, 1);
    poolR1 = coinAt(addTx, addPlan, 2);

    // Remove liquidity: vector [0] accepted.
    const remOk = ammVectors.removeLiquidity[0];
    const burnLp = BigInt(remOk.burnLp);
    const outX = BigInt(remOk.outX);
    const outY = BigInt(remOk.outY);
    const x4 = x3 - outX;
    const y4 = y3 - outY;
    const lp4 = lp3 - burnLp;
    const state4 = stateOf(x4, y4, lp4);

    const remPlan = await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'remove_liquidity', { old_x: x3, old_y: y3, total_lp: lp3, burn_lp: burnLp, min_x: outX, min_y: outY })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, userLp),
        own(user, fees.shift()),
      ],
      [
        authCoin(ammAuthId, ammCtrl, state4),
        native(ammReserve, x4),
        held(tok1Id, ammReserve, y4),
        held(ammLpId, user, userLp.coin.value - burnLp),
        held(tok1Id, user, outY),
      ],
    );
    const remTx = sign(remPlan);
    await mine(remTx);

    // =========================================================================
    // 2. ACYCLIC CAPPED-SUPPLY TOKEN: controller -> authority -> token (on-chain cap + genesis check)
    // =========================================================================
    const capSeed = fees.shift();
    const capCtrl = std('std/tokens/supply-controller', {
      issuer: issuerKey,
      max_supply: 1_000_000n,
    });
    const capAuth = std('std/tokens/authority-token', {
      seed_txid: capSeed.txid,
      seed_vout: BigInt(capSeed.index),
      controller_root: capCtrl.policy.root,
    });
    const capAuthId = capAuth.policy.root;
    const capToken = std('std/tokens/capped-supply-token', { authority_token: capAuthId, transfer_rules: R });
    const capTokenId = capToken.policy.root;
    signerFor.set(capCtrl.policy.root, issuerScalar);

    const capGenesisPlan = await plan(
      [own(user, capSeed), { kind: 'mint', ...call(capAuth, 'genesis') }],
      [authCoin(capAuthId, capCtrl)],
    );
    assert.deepEqual(
      verifyAuthorityGenesis({
        seedTxid: capSeed.txid,
        seedVout: capSeed.index,
        authorityTokenId: capAuthId,
        controllerRoot: capCtrl.policy.root,
        inputs: [
          { kind: 'spend', prevTxid: capSeed.txid, prevIndex: capSeed.index },
          { kind: 'mint', tokenId: capAuthId },
        ],
        outputs: capGenesisPlan.intent.outputs,
      }),
      { ok: true },
    );
    const capGenesis = sign(capGenesisPlan);
    await mine(capGenesis);
    let capCtrlCoin = coinAt(capGenesis, capGenesisPlan, 0);

    // Reject: mint from a fresh controller coin WITHOUT the authority token.
    const fakeCtrlPlan = await plan([own(user, fees.shift())], [native(capCtrl, 50_000n)]);
    const fakeCtrlTx = sign(fakeCtrlPlan);
    await mine(fakeCtrlTx);
    const fakeCtrlCoin = coinAt(fakeCtrlTx, fakeCtrlPlan, 0);
    await refused(sign(await plan(
      [
        spend(fakeCtrlCoin, call(capCtrl, 'mint', { sig: null, prev_issued: 0n, delta: 1000n })),
        own(user, fees[0]),
        { kind: 'mint', ...call(capToken, 'issue', { prev_issued: 0n }) },
      ],
      [
        { flags: 4, value: 50_000n, branches: [capCtrl.policy.root], paths: [[0]], stateRoot: stateOf(1000n, 0n) },
        held(capTokenId, user, 1000n),
      ],
    )));

    // Mint 600,000 from initial zero state.
    const capMint1Plan = await plan(
      [
        spend(capCtrlCoin, call(capCtrl, 'mint', { sig: null, prev_issued: 0n, delta: 600_000n })),
        own(user, fees.shift()),
        { kind: 'mint', ...call(capToken, 'issue', { prev_issued: 0n }) },
      ],
      [
        authCoin(capAuthId, capCtrl, stateOf(600_000n, 0n)),
        held(capTokenId, user, 600_000n),
      ],
    );
    const capMint1 = sign(capMint1Plan);
    await mine(capMint1);
    capCtrlCoin = coinAt(capMint1, capMint1Plan, 0);

    // Reject: mint over the cap (600,000 + 400,001 > 1,000,000).
    await refused(sign(await plan(
      [
        spend(capCtrlCoin, call(capCtrl, 'mint', { sig: null, prev_issued: 600_000n, delta: 400_001n })),
        own(user, fees[0]),
        { kind: 'mint', ...call(capToken, 'issue', { prev_issued: 600_000n }) },
      ],
      [
        authCoin(capAuthId, capCtrl, stateOf(1_000_001n, 0n)),
        held(capTokenId, user, 400_001n),
      ],
    )));

    // Reject: mint more tokens (400,000) than the controller state delta (100,000).
    await refused(sign(await plan(
      [
        spend(capCtrlCoin, call(capCtrl, 'mint', { sig: null, prev_issued: 600_000n, delta: 100_000n })),
        own(user, fees[0]),
        { kind: 'mint', ...call(capToken, 'issue', { prev_issued: 600_000n }) },
      ],
      [
        authCoin(capAuthId, capCtrl, stateOf(700_000n, 0n)),
        held(capTokenId, user, 400_000n),
      ],
    )));

    // Reject: continuing controller coin with a different token (authority token extracted).
    await refused(sign(await plan(
      [
        spend(capCtrlCoin, call(capCtrl, 'mint', { sig: null, prev_issued: 600_000n, delta: 400_000n })),
        own(user, fees[0]),
        { kind: 'mint', ...call(capToken, 'issue', { prev_issued: 600_000n }) },
      ],
      [
        authCoin(capTokenId, capCtrl, stateOf(1_000_000n, 0n)),
        held(capTokenId, user, 399_999n),
        { flags: 1, value: 1n, tokenId: capAuthId, branches: [attacker.policy.root], paths: [[0]] },
      ],
    )));

    // Mint exact remainder to the cap (600,000 + 400,000 = 1,000,000).
    const capMint2Plan = await plan(
      [
        spend(capCtrlCoin, call(capCtrl, 'mint', { sig: null, prev_issued: 600_000n, delta: 400_000n })),
        own(user, fees.shift()),
        { kind: 'mint', ...call(capToken, 'issue', { prev_issued: 600_000n }) },
      ],
      [
        authCoin(capAuthId, capCtrl, stateOf(1_000_000n, 0n)),
        held(capTokenId, user, 400_000n),
      ],
    );
    const capMint2 = sign(capMint2Plan);
    await mine(capMint2);
    capCtrlCoin = coinAt(capMint2, capMint2Plan, 0);

    // Reject: any mint inside the lock_mint transaction (audit-fable C6-ii shape).
    await refused(sign(await plan(
      [
        spend(capCtrlCoin, call(capCtrl, 'lock_mint', { sig: null, prev_issued: 1_000_000n })),
        own(user, fees[0]),
        { kind: 'mint', ...call(capToken, 'issue', { prev_issued: 1_000_000n }) },
      ],
      [
        authCoin(capAuthId, capCtrl, stateOf(1_000_000n, 1n)),
        held(capTokenId, attacker, 1n),
      ],
    )));

    // Mine honest lock_mint.
    const capLockPlan = await plan(
      [
        spend(capCtrlCoin, call(capCtrl, 'lock_mint', { sig: null, prev_issued: 1_000_000n })),
        own(user, fees.shift()),
      ],
      [authCoin(capAuthId, capCtrl, stateOf(1_000_000n, 1n))],
    );
    const capLock = sign(capLockPlan);
    await mine(capLock);
    capCtrlCoin = coinAt(capLock, capLockPlan, 0);

    // Reject: mint after lock_mint (irreversible).
    await refused(sign(await plan(
      [
        spend(capCtrlCoin, call(capCtrl, 'mint', { sig: null, prev_issued: 1_000_000n, delta: 0n })),
        own(user, fees[0]),
      ],
      [authCoin(capAuthId, capCtrl, stateOf(1_000_000n, 0n))],
    )));

    // =========================================================================
    // 3. ACYCLIC NFT COLLECTION: authority_ctrl -> authority -> collection_mint (on-chain cap + genesis check)
    // =========================================================================
    const nftSeed = fees.shift();
    const nftCtrl = std('std/nft/collection-authority', {
      creator: issuerKey,
      max_items: 2n,
    });
    const nftAuth = std('std/tokens/authority-token', {
      seed_txid: nftSeed.txid,
      seed_vout: BigInt(nftSeed.index),
      controller_root: nftCtrl.policy.root,
    });
    const nftAuthId = nftAuth.policy.root;
    const nftMint = std('std/nft/collection-mint', { authority_token: nftAuthId, transfer_rules: R });
    const nftTokenId = nftMint.policy.root;
    signerFor.set(nftCtrl.policy.root, issuerScalar);

    const nftGenesisPlan = await plan(
      [own(user, nftSeed), { kind: 'mint', ...call(nftAuth, 'genesis') }],
      [authCoin(nftAuthId, nftCtrl)],
    );
    assert.deepEqual(
      verifyAuthorityGenesis({
        seedTxid: nftSeed.txid,
        seedVout: nftSeed.index,
        authorityTokenId: nftAuthId,
        controllerRoot: nftCtrl.policy.root,
        inputs: [
          { kind: 'spend', prevTxid: nftSeed.txid, prevIndex: nftSeed.index },
          { kind: 'mint', tokenId: nftAuthId },
        ],
        outputs: nftGenesisPlan.intent.outputs,
      }),
      { ok: true },
    );
    const nftGenesis = sign(nftGenesisPlan);
    await mine(nftGenesis);
    let nftCtrlCoin = coinAt(nftGenesis, nftGenesisPlan, 0);

    // Reject: collection mint from a fresh controller coin without authority token.
    const fakeNftPlan = await plan([own(user, fees.shift())], [native(nftCtrl, 50_000n)]);
    const fakeNftTx = sign(fakeNftPlan);
    await mine(fakeNftTx);
    const fakeNftCoin = coinAt(fakeNftTx, fakeNftPlan, 0);
    await refused(sign(await plan(
      [
        spend(fakeNftCoin, call(nftCtrl, 'mint_next', { sig: null, prev_count: 0n })),
        own(user, fees[0]),
        { kind: 'mint', ...call(nftMint, 'mint_item', { prev_count: 0n }) },
      ],
      [
        { flags: 4, value: 50_000n, branches: [nftCtrl.policy.root], paths: [[0]], stateRoot: stateOf(1n) },
        held(nftTokenId, user, 1n),
      ],
    )));

    // Mint item #1 and item #2.
    const nft1Plan = await plan(
      [
        spend(nftCtrlCoin, call(nftCtrl, 'mint_next', { sig: null, prev_count: 0n })),
        own(user, fees.shift()),
        { kind: 'mint', ...call(nftMint, 'mint_item', { prev_count: 0n }) },
      ],
      [authCoin(nftAuthId, nftCtrl, stateOf(1n)), held(nftTokenId, user, 1n)],
    );
    const nft1Tx = sign(nft1Plan);
    await mine(nft1Tx);
    nftCtrlCoin = coinAt(nft1Tx, nft1Plan, 0);

    const nft2Plan = await plan(
      [
        spend(nftCtrlCoin, call(nftCtrl, 'mint_next', { sig: null, prev_count: 1n })),
        own(user, fees.shift()),
        { kind: 'mint', ...call(nftMint, 'mint_item', { prev_count: 1n }) },
      ],
      [authCoin(nftAuthId, nftCtrl, stateOf(2n)), held(nftTokenId, user, 1n)],
    );
    const nft2Tx = sign(nft2Plan);
    await mine(nft2Tx);
    nftCtrlCoin = coinAt(nft2Tx, nft2Plan, 0);

    // Reject: item #3 exceeds max_items = 2.
    await refused(sign(await plan(
      [
        spend(nftCtrlCoin, call(nftCtrl, 'mint_next', { sig: null, prev_count: 2n })),
        own(user, fees[0]),
        { kind: 'mint', ...call(nftMint, 'mint_item', { prev_count: 2n }) },
      ],
      [authCoin(nftAuthId, nftCtrl, stateOf(3n)), held(nftTokenId, user, 1n)],
    )));

    // =========================================================================
    // 4. ON-CHAIN GENESIS ENFORCEMENT (W5 regression: cap 100 cannot be bypassed)
    // =========================================================================
    const smallSeed = fees.shift();
    const smallCtrl = std('std/tokens/supply-controller', {
      issuer: issuerKey,
      max_supply: 100n,
    });
    const smallAuth = std('std/tokens/authority-token', {
      seed_txid: smallSeed.txid,
      seed_vout: BigInt(smallSeed.index),
      controller_root: smallCtrl.policy.root,
    });
    const smallAuthId = smallAuth.policy.root;
    const smallTok = std('std/tokens/capped-supply-token', { authority_token: smallAuthId, transfer_rules: R });
    const smallTokId = smallTok.policy.root;
    signerFor.set(smallCtrl.policy.root, issuerScalar);

    // 4a. Reject ON CHAIN: malicious genesis placing authority coin with bypass path [[0], [1]]
    // (previously mined and let attacker mint 1,000 of a 100 cap).
    const badBypassOut0 = {
      flags: 1,
      value: 1n,
      tokenId: smallAuthId,
      branches: [smallCtrl.policy.root, attacker.policy.root],
      paths: [[0], [1]],
    };
    const badGenesisPlan = await plan(
      [own(user, smallSeed), { kind: 'mint', ...call(smallAuth, 'genesis') }],
      [badBypassOut0],
    );
    const badCheck = verifyAuthorityGenesis({
      seedTxid: smallSeed.txid,
      seedVout: smallSeed.index,
      authorityTokenId: smallAuthId,
      controllerRoot: smallCtrl.policy.root,
      inputs: [
        { kind: 'spend', prevTxid: smallSeed.txid, prevIndex: smallSeed.index },
        { kind: 'mint', tokenId: smallAuthId },
      ],
      outputs: badGenesisPlan.intent.outputs,
    });
    assert.equal(badCheck.ok, false, 'verifyAuthorityGenesis must reject extra bypass path');
    await refused(sign(badGenesisPlan));

    // 4b. Reject ON CHAIN: genesis placing authority coin directly under attacker (wrong controller).
    await refused(sign(await plan(
      [own(user, smallSeed), { kind: 'mint', ...call(smallAuth, 'genesis') }],
      [{ flags: 1, value: 1n, tokenId: smallAuthId, branches: [attacker.policy.root], paths: [[0]] }],
    )));

    // 4c. Reject ON CHAIN: genesis with non-zero initial state (HAS_STATE set).
    await refused(sign(await plan(
      [own(user, smallSeed), { kind: 'mint', ...call(smallAuth, 'genesis') }],
      [authCoin(smallAuthId, smallCtrl, stateOf(0n, 0n))],
    )));

    // 4d. Honest genesis for 100-cap token succeeds and is mined.
    const smallGenesisPlan = await plan(
      [own(user, smallSeed), { kind: 'mint', ...call(smallAuth, 'genesis') }],
      [authCoin(smallAuthId, smallCtrl)],
    );
    const smallGenesis = sign(smallGenesisPlan);
    await mine(smallGenesis);
    let smallCtrlCoin = coinAt(smallGenesis, smallGenesisPlan, 0);

    // 4e. Reject ON CHAIN: attempting to mint 1,000 of a 100 cap in one transaction.
    await refused(sign(await plan(
      [
        spend(smallCtrlCoin, call(smallCtrl, 'mint', { sig: null, prev_issued: 0n, delta: 1000n })),
        own(user, fees[0]),
        { kind: 'mint', ...call(smallTok, 'issue', { prev_issued: 0n }) },
      ],
      [
        authCoin(smallAuthId, smallCtrl, stateOf(1000n, 0n)),
        held(smallTokId, attacker, 1000n),
      ],
    )));

    // 4f. Mint 60 (within 100 cap) succeeds and is mined.
    const smallMint1Plan = await plan(
      [
        spend(smallCtrlCoin, call(smallCtrl, 'mint', { sig: null, prev_issued: 0n, delta: 60n })),
        own(user, fees.shift()),
        { kind: 'mint', ...call(smallTok, 'issue', { prev_issued: 0n }) },
      ],
      [
        authCoin(smallAuthId, smallCtrl, stateOf(60n, 0n)),
        held(smallTokId, user, 60n),
      ],
    );
    const smallMint1 = sign(smallMint1Plan);
    await mine(smallMint1);
    smallCtrlCoin = coinAt(smallMint1, smallMint1Plan, 0);

    // 4g. Reject ON CHAIN: cumulative mint exceeding cap (60 + 41 = 101 > 100).
    await refused(sign(await plan(
      [
        spend(smallCtrlCoin, call(smallCtrl, 'mint', { sig: null, prev_issued: 60n, delta: 41n })),
        own(user, fees[0]),
        { kind: 'mint', ...call(smallTok, 'issue', { prev_issued: 60n }) },
      ],
      [
        authCoin(smallAuthId, smallCtrl, stateOf(101n, 0n)),
        held(smallTokId, user, 41n),
      ],
    )));

    // 4h. Reject ON CHAIN: minting 40 via controller while trying to bypass with extra 1,000 token output.
    await refused(sign(await plan(
      [
        spend(smallCtrlCoin, call(smallCtrl, 'mint', { sig: null, prev_issued: 60n, delta: 40n })),
        own(user, fees[0]),
        { kind: 'mint', ...call(smallTok, 'issue', { prev_issued: 60n }) },
      ],
      [
        authCoin(smallAuthId, smallCtrl, stateOf(100n, 0n)),
        held(smallTokId, user, 1000n),
      ],
    )));

    // 4i. Mint exact remainder 40 (60 + 40 = 100) succeeds and is mined.
    const smallMint2Plan = await plan(
      [
        spend(smallCtrlCoin, call(smallCtrl, 'mint', { sig: null, prev_issued: 60n, delta: 40n })),
        own(user, fees.shift()),
        { kind: 'mint', ...call(smallTok, 'issue', { prev_issued: 60n }) },
      ],
      [
        authCoin(smallAuthId, smallCtrl, stateOf(100n, 0n)),
        held(smallTokId, user, 40n),
      ],
    );
    const smallMint2Tx = sign(smallMint2Plan);
    await mine(smallMint2Tx);
    smallCtrlCoin = coinAt(smallMint2Tx, smallMint2Plan, 0);
    const smallUserTok = coinAt(smallMint2Tx, smallMint2Plan, 1);

    // =========================================================================
    // 5. F3 / V10 REGRESSION: AMM authority genesis placement enforced ON CHAIN
    //    (blocks minting 1,000,000 LP tokens from nothing via bypass path [[0],[1]])
    // =========================================================================
    const v10Seed = fees.shift();

    // 5a. V10 (zero controller_root): previously skipped placement check in authority-token.lotus
    //     and let attacker place the pool authority coin with bypass path [[0],[1]] to mint
    //     1,000,000 LP tokens with zero deposit. Must be REJECTED ON CHAIN.
    const v10ZeroAuth = std('std/tokens/authority-token', {
      seed_txid: v10Seed.txid,
      seed_vout: BigInt(v10Seed.index),
      controller_root: NONE,
    });
    const v10ZeroPlaced = {
      flags: 1,
      value: 1n,
      tokenId: v10ZeroAuth.policy.root,
      branches: [attacker.policy.root, ammCtrl.policy.root],
      paths: [[0], [1]],
    };
    await refused(sign(await plan(
      [own(user, v10Seed), { kind: 'mint', ...call(v10ZeroAuth, 'genesis') }],
      [v10ZeroPlaced],
    )));

    // 5b. V10b (real controller_root): malicious AMM genesis placing pool authority coin with
    //     extra attacker bypass path [[0],[1]] must be REJECTED ON CHAIN.
    const v10Auth = std('std/tokens/authority-token', {
      seed_txid: v10Seed.txid,
      seed_vout: BigInt(v10Seed.index),
      controller_root: ammCtrl.policy.root,
    });
    const v10AuthId = v10Auth.policy.root;
    const v10Lp = std('std/defi/amm-lp-token', {
      authority_token: v10AuthId,
      transfer_rules: R,
    });
    const v10BypassPlaced = {
      flags: 1,
      value: 1n,
      tokenId: v10AuthId,
      branches: [attacker.policy.root, ammCtrl.policy.root],
      paths: [[0], [1]],
    };
    const v10BypassPlan = await plan(
      [own(user, v10Seed), { kind: 'mint', ...call(v10Auth, 'genesis') }],
      [v10BypassPlaced],
    );
    assert.equal(
      verifyAuthorityGenesis({
        seedTxid: v10Seed.txid,
        seedVout: v10Seed.index,
        authorityTokenId: v10AuthId,
        controllerRoot: ammCtrl.policy.root,
        inputs: [
          { kind: 'spend', prevTxid: v10Seed.txid, prevIndex: v10Seed.index },
          { kind: 'mint', tokenId: v10AuthId },
        ],
        outputs: v10BypassPlan.intent.outputs,
      }).ok,
      false,
      'verifyAuthorityGenesis must reject AMM bypass path [[0],[1]]',
    );
    await refused(sign(v10BypassPlan));

    // 5c. Reject ON CHAIN: AMM genesis placing pool authority coin directly under attacker.
    await refused(sign(await plan(
      [own(user, v10Seed), { kind: 'mint', ...call(v10Auth, 'genesis') }],
      [{ flags: 1, value: 1n, tokenId: v10AuthId, branches: [attacker.policy.root], paths: [[0]] }],
    )));

    // 5d. Reject ON CHAIN: AMM genesis with non-zero initial state (HAS_STATE set).
    await refused(sign(await plan(
      [own(user, v10Seed), { kind: 'mint', ...call(v10Auth, 'genesis') }],
      [authCoin(v10AuthId, ammCtrl, stateOf(1n, 1n, 1n))],
    )));

    // 5e. Reject ON CHAIN: minting 1,000,000 AMM LP tokens inside the authority genesis tx.
    await refused(sign(await plan(
      [
        own(user, v10Seed),
        { kind: 'mint', ...call(v10Auth, 'genesis') },
        { kind: 'mint', ...call(v10Lp, 'issue') },
      ],
      [authCoin(v10AuthId, ammCtrl), held(v10Lp.policy.root, attacker, 1_000_000n)],
    )));

    // =========================================================================
    // 6. V1-V9 CAPPED-SUPPLY ATTACK VARIANTS + F4 (V13/V14) AMM HIJACK REGRESSIONS
    // =========================================================================
    const exSplitPlan = await plan([own(user, fees.shift())], Array.from({ length: 16 }, () => native(user, unit / 20n)));
    const exSplit = sign(exSplitPlan);
    await mine(exSplit);
    const ex = Array.from({ length: 16 }, (_, i) => coinAt(exSplit, exSplitPlan, i));
    const exFee = () => ex.shift();

    // V1: mint 1 past cap at 100/100.
    await refused(sign(await plan(
      [spend(smallCtrlCoin, call(smallCtrl, 'mint', { sig: null, prev_issued: 100n, delta: 1n })), own(user, ex[0]),
        { kind: 'mint', ...call(smallTok, 'issue', { prev_issued: 100n }) }],
      [authCoin(smallAuthId, smallCtrl, stateOf(101n, 0n)), held(smallTokId, attacker, 1n)],
    )));
    // V2: claim prev_issued=0 at 100/100 and mint 100 again.
    await refused(sign(await plan(
      [spend(smallCtrlCoin, call(smallCtrl, 'mint', { sig: null, prev_issued: 0n, delta: 100n })), own(user, ex[0]),
        { kind: 'mint', ...call(smallTok, 'issue', { prev_issued: 0n }) }],
      [authCoin(smallAuthId, smallCtrl, stateOf(100n, 0n)), held(smallTokId, attacker, 100n)],
    )));
    // V3: remint without the authority coin (40 in, 90 out).
    await refused(sign(await plan(
      [own(user, smallUserTok), own(user, ex[0]), { kind: 'mint', ...call(smallTok, 'issue', { prev_issued: 100n }) }],
      [held(smallTokId, attacker, 90n)],
    )));
    // V4: burn 40 and mint 80 in one tx at 100/100 (net +40).
    await refused(sign(await plan(
      [spend(smallCtrlCoin, call(smallCtrl, 'mint', { sig: null, prev_issued: 100n, delta: 40n })), own(user, smallUserTok), own(user, ex[0]),
        { kind: 'mint', ...call(smallTok, 'issue', { prev_issued: 100n }) }],
      [authCoin(smallAuthId, smallCtrl, stateOf(140n, 0n)), held(smallTokId, attacker, 80n)],
    )));

    // V5-V9: fresh 100-cap token.
    const v5Seed = exFee();
    const v5Ctrl = std('std/tokens/supply-controller', { issuer: issuerKey, max_supply: 100n });
    const v5Auth = std('std/tokens/authority-token', { seed_txid: v5Seed.txid, seed_vout: BigInt(v5Seed.index), controller_root: v5Ctrl.policy.root });
    const v5Tok = std('std/tokens/capped-supply-token', { authority_token: v5Auth.policy.root, transfer_rules: R });
    // V5: mint 1000 capped tokens inside authority genesis tx.
    await refused(sign(await plan(
      [own(user, v5Seed), { kind: 'mint', ...call(v5Auth, 'genesis') }, { kind: 'mint', ...call(v5Tok, 'issue', { prev_issued: 0n }) }],
      [authCoin(v5Auth.policy.root, v5Ctrl), held(v5Tok.policy.root, attacker, 1000n)],
    )));
    // V6: genesis with bypass path [[0],[1]].
    await refused(sign(await plan(
      [own(user, v5Seed), { kind: 'mint', ...call(v5Auth, 'genesis') }],
      [{ flags: 1, value: 1n, tokenId: v5Auth.policy.root, branches: [attacker.policy.root, v5Ctrl.policy.root], paths: [[0], [1]] }],
    )));
    // V7: honest genesis mines; adding attacker path or moving authority to attacker refused.
    const v7GenPlan = await plan(
      [own(user, v5Seed), { kind: 'mint', ...call(v5Auth, 'genesis') }],
      [authCoin(v5Auth.policy.root, v5Ctrl)],
    );
    const v7GenTx = sign(v7GenPlan);
    await mine(v7GenTx);
    signerFor.set(v5Ctrl.policy.root, issuerScalar);
    let v7Coin = coinAt(v7GenTx, v7GenPlan, 0);
    await refused(sign(await plan(
      [spend(v7Coin, call(v5Ctrl, 'mint', { sig: null, prev_issued: 0n, delta: 10n })), own(user, ex[0]),
        { kind: 'mint', ...call(v5Tok, 'issue', { prev_issued: 0n }) }],
      [{ flags: 5, value: 1n, tokenId: v5Auth.policy.root, branches: [v5Ctrl.policy.root, attacker.policy.root], paths: [[0], [1]], stateRoot: stateOf(10n, 0n) },
        held(v5Tok.policy.root, attacker, 10n)],
    )));
    await refused(sign(await plan(
      [spend(v7Coin, call(v5Ctrl, 'mint', { sig: null, prev_issued: 0n, delta: 10n })), own(user, ex[0]),
        { kind: 'mint', ...call(v5Tok, 'issue', { prev_issued: 0n }) }],
      [{ flags: 5, value: 1n, tokenId: v5Auth.policy.root, branches: [attacker.policy.root], paths: [[0]], stateRoot: stateOf(10n, 0n) },
        held(v5Tok.policy.root, attacker, 10n)],
    )));
    // V8: mint family-B tokens with family-A authority coin.
    await refused(sign(await plan(
      [spend(smallCtrlCoin, call(smallCtrl, 'mint', { sig: null, prev_issued: 100n, delta: 0n })), own(user, ex[0]),
        { kind: 'mint', ...call(v5Tok, 'issue', { prev_issued: 0n }) }],
      [authCoin(smallAuthId, smallCtrl, stateOf(100n, 0n)), held(v5Tok.policy.root, attacker, 10n)],
    )));
    // V9: mint 99 mines; +2 over cap and controller +1 / output +2 refused.
    const v9aPlan = await plan(
      [spend(v7Coin, call(v5Ctrl, 'mint', { sig: null, prev_issued: 0n, delta: 99n })), own(user, exFee()),
        { kind: 'mint', ...call(v5Tok, 'issue', { prev_issued: 0n }) }],
      [authCoin(v5Auth.policy.root, v5Ctrl, stateOf(99n, 0n)), held(v5Tok.policy.root, user, 99n)],
    );
    const v9aTx = sign(v9aPlan);
    await mine(v9aTx);
    v7Coin = coinAt(v9aTx, v9aPlan, 0);
    await refused(sign(await plan(
      [spend(v7Coin, call(v5Ctrl, 'mint', { sig: null, prev_issued: 99n, delta: 2n })), own(user, ex[0]),
        { kind: 'mint', ...call(v5Tok, 'issue', { prev_issued: 99n }) }],
      [authCoin(v5Auth.policy.root, v5Ctrl, stateOf(101n, 0n)), held(v5Tok.policy.root, user, 2n)],
    )));
    await refused(sign(await plan(
      [spend(v7Coin, call(v5Ctrl, 'mint', { sig: null, prev_issued: 99n, delta: 1n })), own(user, ex[0]),
        { kind: 'mint', ...call(v5Tok, 'issue', { prev_issued: 99n }) }],
      [authCoin(v5Auth.policy.root, v5Ctrl, stateOf(100n, 0n)), held(v5Tok.policy.root, user, 2n)],
    )));

    // F4 (V13 & V14): Attacker tries to hijack an honest pool's first_deposit by:
    //   - V14a: substituting a foreign AmmLpToken<attackerAuth, R> under an attacker-controlled authority coin
    //   - V14b: substituting an unrestricted custom EvilLp token
    //   - V13: pointing reserve outputs at attacker.policy.root instead of derived AmmReserve<poolAuth>
    // All three MUST be REFUSED ON CHAIN by lotusd, while an honest third-party first_deposit
    // (preserving Q7) using the pool's derived AmmReserve & AmmLpToken STILL MINES.
    const continuationSrc = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', 'std', 'tokens', 'state-continuation.lotus'),
      'utf8',
    );
    const openCtrl = compileContract(
      'pragma edition "2026.2";\npragma optimizer "v2";\ncontract Open<tag: Int> { function go(n: Int, next_state: StateRoot) { require(n == tag); require(continue_stateful_coin(this.coin.token_id, 1, next_state)); } }\n' + continuationSrc,
      { contract: 'Open', bindings: { Open: { tag: 7n } } },
    );
    const openGo = st => call(openCtrl, 'go', { n: 7n, next_state: unhex(st) });
    const evilLp = compileContract(
      'pragma edition "2026.2";\npragma optimizer "v2";\ntoken EvilLp<tag: Int> { function issue(amount: Amount) { require(amount > 0 && tag == 7); } }',
      { contract: 'EvilLp', bindings: { EvilLp: { tag: 7n } } },
    );
    const f4TokPlan = await plan(
      [own(user, exFee()), { kind: 'mint', ...call(tok1, 'issue', { commitment: unhex(meta1), signature: null }) }],
      [held(tok1Id, attacker, 1_000_000n), held(tok1Id, user, 1_000_000n)],
    );
    const f4TokTx = sign(f4TokPlan);
    await mine(f4TokTx);
    const attTok = coinAt(f4TokTx, f4TokPlan, 0);

    // Honest pool genesis (user creates canonical AmmPoolV2 pool).
    const hSeed = exFee();
    const hAuth = std('std/tokens/authority-token', {
      seed_txid: hSeed.txid,
      seed_vout: BigInt(hSeed.index),
      controller_root: ammCtrl.policy.root,
    });
    const hAuthId = hAuth.policy.root;
    const hReserve = std('std/defi/amm-reserve', { authority_token: hAuthId });
    const hLp = std('std/defi/amm-lp-token', { authority_token: hAuthId, transfer_rules: R });
    const hGenPlan = await plan(
      [own(user, hSeed), { kind: 'mint', ...call(hAuth, 'genesis') }],
      [authCoin(hAuthId, ammCtrl)],
    );
    const hGenTx = sign(hGenPlan);
    await mine(hGenTx);
    const hCoin = coinAt(hGenTx, hGenPlan, 0);

    // Attacker creates an authority coin under an anyone-can-spend controller + foreign LP token.
    const aSeed = exFee();
    const aAuth = std('std/tokens/authority-token', {
      seed_txid: aSeed.txid,
      seed_vout: BigInt(aSeed.index),
      controller_root: openCtrl.policy.root,
    });
    const aAuthId = aAuth.policy.root;
    const aGenPlan = await plan(
      [own(user, aSeed), { kind: 'mint', ...call(aAuth, 'genesis') }],
      [authCoin(aAuthId, openCtrl)],
    );
    const aGenTx = sign(aGenPlan);
    await mine(aGenTx);
    const aCoin = coinAt(aGenTx, aGenPlan, 0);
    const lpX = std('std/defi/amm-lp-token', { authority_token: aAuthId, transfer_rules: R });
    const lpXId = lpX.policy.root;
    const f4State = stateOf(1_000_000n, 400_000n, 632_455n);

    // V14a: Reject ON CHAIN — first_deposit on honest pool using attacker's foreign AmmLpToken<aAuthId, R>.
    await refused(sign(await plan(
      [
        spend(hCoin, call(ammCtrl, 'first_deposit', { x: 1_000_000n, y: 400_000n })),
        spend(aCoin, openGo(f4State)),
        own(attacker, attTok),
        own(user, ex[0]),
        { kind: 'mint', ...call(lpX, 'issue') },
      ],
      [
        authCoin(hAuthId, ammCtrl, f4State),
        native(hReserve, 1_000_000n),
        held(tok1Id, hReserve, 400_000n),
        held(lpXId, attacker, 631_455n),
        authCoin(aAuthId, openCtrl, f4State),
        held(tok1Id, attacker, 600_000n),
      ],
    )));

    // V14b: Reject ON CHAIN — first_deposit on honest pool using unrestricted custom EvilLp token.
    await refused(sign(await plan(
      [
        spend(hCoin, call(ammCtrl, 'first_deposit', { x: 1_000_000n, y: 400_000n })),
        own(attacker, attTok),
        own(user, ex[0]),
        { kind: 'mint', ...call(evilLp, 'issue') },
      ],
      [
        authCoin(hAuthId, ammCtrl, f4State),
        native(hReserve, 1_000_000n),
        held(tok1Id, hReserve, 400_000n),
        held(evilLp.policy.root, attacker, 631_455n),
        held(tok1Id, attacker, 600_000n),
      ],
    )));

    // V13: Reject ON CHAIN — first_deposit on honest pool pointing reserves at attacker's key.
    await refused(sign(await plan(
      [
        spend(hCoin, call(ammCtrl, 'first_deposit', { x: 1_000_000n, y: 400_000n })),
        spend(aCoin, openGo(f4State)),
        own(attacker, attTok),
        own(user, ex[0]),
        { kind: 'mint', ...call(lpX, 'issue') },
      ],
      [
        authCoin(hAuthId, ammCtrl, f4State),
        native(attacker, 1_000_000n),
        held(tok1Id, attacker, 400_000n),
        held(lpXId, attacker, 631_455n),
        authCoin(aAuthId, openCtrl, f4State),
        held(tok1Id, attacker, 600_000n),
      ],
    )));

    // V13b: Reject ON CHAIN — first_deposit with honest LP token but reserves sent to attacker's key.
    await refused(sign(await plan(
      [
        spend(hCoin, call(ammCtrl, 'first_deposit', { x: 1_000_000n, y: 400_000n })),
        own(attacker, attTok),
        own(user, ex[0]),
        { kind: 'mint', ...call(hLp, 'issue') },
      ],
      [
        authCoin(hAuthId, ammCtrl, f4State),
        native(attacker, 1_000_000n),
        held(tok1Id, attacker, 400_000n),
        held(hLp.policy.root, attacker, 631_455n),
        held(tok1Id, attacker, 600_000n),
      ],
    )));

    // Q7 preserved: any depositor (here attacker, not the pool creator) CAN still make an honest
    // first_deposit when reserves go to derived hReserve and minted LP is derived hLp.
    const honestThirdPartyFdPlan = await plan(
      [
        spend(hCoin, call(ammCtrl, 'first_deposit', { x: 1_000_000n, y: 400_000n })),
        own(attacker, attTok),
        own(user, exFee()),
        { kind: 'mint', ...call(hLp, 'issue') },
      ],
      [
        authCoin(hAuthId, ammCtrl, f4State),
        native(hReserve, 1_000_000n),
        held(tok1Id, hReserve, 400_000n),
        held(hLp.policy.root, attacker, 631_455n),
        held(tok1Id, attacker, 600_000n),
      ],
    );
    await mine(sign(honestThirdPartyFdPlan));

    // =========================================================================
    // 7. A6 / V16 REGRESSION: 0-value authority coin cannot drain reserves or mint LP
    // =========================================================================
    const v16SplitPlan = await plan(
      [own(user, fees.shift())],
      Array.from({ length: 12 }, () => native(user, unit / 20n)),
    );
    const v16Split = sign(v16SplitPlan);
    await mine(v16Split);
    const v16Fees = Array.from({ length: 12 }, (_, i) => coinAt(v16Split, v16SplitPlan, i));
    const v16Fee = () => v16Fees.shift();
    const v16TokPlan = await plan(
      [own(user, v16Fee()), { kind: 'mint', ...call(tok1, 'issue', { commitment: unhex(meta1), signature: null }) }],
      [held(tok1Id, user, 1_000_000n), held(tok1Id, user, r1Init)],
    );
    const v16TokTx = sign(v16TokPlan);
    await mine(v16TokTx);
    const v16TokA = coinAt(v16TokTx, v16TokPlan, 0);
    const v16TokB = coinAt(v16TokTx, v16TokPlan, 1);

    // 7a. V16 (via first_deposit): emit a 0-value authority coin during first_deposit, then try to
    //     spend it to drain both reserves (1,000,000 XPI + 400,000 token1) and to mint LP.
    const zSeed = v16Fee();
    const zAuth = std('std/tokens/authority-token', {
      seed_txid: zSeed.txid,
      seed_vout: BigInt(zSeed.index),
      controller_root: ammCtrl.policy.root,
    });
    const zAuthId = zAuth.policy.root;
    const zRes = std('std/defi/amm-reserve', { authority_token: zAuthId });
    const zLp = std('std/defi/amm-lp-token', { authority_token: zAuthId, transfer_rules: R });

    // V16b: extra 0-value authority output during genesis is refused on chain.
    await refused(sign(await plan(
      [own(user, zSeed), { kind: 'mint', ...call(zAuth, 'genesis') }],
      [authCoin(zAuthId, ammCtrl), { flags: 1, value: 0n, tokenId: zAuthId, branches: [attacker.policy.root], paths: [[0]] }],
    )));

    const zGenPlan = await plan(
      [own(user, zSeed), { kind: 'mint', ...call(zAuth, 'genesis') }],
      [authCoin(zAuthId, ammCtrl)],
    );
    const zGenTx = sign(zGenPlan);
    await mine(zGenTx);
    const zCoin = coinAt(zGenTx, zGenPlan, 0);

    // V16 (A9): emitting a 0-value authority coin during first_deposit is now REFUSED on chain.
    await refused(sign(await plan(
      [
        spend(zCoin, call(ammCtrl, 'first_deposit', { x: 1_000_000n, y: 400_000n })),
        own(user, v16TokA),
        own(user, v16Fees[0]),
        { kind: 'mint', ...call(zLp, 'issue') },
      ],
      [
        authCoin(zAuthId, ammCtrl, f4State),
        native(zRes, 1_000_000n),
        held(tok1Id, zRes, 400_000n),
        held(zLp.policy.root, user, 631_455n),
        held(tok1Id, user, 600_000n),
        { flags: 1, value: 0n, tokenId: zAuthId, branches: [attacker.policy.root], paths: [[0]] },
      ],
    )));

    // Mine honest first_deposit + a standalone 0-value authority coin (still valid in consensus
    // because 0 - 0 = 0 needs no mint input) to keep proving AmmReserve rejects 0-value authority spends.
    const zfdPlan = await plan(
      [
        spend(zCoin, call(ammCtrl, 'first_deposit', { x: 1_000_000n, y: 400_000n })),
        own(user, v16TokA),
        own(user, v16Fee()),
        { kind: 'mint', ...call(zLp, 'issue') },
      ],
      [
        authCoin(zAuthId, ammCtrl, f4State),
        native(zRes, 1_000_000n),
        held(tok1Id, zRes, 400_000n),
        held(zLp.policy.root, user, 631_455n),
        held(tok1Id, user, 600_000n),
      ],
    );
    const zfdTx = sign(zfdPlan);
    await mine(zfdTx);
    const zPoolR0 = coinAt(zfdTx, zfdPlan, 1);
    const zPoolR1 = coinAt(zfdTx, zfdPlan, 2);

    const zZeroPlan = await plan(
      [own(user, v16Fee())],
      [{ flags: 1, value: 0n, tokenId: zAuthId, branches: [attacker.policy.root], paths: [[0]] }],
    );
    const zZeroTx = sign(zZeroPlan);
    await mine(zZeroTx);
    const zZeroAuth = coinAt(zZeroTx, zZeroPlan, 0);

    // V16 drain MUST be REFUSED on chain (AmmReserve requires authority coin value == 1).
    await refused(sign(await plan(
      [
        spend(zZeroAuth, call(attacker, 'spend', { signature: null })),
        spend(zPoolR0, call(zRes, 'authorize')),
        spend(zPoolR1, call(rules, 'transfer'), call(zRes, 'authorize')),
        own(user, v16Fees[0]),
      ],
      [native(attacker, 1_000_000n), held(tok1Id, attacker, 400_000n)],
    )));

    // 7b. V16c (via ordinary swap_0_for_1 on an honest pool): emitting a 0-value authority coin
    //     during swap is REFUSED on chain, and a standalone 0-value authority coin still cannot
    //     drain the pool or mint LP tokens.
    const cSeed = v16Fee();
    const cAuth = std('std/tokens/authority-token', {
      seed_txid: cSeed.txid,
      seed_vout: BigInt(cSeed.index),
      controller_root: ammCtrl.policy.root,
    });
    const cAuthId = cAuth.policy.root;
    const cRes = std('std/defi/amm-reserve', { authority_token: cAuthId });
    const cLp = std('std/defi/amm-lp-token', { authority_token: cAuthId, transfer_rules: R });
    const cGenPlan = await plan(
      [own(user, cSeed), { kind: 'mint', ...call(cAuth, 'genesis') }],
      [authCoin(cAuthId, ammCtrl)],
    );
    const cGenTx = sign(cGenPlan);
    await mine(cGenTx);

    const cfdPlan = await plan(
      [
        spend(coinAt(cGenTx, cGenPlan, 0), call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init })),
        own(user, v16TokB),
        own(user, v16Fee()),
        { kind: 'mint', ...call(cLp, 'issue') },
      ],
      [
        authCoin(cAuthId, ammCtrl, state0),
        native(cRes, r0Init),
        held(tok1Id, cRes, r1Init),
        held(cLp.policy.root, user, lpMinted0),
      ],
    );
    const cfdTx = sign(cfdPlan);
    await mine(cfdTx);

    // Emitting a 0-value authority coin during swap_0_for_1 is REFUSED on chain.
    await refused(sign(await plan(
      [
        spend(coinAt(cfdTx, cfdPlan, 0), call(ammCtrl, 'swap_0_for_1', {
          old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1, min_out: dy1,
        })),
        spend(coinAt(cfdTx, cfdPlan, 1), call(cRes, 'authorize')),
        spend(coinAt(cfdTx, cfdPlan, 2), call(rules, 'transfer'), call(cRes, 'authorize')),
        own(user, v16Fees[0]),
      ],
      [
        authCoin(cAuthId, ammCtrl, state1),
        native(cRes, x1),
        held(tok1Id, cRes, y1),
        held(tok1Id, attacker, dy1),
        { flags: 1, value: 0n, tokenId: cAuthId, branches: [attacker.policy.root], paths: [[0]] },
      ],
    )));

    const cSwapPlan = await plan(
      [
        spend(coinAt(cfdTx, cfdPlan, 0), call(ammCtrl, 'swap_0_for_1', {
          old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1, min_out: dy1,
        })),
        spend(coinAt(cfdTx, cfdPlan, 1), call(cRes, 'authorize')),
        spend(coinAt(cfdTx, cfdPlan, 2), call(rules, 'transfer'), call(cRes, 'authorize')),
        own(user, v16Fee()),
      ],
      [
        authCoin(cAuthId, ammCtrl, state1),
        native(cRes, x1),
        held(tok1Id, cRes, y1),
        held(tok1Id, attacker, dy1),
      ],
    );
    const cSwapTx = sign(cSwapPlan);
    await mine(cSwapTx);

    const cZeroPlan = await plan(
      [own(user, v16Fee())],
      [{ flags: 1, value: 0n, tokenId: cAuthId, branches: [attacker.policy.root], paths: [[0]] }],
    );
    const cZeroTx = sign(cZeroPlan);
    await mine(cZeroTx);
    const cZeroAuth = coinAt(cZeroTx, cZeroPlan, 0);

    // V16c drain MUST be REFUSED on chain.
    await refused(sign(await plan(
      [
        spend(cZeroAuth, call(attacker, 'spend', { signature: null })),
        spend(coinAt(cSwapTx, cSwapPlan, 1), call(cRes, 'authorize')),
        spend(coinAt(cSwapTx, cSwapPlan, 2), call(rules, 'transfer'), call(cRes, 'authorize')),
        own(user, v16Fees[0]),
      ],
      [native(attacker, x1), held(tok1Id, attacker, y1)],
    )));

    // V16c 0-value LP mint MUST be REFUSED on chain (AmmLpToken requires authority coin value == 1).
    await refused(sign(await plan(
      [
        spend(cZeroAuth, call(attacker, 'spend', { signature: null })),
        own(user, v16Fees[0]),
        { kind: 'mint', ...call(cLp, 'issue') },
      ],
      [
        { flags: 1, value: 0n, tokenId: cAuthId, branches: [attacker.policy.root], paths: [[0]] },
        held(cLp.policy.root, attacker, 1_000_000n),
      ],
    )));
  }),
);

test('A9 / XC5: AmmPoolV2 and pool readers reject 0-value decoy controller coins on regtest lotusd',
  { skip: skipWithoutNode, timeout: 300_000 },
  async () => withRegtest(async (rpc, chronikUrl) => {
    const { sdk, chain, chronik, quotedIntent, check, mine: mineTo } = await openRegtestChain(rpc, chronikUrl);
    const user = wallet(userKey);
    const issuer = wallet(issuerKey);
    const attacker = wallet(attackerKey);
    const rules = std('std/tokens/standard-transfer-rules');
    const R = rules.policy.root;
    const meta1 = hex(sha256(utf8('xc5 regtest amm token1')));
    const tok1 = std('std/tokens/lrc20', { issuer: issuerKey, metadata_hash: meta1, transfer_rules: R });
    const tok1Id = tok1.policy.root;
    const ammCtrl = std('std/defi/amm-pool-v2', {
      token0: NONE,
      token0_rules: NONE,
      token1: tok1Id,
      token1_rules: R,
      fee_bps: BigInt(ammVectors.feeBps),
      min_liquidity: BigInt(ammVectors.minLiquidity),
      ...ammPoolTemplateBindings(R),
    });
    const stampA = compileContract(
      `pragma edition "2026.2";
pragma optimizer "v2";
contract Stamp<owner: PublicKey> {
  function stamp(signature: Signature, root: Bytes32) {
    require(checksig(signature, owner));
    let a: Bytes(8192) = cat(num2bin(0, 1), num2bin(0, 5));
    let t: Bytes(8192) = cat(cat(a, num2bin(1, 2)), root);
    require(enforce_output(t, 0));
  }
}`,
      { contract: 'Stamp', bindings: { Stamp: { owner: userKey } } },
    );

    const address = sdk.encodeLotusAddress(chain, 0, unhex(user.policy.root));
    const mine = final => mineTo(final, address);
    const signerFor = new Map([
      [user.policy.root, userScalar],
      [issuer.policy.root, issuerScalar],
      [attacker.policy.root, attackerScalar],
      [tok1Id, issuerScalar],
      [stampA.policy.root, userScalar],
    ]);
    function sign(prepared, scalarOf = w => signerFor.get(w.artifact.policy.root)) {
      return finalizeTransactionCall(prepared, Object.fromEntries(prepared.requests.map(request => {
        const input = prepared.intent.inputs[request.inputIndex];
        const witness = input.kind === 'mint' ? input : input.witnesses[request.witnessIndex];
        const scalar = scalarOf(witness);
        assert.ok(scalar, `no test key for ${witness.methodName} (${witness.artifact.policy.root})`);
        return [request.key, schnorr.sign(unhex(request.digest), scalar, new Uint8Array(32))];
      })));
    }
    async function refusedNamed(label, final, reason) {
      const { vm, mempool } = await check(final);
      assert.equal(
        mempool.allowed,
        false,
        `${label}: expected node to refuse tx, got mempool.allowed=${mempool.allowed} (${JSON.stringify(mempool)})`,
      );
      if (reason) assert.match(mempool['reject-reason'], reason, `${label}: ${JSON.stringify(mempool)}`);
      return vm;
    }
    const plan = async (inputs, outputs, extra = {}) => prepareTransactionCall({
      ...await quotedIntent(user.target), inputs, outputs, change: { output: native(user, 0n) }, ...extra,
    });
    const native = (owner, value) => ({ flags: 0, value, branches: [owner.policy.root], paths: [[0]] });
    const held = (tokenId, owner, value) => ({ flags: 1, value, tokenId, branches: [R, owner.policy.root], paths: [[0, 1]] });
    const authCoin = (tokenId, ctrl, stateRoot) => stateRoot
      ? { flags: 5, value: 1n, tokenId, branches: [ctrl.policy.root], paths: [[0]], stateRoot }
      : { flags: 1, value: 1n, tokenId, branches: [ctrl.policy.root], paths: [[0]] };
    const coinAt = (final, prepared, index) => ({ txid: final.txid, index, coin: prepared.intent.outputs[index] });
    const call = (artifact, methodName, args = {}) => ({ artifact, methodName, args });
    const spend = ({ txid, index, coin }, ...witnesses) => ({
      kind: 'spend', prevTxid: txid, prevIndex: index, sequence: sdk.LOTUS_SEQUENCE_FINAL, coin, pathIndex: 0, witnesses,
    });
    const own = (owner, at) => spend(at, ...(at.coin.flags & 1 ? [call(rules, 'transfer')] : []), call(owner, 'spend', { signature: null }));

    const [firstBlock] = await rpc('generatetoaddress', coinbaseMaturity + 1, address);
    const [{ transaction: coinbase }] = sdk.decodeLotusBlock(chain, unhex(await rpc('getblock', firstBlock, 0))).transactions;
    const reward = coinbase.outputs[0].value;
    const unit = reward / 40n;
    const coinbaseCoin = { txid: hex(sdk.lotusTransactionIdentities(chain, coinbase).txid), index: 0, coin: native(user, reward) };
    const splitPlan = await plan([own(user, coinbaseCoin)], [
      ...Array.from({ length: 14 }, () => native(user, unit)),
      ...Array.from({ length: 4 }, () => native(stampA, unit / 100n)),
    ]);
    const splitTx = sign(splitPlan);
    await mine(splitTx);
    const xf = Array.from({ length: 14 }, (_, i) => coinAt(splitTx, splitPlan, i));
    const xFee = () => xf.shift();
    const stCoins = Array.from({ length: 4 }, (_, i) => coinAt(splitTx, splitPlan, 14 + i));
    const stampIn = (i, root) => spend(stCoins[i], call(stampA, 'stamp', { signature: null, root: unhex(root) }));

    const fdOk = ammVectors.firstDeposit[0];
    const r0Init = BigInt(fdOk.x), r1Init = BigInt(fdOk.y), lpTotal0 = BigInt(fdOk.lpTotal), lpMinted0 = BigInt(fdOk.lpMinted);
    const state0 = stateOf(r0Init, r1Init, lpTotal0);
    const s01Ok = ammVectors.swap0For1[0];
    const dx1 = BigInt(s01Ok.dx), dy1 = BigInt(s01Ok.dy);
    const x1n = r0Init + dx1, y1n = r1Init - dy1;
    const st1 = stateOf(x1n, y1n, lpTotal0);
    const fake = stateOf(9_000_000_000n, 1n, 9n);

    const tkPlan = await plan(
      [own(user, xFee()), { kind: 'mint', ...call(tok1, 'issue', { commitment: unhex(meta1), signature: null }) }],
      [held(tok1Id, user, r1Init), held(tok1Id, user, 1_000_000n)],
    );
    const tkTx = sign(tkPlan);
    await mine(tkTx);

    const seed = xFee();
    const au = std('std/tokens/authority-token', { seed_txid: seed.txid, seed_vout: BigInt(seed.index), controller_root: ammCtrl.policy.root });
    const id = au.policy.root;
    const res = std('std/defi/amm-reserve', { authority_token: id });
    const lp = std('std/defi/amm-lp-token', { authority_token: id, transfer_rules: R });

    const gPlan = await plan([own(user, seed), { kind: 'mint', ...call(au, 'genesis') }], [authCoin(id, ammCtrl)]);
    const gTx = sign(gPlan);
    await mine(gTx);

    // XC5 on first_deposit: 0-value decoy at output 0, real controller at output 4 -> refused on chain.
    await refusedNamed('XC5 first_deposit with 0-value decoy controller coin at output 0', sign(await plan(
      [
        spend(coinAt(gTx, gPlan, 0), call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init })),
        own(user, coinAt(tkTx, tkPlan, 0)),
        stampIn(0, fake),
        own(user, xf[0]),
        { kind: 'mint', ...call(lp, 'issue') },
      ],
      [
        { ...authCoin(id, ammCtrl, fake), value: 0n },
        native(res, r0Init),
        held(tok1Id, res, r1Init),
        held(lp.policy.root, user, lpMinted0),
        authCoin(id, ammCtrl, state0),
      ],
    )));

    const fdPlan = await plan(
      [
        spend(coinAt(gTx, gPlan, 0), call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init })),
        own(user, coinAt(tkTx, tkPlan, 0)),
        own(user, xFee()),
        { kind: 'mint', ...call(lp, 'issue') },
      ],
      [authCoin(id, ammCtrl, state0), native(res, r0Init), held(tok1Id, res, r1Init), held(lp.policy.root, user, lpMinted0)],
    );
    const fdTx = sign(fdPlan);
    await mine(fdTx);

    const sw = (...extra) => [
      spend(coinAt(fdTx, fdPlan, 0), call(ammCtrl, 'swap_0_for_1', { old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1, min_out: dy1 })),
      spend(coinAt(fdTx, fdPlan, 1), call(res, 'authorize')),
      spend(coinAt(fdTx, fdPlan, 2), call(rules, 'transfer'), call(res, 'authorize')),
      ...extra,
    ];
    const zs = stateOf(7n, 8n, 9n);

    // XC1-XC4 regressions from xc-970-variants.test.mjs.
    await refusedNamed('XC1 state stamp on native reserve output', sign(await plan(
      sw(stampIn(0, zs), own(user, xf[0])),
      [authCoin(id, ammCtrl, st1), { ...native(res, x1n), flags: 4, stateRoot: zs }, held(tok1Id, res, y1n), held(tok1Id, attacker, dy1)],
    )));
    await refusedNamed('XC2 LP minted inside a swap', sign(await plan(
      sw(own(user, xf[0]), { kind: 'mint', ...call(lp, 'issue') }),
      [authCoin(id, ammCtrl, st1), native(res, x1n), held(tok1Id, res, y1n), held(tok1Id, attacker, dy1), held(lp.policy.root, attacker, 1000n)],
    )));
    await refusedNamed('XC3 authority coin moved to attacker with 0-value decoy at output 0', sign(await plan(
      sw(own(user, xf[0]), stampIn(0, st1)),
      [{ ...authCoin(id, ammCtrl, st1), value: 0n }, native(res, x1n), held(tok1Id, res, y1n), held(tok1Id, attacker, dy1), { flags: 1, value: 1n, tokenId: id, branches: [attacker.policy.root], paths: [[0]] }],
    )));
    await refusedNamed('XC4 reserve0 marked burn', sign(await plan(
      sw(own(user, xf[0])),
      [authCoin(id, ammCtrl, st1), { flags: 2, value: x1n, branches: [res.policy.root], paths: [] }, held(tok1Id, res, y1n), held(tok1Id, attacker, dy1)],
    )));

    // XC5a: swap with 0-value DECOY controller coin (false reserves) at output 0 and real one at output 4 (honest reserves).
    await refusedNamed('XC5a swap_0_for_1 with 0-value decoy controller coin at output 0', sign(await plan(
      sw(stampIn(1, fake), own(user, xf[0])),
      [{ ...authCoin(id, ammCtrl, fake), value: 0n }, native(res, x1n), held(tok1Id, res, y1n), held(tok1Id, attacker, dy1), authCoin(id, ammCtrl, st1)],
    )));

    // XC5b: exact xc-970-variants.test.mjs shape (0-value decoy at output 0 + extra attacker path on reserve0).
    await refusedNamed('XC5b swap_0_for_1 with 0-value decoy and extra reserve path', sign(await plan(
      sw(stampIn(1, fake), own(user, xf[0])),
      [{ ...authCoin(id, ammCtrl, fake), value: 0n }, { flags: 0, value: x1n, branches: [res.policy.root, attacker.policy.root], paths: [[0], [0, 1]] }, held(tok1Id, res, y1n), held(tok1Id, attacker, dy1), authCoin(id, ammCtrl, st1)],
    )));

    // Honest swap_0_for_1 mines cleanly.
    const honestFee = xFee();
    const honestSwPlan = await plan(
      sw(own(user, honestFee)),
      [authCoin(id, ammCtrl, st1), native(res, x1n), held(tok1Id, res, y1n), held(tok1Id, attacker, dy1)],
    );
    const honestSwTx = sign(honestSwPlan);
    await mine(honestSwTx);

    // XC5c: swap_1_for_0, add_liquidity, remove_liquidity with 0-value decoy at output 0 are all refused.
    const dy2 = 10_000n, dx2 = 29_000n;
    const x2n = x1n - dx2, y2n = y1n + dy2;
    await refusedNamed('XC5c swap_1_for_0 with 0-value decoy controller coin at output 0', sign(await plan(
      [
        spend(coinAt(honestSwTx, honestSwPlan, 0), call(ammCtrl, 'swap_1_for_0', { old_x: x1n, old_y: y1n, total_lp: lpTotal0, dy: dy2, dx: dx2, min_out: dx2 })),
        spend(coinAt(honestSwTx, honestSwPlan, 1), call(res, 'authorize')),
        spend(coinAt(honestSwTx, honestSwPlan, 2), call(rules, 'transfer'), call(res, 'authorize')),
        own(user, coinAt(tkTx, tkPlan, 1)),
        stampIn(1, fake),
        own(user, xf[0]),
      ],
      [
        { ...authCoin(id, ammCtrl, fake), value: 0n },
        native(res, x2n),
        held(tok1Id, res, y2n),
        held(tok1Id, user, 1_000_000n - dy2),
        authCoin(id, ammCtrl, stateOf(x2n, y2n, lpTotal0)),
      ],
    )));

    const addX = 110_000n, addY = 36_374n, mintLp = 63_245n;
    await refusedNamed('XC5d add_liquidity with 0-value decoy controller coin at output 0', sign(await plan(
      [
        spend(coinAt(honestSwTx, honestSwPlan, 0), call(ammCtrl, 'add_liquidity', { old_x: x1n, old_y: y1n, total_lp: lpTotal0, add_x: addX, add_y: addY, min_lp: mintLp })),
        spend(coinAt(honestSwTx, honestSwPlan, 1), call(res, 'authorize')),
        spend(coinAt(honestSwTx, honestSwPlan, 2), call(rules, 'transfer'), call(res, 'authorize')),
        own(user, coinAt(tkTx, tkPlan, 1)),
        stampIn(1, fake),
        own(user, xf[0]),
        { kind: 'mint', ...call(lp, 'issue') },
      ],
      [
        { ...authCoin(id, ammCtrl, fake), value: 0n },
        native(res, x1n + addX),
        held(tok1Id, res, y1n + addY),
        held(lp.policy.root, user, mintLp),
        held(tok1Id, user, 1_000_000n - addY),
        authCoin(id, ammCtrl, stateOf(x1n + addX, y1n + addY, lpTotal0 + mintLp)),
      ],
    )));

    const burnLp = 100_000n;
    const outX = (burnLp * x1n) / lpTotal0, outY = (burnLp * y1n) / lpTotal0;
    await refusedNamed('XC5e remove_liquidity with 0-value decoy controller coin at output 0', sign(await plan(
      [
        spend(coinAt(honestSwTx, honestSwPlan, 0), call(ammCtrl, 'remove_liquidity', { old_x: x1n, old_y: y1n, total_lp: lpTotal0, burn_lp: burnLp, min_x: outX, min_y: outY })),
        spend(coinAt(honestSwTx, honestSwPlan, 1), call(res, 'authorize')),
        spend(coinAt(honestSwTx, honestSwPlan, 2), call(rules, 'transfer'), call(res, 'authorize')),
        own(user, coinAt(fdTx, fdPlan, 3)),
        stampIn(1, fake),
        own(user, xf[0]),
      ],
      [
        { ...authCoin(id, ammCtrl, fake), value: 0n },
        native(res, x1n - outX),
        held(tok1Id, res, y1n - outY),
        held(lp.policy.root, user, lpMinted0 - burnLp),
        held(tok1Id, user, outY),
        authCoin(id, ammCtrl, stateOf(x1n - outX, y1n - outY, lpTotal0 - burnLp)),
      ],
    )));

    // Same 0-value decoy attack on SupplyController.lock_mint is also refused on chain.
    const supSeed = xFee();
    const supCtrl = std('std/tokens/supply-controller', { issuer: issuerKey, max_supply: 1_000_000n });
    signerFor.set(supCtrl.policy.root, issuerScalar);
    const supAuth = std('std/tokens/authority-token', { seed_txid: supSeed.txid, seed_vout: BigInt(supSeed.index), controller_root: supCtrl.policy.root });
    const supGenPlan = await plan([own(user, supSeed), { kind: 'mint', ...call(supAuth, 'genesis') }], [authCoin(supAuth.policy.root, supCtrl)]);
    const supGenTx = sign(supGenPlan);
    await mine(supGenTx);
    const fakeSup = stateOf(0n, 0n);
    await refusedNamed('XC5f SupplyController.lock_mint with 0-value decoy at output 0', sign(await plan(
      [
        spend(coinAt(supGenTx, supGenPlan, 0), call(supCtrl, 'lock_mint', { sig: null, prev_issued: 0n })),
        stampIn(1, fakeSup),
        own(user, xf[0]),
      ],
      [
        { ...authCoin(supAuth.policy.root, supCtrl, fakeSup), value: 0n },
        authCoin(supAuth.policy.root, supCtrl, stateOf(0n, 1n)),
      ],
    )));

    // Standalone 0-value decoy tx (no pool input!) STILL mines in consensus, proving why
    // off-chain pool readers scanning Chronik/tx outputs MUST require value === 1n.
    const decoyFee = xFee();
    const decoyPlan = await plan(
      [stampIn(2, fake), own(user, decoyFee)],
      [{ ...authCoin(id, ammCtrl, fake), value: 0n }],
    );
    const decoyTx = sign(decoyPlan);
    await mine(decoyTx);

    // Confirm Chronik returns BOTH the 0-value decoy UTXO and the real value=1 controller UTXO.
    const page = await chronik.branchUtxos({ anyBranch: [ammCtrl.policy.root], pageSize: 100 });
    const records = page.items.map(e => e.record);
    const decoyRec = records.find(r => r.value === 0n && r.tokenId === id && r.stateRoot === fake);
    const realRec = records.find(r => r.value === 1n && r.tokenId === id && r.stateRoot === st1);
    assert.ok(decoyRec, 'Chronik should contain mined 0-value decoy UTXO');
    assert.ok(realRec, 'Chronik should contain real value=1 pool UTXO');

    // Canonical off-chain pool readers reject the mined 0-value decoy UTXO and select only the value=1 pool.
    const poolSpec = {
      kind: 'amm-pool-v2',
      token0: NONE,
      token0Rules: NONE,
      token1: tok1Id,
      token1Rules: R,
      feeBps: BigInt(ammVectors.feeBps),
      minLiquidity: BigInt(ammVectors.minLiquidity),
      lpTransferRules: R,
    };
    const decoyCheck = verifyAuthorityControllerCoin({
      authorityTokenId: id,
      controllerRoot: ammCtrl.policy.root,
      expectedController: poolSpec,
      output: decoyRec,
      requireState: true,
    });
    assert.equal(decoyCheck.ok, false, 'verifyAuthorityControllerCoin must reject mined 0-value decoy');
    assert.match(decoyCheck.reason, /value must be 1/i);

    assert.deepEqual(
      verifyAuthorityControllerCoin({
        authorityTokenId: id,
        controllerRoot: ammCtrl.policy.root,
        expectedController: poolSpec,
        output: realRec,
        requireState: true,
        expectedStateRoot: st1,
      }),
      { ok: true },
    );

    const foundFromChronik = findAuthorityControllerOutput({
      authorityTokenId: id,
      controllerRoot: ammCtrl.policy.root,
      expectedController: poolSpec,
      outputs: [decoyRec, realRec],
      requireState: true,
    });
    assert.equal(foundFromChronik.ok, true);
    assert.equal(foundFromChronik.outputIndex, 1);
    assert.equal(foundFromChronik.stateRoot, st1);
    assert.equal(foundFromChronik.skippedZeroValueCopies, 1);

    const readHonest = readAmmPoolOutputs({
      authorityTokenId: id,
      spec: poolSpec,
      outputs: honestSwPlan.intent.outputs,
      totalLp: lpTotal0,
    });
    assert.equal(readHonest.ok, true);
    assert.equal(readHonest.controllerIndex, 0);
    assert.equal(readHonest.reserve0, x1n);
    assert.equal(readHonest.reserve1, y1n);
    assert.equal(readHonest.stateRoot, st1);

    // Even if a reader sees the mined 0-value decoy at output 0 ahead of the real outputs, it skips it.
    const readWithDecoyAt0 = readAmmPoolOutputs({
      authorityTokenId: id,
      spec: poolSpec,
      outputs: [decoyRec, honestSwPlan.intent.outputs[1], honestSwPlan.intent.outputs[2], honestSwPlan.intent.outputs[3], realRec],
      totalLp: lpTotal0,
    });
    assert.equal(readWithDecoyAt0.ok, true);
    assert.equal(readWithDecoyAt0.controllerIndex, 4);
    assert.equal(readWithDecoyAt0.reserve0, x1n);
    assert.equal(readWithDecoyAt0.reserve1, y1n);
    assert.equal(readWithDecoyAt0.skippedZeroValueCopies, 1);

    // recoverOutputState rejects the mined standalone 0-value decoy tx and recovers the honest swap tx.
    const poolFields = [
      { name: 'reserve0', type: 'Amount' },
      { name: 'reserve1', type: 'Amount' },
      { name: 'total_lp', type: 'Amount' },
    ];
    assert.throws(
      () => recoverOutputState(
        ammCtrl,
        decoyTx.wire,
        chain.chainId,
        [assetOutputToVmOutput(stCoins[2].coin), assetOutputToVmOutput(decoyFee.coin)],
        0,
        { stateName: 'AmmPoolState', stateFields: poolFields },
      ),
      /0-value copy/,
    );
    assert.throws(
      () => recoverOutputState(
        { state: { name: 'AmmPoolState', fields: poolFields } },
        decoyTx.wire,
        chain.chainId,
        [assetOutputToVmOutput(stCoins[2].coin), assetOutputToVmOutput(decoyFee.coin)],
        0,
      ),
      /0-value copy/,
      'the mined decoy is refused without a policy root in the artifact too',
    );
    const recoveredHonest = recoverOutputState(
      ammCtrl,
      honestSwTx.wire,
      chain.chainId,
      [
        assetOutputToVmOutput(coinAt(fdTx, fdPlan, 0).coin),
        assetOutputToVmOutput(coinAt(fdTx, fdPlan, 1).coin),
        assetOutputToVmOutput(coinAt(fdTx, fdPlan, 2).coin),
        assetOutputToVmOutput(honestFee.coin),
      ],
      0,
      { stateName: 'AmmPoolState', stateFields: poolFields },
    );
    assert.equal(recoveredHonest.kind, 'recovered');
    assert.equal(recoveredHonest.fields.reserve0, x1n);
    assert.equal(recoveredHonest.fields.reserve1, y1n);
    assert.equal(recoveredHonest.fields.total_lp, lpTotal0);
  }),
);
