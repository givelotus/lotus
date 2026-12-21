import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCodeNetwork, decodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/wallet/storage/secure_storage.dart';

/// Current Lotus contacts. Earlier contacts remain in their original store.
const contactsStorageKey = 'vase_contacts_v2';

// The earlier schema used this label for regtest. Preserve its stored records.
String _recordNetwork(V2Network network) =>
    network == V2Network.testnet ? 'testnet' : 'mainnet';

/// Returns `true` when [text] is a valid reusable Lotus Payment Code for [network].
bool isPaymentCodeContact(String text, {V2Network? network}) {
  final value = text.trim();
  if (value.isEmpty || value.contains('?')) return false;
  try {
    decodeLotusPaymentCodeAddress(
      LotusPaymentCodeNetwork.forNetwork(network ?? constants.activeNetwork),
      value,
    );
    return true;
  } on FormatException {
    return false;
  } on UnsupportedError {
    // No payment codes on a network without a configured genesis.
    return false;
  }
}

/// A current Lotus contact address, reusable Payment Code, or an amount-free payment URI.
String contactAddress(String text, {V2Network? network}) {
  network ??= constants.activeNetwork;
  final value = text.trim();
  if (value.contains('?')) {
    throw const FormatException(
      'Expected a contact address without parameters',
    );
  }
  final stripped = value.toLowerCase().startsWith('lotus:')
      ? value.substring(6).trim()
      : value;
  if (isPaymentCodeContact(stripped, network: network)) {
    return stripped;
  }
  try {
    return parseV2PaymentUri(value, network: network).address.encode();
  } on V2AddressException {
    throw const FormatException('Expected a valid Lotus contact address');
  }
}

class WalletContact {
  const WalletContact({
    required this.id,
    required this.name,
    required this.address,
    this.deviceContactId,
    this.note,
    this.updatedAtUnixMs = 0,
  });
  final String id, name, address;
  final String? deviceContactId;
  final String? note;
  final int updatedAtUnixMs;

  bool isPaymentCode({V2Network? network}) =>
      isPaymentCodeContact(address, network: network);

  Map<String, Object?> toJson({V2Network? network}) => {
    'id': id,
    'name': name,
    'addresses': [
      {
        'chain': 'XPI',
        'network': _recordNetwork(network ?? constants.activeNetwork),
        'address': address,
      },
    ],
    if (deviceContactId != null) 'deviceContactId': deviceContactId,
    if (note != null && note!.trim().isNotEmpty) 'note': note!.trim(),
    if (updatedAtUnixMs > 0) 'updatedAtUnixMs': updatedAtUnixMs,
  };

  factory WalletContact.fromJson(Object? value, {V2Network? network}) {
    if (value is! Map<String, dynamic> ||
        value['id'] is! String ||
        value['name'] is! String ||
        value['addresses'] is! List ||
        value['deviceContactId'] != null &&
            value['deviceContactId'] is! String ||
        value['note'] != null && value['note'] is! String ||
        value['updatedAtUnixMs'] != null && value['updatedAtUnixMs'] is! num) {
      throw const FormatException('Invalid contact record');
    }
    final addresses = value['addresses'] as List;
    if (addresses.length != 1 ||
        addresses.first is! Map ||
        addresses.first['chain'] != 'XPI' ||
        addresses.first['network'] !=
            _recordNetwork(network ?? constants.activeNetwork)) {
      throw const FormatException('Unsupported contact address');
    }
    final id = value['id'] as String, name = value['name'] as String;
    if (id.isEmpty || name.trim().isEmpty || name.length > 120) {
      throw const FormatException('Invalid contact identity');
    }
    final rawNote = (value['note'] as String?)?.trim();
    final updatedAtRaw = value['updatedAtUnixMs'];
    return WalletContact(
      id: id,
      name: name,
      address: contactAddress(
        addresses.first['address'] as String,
        network: network,
      ),
      deviceContactId: value['deviceContactId'] as String?,
      note: (rawNote != null && rawNote.isNotEmpty) ? rawNote : null,
      updatedAtUnixMs: updatedAtRaw is num ? updatedAtRaw.toInt() : 0,
    );
  }
}

/// App-owned identities; phone links are optional, never wallet/key identifiers.
class ContactsModel extends ChangeNotifier {
  ContactsModel({this._storage = walletSecureStorage, V2Network? network})
    : network = network ?? constants.activeNetwork;
  final FlutterSecureStorage _storage;
  final V2Network network;
  String get _storageKey => switch (network) {
    V2Network.mainnet => '${contactsStorageKey}_mainnet',
    V2Network.testnet => '${contactsStorageKey}_public_testnet',
    V2Network.regtest => contactsStorageKey,
  };
  List<WalletContact> _contacts = [];
  List<WalletContact> get contacts => List.unmodifiable(_contacts);
  bool loaded = false, unavailable = false, busy = false;
  bool _disposed = false;
  Future<void>? _loading;

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  Future<void> load() => _loading ??= _load();
  Future<void> _load() async {
    try {
      final raw = await _storage.read(key: _storageKey);
      final parsed = raw == null ? <WalletContact>[] : _decode(raw);
      _contacts = parsed;
      unavailable = false;
      loaded = true;
    } catch (_) {
      // A read/format failure must never overwrite the existing address book.
      unavailable = true;
      loaded = false;
    } finally {
      _loading = null;
      _notify();
    }
  }

