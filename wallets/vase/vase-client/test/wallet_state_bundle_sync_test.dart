import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/gift/gift_claim_service.dart';
import 'package:vase/features/notifications/inbox_controller.dart';
import 'package:vase/features/pairing/vase_pairing.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';

import 'secure_storage_test.dart' show MemoryStorage;
import 'support/v2_fixture.dart';

void main() {
  group('WalletStateBundle Device Pairing sync (VSB\\x01 + legacy JSON)', () {
    test('exports and imports full wallet state over VSB\\x01 protobuf payload', () async {
      final aliceAddress = fixtureKey(1).address(V2Network.testnet).encode();
      final bobAddress = fixtureKey(2).address(V2Network.testnet).encode();
      final seed = Uint8List.fromList(List<int>.generate(32, (i) => i + 1));

      // Device A stores
      final storageA = MemoryStorage({
        encryptedRecipeVaultStorageKey:
            '{"version":1,"domain":"lotus-password-recipes/v1","alg":"AES-256-GCM","iv":"iv1","ciphertext":"ct1"}',
      });
      final serverConfigA = VaseServerConfig(storage: storageA);
      await serverConfigA.load();
      await serverConfigA.setOrigin('https://custom.wallet.example');

      final contactsA = ContactsModel(
        storage: storageA,
        network: V2Network.testnet,
      );
      await contactsA.load();
      await contactsA.save(
        name: 'Alice',
        address: aliceAddress,
        note: 'Coffee buddy',
        updatedAtUnixMs: 1765300001000,
      );

      final notesA = TxNotesStore(storage: storageA);
      await notesA.load();
      await notesA.setAnnotation(
        'aa' * 32,
        note: 'Rent payment',
        tag: 'Expense',
        updatedAtUnixMs: 1765300002000,
      );

      final profileA = CustomerProfileStore(storage: storageA);
      await profileA.merge(
        const CustomerProfile(
          name: 'Jane Doe',
          email: 'jane@lotus.net',
          shippingLine1: '123 Lotus Way',
          shippingCity: 'Austin',
          shippingCountry: 'US',
        ),
      );

      final giftsA = PendingGiftsStore(storage: storageA);
      await giftsA.load();
      await giftsA.add(
        PendingGiftRecord(
          id: 'gift-claim-1',
          network: 'testnet',
          txid: 'bb' * 32,
          vout: 0,
          amountAtoms: BigInt.from(500000),
          claimPubkeyHex: '11' * 32,
          refundPubkeyHex: '22' * 32,
          refundKeyIndex: 3,
          refundHeight: BigInt.from(250000),
          policyRootHex: '33' * 32,
          theme: 'birthday',
          note: 'Enjoy!',
          shareUrl: 'https://xpi.cash/g/gift-claim-1',
          pin: '',
          includePinInShare: false,
          createdAt: DateTime.fromMillisecondsSinceEpoch(
            1765300003000,
            isUtc: true,
          ),
          shortClaimId: 'gift-claim-1',
        ),
      );

      final inboxA = InboxController(storage: storageA);
      await inboxA.blockSender('txpi1qspammer123');

      final syncA = WalletStateBundleSyncService(
        storage: storageA,
        network: V2Network.testnet,
        serverConfig: serverConfigA,
      );
      final exported = await syncA.exportBundle(
        seed: seed,
        contactsModel: contactsA,
        txNotesStore: notesA,
        customerProfileStore: profileA,
        pendingGiftsStore: giftsA,
        inboxController: inboxA,
      );
      final wire = syncA.encodePairingBundle(exported);
      expect(wire.sublist(0, 4), equals(vaseStateBundleMagic));

      // Device B starts with an existing newer Bob contact and an older Alice note.
      final storageB = MemoryStorage({});
      final serverConfigB = VaseServerConfig(storage: storageB);
      await serverConfigB.load();
      final contactsB = ContactsModel(
        storage: storageB,
        network: V2Network.testnet,
      );
      await contactsB.load();
      await contactsB.save(
        name: 'Bob Local',
        address: bobAddress,
        updatedAtUnixMs: 1765300099999,
      );

      final notesB = TxNotesStore(storage: storageB);
      await notesB.load();
      final profileB = CustomerProfileStore(storage: storageB);
      final giftsB = PendingGiftsStore(storage: storageB);
      final inboxB = InboxController(storage: storageB);

      final syncB = WalletStateBundleSyncService(
        storage: storageB,
        network: V2Network.testnet,
        serverConfig: serverConfigB,
      );
      final result = await syncB.importPairingPayload(
        wire,
        contactsModel: contactsB,
        txNotesStore: notesB,
        customerProfileStore: profileB,
        pendingGiftsStore: giftsB,
        inboxController: inboxB,
      );

      expect(result.summary.isLegacyJson, isFalse);
      expect(result.summary.hasSeed, isTrue);
      expect(result.decoded.bundle.seed, equals(seed));
      expect(result.summary.contactsMerged, 1);
      expect(result.summary.txNotesMerged, 1);
      expect(result.summary.pendingGiftsMerged, 1);
      expect(result.summary.blockedSendersAdded, 1);
      expect(result.summary.customerProfileUpdated, isTrue);
      expect(result.summary.preferencesUpdated, isTrue);
      expect(result.summary.recipeVaultUpdated, isTrue);

      // Both Alice (imported) and Bob Local (existing) exist on Device B.
      expect(contactsB.contacts, hasLength(2));
      final alice = contactsB.contacts.firstWhere((c) => c.name == 'Alice');
      expect(alice.note, 'Coffee buddy');
      expect(notesB.noteFor('aa' * 32), 'Rent payment');
      expect(notesB.tagFor('aa' * 32), 'Expense');
      expect(profileB.profile?.name, 'Jane Doe');
      expect(giftsB.records.single.refundKeyIndex, 3);
      expect(giftsB.records.single.amountAtoms, BigInt.from(500000));
      expect(inboxB.isSenderBlocked('txpi1qspammer123'), isTrue);
      expect(serverConfigB.origin, 'https://custom.wallet.example');
    });

    test('merge by ID + updatedAtUnixMs never overwrites newer local entries', () async {
      final aliceAddress = fixtureKey(3).address(V2Network.testnet).encode();
      final storage = MemoryStorage({});
      final contacts = ContactsModel(
        storage: storage,
        network: V2Network.testnet,
      );
      await contacts.load();
      await contacts.save(
        name: 'Alice Newer Local',
        address: aliceAddress,
        note: 'Latest note',
        updatedAtUnixMs: 2000,
      );
      final aliceId = contacts.contacts.single.id;

      final notes = TxNotesStore(storage: storage);
      await notes.load();
      await notes.setAnnotation(
        'cc' * 32,
        note: 'Newer local tx note',
        tag: 'Income',
        updatedAtUnixMs: 2000,
      );

      final sync = WalletStateBundleSyncService(
        storage: storage,
        network: V2Network.testnet,
        serverConfig: VaseServerConfig(storage: storage),
      );

      // Older incoming bundle (timestamp 1000) must NOT overwrite timestamp 2000.
      final olderBundle = WalletStateBundle(
        contacts: [
          ContactRecord(
            id: aliceId,
            name: 'Alice Stale',
            addresses: [aliceAddress],
            notes: 'Stale note',
            updatedAtUnixMs: 1000,
          ),
        ],
        txNotes: [
          TxNoteRecord(
            txid: 'cc' * 32,
            note: 'Stale tx note',
            tags: const ['Expense'],
            updatedAtUnixMs: 1000,
          ),
        ],
      );
      final staleSummary = await sync.importBundle(
        olderBundle,
        contactsModel: contacts,
        txNotesStore: notes,
      );
      expect(staleSummary.contactsMerged, 0);
      expect(staleSummary.txNotesMerged, 0);
      expect(contacts.contacts.single.name, 'Alice Newer Local');
      expect(notes.noteFor('cc' * 32), 'Newer local tx note');

      // Newer incoming bundle (timestamp 3000) DOES update timestamp 2000.
      final newerBundle = WalletStateBundle(
        contacts: [
          ContactRecord(
            id: aliceId,
            name: 'Alice Updated',
            addresses: [aliceAddress],
            notes: 'Updated note',
            updatedAtUnixMs: 3000,
          ),
        ],
        txNotes: [
          TxNoteRecord(
            txid: 'cc' * 32,
            note: 'Updated tx note',
            tags: const ['Gift'],
            updatedAtUnixMs: 3000,
          ),
        ],
      );
      final freshSummary = await sync.importBundle(
        newerBundle,
        contactsModel: contacts,
        txNotesStore: notes,
      );
      expect(freshSummary.contactsMerged, 1);
      expect(freshSummary.txNotesMerged, 1);
      expect(contacts.contacts.single.name, 'Alice Updated');
      expect(notes.noteFor('cc' * 32), 'Updated tx note');
      expect(notes.tagFor('cc' * 32), 'Gift');
    });

    test('imports legacy JSON pairing payload seamlessly', () async {
      final addr = fixtureKey(4).address(V2Network.testnet).encode();
      final seedHex = HEX.encode(List<int>.generate(32, (i) => 0x20 + i));
      final legacyBytes = Uint8List.fromList(
        utf8.encode(
          jsonEncode({
            'format': legacyVasePairingBundleFormat,
            'version': 1,
            'exportedAtMs': 1765300050000,
            'checkpoint': 'lotus-public-testnet-2',
            'seedHex': seedHex,
            'contacts': {addr: 'Legacy Alice'},
            'shippingProfile': {
              'name': 'Legacy Jane',
              'email': 'legacy@lotus.net',
            },
          }),
        ),
      );

      final storage = MemoryStorage({});
      final contacts = ContactsModel(
        storage: storage,
        network: V2Network.testnet,
      );
      final profile = CustomerProfileStore(storage: storage);
      final sync = WalletStateBundleSyncService(
        storage: storage,
        network: V2Network.testnet,
        serverConfig: VaseServerConfig(storage: storage),
      );

      final result = await sync.importPairingPayload(
        legacyBytes,
        contactsModel: contacts,
        customerProfileStore: profile,
      );
      expect(result.summary.isLegacyJson, isTrue);
      expect(result.summary.hasSeed, isTrue);
      expect(HEX.encode(result.decoded.bundle.seed), seedHex);
      expect(contacts.contacts.single.name, 'Legacy Alice');
      expect(profile.profile?.name, 'Legacy Jane');
    });
  });
}
