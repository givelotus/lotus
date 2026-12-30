import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createServer } from 'vite';
import { LotusProto, CoreProto } from '@givelotus/chronik-client';
import {
  deriveLotusLeadReceiveAddress,
  keyhashPaymentFee,
  keyhashPaymentShape,
  LOTUS_REGTEST as WALLET_REGTEST,
} from '@givelotus/lotus-wallet';
import profiles from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };

const bytes = (fill) => new Uint8Array(32).fill(fill);
const rates = (relayAtomsPerKcu) => ({ relayAtomsPerKcu, floorAtomsPerKcu: relayAtomsPerKcu / 4n, dustLimitAtoms: 546n });
const RATE = rates(8_000n);
// The node's fee for the standard keyhash payment at 8,000 atoms per 1,000 cost units.
const ONE_IN_TWO_OUT = 7_520n; // 940 cost units
const TOKEN = 'ab'.repeat(32);

async function withViteModules(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const chronikMod = await server.ssrLoadModule('/src/lotus-wallet/chronik.ts');
    const chainTypesMod = await server.ssrLoadModule('/src/lotus-wallet/chain-types.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const sdkMod = await server.ssrLoadModule('@givelotus/nakamoto/lotus');
    await fn({ walletMod, chronikMod, chainTypesMod, networkMod, sdkMod });
  } finally {
    await server.close();
  }
}

const coin = (n, value, extra = {}) => ({
  txid: n.toString(16).padStart(2, '0').repeat(32),
  outIdx: 0,
  value,
  origin: 'receive',
  state: 'unspent',
  ...extra,
});

/** A wallet over a stub node: `node.rate` is what `/status` publishes, `node.refuse` the next broadcast answer. */
async function openWallet({ walletMod, chronikMod, networkMod }, coins, seedFill = 17) {
  const checkpoint = { height: 0, hash: '11'.repeat(32) };
  const node = {
    rate: { ...RATE, height: 200 },
    rateReads: 0,
    refuse: undefined,
    broadcasts: [],
    stateOf: async () => 'unknown',
    stored: '',
  };
  let firstAddress = '';
  const indexer = {
    listUnspent: async (root) =>
      root === networkMod.lotusAddressRoot('regtest', firstAddress) ? coins : [],
    hasHistory: async () => false,
    listOutputs: async () => [],
    transactionState: (txid) => node.stateOf(txid),
    broadcast: async (raw) => {
      if (node.refuse !== undefined) {
        const reason = node.refuse;
        node.refuse = undefined;
        throw new chronikMod.LotusBroadcastRefused(reason);
      }
      node.broadcasts.push(raw);
    },
    blockHash: async () => checkpoint.hash,
    tipHeight: async () => 200,
    feeRate: async () => {
      node.rateReads += 1;
      return node.rate;
    },
  };
  const wallet = await walletMod.LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: bytes(seedFill),
    indexer,
    checkpoint,
    storeFor: (address) => {
      firstAddress = address;
      return { load: () => node.stored || undefined, save: (text) => { node.stored = text; } };
    },
  });
  const recipient = { raw: networkMod.lotusKeyhashDestination('regtest', networkMod.lotusXOnlyKey(bytes(99))).address };
  return { wallet, node, recipient, indexer };
}

const chainCoin = (n, value) => ({ txid: n.toString(16).padStart(2, '0').repeat(32), outIdx: 0, value, height: 1, coinbase: false });