  List<WalletContact> _decode(String raw) {
    final value = jsonDecode(raw);
    if (value is! Map ||
        value['version'] != 1 ||
        value['contacts'] is! List ||
        (value['contacts'] as List).length > 10000) {
      throw const FormatException('Invalid contacts');
    }
    final records = (value['contacts'] as List)
        .map((record) => WalletContact.fromJson(record, network: network))
        .toList();
    if (records.map((c) => c.id).toSet().length != records.length) {
      throw const FormatException('Duplicate contact identity');
    }
    return records;
  }

  Future<void> save({
    String? id,
    required String name,
    required String address,
    String? deviceContactId,
    String? note,
    int? updatedAtUnixMs,
  }) async {
    final cleanName = name.trim();
    if (cleanName.isEmpty || cleanName.length > 120) {
      throw const FormatException('Enter a name of up to 120 characters');
    }
    final cleanAddress = contactAddress(address, network: network);
    final trimmedNote = note?.trim();
    final cleanNote = (trimmedNote != null && trimmedNote.isNotEmpty)
        ? trimmedNote
        : null;
    final random = Random.secure();
    final contactId =
        id ??
        List.generate(
          16,
          (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
        ).join();
    if (id != null && !_contacts.any((c) => c.id == id)) {
      throw StateError('Contact missing');
    }
    final updated = WalletContact(
      id: contactId,
      name: cleanName,
      address: cleanAddress,
      deviceContactId: deviceContactId,
      note: cleanNote,
      updatedAtUnixMs:
          updatedAtUnixMs ?? DateTime.now().toUtc().millisecondsSinceEpoch,
    );
    await _write([..._contacts.where((c) => c.id != contactId), updated]);
  }

  /// Merges [incoming] contacts by `id` (or normalized address for legacy
  /// imports) + `updatedAtUnixMs`, keeping newer local entries untouched.
  /// Returns the number of contacts added or updated.
  Future<int> mergeRecords(Iterable<WalletContact> incoming) async {
    if (!loaded) await load();
    if (!loaded || unavailable || _disposed) {
      throw StateError('Contacts unavailable');
    }
    final byId = <String, WalletContact>{for (final c in _contacts) c.id: c};
    final idByAddress = <String, String>{
      for (final c in _contacts) c.address.toLowerCase(): c.id,
    };
    var changed = 0;

    for (final candidate in incoming) {
      final cleanName = candidate.name.trim();
      if (cleanName.isEmpty || cleanName.length > 120) continue;
      final String cleanAddress;
      try {
        cleanAddress = contactAddress(candidate.address, network: network);
      } on FormatException {
        continue;
      }
      final trimmedNote = candidate.note?.trim();
      final cleanNote = (trimmedNote != null && trimmedNote.isNotEmpty)
          ? trimmedNote
          : null;

      final existingById = byId[candidate.id];
      final existingIdForAddr = idByAddress[cleanAddress.toLowerCase()];
      final existing =
          existingById ??
          (existingIdForAddr != null ? byId[existingIdForAddr] : null);

      if (existing != null) {
        if (candidate.updatedAtUnixMs > existing.updatedAtUnixMs) {
          final merged = WalletContact(
            id: existing.id,
            name: cleanName,
            address: cleanAddress,
            deviceContactId:
                candidate.deviceContactId ?? existing.deviceContactId,
            note: cleanNote ?? existing.note,
            updatedAtUnixMs: candidate.updatedAtUnixMs,
          );
          byId[existing.id] = merged;
          idByAddress[cleanAddress.toLowerCase()] = existing.id;
          changed++;
        }
      } else {
        final normalizedId = candidate.id.trim().isNotEmpty
            ? candidate.id.trim()
            : 'paired:${cleanAddress.toLowerCase()}';
        final created = WalletContact(
          id: normalizedId,
          name: cleanName,
          address: cleanAddress,
          deviceContactId: candidate.deviceContactId,
          note: cleanNote,
          updatedAtUnixMs: candidate.updatedAtUnixMs,
        );
        byId[normalizedId] = created;
        idByAddress[cleanAddress.toLowerCase()] = normalizedId;
        changed++;
      }
    }

    if (changed > 0) {
      await _write(byId.values.toList());
    }
    return changed;
  }

  Future<void> remove(String id) =>
      _write(_contacts.where((c) => c.id != id).toList());
  Future<void> _write(List<WalletContact> records) async {
    if (!loaded || unavailable || busy || _disposed) {
      throw StateError('Contacts unavailable');
    }
    if (records.length > 10000) throw StateError('Contact capacity reached');
    busy = true;
    _notify();
    try {
      records.sort(
        (a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()),
      );
      await _storage.write(
        key: _storageKey,
        value: jsonEncode({
          'version': 1,
          'contacts': records.map((c) => c.toJson(network: network)).toList(),
        }),
      );
      _contacts = records;
    } finally {
      busy = false;
      _notify();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
