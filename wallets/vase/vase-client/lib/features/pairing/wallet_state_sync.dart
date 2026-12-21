import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:lotus_dart/wallet_state_bundle.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/gift/gift_claim_service.dart';
import 'package:vase/features/notifications/inbox_controller.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/wallet/storage/secure_storage.dart';

/// Persisted storage key for the user's optional checkout/shipping profile.
const String customerProfileStorageKey = 'vase_customer_profile_v1';

/// Persisted storage key for display unit / network preferences.
const String walletPreferencesStorageKey = 'vase_wallet_preferences_v1';

/// Persisted storage key for the seed-encrypted password recipe vault.
const String encryptedRecipeVaultStorageKey = 'vase_password_recipes_vault_v1';

/// Persisted store for the user's optional [CustomerProfile].
class CustomerProfileStore extends ChangeNotifier {
  CustomerProfileStore({FlutterSecureStorage? storage})
    : _storage = storage ?? walletSecureStorage;

  final FlutterSecureStorage _storage;
  CustomerProfile? _profile;
  bool _loaded = false;

  bool get loaded => _loaded;
  CustomerProfile? get profile => _profile;

  Future<void> load() async {
    try {
      final raw = await _storage.read(key: customerProfileStorageKey);
      if (raw != null && raw.trim().isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map<String, dynamic>) {
          final parsed = CustomerProfile.fromJson(decoded);
          _profile = parsed.isEmpty ? null : parsed;
        }
      }
    } catch (_) {
      // Ignore corrupt profile record.
    } finally {
      _loaded = true;
      notifyListeners();
    }
  }

  Future<bool> merge(CustomerProfile? incoming) async {
    if (!_loaded) await load();
    if (incoming == null || incoming.isEmpty) return false;
    final current = _profile;
    final merged = CustomerProfile(
      name: incoming.name.isNotEmpty ? incoming.name : (current?.name ?? ''),
      email: incoming.email.isNotEmpty
          ? incoming.email
          : (current?.email ?? ''),
      phone: incoming.phone.isNotEmpty
          ? incoming.phone
          : (current?.phone ?? ''),
      shippingLine1: incoming.shippingLine1.isNotEmpty
          ? incoming.shippingLine1
          : (current?.shippingLine1 ?? ''),
      shippingLine2: incoming.shippingLine2.isNotEmpty
          ? incoming.shippingLine2
          : (current?.shippingLine2 ?? ''),
      shippingCity: incoming.shippingCity.isNotEmpty
          ? incoming.shippingCity
          : (current?.shippingCity ?? ''),
      shippingRegion: incoming.shippingRegion.isNotEmpty
          ? incoming.shippingRegion
          : (current?.shippingRegion ?? ''),
      shippingPostalCode: incoming.shippingPostalCode.isNotEmpty
          ? incoming.shippingPostalCode
          : (current?.shippingPostalCode ?? ''),
      shippingCountry: incoming.shippingCountry.isNotEmpty
          ? incoming.shippingCountry
          : (current?.shippingCountry ?? ''),
    );
    if (merged == current) return false;
    _profile = merged;
    await _storage.write(
      key: customerProfileStorageKey,
      value: jsonEncode(merged.toJson()),
    );
    notifyListeners();
    return true;
  }
}

/// Summary of state imported from a [WalletStateBundle].
class WalletStateImportSummary {
  const WalletStateImportSummary({
    required this.isLegacyJson,
    required this.hasSeed,
    required this.contactsMerged,
    required this.txNotesMerged,
    required this.pendingGiftsMerged,
    required this.blockedSendersAdded,
    required this.customerProfileUpdated,
    required this.preferencesUpdated,
    required this.recipeVaultUpdated,
  });

  final bool isLegacyJson;
  final bool hasSeed;
  final int contactsMerged;
  final int txNotesMerged;
  final int pendingGiftsMerged;
  final int blockedSendersAdded;
  final bool customerProfileUpdated;
  final bool preferencesUpdated;
  final bool recipeVaultUpdated;
}

