import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:lotus_dart/relay_connect.dart';
import 'package:vase/services/biometric_lock_service.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

/// Maximum byte length accepted for a `lotus-relay/v1` pairing URI.
const int maxRelayPairingUriBytes = 512;

/// Default per-minute velocity cap for auto-approved relayed contract calls.
const int defaultRelayMaxCallsPerMinute = 30;

/// Returns `true` when [raw] looks like a `lotus-relay/v1` fragment pairing URI
/// (`https://xpi.cash/w#...` or `https://wallet.lotus.net/connect#...`).
bool isRelayPairingLink(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty || trimmed.length > maxRelayPairingUriBytes) {
    return false;
  }
  final uri = Uri.tryParse(trimmed);
  if (uri == null || uri.scheme.toLowerCase() != 'https') {
    return false;
  }
  final host = uri.host.toLowerCase();
  final validPath =
      (host == 'xpi.cash' && uri.path == '/w') ||
      (host == 'wallet.lotus.net' && uri.path == '/connect');
  return validPath && uri.fragment.isNotEmpty;
}

/// Platform abstraction for keeping the device screen awake while a cross-device
/// relayed session is active (injectable for tests).
abstract class WakelockController {
  Future<void> enable();
  Future<void> disable();
}

/// Default [WakelockController] backed by `wakelock_plus`.
class PlatformWakelockController implements WakelockController {
  const PlatformWakelockController();

  @override
  Future<void> enable() async {
    try {
      await WakelockPlus.enable();
    } on MissingPluginException {
      // Unsupported platform or test binding.
    } on PlatformException {
      // Best-effort keep-awake.
    }
  }

  @override
  Future<void> disable() async {
    try {
      await WakelockPlus.disable();
    } on MissingPluginException {
      // Unsupported platform or test binding.
    } on PlatformException {
      // Best-effort keep-awake.
    }
  }
}

/// User-selected configuration for an optional scoped relayed session allowance.
///
/// Allowances are scoped to `contractCall` intents only by default and bounded
/// by [maxTotalAtoms], optional [maxPerCallAtoms], [ttl], and [maxCallsPerMinute].
class RelayAllowanceConfig {
  final BigInt maxTotalAtoms;
  final BigInt? maxPerCallAtoms;
  final Duration ttl;
  final int maxCallsPerMinute;
  final Set<String> allowedIntentKinds;
  final Map<String, BigInt> maxTokenAtoms;

  const RelayAllowanceConfig({
    required this.maxTotalAtoms,
    this.maxPerCallAtoms,
    this.ttl = const Duration(minutes: 30),
    this.maxCallsPerMinute = defaultRelayMaxCallsPerMinute,
    this.allowedIntentKinds = const <String>{'contractCall'},
    this.maxTokenAtoms = const <String, BigInt>{},
  });
}

/// Active scoped session allowance bound strictly to a single relayed
/// `(sessionId, dappPubHex)` pair.
///
/// Enforces `docs/lotus/wallet-relay-connect.md` §6.2:
/// - Never shared with any other origin or browser-attested origin.
/// - Destroys on session disconnect, revocation, or wallet lock.
/// - Forbids silent `payment` and `burn` allowances on [UnverifiedRelayedOrigin].
class RelaySessionAllowance {
  final String sessionId;
  final String dappPubHex;
  final OriginAttestation originAttestation;
  final Set<String> allowedIntentKinds;
  final BigInt maxTotalAtoms;
  final BigInt? maxPerCallAtoms;
  final DateTime expiresAt;
  final int maxCallsPerMinute;
  final Map<String, BigInt> maxTokenAtoms;

  BigInt _spentAtoms = BigInt.zero;
  final Map<String, BigInt> _spentTokenAtoms = <String, BigInt>{};
  int _callCount = 0;
  final List<DateTime> _recentCallTimestamps = <DateTime>[];

