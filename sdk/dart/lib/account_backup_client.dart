/// HTTP client for the Lotus encrypted Vase backup service (`/api/v1/backups*`),
/// wire-compatible with `wallets/vase-web/src/account-backup-client.js`.
///
/// Bearer-only (authority session cookies are never sent to backup endpoints);
/// assertions are pooled in memory per authenticated session and verified
/// against the authority before reuse.
library;

import 'dart:convert';

import 'package:http/http.dart' as http;

import 'account_wallet_envelope.dart';
import 'opaque_client.dart';

const _actionScopes = <String, String>{
  'list': 'wallet-backup:read',
  'profiles': 'wallet-backup:read',
  'get': 'wallet-backup:read',
  'put': 'wallet-backup:write',
  'delete': 'wallet-backup:delete',
};

final _uuidPattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
);

/// Error returned by the `/api/v1/backups*` service.
class BackupServiceException implements Exception {
  BackupServiceException(this.statusCode)
    : message =
          _statusMessages[statusCode] ??
          'The backup request could not be completed.';

  final int statusCode;
  final String message;

  static const _statusMessages = <int, String>{
    401: 'Sign in again to use account backups.',
    403: 'Authenticate again to authorize this backup action.',
    404: 'No encrypted backup exists.',
    409: 'The backup changed on another device. Do not overwrite it.',
    410: 'This server backup was deleted.',
    429:
        'The account service is temporarily rate limited. Wait before trying again.',
    503: 'The backup service is unavailable.',
  };

  @override
  String toString() => 'BackupServiceException($statusCode): $message';
}

/// Summary/record returned by `/api/v1/backups` and `/api/v1/backups/:profile/:wallet`.
class BackupRecord {
  const BackupRecord({
    required this.scope,
    required this.revision,
    required this.credentialEpoch,
    required this.deleted,
    this.envelope,
  });

  final WalletScope scope;
  final int revision;
  final int credentialEpoch;
  final bool deleted;
  final WalletEnvelope? envelope;
}

class _CachedAssertion {
  const _CachedAssertion({
    required this.token,
    required this.expiresAt,
    required this.localDeadlineMs,
  });

  final String token;
  final DateTime expiresAt;
  final int localDeadlineMs;
}

/// In-memory short-lived assertion pool mirroring `createBackupAssertionPool`.
class BackupAssertionPool {
  BackupAssertionPool({
    required this.authority,
    required this.accountId,
    required this.credentialEpoch,
    this.expectedSessionId,
    DateTime Function()? clock,
    int Function()? monotonicMs,
  }) : _clock = clock ?? DateTime.now,
       _monotonicMs =
           monotonicMs ??
           (() {
             _stopwatch.start();
             return _stopwatch.elapsedMilliseconds;
           });

  static final Stopwatch _stopwatch = Stopwatch();

  final BackupAuthority authority;
  final String accountId;
  final int credentialEpoch;
  final String? expectedSessionId;
  final DateTime Function() _clock;
  final int Function() _monotonicMs;

  final Map<String, _CachedAssertion> _cached = <String, _CachedAssertion>{};
  String? _sessionId;
  bool _closed = false;
  int _generation = 0;

  void clear() {
    _generation++;
    _cached.clear();
    _sessionId = null;
    _closed = true;
  }

  StateError _changed() {
    clear();
    return StateError('Account credentials or session changed. Sign in again.');
  }

  void _checkSession({
    required String actualAccountId,
    required int actualCredentialEpoch,
    required String actualSessionId,
  }) {
    if (_closed ||
        actualAccountId != accountId ||
        actualCredentialEpoch != credentialEpoch ||
        !_uuidPattern.hasMatch(actualSessionId) ||
        (expectedSessionId != null && expectedSessionId != actualSessionId) ||
        (_sessionId != null && _sessionId != actualSessionId)) {
      throw _changed();
    }
    _sessionId = actualSessionId;
  }

  bool _usable(_CachedAssertion? assertion) {
    if (assertion == null) return false;
    final remaining = assertion.expiresAt.difference(_clock()).inMilliseconds;
    return remaining > 10000 && assertion.localDeadlineMs - _monotonicMs() > 0;
  }

