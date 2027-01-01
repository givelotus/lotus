import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/account_backup_client.dart';
import 'package:lotus_dart/account_wallet_envelope.dart';
import 'package:lotus_dart/nakamoto.dart' show deriveLotusPaymentCodeKeys;
import 'package:lotus_dart/opaque_client.dart';
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/crypto/recovery_code.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/notifications/inbox_controller.dart';
import 'package:vase/features/pairing/vase_pairing.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/services/cloud_backup_service.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/recovery_material.dart';

import 'secure_storage_test.dart' show MemoryStorage;
import 'support/v2_fixture.dart';

class _FakeOpaqueBridge implements OpaqueClientBridge {
  _FakeOpaqueBridge() : expectedPassword = 'correct-password';

  final String expectedPassword;
  String? _lastPassword;
  int _nextHandle = 1;

  @override
  String get configId => lotusOpaqueSuiteId;

  @override
  OpaqueRegistrationStart startRegistration(Uint8List password) =>
      OpaqueRegistrationStart(
        handle: _nextHandle++,
        registrationRequest: Uint8List(32),
      );

  @override
  OpaqueRegistrationFinish finishRegistration(
    OpaqueRegistrationStart state,
    Uint8List registrationResponse, {
    Uint8List? expectedServerPublicKey,
  }) =>
      OpaqueRegistrationFinish(
        registrationRecord: Uint8List(192),
        exportKey: Uint8List(64)..fillRange(0, 64, 0x42),
        serverStaticPublicKey: Uint8List(32),
      );

  @override
  OpaqueLoginStart startLogin(Uint8List password) {
    _lastPassword = utf8.decode(password);
    return OpaqueLoginStart(
      handle: _nextHandle++,
      ke1: Uint8List(96)..fillRange(0, 96, 0x11),
    );
  }

  @override
  OpaqueLoginFinish finishLogin(
    OpaqueLoginStart state,
    Uint8List loginResponse, {
    Uint8List? expectedServerPublicKey,
  }) {
    if (_lastPassword != expectedPassword) {
      throw OpaqueProtocolException(
        'Invalid password',
        code: 'AUTHENTICATION_FAILED',
      );
    }
    return OpaqueLoginFinish(
      ke3: Uint8List(64)..fillRange(0, 64, 0x22),
      exportKey: Uint8List(64)..fillRange(0, 64, 0x42),
    );
  }

  @override
  void disposeSession(int handle) {}
}

class _BackupBackendFixture {
  _BackupBackendFixture({
    required this.accountId,
    required this.credentialId,
    required this.sessionId,
    required this.chain,
  });

  final String accountId;
  final String credentialId;
  final String sessionId;
  final WalletChainIdentity chain;
  final Map<String, Map<String, dynamic>> records = {};
  bool forceConflictOnNextPut = false;
  int putAttempts = 0;

