import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { startVite } from './vite-server.mjs';
import { keyhashPaymentFee } from '@givelotus/lotus-wallet';
import { withoutAnySignal } from './older-browser.mjs';

const bytes = (fill) => new Uint8Array(32).fill(fill);
const rates = (relayAtomsPerKcu) => ({ relayAtomsPerKcu, floorAtomsPerKcu: relayAtomsPerKcu / 4n, dustLimitAtoms: 546n });
const RATE = rates(16_000n);
const XPI = 1_000_000n;
const TIP = 700_000;
// A one-year minimum at 120-second blocks, as the node would publish it.
const LIFESPAN = { height: TIP, targetBlockIntervalSeconds: 120, minBlocks: 262_980, maxBlocks: 21_024_000, rentAtomsPerBlockQ32: 1n << 32n };

async function withViteModules(fn) {
  const server = await startVite();
  try {
    await fn({
      walletMod: await server.ssrLoadModule('/src/lotus-wallet/wallet.ts'),
      chronikMod: await server.ssrLoadModule('/src/lotus-wallet/chronik.ts'),
      chainTypesMod: await server.ssrLoadModule('/src/lotus-wallet/chain-types.ts'),
      networkMod: await server.ssrLoadModule('/src/lotus-wallet/network.ts'),
      copy: await server.ssrLoadModule('/src/coin-expiry.js'),
    });
  } finally {
    await server.close();
  }
}

const chainCoin = (n, value, expiryHeight, extra = {}) => ({
  txid: n.toString(16).padStart(2, '0').repeat(32), outIdx: 0, value, height: 1, coinbase: false,
  ...(expiryHeight === undefined ? {} : { expiryHeight }), ...extra,
});

/** A wallet over a stub node that publishes a fee rate and, unless `lifespan` is null, a coin lifespan. */
async function openWallet({ walletMod, chronikMod, networkMod }, coins, { lifespan = LIFESPAN, store, pinned = false } = {}) {
  const checkpoint = { height: 0, hash: '11'.repeat(32) };
  const node = store ?? { stored: '' };
  Object.assign(node, {
    rate: { ...RATE, height: TIP }, refuse: undefined, broadcasts: [], states: node.states ?? new Map(),
    view: 'initial', coins, onBroadcast: undefined,
  });
  let firstAddress = '';
  const unspentAt = (root, inventory) => root === networkMod.lotusAddressRoot('regtest', firstAddress) ? inventory : [];
  const indexer = {
    listUnspent: async (root) => unspentAt(root, node.coins),
    hasHistory: async () => false,
    listOutputs: async () => [],
    transactionState: async (txid) => node.states.get(txid) ?? 'unknown',
    broadcast: async (raw) => {
      await node.onBroadcast?.(raw);
      if (node.refuse !== undefined) {
        const reason = typeof node.refuse === 'function' ? node.refuse() : node.refuse;
        node.refuse = undefined;
        throw new chronikMod.LotusBroadcastRefused(reason);
      }
      node.broadcasts.push(raw);
    },
    blockHash: async () => checkpoint.hash,
    tipHeight: async () => TIP,
    feeRate: async () => node.rate,
    ...(lifespan ? { coinRenewalStatus: async () => ({ lifespan, rates: node.rate }) } : {}),
  };
  if (pinned) {
    indexer.readSnapshot = async () => {
      const { view, coins } = node;
      return {
        ...indexer,
        snapshotIdentity: view,
        listUnspent: async (root) => unspentAt(root, coins),
        readCoinRenewalStatus: async () => {
          if (view !== node.view) throw new chronikMod.LotusSnapshotExpired();
          return node.statusUnavailable ? undefined : { lifespan, rates: node.rate };
        },
      };
    };
  }
  const wallet = await walletMod.LotusWallet.create({
    chainIdentifier: 'lotus-regtest', seed: bytes(17), indexer, checkpoint,
    storeFor: (address) => {
      firstAddress = address;
      return { load: () => node.stored || undefined, save: (text) => { node.stored = text; } };
    },
  });
  return { wallet, node };
}

const stored = (node) => JSON.parse(node.stored);

