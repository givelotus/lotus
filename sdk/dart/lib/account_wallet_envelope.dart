/// Transport-free Vase encrypted cloud backup envelope (wire-compatible with
/// `wallets/vase-web/src/account-wallet-envelope.js` and the Go backup service).
///
/// Passwords, OPAQUE export keys, WebAuthn PRF results, master seeds, and DEKs
/// never leave the caller's device.
library;

import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/api.dart';
import 'package:pointycastle/block/aes.dart';
import 'package:pointycastle/block/modes/gcm.dart';
import 'package:pointycastle/digests/sha256.dart';
import 'package:pointycastle/key_derivators/api.dart';
import 'package:pointycastle/key_derivators/hkdf.dart';
import 'package:pointycastle/macs/hmac.dart';

import 'opaque_client.dart' show decodeBase64UrlNoPad, zeroBytes;

const int walletEnvelopeVersion = 1;
const int maxWalletEnvelopeWraps = 16;
/// Plaintext bound for the state bundle: its AES-GCM ciphertext (plaintext
/// plus a 16-byte tag) stays within the 256 KiB the backup service stores.
const int maxWalletStatePlaintextBytes = 256 * 1024 - 16;

const String wrapKindOpaque = 'opaque-export';
const String wrapKindWebAuthnPrf = 'webauthn-prf';

const String _walletIdContext = 'lotus/vase/wallet-id/v1';
const String _seedEnvelopeContext = 'lotus/vase/seed-envelope/v1';
const String _stateEnvelopeContext = 'lotus/vase/state-envelope/v1';
const String _dekWrapContext = 'lotus/vase/dek-wrap/v1';
const String _dekWrapKeyContext = 'lotus/vase/dek-wrap-key/v1';
const String _webAuthnPrfContext = 'lotus.wallet.webauthn.prf:v1';

final _uuidPattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
);
const _nilUuid = '00000000-0000-0000-0000-000000000000';
final _digestPattern = RegExp(r'^[0-9a-f]{64}$');
final _profilePattern = RegExp(r'^[a-z0-9][a-z0-9._-]{0,127}$');

const _scopeKeys = <String>[
  'AccountID',
  'WalletID',
  'ProfileID',
  'ChainID',
  'Genesis',
  'Checkpoint',
];
const _requiredEnvelopeKeys = <String>[
  'Version',
  'SeedNonce',
  'SeedCiphertext',
  'Wraps',
];
const _optionalStateKeys = <String>['StateNonce', 'StateCiphertext'];
const _wrapKeys = <String>[
  'Kind',
  'CredentialID',
  'KeyEpoch',
  'Salt',
  'Nonce',
  'Ciphertext',
];

/// Thrown when a Vase wallet envelope or scope is structurally invalid.
class InvalidWalletEnvelopeException implements Exception {
  const InvalidWalletEnvelopeException([
    this.message = 'Invalid or unsupported Vase wallet envelope.',
  ]);

  final String message;

  @override
  String toString() => 'InvalidWalletEnvelopeException: $message';
}

/// Thrown when a credential cannot decrypt a Vase wallet envelope.
class WalletEnvelopeUnlockException implements Exception {
  const WalletEnvelopeUnlockException([
    this.message =
        'Could not unlock this Vase wallet with the selected credential.',
  ]);

  final String message;

  @override
  String toString() => 'WalletEnvelopeUnlockException: $message';
}

bool _isValidUuid(Object? value) =>
    value is String && _uuidPattern.hasMatch(value) && value != _nilUuid;

bool _isValidDigest(Object? value) =>
    value is String && _digestPattern.hasMatch(value);

bool _isValidEpoch(Object? value) => value is int && value > 0;

bool _isValidKind(Object? value) =>
    value == wrapKindOpaque || value == wrapKindWebAuthnPrf;

Uint8List _requireBytes(Uint8List? value, int length) {
  if (value == null || value.length != length) {
    throw const InvalidWalletEnvelopeException();
  }
  return value;
}

String _toBase64(Uint8List bytes) => base64.encode(bytes);

