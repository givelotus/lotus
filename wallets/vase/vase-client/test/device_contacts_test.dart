import 'package:flutter/services.dart';
import 'package:flutter_contacts/flutter_contacts.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vase/features/contacts/device_contacts.dart';

import 'support/v2_fixture.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('flutter_contacts');
  final calls = <MethodCall>[];
  var status = 'notDetermined';
  final address = fixtureAddress;
  setUp(() {
    calls.clear();
    status = 'notDetermined';
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          calls.add(call);
          switch (call.method) {
            case 'permissions.check':
              return status;
            case 'permissions.request':
              return status = 'limited';
            case 'crud.getAll':
              return [
                Contact(
                  id: 'a',
                  displayName: 'Alice',
                  websites: [
                    const Website(url: 'https://example.com'),
                    Website(url: '$address?amount=100'),
                    Website(url: address),
                  ],
                  notes: const [Note(note: 'Met at Lotus meetup')],
                ).toJson(),
                const Contact(id: 'b', displayName: 'Bob').toJson(),
              ];
            default:
              throw StateError('Unexpected native operation ${call.method}');
          }
        });
  });
  tearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null),
  );

  test(
    'requests read access once, respects limited access and reads websites + notes',
    () async {
      const device = DeviceContacts();
      final snapshot = await device.read(requestPermission: true);
      expect(snapshot.status, PermissionStatus.limited);
      expect(snapshot.contacts.map((c) => c.name), ['Alice', 'Bob']);
      expect(snapshot.contacts.first.address, address);
      expect(snapshot.contacts.first.note, 'Met at Lotus meetup');
      expect(snapshot.contacts.last.address, isNull);
      expect(snapshot.contacts.last.note, isNull);
      expect(calls.map((c) => c.method), [
        'permissions.check',
        'permissions.request',
        'crud.getAll',
        'permissions.check',
      ]);
      expect(calls[1].arguments, {'type': 'read'});
      expect(
        calls[2].arguments['properties'],
        unorderedEquals(['website', 'note']),
      );
      expect(calls[3].arguments, {'type': 'readWrite'});
      calls.clear();
      await device.read(requestPermission: true);
      expect(calls.map((c) => c.method), [
        'permissions.check',
        'crud.getAll',
        'permissions.check',
      ]);
    },
  );

  test(
    'read falls back cleanly to websites-only when OS notes entitlement is restricted',
    () async {
      status = 'granted';
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            calls.add(call);
            switch (call.method) {
              case 'permissions.check':
                return status;
              case 'crud.getAll':
                final props = (call.arguments['properties'] as List).cast<String>();
                if (props.contains('note')) {
                  throw PlatformException(
                    code: 'entitlement_error',
                    message: 'Notes entitlement missing',
                  );
                }
                return [
                  Contact(
                    id: 'a',
                    displayName: 'Alice',
                    websites: [Website(url: 'lotus:$address')],
                  ).toJson(),
                ];
              default:
                throw StateError('Unexpected native operation ${call.method}');
            }
          });

      final snapshot = await const DeviceContacts().read();
      expect(snapshot.contacts.single.address, address);
      expect(snapshot.contacts.single.note, isNull);
    },
  );

  test(
    'read without requestPermission checks status only and never prompts or writes',
    () async {
      const device = DeviceContacts();
      final snapshot = await device.read();
      expect(snapshot.status, PermissionStatus.notDetermined);
      expect(snapshot.contacts, isEmpty);
      expect(calls.map((c) => c.method), ['permissions.check']);
      expect(calls.single.arguments, {'type': 'read'});
    },
  );

  test('denial never enumerates contacts or repeatedly prompts', () async {
    for (final denied in ['denied', 'permanentlyDenied', 'restricted']) {
      status = denied;
      calls.clear();
      final snapshot = await const DeviceContacts().read(
        requestPermission: true,
      );
      expect(snapshot.contacts, isEmpty);
      expect(calls.map((c) => c.method), ['permissions.check']);
    }
  });

  test(
    'mergeLotusWebsite preserves non-Lotus websites and updates Lotus URL in place without duplicates',
    () {
      const personal = Website(url: 'https://alice.example');
      const work = Website(url: 'https://work.example');
      final oldLotus = Website(url: 'lotus:$address');
      const dupLotus = Website(
        url: 'lotus:rxpi1oldduplicate',
        label: Label(WebsiteLabel.custom, 'Lotus'),
      );

      // Appends when no Lotus website exists yet
      final appended = mergeLotusWebsite([personal, work], address);
      expect(appended.map((w) => w.url).toList(), [
        'https://alice.example',
        'https://work.example',
        'lotus:$address',
      ]);
      expect(appended.last.label, const Label(WebsiteLabel.custom, 'Lotus'));

      // Updates first Lotus entry in place and strips duplicates
      final updated = mergeLotusWebsite(
        [personal, oldLotus, work, dupLotus],
        'lotus:$address',
      );
      expect(updated.map((w) => w.url).toList(), [
        'https://alice.example',
        'lotus:$address',
        'https://work.example',
      ]);
      expect(updated[1].label, const Label(WebsiteLabel.custom, 'Lotus'));
    },
  );

  test(
    'writeLotusWebsite requests readWrite, preserves existing websites, and updates OS contact',
    () async {
      var writeStatus = 'notDetermined';
      Map<Object?, Object?>? updatedContact;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            calls.add(call);
            switch (call.method) {
              case 'permissions.check':
                return writeStatus;
              case 'permissions.request':
                return writeStatus = 'granted';
              case 'crud.get':
                return const Contact(
                  id: 'a',
                  displayName: 'Alice',
                  websites: [Website(url: 'https://alice.example')],
                ).toJson();
              case 'crud.update':
                updatedContact = call.arguments as Map<Object?, Object?>;
                return null;
              default:
                throw StateError('Unexpected native operation ${call.method}');
            }
          });

      final wrote = await const DeviceContacts().writeLotusContact(
        'a',
        address,
        note: 'Favorite espresso spot',
      );
      expect(wrote, isTrue);
      expect(calls.map((c) => c.method), [
        'permissions.check',
        'permissions.request',
        'crud.get',
        'crud.update',
      ]);
      expect(calls[1].arguments, {'type': 'readWrite'});
      expect(updatedContact, isNotNull);
      final contactJson = updatedContact!['contact'] as Map<Object?, Object?>;
      final websites = (contactJson['websites'] as List)
          .cast<Map<Object?, Object?>>();
      expect(websites.map((w) => w['url']).toList(), [
        'https://alice.example',
        'lotus:$address',
      ]);
      final notes = (contactJson['notes'] as List).cast<Map<Object?, Object?>>();
      expect(notes.single['note'], 'Favorite espresso spot');
    },
  );

  test('mergeContactNotes updates in place, clears on empty, and preserves on null', () {
    const existing = [Note(note: 'Old note'), Note(note: 'Secondary note')];
    expect(mergeContactNotes(existing, null), existing);
    expect(mergeContactNotes(existing, '   '), isEmpty);
    final updated = mergeContactNotes(existing, '  New note  ');
    expect(updated.map((n) => n.note).toList(), ['New note', 'Secondary note']);
    expect(mergeContactNotes(const [], 'First note').single.note, 'First note');
  });

  test(
    'writeLotusWebsite falls back cleanly to local-only when write permission is denied',
    () async {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            calls.add(call);
            if (call.method == 'permissions.check') return 'denied';
            throw StateError('Unexpected native operation ${call.method}');
          });

      final wrote = await const DeviceContacts().writeLotusWebsite(
        'a',
        address,
      );
      expect(wrote, isFalse);
      expect(calls.map((c) => c.method), ['permissions.check']);
      expect(calls.single.arguments, {'type': 'readWrite'});
    },
  );
}
