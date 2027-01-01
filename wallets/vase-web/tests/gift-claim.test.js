import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { startVite } from './vite-server.mjs';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';

const feeVectors = JSON.parse(readFileSync(new URL(
  '../../../tools/lotus-v2-reference/vectors/fee_vectors.json',
  import.meta.url,
), 'utf8'));
assert.equal(feeVectors.schema, 'lotus/fee-vectors/11');

function feeRateFromVector(name) {
  const row = feeVectors.rate_vectors.find((vector) => vector.name === name);
  assert.ok(row, `missing fee rate vector ${name}`);
  return {
    relayAtomsPerKcu: BigInt(row.rate_per_kcu),
    floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
    dustLimitAtoms: BigInt(row.dust_limit_atoms),
  };
}

const bytes = (fill) => new Uint8Array(32).fill(fill);

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

async function withViteModules(fn, define = {}) {
  const server = await startVite({ define });
  try {
    const giftMod = await server.ssrLoadModule('/src/gift-claim.js');
    const walletMod = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const networkMod = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
    const sdkMod = await server.ssrLoadModule('@givelotus/nakamoto/lotus');
    const cborMod = await server.ssrLoadModule('/src/rapture-cbor.js');
    const inboxMod = await server.ssrLoadModule('/src/payreq-inbox.js');
    const notesMod = await server.ssrLoadModule('/src/notes.js');
    await fn({ giftMod, walletMod, networkMod, sdkMod, cborMod, inboxMod, notesMod, server });
  } finally {
    await server.close();
  }
}

test('retired commitment networks block payment links before wallet or indexer work', async () => {
  const reset = JSON.parse(readFileSync(new URL(
    '../../../tools/lotus-compiler/test/fixtures/reset-gift-claim.json', import.meta.url,
  ), 'utf8'));
  const registry = JSON.parse(readFileSync(new URL('../../../docs/lotus/network-profiles/v1.json', import.meta.url)));
  const historicalId = 'lotus-public-testnet-2';
  const historical = registry.profiles[historicalId];
  await withViteModules(async ({ giftMod, sdkMod, server }) => {
    const { paymentChain } = await server.ssrLoadModule('/src/live-wallet.js');
    const { default: GiftClaimView } = await server.ssrLoadModule('/src/GiftClaimView.vue');
    const retiredChain = Object.freeze({
      ...paymentChain,
      hash: Object.freeze({ kind: 'blake3-tagged', tagPrefix: 'Lotus/v2/' }),
    });

    assert.equal(paymentChain.chainId, reset.chainId);
    assert.equal(giftMod.chainNetworkName(paymentChain), 'regtest');
    assert.equal(giftMod.supportsGiftClaim(paymentChain), true);
    assert.equal(giftMod.supportsGiftClaim(sdkMod.LOTUS_REGTEST), true);
    assert.equal(giftMod.supportsGiftClaim(sdkMod.LOTUS_TESTNET), true);
    assert.equal(giftMod.supportsGiftClaim(sdkMod.lotusTestnetDescriptor(
      historicalId, historical.signing_chain_id_hex, historical.genesis_chronik_hex,
    )), true);
    assert.equal(giftMod.supportsGiftClaim(retiredChain), false);

    const unused = new Proxy({}, {
      get: (_target, key) => assert.fail(`Payment link touched ${String(key)}`),
    });
    const expected = { message: giftMod.GIFT_CLAIM_UNAVAILABLE };
    const parsedClaim = {
      network: 'regtest',
      encryptedClaimSecret: 'unused',
      refundHeight: 850_000n,
    };
    await assert.rejects(() => giftMod.createAndFundGift({
      chain: retiredChain, giftAtoms: 1_000_000n, wallet: unused,
      randomBytesFn: () => assert.fail('Payment link generated a secret'),
    }), expected);
    await assert.rejects(() => giftMod.claimGift({
      chain: retiredChain, indexer: unused, parsedLink: parsedClaim,
    }), expected);
    await assert.rejects(() => giftMod.refundGift({
      chain: retiredChain, indexer: unused, giftRecord: parsedClaim,
    }), expected);

    const render = (chain, props) => renderToString(createSSRApp(GiftClaimView, {
      chain, open: true, ...props,
    }));
    for (const claim of [parsedClaim, { isShortBlob: true }]) {
      const html = await render(retiredChain, { mode: 'claim', parsedClaim: claim });
      assert.ok(html.includes(giftMod.GIFT_CLAIM_UNAVAILABLE));
      assert.doesNotMatch(html, /data-testid="gift-claim-btn"/);
    }
    const createHtml = await render(retiredChain, { mode: 'create' });
    assert.ok(createHtml.includes(giftMod.GIFT_CLAIM_UNAVAILABLE));
    assert.doesNotMatch(createHtml, /data-testid="gift-create-btn"/);
    for (const chain of [paymentChain, sdkMod.LOTUS_REGTEST, sdkMod.LOTUS_TESTNET]) {
      assert.match(
        await render(chain, { mode: 'claim', parsedClaim }),
        /data-testid="gift-claim-btn"/,
      );
      assert.match(
        await render(chain, { mode: 'create' }),
        /data-testid="gift-create-btn"/,
      );
    }
  }, {
    __VASE_REGTEST_CAPTURE__: JSON.stringify({
      profile: { signing_chain_id_hex: reset.chainId },
    }),
  });
});