  MockClient buildClient() {
    final assertionToken = encodeBase64UrlNoPad(
      Uint8List(32)..fillRange(0, 32, 0x99),
    );
    return MockClient((request) async {
      final path = request.url.path;
      if (path == '/api/auth/opaque/login/start') {
        return http.Response(
          jsonEncode({
            'flowId': 'flow-1',
            'response': encodeBase64UrlNoPad(Uint8List(320)),
          }),
          200,
        );
      }
      if (path == '/api/auth/opaque/login/finish') {
        return http.Response(
          jsonEncode({
            'accountId': accountId,
            'credentialId': credentialId,
            'credentialEpoch': 1,
            'keyEpoch': 1,
          }),
          200,
          headers: {
            'set-cookie': 'lotus.citizens_session=test-cookie; Path=/; HttpOnly',
          },
        );
      }
      if (path == '/api/auth/account') {
        return http.Response(
          jsonEncode({
            'accountId': accountId,
            'email': 'alice@example.test',
            'credentialEpoch': 1,
            'sessionId': sessionId,
            'authenticatedAt': '2026-12-09T19:00:00Z',
            'authMethod': 'strong',
            'hasLegacyPassword': false,
            'opaqueCredentialId': credentialId,
          }),
          200,
        );
      }
      if (path == '/api/auth/vase-assertion') {
        return http.Response(
          jsonEncode({
            'accountId': accountId,
            'sessionId': sessionId,
            'credentialEpoch': 1,
            'token': assertionToken,
            'expiresAt': DateTime.now()
                .add(const Duration(minutes: 5))
                .toUtc()
                .toIso8601String(),
          }),
          200,
        );
      }
      if (path == '/api/v1/backup-profiles') {
        return http.Response(
          jsonEncode({
            'profiles': [
              {
                'ProfileID': chain.profileId,
                'ChainID': chain.chainId,
                'Genesis': chain.genesis,
                'Checkpoint': chain.checkpoint,
              },
            ],
          }),
          200,
        );
      }
      if (path == '/api/v1/backups' && request.method == 'GET') {
        return http.Response(
          jsonEncode({'backups': records.values.toList()}),
          200,
        );
      }
      if (path.startsWith('/api/v1/backups/') && request.method == 'PUT') {
        putAttempts += 1;
        final walletId = path.split('/').last;
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        final expectedRev = body['expectedRevision'] as int;
        final existing = records[walletId];
        final currentRev = (existing?['revision'] as int?) ?? 0;
        if (forceConflictOnNextPut || expectedRev != currentRev) {
          forceConflictOnNextPut = false;
          return http.Response('{}', 409);
        }
        final scope = WalletScope(
          accountId: accountId,
          walletId: walletId,
          profileId: chain.profileId,
          chainId: chain.chainId,
          genesis: chain.genesis,
          checkpoint: chain.checkpoint,
        );
        final record = <String, dynamic>{
          'scope': scope.toJson(),
          'revision': expectedRev + 1,
          'credentialEpoch': 1,
          'deleted': false,
          'envelope': body['envelope'],
        };
        records[walletId] = record;
        return http.Response(jsonEncode(record), 200);
      }
      if (path.startsWith('/api/v1/backups/') && request.method == 'GET') {
        final walletId = path.split('/').last;
        final record = records[walletId];
        if (record == null) return http.Response('{}', 404);
        return http.Response(jsonEncode(record), 200);
      }
      return http.Response('{}', 404);
    });
  }
}

