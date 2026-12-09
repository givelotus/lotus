import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';
import 'package:vase/features/passwords/password_rules.dart';

const String passwordRecipesDomain = 'lotus-password-recipes/v1';
const String _vaultHkdfInfo = '$passwordRecipesDomain|aes-256-gcm';

/// Recipe stored in the encrypted vault — intentionally stores ZERO passwords.
class PasswordRecipe {
  const PasswordRecipe({
    required this.origin,
    required this.username,
    required this.counter,
    required this.updatedAt,
    this.rules,
    this.notes,
  });

  final String origin;
  final String username;
  final int counter;
  final PasswordRules? rules;
  final String? notes;
  final String updatedAt;

  PasswordRecipe rotateCounter([String? timestamp]) {
    if (counter >= 0xffffffff) {
      throw StateError('Recipe counter cannot exceed 32-bit unsigned integer');
    }
    return PasswordRecipe(
      origin: normalizeOrigin(origin),
      username: username.trim(),
      counter: counter + 1,
      rules: rules,
      notes: notes,
      updatedAt: timestamp ?? DateTime.now().toUtc().toIso8601String(),
    );
  }

  Map<String, dynamic> toJson() {
    return <String, dynamic>{
      'origin': normalizeOrigin(origin),
      'username': username.trim(),
      'counter': counter,
      if (rules != null) 'rules': rules!.toJson(),
      if (notes != null) 'notes': notes,
      'updatedAt': updatedAt,
    };
  }

  factory PasswordRecipe.fromJson(Map<String, dynamic> json) {
    if (json.containsKey('password') && json['password'] != null) {
      throw const FormatException(
        'Password recipe vault forbids storing raw password fields',
      );
    }
    final origin = json['origin'];
    final username = json['username'];
    final counter = json['counter'];
    final updatedAt = json['updatedAt'];
    if (origin is! String || origin.trim().isEmpty) {
      throw const FormatException('Recipe origin must be non-empty');
    }
    if (username is! String) {
      throw const FormatException('Recipe username must be a string');
    }
    if (counter is! int || counter < 1 || counter > 0xffffffff) {
      throw const FormatException('Recipe counter must be a positive 32-bit integer');
    }
    if (updatedAt is! String || updatedAt.trim().isEmpty) {
      throw const FormatException('Recipe updatedAt must be a non-empty string');
    }
    final rawRules = json['rules'];
    return PasswordRecipe(
      origin: normalizeOrigin(origin),
      username: username.trim(),
      counter: counter,
      rules: rawRules is Map<String, dynamic>
          ? PasswordRules.fromJson(rawRules)
          : null,
      notes: json['notes'] as String?,
      updatedAt: updatedAt,
    );
  }
}

class EncryptedRecipeVault {
  const EncryptedRecipeVault({
    this.version = 1,
    this.domain = passwordRecipesDomain,
    this.alg = 'AES-256-GCM',
    required this.iv,
    required this.ciphertext,
  });

  final int version;
  final String domain;
  final String alg;
  final String iv;
  final String ciphertext;

  Map<String, dynamic> toJson() => <String, dynamic>{
        'version': version,
        'domain': domain,
        'alg': alg,
        'iv': iv,
        'ciphertext': ciphertext,
      };

  factory EncryptedRecipeVault.fromJson(Map<String, dynamic> json) {
    final version = json['version'];
    final domain = json['domain'];
    final alg = json['alg'];
    final iv = json['iv'];
    final ciphertext = json['ciphertext'];
    if (version != 1) {
      throw FormatException('Unsupported recipe vault version: $version');
    }
    if (domain != passwordRecipesDomain) {
      throw FormatException('Unexpected recipe vault domain: $domain');
    }
    if (alg != 'AES-256-GCM') {
      throw FormatException('Unsupported recipe vault algorithm: $alg');
    }
    if (iv is! String || ciphertext is! String) {
      throw const FormatException('Encrypted recipe vault missing iv or ciphertext');
    }
    return EncryptedRecipeVault(iv: iv, ciphertext: ciphertext);
  }
}