Uint8List _fromBase64(String? text, int length) {
  if (text == null || text.length != ((length + 2) ~/ 3) * 4) {
    throw const InvalidWalletEnvelopeException();
  }
  Uint8List decoded;
  try {
    decoded = Uint8List.fromList(base64.decode(text));
  } catch (_) {
    throw const InvalidWalletEnvelopeException();
  }
  if (decoded.length != length || _toBase64(decoded) != text) {
    throw const InvalidWalletEnvelopeException();
  }
  return decoded;
}

Uint8List _fromBase64Range(String? text, int minLength, int maxLength) {
  if (text == null || text.isEmpty || text.length % 4 != 0) {
    throw const InvalidWalletEnvelopeException();
  }
  Uint8List decoded;
  try {
    decoded = Uint8List.fromList(base64.decode(text));
  } catch (_) {
    throw const InvalidWalletEnvelopeException();
  }
  if (decoded.length < minLength ||
      decoded.length > maxLength ||
      _toBase64(decoded) != text) {
    throw const InvalidWalletEnvelopeException();
  }
  return decoded;
}

/// Strictly decodes an 86-char unpadded base64url OPAQUE export key (64 bytes).
Uint8List decodeOpaqueExportKey(String text) {
  if (text.length != 86) {
    throw const InvalidWalletEnvelopeException();
  }
  try {
    return decodeBase64UrlNoPad(text, exactLength: 64);
  } on FormatException {
    throw const InvalidWalletEnvelopeException();
  }
}

/// Returns the versioned 32-byte WebAuthn PRF input (`SHA-256("lotus.wallet.webauthn.prf:v1")`).
Uint8List walletPrfInput() =>
    SHA256Digest().process(Uint8List.fromList(utf8.encode(_webAuthnPrfContext)));

/// Immutable network chain identity bound to a backup scope.
class WalletChainIdentity {
  const WalletChainIdentity({
    required this.profileId,
    required this.chainId,
    required this.genesis,
    required this.checkpoint,
  });

  final String profileId;
  final String chainId;
  final String genesis;
  final String checkpoint;

  bool matchesScope(WalletScope scope) =>
      scope.profileId == profileId &&
      scope.chainId == chainId &&
      scope.genesis == genesis &&
      scope.checkpoint == checkpoint;

  factory WalletChainIdentity.fromJson(Map<String, dynamic> json) {
    final profileId = json['ProfileID'] ?? json['profileId'];
    final chainId = json['ChainID'] ?? json['chainId'];
    final genesis = json['Genesis'] ?? json['genesis'];
    final checkpoint = json['Checkpoint'] ?? json['checkpoint'];
    if (profileId is! String ||
        !_profilePattern.hasMatch(profileId) ||
        !_isValidDigest(chainId) ||
        !_isValidDigest(genesis) ||
        !_isValidDigest(checkpoint)) {
      throw const InvalidWalletEnvelopeException();
    }
    return WalletChainIdentity(
      profileId: profileId,
      chainId: chainId as String,
      genesis: genesis as String,
      checkpoint: checkpoint as String,
    );
  }
}

/// Account + wallet + chain scope matching the Go backup service wire schema.
class WalletScope {
  const WalletScope({
    required this.accountId,
    required this.walletId,
    required this.profileId,
    required this.chainId,
    required this.genesis,
    required this.checkpoint,
  });

  final String accountId;
  final String walletId;
  final String profileId;
  final String chainId;
  final String genesis;
  final String checkpoint;

  List<String> get _values => <String>[
        accountId,
        walletId,
        profileId,
        chainId,
        genesis,
        checkpoint,
      ];

  Map<String, String> toJson() => <String, String>{
        'AccountID': accountId,
        'WalletID': walletId,
        'ProfileID': profileId,
        'ChainID': chainId,
        'Genesis': genesis,
        'Checkpoint': checkpoint,
      };

