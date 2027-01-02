import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:web_socket_channel/web_socket_channel.dart';

import 'origin_attestation.dart';
import 'relay_crypto.dart';
import 'relay_uri.dart';

/// Factory for opening a WebSocket connection (injectable for tests).
typedef RelayWebSocketFactory = WebSocketChannel Function(Uri uri);

/// Default 25-second heartbeat interval per `lotus-relay/v1` §1.2 / §3.2.
const Duration defaultRelayHeartbeatInterval = Duration(seconds: 25);

/// Default message TTL in seconds (`300s` = 5 minutes).
const int defaultRelayMessageTtlSec = 300;

/// Largest plaintext that fits in one 65,536-byte relay frame after padding, encryption and base64url.
const int relaySingleFrameMaxBytes = 48000;

/// Bytes of a larger message carried by each part, as in the TypeScript SDK.
const int relayChunkSliceBytes = 24576;

/// Wait before a message that the relay refused for lack of room is sent again.
const Duration relayRefusedRetryDelay = Duration(seconds: 2);

/// Role of a peer in a `lotus-relay/v1` session.
enum RelayRole { dapp, wallet }

/// Lifecycle state of a [RelaySessionClient].
enum RelaySessionState {
  idle,
  connecting,
  pairing,
  awaitingApproval,
  active,
  reconnecting,
  closed,
  revoked,
  killed,
}

/// Optional dapp metadata carried in `session_propose`.
class RelayDappMetadata {
  final String? name;
  final String? icon;
  final String? url;

  const RelayDappMetadata({this.name, this.icon, this.url});

  Map<String, Object?> toJson() => {
    if (name != null) 'name': name,
    if (icon != null) 'icon': icon,
    if (url != null) 'url': url,
  };

  factory RelayDappMetadata.fromJson(Map<String, Object?> json) =>
      RelayDappMetadata(
        name: json['name'] as String?,
        icon: json['icon'] as String?,
        url: json['url'] as String?,
      );
}

/// Decrypted `session_propose` payload from a dapp.
class SessionProposal {
  final int version;
  final String dappPubHex;
  final String claimedOrigin;
  final List<String> requestedChains;
  final List<String> requestedMethods;
  final DomainAttestationProof? domainAttestation;
  final RelayDappMetadata? metadata;

  const SessionProposal({
    this.version = 1,
    required this.dappPubHex,
    required this.claimedOrigin,
    required this.requestedChains,
    required this.requestedMethods,
    this.domainAttestation,
    this.metadata,
  });

  Map<String, Object?> toJson() => {
    'type': 'session_propose',
    'version': version,
    'dappPub': dappPubHex,
    'claimedOrigin': claimedOrigin,
    'requestedChains': requestedChains,
    'requestedMethods': requestedMethods,
    if (domainAttestation != null)
      'domainAttestation': domainAttestation!.toJson(),
    if (metadata != null) 'metadata': metadata!.toJson(),
  };

  factory SessionProposal.fromJson(Map<String, Object?> json) {
    if (json['type'] != 'session_propose' || json['version'] != 1) {
      throw const FormatException('Invalid session_propose payload');
    }
    final dappPub = json['dappPub'];
    final claimedOrigin = json['claimedOrigin'];
    final chains = json['requestedChains'];
    final methods = json['requestedMethods'];
    if (dappPub is! String ||
        dappPub.length != 64 ||
        claimedOrigin is! String ||
        chains is! List ||
        methods is! List) {
      throw const FormatException('Malformed session_propose fields');
    }
    final rawAtt = json['domainAttestation'];
    final rawMeta = json['metadata'];
    return SessionProposal(
      version: 1,
      dappPubHex: dappPub,
      claimedOrigin: claimedOrigin,
      requestedChains: chains.cast<String>(),
      requestedMethods: methods.cast<String>(),
      domainAttestation: rawAtt is Map<String, Object?>
          ? DomainAttestationProof.fromJson(rawAtt)
          : null,
      metadata: rawMeta is Map<String, Object?>
          ? RelayDappMetadata.fromJson(rawMeta)
          : null,
    );
  }
}

/// Decrypted `session_settle` payload from a wallet.
class SessionSettlement {
  final int version;
  final String walletPubHex;
  final List<String> approvedChains;
  final List<String> approvedMethods;
  final List<String>? accounts;
  final Map<String, Object?>? allowance;

  const SessionSettlement({
    this.version = 1,
    required this.walletPubHex,
    required this.approvedChains,
    required this.approvedMethods,
    this.accounts,
    this.allowance,
  });