/// Exports and imports Dart Vase local wallet state using the unified `proto3`
/// [WalletStateBundle] with `"VSB\x01"` Device Pairing framing and seamless
/// legacy JSON fallback.
class WalletStateBundleSyncService {
  WalletStateBundleSyncService({
    FlutterSecureStorage? storage,
    V2Network? network,
    VaseServerConfig? serverConfig,
    DateTime Function()? clock,
  }) : _storage = storage ?? walletSecureStorage,
       network = network ?? constants.activeNetwork,
       _serverConfig = serverConfig ?? vaseServerConfig,
       _clock = clock ?? DateTime.now;

  final FlutterSecureStorage _storage;
  final V2Network network;
  final VaseServerConfig _serverConfig;
  final DateTime Function() _clock;

  /// Exports all local Vase state into a canonical [WalletStateBundle].
  Future<WalletStateBundle> exportBundle({
    Uint8List? seed,
    ContactsModel? contactsModel,
    TxNotesStore? txNotesStore,
    CustomerProfileStore? customerProfileStore,
    PendingGiftsStore? pendingGiftsStore,
    InboxController? inboxController,
    String displayUnit = 'XPI',
  }) async {
    final contacts =
        contactsModel ?? ContactsModel(storage: _storage, network: network);
    if (!contacts.loaded) await contacts.load();

    final txNotes = txNotesStore ?? TxNotesStore(storage: _storage);
    if (!txNotes.loaded) await txNotes.load();

    final profileStore =
        customerProfileStore ?? CustomerProfileStore(storage: _storage);
    if (!profileStore.loaded) await profileStore.load();

    final giftsStore = pendingGiftsStore ?? PendingGiftsStore(storage: _storage);
    if (!giftsStore.loaded) await giftsStore.load();

    final inbox = inboxController ?? InboxController(storage: _storage);
    if (!inbox.blocklistLoaded) await inbox.loadBlockedSenders();

    if (!_serverConfig.loaded) await _serverConfig.load();

    final contactRecords = <ContactRecord>[
      for (final c in contacts.contacts)
        ContactRecord(
          id: c.id,
          name: c.name,
          paymentCode: c.isPaymentCode(network: network) ? c.address : '',
          addresses: c.isPaymentCode(network: network)
              ? const <String>[]
              : <String>[c.address],
          notes: c.note ?? '',
          updatedAtUnixMs: c.updatedAtUnixMs,
        ),
    ];

    final txNoteRecords = <TxNoteRecord>[
      for (final entry in txNotes.allAnnotations.entries)
        TxNoteRecord(
          txid: entry.key,
          note: entry.value.note,
          tags: entry.value.tag.isNotEmpty
              ? <String>[entry.value.tag]
              : const <String>[],
          updatedAtUnixMs: entry.value.updatedAtUnixMs,
        ),
    ];

    final giftRecords = <PendingGiftBundleRecord>[
      for (final g in giftsStore.records)
        PendingGiftBundleRecord(
          claimId: g.shortClaimId ?? g.id,
          txid: g.txid,
          vout: g.vout,
          amountAtoms: g.amountAtoms,
          refundHeight: g.refundHeight.toInt(),
          refundPrivkey: _encodeRefundKeyIndex(g.refundKeyIndex),
          theme: g.theme,
          note: g.note,
          createdAtUnixMs: g.createdAt.toUtc().millisecondsSinceEpoch,
        ),
    ];

    final rawRecipeVault = await _storage.read(
      key: encryptedRecipeVaultStorageKey,
    );
    final recipeVaultBytes =
        (rawRecipeVault != null && rawRecipeVault.isNotEmpty)
        ? Uint8List.fromList(utf8.encode(rawRecipeVault))
        : Uint8List(0);

    final prefs = WalletPreferences(
      activeNetwork: constants.walletProfileId(network),
      displayUnit: displayUnit,
      customServerUrl: _serverConfig.isCustom
          ? _serverConfig.origin
          : '',
    );

    return WalletStateBundle(
      schemaVersion: walletStateBundleCurrentVersion,
      minReaderVersion: walletStateBundleCurrentVersion,
      seed: seed ?? Uint8List(0),
      contacts: contactRecords,
      txNotes: txNoteRecords,
      customerProfile: profileStore.profile,
      pendingGifts: giftRecords,
      blockedSenders: inbox.blockedSenders.toList()..sort(),
      preferences: prefs,
      encryptedRecipeVault: recipeVaultBytes,
      exportedAtUnixMs: _clock().toUtc().millisecondsSinceEpoch,
    );
  }