  RelaySessionAllowance({
    required this.sessionId,
    required this.dappPubHex,
    required this.originAttestation,
    required Set<String> allowedIntentKinds,
    required this.maxTotalAtoms,
    this.maxPerCallAtoms,
    required this.expiresAt,
    this.maxCallsPerMinute = defaultRelayMaxCallsPerMinute,
    Map<String, BigInt> maxTokenAtoms = const <String, BigInt>{},
  }) : allowedIntentKinds = Set<String>.unmodifiable(
         _sanitizeIntentKinds(allowedIntentKinds, originAttestation),
       ),
       maxTokenAtoms = Map<String, BigInt>.unmodifiable(<String, BigInt>{
         for (final entry in maxTokenAtoms.entries)
           entry.key.trim().toLowerCase(): entry.value,
       }) {
    if (maxTotalAtoms <= BigInt.zero) {
      throw ArgumentError.value(
        maxTotalAtoms,
        'maxTotalAtoms',
        'must be positive',
      );
    }
    if (maxPerCallAtoms != null && maxPerCallAtoms! <= BigInt.zero) {
      throw ArgumentError.value(
        maxPerCallAtoms,
        'maxPerCallAtoms',
        'must be positive',
      );
    }
    if (maxCallsPerMinute <= 0) {
      throw ArgumentError.value(
        maxCallsPerMinute,
        'maxCallsPerMinute',
        'must be positive',
      );
    }
    for (final entry in this.maxTokenAtoms.entries) {
      if (entry.key.isEmpty || entry.value <= BigInt.zero) {
        throw ArgumentError.value(
          entry.value,
          'maxTokenAtoms[${entry.key}]',
          'must be positive',
        );
      }
    }
  }

  /// Strips forbidden silent `payment`/`burn` intents on unverified origins.
  static Set<String> _sanitizeIntentKinds(
    Set<String> requested,
    OriginAttestation attestation,
  ) {
    if (attestation is UnverifiedRelayedOrigin) {
      return requested
          .where((k) => k != 'payment' && k != 'burn')
          .toSet();
    }
    return requested.toSet();
  }

  BigInt get spentAtoms => _spentAtoms;
  BigInt get remainingAtoms => maxTotalAtoms - _spentAtoms;
  Map<String, BigInt> get spentTokenAtoms =>
      Map<String, BigInt>.unmodifiable(_spentTokenAtoms);
  BigInt remainingTokenAtoms(String tokenId) {
    final key = tokenId.trim().toLowerCase();
    final cap = maxTokenAtoms[key];
    if (cap == null) return BigInt.zero;
    return cap - (_spentTokenAtoms[key] ?? BigInt.zero);
  }

  int get callCount => _callCount;

  bool isExpired(DateTime now) => !expiresAt.isAfter(now.toUtc());

  /// Evaluates whether a single request can be auto-approved under this
  /// allowance. MUST only be called while holding the single-writer spend mutex.
  RelaySpendCheckResult check({
    required String requestSessionId,
    required String requestDappPubHex,
    required String intentKind,
    required BigInt amountAtoms,
    required DateTime now,
    Map<String, BigInt> tokenOutflowAtoms = const <String, BigInt>{},
  }) {
    if (requestSessionId != sessionId || requestDappPubHex != dappPubHex) {
      return const RelaySpendCheckResult.denied(
        code: 'ALLOWANCE_SCOPE_MISMATCH',
        message: 'Allowance is bound strictly to its own session key.',
      );
    }
    if (originAttestation is UnverifiedRelayedOrigin &&
        (intentKind == 'payment' || intentKind == 'burn')) {
      return const RelaySpendCheckResult.denied(
        code: 'UNVERIFIED_ORIGIN_FORBIDDEN',
        message:
            'Silent payment or burn allowances are forbidden on unverified remote origins.',
      );
    }
    if (!allowedIntentKinds.contains(intentKind)) {
      return RelaySpendCheckResult.denied(
        code: 'INTENT_NOT_ALLOWED',
        message: 'Intent "$intentKind" is not covered by the session allowance.',
      );
    }
    final utcNow = now.toUtc();
    if (isExpired(utcNow)) {
      return const RelaySpendCheckResult.denied(
        code: 'ALLOWANCE_EXPIRED',
        message: 'Session allowance has expired.',
      );
    }
    if (amountAtoms < BigInt.zero) {
      return const RelaySpendCheckResult.denied(
        code: 'INVALID_REQUEST',
        message: 'Spend amount must be non-negative.',
      );
    }
    if (maxPerCallAtoms != null && amountAtoms > maxPerCallAtoms!) {
      return const RelaySpendCheckResult.denied(
        code: 'PER_CALL_CAP_EXCEEDED',
        message: 'Request exceeds per-call allowance cap.',
      );
    }
    if (_spentAtoms + amountAtoms > maxTotalAtoms) {
      return const RelaySpendCheckResult.denied(
        code: 'ALLOWANCE_EXCEEDED',
        message: 'Request would exceed total session allowance cap.',
      );
    }
    for (final entry in tokenOutflowAtoms.entries) {
      final tokenId = entry.key.trim().toLowerCase();
      final outflow = entry.value;
      if (outflow < BigInt.zero) {
        return const RelaySpendCheckResult.denied(
          code: 'INVALID_REQUEST',
          message: 'Token spend amount must be non-negative.',
        );
      }
      if (outflow == BigInt.zero) continue;
      final tokenCap = maxTokenAtoms[tokenId];
      if (tokenCap == null) {
        return RelaySpendCheckResult.denied(
          code: 'TOKEN_ALLOWANCE_NOT_ALLOWED',
          message:
              'Token outflow for $tokenId is not covered by the session allowance.',
        );
      }
      final alreadySpent = _spentTokenAtoms[tokenId] ?? BigInt.zero;
      if (alreadySpent + outflow > tokenCap) {
        return RelaySpendCheckResult.denied(
          code: 'TOKEN_ALLOWANCE_EXCEEDED',
          message:
              'Request would exceed session token allowance cap for $tokenId.',
        );
      }
    }
    final cutoff = utcNow.subtract(const Duration(minutes: 1));
    _recentCallTimestamps.removeWhere((ts) => !ts.isAfter(cutoff));
    if (_recentCallTimestamps.length >= maxCallsPerMinute) {
      return const RelaySpendCheckResult.denied(
        code: 'VELOCITY_CAP_EXCEEDED',
        message: 'Per-minute request velocity cap exceeded.',
      );
    }
    return const RelaySpendCheckResult.allowed();
  }