  Map<String, Object?> toJson() => {
    'type': 'session_settle',
    'version': version,
    'walletPub': walletPubHex,
    'approvedChains': approvedChains,
    'approvedMethods': approvedMethods,
    if (accounts != null) 'accounts': accounts,
    if (allowance != null) 'allowance': allowance,
  };

  factory SessionSettlement.fromJson(Map<String, Object?> json) {
    if (json['type'] != 'session_settle' || json['version'] != 1) {
      throw const FormatException('Invalid session_settle payload');
    }
    final walletPub = json['walletPub'];
    final chains = json['approvedChains'];
    final methods = json['approvedMethods'];
    if (walletPub is! String ||
        walletPub.length != 64 ||
        chains is! List ||
        methods is! List) {
      throw const FormatException('Malformed session_settle fields');
    }
    final rawAccounts = json['accounts'];
    final rawAllowance = json['allowance'];
    return SessionSettlement(
      version: 1,
      walletPubHex: walletPub,
      approvedChains: chains.cast<String>(),
      approvedMethods: methods.cast<String>(),
      accounts: rawAccounts is List ? rawAccounts.cast<String>() : null,
      allowance: rawAllowance is Map<String, Object?>
          ? Map<String, Object?>.from(rawAllowance)
          : null,
    );
  }
}

/// Pending proposal presented to the wallet user for approval.
class PendingSessionProposal {
  final SessionProposal proposal;
  final OriginAttestation originAttestation;
  final String sessionTopic;
  final String sasCode;
  final String sasDisplay;
  final bool isDefaultRelay;
  final Future<void> Function({
    required List<String> approvedChains,
    required List<String> approvedMethods,
    List<String>? accounts,
    Map<String, Object?>? allowance,
  })
  approve;
  final Future<void> Function() reject;

  const PendingSessionProposal({
    required this.proposal,
    required this.originAttestation,
    required this.sessionTopic,
    required this.sasCode,
    required this.sasDisplay,
    required this.isDefaultRelay,
    required this.approve,
    required this.reject,
  });
}

/// Security / lifecycle event emitted by [RelaySessionClient].
class RelaySecurityEvent {
  final RelayCryptoErrorCode code;
  final String message;

  const RelaySecurityEvent(this.code, this.message);
}

/// Pure-WSS `lotus-relay/v1` session client supporting both dapp and wallet roles.
class RelaySessionClient {
  final RelayRole role;
  final bool allowLocalhost;
  final Duration heartbeatInterval;
  final Duration initialReconnectDelay;
  final Duration maxReconnectDelay;
  final RelayWebSocketFactory _wsFactory;
  final http.Client? _httpClient;
  final DateTime Function() _clock;

  RelayEndpoint? _endpoint;
  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _wsSub;
  Timer? _heartbeatTimer;
  Timer? _reconnectTimer;
  int _reconnectAttempt = 0;
  int _cmdCounter = 0;
  DateTime? _lastPongAt;

  // Published messages that the relay has not confirmed. It keeps every message of a topic for its
  // TTL, acked or not, and refuses a new one while 32 messages or 256 KiB are kept. A refused answer
  // is lost unless it is sent again: the payment is then mined and the site never learns it.
  final Map<Object, ({Map<String, Object?> frame, DateTime until})>
  _unconfirmed = {};

  RelaySessionState _state = RelaySessionState.idle;
  final StreamController<RelaySessionState> _stateController =
      StreamController<RelaySessionState>.broadcast();
  final StreamController<Map<String, Object?>> _messageController =
      StreamController<Map<String, Object?>>.broadcast();
  final StreamController<RelaySecurityEvent> _securityController =
      StreamController<RelaySecurityEvent>.broadcast();

  // Active subscriptions & per-topic relaySeq cursor for mailbox catch-up.
  final Set<String> _subscribedTopics = <String>{};
  final Map<String, int> _lastRelaySeqByTopic = <String, int>{};

  // Pairing-phase ephemeral state (zeroized immediately after topic rotation).
  Uint8List? _symKey;
  PairingKeys? _pairingKeys;
  RelayKeyPair? _ephemeralKeyPair;
  String? _claimedOrigin;
  Completer<SessionSettlement>? _settleCompleter;
  Completer<PendingSessionProposal>? _proposalCompleter;

  // Active session state.
  SessionKeys? _sessionKeys;
  RelayChannelCrypto? _channelCrypto;
  OriginAttestation? _originAttestation;
  final Set<String> _seenRequestIds = <String>{};
  final Map<String, Map<int, Uint8List>> _partsByChunkId = {};

