import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';

const bytes = (fill) => new Uint8Array(32).fill(fill);

async function withViteModules(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    const rainMod = await server.ssrLoadModule('/src/rain.js');
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const sdkMod = await server.ssrLoadModule('@givelotus/nakamoto/lotus');
    const cborMod = await server.ssrLoadModule('/src/rapture-cbor.js');
    await fn({ rainMod, walletMod, networkMod, sdkMod, cborMod });
  } finally {
    await server.close();
  }
}

test('computeRainPercentAtoms and splitRainAtoms use exact BigInt math and enforce dust limit', async () => {
  await withViteModules(async ({ rainMod }) => {
    const {
      RAIN_DUST_LIMIT_ATOMS,
      computeRainPercentAtoms,
      resolveRainTotalAtoms,
      splitRainAtoms,
    } = rainMod;

    // 100.000001 XPI = 100_000_001n atoms
    assert.equal(computeRainPercentAtoms(100_000_001n, 1), 1_000_000n);
    assert.equal(computeRainPercentAtoms(100_000_001n, 5), 5_000_000n);
    assert.equal(computeRainPercentAtoms(100_000_001n, 10), 10_000_000n);
    assert.equal(computeRainPercentAtoms(100_000_001n, 25), 25_000_000n);
    assert.throws(() => computeRainPercentAtoms(50n, 1), /zero/);

    // AVU / USD / XPI resolution
    const rate = { avuPerXpi: 2, avuPerUsd: 100, usdPerXpi: 0.02, xpiAvailable: true };
    assert.equal(
      resolveRainTotalAtoms({ mode: 'exact', amountInput: '1.5', unit: 'XPI', priceReference: rate }),
      1_500_000n,
    );
    assert.equal(
      resolveRainTotalAtoms({ mode: 'exact', amountInput: '4', unit: 'AVU', priceReference: rate }),
      2_000_000n,
    );
    assert.equal(
      resolveRainTotalAtoms({ mode: 'exact', amountInput: '0.04', unit: 'USD', priceReference: rate }),
      2_000_000n,
    );

    // Exact remainder distribution without float drift
    const shares = splitRainAtoms(10_003n, 3, RAIN_DUST_LIMIT_ATOMS);
    assert.deepEqual(shares, [3_335n, 3_334n, 3_334n]);
    assert.equal(shares.reduce((a, b) => a + b, 0n), 10_003n);

    // Dust limit enforcement: floor(1091 / 2) = 545 < 546
    assert.throws(() => splitRainAtoms(1091n, 2, RAIN_DUST_LIMIT_ATOMS), /dust limit/);
    assert.deepEqual(splitRainAtoms(1092n, 2, RAIN_DUST_LIMIT_ATOMS), [546n, 546n]);
  });
});

test('pickRandomRainRecipients deduplicates and bounds 1..100 contacts', async () => {
  await withViteModules(async ({ rainMod }) => {
    const { pickRandomRainRecipients } = rainMod;
    const pool = [
      { address: 'rxpi1aaa', label: 'Alice' },
      { address: 'RXPI1AAA', label: 'Alice Dup' },
      { address: 'rxpi1bbb', label: 'Bob' },
      { address: 'rxpi1ccc', label: 'Charlie' },
      { address: 'rxpi1ddd', label: 'Dave' },
    ];
    let step = 0;
    const deterministicRng = (bound) => {
      step = (step + 1) % bound;
      return step;
    };
    const picked = pickRandomRainRecipients(pool, 3, deterministicRng);
    assert.equal(picked.length, 3);
    assert.equal(new Set(picked.map((p) => p.address)).size, 3);

    const capped = pickRandomRainRecipients(pool, 100, deterministicRng);
    assert.equal(capped.length, 4);
  });
});