  /// Records a committed spend. MUST only be called while holding the
  /// single-writer spend mutex immediately after [check] succeeds.
  void recordSpend(
    BigInt amountAtoms,
    DateTime now, {
    Map<String, BigInt> tokenOutflowAtoms = const <String, BigInt>{},
  }) {
    _spentAtoms += amountAtoms;
    for (final entry in tokenOutflowAtoms.entries) {
      if (entry.value <= BigInt.zero) continue;
      final tokenId = entry.key.trim().toLowerCase();
      _spentTokenAtoms[tokenId] =
          (_spentTokenAtoms[tokenId] ?? BigInt.zero) + entry.value;
    }
    _callCount++;
    _recentCallTimestamps.add(now.toUtc());
  }

  /// Serializes a summary safe to return in `session_settle`.
  Map<String, Object?> toSettlementSummary() => <String, Object?>{
    'allowedIntentKinds': allowedIntentKinds.toList(growable: false),
    'maxTotalAtoms': maxTotalAtoms.toString(),
    if (maxPerCallAtoms != null) 'maxPerCallAtoms': maxPerCallAtoms.toString(),
    if (maxTokenAtoms.isNotEmpty)
      'maxTokenAtoms': <String, String>{
        for (final e in maxTokenAtoms.entries) e.key: e.value.toString(),
      },
    'expiresAt': expiresAt.toUtc().toIso8601String(),
    'maxCallsPerMinute': maxCallsPerMinute,
  };
}

/// Outcome of checking a relayed request against a [RelaySessionAllowance].
class RelaySpendCheckResult {
  final bool allowed;
  final String? code;
  final String? message;

  const RelaySpendCheckResult.allowed()
    : allowed = true,
      code = null,
      message = null;

  const RelaySpendCheckResult.denied({
    required this.code,
    required this.message,
  }) : allowed = false;
}

/// Pending pairing handshake awaiting user review in the approval sheet.
class PendingRelaySession {
  final RelayPairingUri pairingUri;
  final RelaySessionClient client;
  final PendingSessionProposal proposal;

  const PendingRelaySession({
    required this.pairingUri,
    required this.client,
    required this.proposal,
  });
}

/// Result returned by a [RelayRequestExecutor] for an incoming JSON-RPC request.
class RelayRpcExecutionResult {
  final Object? result;
  final int? errorCode;
  final String? errorMessage;
  final String? errorDataCode;
  final BigInt? actualSpendAtoms;
  final Map<String, BigInt>? actualTokenSpendAtoms;