  RelaySessionClient({
    required this.role,
    this.allowLocalhost = false,
    this.heartbeatInterval = defaultRelayHeartbeatInterval,
    this.initialReconnectDelay = const Duration(milliseconds: 250),
    this.maxReconnectDelay = const Duration(seconds: 30),
    RelayWebSocketFactory? webSocketFactory,
    http.Client? httpClient,
    DateTime Function()? clock,
  }) : _wsFactory = webSocketFactory ?? WebSocketChannel.connect,
       _httpClient = httpClient,
       _clock = clock ?? DateTime.now;

  /// Current session lifecycle state.
  RelaySessionState get state => _state;

  /// Stream of lifecycle state transitions.
  Stream<RelaySessionState> get onStateChange => _stateController.stream;

  /// Stream of decrypted, authenticated JSON-RPC messages on `sessionTopic`.
  Stream<Map<String, Object?>> get onMessage => _messageController.stream;

  /// Stream of security violations (e.g. duplicate-`seq` session kill, duplicate request ID).
  Stream<RelaySecurityEvent> get onSecurityEvent => _securityController.stream;

  /// Current active `sessionTopic` (64 hex chars), or `null` before settlement.
  String? get sessionTopic => _sessionKeys?.sessionTopic;

  /// 6-digit SAS code once derived, or `null`.
  String? get sasCode => _sessionKeys?.sasCode;

  /// Human-readable `XXX XXX` SAS display string once derived, or `null`.
  String? get sasDisplay => _sessionKeys?.sasDisplay;

  /// Verified or unverified [OriginAttestation] for the active session.
  OriginAttestation? get originAttestation => _originAttestation;

  /// Last pong timestamp received from the relay.
  DateTime? get lastPongAt => _lastPongAt;

  /// Last received `relaySeq` for [topic] (used as `afterSeq` on reconnect).
  int lastRelaySeq(String topic) => _lastRelaySeqByTopic[topic] ?? 0;

  void _setState(RelaySessionState next) {
    if (_state == next) return;
    _state = next;
    if (!_stateController.isClosed) {
      _stateController.add(next);
    }
  }

  /// Dapp entry point: generates `symKey` and ephemeral X25519 keypair,
  /// connects to the validated relay, subscribes to `pairTopic`, and publishes
  /// `session_propose`.
  ///
  /// Returns the fragment pairing URI (`https://xpi.cash/w#v=1&k=...&r=...`)
  /// and a [Future] that completes when the wallet sends `session_settle` and
  /// topic rotation + zeroization finish.
  Future<
    ({String pairingUri, String pairTopic, Future<SessionSettlement> settled})
  >
  startPairing({
    required String claimedOrigin,
    required List<String> requestedChains,
    required List<String> requestedMethods,
    String relayHost = defaultRelayHost,
    Uint8List? symKeyOverride,
    RelayKeyPair? keyPairOverride,
    DomainAttestationProof? domainAttestation,
    RelayDappMetadata? metadata,
  }) async {
    if (role != RelayRole.dapp) {
      throw StateError('startPairing() can only be called by a dapp client');
    }
    final endpoint = validateRelayHost(
      relayHost,
      allowLocalhost: allowLocalhost,
    );
    _endpoint = endpoint;
    _claimedOrigin = claimedOrigin;

    final symKey = symKeyOverride != null
        ? Uint8List.fromList(symKeyOverride)
        : RelayCrypto.generateSymKey();
    final pairingUri = formatRelayPairingUri(
      symKey: symKey,
      relayHost: endpoint.host,
      allowLocalhost: allowLocalhost,
    );
    final pairingKeys = await RelayCrypto.derivePairingKeys(symKey);
    final keyPair =
        keyPairOverride ?? await RelayCrypto.generateX25519KeyPair();

    _symKey = symKey;
    _pairingKeys = pairingKeys;
    _ephemeralKeyPair = keyPair;
    _settleCompleter = Completer<SessionSettlement>();

    await _connectSocket();
    _setState(RelaySessionState.pairing);

    _subscribe(pairingKeys.pairTopic);

    final proposal = SessionProposal(
      dappPubHex: keyPair.publicKeyHex,
      claimedOrigin: claimedOrigin,
      requestedChains: requestedChains,
      requestedMethods: requestedMethods,
      domainAttestation: domainAttestation,
      metadata: metadata,
    );
    final envelope = await RelayCrypto.encryptEnvelope(
      key: pairingKeys.kPairD2W,
      topicBytes: pairingKeys.pairTopicBytes,
      direction: RelayDirection.d2w,
      epoch: 0,
      seq: 0,
      plaintext: Uint8List.fromList(utf8.encode(jsonEncode(proposal.toJson()))),
    );
    _publish(pairingKeys.pairTopic, envelope);

    return (
      pairingUri: pairingUri,
      pairTopic: pairingKeys.pairTopic,
      settled: _settleCompleter!.future,
    );
  }

