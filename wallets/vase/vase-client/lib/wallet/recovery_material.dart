import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';
import 'package:lotus_dart/bip39/bip39.dart';
import 'package:lotus_dart/codex32.dart';
import 'package:vase/crypto/codex32.dart' as bip93;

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

/// Existing mnemonic wallets keep their original BIP39 derivation unchanged.
Uint8List walletSeedBytes(String material, String passphrase) {
  if (material.startsWith(_rootPrefix)) {
    if (passphrase.isNotEmpty)
      throw const FormatException('Unexpected passphrase');
    final root = _unhex(material.substring(_rootPrefix.length), 32);
    try {
      return deriveFrankPaymentSeed(root);
    } finally {
      root.fillRange(0, root.length, 0);
    }
  }
  if (material.startsWith(_seedPrefix)) {
    if (passphrase.isNotEmpty)
      throw const FormatException('Unexpected passphrase');
    return _unhex(material.substring(_seedPrefix.length), 64);
  }
  // Do not normalize persisted phrases or passphrases. Import UI validates words.
  return Mnemonic().toSeed(material, passphrase);
}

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

/// Encodes the active wallet material as a single BIP-93 Codex32 Recovery Code (`ms10vase...`).
String encodeWalletRecoveryCode(String material, String passphrase) {
  final secret = material.startsWith(_rootPrefix)
      ? _unhex(material.substring(_rootPrefix.length), 32)
      : walletSeedBytes(material, passphrase);
  try {
    return bip93.encodeCodex32(
      threshold: 0,
      identifier: bip93.vaseRecoveryIdentifier,
      index: bip93.codex32SecretIndex,
      secret: secret,
    );
  } finally {
    secret.fillRange(0, secret.length, 0);
  }
}

/// Encodes the active wallet material as `k`-of-`n` BIP-93 Codex32 Shamir Recovery Shares.
List<String> encodeWalletCodex32Shares(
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
    final groupId = identifier ??
        String.fromCharCodes(
          randomBytes(4).map((b) => bip93.codex32Charset.codeUnitAt(b & 31)),
        );
    return bip93.splitCodex32(
      threshold: threshold,
      identifier: groupId,
      indices: bip93.codex32ShareIndices.sublist(0, shareCount),
      secret: secret,
      randomBytes: randomBytes,
    );
  } finally {
    secret.fillRange(0, secret.length, 0);
  }
}

/// Decodes either a single BIP-93 Codex32 Recovery Code (`ms10...`) or `k`
/// BIP-93 Shamir Recovery Shares (`ms12...`..`ms19...`) into wallet storage material.
String materialFromCodex32Input(String input) {
  final tokens =
      input.trim().split(RegExp(r'\s+')).where((t) => t.isNotEmpty).toList();
  if (tokens.isEmpty) {
    throw const FormatException('Enter a valid Codex32 recovery code or shares');
  }
  Uint8List secret;
  if (tokens.length == 1) {
    final decoded = bip93.decodeCodex32(tokens.first);
    if (decoded.threshold != 0 ||
        decoded.index != bip93.codex32SecretIndex ||
        decoded.seed == null) {
      throw const FormatException(
        'A single share cannot restore a split backup; enter all required shares',
      );
    }
    secret = decoded.seed!;
  } else {
    secret = bip93.recoverCodex32(tokens);
  }
  try {
    if (secret.length == 32) {
      return '$_rootPrefix${_hex(secret)}';
    }
    if (secret.length == 64) {
      return '$_seedPrefix${_hex(secret)}';
    }
    throw const FormatException('Unsupported Codex32 wallet secret length');
  } finally {
    secret.fillRange(0, secret.length, 0);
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
