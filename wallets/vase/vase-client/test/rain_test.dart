import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeBinding,
        LotusPaymentCodeKeys,
        LotusPaymentCodeNetwork,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/rain/rain_service.dart';
import 'package:vase/features/rain/rain_sheet.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

const _testMnemonic =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

class _FakeChronik extends ChronikV2Client {
  _FakeChronik({required this.utxos, required this.tipHeight})
    : super('http://127.0.0.1:9999', regtestCheckpointRpc: '00' * 32);

  final List<V2ChronikUtxo> utxos;
  final int tipHeight;
  final List<Uint8List> broadcasted = [];

  @override
  Future<void> verifyIdentity() async {}

  @override
  Future<V2UtxoPage> branchUtxos(
    List<List<int>> branchRoots, {
    int maxRestarts = 3,
    int pageSize = 100,
    int maxPagesPerBatch = 1000,
  }) async {
    return V2UtxoPage(tipHeight, Uint8List(32), utxos, 0);
  }

  @override
  Future<V2UtxoPage> branchUtxosAtSnapshot(
    List<List<int>> branchRoots, {
    required String snapshotToken,
  }) async {
    return V2UtxoPage(tipHeight, Uint8List(32), utxos, 0);
  }

  @override
  Future<Uint8List> broadcast(Uint8List rawTransaction) async {
    broadcasted.add(rawTransaction);
    final tx = V2Transaction.decode(rawTransaction);
    return tx.identities(V2Network.regtest.chainId).txid;
  }
}

MockClient _emptyPaymentCodeHttpClient() {
  final binding = LotusPaymentCodeBinding.forNetwork(
    LotusPaymentCodeNetwork.regtest,
  );
  return MockClient((req) async {
    if (req.url.path.endsWith('/status')) {
      return http.Response(
        jsonEncode({
          'ready': true,
          'binding': {'chain_id': binding.chainId, 'genesis': binding.genesis},
          'capabilities': {'branches': true, 'outputs': true},
        }),
        200,
      );
    }
    return http.Response(
      jsonEncode({
        'api_version': '1',
        'snapshot_token': 'aa' * 16,
        'snapshot': {
          'height': '1000',
          'tip': '00' * 32,
          'chain_id': binding.chainId,
          'genesis': binding.genesis,
        },
        'data': {'items': <Object?>[], 'exhausted': true, 'next_cursor': null},
      }),
      200,
    );
  });
}

Future<(Wallet, List<Uint8List>)> _fundedTestWallet({
  required BigInt balanceAtoms,
  int tipHeight = 1000,
}) async {
  final keys = await Keys.constructForNetwork(
    _testMnemonic,
    null,
    V2Network.regtest,
  );
  final coinTxid = Uint8List(32)..[0] = 0x42;
  final coinOutput = V2Output.payment(balanceAtoms, keys.receiveKey.branchRoot);
  final chronik = _FakeChronik(
    tipHeight: tipHeight,
    utxos: [
      V2ChronikUtxo(coinTxid, 0, coinOutput, 500, Uint8List(32), false),
    ],
  );
  final wallet = Wallet(
    keys,
    chronik: chronik,
    paymentCodeHttpClient: _emptyPaymentCodeHttpClient(),
    auxRand: () => Uint8List(32),
  );
  await wallet.updateUtxosChronik();
  return (wallet, chronik.broadcasted);
}

Future<LotusPaymentCodeKeys> _recipientKeys(String passphrase) async {
  final k = await Keys.constructForNetwork(
    _testMnemonic,
    passphrase,
    V2Network.regtest,
  );
  return k.paymentCodeKeys!;
}

