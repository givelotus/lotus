import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:lotus_dart/account_backup_client.dart';
import 'package:lotus_dart/account_wallet_envelope.dart';
import 'package:lotus_dart/opaque_client.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' show activeNetwork;
import 'package:vase/config/vase_server_config.dart';

const cloudBackupTestnetResetMessage =
    'The Lotus testnet was reset. Backups from the old testnet can’t be '
    'opened on the new one. Cloud backup is unavailable until the new '
    'testnet is ready.';

/// The chain a wallet's backups are bound to. Mainnet is pinned to its
/// genesis block; testnet (and the regtest build) to the testnet block-one
/// checkpoint, as before mainnet existed.
WalletChainIdentity backupChainFor(V2Network network) =>
    network == V2Network.mainnet
    ? const WalletChainIdentity(
        profileId: mainnetProfileId,
        chainId: mainnetSigningChainId,
        genesis: mainnetGenesisChronik,
        checkpoint: mainnetGenesisChronik,
      )
    : const WalletChainIdentity(
        profileId: publicTestnetSigningProfileId,
        chainId: publicTestnetChainId,
        genesis: publicTestnetGenesis,
        checkpoint: publicTestnetBlockOne,
      );

const _frankRootPrefix = 'vase-frank-root-v1:';
final _hex64Pattern = RegExp(r'^[0-9a-f]{64}$');

/// Result of creating or updating an encrypted cloud backup.
class CloudBackupUploadResult {
  const CloudBackupUploadResult({
    required this.scope,
    required this.revision,
    required this.envelopeDigest,
  });

  final WalletScope scope;
  final int revision;
  final String envelopeDigest;
}

/// Result of unlocking and restoring an encrypted cloud backup.
class CloudBackupRestoreResult {
  CloudBackupRestoreResult({
    required this.scope,
    required this.revision,
    required this.seed,
    required this.walletMaterial,
    this.stateBytes,
  });

  final WalletScope scope;
  final int revision;
  final Uint8List seed;
  final String walletMaterial;
  final Uint8List? stateBytes;

  void clearSecrets() {
    zeroBytes(seed);
    zeroBytes(stateBytes);
  }
}

/// Coordinates RFC 9807 OPAQUE authentication and AES-256-GCM encrypted cloud
/// backup operations against `/api/auth/opaque/*` and `/api/v1/backups*`.
class CloudBackupService {
  CloudBackupService({
    VaseServerConfig? serverConfig,
    WalletChainIdentity? chain,
    V2Network? network,
    OpaqueClientBridge? opaqueBridge,
    bool autoLoadNative = true,
    http.Client? httpClient,
    String? expectedServerPublicKeyBase64Url,
  })  : _serverConfig = serverConfig ?? vaseServerConfig,
        _chain = chain ?? backupChainFor(network ?? activeNetwork),
        _bridge = opaqueBridge ??
            (autoLoadNative ? NativeOpaqueClientBridge.tryOpen() : null),
        _customHttpClient = httpClient,
        _expectedServerKey = expectedServerPublicKeyBase64Url;

  final VaseServerConfig _serverConfig;
  final WalletChainIdentity? _chain;
  final OpaqueClientBridge? _bridge;
  final http.Client? _customHttpClient;
  final String? _expectedServerKey;

  /// Whether the native RFC 9807 OPAQUE FFI library (`liblotus_opaque`) is
  /// available in this runtime.
  bool get isNativeOpaqueAvailable => _bridge != null;

  /// Human-readable suite identifier when native OPAQUE is available.
  String? get opaqueSuiteId => _bridge?.configId;

  bool get isNetworkReady => _chain != null;

  WalletChainIdentity get chain =>
      _chain ?? (throw StateError(cloudBackupTestnetResetMessage));

  String get backupOrigin => _serverConfig.endpoints.backupOrigin;

  String get authorityOrigin => _serverConfig.endpoints.walletOrigin;

  /// Extracts a 32-byte master wallet seed from [walletMaterial] when stored
  /// in `vase-frank-root-v1:<64-hex>` format; returns `null` for legacy BIP39
  /// mnemonic wallets.
  static Uint8List? extractMasterSeed32(String? walletMaterial) {
    if (walletMaterial == null ||
        !walletMaterial.startsWith(_frankRootPrefix)) {
      return null;
    }
    final hex = walletMaterial.substring(_frankRootPrefix.length);
    if (!_hex64Pattern.hasMatch(hex)) return null;
    return Uint8List.fromList([
      for (var i = 0; i < hex.length; i += 2)
        int.parse(hex.substring(i, i + 2), radix: 16),
    ]);
  }

