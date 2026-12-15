/// Canonical `proto3` `lotus.vase.v1.WalletStateBundle` codec and `"VSB\x01"`
/// Device Pairing payload framing with legacy JSON fallback.
///
/// Field numbers and wire types match `proto/vase/wallet_state_bundle.proto`
/// identically across Dart Vase and Vase PWA (`@lotus/sync-pairing`).
/// Browser-safe: no `dart:io`.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:collection/collection.dart';
import 'package:hex/hex.dart';

/// Current supported `WalletStateBundle` schema version.
const int walletStateBundleCurrentVersion = 1;

/// 4-byte magic prefix (`"VSB\x01"`) for protobuf-encoded Device Pairing
/// payloads. Receivers fall back to legacy JSON when the payload starts with
/// `'{'` (`0x7b`).
const List<int> vaseStateBundleMagic = <int>[0x56, 0x53, 0x42, 0x01];

/// Legacy JSON pairing bundle format identifier produced by older Vase builds.
const String legacyVasePairingBundleFormat = 'vase-device-pairing-bundle/1';

/// Thrown when decoding a [WalletStateBundle] whose `min_reader_version`
/// exceeds [walletStateBundleCurrentVersion].
class UnsupportedWalletStateBundleVersionException implements Exception {
  const UnsupportedWalletStateBundleVersionException({
    required this.minReaderVersion,
    required this.maxSupportedVersion,
  });

  final int minReaderVersion;
  final int maxSupportedVersion;

  @override
  String toString() =>
      'WalletStateBundle requires reader version $minReaderVersion, '
      'but this client only supports up to version $maxSupportedVersion.';
}

/// Result of decoding a Device Pairing payload (either `"VSB\x01"` protobuf
/// or legacy JSON).
class DecodedPairingPayload {
  const DecodedPairingPayload({
    required this.bundle,
    required this.isLegacyJson,
    this.legacyCheckpoint,
  });

  final WalletStateBundle bundle;
  final bool isLegacyJson;
  final String? legacyCheckpoint;
}

/// `lotus.vase.v1.WalletStateBundle`
class WalletStateBundle {
  WalletStateBundle({
    this.schemaVersion = walletStateBundleCurrentVersion,
    this.minReaderVersion = walletStateBundleCurrentVersion,
    Uint8List? seed,
    List<ContactRecord> contacts = const <ContactRecord>[],
    List<TxNoteRecord> txNotes = const <TxNoteRecord>[],
    this.customerProfile,
    List<PendingGiftBundleRecord> pendingGifts =
        const <PendingGiftBundleRecord>[],
    List<String> blockedSenders = const <String>[],
    this.preferences,
    Uint8List? encryptedRecipeVault,
    this.exportedAtUnixMs = 0,
  }) : seed = seed ?? Uint8List(0),
       contacts = List<ContactRecord>.unmodifiable(contacts),
       txNotes = List<TxNoteRecord>.unmodifiable(txNotes),
       pendingGifts = List<PendingGiftBundleRecord>.unmodifiable(pendingGifts),
       blockedSenders = List<String>.unmodifiable(blockedSenders),
       encryptedRecipeVault = encryptedRecipeVault ?? Uint8List(0);

  /// Field 1: `uint32 schema_version`
  final int schemaVersion;

  /// Field 2: `uint32 min_reader_version`
  final int minReaderVersion;

  /// Field 3: `bytes seed` (32-byte master seed for Device Pairing; optional in
  /// Cloud Backup `StateCiphertext`).
  final Uint8List seed;

  /// Field 4: `repeated ContactRecord contacts`
  final List<ContactRecord> contacts;

  /// Field 5: `repeated TxNoteRecord tx_notes`
  final List<TxNoteRecord> txNotes;

  /// Field 6: `CustomerProfile customer_profile`
  final CustomerProfile? customerProfile;

  /// Field 7: `repeated PendingGiftRecord pending_gifts`
  final List<PendingGiftBundleRecord> pendingGifts;

  /// Field 8: `repeated string blocked_senders`
  final List<String> blockedSenders;

  /// Field 9: `WalletPreferences preferences`
  final WalletPreferences? preferences;

  /// Field 10: `bytes encrypted_recipe_vault`
  final Uint8List encryptedRecipeVault;

  /// Field 11: `int64 exported_at_unix_ms`
  final int exportedAtUnixMs;

  /// Encodes this bundle to canonical `proto3` wire bytes.
  Uint8List toBuffer() {
    final w = _ProtoWriter();
    w.writeUint32(1, schemaVersion);
    w.writeUint32(2, minReaderVersion);
    w.writeBytes(3, seed);
    for (final c in contacts) {
      w.writeMessage(4, c.toBuffer());
    }
    for (final n in txNotes) {
      w.writeMessage(5, n.toBuffer());
    }
    if (customerProfile != null && !customerProfile!.isEmpty) {
      w.writeMessage(6, customerProfile!.toBuffer());
    }
    for (final g in pendingGifts) {
      w.writeMessage(7, g.toBuffer());
    }
    for (final s in blockedSenders) {
      w.writeRepeatedString(8, s);
    }
    if (preferences != null && !preferences!.isEmpty) {
      w.writeMessage(9, preferences!.toBuffer());
    }
    w.writeBytes(10, encryptedRecipeVault);
    w.writeInt64(11, exportedAtUnixMs);
    return w.toBytes();
  }

