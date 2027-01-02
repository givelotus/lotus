import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/relay_connect.dart';
import 'package:stream_channel/stream_channel.dart';
import 'package:test/test.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

/// Minimal in-memory WebSocketChannel backed by a [StreamChannel].
class _FakeWebSocketChannel extends StreamChannelMixin<dynamic>
    implements WebSocketChannel {
  final StreamController<dynamic> _incoming = StreamController<dynamic>();
  final StreamController<dynamic> _outgoing = StreamController<dynamic>();
  final Completer<void> _readyCompleter = Completer<void>()..complete();
  int? _closeCode;
  String? _closeReason;

  _FakeWebSocketChannel() {
    _sink = _FakeWebSocketSink(_outgoing, (code, reason) {
      _closeCode = code;
      _closeReason = reason;
      if (!_incoming.isClosed) _incoming.close();
    });
  }

  late final _FakeWebSocketSink _sink;

  Stream<dynamic> get clientOutgoing => _outgoing.stream;

  void deliverFromServer(String text) {
    if (!_incoming.isClosed) {
      _incoming.add(text);
    }
  }

  void dropFromServer() {
    if (!_incoming.isClosed) {
      _incoming.close();
    }
  }

  @override
  Stream<dynamic> get stream => _incoming.stream;

  @override
  WebSocketSink get sink => _sink;

  @override
  int? get closeCode => _closeCode;

  @override
  String? get closeReason => _closeReason;

  @override
  String? get protocol => null;

  @override
  Future<void> get ready => _readyCompleter.future;
}

class _FakeWebSocketSink implements WebSocketSink {
  final StreamController<dynamic> _controller;
  final void Function(int? code, String? reason) _onClose;

  _FakeWebSocketSink(this._controller, this._onClose);

  @override
  void add(dynamic data) {
    if (!_controller.isClosed) _controller.add(data);
  }

  @override
  void addError(Object error, [StackTrace? stackTrace]) {
    if (!_controller.isClosed) _controller.addError(error, stackTrace);
  }

  @override
  Future<dynamic> addStream(Stream<dynamic> stream) =>
      _controller.addStream(stream);

  @override
  Future<dynamic> close([int? closeCode, String? closeReason]) async {
    _onClose(closeCode, closeReason);
    if (!_controller.isClosed) await _controller.close();
  }

  @override
  Future<dynamic> get done => _controller.done;
}

/// In-memory blind relay broker implementing `subscribe` (`afterSeq`),
/// `unsubscribe`, `publish`, `ack`, and `ping`/`pong`.
class _InMemoryRelayBroker {
  final List<_FakeWebSocketChannel> connections = [];
  final Map<String, List<({int seq, String payload})>> mailbox = {};
  final Map<String, int> topicSeq = {};
  final Map<_FakeWebSocketChannel, Set<String>> subscriptions = {};
  final List<Map<String, Object?>> observedFrames = [];

  /// The error code with which the relay refuses a published frame, or null.
  String? Function(Map<String, Object?> frame) refuse = (_) => null;

  WebSocketChannel connect(Uri uri) {
    final ch = _FakeWebSocketChannel();
    connections.add(ch);
    subscriptions[ch] = <String>{};
    ch.clientOutgoing.listen((raw) {
      if (raw is! String) return;
      final frame = jsonDecode(raw) as Map<String, Object?>;
      observedFrames.add(frame);
      if (raw.length > 65536) return; // The relay drops a larger frame.
      _handleFrame(ch, frame);
    });
    return ch;
  }

  void _handleFrame(_FakeWebSocketChannel ch, Map<String, Object?> frame) {
    switch (frame['type']) {
      case 'ping':
        ch.deliverFromServer(jsonEncode({'type': 'pong', 'ts': frame['ts']}));
      case 'subscribe':
        final topic = frame['topic'] as String;
        final afterSeq = (frame['afterSeq'] as int?) ?? 0;
        subscriptions[ch]!.add(topic);
        ch.deliverFromServer(jsonEncode({'type': 'ok', 'id': frame['id']}));
        final buffered = mailbox[topic] ?? const [];
        for (final msg in buffered) {
          if (msg.seq > afterSeq) {
            ch.deliverFromServer(
              jsonEncode({
                'type': 'message',
                'topic': topic,
                'relaySeq': msg.seq,
                'payload': msg.payload,
                'publishedAt': 1765999000000,
              }),
            );
          }
        }
      case 'unsubscribe':
        final topic = frame['topic'] as String;
        subscriptions[ch]!.remove(topic);
        ch.deliverFromServer(jsonEncode({'type': 'ok', 'id': frame['id']}));
      case 'publish':
        final code = refuse(frame);
        if (code != null) {
          ch.deliverFromServer(
            jsonEncode({'type': 'error', 'id': frame['id'], 'code': code}),
          );
          return;
        }
        final topic = frame['topic'] as String;
        final payload = frame['payload'] as String;
        final seq = (topicSeq[topic] ?? 0) + 1;
        topicSeq[topic] = seq;
        mailbox.putIfAbsent(topic, () => []).add((seq: seq, payload: payload));
        ch.deliverFromServer(
          jsonEncode({'type': 'ok', 'id': frame['id'], 'relaySeq': seq}),
        );
        for (final entry in subscriptions.entries) {
          if (entry.key == ch) continue;
          if (entry.value.contains(topic)) {
            entry.key.deliverFromServer(
              jsonEncode({
                'type': 'message',
                'topic': topic,
                'relaySeq': seq,
                'payload': payload,
                'publishedAt': 1765999000000,
              }),
            );
          }
        }
      case 'ack':
        // Recorded in observedFrames for assertions.
        break;
    }
  }