  /// Encodes [bundle] with the `"VSB\x01"` (`0x56 0x53 0x42 0x01`) protobuf
  /// Device Pairing magic header.
  Uint8List encodePairingBundle(WalletStateBundle bundle) =>
      encodeVasePairingPayload(bundle);

  /// Decodes either a `"VSB\x01"` protobuf payload or a legacy `{...}` JSON
  /// Device Pairing payload seamlessly.
  DecodedPairingPayload decodePairingBundle(Uint8List rawBytes) =>
      decodeVasePairingPayload(rawBytes);

  /// Decodes [rawBytes] (`"VSB\x01"` protobuf or legacy JSON) and merges all
  /// wallet state into Dart Vase's local stores by ID + `updatedAtUnixMs`.
  Future<({DecodedPairingPayload decoded, WalletStateImportSummary summary})>
  importPairingPayload(
    Uint8List rawBytes, {
    ContactsModel? contactsModel,
    TxNotesStore? txNotesStore,
    CustomerProfileStore? customerProfileStore,
    PendingGiftsStore? pendingGiftsStore,
    InboxController? inboxController,
  }) async {
    final decoded = decodePairingBundle(rawBytes);
    final summary = await importBundle(
      decoded.bundle,
      isLegacyJson: decoded.isLegacyJson,
      contactsModel: contactsModel,
      txNotesStore: txNotesStore,
      customerProfileStore: customerProfileStore,
      pendingGiftsStore: pendingGiftsStore,
      inboxController: inboxController,
    );
    return (decoded: decoded, summary: summary);
  }

