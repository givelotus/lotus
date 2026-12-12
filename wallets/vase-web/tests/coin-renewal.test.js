import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { keyhashPaymentFee } from '@givelotus/lotus-wallet';

const bytes = (fill) => new Uint8Array(32).fill(fill);
const rates = (relayAtomsPerKcu) => ({ relayAtomsPerKcu, floorAtomsPerKcu: relayAtomsPerKcu / 4n, dustLimitAtoms: 546n });
const RATE = rates(16_000n);
const XPI = 1_000_000n;
const TIP = 700_000;
// A one-year minimum at 120-second blocks, as the node would publish it.
const LIFESPAN = { height: TIP, targetBlockIntervalSeconds: 120, minBlocks: 262_980, maxBlocks: 21_024_000, rentAtomsPerBlockQ32: 1n << 32n };

async function withViteModules(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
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
async function openWallet({ walletMod, chronikMod, networkMod }, coins, { lifespan = LIFESPAN, store } = {}) {
  const checkpoint = { height: 0, hash: '11'.repeat(32) };
  const node = store ?? { stored: '' };
  Object.assign(node, {
    rate: { ...RATE, height: TIP }, refuse: undefined, broadcasts: [], states: node.states ?? new Map(),
  });
  let firstAddress = '';
  const indexer = {
    listUnspent: async (root) => (root === networkMod.lotusAddressRoot('regtest', firstAddress) ? coins : []),
    hasHistory: async () => false,
    listOutputs: async () => [],
    transactionState: async (txid) => node.states.get(txid) ?? 'unknown',
    broadcast: async (raw) => {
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
    assert.equal(outcome.lost, undefined);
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

test('coins the node no longer holds are not counted, and the person is told', async () => {
  await withViteModules(async (mods) => {
    const gone = chainCoin(1, 7n * XPI, undefined);
    const fine = chainCoin(2, 100n * XPI, TIP + 250_000);
    const { wallet, node } = await openWallet(mods, [gone, fine]);
    assert.equal(await wallet.getBalance(), 100n * XPI);
    const outcome = await wallet.renewCoins();
    assert.deepEqual(outcome.lost, { value: 7n * XPI, coins: 1 });
    assert.equal(node.broadcasts.length, 0);
    const [notice] = mods.copy.expiryNotices(outcome);
    assert.equal(notice.tone, 'loss');
    assert.equal(
      notice.text,
      '7.00 XPI in this wallet expired before it was refreshed and is gone. Funds that are not refreshed in time '
        + 'can be claimed by someone else. Open your wallet at least once every 6 months and it will refresh '
        + 'your funds for you.',
    );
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
    const base = { lifespan: LIFESPAN, renewed: [], failed: 0n, tooSmall: undefined, tokens: undefined, lost: undefined,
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
