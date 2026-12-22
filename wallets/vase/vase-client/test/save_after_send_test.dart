import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_contacts/flutter_contacts.dart' show PermissionStatus;
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeNetwork,
        deriveLotusPaymentCodeKeys,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart' show V2KeyPair, V2Network;
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/theme.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/device_contacts.dart';
import 'package:vase/features/contacts/save_after_send_sheet.dart';

import 'secure_storage_test.dart' show MemoryStorage;
import 'support/v2_fixture.dart';

class _RecordingDeviceContacts extends DeviceContacts {
  _RecordingDeviceContacts(this.links);

  final List<DeviceContactLink> links;
  final List<(String, String)> written = [];

  @override
  bool get supported => true;

  @override
  Future<DeviceContactsSnapshot> read({bool requestPermission = false}) async {
    return DeviceContactsSnapshot(
      PermissionStatus.granted,
      links,
      canWrite: true,
    );
  }

  @override
  Future<bool> writeLotusWebsite(
    String contactId,
    String addressOrPaymentCode,
  ) async {
    written.add((contactId, addressOrPaymentCode));
    return true;
  }
}

String _samplePaymentCode() {
  final seed = Uint8List.fromList(List<int>.generate(32, (i) => i + 7));
  final keys = deriveLotusPaymentCodeKeys(seed);
  return encodeLotusPaymentCodeAddress(
    constants.activeNetwork == V2Network.testnet
        ? LotusPaymentCodeNetwork.testnet
        : LotusPaymentCodeNetwork.regtest,
    keys.code,
  );
}

void main() {
  // These fixtures are testnet records and payment codes.
  constants.activeNetwork = V2Network.testnet;
  group('SaveAfterSendSheet post-send contact prompt', () {
    test('shortens long destinations and detects already-saved contacts', () async {
      final storage = MemoryStorage({});
      final contacts = ContactsModel(storage: storage);
      await contacts.load();

      final paycode = _samplePaymentCode();
      expect(shortenLotusDestination(paycode), contains('…'));
      expect(isDestinationSavedInContacts(contacts, paycode), isFalse);

      await contacts.save(name: 'Alice', address: paycode);
      expect(isDestinationSavedInContacts(contacts, paycode), isTrue);
    });

    testWidgets('skips prompt when destination is already in Contacts', (
      tester,
    ) async {
      final storage = MemoryStorage({});
      final contacts = ContactsModel(storage: storage);
      await contacts.load();
      final address = fixtureAddress;
      await contacts.save(name: 'Existing Bob', address: address);

      SaveAfterSendOutcome? outcome;
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                outcome = await showSaveAfterSendSheet(
                  context,
                  destination: address,
                  contactsModel: contacts,
                );
              },
              child: const Text('Trigger'),
            ),
          ),
        ),
      );

      await tester.tap(find.text('Trigger'));
      await tester.pumpAndSettle();

      expect(find.text('Save to Contacts?'), findsNothing);
      expect(outcome, isNull);
    });

    testWidgets('prompts for unknown Payment Code and creates new contact', (
      tester,
    ) async {
      final storage = MemoryStorage({});
      final contacts = ContactsModel(storage: storage);
      await contacts.load();
      final paycode = _samplePaymentCode();

      SaveAfterSendOutcome? outcome;
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                outcome = await showSaveAfterSendSheet(
                  context,
                  destination: paycode,
                  contactsModel: contacts,
                );
              },
              child: const Text('Trigger'),
            ),
          ),
        ),
      );

      await tester.tap(find.text('Trigger'));
      await tester.pumpAndSettle();

      expect(find.text('Save to Contacts?'), findsOneWidget);
      expect(find.text('Payment code'), findsOneWidget);

      await tester.enterText(
        find.byKey(const ValueKey('save-after-send-name')),
        'Carol',
      );
      await tester.tap(find.byKey(const ValueKey('save-after-send-create-btn')));
      await tester.pumpAndSettle();

      expect(outcome, SaveAfterSendOutcome.savedNew);
      expect(contacts.contacts.length, 1);
      expect(contacts.contacts.first.name, 'Carol');
      expect(contacts.contacts.first.address, paycode);
    });

    testWidgets(
      'attaches destination to existing phone contact and triggers DeviceContacts write-back',
      (tester) async {
        final storage = MemoryStorage({});
        final contacts = ContactsModel(storage: storage);
        await contacts.load();

        final existingAddress = V2KeyPair.fromSecret(
          List<int>.filled(32, 9),
        ).address(constants.activeNetwork).encode();
        await contacts.save(name: 'Vase Dan', address: existingAddress);

        final device = _RecordingDeviceContacts(const [
          DeviceContactLink('phone-eve', 'Phone Eve', null),
        ]);
        final paycode = _samplePaymentCode();

        SaveAfterSendOutcome? outcome;
        await tester.pumpWidget(
          MaterialApp(
            theme: AppTheme.lotusTheme,
            home: Builder(
              builder: (context) => ElevatedButton(
                onPressed: () async {
                  outcome = await showSaveAfterSendSheet(
                    context,
                    destination: paycode,
                    contactsModel: contacts,
                    deviceContacts: device,
                  );
                },
                child: const Text('Trigger'),
              ),
            ),
          ),
        );

        await tester.tap(find.text('Trigger'));
        await tester.pumpAndSettle();

        await tester.tap(find.byKey(const ValueKey('save-after-send-tab-attach')));
        await tester.pumpAndSettle();

        await tester.enterText(
          find.byKey(const ValueKey('save-after-send-search')),
          'Eve',
        );
        await tester.pumpAndSettle();

        expect(find.text('Phone Eve'), findsOneWidget);
        expect(find.text('Vase Dan'), findsNothing);

        await tester.tap(find.text('Phone Eve'));
        await tester.pumpAndSettle();

        expect(outcome, SaveAfterSendOutcome.attachedExisting);
        final savedEve = contacts.contacts.firstWhere(
          (c) => c.name == 'Phone Eve',
        );
        expect(savedEve.address, paycode);
        expect(savedEve.deviceContactId, 'phone-eve');
        expect(device.written, [('phone-eve', paycode)]);
      },
    );

    testWidgets('Not now dismisses cleanly without saving', (tester) async {
      final storage = MemoryStorage({});
      final contacts = ContactsModel(storage: storage);
      await contacts.load();

      SaveAfterSendOutcome? outcome;
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: Builder(
            builder: (context) => ElevatedButton(
              onPressed: () async {
                outcome = await showSaveAfterSendSheet(
                  context,
                  destination: fixtureAddress,
                  contactsModel: contacts,
                );
              },
              child: const Text('Trigger'),
            ),
          ),
        ),
      );

      await tester.tap(find.text('Trigger'));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey('save-after-send-dismiss')));
      await tester.pumpAndSettle();

      expect(outcome, SaveAfterSendOutcome.dismissed);
      expect(contacts.contacts, isEmpty);
    });
  });
}
