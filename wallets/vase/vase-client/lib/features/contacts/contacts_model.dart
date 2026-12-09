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
bool isPaymentCodeContact(
  String text, {
  V2Network network = constants.v2Network,
}) {
  final value = text.trim();
  if (value.isEmpty || value.contains('?')) return false;
  final descriptor = network == V2Network.testnet
      ? LotusPaymentCodeNetwork.testnet
      : LotusPaymentCodeNetwork.regtest;
  try {
    decodeLotusPaymentCodeAddress(descriptor, value);
    return true;
  } on FormatException {
    return false;
  }
}

/// A current Lotus contact address, reusable Payment Code, or an amount-free payment URI.
String contactAddress(String text, {V2Network network = constants.v2Network}) {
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
  });
  final String id, name, address;
  final String? deviceContactId;
  final String? note;

  bool isPaymentCode({V2Network network = constants.v2Network}) =>
      isPaymentCodeContact(address, network: network);

  Map<String, Object?> toJson({V2Network network = constants.v2Network}) => {
    'id': id,
    'name': name,
    'addresses': [
      {'chain': 'XPI', 'network': _recordNetwork(network), 'address': address},
    ],
    if (deviceContactId != null) 'deviceContactId': deviceContactId,
    if (note != null && note!.trim().isNotEmpty) 'note': note!.trim(),
  };

  factory WalletContact.fromJson(
    Object? value, {
    V2Network network = constants.v2Network,
  }) {
    if (value is! Map<String, dynamic> ||
        value['id'] is! String ||
        value['name'] is! String ||
        value['addresses'] is! List ||
        value['deviceContactId'] != null &&
            value['deviceContactId'] is! String ||
        value['note'] != null && value['note'] is! String) {
      throw const FormatException('Invalid contact record');
    }
    final addresses = value['addresses'] as List;
    if (addresses.length != 1 ||
        addresses.first is! Map ||
        addresses.first['chain'] != 'XPI' ||
        addresses.first['network'] != _recordNetwork(network)) {
      throw const FormatException('Unsupported contact address');
    }
    final id = value['id'] as String, name = value['name'] as String;
    if (id.isEmpty || name.trim().isEmpty || name.length > 120) {
      throw const FormatException('Invalid contact identity');
    }
    final rawNote = (value['note'] as String?)?.trim();
    return WalletContact(
      id: id,
      name: name,
      address: contactAddress(
        addresses.first['address'] as String,
        network: network,
      ),
      deviceContactId: value['deviceContactId'] as String?,
      note: (rawNote != null && rawNote.isNotEmpty) ? rawNote : null,
    );
  }
}

/// App-owned identities; phone links are optional, never wallet/key identifiers.
class ContactsModel extends ChangeNotifier {
  ContactsModel({
    FlutterSecureStorage storage = walletSecureStorage,
    this.network = constants.v2Network,
  }) : _storage = storage;
  final FlutterSecureStorage _storage;
  final V2Network network;
  String get _storageKey => network == V2Network.testnet
      ? '${contactsStorageKey}_public_testnet'
      : contactsStorageKey;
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
    );
    await _write([..._contacts.where((c) => c.id != contactId), updated]);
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