test('ageing coins are spent back to the wallet as one coin, once', async () => {
  await withViteModules(async (mods) => {
    const due = chainCoin(1, 40n * XPI, TIP + 50_000);
    const urgent = chainCoin(2, 30n * XPI, TIP + 5_000);
    const safe = chainCoin(3, 500n * XPI, TIP + 200_000);
    const { wallet, node } = await openWallet(mods, [due, urgent, safe]);
    assert.equal(await wallet.getBalance(), 570n * XPI);

    const preview = await wallet.coinRenewalPlan();
    assert.equal(preview.plan.transactions.length, 1);
    assert.equal(node.broadcasts.length, 0);

    const outcome = await wallet.renewCoins();
    assert.equal(node.broadcasts.length, 1);
    assert.equal(outcome.renewed.length, 1);
    const [renewal] = outcome.renewed;
    // Five years: 1,314,900 blocks, 262,980 of them free, the rest at one atom a block.
    assert.equal(renewal.fee, 1_051_920n);
    assert.equal(renewal.lifeBlocks, 1_314_900);
    assert.equal(renewal.value, 70n * XPI - 1_051_920n);
    assert.equal(renewal.coins, 2);
    assert.equal(renewal.atRisk, true);
    assert.equal(outcome.failed, 0n);
    // The coin that is safe is the one a locked wallet will next be reminded about.
    assert.equal(outcome.nextRenewalSeconds, (TIP + 200_000 - 131_490 - 1 - TIP) * 120);
    assert.equal(outcome.earliestExpirySeconds, (200_000 - 1) * 120);

    const record = stored(node);
    assert.equal(record.pending.length, 1);
    // The network has it now.
    node.states.set(record.pending[0].txid, 'pending');
    assert.deepEqual(record.pending[0].inputs.map((o) => o.txid).sort(), [due.txid, urgent.txid].sort());
    assert.deepEqual(record.sends.map(({ recipient, value, fee, purpose }) => ({ recipient, value, fee, purpose })), [
      { recipient: 'coin-renewal', value: String(70n * XPI - 1_051_920n), fee: '1051920', purpose: 'coin-renewal' },
    ]);
    // It went to a new address of the wallet's own, never a reused one.
    assert.equal(record.changeIndex, 1);
    // The renewed coins are claimed, so they are not spendable twice.
    assert.equal(await wallet.getBalance(), 500n * XPI);

    // Again, in this session and in another one over the same stored record: nothing more is sent.
    const again = await wallet.renewCoins();
    assert.deepEqual(again.renewed, []);
    assert.equal(node.broadcasts.length, 1);
    const other = await openWallet(mods, [due, urgent, safe], { store: node });
    assert.deepEqual((await other.wallet.renewCoins()).renewed, []);
    assert.equal(other.node.broadcasts.length, 0);

    // History shows it as a refresh that cost its fee.
    const rows = await wallet.getNativeTransfers();
    assert.deepEqual(rows.map(({ direction, purpose, fee, state }) => ({ direction, purpose, fee, state })), [
      { direction: 'sent', purpose: 'coin-renewal', fee: 1_051_920n, state: 'pending' },
    ]);
  });
});

test('a balance that can be cancelled is read again after a new block, in a browser without AbortSignal.any', () => withViteModules((mods) => withoutAnySignal(async () => {
  const { wallet } = await openWallet(mods, [chainCoin(1, 40n * XPI, TIP + 200_000)], { pinned: true });
  const { readSnapshot } = wallet.indexer;
  let reads = 0;
  wallet.indexer.readSnapshot = async (...args) => {
    reads += 1;
    if (reads === 1) throw new mods.chronikMod.LotusSnapshotExpired();
    return readSnapshot(...args);
  };
  assert.equal(await wallet.getBalance({ signal: new AbortController().signal }), 40n * XPI);
  assert.ok(reads > 1);
})));

// A9 / L6. Strangers can add coins until reading them takes longer than the time to the next block.
test('however many blocks come while the coins are read, the balance is read to its end', () => withViteModules(async (mods) => {
  const { wallet } = await openWallet(mods, [chainCoin(1, 40n * XPI, TIP + 200_000)], { pinned: true });
  const { readSnapshot } = wallet.indexer;
  const expiring = (viewOf) => {
    let reads = 0;
    wallet.indexer.readSnapshot = async (...args) => {
      const view = viewOf(++reads);
      const reader = await readSnapshot(...args);
      return { ...reader, snapshotIdentity: view ?? 'last', ...(view ? { listUnspent: async () => { throw new mods.chronikMod.LotusSnapshotExpired(); } } : {}) };
    };
    return () => reads;
  };
  expiring((read) => (read <= 7 ? `block ${read}` : undefined));
  const stopped = (error) => assert.fail(`new blocks stop the wallet: ${error.message}`);
  assert.equal(await wallet.getBalance().catch(stopped), 40n * XPI);

  // A node that shows no new block is asked four times, no more.
  const reads = expiring(() => 'one block');
  await assert.rejects(wallet.getBalance(), mods.chronikMod.LotusSnapshotExpired);
  assert.equal(reads(), 4);
}));