  factory WalletScope.fromJson(Map<String, dynamic> json) {
    if (json.length != _scopeKeys.length ||
        !_scopeKeys.every(json.containsKey)) {
      throw const InvalidWalletEnvelopeException();
    }
    final scope = WalletScope(
      accountId: json['AccountID'] is String ? json['AccountID'] as String : '',
      walletId: json['WalletID'] is String ? json['WalletID'] as String : '',
      profileId: json['ProfileID'] is String ? json['ProfileID'] as String : '',
      chainId: json['ChainID'] is String ? json['ChainID'] as String : '',
      genesis: json['Genesis'] is String ? json['Genesis'] as String : '',
      checkpoint:
          json['Checkpoint'] is String ? json['Checkpoint'] as String : '',
    );
    return validateWalletScope(scope);
  }

  @override
  bool operator ==(Object other) =>
      other is WalletScope &&
      other.accountId == accountId &&
      other.walletId == walletId &&
      other.profileId == profileId &&
      other.chainId == chainId &&
      other.genesis == genesis &&
      other.checkpoint == checkpoint;

  @override
  int get hashCode => Object.hash(
        accountId,
        walletId,
        profileId,
        chainId,
        genesis,
        checkpoint,
      );
}

/// Validates [scope] and returns it if all fields are well-formed.
WalletScope validateWalletScope(WalletScope scope) {
  if (!_isValidUuid(scope.accountId) ||
      !_isValidUuid(scope.walletId) ||
      !_profilePattern.hasMatch(scope.profileId) ||
      !_isValidDigest(scope.chainId) ||
      !_isValidDigest(scope.genesis) ||
      !_isValidDigest(scope.checkpoint)) {
    throw const InvalidWalletEnvelopeException();
  }
  return scope;
}

/// Derives the deterministic RFC 9562 UUIDv8 wallet identifier from [seed]
/// (32 bytes) and account/network context.
String deriveAccountWalletId({
  required String accountId,
  required WalletChainIdentity chain,
  required Uint8List seed,
}) {
  _requireBytes(seed, 32);
  final scope = validateWalletScope(
    WalletScope(
      accountId: accountId,
      walletId: '00000000-0000-8000-8000-000000000000',
      profileId: chain.profileId,
      chainId: chain.chainId,
      genesis: chain.genesis,
      checkpoint: chain.checkpoint,
    ),
  );
  final context = Uint8List.fromList(
    utf8.encode(
      jsonEncode(<String>[
        _walletIdContext,
        scope.accountId,
        scope.profileId,
        scope.chainId,
        scope.genesis,
        scope.checkpoint,
      ]),
    ),
  );
  final input = Uint8List.fromList(seed);
  Uint8List? digest;
  Uint8List? bytes;
  try {
    final hmac = HMac(SHA256Digest(), 64)..init(KeyParameter(input));
    digest = hmac.process(context);
    bytes = Uint8List.fromList(digest.sublist(0, 16));
    bytes[6] = (bytes[6] & 0x0f) | 0x80; // RFC 9562 UUIDv8
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-'
        '${hex.substring(12, 16)}-${hex.substring(16, 20)}-'
        '${hex.substring(20)}';
  } finally {
    zeroBytes(input);
    zeroBytes(digest);
    zeroBytes(bytes);
  }
}

/// Credential secret used to wrap or unwrap a wallet envelope DEK.
class WalletWrapCredential {
  WalletWrapCredential({
    required this.kind,
    required this.credentialId,
    required this.keyEpoch,
    required this.secret,
  });

  final String kind;
  final String credentialId;
  final int keyEpoch;
  final Uint8List secret;

  void clearSecrets() => zeroBytes(secret);
}

void _validateCredential(WalletWrapCredential credential) {
  if (!_isValidKind(credential.kind) ||
      !_isValidUuid(credential.credentialId) ||
      !_isValidEpoch(credential.keyEpoch)) {
    throw const InvalidWalletEnvelopeException();
  }
  _requireBytes(
    credential.secret,
    credential.kind == wrapKindOpaque ? 64 : 32,
  );
}

/// One wrapped copy of the per-wallet 32-byte DEK.
class WalletEnvelopeWrap {
  const WalletEnvelopeWrap({
    required this.kind,
    required this.credentialId,
    required this.keyEpoch,
    required this.salt,
    required this.nonce,
    required this.ciphertext,
  });