async function launchQuote() {
  const vectors = JSON.parse(await readFile(new URL('../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url), 'utf8'));
  assert.equal(vectors.schema, 'lotus/fee-vectors/11');
  return vectors.rate_vectors.find(({ name }) => name === 'regtest-launch-h=101');
}

async function launchRates() {
  const row = await launchQuote();
  return {
    relayAtomsPerKcu: BigInt(row.rate_per_kcu),
    floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
    dustLimitAtoms: BigInt(row.dust_limit_atoms),
  };
}

test('the planners price every candidate at the published rate', async () => {
  await withViteModules(async ({ walletMod, networkMod }) => {
    const { planLotusSend, planLotusOutputs, planLotusMax, LotusInsufficientFundsError } = walletMod;

    // With change: one coin, payment and change. C_tx = 940.
    const withChange = planLotusSend([coin(1, 10_000_000n)], 3_000_000n, RATE);
    assert.equal(withChange.fee, ONE_IN_TWO_OUT);
    assert.equal(withChange.fee, keyhashPaymentFee(1, 2, RATE));
    assert.equal(withChange.change, 10_000_000n - 3_000_000n - ONE_IN_TWO_OUT);
    // The fee follows the rate, not the byte count (287 bytes in every case).
    assert.equal(planLotusSend([coin(1, 10_000_000n)], 3_000_000n, rates(1_000n)).fee, 940n);
    assert.equal(planLotusSend([coin(1, 10_000_000n)], 3_000_000n, rates(20_000n)).fee, 18_800n);

    // Without change: what is left after the one-output fee is below the minimum output.
    const oneOut = keyhashPaymentFee(1, 1, RATE);
    assert.ok(oneOut < ONE_IN_TWO_OUT);
    const exact = planLotusSend([coin(1, 3_000_000n + oneOut + 500n)], 3_000_000n, RATE);
    assert.equal(exact.change, undefined);
    assert.equal(exact.fee, oneOut + 500n);
    // One atom short of the one-output fee: a second coin is taken and priced as two inputs.
    const second = planLotusSend([coin(1, 3_000_000n + oneOut - 1n), coin(2, 50_000n)], 3_000_000n, RATE);
    assert.equal(second.inputs.length, 2);
    assert.equal(second.fee, keyhashPaymentFee(2, 2, RATE));
    assert.equal(second.change, 50_000n + oneOut - 1n - second.fee);

    // Not enough: the error states the amount, the fee that was needed and what is spendable.
    assert.throws(
      () => planLotusSend([coin(1, 3_000_000n)], 3_000_000n, RATE),
      (err) =>
        err instanceof LotusInsufficientFundsError &&
        err.amount === 3_000_000n && err.fee === oneOut && err.available === 3_000_000n,
    );
    assert.throws(
      () => planLotusSend([], 3_000_000n, RATE),
      (err) => err instanceof LotusInsufficientFundsError && err.fee === oneOut && err.available === 0n,
    );

    // Max: everything, less the fee of a payment with no change.
    assert.deepEqual(planLotusMax([coin(1, 10_000_000n)], RATE), { value: 10_000_000n - oneOut, fee: oneOut });
    const twoIn = keyhashPaymentFee(2, 1, RATE);
    assert.deepEqual(planLotusMax([coin(1, 10_000_000n), coin(2, 4_000_000n)], RATE), {
      value: 14_000_000n - twoIn,
      fee: twoIn,
    });
    // A coin worth less than the fee it adds is left out; token and claimed coins never count.
    const marginal = twoIn - oneOut;
    assert.ok(marginal > 0n);
    assert.deepEqual(
      planLotusMax(
        [coin(1, 10_000_000n), coin(2, marginal - 1n), coin(3, 9_000_000n, { tokenId: TOKEN }), coin(4, 9_000_000n, { state: 'pending' })],
        RATE,
      ),
      { value: 10_000_000n - oneOut, fee: oneOut },
    );
    // The amount Max gives is sendable exactly, with no change.
    const max = planLotusMax([coin(1, 10_000_000n), coin(2, 4_000_000n)], RATE);
    const sendMax = planLotusSend([coin(1, 10_000_000n), coin(2, 4_000_000n)], max.value, RATE);
    assert.equal(sendMax.fee, max.fee);
    assert.equal(sendMax.change, undefined);
    // Nothing affordable.
    assert.equal(planLotusMax([coin(1, oneOut + 551n)], RATE), undefined);
    assert.equal(planLotusMax([], RATE), undefined);

    // Token send: a token coin and a native coin in; token to the recipient, token change and
    // native change out. Two token outputs add the token burn and headroom.
    const root = 'cd'.repeat(32);
    const tokenSend = planLotusOutputs(
      [coin(5, 1_000n, { tokenId: TOKEN }), coin(6, 10_000_000n)],
      [{ kind: 'spendable', value: 400n, root, tokenId: TOKEN }],
      RATE,
    );
    const tokenCoins = 2;
    const tokenOutputs = [{ bytes: 77, token: true }, { bytes: 77, token: true }, { bytes: 45 }];
    assert.equal(keyhashPaymentShape(tokenCoins, tokenOutputs).tokenOutputs, 2);
    assert.equal(tokenSend.fee, keyhashPaymentFee(tokenCoins, tokenOutputs, RATE));
    assert.deepEqual(tokenSend.tokenChanges, { [TOKEN]: 600n });
    assert.ok(tokenSend.fee > 2_184n + keyhashPaymentFee(2, 3, RATE), 'token outputs cost more');
    // Sending the whole token coin makes one token output: one token burn less.
    const wholeToken = planLotusOutputs(
      [coin(5, 1_000n, { tokenId: TOKEN }), coin(6, 10_000_000n)],
      [{ kind: 'spendable', value: 1_000n, root, tokenId: TOKEN }],
      RATE,
    );
    assert.equal(
      wholeToken.fee,
      keyhashPaymentFee(2, [{ bytes: 77, token: true }, { bytes: 45 }], RATE),
    );

    // The byte lengths the fee model is given are the ones Nakamoto serializes.
    assert.deepEqual(
      networkMod.keyhashFeeOutputs([
        { kind: 'spendable', value: 1n, root },
        { kind: 'spendable', value: 1n, root, tokenId: TOKEN },
        { kind: 'burn', value: 0n, branches: [root] },
        { kind: 'burn', value: 1n, branches: [root, 'ce'.repeat(32)], tokenId: TOKEN },
      ]),
      [{ bytes: 45 }, { bytes: 77, token: true }, { bytes: 43, burn: true }, { bytes: 107, burn: true, token: true }],
    );
  });
});

test('Send and Send Max choose the same feasible native inputs at the amount limit', async () => {
  await withViteModules(async ({ walletMod, sdkMod }) => {
    const { planLotusSend, planLotusMax, LotusInsufficientFundsError } = walletMod;
    const cap = sdkMod.LOTUS_MAX_MONEY;
    const half = cap / 2n;
    const rate = await launchRates();
    const oneFee = keyhashPaymentFee(1, 1, rate);
    const twoFee = keyhashPaymentFee(2, 1, rate);
    const halves = [coin(2, half), coin(3, half)];
    const large = coin(1, cap - 1_000_000n);
    const inventory = [large, ...halves];
    const max = planLotusMax(inventory, rate);
    assert.deepEqual(max, { value: cap - twoFee, fee: twoFee });
    assert.deepEqual(planLotusSend(inventory, max.value, rate), {
      inputs: halves,
      fee: twoFee,
    });

    const exact = coin(4, cap);
    const above = [coin(5, half + 1n), coin(6, half)];
    const singleAvailable = [coin(7, cap + 1n), exact, ...above];
    assert.deepEqual(planLotusMax(singleAvailable, rate), { value: cap - oneFee, fee: oneFee });
    assert.deepEqual(planLotusSend(singleAvailable, cap - oneFee, rate), {
      inputs: [exact],
      fee: oneFee,
    });
    assert.deepEqual(planLotusMax([exact, ...inventory], rate), { value: cap - oneFee, fee: oneFee });
    assert.deepEqual(planLotusMax(above, rate), { value: half + 1n - oneFee, fee: oneFee });
    assert.throws(() => planLotusSend(above, cap - twoFee, rate), LotusInsufficientFundsError);
    assert.throws(() => planLotusSend([exact], cap + 1n, rate), /payment limit/);
  });
});

test('native value and each token have independent limits, including burns and change', async () => {
  await withViteModules(async ({ walletMod, sdkMod }) => {
    const { planLotusOutputs } = walletMod;
    const cap = sdkMod.LOTUS_MAX_MONEY;
    const half = cap / 2n;
    const rate = await launchRates();
    const otherToken = 'ef'.repeat(32);
    const root = 'cd'.repeat(32);
    const first = coin(1, half, { tokenId: TOKEN });
    const second = coin(2, half, { tokenId: TOKEN });
    const other = coin(3, cap, { tokenId: otherToken });
    const native = coin(4, cap);
    const large = coin(5, cap - 1_000_000n, { tokenId: TOKEN });
    const value = cap - 400n;
    const pay = { kind: 'spendable', value, root, tokenId: TOKEN };
    const plan = planLotusOutputs(
      [large, first, second, other, native],
      [pay, { ...pay, value: cap, tokenId: otherToken }],
      rate,
    );
    assert.deepEqual(plan.inputs, [first, second, other, native]);
    assert.deepEqual(plan.tokenChanges, { [TOKEN]: 400n });
    const tokenOutput = { bytes: 77, token: true };
    assert.equal(plan.fee, keyhashPaymentFee(4, [tokenOutput, tokenOutput, tokenOutput, { bytes: 45 }], rate));
    assert.equal(plan.change, cap - plan.fee);

    assert.throws(() => planLotusOutputs(
      [coin(6, half + 1n, { tokenId: TOKEN }), second, native],
      [{ ...pay, value: cap }],
      rate,
    ), /Insufficient token balance/);
    for (const tokenId of [TOKEN, undefined]) {
      assert.throws(() => planLotusOutputs([native, first, second], [
        { kind: 'spendable', root, value: cap, tokenId },
        { kind: 'burn', branches: [root], value: 1n, tokenId },
      ], rate), /payment limit/);
    }
  });
});

test('normal Send and Send Max share the input limit across native and token coins', async () => {
  await withViteModules(async ({ walletMod, sdkMod }) => {
    const { planLotusSend, planLotusOutputs, planLotusMax, LotusInsufficientFundsError } = walletMod;
    const count = sdkMod.LOTUS_MAX_INPUTS;
    const rate = await launchRates();
    const inventory = Array.from({ length: count + 1 }, (_, index) => ({
      ...coin(0, 1_000_000n), txid: (index + 1).toString(16).padStart(64, '0'),
    }));
    const cappedFee = keyhashPaymentFee(count, 1, rate);
    const max = planLotusMax(inventory, rate);
    assert.deepEqual(max, { value: BigInt(count) * inventory[0].value - cappedFee, fee: cappedFee });
    assert.deepEqual(planLotusSend(inventory, max.value, rate), { inputs: inventory.slice(0, count), fee: cappedFee });
    assert.throws(() => planLotusSend(inventory, max.value + 1n, rate), LotusInsufficientFundsError);

    const tokenCoins = inventory.slice(0, count).map((entry) => ({ ...entry, value: 1n, tokenId: TOKEN }));
    const pay = { kind: 'spendable', value: BigInt(count - 1), root: 'cd'.repeat(32), tokenId: TOKEN };
    const withFee = [...tokenCoins, coin(1, 10_000_000n)];
    assert.equal(planLotusOutputs(withFee, [pay], rate).inputs.length, count);
    assert.throws(() => planLotusOutputs(withFee, [{ ...pay, value: pay.value + 1n }], rate), /Insufficient token balance/);
  });
});

test('a send pays exactly the fee the node asks, and signs the transaction that was priced', async () => {
  await withViteModules(async (mods) => {
    const { sdkMod, networkMod } = mods;
    const { wallet, node, recipient } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);

    assert.equal(await wallet.estimateFee({ recipient, value: 3_000_000n }), ONE_IN_TWO_OUT);
    assert.deepEqual(await wallet.estimate({ to: recipient.raw, amount: 3_000_000n }), {
      fee: ONE_IN_TWO_OUT,
      feeUnit: 'atoms',
      totalCost: 3_000_000n + ONE_IN_TWO_OUT,
    });
    const max = await wallet.planMaxSend();
    assert.deepEqual(max, { value: 10_000_000n - keyhashPaymentFee(1, 1, RATE), fee: keyhashPaymentFee(1, 1, RATE) });

    await wallet.sendNative({ recipient, value: 3_000_000n, expectedFee: ONE_IN_TWO_OUT });
    assert.equal(node.broadcasts.length, 1);
    const raw = networkMod.fromHex(node.broadcasts[0]);
    assert.equal(raw.length, 287);
    const decoded = sdkMod.decodeLotusTransaction(sdkMod.LOTUS_REGTEST, raw);
    const paid = 10_000_000n - decoded.outputs.reduce((sum, output) => sum + output.value, 0n);
    assert.equal(paid, ONE_IN_TWO_OUT);
    assert.equal(JSON.parse(node.stored).sends[0].fee, ONE_IN_TWO_OUT.toString());
  });
});

test('each quote reads the current relay rate, floor rate, and dust limit', async () => {
  await withViteModules(async (mods) => {
    const { wallet, node, recipient } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);
    assert.equal(await wallet.estimateFee({ recipient, value: 3_000_000n }), ONE_IN_TWO_OUT);
    node.rate = { ...rates(16_000n), height: 201 };
    assert.equal(await wallet.estimateFee({ recipient, value: 3_000_000n }), 2n * ONE_IN_TWO_OUT);
    assert.equal(node.rateReads, 2);
    assert.deepEqual(await wallet.currentFeeRate(), node.rate);
  });
});

test('without a published rate nothing is planned, signed or recorded', async () => {
  await withViteModules(async (mods) => {
    const { LotusFeeRateUnavailableError } = mods.walletMod;
    const { wallet, node, recipient, indexer } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);
    const unavailable = (err) =>
      err instanceof LotusFeeRateUnavailableError &&
      err.message === 'Sending is unavailable right now because the network did not report its current fee. Try again in a moment.';

    for (const silent of [undefined, { ...rates(0n), height: 200 }]) {
      node.rate = silent;
      await assert.rejects(() => wallet.estimateFee({ recipient, value: 3_000_000n }), unavailable);
      await assert.rejects(() => wallet.planSend({ recipient, value: 3_000_000n }), unavailable);
      await assert.rejects(() => wallet.planMaxSend(), unavailable);
      await assert.rejects(() => wallet.planOutputs([{ kind: 'spendable', value: 1_000n, root: 'cd'.repeat(32) }]), unavailable);
      await assert.rejects(() => wallet.sendNative({ recipient, value: 3_000_000n }), unavailable);
      await assert.rejects(() => wallet.sendNative({ recipient, value: 3_000_000n, expectedFee: 287n }), unavailable);
      await assert.rejects(
        () => wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 1_000n, root: 'cd'.repeat(32) }] }),
        unavailable,
      );
    }
    // A node whose indexer has no rate call at all (an older gateway) is the same case.
    delete indexer.feeRate;
    await assert.rejects(() => wallet.estimateFee({ recipient, value: 3_000_000n }), unavailable);

    assert.equal(node.broadcasts.length, 0);
    assert.deepEqual(wallet.pendingSends(), []);
    assert.equal(node.stored === '' || JSON.parse(node.stored).pending.length === 0, true);
  });
});