  /// Wallet entry point: parses `https://xpi.cash/w#v=1&k=...&r=...`,
  /// connects to the validated relay, subscribes to `pairTopic`, decrypts
  /// `session_propose`, verifies `OriginAttestation`, and returns a
  /// [PendingSessionProposal] for user approval.
  Future<PendingSessionProposal> joinPairing(
    String pairingUri, {
    RelayKeyPair? walletKeyPairOverride,
  }) async {
    if (role != RelayRole.wallet) {
      throw StateError('joinPairing() can only be called by a wallet client');
    }
    final parsed = parseRelayPairingUri(
      pairingUri,
      allowLocalhost: allowLocalhost,
    );
    _endpoint = parsed.relay;
    _symKey = parsed.symKey;
    _pairingKeys = await RelayCrypto.derivePairingKeys(parsed.symKey);
    _ephemeralKeyPair =
        walletKeyPairOverride ?? await RelayCrypto.generateX25519KeyPair();
    _proposalCompleter = Completer<PendingSessionProposal>();

    await _connectSocket();
    _setState(RelaySessionState.pairing);
    _subscribe(_pairingKeys!.pairTopic);

    return _proposalCompleter!.future;
  }

  /// Encrypts and publishes a JSON-RPC payload on `sessionTopic`.
  Future<void> sendJsonRpc(
    Map<String, Object?> payload, {
    int ttlSec = defaultRelayMessageTtlSec,
  }) async {
    if (_state != RelaySessionState.active ||
        _channelCrypto == null ||
        _sessionKeys == null) {
      throw StateError('Cannot send JSON-RPC while session state is $_state');
    }
    final plaintext = Uint8List.fromList(utf8.encode(jsonEncode(payload)));
    for (final part in _relayParts(plaintext)) {
      final envelope = await _channelCrypto!.encrypt(part);
      _publish(_sessionKeys!.sessionTopic, envelope, ttlSec: ttlSec);
    }
  }

  /// Splits a message that the relay would drop (a frame over 64 KiB) into `lotus_relay_chunk_v1`
  /// parts, as `splitRelayPayloadIntoChunks` of the TypeScript SDK does. An answer with the signed
  /// transaction of a payment from about 180 coins is that large.
  ///
  /// A message that fits stays whole: older sites do not read parts.
  Iterable<Uint8List> _relayParts(Uint8List plaintext) sync* {
    if (plaintext.length <= relaySingleFrameMaxBytes) {
      yield plaintext;
      return;
    }
    final id = '${_nextCmdId('chk')}-${DateTime.now().microsecondsSinceEpoch}';
    final total = (plaintext.length / relayChunkSliceBytes).ceil();
    for (var index = 0; index < total; index++) {
      final start = index * relayChunkSliceBytes;
      final end = min(start + relayChunkSliceBytes, plaintext.length);
      yield Uint8List.fromList(
        utf8.encode(
          jsonEncode({
            'type': 'lotus_relay_chunk_v1',
            'chunkId': id,
            'index': index,
            'total': total,
            'data': encodeBase64UrlNoPad(
              Uint8List.sublistView(plaintext, start, end),
            ),
          }),
        ),
      );
    }
  }

  /// Keeps one part of a large message; returns the whole message once every part is here.
  /// The bounds are those of `RelayChunkAssembler` in the TypeScript SDK.
  Uint8List? _joinRelayParts(Map<String, Object?> part) {
    final {'chunkId': id, 'index': index, 'total': total, 'data': data} = part;
    if (id is! String ||
        index is! int ||
        total is! int ||
        data is! String ||
        total < 2 ||
        total > 256 ||
        index < 0 ||
        index >= total) {
      return null;
    }
    final bytes = decodeBase64UrlNoPad(data);
    if (bytes.length > relayChunkSliceBytes) return null;
    if (!_partsByChunkId.containsKey(id) && _partsByChunkId.length >= 16) {
      _partsByChunkId.remove(_partsByChunkId.keys.first);
    }
    final parts = _partsByChunkId.putIfAbsent(id, () => {});
    parts[index] = bytes;
    if (parts.length < total) return null;
    _partsByChunkId.remove(id);
    final whole = BytesBuilder(copy: false);
    for (var i = 0; i < total; i++) {
      final slice = parts[i];
      if (slice == null) return null;
      whole.add(slice);
    }
    return whole.takeBytes();
  }