test('GiftClaim compiles real lotus/contract-artifact/2, enforces dust + claim fee, and strips #k from location', async () => {
  await withViteModules(async ({ giftMod, sdkMod }) => {
    const {
      assertGiftClaimNetwork,
      assertGiftFundingAmount,
      buildGiftClaimArtifact,
      buildGiftClaimUrl,
      consumeClaimHashFromLocation,
      estimateGiftClaimFeeAtoms,
      parseGiftClaimFragment,
      redactGiftSecret,
    } = giftMod;
    const { LOTUS_REGTEST } = sdkMod;

    const claimKeyHex = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
    const refundKeyHex = 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13';
    const artifact = buildGiftClaimArtifact({
      claimKeyHex,
      refundKeyHex,
      refundHeight: 5000n,
    });
    assert.equal(artifact.schema, 'lotus/contract-artifact/2');
    assert.equal(artifact.contract, 'GiftClaim');
    assert.deepEqual(artifact.methods.map((m) => m.name), ['claim', 'refund']);

    const feeRate = feeRateFromVector('mainnet-I=1/2');
    const claimFee = estimateGiftClaimFeeAtoms({
      chain: LOTUS_REGTEST,
      artifact,
      giftAtoms: 100_000n,
      feeRate,
    });
    assert.ok(claimFee > 0n);
    const higherFee = estimateGiftClaimFeeAtoms({
      chain: LOTUS_REGTEST,
      artifact,
      giftAtoms: 100_000n,
      feeRate: feeRateFromVector('mainnet-I=2'),
    });
    assert.ok(higherFee > claimFee);
    assert.throws(
      () => estimateGiftClaimFeeAtoms({ chain: LOTUS_REGTEST, artifact, giftAtoms: 100_000n }),
      /did not report its current fee/,
    );

    // The dust vector exercises rounding up of the 1% wallet margin.
    const minGift = feeRate.dustLimitAtoms + (feeRate.dustLimitAtoms + 99n) / 100n + claimFee;
    assert.throws(
      () => assertGiftFundingAmount(minGift - 1n, claimFee, feeRate.dustLimitAtoms),
      /at least/,
    );
    assertGiftFundingAmount(minGift, claimFee, feeRate.dustLimitAtoms);

    // Build & parse URL + immediate replaceState hash stripping
    const claimSecret = bytes(7);
    const refundPub = bytes(9);
    const txid = 'ab'.repeat(32);
    const url = buildGiftClaimUrl({
      network: 'regtest',
      claimSecretBytes: claimSecret,
      refundPubkeyBytes: refundPub,
      refundHeight: 5000n,
      txid,
      vout: 0,
      note: 'Happy birthday!',
      senderPaymentCode: 'rxpi1senderpaymentcodeexample',
      senderName: 'Alice',
    });
    assert.match(url, /^https:\/\/xpi\.cash\/c#v=1&/);

    const hashPart = url.slice(url.indexOf('#'));
    const replaceCalls = [];
    const fakeLocation = { pathname: '/claim', search: '', hash: hashPart };
    const fakeHistory = {
      replaceState: (_state, _title, nextUrl) => {
        replaceCalls.push(nextUrl);
        fakeLocation.hash = '';
      },
    };
    const parsed = consumeClaimHashFromLocation(fakeLocation, fakeHistory);
    assert.equal(replaceCalls.length, 1);
    assert.equal(replaceCalls[0], '/claim');
    assert.equal(fakeLocation.hash, '');
    assert.equal(parsed.network, 'regtest');
    assert.equal(parsed.txid, txid);
    assert.equal(parsed.vout, 0);
    assert.equal(parsed.refundHeight, 5000n);
    assert.equal(parsed.note, 'Happy birthday!');
    assert.equal(parsed.senderPaymentCode, 'rxpi1senderpaymentcodeexample');
    assert.equal(parsed.senderName, 'Alice');

    // Network mismatch & #fragment-only enforcement fail closed
    assert.throws(() => assertGiftClaimNetwork('testnet', 'mainnet'), /This gift is for testnet/);
    assert.throws(() => parseGiftClaimFragment('https://xpi.cash/c#v=2&n=regtest'), /Unsupported gift claim version/);
    assert.throws(() => parseGiftClaimFragment(`?${hashPart.slice(1)}`), /#fragment/);
    assert.throws(() => parseGiftClaimFragment(`https://xpi.cash/c?${hashPart.slice(1)}`), /#fragment/);

    // Redaction scrubs #k from logs/errors
    const redacted = redactGiftSecret(`Error opening ${url}`);
    assert.equal(redacted.includes(bytes(7).toString()), false);
    assert.match(redacted, /k=\[REDACTED\]/);
  });
});

test('createAndFundGift -> claimGift -> already-claimed check -> refundGift at >= refund_height', async () => {
  await withViteModules(async ({ giftMod, walletMod, networkMod, sdkMod }) => {
    const {
      buildGiftClaimArtifact,
      claimGift,
      createAndFundGift,
      listPendingGifts,
      parseGiftClaimFragment,
      quoteGiftFunding,
      refundGift,
    } = giftMod;
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { lotusAddressRoot } = networkMod;
    const { LOTUS_REGTEST, decodeLotusTransaction } = sdkMod;

    const checkpoint = { height: 0, hash: '11'.repeat(32) };
    const feeRate = feeRateFromVector('regtest-launch-h=101');
    const quoteArtifact = buildGiftClaimArtifact({
      claimKeyHex: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      refundKeyHex: 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
      refundHeight: 300n,
    });
    const minimumPayout = feeRate.dustLimitAtoms + (feeRate.dustLimitAtoms + 99n) / 100n;
    const previousMinimum = minimumPayout + giftMod.estimateGiftClaimFeeAtoms({
      chain: LOTUS_REGTEST,
      artifact: quoteArtifact,
      giftAtoms: minimumPayout,
      feeRate,
    });
    assert.equal(previousMinimum, 22_488n);
    const giftAtoms = 23_568n;
    const { claimFeeAtoms, refundFeeAtoms } = quoteGiftFunding({
      chain: LOTUS_REGTEST,
      artifact: quoteArtifact,
      refundHeight: 300n,
      giftAtoms,
      feeRate,
    });
    assert.equal(minimumPayout + claimFeeAtoms, previousMinimum);
    assert.equal(minimumPayout + refundFeeAtoms, giftAtoms);
    let senderFirstAddress = '';
    let tipHeightValue = 200;
    const broadcastedRaw = [];
    const contractUtxos = new Map();

    const indexer = {
      listUnspent: async (root) => {
        if (root === lotusAddressRoot('regtest', senderFirstAddress)) {
          return [{ txid: '22'.repeat(32), outIdx: 0, value: 20_000_000n, height: 1, coinbase: false }];
        }
        return contractUtxos.get(root) ?? [];
      },
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async (id) => (
        broadcastedRaw.some((entry) => entry.txid === id) ? 'confirmed' : 'unknown'
      ),
      broadcast: async (raw) => {
        const decoded = decodeLotusTransaction(LOTUS_REGTEST, networkMod.fromHex(raw));
        // Compute txid via networkMod or store raw; we'll track the last broadcasted raw
        broadcastedRaw.push({ raw, decoded, txid: '' });
      },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => tipHeightValue,
      feeRate: async () => ({ ...feeRate, height: tipHeightValue }),
    };

    const seed = bytes(55);
    const senderWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed,
      indexer,
      checkpoint,
      storeFor: (addr) => {
        senderFirstAddress = addr;
        return memoryLotusWalletStore();
      },
    });

    const storage = makeMemoryStorage();
    const creation = {
      wallet: senderWallet,
      chain: LOTUS_REGTEST,
      seed,
      checkpoint: checkpoint.hash,
      expiryBlocks: 100,
      note: 'For Alice',
      recipientLabel: 'Alice',
      useShortLink: false,
      storage,
    };
    for (const amount of [previousMinimum, giftAtoms - 1n]) {
      await assert.rejects(
        () => createAndFundGift({ ...creation, giftAtoms: amount }),
        /at least 0\.023568 XPI/,
      );
    }
    assert.equal(broadcastedRaw.length, 0);
    assert.deepEqual(listPendingGifts(checkpoint.hash, storage), []);
    const created = await createAndFundGift({ ...creation, giftAtoms });

    assert.equal(broadcastedRaw.length, 1);
    assert.equal(broadcastedRaw[0].decoded.outputs[0].value, giftAtoms);
    broadcastedRaw[0].txid = created.gift.txid;
    // Funding spends one keyhash coin and creates two outputs with the shared
    // payment vector's wire size and rates. Only the spent coin invokes a script.
    const funding = feeVectors.vectors.find((vector) => vector.name === 'keyhash-payment-1in-2out');
    assert.ok(funding);
    assert.equal(feeRate.relayAtomsPerKcu, BigInt(funding.rate_per_kcu));
    assert.equal(feeRate.floorAtomsPerKcu, BigInt(funding.floor_rate_per_kcu));
    assert.equal(networkMod.fromHex(broadcastedRaw[0].raw).length, funding.size_bytes);
    assert.equal(created.feeAtoms, BigInt(funding.relay_fee_atoms));

    // Pending Gifts persisted BEFORE returning shareUrl, and contains zero #k secret
    const pending = listPendingGifts(checkpoint.hash, storage);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].txid, created.gift.txid);
    assert.equal(pending[0].refundHeight, '300');
    assert.equal(JSON.stringify(pending).includes('claimSecret'), false);

    const parsed = parseGiftClaimFragment(created.shareUrl);
    const artifact = buildGiftClaimArtifact({
      claimKeyHex: parsed.claimPubkeyHex,
      refundKeyHex: parsed.refundPubkeyHex,
      refundHeight: parsed.refundHeight,
    });

    // Seed contract UTXO in mock Chronik
    contractUtxos.set(artifact.policy.root, [
      { txid: created.gift.txid, outIdx: 0, value: giftAtoms, height: 201, coinbase: false },
    ]);

    // Recipient claims
    const recipientWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: bytes(66),
      indexer: { ...indexer, listUnspent: async () => [] },
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    });
    const destAddr = recipientWallet.localReceiveAddress().raw;

    const claimed = await claimGift({
      chain: LOTUS_REGTEST,
      indexer,
      parsedLink: parsed,
      destinationAddress: destAddr,
    });
    assert.equal(broadcastedRaw.length, 2);
    assert.equal(claimed.sweptAtoms, giftAtoms - claimFeeAtoms);
    assert.equal(claimed.feeAtoms, claimFeeAtoms);
    assert.equal(claimed.sweptAtoms + claimed.feeAtoms, giftAtoms);
    assert.equal(
      claimed.feeAtoms,
      giftMod.estimateGiftClaimFeeAtoms({
        chain: LOTUS_REGTEST,
        artifact,
        giftAtoms,
        destinationRootHex: lotusAddressRoot('regtest', destAddr),
        feeRate,
      }),
    );

    // A node that publishes no fee rate: the claim is not attempted.
    await assert.rejects(
      () => claimGift({
        chain: LOTUS_REGTEST,
        indexer: { ...indexer, feeRate: async () => undefined },
        parsedLink: parseGiftClaimFragment(created.shareUrl),
        destinationAddress: destAddr,
      }),
      /did not report its current fee/,
    );
    assert.equal(broadcastedRaw.length, 2);

    // Once UTXO is spent, opening the same link fails cleanly with "This gift has already been claimed"
    contractUtxos.set(artifact.policy.root, []);
    const reparsed = parseGiftClaimFragment(created.shareUrl);
    await assert.rejects(
      () => claimGift({
        chain: LOTUS_REGTEST,
        indexer,
        parsedLink: reparsed,
        destinationAddress: destAddr,
      }),
      /This gift has already been claimed/,
    );

    // Test refund branch: restore UTXO, verify refund fails before height 300 and succeeds at 300
    contractUtxos.set(artifact.policy.root, [
      { txid: created.gift.txid, outIdx: 0, value: giftAtoms, height: 201, coinbase: false },
    ]);
    tipHeightValue = 299;
    await assert.rejects(
      () => refundGift({
        chain: LOTUS_REGTEST,
        indexer,
        seed,
        giftRecord: pending[0],
        destinationAddress: senderFirstAddress,
        checkpoint: checkpoint.hash,
        storage,
      }),
      /Reclaimable at block 300/,
    );

    tipHeightValue = 300;
    const refunded = await refundGift({
      chain: LOTUS_REGTEST,
      indexer,
      seed,
      giftRecord: pending[0],
      destinationAddress: senderFirstAddress,
      checkpoint: checkpoint.hash,
      storage,
    });
    assert.equal(broadcastedRaw.length, 3);
    assert.deepEqual(broadcastedRaw[2].decoded.lock, { kind: 1, value: 300n });
    assert.equal(refunded.refundedAtoms, minimumPayout);
    assert.equal(refunded.feeAtoms, refundFeeAtoms);
    const updatedPending = listPendingGifts(checkpoint.hash, storage);
    assert.equal(updatedPending[0].status, 'refunded');
  });
});

