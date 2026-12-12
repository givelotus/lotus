import 'dart:convert';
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
    nodeHashOrder: LotusNodeHashOrder.reverseDigest,
    branchSubscriptions: ChronikBranchSubscriptionType.branch,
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
  _FakeGiftChronik({required this.seedUtxo, required this.tipHeight})
    : super('http://127.0.0.1:9999', regtestCheckpointRpc: '00' * 32);

  final V2ChronikUtxo seedUtxo;
  int tipHeight;
  V2ChronikUtxo? liveGiftUtxo;
  final List<Uint8List> broadcasted = [];
  bool reverseBroadcastTxid = false;

  @override
  Future<void> verifyIdentity() async {}

  @override
  Future<FeeParameters> feeParameters() async => FeeParameters(
    relayAtomsPerKcu: BigInt.from(14800),
    floorAtomsPerKcu: BigInt.from(3701),
    dustLimitAtoms: BigInt.from(10000),
  );

  @override
  Future<V2UtxoPage> branchUtxos(
    List<List<int>> branchRoots, {
    int maxRestarts = 3,
    int pageSize = 100,
    int maxPagesPerBatch = 1000,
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
    final txid = tx.identities(V2Network.regtest.chainId).txid;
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
      expect(fee, equals(BigInt.from(10760)));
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

      final created = await createAndFundGift(
        wallet: wallet,
        giftAtoms: BigInt.from(2000000),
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

      expect(created.usedShortLink, isTrue);
      expect(created.record.shareUrl, startsWith('https://xpi.cash/c/ShortId99#'));
      expect(pendingStore.records, hasLength(1));
      expect(uploadedBlob, isNotNull);

      // Refund fails when tipHeight (1000) < refundHeight (2000)!
      final refundKey = deriveGiftRefundKey(wallet, created.record.refundKeyIndex);
      await expectLater(
        sweepGiftClaim(
          wallet: wallet,
          network: 'regtest',
          claimPubkeyHex: created.record.claimPubkeyHex,
          refundPubkeyHex: created.record.refundPubkeyHex,
          refundHeight: created.record.refundHeight,
          txid: created.record.txid,
          vout: created.record.vout,
          signingSecretKey: refundKey.secret,
          methodName: 'refund',
        ),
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
      expect(outer.amountAtoms, equals(BigInt.from(2000000)));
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
      expect(claimed.receivedAtoms, equals(BigInt.from(2000000) - claimed.feeAtoms));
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
}
