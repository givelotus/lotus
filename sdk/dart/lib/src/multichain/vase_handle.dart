/// Client verification and resolution for signed Vase @handle records.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:pointycastle/digests/sha256.dart';

import '../../publickey.dart';
import '../../signature.dart';
import 'payment_code.dart';

final _secp256k1Order = BigInt.parse(
  'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
  radix: 16,
);
final _handlePattern = RegExp(r'^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$');

class VaseHandleRecord {
  final String handle;
  final String paymentCode;
  final String publicKeyHex;
  final String sequence;
  final String timestamp;
  final String signatureHex;

  LotusPaymentCode get decodedPaymentCode =>
      decodeLotusPaymentCodeAddress(network, paymentCode);
  LotusPaymentCodeNetwork get network => _network;

  /// Network is provided by the verified resolver; not serialized by the API.
  final LotusPaymentCodeNetwork _network;

  factory VaseHandleRecord._verified(
    Map<String, Object?> json,
    LotusPaymentCodeNetwork network,
  ) => VaseHandleRecord._(
    handle: json['handle'] as String,
    paymentCode: json['payment_code'] as String,
    publicKeyHex: json['pubkey_hex'] as String,
    sequence: _decimal(json['seq'], 'seq'),
    timestamp: _decimal(json['timestamp'], 'timestamp'),
    signatureHex: json['signature_hex'] as String,
    network: network,
  );

  const VaseHandleRecord._({
    required this.handle,
    required this.paymentCode,
    required this.publicKeyHex,
    required this.sequence,
    required this.timestamp,
    required this.signatureHex,
    required LotusPaymentCodeNetwork network,
  }) : _network = network;
}

Future<VaseHandleRecord> resolveVaseHandle(
  String apiBase,
  String requestedHandle,
  LotusPaymentCodeNetwork network, {
  http.Client? client,
  Duration timeout = const Duration(seconds: 10),
}) async {
  final handle = requestedHandle.startsWith('@')
      ? requestedHandle.substring(1)
      : requestedHandle;
  if (!_handlePattern.hasMatch(handle)) {
    throw const FormatException('Invalid Vase handle');
  }
  final base = Uri.parse(apiBase.endsWith('/') ? apiBase : '$apiBase/');
  if (!{'http', 'https'}.contains(base.scheme) ||
      base.host.isEmpty ||
      base.userInfo.isNotEmpty ||
      base.hasQuery ||
      base.hasFragment) {
    throw ArgumentError.value(apiBase, 'apiBase', 'Expected HTTP(S) base URL');
  }
  final ownsClient = client == null;
  final httpClient = client ?? http.Client();
  try {
    final response = await httpClient
        .get(base.resolve('/v1/handles/$handle'))
        .timeout(timeout);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError(
        'Vase handle lookup failed: HTTP ${response.statusCode}',
      );
    }
    if (response.bodyBytes.length > 4096) {
      throw const FormatException('Vase handle record is too large');
    }
    final decoded = jsonDecode(utf8.decode(response.bodyBytes));
    if (decoded is! Map) throw const FormatException('Invalid handle record');
    final json = Map<String, Object?>.from(decoded);
    final raw = json['handle'];
    if (raw != handle ||
        json['payment_code'] is! String ||
        json['pubkey_hex'] is! String ||
        json['signature_hex'] is! String) {
      throw const FormatException('Handle record does not match the request');
    }
    final record = VaseHandleRecord._verified(json, network);
    final pubHex = record.publicKeyHex;
    final signatureHex = record.signatureHex;
    if (!RegExp(r'^(?:02|03)[0-9a-fA-F]{64}$').hasMatch(pubHex) ||
        !RegExp(
          r'^(?:[0-9a-fA-F]{128}|[0-9a-fA-F]{18,144})$',
        ).hasMatch(signatureHex)) {
      throw const FormatException('Invalid handle signature encoding');
    }
    final message = utf8.encode(
      'vase-handle/1\n${record.handle}\n${record.paymentCode}\n${record.sequence}\n${record.timestamp}',
    );
    final digest = SHA256Digest().process(Uint8List.fromList(message));
    final pub = BCHPublicKey.fromHex(pubHex);
    final bytes = HEX.decode(signatureHex);
    final Uint8List der;
    if (bytes.length == 64) {
      final r = _bigInt(bytes.sublist(0, 32));
      final s = _bigInt(bytes.sublist(32));
      if (r <= BigInt.zero ||
          r >= _secp256k1Order ||
          s <= BigInt.zero ||
          s >= _secp256k1Order) {
        throw const FormatException('Handle signature scalar out of range');
      }
      der = Uint8List.fromList(BCHSignature.fromECParams(r, s).toDER()!);
    } else {
      der = Uint8List.fromList(bytes);
    }
    if (!BCHSignature.isTxDER('${HEX.encode(der)}01')) {
      throw const FormatException('Noncanonical handle signature');
    }
    final verifier = BCHSignature.fromDER(HEX.encode(der), publicKey: pub);
    if (!verifier.verify(HEX.encode(digest))) {
      throw const FormatException('Invalid Vase handle signature');
    }
    // Verify-before-parse: decode payment_code only after signature verification.
    final decodedCode = record.decodedPaymentCode;
    if (decodedCode.scanPublicKey.length != 32) {
      throw const FormatException('Invalid payment code');
    }
    return record;
  } finally {
    if (ownsClient) httpClient.close();
  }
}

BigInt _bigInt(List<int> bytes) =>
    bytes.fold(BigInt.zero, (value, byte) => (value << 8) | BigInt.from(byte));

String _decimal(Object? value, String field) {
  final text = value.toString();
  if (!RegExp(r'^(0|[1-9][0-9]*)$').hasMatch(text)) {
    throw FormatException('Invalid handle $field');
  }
  return text;
}