test('4-digit PIN encryption, theme parsing, wrong-PIN rejection, and History note persistence', async () => {
  await withViteModules(async ({ giftMod, walletMod, networkMod, sdkMod, notesMod }) => {
    const {
      buildGiftClaimArtifact,
      claimGift,
      createAndFundGift,
      decryptClaimSecretWithPin,
      encryptClaimSecretWithPin,
      parseGiftClaimFragment,
      redactGiftSecret,
    } = giftMod;
    const { getPaymentNote } = notesMod;
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { lotusAddressRoot } = networkMod;
    const { LOTUS_REGTEST } = sdkMod;

    // PIN encrypt/decrypt roundtrip + wrong PIN rejection
    const secret = bytes(88);
    const ek = await encryptClaimSecretWithPin(secret, '4829');
    const decrypted = await decryptClaimSecretWithPin(ek, '4829');
    assert.deepEqual(decrypted, secret);
    await assert.rejects(() => decryptClaimSecretWithPin(ek, '0000'), /Incorrect 4-digit PIN/);
    assert.match(redactGiftSecret(`https://xpi.cash/c#v=1&ek=${ek}&t=red-envelope`), /ek=\[REDACTED\]/);

    // Full PIN-protected createAndFundGift -> claimGift with History note persistence
    const checkpoint = { height: 0, hash: '22'.repeat(32) };
    let senderFirstAddress = '';
    const contractUtxos = new Map();
    const indexer = {
      listUnspent: async (root) => {
        if (root === lotusAddressRoot('regtest', senderFirstAddress)) {
          return [{ txid: '33'.repeat(32), outIdx: 0, value: 20_000_000n, height: 1, coinbase: false }];
        }
        return contractUtxos.get(root) ?? [];
      },
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'confirmed',
      broadcast: async () => {},
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({ relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 }),
    };

    const seed = bytes(77);
    const senderWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed,
      indexer,
      checkpoint,
      storeFor: (addr) => {
        senderFirstAddress = addr;
        return memoryLotusWalletStore();
      },
    });

    const senderStorage = makeMemoryStorage();
    const created = await createAndFundGift({
      wallet: senderWallet,
      chain: LOTUS_REGTEST,
      seed,
      checkpoint: checkpoint.hash,
      giftAtoms: 1_500_000n,
      expiryBlocks: 100,
      note: 'Gong Xi Fa Cai!',
      theme: 'red-envelope',
      pin: '1357',
      useShortLink: false,
      storage: senderStorage,
    });
    assert.equal(created.pin, '1357');
    assert.equal(created.theme, 'red-envelope');
    assert.match(created.shareUrl, /&ek=/);
    assert.match(created.shareUrl, /&t=red-envelope/);
    assert.equal(created.shareUrl.includes('&k='), false);

    // Sender's funding tx note saved to History immediately
    assert.equal(getPaymentNote(checkpoint.hash, created.gift.txid, senderStorage), 'Gong Xi Fa Cai!');

    const parsed = parseGiftClaimFragment(created.shareUrl);
    assert.equal(parsed.pinProtected, true);
    assert.equal(parsed.theme, 'red-envelope');
    assert.equal(parsed.note, 'Gong Xi Fa Cai!');

    const artifact = buildGiftClaimArtifact({
      claimKeyHex: parsed.claimPubkeyHex,
      refundKeyHex: parsed.refundPubkeyHex,
      refundHeight: parsed.refundHeight,
    });
    contractUtxos.set(artifact.policy.root, [
      { txid: created.gift.txid, outIdx: 0, value: 1_500_000n, height: 201, coinbase: false },
    ]);

    const recipientWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: bytes(99),
      indexer: { ...indexer, listUnspent: async () => [] },
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    });
    const destAddr = recipientWallet.localReceiveAddress().raw;
    const recipientStorage = makeMemoryStorage();

    // Wrong PIN rejected
    await assert.rejects(
      () => claimGift({
        chain: LOTUS_REGTEST,
        indexer,
        parsedLink: parsed,
        destinationAddress: destAddr,
        pin: '9999',
        checkpoint: checkpoint.hash,
        storage: recipientStorage,
      }),
      /Incorrect 4-digit PIN/,
    );

    // Right PIN succeeds and saves sender note to recipient's History for claimTxid
    const claimed = await claimGift({
      chain: LOTUS_REGTEST,
      indexer,
      parsedLink: parsed,
      destinationAddress: destAddr,
      pin: '1357',
      checkpoint: checkpoint.hash,
      storage: recipientStorage,
    });
    assert.equal(getPaymentNote(checkpoint.hash, claimed.txid, recipientStorage), 'Gong Xi Fa Cai!');
  });
});