  /// Formats a 32-byte master seed into Vase's `vase-frank-root-v1:` material.
  static String encodeMasterSeed32(Uint8List seed) {
    if (seed.length != 32) {
      throw ArgumentError.value(seed, 'seed', 'Expected 32-byte master seed.');
    }
    final hex = seed.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '$_frankRootPrefix$hex';
  }

  OpaqueClientBridge _requireBridge() {
    final bridge = _bridge;
    if (bridge == null) {
      throw OpaqueNativeUnavailableException(
        'Native RFC 9807 OPAQUE library (liblotus_opaque) is not bundled on '
        'this platform. Build it with sdk/dart/native/opaque_ffi/build.sh.',
      );
    }
    return bridge;
  }

  /// The saved state inside [record], or null when [credential] cannot open it.
  Uint8List? _stateOf(BackupRecord record, WalletWrapCredential credential) {
    final envelope = record.envelope;
    if (envelope == null) return null;
    try {
      final unlocked = unlockWalletEnvelope(record.scope, envelope, credential);
      final state = unlocked.stateBytes;
      final copy = state == null ? null : Uint8List.fromList(state);
      unlocked.clearSecrets();
      return copy;
    } on WalletEnvelopeUnlockException {
      return null;
    }
  }

  /// Authenticates via OPAQUE, encrypts [seed] (+ optional serialized
  /// `WalletStateBundle` [stateBytes]) locally, uploads to `/api/v1/backups`,
  /// and verifies readback digest before returning.
  Future<CloudBackupUploadResult> createOrUpdateBackup({
    required String email,
    required String password,
    required Uint8List seed,
    Uint8List? stateBytes,
  }) async {
    final chain = this.chain;
    final bridge = _requireBridge();
    final accountClient = LotusAccountClient(
      baseOrigin: authorityOrigin,
      opaqueBridge: bridge,
      httpClient: _customHttpClient,
      expectedServerPublicKeyBase64Url: _expectedServerKey,
    );
    OpaqueAuthIdentity? auth;
    AccountBackupClient? backupClient;
    try {
      auth = await accountClient.loginOpaque(email, password);
      final walletId = deriveAccountWalletId(
        accountId: auth.accountId,
        chain: chain,
        seed: seed,
      );
      final scope = WalletScope(
        accountId: auth.accountId,
        walletId: walletId,
        profileId: chain.profileId,
        chainId: chain.chainId,
        genesis: chain.genesis,
        checkpoint: chain.checkpoint,
      );

      backupClient = AccountBackupClient(
        authority: accountClient,
        accountId: auth.accountId,
        credentialEpoch: auth.credentialEpoch,
        chain: chain,
        serverOrigin: backupOrigin,
        httpClient: _customHttpClient,
      );
      await backupClient.qualify();

      final existingList = await backupClient.list();
      final credential = WalletWrapCredential(
        kind: wrapKindOpaque,
        credentialId: auth.credentialId,
        keyEpoch: auth.keyEpoch,
        secret: auth.exportKey,
      );
      var expectedRevision = 0;
      for (final item in existingList) {
        if (item.scope == scope) {
          expectedRevision = item.revision;
          // Without a state of our own, keep the one in the account: it holds the
          // contacts and the open swaps of the user's other devices.
          if (stateBytes == null && !item.deleted) {
            stateBytes = _stateOf(await backupClient.get(scope), credential);
          }
          break;
        }
      }

      final envelope = createWalletEnvelope(
        scope,
        seed,
        credential,
        stateBytes: stateBytes,
      );
      final written = await backupClient.put(scope, expectedRevision, envelope);
      final readback = await backupClient.get(scope);
      final expectedDigest = walletEnvelopeDigest(envelope);
      if (readback.revision != written.revision ||
          readback.envelope == null ||
          walletEnvelopeDigest(readback.envelope!) != expectedDigest) {
        throw StateError(
          'The uploaded encrypted backup could not be verified on readback.',
        );
      }

      return CloudBackupUploadResult(
        scope: scope,
        revision: readback.revision,
        envelopeDigest: expectedDigest,
      );
    } finally {
      auth?.clearSecrets();
      backupClient?.close();
      accountClient.close();
    }
  }