  final String kind;
  final String credentialId;
  final int keyEpoch;
  final String salt;
  final String nonce;
  final String ciphertext;

  Map<String, dynamic> toJson() => <String, dynamic>{
        'Kind': kind,
        'CredentialID': credentialId,
        'KeyEpoch': keyEpoch,
        'Salt': salt,
        'Nonce': nonce,
        'Ciphertext': ciphertext,
      };

  factory WalletEnvelopeWrap.fromJson(Map<String, dynamic> json) {
    if (json.length != _wrapKeys.length || !_wrapKeys.every(json.containsKey)) {
      throw const InvalidWalletEnvelopeException();
    }
    final kind = json['Kind'];
    final credentialId = json['CredentialID'];
    final keyEpoch = json['KeyEpoch'];
    final salt = json['Salt'];
    final nonce = json['Nonce'];
    final ciphertext = json['Ciphertext'];
    if (!_isValidKind(kind) ||
        !_isValidUuid(credentialId) ||
        !_isValidEpoch(keyEpoch) ||
        salt is! String ||
        nonce is! String ||
        ciphertext is! String) {
      throw const InvalidWalletEnvelopeException();
    }
    _fromBase64(salt, 32);
    _fromBase64(nonce, 12);
    _fromBase64(ciphertext, 48);
    return WalletEnvelopeWrap(
      kind: kind as String,
      credentialId: credentialId as String,
      keyEpoch: keyEpoch as int,
      salt: salt,
      nonce: nonce,
      ciphertext: ciphertext,
    );
  }
}

/// Wire-compatible encrypted Vase wallet envelope (`Version = 1`).
///
/// Includes required `SeedNonce` + `SeedCiphertext` (32-byte seed + 16-byte tag)
/// and optional backwards-compatible `StateNonce` + `StateCiphertext` (serialized
/// `WalletStateBundle` protobuf <= 256 KiB, encrypted under the same DEK with
/// domain-separated AAD `lotus/vase/state-envelope/v1`).
class WalletEnvelope {
  const WalletEnvelope({
    required this.version,
    required this.seedNonce,
    required this.seedCiphertext,
    required this.wraps,
    this.stateNonce,
    this.stateCiphertext,
  });

  final int version;
  final String seedNonce;
  final String seedCiphertext;
  final List<WalletEnvelopeWrap> wraps;
  final String? stateNonce;
  final String? stateCiphertext;

  bool get hasState => stateNonce != null && stateCiphertext != null;

  Map<String, dynamic> toJson() => <String, dynamic>{
        'Version': version,
        'SeedNonce': seedNonce,
        'SeedCiphertext': seedCiphertext,
        'Wraps': wraps.map((w) => w.toJson()).toList(growable: false),
        if (stateNonce != null) 'StateNonce': stateNonce,
        if (stateCiphertext != null) 'StateCiphertext': stateCiphertext,
      };