  /// Injects a raw wire envelope directly to all subscribers of [topic].
  void injectRaw(String topic, String payloadBase64Url) {
    final seq = (topicSeq[topic] ?? 0) + 1;
    topicSeq[topic] = seq;
    mailbox.putIfAbsent(topic, () => []).add((
      seq: seq,
      payload: payloadBase64Url,
    ));
    for (final entry in subscriptions.entries) {
      if (entry.value.contains(topic)) {
        entry.key.deliverFromServer(
          jsonEncode({
            'type': 'message',
            'topic': topic,
            'relaySeq': seq,
            'payload': payloadBase64Url,
            'publishedAt': 1765999000000,
          }),
        );
      }
    }
  }
}

void main() {
  group('lotus-relay/v1 canonical test vectors (byte-for-byte parity)', () {
    late Map<String, Object?> vectors;

    setUpAll(() {
      final file = File('../../docs/lotus/wallet-relay-connect-vectors.json');
      expect(
        file.existsSync(),
        isTrue,
        reason: 'Missing ../../docs/lotus/wallet-relay-connect-vectors.json',
      );
      vectors = jsonDecode(file.readAsStringSync()) as Map<String, Object?>;
    });

    test('matches pairing URI, pairTopic, and pairing-phase keys', () async {
      final pairing = vectors['pairing']! as Map<String, Object?>;
      final symKey = Uint8List.fromList(
        HEX.decode(pairing['symKeyHex']! as String),
      );

      expect(encodeBase64UrlNoPad(symKey), equals(pairing['symKeyBase64Url']));

      final formattedUri = formatRelayPairingUri(
        symKey: symKey,
        relayHost: pairing['relayHost']! as String,
      );
      expect(formattedUri, equals(pairing['pairingUri']));

      final parsed = parseRelayPairingUri(pairing['pairingUri']! as String);
      expect(parsed.version, equals(1));
      expect(HEX.encode(parsed.symKey), equals(pairing['symKeyHex']));
      expect(parsed.relay.host, equals(pairing['relayHost']));
      expect(parsed.relay.origin, equals(pairing['relayOrigin']));
      expect(parsed.relay.isDefaultRelay, isTrue);

      final keys = await RelayCrypto.derivePairingKeys(symKey);
      expect(keys.pairTopic, equals(pairing['pairTopic']));
      expect(HEX.encode(keys.kPairD2W), equals(pairing['kPairD2WHex']));
      expect(HEX.encode(keys.kPairW2D), equals(pairing['kPairW2DHex']));
      expect(
        HEX.encode(keys.kPairRelayAuth),
        equals(pairing['kPairRelayAuthHex']),
      );
    });

    test(
      'matches X25519 handshake, transcript, session keys, and SAS',
      () async {
        final pairing = vectors['pairing']! as Map<String, Object?>;
        final handshake = vectors['handshake']! as Map<String, Object?>;

        final symKey = Uint8List.fromList(
          HEX.decode(pairing['symKeyHex']! as String),
        );
        final pairTopicBytes = Uint8List.fromList(
          HEX.decode(pairing['pairTopic']! as String),
        );
        final dappPriv = Uint8List.fromList(
          HEX.decode(handshake['dappPrivHex']! as String),
        );
        final walletPriv = Uint8List.fromList(
          HEX.decode(handshake['walletPrivHex']! as String),
        );

        final dappPub = await RelayCrypto.x25519PublicKeyFromPrivate(dappPriv);
        final walletPub = await RelayCrypto.x25519PublicKeyFromPrivate(
          walletPriv,
        );
        expect(HEX.encode(dappPub), equals(handshake['dappPubHex']));
        expect(HEX.encode(walletPub), equals(handshake['walletPubHex']));

        final ssDapp = await RelayCrypto.x25519SharedSecret(
          privateKey: dappPriv,
          peerPublicKey: walletPub,
        );
        final ssWallet = await RelayCrypto.x25519SharedSecret(
          privateKey: walletPriv,
          peerPublicKey: dappPub,
        );
        expect(HEX.encode(ssDapp), equals(handshake['sharedSecretHex']));
        expect(HEX.encode(ssWallet), equals(handshake['sharedSecretHex']));

        final session = await RelayCrypto.deriveSessionKeys(
          symKey: symKey,
          sharedSecret: ssDapp,
          pairTopicBytes: pairTopicBytes,
          dappPub: dappPub,
          walletPub: walletPub,
          relayOrigin: pairing['relayOrigin']! as String,
          claimedOrigin: pairing['claimedOrigin']! as String,
        );

        expect(
          HEX.encode(session.transcriptInput),
          equals(handshake['transcriptInputHex']),
        );
        expect(
          HEX.encode(session.transcriptHash),
          equals(handshake['transcriptHashHex']),
        );
        expect(HEX.encode(session.prk), equals(handshake['prkHex']));
        expect(session.sessionTopic, equals(handshake['sessionTopic']));
        expect(HEX.encode(session.kD2W), equals(handshake['kD2WHex']));
        expect(HEX.encode(session.kW2D), equals(handshake['kW2DHex']));
        expect(HEX.encode(session.kSas), equals(handshake['kSasHex']));
        expect(session.sasCode, equals(handshake['sasCode']));
        expect(session.sasDisplay, equals('905 592'));
        expect(
          HEX.encode(session.kRelayAuth),
          equals(handshake['kRelayAuthHex']),
        );
      },
    );

    test('matches symmetric ratchet epoch 0 -> 1 vector', () async {
      final handshake = vectors['handshake']! as Map<String, Object?>;
      final ratchet = vectors['ratchet']! as Map<String, Object?>;

      final kD2W = Uint8List.fromList(
        HEX.decode(handshake['kD2WHex']! as String),
      );
      final sessionTopicBytes = Uint8List.fromList(
        HEX.decode(handshake['sessionTopic']! as String),
      );

      final nextKey = await RelayCrypto.ratchetKey(
        currentKey: kD2W,
        sessionTopicBytes: sessionTopicBytes,
        direction: RelayDirection.fromByte(ratchet['direction']! as int),
        nextEpoch: ratchet['toEpoch']! as int,
      );
      expect(HEX.encode(nextKey), equals(ratchet['kD2WEpoch1Hex']));
    });

    test(
      'matches 256B bucket padding, nonce, AAD, AES-256-GCM, and wire envelope',
      () async {
        final handshake = vectors['handshake']! as Map<String, Object?>;
        final enc = vectors['encryption']! as Map<String, Object?>;

        final kD2W = Uint8List.fromList(
          HEX.decode(handshake['kD2WHex']! as String),
        );
        final sessionTopicBytes = Uint8List.fromList(
          HEX.decode(handshake['sessionTopic']! as String),
        );
        final direction = RelayDirection.fromByte(enc['direction']! as int);
        final epoch = enc['epoch']! as int;
        final seq = enc['seq']! as int;
        final plaintextJson = enc['plaintextJson']! as String;
        final plaintext = Uint8List.fromList(utf8.encode(plaintextJson));

        expect(HEX.encode(plaintext), equals(enc['plaintextUtf8Hex']));

        final padded = RelayCrypto.padPlaintext(plaintext);
        expect(padded.length, equals(enc['paddedPlaintextLen']));
        expect(HEX.encode(padded), equals(enc['paddedPlaintextHex']));
        expect(RelayCrypto.unpadPlaintext(padded), equals(plaintext));

        final nonce = RelayCrypto.buildNonce(
          direction: direction,
          epoch: epoch,
          seq: seq,
        );
        expect(HEX.encode(nonce), equals(enc['nonceHex']));

        final aad = RelayCrypto.buildAad(
          topicBytes: sessionTopicBytes,
          nonce: nonce,
        );
        expect(HEX.encode(aad), equals(enc['aadHex']));

        final wireEnvelope = await RelayCrypto.encryptEnvelope(
          key: kD2W,
          topicBytes: sessionTopicBytes,
          direction: direction,
          epoch: epoch,
          seq: seq,
          plaintext: plaintext,
        );

        expect(
          HEX.encode(wireEnvelope.sublist(13)),
          equals(enc['ciphertextAndTagHex']),
        );
        expect(HEX.encode(wireEnvelope), equals(enc['wireEnvelopeHex']));
        expect(
          encodeBase64UrlNoPad(wireEnvelope),
          equals(enc['wireEnvelopeBase64Url']),
        );

        final decrypted = await RelayCrypto.decryptEnvelope(
          key: kD2W,
          topicBytes: sessionTopicBytes,
          expectedDirection: direction,
          wireEnvelope: wireEnvelope,
        );
        expect(decrypted.direction, equals(direction));
        expect(decrypted.epoch, equals(epoch));
        expect(decrypted.seq, equals(seq));
        expect(utf8.decode(decrypted.plaintext), equals(plaintextJson));
      },
    );
  });

  group('URI allowlist & SSRF defenses', () {
    final validKey = Uint8List.fromList(List.generate(32, (i) => i));
    final validK = encodeBase64UrlNoPad(validKey);

    test('rejects ws:// non-localhost and private/RFC1918/raw IPs', () {
      const forbiddenUrls = [
        'ws://relay.lotus.net/api/v1/relay/ws',
        'http://relay.lotus.net/api/v1/relay/ws',
        'https://relay.lotus.net/api/v1/relay/ws',
        'wss://10.0.0.1/api/v1/relay/ws',
        'wss://172.16.0.1/api/v1/relay/ws',
        'wss://192.168.1.1/api/v1/relay/ws',
        'wss://169.254.169.254/api/v1/relay/ws',
        'wss://100.64.0.1/api/v1/relay/ws',
        'wss://127.0.0.1:8080/api/v1/relay/ws',
        'ws://127.0.0.1:8080/api/v1/relay/ws',
        'ws://localhost:8080/api/v1/relay/ws',
        'wss://[::1]:8080/api/v1/relay/ws',
        'wss://[fe80::1]/api/v1/relay/ws',
        'wss://[fd00::1]/api/v1/relay/ws',
        'wss://[::ffff:192.168.1.1]/api/v1/relay/ws',
        'wss://1.1.1.1/api/v1/relay/ws',
        'wss://relay.local/api/v1/relay/ws',
        'wss://user:pass@relay.lotus.net/api/v1/relay/ws',
      ];
      for (final url in forbiddenUrls) {
        expect(
          () => validateRelayUrl(url),
          throwsA(isA<RelayUriException>()),
          reason: 'Should reject $url',
        );
      }
    });

    test('allows loopback ws:// only when allowLocalhost is true', () {
      for (final url in [
        'ws://localhost:8080/api/v1/relay/ws',
        'ws://127.0.0.1:8080/api/v1/relay/ws',
        'ws://[::1]:8080/api/v1/relay/ws',
      ]) {
        final ep = validateRelayUrl(url, allowLocalhost: true);
        expect(ep.isDefaultRelay, isFalse);
      }
      // Still rejects RFC1918 even with allowLocalhost: true
      expect(
        () => validateRelayUrl(
          'wss://192.168.1.5/api/v1/relay/ws',
          allowLocalhost: true,
        ),
        throwsA(isA<RelayUriException>()),
      );
    });

    test('rejects malformed pairing URIs and query-string secret leaks', () {
      expect(
        () =>
            parseRelayPairingUri('https://xpi.cash/w?k=$validK#v=1&k=$validK'),
        throwsA(isA<RelayUriException>()),
      );
      expect(
        () => parseRelayPairingUri('http://xpi.cash/w#v=1&k=$validK'),
        throwsA(isA<RelayUriException>()),
      );
      expect(
        () => parseRelayPairingUri('https://xpi.cash/c#v=1&k=$validK'),
        throwsA(isA<RelayUriException>()),
      );
      expect(
        () => parseRelayPairingUri('https://xpi.cash/w#v=2&k=$validK'),
        throwsA(isA<RelayUriException>()),
      );
      expect(
        () => parseRelayPairingUri('https://xpi.cash/w#v=1&k=$validK='),
        throwsA(isA<RelayUriException>()),
      );
      expect(
        () =>
            parseRelayPairingUri('https://xpi.cash/w#v=1&k=$validK&r=10.0.0.1'),
        throwsA(isA<RelayUriException>()),
      );
    });
  });

  group('Cryptographic & replay security negative tests', () {
    final topic = Uint8List.fromList(List.generate(32, (i) => i + 1));
    final kD2W = Uint8List.fromList(List.generate(32, (i) => i + 10));
    final kW2D = Uint8List.fromList(List.generate(32, (i) => i + 50));

    test(
      'aborts on all-zero X25519 shared secret (low-order peer key)',
      () async {
        final kp = await RelayCrypto.generateX25519KeyPair();
        final zeroPoint = Uint8List(32);
        // Low-order Curve25519 point of order 8: 0xe0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800
        final lowOrderPoint = Uint8List.fromList(
          HEX.decode(
            'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
          ),
        );
        await expectLater(
          RelayCrypto.x25519SharedSecret(
            privateKey: kp.privateKey,
            peerPublicKey: zeroPoint,
          ),
          throwsA(
            isA<RelayCryptoException>().having(
              (e) => e.code,
              'code',
              RelayCryptoErrorCode.zeroSharedSecret,
            ),
          ),
        );
        await expectLater(
          RelayCrypto.x25519SharedSecret(
            privateKey: kp.privateKey,
            peerPublicKey: lowOrderPoint,
          ),
          throwsA(
            isA<RelayCryptoException>().having(
              (e) => e.code,
              'code',
              RelayCryptoErrorCode.zeroSharedSecret,
            ),
          ),
        );
      },
    );

    test('rejects invalid 256-byte bucket padding', () {
      final valid = RelayCrypto.padPlaintext(Uint8List.fromList([1, 2, 3]));
      final tampered = Uint8List.fromList(valid);
      tampered[tampered.length - 1] = 0x01; // Non-zero trailing byte
      expect(
        () => RelayCrypto.unpadPlaintext(tampered),
        throwsA(
          isA<RelayCryptoException>().having(
            (e) => e.code,
            'code',
            RelayCryptoErrorCode.invalidPadding,
          ),
        ),
      );
      expect(
        () => RelayCrypto.unpadPlaintext(Uint8List(128)),
        throwsA(
          isA<RelayCryptoException>().having(
            (e) => e.code,
            'code',
            RelayCryptoErrorCode.invalidPadding,
          ),
        ),
      );
    });

    test('rejects reflected messages (same direction as outbound)', () async {
      final dappChan = RelayChannelCrypto(
        sessionTopicBytes: topic,
        outboundDirection: RelayDirection.d2w,
        outboundKey: kD2W,
        inboundKey: kW2D,
      );
      final env = await dappChan.encrypt(Uint8List.fromList(utf8.encode('hi')));
      await expectLater(
        dappChan.decrypt(env),
        throwsA(
          isA<RelayCryptoException>().having(
            (e) => e.code,
            'code',
            RelayCryptoErrorCode.directionReflection,
          ),
        ),
      );
    });

    test('enforces 64-bit sliding replay window', () async {
      final dappChan = RelayChannelCrypto(
        sessionTopicBytes: topic,
        outboundDirection: RelayDirection.d2w,
        outboundKey: kD2W,
        inboundKey: kW2D,
        ratchetMaxMessages: 1000,
      );
      final walletChan = RelayChannelCrypto(
        sessionTopicBytes: topic,
        outboundDirection: RelayDirection.w2d,
        outboundKey: kW2D,
        inboundKey: kD2W,
        ratchetMaxMessages: 1000,
      );

      final envelopes = <Uint8List>[];
      for (var i = 0; i < 70; i++) {
        envelopes.add(
          await dappChan.encrypt(Uint8List.fromList(utf8.encode('msg-$i'))),
        );
      }

      // Deliver seq=65 first
      final res65 = await walletChan.decrypt(envelopes[65]);
      expect(res65.envelope!.seq, equals(65));

      // Out-of-order seq=2 is within 64 (65 - 2 = 63 < 64) -> accepted
      final res2 = await walletChan.decrypt(envelopes[2]);
      expect(res2.envelope!.seq, equals(2));

      // seq=1 is outside 64 (1 <= 65 - 64) -> rejected
      await expectLater(
        walletChan.decrypt(envelopes[1]),
        throwsA(
          isA<RelayCryptoException>().having(
            (e) => e.code,
            'code',
            RelayCryptoErrorCode.replayOutOfWindow,
          ),
        ),
      );
    });

    test(
      'duplicate-seq: benign redelivery ignored, differing ciphertext kills session',
      () async {
        final dappChan = RelayChannelCrypto(
          sessionTopicBytes: topic,
          outboundDirection: RelayDirection.d2w,
          outboundKey: kD2W,
          inboundKey: kW2D,
        );
        final walletChan = RelayChannelCrypto(
          sessionTopicBytes: topic,
          outboundDirection: RelayDirection.w2d,
          outboundKey: kW2D,
          inboundKey: kD2W,
        );

        final env0 = await dappChan.encrypt(
          Uint8List.fromList(utf8.encode('ok')),
        );
        final first = await walletChan.decrypt(env0);
        expect(first.isDuplicateRedelivery, isFalse);

        // Identical wireEnvelope redelivery -> benign deduplication
        final redelivery = await walletChan.decrypt(env0);
        expect(redelivery.isDuplicateRedelivery, isTrue);
        expect(walletChan.isKilled, isFalse);

        // Cloned key re-encrypting different plaintext at same (epoch=0, seq=0)
        final forgedEnv0 = await RelayCrypto.encryptEnvelope(
          key: kD2W,
          topicBytes: topic,
          direction: RelayDirection.d2w,
          epoch: 0,
          seq: 0,
          plaintext: Uint8List.fromList(utf8.encode('evil')),
        );
        await expectLater(
          walletChan.decrypt(forgedEnv0),
          throwsA(
            isA<RelayCryptoException>().having(
              (e) => e.code,
              'code',
              RelayCryptoErrorCode.duplicateSeqAttack,
            ),
          ),
        );
        expect(walletChan.isKilled, isTrue);
        expect(walletChan.isDisposed, isTrue);
      },
    );

    test(
      'ratchets automatically after 100 messages and after 5 minutes',
      () async {
        var now = DateTime.utc(2026, 12, 17, 12, 0, 0);
        final dappChan = RelayChannelCrypto(
          sessionTopicBytes: topic,
          outboundDirection: RelayDirection.d2w,
          outboundKey: kD2W,
          inboundKey: kW2D,
          clock: () => now,
        );
        final walletChan = RelayChannelCrypto(
          sessionTopicBytes: topic,
          outboundDirection: RelayDirection.w2d,
          outboundKey: kW2D,
          inboundKey: kD2W,
          clock: () => now,
        );

        // Send 100 messages in epoch 0 (seq 0..99)
        for (var i = 0; i < 100; i++) {
          final env = await dappChan.encrypt(Uint8List.fromList([i]));
          final res = await walletChan.decrypt(env);
          expect(res.envelope!.epoch, equals(0));
          expect(res.envelope!.seq, equals(i));
        }
        expect(dappChan.outboundEpoch, equals(0));

        // 101st message triggers ratchet to epoch 1, seq 0
        final env101 = await dappChan.encrypt(Uint8List.fromList([100]));
        expect(dappChan.outboundEpoch, equals(1));
        final res101 = await walletChan.decrypt(env101);
        expect(res101.envelope!.epoch, equals(1));
        expect(res101.envelope!.seq, equals(0));

        // Advance clock by 5 minutes -> triggers ratchet to epoch 2
        now = now.add(const Duration(minutes: 5));
        final envTime = await dappChan.encrypt(Uint8List.fromList([101]));
        expect(dappChan.outboundEpoch, equals(2));
        final resTime = await walletChan.decrypt(envTime);
        expect(resTime.envelope!.epoch, equals(2));
        expect(resTime.envelope!.seq, equals(0));
      },
    );
  });

  group('OriginAttestation & /.well-known/lotus-connect.json verifier', () {
    final pairTopicBytes = Uint8List.fromList(List.generate(32, (i) => i));
    final dappPub = Uint8List.fromList(List.generate(32, (i) => i + 32));
    const sessionId = 'session-1234';
    const origin = 'https://samples.lotus.net';

    test('verifies valid Ed25519 domain attestation', () async {
      final seed = Uint8List.fromList(List.generate(32, (i) => i + 7));
      final kp = await Ed25519().newKeyPairFromSeed(seed);
      final pub = Uint8List.fromList((await kp.extractPublicKey()).bytes);

      final proof = await DomainAttestationVerifier.signAttestation(
        ed25519PrivateKeySeed: seed,
        origin: origin,
        keyId: 'k1',
        pairTopicBytes: pairTopicBytes,
        dappPub: dappPub,
      );

      final mockHttp = MockClient((req) async {
        expect(
          req.url.toString(),
          equals('https://samples.lotus.net/.well-known/lotus-connect.json'),
        );
        expect(req.followRedirects, isFalse);
        return http.Response(
          jsonEncode({
            'version': 1,
            'keys': [
              {
                'kid': 'k1',
                'alg': 'Ed25519',
                'publicKey': encodeBase64UrlNoPad(pub),
              },
            ],
          }),
          200,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
      });

      final result = await DomainAttestationVerifier.verify(
        proof: proof,
        pairTopicBytes: pairTopicBytes,
        dappPub: dappPub,
        sessionId: sessionId,
        httpClient: mockHttp,
      );
      expect(result.verified, isTrue);
      expect(result.attestation, isA<DomainAttestedOrigin>());
      final attested = result.attestation as DomainAttestedOrigin;
      expect(attested.origin, equals(origin));
      expect(attested.keyId, equals('k1'));
    });

    test(
      'falls back to UnverifiedRelayedOrigin on redirect, bad sig, or private IP',
      () async {
        final seed = Uint8List.fromList(List.generate(32, (i) => i + 9));
        final proof = await DomainAttestationVerifier.signAttestation(
          ed25519PrivateKeySeed: seed,
          origin: origin,
          keyId: 'k1',
          pairTopicBytes: pairTopicBytes,
          dappPub: dappPub,
        );

        // 302 redirect must fail
        final redirectClient = MockClient(
          (_) async => http.Response(
            '',
            302,
            headers: {
              'location': 'https://evil.example/.well-known/lotus-connect.json',
            },
          ),
        );
        final redirectRes = await DomainAttestationVerifier.verify(
          proof: proof,
          pairTopicBytes: pairTopicBytes,
          dappPub: dappPub,
          sessionId: sessionId,
          httpClient: redirectClient,
        );
        expect(redirectRes.verified, isFalse);
        expect(redirectRes.attestation, isA<UnverifiedRelayedOrigin>());

        // Private IP origin must fail without even hitting network
        final privateProof = DomainAttestationProof(
          origin: 'https://192.168.1.1',
          keyId: 'k1',
          signature: proof.signature,
        );
        final privateRes = await DomainAttestationVerifier.verify(
          proof: privateProof,
          pairTopicBytes: pairTopicBytes,
          dappPub: dappPub,
          sessionId: sessionId,
        );
        expect(privateRes.verified, isFalse);
        expect(privateRes.attestation, isA<UnverifiedRelayedOrigin>());
      },
    );
  });

  group('RelaySessionClient end-to-end with in-memory blind relay', () {
    test(
      'completes pairing, rotates topic, exchanges JSON-RPC, catches up via afterSeq, and revokes cleanly',
      () async {
        final broker = _InMemoryRelayBroker();
        final dapp = RelaySessionClient(
          role: RelayRole.dapp,
          heartbeatInterval: const Duration(milliseconds: 50),
          webSocketFactory: broker.connect,
        );
        final wallet = RelaySessionClient(
          role: RelayRole.wallet,
          heartbeatInterval: const Duration(milliseconds: 50),
          webSocketFactory: broker.connect,
        );

        final pairing = await dapp.startPairing(
          claimedOrigin: 'https://samples.lotus.net',
          requestedChains: ['bip122:00000003bcd153666757a5cfe795200b'],
          requestedMethods: ['wallet_fulfillIntent', 'wallet_authenticate'],
        );

        final pending = await wallet.joinPairing(pairing.pairingUri);
        expect(pending.isDefaultRelay, isTrue);
        expect(pending.originAttestation, isA<UnverifiedRelayedOrigin>());
        expect(pending.sasCode.length, equals(6));

        await pending.approve(
          approvedChains: ['bip122:00000003bcd153666757a5cfe795200b'],
          approvedMethods: ['wallet_fulfillIntent'],
          accounts: ['bip122:00000003bcd153666757a5cfe795200b:txpi1test'],
        );

        final settlement = await pairing.settled;
        expect(settlement.approvedMethods, equals(['wallet_fulfillIntent']));
        expect(dapp.state, equals(RelaySessionState.active));
        expect(wallet.state, equals(RelaySessionState.active));
        expect(dapp.sessionTopic, equals(wallet.sessionTopic));
        expect(dapp.sasCode, equals(wallet.sasCode));

        // Verify mandatory pairTopic unsubscribe occurred on both sides.
        await Future<void>.delayed(const Duration(milliseconds: 10));
        final unsubs = broker.observedFrames
            .where(
              (f) =>
                  f['type'] == 'unsubscribe' && f['topic'] == pairing.pairTopic,
            )
            .toList();
        expect(unsubs.length, equals(2));

        // Send JSON-RPC request from dapp -> wallet
        final walletMsgFuture = wallet.onMessage.first;
        await dapp.sendJsonRpc({
          'jsonrpc': '2.0',
          'id': 42,
          'method': 'wallet_fulfillIntent',
          'params': {'kind': 'ping'},
        });
        final receivedReq = await walletMsgFuture;
        expect(receivedReq['id'], equals(42));
        expect(receivedReq['method'], equals('wallet_fulfillIntent'));

        // Duplicate JSON-RPC request.id under a fresh seq MUST be rejected (§5.4)
        final dupEventFuture = wallet.onSecurityEvent.first;
        await dapp.sendJsonRpc({
          'jsonrpc': '2.0',
          'id': 42,
          'method': 'wallet_fulfillIntent',
          'params': {'kind': 'ping-duplicate'},
        });
        final dupEvent = await dupEventFuture;
        expect(dupEvent.code, equals(RelayCryptoErrorCode.replayOutOfWindow));

        // Wait briefly for heartbeat ping/pong
        await Future<void>.delayed(const Duration(milliseconds: 80));
        expect(dapp.lastPongAt, isNotNull);
        expect(wallet.lastPongAt, isNotNull);

        // Simulate wallet disconnect, dapp publishes while offline, wallet reconnects with afterSeq catch-up
        final walletLastSeqBeforeDrop = wallet.lastRelaySeq(
          wallet.sessionTopic!,
        );
        expect(walletLastSeqBeforeDrop, greaterThan(0));

        // Drop wallet's socket and remove its subscription in broker
        final walletSocket = broker.connections[1];
        broker.subscriptions[walletSocket]!.clear();
        walletSocket.dropFromServer();

        await dapp.sendJsonRpc({
          'jsonrpc': '2.0',
          'id': 99,
          'method': 'wallet_fulfillIntent',
          'params': {'kind': 'offline-queued'},
        });

        final catchUpFuture = wallet.onMessage.firstWhere((m) => m['id'] == 99);
        await wallet.reconnect();
        final caughtUp = await catchUpFuture;
        expect(caughtUp['id'], equals(99));

        // Verify subscribe frame carried afterSeq == walletLastSeqBeforeDrop
        final catchUpSubs = broker.observedFrames.where(
          (f) =>
              f['type'] == 'subscribe' &&
              f['topic'] == wallet.sessionTopic &&
              f['afterSeq'] == walletLastSeqBeforeDrop,
        );
        expect(catchUpSubs, isNotEmpty);

        // Clean revocation
        final dappRevokedFuture = dapp.onStateChange.firstWhere(
          (s) => s == RelaySessionState.revoked,
        );
        await wallet.revoke();
        await dappRevokedFuture;
        expect(wallet.state, equals(RelaySessionState.revoked));
        expect(dapp.state, equals(RelaySessionState.revoked));
      },
    );

    /// What a site gets for a payment that the wallet answers with a transaction of [bytes].
    Future<Map<String, Object?>> answerOverRelay(
      _InMemoryRelayBroker broker,
      int bytes,
    ) async {
      final [dapp, wallet] = [
        for (final role in [RelayRole.dapp, RelayRole.wallet])
          RelaySessionClient(role: role, webSocketFactory: broker.connect),
      ];
      addTearDown(dapp.close);
      addTearDown(wallet.close);
      final pairing = await dapp.startPairing(
        claimedOrigin: 'https://samples.lotus.net',
        requestedChains: ['lotus:testnet'],
        requestedMethods: ['wallet_fulfillIntent'],
      );
      final pending = await wallet.joinPairing(pairing.pairingUri);
      await pending.approve(
        approvedChains: ['lotus:testnet'],
        approvedMethods: ['wallet_fulfillIntent'],
      );
      await pairing.settled;
      final answer = dapp.onMessage.first;
      try {
        await wallet.sendJsonRpc({
          'id': 'pay-1',
          'result': {'txid': 'dd' * 32, 'rawTx': 'c8' * bytes},
        });
      } on Object catch (error) {
        return {'error': '$error'};
      }
      return answer.timeout(
        const Duration(seconds: 6),
        onTimeout: () => {'nothing': true},
      );
    }

    test('an answer with a large transaction reaches the site', () async {
      // 23.9 KB is the largest that fits in one message, which older sites need.
      for (final (bytes, messages) in [(23900, 1), (26000, 3), (60000, 5)]) {
        final broker = _InMemoryRelayBroker();
        final answer = await answerOverRelay(broker, bytes);
        final result = answer['result'] as Map<String, Object?>?;
        expect(
          result?['txid'],
          'dd' * 32,
          reason:
              'the payment of $bytes bytes is sent and the site gets $answer',
        );
        expect(result!['rawTx'], 'c8' * bytes);
        final sent = broker.observedFrames.where((f) => f['type'] == 'publish');
        expect(sent.length - 2, messages, reason: '$bytes bytes');
      }
    });

    test(
      'an answer that the relay refuses for lack of room is sent again',
      () async {
        for (final code in ['QUOTA_EXCEEDED', 'RATE_LIMITED']) {
          var published = 0;
          final broker = _InMemoryRelayBroker()
            // Two messages of the pairing, then the second part of the answer.
            ..refuse = (_) => ++published == 4 ? code : null;
          final answer = await answerOverRelay(broker, 26000);
          expect(
            (answer['result'] as Map<String, Object?>?)?['txid'],
            'dd' * 32,
            reason: '$code: the payment is sent and the site gets $answer',
          );
        }
      },
    );

    test(
      'kills session immediately when duplicate-seq with differing ciphertext arrives on wire',
      () async {
        final broker = _InMemoryRelayBroker();
        final symKey = Uint8List.fromList(List.generate(32, (i) => i));
        final dappKp = await RelayCrypto.generateX25519KeyPair();
        final walletKp = await RelayCrypto.generateX25519KeyPair();

        final dapp = RelaySessionClient(
          role: RelayRole.dapp,
          webSocketFactory: broker.connect,
        );
        final wallet = RelaySessionClient(
          role: RelayRole.wallet,
          webSocketFactory: broker.connect,
        );

        final pairing = await dapp.startPairing(
          claimedOrigin: 'https://samples.lotus.net',
          requestedChains: ['lotus:testnet'],
          requestedMethods: ['wallet_fulfillIntent'],
          symKeyOverride: symKey,
          keyPairOverride: RelayKeyPair(
            privateKey: Uint8List.fromList(dappKp.privateKey),
            publicKey: Uint8List.fromList(dappKp.publicKey),
          ),
        );

        final pending = await wallet.joinPairing(
          pairing.pairingUri,
          walletKeyPairOverride: RelayKeyPair(
            privateKey: Uint8List.fromList(walletKp.privateKey),
            publicKey: Uint8List.fromList(walletKp.publicKey),
          ),
        );
        await pending.approve(
          approvedChains: ['lotus:testnet'],
          approvedMethods: ['wallet_fulfillIntent'],
        );
        await pairing.settled;

        // Legitimate message at epoch=0, seq=0
        final firstMsg = wallet.onMessage.first;
        await dapp.sendJsonRpc({'jsonrpc': '2.0', 'id': 1, 'method': 'ping'});
        await firstMsg;

        // Derive kD2W independently to simulate a cloned dapp key reusing seq=0
        final pairKeys = await RelayCrypto.derivePairingKeys(symKey);
        final ss = await RelayCrypto.x25519SharedSecret(
          privateKey: dappKp.privateKey,
          peerPublicKey: walletKp.publicKey,
        );
        final sessionKeys = await RelayCrypto.deriveSessionKeys(
          symKey: symKey,
          sharedSecret: ss,
          pairTopicBytes: pairKeys.pairTopicBytes,
          dappPub: dappKp.publicKey,
          walletPub: walletKp.publicKey,
          relayOrigin: 'wss://relay.lotus.net',
          claimedOrigin: 'https://samples.lotus.net',
        );
        final clonedEnvelope = await RelayCrypto.encryptEnvelope(
          key: sessionKeys.kD2W,
          topicBytes: sessionKeys.sessionTopicBytes,
          direction: RelayDirection.d2w,
          epoch: 0,
          seq: 0,
          plaintext: Uint8List.fromList(
            utf8.encode('{"jsonrpc":"2.0","id":2,"method":"evil"}'),
          ),
        );

        final killEventFuture = wallet.onSecurityEvent.first;
        final killStateFuture = wallet.onStateChange.firstWhere(
          (s) => s == RelaySessionState.killed,
        );
        broker.injectRaw(
          sessionKeys.sessionTopic,
          encodeBase64UrlNoPad(clonedEnvelope),
        );

        final killEvent = await killEventFuture;
        await killStateFuture;
        expect(killEvent.code, equals(RelayCryptoErrorCode.duplicateSeqAttack));
        expect(wallet.state, equals(RelaySessionState.killed));

        await dapp.close();
      },
    );
  });
}