  /// The user approved this request on the screen, so it does not use up the allowance.
  final bool userApproved;

  const RelayRpcExecutionResult.ok(
    this.result, {
    this.actualSpendAtoms,
    this.actualTokenSpendAtoms,
    this.userApproved = false,
  }) : errorCode = null,
       errorMessage = null,
       errorDataCode = null;

  const RelayRpcExecutionResult.error({
    required this.errorCode,
    required this.errorMessage,
    this.errorDataCode,
  }) : result = null,
       actualSpendAtoms = null,
       actualTokenSpendAtoms = null,
       userApproved = false;

  bool get isOk => errorCode == null;
}

/// Callback that fulfills an approved incoming JSON-RPC request on an active
/// relayed session.
typedef RelayRequestExecutor =
    Future<RelayRpcExecutionResult> Function(
      ActiveRelaySession session,
      Map<String, Object?> request, {
      required bool autoApproved,
    });

/// Factory for creating [RelaySessionClient] instances (injectable for tests).
typedef RelaySessionClientFactory =
    RelaySessionClient Function({required bool allowLocalhost});

/// Text that a site wrote, on one line. New lines or text direction marks would let it look
/// like lines of the wallet itself.
String singleLineSiteText(String text) => text
    .replaceAll(
      RegExp(
        r'[\s\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+',
      ),
      ' ',
    )
    .trim();

/// An active, approved `lotus-relay/v1` wallet session.
class ActiveRelaySession {
  final String sessionTopic;
  final RelaySessionClient client;
  final SessionProposal proposal;
  final OriginAttestation originAttestation;
  final String sasCode;
  final String sasDisplay;
  final String relayHost;
  final bool isDefaultRelay;
  final DateTime connectedAt;
  RelaySessionAllowance? allowance;

  ActiveRelaySession({
    required this.sessionTopic,
    required this.client,
    required this.proposal,
    required this.originAttestation,
    required this.sasCode,
    required this.sasDisplay,
    required this.relayHost,
    required this.isDefaultRelay,
    required this.connectedAt,
    this.allowance,
  });

  RelaySessionState get state => client.state;

  bool get isUnverified => originAttestation is UnverifiedRelayedOrigin;

  String get displayName {
    final name = singleLineSiteText(proposal.metadata?.name ?? '');
    if (name.isNotEmpty) return name;
    final origin = switch (originAttestation) {
      DomainAttestedOrigin(:final origin) => origin,
      BrowserAttestedOrigin(:final origin) => origin,
      UnverifiedRelayedOrigin(:final claimedOrigin) => claimedOrigin ?? '',
    };
    if (origin.isNotEmpty) {
      final parsed = Uri.tryParse(origin);
      if (parsed != null && parsed.host.isNotEmpty) return parsed.host;
      return singleLineSiteText(origin);
    }
    return 'Remote App';
  }
}

/// Simple FIFO single-writer async mutex.
///
/// Guarantees that concurrent mobile wake bursts are serialized one-at-a-time
/// so allowance checks and `spentAtoms` debits never race (zero TOCTOU).
class AsyncSpendMutex {
  Future<void> _tail = Future<void>.value();

  Future<T> synchronized<T>(Future<T> Function() action) {
    final previous = _tail;
    final completer = Completer<void>();
    _tail = completer.future;
    return previous.then((_) async {
      try {
        return await action();
      } finally {
        completer.complete();
      }
    });
  }
}

/// Manages active `lotus-relay/v1` sessions in Vase Flutter client:
/// - Routes pairing URIs into [RelaySessionClient] handshakes
/// - Enforces [OriginAttestation] invariants & scoped [RelaySessionAllowance]
/// - Serializes relayed spend requests behind a single-writer [AsyncSpendMutex]
/// - Drops expired queued requests (`expiresAt <= now`)
/// - Auto-revokes all sessions & allowances on wallet lock
/// - Reconnects cleanly on `AppLifecycleState.resumed` (`afterSeq` catch-up)
/// - Manages optional `wakelock_plus` keep-awake state
class RelaySessionManager extends ChangeNotifier {
  RelaySessionManager({
    RelaySessionClientFactory? clientFactory,
    WakelockController? wakelockController,
    DateTime Function()? clock,
    this.allowLocalhost = false,
    this.requestExecutor,
  }) : _clientFactory =
           clientFactory ??
           (({required bool allowLocalhost}) => RelaySessionClient(
             role: RelayRole.wallet,
             allowLocalhost: allowLocalhost,
           )),
       _wakelock = wakelockController ?? const PlatformWakelockController(),
       _clock = clock ?? DateTime.now;