  factory WalletEnvelope.fromJson(Map<String, dynamic> json) {
    final hasAnyState = _optionalStateKeys.any(json.containsKey);
    final hasAllState = _optionalStateKeys.every(json.containsKey);
    if (hasAnyState && !hasAllState) {
      throw const InvalidWalletEnvelopeException();
    }
    final expectedKeyCount =
        _requiredEnvelopeKeys.length + (hasAllState ? 2 : 0);
    if (json.length != expectedKeyCount ||
        !_requiredEnvelopeKeys.every(json.containsKey)) {
      throw const InvalidWalletEnvelopeException();
    }
    if (json['Version'] != walletEnvelopeVersion) {
      throw const InvalidWalletEnvelopeException();
    }
    final seedNonce = json['SeedNonce'];
    final seedCiphertext = json['SeedCiphertext'];
    final rawWraps = json['Wraps'];
    if (seedNonce is! String ||
        seedCiphertext is! String ||
        rawWraps is! List ||
        rawWraps.isEmpty ||
        rawWraps.length > maxWalletEnvelopeWraps) {
      throw const InvalidWalletEnvelopeException();
    }
    _fromBase64(seedNonce, 12);
    _fromBase64(seedCiphertext, 48);

    String? stateNonce;
    String? stateCiphertext;
    if (hasAllState) {
      final sn = json['StateNonce'];
      final sc = json['StateCiphertext'];
      if (sn is! String || sc is! String) {
        throw const InvalidWalletEnvelopeException();
      }
      _fromBase64(sn, 12);
      _fromBase64Range(sc, 16, maxWalletStatePlaintextBytes + 16);
      stateNonce = sn;
      stateCiphertext = sc;
    }

    final seen = <String>{};
    final wraps = <WalletEnvelopeWrap>[];
    for (final item in rawWraps) {
      if (item is! Map<String, dynamic>) {
        throw const InvalidWalletEnvelopeException();
      }
      final wrap = WalletEnvelopeWrap.fromJson(item);
      if (!seen.add(wrap.credentialId)) {
        throw const InvalidWalletEnvelopeException();
      }
      wraps.add(wrap);
    }
    if (!wraps.any((w) => w.kind == wrapKindOpaque)) {
      throw const InvalidWalletEnvelopeException();
    }
    return WalletEnvelope(
      version: walletEnvelopeVersion,
      seedNonce: seedNonce,
      seedCiphertext: seedCiphertext,
      wraps: List<WalletEnvelopeWrap>.unmodifiable(wraps),
      stateNonce: stateNonce,
      stateCiphertext: stateCiphertext,
    );
  }
}

/// Plaintext seed, DEK, and optional decrypted `WalletStateBundle` bytes
/// returned by [unlockWalletEnvelope]. Caller must call [clearSecrets] on lock.
class UnlockedWalletEnvelope {
  UnlockedWalletEnvelope({
    required this.seed,
    required this.dek,
    this.stateBytes,
  });

  final Uint8List seed;
  final Uint8List dek;
  final Uint8List? stateBytes;

  void clearSecrets() {
    zeroBytes(seed);
    zeroBytes(dek);
    zeroBytes(stateBytes);
  }
}

/// Validates [envelope] by round-tripping through canonical validation.
WalletEnvelope validateWalletEnvelope(WalletEnvelope envelope) =>
    WalletEnvelope.fromJson(envelope.toJson());

Uint8List _contextBytes(String tag, WalletScope scope, List<Object> fields) =>
    Uint8List.fromList(
      utf8.encode(
        jsonEncode(<Object>[
          tag,
          walletEnvelopeVersion,
          ...scope._values,
          ...fields,
        ]),
      ),
    );

Uint8List _seedAad(WalletScope scope, String seedNonce) =>
    _contextBytes(_seedEnvelopeContext, scope, <Object>[seedNonce]);

Uint8List _stateAad(WalletScope scope, String stateNonce) =>
    _contextBytes(_stateEnvelopeContext, scope, <Object>[stateNonce]);

Uint8List _wrapAad(
  WalletScope scope,
  String seedNonce,
  String seedCiphertext,
  String kind,
  String credentialId,
  int keyEpoch,
) =>
    _contextBytes(_dekWrapContext, scope, <Object>[
      seedNonce,
      seedCiphertext,
      kind,
      credentialId,
      keyEpoch,
    ]);

Uint8List _keyInfo(
  WalletScope scope,
  String kind,
  String credentialId,
  int keyEpoch,
) =>
    _contextBytes(_dekWrapKeyContext, scope, <Object>[
      kind,
      credentialId,
      keyEpoch,
    ]);

Uint8List _randomBytes(int length, [Random? random]) {
  final rng = random ?? Random.secure();
  return Uint8List.fromList(
    List<int>.generate(length, (_) => rng.nextInt(256)),
  );
}

Uint8List _deriveWrappingKey(
  WalletScope scope,
  WalletWrapCredential credential,
  Uint8List salt,
) {
  final hkdf = HKDFKeyDerivator(SHA256Digest())
    ..init(
      HkdfParameters(
        credential.secret,
        32,
        salt,
        _keyInfo(
          scope,
          credential.kind,
          credential.credentialId,
          credential.keyEpoch,
        ),
      ),
    );
  return hkdf.process(Uint8List(0));
}