  /// Decodes a `proto3` `WalletStateBundle`, skipping any unknown fields
  /// gracefully and rejecting `min_reader_version > 1`.
  factory WalletStateBundle.fromBuffer(Uint8List bytes) {
    final r = _ProtoReader(bytes);
    var schemaVersion = 0;
    var minReaderVersion = 0;
    var seed = Uint8List(0);
    final contacts = <ContactRecord>[];
    final txNotes = <TxNoteRecord>[];
    CustomerProfile? customerProfile;
    final pendingGifts = <PendingGiftBundleRecord>[];
    final blockedSenders = <String>[];
    WalletPreferences? preferences;
    var encryptedRecipeVault = Uint8List(0);
    var exportedAtUnixMs = 0;

    while (!r.isAtEnd) {
      final tag = r.readTag();
      final fieldNumber = tag.fieldNumber;
      final wireType = tag.wireType;
      switch (fieldNumber) {
        case 1:
          r.expectWireType(wireType, _wireVarint, fieldNumber);
          schemaVersion = r.readUint32();
        case 2:
          r.expectWireType(wireType, _wireVarint, fieldNumber);
          minReaderVersion = r.readUint32();
        case 3:
          r.expectWireType(wireType, _wireLengthDelimited, fieldNumber);
          seed = r.readBytes();
        case 4:
          r.expectWireType(wireType, _wireLengthDelimited, fieldNumber);
          contacts.add(ContactRecord.fromBuffer(r.readBytes()));
        case 5:
          r.expectWireType(wireType, _wireLengthDelimited, fieldNumber);
          txNotes.add(TxNoteRecord.fromBuffer(r.readBytes()));
        case 6:
          r.expectWireType(wireType, _wireLengthDelimited, fieldNumber);
          customerProfile = CustomerProfile.fromBuffer(r.readBytes());
        case 7:
          r.expectWireType(wireType, _wireLengthDelimited, fieldNumber);
          pendingGifts.add(PendingGiftBundleRecord.fromBuffer(r.readBytes()));
        case 8:
          r.expectWireType(wireType, _wireLengthDelimited, fieldNumber);
          blockedSenders.add(r.readString());
        case 9:
          r.expectWireType(wireType, _wireLengthDelimited, fieldNumber);
          preferences = WalletPreferences.fromBuffer(r.readBytes());
        case 10:
          r.expectWireType(wireType, _wireLengthDelimited, fieldNumber);
          encryptedRecipeVault = r.readBytes();
        case 11:
          r.expectWireType(wireType, _wireVarint, fieldNumber);
          exportedAtUnixMs = r.readInt64();
        default:
          r.skipField(wireType);
      }
    }

    if (minReaderVersion > walletStateBundleCurrentVersion) {
      throw UnsupportedWalletStateBundleVersionException(
        minReaderVersion: minReaderVersion,
        maxSupportedVersion: walletStateBundleCurrentVersion,
      );
    }

    return WalletStateBundle(
      schemaVersion: schemaVersion,
      minReaderVersion: minReaderVersion,
      seed: seed,
      contacts: contacts,
      txNotes: txNotes,
      customerProfile: customerProfile,
      pendingGifts: pendingGifts,
      blockedSenders: blockedSenders,
      preferences: preferences,
      encryptedRecipeVault: encryptedRecipeVault,
      exportedAtUnixMs: exportedAtUnixMs,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is WalletStateBundle &&
      other.schemaVersion == schemaVersion &&
      other.minReaderVersion == minReaderVersion &&
      const ListEquality<int>().equals(other.seed, seed) &&
      const ListEquality<ContactRecord>().equals(other.contacts, contacts) &&
      const ListEquality<TxNoteRecord>().equals(other.txNotes, txNotes) &&
      other.customerProfile == customerProfile &&
      const ListEquality<PendingGiftBundleRecord>().equals(
        other.pendingGifts,
        pendingGifts,
      ) &&
      const ListEquality<String>().equals(
        other.blockedSenders,
        blockedSenders,
      ) &&
      other.preferences == preferences &&
      const ListEquality<int>().equals(
        other.encryptedRecipeVault,
        encryptedRecipeVault,
      ) &&
      other.exportedAtUnixMs == exportedAtUnixMs;

  @override
  int get hashCode => Object.hash(
    schemaVersion,
    minReaderVersion,
    const ListEquality<int>().hash(seed),
    const ListEquality<ContactRecord>().hash(contacts),
    const ListEquality<TxNoteRecord>().hash(txNotes),
    customerProfile,
    const ListEquality<PendingGiftBundleRecord>().hash(pendingGifts),
    const ListEquality<String>().hash(blockedSenders),
    preferences,
    const ListEquality<int>().hash(encryptedRecipeVault),
    exportedAtUnixMs,
  );
}

/// `lotus.vase.v1.ContactRecord`
class ContactRecord {
  ContactRecord({
    this.id = '',
    this.name = '',
    this.paymentCode = '',
    List<String> addresses = const <String>[],
    this.notes = '',
    this.updatedAtUnixMs = 0,
  }) : addresses = List<String>.unmodifiable(addresses);

  /// Field 1: `string id`
  final String id;

  /// Field 2: `string name`
  final String name;

  /// Field 3: `string payment_code`
  final String paymentCode;

  /// Field 4: `repeated string addresses`
  final List<String> addresses;

  /// Field 5: `string notes`
  final String notes;

  /// Field 6: `int64 updated_at_unix_ms`
  final int updatedAtUnixMs;

  Uint8List toBuffer() {
    final w = _ProtoWriter();
    w.writeString(1, id);
    w.writeString(2, name);
    w.writeString(3, paymentCode);
    for (final addr in addresses) {
      w.writeRepeatedString(4, addr);
    }
    w.writeString(5, notes);
    w.writeInt64(6, updatedAtUnixMs);
    return w.toBytes();
  }

  factory ContactRecord.fromBuffer(Uint8List bytes) {
    final r = _ProtoReader(bytes);
    var id = '';
    var name = '';
    var paymentCode = '';
    final addresses = <String>[];
    var notes = '';
    var updatedAtUnixMs = 0;

    while (!r.isAtEnd) {
      final tag = r.readTag();
      switch (tag.fieldNumber) {
        case 1:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 1);
          id = r.readString();
        case 2:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 2);
          name = r.readString();
        case 3:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 3);
          paymentCode = r.readString();
        case 4:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 4);
          addresses.add(r.readString());
        case 5:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 5);
          notes = r.readString();
        case 6:
          r.expectWireType(tag.wireType, _wireVarint, 6);
          updatedAtUnixMs = r.readInt64();
        default:
          r.skipField(tag.wireType);
      }
    }

    return ContactRecord(
      id: id,
      name: name,
      paymentCode: paymentCode,
      addresses: addresses,
      notes: notes,
      updatedAtUnixMs: updatedAtUnixMs,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is ContactRecord &&
      other.id == id &&
      other.name == name &&
      other.paymentCode == paymentCode &&
      const ListEquality<String>().equals(other.addresses, addresses) &&
      other.notes == notes &&
      other.updatedAtUnixMs == updatedAtUnixMs;

  @override
  int get hashCode => Object.hash(
    id,
    name,
    paymentCode,
    const ListEquality<String>().hash(addresses),
    notes,
    updatedAtUnixMs,
  );
}