String _b64UrlEncode(Uint8List bytes) =>
    base64Url.encode(bytes).replaceAll('=', '');

Uint8List _b64UrlDecode(String text) {
  final padded = base64Url.normalize(text);
  return Uint8List.fromList(base64Url.decode(padded));
}

Uint8List _deriveVaultKey(Uint8List masterSeed) {
  if (masterSeed.length < 16) {
    throw ArgumentError('masterSeed must be at least 16 bytes');
  }
  final hkdf = HKDFKeyDerivator(SHA256Digest())
    ..init(
      HkdfParameters(
        masterSeed,
        32,
        Uint8List.fromList(utf8.encode(passwordRecipesDomain)),
        Uint8List.fromList(utf8.encode(_vaultHkdfInfo)),
      ),
    );
  final key = Uint8List(32);
  hkdf.deriveKey(null, 0, key, 0);
  return key;
}

/// Encrypts [recipes] into a versioned AES-256-GCM envelope wire-compatible with
/// `@lotus/passwords` (`lotus-password-recipes/v1`) and `vase-pair:v1`.
EncryptedRecipeVault encryptRecipeVault(
  Uint8List masterSeed,
  List<PasswordRecipe> recipes, {
  Uint8List? iv,
}) {
  final key = _deriveVaultKey(masterSeed);
  final nonce = iv ??
      Uint8List.fromList(
        List<int>.generate(12, (_) => Random.secure().nextInt(256)),
      );
  if (nonce.length != 12) {
    throw ArgumentError('AES-256-GCM IV must be 12 bytes');
  }

  final payload = Uint8List.fromList(
    utf8.encode(
      jsonEncode(<String, dynamic>{
        'version': 1,
        'recipes': recipes.map((r) => r.toJson()).toList(growable: false),
      }),
    ),
  );
  final aad = Uint8List.fromList(utf8.encode(passwordRecipesDomain));

  final cipher = GCMBlockCipher(AESEngine())
    ..init(
      true,
      AEADParameters<KeyParameter>(KeyParameter(key), 128, nonce, aad),
    );
  final encrypted = cipher.process(payload);

  return EncryptedRecipeVault(
    iv: _b64UrlEncode(nonce),
    ciphertext: _b64UrlEncode(encrypted),
  );
}

/// Decrypts an [EncryptedRecipeVault] using the seed-derived AES-256-GCM key.
List<PasswordRecipe> decryptRecipeVault(
  Uint8List masterSeed,
  EncryptedRecipeVault vault,
) {
  if (vault.version != 1 ||
      vault.domain != passwordRecipesDomain ||
      vault.alg != 'AES-256-GCM') {
    throw const FormatException('Invalid encrypted recipe vault metadata');
  }
  final key = _deriveVaultKey(masterSeed);
  final nonce = _b64UrlDecode(vault.iv);
  if (nonce.length != 12) {
    throw const FormatException('Encrypted recipe vault IV must be 12 bytes');
  }
  final ciphertext = _b64UrlDecode(vault.ciphertext);
  final aad = Uint8List.fromList(utf8.encode(passwordRecipesDomain));

  final cipher = GCMBlockCipher(AESEngine())
    ..init(
      false,
      AEADParameters<KeyParameter>(KeyParameter(key), 128, nonce, aad),
    );
  final plaintext = cipher.process(ciphertext);
  final parsed = jsonDecode(utf8.decode(plaintext)) as Map<String, dynamic>;
  if (parsed['version'] != 1 || parsed['recipes'] is! List) {
    throw const FormatException('Decrypted recipe vault has invalid schema');
  }
  return (parsed['recipes'] as List<dynamic>)
      .map((e) => PasswordRecipe.fromJson(e as Map<String, dynamic>))
      .toList();
}