  /// Merges [bundle] into Dart Vase's local stores without overwriting newer
  /// local entries.
  Future<WalletStateImportSummary> importBundle(
    WalletStateBundle bundle, {
    bool isLegacyJson = false,
    ContactsModel? contactsModel,
    TxNotesStore? txNotesStore,
    CustomerProfileStore? customerProfileStore,
    PendingGiftsStore? pendingGiftsStore,
    InboxController? inboxController,
  }) async {
    final contacts =
        contactsModel ?? ContactsModel(storage: _storage, network: network);
    final incomingContacts = <WalletContact>[];
    for (final c in bundle.contacts) {
      final addr = c.paymentCode.trim().isNotEmpty
          ? c.paymentCode.trim()
          : (c.addresses.isNotEmpty ? c.addresses.first.trim() : '');
      if (addr.isEmpty || c.name.trim().isEmpty) continue;
      incomingContacts.add(
        WalletContact(
          id: c.id.trim().isNotEmpty ? c.id.trim() : 'paired:${addr.toLowerCase()}',
          name: c.name.trim(),
          address: addr,
          note: c.notes.trim().isNotEmpty ? c.notes.trim() : null,
          updatedAtUnixMs: c.updatedAtUnixMs,
        ),
      );
    }
    final contactsMerged = incomingContacts.isEmpty
        ? 0
        : await contacts.mergeRecords(incomingContacts);

    final txNotes = txNotesStore ?? TxNotesStore(storage: _storage);
    final incomingNotes = <String, TxAnnotation>{};
    for (final n in bundle.txNotes) {
      if (n.txid.trim().isEmpty) continue;
      incomingNotes[n.txid.trim().toLowerCase()] = TxAnnotation(
        note: n.note,
        tag: n.tags.isNotEmpty ? n.tags.first : '',
        updatedAtUnixMs: n.updatedAtUnixMs,
      );
    }
    final txNotesMerged = incomingNotes.isEmpty
        ? 0
        : await txNotes.mergeAnnotations(incomingNotes);

    final profileStore =
        customerProfileStore ?? CustomerProfileStore(storage: _storage);
    final customerProfileUpdated = await profileStore.merge(
      bundle.customerProfile,
    );

    final giftsStore = pendingGiftsStore ?? PendingGiftsStore(storage: _storage);
    final incomingGifts = <PendingGiftRecord>[
      for (final g in bundle.pendingGifts)
        if (g.txid.trim().isNotEmpty)
          PendingGiftRecord(
            id: g.claimId.trim().isNotEmpty
                ? g.claimId.trim()
                : '${g.txid.trim().toLowerCase()}:${g.vout}',
            network: v2NetworkName(network),
            txid: g.txid.trim().toLowerCase(),
            vout: g.vout,
            amountAtoms: g.amountAtoms,
            claimPubkeyHex: '',
            refundPubkeyHex: '',
            refundKeyIndex: _decodeRefundKeyIndex(g.refundPrivkey),
            refundHeight: BigInt.from(g.refundHeight),
            policyRootHex: '',
            theme: g.theme.isNotEmpty ? g.theme : 'classic',
            note: g.note,
            shareUrl: '',
            pin: '',
            includePinInShare: false,
            createdAt: DateTime.fromMillisecondsSinceEpoch(
              g.createdAtUnixMs,
              isUtc: true,
            ),
            shortClaimId: g.claimId.trim().isNotEmpty ? g.claimId.trim() : null,
          ),
    ];
    final pendingGiftsMerged = incomingGifts.isEmpty
        ? 0
        : await giftsStore.mergeRecords(incomingGifts);

    final inbox = inboxController ?? InboxController(storage: _storage);
    final blockedSendersAdded = bundle.blockedSenders.isEmpty
        ? 0
        : await inbox.mergeBlockedSenders(bundle.blockedSenders);

    var preferencesUpdated = false;
    final prefs = bundle.preferences;
    if (prefs != null && !prefs.isEmpty) {
      if (prefs.customServerUrl.trim().isNotEmpty) {
        try {
          await _serverConfig.setOrigin(prefs.customServerUrl.trim());
          preferencesUpdated = true;
        } on FormatException {
          // Ignore invalid server URL from peer.
        }
      }
      await _storage.write(
        key: walletPreferencesStorageKey,
        value: jsonEncode(<String, Object?>{
          if (prefs.activeNetwork.isNotEmpty)
            'activeNetwork': prefs.activeNetwork,
          if (prefs.displayUnit.isNotEmpty) 'displayUnit': prefs.displayUnit,
          if (prefs.customServerUrl.isNotEmpty)
            'customServerUrl': prefs.customServerUrl,
        }),
      );
      preferencesUpdated = true;
    }

    var recipeVaultUpdated = false;
    if (bundle.encryptedRecipeVault.isNotEmpty) {
      final decodedVault = utf8.decode(
        bundle.encryptedRecipeVault,
        allowMalformed: true,
      );
      await _storage.write(
        key: encryptedRecipeVaultStorageKey,
        value: decodedVault,
      );
      recipeVaultUpdated = true;
    }

    return WalletStateImportSummary(
      isLegacyJson: isLegacyJson,
      hasSeed: bundle.seed.length == 32,
      contactsMerged: contactsMerged,
      txNotesMerged: txNotesMerged,
      pendingGiftsMerged: pendingGiftsMerged,
      blockedSendersAdded: blockedSendersAdded,
      customerProfileUpdated: customerProfileUpdated,
      preferencesUpdated: preferencesUpdated,
      recipeVaultUpdated: recipeVaultUpdated,
    );
  }
}

Uint8List _encodeRefundKeyIndex(int index) {
  final data = ByteData(4)..setUint32(0, index < 0 ? 0 : index, Endian.big);
  return data.buffer.asUint8List();
}

int _decodeRefundKeyIndex(Uint8List bytes) {
  if (bytes.length == 4) {
    return ByteData.sublistView(bytes).getUint32(0, Endian.big);
  }
  return 0;
}
