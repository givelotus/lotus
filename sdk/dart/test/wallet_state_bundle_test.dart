import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/wallet_state_bundle.dart';
import 'package:test/test.dart';

void main() {
  group('WalletStateBundle proto3 codec', () {
    test('round-trips every message and field cleanly', () {
      final seed = Uint8List.fromList(List<int>.generate(32, (i) => i + 1));
      final refundPrivkey = Uint8List.fromList(
        List<int>.generate(32, (i) => 0xaa ^ i),
      );
      final recipeVault = Uint8List.fromList(
        utf8.encode(
          '{"version":1,"alg":"AES-256-GCM","iv":"abc","ciphertext":"xyz"}',
        ),
      );

      final original = WalletStateBundle(
        schemaVersion: 1,
        minReaderVersion: 1,
        seed: seed,
        contacts: <ContactRecord>[
          ContactRecord(
            id: 'contact-alice',
            name: 'Alice',
            paymentCode: 'txpi1qalicepaymentcode',
            addresses: const <String>['txpi1qaddr1', 'txpi1qaddr2'],
            notes: 'Coffee friend',
            updatedAtUnixMs: 1765300000123,
          ),
          ContactRecord(
            id: 'contact-bob',
            name: 'Bob',
            addresses: const <String>['txpi1qbob'],
            updatedAtUnixMs: 1765300000456,
          ),
        ],
        txNotes: <TxNoteRecord>[
          TxNoteRecord(
            txid: 'aa' * 32,
            note: 'Lunch split',
            tags: const <String>['Expense', 'Food'],
            updatedAtUnixMs: 1765300001000,
          ),
        ],
        customerProfile: const CustomerProfile(
          name: 'Jane Doe',
          email: 'jane@lotus.net',
          phone: '+1-555-0100',
          shippingLine1: '123 Lotus Way',
          shippingLine2: 'Suite 4B',
          shippingCity: 'San Francisco',
          shippingRegion: 'CA',
          shippingPostalCode: '94107',
          shippingCountry: 'US',
        ),
        pendingGifts: <PendingGiftBundleRecord>[
          PendingGiftBundleRecord(
            claimId: 'claim-123',
            txid: 'bb' * 32,
            vout: 1,
            amountAtoms: BigInt.parse('1234567890123456'),
            refundHeight: 987654,
            refundPrivkey: refundPrivkey,
            theme: 'birthday',
            note: 'Happy Birthday!',
            deleteToken: 'del-tok-99',
            createdAtUnixMs: 1765300002000,
          ),
        ],
        blockedSenders: const <String>['txpi1qspammer1', 'txpi1qspammer2'],
        preferences: const WalletPreferences(
          activeNetwork: 'lotus-public-testnet-2',
          displayUnit: 'XPI',
          customServerUrl: 'https://wallet.lotus.net',
        ),
        encryptedRecipeVault: recipeVault,
        exportedAtUnixMs: 1765300005000,
      );

      final encoded = original.toBuffer();
      final decoded = WalletStateBundle.fromBuffer(encoded);
      expect(decoded, equals(original));
      expect(decoded.toBuffer(), equals(encoded));
    });

    test('matches exact proto3 field numbers and wire types on the wire', () {
      // Minimal canonical vector:
      // field 1 (uint32 schema_version = 1):       08 01
      // field 2 (uint32 min_reader_version = 1):   10 01
      // field 3 (bytes seed = [0xde, 0xad]):       1a 02 de ad
      // field 8 (string blocked_senders = "x"):    42 01 78
      // field 11 (int64 exported_at_unix_ms = 5):  58 05
      final bundle = WalletStateBundle(
        schemaVersion: 1,
        minReaderVersion: 1,
        seed: Uint8List.fromList(const <int>[0xde, 0xad]),
        blockedSenders: const <String>['x'],
        exportedAtUnixMs: 5,
      );
      expect(HEX.encode(bundle.toBuffer()), '080110011a02dead4201785805');
    });

    test('gracefully skips unknown field #99 across all wire types', () {
      final base = WalletStateBundle(
        schemaVersion: 1,
        minReaderVersion: 1,
        seed: Uint8List.fromList(List<int>.filled(32, 7)),
        exportedAtUnixMs: 1700000000000,
      );

      // Field #99 tags:
      // varint (wire 0):        (99 << 3) | 0 = 792 = 0x98 0x06
      // fixed64 (wire 1):       (99 << 3) | 1 = 793 = 0x99 0x06
      // length-delim (wire 2):  (99 << 3) | 2 = 794 = 0x9a 0x06
      // fixed32 (wire 5):       (99 << 3) | 5 = 797 = 0x9d 0x06
      final unknownFields = <int>[
        // #99 varint = 42
        0x98, 0x06, 42,
        // #99 fixed64 = 8 bytes
        0x99, 0x06, 1, 2, 3, 4, 5, 6, 7, 8,
        // #99 length-delimited = "future"
        0x9a, 0x06, 6, ...utf8.encode('future'),
        // #99 fixed32 = 4 bytes
        0x9d, 0x06, 9, 10, 11, 12,
      ];

      final withUnknown = Uint8List.fromList(<int>[
        ...base.toBuffer(),
        ...unknownFields,
      ]);

      final decoded = WalletStateBundle.fromBuffer(withUnknown);
      expect(decoded, equals(base));
    });

    test('rejects min_reader_version > 1 with explicit version exception', () {
      final futureBundle = WalletStateBundle(
        schemaVersion: 2,
        minReaderVersion: 2,
      );
      final wire = futureBundle.toBuffer();

      expect(
        () => WalletStateBundle.fromBuffer(wire),
        throwsA(
          isA<UnsupportedWalletStateBundleVersionException>()
              .having((e) => e.minReaderVersion, 'minReaderVersion', 2)
              .having((e) => e.maxSupportedVersion, 'maxSupportedVersion', 1),
        ),
      );
    });
  });

  group('Device Pairing VSB\\x01 framing & legacy JSON fallback', () {
    test('encodes and decodes VSB\\x01 protobuf payload', () {
      final bundle = WalletStateBundle(
        seed: Uint8List.fromList(List<int>.generate(32, (i) => i)),
        contacts: <ContactRecord>[
          ContactRecord(
            id: 'c1',
            name: 'Satoshi',
            addresses: const <String>['txpi1qsatoshi'],
            notes: 'Genesis',
            updatedAtUnixMs: 1765300012345,
          ),
        ],
        exportedAtUnixMs: 1765300012345,
      );

      final framed = encodeVasePairingPayload(bundle);
      expect(framed.sublist(0, 4), equals(<int>[0x56, 0x53, 0x42, 0x01]));
      expect(hasVaseStateBundleMagic(framed), isTrue);

      final decoded = decodeVasePairingPayload(framed);
      expect(decoded.isLegacyJson, isFalse);
      expect(decoded.bundle, equals(bundle));
    });

    test('falls back seamlessly to legacy JSON pairing payload', () {
      final seedHex = List<int>.generate(
        32,
        (i) => 0x10 + i,
      ).map((b) => b.toRadixString(16).padLeft(2, '0')).join();
      final legacyJson = jsonEncode(<String, Object?>{
        'format': legacyVasePairingBundleFormat,
        'version': 1,
        'exportedAtMs': 1765300099999,
        'checkpoint': 'lotus-public-testnet-2',
        'seedHex': seedHex,
        'contacts': <String, String>{'txpi1qalice': 'Alice'},
        'shippingProfile': <String, String>{
          'name': 'Jane Doe',
          'email': 'jane@lotus.net',
          'addressLine1': '123 Lotus Way',
          'city': 'Austin',
          'country': 'US',
        },
        'passwordRecipesVault': <String, Object?>{
          'version': 1,
          'domain': 'lotus-password-recipes/v1',
          'alg': 'AES-256-GCM',
          'iv': 'testiv',
          'ciphertext': 'testct',
        },
      });

      final raw = Uint8List.fromList(utf8.encode(legacyJson));
      expect(hasVaseStateBundleMagic(raw), isFalse);

      final decoded = decodeVasePairingPayload(raw);
      expect(decoded.isLegacyJson, isTrue);
      expect(decoded.legacyCheckpoint, 'lotus-public-testnet-2');
      expect(HEX.encode(decoded.bundle.seed), seedHex);
      expect(decoded.bundle.contacts, hasLength(1));
      expect(decoded.bundle.contacts.first.name, 'Alice');
      expect(decoded.bundle.contacts.first.addresses, const ['txpi1qalice']);
      expect(decoded.bundle.customerProfile?.name, 'Jane Doe');
      expect(decoded.bundle.customerProfile?.shippingLine1, '123 Lotus Way');
      expect(
        decoded.bundle.preferences?.activeNetwork,
        'lotus-public-testnet-2',
      );
      expect(decoded.bundle.encryptedRecipeVault, isNotEmpty);
    });

    test(
      'decodes Vase PWA nested shippingAddress object in legacy JSON pairing payload',
      () {
        final seedHex = List<int>.generate(
          32,
          (i) => 0x20 + i,
        ).map((b) => b.toRadixString(16).padLeft(2, '0')).join();
        final legacyJson = jsonEncode(<String, Object?>{
          'format': legacyVasePairingBundleFormat,
          'version': 1,
          'exportedAtMs': 1765300099999,
          'checkpoint': 'lotus-public-testnet-2',
          'seedHex': seedHex,
          'shippingProfile': <String, Object?>{
            'name': 'Alice Lotus',
            'email': 'alice@lotus.net',
            'phone': '+1-555-0199',
            'shippingAddress': <String, String>{
              'line1': '100 Lotus Way',
              'line2': 'Suite 404',
              'city': 'Austin',
              'region': 'TX',
              'postalCode': '78701',
              'country': 'US',
            },
          },
        });

        final decoded = decodeVasePairingPayload(
          Uint8List.fromList(utf8.encode(legacyJson)),
        );
        expect(decoded.isLegacyJson, isTrue);
        final profile = decoded.bundle.customerProfile;
        expect(profile, isNotNull);
        expect(profile!.name, 'Alice Lotus');
        expect(profile.email, 'alice@lotus.net');
        expect(profile.phone, '+1-555-0199');
        expect(profile.shippingLine1, '100 Lotus Way');
        expect(profile.shippingLine2, 'Suite 404');
        expect(profile.shippingCity, 'Austin');
        expect(profile.shippingRegion, 'TX');
        expect(profile.shippingPostalCode, '78701');
        expect(profile.shippingCountry, 'US');
      },
    );

    test('rejects unknown header bytes', () {
      expect(
        () => decodeVasePairingPayload(
          Uint8List.fromList(<int>[0x00, 0x01, 0x02, 0x03]),
        ),
        throwsFormatException,
      );
      expect(
        () => decodeVasePairingPayload(Uint8List(0)),
        throwsFormatException,
      );
    });
  });

  group(
    'Cross-language golden vectors (docs/lotus/vectors/wallet-state-bundle-v1.json)',
    () {
      final vectorFile = File(
        '../../docs/lotus/vectors/wallet-state-bundle-v1.json',
      );
      final root =
          jsonDecode(vectorFile.readAsStringSync()) as Map<String, dynamic>;
      final vectors = (root['vectors'] as List).cast<Map<String, dynamic>>();

      Map<String, dynamic> vectorNamed(String name) =>
          vectors.firstWhere((v) => v['name'] == name);

      test(
        'full_bundle_roundtrip matches protoc/TS golden bytes byte-for-byte',
        () {
          final v = vectorNamed('full_bundle_roundtrip');
          final protobufHex = v['protobufHex'] as String;
          final framedHex = v['framedHex'] as String;
          final expected = v['bundle'] as Map<String, dynamic>;

          final rawProto = Uint8List.fromList(HEX.decode(protobufHex));
          final decoded = WalletStateBundle.fromBuffer(rawProto);

          expect(decoded.schemaVersion, expected['schema_version']);
          expect(decoded.minReaderVersion, expected['min_reader_version']);
          expect(HEX.encode(decoded.seed), expected['seed_hex']);
          expect(decoded.exportedAtUnixMs, expected['exported_at_unix_ms']);
          expect(
            HEX.encode(decoded.encryptedRecipeVault),
            expected['encrypted_recipe_vault_hex'],
          );

          final expectedContacts = expected['contacts'] as List;
          expect(decoded.contacts, hasLength(expectedContacts.length));
          final c0 = decoded.contacts.first;
          final ec0 = expectedContacts.first as Map<String, dynamic>;
          expect(c0.id, ec0['id']);
          expect(c0.name, ec0['name']);
          expect(c0.paymentCode, ec0['payment_code']);
          expect(c0.addresses, ec0['addresses']);
          expect(c0.notes, ec0['notes']);
          expect(c0.updatedAtUnixMs, ec0['updated_at_unix_ms']);

          final expectedNotes = expected['tx_notes'] as List;
          expect(decoded.txNotes, hasLength(expectedNotes.length));
          final n0 = decoded.txNotes.first;
          final en0 = expectedNotes.first as Map<String, dynamic>;
          expect(n0.txid, en0['txid']);
          expect(n0.note, en0['note']);
          expect(n0.tags, en0['tags']);
          expect(n0.updatedAtUnixMs, en0['updated_at_unix_ms']);

          final ep = expected['customer_profile'] as Map<String, dynamic>;
          expect(decoded.customerProfile?.name, ep['name']);
          expect(decoded.customerProfile?.email, ep['email']);
          expect(decoded.customerProfile?.phone, ep['phone']);
          expect(decoded.customerProfile?.shippingLine1, ep['shipping_line1']);
          expect(decoded.customerProfile?.shippingLine2, ep['shipping_line2']);
          expect(decoded.customerProfile?.shippingCity, ep['shipping_city']);
          expect(
            decoded.customerProfile?.shippingRegion,
            ep['shipping_region'],
          );
          expect(
            decoded.customerProfile?.shippingPostalCode,
            ep['shipping_postal_code'],
          );
          expect(
            decoded.customerProfile?.shippingCountry,
            ep['shipping_country'],
          );

          final expectedGifts = expected['pending_gifts'] as List;
          expect(decoded.pendingGifts, hasLength(expectedGifts.length));
          final g0 = decoded.pendingGifts.first;
          final eg0 = expectedGifts.first as Map<String, dynamic>;
          expect(g0.claimId, eg0['claim_id']);
          expect(g0.txid, eg0['txid']);
          expect(g0.vout, eg0['vout']);
          expect(g0.amountAtoms, BigInt.parse(eg0['amount_atoms'] as String));
          expect(g0.refundHeight, eg0['refund_height']);
          expect(HEX.encode(g0.refundPrivkey), eg0['refund_privkey_hex']);
          expect(g0.theme, eg0['theme']);
          expect(g0.note, eg0['note']);
          expect(g0.deleteToken, eg0['delete_token']);
          expect(g0.createdAtUnixMs, eg0['created_at_unix_ms']);

          expect(decoded.blockedSenders, expected['blocked_senders']);

          final eprefs = expected['preferences'] as Map<String, dynamic>;
          expect(decoded.preferences?.activeNetwork, eprefs['active_network']);
          expect(decoded.preferences?.displayUnit, eprefs['display_unit']);
          expect(
            decoded.preferences?.customServerUrl,
            eprefs['custom_server_url'],
          );

          // Byte-for-byte re-encode parity with protoc / @bufbuild/protobuf.
          expect(HEX.encode(decoded.toBuffer()), protobufHex);
          expect(HEX.encode(encodeVasePairingPayload(decoded)), framedHex);

          // Decode via VSB\x01 framed pairing payload.
          final framedDecoded = decodeVasePairingPayload(
            Uint8List.fromList(HEX.decode(framedHex)),
          );
          expect(framedDecoded.isLegacyJson, isFalse);
          expect(framedDecoded.bundle, equals(decoded));
        },
      );

      test('unknown_field_99_skip skips fields #99 and #100 cleanly', () {
        final v = vectorNamed('unknown_field_99_skip');
        final raw = Uint8List.fromList(HEX.decode(v['protobufHex'] as String));
        final expected = v['bundle'] as Map<String, dynamic>;

        final decoded = WalletStateBundle.fromBuffer(raw);
        expect(decoded.schemaVersion, expected['schema_version']);
        expect(decoded.minReaderVersion, expected['min_reader_version']);
        expect(decoded.exportedAtUnixMs, expected['exported_at_unix_ms']);
      });

      test('min_reader_version_2_reject rejects version 2 bundle', () {
        final v = vectorNamed('min_reader_version_2_reject');
        final raw = Uint8List.fromList(HEX.decode(v['protobufHex'] as String));

        expect(
          () => WalletStateBundle.fromBuffer(raw),
          throwsA(
            isA<UnsupportedWalletStateBundleVersionException>()
                .having((e) => e.minReaderVersion, 'minReaderVersion', 2)
                .having((e) => e.maxSupportedVersion, 'maxSupportedVersion', 1),
          ),
        );
      });
    },
  );
}
