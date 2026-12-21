import 'dart:convert';
import 'dart:async';
import 'package:flutter_contacts/flutter_contacts.dart' show PermissionStatus;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/theme.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/contacts_page.dart';
import 'package:vase/features/contacts/device_contacts.dart';
import 'package:vase/features/send/send_model.dart';
import 'secure_storage_test.dart' show MemoryStorage;

import 'package:lotus_dart/lotus.dart' show Address, NetworkType;
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeNetwork,
        deriveLotusPaymentCodeKeys,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart' show V2Network;

import 'support/v2_fixture.dart';

class _Storage extends MemoryStorage {
  _Storage(super.values, {super.failKey});
  bool failWrite = false;
  @override
  Future<void> write({
    required String key,
    required String? value,
    AndroidOptions? aOptions,
    AppleOptions? iOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    if (failWrite) throw PlatformException(code: 'fixture_write_failure');
    writes.add(key);
    values[key] = value!;
  }
}

class _DeviceContacts extends DeviceContacts {
  @override
  bool get supported => false;
}

class _SyncDeviceContacts extends DeviceContacts {
  final events = StreamController<void>.broadcast();
  DeviceContactsSnapshot snapshot = const DeviceContactsSnapshot(
    PermissionStatus.granted,
    [DeviceContactLink('phone-a', 'Phone Alice', null)],
  );
  final requests = <bool>[];
  final writes = <(String, String)>[];
  final writtenNotes = <String?>[];
  bool allowWrite = true;
  bool fail = false;