test('a renewal refused for its fee is planned again at the rate the node refused it with', async () => {
  await withViteModules(async (mods) => {
    const { wallet, node } = await openWallet(mods, [chainCoin(1, 2n * XPI, TIP + 9_000)]);
    const atOld = keyhashPaymentFee(1, 1, RATE);
    const atNew = keyhashPaymentFee(1, 1, rates(20_000n));
    // 2% of 2 XPI is 40,000 atoms, which is what the first attempt offers.
    node.refuse = () => {
      node.rate = { ...rates(20_000n), height: TIP };
      return `indexed-fee-too-low, required=${atNew} paid=40000 rate=20000`;
    };
    const outcome = await wallet.renewCoins();
    assert.equal(outcome.renewed.length, 1);
    assert.equal(node.broadcasts.length, 1);
    assert.ok(atNew > atOld);
    assert.equal(outcome.renewed[0].fee, 40_000n);
    assert.equal(outcome.failed, 0n);
    // Only the transaction that was accepted is on record.
    assert.equal(stored(node).pending.length, 1);
    assert.equal(stored(node).sends.length, 1);
  });
});

test('renewing a balance over the transaction limit signs and sends two valid payments', async () => {
  await withViteModules(async (mods) => {
    const cap = 1n << 62n;
    const large = chainCoin(1, cap, TIP + 5_000);
    const small = chainCoin(2, 2n * XPI, TIP + 6_000);
    const { wallet, node } = await openWallet(mods, [large, small], { pinned: true });
    const preview = await wallet.coinRenewalPlan();
    assert.deepEqual(preview.plan.transactions.map(({ value }) => value), [large.value, small.value]);

    const result = await wallet.renewCoins();
    assert.equal(result.failed, 0n);
    assert.deepEqual(result.renewed.map(({ value, fee }) => value + fee), [large.value, small.value]);
    assert.equal(node.broadcasts.length, 2);
    assert.deepEqual(stored(node).pending.map(({ inputs }) => inputs.map(({ txid }) => txid)), [[large.txid], [small.txid]]);
  });
});

