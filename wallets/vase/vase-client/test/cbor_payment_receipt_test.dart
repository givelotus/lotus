import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeKeys,
        LotusPaymentCodeNetwork,
        deriveLotusPaymentCodeKeys,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/theme.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/device_contacts.dart';
import 'package:vase/features/notifications/inbox_controller.dart';
import 'package:vase/features/notifications/inbox_sheet.dart';
import 'package:vase/features/payreq/cbor.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/send/send_page.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/features/wallet/wallet_model.dart';

import 'secure_storage_test.dart' show MemoryStorage;

class _NoDeviceContacts extends DeviceContacts {
  @override
  bool get supported => false;
}

LotusPaymentCodeKeys _keys(int seedByte) =>
    deriveLotusPaymentCodeKeys(Uint8List.fromList(List.filled(64, seedByte)));

void main() {
  // These fixtures are testnet records and payment codes.
  constants.activeNetwork = V2Network.testnet;
  group('Rapture restricted canonical deterministic CBOR codec', () {
    test('round-trips ints, bytes, text, arrays, sorted uint maps, bools, null', () {
      final rawBytes = Uint8List.fromList([0xde, 0xad, 0xbe, 0xef]);
      final sample = <int, Object?>{
        11: <int, Object?>{1: 999999999999, 0: 123},
        0: 0,
        2: 23,
        3: 24,
        4: 65535,
        5: 1765260000,
        6: -1,
        7: -100000,
        8: rawBytes,
        9: 'Lotus XPI 🪷',
        10: [true, false, null, 'ok', 42],
      };
      final encoded = cborEncode(sample);
      final decoded = cborDecode(encoded) as Map<int, Object?>;
      expect(decoded.keys.toList(), [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      expect(decoded[0], 0);
      expect(decoded[2], 23);
      expect(decoded[3], 24);
      expect(decoded[4], 65535);
      expect(decoded[5], 1765260000);
      expect(decoded[6], -1);
      expect(decoded[7], -100000);
      expect(decoded[8], rawBytes);
      expect(decoded[9], 'Lotus XPI 🪷');
      expect(decoded[10], [true, false, null, 'ok', 42]);
      expect((decoded[11] as Map<int, Object?>)[0], 123);
      expect((decoded[11] as Map<int, Object?>)[1], 999999999999);

      // Canonical deterministic map key ordering: different insertion order -> identical bytes.
      final a = cborEncode(<int, Object?>{5: 'b', 0: 'a', 2: 'c'});
      final b = cborEncode(<int, Object?>{0: 'a', 2: 'c', 5: 'b'});
      expect(a, b);
    });

    test('rejects non-canonical ints, floats, tags, indefinite lengths, string/negative/unsorted keys', () {
      expect(() => cborDecode(Uint8List(0)), throwsFormatException);
      expect(() => cborDecode(Uint8List.fromList([0x44, 0x01, 0x02])), throwsFormatException);
      expect(() => cborDecode(Uint8List.fromList([0x01, 0x02])), throwsFormatException);
      // Non-shortest uint encoding (5 encoded as uint8: 0x18 0x05).
      expect(() => cborDecode(Uint8List.fromList([0x18, 0x05])), throwsFormatException);
      // Float32 (0xfa ...).
      expect(() => cborDecode(Uint8List.fromList([0xfa, 0x3f, 0x80, 0x00, 0x00])), throwsFormatException);
      // Indefinite-length array (0x9f 0xff).
      expect(() => cborDecode(Uint8List.fromList([0x9f, 0xff])), throwsFormatException);
      // CBOR tag 1 (0xc1 0x00).
      expect(() => cborDecode(Uint8List.fromList([0xc1, 0x00])), throwsFormatException);
      // Unsorted map keys { 2: 0, 1: 0 } -> a2 02 00 01 00.
      expect(() => cborDecode(Uint8List.fromList([0xa2, 0x02, 0x00, 0x01, 0x00])), throwsFormatException);
      // Duplicate map keys { 1: 0, 1: 0 } -> a2 01 00 01 00.
      expect(() => cborDecode(Uint8List.fromList([0xa2, 0x01, 0x00, 0x01, 0x00])), throwsFormatException);
      // String key on encode or decode.
      expect(() => cborEncode(<Object?, Object?>{'k': 1}), throwsFormatException);
      expect(() => cborEncode(<int, Object?>{-1: 1}), throwsFormatException);
      expect(() => cborDecode(Uint8List.fromList([0xa1, 0x61, 0x61, 0x01])), throwsFormatException);
    });
  });

  group('Rapture CBOR v1 ECIES envelopes & payment_receipt', () {
    test('encodes exact Rapture outer envelope {0:type_id, 1:schema_version, 2:min_reader_version, 3:bstr} and inner primitives', () {
      final recipient = _keys(51);
      final sender = _keys(52);
      addTearDown(() {
        recipient.destroy();
        sender.destroy();
      });

      final senderCode = encodeLotusPaymentCodeAddress(
        constants.activeNetwork == V2Network.testnet
            ? LotusPaymentCodeNetwork.testnet
            : LotusPaymentCodeNetwork.regtest,
        sender.code,
      );
      final txidHex = HEX.encode(List<int>.generate(32, (i) => i + 1));
      final idHex = generatePayreqId();

      // 1. payment_request
      final reqEnv = PayreqEnvelope.paymentRequest(
        id: idHex,
        amountSats: 12500000,
        replyDestination: senderCode,
        memo: 'Dinner split',
        tag: 'Expense',
        sender: PayreqSender(name: 'Alice', paymentCode: senderCode),
        createdAt: DateTime.utc(2026, 12, 9, 10, 0, 0),
      );
      final reqBlob = encryptPayreqEnvelopeBytes(
        envelope: reqEnv,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      expect(reqBlob[0], payreqCipherVersion);
      expect(reqBlob[1] == 0x02 || reqBlob[1] == 0x03, isTrue);

      final reqDecoded = decryptPayreqEnvelopeBytes(
        blob: reqBlob,
        recipientSecretKey: recipient.scanSecret,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      expect(reqDecoded.v, 1);
      expect(reqDecoded.minReaderVersion, 1);
      expect(reqDecoded.resolvedKindCode, payreqKindCodePaymentRequest);
      expect(reqDecoded.isPaymentRequest, isTrue);
      expect(reqDecoded.id, idHex);
      expect(reqDecoded.sender.name, 'Alice');
      expect(reqDecoded.sender.paymentCode, senderCode);
      expect(reqDecoded.paymentRequestBody!.amountSats, BigInt.from(12500000));
      expect(reqDecoded.paymentRequestBody!.memo, 'Dinner split');
      expect(reqDecoded.paymentRequestBody!.tag, 'Expense');

      // 2. payment_receipt: verify exact Rapture outer framing & inner 0-indexed primitives!
      final receiptEnv = PayreqEnvelope.paymentReceipt(
        id: idHex,
        amountSats: 42000000,
        txid: txidHex,
        note: 'Thanks for hosting!',
        tag: 'Gift',
        replyDestination: senderCode,
        sender: PayreqSender(name: 'Alice', paymentCode: senderCode),
        createdAt: DateTime.utc(2026, 12, 9, 11, 0, 0),
      );
      final receiptCbor = receiptEnv.toCbor();
      final outerMap = cborDecode(receiptCbor) as Map<int, Object?>;
      expect(outerMap.keys.toList(), [0, 1, 2, 3]);
      expect(outerMap[0], payreqKindCodePaymentReceipt); // type_id
      expect(outerMap[1], 1); // schema_version
      expect(outerMap[2], 1); // min_reader_version
      final innerBytes = outerMap[3] as Uint8List;
      final innerMap = cborDecode(innerBytes) as Map<int, Object?>;
      expect((innerMap[0] as Uint8List).length, 16); // uuid-16
      final tsCreated = innerMap[1] as Map<int, Object?>;
      expect(tsCreated.keys.toList(), [0, 1]); // timestamp { 0: secs, 1: nanos }
      expect(tsCreated[0], DateTime.utc(2026, 12, 9, 11, 0, 0).millisecondsSinceEpoch ~/ 1000);
      expect(tsCreated[1], 0);
      final bodyMap = innerMap[5] as Map<int, Object?>;
      expect(bodyMap[0], 42000000);
      expect((bodyMap[4] as Uint8List).length, 32); // digest-32 txid

      final receiptBlob = encryptPayreqEnvelopeBytes(
        envelope: receiptEnv,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      final receiptDecoded = decryptPayreqEnvelopeBytes(
        blob: receiptBlob,
        recipientSecretKey: recipient.scanSecret,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      expect(receiptDecoded.isPaymentReceipt, isTrue);
      expect(receiptDecoded.resolvedKindCode, payreqKindCodePaymentReceipt);
      final receiptBody = receiptDecoded.paymentReceiptBody!;
      expect(receiptBody.amountSats, BigInt.from(42000000));
      expect(receiptBody.txid, txidHex);
      expect(receiptBody.note, 'Thanks for hosting!');
      expect(receiptBody.tag, 'Gift');
      expect(receiptDecoded.sender.paymentCode, senderCode);
    });

    test('enforces min_reader_version rejection and tolerates additive unknown keys & unknown type_id', () {
      final idBytes = Uint8List.fromList(HEX.decode(generatePayreqId()));
      final innerBytes = cborEncode(<int, Object?>{
        0: idBytes,
        1: <int, Object?>{0: 1765260000, 1: 0},
        2: <int, Object?>{0: 1765864800, 1: 0},
        3: 'FutureApp',
        5: <int, Object?>{
          0: 5000000,
          77: 'unknown-additive-body-field',
        },
        99: 'unknown-additive-payload-field',
      });

      // 1. min_reader_version > supportedVersion (2 > 1) MUST reject with PayreqUnsupportedVersionException.
      final tooNewOuter = cborEncode(<int, Object?>{
        0: payreqKindCodePaymentRequest,
        1: 2,
        2: 2,
        3: innerBytes,
      });
      expect(
        () => PayreqEnvelope.fromCbor(tooNewOuter, supportedVersion: 1),
        throwsA(isA<PayreqUnsupportedVersionException>()),
      );

      // 2. min_reader_version <= supportedVersion (schema_version=2, min_reader_version=1)
      //    with unknown additive keys + unknown type_id=99 MUST decode cleanly!
      final compatibleFutureOuter = cborEncode(<int, Object?>{
        0: 99,
        1: 2,
        2: 1,
        3: innerBytes,
        50: 'unknown-additive-outer-field',
      });
      final decoded = PayreqEnvelope.fromCbor(
        compatibleFutureOuter,
        supportedVersion: 1,
      );
      expect(decoded.v, 2);
      expect(decoded.minReaderVersion, 1);
      expect(decoded.resolvedKindCode, 99);
      expect(decoded.kind, 'kind_99');
      expect(decoded.isPaymentRequest, isFalse);
      expect(decoded.isPaymentReceipt, isFalse);
      expect(decoded.paymentRequestBody, isNull);
      expect(decoded.paymentReceiptBody, isNull);
      expect(decoded.sender.name, 'FutureApp');
    });

    test('binary CBOR ECIES payload is significantly smaller than equivalent JSON', () {
      final recipient = _keys(53);
      final sender = _keys(54);
      addTearDown(() {
        recipient.destroy();
        sender.destroy();
      });

      final senderCode = encodeLotusPaymentCodeAddress(
        constants.activeNetwork == V2Network.testnet
            ? LotusPaymentCodeNetwork.testnet
            : LotusPaymentCodeNetwork.regtest,
        sender.code,
      );
      final txidHex = HEX.encode(List<int>.filled(32, 0xab));
      final envelope = PayreqEnvelope.paymentReceipt(
        id: generatePayreqId(),
        amountSats: 25500000,
        txid: txidHex,
        note: 'Split dinner bill',
        tag: 'Expense',
        replyDestination: senderCode,
        sender: PayreqSender(name: 'Alice', paymentCode: senderCode),
        createdAt: DateTime.utc(2026, 12, 9, 12, 0, 0),
      );

      final cborBytes = envelope.toCbor();
      final jsonBytes = utf8.encode(jsonEncode(envelope.toJson()));
      final cborEciesBlob = encryptPayreqEnvelopeBytes(
        envelope: envelope,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      // Equivalent JSON ECIES blob would have the same 62-byte header/tag + jsonBytes.length.
      final equivalentJsonEciesLen = 62 + jsonBytes.length;

      expect(cborBytes.length, lessThan(jsonBytes.length - 80));
      expect(cborEciesBlob.length, lessThan(equivalentJsonEciesLen - 80));
    });

    test('rejects wrong recipient key on binary ECIES blob', () {
      final recipient = _keys(55);
      final attacker = _keys(56);
      addTearDown(() {
        recipient.destroy();
        attacker.destroy();
      });

      final envelope = PayreqEnvelope.paymentReceipt(
        id: generatePayreqId(),
        amountSats: 1000000,
        txid: HEX.encode(List<int>.filled(32, 0x11)),
        note: 'Private receipt',
      );
      final blob = encryptPayreqEnvelopeBytes(
        envelope: envelope,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );

      expect(
        () => decryptPayreqEnvelopeBytes(
          blob: blob,
          recipientSecretKey: attacker.scanSecret,
          recipientXOnlyPubkey: attacker.code.scanPublicKey,
        ),
        throwsFormatException,
      );
    });
  });

  group('Inbox payment_receipt ingestion, TxNotesStore attachment, and SaveAfterSendSheet', () {
    testWidgets(
      'ingesting payment_receipt attaches note to TxNotesStore and Add to Contacts opens SaveAfterSendSheet',
      (tester) async {
        final sender = _keys(61);
        addTearDown(sender.destroy);
        final senderCode = encodeLotusPaymentCodeAddress(
          constants.activeNetwork == V2Network.testnet
            ? LotusPaymentCodeNetwork.testnet
            : LotusPaymentCodeNetwork.regtest,
          sender.code,
        );
        final txidHex = HEX.encode(List<int>.filled(32, 0xcd));

        final notesStorage = MemoryStorage({});
        final notesStore = TxNotesStore(storage: notesStorage);
        final contactsStorage = MemoryStorage({});
        final contactsModel = ContactsModel(storage: contactsStorage);
        await contactsModel.load();
        addTearDown(() {
          notesStore.dispose();
          contactsModel.dispose();
        });

        final controller = InboxController();
        addTearDown(controller.dispose);

        final receipt = PayreqEnvelope.paymentReceipt(
          id: generatePayreqId(),
          amountSats: 42000000,
          txid: txidHex,
          note: 'Rent share for December',
          tag: 'Income',
          replyDestination: senderCode,
          sender: PayreqSender(name: 'Bob', paymentCode: senderCode),
        );

        final ingested = await controller.ingestEncryptedEnvelope(
          receipt,
          remoteId: 'inbox-rcpt-1',
          notesStore: notesStore,
        );

        expect(ingested, isNotNull);
        expect(ingested!.kind, InboxItemKind.paymentReceipt);
        expect(controller.pendingPaymentRequests, isEmpty);
        expect(controller.needsActionItems, hasLength(1));

        // Sender's note & tag were automatically attached to TxNotesStore under txid!
        final savedAnnotation = notesStore.annotationFor(txidHex);
        expect(savedAnnotation, isNotNull);
        expect(savedAnnotation!.note, 'Rent share for December');
        expect(savedAnnotation.tag, 'Income');

        await tester.pumpWidget(
          MaterialApp(
            theme: AppTheme.lotusTheme,
            home: Builder(
              builder: (context) => Scaffold(
                body: Center(
                  child: ElevatedButton(
                    onPressed: () => showInboxSheet(
                      context,
                      controller: controller,
                      contactsModel: contactsModel,
                      deviceContacts: _NoDeviceContacts(),
                    ),
                    child: const Text('Open Inbox'),
                  ),
                ),
              ),
            ),
          ),
        );

        await tester.tap(find.text('Open Inbox'));
        await tester.pumpAndSettle();

        expect(find.text('Payment from Bob'), findsOneWidget);
        expect(find.text('Rent share for December'), findsOneWidget);
        expect(find.text('Income'), findsOneWidget);
        expect(find.text('Add to Contacts'), findsOneWidget);

        // Tapping Add to Contacts opens SaveAfterSendSheet for the sender's Payment Code!
        await tester.tap(find.byKey(const ValueKey('inbox-save-contact-inbox-rcpt-1')));
        await tester.pumpAndSettle();

        expect(find.text('Save to Contacts?'), findsOneWidget);
      },
    );

    testWidgets(
      'SendPage shows share receipt toggle for Payment Codes and defaults ON when a note is entered',
      (tester) async {
        final recipient = _keys(71);
        addTearDown(recipient.destroy);
        final recipientCode = encodeLotusPaymentCodeAddress(
          constants.activeNetwork == V2Network.testnet
            ? LotusPaymentCodeNetwork.testnet
            : LotusPaymentCodeNetwork.regtest,
          recipient.code,
        );

        final walletModel = WalletModel(null);
        final sendModel = SendModel()
          ..setPayment(recipientCode, BigInt.from(10000000));
        addTearDown(() {
          walletModel.dispose();
          sendModel.dispose();
        });

        await tester.pumpWidget(
          MultiProvider(
            providers: [
              ChangeNotifierProvider<WalletModel>.value(value: walletModel),
              ChangeNotifierProvider<SendModel>.value(value: sendModel),
            ],
            child: MaterialApp(
              theme: AppTheme.lotusTheme,
              home: const SendPage(),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Expand Private Note & Tag section.
        await tester.tap(find.byKey(const ValueKey('send-annotation-tile')));
        await tester.pumpAndSettle();

        final toggleFinder = find.byKey(
          const ValueKey('send-share-receipt-toggle'),
        );
        expect(toggleFinder, findsOneWidget);
        expect(
          tester.widget<SwitchListTile>(toggleFinder).value,
          isFalse,
        );

        // Entering a note automatically defaults the share toggle ON.
        await tester.enterText(
          find.byKey(const ValueKey('send-note-field')),
          'Coffee on me',
        );
        await tester.pumpAndSettle();
        expect(
          tester.widget<SwitchListTile>(toggleFinder).value,
          isTrue,
        );

        // User can still toggle it OFF anytime.
        await tester.tap(toggleFinder);
        await tester.pumpAndSettle();
        expect(
          tester.widget<SwitchListTile>(toggleFinder).value,
          isFalse,
        );
      },
    );
  });
}