  Future<String> get(String scope) async {
    if (_closed || !_actionScopes.values.contains(scope)) {
      throw _changed();
    }
    LotusAccountSession session;
    try {
      session = await authority.account();
    } catch (_) {
      clear();
      rethrow;
    }
    _checkSession(
      actualAccountId: session.accountId,
      actualCredentialEpoch: session.credentialEpoch,
      actualSessionId: session.sessionId,
    );
    final existing = _cached[scope];
    if (_usable(existing)) {
      return existing!.token;
    }
    _cached.remove(scope);

    final before = _generation;
    try {
      final result = await authority.assertion(<String>[scope]);
      if (_closed || before != _generation) throw _changed();
      _checkSession(
        actualAccountId: result.accountId,
        actualCredentialEpoch: result.credentialEpoch,
        actualSessionId: result.sessionId,
      );
      final remainingMs = result.expiresAt.difference(_clock()).inMilliseconds;
      final ttlMs = remainingMs - 10000;
      final boundedTtl = ttlMs < 285000 ? ttlMs : 285000;
      final cached = _CachedAssertion(
        token: result.token,
        expiresAt: result.expiresAt,
        localDeadlineMs: _monotonicMs() + boundedTtl,
      );
      if (cached.token.isEmpty ||
          RegExp(r'[\r\n]').hasMatch(cached.token) ||
          !_usable(cached)) {
        throw _changed();
      }
      _cached[scope] = cached;
      return cached.token;
    } catch (_) {
      clear();
      rethrow;
    }
  }
}

/// Client for `/api/v1/backup-profiles` and `/api/v1/backups*`.
class AccountBackupClient {
  AccountBackupClient({
    required BackupAuthority authority,
    required String accountId,
    required int credentialEpoch,
    required WalletChainIdentity chain,
    required String serverOrigin,
    String? sessionId,
    BackupAssertionPool? assertionPool,
    http.Client? httpClient,
    Duration timeout = const Duration(seconds: 20),
  }) : _accountId = accountId,
       _chain = chain,
       _baseOrigin = serverOrigin.endsWith('/')
           ? serverOrigin.substring(0, serverOrigin.length - 1)
           : serverOrigin,
       _pool =
           assertionPool ??
           BackupAssertionPool(
             authority: authority,
             accountId: accountId,
             credentialEpoch: credentialEpoch,
             expectedSessionId: sessionId,
           ),
       _ownsPool = assertionPool == null,
       _http = httpClient ?? http.Client(),
       _ownsHttp = httpClient == null,
       _timeout = timeout;

  final String _accountId;
  final WalletChainIdentity _chain;
  final String _baseOrigin;
  final BackupAssertionPool _pool;
  final bool _ownsPool;
  final http.Client _http;
  final bool _ownsHttp;
  final Duration _timeout;

  void close() {
    if (_ownsPool) _pool.clear();
    if (_ownsHttp) _http.close();
  }

  String _recordPath(WalletScope scope) {
    validateWalletScope(scope);
    if (scope.accountId != _accountId || !_chain.matchesScope(scope)) {
      throw ArgumentError(
        'This wallet belongs to a different account or network.',
      );
    }
    return '/api/v1/backups/'
        '${Uri.encodeComponent(scope.profileId)}/'
        '${Uri.encodeComponent(scope.walletId)}';
  }

  BackupRecord _parseRecord(
    Map<String, dynamic> raw, {
    WalletScope? expectedScope,
  }) {
    final scopeRaw = raw['scope'];
    if (scopeRaw is! Map<String, dynamic>) {
      throw const FormatException(
        'The backup service returned an invalid wallet identity or revision.',
      );
    }
    final scope = WalletScope.fromJson(scopeRaw);
    final revision = raw['revision'];
    final credentialEpoch = raw['credentialEpoch'];
    final deleted = raw['deleted'];
    if (scope.accountId != _accountId ||
        !_chain.matchesScope(scope) ||
        revision is! int ||
        revision < 1 ||
        credentialEpoch is! int ||
        credentialEpoch < 1 ||
        (deleted != null && deleted is! bool)) {
      throw const FormatException(
        'The backup service returned an invalid wallet identity or revision.',
      );
    }
    if (expectedScope != null && scope != expectedScope) {
      throw const FormatException(
        'The encrypted backup belongs to a different wallet.',
      );
    }
    WalletEnvelope? envelope;
    if (raw['envelope'] != null) {
      if (raw['envelope'] is! Map<String, dynamic>) {
        throw const InvalidWalletEnvelopeException();
      }
      envelope = WalletEnvelope.fromJson(
        raw['envelope'] as Map<String, dynamic>,
      );
    }
    return BackupRecord(
      scope: scope,
      revision: revision,
      credentialEpoch: credentialEpoch,
      deleted: deleted == true,
      envelope: envelope,
    );
  }