  /// Triggers an immediate reconnect (e.g. on `AppLifecycleState.resumed` or `online`).
  Future<void> reconnect() async {
    if (_state == RelaySessionState.closed ||
        _state == RelaySessionState.revoked ||
        _state == RelaySessionState.killed ||
        _endpoint == null) {
      return;
    }
    _reconnectTimer?.cancel();
    _reconnectTimer = null;
    _reconnectAttempt = 0;
    await _connectSocket();
    if (_sessionKeys != null) {
      _setState(RelaySessionState.active);
    }
    for (final topic in _subscribedTopics.toList()) {
      _subscribe(topic, afterSeq: _lastRelaySeqByTopic[topic] ?? 0);
    }
  }

  /// Revokes the active session, notifies the peer if possible, unsubscribes,
  /// zeroizes all secrets, and closes the WebSocket.
  Future<void> revoke({String reason = 'user_revoked'}) async {
    if (_state == RelaySessionState.revoked ||
        _state == RelaySessionState.killed) {
      return;
    }
    if (_state == RelaySessionState.active &&
        _channelCrypto != null &&
        _sessionKeys != null &&
        _channel != null) {
      try {
        await sendJsonRpc({
          'type': 'session_revoke',
          'version': 1,
          'reason': reason,
        });
      } catch (_) {
        // Best-effort notice before teardown.
      }
    }
    _unsubscribeAll();
    _setState(RelaySessionState.revoked);
    await _teardown();
  }

  /// Cleanly closes the connection, cancels timers, and zeroizes all keys.
  Future<void> close() async {
    if (_state == RelaySessionState.closed) return;
    _unsubscribeAll();
    if (_state != RelaySessionState.revoked &&
        _state != RelaySessionState.killed) {
      _setState(RelaySessionState.closed);
    }
    await _teardown();
  }

  Future<void> _connectSocket() async {
    final endpoint = _endpoint!;
    _heartbeatTimer?.cancel();
    await _wsSub?.cancel();
    _wsSub = null;
    try {
      await _channel?.sink.close();
    } catch (_) {}

    if (_state == RelaySessionState.idle) {
      _setState(RelaySessionState.connecting);
    }

    final ws = _wsFactory(endpoint.wsUri);
    _channel = ws;
    _reconnectAttempt = 0;

    _wsSub = ws.stream.listen(
      _handleRawFrame,
      onError: (_) => _scheduleReconnect(),
      onDone: _scheduleReconnect,
      cancelOnError: false,
    );

    _startHeartbeat();
  }

  void _startHeartbeat() {
    _heartbeatTimer?.cancel();
    _heartbeatTimer = Timer.periodic(heartbeatInterval, (_) {
      if (_channel == null) return;
      _sendFrame({'type': 'ping', 'ts': _clock().millisecondsSinceEpoch});
    });
  }

  void _scheduleReconnect() {
    if (_state == RelaySessionState.closed ||
        _state == RelaySessionState.revoked ||
        _state == RelaySessionState.killed) {
      return;
    }
    _heartbeatTimer?.cancel();
    if (_state == RelaySessionState.active) {
      _setState(RelaySessionState.reconnecting);
    }
    _reconnectTimer?.cancel();
    final factor = min(1 << min(_reconnectAttempt, 10), 1024);
    final rawMs = initialReconnectDelay.inMilliseconds * factor;
    final delayMs = min(rawMs, maxReconnectDelay.inMilliseconds);
    _reconnectAttempt++;
    _reconnectTimer = Timer(Duration(milliseconds: delayMs), () async {
      if (_state == RelaySessionState.closed ||
          _state == RelaySessionState.revoked ||
          _state == RelaySessionState.killed) {
        return;
      }
      try {
        await _connectSocket();
        if (_sessionKeys != null) {
          _setState(RelaySessionState.active);
        }
        for (final topic in _subscribedTopics.toList()) {
          _subscribe(topic, afterSeq: _lastRelaySeqByTopic[topic] ?? 0);
        }
      } catch (_) {
        _scheduleReconnect();
      }
    });
  }

  void _sendFrame(Map<String, Object?> frame) {
    _channel?.sink.add(jsonEncode(frame));
  }

  String _nextCmdId(String prefix) => '$prefix-${++_cmdCounter}';

  void _subscribe(String topic, {int? afterSeq}) {
    _subscribedTopics.add(topic);
    _sendFrame({
      'type': 'subscribe',
      'id': _nextCmdId('sub'),
      'topic': topic,
      'afterSeq': afterSeq ?? _lastRelaySeqByTopic[topic] ?? 0,
    });
  }

  void _unsubscribe(String topic) {
    _subscribedTopics.remove(topic);
    _sendFrame({
      'type': 'unsubscribe',
      'id': _nextCmdId('unsub'),
      'topic': topic,
    });
  }