/// `lotus.vase.v1.TxNoteRecord`
class TxNoteRecord {
  TxNoteRecord({
    this.txid = '',
    this.note = '',
    List<String> tags = const <String>[],
    this.updatedAtUnixMs = 0,
  }) : tags = List<String>.unmodifiable(tags);

  /// Field 1: `string txid`
  final String txid;

  /// Field 2: `string note`
  final String note;

  /// Field 3: `repeated string tags`
  final List<String> tags;

  /// Field 4: `int64 updated_at_unix_ms`
  final int updatedAtUnixMs;

  Uint8List toBuffer() {
    final w = _ProtoWriter();
    w.writeString(1, txid);
    w.writeString(2, note);
    for (final tag in tags) {
      w.writeRepeatedString(3, tag);
    }
    w.writeInt64(4, updatedAtUnixMs);
    return w.toBytes();
  }

  factory TxNoteRecord.fromBuffer(Uint8List bytes) {
    final r = _ProtoReader(bytes);
    var txid = '';
    var note = '';
    final tags = <String>[];
    var updatedAtUnixMs = 0;

    while (!r.isAtEnd) {
      final tag = r.readTag();
      switch (tag.fieldNumber) {
        case 1:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 1);
          txid = r.readString();
        case 2:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 2);
          note = r.readString();
        case 3:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 3);
          tags.add(r.readString());
        case 4:
          r.expectWireType(tag.wireType, _wireVarint, 4);
          updatedAtUnixMs = r.readInt64();
        default:
          r.skipField(tag.wireType);
      }
    }

    return TxNoteRecord(
      txid: txid,
      note: note,
      tags: tags,
      updatedAtUnixMs: updatedAtUnixMs,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is TxNoteRecord &&
      other.txid == txid &&
      other.note == note &&
      const ListEquality<String>().equals(other.tags, tags) &&
      other.updatedAtUnixMs == updatedAtUnixMs;

  @override
  int get hashCode => Object.hash(
    txid,
    note,
    const ListEquality<String>().hash(tags),
    updatedAtUnixMs,
  );
}

