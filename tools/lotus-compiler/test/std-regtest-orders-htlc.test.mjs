// The std limit order and HTLC on a real lotusd: every happy path is mined, every attack is
// refused by the node (`testmempoolaccept`). Every binding is a real key, root or hash.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { hex, unhex } from '../dist/compiler.js';
import { compileContract } from '../dist/generic.js';
import { UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT, compileStandardContract } from '../dist/std.js';
import { finalizeTransactionCall, prepareTransactionCall } from '../dist/transaction-runtime.js';
import { stateHash, vmNumber } from '../dist/vm.js';
import { readFileSync } from 'node:fs';
import { coinbaseMaturity, openRegtestChain, skipWithoutNode, withRegtest } from './lotusd-regtest-harness.mjs';

// Public test vectors, regtest only.
const takerScalar = unhex('00'.repeat(31) + '01');
const makerScalar = unhex('00'.repeat(31) + '02');
const takerKey = hex(schnorr.getPublicKey(takerScalar));
const makerKey = hex(schnorr.getPublicKey(makerScalar));
const NONE = '00'.repeat(32); // No transfer rules; also the token ID of native XPI.
const JUNK_ROOT = 'ab'.repeat(32); // Arbitrary unspendable branch root for hidden-payout attacks.
const JUNK_ROOT_2 = 'cd'.repeat(32); // Second arbitrary branch root for 4-branch / 6-path attacks.
const utf8 = text => new TextEncoder().encode(text);

const std = (id, bindings) => {
  const { artifact, warnings } = compileStandardContract(id, bindings);
  assert.deepEqual(warnings, [], `${id} lint warnings`);
  return artifact;
};
const wallet = owner => compileContract(
  'contract Payment<owner: PublicKey> { function spend(signature: Signature) { require(checksig(signature, owner)); } }',
  { contract: 'Payment', bindings: { Payment: { owner } } },
);
const freeTokenContract = () => compileContract(
  'pragma edition "2026.2";\npragma optimizer "v2";\ntoken Free<tag: Int> { function issue(amount: Amount) { require(amount > 0 && tag == 7); } }',
  { contract: 'Free', bindings: { Free: { tag: 7n } } },
);
// Co-spent attacker coin that authorizes `root` as the state commitment of any output in the tx.
const stamper = owner => compileContract(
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
  { contract: 'Stamp', bindings: { Stamp: { owner } } },
);

async function assertChronikOutputShape(chronik, payeeRoot, txid, outIdx, expected) {
  const page = await chronik.branchUtxos({ anyBranch: [payeeRoot], pageSize: 100 });
  const matches = page.items.map(e => e.record).filter(r => r.txid === txid && r.outIdx === outIdx);
  assert.equal(matches.length, 1, `expected ${txid}:${outIdx} in Chronik branchUtxos for ${payeeRoot}`);
  const [record] = matches;
  assert.equal(record.flags, expected.flags, `flags for ${txid}:${outIdx}`);
  assert.equal(record.value, expected.value, `value for ${txid}:${outIdx}`);
  assert.equal(record.hasToken, expected.hasToken ?? (expected.flags & 1) !== 0, `hasToken for ${txid}:${outIdx}`);
  assert.equal(record.tokenId, expected.tokenId ?? NONE, `tokenId for ${txid}:${outIdx}`);
  assert.equal(record.hasState, false, `hasState for ${txid}:${outIdx}`);
  assert.equal(record.isBurn, false, `isBurn for ${txid}:${outIdx}`);
  assert.deepEqual(record.branches, expected.branches, `branches for ${txid}:${outIdx}`);
  assert.deepEqual(record.paths, expected.paths, `paths for ${txid}:${outIdx}`);
}