test('a payment refused for its fee is removed and quoted again for the user to confirm', async () => {
  await withViteModules(async (mods) => {
    const { LotusFeeChangedError } = mods.walletMod;
    const { LotusBroadcastRefused } = mods.chronikMod;
    const { wallet, node, recipient } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);

    // The refusal text carries the node's figures.
    const refusal = new LotusBroadcastRefused('indexed-fee-too-low, required=15040 paid=7520 rate=16000');
    assert.deepEqual(refusal.feeTooLow, { required: 15_040n, paid: 7_520n, rate: 16_000n });
    assert.equal(new LotusBroadcastRefused('txn-mempool-conflict').feeTooLow, undefined);

    const quote = await wallet.estimateFee({ recipient, value: 3_000_000n });
    assert.equal(quote, ONE_IN_TWO_OUT);

    // A block arrives and the rate doubles before the payment reaches the node.
    node.refuse = 'indexed-fee-too-low, required=15040 paid=7520 rate=16000';
    // If the wallet looked the payment up it would learn nothing: the lookup is failing.
    let lookups = 0;
    node.stateOf = async () => {
      lookups += 1;
      throw new Error('lookup unavailable');
    };
    let signedId;
    let requote;
    await assert.rejects(
      () => wallet.sendNative({
        recipient,
        value: 3_000_000n,
        expectedFee: quote,
        onSigned: async ({ txHash }) => { signedId = txHash; },
      }),
      (err) => {
        requote = err;
        return err instanceof LotusFeeChangedError;
      },
    );
    assert.equal(requote.refused, true);
    assert.equal(requote.actualFee, 15_040n, 'the same payment at the rate the node refused it with');
    assert.match(signedId, /^[0-9a-f]{64}$/);
    assert.equal(lookups, 0, 'a fee refusal needs no lookup to know the payment is in no mempool');

    // Cleanup: no pending record, no recorded send, the coin is spendable again, nothing unresolved.
    assert.deepEqual(wallet.pendingSends(), []);
    const stored = JSON.parse(node.stored);
    assert.deepEqual(stored.pending, []);
    assert.deepEqual(stored.sends, []);
    assert.deepEqual(wallet.coins().map((c) => c.state), ['unspent']);
    assert.equal(wallet.getUnresolvedNativeTransaction(), undefined);
    assert.equal(node.broadcasts.length, 0);

    // The user confirms the new total: the payment goes through at the reviewed fee.
    node.stateOf = async () => 'unknown';
    node.rate = { ...rates(16_000n), height: 201 };
    const sent = await wallet.sendNative({ recipient, value: 3_000_000n, expectedFee: requote.actualFee });
    assert.notEqual(sent.txHash, signedId);
    assert.equal(node.broadcasts.length, 1);
    assert.equal(wallet.pendingSends().length, 1);
    assert.equal(JSON.parse(node.stored).sends[0].fee, '15040');
  });
});

test('the reviewed fee is paid as reviewed while it covers what the node asks', async () => {
  await withViteModules(async (mods) => {
    const { LotusFeeChangedError, NativeFeeExceededError } = { ...mods.walletMod, ...mods.chainTypesMod };
    const { wallet, node, recipient } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);
    const quote = await wallet.estimateFee({ recipient, value: 3_000_000n });

    // The rate rose after the review: stopped before signing, with the new fee to show.
    node.rate = { ...rates(8_001n), height: 201 };
    await assert.rejects(
      () => wallet.sendNative({ recipient, value: 3_000_000n, expectedFee: quote }),
      (err) => err instanceof LotusFeeChangedError && err.refused === false && err.actualFee === keyhashPaymentFee(1, 2, rates(8_001n)),
    );
    assert.deepEqual(wallet.pendingSends(), []);
    assert.equal(node.broadcasts.length, 0);

    // A fee ceiling still applies.
    await assert.rejects(
      () => wallet.sendNative({ recipient, value: 3_000_000n, maxFee: quote }),
      (err) => err instanceof NativeFeeExceededError,
    );

    // The rate eased after the review: the user pays the total they confirmed, no second review.
    node.rate = { ...rates(7_990n), height: 202 };
    assert.ok(keyhashPaymentFee(1, 2, rates(7_990n)) < quote);
    await wallet.sendNative({ recipient, value: 3_000_000n, expectedFee: quote });
    assert.equal(JSON.parse(node.stored).sends[0].fee, quote.toString());
    assert.equal(node.broadcasts.length, 1);
  });
});

test('a reviewed fee far above what the node asks is not paid blindly', async () => {
  await withViteModules(async (mods) => {
    const { LotusFeeChangedError } = mods.walletMod;
    const { wallet, node, recipient } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);
    const quote = await wallet.estimateFee({ recipient, value: 3_000_000n });
    // The rate fell to less than a tenth: the node would refuse the old fee as too high.
    node.rate = { ...rates(700n), height: 203 };
    await assert.rejects(
      () => wallet.sendNative({ recipient, value: 3_000_000n, expectedFee: quote }),
      (err) => err instanceof LotusFeeChangedError && err.actualFee === keyhashPaymentFee(1, 2, rates(700n)),
    );
    assert.equal(node.broadcasts.length, 0);
  });
});

