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
import { stateHash } from '../dist/vm.js';
import { coinbaseMaturity, openRegtestChain, skipWithoutNode, withRegtest } from './lotusd-regtest-harness.mjs';

// Public test vectors, regtest only.
const takerScalar = unhex('00'.repeat(31) + '01');
const makerScalar = unhex('00'.repeat(31) + '02');
const takerKey = hex(schnorr.getPublicKey(takerScalar));
const makerKey = hex(schnorr.getPublicKey(makerScalar));
const NONE = '00'.repeat(32); // No transfer rules; also the token ID of native XPI.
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

test('std limit order and HTLC settle on regtest lotusd, and the node refuses each attack',
  { skip: skipWithoutNode, timeout: 300_000 },
  async () => withRegtest(async (rpc, chronikUrl) => {
    const { sdk, chain, quotedIntent, check, mine: mineTo } = await openRegtestChain(rpc, chronikUrl);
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
    async function refused(final, reason) {
      const { vm, mempool } = await check(final);
      assert.equal(mempool.allowed, false, JSON.stringify(mempool));
      if (reason) assert.match(mempool['reject-reason'], reason, JSON.stringify(mempool));
      return vm;
    }
    // `failing` names the script that must refuse, as input:witness, and only that script.
    async function scriptRefused(final, ...failing) {
      const vm = await refused(final, /mandatory-script-verify/);
      assert.equal(vm.valid, false, JSON.stringify(vm));
      const invalid = vm.invocations.filter(run => run.status !== 'success').map(run => `${run.input}:${run.witness}`);
      assert.deepEqual(invalid, failing, JSON.stringify(vm.invocations));
    }
    const plan = async (inputs, outputs, extra = {}) => prepareTransactionCall({
      ...await quotedIntent(taker.target), inputs, outputs, change: { output: native(taker, 0n) }, ...extra,
    });

    // Coins. A token coin under the standard rules has the branches [R, owner] and the single path [0, 1].
    const native = (owner, value) => ({ flags: 0, value, branches: [owner.policy.root], paths: [[0]] });
    const held = (owner, value) => ({ flags: 1, value, tokenId, branches: [R, owner.policy.root], paths: [[0, 1]] });
    const withState = (output, stateRoot) => ({ ...output, flags: output.flags | 4, stateRoot });
    const coinAt = (final, prepared, index) => ({ txid: final.txid, index, coin: prepared.intent.outputs[index] });
    const call = (artifact, methodName, args = {}) => ({ artifact, methodName, args });
    const spend = ({ txid, index, coin }, ...witnesses) => ({
      kind: 'spend', prevTxid: txid, prevIndex: index, sequence: sdk.LOTUS_SEQUENCE_FINAL, coin, pathIndex: 0, witnesses,
    });
    const own = (owner, at) => spend(at, ...(at.coin.flags & 1 ? [call(rules, 'transfer')] : []), call(owner, 'spend', { signature: null }));
    const stampSpend = at => spend(at, call(stamp, 'stamp', { signature: null, root: unhex(stampRoot) }));

    // Fund: a matured coinbase pays the maker and splits the taker's coins.
    const [firstBlock] = await rpc('generatetoaddress', coinbaseMaturity + 1, address);
    const [{ transaction: coinbase }] = sdk.decodeLotusBlock(chain, unhex(await rpc('getblock', firstBlock, 0))).transactions;
    const reward = coinbase.outputs[0].value;
    const unit = reward / 32n;
    assert.ok(unit > 50_000_000n, `coinbase ${reward} is too small for this suite`);
    const coinbaseCoin = { txid: hex(sdk.lotusTransactionIdentities(chain, coinbase).txid), index: 0, coin: native(taker, reward) };
    const fundPlan = await plan([own(taker, coinbaseCoin)], [
      native(maker, 4n * unit), native(stamp, unit), ...Array.from({ length: 12 }, () => native(taker, unit)),
    ]);
    const fund = sign(fundPlan);
    await mine(fund);
    let makerXpi = coinAt(fund, fundPlan, 0);
    const stampCoin = coinAt(fund, fundPlan, 1);
    const fees = Array.from({ length: 12 }, (_, i) => coinAt(fund, fundPlan, i + 2));

    // Mint a standard-rules token to the maker and the taker.
    const mintPlan = await plan([own(taker, fees.shift()), { kind: 'mint', ...call(token, 'issue', { commitment: unhex(metadata), signature: null }) }],
      [held(maker, 100_000n), held(taker, 100_000n)]);
    const minted = sign(mintPlan);
    await mine(minted);
    const makerTokens = coinAt(minted, mintPlan, 0);
    let takerTokens = coinAt(minted, mintPlan, 1);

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
    const fill = (artifact, at, amount) => spend(at, call(rules, 'transfer'),
      call(artifact, 'fill', { fill_amount: amount, payout_idx: 0n, remainder_idx: 1n }));
    const fillAt = (artifact, at, amount, index) => spend(at, call(rules, 'transfer'),
      call(artifact, 'fill', { fill_amount: amount, payout_idx: 2n * BigInt(index), remainder_idx: 2n * BigInt(index) + 1n }));

    // Partial fill: the taker adds a fee input and takes change; the remainder stays on the order.
    const partialOutputs = paid => [native(maker, paid), order(sellA, 18_000n), held(taker, 12_000n)];
    // Attack: a fill below the price.
    await scriptRefused(sign(await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees[0])], partialOutputs(1_199_999n))), '0:1');
    // Attack O21: state-stamping the maker's XPI payout, the remaining order, or both.
    const stampSellInputs = () => [fill(sellA, coinAt(listed, listPlan, 0), 12_000n), stampSpend(stampCoin), own(taker, fees[0])];
    await scriptRefused(sign(await plan(stampSellInputs(), [withState(native(maker, 1_200_000n), stampRoot), order(sellA, 18_000n), held(taker, 12_000n)])), '0:1');
    await scriptRefused(sign(await plan(stampSellInputs(), [native(maker, 1_200_000n), withState(order(sellA, 18_000n), stampRoot), held(taker, 12_000n)])), '0:1');
    await scriptRefused(sign(await plan(stampSellInputs(), [withState(native(maker, 1_200_000n), stampRoot), withState(order(sellA, 18_000n), stampRoot), held(taker, 12_000n)])), '0:1');
    const partialPlan = await plan([fill(sellA, coinAt(listed, listPlan, 0), 12_000n), own(taker, fees.shift())], partialOutputs(1_200_000n));
    const partial = sign(partialPlan);
    await mine(partial);

    // The remainder is filled again, completely; output 1 is then free for the taker.
    const refillPlan = await plan([fill(sellA, coinAt(partial, partialPlan, 1), 18_000n), own(taker, fees.shift())],
      [native(maker, 1_800_000n), held(taker, 18_000n)]);
    await mine(sign(refillPlan));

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

    // Buy order: the order coin holds XPI under the order alone; the maker is paid the token as [R, maker].
    const buy = std('std/defi/indexed-limit-order', {
      maker: makerKey, maker_payout: maker.policy.root, quote_token: tokenId, quote_rules: R,
      price_num: 1n, price_den: 100n, min_fill: 10_000n,
    });
    const bidPlan = prepareTransactionCall({
      ...await quotedIntent(taker.target),
      inputs: [own(maker, makerXpi)],
      outputs: [native(buy, 3_000_000n)],
      change: { output: native(maker, 0n) },
    });
    const bid = sign(bidPlan);
    await mine(bid);
    const buyFill = (at, amount) => spend(at, call(buy, 'fill', { fill_amount: amount, payout_idx: 0n, remainder_idx: 1n }));
    const buyOutputs = payout => [payout, native(buy, 2_000_000n), held(taker, 90_000n)];
    const buyInputs = () => [buyFill(coinAt(bid, bidPlan, 0), 1_000_000n), own(taker, takerTokens), own(taker, fees[0])];
    // Attack: the maker's token paid to [R, maker, extra] with a second path the taker can spend.
    const extra = { flags: 1, value: 10_000n, tokenId, branches: [R, maker.policy.root, taker.policy.root], paths: [[0, 1], [0, 2]] };
    await scriptRefused(sign(await plan(buyInputs(), buyOutputs(extra))), '0:0');
    // Attack: [R, maker, extra] on the single path [0, 1, 2]; only the branch count refuses it.
    const thirdBranch = { ...extra, paths: [[0, 1, 2]] };
    await scriptRefused(sign(await plan(buyInputs(), buyOutputs(thirdBranch))), '0:0');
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
    takerTokens = coinAt(bought, boughtPlan, 2);
    const restPlan = await plan([buyFill(coinAt(bought, boughtPlan, 1), 2_000_000n), own(taker, takerTokens), own(taker, fees.shift())],
      [held(maker, 20_000n), held(taker, 70_000n)]);
    await mine(sign(restPlan));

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
