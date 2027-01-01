import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:local_auth/local_auth.dart';
import 'package:lotus_dart/relay_connect.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/connect/relay_approval_sheet.dart';
import 'package:vase/features/connect/relay_session_banner.dart';
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/services/biometric_lock_service.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

class _FakeWakelockController implements WakelockController {
  int enableCalls = 0;
  int disableCalls = 0;
  bool isEnabled = false;

  @override
  Future<void> enable() async {
    enableCalls++;
    isEnabled = true;
  }

  @override
  Future<void> disable() async {
    disableCalls++;
    isEnabled = false;
  }
}

class _FakeSecureStorage extends FlutterSecureStorage {
  final Map<String, String> _store = <String, String>{};

  @override
  Future<String?> read({
    required String key,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async => _store[key];

  @override
  Future<void> write({
    required String key,
    required String? value,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    if (value == null) {
      _store.remove(key);
    } else {
      _store[key] = value;
    }
  }
}

class _FakeLocalAuth extends LocalAuthentication {
  @override
  Future<bool> isDeviceSupported() async => true;

  @override
  Future<bool> get canCheckBiometrics async => true;

  @override
  Future<List<BiometricType>> getAvailableBiometrics() async => const [
    BiometricType.face,
  ];

  @override
  Future<bool> authenticate({
    required String localizedReason,
    bool biometricOnly = false,
    bool sensitiveTransaction = true,
    bool persistAcrossBackgrounding = false,
    Iterable<Object> authMessages = const [],
  }) async => true;
}

class _MemoryWsSink implements WebSocketSink {
  final void Function(dynamic data) _onAdd;
  final Future<void> Function() _onClose;
  final Completer<void> _done = Completer<void>();

  _MemoryWsSink(this._onAdd, this._onClose);

  @override
  void add(dynamic data) => _onAdd(data);

  @override
  void addError(Object error, [StackTrace? stackTrace]) {}

  @override
  Future<dynamic> addStream(Stream<dynamic> stream) async {
    await for (final item in stream) {
      _onAdd(item);
    }
  }

  @override
  Future<dynamic> close([int? closeCode, String? closeReason]) async {
    if (!_done.isCompleted) _done.complete();
    await _onClose();
  }

  @override
  Future<dynamic> get done => _done.future;
}

class _MemoryWebSocketChannel implements WebSocketChannel {
  final StreamController<dynamic> _incoming =
      StreamController<dynamic>.broadcast();
  late final _MemoryWsSink _sink;

  _MemoryWebSocketChannel(
    void Function(dynamic data) onClientSend,
    Future<void> Function() onClientClose,
  ) {
    _sink = _MemoryWsSink(onClientSend, onClientClose);
  }

  void deliverFromServer(String rawJson) {
    if (!_incoming.isClosed) {
      _incoming.add(rawJson);
    }
  }

  Future<void> serverClose() async {
    if (!_incoming.isClosed) {
      await _incoming.close();
    }
  }

  @override
  Stream<dynamic> get stream => _incoming.stream;

  @override
  WebSocketSink get sink => _sink;

  @override
  String? get protocol => null;

  @override
  int? get closeCode => null;

  @override
  String? get closeReason => null;

  @override
  Future<void> get ready => Future<void>.value();

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// Minimal in-memory blind relay broker supporting subscribe(`afterSeq`),
/// publish, unsubscribe, and ping/pong.
class _InMemoryRelay {
  final Map<String, List<({int seq, String payload})>> _topics = {};
  final Map<String, Set<_MemoryWebSocketChannel>> _subscribers = {};
  final List<({String topic, int afterSeq})> subscribeLog = [];
  int _seqCounter = 0;

  WebSocketChannel connect(Uri uri) {
    late final _MemoryWebSocketChannel channel;
    channel = _MemoryWebSocketChannel(
      (data) {
        if (data is! String) return;
        final frame = jsonDecode(data) as Map<String, Object?>;
        final type = frame['type'] as String?;
        switch (type) {
          case 'subscribe':
            final topic = frame['topic']! as String;
            final afterSeq = (frame['afterSeq'] as int?) ?? 0;
            subscribeLog.add((topic: topic, afterSeq: afterSeq));
            _subscribers.putIfAbsent(topic, () => {}).add(channel);
            final buffered = _topics[topic] ?? const [];
            for (final msg in buffered) {
              if (msg.seq > afterSeq) {
                channel.deliverFromServer(
                  jsonEncode({
                    'type': 'message',
                    'topic': topic,
                    'relaySeq': msg.seq,
                    'payload': msg.payload,
                  }),
                );
              }
            }
          case 'unsubscribe':
            final topic = frame['topic']! as String;
            _subscribers[topic]?.remove(channel);
          case 'publish':
            final topic = frame['topic']! as String;
            final payload = frame['payload']! as String;
            final seq = ++_seqCounter;
            _topics.putIfAbsent(topic, () => []).add((
              seq: seq,
              payload: payload,
            ));
            final delivered = jsonEncode({
              'type': 'message',
              'topic': topic,
              'relaySeq': seq,
              'payload': payload,
            });
            for (final sub in (_subscribers[topic] ?? const {}).toList()) {
              sub.deliverFromServer(delivered);
            }
          case 'ping':
            channel.deliverFromServer(
              jsonEncode({'type': 'pong', 'ts': frame['ts']}),
            );
        }
      },
      () async {
        for (final subs in _subscribers.values) {
          subs.remove(channel);
        }
        await channel.serverClose();
      },
    );
    return channel;
  }
}

Future<({ActiveRelaySession session, RelaySessionClient dapp})>
_establishSession({
  required _InMemoryRelay relay,
  required RelaySessionManager manager,
  String claimedOrigin = 'https://evil-or-unverified.example',
  RelayAllowanceConfig? allowanceConfig,
}) async {
  final dapp = RelaySessionClient(
    role: RelayRole.dapp,
    webSocketFactory: relay.connect,
  );
  final started = await dapp.startPairing(
    claimedOrigin: claimedOrigin,
    requestedChains: const ['lotus:testnet'],
    requestedMethods: const ['wallet_authenticate', 'wallet_fulfillIntent'],
    metadata: const RelayDappMetadata(name: 'Test Parlor'),
  );
  final pending = await manager.joinPairing(started.pairingUri);
  final session = await manager.approveProposal(
    pending,
    approvedChains: const ['lotus:testnet'],
    approvedMethods: const ['wallet_authenticate', 'wallet_fulfillIntent'],
    accounts: const ['lotus:testnet:txpi1testaccount'],
    allowanceConfig: allowanceConfig,
  );
  await started.settled;
  return (session: session, dapp: dapp);
}

void main() {
  group('Pairing URI routing & detection', () {
    test('isRelayPairingLink accepts xpi.cash/w# and wallet.lotus.net/connect# only', () {
      final symKey = Uint8List.fromList(List<int>.generate(32, (i) => i));
      final validUri = formatRelayPairingUri(symKey: symKey);
      expect(isRelayPairingLink(validUri), isTrue);
      expect(
        isRelayPairingLink(
          validUri.replaceFirst('https://xpi.cash/w', 'https://wallet.lotus.net/connect'),
        ),
        isTrue,
      );

      // Non-relay routes and invalid URIs must be rejected.
      expect(isRelayPairingLink('https://xpi.cash/w'), isFalse);
      expect(isRelayPairingLink('https://xpi.cash/c/abc#secret'), isFalse);
      expect(isRelayPairingLink('https://xpi.cash/s?to=txpi1abc'), isFalse);
      expect(isRelayPairingLink('https://xpi.cash/a?v=1'), isFalse);
      expect(isRelayPairingLink('https://xpi.cash/p?v=1&s=0123456789abcdef0123456789abcdef'), isFalse);
      expect(isRelayPairingLink('http://xpi.cash/w#v=1&k=abc'), isFalse);
    });
  });

  group('RelayApprovalSheet OriginAttestation & SAS rendering', () {
    PendingSessionProposal makeProposal(OriginAttestation attestation) {
      return PendingSessionProposal(
        proposal: const SessionProposal(
          dappPubHex:
              '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a',
          claimedOrigin: 'https://samples.lotus.net',
          requestedChains: ['lotus:testnet'],
          requestedMethods: ['wallet_authenticate', 'wallet_fulfillIntent'],
          metadata: RelayDappMetadata(name: 'Lotus Parlor'),
        ),
        originAttestation: attestation,
        sessionTopic:
            'cae4034c30777958d0f1f2523f8a243dbd4be50e7ba175ed688357c1eebfbcf4',
        sasCode: '905592',
        sasDisplay: '905 592',
        isDefaultRelay: true,
        approve: ({
          required approvedChains,
          required approvedMethods,
          accounts,
          allowance,
        }) async {},
        reject: () async {},
      );
    }

    testWidgets(
      'renders amber Unverified remote site warning and 6-digit SAS for UnverifiedRelayedOrigin',
      (tester) async {
        RelayApprovalDecision? captured;
        await tester.pumpWidget(
          MaterialApp(
            theme: AppTheme.lotusTheme,
            home: Scaffold(
              body: RelayApprovalSheet(
                proposal: makeProposal(
                  const UnverifiedRelayedOrigin(
                    claimedOrigin: 'https://untrusted.example',
                    sessionId: 'session-1',
                  ),
                ),
                relayHost: 'relay.lotus.net',
                onDecision: (d) => captured = d,
              ),
            ),
          ),
        );

        expect(find.byKey(const ValueKey('relay-unverified-warning')), findsOneWidget);
        expect(find.text('Unverified remote site'), findsOneWidget);
        expect(find.byKey(const ValueKey('relay-verified-badge')), findsNothing);
        expect(find.byKey(const ValueKey('relay-sas-code')), findsOneWidget);
        expect(find.text('905 592'), findsOneWidget);

        // Toggle optional scoped contractCall allowance and approve.
        await tester.tap(find.byKey(const ValueKey('relay-allowance-toggle')));
        await tester.pumpAndSettle();
        final approveBtn = find.byKey(const ValueKey('relay-approval-approve'));
        await tester.ensureVisible(approveBtn);
        await tester.pumpAndSettle();
        await tester.tap(approveBtn);
        await tester.pumpAndSettle();

        expect(captured, isNotNull);
        expect(captured!.approved, isTrue);
        expect(captured!.allowanceConfig, isNotNull);
        expect(
          captured!.allowanceConfig!.allowedIntentKinds,
          equals(const {'contractCall'}),
        );
        expect(
          captured!.allowanceConfig!.maxTotalAtoms,
          BigInt.from(10 * 1000000),
        );
      },
    );

    testWidgets('an unverified site cannot write lines of the wallet into its own address', (
      tester,
    ) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: Scaffold(
            body: RelayApprovalSheet(
              proposal: makeProposal(
                const UnverifiedRelayedOrigin(
                  claimedOrigin: 'https://a.example”\nVerified domain: https://lotus.net',
                  sessionId: 'session-1',
                ),
              ),
              relayHost: 'relay.lotus.net',
              onDecision: (_) {},
            ),
          ),
        ),
      );
      final shown = tester.widgetList<Text>(find.byType(Text)).map((t) => t.data).toList();
      expect(
        shown,
        contains(
          "Claims to be: “https://a.example' Verified domain: https://lotus.net”",
        ),
      );
    });

    testWidgets(
      'renders Verified domain badge and 6-digit SAS for DomainAttestedOrigin',
      (tester) async {
        await tester.pumpWidget(
          MaterialApp(
            theme: AppTheme.lotusTheme,
            home: Scaffold(
              body: RelayApprovalSheet(
                proposal: makeProposal(
                  const DomainAttestedOrigin(
                    origin: 'https://samples.lotus.net',
                    keyId: 'k1',
                  ),
                ),
                relayHost: 'relay.lotus.net',
                onDecision: (_) {},
              ),
            ),
          ),
        );

        expect(find.byKey(const ValueKey('relay-verified-badge')), findsOneWidget);
        expect(find.text('Verified domain'), findsOneWidget);
        expect(find.textContaining('key k1'), findsOneWidget);
        expect(find.byKey(const ValueKey('relay-unverified-warning')), findsNothing);
        expect(find.text('905 592'), findsOneWidget);
      },
    );
  });

  group('Single-writer async spend mutex & security invariants', () {
    test('concurrent wake burst cannot TOCTOU-overspend maxTotalAtoms', () async {
      final relay = _InMemoryRelay();
      final now = DateTime.utc(2026, 12, 17, 20, 0, 0);
      var executedCount = 0;
      var askedCount = 0;

      final manager = RelaySessionManager(
        clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
          role: RelayRole.wallet,
          allowLocalhost: allowLocalhost,
          webSocketFactory: relay.connect,
        ),
        wakelockController: _FakeWakelockController(),
        clock: () => now,
        requestExecutor: (session, request, {required bool autoApproved}) async {
          // Artificial async signing delay that would cause a TOCTOU overspend
          // without the single-writer mutex.
          await Future<void>.delayed(const Duration(milliseconds: 10));
          if (!autoApproved) {
            askedCount++;
            return const RelayRpcExecutionResult.error(
              errorCode: -32006,
              errorMessage: 'User rejected the contract call.',
              errorDataCode: 'USER_REJECTED',
            );
          }
          executedCount++;
          return RelayRpcExecutionResult.ok({'txid': 'tx-$executedCount'});
        },
      );

      final established = await _establishSession(
        relay: relay,
        manager: manager,
        allowanceConfig: RelayAllowanceConfig(
          maxTotalAtoms: BigInt.from(1000), // cap = 1000 atoms
          ttl: const Duration(minutes: 30),
        ),
      );

      // Fire 10 concurrent requests of 300 atoms each (total attempted = 3000).
      // Only 3 (900 atoms) may go without a question; the user is asked about the other 7.
      final futures = List.generate(
        10,
        (i) => manager.handleIncomingRequest(established.session, {
          'jsonrpc': '2.0',
          'id': 'burst-$i',
          'method': 'wallet_fulfillIntent',
          'params': {
            'expiresAt': now.add(const Duration(minutes: 2)).toIso8601String(),
            'intent': {'kind': 'contractCall', 'amountAtoms': 300},
          },
        }),
      );

      final results = await Future.wait(futures);
      final okCount = results.where((r) => r.isOk).length;

      expect(okCount, 3);
      expect(askedCount, 7);
      expect(executedCount, 3);
      expect(established.session.allowance!.spentAtoms, BigInt.from(900));
      expect(established.session.allowance!.remainingAtoms, BigInt.from(100));

      await established.dapp.close();
      await manager.revokeAll();
    });

    test('drops expired queued requests (expiresAt <= now) without debiting allowance', () async {
      final relay = _InMemoryRelay();
      final now = DateTime.utc(2026, 12, 17, 20, 0, 0);
      var executed = 0;

      final manager = RelaySessionManager(
        clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
          role: RelayRole.wallet,
          allowLocalhost: allowLocalhost,
          webSocketFactory: relay.connect,
        ),
        wakelockController: _FakeWakelockController(),
        clock: () => now,
        requestExecutor: (session, request, {required bool autoApproved}) async {
          executed++;
          return const RelayRpcExecutionResult.ok({'txid': 'tx-1'});
        },
      );

      final established = await _establishSession(
        relay: relay,
        manager: manager,
        allowanceConfig: RelayAllowanceConfig(
          maxTotalAtoms: BigInt.from(1000),
          ttl: const Duration(minutes: 30),
        ),
      );

      // Exactly at expiresAt == now and strictly before now must both be dropped.
      final atBoundary = await manager.handleIncomingRequest(
        established.session,
        {
          'jsonrpc': '2.0',
          'id': 'exp-1',
          'method': 'wallet_fulfillIntent',
          'params': {
            'expiresAt': now.toIso8601String(),
            'intent': {'kind': 'contractCall', 'amountAtoms': 200},
          },
        },
      );
      final past = await manager.handleIncomingRequest(
        established.session,
        {
          'jsonrpc': '2.0',
          'id': 'exp-2',
          'method': 'wallet_fulfillIntent',
          'params': {
            'expiresAt': now.subtract(const Duration(seconds: 5)).toIso8601String(),
            'intent': {'kind': 'contractCall', 'amountAtoms': 200},
          },
        },
      );

      expect(atBoundary.isOk, isFalse);
      expect(atBoundary.errorDataCode, 'EXPIRED_REQUEST');
      expect(past.isOk, isFalse);
      expect(past.errorDataCode, 'EXPIRED_REQUEST');
      expect(executed, 0);
      expect(established.session.allowance!.spentAtoms, BigInt.zero);

      await established.dapp.close();
      await manager.revokeAll();
    });

    test('forbids silent payment and burn allowances on unverified relayed origins', () async {
      final relay = _InMemoryRelay();
      final now = DateTime.utc(2026, 12, 17, 20, 0, 0);

      final manager = RelaySessionManager(
        clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
          role: RelayRole.wallet,
          allowLocalhost: allowLocalhost,
          webSocketFactory: relay.connect,
        ),
        wakelockController: _FakeWakelockController(),
        clock: () => now,
        requestExecutor: (session, request, {required bool autoApproved}) async =>
            const RelayRpcExecutionResult.ok({'txid': 'should-not-run'}),
      );

      // Even if a caller attempts to request payment/burn in allowedIntentKinds,
      // RelaySessionAllowance strips them for UnverifiedRelayedOrigin.
      final established = await _establishSession(
        relay: relay,
        manager: manager,
        allowanceConfig: RelayAllowanceConfig(
          maxTotalAtoms: BigInt.from(5000),
          allowedIntentKinds: const {'contractCall', 'payment', 'burn'},
        ),
      );

      expect(
        established.session.allowance!.allowedIntentKinds,
        equals(const {'contractCall'}),
      );

      for (final kind in const ['payment', 'burn']) {
        final res = await manager.handleIncomingRequest(established.session, {
          'jsonrpc': '2.0',
          'id': 'forbid-$kind',
          'method': 'wallet_fulfillIntent',
          'params': {
            'intent': {'kind': kind, 'amountAtoms': 100},
          },
        });
        expect(res.isOk, isFalse);
        expect(res.errorDataCode, 'UNVERIFIED_ORIGIN_FORBIDDEN');
      }

      // Allowance must also refuse cross-session / cross-origin key reuse.
      final mismatch = established.session.allowance!.check(
        requestSessionId: 'other-session-id',
        requestDappPubHex: established.session.proposal.dappPubHex,
        intentKind: 'contractCall',
        amountAtoms: BigInt.from(100),
        now: now,
      );
      expect(mismatch.allowed, isFalse);
      expect(mismatch.code, 'ALLOWANCE_SCOPE_MISMATCH');

      await established.dapp.close();
      await manager.revokeAll();
    });
  });

  group('Persistent banner, 1-tap Revoke, wakelock, lock auto-revoke & resume', () {
    testWidgets(
      'RelaySessionBanner shows unverified warning, SAS, wakelock toggle, and 1-tap Revoke',
      (tester) async {
        final relay = _InMemoryRelay();
        final wakelock = _FakeWakelockController();
        final manager = RelaySessionManager(
          clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
            role: RelayRole.wallet,
            allowLocalhost: allowLocalhost,
            webSocketFactory: relay.connect,
          ),
          wakelockController: wakelock,
        );

        final established = await tester.runAsync(
          () => _establishSession(
            relay: relay,
            manager: manager,
            allowanceConfig: RelayAllowanceConfig(
              maxTotalAtoms: BigInt.from(10 * 1000000),
            ),
          ),
        );
        expect(established, isNotNull);

        await tester.pumpWidget(
          ChangeNotifierProvider<RelaySessionManager>.value(
            value: manager,
            child: MaterialApp(
              theme: AppTheme.lotusTheme,
              home: const Scaffold(
                body: Column(
                  children: [
                    RelaySessionBanner(),
                    Expanded(child: SizedBox.shrink()),
                  ],
                ),
              ),
            ),
          ),
        );
        await tester.pump();

        expect(find.byKey(const ValueKey('relay-session-banner')), findsOneWidget);
        expect(find.text('Unverified remote site'), findsOneWidget);
        expect(
          find.text('SAS ${established!.session.sasDisplay}'),
          findsOneWidget,
        );
        expect(
          find.text('Keep screen awake while connected for cross-device play'),
          findsOneWidget,
        );

        // Toggle wakelock ON while connected.
        await tester.tap(find.byKey(const ValueKey('relay-banner-wakelock')));
        await tester.pump();
        expect(wakelock.isEnabled, isTrue);
        expect(wakelock.enableCalls, 1);

        // Tap 1-tap Revoke: destroys allowance, hides banner, disables wakelock.
        await tester.tap(find.byKey(const ValueKey('relay-banner-revoke')));
        await tester.pump();

        expect(manager.hasActiveSession, isFalse);
        expect(established.session.allowance, isNull);
        expect(wakelock.isEnabled, isFalse);
        expect(find.byKey(const ValueKey('relay-session-banner')), findsNothing);

        await tester.runAsync(() => established.dapp.close());
      },
    );

    test('wallet lock auto-revokes active sessions, destroys allowances, and disables wakelock', () async {
      final relay = _InMemoryRelay();
      final wakelock = _FakeWakelockController();
      final lockService = BiometricLockService(
        localAuth: _FakeLocalAuth(),
        storage: _FakeSecureStorage(),
      );
      await lockService.load();
      final enabled = await lockService.setEnabled(true);
      expect(enabled, isTrue);
      expect(lockService.locked, isFalse);

      final manager = RelaySessionManager(
        clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
          role: RelayRole.wallet,
          allowLocalhost: allowLocalhost,
          webSocketFactory: relay.connect,
        ),
        wakelockController: wakelock,
      )..attachBiometricLock(lockService);

      final established = await _establishSession(
        relay: relay,
        manager: manager,
        allowanceConfig: RelayAllowanceConfig(
          maxTotalAtoms: BigInt.from(5000),
        ),
      );
      await manager.setKeepAwake(true);
      expect(manager.hasActiveSession, isTrue);
      expect(wakelock.isEnabled, isTrue);

      // Lock the wallet -> must immediately auto-revoke and disable wakelock.
      lockService.lockNow();
      await Future<void>.delayed(const Duration(milliseconds: 20));

      expect(manager.hasActiveSession, isFalse);
      expect(established.session.allowance, isNull);
      expect(established.session.client.state, RelaySessionState.revoked);
      expect(wakelock.isEnabled, isFalse);

      await established.dapp.close();
      lockService.dispose();
    });

    test('AppLifecycleState.resumed triggers afterSeq mailbox catch-up reconnect', () async {
      final relay = _InMemoryRelay();
      final manager = RelaySessionManager(
        clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
          role: RelayRole.wallet,
          allowLocalhost: allowLocalhost,
          webSocketFactory: relay.connect,
        ),
        wakelockController: _FakeWakelockController(),
      );

      final established = await _establishSession(
        relay: relay,
        manager: manager,
      );
      final topic = established.session.sessionTopic;
      final subCountBefore = relay.subscribeLog
          .where((e) => e.topic == topic)
          .length;

      await manager.onAppLifecycleStateChanged(AppLifecycleState.paused);
      expect(manager.isPaused, isTrue);

      await manager.onAppLifecycleStateChanged(AppLifecycleState.resumed);
      expect(manager.isPaused, isFalse);

      final topicSubs = relay.subscribeLog
          .where((e) => e.topic == topic)
          .toList();
      expect(topicSubs.length, greaterThan(subCountBefore));
      expect(
        topicSubs.last.afterSeq,
        established.session.client.lastRelaySeq(topic),
      );

      await established.dapp.close();
      await manager.revokeAll();
    });
  });
}