  Future<Map<String, dynamic>> _request(
    String action,
    String path, {
    String method = 'GET',
    Map<String, dynamic>? body,
  }) async {
    final token = await _pool.get(_actionScopes[action]!);
    final uri = Uri.parse('$_baseOrigin$path');
    final request = http.Request(method, uri)
      ..followRedirects = false
      ..headers['Authorization'] = 'Bearer $token'
      ..headers['Cache-Control'] = 'no-store';
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }

    http.StreamedResponse streamed;
    try {
      streamed = await _http.send(request).timeout(_timeout);
    } catch (_) {
      throw BackupServiceException(503);
    }

    final response = await http.Response.fromStream(streamed);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      if (response.statusCode == 401 ||
          response.statusCode == 403 ||
          response.statusCode == 429) {
        _pool.clear();
      }
      throw BackupServiceException(response.statusCode);
    }
    try {
      final decoded = jsonDecode(response.body);
      if (decoded is! Map<String, dynamic>) {
        throw const FormatException(
          'The encrypted backup response is invalid.',
        );
      }
      return decoded;
    } catch (_) {
      throw const FormatException('The encrypted backup response is invalid.');
    }
  }

  /// Verifies that the active network chain is qualified for encrypted backups.
  Future<void> qualify() async {
    final data = await _request('profiles', '/api/v1/backup-profiles');
    final profiles = data['profiles'];
    if (profiles is! List) {
      throw StateError('This network is not qualified for account backups.');
    }
    final matched = profiles.any((item) {
      if (item is! Map<String, dynamic>) return false;
      try {
        final parsed = WalletChainIdentity.fromJson(item);
        return parsed.profileId == _chain.profileId &&
            parsed.chainId == _chain.chainId &&
            parsed.genesis == _chain.genesis &&
            parsed.checkpoint == _chain.checkpoint;
      } catch (_) {
        return false;
      }
    });
    if (!matched) {
      throw StateError('This network is not qualified for account backups.');
    }
  }

  /// Lists encrypted backups matching the active chain identity.
  Future<List<BackupRecord>> list() async {
    final data = await _request('list', '/api/v1/backups');
    final backups = data['backups'];
    if (backups is! List || backups.length > 128) {
      throw const FormatException('The backup list is invalid.');
    }
    final records = <BackupRecord>[];
    for (final item in backups) {
      if (item is! Map<String, dynamic>) {
        throw const FormatException('Invalid account backup list.');
      }
      final scopeRaw = item['scope'];
      if (scopeRaw is! Map<String, dynamic>) {
        throw const FormatException('Invalid account backup list.');
      }
      final scope = WalletScope.fromJson(scopeRaw);
      if (scope.accountId != _accountId) {
        throw const FormatException('Invalid account backup list.');
      }
      if (_chain.matchesScope(scope)) {
        records.add(_parseRecord(item));
      }
    }
    return records;
  }

  /// Downloads a single encrypted wallet backup record.
  Future<BackupRecord> get(WalletScope scope) async {
    final data = await _request('get', _recordPath(scope));
    return _parseRecord(data, expectedScope: scope);
  }

  /// Uploads an encrypted wallet envelope with CAS revision check.
  Future<BackupRecord> put(
    WalletScope scope,
    int expectedRevision,
    WalletEnvelope envelope,
  ) async {
    if (expectedRevision < 0) {
      throw ArgumentError.value(
        expectedRevision,
        'expectedRevision',
        'Invalid backup revision.',
      );
    }
    final normalized = validateWalletEnvelope(envelope);
    final data = await _request(
      'put',
      _recordPath(scope),
      method: 'PUT',
      body: <String, dynamic>{
        'expectedRevision': expectedRevision,
        'envelope': normalized.toJson(),
        'consent': true,
      },
    );
    final record = _parseRecord(data, expectedScope: scope);
    if (record.revision != expectedRevision + 1 || record.deleted) {
      throw StateError('The backup revision did not advance as expected.');
    }
    return record;
  }

  /// Deletes an encrypted backup record with CAS revision check.
  Future<BackupRecord> delete(WalletScope scope, int expectedRevision) async {
    if (expectedRevision < 1) {
      throw ArgumentError.value(
        expectedRevision,
        'expectedRevision',
        'No backup revision to delete.',
      );
    }
    final data = await _request(
      'delete',
      _recordPath(scope),
      method: 'DELETE',
      body: <String, dynamic>{
        'expectedRevision': expectedRevision,
        'confirm': true,
      },
    );
    final record = _parseRecord(data, expectedScope: scope);
    if (record.revision != expectedRevision + 1 || !record.deleted) {
      throw StateError('The backup deletion was not verified.');
    }
    return record;
  }
}