test('two-layer blind envelope, short /api/v1/claims link, serverless fallback, and share message format', async () => {
  await withViteModules(async ({ giftMod, walletMod, networkMod, sdkMod }) => {
    const {
      buildGiftClaimArtifact,
      claimGift,
      consumeClaimHashFromLocation,
      createAndFundGift,
      decryptTwoLayerClaimInner,
      decryptTwoLayerClaimOuter,
      formatGiftShareMessage,
    } = giftMod;
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { lotusAddressRoot } = networkMod;
    const { LOTUS_REGTEST } = sdkMod;

    const checkpoint = { height: 0, hash: '44'.repeat(32) };
    let senderFirstAddress = '';
    const contractUtxos = new Map();
    const storedBlobs = new Map();

    const indexer = {
      listUnspent: async (root) => {
        if (root === lotusAddressRoot('regtest', senderFirstAddress)) {
          return [
            { txid: '55'.repeat(32), outIdx: 0, value: 20_000_000n, height: 1, coinbase: false },
            { txid: '55'.repeat(32), outIdx: 1, value: 20_000_000n, height: 1, coinbase: false },
          ];
        }
        return contractUtxos.get(root) ?? [];
      },
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'confirmed',
      broadcast: async () => {},
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({ relayAtomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, dustLimitAtoms: 546n, height: 200 }),
    };

    const seed = bytes(61);
    const senderWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed,
      indexer,
      checkpoint,
      storeFor: (addr) => {
        senderFirstAddress = addr;
        return memoryLotusWalletStore();
      },
    });

    const mockFetch = async (url, init) => {
      const target = String(url);
      if (target.endsWith('/api/v1/claims') && init?.method === 'POST') {
        const body = JSON.parse(init.body);
        const id = 'abc123XYZ90';
        storedBlobs.set(id, body.blob);
        return new Response(JSON.stringify({ id, expiresAt: Date.now() + 86400_000, deleteToken: 'del' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(null, { status: 404 });
    };

    const created = await createAndFundGift({
      wallet: senderWallet,
      chain: LOTUS_REGTEST,
      seed,
      checkpoint: checkpoint.hash,
      giftAtoms: 1_200_000n,
      expiryBlocks: 100,
      note: 'Short link test',
      theme: 'red-envelope',
      pin: '2468',
      senderName: 'Alice',
      senderPaymentCode: 'rxpi1senderexample',
      serverOrigin: 'https://wallet.lotus.net',
      fetchImpl: mockFetch,
      storage: makeMemoryStorage(),
    });

    // Short URL format: https://xpi.cash/c/<id>#<16B-b64url>
    assert.match(created.shareUrl, /^https:\/\/xpi\.cash\/c\/abc123XYZ90#[A-Za-z0-9_-]{22}$/);
    assert.equal(created.shortClaimId, 'abc123XYZ90');
    assert.equal(
      giftMod.redactGiftSecret(`Error opening ${created.shareUrl}`),
      'Error opening https://xpi.cash/c/abc123XYZ90#[REDACTED]',
    );
    assert.equal(
      giftMod.redactGiftSecret('Error on /claim/abc123XYZ90#supersecret123456'),
      'Error on /claim/abc123XYZ90#[REDACTED]',
    );

    // Share message format with and without PIN
    const withPin = formatGiftShareMessage({
      amountAtoms: 1_200_000n,
      shareUrl: created.shareUrl,
      pin: '2468',
      includePinInShare: true,
    });
    assert.match(withPin, /1\.2 XPI/);
    assert.match(withPin, /\nPIN: 2468$/);

    const withoutPin = formatGiftShareMessage({
      amountAtoms: 1_200_000n,
      shareUrl: created.shareUrl,
      pin: '2468',
      includePinInShare: false,
    });
    assert.equal(withoutPin.includes('2468'), false);

    // Strip hash on /c/<id>#<secret>
    const hashPart = created.shareUrl.slice(created.shareUrl.indexOf('#'));
    const fakeLoc = { pathname: '/c/abc123XYZ90', search: '', hash: hashPart };
    const fakeHist = { replaceState: () => { fakeLoc.hash = ''; } };
    const consumed = consumeClaimHashFromLocation(fakeLoc, fakeHist);
    assert.equal(fakeLoc.hash, '');
    assert.equal(consumed.isShortBlob, true);
    assert.equal(consumed.claimId, 'abc123XYZ90');

    // Outer layer visible BEFORE PIN entry
    const blob = storedBlobs.get('abc123XYZ90');
    const outer = decryptTwoLayerClaimOuter({ blob, urlSecretBytes: consumed.urlSecretBytes });
    assert.equal(outer.theme, 'red-envelope');
    assert.equal(outer.senderName, 'Alice');
    assert.equal(outer.amountAtoms, 1_200_000n);
    assert.equal(outer.messagePreview, 'Short link test');
    assert.equal(outer.pinRequired, true);

    // Wrong PIN fails ONLY inner layer
    await assert.rejects(
      () => decryptTwoLayerClaimInner({ blob, urlSecretBytes: consumed.urlSecretBytes, pin: '0000' }),
      /Incorrect 4-digit PIN/,
    );

    // Right PIN decrypts inner layer and sweeps GiftClaim
    const inner = await decryptTwoLayerClaimInner({
      blob,
      urlSecretBytes: consumed.urlSecretBytes,
      pin: '2468',
    });
    const artifact = buildGiftClaimArtifact({
      claimKeyHex: inner.claimPubkeyHex,
      refundKeyHex: inner.refundPubkeyHex,
      refundHeight: inner.refundHeight,
    });
    contractUtxos.set(artifact.policy.root, [
      { txid: inner.txid, outIdx: 0, value: 1_200_000n, height: 201, coinbase: false },
    ]);
    const claimed = await claimGift({
      chain: LOTUS_REGTEST,
      indexer,
      parsedLink: inner,
      destinationAddress: senderFirstAddress,
    });
    assert.ok(claimed.sweptAtoms > 1_100_000n);

    // Graceful serverless fallback when /api/v1/claims is unreachable
    const fallback = await createAndFundGift({
      wallet: senderWallet,
      chain: LOTUS_REGTEST,
      seed,
      checkpoint: checkpoint.hash,
      giftAtoms: 1_200_000n,
      expiryBlocks: 100,
      pin: '1111',
      fetchImpl: async () => { throw new Error('network down'); },
      storage: makeMemoryStorage(),
    });
    assert.match(fallback.shareUrl, /^https:\/\/xpi\.cash\/c#v=1&/);
  });
});

test('gift_claimed Rapture CBOR v1 receipt enables verified bi-directional contact pairing', async () => {
  await withViteModules(async ({ sdkMod, cborMod, inboxMod }) => {
    const { LOTUS_REGTEST, deriveLotusPaymentCodeKeys, encodeLotusPaymentCodeAddress } = sdkMod;
    const { PAYREQ_KIND_GIFT_CLAIMED, decryptPayreqEnvelope } = cborMod;
    const { ingestDecryptedInboxItems, sendGiftClaimedReceipt } = inboxMod;

    const senderKeys = deriveLotusPaymentCodeKeys(bytes(12));
    const senderCode = encodeLotusPaymentCodeAddress(LOTUS_REGTEST, senderKeys.code);
    const recipientKeys = deriveLotusPaymentCodeKeys(bytes(34));
    const recipientCode = encodeLotusPaymentCodeAddress(LOTUS_REGTEST, recipientKeys.code);

    const posted = [];
    const mockFetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: 'gift-claimed-1', created_at: Date.now() }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    };

    const claimTxid = 'cc'.repeat(32);
    const fundingTxid = 'dd'.repeat(32);
    await sendGiftClaimedReceipt({
      serverOrigin: 'https://wallet.lotus.net',
      senderPaymentCode: senderCode,
      claimTxid,
      fundingTxid,
      recipientName: 'Bob',
      recipientPaymentCode: recipientCode,
      recipientSecretKey: recipientKeys.scanSecret,
      fetchImpl: mockFetch,
    });

    assert.equal(posted.length, 1);
    const envelope = decryptPayreqEnvelope({
      ciphertextBase64: posted[0].ciphertext,
      recipientSecretKey: senderKeys.scanSecret,
      recipientXOnlyPubkey: senderKeys.code.scanPublicKey,
    });
    assert.equal(envelope.kind, PAYREQ_KIND_GIFT_CLAIMED);
    assert.equal(envelope.senderVerified, true);

    const { items } = await ingestDecryptedInboxItems({
      items: [{ id: 'gift-claimed-1', envelope }],
      checkpoint: '11'.repeat(32),
      storage: makeMemoryStorage(),
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, PAYREQ_KIND_GIFT_CLAIMED);
    assert.equal(items[0].senderVerified, true);
    assert.equal(items[0].claimTxid, claimTxid);
    assert.equal(items[0].fundingTxid, fundingTxid);
    assert.equal(items[0].recipientPaymentCode, recipientCode);
    assert.equal(items[0].recipientName, 'Bob');

    senderKeys.scanSecret.fill(0);
    senderKeys.spendSecret.fill(0);
    recipientKeys.scanSecret.fill(0);
    recipientKeys.spendSecret.fill(0);
  });
});

test('create gift -> wipe browser storage -> restore from recovery phrase -> discover and reclaim', async () => {
  await withViteModules(async ({ giftMod, walletMod, networkMod, sdkMod, server }) => {
    const {
      GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS,
      createAndFundGift,
      deriveGiftClaimKey,
      deriveGiftRefundKey,
      discoverPendingGifts,
      listPendingGifts,
      refundGift,
    } = giftMod;
    const { encodeRecoveryCode, decodeRecoveryCode } = await server.ssrLoadModule('/src/recovery-code.js');
    const { LotusWallet, memoryLotusWalletStore } = walletMod;
    const { lotusAddressRoot, toHex } = networkMod;
    const { LOTUS_REGTEST, decodeLotusTransaction } = sdkMod;

    const checkpoint = { height: 0, hash: '44'.repeat(32) };
    const feeRate = feeRateFromVector('regtest-launch-h=101');
    const originalSeed = bytes(88);
    const recoveryPhrase = encodeRecoveryCode(originalSeed, checkpoint.hash);

    // Deterministic derivation check: claim key (hardened) & refund key are reproducible from seed alone.
    const claim0 = deriveGiftClaimKey(originalSeed, 0);
    const refund0 = deriveGiftRefundKey(originalSeed, 0);
    assert.notEqual(claim0.pubkeyHex, refund0.pubkeyHex);
    claim0.secret.fill(0);
    refund0.secret.fill(0);

    let senderReceiveRoot = '';
    let tipHeightValue = 500;
    const txOutputsById = new Map();
    const unspentByRoot = new Map();
    const outputsByRoot = new Map();
    const broadcasted = [];

    const recordOutput = (root, entry) => {
      const list = outputsByRoot.get(root) ?? [];
      list.push(entry);
      outputsByRoot.set(root, list);
      const utxos = unspentByRoot.get(root) ?? [];
      utxos.push(entry);
      unspentByRoot.set(root, utxos);
    };

    const spendInput = (prevTxid, prevIdx, spendingTxid, spendHeight) => {
      for (const [root, list] of unspentByRoot.entries()) {
        const next = list.filter((c) => !(c.txid === prevTxid && c.outIdx === prevIdx));
        unspentByRoot.set(root, next);
      }
      for (const list of outputsByRoot.values()) {
        for (const c of list) {
          if (c.txid === prevTxid && c.outIdx === prevIdx) {
            c.spentBy = { txid: spendingTxid, height: spendHeight };
          }
        }
      }
    };

    const indexer = {
      listUnspent: async (root) => [...(unspentByRoot.get(root) ?? [])],
      listOutputs: async (root) => [...(outputsByRoot.get(root) ?? [])],
      listTransactionOutputs: async (txid) => [...(txOutputsById.get(txid) ?? [])],
      hasHistory: async (root) => (outputsByRoot.get(root)?.length ?? 0) > 0,
      transactionState: async (id) => (txOutputsById.has(id) ? 'confirmed' : 'unknown'),
      broadcast: async (raw, expectedTxid) => {
        const decoded = decodeLotusTransaction(LOTUS_REGTEST, networkMod.fromHex(raw));
        const txid = expectedTxid ?? toHex(new Uint8Array(32).fill(broadcasted.length + 1));
        const mineHeight = tipHeightValue + 1;
        for (const inp of decoded.inputs) {
          spendInput(toHex(inp.prevTxid), inp.prevIndex, txid, mineHeight);
        }
        const summaries = decoded.outputs.map((out, idx) => {
          const branches = out.branches.map((b) => toHex(b));
          const summary = {
            txid,
            outIdx: idx,
            value: out.value,
            branches,
            paths: out.paths,
            height: mineHeight,
            coinbase: false,
            spent: false,
          };
          if (branches.length === 1) {
            recordOutput(branches[0], {
              txid,
              outIdx: idx,
              value: out.value,
              height: mineHeight,
              coinbase: false,
            });
          }
          return summary;
        });
        txOutputsById.set(txid, summaries);
        broadcasted.push({ txid, raw, decoded });
      },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => tipHeightValue,
      feeRate: async () => ({ ...feeRate, height: tipHeightValue }),
    };

    const senderWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: originalSeed,
      indexer,
      checkpoint,
      storeFor: (addr) => {
        senderReceiveRoot = lotusAddressRoot('regtest', addr);
        return memoryLotusWalletStore();
      },
    });
    // Fund the sender wallet with one confirmed UTXO.
    recordOutput(senderReceiveRoot, {
      txid: '77'.repeat(32),
      outIdx: 0,
      value: 50_000_000n,
      height: 10,
      coinbase: false,
    });

    // 1. Create two gifts: one with default preset expiry (7d), one with custom expiry (100 blocks).
    const storage = makeMemoryStorage();
    const firstGift = await createAndFundGift({
      wallet: senderWallet,
      chain: LOTUS_REGTEST,
      seed: originalSeed,
      checkpoint: checkpoint.hash,
      giftAtoms: 500_000n,
      expiryBlocks: GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS,
      note: 'Preset expiry gift',
      useShortLink: false,
      storage,
    });
    tipHeightValue += 2;
    const secondGift = await createAndFundGift({
      wallet: senderWallet,
      chain: LOTUS_REGTEST,
      seed: originalSeed,
      checkpoint: checkpoint.hash,
      giftAtoms: 250_000n,
      expiryBlocks: 100,
      note: 'Custom expiry gift',
      useShortLink: false,
      storage,
    });
    assert.equal(listPendingGifts(checkpoint.hash, storage).length, 2);

    // 2. Wipe browser storage completely (simulating cleared site data / new device).
    const freshStorage = makeMemoryStorage();
    assert.deepEqual(listPendingGifts(checkpoint.hash, freshStorage), []);

    // 3. Restore wallet from ONLY the recovery phrase.
    const restoredSeed = decodeRecoveryCode(recoveryPhrase, checkpoint.hash);
    assert.equal(toHex(restoredSeed), toHex(originalSeed));
    let restoredReceiveAddress = '';
    const restoredWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-v2-regtest',
      seed: restoredSeed,
      indexer,
      checkpoint,
      storeFor: (addr) => {
        restoredReceiveAddress = addr;
        return memoryLotusWalletStore();
      },
    });

    // 4. Discover every unclaimed gift from the recovery phrase alone (empty browser storage).
    const recovery = await discoverPendingGifts({
      wallet: restoredWallet,
      chain: LOTUS_REGTEST,
      seed: restoredSeed,
      checkpoint: checkpoint.hash,
      indexer,
      storage: freshStorage,
    });
    assert.equal(recovery.unclaimed.length, 2);
    assert.equal(recovery.maxRefundIndex, 1);

    // Preset-only discovery (maxExpiryScan: 0) recovers preset gifts without brute-force scanning
    // and skips already-known gifts on subsequent runs.
    const fastStorage = makeMemoryStorage();
    const fastRecovery = await discoverPendingGifts({
      wallet: restoredWallet,
      chain: LOTUS_REGTEST,
      seed: restoredSeed,
      checkpoint: checkpoint.hash,
      indexer,
      storage: fastStorage,
      maxExpiryScan: 0,
    });
    assert.equal(fastRecovery.unclaimed.length, 1);
    assert.equal(fastRecovery.maxRefundIndex, 0);
    const secondPass = await discoverPendingGifts({
      wallet: restoredWallet,
      chain: LOTUS_REGTEST,
      seed: restoredSeed,
      checkpoint: checkpoint.hash,
      indexer,
      storage: freshStorage,
      maxExpiryScan: 0,
    });
    assert.equal(secondPass.unclaimed.length, 2);
    assert.equal(secondPass.maxRefundIndex, 1);

    const byTxid = new Map(recovery.unclaimed.map((g) => [g.txid, g]));
    const recoveredFirst = byTxid.get(firstGift.gift.txid);
    const recoveredSecond = byTxid.get(secondGift.gift.txid);
    assert.ok(recoveredFirst, 'first gift should be recovered from phrase alone');
    assert.ok(recoveredSecond, 'second gift should be recovered from phrase alone');
    assert.equal(recoveredFirst.refundHeight, firstGift.gift.refundHeight);
    assert.equal(recoveredFirst.refundIndex, 0);
    assert.equal(recoveredFirst.claimPubkeyHex, firstGift.gift.claimPubkeyHex);
    assert.equal(recoveredFirst.refundPubkeyHex, firstGift.gift.refundPubkeyHex);
    assert.equal(recoveredSecond.refundHeight, secondGift.gift.refundHeight);
    assert.equal(recoveredSecond.refundIndex, 1);

    // 5. Advance tip past refundHeight and reclaim both gifts using ONLY the restored seed.
    tipHeightValue = Number(BigInt(firstGift.gift.refundHeight) + 5n);
    const reclaim1 = await refundGift({
      chain: LOTUS_REGTEST,
      indexer,
      seed: restoredSeed,
      giftRecord: recoveredFirst,
      destinationAddress: restoredReceiveAddress,
      checkpoint: checkpoint.hash,
      storage: freshStorage,
    });
    assert.ok(reclaim1.refundedAtoms > 0n);
    assert.equal(reclaim1.refundedAtoms + reclaim1.feeAtoms, 500_000n);

    const reclaim2 = await refundGift({
      chain: LOTUS_REGTEST,
      indexer,
      seed: restoredSeed,
      giftRecord: recoveredSecond,
      destinationAddress: restoredReceiveAddress,
      checkpoint: checkpoint.hash,
      storage: freshStorage,
    });
    assert.ok(reclaim2.refundedAtoms > 0n);
    assert.equal(reclaim2.refundedAtoms + reclaim2.feeAtoms, 250_000n);

    const afterReclaim = listPendingGifts(checkpoint.hash, freshStorage);
    assert.equal(afterReclaim.every((g) => g.status === 'refunded'), true);

    restoredSeed.fill(0);
  });
});