Uint8List _aesGcmEncrypt(
  Uint8List key,
  Uint8List nonce,
  Uint8List aad,
  Uint8List plaintext,
) {
  final cipher = GCMBlockCipher(AESEngine())
    ..init(
      true,
      AEADParameters(KeyParameter(key), 128, nonce, aad),
    );
  return cipher.process(plaintext);
}

Uint8List _aesGcmDecrypt(
  Uint8List key,
  Uint8List nonce,
  Uint8List aad,
  Uint8List ciphertext,
) {
  final cipher = GCMBlockCipher(AESEngine())
    ..init(
      false,
      AEADParameters(KeyParameter(key), 128, nonce, aad),
    );
  return cipher.process(ciphertext);
}

WalletEnvelopeWrap _makeWrap(
  WalletScope scope,
  String seedNonce,
  String seedCiphertext,
  Uint8List dek,
  WalletWrapCredential credential, {
  Random? random,
}) {
  _validateCredential(credential);
  final salt = _randomBytes(32, random);
  final nonce = _randomBytes(12, random);
  final key = _deriveWrappingKey(scope, credential, salt);
  try {
    final ciphertext = _aesGcmEncrypt(
      key,
      nonce,
      _wrapAad(
        scope,
        seedNonce,
        seedCiphertext,
        credential.kind,
        credential.credentialId,
        credential.keyEpoch,
      ),
      dek,
    );
    return WalletEnvelopeWrap(
      kind: credential.kind,
      credentialId: credential.credentialId,
      keyEpoch: credential.keyEpoch,
      salt: _toBase64(salt),
      nonce: _toBase64(nonce),
      ciphertext: _toBase64(ciphertext),
    );
  } finally {
    zeroBytes(key);
  }
}

void _assertWalletIdentity(WalletScope scope, Uint8List seed) {
  final derived = deriveAccountWalletId(
    accountId: scope.accountId,
    chain: WalletChainIdentity(
      profileId: scope.profileId,
      chainId: scope.chainId,
      genesis: scope.genesis,
      checkpoint: scope.checkpoint,
    ),
    seed: seed,
  );
  if (scope.walletId != derived) {
    throw const InvalidWalletEnvelopeException();
  }
}

/// Creates a new verified [WalletEnvelope] for [seed] (32 bytes) and optional
/// [stateBytes] (serialized `WalletStateBundle` protobuf <= 256 KiB), wrapped
/// under an initial OPAQUE [credential].
WalletEnvelope createWalletEnvelope(
  WalletScope scope,
  Uint8List seed,
  WalletWrapCredential credential, {
  Uint8List? stateBytes,
  Random? random,
}) {
  scope = validateWalletScope(scope);
  _requireBytes(seed, 32);
  _validateCredential(credential);
  if (credential.kind != wrapKindOpaque) {
    throw const InvalidWalletEnvelopeException();
  }
  if (stateBytes != null && stateBytes.length > maxWalletStatePlaintextBytes) {
    throw const InvalidWalletEnvelopeException(
      'Wallet state bundle exceeds its size limit.',
    );
  }

  final secretSeed = Uint8List.fromList(seed);
  final dek = _randomBytes(32, random);
  try {
    _assertWalletIdentity(scope, secretSeed);
    final seedNonceBytes = _randomBytes(12, random);
    final seedNonceB64 = _toBase64(seedNonceBytes);
    final seedCt = _aesGcmEncrypt(
      dek,
      seedNonceBytes,
      _seedAad(scope, seedNonceB64),
      secretSeed,
    );
    final seedCtB64 = _toBase64(seedCt);

    String? stateNonceB64;
    String? stateCtB64;
    if (stateBytes != null) {
      final stateNonceBytes = _randomBytes(12, random);
      stateNonceB64 = _toBase64(stateNonceBytes);
      final stateCt = _aesGcmEncrypt(
        dek,
        stateNonceBytes,
        _stateAad(scope, stateNonceB64),
        stateBytes,
      );
      stateCtB64 = _toBase64(stateCt);
    }

    final wrap = _makeWrap(
      scope,
      seedNonceB64,
      seedCtB64,
      dek,
      credential,
      random: random,
    );
    final envelope = WalletEnvelope(
      version: walletEnvelopeVersion,
      seedNonce: seedNonceB64,
      seedCiphertext: seedCtB64,
      wraps: <WalletEnvelopeWrap>[wrap],
      stateNonce: stateNonceB64,
      stateCiphertext: stateCtB64,
    );
    return _verifyNewWrap(scope, envelope, credential);
  } finally {
    zeroBytes(dek);
    zeroBytes(secretSeed);
  }
}

