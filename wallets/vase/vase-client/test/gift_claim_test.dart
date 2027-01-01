import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeNetwork,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/gift/gift_claim_crypto.dart';
import 'package:vase/features/gift/gift_claim_service.dart';
import 'package:vase/features/gift/gift_claim_sheet.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/send/send_page.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

import 'support/fake_chronik.dart';

Future<ChronikV2Client> _pinnedGiftChronik() async {
  final profile = ChronikRegtestProfile(
    wallet: LotusWalletProfile.explicit(
      network: V2Network.regtest,
      chainId: HEX.decode('11' * 32),
      commitments: LotusCommitmentDomain.reset,
    ),
    genesis: '22' * 32,
    indexProfile: '33' * 32,
    blockOne: '44' * 32,
  );
  final transport = MockClient((request) async {
    final bytes = switch (request.url.path) {
      '/status' => LotusStatusResponse(
        ready: true,
        binding: LotusBinding(
          chainId: profile.wallet.chainId,
          genesis: HEX.decode(profile.genesis),
          profileId: HEX.decode(profile.indexProfile),
        ),
      ).writeToBuffer(),
      '/block/0' => Block(
        blockInfo: BlockInfo(hash: HEX.decode(profile.genesis)),
      ).writeToBuffer(),
      '/block/1' => Block(
        blockInfo: BlockInfo(height: 1, hash: HEX.decode(profile.blockOne)),
      ).writeToBuffer(),
      _ => throw StateError('Unexpected local request'),
    };
    return http.Response.bytes(bytes, 200);
  });
  addTearDown(transport.close);
  final chronik = await ChronikV2Client.openPinnedRegtest(
    'http://127.0.0.1:9999',
    profile: profile,
    client: transport,
  );
  addTearDown(chronik.close);
  return chronik;
}

class _InMemorySecureStorage extends FlutterSecureStorage {
  _InMemorySecureStorage();
  final Map<String, String> data = {};