/// `lotus.vase.v1.CustomerProfile`
class CustomerProfile {
  const CustomerProfile({
    this.name = '',
    this.email = '',
    this.phone = '',
    this.shippingLine1 = '',
    this.shippingLine2 = '',
    this.shippingCity = '',
    this.shippingRegion = '',
    this.shippingPostalCode = '',
    this.shippingCountry = '',
  });

  /// Field 1: `string name`
  final String name;

  /// Field 2: `string email`
  final String email;

  /// Field 3: `string phone`
  final String phone;

  /// Field 4: `string shipping_line1`
  final String shippingLine1;

  /// Field 5: `string shipping_line2`
  final String shippingLine2;

  /// Field 6: `string shipping_city`
  final String shippingCity;

  /// Field 7: `string shipping_region`
  final String shippingRegion;

  /// Field 8: `string shipping_postal_code`
  final String shippingPostalCode;

  /// Field 9: `string shipping_country` (ISO 3166-1 alpha-2)
  final String shippingCountry;

  bool get isEmpty =>
      name.isEmpty &&
      email.isEmpty &&
      phone.isEmpty &&
      shippingLine1.isEmpty &&
      shippingLine2.isEmpty &&
      shippingCity.isEmpty &&
      shippingRegion.isEmpty &&
      shippingPostalCode.isEmpty &&
      shippingCountry.isEmpty;

  Uint8List toBuffer() {
    final w = _ProtoWriter();
    w.writeString(1, name);
    w.writeString(2, email);
    w.writeString(3, phone);
    w.writeString(4, shippingLine1);
    w.writeString(5, shippingLine2);
    w.writeString(6, shippingCity);
    w.writeString(7, shippingRegion);
    w.writeString(8, shippingPostalCode);
    w.writeString(9, shippingCountry);
    return w.toBytes();
  }

  factory CustomerProfile.fromBuffer(Uint8List bytes) {
    final r = _ProtoReader(bytes);
    var name = '';
    var email = '';
    var phone = '';
    var shippingLine1 = '';
    var shippingLine2 = '';
    var shippingCity = '';
    var shippingRegion = '';
    var shippingPostalCode = '';
    var shippingCountry = '';

    while (!r.isAtEnd) {
      final tag = r.readTag();
      switch (tag.fieldNumber) {
        case 1:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 1);
          name = r.readString();
        case 2:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 2);
          email = r.readString();
        case 3:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 3);
          phone = r.readString();
        case 4:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 4);
          shippingLine1 = r.readString();
        case 5:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 5);
          shippingLine2 = r.readString();
        case 6:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 6);
          shippingCity = r.readString();
        case 7:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 7);
          shippingRegion = r.readString();
        case 8:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 8);
          shippingPostalCode = r.readString();
        case 9:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 9);
          shippingCountry = r.readString();
        default:
          r.skipField(tag.wireType);
      }
    }

    return CustomerProfile(
      name: name,
      email: email,
      phone: phone,
      shippingLine1: shippingLine1,
      shippingLine2: shippingLine2,
      shippingCity: shippingCity,
      shippingRegion: shippingRegion,
      shippingPostalCode: shippingPostalCode,
      shippingCountry: shippingCountry,
    );
  }

  Map<String, String> toJson() => <String, String>{
    if (name.isNotEmpty) 'name': name,
    if (email.isNotEmpty) 'email': email,
    if (phone.isNotEmpty) 'phone': phone,
    if (shippingLine1.isNotEmpty) 'shippingLine1': shippingLine1,
    if (shippingLine2.isNotEmpty) 'shippingLine2': shippingLine2,
    if (shippingCity.isNotEmpty) 'shippingCity': shippingCity,
    if (shippingRegion.isNotEmpty) 'shippingRegion': shippingRegion,
    if (shippingPostalCode.isNotEmpty) 'shippingPostalCode': shippingPostalCode,
    if (shippingCountry.isNotEmpty) 'shippingCountry': shippingCountry,
  };

  factory CustomerProfile.fromJson(Map<String, dynamic> json) {
    String strFrom(Map<Object?, Object?>? map, List<String> keys) {
      if (map == null) return '';
      for (final k in keys) {
        final v = map[k];
        if (v is String && v.trim().isNotEmpty) return v.trim();
      }
      return '';
    }

    final rawNested = json['shippingAddress'] ?? json['shipping_address'];
    final Map<Object?, Object?>? nested = rawNested is Map<Object?, Object?>
        ? rawNested
        : null;

    String addr(List<String> keys) {
      final flat = strFrom(json, keys);
      if (flat.isNotEmpty) return flat;
      return strFrom(nested, keys);
    }

    return CustomerProfile(
      name: strFrom(json, const ['name', 'fullName']),
      email: strFrom(json, const ['email']),
      phone: strFrom(json, const ['phone']),
      shippingLine1: addr(const [
        'shippingLine1',
        'shipping_line1',
        'addressLine1',
        'line1',
      ]),
      shippingLine2: addr(const [
        'shippingLine2',
        'shipping_line2',
        'addressLine2',
        'line2',
      ]),
      shippingCity: addr(const ['shippingCity', 'shipping_city', 'city']),
      shippingRegion: addr(const [
        'shippingRegion',
        'shipping_region',
        'region',
        'state',
      ]),
      shippingPostalCode: addr(const [
        'shippingPostalCode',
        'shipping_postal_code',
        'postalCode',
        'postal_code',
        'zip',
      ]),
      shippingCountry: addr(const [
        'shippingCountry',
        'shipping_country',
        'country',
      ]),
    );
  }

  @override
  bool operator ==(Object other) =>
      other is CustomerProfile &&
      other.name == name &&
      other.email == email &&
      other.phone == phone &&
      other.shippingLine1 == shippingLine1 &&
      other.shippingLine2 == shippingLine2 &&
      other.shippingCity == shippingCity &&
      other.shippingRegion == shippingRegion &&
      other.shippingPostalCode == shippingPostalCode &&
      other.shippingCountry == shippingCountry;

  @override
  int get hashCode => Object.hash(
    name,
    email,
    phone,
    shippingLine1,
    shippingLine2,
    shippingCity,
    shippingRegion,
    shippingPostalCode,
    shippingCountry,
  );
}