  /// Extracts a 43-character base64url enrollment token from either a raw token
  /// or a verification link (`https://wallet.lotus.net/#enroll=...` or
  /// `https://lotus.net/citizens/#enroll=...`).
  static String extractEnrollmentToken(String raw) {
    final trimmed = raw.trim();
    if (trimmed.isEmpty) return '';
    final tokenPattern = RegExp(r'^[A-Za-z0-9_-]{43}$');
    if (tokenPattern.hasMatch(trimmed)) return trimmed;
    final parsed = Uri.tryParse(trimmed);
    if (parsed != null) {
      if (parsed.fragment.isNotEmpty) {
        final fragParams = Uri.splitQueryString(parsed.fragment);
        final fromFrag = fragParams['enroll'];
        if (fromFrag != null && tokenPattern.hasMatch(fromFrag)) {
          return fromFrag;
        }
      }
      final fromQuery = parsed.queryParameters['enroll'];
      if (fromQuery != null && tokenPattern.hasMatch(fromQuery)) {
        return fromQuery;
      }
    }
    final match = RegExp(
      r'(?:^|[#?&])enroll=([A-Za-z0-9_-]{43})(?:$|[&#])',
    ).firstMatch(trimmed);
    return match?.group(1) ?? '';
  }

  /// Sends a verification link to [email] via `POST /api/auth/start-enrollment`.
  /// If [email] already has an account, Citizens emails a sign-in reminder
  /// without leaking account status over HTTP.
  Future<void> startEnrollment(String email) async {
    final accountClient = LotusAccountClient(
      baseOrigin: authorityOrigin,
      httpClient: _customHttpClient,
      expectedServerPublicKeyBase64Url: _expectedServerKey,
    );
    try {
      await accountClient.startEnrollment(email);
    } finally {
      accountClient.close();
    }
  }

  /// Resolves the email bound to an enrollment link or token.
  Future<String> fetchEnrollmentEmail(String rawToken) async {
    final token = extractEnrollmentToken(rawToken);
    if (token.isEmpty) {
      throw const FormatException('Paste a valid verification link or code.');
    }
    final accountClient = LotusAccountClient(
      baseOrigin: authorityOrigin,
      httpClient: _customHttpClient,
      expectedServerPublicKeyBase64Url: _expectedServerKey,
    );
    try {
      return await accountClient.enrollmentDetails(token);
    } finally {
      accountClient.close();
    }
  }

  /// Completes Lotus Account registration with an enrollment [token] and
  /// [password], then immediately encrypts and uploads [seed] (+ optional
  /// [stateBytes]) to `/api/v1/backups`.
  Future<CloudBackupUploadResult> enrollAndCreateBackup({
    required String token,
    required String password,
    required Uint8List seed,
    Uint8List? stateBytes,
    bool lotusUpdates = true,
  }) async {
    final cleanToken = extractEnrollmentToken(token);
    if (cleanToken.isEmpty) {
      throw const FormatException('Paste a valid verification link or code.');
    }
    if (password.length < 12) {
      throw ArgumentError.value(
        password,
        'password',
        'Use at least 12 characters.',
      );
    }
    final chain = this.chain;
    final bridge = _requireBridge();
    final accountClient = LotusAccountClient(
      baseOrigin: authorityOrigin,
      opaqueBridge: bridge,
      httpClient: _customHttpClient,
      expectedServerPublicKeyBase64Url: _expectedServerKey,
    );
    OpaqueAuthIdentity? auth;
    AccountBackupClient? backupClient;
    try {
      auth = await accountClient.registerOpaque(
        password,
        purpose: 'enroll',
        token: cleanToken,
        lotusUpdates: lotusUpdates,
      );
      final walletId = deriveAccountWalletId(
        accountId: auth.accountId,
        chain: chain,
        seed: seed,
      );
      final scope = WalletScope(
        accountId: auth.accountId,
        walletId: walletId,
        profileId: chain.profileId,
        chainId: chain.chainId,
        genesis: chain.genesis,
        checkpoint: chain.checkpoint,
      );
      final credential = WalletWrapCredential(
        kind: wrapKindOpaque,
        credentialId: auth.credentialId,
        keyEpoch: auth.keyEpoch,
        secret: auth.exportKey,
      );
      final envelope = createWalletEnvelope(
        scope,
        seed,
        credential,
        stateBytes: stateBytes,
      );

      backupClient = AccountBackupClient(
        authority: accountClient,
        accountId: auth.accountId,
        credentialEpoch: auth.credentialEpoch,
        chain: chain,
        serverOrigin: backupOrigin,
        httpClient: _customHttpClient,
      );
      await backupClient.qualify();
      final written = await backupClient.put(scope, 0, envelope);

      final readback = await backupClient.get(scope);
      final expectedDigest = walletEnvelopeDigest(envelope);
      if (readback.revision != written.revision ||
          readback.deleted ||
          readback.envelope == null ||
          walletEnvelopeDigest(readback.envelope!) != expectedDigest) {
        throw const FormatException(
          'Uploaded cloud backup failed readback verification.',
        );
      }

      return CloudBackupUploadResult(
        scope: scope,
        revision: readback.revision,
        envelopeDigest: expectedDigest,
      );
    } finally {
      auth?.clearSecrets();
      backupClient?.close();
      accountClient.close();
    }
  }