  final RelaySessionClientFactory _clientFactory;
  final WakelockController _wakelock;
  final DateTime Function() _clock;
  final bool allowLocalhost;
  RelayRequestExecutor? requestExecutor;

  final AsyncSpendMutex _spendMutex = AsyncSpendMutex();
  final Map<String, ActiveRelaySession> _sessions =
      <String, ActiveRelaySession>{};
  final Map<String, List<StreamSubscription<dynamic>>> _subscriptions =
      <String, List<StreamSubscription<dynamic>>>{};

  BiometricLockService? _biometricLock;
  bool _keepAwakeEnabled = false;
  bool _isPaused = false;
  String? _lastSecurityAlert;
  bool _disposed = false;

  List<ActiveRelaySession> get sessions =>
      List<ActiveRelaySession>.unmodifiable(_sessions.values);

  bool get hasActiveSession => _sessions.isNotEmpty;

  ActiveRelaySession? get activeSession =>
      _sessions.isEmpty ? null : _sessions.values.last;

  bool get keepAwakeEnabled => _keepAwakeEnabled;
  bool get isPaused => _isPaused;
  String? get lastSecurityAlert => _lastSecurityAlert;
  bool get isWalletLocked => _biometricLock?.locked ?? false;

  void setRequestExecutor(RelayRequestExecutor? executor) {
    requestExecutor = executor;
  }

  void clearSecurityAlert() {
    if (_lastSecurityAlert == null) return;
    _lastSecurityAlert = null;
    _notify();
  }

  /// Attaches a [BiometricLockService] so locking the wallet immediately
  /// revokes all active relayed sessions and destroys their allowances.
  void attachBiometricLock(BiometricLockService? lockService) {
    if (identical(_biometricLock, lockService)) return;
    _biometricLock?.removeListener(_onBiometricLockChanged);
    _biometricLock = lockService;
    _biometricLock?.addListener(_onBiometricLockChanged);
    if (_biometricLock?.locked == true && hasActiveSession) {
      unawaited(revokeAll(reason: 'wallet_locked'));
    }
  }