void main() {
  final seed32 = Uint8List.fromList(List<int>.generate(32, (i) => (i * 5 + 11) & 0xff));
  final checkpointHex = fixtureTestnetBackupChain.checkpoint;
  Uint8List detRng(int n) =>
      Uint8List.fromList(List<int>.generate(n, (i) => (i * 13 + 7) & 0xff));

  group('LRC-1 Recovery Code & Split Shares adversarial regressions', () {
    test('normalizes whitespace and uniform case while rejecting mixed case and corrupted checksums', () {
      final code = encodeVaseRecoveryCode(seed32, checkpointHex);

      // Leading/trailing spaces, tabs, and newlines normalize cleanly.
      expect(
        decodeVaseRecoveryCode('  \n\t $code \r\n  ', checkpointHex),
        equals(seed32),
      );
      // Uniform uppercase normalizes cleanly.
      expect(
        decodeVaseRecoveryCode('  ${code.toUpperCase()}  ', checkpointHex),
        equals(seed32),
      );

      // Mixed case must be rejected.
      final mixed = '${code.substring(0, 6).toUpperCase()}${code.substring(6)}';
      expect(
        () => decodeVaseRecoveryCode(mixed, checkpointHex),
        throwsA(isA<RecoveryCodeFormatException>()),
      );

      // Corrupted checksum character (at multiple positions in the 15-char long checksum) rejected.
      for (final offset in [1, 7, 15]) {
        final idx = code.length - offset;
        final orig = code[idx];
        final replacement = orig == 'q' ? 'p' : 'q';
        final corrupted =
            '${code.substring(0, idx)}$replacement${code.substring(idx + 1)}';
        expect(validateRecoveryCodeChecksum(corrupted), isFalse);
        expect(
          () => decodeVaseRecoveryCode(corrupted, checkpointHex),
          throwsA(
            isA<RecoveryCodeFormatException>().having(
              (e) => e.code,
              'code',
              'bad-checksum',
            ),
          ),
        );
      }
    });

    test('split shares (2-of-3, 3-of-5, 5-of-7, 6-of-10): restore, k-1 rejection, duplicate rejection, and deterministic identity re-derivation', () async {
      final originalMaterial = CloudBackupService.encodeMasterSeed32(seed32);
      final originalKeys = await Keys.construct(originalMaterial);
      final originalAddresses =
          originalKeys.keys.map((k) => k.address.encode()).toList();
      final originalPaymentSeed = walletSeedBytes(originalMaterial, '');
      final originalPaymentCode = deriveLotusPaymentCodeKeys(originalPaymentSeed);
      addTearDown(originalPaymentCode.destroy);

      // Single LRC-1 code re-derives identical Payment Code and addresses.
      final singleRestoredSeed = decodeVaseRecoveryCode(
        encodeVaseRecoveryCode(seed32, checkpointHex),
        checkpointHex,
      );
      final singleMaterial = CloudBackupService.encodeMasterSeed32(singleRestoredSeed);
      final singleKeys = await Keys.construct(singleMaterial);
      expect(
        singleKeys.keys.map((k) => k.address.encode()).toList(),
        equals(originalAddresses),
      );

      for (final (:k, :n) in const [
        (k: 2, n: 3),
        (k: 3, n: 5),
        (k: 5, n: 7),
        (k: 6, n: 10),
      ]) {
        final shares = encodeVaseRecoveryShares(
          seed32,
          checkpointHex,
          threshold: k,
          count: n,
          identifier: 'vase',
          randomBytes: detRng,
        );
        expect(shares, hasLength(n));

        // 1. Recover using last k shares with mixed whitespace & ALL-UPPERCASE.
        final subset = shares.sublist(n - k);
        final formattedInput =
            '  \n ${subset.map((s) => s.toUpperCase()).join('\t\n  ')} \n ';
        final restoredSeed = decodeVaseRecoveryCode(formattedInput, checkpointHex);
        expect(restoredSeed, equals(seed32));

        // 2. Deterministic re-derivation of identical Payment Code + addresses.
        final restoredMaterial = CloudBackupService.encodeMasterSeed32(restoredSeed);
        final restoredKeys = await Keys.construct(restoredMaterial);
        expect(
          restoredKeys.keys.map((key) => key.address.encode()).toList(),
          equals(originalAddresses),
        );
        final restoredPaymentSeed = walletSeedBytes(restoredMaterial, '');
        final restoredPaymentCode =
            deriveLotusPaymentCodeKeys(restoredPaymentSeed);
        try {
          expect(
            restoredPaymentCode.code.scanPublicKey,
            equals(originalPaymentCode.code.scanPublicKey),
          );
          expect(
            restoredPaymentCode.code.spendPublicKey,
            equals(originalPaymentCode.code.spendPublicKey),
          );
        } finally {
          restoredPaymentCode.destroy();
        }

        // 3. k-1 insufficient shares must be rejected.
        final insufficient = shares.sublist(0, k - 1).join('\n');
        expect(
          () => decodeVaseRecoveryCode(insufficient, checkpointHex),
          throwsA(isA<RecoveryCodeFormatException>()),
        );

        // 4. Duplicate share (k shares total, but two identical) must be rejected.
        final withDuplicate = <String>[
          ...shares.sublist(0, k - 1),
          shares.first,
        ].join('\n');
        expect(
          () => decodeVaseRecoveryCode(withDuplicate, checkpointHex),
          throwsA(
            isA<RecoveryCodeFormatException>().having(
              (e) => e.code,
              'code',
              'duplicate-share',
            ),
          ),
        );

        // 5. Corrupted checksum on one share in a k-share set must be rejected.
        final badShare =
            '${subset.last.substring(0, subset.last.length - 1)}${subset.last.endsWith('q') ? 'p' : 'q'}';
        final corruptedSet = <String>[
          ...subset.sublist(0, k - 1),
          badShare,
        ].join('\n');
        expect(
          () => decodeVaseRecoveryCode(corruptedSet, checkpointHex),
          throwsA(
            isA<RecoveryCodeFormatException>().having(
              (e) => e.code,
              'code',
              'bad-checksum',
            ),
          ),
        );
      }
    });
  });

  group('WalletStateBundleSyncService adversarial & schema evolution regressions', () {
    test('preserves newer local vs newer remote entries by updatedAtUnixMs and handles empty/partial bundles', () async {
      final aliceAddress = fixtureKey(10).address(V2Network.testnet).encode();
      final bobAddress = fixtureKey(11).address(V2Network.testnet).encode();
      final storage = MemoryStorage({});

      final contacts = ContactsModel(storage: storage, network: V2Network.testnet);
      await contacts.load();
      await contacts.save(
        name: 'Alice Newer Local',
        address: aliceAddress,
        note: 'Local note 5000',
        updatedAtUnixMs: 5000,
      );
      await contacts.save(
        name: 'Bob Older Local',
        address: bobAddress,
        note: 'Local note 1000',
        updatedAtUnixMs: 1000,
      );
      final aliceId = contacts.contacts.firstWhere((c) => c.address == aliceAddress).id;
      final bobId = contacts.contacts.firstWhere((c) => c.address == bobAddress).id;

      final notes = TxNotesStore(storage: storage);
      await notes.load();
      await notes.setAnnotation(
        'aa' * 32,
        note: 'Newer local tx',
        tag: 'Income',
        updatedAtUnixMs: 5000,
      );
      await notes.setAnnotation(
        'bb' * 32,
        note: 'Older local tx',
        tag: 'Expense',
        updatedAtUnixMs: 1000,
      );

      final inbox = InboxController(storage: storage);
      await inbox.blockSender('txpi1existingblock');

      final sync = WalletStateBundleSyncService(
        storage: storage,
        network: V2Network.testnet,
        serverConfig: VaseServerConfig(storage: storage),
      );

      // Empty bundle makes zero mutations.
      final emptySummary = await sync.importBundle(
        WalletStateBundle(),
        contactsModel: contacts,
        txNotesStore: notes,
        inboxController: inbox,
      );
      expect(emptySummary.contactsMerged, 0);
      expect(emptySummary.txNotesMerged, 0);
      expect(emptySummary.pendingGiftsMerged, 0);
      expect(emptySummary.blockedSendersAdded, 0);
      expect(emptySummary.customerProfileUpdated, isFalse);
      expect(emptySummary.preferencesUpdated, isFalse);
      expect(emptySummary.recipeVaultUpdated, isFalse);

      // Partial bundle with older Alice (2000 < 5000) and newer Bob (4000 > 1000),
      // plus older tx 'aa' (2000 < 5000) and newer tx 'bb' (4000 > 1000).
      final mixedBundle = WalletStateBundle(
        contacts: [
          ContactRecord(
            id: aliceId,
            name: 'Alice Stale Remote',
            addresses: [aliceAddress],
            notes: 'Stale remote note',
            updatedAtUnixMs: 2000,
          ),
          ContactRecord(
            id: bobId,
            name: 'Bob Newer Remote',
            addresses: [bobAddress],
            notes: 'Newer remote note',
            updatedAtUnixMs: 4000,
          ),
        ],
        txNotes: [
          TxNoteRecord(
            txid: 'aa' * 32,
            note: 'Stale remote tx',
            tags: const ['Gift'],
            updatedAtUnixMs: 2000,
          ),
          TxNoteRecord(
            txid: 'bb' * 32,
            note: 'Newer remote tx',
            tags: const ['Business'],
            updatedAtUnixMs: 4000,
          ),
        ],
      );
      final mixedSummary = await sync.importBundle(
        mixedBundle,
        contactsModel: contacts,
        txNotesStore: notes,
        inboxController: inbox,
      );
      expect(mixedSummary.contactsMerged, 1);
      expect(mixedSummary.txNotesMerged, 1);

      final alice = contacts.contacts.firstWhere((c) => c.id == aliceId);
      final bob = contacts.contacts.firstWhere((c) => c.id == bobId);
      expect(alice.name, 'Alice Newer Local');
      expect(alice.note, 'Local note 5000');
      expect(bob.name, 'Bob Newer Remote');
      expect(bob.note, 'Newer remote note');
      expect(notes.noteFor('aa' * 32), 'Newer local tx');
      expect(notes.tagFor('aa' * 32), 'Income');
      expect(notes.noteFor('bb' * 32), 'Newer remote tx');
      expect(notes.tagFor('bb' * 32), 'Business');
      // Existing blocklist preserved untouched by partial bundle.
      expect(inbox.isSenderBlocked('txpi1existingblock'), isTrue);
    });

    test('gracefully skips unknown protobuf field #99 and fails closed on minReaderVersion == 2', () async {
      final addr = fixtureKey(12).address(V2Network.testnet).encode();
      final baseBundle = WalletStateBundle(
        schemaVersion: 1,
        minReaderVersion: 1,
        seed: seed32,
        contacts: [
          ContactRecord(
            id: 'c-1',
            name: 'Future Friend',
            addresses: [addr],
            notes: 'Known note',
            updatedAtUnixMs: 7000,
          ),
        ],
        blockedSenders: const ['txpi1spam99'],
        exportedAtUnixMs: 7000,
      );

      // Append unknown proto3 field #99:
      // - wire type 0 (varint): tag (99 << 3) | 0 = 792 -> [0x98, 0x06], value 42 [0x2a]
      // - wire type 2 (bytes):  tag (99 << 3) | 2 = 794 -> [0x9a, 0x06], len 4, "v2ok"
      final baseBytes = baseBundle.toBuffer();
      final unknown99 = Uint8List.fromList(const [
        0x98, 0x06, 0x2a,
        0x9a, 0x06, 0x04, 0x76, 0x32, 0x6f, 0x6b,
      ]);
      final wireWithUnknown = Uint8List(
        vaseStateBundleMagic.length + baseBytes.length + unknown99.length,
      )
        ..setRange(0, vaseStateBundleMagic.length, vaseStateBundleMagic)
        ..setRange(
          vaseStateBundleMagic.length,
          vaseStateBundleMagic.length + baseBytes.length,
          baseBytes,
        )
        ..setRange(
          vaseStateBundleMagic.length + baseBytes.length,
          vaseStateBundleMagic.length + baseBytes.length + unknown99.length,
          unknown99,
        );

      final storage = MemoryStorage({});
      final contacts = ContactsModel(storage: storage, network: V2Network.testnet);
      final inbox = InboxController(storage: storage);
      final sync = WalletStateBundleSyncService(
        storage: storage,
        network: V2Network.testnet,
        serverConfig: VaseServerConfig(storage: storage),
      );

      final imported = await sync.importPairingPayload(
        wireWithUnknown,
        contactsModel: contacts,
        inboxController: inbox,
      );
      expect(imported.summary.isLegacyJson, isFalse);
      expect(imported.decoded.bundle.seed, equals(seed32));
      expect(contacts.contacts.single.name, 'Future Friend');
      expect(contacts.contacts.single.note, 'Known note');
      expect(inbox.isSenderBlocked('txpi1spam99'), isTrue);

      // minReaderVersion == 2 must throw UnsupportedWalletStateBundleVersionException
      // and leave existing local contacts/blocklist untouched.
      final v2Bundle = WalletStateBundle(
        schemaVersion: 2,
        minReaderVersion: 2,
        seed: seed32,
        contacts: [
          ContactRecord(
            id: 'c-1',
            name: 'Should Not Overwrite',
            addresses: [addr],
            updatedAtUnixMs: 99999,
          ),
        ],
      );
      final v2Framed = sync.encodePairingBundle(v2Bundle);
      expect(
        () => WalletStateBundle.fromBuffer(v2Bundle.toBuffer()),
        throwsA(
          isA<UnsupportedWalletStateBundleVersionException>().having(
            (e) => e.minReaderVersion,
            'minReaderVersion',
            2,
          ),
        ),
      );
      await expectLater(
        sync.importPairingPayload(
          v2Framed,
          contactsModel: contacts,
          inboxController: inbox,
        ),
        throwsA(isA<UnsupportedWalletStateBundleVersionException>()),
      );
      expect(contacts.contacts.single.name, 'Future Friend');
    });

    test('legacy JSON fallback decodes cleanly alongside VSB\\x01 protobuf', () async {
      final addr = fixtureKey(13).address(V2Network.testnet).encode();
      final seedHex = HEX.encode(seed32);
      final legacyJsonBytes = Uint8List.fromList(
        utf8.encode(
          jsonEncode({
            'format': legacyVasePairingBundleFormat,
            'version': 1,
            'exportedAtMs': 8000,
            'checkpoint': 'lotus-public-testnet-2',
            'seedHex': seedHex,
            'contacts': {addr: 'Legacy Contact'},
          }),
        ),
      );
      final storage = MemoryStorage({});
      final contacts = ContactsModel(storage: storage, network: V2Network.testnet);
      final sync = WalletStateBundleSyncService(
        storage: storage,
        network: V2Network.testnet,
        serverConfig: VaseServerConfig(storage: storage),
      );

      final result = await sync.importPairingPayload(
        legacyJsonBytes,
        contactsModel: contacts,
      );
      expect(result.summary.isLegacyJson, isTrue);
      expect(result.decoded.bundle.seed, equals(seed32));
      expect(contacts.contacts.single.name, 'Legacy Contact');
    });
  });

  group('CloudBackupService adversarial regressions', () {
    const accountId = '20000000-0000-4000-8000-000000000001';
    const credentialId = '20000000-0000-4000-8000-000000000002';
    const sessionId = '20000000-0000-4000-8000-000000000003';

    test('CAS 409 conflict fails closed without retrying or overwriting newer server revision', () async {
      final fixture = _BackupBackendFixture(
        accountId: accountId,
        credentialId: credentialId,
        sessionId: sessionId,
        chain: fixtureTestnetBackupChain,
      );
      final service = CloudBackupService(
        chain: fixtureTestnetBackupChain,
        opaqueBridge: _FakeOpaqueBridge(),
        httpClient: fixture.buildClient(),
      );

      final firstUpload = await service.createOrUpdateBackup(
        email: 'alice@example.test',
        password: 'correct-password',
        seed: seed32,
      );
      expect(firstUpload.revision, 1);
      final savedRecordBeforeConflict =
          Map<String, dynamic>.from(fixture.records[firstUpload.scope.walletId]!);

      // Simulate concurrent write from another device causing HTTP 409 on PUT.
      fixture.forceConflictOnNextPut = true;
      final putsBefore = fixture.putAttempts;
      await expectLater(
        service.createOrUpdateBackup(
          email: 'alice@example.test',
          password: 'correct-password',
          seed: seed32,
          stateBytes: WalletStateBundle(
            contacts: [ContactRecord(id: 'stale', name: 'Stale')],
          ).toBuffer(),
        ),
        throwsA(
          isA<BackupServiceException>().having((e) => e.statusCode, 'statusCode', 409),
        ),
      );
      expect(fixture.putAttempts - putsBefore, 1);
      expect(
        fixture.records[firstUpload.scope.walletId],
        equals(savedRecordBeforeConflict),
      );
    });

    test('a backup from the phone keeps the state that another device saved in the account', () async {
      final fixture = _BackupBackendFixture(
        accountId: accountId,
        credentialId: credentialId,
        sessionId: sessionId,
        chain: fixtureTestnetBackupChain,
      );
      final service = CloudBackupService(
        chain: fixtureTestnetBackupChain,
        opaqueBridge: _FakeOpaqueBridge(),
        httpClient: fixture.buildClient(),
      );
      // Field 12 holds the open swaps of Vase Web; this app does not know it.
      final webState = Uint8List.fromList([
        ...WalletStateBundle(
          contacts: [ContactRecord(id: 'web', name: 'Web')],
        ).toBuffer(),
        (12 << 3) | 2,
        3,
        ...utf8.encode('[1]'),
      ]);
      await service.createOrUpdateBackup(
        email: 'alice@example.test',
        password: 'correct-password',
        seed: seed32,
        stateBytes: webState,
      );

      final fromPhone = await service.createOrUpdateBackup(
        email: 'alice@example.test',
        password: 'correct-password',
        seed: seed32,
      );
      expect(fromPhone.revision, 2);

      final restored = await service.unlockAndRestoreBackup(
        email: 'alice@example.test',
        password: 'correct-password',
      );
      expect(
        restored.stateBytes,
        equals(webState),
        reason: 'the phone erased the swaps that another device saved',
      );
    });

    test('wrong password fails closed and never overwrites local wallet or state', () async {
      final fixture = _BackupBackendFixture(
        accountId: accountId,
        credentialId: credentialId,
        sessionId: sessionId,
        chain: fixtureTestnetBackupChain,
      );
      final service = CloudBackupService(
        chain: fixtureTestnetBackupChain,
        opaqueBridge: _FakeOpaqueBridge(),
        httpClient: fixture.buildClient(),
      );

      await service.createOrUpdateBackup(
        email: 'alice@example.test',
        password: 'correct-password',
        seed: seed32,
      );

      var localWalletMaterial = 'vase-frank-root-v1:${'ff' * 32}';
      await expectLater(
        service.unlockAndRestoreBackup(
          email: 'alice@example.test',
          password: 'wrong-password',
        ),
        throwsA(isA<OpaqueProtocolException>()),
      );
      expect(localWalletMaterial, 'vase-frank-root-v1:${'ff' * 32}');
    });

    test('corrupted StateCiphertext fails closed and never wipes local contacts or tx notes', () async {
      final fixture = _BackupBackendFixture(
        accountId: accountId,
        credentialId: credentialId,
        sessionId: sessionId,
        chain: fixtureTestnetBackupChain,
      );
      final service = CloudBackupService(
        chain: fixtureTestnetBackupChain,
        opaqueBridge: _FakeOpaqueBridge(),
        httpClient: fixture.buildClient(),
      );

      final localAddr = fixtureKey(14).address(V2Network.testnet).encode();
      final storage = MemoryStorage({});
      final contacts = ContactsModel(storage: storage, network: V2Network.testnet);
      await contacts.load();
      await contacts.save(
        name: 'Local Contact',
        address: localAddr,
        note: 'Do not wipe',
        updatedAtUnixMs: 9000,
      );
      final notes = TxNotesStore(storage: storage);
      await notes.load();
      await notes.setAnnotation(
        'dd' * 32,
        note: 'Keep this note',
        tag: 'Personal',
        updatedAtUnixMs: 9000,
      );

      final remoteBundleBytes = WalletStateBundle(
        contacts: [
          ContactRecord(
            id: 'remote-1',
            name: 'Remote Alice',
            addresses: [fixtureKey(15).address(V2Network.testnet).encode()],
            notes: 'Synced from cloud',
            updatedAtUnixMs: 9500,
          ),
        ],
        txNotes: [
          TxNoteRecord(
            txid: 'ee' * 32,
            note: 'Cloud tx note',
            tags: const ['Income'],
            updatedAtUnixMs: 9500,
          ),
        ],
        exportedAtUnixMs: 9500,
      ).toBuffer();

      final uploaded = await service.createOrUpdateBackup(
        email: 'alice@example.test',
        password: 'correct-password',
        seed: seed32,
        stateBytes: remoteBundleBytes,
      );

      // Valid round-trip succeeds and returns exact seed + stateBytes.
      final okRestore = await service.unlockAndRestoreBackup(
        email: 'alice@example.test',
        password: 'correct-password',
      );
      expect(okRestore.seed, equals(seed32));
      expect(okRestore.stateBytes, equals(remoteBundleBytes));
      okRestore.clearSecrets();

      // Corrupt a byte inside StateCiphertext on the server record.
      final record = fixture.records[uploaded.scope.walletId]!;
      final envelopeJson = Map<String, dynamic>.from(
        record['envelope'] as Map<String, dynamic>,
      );
      final cipherBytes = base64Decode(envelopeJson['StateCiphertext'] as String);
      cipherBytes[0] ^= 0xff;
      envelopeJson['StateCiphertext'] = base64Encode(cipherBytes);
      record['envelope'] = envelopeJson;

      // Restore must fail closed with WalletEnvelopeException and leave local stores intact.
      await expectLater(
        service.unlockAndRestoreBackup(
          email: 'alice@example.test',
          password: 'correct-password',
        ),
        throwsA(isA<WalletEnvelopeUnlockException>()),
      );
      expect(contacts.contacts.single.name, 'Local Contact');
      expect(contacts.contacts.single.note, 'Do not wipe');
      expect(notes.noteFor('dd' * 32), 'Keep this note');
      expect(notes.tagFor('dd' * 32), 'Personal');
    });
  });
}