  void _unsubscribeAll() {
    for (final topic in _subscribedTopics.toList()) {
      _unsubscribe(topic);
    }
  }

  void _publish(
    String topic,
    Uint8List wireEnvelope, {
    int ttlSec = defaultRelayMessageTtlSec,
  }) {
    final id = _nextCmdId('pub');
    final frame = <String, Object?>{
      'type': 'publish',
      'id': id,
      'topic': topic,
      'payload': encodeBase64UrlNoPad(wireEnvelope),
      'ttlSec': ttlSec,
    };
    _unconfirmed[id] = (
      frame: frame,
      until: _clock().add(Duration(seconds: ttlSec)),
    );
    _sendFrame(frame);
  }

  void _handlePublishReply(Map<String, Object?> reply) {
    final id = reply['id'];
    final entry = _unconfirmed[id];
    if (entry == null) return;
    final code = reply['code'];
    final refusedForNow = code == 'QUOTA_EXCEEDED' || code == 'RATE_LIMITED';
    if (reply['type'] == 'ok' ||
        !refusedForNow ||
        !_clock().isBefore(entry.until)) {
      _unconfirmed.remove(id);
      return;
    }
    Timer(relayRefusedRetryDelay, () {
      if (_unconfirmed.containsKey(id)) _sendFrame(entry.frame);
    });
  }

  Future<void> _sendAck({
    required String topic,
    required Uint8List topicBytes,
    required Uint8List relayAuthKey,
    required int relaySeq,
  }) async {
    final auth = await RelayCrypto.computeAckAuth(
      relayAuthKey: relayAuthKey,
      topicBytes: topicBytes,
      relaySeq: relaySeq,
    );
    _sendFrame({
      'type': 'ack',
      'topic': topic,
      'relaySeq': relaySeq,
      'auth': auth,
    });
  }

  Future<void> _handleRawFrame(dynamic raw) async {
    if (raw is! String) return;
    final Object? decoded;
    try {
      decoded = jsonDecode(raw);
    } on FormatException {
      return;
    }
    if (decoded is! Map<String, Object?>) return;

    final type = decoded['type'];
    if (type == 'pong') {
      _lastPongAt = _clock();
      return;
    }
    if (type == 'ok' || type == 'error') {
      _handlePublishReply(decoded);
      return;
    }
    if (type != 'message') {
      return;
    }

    final topic = decoded['topic'];
    final relaySeq = decoded['relaySeq'];
    final payloadB64 = decoded['payload'];
    if (topic is! String || relaySeq is! int || payloadB64 is! String) {
      return;
    }

    final prevSeq = _lastRelaySeqByTopic[topic] ?? 0;
    if (relaySeq > prevSeq) {
      _lastRelaySeqByTopic[topic] = relaySeq;
    }

    final Uint8List wireEnvelope;
    try {
      wireEnvelope = decodeBase64UrlNoPad(payloadB64);
    } on RelayUriException {
      return;
    }

    if (_pairingKeys != null && topic == _pairingKeys!.pairTopic) {
      await _handlePairingMessage(wireEnvelope, relaySeq);
      return;
    }
    if (_sessionKeys != null && topic == _sessionKeys!.sessionTopic) {
      await _handleSessionMessage(wireEnvelope, relaySeq);
      return;
    }
  }