/// Unlocks [envelope] with [credential], returning the plaintext 32-byte seed,
/// 32-byte DEK, and optional decrypted `WalletStateBundle` bytes.
UnlockedWalletEnvelope unlockWalletEnvelope(
  WalletScope scope,
  WalletEnvelope envelope,
  WalletWrapCredential credential,
) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  _validateCredential(credential);

  WalletEnvelopeWrap? wrap;
  for (final candidate in envelope.wraps) {
    if (candidate.kind == credential.kind &&
        candidate.credentialId == credential.credentialId &&
        candidate.keyEpoch == credential.keyEpoch) {
      wrap = candidate;
      break;
    }
  }
  if (wrap == null) {
    throw const WalletEnvelopeUnlockException();
  }

  Uint8List? wrappingKey;
  Uint8List? dek;
  Uint8List? seed;
  Uint8List? stateBytes;
  try {
    wrappingKey = _deriveWrappingKey(
      scope,
      credential,
      _fromBase64(wrap.salt, 32),
    );
    dek = _aesGcmDecrypt(
      wrappingKey,
      _fromBase64(wrap.nonce, 12),
      _wrapAad(
        scope,
        envelope.seedNonce,
        envelope.seedCiphertext,
        wrap.kind,
        wrap.credentialId,
        wrap.keyEpoch,
      ),
      _fromBase64(wrap.ciphertext, 48),
    );
    seed = _aesGcmDecrypt(
      dek,
      _fromBase64(envelope.seedNonce, 12),
      _seedAad(scope, envelope.seedNonce),
      _fromBase64(envelope.seedCiphertext, 48),
    );
    _assertWalletIdentity(scope, seed);
    if (envelope.hasState) {
      stateBytes = _aesGcmDecrypt(
        dek,
        _fromBase64(envelope.stateNonce, 12),
        _stateAad(scope, envelope.stateNonce!),
        _fromBase64Range(
          envelope.stateCiphertext,
          16,
          maxWalletStatePlaintextBytes + 16,
        ),
      );
    }
    return UnlockedWalletEnvelope(
      seed: seed,
      dek: dek,
      stateBytes: stateBytes,
    );
  } catch (_) {
    zeroBytes(seed);
    zeroBytes(dek);
    zeroBytes(stateBytes);
    throw const WalletEnvelopeUnlockException();
  } finally {
    zeroBytes(wrappingKey);
  }
}

void _verifyUnlocked(
  WalletScope scope,
  WalletEnvelope envelope,
  UnlockedWalletEnvelope unlocked,
) {
  _requireBytes(unlocked.seed, 32);
  _requireBytes(unlocked.dek, 32);
  Uint8List? plaintext;
  try {
    plaintext = _aesGcmDecrypt(
      unlocked.dek,
      _fromBase64(envelope.seedNonce, 12),
      _seedAad(scope, envelope.seedNonce),
      _fromBase64(envelope.seedCiphertext, 48),
    );
    _assertWalletIdentity(scope, plaintext);
    var diff = 0;
    for (var i = 0; i < 32; i++) {
      diff |= plaintext[i] ^ unlocked.seed[i];
    }
    if (diff != 0) throw const WalletEnvelopeUnlockException();
  } catch (_) {
    throw const WalletEnvelopeUnlockException();
  } finally {
    zeroBytes(plaintext);
  }
}