for (const change of ['new confirmed view', 'higher fee', 'missing quote', 'unknown broadcast']) {
  test(`partial renewal keeps the accepted batch after ${change}`, async () => {
    await withViteModules(async (mods) => {
      const vectors = JSON.parse(await readFile(new URL('../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url), 'utf8'));
      assert.equal(vectors.schema, 'lotus/fee-vectors/11');
      const row = vectors.rate_vectors.find(({ name }) => name === 'regtest-launch-h=101');
      const initial = {
        relayAtomsPerKcu: BigInt(row.rate_per_kcu), floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
        dustLimitAtoms: BigInt(row.dust_limit_atoms), height: TIP,
      };
      const large = Array.from({ length: 50 }, (_, i) => chainCoin(i + 1, 4n * XPI, TIP + 1_000));
      const small = chainCoin(51, 700_000n, TIP + 2_000);
      const { wallet, node } = await openWallet(mods, [...large, small], { pinned: true });
      node.rate = initial;
      await wallet.getBalance();
      let attempts = 0;
      const replacement = chainCoin(52, small.value, small.expiryHeight);
      node.onBroadcast = async () => {
        attempts++;
        if (attempts === 1 && (change === 'new confirmed view' || change === 'missing quote')) {
          node.view = 'replacement';
          node.coins = [...large, change === 'new confirmed view' ? replacement : small];
          if (change === 'missing quote') node.statusUnavailable = true;
          await wallet.getBalance();
        }
        if (attempts === 2 && change === 'higher fee') {
          node.view = 'replacement';
          node.rate = {
            ...initial, relayAtomsPerKcu: initial.relayAtomsPerKcu * 2n,
            floorAtomsPerKcu: initial.floorAtomsPerKcu * 2n,
          };
          const required = keyhashPaymentFee(1, 1, node.rate);
          throw new mods.chronikMod.LotusBroadcastRefused(`indexed-fee-too-low, required=${required} paid=${small.value / 50n} rate=${node.rate.relayAtomsPerKcu}`);
        }
        if (attempts === 2 && change === 'unknown broadcast') throw new Error('Connection closed');
      };

      if (change === 'unknown broadcast') {
        await assert.rejects(() => wallet.renewCoins(), mods.chainTypesMod.NativeTransactionSubmissionError);
        const journal = stored(node);
        assert.equal(attempts, 2);
        assert.equal(node.broadcasts.length, 1);
        assert.equal(journal.sends.length, 2);
        assert.equal(journal.pending.length, 2);
        assert.equal(journal.pending[0].raw, node.broadcasts[0]);
        assert.equal(wallet.getUnresolvedNativeTransaction()?.rawTransactions[0], journal.pending[1].raw);
        return;
      }

      const result = await wallet.renewCoins();
      const journal = stored(node);
      assert.equal(result.renewed[0].coins, 50);
      assert.equal(journal.pending[0].inputs.length, 50);
      assert.equal(journal.pending[0].raw, node.broadcasts[0]);
      if (change === 'new confirmed view') {
        assert.equal(result.renewed.length, 2);
        assert.deepEqual(journal.pending[1].inputs, [{ txid: replacement.txid, outIdx: 0 }]);
        assert.equal(result.failed, 0n);
      } else {
        assert.equal(result.renewed.length, 1);
        assert.equal(journal.pending.length, 1);
        if (change === 'higher fee') {
          assert.deepEqual(result.tooSmall?.value, small.value);
          assert.equal(result.failed, 0n);
        } else {
          assert.equal(attempts, 1);
          assert.equal(result.failed, small.value);
        }
      }
    });
  });
}

test('a renewal refused because a coin is gone is dropped and reported, not retried in a loop', async () => {
  await withViteModules(async (mods) => {
    const { wallet, node } = await openWallet(mods, [chainCoin(1, 20n * XPI, TIP - 10)]);
    node.refuse = 'bad-txns-inputs-missingorspent';
    const outcome = await wallet.renewCoins();
    assert.deepEqual(outcome.renewed, []);
    assert.equal(outcome.failed, 20n * XPI);
    assert.equal(node.broadcasts.length, 0);
    assert.deepEqual(stored(node).pending, []);
    assert.deepEqual(stored(node).sends, []);
    const notices = mods.copy.expiryNotices(outcome);
    assert.deepEqual(notices.map((n) => n.id), ['failed']);
  });
});

test('unspent coins with an unknown expiry stay in the balance and are skipped by renewal', async () => {
  await withViteModules(async (mods) => {
    const undated = chainCoin(1, 7n * XPI, undefined);
    const fine = chainCoin(2, 100n * XPI, TIP + 250_000);
    const { wallet, node } = await openWallet(mods, [undated, fine]);
    assert.equal(await wallet.getBalance(), 107n * XPI);
    const outcome = await wallet.renewCoins();
    assert.equal(node.broadcasts.length, 0);
    assert.deepEqual(mods.copy.expiryNotices(outcome), []);
    assert.equal(await wallet.getBalance(), 107n * XPI);
  });
});

test('a 0-value copy of a token never says that funds of the user expire', async () => {
  await withViteModules(async (mods) => {
    const { expiryNotices, rememberExpiry, lockedExpiryPrompt } = mods.copy;
    const memory = new Map();
    globalThis.localStorage = {
      getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: (k) => memory.delete(k),
    };
    const now = Date.UTC(2027, 0, 1);
    const tokenId = 'ab'.repeat(32);
    const fresh = chainCoin(9, 100n * XPI, TIP + 250_000);
    const says = async (coins) => {
      memory.clear();
      const { wallet, node } = await openWallet(mods, coins);
      await wallet.getBalance();
      const outcome = await wallet.renewCoins();
      assert.equal(node.broadcasts.length, 0);
      rememberExpiry(outcome, now);
      return {
        notices: expiryNotices(outcome, now).map((notice) => notice.id),
        lockedToday: lockedExpiryPrompt(now),
        dates: memory.values().next().value,
      };
    };
    const without = await says([fresh]);
    assert.deepEqual(without.notices, []);
    const rules = { transferRulesRoot: 'cd'.repeat(32) };
    for (const [label, copies] of [
      ['about to expire', [chainCoin(1, 0n, TIP + 100, { tokenId })]],
      ['expired', [chainCoin(1, 0n, TIP - 5, { tokenId })]],
      ['still young', [chainCoin(1, 0n, TIP + 200_000, { tokenId })]],
      ['two, one under transfer rules', [chainCoin(1, 0n, TIP + 100, { tokenId }), chainCoin(2, 0n, TIP - 5, { tokenId, ...rules })]],
    ]) {
      assert.deepEqual(await says([...copies, fresh]), without, `a 0-value copy, ${label}: the wallet says that funds expire`);
      assert.equal((await says(copies)).dates, undefined, `only a 0-value copy, ${label}: the locked screen has a date for funds that do not exist`);
    }
    // One real atom is a token of the user, and the warning is right.
    assert.deepEqual((await says([chainCoin(1, 1n, TIP + 100, { tokenId }), fresh])).notices, ['tokens']);
  });
});

test('a node that publishes no lifespan changes nothing', async () => {
  await withViteModules(async (mods) => {
    const { wallet, node } = await openWallet(mods, [chainCoin(1, 7n * XPI, undefined)], { lifespan: null });
    assert.equal(await wallet.getBalance(), 7n * XPI);
    const outcome = await wallet.renewCoins();
    assert.equal(outcome.lifespan, undefined);
    assert.equal(await wallet.coinRenewalPlan(), undefined);
    assert.equal(node.broadcasts.length, 0);
    assert.deepEqual(mods.copy.expiryNotices(outcome), []);
  });
});

test('what the person reads: the quiet line, small funds, tokens, and the locked screen', async () => {
  await withViteModules(async (mods) => {
    const { expiryNotices, refreshedLine, rememberExpiry, lockedExpiryPrompt, forgetExpiry, plainDuration } = mods.copy;
    assert.equal(refreshedLine(10_000n), "Refreshed your funds so they don't expire. Cost: 0.01 XPI.");
    assert.equal(plainDuration(131_490 * 120), '6 months');
    const now = Date.UTC(2027, 0, 1);
    const day = 86_400;
    const base = { lifespan: LIFESPAN, renewed: [], failed: 0n, tooSmall: undefined, tokens: undefined,
      nextRenewalSeconds: 30 * day, earliestExpirySeconds: 200 * day };

    const routine = expiryNotices({ ...base, renewed: [{ txid: 'a', value: 5n * XPI, fee: 10_000n, coins: 3, lifeBlocks: 1, lifeSeconds: 1, atRisk: false }] }, now);
    assert.deepEqual(routine, [{ id: 'refreshed', tone: 'quiet', text: "Refreshed your funds so they don't expire. Cost: 0.01 XPI." }]);

    const rescued = expiryNotices({ ...base, renewed: [{ txid: 'a', value: 5n * XPI, fee: 10_000n, coins: 1, lifeBlocks: 1, lifeSeconds: 1, atRisk: true }] }, now);
    assert.equal(rescued[0].tone, 'warning');
    assert.match(rescued[0].text, /^5\.00 XPI was close to or past its expiry date, when someone else could have claimed it\. It is being refreshed now\. Cost: 0\.01 XPI\./);

    const small = expiryNotices({ ...base, tooSmall: { value: 300_000n, coins: 2, secondsLeft: 10 * day } }, now);
    assert.equal(small[0].text,
      '0.30 XPI is too small to be worth refreshing: the fee would be more than 2% of it. It expires around '
        + `${new Date(now + 10 * day * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}. `
        + 'After that, someone else can claim it. Spend it, or receive more funds so it can be refreshed with them.');
    const tokens = expiryNotices({ ...base, tokens: { coins: 1, secondsLeft: -5 } }, now);
    assert.equal(tokens[0].text,
      'Some of your tokens have passed their expiry date and someone else can claim them. The wallet does not '
        + 'refresh tokens for you. To keep them, send them to your own address.');
    for (const notice of [...routine, ...rescued, ...small, ...tokens])
      assert.doesNotMatch(notice.text, /UTXO|sweep|consolidat|coin|block|height/i);

    // The locked screen: two dates, nothing else, read without keys.
    const memory = new Map();
    globalThis.localStorage = {
      getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: (k) => memory.delete(k),
    };
    try {
      rememberExpiry(base, now);
      assert.deepEqual(Object.keys(JSON.parse([...memory.values()][0])).sort(), ['expiresAt', 'refreshFrom']);
      assert.equal(lockedExpiryPrompt(now + 29 * day * 1000), '');
      assert.match(lockedExpiryPrompt(now + 31 * day * 1000),
        /^Some of your funds need refreshing before .*\. Unlock your wallet and it will do this for you\. After that date, someone else could claim them\.$/);
      assert.match(lockedExpiryPrompt(now + 201 * day * 1000),
        /^Some of your funds passed their expiry date on .*, and someone else can now claim them\. Unlock your wallet to refresh what is still there\.$/);
      // Funds that could not be refreshed keep the prompt up from now on.
      rememberExpiry({ ...base, tooSmall: { value: 1n, coins: 1, secondsLeft: 5 * day }, earliestExpirySeconds: 5 * day }, now);
      assert.notEqual(lockedExpiryPrompt(now + 1000), '');
      forgetExpiry();
      assert.equal(lockedExpiryPrompt(now + 400 * day * 1000), '');
    } finally {
      delete globalThis.localStorage;
    }
  });
});