test('std limit order and HTLC settle on regtest lotusd, and the node refuses each attack',
  { skip: skipWithoutNode, timeout: 300_000 },
  async () => withRegtest(async (rpc, chronikUrl) => {
    const { sdk, chain, chronik, quotedIntent, check, mine: mineTo } = await openRegtestChain(rpc, chronikUrl);
    const taker = wallet(takerKey);
    const maker = wallet(makerKey);
    const stamp = stamper(takerKey);
    const stampRoot = hex(stateHash([unhex('01'.repeat(16))]));
    const rules = std('std/tokens/standard-transfer-rules');
    assert.equal(rules.policy.root, UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
    const R = rules.policy.root;
    const metadata = hex(sha256(utf8('std regtest token metadata')));
    const token = std('std/tokens/lrc20', { issuer: makerKey, metadata_hash: metadata, transfer_rules: R });
    const tokenId = token.policy.root;
    const freeToken = freeTokenContract();
    const freeTokenId = freeToken.policy.root;

    const address = sdk.encodeLotusAddress(chain, 0, unhex(taker.policy.root));
    const mine = final => mineTo(final, address);
    const signerFor = new Map([
      [taker.policy.root, takerScalar],
      [maker.policy.root, makerScalar],
      [stamp.policy.root, takerScalar],
      [tokenId, makerScalar],
    ]);
    function sign(plan, scalarOf = w => signerFor.get(w.artifact.policy.root)) {
      return finalizeTransactionCall(plan, Object.fromEntries(plan.requests.map(request => {
        const input = plan.intent.inputs[request.inputIndex];
        const witness = input.kind === 'mint' ? input : input.witnesses[request.witnessIndex];
        const scalar = scalarOf(witness);
        assert.ok(scalar, `no test key for ${witness.methodName}`);
        return [request.key, schnorr.sign(unhex(request.digest), scalar, new Uint8Array(32))];
      })));
    }
    async function refused(final, reason, label = 'attack') {
      const { vm, mempool } = await check(final);
      assert.equal(
        mempool.allowed,
        false,
        `${label}: expected node to refuse tx, got mempool.allowed=${mempool.allowed} (${JSON.stringify(mempool)})`,
      );
      if (reason) assert.match(mempool['reject-reason'], reason, `${label}: ${JSON.stringify(mempool)}`);
      return vm;
    }
    // `failing` names the script that must refuse, as input:witness, and only that script.
    async function scriptRefusedNamed(label, final, ...failing) {
      const vm = await refused(final, /mandatory-script-verify/, label);
      assert.equal(vm.valid, false, `${label}: ${JSON.stringify(vm)}`);
      const invalid = vm.invocations.filter(run => run.status !== 'success').map(run => `${run.input}:${run.witness}`);
      assert.deepEqual(invalid, failing, `${label}: ${JSON.stringify(vm.invocations)}`);
    }
    async function scriptRefused(final, ...failing) {
      return scriptRefusedNamed('script attack', final, ...failing);
    }
    const plan = async (inputs, outputs, extra = {}) => prepareTransactionCall({
      ...await quotedIntent(taker.target), inputs, outputs, change: { output: native(taker, 0n) }, ...extra,
    });

    // Coins. A token coin under the standard rules has the branches [R, owner] and the single path [0, 1].
    const native = (owner, value) => ({ flags: 0, value, branches: [owner.policy.root], paths: [[0]] });
    const held = (owner, value) => ({ flags: 1, value, tokenId, branches: [R, owner.policy.root], paths: [[0, 1]] });
    const bare = (id, owner, value) => ({ flags: 1, value, tokenId: id, branches: [owner.policy.root], paths: [[0]] });
    const withState = (output, stateRoot) => ({ ...output, flags: output.flags | 4, stateRoot });
    const coinAt = (final, prepared, index) => ({ txid: final.txid, index, coin: prepared.intent.outputs[index] });
    const call = (artifact, methodName, args = {}) => ({ artifact, methodName, args });
    const spend = ({ txid, index, coin }, ...witnesses) => ({
      kind: 'spend', prevTxid: txid, prevIndex: index, sequence: sdk.LOTUS_SEQUENCE_FINAL, coin, pathIndex: 0, witnesses,
    });
    const own = (owner, at) => spend(at, ...(at.coin.branches[0] === R ? [call(rules, 'transfer')] : []), call(owner, 'spend', { signature: null }));
    const stampSpend = at => spend(at, call(stamp, 'stamp', { signature: null, root: unhex(stampRoot) }));

    // Fund: a matured coinbase pays the maker and splits the taker's coins.
    const [firstBlock] = await rpc('generatetoaddress', coinbaseMaturity + 1, address);
    const [{ transaction: coinbase }] = sdk.decodeLotusBlock(chain, unhex(await rpc('getblock', firstBlock, 0))).transactions;
    const reward = coinbase.outputs[0].value;
    const unit = reward / 32n;
    assert.ok(unit > 50_000_000n, `coinbase ${reward} is too small for this suite`);
    const coinbaseCoin = { txid: hex(sdk.lotusTransactionIdentities(chain, coinbase).txid), index: 0, coin: native(taker, reward) };
    const fundPlan = await plan([own(taker, coinbaseCoin)], [
      native(maker, 4n * unit), native(stamp, unit), ...Array.from({ length: 20 }, () => native(taker, unit)),
    ]);
    const fund = sign(fundPlan);
    await mine(fund);
    let makerXpi = coinAt(fund, fundPlan, 0);
    const stampCoin = coinAt(fund, fundPlan, 1);
    const fees = Array.from({ length: 20 }, (_, i) => coinAt(fund, fundPlan, i + 2));

    // Mint a standard-rules token and a rule-less token.
    const mintPlan = await plan(
      [
        own(taker, fees.shift()),
        { kind: 'mint', ...call(token, 'issue', { commitment: unhex(metadata), signature: null }) },
        { kind: 'mint', ...call(freeToken, 'issue') },
      ],
      [held(maker, 100_000n), held(taker, 100_000n), bare(freeTokenId, taker, 100_000n)],
    );
    const minted = sign(mintPlan);
    await mine(minted);
    const makerTokens = coinAt(minted, mintPlan, 0);
    let takerTokens = coinAt(minted, mintPlan, 1);
    let takerFreeTokens = coinAt(minted, mintPlan, 2);

    // Sell orders: the order coin holds the token, so it carries [R, order]; the maker is paid XPI.
    const sellOrder = (price) => std('std/defi/indexed-limit-order', {
      maker: makerKey, maker_payout: maker.policy.root, quote_token: NONE, quote_rules: NONE,
      price_num: price, price_den: 1n, min_fill: 1_000n,
    });
    const sellA = sellOrder(100n);
    const sellB = sellOrder(120n);
    const order = (artifact, value) => held(artifact, value);

    // Attack: a standard token sent to an output with only the covenant branch.
    const covenantOnly = { flags: 1, value: 30_000n, tokenId, branches: [sellA.policy.root], paths: [[0]] };
    await scriptRefused(sign(prepareTransactionCall({
      ...await quotedIntent(taker.target),
      inputs: [own(maker, makerTokens), own(maker, makerXpi)],
      outputs: [covenantOnly, held(maker, 70_000n)],
      change: { output: native(maker, 0n) },
    })), '0:0');

    const listPlan = prepareTransactionCall({
      ...await quotedIntent(taker.target),
      inputs: [own(maker, makerTokens), own(maker, makerXpi)],
      outputs: [order(sellA, 30_000n), order(sellA, 20_000n), order(sellB, 20_000n), held(maker, 30_000n)],
      change: { output: native(maker, 0n) },
    });
    const listed = sign(listPlan);
    await mine(listed);
    makerXpi = coinAt(listed, listPlan, 4);
    const fill = (artifact, at, amount, extraArgs = {}) => spend(at, call(rules, 'transfer'),
      call(artifact, 'fill', { fill_amount: amount, payout_idx: 0n, remainder_idx: 1n, ...extraArgs }));
    const fillAt = (artifact, at, amount, index, extraArgs = {}) => spend(at, call(rules, 'transfer'),
      call(artifact, 'fill', { fill_amount: amount, payout_idx: 2n * BigInt(index), remainder_idx: 2n * BigInt(index) + 1n, ...extraArgs }));

    // Partial fill: the taker adds a fee input and takes change; the remainder stays on the order.
    const partialOutputs = paid => [native(maker, paid), order(sellA, 18_000n), held(taker, 12_000n)];
    // Attack: a fill below the price.
    await scriptRefused(sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], partialOutputs(1_199_999n))), '0:1');
    // Attack B1: maker XPI payout marked burn (no spend paths).
    await scriptRefusedNamed(
      'B1 burn XPI payout',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], [
        { flags: 2, value: 1_200_000n, branches: [maker.policy.root], paths: [] },
        order(sellA, 18_000n),
        held(taker, 12_000n),
      ])),
      '0:1',
    );
    // Attack B2: remainder marked burn.
    await scriptRefusedNamed(
      'B2 burn remainder',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], [
        native(maker, 1_200_000n),
        { flags: 3, value: 18_000n, tokenId, branches: [R, sellA.policy.root], paths: [] },
        held(taker, 12_000n),
      ])),
      '0:0', '0:1',
    );
    // Attack B4: payout omitted (output 0 is the taker's token output only).
    await scriptRefusedNamed(
      'B4 omitted payout',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 30_000n), own(taker, fees[0])], [held(taker, 30_000n)])),
      '0:1',
    );
    // Attack C1: two different orders of one maker sharing one payout at output 0 while output 2 underpays.
    await assert.rejects(
      () => plan([
        fillAt(sellA, coinAt(listed, listPlan, 1), 20_000n, 0),
        fillAt(sellB, coinAt(listed, listPlan, 2), 20_000n, 1),
        own(taker, fees[0]),
      ], [native(maker, 4_400_000n), held(taker, 40_000n), native(maker, 0n)]),
      /dust limit/,
    );
    await scriptRefusedNamed(
      'C1 two orders sharing output 0',
      sign(await plan([
        fillAt(sellA, coinAt(listed, listPlan, 1), 20_000n, 0),
        fillAt(sellB, coinAt(listed, listPlan, 2), 20_000n, 1),
        own(taker, fees[0]),
      ], [native(maker, 4_400_000n), held(taker, 40_000n), native(maker, 10_000n)])),
      '1:1',
    );
    // Attack C2: order at input 1 while input 0 is a fee coin, claiming payout_idx 0.
    await scriptRefusedNamed(
      'C2 order at input 1 claiming payout_idx 0',
      sign(await plan([own(taker, fees[0]), fill(sellA, coinAt(listed, listPlan, 0), 30_000n)], [
        native(maker, 3_000_000n),
        held(taker, 30_000n),
      ])),
      '1:1',
    );
    // Attack C3: order 1 tries to reuse order 0's remainder at output 1.
    await scriptRefusedNamed(
      'C3 shared remainder index',
      sign(await plan([
        fillAt(sellA, coinAt(listed, listPlan, 0), 10_000n, 0),
        fillAt(sellA, coinAt(listed, listPlan, 1), 10_000n, 1, { remainder_idx: 1n }),
        own(taker, fees[0]),
      ], [native(maker, 1_000_000n), order(sellA, 20_000n), native(maker, 1_000_000n), held(taker, 30_000n)])),
      '1:1',
    );
    // Attack O21 / S1 / S2: state-stamping the maker's XPI payout, the remaining order, or both.
    const stampSellInputs = () => [fill(sellA, coinAt(listed, listPlan, 0), 12_000n), stampSpend(stampCoin), own(taker, fees[0])];
    await scriptRefusedNamed('S1 stamp on XPI payout', sign(await plan(stampSellInputs(), [withState(native(maker, 1_200_000n), stampRoot), order(sellA, 18_000n), held(taker, 12_000n)])), '0:1');
    await scriptRefusedNamed('S2 stamp on remainder', sign(await plan(stampSellInputs(), [native(maker, 1_200_000n), withState(order(sellA, 18_000n), stampRoot), held(taker, 12_000n)])), '0:1');
    await scriptRefusedNamed('S1+S2 stamp on both', sign(await plan(stampSellInputs(), [withState(native(maker, 1_200_000n), stampRoot), withState(order(sellA, 18_000n), stampRoot), held(taker, 12_000n)])), '0:1');
    // Attack A2 / P1 / P2: hidden XPI payout with an extra branch and extra path (passes exclusive_branch alone, invisible to Vase).
    const hiddenXpiOutputs = payout => [payout, order(sellA, 18_000n), held(taker, 12_000n)];
    await scriptRefusedNamed(
      'P1 XPI payout [maker, taker] paths [[0],[0,1]]',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], hiddenXpiOutputs({
        flags: 0, value: 1_200_000n, branches: [maker.policy.root, taker.policy.root], paths: [[0], [0, 1]],
      }))),
      '0:1',
    );
    await scriptRefusedNamed(
      'P1b XPI payout [taker, maker] paths [[0,1],[1]]',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], hiddenXpiOutputs({
        flags: 0, value: 1_200_000n, branches: [taker.policy.root, maker.policy.root], paths: [[0, 1], [1]],
      }))),
      '0:1',
    );
    await scriptRefusedNamed(
      'P1c XPI payout [maker, taker, junk] paths [[0],[0,1],[0,2]]',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], hiddenXpiOutputs({
        flags: 0, value: 1_200_000n, branches: [maker.policy.root, taker.policy.root, JUNK_ROOT], paths: [[0], [0, 1], [0, 2]],
      }))),
      '0:1',
    );
    await scriptRefusedNamed(
      'P1d XPI payout [maker, junk] single path [[0]] (unused extra branch)',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], hiddenXpiOutputs({
        flags: 0, value: 1_200_000n, branches: [maker.policy.root, JUNK_ROOT], paths: [[0]],
      }))),
      '0:1',
    );
    await scriptRefusedNamed(
      'P1e XPI payout [junk, maker] single path [[1]] (unused branch at slot 0)',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], hiddenXpiOutputs({
        flags: 0, value: 1_200_000n, branches: [JUNK_ROOT, maker.policy.root], paths: [[1]],
      }))),
      '0:1',
    );
    await scriptRefusedNamed(
      'P1f XPI payout 4-branch 6-path max consensus shape',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], hiddenXpiOutputs({
        flags: 0,
        value: 1_200_000n,
        branches: [maker.policy.root, taker.policy.root, JUNK_ROOT, JUNK_ROOT_2],
        paths: [[0], [0, 1], [0, 1, 2], [0, 1, 2, 3], [0, 2], [0, 3]],
      }))),
      '0:1',
    );
    await scriptRefusedNamed(
      'P1g XPI payout [taker, maker, junk] paths [[0,1],[1],[1,2]]',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], hiddenXpiOutputs({
        flags: 0, value: 1_200_000n, branches: [taker.policy.root, maker.policy.root, JUNK_ROOT], paths: [[0, 1], [1], [1, 2]],
      }))),
      '0:1',
    );
    await scriptRefusedNamed(
      'P2 XPI payout [maker, junk] paths [[0],[0,1]]',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], hiddenXpiOutputs({
        flags: 0, value: 1_200_000n, branches: [maker.policy.root, JUNK_ROOT], paths: [[0], [0, 1]],
      }))),
      '0:1',
    );
    // Attack P2-full: full fill (no remainder) with hidden extra-path or unused-branch XPI payout.
    await scriptRefusedNamed(
      'P2-full XPI full-fill [maker, junk] paths [[0],[0,1]]',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 30_000n), own(taker, fees[0])], [
        { flags: 0, value: 3_000_000n, branches: [maker.policy.root, JUNK_ROOT], paths: [[0], [0, 1]] },
        held(taker, 30_000n),
      ])),
      '0:1',
    );
    await scriptRefusedNamed(
      'P2-full-unused XPI full-fill [maker, junk] single path [[0]]',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 30_000n), own(taker, fees[0])], [
        { flags: 0, value: 3_000_000n, branches: [maker.policy.root, JUNK_ROOT], paths: [[0]] },
        held(taker, 30_000n),
      ])),
      '0:1',
    );
    // Attack P2c: fee coin at input 0, order at input 1, hidden XPI payout at output 2.
    await scriptRefusedNamed(
      'P2c fee at input 0, order at input 1 hidden XPI payout at output 2',
      sign(await plan([
        own(taker, fees[0]),
        fillAt(sellA, coinAt(listed, listPlan, 0), 12_000n, 1),
      ], [
        held(taker, 12_000n),
        native(taker, 10_000n),
        { flags: 0, value: 1_200_000n, branches: [maker.policy.root, taker.policy.root], paths: [[0], [0, 1]] },
        order(sellA, 18_000n),
      ])),
      '1:1',
    );
    // Attack P2b: second order in a two-order sweep given a hidden extra-path XPI payout at output 2.
    await scriptRefusedNamed(
      'P2b sweep order 1 hidden XPI payout',
      sign(await plan([
        fillAt(sellA, coinAt(listed, listPlan, 1), 20_000n, 0),
        fillAt(sellB, coinAt(listed, listPlan, 2), 15_000n, 1),
        own(taker, fees[0]),
      ], [
        native(maker, 2_000_000n),
        held(taker, 20_000n),
        { flags: 0, value: 1_800_000n, branches: [maker.policy.root, JUNK_ROOT], paths: [[0], [0, 1]] },
        order(sellB, 5_000n),
        held(taker, 15_000n),
      ])),
      '1:1',
    );
    // Attack P5: remainder carrying an extra branch and extra path.
    await scriptRefusedNamed(
      'P5 remainder extra path',
      sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], [
        native(maker, 1_200_000n),
        { flags: 1, value: 18_000n, tokenId, branches: [R, sellA.policy.root, taker.policy.root], paths: [[0, 1], [0, 1, 2]] },
        held(taker, 12_000n),
      ])),
      '0:1',
    );
    const partialPlan = await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees.shift())], partialOutputs(1_200_000n));
    const partial = sign(partialPlan);
    await mine(partial);
    await assertChronikOutputShape(chronik, maker.policy.root, partial.txid, 0, {
      flags: 0, value: 1_200_000n, hasToken: false, tokenId: NONE, branches: [maker.policy.root], paths: [[0]],
    });
    // Maker spends the mined honest XPI payout through a normal single-path wallet spend.
    await mine(sign(await plan([own(maker, coinAt(partial, partialPlan, 0)), own(taker, fees.shift())], [native(maker, 1_200_000n)])));

    // The remainder is filled again, completely, at input 1 (after a fee input at 0); payout sits at output 2.
    const refillPlan = await plan([
      own(taker, fees.shift()),
      fillAt(sellA, coinAt(partial, partialPlan, 1), 18_000n, 1),
    ], [held(taker, 18_000n), native(taker, 10_000n), native(maker, 1_800_000n)]);
    const refilled = sign(refillPlan);
    await mine(refilled);
    await assertChronikOutputShape(chronik, maker.policy.root, refilled.txid, 2, {
      flags: 0, value: 1_800_000n, hasToken: false, tokenId: NONE, branches: [maker.policy.root], paths: [[0]],
    });

    // Two orders swept in one transaction: order i pays at 2i; the fee input and change follow.
    const sweepPlan = await plan([
      fillAt(sellA, coinAt(listed, listPlan, 1), 20_000n, 0),
      fillAt(sellB, coinAt(listed, listPlan, 2), 15_000n, 1),
      own(taker, fees.shift()),
    ], [native(maker, 2_000_000n), held(taker, 20_000n), native(maker, 1_800_000n), order(sellB, 5_000n), held(taker, 15_000n)]);
    const sweep = sign(sweepPlan);
    await mine(sweep);

    // Cancel: the maker cancels the remaining 5,000 tokens of sellB cleanly.
    const cancelPlan = prepareTransactionCall({
      ...await quotedIntent(taker.target),
      inputs: [
        spend(coinAt(sweep, sweepPlan, 3), call(rules, 'transfer'), call(sellB, 'cancel', { maker_sig: null })),
        own(maker, makerXpi),
      ],
      outputs: [held(maker, 5_000n)],
      change: { output: native(maker, 0n) },
    });
    const cancelled = sign(cancelPlan, w => (w.methodName === 'cancel' ? makerScalar : signerFor.get(w.artifact.policy.root)));
    await mine(cancelled);
    makerXpi = coinAt(cancelled, cancelPlan, 1);

    // Buy orders: one for the standard-rules token ([R, maker]), one for the rule-less token ([maker]).
    const buy = std('std/defi/indexed-limit-order', {
      maker: makerKey, maker_payout: maker.policy.root, quote_token: tokenId, quote_rules: R,
      price_num: 1n, price_den: 100n, min_fill: 10_000n,
    });
    const buyFree = std('std/defi/indexed-limit-order', {
      maker: makerKey, maker_payout: maker.policy.root, quote_token: freeTokenId, quote_rules: NONE,
      price_num: 1n, price_den: 100n, min_fill: 10_000n,
    });
    const bidPlan = prepareTransactionCall({
      ...await quotedIntent(taker.target),
      inputs: [own(maker, makerXpi)],
      outputs: [native(buy, 3_000_000n), native(buyFree, 3_000_000n)],
      change: { output: native(maker, 0n) },
    });
    const bid = sign(bidPlan);
    await mine(bid);
    makerXpi = coinAt(bid, bidPlan, 2);
    const buyFill = (at, amount, artifact = buy) => spend(at, call(artifact, 'fill', { fill_amount: amount, payout_idx: 0n, remainder_idx: 1n }));
    const buyOutputs = payout => [payout, native(buy, 2_000_000n), held(taker, 90_000n)];
    const buyInputs = () => [buyFill(coinAt(bid, bidPlan, 0), 1_000_000n), own(taker, takerTokens), own(taker, fees[0])];
    // Attack B3: standard-rules token payout marked burn.
    await scriptRefusedNamed(
      'B3 burn standard token payout',
      sign(await plan(buyInputs(), buyOutputs({ flags: 3, value: 10_000n, tokenId, branches: [R, maker.policy.root], paths: [] }))),
      '0:0', '1:0',
    );
    // Attack: the maker's token paid to [R, maker, extra] with a second path the taker can spend.
    const extra = { flags: 1, value: 10_000n, tokenId, branches: [R, maker.policy.root, taker.policy.root], paths: [[0, 1], [0, 2]] };
    await scriptRefused(sign(await plan(buyInputs(), buyOutputs(extra))), '0:0');
    // Attack P4: [R, maker, extra] with paths [[0, 1], [0, 1, 2]].
    await scriptRefusedNamed('P4 standard token extra path', sign(await plan(buyInputs(), buyOutputs({ ...extra, paths: [[0, 1], [0, 1, 2]] }))), '0:0');
    // Attack: [R, maker, extra] on the single path [0, 1, 2]; only the branch count refuses it.
    const thirdBranch = { ...extra, paths: [[0, 1, 2]] };
    await scriptRefused(sign(await plan(buyInputs(), buyOutputs(thirdBranch))), '0:0');
    // Attack P4b/P4c/P4d: swapped branch order [maker, R], solo R path, or solo maker path.
    await scriptRefusedNamed('P4b swapped [maker, R]', sign(await plan(buyInputs(), buyOutputs({
      flags: 1, value: 10_000n, tokenId, branches: [maker.policy.root, R], paths: [[0, 1]],
    }))), '0:0');
    await scriptRefusedNamed('P4c solo R path [[0],[0,1]]', sign(await plan(buyInputs(), buyOutputs({
      flags: 1, value: 10_000n, tokenId, branches: [R, maker.policy.root], paths: [[0], [0, 1]],
    }))), '0:0', '1:0');
    await scriptRefusedNamed('P4d solo maker path [[0,1],[1]]', sign(await plan(buyInputs(), buyOutputs({
      flags: 1, value: 10_000n, tokenId, branches: [R, maker.policy.root], paths: [[0, 1], [1]],
    }))), '0:0', '1:0');
    // No path-count attack exists: consensus requires strictly ordered, distinct paths, so with two
    // branches that every path must require, [[0, 1]] is the only layout the node will decode.
    // Attack: the old payout shape, the token under the maker's branch alone.
    await scriptRefused(sign(await plan(buyInputs(), buyOutputs({ flags: 1, value: 10_000n, tokenId, branches: [maker.policy.root], paths: [[0]] }))), '0:0', '1:0');
    // Attack O22: state-stamping the maker's token payout or the remaining XPI buy order.
    const stampBuyInputs = () => [buyFill(coinAt(bid, bidPlan, 0), 1_000_000n), own(taker, takerTokens), stampSpend(stampCoin), own(taker, fees[0])];
    await scriptRefused(sign(await plan(stampBuyInputs(), buyOutputs(withState(held(maker, 10_000n), stampRoot)))), '0:0');
    await scriptRefused(sign(await plan(stampBuyInputs(), [held(maker, 10_000n), withState(native(buy, 2_000_000n), stampRoot), held(taker, 90_000n)])), '0:0');
    const boughtPlan = await plan(buyInputs(), buyOutputs(held(maker, 10_000n)));
    fees.shift();
    const bought = sign(boughtPlan);
    await mine(bought);
    await assertChronikOutputShape(chronik, maker.policy.root, bought.txid, 0, {
      flags: 1, value: 10_000n, hasToken: true, tokenId, branches: [R, maker.policy.root], paths: [[0, 1]],
    });
    // Maker spends the mined honest standard-rules token payout cleanly.
    await mine(sign(await plan([own(maker, coinAt(bought, boughtPlan, 0)), own(taker, fees.shift())], [held(maker, 10_000n)])));
    takerTokens = coinAt(bought, boughtPlan, 2);
    const restPlan = await plan([buyFill(coinAt(bought, boughtPlan, 1), 2_000_000n), own(taker, takerTokens), own(taker, fees.shift())],
      [held(maker, 20_000n), held(taker, 70_000n)]);
    await mine(sign(restPlan));

    // Rule-less token buy order (quote_rules = NONE): attack P3 variants, then honest fill and cancel.
    const buyFillAt = (at, amount, index, artifact = buyFree) => spend(at, call(artifact, 'fill', {
      fill_amount: amount, payout_idx: 2n * BigInt(index), remainder_idx: 2n * BigInt(index) + 1n,
    }));
    const buyFreeInputs = () => [buyFill(coinAt(bid, bidPlan, 1), 1_000_000n, buyFree), own(taker, takerFreeTokens), own(taker, fees[0])];
    const buyFreeOutputs = payout => [payout, native(buyFree, 2_000_000n), bare(freeTokenId, taker, 90_000n)];
    await scriptRefusedNamed(
      'P3 rule-less token payout [maker, taker] paths [[0],[0,1]]',
      sign(await plan(buyFreeInputs(), buyFreeOutputs({
        flags: 1, value: 10_000n, tokenId: freeTokenId, branches: [maker.policy.root, taker.policy.root], paths: [[0], [0, 1]],
      }))),
      '0:0',
    );
    await scriptRefusedNamed(
      'P3b rule-less token payout [taker, maker] paths [[0,1],[1]]',
      sign(await plan(buyFreeInputs(), buyFreeOutputs({
        flags: 1, value: 10_000n, tokenId: freeTokenId, branches: [taker.policy.root, maker.policy.root], paths: [[0, 1], [1]],
      }))),
      '0:0',
    );
    await scriptRefusedNamed(
      'P3c rule-less token payout [maker, junk] paths [[0],[0,1]]',
      sign(await plan(buyFreeInputs(), buyFreeOutputs({
        flags: 1, value: 10_000n, tokenId: freeTokenId, branches: [maker.policy.root, JUNK_ROOT], paths: [[0], [0, 1]],
      }))),
      '0:0',
    );
    await scriptRefusedNamed(
      'P3d rule-less token payout [maker, junk] single path [[0]] (unused extra branch)',
      sign(await plan(buyFreeInputs(), buyFreeOutputs({
        flags: 1, value: 10_000n, tokenId: freeTokenId, branches: [maker.policy.root, JUNK_ROOT], paths: [[0]],
      }))),
      '0:0',
    );
    await scriptRefusedNamed(
      'P3e rule-less token payout 4-branch 6-path max consensus shape',
      sign(await plan(buyFreeInputs(), buyFreeOutputs({
        flags: 1,
        value: 10_000n,
        tokenId: freeTokenId,
        branches: [maker.policy.root, taker.policy.root, JUNK_ROOT, JUNK_ROOT_2],
        paths: [[0], [0, 1], [0, 1, 2], [0, 1, 2, 3], [0, 2], [0, 3]],
      }))),
      '0:0',
    );
    await scriptRefusedNamed(
      'P3-full rule-less token full-fill [maker, taker] paths [[0],[0,1]]',
      sign(await plan([buyFill(coinAt(bid, bidPlan, 1), 3_000_000n, buyFree), own(taker, takerFreeTokens), own(taker, fees[0])], [
        { flags: 1, value: 30_000n, tokenId: freeTokenId, branches: [maker.policy.root, taker.policy.root], paths: [[0], [0, 1]] },
        bare(freeTokenId, taker, 70_000n),
      ])),
      '0:0',
    );
    await scriptRefusedNamed(
      'P3f rule-less token buy order at input 1 hidden payout at output 2',
      sign(await plan([
        own(taker, takerFreeTokens),
        buyFillAt(coinAt(bid, bidPlan, 1), 1_000_000n, 1, buyFree),
        own(taker, fees[0]),
      ], [
        bare(freeTokenId, taker, 90_000n),
        native(taker, 10_000n),
        { flags: 1, value: 10_000n, tokenId: freeTokenId, branches: [maker.policy.root, taker.policy.root], paths: [[0], [0, 1]] },
        native(buyFree, 2_000_000n),
      ])),
      '1:0',
    );
    await scriptRefusedNamed(
      'P3-burn rule-less token payout marked burn',
      sign(await plan(buyFreeInputs(), buyFreeOutputs({
        flags: 3, value: 10_000n, tokenId: freeTokenId, branches: [maker.policy.root], paths: [],
      }))),
      '0:0',
    );
    const stampBuyFreeInputs = () => [buyFill(coinAt(bid, bidPlan, 1), 1_000_000n, buyFree), own(taker, takerFreeTokens), stampSpend(stampCoin), own(taker, fees[0])];
    await scriptRefusedNamed(
      'P3-stamp rule-less token payout with HAS_STATE',
      sign(await plan(stampBuyFreeInputs(), buyFreeOutputs(withState(bare(freeTokenId, maker, 10_000n), stampRoot)))),
      '0:0',
    );
    const boughtFreePlan = await plan(buyFreeInputs(), buyFreeOutputs(bare(freeTokenId, maker, 10_000n)));
    fees.shift();
    const boughtFree = sign(boughtFreePlan);
    await mine(boughtFree);
    await assertChronikOutputShape(chronik, maker.policy.root, boughtFree.txid, 0, {
      flags: 1, value: 10_000n, hasToken: true, tokenId: freeTokenId, branches: [maker.policy.root], paths: [[0]],
    });
    // Maker spends the mined honest rule-less token payout cleanly.
    await mine(sign(await plan([own(maker, coinAt(boughtFree, boughtFreePlan, 0)), own(taker, fees.shift())], [bare(freeTokenId, maker, 10_000n)])));
    takerFreeTokens = coinAt(boughtFree, boughtFreePlan, 2);
    assert.equal(takerFreeTokens.coin.value, 90_000n);
    const cancelBuyFreePlan = prepareTransactionCall({
      ...await quotedIntent(taker.target),
      inputs: [
        spend(coinAt(boughtFree, boughtFreePlan, 1), call(buyFree, 'cancel', { maker_sig: null })),
        own(maker, makerXpi),
      ],
      outputs: [native(maker, 2_000_000n)],
      change: { output: native(maker, 0n) },
    });
    const cancelledBuyFree = sign(cancelBuyFreePlan, w => (w.methodName === 'cancel' ? makerScalar : signerFor.get(w.artifact.policy.root)));
    await mine(cancelledBuyFree);

    // HTLC: exactly 32-byte SHA-256 preimages; refund by median time past.
    const p32 = sha256(utf8('std regtest htlc secret'));
    const p31 = p32.slice(0, 31);
    const p33 = Uint8Array.of(...p32, 7);
    const { mediantime } = await rpc('getblockchaininfo');
    const refundTime = BigInt(mediantime) + 600n;
    const htlc = preimage => std('std/custody/htlc', {
      recipient: takerKey, refund_key: makerKey, secret_hash: hex(sha256(preimage)), refund_time: refundTime,
    });
    const [h32, h31, h33] = [htlc(p32), htlc(p31), htlc(p33)];
    const lockPlan = await plan([own(taker, fees.shift())],
      [native(h32, 1_000_000n), native(h32, 1_000_000n), native(h31, 1_000_000n), native(h33, 1_000_000n)]);
    const locked = sign(lockPlan);
    await mine(locked);
    let quote = await quotedIntent(taker.target);
    const htlcKey = w => (w.methodName === 'claim' ? takerScalar : makerScalar);
    const claim = (artifact, index, preimage) => sign(prepareTransactionCall({
      ...quote, inputs: [spend(coinAt(locked, lockPlan, index), call(artifact, 'claim', { sig: null, preimage }))],
      outputs: [native(taker, 900_000n)],
    }), htlcKey);
    // The artifact types the preimage as Bytes32, so the client refuses another length. To show
    // that the script refuses it too, sign a claim and swap the length-prefixed witness value on
    // the wire (signatures commit to the scripts, not to the witness values).
    const withPreimage = (final, preimage) => {
      const wire = hex(final.wire);
      const honest = '20' + hex(p32);
      assert.equal(wire.split(honest).length, 2, 'the preimage appears once on the wire');
      const swapped = preimage.length.toString(16).padStart(2, '0') + hex(preimage);
      return { ...final, wire: unhex(wire.replace(honest, swapped)) };
    };
    const refund = (index, lockValue) => sign(prepareTransactionCall({
      ...quote, lock: (lockValue << 8n) | 2n,
      inputs: [spend(coinAt(locked, lockPlan, index), call(h32, 'refund', { sig: null }))],
      outputs: [native(maker, 900_000n)],
    }), htlcKey);
    assert.throws(() => claim(h31, 2, p31), /Bytes32 length/);
    await scriptRefused(withPreimage(claim(h31, 2, p32), p31), '0:0');
    await scriptRefused(withPreimage(claim(h33, 3, p32), p33), '0:0');
    await refused(refund(1, refundTime), /bad-txns-nonfinal/);
    await mine(claim(h32, 0, p32));

    // Move median time past beyond the refund time, then refund.
    await rpc('setmocktime', Number(refundTime) + 60);
    await rpc('generatetoaddress', 12, address);
    assert.ok(BigInt((await rpc('getblockchaininfo')).mediantime) >= refundTime);
    quote = await quotedIntent(taker.target);
    await scriptRefused(refund(1, refundTime - 1n), '0:0');
    await mine(refund(1, refundTime));
  }),
);