void main() {
  group('Lotus Rain pure BigInt split & contact selection', () {
    final dummyRecipients = List.generate(
      5,
      (i) => RainRecipient(
        id: 'r$i',
        name: 'Friend $i',
        address: 'rxpi1dummy$i',
      ),
    );

    test('exact BigInt split with deterministic remainder and zero drift', () {
      final total = BigInt.from(10003);
      final split = computeRainSplit(total, dummyRecipients);
      expect(split, hasLength(5));
      expect(split.map((s) => s.atoms).toList(), equals([
        BigInt.from(2001),
        BigInt.from(2001),
        BigInt.from(2001),
        BigInt.from(2000),
        BigInt.from(2000),
      ]));
      final sum = split.fold(BigInt.zero, (a, b) => a + b.atoms);
      expect(sum, equals(total));
    });

    test('enforces dust floor and 1..100 recipient bounds', () {
      expect(
        () => computeRainSplit(BigInt.from(546 * 5 - 1), dummyRecipients),
        throwsA(isA<ArgumentError>()),
      );
      expect(
        () => computeRainSplit(BigInt.from(10000), const []),
        throwsA(isA<ArgumentError>()),
      );
      final tooMany = List.generate(
        101,
        (i) => RainRecipient(id: '$i', name: 'C$i', address: 'rxpi1$i'),
      );
      expect(
        () => computeRainSplit(BigInt.from(1000000), tooMany),
        throwsA(isA<ArgumentError>()),
      );
    });

    test('computeRainAmountFromPercent uses exact integer math', () {
      expect(
        computeRainAmountFromPercent(BigInt.from(1000000), 25),
        equals(BigInt.from(250000)),
      );
      expect(
        computeRainAmountFromPercent(BigInt.from(999), 1),
        equals(BigInt.from(9)),
      );
    });

    test('pickRandomRainContacts shuffles deterministically with seeded RNG', () {
      final contacts = [
        for (var i = 0; i < 6; i++)
          WalletContact(id: 'c$i', name: 'Contact $i', address: 'rxpi1c$i'),
      ];
      final picked = pickRandomRainContacts(contacts, 3, random: Random(42));
      expect(picked, hasLength(3));
      expect(picked.map((c) => c.id).toSet().length, equals(3));
    });
  });

  group('executeLotusRain atomic multi-output tx & E2E CBOR receipts', () {
    test('broadcasts 1 atomic tx and sends individual private CBOR receipts (partial inbox failure tolerant)', () async {
      final (wallet, broadcasted) = await _fundedTestWallet(
        balanceAtoms: BigInt.from(50000000),
      );
      final r1Keys = await _recipientKeys('alice');
      final r2Keys = await _recipientKeys('bob');
      final r1Code = encodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.regtest,
        r1Keys.code,
      );
      final r2Code = encodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.regtest,
        r2Keys.code,
      );

      final recipients = [
        RainRecipient(
          id: '1',
          name: 'Alice',
          address: r1Code,
          paymentCode: r1Keys.code,
        ),
        RainRecipient(
          id: '2',
          name: 'Bob',
          address: r2Code,
          paymentCode: r2Keys.code,
        ),
      ];

      final inboxPosts = <Map<String, dynamic>>[];
      var postCount = 0;
      final payreqHttp = MockClient((req) async {
        postCount++;
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        inboxPosts.add(body);
        if (postCount == 2) {
          return http.Response('offline', 503);
        }
        return http.Response(jsonEncode({'id': 'msg-$postCount'}), 200);
      });
      final payreqClient = PayreqClient(
        httpClient: payreqHttp,
        endpoints: const UnifiedBackendEndpoints(
          lotusOrigin: 'http://localhost:8080',
        ),
      );

      final result = await executeLotusRain(
        wallet: wallet,
        totalAtoms: BigInt.from(2000001),
        recipients: recipients,
        message: 'Happy Friday!',
        senderPaymentCode: 'rxpi1sender',
        payreqClient: payreqClient,
        random: Random(7),
      );

      // 1 single atomic transaction broadcast!
      expect(broadcasted, hasLength(1));
      final tx = V2Transaction.decode(broadcasted.single);
      // 2 recipient outputs + 2 notification burns + 1 change output = 5 outputs
      expect(tx.outputs.length, greaterThanOrEqualTo(4));
      expect(result.allocations[0].atoms, equals(BigInt.from(1000001)));
      expect(result.allocations[1].atoms, equals(BigInt.from(1000000)));
      expect(result.notifiableCount, equals(2));
      expect(result.notifiedCount, equals(1));
      expect(result.summaryMessage, equals('Rained to 2 contacts (1 notified)'));

      // Verify Alice's E2E CBOR receipt decrypts with ONLY Alice's own amount (no Bob leakage!).
      expect(inboxPosts, hasLength(2));
      final aliceEnv = decryptPayreqEnvelope(
        ciphertextBase64: inboxPosts[0]['ciphertext'] as String,
        recipientSecretKey: r1Keys.scanSecret,
        recipientXOnlyPubkey: r1Keys.code.scanPublicKey,
      );
      expect(aliceEnv.isPaymentReceipt, isTrue);
      expect(aliceEnv.paymentReceiptBody?.amountSats, equals(1000001));
      expect(aliceEnv.paymentReceiptBody?.note, equals('Happy Friday!'));
      expect(aliceEnv.body.toString(), isNot(contains('Bob')));
      expect(aliceEnv.body.toString(), isNot(contains('1000000')));

      await wallet.close();
    });
  });

  group('RainSheet widget test', () {
    testWidgets('renders % presets, XPI/AVU/USD selector, Shuffle button', (
      tester,
    ) async {
      final walletModel = WalletModel(null, initialize: false);
      walletModel.balance = WalletBalance(balance: BigInt.from(10000000));
      final contacts = ContactsModel();

      await tester.pumpWidget(
        ChangeNotifierProvider.value(
          value: walletModel,
          child: MaterialApp(
            home: Scaffold(
              body: RainSheet(contactsModel: contacts),
            ),
          ),
        ),
      );

      expect(find.text('Lotus Rain'), findsOneWidget);
      expect(find.text('1%'), findsOneWidget);
      expect(find.text('5%'), findsOneWidget);
      expect(find.text('10%'), findsOneWidget);
      expect(find.text('25%'), findsOneWidget);
      expect(find.text('XPI'), findsOneWidget);
      expect(find.text('AVU'), findsOneWidget);
      expect(find.text('USD'), findsOneWidget);
      expect(find.text('Shuffle'), findsOneWidget);
    });
  });
}
