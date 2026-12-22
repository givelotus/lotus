import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';
import 'package:lotus_dart/bip39/bip39.dart';
import 'package:lotus_dart/codex32.dart';
import 'package:lotus_dart/v2.dart' show lotusAccountPath, v2AccountPath;
import 'package:vase/crypto/recovery_code.dart' as lrc;

const _rootPrefix = 'vase-frank-root-v1:';
const _seedPrefix = 'vase-bip32-seed-v1:';

bool isMnemonicMaterial(String value) =>
    !value.startsWith(_rootPrefix) && !value.startsWith(_seedPrefix);

String _hex(Uint8List value) =>
    value.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
Uint8List _unhex(String value, int length) {
  if (value.length != length * 2 || !RegExp(r'^[0-9a-f]+$').hasMatch(value)) {
    throw const FormatException('Invalid wallet recovery material');
  }
  return Uint8List.fromList([
    for (var i = 0; i < value.length; i += 2)
      int.parse(value.substring(i, i + 2), radix: 16),
  ]);
}

/// The BIP32 seed for [material]. A 32-byte root is the seed itself, as in
/// Vase Web, so a root restored from either wallet derives the same keys.
/// Existing mnemonic wallets keep their original BIP39 derivation unchanged.
Uint8List walletSeedBytes(String material, String passphrase) {
  if (material.startsWith(_rootPrefix)) {
    if (passphrase.isNotEmpty) {
      throw const FormatException('Unexpected passphrase');
    }
    return _unhex(material.substring(_rootPrefix.length), 32);
  }
  if (material.startsWith(_seedPrefix)) {
    if (passphrase.isNotEmpty) {
      throw const FormatException('Unexpected passphrase');
    }
    return _unhex(material.substring(_seedPrefix.length), 64);
  }
  // Do not normalize persisted phrases or passphrases. Import UI validates words.
  return Mnemonic().toSeed(material, passphrase);
}

/// The BIP32 account path for [material]: [lotusAccountPath] for a 32-byte
/// root, as in Vase Web; mnemonic and 64-byte seed wallets keep
/// [v2AccountPath], the path they have always used.
String walletAccountPath(String material) =>
    material.startsWith(_rootPrefix) ? lotusAccountPath : v2AccountPath;

String materialFromShares(List<String> shares) {
  final recovered = recoverFrankBackup(shares);
  try {
    return '${recovered.format == RecoverySecretFormat.root ? _rootPrefix : _seedPrefix}${_hex(recovered.bytes)}';
  } finally {
    recovered.destroy();
  }
}

Uint8List secureRecoveryRandom(int length) {
  final random = Random.secure();
  return Uint8List.fromList(List.generate(length, (_) => random.nextInt(256)));
}

List<String> backupWalletMaterial(
  String material,
  String passphrase, {
  int threshold = 2,
  int shareCount = 3,
  BackupRandomBytes randomBytes = secureRecoveryRandom,
}) {
  Uint8List secret;
  RecoverySecretFormat format;
  if (material.startsWith(_rootPrefix)) {
    secret = _unhex(material.substring(_rootPrefix.length), 32);
    format = RecoverySecretFormat.root;
  } else {
    secret = walletSeedBytes(material, passphrase);
    format = RecoverySecretFormat.historical;
  }
  try {
    return exportRecoveryShares(
      format: format,
      secret: secret,
      threshold: threshold,
      shareCount: shareCount,
      randomBytes: randomBytes,
    );
  } finally {
    secret.fillRange(0, secret.length, 0);
  }
}

/// Encodes the active wallet material as a single Lotus Recovery Code (LRC-1) (`ms10vase...`).
String encodeWalletRecoveryCode(String material, String passphrase) {
  final secret = material.startsWith(_rootPrefix)
      ? _unhex(material.substring(_rootPrefix.length), 32)
      : walletSeedBytes(material, passphrase);
  try {
    return lrc.encodeRecoveryCode(
      threshold: 0,
      identifier: lrc.vaseRecoveryIdentifier,
      index: lrc.recoveryCodeSecretIndex,
      secret: secret,
    );
  } finally {
    secret.fillRange(0, secret.length, 0);
  }
}

/// Encodes the active wallet material as `k`-of-`n` Lotus Recovery Shares (LRC-1).
List<String> encodeWalletRecoveryShares(
  String material,
  String passphrase, {
  int threshold = 2,
  int shareCount = 3,
  String? identifier,
  BackupRandomBytes randomBytes = secureRecoveryRandom,
}) {
  final secret = material.startsWith(_rootPrefix)
      ? _unhex(material.substring(_rootPrefix.length), 32)
      : walletSeedBytes(material, passphrase);
  try {
    final groupId =
        identifier ?? lrc.generateRecoveryIdentifier(randomBytes: randomBytes);
    return lrc.splitRecoveryShares(
      threshold: threshold,
      identifier: groupId,
      indices: lrc.recoveryCodeShareIndices.sublist(0, shareCount),
      secret: secret,
      randomBytes: randomBytes,
    );
  } finally {
    secret.fillRange(0, secret.length, 0);
  }
}

/// Decodes either a single Lotus Recovery Code (LRC-1) (`ms10...`) or a pool of
/// Lotus Recovery Shares (LRC-1) (`ms12...`..`ms19...`), supporting multiple
/// split generations and extra shares while failing closed on conflicting wallets.
String materialFromRecoveryInput(String input) {
  final tokens =
      input.trim().split(RegExp(r'\s+')).where((t) => t.isNotEmpty).toList();
  if (tokens.isEmpty) {
    throw const FormatException('Enter a valid Lotus recovery code or shares');
  }
  final recovered = lrc.recoverRecoverySharesFromPool(tokens);
  try {
    final secret = recovered.secret;
    if (secret.length == 32) {
      return '$_rootPrefix${_hex(secret)}';
    }
    if (secret.length == 64) {
      return '$_seedPrefix${_hex(secret)}';
    }
    throw const FormatException('Unsupported Lotus recovery wallet secret length');
  } finally {
    recovered.secret.fillRange(0, recovered.secret.length, 0);
    recovered.payloadSymbols.fillRange(0, recovered.payloadSymbols.length, 0);
  }
}

String encodeWalletMaterial(String material, String passphrase) =>
    jsonEncode({'version': 1, 'material': material, 'passphrase': passphrase});

({String material, String passphrase}) decodeWalletMaterial(String encoded) {
  final value = jsonDecode(encoded);
  if (value is! Map ||
      value['version'] != 1 ||
      value['material'] is! String ||
      value['passphrase'] is! String ||
      (value['material'] as String).isEmpty) {
    throw const FormatException('Invalid stored wallet material');
  }
  return (
    material: value['material'] as String,
    passphrase: value['passphrase'] as String,
  );
}