test('std royalty transfer rules refuse hidden extra-path royalty payouts on regtest lotusd',
  { skip: skipWithoutNode, timeout: 300_000 },
  async () => withRegtest(async (rpc, chronikUrl) => {
    const { sdk, chain, chronik, quotedIntent, check, mine: mineTo } = await openRegtestChain(rpc, chronikUrl);
    const taker = wallet(takerKey);
    const maker = wallet(makerKey);
    const stamp = stamper(takerKey);
    const stampRoot = hex(stateHash([unhex('02'.repeat(16))]));
    const royaltyRules = std('std/nft/royalty-transfer-rules', {
      creator: makerKey,
      creator_wallet: maker.policy.root,
      min_royalty_xpi: 100_000n,
    });
    const RR = royaltyRules.policy.root;
    const address = sdk.encodeLotusAddress(chain, 0, unhex(taker.policy.root));
    const mine = final => mineTo(final, address);
    const signerFor = new Map([
      [taker.policy.root, takerScalar],
      [maker.policy.root, makerScalar],
      [stamp.policy.root, takerScalar],
      [RR, makerScalar],
    ]);
    function sign(plan) {
      return finalizeTransactionCall(plan, Object.fromEntries(plan.requests.map(request => {
        const input = plan.intent.inputs[request.inputIndex];
        const witness = input.kind === 'mint' ? input : input.witnesses[request.witnessIndex];
        const scalar = signerFor.get(witness.artifact.policy.root);
        assert.ok(scalar, `no test key for ${witness.methodName}`);
        return [request.key, schnorr.sign(unhex(request.digest), scalar, new Uint8Array(32))];
      })));
    }
    async function scriptRefusedNamed(label, final, ...failing) {
      const { vm, mempool } = await check(final);
      assert.equal(
        mempool.allowed,
        false,
        `${label}: expected node to refuse tx, got mempool.allowed=${mempool.allowed} (${JSON.stringify(mempool)})`,
      );
      assert.match(mempool['reject-reason'], /mandatory-script-verify/, `${label}: ${JSON.stringify(mempool)}`);
      assert.equal(vm.valid, false, `${label}: ${JSON.stringify(vm)}`);
      const invalid = vm.invocations.filter(run => run.status !== 'success').map(run => `${run.input}:${run.witness}`);
      assert.deepEqual(invalid, failing, `${label}: ${JSON.stringify(vm.invocations)}`);
    }
    const plan = async (inputs, outputs, extra = {}) => prepareTransactionCall({
      ...await quotedIntent(taker.target), inputs, outputs, change: { output: native(taker, 0n) }, ...extra,
    });
    const native = (owner, value) => ({ flags: 0, value, branches: [owner.policy.root], paths: [[0]] });
    const withState = (output, stateRoot) => ({ ...output, flags: output.flags | 4, stateRoot });
    const coinAt = (final, prepared, index) => ({ txid: final.txid, index, coin: prepared.intent.outputs[index] });
    const call = (artifact, methodName, args = {}) => ({ artifact, methodName, args });
    const spend = ({ txid, index, coin }, ...witnesses) => ({
      kind: 'spend', prevTxid: txid, prevIndex: index, sequence: sdk.LOTUS_SEQUENCE_FINAL, coin, pathIndex: 0, witnesses,
    });
    const ownNative = (owner, at) => spend(at, call(owner, 'spend', { signature: null }));
    const stampSpend = at => spend(at, call(stamp, 'stamp', { signature: null, root: unhex(stampRoot) }));

    const [firstBlock] = await rpc('generatetoaddress', coinbaseMaturity + 1, address);
    const [{ transaction: coinbase }] = sdk.decodeLotusBlock(chain, unhex(await rpc('getblock', firstBlock, 0))).transactions;
    const reward = coinbase.outputs[0].value;
    const unit = reward / 20n;
    const coinbaseCoin = { txid: hex(sdk.lotusTransactionIdentities(chain, coinbase).txid), index: 0, coin: native(taker, reward) };
    const fundPlan = await plan([ownNative(taker, coinbaseCoin)], [
      native(stamp, unit),
      native(taker, unit),
      ...Array.from({ length: 14 }, () => native(taker, unit)),
    ]);
    const fund = sign(fundPlan);
    await mine(fund);
    const stampCoin = coinAt(fund, fundPlan, 0);
    const seedCoin = coinAt(fund, fundPlan, 1);
    const fees = Array.from({ length: 14 }, (_, i) => coinAt(fund, fundPlan, i + 2));

    const freeToken = freeTokenContract();
    const freeTokenId = freeToken.policy.root;
    const batchMeta = hex(sha256(utf8('std regtest royalty batch token')));
    const batchToken = std('std/tokens/lrc20', { issuer: makerKey, metadata_hash: batchMeta, transfer_rules: RR });
    const batchTokenId = batchToken.policy.root;
    signerFor.set(batchTokenId, makerScalar);

    const nftMeta = hex(sha256(utf8('std regtest royalty nft')));
    const nft = std('std/nft/unique-nft', {
      seed_txid: fund.txid,
      seed_vout: 1n,
      metadata_hash: nftMeta,
      transfer_rules: RR,
    });
    const nftId = nft.policy.root;
    const nftHeld = owner => ({ flags: 1, value: 1n, tokenId: nftId, branches: [RR, owner.policy.root], paths: [[0, 1]] });
    const batchHeld = (owner, value) => ({ flags: 1, value, tokenId: batchTokenId, branches: [RR, owner.policy.root], paths: [[0, 1]] });
    const bareFree = (owner, value) => ({ flags: 1, value, tokenId: freeTokenId, branches: [owner.policy.root], paths: [[0]] });
    const mintPlan = await plan(
      [
        ownNative(taker, seedCoin),
        { kind: 'mint', ...call(nft, 'mint', { commitment: unhex(nftMeta) }) },
        { kind: 'mint', ...call(freeToken, 'issue') },
        { kind: 'mint', ...call(batchToken, 'issue', { commitment: unhex(batchMeta), signature: null }) },
      ],
      [nftHeld(taker), bareFree(taker, 200_000n), batchHeld(taker, 10n), batchHeld(taker, 10n)],
    );
    const minted = sign(mintPlan);
    await mine(minted);
    const nftCoin = coinAt(minted, mintPlan, 0);
    const freeCoin = coinAt(minted, mintPlan, 1);
    const batchCoinA = coinAt(minted, mintPlan, 2);
    const batchCoinB = coinAt(minted, mintPlan, 3);

    const royaltyTransfer = async (royaltyOutput, extraInputs = [], feeCoin = fees[0]) => plan(
      [
        spend(nftCoin, call(royaltyRules, 'transfer_with_royalty'), call(taker, 'spend', { signature: null })),
        ...extraInputs,
        ownNative(taker, feeCoin),
      ],
      [nftHeld(taker), ...(Array.isArray(royaltyOutput) ? royaltyOutput : [royaltyOutput])],
    );

    // Attacks: hidden extra-path, unused-branch, split, token-for-XPI, state-stamped, and burn royalty outputs must all be refused.
    await scriptRefusedNamed(
      'R1 royalty XPI payout [maker, taker] paths [[0],[0,1]]',
      sign(await royaltyTransfer({ flags: 0, value: 100_000n, branches: [maker.policy.root, taker.policy.root], paths: [[0], [0, 1]] })),
      '0:0',
    );
    await scriptRefusedNamed(
      'R1b royalty XPI payout [maker, junk] single path [[0]] (unused extra branch)',
      sign(await royaltyTransfer({ flags: 0, value: 100_000n, branches: [maker.policy.root, JUNK_ROOT], paths: [[0]] })),
      '0:0',
    );
    await scriptRefusedNamed(
      'R1c royalty XPI payout [junk, maker] single path [[1]] (unused branch at slot 0)',
      sign(await royaltyTransfer({ flags: 0, value: 100_000n, branches: [JUNK_ROOT, maker.policy.root], paths: [[1]] })),
      '0:0',
    );
    await scriptRefusedNamed(
      'R1d royalty XPI payout 4-branch 6-path max consensus shape',
      sign(await royaltyTransfer({
        flags: 0,
        value: 100_000n,
        branches: [maker.policy.root, taker.policy.root, JUNK_ROOT, JUNK_ROOT_2],
        paths: [[0], [0, 1], [0, 1, 2], [0, 1, 2, 3], [0, 2], [0, 3]],
      })),
      '0:0',
    );
    await scriptRefusedNamed(
      'R2 royalty XPI payout [taker, maker] paths [[0,1],[1]]',
      sign(await royaltyTransfer({ flags: 0, value: 100_000n, branches: [taker.policy.root, maker.policy.root], paths: [[0, 1], [1]] })),
      '0:0',
    );
    await scriptRefusedNamed(
      'R3 royalty XPI payout [maker, junk] paths [[0],[0,1]]',
      sign(await royaltyTransfer({ flags: 0, value: 100_000n, branches: [maker.policy.root, JUNK_ROOT], paths: [[0], [0, 1]] })),
      '0:0',
    );
    await scriptRefusedNamed(
      'R4 royalty XPI payout with HAS_STATE',
      sign(await royaltyTransfer(withState(native(maker, 100_000n), stampRoot), [stampSpend(stampCoin)])),
      '0:0',
    );
    await scriptRefusedNamed(
      'R5 royalty XPI payout marked burn',
      sign(await royaltyTransfer({ flags: 2, value: 100_000n, branches: [maker.policy.root], paths: [] })),
      '0:0',
    );
    await scriptRefusedNamed(
      'R6 split royalty (50k honest + 50k hidden extra-path)',
      sign(await royaltyTransfer([
        native(maker, 50_000n),
        { flags: 0, value: 50_000n, branches: [maker.policy.root, taker.policy.root], paths: [[0], [0, 1]] },
      ])),
      '0:0',
    );
    await scriptRefusedNamed(
      'R7 rule-less token masquerading as XPI royalty (flags == 1)',
      sign(await royaltyTransfer([bareFree(maker, 100_000n), bareFree(taker, 100_000n)], [ownNative(taker, freeCoin)])),
      '0:0',
    );
    // Attack R8: two royalty-bearing inputs in one tx (same_in == 2, needs 200k): 100k honest + 100k hidden must be refused.
    await scriptRefusedNamed(
      'R8 two-input royalty batch (100k honest + 100k hidden extra-path)',
      sign(await plan([
        spend(batchCoinA, call(royaltyRules, 'transfer_with_royalty'), call(taker, 'spend', { signature: null })),
        spend(batchCoinB, call(royaltyRules, 'transfer_with_royalty'), call(taker, 'spend', { signature: null })),
        ownNative(taker, fees[0]),
      ], [
        batchHeld(taker, 20n),
        native(maker, 100_000n),
        { flags: 0, value: 100_000n, branches: [maker.policy.root, taker.policy.root], paths: [[0], [0, 1]] },
      ])),
      '0:0', '1:0',
    );

    // Attack R9: two different tokens under the same royalty rules (as one-of-one NFTs of one creator are) owe two royalties.
    const twoTokens = async royalty => sign(await plan([
      spend(nftCoin, call(royaltyRules, 'transfer_with_royalty'), call(taker, 'spend', { signature: null })),
      spend(batchCoinA, call(royaltyRules, 'transfer_with_royalty'), call(taker, 'spend', { signature: null })),
      ownNative(taker, fees[0]),
    ], [nftHeld(taker), batchHeld(taker, 10n), native(maker, royalty)]));
    await scriptRefusedNamed('R9 two tokens, one royalty', await twoTokens(100_000n), '0:0', '1:0');
    await scriptRefusedNamed('R9b two tokens, one atom short of two royalties', await twoTokens(199_999n), '0:0', '1:0');
    const twoRoyalties = await check(await twoTokens(200_000n));
    assert.equal(twoRoyalties.mempool.allowed, true, `R9c two tokens, two royalties: ${JSON.stringify(twoRoyalties.mempool)}`);

    // Honest two-input batch royalty transfer (200k honest XPI) mines cleanly and is Vase-visible.
    const batchHonestPlan = await plan([
      spend(batchCoinA, call(royaltyRules, 'transfer_with_royalty'), call(taker, 'spend', { signature: null })),
      spend(batchCoinB, call(royaltyRules, 'transfer_with_royalty'), call(taker, 'spend', { signature: null })),
      ownNative(taker, fees.shift()),
    ], [batchHeld(taker, 20n), native(maker, 200_000n)]);
    const batchHonest = sign(batchHonestPlan);
    await mine(batchHonest);
    await assertChronikOutputShape(chronik, maker.policy.root, batchHonest.txid, 1, {
      flags: 0, value: 200_000n, hasToken: false, tokenId: NONE, branches: [maker.policy.root], paths: [[0]],
    });

    // Honest royalty transfer mines cleanly, produces a Vase-visible single-branch single-path XPI output, and maker spends it.
    const honestPlan = await royaltyTransfer(native(maker, 100_000n), [], fees.shift());
    const honest = sign(honestPlan);
    await mine(honest);
    await assertChronikOutputShape(chronik, maker.policy.root, honest.txid, 1, {
      flags: 0, value: 100_000n, hasToken: false, tokenId: NONE, branches: [maker.policy.root], paths: [[0]],
    });
    await mine(sign(await plan([ownNative(maker, coinAt(honest, honestPlan, 1)), ownNative(taker, fees.shift())], [native(maker, 100_000n)])));

    // Honest creator-exempt transfer still mines cleanly without royalty.
    const exemptPlan = await plan(
      [
        spend(
          coinAt(honest, honestPlan, 0),
          call(royaltyRules, 'creator_exempt_transfer', { creator_sig: null }),
          call(taker, 'spend', { signature: null }),
        ),
        ownNative(taker, fees.shift()),
      ],
      [nftHeld(maker)],
    );
    await mine(sign(exemptPlan));

    // The example contracts pay by the same rule: a stranger cannot hide the seller's or beneficiary's payment.
    const gallery = (file, contract, bindings) => compileContract(
      readFileSync(new URL(`../examples/gallery/${file}.lotus`, import.meta.url), 'utf8'),
      { contract, bindings: { [contract]: bindings } },
    );
    const sale = gallery('fixed-price-sale', 'FixedPriceSale', { owner: makerKey, seller: maker.policy.root, price_num: 10n, price_den: 1n });
    const vesting = gallery('vesting', 'LinearVesting', { beneficiary: maker.policy.root, total: 2_000_000n, start: 1n, end: 50n });
    const offerPlan = await plan([ownNative(taker, freeCoin), ownNative(taker, fees.shift())], [bareFree(sale, 200_000n), native(vesting, 2_000_000n)]);
    const offered = sign(offerPlan);
    await mine(offered);
    const hide = output => ({ ...output, branches: [maker.policy.root, JUNK_ROOT], paths: [[0], [0, 1]] });
    const buyAll = async payment => sign(await plan([spend(coinAt(offered, offerPlan, 0), call(sale, 'buy', { tokens: 200_000n })), ownNative(taker, fees[0])],
      [payment, bareFree(taker, 200_000n)]));
    await scriptRefusedNamed('G1 FixedPriceSale hidden payment', await buyAll(hide(native(maker, 2_000_000n))), '0:0');
    await mine(await buyAll(native(maker, 2_000_000n)));
    fees.shift();
    const claimAll = async payment => sign(await plan([spend(coinAt(offered, offerPlan, 1), call(vesting, 'claim', { height: 60n })), ownNative(taker, fees[0])],
      [payment], { lock: (60n << 8n) | 1n }));
    await scriptRefusedNamed('G2 LinearVesting hidden payment', await claimAll(hide(native(maker, 2_000_000n))), '0:0');
    await mine(await claimAll(native(maker, 2_000_000n)));
    fees.shift();

    // One payment never counts for two contracts of one payee, and a worthless token is not a payment.
    const rules2 = std('std/nft/royalty-transfer-rules', { creator: makerKey, creator_wallet: maker.policy.root, min_royalty_xpi: 200_000n });
    const meta2 = hex(sha256(utf8('std regtest second collection')));
    const token2 = std('std/tokens/lrc20', { issuer: makerKey, metadata_hash: meta2, transfer_rules: rules2.policy.root });
    signerFor.set(token2.policy.root, makerScalar);
    const item1 = owner => batchHeld(owner, 1n);
    const item2 = owner => ({ flags: 1, value: 1n, tokenId: token2.policy.root, branches: [rules2.policy.root, owner.policy.root], paths: [[0, 1]] });
    const sale2 = gallery('fixed-price-sale', 'FixedPriceSale', { owner: makerKey, seller: maker.policy.root, price_num: 9n, price_den: 1n });
    const loan = gallery('oracle-liquidation', 'Loan', { feed: JUNK_ROOT, debt: 1_000_000n, lender: maker.policy.root, borrower_key: takerKey });
    signerFor.set(loan.policy.root, takerScalar);
    const pairPlan = await plan([
      ownNative(taker, fees.shift()),
      { kind: 'mint', ...call(batchToken, 'issue', { commitment: unhex(batchMeta), signature: null }) },
      { kind: 'mint', ...call(token2, 'issue', { commitment: unhex(meta2), signature: null }) },
      { kind: 'mint', ...call(freeToken, 'issue') },
    ], [item1(taker), item2(taker), bareFree(sale, 100_000n), bareFree(sale2, 100_000n), bareFree(taker, 1_000_000n), native(loan, 1_000_000n)]);
    const pair = sign(pairPlan);
    await mine(pair);
    const at = index => coinAt(pair, pairPlan, index);

    const royaltyMove = (artifact, index) => spend(at(index), call(artifact, 'transfer_with_royalty'), call(taker, 'spend', { signature: null }));
    const twoCollections = async outputs => sign(await plan([royaltyMove(royaltyRules, 0), royaltyMove(rules2, 1), ownNative(taker, fees[0])], outputs));
    await scriptRefusedNamed('R10 two collections, one royalty', await twoCollections([item1(taker), item2(taker), native(maker, 200_000n)]), '0:0');
    await mine(await twoCollections([item1(taker), native(maker, 100_000n), item2(taker), native(maker, 200_000n)]));
    fees.shift();

    const buyBoth = async outputs => sign(await plan([
      spend(at(2), call(sale, 'buy', { tokens: 100_000n })), spend(at(3), call(sale2, 'buy', { tokens: 100_000n })), ownNative(taker, fees[0]),
    ], outputs));
    await scriptRefusedNamed('G3 two sales, one payment', await buyBoth([native(maker, 1_000_000n), bareFree(taker, 200_000n), native(taker, 10_000n)]), '1:0');
    await mine(await buyBoth([native(maker, 1_000_000n), bareFree(taker, 100_000n), native(maker, 900_000n), bareFree(taker, 100_000n)]));
    fees.shift();

    const repay = async (payment, ...coins) => sign(await plan([spend(at(5), call(loan, 'repay', { signature: null })), ...coins, ownNative(taker, fees[0])], [payment]));
    await scriptRefusedNamed('G4 loan repaid in a worthless token', await repay(bareFree(maker, 1_000_000n), ownNative(taker, at(4))), '0:0');
    await mine(await repay(native(maker, 1_000_000n)));
    fees.shift();

    // Nor is the payee's own money a payment: a stranger pays out the maker's vested coin and calls it their own.
    // These two contracts allow no change output, so the fee coins are spent whole.
    const partial = gallery('limit-order', 'PartialLimitOrder', { quote: NONE, price: 500n, seller: maker.policy.root });
    const allowance = gallery('stateful-allowance', 'StatefulAllowance', { spender: takerKey, recipient: maker.policy.root, per_call: 200_000n, expected_path: '0100' });
    signerFor.set(allowance.policy.root, takerScalar);
    const vested = gallery('vesting', 'LinearVesting', { beneficiary: maker.policy.root, total: 200_000n, start: 1n, end: 50n });
    const budget = (value, left) => ({ flags: 0, value, branches: [allowance.policy.root, hex(sha256(vmNumber(left, 16)))], paths: [[0]] });
    const ownPlan = await plan([ownNative(taker, fees.shift()), { kind: 'mint', ...call(freeToken, 'issue') }], [
      bareFree(partial, 10_000n), budget(1_000_000n, 500_000n), native(vested, 200_000n), native(taker, 700_000n), native(taker, 500_000n),
    ]);
    const owned = sign(ownPlan);
    await mine(owned);
    const ownAt = index => coinAt(owned, ownPlan, index);
    const claimVested = spend(ownAt(2), call(vested, 'claim', { height: 60n }));
    const exact = async (inputs, outputs, extra) => sign(await plan(inputs, outputs, { change: undefined, ...extra }));
    const lock = { lock: (60n << 8n) | 1n };
    const fillPart = spend(ownAt(0), call(partial, 'fill', { sold: 400n, buyer: unhex(taker.policy.root) }));
    const rest = [bareFree(partial, 9_600n), bareFree(taker, 400n)];
    await scriptRefusedNamed("G5 partial order paid with the seller's own vested coin", await exact([claimVested, fillPart, ownNative(taker, ownAt(4))], [native(maker, 200_000n), ...rest], lock), '1:0');
    const allow = spend(ownAt(1), call(allowance, 'spend', { budget: 500_000n, amount: 200_000n, signature: null }));
    await scriptRefusedNamed("G6 allowance paid with the recipient's own vested coin", await exact([claimVested, allow, ownNative(taker, ownAt(4))], [native(maker, 200_000n), budget(800_000n, 300_000n)], lock), '1:0');
    await mine(await exact([fillPart, ownNative(taker, ownAt(3))], [native(maker, 200_000n), ...rest]));
    await mine(await exact([allow, ownNative(taker, ownAt(4))], [budget(800_000n, 300_000n), native(maker, 200_000n)]));
  }),
);