test('other refusals keep their path, and a stored payment refused for its fee is dropped on the next send', async () => {
  await withViteModules(async (mods) => {
    const { NativeTransactionRefusedError } = mods.chainTypesMod;
    const { wallet, node, recipient } = await openWallet(mods, [chainCoin(0x22, 10_000_000n), chainCoin(0x23, 9_000_000n)]);

    // Any other refusal: the wallet checks the node does not have the payment, then releases it.
    node.refuse = 'txn-mempool-conflict';
    await assert.rejects(
      () => wallet.sendNative({ recipient, value: 3_000_000n }),
      (err) => err instanceof NativeTransactionRefusedError,
    );
    assert.deepEqual(wallet.pendingSends(), []);

    // A payment signed for an external broadcaster stays recorded. When this wallet later tries
    // it and the node refuses it for its fee, the record goes without a lookup.
    const held = await wallet.sendNative({ recipient, value: 3_000_000n, broadcast: false });
    assert.equal(wallet.pendingSends().length, 1);
    node.refuse = 'indexed-fee-too-low, required=13280 paid=6640 rate=16000';
    let lookups = 0;
    node.stateOf = async () => {
      lookups += 1;
      if (lookups > 1) throw new Error('lookup unavailable');
      return 'unknown';
    };
    await wallet.sendNative({ recipient, value: 1_000_000n });
    assert.equal(lookups, 1, 'one lookup to see the held payment is not known; none after the refusal');
    assert.deepEqual(wallet.pendingSends().map((send) => send.txid).includes(held.txHash), false);
    assert.equal(wallet.pendingSends().length, 1);
  });
});

test('a refused contract call gives its coins back, and a sent one keeps them', async () => {
  await withViteModules(async (mods) => {
    const { NativeTransactionSubmissionError } = mods.chainTypesMod;
    const { wallet, node, recipient, indexer } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);
    const free = () => wallet.coins().filter((c) => c.state === 'unspent').length;
    await wallet.estimateFee({ recipient, value: 1_000_000n });
    let n = 0;
    const call = () => {
      const txid = (0x60 + (n += 1)).toString(16).repeat(32);
      return wallet.signAndBroadcastCoFundedTransaction({
        selectedCoins: wallet.coins(),
        changeAtoms: 0n,
        nativeOutflowAtoms: 3_000_000n,
        feeAtoms: 1_000n,
        buildAndSign: () => ({ txid, txHash: txid, rawHex: '00', rawTx: Uint8Array.of(0) }),
      });
    };

    // Somebody else was first, for example with a higher bid. Nothing was sent.
    for (let lost = 1; lost <= 2; lost += 1) {
      node.refuse = 'txn-mempool-conflict';
      await assert.rejects(call, /txn-mempool-conflict/);
      assert.deepEqual(
        [free(), wallet.pendingSends().length],
        [1, 0],
        'the wallet keeps the coins of a refused contract call',
      );
    }
    // The money can go elsewhere at once.
    assert.ok(await wallet.estimateFee({ recipient, value: 3_000_000n }));

    // No answer: the node may have it, so the coins stay with the call until the node says no.
    const { broadcast } = indexer;
    indexer.broadcast = async () => { throw new Error('offline'); };
    await assert.rejects(call, (err) => err instanceof NativeTransactionSubmissionError);
    assert.deepEqual([free(), wallet.pendingSends().length], [0, 1]);
    indexer.broadcast = broadcast;
    node.refuse = 'txn-mempool-conflict';
    assert.equal((await call()).broadcast, true);
    assert.deepEqual([free(), wallet.pendingSends().length], [0, 1], 'only the last call was sent');
  });
});

test('a contract call whose answer is lost is sent when the node has it', async () => {
  await withViteModules(async (mods) => {
    const { NativeTransactionSubmissionError } = mods.chainTypesMod;
    const { wallet, node, recipient, indexer } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);
    await wallet.estimateFee({ recipient, value: 1_000_000n });
    indexer.broadcast = async () => { throw new Error('offline'); };
    const call = (txid) => wallet.signAndBroadcastCoFundedTransaction({
      selectedCoins: wallet.coins(),
      changeAtoms: 0n,
      nativeOutflowAtoms: 3_000_000n,
      feeAtoms: 1_000n,
      buildAndSign: () => ({ txid, txHash: txid, rawHex: '00', rawTx: Uint8Array.of(0) }),
    });
    node.stateOf = async () => 'pending';
    const sent = await call('71'.repeat(32)).catch((err) => err);
    assert.equal(sent.broadcast, true, 'the wallet does not say that the node has the call');
    assert.equal(wallet.pendingSends().length, 1);
    // Nobody can say: the user hears exactly that.
    node.stateOf = async () => { throw new Error('offline'); };
    await assert.rejects(() => call('72'.repeat(32)), (err) => err instanceof NativeTransactionSubmissionError);
  });
});

test('a mined call that a reorg takes back gives its coins back', async () => {
  await withViteModules(async (mods) => {
    const { wallet, node, indexer } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);
    const states = new Map();
    node.stateOf = async (txid) => states.get(txid) ?? 'unknown';
    const free = () => wallet.coins().filter((c) => c.state === 'unspent').length;
    let n = 0;
    const call = async () => {
      const txid = (0x70 + (n += 1)).toString(16).repeat(32);
      await wallet.signAndBroadcastCoFundedTransaction({
        selectedCoins: wallet.coins(),
        changeAtoms: 0n,
        nativeOutflowAtoms: 3_000_000n,
        feeAtoms: 1_000n,
        buildAndSign: () => ({ txid, txHash: txid, rawHex: `0${n}`, rawTx: Uint8Array.of(n) }),
      });
      return txid;
    };
    const mine = async (txid) => {
      states.set(txid, 'confirmed');
      await wallet.getNativeTransfers();
      assert.equal(wallet.pendingSends().length, 0);
    };
    const sent = () => JSON.parse(node.stored).sends.map((send) => send.txid);
    await wallet.balance();

    // The index is behind and still lists the coin. The call is in the chain, so the coin is spent.
    const bid = await call();
    await mine(bid);
    await wallet.balance();
    assert.deepEqual([free(), node.broadcasts.length], [0, 1], 'a coin that the chain spent is free');

    // The block is gone and a call of somebody else is in its place: the node refuses this one.
    states.delete(bid);
    node.refuse = 'bad-txns-inputs-missingorspent';
    await wallet.balance();
    assert.deepEqual([free(), sent()], [1, []], 'the wallet keeps the coins of a call that a reorg took back');

    // The block is gone and nobody else was first: the same call is sent again, not a new one.
    const again = await call();
    await mine(again);
    states.delete(again);
    await wallet.balance();
    assert.deepEqual([free(), sent(), node.broadcasts.at(-1)], [0, [again], '02']);
    assert.deepEqual(wallet.pendingSends().map((send) => send.txid), [again]);
    await mine(again);

    // The wallet was closed while the block was replaced.
    states.delete(again);
    node.refuse = 'bad-txns-inputs-missingorspent';
    const reopened = await mods.walletMod.LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: bytes(17),
      indexer,
      checkpoint: { height: 0, hash: '11'.repeat(32) },
      storeFor: () => ({ load: () => node.stored, save: (text) => { node.stored = text; } }),
    });
    await reopened.balance();
    assert.deepEqual(reopened.coins().map((c) => c.state), ['unspent'], 'a restart keeps the coins held back');
  });
});

test('coins that an older version wrote off are free when the chain never spent them', async () => {
  await withViteModules(async (mods) => {
    const { wallet, node } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);
    await wallet.balance();
    // Before the bytes of mined sends were kept, only the coins stayed on record.
    const record = JSON.parse(node.stored || JSON.stringify(wallet.state));
    const [{ txid, outIdx }] = wallet.coins();
    node.stored = JSON.stringify({ ...record, consumedInputs: [{ txid, outIdx }] });
    await wallet.balance();
    assert.deepEqual(
      wallet.coins().map((c) => c.state),
      ['unspent'],
      'the money of a trade that was lost before the update stays held back'
    );
    assert.deepEqual(JSON.parse(node.stored).consumedInputs, []);
  });
});