  void _onBiometricLockChanged() {
    if (_biometricLock?.locked == true && hasActiveSession) {
      unawaited(revokeAll(reason: 'wallet_locked'));
    }
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  /// Parses [rawUri], connects to the relay, and awaits the dapp's
  /// `session_propose` payload.
  Future<PendingRelaySession> joinPairing(String rawUri) async {
    final parsed = parseRelayPairingUri(
      rawUri,
      allowLocalhost: allowLocalhost,
    );
    final client = _clientFactory(allowLocalhost: allowLocalhost);
    try {
      final proposal = await client.joinPairing(rawUri);
      return PendingRelaySession(
        pairingUri: parsed,
        client: client,
        proposal: proposal,
      );
    } catch (_) {
      parsed.zeroize();
      await client.close();
      rethrow;
    }
  }

  /// Approves a [PendingRelaySession], establishes its optional scoped
  /// [RelaySessionAllowance], settles the handshake, and activates RPC handling.
  Future<ActiveRelaySession> approveProposal(
    PendingRelaySession pending, {
    required List<String> approvedChains,
    required List<String> approvedMethods,
    List<String>? accounts,
    RelayAllowanceConfig? allowanceConfig,
  }) async {
    if (isWalletLocked) {
      await rejectProposal(pending);
      throw StateError('Cannot approve relayed session while wallet is locked');
    }

    final now = _clock().toUtc();
    RelaySessionAllowance? allowance;
    if (allowanceConfig != null) {
      allowance = RelaySessionAllowance(
        sessionId: pending.proposal.sessionTopic,
        dappPubHex: pending.proposal.proposal.dappPubHex,
        originAttestation: pending.proposal.originAttestation,
        allowedIntentKinds: allowanceConfig.allowedIntentKinds,
        maxTotalAtoms: allowanceConfig.maxTotalAtoms,
        maxPerCallAtoms: allowanceConfig.maxPerCallAtoms,
        expiresAt: now.add(allowanceConfig.ttl),
        maxCallsPerMinute: allowanceConfig.maxCallsPerMinute,
        maxTokenAtoms: allowanceConfig.maxTokenAtoms,
      );
    }

    await pending.proposal.approve(
      approvedChains: approvedChains,
      approvedMethods: approvedMethods,
      accounts: accounts,
      allowance: allowance?.toSettlementSummary(),
    );
    pending.pairingUri.zeroize();

    final session = ActiveRelaySession(
      sessionTopic: pending.proposal.sessionTopic,
      client: pending.client,
      proposal: pending.proposal.proposal,
      originAttestation: pending.proposal.originAttestation,
      sasCode: pending.proposal.sasCode,
      sasDisplay: pending.proposal.sasDisplay,
      relayHost: pending.pairingUri.relay.host,
      isDefaultRelay: pending.pairingUri.relay.isDefaultRelay,
      connectedAt: now,
      allowance: allowance,
    );

    _sessions[session.sessionTopic] = session;
    _attachSessionListeners(session);
    await _syncWakelock();
    _notify();
    return session;
  }

  /// Rejects a [PendingRelaySession] and closes its temporary relay client.
  Future<void> rejectProposal(PendingRelaySession pending) async {
    pending.pairingUri.zeroize();
    try {
      await pending.proposal.reject();
    } catch (_) {
      await pending.client.close();
    }
  }

  void _attachSessionListeners(ActiveRelaySession session) {
    final topic = session.sessionTopic;
    final subs = <StreamSubscription<dynamic>>[
      session.client.onMessage.listen((msg) {
        unawaited(_handleSessionMessage(session, msg));
      }),
      session.client.onStateChange.listen((state) {
        if (state == RelaySessionState.revoked ||
            state == RelaySessionState.killed ||
            state == RelaySessionState.closed) {
          unawaited(_removeSession(topic));
        } else {
          _notify();
        }
      }),
      session.client.onSecurityEvent.listen((event) {
        _lastSecurityAlert = event.message;
        _notify();
      }),
    ];
    _subscriptions[topic] = subs;
  }

  Future<void> _handleSessionMessage(
    ActiveRelaySession session,
    Map<String, Object?> message,
  ) async {
    if (message['type'] == 'session_revoke') {
      await _removeSession(session.sessionTopic);
      return;
    }
    if (message['jsonrpc'] == '2.0' && message.containsKey('method')) {
      await handleIncomingRequest(session, message);
    }
  }

  /// Processes a relayed JSON-RPC 2.0 request strictly serialized through the
  /// single-writer [_spendMutex].
  ///
  /// Exposed for deterministic concurrency/TOCTOU unit testing.
  Future<RelayRpcExecutionResult> handleIncomingRequest(
    ActiveRelaySession session,
    Map<String, Object?> request,
  ) {
    return _spendMutex.synchronized(() async {
      final id = request['id'];
      final method = request['method'] as String? ?? '';
      final rawParams = request['params'];
      final params = rawParams is Map<String, Object?>
          ? rawParams
          : const <String, Object?>{};

      // 1. Verify session is still active and wallet is unlocked.
      if (!_sessions.containsKey(session.sessionTopic) ||
          session.client.state != RelaySessionState.active) {
        return const RelayRpcExecutionResult.error(
          errorCode: -32000,
          errorMessage: 'Session is no longer active.',
          errorDataCode: 'SESSION_REVOKED',
        );
      }
      if (isWalletLocked) {
        await revokeAll(reason: 'wallet_locked');
        return const RelayRpcExecutionResult.error(
          errorCode: -32001,
          errorMessage: 'Wallet is locked.',
          errorDataCode: 'WALLET_LOCKED',
        );
      }

      // 2. Drop expired queued requests (`expiresAt <= now`).
      final now = _clock().toUtc();
      final expiresAt = _extractExpiresAt(params);
      if (expiresAt != null && !expiresAt.isAfter(now)) {
        final expiredResult = const RelayRpcExecutionResult.error(
          errorCode: -32002,
          errorMessage: 'Queued request expired before execution.',
          errorDataCode: 'EXPIRED_REQUEST',
        );
        await _sendRpcReply(session, id, expiredResult);
        return expiredResult;
      }

      // 3. Enforce allowance + OriginAttestation invariants for spend intents.
      var autoApproved = false;
      BigInt? spendAtoms;
      if (method == 'wallet_fulfillIntent') {
        final intent = params['intent'] is Map<String, Object?>
            ? params['intent']! as Map<String, Object?>
            : const <String, Object?>{};
        final intentKind = (intent['kind'] as String? ?? '').trim();
        spendAtoms = _extractSpendAtoms(intent, params);

        if (session.originAttestation is UnverifiedRelayedOrigin &&
            (intentKind == 'payment' || intentKind == 'burn')) {
          final forbiddenResult = const RelayRpcExecutionResult.error(
            errorCode: -32003,
            errorMessage:
                'Silent payment or burn allowances are forbidden on unverified remote origins.',
            errorDataCode: 'UNVERIFIED_ORIGIN_FORBIDDEN',
          );
          await _sendRpcReply(session, id, forbiddenResult);
          return forbiddenResult;
        }

        final allowance = session.allowance;
        if (allowance != null) {
          final check = allowance.check(
            requestSessionId: session.sessionTopic,
            requestDappPubHex: session.proposal.dappPubHex,
            intentKind: intentKind,
            amountAtoms: spendAtoms,
            now: now,
          );
          // The executor asks the user about a contract call that the allowance does not cover.
          if (!check.allowed && intentKind != 'contractCall') {
            final deniedResult = RelayRpcExecutionResult.error(
              errorCode: -32005,
              errorMessage: check.message ?? 'Session allowance check failed.',
              errorDataCode: check.code,
            );
            await _sendRpcReply(session, id, deniedResult);
            return deniedResult;
          }
          autoApproved = check.allowed;
        } else if (requestExecutor == null) {
          final deniedResult = const RelayRpcExecutionResult.error(
            errorCode: -32601,
            errorMessage: 'No request executor configured for relayed session.',
            errorDataCode: 'METHOD_NOT_SUPPORTED',
          );
          await _sendRpcReply(session, id, deniedResult);
          return deniedResult;
        }
      }

      // 4. Execute request while still holding the single-writer spend mutex.
      final executor = requestExecutor;
      RelayRpcExecutionResult outcome;
      if (executor == null) {
        outcome = const RelayRpcExecutionResult.error(
          errorCode: -32601,
          errorMessage: 'No request executor configured for relayed session.',
          errorDataCode: 'METHOD_NOT_SUPPORTED',
        );
      } else {
        try {
          outcome = await executor(session, request, autoApproved: autoApproved);
        } catch (e) {
          outcome = RelayRpcExecutionResult.error(
            errorCode: -32603,
            errorMessage: 'Relayed request execution failed: $e',
            errorDataCode: 'INTERNAL_ERROR',
          );
        }
      }

      // 5. Commit spend atomically under the mutex on success.
      final committedSpend = outcome.actualSpendAtoms ?? spendAtoms;
      if (outcome.isOk &&
          autoApproved &&
          !outcome.userApproved &&
          committedSpend != null) {
        session.allowance?.recordSpend(
          committedSpend,
          _clock().toUtc(),
          tokenOutflowAtoms:
              outcome.actualTokenSpendAtoms ?? const <String, BigInt>{},
        );
        _notify();
      }

      await _sendRpcReply(session, id, outcome);
      return outcome;
    });
  }

  Future<void> _sendRpcReply(
    ActiveRelaySession session,
    Object? id,
    RelayRpcExecutionResult outcome,
  ) async {
    if (id == null || session.client.state != RelaySessionState.active) return;
    final payload = <String, Object?>{
      'jsonrpc': '2.0',
      'id': id,
      if (outcome.isOk)
        'result': outcome.result
      else
        'error': <String, Object?>{
          'code': outcome.errorCode,
          'message': outcome.errorMessage,
          if (outcome.errorDataCode != null)
            'data': <String, Object?>{'code': outcome.errorDataCode},
        },
    };
    try {
      await session.client.sendJsonRpc(payload);
    } catch (_) {
      // Best-effort delivery if socket closed concurrently.
    }
  }

  DateTime? _extractExpiresAt(Map<String, Object?> params) {
    Object? raw = params['expiresAt'];
    if (raw == null && params['intent'] is Map<String, Object?>) {
      raw = (params['intent']! as Map<String, Object?>)['expiresAt'];
    }
    if (raw == null) return null;
    if (raw is String && raw.trim().isNotEmpty) {
      return DateTime.tryParse(raw.trim())?.toUtc();
    }
    if (raw is int) {
      // Heuristic: values > 1e12 are milliseconds since epoch; smaller are seconds.
      return raw > 1000000000000
          ? DateTime.fromMillisecondsSinceEpoch(raw, isUtc: true)
          : DateTime.fromMillisecondsSinceEpoch(raw * 1000, isUtc: true);
    }
    return null;
  }

  BigInt _extractSpendAtoms(
    Map<String, Object?> intent,
    Map<String, Object?> params,
  ) {
    final raw =
        intent['amountAtoms'] ??
        intent['stakeAtoms'] ??
        intent['valueAtoms'] ??
        intent['maxSpendAtoms'] ??
        params['amountAtoms'];
    if (raw == null) return BigInt.zero;
    if (raw is BigInt) return raw;
    if (raw is int) return BigInt.from(raw);
    if (raw is String) return BigInt.tryParse(raw.trim()) ?? BigInt.zero;
    return BigInt.zero;
  }

  /// Toggles the optional `wakelock_plus` keep-awake setting for cross-device play.
  Future<void> setKeepAwake(bool enabled) async {
    if (_keepAwakeEnabled == enabled) return;
    _keepAwakeEnabled = enabled;
    await _syncWakelock();
    _notify();
  }

  Future<void> _syncWakelock() async {
    if (_keepAwakeEnabled && hasActiveSession && !isWalletLocked) {
      await _wakelock.enable();
    } else {
      await _wakelock.disable();
    }
  }

  /// Handles Flutter [AppLifecycleState] transitions:
  /// pauses cleanly when backgrounded and triggers `afterSeq` mailbox catch-up
  /// reconnect on [AppLifecycleState.resumed].
  Future<void> onAppLifecycleStateChanged(AppLifecycleState state) async {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      _isPaused = true;
      return;
    }
    if (state == AppLifecycleState.resumed) {
      _isPaused = false;
      if (isWalletLocked) {
        if (hasActiveSession) {
          await revokeAll(reason: 'wallet_locked');
        }
        return;
      }
      await reconnectAll();
    }
  }