/// `lotus.vase.v1.PendingGiftRecord`
///
/// Named `PendingGiftBundleRecord` in Dart to avoid colliding with Vase
/// client's local UI `PendingGiftRecord` class; exported with a type alias
/// `WalletStatePendingGiftRecord` as well.
class PendingGiftBundleRecord {
  PendingGiftBundleRecord({
    this.claimId = '',
    this.txid = '',
    this.vout = 0,
    BigInt? amountAtoms,
    this.refundHeight = 0,
    Uint8List? refundPrivkey,
    this.theme = '',
    this.note = '',
    this.deleteToken = '',
    this.createdAtUnixMs = 0,
  }) : amountAtoms = amountAtoms ?? BigInt.zero,
       refundPrivkey = refundPrivkey ?? Uint8List(0);

  /// Field 1: `string claim_id`
  final String claimId;

  /// Field 2: `string txid`
  final String txid;

  /// Field 3: `uint32 vout`
  final int vout;

  /// Field 4: `uint64 amount_atoms`
  final BigInt amountAtoms;

  /// Field 5: `uint32 refund_height`
  final int refundHeight;

  /// Field 6: `bytes refund_privkey` (or encoded derivation index)
  final Uint8List refundPrivkey;

  /// Field 7: `string theme`
  final String theme;

  /// Field 8: `string note`
  final String note;

  /// Field 9: `string delete_token`
  final String deleteToken;

  /// Field 10: `int64 created_at_unix_ms`
  final int createdAtUnixMs;

  Uint8List toBuffer() {
    final w = _ProtoWriter();
    w.writeString(1, claimId);
    w.writeString(2, txid);
    w.writeUint32(3, vout);
    w.writeUint64(4, amountAtoms);
    w.writeUint32(5, refundHeight);
    w.writeBytes(6, refundPrivkey);
    w.writeString(7, theme);
    w.writeString(8, note);
    w.writeString(9, deleteToken);
    w.writeInt64(10, createdAtUnixMs);
    return w.toBytes();
  }

  factory PendingGiftBundleRecord.fromBuffer(Uint8List bytes) {
    final r = _ProtoReader(bytes);
    var claimId = '';
    var txid = '';
    var vout = 0;
    var amountAtoms = BigInt.zero;
    var refundHeight = 0;
    var refundPrivkey = Uint8List(0);
    var theme = '';
    var note = '';
    var deleteToken = '';
    var createdAtUnixMs = 0;

    while (!r.isAtEnd) {
      final tag = r.readTag();
      switch (tag.fieldNumber) {
        case 1:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 1);
          claimId = r.readString();
        case 2:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 2);
          txid = r.readString();
        case 3:
          r.expectWireType(tag.wireType, _wireVarint, 3);
          vout = r.readUint32();
        case 4:
          r.expectWireType(tag.wireType, _wireVarint, 4);
          amountAtoms = r.readUint64();
        case 5:
          r.expectWireType(tag.wireType, _wireVarint, 5);
          refundHeight = r.readUint32();
        case 6:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 6);
          refundPrivkey = r.readBytes();
        case 7:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 7);
          theme = r.readString();
        case 8:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 8);
          note = r.readString();
        case 9:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 9);
          deleteToken = r.readString();
        case 10:
          r.expectWireType(tag.wireType, _wireVarint, 10);
          createdAtUnixMs = r.readInt64();
        default:
          r.skipField(tag.wireType);
      }
    }

    return PendingGiftBundleRecord(
      claimId: claimId,
      txid: txid,
      vout: vout,
      amountAtoms: amountAtoms,
      refundHeight: refundHeight,
      refundPrivkey: refundPrivkey,
      theme: theme,
      note: note,
      deleteToken: deleteToken,
      createdAtUnixMs: createdAtUnixMs,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is PendingGiftBundleRecord &&
      other.claimId == claimId &&
      other.txid == txid &&
      other.vout == vout &&
      other.amountAtoms == amountAtoms &&
      other.refundHeight == refundHeight &&
      const ListEquality<int>().equals(other.refundPrivkey, refundPrivkey) &&
      other.theme == theme &&
      other.note == note &&
      other.deleteToken == deleteToken &&
      other.createdAtUnixMs == createdAtUnixMs;

  @override
  int get hashCode => Object.hash(
    claimId,
    txid,
    vout,
    amountAtoms,
    refundHeight,
    const ListEquality<int>().hash(refundPrivkey),
    theme,
    note,
    deleteToken,
    createdAtUnixMs,
  );
}