test('an index that is behind takes no mined call out of the record', async () => {
  await withViteModules(async (mods) => {
    const { wallet, node, indexer } = await openWallet(mods, [chainCoin(0x22, 10_000_000n)]);
    const txid = '71'.repeat(32);
    let state = 'confirmed';
    node.stateOf = async () => state;
    await wallet.balance();
    await wallet.signAndBroadcastCoFundedTransaction({
      selectedCoins: wallet.coins(),
      changeAtoms: 0n,
      nativeOutflowAtoms: 3_000_000n,
      feeAtoms: 1_000n,
      buildAndSign: () => ({ txid, txHash: txid, rawHex: '01', rawTx: Uint8Array.of(1) }),
    });
    await wallet.getNativeTransfers();
    // Another copy of the index answers. It has not read the block yet; the node has.
    state = 'unknown';
    node.refuse = 'bad-txns-inputs-missingorspent';
    indexer.tipHeight = async () => 199;
    await wallet.balance();
    assert.deepEqual(
      [wallet.coins().map((c) => c.state), JSON.parse(node.stored).sends.map((send) => send.txid)],
      [['pending'], [txid]],
      'an index that is behind makes the wallet forget a mined call'
    );
  });
});

test('the Chronik adapter reads the rate from /status and maps a fee refusal', async () => {
  await withViteModules(async ({ chronikMod }) => {
    const pb = (bytes, status = 200) =>
      new Response(Uint8Array.from(bytes), { status, headers: { 'content-type': 'application/x-protobuf' } });
    const status = {
      ready: true,
      reason: 'ready',
      serviceEpoch: new Uint8Array(16),
      generation: 1n,
      authoritativeAnchor: { blockId: bytes(4), height: 321n },
    };
    const pricedStatus = { ...status, feeRate: { atomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, height: 321n,
      blockId: new Uint8Array() }, dustLimitAtoms: 546n };
    let statusBody = LotusProto.LotusStatusResponse.encode(pricedStatus).finish();
    let refusal = 'indexed-fee-too-low, required=13280 paid=6640 rate=16000';
    const requests = [];
    const indexer = chronikMod.chronikLotusIndexer({
      url: 'https://node.example/',
      fetch: async (input, init) => {
        const url = String(input);
        requests.push(`${init?.method ?? 'GET'} ${url}`);
        if (url.endsWith('/status')) return pb(statusBody);
        if (url.endsWith('/broadcast-tx')) return pb(CoreProto.Error.encode({ msg: refusal }).finish(), 400);
        throw new Error(`unexpected ${url}`);
      },
    });

    assert.deepEqual(await indexer.feeRate(), { ...RATE, height: 321 });
    assert.equal(requests[0], 'GET https://node.example/status');

    statusBody = LotusProto.LotusStatusResponse.encode({
      ...pricedStatus,
      authoritativeAnchor: { ...status.authoritativeAnchor, height: 322n },
    }).finish();
    assert.equal(await indexer.feeRate(), undefined);

    // A node that cannot price, or predates the field, publishes nothing.
    statusBody = LotusProto.LotusStatusResponse.encode(status).finish();
    assert.equal(await indexer.feeRate(), undefined);
    statusBody = LotusProto.LotusStatusResponse.encode({ ...status,
      feeRate: { atomsPerKcu: 0n, floorAtomsPerKcu: 0n, height: 321n, blockId: new Uint8Array() } }).finish();
    assert.equal(await indexer.feeRate(), undefined);

    await assert.rejects(
      () => indexer.broadcast('00'),
      (err) =>
        err instanceof chronikMod.LotusBroadcastRefused &&
        err.feeTooLow?.required === 13_280n && err.feeTooLow.paid === 6_640n && err.feeTooLow.rate === 16_000n,
    );
    refusal = 'bad-txns-inputs-missingorspent';
    await assert.rejects(
      () => indexer.broadcast('00'),
      (err) => err instanceof chronikMod.LotusBroadcastRefused && err.feeTooLow === undefined,
    );
  });
});

test('native broadcasts check the signed digest and keep a payment pending on mismatch', async () => {
  await withViteModules(async (modules) => {
    const { wallet, indexer, recipient } = await openWallet(modules, [coin(1, 5_000_000n)]);
    const digest = Uint8Array.from({ length: 32 }, (_, i) => i);
    const txid = Buffer.from(digest).toString('hex');
    let reply;
    for (const coreHashOrder of ['native', 'reverse-native']) {
      reply = bytes(15);
      indexer.broadcast = modules.chronikMod.chronikLotusIndexer({
        url: 'https://node.example',
        coreHashOrder,
        fetch: async (url) => {
          assert.match(String(url), /\/broadcast-tx$/);
          return new Response(CoreProto.BroadcastTxResponse.encode({ txid: reply }).finish());
        },
      }).broadcast;
      const send = () => wallet.broadcastRawTransaction({ txid, rawHex: '00' });
      await assert.rejects(send, /different transaction ID/);
      reply = digest;
      assert.equal((await send()).txid, txid);
      reply = new Uint8Array();
      await assert.rejects(send, /different transaction ID/);
    }
    reply = bytes(15);
    await assert.rejects(
      () => wallet.sendNative({ recipient, value: 1_000_000n }),
      (err) =>
        err instanceof modules.chainTypesMod.NativeTransactionSubmissionError &&
        wallet.pendingSends()[0]?.txid === err.transaction.txid,
    );
    assert.equal(wallet.pendingSends().length, 1);
  });
});

test('a pinned wallet reads fees and rent only from its chain at the indexed tip', async () => {
  await withViteModules(async ({ chronikMod }) => {
    const quote = await launchQuote();
    const binding = { chainId: bytes(1), genesis: bytes(2), profileId: bytes(3) };
    const anchor = { blockId: bytes(4), height: 101n };
    const status = {
      ready: true,
      reason: 'ready',
      serviceEpoch: new Uint8Array(16),
      generation: 7n,
      binding,
      indexedAnchor: anchor,
      authoritativeAnchor: anchor,
      feeRate: { atomsPerKcu: BigInt(quote.rate_per_kcu), floorAtomsPerKcu: BigInt(quote.floor_rate_per_kcu),
        height: anchor.height, blockId: anchor.blockId },
      dustLimitAtoms: BigInt(quote.dust_limit_atoms),
      coinLifespan: { height: 101n, targetBlockIntervalSeconds: 120, minBlocks: 1_000n, maxBlocks: 21_024_000n },
      rentAtomsPerBlockQ32: quote.rent_per_block_q32,
    };
    let reply = status;
    const indexer = chronikMod.chronikLotusIndexer({
      url: 'https://node.example/',
      nativeRead: { chainId: '01'.repeat(32), genesis: '02'.repeat(32), indexProfile: '03'.repeat(32), rpcOrder: 'reverse-native' },
      fetch: async (input) => {
        const path = new URL(input).pathname;
        if (path === '/explorer/blocks/by-height/1') {
          const block = LotusProto.LotusBlockResponse.encode({
            snapshot: { ...binding, tip: anchor.blockId, height: anchor.height,
              serviceEpoch: status.serviceEpoch, generation: status.generation },
            coverage: { fromHeight: 0n, throughHeight: anchor.height, complete: true, scope: 'canonical_confirmed' },
            snapshotToken: 'renewal-view',
            block: {
              summary: { blockId: bytes(6), prevId: binding.genesis, height: 1n,
                time: 1n, size: 134n, txCount: 1, confirmations: 101n, status: 'confirmed' },
              headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown',
            },
          }).finish();
          return new Response(Uint8Array.from(block), { headers: { 'content-type': 'application/x-protobuf' } });
        }
        assert.equal(path, '/status');
        return new Response(Uint8Array.from(LotusProto.LotusStatusResponse.encode(reply).finish()),
          { headers: { 'content-type': 'application/x-protobuf' } });
      },
    });

    const rates = { relayAtomsPerKcu: status.feeRate.atomsPerKcu, floorAtomsPerKcu: status.feeRate.floorAtomsPerKcu,
      dustLimitAtoms: status.dustLimitAtoms, height: 101, blockId: '04'.repeat(32) };
    assert.deepEqual(await indexer.feeRate(), rates);
    const renewal = await indexer.coinRenewalStatus();
    assert.deepEqual(renewal.rates, rates);
    assert.equal(renewal.lifespan.rentAtomsPerBlockQ32, BigInt(quote.rent_per_block_q32));
    const reader = await indexer.readSnapshot({ height: 1, hash: '06'.repeat(32) });
    assert.deepEqual(await reader.readCoinRenewalStatus(), renewal);
    const otherTip = { ...anchor, blockId: bytes(9) };
    reply = { ...status, feeRate: { ...status.feeRate, blockId: otherTip.blockId } };
    assert.equal(await reader.readFeeRate(), undefined);
    assert.equal(await reader.readCoinRenewalStatus(), undefined);
    for (const patch of [
      { indexedAnchor: otherTip, authoritativeAnchor: otherTip },
      { serviceEpoch: new Uint8Array(16).fill(9) },
      { generation: 8n },
    ]) {
      reply = { ...status, ...patch };
      await assert.rejects(reader.readCoinRenewalStatus(), chronikMod.LotusSnapshotExpired);
    }

    for (const patch of [
      { binding: { ...binding, genesis: bytes(9) } },
      { authoritativeAnchor: { ...anchor, blockId: bytes(9) } },
      { feeRate: { ...status.feeRate, blockId: otherTip.blockId } },
      { feeRate: { ...status.feeRate, height: 100n }, coinLifespan: { ...status.coinLifespan, height: 100n } },
      { ready: false },
    ]) {
      reply = { ...status, ...patch };
      assert.equal(await indexer.feeRate(), undefined);
      assert.equal(await indexer.coinRenewalStatus(), undefined);
    }
  });
});

