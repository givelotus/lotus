import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/home/home_page.dart';
import 'package:vase/features/notifications/inbox_controller.dart';
import 'package:vase/features/notifications/inbox_sheet.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/features/wallet/wallet_view.dart';
import 'package:vase/utils/currency.dart';
import 'package:vase/wallet/wallet.dart';

class _StubWalletModel extends WalletModel {
  _StubWalletModel()
    : super(ChronikV2Client('http://unused.invalid'), initialize: false) {
    balance = WalletBalance(balance: lotusToSats('100'));
  }
}

void main() {
  group('InboxController', () {
    test('tracks unread count, dismisses spam requests with remote delete, and clears updates', () async {
      final remotelyDeleted = <String>[];
      final controller = InboxController(
        onRemoteDeletePaymentRequest: (item) async {
          remotelyDeleted.add(item.id);
        },
      );
      addTearDown(controller.dispose);

      expect(controller.hasUnread, isFalse);
      expect(controller.showPendingBanner, isFalse);

      controller.addItem(
        InboxItem(
          id: 'req-spam',
          kind: InboxItemKind.paymentRequest,
          title: 'Unknown sender',
          body: 'Send 999 XPI now',
          createdAt: DateTime.utc(2026, 6, 15, 10, 0),
          amountSats: lotusToSats('999'),
          destination: 'xpi1spam',
        ),
      );
      controller.addItem(
        InboxItem(
          id: 'alert-1',
          kind: InboxItemKind.securityAlert,
          title: 'Security alert',
          body: 'Unusual teleportation activity detected.',
          createdAt: DateTime.utc(2026, 6, 15, 10, 5),
        ),
      );
      controller.addItem(
        InboxItem(
          id: 'evt-1',
          kind: InboxItemKind.lotusEvent,
          title: 'Lotus Town Hall',
          body: 'Thursday at 18:00 UTC.',
          createdAt: DateTime.utc(2026, 6, 15, 10, 10),
        ),
      );
      controller.addItem(
        InboxItem(
          id: 'fortune-1',
          kind: InboxItemKind.lotusFortune,
          title: 'Weekly Lotus Fortune',
          body: 'Patience compounds faster than leverage.',
          createdAt: DateTime.utc(2026, 6, 15, 10, 15),
        ),
      );

      expect(controller.hasUnread, isTrue);
      expect(controller.unreadCount, 4);
      expect(controller.needsActionItems.length, 2);
      expect(controller.updateItems.length, 2);
      expect(controller.showPendingBanner, isTrue);

      // Dismiss spam request -> immediate removal + remote delete callback
      await controller.dismissItem('req-spam');
      expect(remotelyDeleted, ['req-spam']);
      expect(controller.pendingPaymentRequests, isEmpty);
      expect(controller.showPendingBanner, isFalse);

      // Clear updates -> removes events & fortunes, preserves security alert
      controller.clearUpdates();
      expect(controller.updateItems, isEmpty);
      expect(controller.needsActionItems.map((e) => e.id), ['alert-1']);

      controller.markAllRead();
      expect(controller.hasUnread, isFalse);
      expect(controller.unreadCount, 0);
    });

    test('local dismissal succeeds even if remote delete throws', () async {
      final controller = InboxController(
        initialItems: [
          InboxItem(
            id: 'req-offline',
            kind: InboxItemKind.paymentRequest,
            title: 'Spammer',
            body: 'Garbage request',
            createdAt: DateTime.utc(2026, 6, 15, 11, 0),
          ),
        ],
        onRemoteDeletePaymentRequest: (_) async {
          throw StateError('offline');
        },
      );
      addTearDown(controller.dispose);

      await controller.dismissItem('req-offline');
      expect(controller.items, isEmpty);
    });
  });

  group('HomePage notification bell & Inbox sheet', () {
    testWidgets(
      'hides unread dot when empty, shows dot when unread, and supports Pay/Dismiss/Clear updates',
      (tester) async {
        final wallet = _StubWalletModel();
        final send = SendModel();
        final deletedIds = <String>[];
        InboxItem? paidItem;
        final inbox = InboxController(
          onRemoteDeletePaymentRequest: (item) async => deletedIds.add(item.id),
        );
        addTearDown(wallet.dispose);
        addTearDown(send.dispose);
        addTearDown(inbox.dispose);

        await tester.pumpWidget(
          MultiProvider(
            providers: [
              ChangeNotifierProvider<WalletModel>.value(value: wallet),
              ChangeNotifierProvider<SendModel>.value(value: send),
            ],
            child: MaterialApp(
              home: HomePage(
                scannerBuilder: (_) => const SizedBox.shrink(),
                inboxController: inbox,
                onPayRequest: (item) => paidItem = item,
              ),
            ),
          ),
        );

        // Bell is visible, unread dot is hidden when empty
        expect(find.byKey(const ValueKey('home-notification-bell')), findsOneWidget);
        expect(find.byKey(const ValueKey('home-notification-unread-dot')), findsNothing);

        // Add spam request, valid request, and Lotus fortune
        inbox.addItem(
          InboxItem(
            id: 'spam-1',
            kind: InboxItemKind.paymentRequest,
            title: 'Spam Bot',
            body: 'Free giveaway',
            amountSats: lotusToSats('500'),
            destination: 'xpi1spam',
            createdAt: DateTime.utc(2026, 6, 15, 12, 0),
          ),
        );
        inbox.addItem(
          InboxItem(
            id: 'alice-1',
            kind: InboxItemKind.paymentRequest,
            title: 'Alice requested XPI',
            body: 'Dinner split',
            amountSats: lotusToSats('25'),
            destination: 'xpi1alice',
            createdAt: DateTime.utc(2026, 6, 15, 12, 1),
          ),
        );
        inbox.addItem(
          InboxItem(
            id: 'fortune-1',
            kind: InboxItemKind.lotusFortune,
            title: 'Weekly Lotus Fortune',
            body: 'Still waters run deep.',
            createdAt: DateTime.utc(2026, 6, 15, 12, 2),
          ),
        );
        await tester.pump();

        // Unread magenta dot now appears
        expect(find.byKey(const ValueKey('home-notification-unread-dot')), findsOneWidget);

        // Tap bell -> opens Inbox sheet and clears unread dot
        await tester.tap(find.byKey(const ValueKey('home-notification-bell')));
        await tester.pumpAndSettle();

        expect(find.text('Inbox'), findsOneWidget);
        expect(find.text('NEEDS ACTION'), findsOneWidget);
        expect(find.text('UPDATES'), findsOneWidget);
        expect(find.text('Spam Bot'), findsOneWidget);
        expect(find.text('Alice requested XPI'), findsOneWidget);
        expect(find.text('Weekly Lotus Fortune'), findsOneWidget);

        // Dismiss spam payment request immediately
        await tester.tap(find.byKey(const ValueKey('inbox-dismiss-spam-1')));
        await tester.pumpAndSettle();
        expect(find.text('Spam Bot'), findsNothing);
        expect(deletedIds, ['spam-1']);

        // Clear updates removes fortune while keeping Alice's request
        await tester.tap(find.byKey(const ValueKey('inbox-clear-updates')));
        await tester.pumpAndSettle();
        expect(find.text('Weekly Lotus Fortune'), findsNothing);
        expect(find.text('Alice requested XPI'), findsOneWidget);

        // Tap Pay on Alice's request
        await tester.tap(find.byKey(const ValueKey('inbox-pay-alice-1')));
        await tester.pumpAndSettle();
        expect(paidItem?.id, 'alice-1');

        // Back on HomePage: unread dot is gone after viewing inbox
        expect(find.byKey(const ValueKey('home-notification-unread-dot')), findsNothing);
      },
    );
  });

  group('History pinned pending-requests banner', () {
    testWidgets(
      'displays compact dismissible banner at top of WalletLedgerList when pending requests exist',
      (tester) async {
        final inbox = InboxController(
          initialItems: [
            InboxItem(
              id: 'req-1',
              kind: InboxItemKind.paymentRequest,
              title: 'Bob requested XPI',
              body: 'Coffee',
              amountSats: lotusToSats('5'),
              destination: 'xpi1bob',
              createdAt: DateTime.utc(2026, 6, 15, 13, 0),
            ),
          ],
        );
        addTearDown(inbox.dispose);

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: WalletLedgerList(
                entries: [
                  WalletLedgerEntry(
                    txid: 'tx-1',
                    amountAtoms: lotusToSats('10'),
                    counterpartyLabel: 'Alice',
                  ),
                ],
                inboxController: inbox,
              ),
            ),
          ),
        );

        expect(
          find.byKey(const ValueKey('history-pending-requests-banner')),
          findsOneWidget,
        );
        expect(find.text('1 pending payment request'), findsOneWidget);

        // Dismiss banner cleanly
        await tester.tap(
          find.byKey(const ValueKey('history-pending-banner-dismiss')),
        );
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('history-pending-requests-banner')),
          findsNothing,
        );
      },
    );
  });

  group('Gift claimed notifications', () {
    test(
      'ingests gift_claimed envelope into Needs Action with claimer name, contact code, and remote delete on dismiss',
      () async {
        final remotelyDeleted = <String>[];
        final controller = InboxController(
          onRemoteDeletePaymentRequest: (item) async {
            remotelyDeleted.add(item.id);
          },
        );
        addTearDown(controller.dispose);

        final envelope = PayreqEnvelope.giftClaimed(
          id: 'gift-claim-1',
          claimTxid: 'a' * 64,
          recipientPaymentCode: 'txpi1zclaimerpaymentcode',
          recipientName: 'Alice',
          createdAt: DateTime.utc(2026, 6, 15, 14, 0),
        );

        final item = await controller.ingestEncryptedEnvelope(envelope);
        expect(item, isNotNull);
        expect(item!.kind, InboxItemKind.giftClaimed);
        expect(item.isNeedsAction, isTrue);
        expect(item.title, 'Alice claimed your link');
        expect(item.senderName, 'Alice');
        expect(item.senderPaymentCode, 'txpi1zclaimerpaymentcode');
        expect(item.txid, 'a' * 64);
        expect(controller.unreadCount, 1);

        await controller.dismissItem(item.id);
        expect(remotelyDeleted, ['gift-claim-1']);
        expect(controller.items, isEmpty);
      },
    );

    testWidgets(
      'renders giftClaimed card in InboxSheet with Add to Contacts action',
      (tester) async {
        final controller = InboxController(
          initialItems: [
            InboxItem(
              id: 'gift-claim-2',
              kind: InboxItemKind.giftClaimed,
              title: 'Alice claimed your link',
              body:
                  'Alice claimed your payment link. Add them to Contacts for private repeat payments.',
              createdAt: DateTime.utc(2026, 6, 15, 14, 5),
              senderName: 'Alice',
              senderPaymentCode: 'txpi1zclaimerpaymentcode',
              destination: 'txpi1zclaimerpaymentcode',
              senderVerified: true,
            ),
          ],
        );
        addTearDown(controller.dispose);

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: Builder(
                builder: (context) => ElevatedButton(
                  onPressed: () => showInboxSheet(
                    context,
                    controller: controller,
                  ),
                  child: const Text('Open Inbox'),
                ),
              ),
            ),
          ),
        );

        await tester.tap(find.text('Open Inbox'));
        await tester.pumpAndSettle();

        expect(find.text('Alice claimed your link'), findsOneWidget);
        expect(find.text('Add to Contacts'), findsOneWidget);
        expect(find.byIcon(Icons.card_giftcard_rounded), findsOneWidget);
      },
    );
  });
}