  Future<void> _handlePairingMessage(
    Uint8List wireEnvelope,
    int relaySeq,
  ) async {
    final pairingKeys = _pairingKeys;
    final symKey = _symKey;
    final kp = _ephemeralKeyPair;
    final endpoint = _endpoint;
    if (pairingKeys == null ||
        symKey == null ||
        kp == null ||
        endpoint == null) {
      return;
    }

    final expectedDir = role == RelayRole.wallet
        ? RelayDirection.d2w
        : RelayDirection.w2d;

    final DecryptedEnvelope dec;
    try {
      dec = await RelayCrypto.decryptEnvelope(
        key: pairingKeys.keyForDirection(expectedDir),
        topicBytes: pairingKeys.pairTopicBytes,
        expectedDirection: expectedDir,
        wireEnvelope: wireEnvelope,
      );
    } on RelayCryptoException {
      return;
    }

    await _sendAck(
      topic: pairingKeys.pairTopic,
      topicBytes: pairingKeys.pairTopicBytes,
      relayAuthKey: pairingKeys.kPairRelayAuth,
      relaySeq: relaySeq,
    );

    final Object? payloadObj;
    try {
      payloadObj = jsonDecode(utf8.decode(dec.plaintext));
    } on FormatException {
      return;
    }
    if (payloadObj is! Map<String, Object?>) return;

    if (role == RelayRole.wallet &&
        _proposalCompleter != null &&
        !_proposalCompleter!.isCompleted) {
      try {
        final proposal = SessionProposal.fromJson(payloadObj);
        final dappPub = Uint8List.fromList(HEX.decode(proposal.dappPubHex));
        final ss = await RelayCrypto.x25519SharedSecret(
          privateKey: kp.privateKey,
          peerPublicKey: dappPub,
        );
        final sessionKeys = await RelayCrypto.deriveSessionKeys(
          symKey: symKey,
          sharedSecret: ss,
          pairTopicBytes: pairingKeys.pairTopicBytes,
          dappPub: dappPub,
          walletPub: kp.publicKey,
          relayOrigin: endpoint.origin,
          claimedOrigin: proposal.claimedOrigin,
        );
        RelayCrypto.zeroize(ss);

        OriginAttestation attestation = UnverifiedRelayedOrigin(
          claimedOrigin: proposal.claimedOrigin,
          sessionId: sessionKeys.sessionTopic,
        );
        if (proposal.domainAttestation != null &&
            proposal.domainAttestation!.origin == proposal.claimedOrigin) {
          final verified = await DomainAttestationVerifier.verify(
            proof: proposal.domainAttestation!,
            pairTopicBytes: pairingKeys.pairTopicBytes,
            dappPub: dappPub,
            sessionId: sessionKeys.sessionTopic,
            httpClient: _httpClient,
            allowLocalhost: allowLocalhost,
          );
          attestation = verified.attestation;
        }

        _sessionKeys = sessionKeys;
        _originAttestation = attestation;
        _setState(RelaySessionState.awaitingApproval);

        _proposalCompleter!.complete(
          PendingSessionProposal(
            proposal: proposal,
            originAttestation: attestation,
            sessionTopic: sessionKeys.sessionTopic,
            sasCode: sessionKeys.sasCode,
            sasDisplay: sessionKeys.sasDisplay,
            isDefaultRelay: endpoint.isDefaultRelay,
            approve:
                ({
                  required List<String> approvedChains,
                  required List<String> approvedMethods,
                  List<String>? accounts,
                  Map<String, Object?>? allowance,
                }) async {
                  await _completeWalletSettlement(
                    approvedChains: approvedChains,
                    approvedMethods: approvedMethods,
                    accounts: accounts,
                    allowance: allowance,
                  );
                },
            reject: () async {
              await close();
            },
          ),
        );
      } catch (e, st) {
        _proposalCompleter!.completeError(e, st);
      }
      return;
    }

    if (role == RelayRole.dapp &&
        _settleCompleter != null &&
        !_settleCompleter!.isCompleted) {
      try {
        final settlement = SessionSettlement.fromJson(payloadObj);
        final walletPub = Uint8List.fromList(
          HEX.decode(settlement.walletPubHex),
        );
        final ss = await RelayCrypto.x25519SharedSecret(
          privateKey: kp.privateKey,
          peerPublicKey: walletPub,
        );
        final sessionKeys = await RelayCrypto.deriveSessionKeys(
          symKey: symKey,
          sharedSecret: ss,
          pairTopicBytes: pairingKeys.pairTopicBytes,
          dappPub: kp.publicKey,
          walletPub: walletPub,
          relayOrigin: endpoint.origin,
          claimedOrigin: _claimedOrigin ?? '',
        );
        RelayCrypto.zeroize(ss);

        _sessionKeys = sessionKeys;
        _channelCrypto = RelayChannelCrypto(
          sessionTopicBytes: sessionKeys.sessionTopicBytes,
          outboundDirection: RelayDirection.d2w,
          outboundKey: sessionKeys.kD2W,
          inboundKey: sessionKeys.kW2D,
          clock: _clock,
        );

        // Mandatory topic rotation & zeroization (§4.3.3).
        _subscribe(sessionKeys.sessionTopic);
        _unsubscribe(pairingKeys.pairTopic);
        _zeroizePairingSecrets();

        _setState(RelaySessionState.active);
        _settleCompleter!.complete(settlement);
      } catch (e, st) {
        _settleCompleter!.completeError(e, st);
      }
    }
  }

