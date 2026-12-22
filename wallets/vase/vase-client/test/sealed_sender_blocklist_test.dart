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
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/theme.dart';
import 'package:vase/features/notifications/inbox_controller.dart';
import 'package:vase/features/notifications/inbox_sheet.dart';
import 'package:vase/features/payreq/cbor.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';

import 'secure_storage_test.dart' show MemoryStorage;

LotusPaymentCodeKeys _keys(int seedByte) =>
    deriveLotusPaymentCodeKeys(Uint8List.fromList(List.filled(64, seedByte)));

void main() {
  // The sender payment codes in these fixtures are regtest codes.
  constants.activeNetwork = V2Network.regtest;
  group('Two-way sealed-sender BIP-340 inner authentication', () {
    test('verifies valid inner BIP-340 signature on payment_request and payment_receipt', () {
      final recipient = _keys(81);
      final sender = _keys(82);
      addTearDown(() {
        recipient.destroy();
        sender.destroy();
      });

      final senderCode = encodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.regtest,
        sender.code,
      );
      final req = PayreqEnvelope.paymentRequest(
        id: generatePayreqId(),
        amountSats: 15000000,
        replyDestination: senderCode,
        memo: 'Verified request',
        sender: PayreqSender(name: 'Alice', paymentCode: senderCode),
      );
      final reqBlob = encryptPayreqEnvelopeBytes(
        envelope: req,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
        senderSecretKey: sender.scanSecret,
      );
      final decryptedReq = decryptPayreqEnvelopeBytes(
        blob: reqBlob,
        recipientSecretKey: recipient.scanSecret,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      expect(decryptedReq.senderVerified, isTrue);
      expect(decryptedReq.senderSignature, isNotNull);
      expect(decryptedReq.senderSignature!.length, 64);

      final receipt = PayreqEnvelope.paymentReceipt(
        id: generatePayreqId(),
        amountSats: 25000000,
        txid: HEX.encode(List<int>.filled(32, 0x42)),
        note: 'Verified receipt',
        replyDestination: senderCode,
        sender: PayreqSender(name: 'Alice', paymentCode: senderCode),
      );
      final receiptBlob = encryptPayreqEnvelopeBytes(
        envelope: receipt,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
        senderSecretKey: sender.scanSecret,
      );
      final decryptedReceipt = decryptPayreqEnvelopeBytes(
        blob: receiptBlob,
        recipientSecretKey: recipient.scanSecret,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      expect(decryptedReceipt.senderVerified, isTrue);
    });

    test('marks spoofed, tampered, or unsigned envelopes as senderVerified == false', () {
      final recipient = _keys(83);
      final alice = _keys(84);
      final mallory = _keys(85);
      addTearDown(() {
        recipient.destroy();
        alice.destroy();
        mallory.destroy();
      });

      final aliceCode = encodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.regtest,
        alice.code,
      );

      // 1. Spoofed sender: claims Alice's Payment Code, signed by Mallory's key.
      final spoofed = PayreqEnvelope.paymentRequest(
        id: generatePayreqId(),
        amountSats: 99000000,
        replyDestination: aliceCode,
        memo: 'Definitely Alice',
        sender: PayreqSender(name: 'Alice', paymentCode: aliceCode),
      );
      final spoofedBlob = encryptPayreqEnvelopeBytes(
        envelope: spoofed,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
        senderSecretKey: mallory.scanSecret,
      );
      final decryptedSpoofed = decryptPayreqEnvelopeBytes(
        blob: spoofedBlob,
        recipientSecretKey: recipient.scanSecret,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      expect(decryptedSpoofed.senderVerified, isFalse);

      // 2. Tampered inner BIP-340 signature byte.
      final signedCbor = spoofed.toCbor(senderSecretKey: alice.scanSecret);
      final outerMap = Map<int, Object?>.from(
        cborDecode(signedCbor) as Map<int, Object?>,
      );
      final sig = Uint8List.fromList(outerMap[4] as Uint8List);
      sig[0] ^= 0xff;
      outerMap[4] = sig;
      final tamperedDecoded = PayreqEnvelope.fromCbor(cborEncode(outerMap));
      expect(tamperedDecoded.senderVerified, isFalse);

      // 3. Unsigned envelope.
      final unsignedBlob = encryptPayreqEnvelopeBytes(
        envelope: spoofed,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      final decryptedUnsigned = decryptPayreqEnvelopeBytes(
        blob: unsignedBlob,
        recipientSecretKey: recipient.scanSecret,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      );
      expect(decryptedUnsigned.senderVerified, isFalse);
    });
  });

  group('Persisted local sender blocklist & InboxSheet 1-tap Block', () {
    test('persists blocked sender, silently drops new messages, and auto-deletes remotely', () async {
      final spammer = _keys(91);
      addTearDown(spammer.destroy);
      final spammerCode = encodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.regtest,
        spammer.code,
      );

      final storage = MemoryStorage({});
      final notesStorage = MemoryStorage({});
      final notesStore = TxNotesStore(storage: notesStorage);
      final deletedRemoteIds = <String>[];

      final controller1 = InboxController(
        storage: storage,
        onRemoteDeletePaymentRequest: (item) async =>
            deletedRemoteIds.add(item.id),
      );
      addTearDown(() {
        controller1.dispose();
        notesStore.dispose();
      });

      await controller1.blockSender(spammerCode);
      expect(controller1.isSenderBlocked(spammerCode), isTrue);

      // Simulate app restart with a fresh controller reading persisted blocklist.
      final controller2 = InboxController(
        storage: storage,
        onRemoteDeletePaymentRequest: (item) async =>
            deletedRemoteIds.add(item.id),
      );
      addTearDown(controller2.dispose);
      await controller2.loadBlockedSenders();
      expect(controller2.isSenderBlocked(spammerCode), isTrue);

      final spamReq = PayreqEnvelope.paymentRequest(
        id: generatePayreqId(),
        amountSats: 1000000,
        replyDestination: spammerCode,
        memo: 'Free crypto spam',
        sender: PayreqSender(name: 'Spammer', paymentCode: spammerCode),
      );
      final reqResult = await controller2.ingestEncryptedEnvelope(
        spamReq,
        remoteId: 'remote-spam-1',
        notesStore: notesStore,
      );
      expect(reqResult, isNull);
      expect(controller2.items, isEmpty);
      expect(controller2.hasUnread, isFalse);
      expect(deletedRemoteIds, ['remote-spam-1']);

      final txidHex = HEX.encode(List<int>.filled(32, 0xee));
      final spamReceipt = PayreqEnvelope.paymentReceipt(
        id: generatePayreqId(),
        amountSats: 1000,
        txid: txidHex,
        note: 'Spam dust note',
        replyDestination: spammerCode,
        sender: PayreqSender(name: 'Spammer', paymentCode: spammerCode),
      );
      final receiptResult = await controller2.ingestEncryptedEnvelope(
        spamReceipt,
        remoteId: 'remote-spam-2',
        notesStore: notesStore,
      );
      expect(receiptResult, isNull);
      expect(controller2.items, isEmpty);
      expect(notesStore.annotationFor(txidHex), isNull);
      expect(deletedRemoteIds, ['remote-spam-1', 'remote-spam-2']);
    });

    testWidgets(
      'InboxSheet displays Verified sender badge and 1-tap Block removes item and persists block',
      (tester) async {
        final sender = _keys(92);
        addTearDown(sender.destroy);
        final senderCode = encodeLotusPaymentCodeAddress(
          LotusPaymentCodeNetwork.regtest,
          sender.code,
        );
        final storage = MemoryStorage({});
        final remoteDeleted = <String>[];
        final controller = InboxController(
          storage: storage,
          onRemoteDeletePaymentRequest: (item) async =>
              remoteDeleted.add(item.id),
          initialItems: [
            InboxItem(
              id: 'req-verified-1',
              kind: InboxItemKind.paymentRequest,
              title: 'Payment request from Alice',
              body: 'Dinner',
              createdAt: DateTime.utc(2026, 12, 9, 12, 0, 0),
              senderName: 'Alice',
              amountSats: BigInt.from(12000000),
              destination: senderCode,
              senderPaymentCode: senderCode,
              senderVerified: true,
            ),
          ],
        );
        addTearDown(controller.dispose);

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

        expect(find.text('Verified sender'), findsOneWidget);
        expect(find.byKey(const ValueKey('inbox-block-req-verified-1')), findsOneWidget);
        expect(find.byKey(const ValueKey('inbox-dismiss-req-verified-1')), findsOneWidget);

        await tester.tap(find.byKey(const ValueKey('inbox-block-req-verified-1')));
        await tester.pumpAndSettle();

        expect(controller.isSenderBlocked(senderCode), isTrue);
        expect(controller.items, isEmpty);
        expect(remoteDeleted, ['req-verified-1']);
      },
    );
  });
}
