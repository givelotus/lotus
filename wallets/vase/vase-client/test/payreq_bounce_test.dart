import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeKeys,
        LotusPaymentCodeNetwork,
        deriveLotusPaymentCodeKeys,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/theme.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/contacts_page.dart';
import 'package:vase/features/contacts/device_contacts.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/payreq/payreq_sheets.dart';

import 'secure_storage_test.dart' show MemoryStorage;
import 'support/v2_fixture.dart';

class _NoDeviceContacts extends DeviceContacts {
  @override
  bool get supported => false;
}

LotusPaymentCodeKeys _fixturePayCodeKeys(int fillByte) =>
    deriveLotusPaymentCodeKeys(Uint8List.fromList(List.filled(64, fillByte)));

void main() {
  // These fixtures are testnet records and payment codes.
  constants.activeNetwork = V2Network.testnet;
  group('payreq_crypto ECIES + extensible envelope', () {
    test('encrypts and decrypts payment_request with zero plaintext leakage', () {
      // Test across multiple derived keys to exercise both even-Y and odd-Y scan secrets.
      for (final seedByte in [3, 7, 11, 19]) {
        final recipient = _fixturePayCodeKeys(seedByte);
        addTearDown(recipient.destroy);
        final sender = _fixturePayCodeKeys(seedByte + 1);
        addTearDown(sender.destroy);

        final senderCode = encodeLotusPaymentCodeAddress(
          constants.activeNetwork == V2Network.testnet
              ? LotusPaymentCodeNetwork.testnet
              : LotusPaymentCodeNetwork.regtest,
          sender.code,
        );
        final envelope = PayreqEnvelope.paymentRequest(
          id: 'req-001',
          amountSats: 25500000,
          replyDestination: senderCode,
          memo: 'Confidential dinner split #42',
          sender: PayreqSender(name: 'Alice', paymentCode: senderCode),
          createdAt: DateTime.utc(2026, 12, 9, 12, 0, 0),
        );

        final ciphertext = encryptPayreqEnvelope(
          envelope: envelope,
          recipientXOnlyPubkey: recipient.code.scanPublicKey,
        );

        // Blind server sees only opaque base64 ciphertext.
        expect(ciphertext.contains('Confidential'), isFalse);
        expect(ciphertext.contains('25500000'), isFalse);
        expect(ciphertext.contains('Alice'), isFalse);
        expect(ciphertext.contains(senderCode), isFalse);

        final decrypted = decryptPayreqEnvelope(
          ciphertextBase64: ciphertext,
          recipientSecretKey: recipient.scanSecret,
          recipientXOnlyPubkey: recipient.code.scanPublicKey,
        );
        expect(decrypted.v, 1);
        expect(decrypted.kind, payreqKindPaymentRequest);
        expect(decrypted.id, 'req-001');
        expect(decrypted.sender.name, 'Alice');
        expect(decrypted.sender.paymentCode, senderCode);
        expect(decrypted.isPaymentRequest, isTrue);
        final body = decrypted.paymentRequestBody!;
        expect(body.amountSats, BigInt.from(25500000));
        expect(body.memo, 'Confidential dinner split #42');
        expect(body.replyDestination, senderCode);
      }
    });

    test('rejects decryption with wrong key or tampered ciphertext', () {
      final recipient = _fixturePayCodeKeys(5);
      final attacker = _fixturePayCodeKeys(6);
      addTearDown(() {
        recipient.destroy();
        attacker.destroy();
      });

      final envelope = PayreqEnvelope.paymentRequest(
        id: 'req-secret',
        amountSats: 1000000,
        replyDestination: fixtureAddress,
        memo: 'Top secret',
      );
      final ciphertext = encryptPayreqEnvelope(
        envelope: envelope,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );

      expect(
        () => decryptPayreqEnvelope(
          ciphertextBase64: ciphertext,
          recipientSecretKey: attacker.scanSecret,
          recipientXOnlyPubkey: attacker.code.scanPublicKey,
        ),
        throwsFormatException,
      );

      final tampered = base64Decode(ciphertext);
      tampered[tampered.length - 1] ^= 0xff;
      expect(
        () => decryptPayreqEnvelope(
          ciphertextBase64: base64Encode(tampered),
          recipientSecretKey: recipient.scanSecret,
          recipientXOnlyPubkey: recipient.code.scanPublicKey,
        ),
        throwsFormatException,
      );
    });

    test('decodes unknown future envelope kinds cleanly without crashing', () {
      final recipient = _fixturePayCodeKeys(13);
      addTearDown(recipient.destroy);

      final futureEnvelope = PayreqEnvelope(
        v: 1,
        kind: 'kind_99',
        kindCode: 99,
        id: 'split-99',
        createdAt: DateTime.utc(2026, 12, 9, 12, 0, 0),
        expiresAt: DateTime.utc(2026, 12, 16, 12, 0, 0),
        sender: const PayreqSender(name: 'Bob'),
        body: const <String, Object?>{
          'amountSats': 90000000,
        },
      );
      final ciphertext = encryptPayreqEnvelope(
        envelope: futureEnvelope,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      final decrypted = decryptPayreqEnvelope(
        ciphertextBase64: ciphertext,
        recipientSecretKey: recipient.scanSecret,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      expect(decrypted.resolvedKindCode, 99);
      expect(decrypted.kind, 'kind_99');
      expect(decrypted.isPaymentRequest, isFalse);
      expect(decrypted.paymentRequestBody, isNull);
      expect(decrypted.body['amountSats'], 90000000);
    });
  });

  group('BIP-340 inbox auth & anti-hijack push registration', () {
    test('signs and verifies BIP-340 pull/delete inbox headers', () {
      final keys = _fixturePayCodeKeys(21);
      addTearDown(keys.destroy);
      final topicHash = payreqTopicHashForPaymentCode(keys.code);

      final headers = signPayreqInboxAuthHeaders(
        secretKey: keys.scanSecret,
        xOnlyPubkey: keys.code.scanPublicKey,
        topicHashHex: topicHash,
        timestampSeconds: 1765260000,
      );
      expect(headers['X-Lotus-Pubkey'], HEX.encode(keys.code.scanPublicKey));
      expect(headers['X-Lotus-Timestamp'], '1765260000');
      expect(
        verifyPayreqInboxAuthHeaders(headers, topicHashHex: topicHash),
        isTrue,
      );

      // Mutated timestamp or wrong topic fails verification.
      expect(
        verifyPayreqInboxAuthHeaders(
          {...headers, 'X-Lotus-Timestamp': '1765260001'},
          topicHashHex: topicHash,
        ),
        isFalse,
      );
    });

    test('registerPaymentCodePush fetches challenge nonce and signs BIP-340 PoP', () async {
      final keys = _fixturePayCodeKeys(29);
      addTearDown(keys.destroy);
      final expectedTopic = payreqTopicHashForPaymentCode(keys.code);
      Map<String, Object?>? capturedSubscription;

      final mockHttp = MockClient((request) async {
        if (request.url.path == '/api/v1/push/challenge') {
          return http.Response(
            jsonEncode({
              'nonce': 'single-use-nonce-789',
              'expiresAt': '2026-12-09T12:05:00Z',
            }),
            200,
          );
        }
        if (request.url.path == '/api/v1/push/subscriptions' &&
            request.method == 'POST') {
          capturedSubscription =
              jsonDecode(request.body) as Map<String, Object?>;
          return http.Response(jsonEncode({'ok': true}), 200);
        }
        return http.Response('not found', 404);
      });

      final client = PayreqClient(httpClient: mockHttp);
      final proof = await client.registerPaymentCodePush(
        keys: keys,
        deviceId: 'ios-device-42',
        platform: 'apns',
        token: 'apns-token-xyz',
      );

      expect(capturedSubscription, isNotNull);
      expect(capturedSubscription!['deviceId'], 'ios-device-42');
      expect(capturedSubscription!['topicHash'], expectedTopic);
      expect(capturedSubscription!['topics'], [expectedTopic]);
      final proofJson = capturedSubscription!['proof'] as Map<String, Object?>;
      expect(proofJson['nonce'], 'single-use-nonce-789');
      expect(proofJson['pubkeyXOnly'], HEX.encode(keys.code.scanPublicKey));
      expect(
        verifyPushSubscribeProof(
          proof,
          deviceId: 'ios-device-42',
          topicHashHex: expectedTopic,
        ),
        isTrue,
      );
    });

    test('sendEnvelope -> fetchInbox -> acknowledgeItem round-trips over HTTP', () async {
      final recipient = _fixturePayCodeKeys(31);
      addTearDown(recipient.destroy);
      final expectedTopic = payreqTopicHashForPaymentCode(recipient.code);
      final stored = <Map<String, Object?>>[];
      final deleted = <String>[];

      final mockHttp = MockClient((request) async {
        if (request.method == 'POST' &&
            request.url.path == '/api/v1/payreq/inbox') {
          final body = jsonDecode(request.body) as Map<String, Object?>;
          expect(body['topicHash'], expectedTopic);
          stored.add({'id': 'inbox-item-1', 'ciphertext': body['ciphertext']});
          return http.Response(
            jsonEncode({
              'id': 'inbox-item-1',
              'expiresAt': '2026-12-16T12:00:00Z',
            }),
            201,
          );
        }
        if (request.method == 'GET' &&
            request.url.path == '/api/v1/payreq/inbox/$expectedTopic') {
          expect(
            verifyPayreqInboxAuthHeaders(
              request.headers,
              topicHashHex: expectedTopic,
            ),
            isTrue,
          );
          return http.Response(jsonEncode({'items': stored}), 200);
        }
        if (request.method == 'DELETE' &&
            request.url.path ==
                '/api/v1/payreq/inbox/$expectedTopic/inbox-item-1') {
          expect(
            verifyPayreqInboxAuthHeaders(
              request.headers,
              topicHashHex: expectedTopic,
            ),
            isTrue,
          );
          deleted.add('inbox-item-1');
          stored.clear();
          return http.Response(jsonEncode({'deleted': true}), 200);
        }
        return http.Response('unexpected ${request.method} ${request.url}', 500);
      });

      final client = PayreqClient(
        httpClient: mockHttp,
        clock: () => DateTime.utc(2026, 12, 9, 12, 0, 0),
      );
      final sent = await client.sendEnvelope(
        recipientPaymentCode: recipient.code,
        envelope: PayreqEnvelope.paymentRequest(
          id: 'req-e2e',
          amountSats: 5000000,
          replyDestination: fixtureAddress,
          memo: 'Coffee',
          sender: const PayreqSender(name: 'Charlie'),
        ),
      );
      expect(sent.id, 'inbox-item-1');

      final items = await client.fetchInbox(keys: recipient);
      expect(items, hasLength(1));
      expect(items.single.id, 'inbox-item-1');
      expect(items.single.envelope.paymentRequestBody!.amountSats, BigInt.from(5000000));
      expect(items.single.envelope.paymentRequestBody!.memo, 'Coffee');

      await client.acknowledgeItem(keys: recipient, id: 'inbox-item-1');
      expect(deleted, ['inbox-item-1']);
    });

    test('buildShareablePaymentRequestUrl formats plain-address fallback link', () {
      final url = buildShareablePaymentRequestUrl(
        to: fixtureAddress,
        amountAtoms: BigInt.from(12500000),
        memo: 'Coffee',
      );
      final parsed = Uri.parse(url);
      expect(parsed.origin, 'https://xpi.cash');
      expect(parsed.path, '/s');
      expect(parsed.queryParameters['to'], fixtureAddress);
      expect(parsed.queryParameters['amount'], '12.5');
      expect(parsed.queryParameters['memo'], 'Coffee');
    });
  });

  group('Payment request UI sheets & Contacts integration', () {
    testWidgets(
      'Contact Details sends the exact amount in an encrypted request',
      (tester) async {
        final recipient = _fixturePayCodeKeys(41);
        addTearDown(recipient.destroy);
        final recipientPayCode = encodeLotusPaymentCodeAddress(
          constants.activeNetwork == V2Network.testnet
              ? LotusPaymentCodeNetwork.testnet
              : LotusPaymentCodeNetwork.regtest,
          recipient.code,
        );
        final storage = MemoryStorage({});
        final contactsModel = ContactsModel(storage: storage);
        await contactsModel.load();
        await contactsModel.save(name: 'Bob', address: recipientPayCode);
        addTearDown(contactsModel.dispose);

        String? postedBody;
        final payreqClient = PayreqClient(
          httpClient: MockClient((request) async {
            postedBody = request.body;
            return http.Response(
              jsonEncode({
                'id': 'req-ui-1',
                'expiresAt': '2026-12-16T12:00:00Z',
              }),
              201,
            );
          }),
        );

        await tester.pumpWidget(
          MaterialApp(
            theme: AppTheme.lotusTheme,
            home: ContactsPage(
              model: contactsModel,
              deviceContacts: _NoDeviceContacts(),
              payreqClient: payreqClient,
            ),
          ),
        );
        await tester.pumpAndSettle();

        await tester.tap(find.byTooltip('Contact actions'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Details'));
        await tester.pumpAndSettle();

        expect(find.text('Request XPI'), findsOneWidget);
        expect(find.text('Send XPI'), findsOneWidget);
        expect(find.text('Copy'), findsOneWidget);

        // Open Request from Contact sheet directly with a reply destination.
        RequestContactResult? result;
        await tester.pumpWidget(
          MaterialApp(
            key: const ValueKey('request-sheet-app'),
            theme: AppTheme.lotusTheme,
            home: Builder(
              builder: (context) => Scaffold(
                body: Center(
                  child: ElevatedButton(
                    onPressed: () async {
                      result = await showRequestFromContactSheet(
                        context: context,
                        contact: contactsModel.contacts.single,
                        network: constants.activeNetwork,
                        replyDestination: fixtureAddress,
                        senderName: 'Alice',
                        payreqClient: payreqClient,
                      );
                    },
                    child: const Text('Open request'),
                  ),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        await tester.tap(find.text('Open request'));
        await tester.pumpAndSettle();

        expect(find.text('Request from Bob'), findsOneWidget);
        await tester.enterText(
          find.widgetWithText(TextField, 'Amount (XPI)'),
          '9007199254.740993',
        );
        await tester.enterText(
          find.widgetWithText(TextField, 'Memo (optional)'),
          'Lunch',
        );
        await tester.tap(find.text('Send request'));
        await tester.pumpAndSettle();

        expect(result, isNotNull);
        expect(result!.bounced, isTrue);
        expect(result!.requestId, 'req-ui-1');
        expect(postedBody, isNotNull);
        expect(postedBody!.contains('Lunch'), isFalse);
        final payload = jsonDecode(postedBody!) as Map<String, Object?>;
        final message = decryptPayreqEnvelope(
          ciphertextBase64: payload['ciphertext']! as String,
          recipientSecretKey: recipient.scanSecret,
          recipientXOnlyPubkey: recipient.code.scanPublicKey,
        );
        expect(
          message.paymentRequestBody!.amountSats,
          BigInt.parse('9007199254740993'),
        );
      },
    );

    testWidgets(
      'Incoming Payment Request sheet displays sender, amount, memo, and Pay/Decline actions',
      (tester) async {
        final envelope = PayreqEnvelope.paymentRequest(
          id: 'incoming-1',
          amountSats: 25500000,
          replyDestination: fixtureAddress,
          memo: 'Concert tickets',
          sender: const PayreqSender(name: 'Alice'),
        );
        var paid = false;
        IncomingPaymentRequestAction? action;

        await tester.pumpWidget(
          MaterialApp(
            theme: AppTheme.lotusTheme,
            home: Builder(
              builder: (context) => Scaffold(
                body: ElevatedButton(
                  onPressed: () async {
                    action = await showIncomingPaymentRequestSheet(
                      context: context,
                      envelope: envelope,
                      onPay: () async => paid = true,
                    );
                  },
                  child: const Text('Show incoming'),
                ),
              ),
            ),
          ),
        );

        await tester.tap(find.text('Show incoming'));
        await tester.pumpAndSettle();

        expect(find.text('Payment request'), findsOneWidget);
        expect(find.text('From Alice'), findsOneWidget);
        expect(find.text('25.50 XPI'), findsOneWidget);
        expect(find.text('Concert tickets'), findsOneWidget);
        expect(find.text('Encrypted'), findsOneWidget);
        expect(find.text('Decline'), findsOneWidget);
        expect(find.text('Pay'), findsOneWidget);

        await tester.tap(find.text('Pay'));
        await tester.pumpAndSettle();

        expect(paid, isTrue);
        expect(action, IncomingPaymentRequestAction.pay);
      },
    );
  });
}
