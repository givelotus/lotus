import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeNetwork,
        deriveLotusPaymentCodeKeys,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/contacts_page.dart';
import 'package:vase/features/contacts/device_contacts.dart';
import 'package:vase/features/request/request_page.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/utils/payment.dart' show formatMiddleEllipsis;

import 'secure_storage_test.dart' show MemoryStorage;
import 'support/v2_fixture.dart';

class _NoDeviceContacts extends DeviceContacts {
  @override
  bool get supported => false;
}

String _fixturePaymentCode(V2Network network) {
  final descriptor = network == V2Network.testnet
      ? LotusPaymentCodeNetwork.testnet
      : LotusPaymentCodeNetwork.regtest;
  final keys = deriveLotusPaymentCodeKeys(Uint8List.fromList(List.filled(64, 9)));
  return encodeLotusPaymentCodeAddress(descriptor, keys.code);
}

void main() {
  group('UnifiedBackendEndpoints', () {
    test('routes backups, pairing, and push through unified Lotus backend', () {
      expect(
        unifiedBackendEndpoints.backupProfilesUri().toString(),
        'https://wallet.lotus.net/api/v1/backup-profiles',
      );
      expect(
        unifiedBackendEndpoints.backupsUri('lotus-public-testnet-2', 'w1').toString(),
        'https://wallet.lotus.net/api/v1/backups/lotus-public-testnet-2/w1',
      );
      expect(
        unifiedBackendEndpoints.pairingSessionUri('0123456789abcdef0123456789abcdef').toString(),
        'https://wallet.lotus.net/api/v1/pair/0123456789abcdef0123456789abcdef',
      );
      expect(
        unifiedBackendEndpoints.pushVapidPublicKeyUri().toString(),
        'https://lotus.net/api/v1/push/vapid-public-key',
      );
      expect(
        unifiedBackendEndpoints.pushSubscriptionsUri('dev-1').toString(),
        'https://lotus.net/api/v1/push/subscriptions/dev-1',
      );
    });
  });

  group('Payment Codes (BIP-47 / ACN) & WalletModel topic hash', () {
    test('exposes reusable paymentCodeAddress, ACN marker, and 64-hex push topic hash', () async {
      final storage = MemoryStorage({});
      final model = WalletModel(
        null,
        network: V2Network.testnet,
        storage: storage,
        initialize: false,
      );
      addTearDown(model.dispose);

      await model.setSeed(
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
      );
      final code = model.paymentCodeAddress;
      final marker = model.acnNotificationMarkerHex;
      final topic = model.acnPushTopicHashHex;

      expect(code, isNotNull);
      expect(code!.startsWith('txpi1'), isTrue);
      expect(marker, isNotNull);
      expect(RegExp(r'^[0-9a-f]{64}$').hasMatch(marker!), isTrue);
      expect(topic, isNotNull);
      expect(RegExp(r'^[0-9a-f]{64}$').hasMatch(topic!), isTrue);
      expect(topic, isNot(equals(marker)));
    });

    test('SendModel recognizes reusable Payment Codes vs standard addresses', () {
      final send = SendModel();
      addTearDown(send.dispose);

      final payCode = _fixturePaymentCode(V2Network.testnet);
      send.setAddress(payCode);
      expect(send.isPaymentCode(network: V2Network.testnet), isTrue);

      send.setAddress(fixtureKey(1).address(V2Network.testnet).encode());
      expect(send.isPaymentCode(network: V2Network.testnet), isFalse);
    });

    test('a payment code is recognized only on its own network', () {
      final send = SendModel();
      addTearDown(send.dispose);
      for (final network in [V2Network.testnet, V2Network.regtest]) {
        final payCode = _fixturePaymentCode(network);
        send.setAddress(payCode);
        for (final other in V2Network.values) {
          expect(
            send.isPaymentCode(network: other),
            other == network,
            reason: '${network.name} code on ${other.name}',
          );
          expect(
            isPaymentCodeContact(payCode, network: other),
            other == network,
            reason: '${network.name} contact on ${other.name}',
          );
        }
      }
    });
  });

  group('Contacts Payment Code support & Contact Detail sheet', () {
    test('ContactsModel accepts and flags reusable Payment Codes', () async {
      final storage = MemoryStorage({});
      final model = ContactsModel(storage: storage, network: V2Network.testnet);
      addTearDown(model.dispose);
      await model.load();

      final payCode = _fixturePaymentCode(V2Network.testnet);
      await model.save(name: 'Alice ACN', address: payCode);

      expect(model.contacts.length, 1);
      expect(model.contacts.single.address, payCode);
      expect(
        model.contacts.single.isPaymentCode(network: V2Network.testnet),
        isTrue,
      );
    });

    testWidgets('ContactsPage displays Payment code badge and Details sheet', (
      tester,
    ) async {
      final storage = MemoryStorage({});
      final contacts = ContactsModel(
        storage: storage,
        network: V2Network.testnet,
      );
      addTearDown(contacts.dispose);
      await contacts.load();

      final payCode = _fixturePaymentCode(V2Network.testnet);
      await contacts.save(name: 'Alice ACN', address: payCode);

      await tester.pumpWidget(
        ChangeNotifierProvider(
          create: (_) => SendModel(),
          child: MaterialApp(
            theme: AppTheme.lotusTheme,
            home: ContactsPage(
              model: contacts,
              deviceContacts: _NoDeviceContacts(),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Alice ACN'), findsOneWidget);
      expect(find.text('Payment code'), findsOneWidget);

      await tester.tap(find.byTooltip('Contact actions'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Details'));
      await tester.pumpAndSettle();

      expect(find.text('Send XPI'), findsOneWidget);
      expect(find.text('Copy'), findsOneWidget);
    });

    testWidgets(
      'RequestPage defaults to Payment code with animated segmented pill and zero ACN jargon',
      (tester) async {
        final storage = MemoryStorage({});
        final walletModel = WalletModel(
          null,
          network: V2Network.testnet,
          storage: storage,
          initialize: false,
        );
        addTearDown(walletModel.dispose);
        await tester.runAsync(() async {
          await walletModel.setSeed(
            'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
          );
        });

        await tester.pumpWidget(
          ChangeNotifierProvider<WalletModel>.value(
            value: walletModel,
            child: MaterialApp(
              theme: AppTheme.lotusTheme,
              home: const RequestPage(),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.byKey(const ValueKey('receive-mode-pill')), findsOneWidget);
        expect(
          find.text(
            'Reusable private payment code — fresh address for every payment.',
          ),
          findsOneWidget,
        );
        expect(
          find.byKey(const ValueKey('receive-set-amount-pill')),
          findsOneWidget,
        );
        expect(
          find.text('This code does not include a requested amount.'),
          findsNothing,
        );
        expect(find.textContaining('ACN'), findsNothing);

        // Tap Address segment in the segmented pill
        await tester.tap(find.text('Address'));
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('receive-set-amount-pill')),
          findsOneWidget,
        );
      },
    );

    test('formatMiddleEllipsis shortens long payment codes and preserves short values', () {
      const shortValue = 'txpi1shortaddr';
      expect(formatMiddleEllipsis(shortValue), shortValue);

      final payCode = _fixturePaymentCode(V2Network.testnet);
      final formatted = formatMiddleEllipsis(payCode);
      expect(formatted, contains('…'));
      expect(formatted.startsWith(payCode.substring(0, 14)), isTrue);
      expect(formatted.endsWith(payCode.substring(payCode.length - 10)), isTrue);
      expect(formatted.length, 25);
    });

    testWidgets(
      'RequestPage renders single-line middle-ellipsized payment code and copies full untruncated code',
      (tester) async {
        tester.view.physicalSize = const Size(430, 932);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        String? copiedText;
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, (call) async {
              if (call.method == 'Clipboard.setData') {
                copiedText = (call.arguments as Map)['text'] as String?;
              }
              return null;
            });
        addTearDown(
          () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
              .setMockMethodCallHandler(SystemChannels.platform, null),
        );

        final storage = MemoryStorage({});
        final walletModel = WalletModel(
          null,
          network: V2Network.testnet,
          storage: storage,
          initialize: false,
        );
        addTearDown(walletModel.dispose);
        await tester.runAsync(() async {
          await walletModel.setSeed(
            'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
          );
        });
        final fullPaymentCode = walletModel.paymentCodeAddress!;

        await tester.pumpWidget(
          ChangeNotifierProvider<WalletModel>.value(
            value: walletModel,
            child: MaterialApp(
              theme: AppTheme.lotusTheme,
              home: const RequestPage(),
            ),
          ),
        );
        await tester.pumpAndSettle();

        final textFinder = find.byKey(const ValueKey('receive-destination-text'));
        expect(textFinder, findsOneWidget);
        final textWidget = tester.widget<Text>(textFinder);
        expect(textWidget.maxLines, 1);
        expect(textWidget.softWrap, isFalse);
        expect(textWidget.data, formatMiddleEllipsis(fullPaymentCode));

        // Tapping Copy copies the full untruncated payment code.
        final copyButton = find.byKey(const ValueKey('receive-copy-button'));
        await tester.ensureVisible(copyButton);
        await tester.pumpAndSettle();
        await tester.tap(copyButton);
        await tester.pump(const Duration(seconds: 4));
        await tester.pumpAndSettle();
        expect(copiedText, fullPaymentCode);

        // Tapping the card text itself also copies the full untruncated payment code.
        copiedText = null;
        final cardFinder = find.byKey(const ValueKey('receive-destination-card'));
        await tester.ensureVisible(cardFinder);
        await tester.pumpAndSettle();
        await tester.tap(cardFinder);
        await tester.pumpAndSettle();
        expect(copiedText, fullPaymentCode);
      },
    );
  });
}