test('confirmed wallet reads restart acquisition and discovery after an unavailable index', async () => {
  await withViteModules(async ({ walletMod, chronikMod }) => {
    const checkpoint = { height: 1, hash: '04'.repeat(32) };
    const profile = { chainId: '01'.repeat(32), genesis: '02'.repeat(32), indexProfile: '03'.repeat(32), rpcOrder: 'native' };
    const snapshot = { chainId: bytes(1), genesis: bytes(2), profileId: bytes(3), tip: bytes(4),
      height: 1n, serviceEpoch: new Uint8Array(16).fill(5), generation: 1n };
    const coverage = { fromHeight: 0n, throughHeight: 1n, complete: true, scope: 'canonical_confirmed' };
    const summary = { blockId: bytes(4), prevId: bytes(2), height: 1n, time: 1n, size: 134n,
      txCount: 1, confirmations: 1n, status: 'confirmed' };
    const proto = (body, status = 200) => new Response(Uint8Array.from(body), { status,
      headers: { 'content-type': 'application/x-protobuf' } });
    const busy = () => proto(LotusProto.LotusError.encode({ code: 'index_unavailable', message: 'Index busy' }).finish(), 503);
    let watches = false;
    let anchors = 0;
    const discoveryTokens = [];
    const indexer = chronikMod.chronikLotusIndexer({
      url: 'https://node.example/', nativeRead: profile,
      fetch: async (input) => {
        const url = new URL(input);
        const token = watches ? `snapshot-${anchors}` : 'initial';
        if (url.pathname === '/explorer/blocks/by-height/1') {
          if (watches && ++anchors === 1) return busy();
          return proto(LotusProto.LotusBlockResponse.encode({
            snapshot, coverage, snapshotToken: watches ? `snapshot-${anchors}` : 'initial',
            block: { summary, headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown' },
          }).finish());
        }
        assert.ok(['/branches/outputs', '/branches/utxos', '/status'].includes(url.pathname));
        if (url.pathname === '/status') return proto(LotusProto.LotusStatusResponse.encode({
          ready: true, reason: 'ready', serviceEpoch: snapshot.serviceEpoch,
        }).finish());
        assert.equal(url.searchParams.get('snapshot_token'), token);
        if (watches && url.pathname === '/branches/outputs') {
          discoveryTokens.push(token);
          if (anchors === 2) return busy();
        }
        return proto(LotusProto.BranchQueryResponse.encode({
          snapshot, coverage, snapshotToken: token, exhausted: true, items: [], unconfirmedItems: [],
          nextCursor: '', postingReads: 0n, work: 0n,
        }).finish());
      },
    });
    const wallet = await walletMod.LotusWallet.create({ chainIdentifier: 'lotus-regtest', seed: bytes(17),
      indexer: { ...indexer, paymentCodeApi: undefined }, checkpoint,
      storeFor: () => walletMod.memoryLotusWalletStore() });
    watches = true;
    assert.match((await wallet.getReceiveAddress()).raw, /^rxpi1/);
    assert.equal(anchors, 3);
    assert.deepEqual([...new Set(discoveryTokens)], ['snapshot-2', 'snapshot-3']);
  });
});

test('a pinned local regtest opens and recovers the wallet in its own commitment domain', async () => {
  await withViteModules(async ({ walletMod, chronikMod, sdkMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { LOTUS_REGTEST, decodeLotusAddress, decodeLotusTransaction, encodeLotusAddress,
      lotusTransactionIdentities, verifyLotusSignature } = sdkMod;
    const stagePins = profiles.profiles['lotus-regtest-40c4d549'];
    const seed = bytes(17);
    const tipHeight = 101n;
    const value = 100_000n;
    const hex = b => Buffer.from(b).toString('hex');
    const fromHex = s => Uint8Array.from(Buffer.from(s, 'hex'));
    const tip = bytes(4);
    const blockOne = Uint8Array.of(6, ...bytes(5).slice(1));
    const serviceEpoch = bytes(7).slice(0, 16);
    const indexProfile = hex(bytes(3));
    const token = 'pinned-regtest';
    const coverage = { fromHeight: 0n, throughHeight: tipHeight, complete: true, scope: 'canonical_confirmed' };
    const quote = { atomsPerKcu: RATE.relayAtomsPerKcu, floorAtomsPerKcu: RATE.floorAtomsPerKcu, height: tipHeight };
    const retiredHash = { kind: 'blake3-tagged', tagPrefix: 'Lotus/v2/' };
    const modes = [
      LOTUS_REGTEST,
      { ...LOTUS_REGTEST, chainId: stagePins.signing_chain_id_hex, genesisHash: stagePins.genesis_chronik_hex,
        hash: { kind: 'blake3-tagged', tagPrefix: 'Lotus/' } },
    ];
    const recoveredRoots = [];
    for (const chain of modes) {
      const rpcOrder = chain === LOTUS_REGTEST ? 'reverse-native' : 'native';
      const checkpoint = { height: 1, hash: hex(rpcOrder === 'native' ? blockOne : blockOne.slice().reverse()) };
      const profile = { chainId: chain.chainId, genesisHash: chain.genesisHash, indexProfile,
        rpcOrder, hash: { ...chain.hash } };
      const lead = deriveLotusLeadReceiveAddress({ ...WALLET_REGTEST, ...profile }, seed);
      recoveredRoots.push(lead.root);
      const branch = fromHex(lead.root);
      const binding = { chainId: fromHex(profile.chainId), genesis: fromHex(profile.genesisHash),
        profileId: fromHex(profile.indexProfile) };
      const snapshot = { ...binding, tip, height: tipHeight, serviceEpoch, generation: 1n };
      const summary = { blockId: blockOne, prevId: binding.genesis, height: 1n, time: 1n, size: 134n,
        txCount: 1, confirmations: tipHeight, status: 'confirmed' };
      const anchor = { blockId: tip, height: tipHeight };
      const requests = [];
      const roots = new Set();
      const statusViews = [];
      const incompatibleTips = [];
      let pendingTxid;
      let pendingStatus = 0;
      const proto = (bytes, status = 200) => new Response(Uint8Array.from(bytes), {
        status,
        headers: { 'content-type': 'application/x-protobuf' },
      });
      const makeFetch = observedSnapshot => async (input, init) => {
        const url = new URL(String(input));
        requests.push(url.pathname);
        assert.equal(init.redirect, 'error');
        if (url.pathname === '/explorer/blocks/by-height/1') {
          return proto(LotusProto.LotusBlockResponse.encode({
            snapshot: observedSnapshot, coverage, snapshotToken: token,
            block: { summary, headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown' },
          }).finish());
        }
        if (url.pathname === '/status') {
          if (new Headers(init.headers).get('accept') === 'application/json') {
            return Response.json({ ready: true, capabilities: { branches: true, outputs: true },
              binding: { chain_id: profile.chainId, genesis: profile.genesisHash } });
          }
          const publishedTip = incompatibleTips.shift() ?? anchor;
          statusViews.push({ height: publishedTip.height, block: hex(publishedTip.blockId) });
          return proto(LotusProto.LotusStatusResponse.encode({
            ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
            ready: true, binding, capabilities: { branches: true, outputs: true },
            indexedAnchor: publishedTip, authoritativeAnchor: publishedTip,
            generation: snapshot.generation, serviceEpoch,
            feeRate: { ...quote, height: publishedTip.height, blockId: publishedTip.blockId,
              atomsPerKcu: publishedTip === anchor ? quote.atomsPerKcu : quote.atomsPerKcu * 2n },
            dustLimitAtoms: RATE.dustLimitAtoms,
          }).finish());
        }
        if (pendingTxid) {
          const digest = fromHex(pendingTxid);
          const lookup = rpcOrder === 'native' ? pendingTxid : hex(digest.slice().reverse());
          if (url.pathname === `/explorer/transactions/by-id/${lookup}`) {
            assert.equal(url.searchParams.get('snapshot_token'), token);
            return proto(LotusProto.LotusError.encode({
              code: 'not_in_covered_chain', message: 'Pending', snapshot, coverage,
            }).finish(), 404);
          }
          if (url.pathname.startsWith('/tx/')) {
            assert.equal(url.pathname, `/tx/${lookup}`);
            return proto(CoreProto.Tx.encode({
              ...CoreProto.Tx.decode(new Uint8Array()), txid: digest, txStatus: pendingStatus,
            }).finish());
          }
        }
        assert.ok(['/branches/outputs', '/branches/utxos'].includes(url.pathname));
        const query = LotusProto.BranchQueryRequest.decode(init.body);
        const [root] = query.anyBranch.map(hex);
        roots.add(root);
        const matches = root === lead.root;
        const record = {
          ...LotusProto.LotusOutputRecord.decode(new Uint8Array()),
          txid: bytes(9), outIdx: 0, flags: 0, value, tokenId: bytes(0), branches: [branch],
          paths: [{ indices: [0] }], creation: { blockId: blockOne, height: 1n, txIndex: 1,
            txid: bytes(9), txhash: bytes(10) },
        };
        return proto(LotusProto.BranchQueryResponse.encode({
          ...LotusProto.BranchQueryResponse.decode(new Uint8Array()),
          snapshot, coverage, snapshotToken: token, exhausted: true,
          items: matches ? [{ record, matchingPositions: [0] }] : [],
        }).finish());
      };
      const options = {
        profile, seed, checkpoint, chronikUrl: 'http://127.0.0.1:18443',
        storeFor: () => memoryLotusWalletStore(),
      };
      await assert.rejects(() => LotusWallet.createForPinnedRegtest({
        ...options, chronikUrl: 'https://chronik.example', fetch: () => assert.fail('must stay local'),
      }), /loopback Chronik endpoint/);
      await assert.rejects(() => LotusWallet.createForPinnedRegtest({
        ...options,
        fetch: makeFetch({ ...snapshot, profileId: bytes(12) }),
        storeFor: () => assert.fail('unbound wallet must not open storage'),
      }), /unbound native snapshot/);
      assert.deepEqual(requests, ['/explorer/blocks/by-height/1']);
      await assert.rejects(() => LotusWallet.createForPinnedRegtest({
        ...options, checkpoint: { ...checkpoint, hash: hex(fromHex(checkpoint.hash).reverse()) }, fetch: makeFetch(snapshot),
      }), /not on the checkpoint chain/);
      assert.deepEqual(requests, ['/explorer/blocks/by-height/1', '/explorer/blocks/by-height/1']);
      assert.equal(roots.size, 0);

      const opened = LotusWallet.createForPinnedRegtest({ ...options, fetch: makeFetch(snapshot) });
      profile.hash.tagPrefix = LOTUS_REGTEST.hash.tagPrefix;
      const wallet = await opened;
      assert.equal(wallet.identity.address.raw, lead.address);
      assert.equal(hex(decodeLotusAddress(chain, lead.address).value.root), lead.root);
      assert.equal(await wallet.getBalance(), value);
      assert.ok(roots.has(lead.root));

      const burn = count => ({ kind: 'burn', value: 0n,
        branches: Array.from({ length: count }, (_, i) => hex(bytes(i))) });
      assert.ok((await wallet.planOutputs([burn(4)])).fee > 0n);
      await assert.rejects(() => wallet.planOutputs([burn(5)]), /branch commitments/);
      await assert.rejects(() => wallet.sendOutputs({ outputs: [burn(5)], broadcast: false,
        onSigned: () => assert.fail('invalid output must fail before signing') }), /branch commitments/);
      assert.deepEqual(wallet.pendingSends(), []);

      const recipient = { raw: encodeLotusAddress(chain, 1, bytes(14)) };
      const expectedView = { height: tipHeight, block: hex(tip) };
      const payment = { recipient, value: 30_000n };
      const paymentCodeSend = { ...payment, recipient: wallet.getPaymentCodeAddress() };
      const fork = { height: tipHeight, blockId: bytes(21) };
      const otherView = { height: tipHeight, block: hex(fork.blockId) };
      for (const plan of [
        () => wallet.planSend(paymentCodeSend),
        () => wallet.planMaxSend(),
        () => wallet.planBurn({ amountAtoms: 30_000n }),
        () => wallet.planOutputs([burn(4)]),
      ]) {
        incompatibleTips.push(fork);
        statusViews.length = 0;
        assert.ok((await plan()).fee > 0n);
        assert.deepEqual(statusViews, [otherView, expectedView]);
      }
      incompatibleTips.push(fork, fork, fork, fork);
      statusViews.length = 0;
      await assert.rejects(() => wallet.sendNative({ ...paymentCodeSend, broadcast: false,
        onSigned: () => assert.fail('a foreign tip must not reach signing') }), chronikMod.LotusSnapshotExpired);
      assert.deepEqual(statusViews, Array(4).fill(otherView));
      assert.deepEqual(wallet.pendingSends(), []);

      const lagging = { height: tipHeight - 1n, blockId: bytes(18) };
      incompatibleTips.push(lagging);
      statusViews.length = 0;
      const expectedFee = await wallet.estimateFee(payment);
      assert.equal(expectedFee, ONE_IN_TWO_OUT);
      assert.deepEqual(statusViews, [{ height: lagging.height, block: hex(lagging.blockId) }, expectedView]);
      assert.deepEqual(wallet.pendingSends(), []);

      const ahead = { height: tipHeight + 1n, blockId: bytes(20) };
      incompatibleTips.push(ahead, fork);
      statusViews.length = 0;
      let signatures = 0;
      const result = await wallet.sendNative({ ...payment, expectedFee, maxFee: expectedFee, broadcast: false,
        onSigned: () => { signatures++; } });
      assert.deepEqual(statusViews, [ahead, fork].map(view => ({ height: view.height, block: hex(view.blockId) })).concat(expectedView));
      assert.equal(result.broadcast, false);
      assert.equal(signatures, 1);
      assert.equal(wallet.pendingSends().length, 1);
      assert.equal(wallet.pendingSends()[0].txid, result.txid);
      const tx = decodeLotusTransaction(chain, result.rawTx);
      assert.equal(value - tx.outputs.reduce((sum, output) => sum + output.value, 0n), expectedFee);
      assert.equal(result.txid, hex(lotusTransactionIdentities(chain, tx).txid));
      pendingTxid = result.txid;
      const firstLookup = requests.length;
      const expectedLookup = rpcOrder === 'native'
        ? result.txid
        : hex(fromHex(result.txid).reverse());
      assert.equal(await wallet.getNativeTransactionStatus({ txHash: result.txid }), 'pending', rpcOrder);
      assert.equal(requests.slice(firstLookup).filter(path => path === `/explorer/transactions/by-id/${expectedLookup}`).length, 2);
      assert.equal((await wallet.getNativeTransfers()).find(row => row.txid === result.txid).txStatus, 'unconfirmed');
      assert.equal(await wallet.readWatchedTransactionStatus(result.txid), 'unconfirmed');
      pendingStatus = 1;
      assert.equal((await wallet.getNativeTransfers()).find(row => row.txid === result.txid).txStatus, 'frozen');
      assert.equal(await wallet.readWatchedTransactionStatus(result.txid), 'frozen');
      pendingStatus = 0;
      assert.equal(await wallet.readWatchedTransactionStatus(result.txid), 'unconfirmed');
      assert.equal(wallet.pendingSends().length, 1);
      assert.equal((await wallet.balance()).spendable, 0n);
      const [signature] = tx.inputs[0].witnesses[0].arguments;
      const coins = [{ value, branches: [branch], paths: [[0]] }];
      const target = { inputIndex: 0, witnessIndex: 0 };
      assert.equal(verifyLotusSignature(chain, tx, coins, target, signature, lead.xOnlyPubkey), true);
      const retired = { ...chain, hash: retiredHash };
      assert.equal(verifyLotusSignature(retired, tx, coins, target, signature, lead.xOnlyPubkey), false);
    }
    assert.equal(...recoveredRoots);
  });
});

test('A3a: a testnet or mainnet wallet asks its server only through the fetch that it was given', async t => {
  await withViteModules(async ({ walletMod: { LotusWallet, memoryLotusWalletStore } }) => {
    const pin = byte => byte.repeat(32);
    let asked = 0;
    let elsewhere = 0;
    t.mock.method(globalThis, 'fetch', async () => { elsewhere += 1; return new Response(null, { status: 404 }); });
    for (const [factory, checkpoint] of [['createForTestnet', 'blockOne'], ['createForMainnet', 'genesisRpc']]) {
      asked = 0;
      await assert.rejects(LotusWallet[factory]({
        profileId: 'lotus-fixture', chainId: pin('07'), genesis: pin('01'), indexProfile: pin('08'), [checkpoint]: pin('80'),
        chronikUrl: 'https://chronik.example', seed: bytes(99), storeFor: () => memoryLotusWalletStore(),
        fetch: async () => { asked += 1; return new Response(null, { status: 404 }); },
      }));
      assert.ok(asked > 0, `${factory} dropped the fetch, so a request that never ends stops the check of the swaps for ever`);
      assert.equal(elsewhere, 0);
    }
  });
});

test('createForTestnet and createForMainnet honor both native and reverse-native RPC hash orders', async t => {
  await withViteModules(async ({ walletMod }) => {
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const hex = value => Buffer.from(value).toString('hex');
    const genesisBytes = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const blockOneBytes = Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i);
    const chainIdBytes = bytes(7);
    const indexProfileBytes = bytes(8);
    const pendingDigest = Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i);
    const pendingHex = hex(pendingDigest);
    const serviceEpoch = new Uint8Array(16).fill(3);
    const binding = { chainId: chainIdBytes, genesis: genesisBytes, profileId: indexProfileBytes };
    const snapshot = { ...binding, tip: blockOneBytes, height: 1n, serviceEpoch, generation: 1n };
    const coverage = { fromHeight: 0n, throughHeight: 1n, complete: true, scope: 'canonical_confirmed' };
    const summary = { blockId: blockOneBytes, prevId: genesisBytes, height: 1n, time: 1n, size: 134n,
      txCount: 1, confirmations: 1n, status: 'confirmed' };
    const proto = (payload, status = 200) => new Response(Uint8Array.from(payload), {
      status, headers: { 'content-type': 'application/x-protobuf' },
    });

    // Testnet is pinned to block 1 and mainnet to its genesis block, so each
    // wallet reads its own checkpoint height from the index when it opens.
    const genesisSummary = { ...summary, blockId: genesisBytes, prevId: new Uint8Array(32), height: 0n, confirmations: 2n };
    for (const [label, factory, profileId, defaultOrder, pin, pinnedBytes, pinnedSummary] of [
      ['testnet', LotusWallet.createForTestnet.bind(LotusWallet), 'lotus-testnet-fixture', 'reverse-native', 'blockOne', blockOneBytes, summary],
      ['mainnet', LotusWallet.createForMainnet.bind(LotusWallet), 'lotus-mainnet-fixture', 'reverse-native', 'genesisRpc', genesisBytes, genesisSummary],
    ]) {
      const checkpointPath = `/explorer/blocks/by-height/${pinnedSummary.height}`;
      for (const explicitOrder of [undefined, 'reverse-native', 'native']) {
        const order = explicitOrder ?? defaultOrder;
        const pinnedRpc = order === 'native' ? hex(pinnedBytes) : hex(pinnedBytes.slice().reverse());
        const seenBlockPaths = [];
        const expectedTxLookup = order === 'native' ? pendingHex : hex(pendingDigest.slice().reverse());
        const seenTxPaths = [];
        t.mock.method(globalThis, 'fetch', async input => {
          const { pathname } = new URL(String(input));
          if (pathname.startsWith('/explorer/blocks/by-height/')) seenBlockPaths.push(pathname);
          if (pathname === checkpointPath) {
            return proto(LotusProto.LotusBlockResponse.encode({
              snapshot, coverage, snapshotToken: `${label}-${order}`,
              block: { summary: pinnedSummary, headerWire: new Uint8Array(), bodyAvailability: 'complete', finality: 'unknown' },
            }).finish());
          }
          if (pathname === '/branches/utxos' || pathname === '/branches/outputs') {
            return proto(LotusProto.BranchQueryResponse.encode({
              ...LotusProto.BranchQueryResponse.decode(new Uint8Array()),
              snapshot, coverage, snapshotToken: `${label}-${order}`, exhausted: true,
            }).finish());
          }
          if (pathname.startsWith('/explorer/transactions/by-id/')) {
            return proto(LotusProto.LotusError.encode({
              code: 'not_in_covered_chain', message: 'Pending', snapshot, coverage,
            }).finish(), 404);
          }
          if (pathname.startsWith('/tx/')) {
            seenTxPaths.push(pathname);
            return proto(CoreProto.Tx.encode({
              ...CoreProto.Tx.decode(new Uint8Array()), txid: pendingDigest, txStatus: 1,
            }).finish());
          }
          return new Response(null, { status: 404 });
        });
        const wallet = await factory({
          profileId, chainId: hex(chainIdBytes), genesis: hex(genesisBytes),
          indexProfile: hex(indexProfileBytes), [pin]: pinnedRpc,
          ...(explicitOrder !== undefined && { rpcOrder: explicitOrder }),
          chronikUrl: 'https://chronik.example', seed: bytes(99),
          storeFor: () => memoryLotusWalletStore(),
        });
        assert.equal(await wallet.readWatchedTransactionStatus(pendingHex), 'frozen');
        assert.deepEqual(seenTxPaths, [`/tx/${expectedTxLookup}`]);
        assert.deepEqual([...new Set(seenBlockPaths)], [checkpointPath]);
      }
      await assert.rejects(() => factory({
        profileId, chainId: hex(chainIdBytes), genesis: hex(genesisBytes),
        indexProfile: hex(indexProfileBytes), [pin]: hex(pinnedBytes),
        rpcOrder: 'invalid', chronikUrl: 'https://chronik.example', seed: bytes(99),
        storeFor: () => memoryLotusWalletStore(),
      }), /pinned genesis/);
    }
  });
});
