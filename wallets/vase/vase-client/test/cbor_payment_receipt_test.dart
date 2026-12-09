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
import 'package:provider/provider.dart';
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
  group('RFC 8949 CBOR codec', () {
    test('round-trips ints, bytes, text, arrays, integer-key maps, bools, null', () {
      final rawBytes = Uint8List.fromList([0xde, 0xad, 0xbe, 0xef]);
      final sample = <Object?, Object?>{
        1: 0,
        2: 23,
        3: 24,
        4: 65535,
        5: 1765260000,
        6: -1,
        7: -100000,
        8: rawBytes,
        9: 'Lotus XPI 🪷',
        10: [true, false, null, 'ok', 42],
        11: <Object?, Object?>{1: 999999999999},
      };
      final encoded = cborEncode(sample);
      final decoded = cborDecode(encoded) as Map<Object?, Object?>;
      expect(decoded[1], 0);
      expect(decoded[2], 23);
      expect(decoded[3], 24);
      expect(decoded[4], 65535);
      expect(decoded[5], 1765260000);
      expect(decoded[6], -1);
      expect(decoded[7], -100000);
      expect(decoded[8], rawBytes);
      expect(decoded[9], 'Lotus XPI 🪷');
      expect(decoded[10], [true, false, null, 'ok', 42]);
      expect((decoded[11] as Map)[1], 999999999999);
    });

    test('rejects empty, truncated, and trailing-garbage CBOR inputs', () {
      expect(() => cborDecode(Uint8List(0)), throwsFormatException);
      expect(() => cborDecode(Uint8List.fromList([0x44, 0x01, 0x02])), throwsFormatException);
      expect(() => cborDecode(Uint8List.fromList([0x01, 0x02])), throwsFormatException);
    });
  });

  group('Compact CBOR ECIES envelopes & payment_receipt', () {
    test('round-trips payment_request, payment_receipt, and unknown kind 99 with unknown keys', () {
      final recipient = _keys(51);
      final sender = _keys(52);
      addTearDown(() {
        recipient.destroy();
        sender.destroy();
      });

      final senderCode = encodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.regtest,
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
      expect(reqDecoded.resolvedKindCode, payreqKindCodePaymentRequest);
      expect(reqDecoded.isPaymentRequest, isTrue);
      expect(reqDecoded.id, idHex);
      expect(reqDecoded.sender.name, 'Alice');
      expect(reqDecoded.sender.paymentCode, senderCode);
      expect(reqDecoded.paymentRequestBody!.amountSats, 12500000);
      expect(reqDecoded.paymentRequestBody!.memo, 'Dinner split');
      expect(reqDecoded.paymentRequestBody!.tag, 'Expense');

      // 2. payment_receipt (txid encoded as raw 32 bytes in CBOR!)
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
      final rawCborMap = cborDecode(receiptCbor) as Map<Object?, Object?>;
      expect(rawCborMap[2], payreqKindCodePaymentReceipt);
      expect((rawCborMap[3] as Uint8List).length, 16);
      expect(((rawCborMap[8] as Map)[5] as Uint8List).length, 32);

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
      expect(receiptBody.amountSats, 42000000);
      expect(receiptBody.txid, txidHex);
      expect(receiptBody.note, 'Thanks for hosting!');
      expect(receiptBody.tag, 'Gift');
      expect(receiptDecoded.sender.paymentCode, senderCode);

      // 3. Unknown future kind (99) + unknown integer keys decode cleanly!
      final futureCbor = cborEncode(<Object?, Object?>{
        1: 1,
        2: 99,
        3: Uint8List.fromList(HEX.decode(idHex)),
        4: 1765260000,
        5: 1765864800,
        6: 'FutureApp',
        8: <Object?, Object?>{
          1: 5000000,
          77: 'unknown-body-field',
        },
        999: 'unknown-outer-field',
      });
      final futureDecoded = PayreqEnvelope.fromCbor(futureCbor);
      expect(futureDecoded.v, 1);
      expect(futureDecoded.resolvedKindCode, 99);
      expect(futureDecoded.kind, 'kind_99');
      expect(futureDecoded.isPaymentRequest, isFalse);
      expect(futureDecoded.isPaymentReceipt, isFalse);
      expect(futureDecoded.paymentRequestBody, isNull);
      expect(futureDecoded.paymentReceiptBody, isNull);
      expect(futureDecoded.sender.name, 'FutureApp');
    });

    test('binary CBOR ECIES payload is significantly smaller than equivalent JSON', () {
      final recipient = _keys(53);
      final sender = _keys(54);
      addTearDown(() {
        recipient.destroy();
        sender.destroy();
      });

      final senderCode = encodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.regtest,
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
          LotusPaymentCodeNetwork.regtest,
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
          LotusPaymentCodeNetwork.regtest,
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
