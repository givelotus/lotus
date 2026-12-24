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
  compileStandardContract,
  verifyAuthorityGenesis,
} from '../dist/std.js';
import { stateHash } from '../dist/vm.js';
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
const ammStateOf = (x, y, lp, reserveBranch, lpToken) => hex(stateHash([
  num2bin16(x),
  num2bin16(y),
  num2bin16(lp),
  unhex(reserveBranch),
  unhex(lpToken),
]));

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
    // 1. ACYCLIC AMM: controller -> authority -> reserve -> LP (100% on-chain genesis placement)
    // =========================================================================
    const ammSeed = fees.shift();
    const ammCtrl = std('std/defi/amm-pool-v2', {
      token0: NONE,
      token0_rules: NONE,
      token1: tok1Id,
      token1_rules: R,
      fee_bps: BigInt(ammVectors.feeBps),
      min_liquidity: BigInt(ammVectors.minLiquidity),
    });
    const ammAuth = std('std/tokens/authority-token', {
      seed_txid: ammSeed.txid,
      seed_vout: BigInt(ammSeed.index),
      controller_root: ammCtrl.policy.root,
    });
    const ammAuthId = ammAuth.policy.root;
    const ammReserve = std('std/defi/amm-reserve', { authority_token: ammAuthId });
    const ammReserveRoot = ammReserve.policy.root;
    const ammLp = std('std/defi/amm-lp-token', {
      authority_token: ammAuthId,
      reserve_branch: ammReserveRoot,
      transfer_rules: R,
    });
    const ammLpId = ammLp.policy.root;
    const poolMeta = { reserve_branch: unhex(ammReserveRoot), lp_token: unhex(ammLpId) };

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
    const state0 = ammStateOf(r0Init, r1Init, lpTotal0, ammReserveRoot, ammLpId);

    // Reject: first_deposit minting 1 extra LP atom.
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init, ...poolMeta })),
        own(user, userTok1),
        own(user, fees[0]),
        { kind: 'mint', ...call(ammLp, 'issue', { next_x: r0Init, next_y: r1Init, next_lp: lpTotal0 }) },
      ],
      [
        authCoin(ammAuthId, ammCtrl, state0),
        native(ammReserve, r0Init),
        held(tok1Id, ammReserve, r1Init),
        held(ammLpId, user, BigInt(fdBad.lpMinted)),
        held(tok1Id, user, 2_000_000n - r1Init),
      ],
    )));

    // Reject: first_deposit binding a forged reserve_branch (attacker) while minting real LP token.
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init, reserve_branch: unhex(attacker.policy.root), lp_token: unhex(ammLpId) })),
        own(user, userTok1),
        own(user, fees[0]),
        { kind: 'mint', ...call(ammLp, 'issue', { next_x: r0Init, next_y: r1Init, next_lp: lpTotal0 }) },
      ],
      [
        authCoin(ammAuthId, ammCtrl, ammStateOf(r0Init, r1Init, lpTotal0, attacker.policy.root, ammLpId)),
        native(attacker, r0Init),
        held(tok1Id, attacker, r1Init),
        held(ammLpId, user, lpMinted0),
        held(tok1Id, user, 2_000_000n - r1Init),
      ],
    )));

    // Reject: continuing controller coin with a DIFFERENT token (authority coin stolen).
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init, ...poolMeta })),
        own(user, userTok1),
        own(user, fees[0]),
        { kind: 'mint', ...call(ammLp, 'issue', { next_x: r0Init, next_y: r1Init, next_lp: lpTotal0 }) },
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
        spend(poolCtrlCoin, call(ammCtrl, 'first_deposit', { x: r0Init, y: r1Init, ...poolMeta })),
        own(user, userTok1),
        own(user, fees.shift()),
        { kind: 'mint', ...call(ammLp, 'issue', { next_x: r0Init, next_y: r1Init, next_lp: lpTotal0 }) },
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
    const state1 = ammStateOf(x1, y1, lpTotal0, ammReserveRoot, ammLpId);

    // Reject: dy + 1 violates constant product invariant.
    const dy1Bad = BigInt(s01Bad.dy);
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'swap_0_for_1', { old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1Bad, min_out: dy1Bad, ...poolMeta })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, fees[0]),
      ],
      [
        authCoin(ammAuthId, ammCtrl, ammStateOf(x1, r1Init - dy1Bad, lpTotal0, ammReserveRoot, ammLpId)),
        native(ammReserve, x1),
        held(tok1Id, ammReserve, r1Init - dy1Bad),
        held(tok1Id, user, dy1Bad),
      ],
    )));

    // Reject: swap that also mints LP tokens (lp_out != lp_in).
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'swap_0_for_1', { old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1, min_out: dy1, ...poolMeta })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, fees[0]),
        { kind: 'mint', ...call(ammLp, 'issue', { next_x: x1, next_y: y1, next_lp: lpTotal0 }) },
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
        spend(poolCtrlCoin, call(ammCtrl, 'swap_0_for_1', { old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1, min_out: dy1, ...poolMeta })),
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
        spend(poolCtrlCoin, call(ammCtrl, 'swap_0_for_1', { old_x: r0Init, old_y: r1Init, total_lp: lpTotal0, dx: dx1, dy: dy1, min_out: dy1, ...poolMeta })),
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
    const state2 = ammStateOf(x2, y2, lpTotal0, ammReserveRoot, ammLpId);

    const dx2Bad = BigInt(s10Bad.dx);
    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'swap_1_for_0', { old_x: x1, old_y: y1, total_lp: lpTotal0, dy: dy2, dx: dx2Bad, min_out: dx2Bad, ...poolMeta })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, userTok1),
        own(user, fees[0]),
      ],
      [
        authCoin(ammAuthId, ammCtrl, ammStateOf(x1 - dx2Bad, y2, lpTotal0, ammReserveRoot, ammLpId)),
        native(ammReserve, x1 - dx2Bad),
        held(tok1Id, ammReserve, y2),
        held(tok1Id, user, userTok1.coin.value - dy2),
      ],
    )));

    // Mine honest swap_1_for_0.
    const s10Plan = await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'swap_1_for_0', { old_x: x1, old_y: y1, total_lp: lpTotal0, dy: dy2, dx: dx2, min_out: dx2, ...poolMeta })),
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
    const state3 = ammStateOf(x3, y3, lp3, ammReserveRoot, ammLpId);

    await refused(sign(await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'add_liquidity', { old_x: x2, old_y: y2, total_lp: lpTotal0, add_x: addX, add_y: addY, min_lp: mintLp, ...poolMeta })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, userTok1),
        own(user, fees[0]),
        { kind: 'mint', ...call(ammLp, 'issue', { next_x: x3, next_y: y3, next_lp: lp3 }) },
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
        spend(poolCtrlCoin, call(ammCtrl, 'add_liquidity', { old_x: x2, old_y: y2, total_lp: lpTotal0, add_x: addX, add_y: addY, min_lp: mintLp, ...poolMeta })),
        spend(poolR0, call(ammReserve, 'authorize')),
        spend(poolR1, call(rules, 'transfer'), call(ammReserve, 'authorize')),
        own(user, userTok1),
        own(user, fees.shift()),
        { kind: 'mint', ...call(ammLp, 'issue', { next_x: x3, next_y: y3, next_lp: lp3 }) },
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
    const state4 = ammStateOf(x4, y4, lp4, ammReserveRoot, ammLpId);

    const remPlan = await plan(
      [
        spend(poolCtrlCoin, call(ammCtrl, 'remove_liquidity', { old_x: x3, old_y: y3, total_lp: lp3, burn_lp: burnLp, min_x: outX, min_y: outY, ...poolMeta })),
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
    // 2. ACYCLIC CAPPED-SUPPLY TOKEN: controller -> authority -> token (100% on-chain cap)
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
    // 3. ACYCLIC NFT COLLECTION: authority_ctrl -> authority -> collection_mint (100% on-chain cap)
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
    await mine(sign(smallMint2Plan));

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

    // 5b. V10 (real controller_root): malicious AMM genesis placing pool authority coin with
    //     extra attacker bypass path [[0],[1]] must be REJECTED ON CHAIN.
    const v10Auth = std('std/tokens/authority-token', {
      seed_txid: v10Seed.txid,
      seed_vout: BigInt(v10Seed.index),
      controller_root: ammCtrl.policy.root,
    });
    const v10AuthId = v10Auth.policy.root;
    const v10Reserve = std('std/defi/amm-reserve', { authority_token: v10AuthId });
    const v10Lp = std('std/defi/amm-lp-token', {
      authority_token: v10AuthId,
      reserve_branch: v10Reserve.policy.root,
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
      [authCoin(v10AuthId, ammCtrl, ammStateOf(1n, 1n, 1n, v10Reserve.policy.root, v10Lp.policy.root))],
    )));

    // 5e. Reject ON CHAIN: minting 1,000,000 AMM LP tokens inside the authority genesis tx.
    await refused(sign(await plan(
      [
        own(user, v10Seed),
        { kind: 'mint', ...call(v10Auth, 'genesis') },
        { kind: 'mint', ...call(v10Lp, 'issue', { next_x: 1n, next_y: 1n, next_lp: 1_000_000n }) },
      ],
      [authCoin(v10AuthId, ammCtrl), held(v10Lp.policy.root, attacker, 1_000_000n)],
    )));
  }),
);