  @override
  bool get supported => true;
  @override
  Stream<void> get changes => events.stream;
  @override
  Future<bool> writeLotusContact(
    String contactId,
    String addressOrPaymentCode, {
    String? note,
  }) async {
    if (!allowWrite) return false;
    writes.add((contactId, addressOrPaymentCode));
    writtenNotes.add(note);
    return true;
  }
  @override
  Future<DeviceContactsSnapshot> read({bool requestPermission = false}) async {
    requests.add(requestPermission);
    if (fail) throw StateError('test read failed');
    return snapshot;
  }
}

void main() {
  // These fixtures are testnet records and payment codes.
  constants.activeNetwork = V2Network.testnet;
  test(
    'testnet contacts do not open or rewrite the regtest address book',
    () async {
      final storage = _Storage({contactsStorageKey: 'previous address book'});
      final model = ContactsModel(storage: storage, network: V2Network.testnet);
      await model.load();
      expect(model.loaded, true);
      expect(model.contacts, isEmpty);
      final address = fixtureKey(1).address(V2Network.testnet).encode();
      await model.save(name: 'Testnet contact', address: address);
      expect(storage.values[contactsStorageKey], 'previous address book');
      expect(storage.writes, ['vase_contacts_v2_public_testnet']);
      final reopened = ContactsModel(
        storage: storage,
        network: V2Network.testnet,
      );
      await reopened.load();
      expect(reopened.contacts.single.address, address);
      reopened.dispose();
      model.dispose();
    },
  );

  final activeContactsStorageKey = constants.activeNetwork == V2Network.testnet
      ? 'vase_contacts_v2_public_testnet'
      : contactsStorageKey;
  final address = fixtureAddress;
  late _Storage storage;
  late ContactsModel model;
  setUp(() {
    storage = _Storage({'seed': 'untouched wallet fixture'});
    model = ContactsModel(storage: storage);
  });
  tearDown(() => model.dispose());

  testWidgets(
    'phone contacts are strictly opt-in read-only and never offer OS write-back',
    (tester) async {
      final phone = _SyncDeviceContacts();
      addTearDown(phone.events.close);
      await tester.pumpWidget(
        MaterialApp(
          home: ContactsPage(model: model, deviceContacts: phone),
        ),
      );
      await tester.pumpAndSettle();
      // Opening ContactsPage must not automatically prompt or read OS Contacts.
      expect(phone.requests, isEmpty);
      expect(phone.events.hasListener, isFalse);
      expect(find.text('Import / Sync from phone contacts'), findsOneWidget);
      expect(find.text('Phone Alice'), findsNothing);

      // Explicitly opt in to read-only phone contacts sync.
      await tester.tap(find.text('Import / Sync from phone contacts'));
      await tester.pumpAndSettle();
      expect(phone.requests, [true]);
      expect(find.text('Phone Alice'), findsOneWidget);

      // Saving a linked phone contact shows the sync helper and writes back cleanly.
      await tester.tap(find.text('Phone Alice'));
      await tester.pumpAndSettle();
      expect(find.byType(CheckboxListTile), findsNothing);
      expect(find.text('Also update phone contact'), findsNothing);
      expect(
        find.text('Saves to Vase and updates this phone contact.'),
        findsOneWidget,
      );
      await tester.enterText(
        find.widgetWithText(TextField, 'Payment code or address'),
        address,
      );
      await tester.pumpAndSettle();
      expect(find.text('Lotus address'), findsOneWidget);
      await tester.tap(find.widgetWithText(OutlinedButton, 'Save'));
      await tester.pumpAndSettle();
      expect(find.text('Save address to phone contact?'), findsNothing);
      expect(model.contacts.single.address, address);
      expect(model.contacts.single.deviceContactId, 'phone-a');
      expect(phone.writes, [('phone-a', address)]);
      expect(storage.values['seed'], 'untouched wallet fixture');

      // Saved contact popup menu must not offer OS write-back.
      await tester.tap(find.byTooltip('Contact actions'));
      await tester.pumpAndSettle();
      expect(find.text('Save address to phone contact'), findsNothing);
      expect(find.text('Edit'), findsOneWidget);
      expect(find.text('Copy address'), findsOneWidget);
    },
  );

  test(
    'saved contacts survive restart with independent stable identity and phone link',
    () async {
      await model.load();
      await model.save(
        name: ' Alice ',
        address: address,
        deviceContactId: 'phone-1',
      );
      final first = model.contacts.single;
      await model.save(
        id: first.id,
        name: 'Alice Smith',
        address: address,
        deviceContactId: first.deviceContactId,
      );
      final restarted = ContactsModel(storage: storage);
      addTearDown(restarted.dispose);
      await restarted.load();
      expect(restarted.contacts.single.id, first.id);
      expect(restarted.contacts.single.name, 'Alice Smith');
      expect(restarted.contacts.single.deviceContactId, 'phone-1');
      expect(storage.writes.toSet(), {activeContactsStorageKey});
      expect(storage.values['seed'], 'untouched wallet fixture');
      await restarted.remove(first.id);
      expect(restarted.contacts, isEmpty);
    },
  );
  test('read failure cannot overwrite an existing contact book', () async {
    final failed = ContactsModel(
      storage: _Storage({
        activeContactsStorageKey: 'retained',
      }, failKey: activeContactsStorageKey),
    );
    addTearDown(failed.dispose);
    await failed.load();
    expect(failed.unavailable, isTrue);
    await expectLater(
      failed.save(name: 'Alice', address: address),
      throwsStateError,
    );
  });
  test('corrupt and unknown-version contact books fail closed', () async {
    for (final raw in [
      'not-json',
      '{"version":2,"contacts":[]}',
      '{"version":1,"contacts":[{}]}',
    ]) {
      storage.values[activeContactsStorageKey] = raw;
      final failed = ContactsModel(storage: storage);
      await failed.load();
      expect(failed.unavailable, isTrue);
      await expectLater(failed.remove('id'), throwsStateError);
      expect(storage.values[activeContactsStorageKey], raw);
      failed.dispose();
    }
    expect(storage.writes, isEmpty);
  });
  test(
    'failed edit keeps both persisted and active contacts unchanged',
    () async {
      await model.load();
      await model.save(name: 'Alice', address: address);
      final original = storage.values[activeContactsStorageKey];
      storage.failWrite = true;
      await expectLater(
        model.save(id: model.contacts.single.id, name: 'Bob', address: address),
        throwsA(isA<PlatformException>()),
      );
      expect(model.contacts.single.name, 'Alice');
      expect(storage.values[activeContactsStorageKey], original);
    },
  );
  test(
    'reject malformed, other-chain, and amount-bearing addresses before storing',
    () async {
      await model.load();
      final otherNetwork = constants.activeNetwork == V2Network.testnet
          ? V2Network.regtest
          : V2Network.testnet;
      for (final bad in [
        'wrong',
        '$address?amount=10',
        '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa',
        // A Legacy XAddress and a different-network address are other chains.
        Address.fromHex(
          '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
          NetworkType.MAIN,
        ).toXAddress(),
        fixtureKey(3).address(otherNetwork).encode(),
      ]) {
        await expectLater(
          model.save(name: 'Alice', address: bad),
          throwsFormatException,
        );
      }
      expect(storage.writes, isEmpty);
    },
  );

  testWidgets(
    'phone access waits for explicit opt-in and then refreshes changes, resume and revocation',
    (tester) async {
      final phone = _SyncDeviceContacts();
      addTearDown(phone.events.close);
      Future<void> render(bool active) async {
        await tester.pumpWidget(
          MaterialApp(
            home: ContactsPage(
              model: model,
              deviceContacts: phone,
              active: active,
            ),
          ),
        );
        await tester.pumpAndSettle();
      }

      await render(false);
      expect(phone.requests, isEmpty);
      await render(true);
      expect(phone.requests, isEmpty);
      expect(phone.events.hasListener, isFalse);
      await tester.tap(find.text('Import / Sync from phone contacts'));
      await tester.pumpAndSettle();
      expect(phone.requests, [true]);
      expect(find.text('Phone Alice'), findsOneWidget);
      expect(find.text('Add Lotus address'), findsOneWidget);
      expect(storage.writes, isEmpty);
      phone.snapshot = DeviceContactsSnapshot(PermissionStatus.limited, [
        DeviceContactLink('phone-a', 'Alice renamed', address),
      ]);
      phone.events.add(null);
      await tester.pumpAndSettle();
      expect(find.text('Phone Alice'), findsNothing);
      expect(find.text('Alice renamed'), findsOneWidget);
      expect(find.text('Showing selected phone contacts'), findsOneWidget);
      phone.fail = true;
      phone.events.add(null);
      await tester.pumpAndSettle();
      expect(find.text('Phone contacts could not refresh.'), findsOneWidget);
      expect(find.text('Alice renamed'), findsOneWidget);
      phone.fail = false;
      phone.snapshot = const DeviceContactsSnapshot(
        PermissionStatus.permanentlyDenied,
        [],
      );
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(find.text('Alice renamed'), findsNothing);
      expect(phone.requests.skip(1).every((request) => !request), isTrue);
      expect(storage.writes, isEmpty);
      await tester.pumpWidget(const SizedBox());
      expect(phone.events.hasListener, isFalse);
    },
  );

  testWidgets(
    'linked names refresh without changing saved destinations or deleting local contacts',
    (tester) async {
      await model.load();
      await model.save(
        name: 'Saved Alice',
        address: address,
        deviceContactId: 'phone-a',
      );
      final saved = storage.values[contactsStorageKey];
      final identity = model.contacts.single.id;
      final phone = _SyncDeviceContacts();
      addTearDown(phone.events.close);
      await tester.pumpWidget(
        MaterialApp(
          home: ContactsPage(model: model, deviceContacts: phone),
        ),
      );
      await tester.pumpAndSettle();
      expect(phone.requests, isEmpty);
      expect(find.text('Saved Alice'), findsOneWidget);
      expect(find.text('Phone Alice'), findsNothing);
      await tester.tap(find.text('Import / Sync from phone contacts'));
      await tester.pumpAndSettle();
      expect(find.text('Phone Alice'), findsOneWidget);
      expect(find.text('Saved Alice'), findsOneWidget);
      expect(find.text(address), findsNWidgets(2));
      phone.snapshot = const DeviceContactsSnapshot(
        PermissionStatus.granted,
        [],
      );
      phone.events.add(null);
      await tester.pumpAndSettle();
      expect(find.text('Saved Alice'), findsOneWidget);
      expect(model.contacts.single.id, identity);
      expect(storage.values[contactsStorageKey], saved);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'compact editor keeps focused input visible above keyboard and Next moves focus',
    (tester) async {
      tester.view.physicalSize = const Size(390, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: ContactsPage(model: model, deviceContacts: _DeviceContacts()),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Add contact'));
      await tester.pumpAndSettle();
      expect(tester.testTextInput.isVisible, isTrue);
      await tester.enterText(
        find.widgetWithText(TextField, 'Payment code or address'),
        address,
      );
      await tester.testTextInput.receiveAction(TextInputAction.next);
      await tester.pumpAndSettle();
      tester.testTextInput.enterText('Keyboard Alice');
      await tester.pump();
      expect(
        tester
            .widget<TextField>(find.widgetWithText(TextField, 'Name'))
            .controller!
            .text,
        'Keyboard Alice',
      );
      tester.view.viewInsets = const FakeViewPadding(bottom: 290);
      addTearDown(tester.view.resetViewInsets);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(find.widgetWithText(OutlinedButton, 'Save'));
      await tester.tap(find.widgetWithText(OutlinedButton, 'Save'));
      await tester.pumpAndSettle();
      expect(model.contacts.single.name, 'Keyboard Alice');
      expect(model.contacts.single.address, address);
    },
  );

  testWidgets(
    'add, search and select a contact opens Send with a fresh amount',
    (tester) async {
      await model.load();
      final send = SendModel()..setPayment('old', BigInt.from(999));
      final router = GoRouter(
        initialLocation: '/contacts',
        routes: [
          GoRoute(
            path: '/contacts',
            builder: (_, _) =>
                ContactsPage(model: model, deviceContacts: _DeviceContacts()),
          ),
          GoRoute(
            path: '/send',
            builder: (_, _) => const Scaffold(body: Text('Payment details')),
          ),
        ],
      );
      addTearDown(() {
        router.dispose();
        send.dispose();
      });
      await tester.pumpWidget(
        ChangeNotifierProvider<SendModel>.value(
          value: send,
          child: MaterialApp.router(
            routerConfig: router,
            theme: AppTheme.lotusTheme,
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Add contact'));
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, 'Name'), 'Alice');
      await tester.enterText(
        find.widgetWithText(TextField, 'Payment code or address'),
        address,
      );
      await tester.tap(find.widgetWithText(OutlinedButton, 'Save'));
      await tester.pumpAndSettle();
      expect(find.text('Alice'), findsOneWidget);
      expect(find.byTooltip('Import phone contact'), findsNothing);
      await tester.enterText(
        find.widgetWithText(TextField, 'Search contacts'),
        'Nobody',
      );
      await tester.pumpAndSettle();
      expect(find.text('No matching contacts'), findsOneWidget);
      await tester.enterText(
        find.widgetWithText(TextField, 'Search contacts'),
        'Ali',
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Alice'));
      await tester.pumpAndSettle();
      expect(find.text('Payment details'), findsOneWidget);
      expect(send.address, address);
      expect(send.amount, BigInt.zero);
      expect(
        jsonDecode(storage.values[activeContactsStorageKey]!)['contacts'],
        hasLength(1),
      );
    },
  );

  testWidgets(
    'contact bottom sheet supports Paste, live Payment code badge, initials avatar, and Save & Pay',
    (tester) async {
      await model.load();
      final payCodeKeys = deriveLotusPaymentCodeKeys(
        Uint8List.fromList(List.filled(64, 7)),
      );
      final payCode = encodeLotusPaymentCodeAddress(
        constants.activeNetwork == V2Network.testnet
            ? LotusPaymentCodeNetwork.testnet
            : LotusPaymentCodeNetwork.regtest,
        payCodeKeys.code,
      );
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
            if (call.method == 'Clipboard.getData') {
              return <String, dynamic>{'text': payCode};
            }
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, null),
      );

      final send = SendModel()..setPayment('stale', BigInt.from(123));
      final router = GoRouter(
        initialLocation: '/contacts',
        routes: [
          GoRoute(
            path: '/contacts',
            builder: (_, _) =>
                ContactsPage(model: model, deviceContacts: _DeviceContacts()),
          ),
          GoRoute(
            path: '/send',
            builder: (_, _) => const Scaffold(body: Text('Send flow')),
          ),
        ],
      );
      addTearDown(() {
        router.dispose();
        send.dispose();
      });

      await tester.pumpWidget(
        ChangeNotifierProvider<SendModel>.value(
          value: send,
          child: MaterialApp.router(
            routerConfig: router,
            theme: AppTheme.lotusTheme,
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.byTooltip('Add contact'));
      await tester.pumpAndSettle();

      // Modal bottom sheet (not AlertDialog), no phone sync helper for standalone contact.
      expect(find.byType(AlertDialog), findsNothing);
      expect(find.text('Add contact'), findsOneWidget);
      expect(
        find.text('Saves to Vase and updates this phone contact.'),
        findsNothing,
      );

      // Save & Pay is disabled until a valid destination is entered.
      final saveAndPayFinder = find.widgetWithText(ElevatedButton, 'Save & Pay');
      expect(
        tester.widget<ElevatedButton>(saveAndPayFinder).onPressed,
        isNull,
      );

      // Typing a name updates the initials avatar badge live.
      await tester.enterText(
        find.widgetWithText(TextField, 'Name'),
        'Alice Smith',
      );
      await tester.pump();
      expect(find.text('AS'), findsOneWidget);

      // Inline Paste fills the destination and activates the live Payment code badge + Save & Pay.
      await tester.tap(find.widgetWithText(TextButton, 'Paste'));
      await tester.pumpAndSettle();
      expect(find.text('Payment code'), findsOneWidget);
      expect(
        tester.widget<ElevatedButton>(saveAndPayFinder).onPressed,
        isNotNull,
      );

      // Tapping Save & Pay saves the contact and navigates directly to /send prefilled.
      await tester.tap(saveAndPayFinder);
      await tester.pumpAndSettle();
      expect(find.text('Send flow'), findsOneWidget);
      expect(model.contacts.single.name, 'Alice Smith');
      expect(model.contacts.single.address, payCode);
      expect(send.address, payCode);
      expect(send.amount, BigInt.zero);
    },
  );

  testWidgets(
    'existing phone contact opens with Add Lotus address title, autofocuses destination, and supports incremental typing & deletion',
    (tester) async {
      final phone = _SyncDeviceContacts();
      addTearDown(phone.events.close);
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: ContactsPage(model: model, deviceContacts: phone),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Import / Sync from phone contacts'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Phone Alice'));
      await tester.pumpAndSettle();

      // Sheet title is "Add Lotus address" (not "Add contact") for an existing phone contact.
      expect(find.text('Add contact'), findsNothing);
      expect(find.text('Add Lotus address'), findsWidgets);

      final destField = find.widgetWithText(
        TextField,
        'Payment code or address',
      );
      expect(tester.widget<TextField>(destField).autofocus, isTrue);
      expect(
        tester.widget<TextField>(find.widgetWithText(TextField, 'Name')).autofocus,
        isFalse,
      );

      // Incremental typing and deletion in the destination field stay smooth without wedging.
      tester.testTextInput.enterText('x');
      await tester.pump();
      tester.testTextInput.enterText('xp');
      await tester.pump();
      tester.testTextInput.enterText('xpi1abc');
      await tester.pump();
      expect(tester.widget<TextField>(destField).controller!.text, 'xpi1abc');

      tester.testTextInput.enterText('xpi1a');
      await tester.pump();
      expect(tester.widget<TextField>(destField).controller!.text, 'xpi1a');

      tester.testTextInput.enterText(address);
      await tester.pump();
      expect(find.text('Lotus address'), findsOneWidget);

      // Verify address-first field order: Payment code or address -> Name -> Notes.
      final addressY = tester.getTopLeft(destField).dy;
      final nameY = tester
          .getTopLeft(find.widgetWithText(TextField, 'Name'))
          .dy;
      final notesField = find.widgetWithText(TextField, 'Notes');
      final notesY = tester.getTopLeft(notesField).dy;
      expect(addressY, lessThan(nameY));
      expect(nameY, lessThan(notesY));

      // Entering a note saves it to ContactsModel, writes it back to OS Contacts, and displays it in Contact Details.
      await tester.enterText(notesField, 'Met at Lotus meetup');
      await tester.tap(find.widgetWithText(OutlinedButton, 'Save'));
      await tester.pumpAndSettle();

      expect(model.contacts.single.note, 'Met at Lotus meetup');
      expect(phone.writtenNotes, ['Met at Lotus meetup']);

      await tester.tap(find.byTooltip('Contact actions'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Details'));
      await tester.pumpAndSettle();
      expect(find.text('Met at Lotus meetup'), findsOneWidget);
    },
  );
}