/// Returns a new [WalletEnvelope] with updated `StateNonce` / `StateCiphertext`
/// encrypted under the existing unlocked DEK (preserving all wraps).
WalletEnvelope updateWalletEnvelopeState(
  WalletScope scope,
  WalletEnvelope envelope,
  UnlockedWalletEnvelope unlocked,
  Uint8List? stateBytes, {
  Random? random,
}) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  _verifyUnlocked(scope, envelope, unlocked);
  if (stateBytes != null && stateBytes.length > maxWalletStatePlaintextBytes) {
    throw const InvalidWalletEnvelopeException(
      'Wallet state bundle exceeds its size limit.',
    );
  }

  String? stateNonceB64;
  String? stateCtB64;
  if (stateBytes != null) {
    final nonce = _randomBytes(12, random);
    stateNonceB64 = _toBase64(nonce);
    final ct = _aesGcmEncrypt(
      unlocked.dek,
      nonce,
      _stateAad(scope, stateNonceB64),
      stateBytes,
    );
    stateCtB64 = _toBase64(ct);
  }

  return validateWalletEnvelope(
    WalletEnvelope(
      version: walletEnvelopeVersion,
      seedNonce: envelope.seedNonce,
      seedCiphertext: envelope.seedCiphertext,
      wraps: envelope.wraps,
      stateNonce: stateNonceB64,
      stateCiphertext: stateCtB64,
    ),
  );
}

/// Adds an independent wrap without mutating the original envelope.
WalletEnvelope enrollWalletWrap(
  WalletScope scope,
  WalletEnvelope envelope,
  UnlockedWalletEnvelope unlocked,
  WalletWrapCredential credential, {
  Random? random,
}) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  _validateCredential(credential);
  if (envelope.wraps.length >= maxWalletEnvelopeWraps ||
      envelope.wraps.any((w) => w.credentialId == credential.credentialId)) {
    throw const InvalidWalletEnvelopeException();
  }
  _verifyUnlocked(scope, envelope, unlocked);
  final wrap = _makeWrap(
    scope,
    envelope.seedNonce,
    envelope.seedCiphertext,
    unlocked.dek,
    credential,
    random: random,
  );
  final next = WalletEnvelope(
    version: walletEnvelopeVersion,
    seedNonce: envelope.seedNonce,
    seedCiphertext: envelope.seedCiphertext,
    wraps: <WalletEnvelopeWrap>[...envelope.wraps, wrap],
    stateNonce: envelope.stateNonce,
    stateCiphertext: envelope.stateCiphertext,
  );
  return _verifyNewWrap(scope, next, credential);
}

/// Removes a wrap while unlocked (refuses to remove the last OPAQUE wrap).
WalletEnvelope removeWalletWrap(
  WalletScope scope,
  WalletEnvelope envelope,
  UnlockedWalletEnvelope unlocked,
  String credentialId,
) {
  scope = validateWalletScope(scope);
  envelope = validateWalletEnvelope(envelope);
  if (!_isValidUuid(credentialId) ||
      !envelope.wraps.any((w) => w.credentialId == credentialId)) {
    throw const InvalidWalletEnvelopeException();
  }
  _verifyUnlocked(scope, envelope, unlocked);
  final remaining = envelope.wraps
      .where((w) => w.credentialId != credentialId)
      .toList(growable: false);
  return validateWalletEnvelope(
    WalletEnvelope(
      version: walletEnvelopeVersion,
      seedNonce: envelope.seedNonce,
      seedCiphertext: envelope.seedCiphertext,
      wraps: remaining,
      stateNonce: envelope.stateNonce,
      stateCiphertext: envelope.stateCiphertext,
    ),
  );
}

WalletEnvelope _verifyNewWrap(
  WalletScope scope,
  WalletEnvelope envelope,
  WalletWrapCredential credential,
) {
  final normalized = validateWalletEnvelope(envelope);
  final opened = unlockWalletEnvelope(scope, normalized, credential);
  opened.clearSecrets();
  return normalized;
}

/// Returns the lowercase hex SHA-256 digest of the canonical JSON envelope.
String walletEnvelopeDigest(WalletEnvelope envelope) {
  final normalized = validateWalletEnvelope(envelope);
  final hash = SHA256Digest().process(
    Uint8List.fromList(utf8.encode(jsonEncode(normalized.toJson()))),
  );
  return hash.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
}