  @override
  Future<String?> read({
    required String key,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async => data[key];

  @override
  Future<void> write({
    required String key,
    required String? value,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    if (value == null) {
      data.remove(key);
    } else {
      data[key] = value;
    }
  }

  @override
  Future<void> delete({
    required String key,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async => data.remove(key);
}

class _FakeGiftChronik extends ChronikV2Client {
  _FakeGiftChronik({
    required this.seedUtxo,
    required this.tipHeight,
    required this.quote,
  }) : super('http://127.0.0.1:9999', regtestCheckpointRpc: '00' * 32);

  final V2ChronikUtxo seedUtxo;
  FeeParameters quote;
  int tipHeight;
  V2ChronikUtxo? liveGiftUtxo;
  final List<Uint8List> broadcasted = [];
  bool reverseBroadcastTxid = false;

  @override
  Future<void> verifyIdentity() async {}

  @override
  Future<FeeParameters> feeParameters() async => quote;

  @override
  Future<V2UtxoPage> branchUtxos(
    List<List<int>> branchRoots, {
    int maxRestarts = 3,
    int pageSize = 100,
    int? maxPagesPerBatch,
  }) async {
    final requested = {for (final b in branchRoots) HEX.encode(b)};
    final out = <V2ChronikUtxo>[];
    if (liveGiftUtxo != null &&
        requested.contains(HEX.encode(liveGiftUtxo!.output.branches.single))) {
      out.add(liveGiftUtxo!);
    }
    if (requested.contains(HEX.encode(seedUtxo.output.branches.single))) {
      out.add(seedUtxo);
    }
    return V2UtxoPage(tipHeight, Uint8List(32), out, 0);
  }

  @override
  Future<V2UtxoPage> branchUtxosAtSnapshot(
    List<List<int>> branchRoots, {
    required String snapshotToken,
  }) => branchUtxos(branchRoots);

  @override
  Future<Uint8List> broadcast(Uint8List rawTransaction) async {
    broadcasted.add(rawTransaction);
    final tx = V2Transaction.decode(rawTransaction);
    const profile = LotusWalletProfile(V2Network.regtest);
    final txid = tx.identities(profile.chainId).txid;
    if (reverseBroadcastTxid) return Uint8List.fromList(txid.reversed.toList());
    if (liveGiftUtxo == null) {
      liveGiftUtxo = V2ChronikUtxo(
        txid,
        0,
        tx.outputs[0],
        tipHeight,
        Uint8List(32),
        false,
      );
    } else {
      liveGiftUtxo = null;
    }
    return txid;
  }
}

const _testMnemonic =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

void main() {
  group('Two-layer blind envelope crypto & link parsing', () {
    final urlSecret = Uint8List.fromList(List.generate(16, (i) => i + 1));
    final claimSecret = Uint8List(32)..[31] = 0x0b;
    final refundSecret = Uint8List(32)..[31] = 0x16;
    final refundPub = xOnlyPubkeyFromSecret(refundSecret);
    const txid = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    test('round-trips two-layer blind envelope with 4-digit PIN and rejects wrong PIN', () {
      final blob = encryptTwoLayerClaimBlob(
        urlSecretBytes: urlSecret,
        outerPayload: TwoLayerOuterPayload(
          theme: 'red-envelope',
          senderName: 'Alice',
          amountAtoms: BigInt.from(100000),
          messagePreview: 'Happy Lunar New Year!',
          pinRequired: true,
        ),
        network: 'testnet',
        claimSecretBytes: claimSecret,
        refundPubkeyBytes: refundPub,
        refundHeight: BigInt.from(850000),
        txid: txid,
        vout: 0,
        senderPaymentCode: 'txpi1sender',
        senderName: 'Alice',
        note: 'Happy Lunar New Year!',
        pin: '4829',
      );

      final outer = decryptTwoLayerClaimOuter(
        blob: blob,
        urlSecretBytes: urlSecret,
      );
      expect(outer.theme, equals('red-envelope'));
      expect(outer.senderName, equals('Alice'));
      expect(outer.amountAtoms, equals(BigInt.from(100000)));
      expect(outer.messagePreview, equals('Happy Lunar New Year!'));
      expect(outer.pinRequired, isTrue);

      // Wrong PIN fails cleanly
      expect(
        () => decryptTwoLayerClaimInner(
          blob: blob,
          urlSecretBytes: urlSecret,
          pin: '0000',
        ),
        throwsA(isA<FormatException>()),
      );

      // Correct PIN unlocks inner claim secret
      final inner = decryptTwoLayerClaimInner(
        blob: blob,
        urlSecretBytes: urlSecret,
        pin: '4829',
      );
      expect(inner.network, equals('testnet'));
      expect(HEX.encode(inner.claimSecretBytes), equals(HEX.encode(claimSecret)));
      expect(inner.refundHeight, equals(BigInt.from(850000)));
      expect(inner.txid, equals(txid));
      expect(inner.vout, equals(0));
      expect(inner.senderPaymentCode, equals('txpi1sender'));
    });

    test('round-trips two-layer blind envelope without PIN (HKDF path)', () {
      final blob = encryptTwoLayerClaimBlob(
        urlSecretBytes: urlSecret,
        outerPayload: TwoLayerOuterPayload(
          theme: 'gold-seal',
          senderName: 'Bob',
          amountAtoms: BigInt.from(50000),
          messagePreview: 'Coffee',
          pinRequired: false,
        ),
        network: 'mainnet',
        claimSecretBytes: claimSecret,
        refundPubkeyBytes: refundPub,
        refundHeight: BigInt.from(900000),
        txid: txid,
        pin: '',
      );
      final outer = decryptTwoLayerClaimOuter(
        blob: blob,
        urlSecretBytes: urlSecret,
      );
      expect(outer.pinRequired, isFalse);
      final inner = decryptTwoLayerClaimInner(
        blob: blob,
        urlSecretBytes: urlSecret,
      );
      expect(HEX.encode(inner.claimSecretBytes), equals(HEX.encode(claimSecret)));
    });

    test('enforces #fragment-only transport, redacts secrets, and formats share text', () {
      expect(
        () => parseGiftClaimLink('?v=1&n=mainnet&k=abc'),
        throwsA(isA<FormatException>()),
      );
      expect(
        () => parseGiftClaimLink('https://xpi.cash/c?v=1&n=mainnet'),
        throwsA(isA<FormatException>()),
      );

      final shortUrl = buildShortGiftClaimUrl(
        id: 'AbCd1234',
        urlSecretBytes: urlSecret,
      );
      expect(isGiftClaimLink(shortUrl), isTrue);
      final parsedShort = parseGiftClaimLink(shortUrl);
      expect(parsedShort, isA<ParsedShortGiftClaimLink>());
      expect((parsedShort as ParsedShortGiftClaimLink).claimId, equals('AbCd1234'));

      final redacted = redactGiftSecret(
        'Error opening $shortUrl and https://xpi.cash/c#v=1&k=SECRETKEY&r=PUB',
      );
      expect(redacted, isNot(contains('SECRETKEY')));
      expect(redacted, isNot(contains(bytesToBase64Url(urlSecret))));
      expect(redacted, contains('[REDACTED]'));

      final withPin = formatGiftShareMessage(
        amountAtoms: BigInt.from(5000000),
        shareUrl: shortUrl,
        pin: '1234',
        includePinInShare: true,
      );
      expect(
        withPin,
        equals('I sent you 5 XPI on Lotus — tap to open: $shortUrl\nPIN: 1234'),
      );
      final withoutPin = formatGiftShareMessage(
        amountAtoms: BigInt.from(5000000),
        shareUrl: shortUrl,
        pin: '1234',
        includePinInShare: false,
      );
      expect(withoutPin, isNot(contains('PIN:')));
    });

    test('enforces giftAtoms >= dustLimitAtoms + estimateTransactionCuAndFee(claimIntent)', () {
      final claimPubHex = HEX.encode(xOnlyPubkeyFromSecret(claimSecret));
      final refundPubHex = HEX.encode(refundPub);
      final artifact = buildGiftClaimArtifact(
        claimKeyHex: claimPubHex,
        refundKeyHex: refundPubHex,
        refundHeight: BigInt.from(850000),
      );
      final quote = FeeParameters(
        relayAtomsPerKcu: BigInt.from(14800),
        floorAtomsPerKcu: BigInt.from(3701),
        dustLimitAtoms: BigInt.from(10000),
      );
      final fee = estimateGiftClaimFeeAtoms(
        chainIdHex: '44' * 32,
        artifact: artifact,
        giftAtoms: BigInt.from(100000),
        feeParameters: quote,
      );
      expect(fee, equals(BigInt.from(12388)));
      expect(
        () => assertGiftFundingAmount(
          quote.dustLimitAtoms + fee - BigInt.one,
          fee,
          dustLimitAtoms: quote.dustLimitAtoms,
        ),
        throwsA(isA<ArgumentError>()),
      );
      // Exactly dust + fee succeeds
      assertGiftFundingAmount(quote.dustLimitAtoms + fee, fee, dustLimitAtoms: quote.dustLimitAtoms);
    });

    test('fail-closed network check rejects cross-network links', () {
      expect(
        () => assertGiftClaimNetwork('testnet', 'mainnet'),
        throwsA(isA<FormatException>()),
      );
      assertGiftClaimNetwork('mainnet', 'mainnet');
    });
  });

  group('End-to-end GiftClaim fund -> blind upload -> claim / already-claimed / refund', () {
    test('createAndFundGift uploads blind envelope, persists PendingGift, and sweeps via claim & refund', () async {
      final vector = jsonDecode(
        File('../../../tools/lotus-v2-reference/vectors/fee_vectors.json')
            .readAsStringSync(),
      ) as Map<String, dynamic>;
      expect(vector['schema'], 'lotus/fee-vectors/11');
      FeeParameters feeQuote(String name) {
        final row = (vector['rate_vectors'] as List)
            .cast<Map<String, dynamic>>()
            .singleWhere((row) => row['name'] == name);
        return FeeParameters(
          relayAtomsPerKcu: BigInt.parse(row['rate_per_kcu'] as String),
          floorAtomsPerKcu: BigInt.parse(row['floor_rate_per_kcu'] as String),
          dustLimitAtoms: BigInt.parse(row['dust_limit_atoms'] as String),
        );
      }

      final quote = feeQuote('regtest-launch-h=101');
      final oldMinimum = BigInt.from(22388);
      final giftAtoms = BigInt.from(23468);
      final keys = await Keys.constructForNetwork(
        _testMnemonic,
        null,
        V2Network.regtest,
      );
      final storage = _InMemorySecureStorage();
      final pendingStore = PendingGiftsStore(storage: storage);
      final notesStore = TxNotesStore(storage: storage);
      final contactsModel = ContactsModel(
        storage: storage,
        network: V2Network.regtest,
      );

      final seedCoinTxid = Uint8List(32)..[0] = 0x77;
      final seedCoinOut = V2Output.payment(
        BigInt.from(50000000),
        keys.receiveKey.branchRoot,
      );
      final chronik = _FakeGiftChronik(
        seedUtxo: V2ChronikUtxo(
          seedCoinTxid,
          0,
          seedCoinOut,
          500,
          Uint8List(32),
          false,
        ),
        tipHeight: 1000,
        quote: quote,
      );
      final wallet = Wallet(
        keys,
        chronik: chronik,
        paymentStorage: storage,
        paymentCodeHttpClient: FakeChronik(network: V2Network.regtest).paymentCodeHttpClient,
        auxRand: () => Uint8List(32),
      );
      await wallet.updateUtxosChronik();

      String? uploadedBlob;
      final claimBlobClient = ClaimBlobClient(
        httpClient: MockClient((req) async {
          if (req.method == 'POST' && req.url.path == '/api/v1/claims') {
            final body = jsonDecode(req.body) as Map<String, dynamic>;
            uploadedBlob = body['blob'] as String;
            return http.Response(jsonEncode({'id': 'ShortId99'}), 200);
          }
          if (req.method == 'GET' &&
              req.url.path == '/api/v1/claims/ShortId99') {
            return http.Response(jsonEncode({'blob': uploadedBlob}), 200);
          }
          return http.Response('not found', 404);
        }),
        endpoints: const UnifiedBackendEndpoints(
          walletOrigin: 'http://localhost:8080',
        ),
      );

      final senderPcKeys = (await Keys.constructForNetwork(
        _testMnemonic,
        'sender',
        V2Network.regtest,
      )).paymentCodeKeys!;
      final senderPc = encodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.regtest,
        senderPcKeys.code,
      );

      Future<CreatedGiftResult> fundGift(BigInt amount) => createAndFundGift(
        wallet: wallet,
        giftAtoms: amount,
        pendingGiftsStore: pendingStore,
        refundHeight: 2000,
        note: 'Birthday gift!',
        theme: 'celebration',
        pin: '7391',
        senderName: 'Alice',
        senderPaymentCode: senderPc,
        claimBlobClient: claimBlobClient,
        notesStore: notesStore,
        random: Random(99),
      );
      for (final amount in [oldMinimum, giftAtoms - BigInt.one]) {
        await expectLater(
          fundGift(amount),
          throwsA(
            isA<ArgumentError>().having(
              (error) => error.message,
              'message',
              contains('at least 0.023468 XPI'),
            ),
          ),
        );
      }
      expect(chronik.broadcasted, isEmpty);
      expect(pendingStore.records, isEmpty);
      expect(uploadedBlob, isNull);

      final created = await fundGift(giftAtoms);

      expect(created.usedShortLink, isTrue);
      expect(created.record.shareUrl, startsWith('https://xpi.cash/c/ShortId99#'));
      expect(pendingStore.records, hasLength(1));
      expect(uploadedBlob, isNotNull);
      final fundedCoin = chronik.liveGiftUtxo!;
      expect(fundedCoin.output.value, giftAtoms);
      expect(created.claimRequiredFeeAtoms + quote.dustLimitAtoms, oldMinimum);

      // Refund fails when tipHeight (1000) < refundHeight (2000)!
      final refundKey = deriveGiftRefundKey(wallet, created.record.refundKeyIndex);
      Future<GiftSweepResult> refundGift(
        PendingGiftRecord record, {
        Uint8List? signingSecret,
      }) => sweepGiftClaim(
        wallet: wallet,
        network: record.network,
        claimPubkeyHex: record.claimPubkeyHex,
        refundPubkeyHex: record.refundPubkeyHex,
        refundHeight: record.refundHeight,
        txid: record.txid,
        vout: record.vout,
        signingSecretKey: signingSecret ?? refundKey.secret,
        methodName: 'refund',
      );
      await expectLater(
        refundGift(created.record),
        throwsA(isA<StateError>()),
      );

      // Recipient opens short link, decrypts outer + inner with PIN, and claims!
      final parsed = parseGiftClaimLink(created.record.shareUrl)
          as ParsedShortGiftClaimLink;
      final fetchedBlob = await claimBlobClient.fetchClaimBlob(parsed.claimId);
      final outer = decryptTwoLayerClaimOuter(
        blob: fetchedBlob,
        urlSecretBytes: parsed.urlSecretBytes,
      );
      expect(outer.theme, equals('celebration'));
      expect(outer.amountAtoms, giftAtoms);
      final inner = decryptTwoLayerClaimInner(
        blob: fetchedBlob,
        urlSecretBytes: parsed.urlSecretBytes,
        pin: '7391',
      );

      final inboxPayloads = <String>[];
      final payreqClient = PayreqClient(
        httpClient: MockClient((req) async {
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          inboxPayloads.add(body['ciphertext'] as String);
          return http.Response(jsonEncode({'id': 'ack-1'}), 200);
        }),
        endpoints: const UnifiedBackendEndpoints(
          lotusOrigin: 'http://localhost:8080',
        ),
      );

      Future<GiftSweepResult> claimGift() => sweepGiftClaim(
        wallet: wallet,
        network: inner.network,
        claimPubkeyHex: inner.claimPubkeyHex,
        refundPubkeyHex: inner.refundPubkeyHex,
        refundHeight: inner.refundHeight,
        txid: inner.txid,
        vout: inner.vout,
        signingSecretKey: inner.claimSecretBytes,
        methodName: 'claim',
        note: inner.note,
        senderPaymentCode: inner.senderPaymentCode,
        senderName: inner.senderName,
        recipientPaymentCode: senderPc,
        recipientName: 'Bob',
        contactsModel: contactsModel,
        payreqClient: payreqClient,
        notesStore: notesStore,
      );

      // A stranger's coin at the address of the link is no XPI.
      for (final output in [
        V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.from(1000000000000),
          tokenId: Uint8List(32)..[0] = 1,
          branches: fundedCoin.output.branches,
          paths: fundedCoin.output.paths,
        ),
        V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.zero,
          tokenId: Uint8List(32)..[0] = 1,
          branches: fundedCoin.output.branches,
          paths: fundedCoin.output.paths,
        ),
      ]) {
        chronik.liveGiftUtxo = V2ChronikUtxo(
          fundedCoin.txid,
          fundedCoin.outIndex,
          output,
          fundedCoin.height,
          fundedCoin.blockId,
          false,
        );
        final sent = chronik.broadcasted.length;
        await expectLater(
          claimGift(),
          throwsA(
            isA<StateError>().having(
              (error) => error.message,
              'a token coin of ${output.value} atoms is claimed as XPI',
              'This payment link holds no XPI.',
            ),
          ),
        );
        expect(chronik.broadcasted.length, sent);
      }
      chronik.liveGiftUtxo = fundedCoin;

      final savedBeforeClaim = Map.of(storage.data);
      chronik.reverseBroadcastTxid = true;
      await expectLater(
        claimGift(),
        throwsA(isA<BroadcastConfirmationException>()),
      );
      expect(storage.data, savedBeforeClaim);
      expect(contactsModel.contacts, isEmpty);
      expect(inboxPayloads, isEmpty);
      expect(chronik.broadcasted, hasLength(2));

      chronik.reverseBroadcastTxid = false;
      final claimed = await claimGift();
      expect(claimed.feeAtoms, created.claimRequiredFeeAtoms);
      expect(claimed.receivedAtoms, giftAtoms - claimed.feeAtoms);
      expect(claimed.senderPaired, isTrue);
      expect(contactsModel.contacts.any((c) => c.address == senderPc), isTrue);

      // Verify Rapture CBOR v1 `gift_claimed` (type_id = 3) bounced to sender!
      expect(inboxPayloads, hasLength(1));
      final giftClaimedEnv = decryptPayreqEnvelope(
        ciphertextBase64: inboxPayloads.single,
        recipientSecretKey: senderPcKeys.scanSecret,
        recipientXOnlyPubkey: senderPcKeys.code.scanPublicKey,
      );
      expect(giftClaimedEnv.isGiftClaimed, isTrue);
      expect(giftClaimedEnv.resolvedKindCode, equals(payreqKindCodeGiftClaimed));
      expect(giftClaimedEnv.body['replyDestination'], equals(senderPc));

      // Second claim attempt sees GiftAlreadyClaimedException cleanly!
      await expectLater(
        sweepGiftClaim(
          wallet: wallet,
          network: inner.network,
          claimPubkeyHex: inner.claimPubkeyHex,
          refundPubkeyHex: inner.refundPubkeyHex,
          refundHeight: inner.refundHeight,
          txid: inner.txid,
          vout: inner.vout,
          signingSecretKey: inner.claimSecretBytes,
          methodName: 'claim',
        ),
        throwsA(isA<GiftAlreadyClaimedException>()),
      );

      chronik.liveGiftUtxo = fundedCoin;
      chronik.tipHeight = 2000;
      final beforeRefund = chronik.broadcasted.length;
      final savedPending = storage.data[pendingGiftsStorageKey];
      chronik.quote = feeQuote('mainnet-I=2');
      // An invalid key would fail if the underfunded reclaim attempted signing.
      await expectLater(
        refundGift(created.record, signingSecret: Uint8List(0)),
        throwsA(
          isA<StateError>().having(
            (error) => error.message,
            'message',
            'This payment link is too small to reclaim at the current network fee.',
          ),
        ),
      );
      expect(chronik.broadcasted, hasLength(beforeRefund));
      expect(chronik.liveGiftUtxo, fundedCoin);
      expect(storage.data[pendingGiftsStorageKey], savedPending);
      final restored = PendingGiftsStore(storage: storage);
      await restored.load();
      expect(restored.records.single.id, created.record.id);
      expect(restored.records.single.status, 'pending');

      chronik.quote = quote;
      final refunded = await refundGift(restored.records.single);
      expect(chronik.broadcasted, hasLength(beforeRefund + 1));
      final refundTx = V2Transaction.decode(chronik.broadcasted.last);
      expect(refundTx.lock, (BigInt.from(2000) << 8) + BigInt.one);
      expect(refundTx.outputs.single.value, quote.dustLimitAtoms);
      expect(refunded.receivedAtoms, quote.dustLimitAtoms);
      expect(refunded.receivedAtoms + refunded.feeAtoms, giftAtoms);

      await wallet.close();
    });
  });

  group('Unified SendPage widget test', () {
    testWidgets('pinned wallet offers address sends without payment links', (
      tester,
    ) async {
      final chronik = (await tester.runAsync(_pinnedGiftChronik))!;
      final walletModel = WalletModel(
        chronik,
        network: V2Network.regtest,
        initialize: false,
      );
      final sendModel = SendModel()..setAmount(BigInt.from(5000000));
      addTearDown(walletModel.dispose);
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider.value(value: walletModel),
            ChangeNotifierProvider.value(value: sendModel),
          ],
          child: const MaterialApp(home: SendPage()),
        ),
      );
      expect(find.text('Generate Payment Link'), findsNothing);
      sendModel.setAddress(
        'rxpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
      );
      await tester.pump();
      expect(find.byTooltip('Review payment'), findsOneWidget);
    });

    testWidgets('shows Generate Payment Link when destination empty, switches to Send when filled', (
      tester,
    ) async {
      final walletModel = WalletModel(null, initialize: false);
      final sendModel = SendModel()..setAmount(BigInt.from(5000000));

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider.value(value: walletModel),
            ChangeNotifierProvider.value(value: sendModel),
          ],
          child: const MaterialApp(home: SendPage()),
        ),
      );