  /// Reconnects all active sessions with `afterSeq` mailbox catch-up.
  Future<void> reconnectAll() async {
    for (final session in _sessions.values.toList(growable: false)) {
      if (session.client.state == RelaySessionState.active ||
          session.client.state == RelaySessionState.reconnecting) {
        try {
          await session.client.reconnect();
        } catch (_) {
          // RelaySessionClient schedules backoff reconnect automatically.
        }
      }
    }
    _notify();
  }

  /// Revokes a single active session, destroys its allowance, and updates wakelock.
  Future<void> revokeSession(
    String sessionTopic, {
    String reason = 'user_revoked',
  }) async {
    final session = _sessions.remove(sessionTopic);
    if (session == null) return;
    session.allowance = null;
    await _syncWakelock();
    _notify();
    await _cancelSubscriptions(sessionTopic);
    try {
      await session.client.revoke(reason: reason);
    } catch (_) {
      await session.client.close();
    }
  }

  /// Revokes all active sessions, destroys all allowances, and disables wakelock.
  Future<void> revokeAll({String reason = 'user_revoked'}) async {
    final removed = <ActiveRelaySession>[];
    final topics = _sessions.keys.toList(growable: false);
    for (final topic in topics) {
      final session = _sessions.remove(topic);
      if (session == null) continue;
      session.allowance = null;
      removed.add(session);
    }
    await _syncWakelock();
    _notify();
    for (final session in removed) {
      await _cancelSubscriptions(session.sessionTopic);
      try {
        await session.client.revoke(reason: reason);
      } catch (_) {
        await session.client.close();
      }
    }
  }

  Future<void> _removeSession(String sessionTopic) async {
    final session = _sessions.remove(sessionTopic);
    if (session == null) return;
    session.allowance = null;
    await _cancelSubscriptions(sessionTopic);
    await _syncWakelock();
    _notify();
  }

  Future<void> _cancelSubscriptions(String sessionTopic) async {
    final subs = _subscriptions.remove(sessionTopic);
    if (subs == null) return;
    for (final sub in subs) {
      await sub.cancel();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _biometricLock?.removeListener(_onBiometricLockChanged);
    unawaited(revokeAll(reason: 'manager_disposed'));
    super.dispose();
  }
}