test('GiftClaimView create mode renders compact inline PIN refresh, styled multi-currency select, and native share/copy icons', async () => {
  await withViteModules(async ({ sdkMod, server }) => {
    const { default: GiftClaimView } = await server.ssrLoadModule('/src/GiftClaimView.vue');
    const html = await renderToString(createSSRApp(GiftClaimView, {
      chain: sdkMod.LOTUS_TESTNET,
      open: true,
      mode: 'create',
      priceReference: {
        avuPerXpi: 2,
        avuPerUsd: 100,
        usdPerXpi: 0.02,
        xpiAvailable: true,
      },
    }));

    // Compact inline PIN row is OFF by default (opt-in via gift-pin-toggle)
    assert.match(html, /class="gift-pin-row"/);
    assert.match(html, /data-testid="gift-pin-toggle"/);
    assert.doesNotMatch(html, /data-testid="gift-pin-input"/);
    assert.doesNotMatch(html, />New PIN<\/button>/);

    // Styled @givelotus/ui UiSelect dropdowns for currency unit and expiry
    assert.match(html, /class="gift-select gift-unit-select ui-select__trigger"/);
    assert.match(html, /data-testid="gift-unit-select"/);
    assert.match(html, /class="gift-select ui-select__trigger"[^>]*id="gift-expiry-select"/);

    // Source verification for generated-link copy icon + bare URL copy + navigator.share({ title, text, url })
    const source = readFileSync(new URL('../src/GiftClaimView.vue', import.meta.url), 'utf8');
    assert.match(source, /data-testid="gift-copy-url-icon-btn"/);
    assert.match(source, /data-testid="gift-share-btn"/);
    assert.match(source, /data-testid="gift-done-btn"[^>]*@click="closeSheet"/);
    assert.match(source, /emit\('close',\s*\{\s*returnHome\s*\}\)/);
    assert.match(source, /navigator\.clipboard\.writeText\(createdShareUrl\.value\)/);
    assert.match(source, /navigator\.share\(\{[\s\S]*title:\s*'Lotus \(XPI\) Payment Link'[\s\S]*text:\s*shareText[\s\S]*url:\s*createdShareUrl\.value/);
    assert.match(source, /if \(err\?\.name === 'AbortError'\) return;/);

    // Pending mode renders dedicated Pending Payment Links sheet with compact icon-only copy button
    const pendingHtml = await renderToString(createSSRApp(GiftClaimView, {
      chain: sdkMod.LOTUS_TESTNET,
      open: true,
      mode: 'pending',
    }));
    assert.match(pendingHtml, /data-testid="gift-pending-sheet"/);
    assert.match(pendingHtml, /Pending Payment Links/);
    assert.match(pendingHtml, /data-testid="gift-new-link-btn"/);
    assert.match(source, /data-testid="gift-pending-copy-btn"/);
    assert.match(source, /:aria-label="pendingCopiedId === item\.id \? 'Copied link' : 'Copy link'"/);
    assert.match(source, /:title="pendingCopiedId === item\.id \? 'Copied' : 'Copy link'"/);
    assert.doesNotMatch(source, /pendingCopiedId === item\.id \? 'Copied' : 'Copy Link'/);
    assert.match(source, /data-testid="gift-copy-link-btn"[\s\S]*?<span>\{\{\s*linkCopied \? 'Copied' : 'Copy Link'\s*\}\}<\/span>/);
    assert.match(source, /\.gift-pending-meta\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?flex:\s*1;/);
    assert.match(source, /\.gift-pending-copy-btn\s*\{[\s\S]*?width:\s*34px;[\s\S]*?height:\s*34px;[\s\S]*?padding:\s*0;[\s\S]*?flex-shrink:\s*0;/);

    // LiveWallet header has Gift icon button + Done returns to Home + non-gift Pay again guard
    const liveWalletSource = readFileSync(new URL('../src/LiveWallet.vue', import.meta.url), 'utf8');
    assert.match(liveWalletSource, /if \(detail\?\.returnHome\) void show\('home'\)/);
    assert.match(liveWalletSource, /data-testid="pending-gifts-btn"/);
    assert.match(liveWalletSource, /!receiptIsGiftLink/);

    // ActivityList has no inline Pay again button on ledger rows and spaces Export Tax CSV from inputs
    const activityListSource = readFileSync(new URL('../src/ActivityList.vue', import.meta.url), 'utf8');
    assert.doesNotMatch(activityListSource, />Pay again<\/button>/);
    assert.match(activityListSource, /\.activity-toolbar\s*\{[\s\S]*margin-top:\s*\.65rem;/);

    // Web live config uses root-relative '/' base for nested /claim/:id routes while extension/desktop builds keep './'
    const viteLiveConfig = readFileSync(new URL('../vite.live.config.js', import.meta.url), 'utf8');
    assert.match(viteLiveConfig, /base:\s*(?:\(extensionBuild\s*\|\|\s*desktopBuild\)|extensionBuild)\s*\?\s*'\.\/'\s*:\s*'\/'/);
    const pkgExtSource = readFileSync(new URL('../scripts/package-extensions.mjs', import.meta.url), 'utf8');
    assert.match(pkgExtSource, /VASE_EXTENSION_BUILD:\s*'1'/);
  });
});

test('GiftClaim notes support up to 600 chars and parseSafeGiftNote only allows https:// markdown links', async () => {
  await withViteModules(async ({ giftMod, sdkMod, server }) => {
    const {
      GIFT_CLAIM_NOTE_MAX_LENGTH,
      buildGiftClaimUrl,
      decryptTwoLayerClaimOuter,
      encryptTwoLayerClaimBlob,
      parseGiftClaimFragment,
      parseSafeGiftNote,
    } = giftMod;

    assert.equal(GIFT_CLAIM_NOTE_MAX_LENGTH, 600);

    // 1. Notes up to 600 chars are preserved; >600 chars are truncated consistently.
    const exact600 = 'a'.repeat(600);
    const over600 = `${'b'.repeat(600)}OVERFLOW_TAIL`;
    const claimSecretBytes = new Uint8Array(32).fill(0x11);
    const refundPubkeyBytes = new Uint8Array(32).fill(0x22);
    const txid = 'ab'.repeat(32);

    const url600 = buildGiftClaimUrl({
      network: 'testnet',
      claimSecretBytes,
      refundPubkeyBytes,
      refundHeight: 12345n,
      txid,
      note: exact600,
    });
    assert.equal(parseGiftClaimFragment(url600).note, exact600);
    assert.equal(parseGiftClaimFragment(url600).note.length, 600);

    const urlOver = buildGiftClaimUrl({
      network: 'testnet',
      claimSecretBytes,
      refundPubkeyBytes,
      refundHeight: 12345n,
      txid,
      note: over600,
    });
    assert.equal(parseGiftClaimFragment(urlOver).note.length, 600);
    assert.equal(parseGiftClaimFragment(urlOver).note, 'b'.repeat(600));

    // Also verify two-layer blind envelope outer messagePreview truncation at 600 chars.
    const urlSecretBytes = new Uint8Array(16).fill(0x33);
    const blobExact = await encryptTwoLayerClaimBlob({
      urlSecretBytes,
      outerPayload: { theme: 'lotus', senderName: 'Alice', amountAtoms: 100_000n, messagePreview: exact600 },
      innerPayload: {
        network: 'testnet',
        claimSecretBytes,
        refundPubkeyBytes,
        refundHeight: 12345n,
        txid,
        vout: 0,
        note: exact600,
      },
    });
    assert.equal(decryptTwoLayerClaimOuter({ blob: blobExact, urlSecretBytes }).messagePreview, exact600);

    const blobOver = await encryptTwoLayerClaimBlob({
      urlSecretBytes,
      outerPayload: { theme: 'lotus', senderName: 'Alice', amountAtoms: 100_000n, messagePreview: over600 },
      innerPayload: {
        network: 'testnet',
        claimSecretBytes,
        refundPubkeyBytes,
        refundHeight: 12345n,
        txid,
        vout: 0,
        note: over600,
      },
    });
    assert.equal(decryptTwoLayerClaimOuter({ blob: blobOver, urlSecretBytes }).messagePreview, 'b'.repeat(600));

    // 2. Valid [label](https://...) links parse into typed segments alongside surrounding text.
    assert.deepEqual(parseSafeGiftNote(''), []);
    assert.deepEqual(parseSafeGiftNote('Plain message'), [{ type: 'text', text: 'Plain message' }]);
    assert.deepEqual(
      parseSafeGiftNote('Read [Lotus Docs](https://lotus.net/docs?ref=gift#top) and [XPI](https://xpi.cash) today!'),
      [
        { type: 'text', text: 'Read ' },
        { type: 'link', label: 'Lotus Docs', href: 'https://lotus.net/docs?ref=gift#top' },
        { type: 'text', text: ' and ' },
        { type: 'link', label: 'XPI', href: 'https://xpi.cash/' },
        { type: 'text', text: ' today!' },
      ],
    );

    // 3. Malicious, non-https, control-char, and malformed links remain harmless plain text.
    const unsafeCases = [
      'Try [xss](javascript:alert(1)) now',
      'Try [data](data:text/html,<script>alert(1)</script>) now',
      'Try [http](http://lotus.net/docs) now',
      'Try [ctrl](https://lotus.net/\nfoo) now',
      'Try [null](https://lotus.net/\u0000foo) now',
      'Try [space](https://lotus.net/foo bar) now',
      'Try [bad](not a url) now',
      'Try [   ](https://lotus.net/) now',
    ];
    for (const raw of unsafeCases) {
      const segments = parseSafeGiftNote(raw);
      assert.deepEqual(segments, [{ type: 'text', text: raw }], `expected plain text for: ${raw}`);
    }

    // 4. GiftClaimView renders safe links via v-for (no v-html) and exposes maxlength="600".
    const { default: GiftClaimView } = await server.ssrLoadModule('/src/GiftClaimView.vue');
    const source = readFileSync(new URL('../src/GiftClaimView.vue', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\bv-html\b/);

    const createHtml = await renderToString(createSSRApp(GiftClaimView, {
      chain: sdkMod.LOTUS_TESTNET,
      open: true,
      mode: 'create',
    }));
    assert.match(createHtml, /id="gift-note-input"[^>]*maxlength="600"/);

    const claimHtml = await renderToString(createSSRApp(GiftClaimView, {
      chain: sdkMod.LOTUS_TESTNET,
      open: true,
      mode: 'claim',
      parsedClaim: {
        version: '1',
        network: 'testnet',
        refundHeight: 12345n,
        txid,
        vout: 0,
        note: 'See [Lotus](https://lotus.net/start) and [bad](javascript:alert(1)) <img src=x onerror=alert(1)>',
      },
    }));
    assert.match(
      claimHtml,
      /<a[^>]*href="https:\/\/lotus\.net\/start"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>Lotus<\/a>/,
    );
    assert.doesNotMatch(claimHtml, /href="javascript:/i);
    assert.doesNotMatch(claimHtml, /<img\b/i);
    assert.match(claimHtml, /\[bad\]\(javascript:alert\(1\)\)/);
  });
});

test('consumeClaimHashFromLocation survives reloads via sessionStorage until cleared', async () => {
  await withViteModules(async ({ giftMod }) => {
    const {
      buildGiftClaimUrl,
      clearPendingClaimFragment,
      consumeClaimHashFromLocation,
    } = giftMod;

    const claimSecretBytes = new Uint8Array(32).fill(0x44);
    const refundPubkeyBytes = new Uint8Array(32).fill(0x55);
    const txid = 'cd'.repeat(32);
    const url = new URL(buildGiftClaimUrl({
      network: 'testnet',
      claimSecretBytes,
      refundPubkeyBytes,
      refundHeight: 98765n,
      txid,
      note: 'Survives reload',
    }));

    const store = new Map();
    const fakeSession = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };
    const replaced = [];
    const fakeHistory = {
      replaceState: (_s, _t, nextUrl) => { replaced.push(nextUrl); },
    };

    // 1. Initial load: strips hash from history and stashes in sessionStorage.
    const first = consumeClaimHashFromLocation(
      { pathname: '/claim', search: '', hash: url.hash },
      fakeHistory,
      fakeSession,
    );
    assert.equal(first.txid, txid);
    assert.equal(first.note, 'Survives reload');
    assert.deepEqual(replaced, ['/claim']);

    // 2. Simulated reload (SW update / network switch / refresh) with empty hash recovers the claim.
    const afterReload = consumeClaimHashFromLocation(
      { pathname: '/claim', search: '', hash: '' },
      fakeHistory,
      fakeSession,
    );
    assert.equal(afterReload.txid, txid);
    assert.equal(afterReload.note, 'Survives reload');

    // 3. Different pathname does not reuse the stashed claim.
    const otherPath = consumeClaimHashFromLocation(
      { pathname: '/c/other123', search: '', hash: '' },
      fakeHistory,
      fakeSession,
    );
    assert.equal(otherPath, null);

    // 4. Clearing the pending claim prevents reopening on subsequent reloads.
    clearPendingClaimFragment(fakeSession);
    const afterClear = consumeClaimHashFromLocation(
      { pathname: '/claim', search: '', hash: '' },
      fakeHistory,
      fakeSession,
    );
    assert.equal(afterClear, null);
  });
});

test('reconstructGiftShareUrl reproduces a valid claim URL from seed + refundIndex and rejects mismatched pubkey', async () => {
  await withViteModules(async ({ giftMod }) => {
    const {
      deriveGiftClaimKey,
      deriveGiftRefundKey,
      parseGiftClaimFragment,
      reconstructGiftShareUrl,
    } = giftMod;
    const seed = bytes(77);
    const claimKey = deriveGiftClaimKey(seed, 3);
    const refundKey = deriveGiftRefundKey(seed, 3);
    const txid = 'ab'.repeat(32);
    const giftRecord = {
      id: `${txid}:0`,
      txid,
      vout: 0,
      network: 'mainnet',
      giftAtoms: '5000000',
      claimPubkeyHex: claimKey.pubkeyHex,
      refundPubkeyHex: refundKey.pubkeyHex,
      refundHeight: '12345',
      refundIndex: 3,
      note: 'Coffee on me',
      status: 'pending',
    };

    const url = reconstructGiftShareUrl({ seed, giftRecord, senderName: 'Alice' });
    assert.ok(url.startsWith('https://xpi.cash/c#'), `Expected xpi.cash/c# link, got: ${url}`);
    const parsed = parseGiftClaimFragment(url);
    assert.equal(parsed.txid, txid);
    assert.equal(parsed.claimPubkeyHex, claimKey.pubkeyHex);
    assert.equal(parsed.refundPubkeyHex, refundKey.pubkeyHex);
    assert.equal(parsed.refundHeight, 12345n);
    assert.equal(parsed.note, 'Coffee on me');
    assert.equal(parsed.senderName, 'Alice');

    // Legacy / mismatched claimPubkeyHex must fail closed and return empty string.
    const badUrl = reconstructGiftShareUrl({
      seed,
      giftRecord: { ...giftRecord, claimPubkeyHex: '00'.repeat(32) },
    });
    assert.equal(badUrl, '');

    claimKey.secret.fill(0);
    refundKey.secret.fill(0);
  });
});

test('checkGiftUtxoStatus uses listAvailable so unconfirmed 0-conf payment links are claimable', async () => {
  await withViteModules(async ({ giftMod }) => {
    const { buildGiftClaimArtifact, checkGiftUtxoStatus } = giftMod;
    const artifact = buildGiftClaimArtifact({
      claimKeyHex: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      refundKeyHex: 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
      refundHeight: 5000n,
    });
    const txid = 'a'.repeat(64);
    const pendingIndexer = {
      async listUnspent() { return []; },
      async listAvailable() {
        return [{ txid, outIdx: 0, value: 1_000_000_000_000n, txStatus: 'mempool' }];
      },
      async transactionState() { return 'pending'; },
    };
    const unconfirmedStatus = await checkGiftUtxoStatus({ indexer: pendingIndexer, artifact, txid, vout: 0 });
    assert.equal(unconfirmedStatus.status, 'unspent');
    assert.equal(unconfirmedStatus.spent, false);
    assert.equal(unconfirmedStatus.valueAtoms, 1_000_000_000_000n);
    assert.equal(unconfirmedStatus.height, null);

    const spentIndexer = {
      async listUnspent() { return []; },
      async listAvailable() { return []; },
      async transactionState() { return 'pending'; },
    };
    const claimedStatus = await checkGiftUtxoStatus({ indexer: spentIndexer, artifact, txid, vout: 0 });
    assert.equal(claimedStatus.status, 'already_claimed');
    assert.equal(claimedStatus.spent, true);
  });
});

test('a stranger\'s coins at the address of a payment link never hide it and are never XPI', async () => {
  await withViteModules(async ({ giftMod, sdkMod }) => {
    const { buildGiftClaimArtifact, checkGiftUtxoStatus, deriveGiftClaimKey, deriveGiftRefundKey, discoverPendingGifts } = giftMod;
    const seed = bytes(89);
    const fundHeight = 500;
    const artifact = buildGiftClaimArtifact({
      claimKeyHex: deriveGiftClaimKey(seed, 0).pubkeyHex,
      refundKeyHex: deriveGiftRefundKey(seed, 0).pubkeyHex,
      refundHeight: BigInt(fundHeight - 1 + giftMod.GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS),
    });
    const giftRoot = artifact.policy.root;
    const rootAt = (chainIdx, index) => (0xc0 + chainIdx * 8 + index).toString(16).repeat(32);
    const tokenId = 'ab'.repeat(32);
    const txs = {
      // In the order of the node: the stranger's transactions come first.
      '01': [
        { value: 0n, tokenId },
        { value: 1_000_000_000_000n, tokenId },
        { value: 7_000_000n, stateRoot: 'cd'.repeat(32) },
        { value: 0n },
      ],
      '02': [{ value: 1_000_000n }],
      '03': [{ value: 30_000_000n }],
    };
    const outputs = Object.entries(txs).flatMap(([id, outs]) =>
      outs.map((out, outIdx) => ({ txid: id.repeat(32), outIdx, height: fundHeight, branches: [giftRoot], paths: [[0]], ...out })));
    let readings = 0;
    const indexer = {
      tipHeight: async () => fundHeight + 5,
      listOutputs: async (root) => (root === rootAt(1, 0)
        ? Object.keys(txs).map((id) => ({ txid: id.repeat(32), outIdx: 9, height: fundHeight, value: 0n, tokenId }))
        : []),
      listUnspent: async (root) => {
        readings += 1;
        return root === giftRoot ? outputs : [];
      },
      listTransactionOutputs: async (txid) => outputs.filter((out) => out.txid === txid),
      transactionState: async () => 'confirmed',
    };
    const { unclaimed } = await discoverPendingGifts({
      wallet: { sync: async () => {}, state: { receiveIndex: 0, changeIndex: 0 }, rootAt },
      chain: sdkMod.LOTUS_REGTEST,
      seed,
      indexer,
      maxExpiryScan: 0,
    });
    const found = unclaimed.map(({ txid, giftAtoms }) => `${txid.slice(0, 2)}:${giftAtoms}`);
    assert.deepEqual(found, ['02:1000000', '03:30000000'], `a new device lists [${found}]`);
    assert.equal(readings, 1, 'one address is read once, however many coins it has');

    for (const { txid, outIdx: vout, value } of outputs.filter((out) => out.txid.startsWith('01'))) {
      const status = await checkGiftUtxoStatus({ indexer, artifact, txid, vout });
      assert.equal(status.valueAtoms, undefined, `output ${vout}: the wallet offers ${value} atoms of XPI`);
      assert.equal(status.message, 'This payment link holds no XPI.');
    }
  });
});

test('the search for payment links says when it could not read a transaction, so that it is done again', async () => {
  await withViteModules(async ({ giftMod, sdkMod }) => {
    const rootAt = (chainIdx, index) => (0xc0 + chainIdx * 8 + index).toString(16).repeat(32);
    const search = (listTransactionOutputs) => giftMod.discoverPendingGifts({
      wallet: { sync: async () => {}, state: { receiveIndex: 0, changeIndex: 0 }, rootAt },
      chain: sdkMod.LOTUS_REGTEST,
      seed: bytes(89),
      indexer: {
        tipHeight: async () => 505,
        listOutputs: async (root) => (root === rootAt(1, 0) ? [{ txid: '03'.repeat(32), outIdx: 1, height: 500, value: 5n }] : []),
        listTransactionOutputs,
      },
      maxExpiryScan: 0,
    });
    const change = { outIdx: 1, value: 5n, branches: [rootAt(1, 0)], paths: [[0]] };
    assert.equal((await search(async () => { throw new Error('offline'); })).complete, false, 'a failed reading counts as read');
    // The node shows the outputs of a transaction only once it is in a block.
    assert.equal((await search(async () => [])).complete, false, 'a waiting transaction counts as read');
    assert.equal((await search(async () => [change])).complete, true);
  });
});