      expect(find.text('Generate Payment Link'), findsOneWidget);
      expect(find.byIcon(Icons.link), findsOneWidget);

      sendModel.setAddress('rxpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq');
      await tester.pump();

      expect(find.text('Generate Payment Link'), findsNothing);
      expect(find.byIcon(Icons.check), findsOneWidget);
    });
  });

  testWidgets('pinned startup refuses a short link before hosted preview', (
    tester,
  ) async {
    final chronik = (await tester.runAsync(_pinnedGiftChronik))!;
    final walletModel = WalletModel(
      chronik,
      network: V2Network.regtest,
      initialize: false,
    );
    addTearDown(walletModel.dispose);
    var requests = 0;
    final hosted = MockClient((_) async {
      requests++;
      return http.Response('not found', 404);
    });
    addTearDown(hosted.close);
    final claimClient = ClaimBlobClient(
      httpClient: hosted,
      endpoints: const UnifiedBackendEndpoints(
        walletOrigin: 'https://gift.invalid',
      ),
    );

    await tester.pumpWidget(
      ChangeNotifierProvider.value(
        value: walletModel,
        child: MaterialApp(
          home: Scaffold(
            body: GiftClaimSheet(
              rawLink: buildShortGiftClaimUrl(
                id: 'ShortId99',
                urlSecretBytes: Uint8List(16),
              ),
              claimBlobClient: claimClient,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(requests, 0);
    expect(
      find.text('Payment links are unavailable for this wallet.'),
      findsOneWidget,
    );
    expect(find.text('Claim XPI'), findsNothing);
  });

  testWidgets('the sheet shows what the coin of a short link holds, not what the sender typed', (
    tester,
  ) async {
    final chronik = _FakeGiftChronik(
      seedUtxo: V2ChronikUtxo(
        Uint8List(32)..[0] = 0x77,
        0,
        V2Output.payment(BigInt.from(50000000), Uint8List(32)..[0] = 1),
        500,
        Uint8List(32),
        false,
      ),
      tipHeight: 1000,
      quote: FeeParameters(
        relayAtomsPerKcu: BigInt.from(1000),
        floorAtomsPerKcu: BigInt.from(1000),
        dustLimitAtoms: BigInt.from(1000),
      ),
    );
    final walletModel = WalletModel(
      chronik,
      network: V2Network.regtest,
      initialize: false,
    );
    addTearDown(walletModel.dispose);
    final keys = (await tester.runAsync(
      () => Keys.constructForNetwork(_testMnemonic, null, V2Network.regtest),
    ))!;
    final wallet = Wallet(
      keys,
      chronik: chronik,
      paymentStorage: _InMemorySecureStorage(),
      paymentCodeHttpClient:
          FakeChronik(network: V2Network.regtest).paymentCodeHttpClient,
    );

    final claimSecret = Uint8List(32)..[31] = 9;
    final refundPubkey = xOnlyPubkeyFromSecret(Uint8List(32)..[31] = 8);
    final refundHeight = BigInt.from(5000);
    final branch = unhexLower(
      buildGiftClaimArtifact(
        claimKeyHex: HEX.encode(xOnlyPubkeyFromSecret(claimSecret)),
        refundKeyHex: HEX.encode(refundPubkey),
        refundHeight: refundHeight,
      ).policy.root,
      32,
    );
    V2Output coin(int value, {bool token = false}) => V2Output(
      flags: token ? V2OutputFlags.hasToken : 0,
      value: BigInt.from(value),
      tokenId: token ? (Uint8List(32)..[0] = 1) : null,
      branches: [branch],
      paths: const [
        [0],
      ],
    );

    /// What the sheet says about a link to [output] that says 1,000,000 XPI.
    Future<String> open(
      V2Output output, {
      String pin = '',
      bool withWallet = true,
    }) async {
      final txid = Uint8List(32)..[0] = 0xab;
      chronik.liveGiftUtxo = V2ChronikUtxo(
        txid,
        0,
        output,
        500,
        Uint8List(32),
        false,
      );
      walletModel.wallet = withWallet ? wallet : null;
      final urlSecret = Uint8List(16)..[0] = 7;
      final blob = encryptTwoLayerClaimBlob(
        urlSecretBytes: urlSecret,
        outerPayload: TwoLayerOuterPayload(
          theme: 'lotus',
          senderName: 'Mallory',
          amountAtoms: BigInt.from(1000000000000),
          messagePreview: '',
          pinRequired: pin.isNotEmpty,
        ),
        network: 'regtest',
        claimSecretBytes: claimSecret,
        refundPubkeyBytes: refundPubkey,
        refundHeight: refundHeight,
        txid: HEX.encode(txid),
        pin: pin,
      );
      await tester.pumpWidget(
        ChangeNotifierProvider.value(
          value: walletModel,
          child: MaterialApp(
            home: Scaffold(
              body: GiftClaimSheet(
                key: UniqueKey(),
                rawLink: buildShortGiftClaimUrl(
                  id: 'ShortId99',
                  urlSecretBytes: urlSecret,
                ),
                claimBlobClient: ClaimBlobClient(
                  httpClient: MockClient(
                    (_) async => http.Response(jsonEncode({'blob': blob}), 200),
                  ),
                  endpoints: const UnifiedBackendEndpoints(
                    walletOrigin: 'https://gift.invalid',
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      return tester
          .widgetList<Text>(find.byType(Text))
          .map((text) => text.data)
          .join(' | ');
    }

    const from = 'Mallory sent you Lotus!';
    const unchecked =
        '$from | 1000000 XPI | Mallory wrote this amount. '
        'Vase has not checked it yet.';
    expect(
      await open(coin(1000000000000)),
      '$from | 1000000 XPI | Claim 1000000 XPI | Close',
    );
    expect(await open(coin(1000000)), '$from | 1 XPI | Claim 1 XPI | Close');
    for (final output in [
      coin(1000000000000, token: true),
      coin(0, token: true),
    ]) {
      expect(
        await open(output),
        '$from | This payment link holds no XPI. | Close',
        reason: 'a token coin of ${output.value} atoms',
      );
    }
    expect(
      await open(coin(0, token: true), pin: '7391'),
      '$unchecked | Enter 4-digit PIN | Claim XPI | Close',
    );
    expect(
      await open(coin(0, token: true), withWallet: false),
      '$unchecked | Claim XPI | Close',
    );
  });
}