  Future<void> _completeWalletSettlement({
    required List<String> approvedChains,
    required List<String> approvedMethods,
    List<String>? accounts,
    Map<String, Object?>? allowance,
  }) async {
    final pairingKeys = _pairingKeys;
    final sessionKeys = _sessionKeys;
    final kp = _ephemeralKeyPair;
    if (pairingKeys == null || sessionKeys == null || kp == null) {
      throw StateError('No pending pairing session to approve');
    }

    _channelCrypto = RelayChannelCrypto(
      sessionTopicBytes: sessionKeys.sessionTopicBytes,
      outboundDirection: RelayDirection.w2d,
      outboundKey: sessionKeys.kW2D,
      inboundKey: sessionKeys.kD2W,
      clock: _clock,
    );

    // Subscribe to sessionTopic BEFORE publishing session_settle (§4.3.2).
    _subscribe(sessionKeys.sessionTopic);

    final settlement = SessionSettlement(
      walletPubHex: kp.publicKeyHex,
      approvedChains: approvedChains,
      approvedMethods: approvedMethods,
      accounts: accounts,
      allowance: allowance,
    );
    final envelope = await RelayCrypto.encryptEnvelope(
      key: pairingKeys.kPairW2D,
      topicBytes: pairingKeys.pairTopicBytes,
      direction: RelayDirection.w2d,
      epoch: 0,
      seq: 0,
      plaintext: Uint8List.fromList(
        utf8.encode(jsonEncode(settlement.toJson())),
      ),
    );
    _publish(pairingKeys.pairTopic, envelope);

    // Mandatory topic rotation & zeroization (§4.3.3).
    _unsubscribe(pairingKeys.pairTopic);
    _zeroizePairingSecrets();

    _setState(RelaySessionState.active);
  }

  Future<void> _handleSessionMessage(
    Uint8List wireEnvelope,
    int relaySeq,
  ) async {
    final crypto = _channelCrypto;
    final sessionKeys = _sessionKeys;
    if (crypto == null || sessionKeys == null) return;

    final ChannelReceiveResult result;
    try {
      result = await crypto.decrypt(wireEnvelope);
    } on RelayCryptoException catch (e) {
      if (e.code == RelayCryptoErrorCode.duplicateSeqAttack) {
        _unsubscribe(sessionKeys.sessionTopic);
        _setState(RelaySessionState.killed);
        if (!_securityController.isClosed) {
          _securityController.add(RelaySecurityEvent(e.code, e.message));
        }
        await _teardown();
      } else {
        if (!_securityController.isClosed) {
          _securityController.add(RelaySecurityEvent(e.code, e.message));
        }
      }
      return;
    }

    await _sendAck(
      topic: sessionKeys.sessionTopic,
      topicBytes: sessionKeys.sessionTopicBytes,
      relayAuthKey: sessionKeys.kRelayAuth,
      relaySeq: relaySeq,
    );

    if (result.isDuplicateRedelivery || result.envelope == null) {
      return;
    }

    Object? decoded;
    try {
      decoded = jsonDecode(utf8.decode(result.envelope!.plaintext));
      if (decoded is Map<String, Object?> &&
          decoded['type'] == 'lotus_relay_chunk_v1') {
        final whole = _joinRelayParts(decoded);
        if (whole == null) return;
        decoded = jsonDecode(utf8.decode(whole));
      }
    } on FormatException {
      return;
    } on RelayUriException {
      return;
    }
    if (decoded is! Map<String, Object?>) return;

    if (decoded['type'] == 'session_revoke') {
      _unsubscribeAll();
      _setState(RelaySessionState.revoked);
      await _teardown();
      return;
    }

    // JSON-RPC request.id deduplication (§5.4).
    if (decoded.containsKey('method') && decoded['id'] != null) {
      final idKey = jsonEncode(decoded['id']);
      if (!_seenRequestIds.add(idKey)) {
        if (!_securityController.isClosed) {
          _securityController.add(
            RelaySecurityEvent(
              RelayCryptoErrorCode.replayOutOfWindow,
              'Duplicate JSON-RPC request.id rejected: $idKey',
            ),
          );
        }
        return;
      }
    }

    if (!_messageController.isClosed) {
      _messageController.add(decoded);
    }
  }

  void _zeroizePairingSecrets() {
    if (_symKey != null) {
      RelayCrypto.zeroize(_symKey!);
      _symKey = null;
    }
    _pairingKeys?.zeroize();
    _pairingKeys = null;
    _ephemeralKeyPair?.zeroize();
    _ephemeralKeyPair = null;
  }

  Future<void> _teardown() async {
    _heartbeatTimer?.cancel();
    _heartbeatTimer = null;
    _reconnectTimer?.cancel();
    _reconnectTimer = null;
    await _wsSub?.cancel();
    _wsSub = null;
    try {
      await _channel?.sink.close();
    } catch (_) {}
    _channel = null;

    _zeroizePairingSecrets();
    _channelCrypto?.dispose();
    _channelCrypto = null;
    _sessionKeys?.zeroize();
    _sessionKeys = null;
    _seenRequestIds.clear();
    _unconfirmed.clear();
    _partsByChunkId.clear();
  }
}