/// Alias matching the proto message name `PendingGiftRecord`.
typedef WalletStatePendingGiftRecord = PendingGiftBundleRecord;

/// `lotus.vase.v1.WalletPreferences`
class WalletPreferences {
  const WalletPreferences({
    this.activeNetwork = '',
    this.displayUnit = '',
    this.customServerUrl = '',
  });

  /// Field 1: `string active_network` (e.g. `"lotus-public-testnet-2"`)
  final String activeNetwork;

  /// Field 2: `string display_unit` (`"XPI"` | `"AVU"` | `"USD"`)
  final String displayUnit;

  /// Field 3: `string custom_server_url` (empty = default `https://wallet.lotus.net`)
  final String customServerUrl;

  bool get isEmpty =>
      activeNetwork.isEmpty && displayUnit.isEmpty && customServerUrl.isEmpty;

  Uint8List toBuffer() {
    final w = _ProtoWriter();
    w.writeString(1, activeNetwork);
    w.writeString(2, displayUnit);
    w.writeString(3, customServerUrl);
    return w.toBytes();
  }

  factory WalletPreferences.fromBuffer(Uint8List bytes) {
    final r = _ProtoReader(bytes);
    var activeNetwork = '';
    var displayUnit = '';
    var customServerUrl = '';

    while (!r.isAtEnd) {
      final tag = r.readTag();
      switch (tag.fieldNumber) {
        case 1:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 1);
          activeNetwork = r.readString();
        case 2:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 2);
          displayUnit = r.readString();
        case 3:
          r.expectWireType(tag.wireType, _wireLengthDelimited, 3);
          customServerUrl = r.readString();
        default:
          r.skipField(tag.wireType);
      }
    }

    return WalletPreferences(
      activeNetwork: activeNetwork,
      displayUnit: displayUnit,
      customServerUrl: customServerUrl,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is WalletPreferences &&
      other.activeNetwork == activeNetwork &&
      other.displayUnit == displayUnit &&
      other.customServerUrl == customServerUrl;

  @override
  int get hashCode => Object.hash(activeNetwork, displayUnit, customServerUrl);
}

// ---------------------------------------------------------------------------
// Device Pairing `"VSB\x01"` framing + legacy JSON fallback

/// Encodes [bundle] with the 4-byte `"VSB\x01"` (`0x56 0x53 0x42 0x01`)
/// Device Pairing magic header.
Uint8List encodeVasePairingPayload(WalletStateBundle bundle) {
  final protoBytes = bundle.toBuffer();
  final out = Uint8List(vaseStateBundleMagic.length + protoBytes.length);
  out.setRange(0, vaseStateBundleMagic.length, vaseStateBundleMagic);
  out.setRange(vaseStateBundleMagic.length, out.length, protoBytes);
  return out;
}

/// Returns `true` when [bytes] starts with the `"VSB\x01"` protobuf pairing
/// magic header.
bool hasVaseStateBundleMagic(Uint8List bytes) {
  if (bytes.length < vaseStateBundleMagic.length) return false;
  for (var i = 0; i < vaseStateBundleMagic.length; i++) {
    if (bytes[i] != vaseStateBundleMagic[i]) return false;
  }
  return true;
}