  /// Requests a password reset email via `POST /api/auth/request-password-reset`.
  Future<void> requestPasswordReset(String email) async {
    final accountClient = LotusAccountClient(
      baseOrigin: authorityOrigin,
      httpClient: _customHttpClient,
      expectedServerPublicKeyBase64Url: _expectedServerKey,
    );
    try {
      await accountClient.requestPasswordReset(email);
    } finally {
      accountClient.close();
    }
  }

  /// Authenticates via OPAQUE, fetches the account's active encrypted backup
  /// for this network, and decrypts the 32-byte seed (+ optional
  /// `WalletStateBundle` bytes) locally.
  Future<CloudBackupRestoreResult> unlockAndRestoreBackup({
    required String email,
    required String password,
    String? targetWalletId,
  }) async {
    final chain = this.chain;
    final bridge = _requireBridge();
    final accountClient = LotusAccountClient(
      baseOrigin: authorityOrigin,
      opaqueBridge: bridge,
      httpClient: _customHttpClient,
      expectedServerPublicKeyBase64Url: _expectedServerKey,
    );
    OpaqueAuthIdentity? auth;
    AccountBackupClient? backupClient;
    try {
      auth = await accountClient.loginOpaque(email, password);
      backupClient = AccountBackupClient(
        authority: accountClient,
        accountId: auth.accountId,
        credentialEpoch: auth.credentialEpoch,
        chain: chain,
        serverOrigin: backupOrigin,
        httpClient: _customHttpClient,
      );
      await backupClient.qualify();

      final backups = (await backupClient.list())
          .where((record) => !record.deleted)
          .toList(growable: false);
      if (backups.isEmpty) {
        throw BackupServiceException(404);
      }
      final selected = targetWalletId != null
          ? backups.firstWhere(
              (r) => r.scope.walletId == targetWalletId,
              orElse: () => throw BackupServiceException(404),
            )
          : backups.first;

      final remote = await backupClient.get(selected.scope);
      if (remote.deleted || remote.envelope == null) {
        throw BackupServiceException(remote.deleted ? 410 : 404);
      }

      final credential = WalletWrapCredential(
        kind: wrapKindOpaque,
        credentialId: auth.credentialId,
        keyEpoch: auth.keyEpoch,
        secret: auth.exportKey,
      );
      final unlocked = unlockWalletEnvelope(
        remote.scope,
        remote.envelope!,
        credential,
      );
      try {
        final seedCopy = Uint8List.fromList(unlocked.seed);
        final stateCopy = unlocked.stateBytes != null
            ? Uint8List.fromList(unlocked.stateBytes!)
            : null;
        return CloudBackupRestoreResult(
          scope: remote.scope,
          revision: remote.revision,
          seed: seedCopy,
          walletMaterial: encodeMasterSeed32(seedCopy),
          stateBytes: stateCopy,
        );
      } finally {
        unlocked.clearSecrets();
      }
    } finally {
      auth?.clearSecrets();
      backupClient?.close();
      accountClient.close();
    }
  }
}