test('executeLotusRain builds one atomic multi-output tx and sends private per-recipient CBOR receipts', async () => {
  await withViteModules(async ({ rainMod, walletMod, networkMod, sdkMod, cborMod }) => {
    const { executeLotusRain } = rainMod;
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { lotusAddressRoot } = networkMod;
    const {
      LOTUS_REGTEST,
      decodeLotusTransaction,
      deriveLotusPaymentCodeKeys,
      encodeLotusPaymentCodeAddress,
    } = sdkMod;
    const { decryptPayreqEnvelope, payreqTopicHashHex } = cborMod;

    const checkpoint = { height: 0, hash: '11'.repeat(32) };
    let firstAddress = '';
    const broadcastedRaw = [];

    const indexer = {
      listUnspent: async (root) =>
        root === lotusAddressRoot('regtest', firstAddress)
          ? [{ txid: '22'.repeat(32), outIdx: 0, value: 50_000_000n, height: 1, coinbase: false }]
          : [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async (raw) => {
        broadcastedRaw.push(raw);
      },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({ atomsPerKcu: 8_000n, height: 200 }),
    };

    const senderWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: bytes(11),
      indexer,
      checkpoint,
      storeFor: (addr) => {
        firstAddress = addr;
        return memoryLotusWalletStore();
      },
    });
    const senderKeys = deriveLotusPaymentCodeKeys(bytes(11));
    const senderPaymentCode = encodeLotusPaymentCodeAddress(LOTUS_REGTEST, senderKeys.code);

    // Recipient 1: Payment Code (inbox succeeds)
    const r1Keys = deriveLotusPaymentCodeKeys(bytes(22));
    const r1Code = encodeLotusPaymentCodeAddress(LOTUS_REGTEST, r1Keys.code);
    const r1Topic = payreqTopicHashHex(r1Keys.code.scanPublicKey);

    // Recipient 2: Payment Code (inbox fails with 500 — must not fail on-chain tx)
    const r2Keys = deriveLotusPaymentCodeKeys(bytes(33));
    const r2Code = encodeLotusPaymentCodeAddress(LOTUS_REGTEST, r2Keys.code);
    const r2Topic = payreqTopicHashHex(r2Keys.code.scanPublicKey);

    // Recipient 3: Direct address (no Payment Code inbox)
    const directWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: bytes(44),
      indexer: { ...indexer, listUnspent: async () => [] },
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    });
    const r3Addr = directWallet.localReceiveAddress().raw;

    const postedBodies = [];
    const mockFetch = async (url, init) => {
      assert.match(String(url), /\/api\/v1\/payreq\/inbox$/);
      const body = JSON.parse(init.body);
      postedBodies.push(body);
      if (body.topicHash === r2Topic) {
        return new Response(JSON.stringify({ error: 'inbox down' }), { status: 500 });
      }
      return new Response(JSON.stringify({ id: `msg-${postedBodies.length}`, created_at: Date.now() }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    };

    const result = await executeLotusRain({
      wallet: senderWallet,
      chain: LOTUS_REGTEST,
      recipients: [
        { address: r1Code, label: 'Alice' },
        { address: r2Code, label: 'Bob' },
        { address: r3Addr, label: 'Charlie' },
      ],
      totalAtoms: 3_000_002n,
      note: 'Rain check!',
      senderName: 'Sender',
      senderPaymentCode,
      senderKeys,
      payreqServerOrigin: 'https://wallet.lotus.net',
      fetchImpl: mockFetch,
    });

    assert.equal(broadcastedRaw.length, 1, 'Must broadcast ONE single atomic transaction');
    const decodedTx = decodeLotusTransaction(LOTUS_REGTEST, networkMod.fromHex(broadcastedRaw[0]));
    // r1: 2 outputs (burn + stealth), r2: 2 outputs (burn + stealth), r3: 1 output, + 1 change = 6 outputs
    assert.equal(decodedTx.outputs.length, 6);

    assert.equal(result.recipientCount, 3);
    assert.equal(result.paymentCodeCount, 2);
    assert.equal(result.notifiedCount, 1);
    assert.equal(result.failedNotifications.length, 1);
    assert.equal(result.failedNotifications[0].address, r2Code);

    // Verify r1 received private E2E CBOR receipt with ONLY their share (1_000_001n) and zero other recipients
    const r1Post = postedBodies.find((b) => b.topicHash === r1Topic);
    assert.ok(r1Post);
    const decrypted = decryptPayreqEnvelope({
      ciphertextBase64: r1Post.ciphertext,
      recipientSecretKey: r1Keys.scanSecret,
      recipientXOnlyPubkey: r1Keys.code.scanPublicKey,
    });
    assert.equal(decrypted.kind, 'payment_receipt');
    assert.equal(decrypted.body.amountSats, 1_000_001);
    assert.equal(decrypted.body.txid, result.txid);
    assert.equal(decrypted.body.memo, 'Rain check!');
    assert.equal(JSON.stringify(decrypted).includes(r2Code), false);
    assert.equal(JSON.stringify(decrypted).includes(r3Addr), false);

    senderKeys.scanSecret.fill(0);
    senderKeys.spendSecret.fill(0);
    r1Keys.scanSecret.fill(0);
    r1Keys.spendSecret.fill(0);
    r2Keys.scanSecret.fill(0);
    r2Keys.spendSecret.fill(0);
  });
});