/// Decodes a Device Pairing payload:
/// - Prefix `"VSB\x01"` (`0x56 0x53 0x42 0x01`) → `WalletStateBundle` protobuf.
/// - Leading `'{'` (`0x7b`, ignoring leading ASCII whitespace) → legacy JSON
///   pairing bundle (`{ seedHex, contacts, shippingProfile, passwordRecipesVault }`).
DecodedPairingPayload decodeVasePairingPayload(Uint8List bytes) {
  if (bytes.isEmpty) {
    throw const FormatException('Pairing payload is empty.');
  }
  if (hasVaseStateBundleMagic(bytes)) {
    final protoBytes = Uint8List.sublistView(
      bytes,
      vaseStateBundleMagic.length,
    );
    return DecodedPairingPayload(
      bundle: WalletStateBundle.fromBuffer(protoBytes),
      isLegacyJson: false,
    );
  }

  // Check for leading '{' (0x7b) after optional ASCII whitespace.
  var firstNonWs = 0;
  while (firstNonWs < bytes.length &&
      (bytes[firstNonWs] == 0x20 ||
          bytes[firstNonWs] == 0x09 ||
          bytes[firstNonWs] == 0x0a ||
          bytes[firstNonWs] == 0x0d)) {
    firstNonWs++;
  }
  if (firstNonWs < bytes.length && bytes[firstNonWs] == 0x7b) {
    return _decodeLegacyJsonPairingPayload(bytes);
  }

  throw const FormatException(
    'Unrecognized Vase pairing payload header (expected VSB\\x01 or JSON).',
  );
}

DecodedPairingPayload _decodeLegacyJsonPairingPayload(Uint8List bytes) {
  final Object? parsed;
  try {
    parsed = jsonDecode(utf8.decode(bytes));
  } on FormatException catch (e) {
    throw FormatException('Invalid legacy JSON pairing payload: ${e.message}');
  }
  if (parsed is! Map<String, dynamic>) {
    throw const FormatException(
      'Legacy pairing payload must be a JSON object.',
    );
  }

  final rawSeedHex = parsed['seedHex'];
  Uint8List seed = Uint8List(0);
  if (rawSeedHex is String && rawSeedHex.trim().isNotEmpty) {
    final normalized = rawSeedHex.trim().toLowerCase();
    if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(normalized)) {
      throw const FormatException('Legacy pairing bundle has invalid seedHex.');
    }
    seed = Uint8List.fromList(HEX.decode(normalized));
  }

  final exportedAtMs = parsed['exportedAtMs'] is num
      ? (parsed['exportedAtMs'] as num).toInt()
      : 0;
  final checkpoint = parsed['checkpoint'] is String
      ? (parsed['checkpoint'] as String).trim()
      : null;

  final contacts = <ContactRecord>[];
  final rawContacts = parsed['contacts'];
  if (rawContacts is Map) {
    for (final entry in rawContacts.entries) {
      if (entry.key is! String || entry.value is! String) continue;
      final addr = (entry.key as String).trim();
      final name = (entry.value as String).trim();
      if (addr.isEmpty || name.isEmpty) continue;
      contacts.add(
        ContactRecord(
          id: 'legacy:${addr.toLowerCase()}',
          name: name,
          addresses: <String>[addr],
          updatedAtUnixMs: exportedAtMs,
        ),
      );
    }
  }

  CustomerProfile? profile;
  final rawProfile = parsed['shippingProfile'] ?? parsed['customerProfile'];
  if (rawProfile is Map<String, dynamic>) {
    final parsedProfile = CustomerProfile.fromJson(rawProfile);
    if (!parsedProfile.isEmpty) {
      profile = parsedProfile;
    }
  }

  Uint8List recipeVaultBytes = Uint8List(0);
  final rawVault = parsed['passwordRecipesVault'];
  if (rawVault is Map<String, dynamic>) {
    recipeVaultBytes = Uint8List.fromList(utf8.encode(jsonEncode(rawVault)));
  }

  final preferences = (checkpoint != null && checkpoint.isNotEmpty)
      ? WalletPreferences(activeNetwork: checkpoint)
      : null;

  return DecodedPairingPayload(
    bundle: WalletStateBundle(
      schemaVersion: walletStateBundleCurrentVersion,
      minReaderVersion: walletStateBundleCurrentVersion,
      seed: seed,
      contacts: contacts,
      customerProfile: profile,
      preferences: preferences,
      encryptedRecipeVault: recipeVaultBytes,
      exportedAtUnixMs: exportedAtMs,
    ),
    isLegacyJson: true,
    legacyCheckpoint: checkpoint,
  );
}

// ---------------------------------------------------------------------------
// Minimal canonical proto3 wire writer & reader

const int _wireVarint = 0;
const int _wireFixed64 = 1;
const int _wireLengthDelimited = 2;
const int _wireFixed32 = 5;

class _ProtoWriter {
  final BytesBuilder _builder = BytesBuilder(copy: false);

  void writeTag(int fieldNumber, int wireType) {
    _writeVarintBigInt(BigInt.from((fieldNumber << 3) | wireType));
  }

  void writeUint32(int fieldNumber, int value) {
    if (value == 0) return;
    if (value < 0 || value > 0xffffffff) {
      throw RangeError.range(value, 0, 0xffffffff, 'uint32');
    }
    writeTag(fieldNumber, _wireVarint);
    _writeVarintBigInt(BigInt.from(value));
  }

  void writeUint64(int fieldNumber, BigInt value) {
    if (value == BigInt.zero) return;
    if (value.isNegative || value > _maxUint64) {
      throw RangeError('uint64 out of range: $value');
    }
    writeTag(fieldNumber, _wireVarint);
    _writeVarintBigInt(value);
  }

  void writeInt64(int fieldNumber, int value) {
    if (value == 0) return;
    writeTag(fieldNumber, _wireVarint);
    _writeVarintBigInt(BigInt.from(value).toUnsigned(64));
  }

  void writeString(int fieldNumber, String value) {
    if (value.isEmpty) return;
    writeRepeatedString(fieldNumber, value);
  }

  void writeRepeatedString(int fieldNumber, String value) {
    final encoded = utf8.encode(value);
    writeTag(fieldNumber, _wireLengthDelimited);
    _writeVarintBigInt(BigInt.from(encoded.length));
    _builder.add(encoded);
  }

  void writeBytes(int fieldNumber, Uint8List value) {
    if (value.isEmpty) return;
    writeTag(fieldNumber, _wireLengthDelimited);
    _writeVarintBigInt(BigInt.from(value.length));
    _builder.add(value);
  }

  void writeMessage(int fieldNumber, Uint8List encoded) {
    writeTag(fieldNumber, _wireLengthDelimited);
    _writeVarintBigInt(BigInt.from(encoded.length));
    _builder.add(encoded);
  }

  void _writeVarintBigInt(BigInt value) {
    var v = value;
    while (v >= _big128) {
      _builder.addByte(((v & _big0x7f) | _big0x80).toInt());
      v = v >> 7;
    }
    _builder.addByte(v.toInt());
  }

  Uint8List toBytes() => _builder.toBytes();
}

final BigInt _big128 = BigInt.from(128);
final BigInt _big0x7f = BigInt.from(0x7f);
final BigInt _big0x80 = BigInt.from(0x80);
final BigInt _maxUint64 = (BigInt.one << 64) - BigInt.one;

class _ProtoReader {
  _ProtoReader(this._bytes);

  final Uint8List _bytes;
  int _offset = 0;

  bool get isAtEnd => _offset >= _bytes.length;

  ({int fieldNumber, int wireType}) readTag() {
    final raw = _readVarintBigInt();
    if (raw <= BigInt.zero) {
      throw const FormatException('Invalid protobuf tag 0.');
    }
    final wireType = (raw & BigInt.from(0x07)).toInt();
    final fieldNumber = (raw >> 3).toInt();
    if (fieldNumber <= 0) {
      throw FormatException('Invalid protobuf field number: $fieldNumber');
    }
    return (fieldNumber: fieldNumber, wireType: wireType);
  }

  void expectWireType(int actual, int expected, int fieldNumber) {
    if (actual != expected) {
      throw FormatException(
        'Unexpected wire type $actual for field $fieldNumber (expected $expected).',
      );
    }
  }

  int readUint32() {
    final v = _readVarintBigInt();
    if (v.isNegative || v > BigInt.from(0xffffffff)) {
      throw FormatException('uint32 varint out of range: $v');
    }
    return v.toInt();
  }

  BigInt readUint64() => _readVarintBigInt();

  int readInt64() => _readVarintBigInt().toSigned(64).toInt();

  Uint8List readBytes() {
    final lenBig = _readVarintBigInt();
    if (lenBig.isNegative || lenBig > BigInt.from(_bytes.length - _offset)) {
      throw const FormatException('Truncated length-delimited protobuf field.');
    }
    final len = lenBig.toInt();
    final slice = Uint8List.fromList(_bytes.sublist(_offset, _offset + len));
    _offset += len;
    return slice;
  }

  String readString() => utf8.decode(readBytes());

  void skipField(int wireType) {
    switch (wireType) {
      case _wireVarint:
        _readVarintBigInt();
      case _wireFixed64:
        _advance(8);
      case _wireLengthDelimited:
        final lenBig = _readVarintBigInt();
        if (lenBig.isNegative ||
            lenBig > BigInt.from(_bytes.length - _offset)) {
          throw const FormatException(
            'Truncated unknown length-delimited field.',
          );
        }
        _advance(lenBig.toInt());
      case _wireFixed32:
        _advance(4);
      default:
        throw FormatException('Unsupported protobuf wire type: $wireType');
    }
  }

  void _advance(int count) {
    if (_offset + count > _bytes.length) {
      throw const FormatException('Truncated protobuf payload.');
    }
    _offset += count;
  }

  BigInt _readVarintBigInt() {
    var result = BigInt.zero;
    var shift = 0;
    while (true) {
      if (_offset >= _bytes.length) {
        throw const FormatException('Truncated protobuf varint.');
      }
      final byte = _bytes[_offset++];
      if (shift >= 64) {
        throw const FormatException('Protobuf varint overflow (>10 bytes).');
      }
      result |= BigInt.from(byte & 0x7f) << shift;
      if ((byte & 0x80) == 0) {
        return result & _maxUint64;
      }
      shift += 7;
    }
  }
}
