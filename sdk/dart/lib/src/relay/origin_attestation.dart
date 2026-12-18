import 'dart:convert';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart';
import 'package:http/http.dart' as http;

import 'relay_crypto.dart';
import 'relay_uri.dart';

/// Discriminated union representing how a wallet verified a dapp's origin.
///
/// Mirrors `OriginAttestation` in `docs/lotus/wallet-relay-connect.md` §6.
sealed class OriginAttestation {
  const OriginAttestation();

  String get kind;

  Map<String, Object?> toJson();
}

/// Origin attested directly by a browser extension `sender.origin` or `MessageEvent.origin`.
final class BrowserAttestedOrigin extends OriginAttestation {
  final String origin;

  const BrowserAttestedOrigin({required this.origin});

  @override
  String get kind => 'browser-attested';

  @override
  Map<String, Object?> toJson() => {'kind': kind, 'origin': origin};
}

/// Origin attested via `https://<origin>/.well-known/lotus-connect.json` Ed25519 signature.
final class DomainAttestedOrigin extends OriginAttestation {
  final String origin;
  final String keyId;

  const DomainAttestedOrigin({required this.origin, required this.keyId});

  @override
  String get kind => 'domain-attested';

  @override
  Map<String, Object?> toJson() => {
    'kind': kind,
    'origin': origin,
    'keyId': keyId,
  };
}

/// Relayed connection whose origin has not been cryptographically attested.
///
/// Wallets MUST enforce all hard invariants in §6.2 when this variant is active.
final class UnverifiedRelayedOrigin extends OriginAttestation {
  final String? claimedOrigin;
  final String sessionId;

  const UnverifiedRelayedOrigin({this.claimedOrigin, required this.sessionId});

  @override
  String get kind => 'unverified-relayed';

  @override
  Map<String, Object?> toJson() => {
    'kind': kind,
    if (claimedOrigin != null) 'claimedOrigin': claimedOrigin,
    'sessionId': sessionId,
  };
}

/// Optional `domainAttestation` object carried in `session_propose`.
class DomainAttestationProof {
  final String origin;
  final String keyId;
  final String signature;
  final String? challenge;

  const DomainAttestationProof({
    required this.origin,
    required this.keyId,
    required this.signature,
    this.challenge,
  });

  Map<String, Object?> toJson() => {
    'origin': origin,
    'keyId': keyId,
    'signature': signature,
    if (challenge != null) 'challenge': challenge,
  };

  factory DomainAttestationProof.fromJson(Map<String, Object?> json) {
    final origin = json['origin'];
    final keyId = json['keyId'];
    final signature = json['signature'];
    final challenge = json['challenge'];
    if (origin is! String || keyId is! String || signature is! String) {
      throw const FormatException(
        'domainAttestation requires string origin, keyId, and signature',
      );
    }
    return DomainAttestationProof(
      origin: origin,
      keyId: keyId,
      signature: signature,
      challenge: challenge is String ? challenge : null,
    );
  }
}

/// Detailed result of verifying a [DomainAttestationProof].
class DomainAttestationResult {
  final OriginAttestation attestation;
  final bool verified;
  final String? failureReason;

  const DomainAttestationResult({
    required this.attestation,
    required this.verified,
    this.failureReason,
  });
}

/// Verifier and signer for `/.well-known/lotus-connect.json` domain attestations.
class DomainAttestationVerifier {
  DomainAttestationVerifier._();

  static final Ed25519 _ed25519 = Ed25519();

  /// Constructs the canonical signed message:
  /// `utf8("lotus-relay/v1/domain-attest") || pairTopicBytes || dappPub || lenPrefixed(origin)`.
  static Uint8List buildAttestationMessage({
    required Uint8List pairTopicBytes,
    required Uint8List dappPub,
    required String origin,
  }) {
    if (pairTopicBytes.length != 32 || dappPub.length != 32) {
      throw const FormatException(
        'pairTopicBytes and dappPub must each be 32 bytes',
      );
    }
    final prefix = utf8.encode('lotus-relay/v1/domain-attest');
    final originPart = RelayCrypto.lenPrefixed(origin);
    final out = Uint8List(
      prefix.length +
          pairTopicBytes.length +
          dappPub.length +
          originPart.length,
    );
    var offset = 0;
    out.setRange(offset, offset + prefix.length, prefix);
    offset += prefix.length;
    out.setRange(offset, offset + pairTopicBytes.length, pairTopicBytes);
    offset += pairTopicBytes.length;
    out.setRange(offset, offset + dappPub.length, dappPub);
    offset += dappPub.length;
    out.setRange(offset, offset + originPart.length, originPart);
    return out;
  }

  /// Signs a domain attestation proof using an Ed25519 private key seed (32B).
  static Future<DomainAttestationProof> signAttestation({
    required Uint8List ed25519PrivateKeySeed,
    required String origin,
    required String keyId,
    required Uint8List pairTopicBytes,
    required Uint8List dappPub,
    String? challenge,
  }) async {
    final kp = await _ed25519.newKeyPairFromSeed(ed25519PrivateKeySeed);
    final msg = buildAttestationMessage(
      pairTopicBytes: pairTopicBytes,
      dappPub: dappPub,
      origin: origin,
    );
    final sig = await _ed25519.sign(msg, keyPair: kp);
    return DomainAttestationProof(
      origin: origin,
      keyId: keyId,
      signature: encodeBase64UrlNoPad(Uint8List.fromList(sig.bytes)),
      challenge: challenge,
    );
  }

  /// Fetches `https://<origin>/.well-known/lotus-connect.json` directly (never
  /// via the relay, rejecting redirects and non-HTTPS/private origins) and
  /// verifies the Ed25519 signature.
  ///
  /// Always falls back safely to [UnverifiedRelayedOrigin] if verification fails.
  static Future<DomainAttestationResult> verify({
    required DomainAttestationProof proof,
    required Uint8List pairTopicBytes,
    required Uint8List dappPub,
    required String sessionId,
    http.Client? httpClient,
    bool allowLocalhost = false,
  }) async {
    DomainAttestationResult fail(String reason) => DomainAttestationResult(
      attestation: UnverifiedRelayedOrigin(
        claimedOrigin: proof.origin,
        sessionId: sessionId,
      ),
      verified: false,
      failureReason: reason,
    );

    final Uri parsedOrigin;
    try {
      parsedOrigin = Uri.parse(proof.origin);
    } on FormatException {
      return fail('Malformed origin URI');
    }

    if (parsedOrigin.scheme.toLowerCase() != 'https') {
      return fail('Domain attestation origin must use https://');
    }
    if (parsedOrigin.host.isEmpty ||
        parsedOrigin.path.isNotEmpty ||
        parsedOrigin.hasQuery ||
        parsedOrigin.hasFragment ||
        parsedOrigin.userInfo.isNotEmpty) {
      return fail('Origin must be a bare https://<host>[:port] origin');
    }
    if (!allowLocalhost &&
        (isLoopbackHost(parsedOrigin.host) ||
            isPrivateOrReservedIp(parsedOrigin.host))) {
      return fail('Private or loopback origin is forbidden');
    }

    final wellKnownUri = Uri(
      scheme: 'https',
      host: parsedOrigin.host,
      port: parsedOrigin.hasPort ? parsedOrigin.port : null,
      path: '/.well-known/lotus-connect.json',
    );

    final client = httpClient ?? http.Client();
    final ownsClient = httpClient == null;
    try {
      final req = http.Request('GET', wellKnownUri)
        ..followRedirects = false
        ..headers['Accept'] = 'application/json';
      final streamed = await client.send(req);
      final response = await http.Response.fromStream(streamed);

      if (response.statusCode != 200) {
        return fail('Expected HTTP 200 (got ${response.statusCode})');
      }
      final contentType = (response.headers['content-type'] ?? '')
          .toLowerCase();
      if (!contentType.contains('application/json')) {
        return fail('Unexpected Content-Type "$contentType"');
      }

      final Object? decoded;
      try {
        decoded = jsonDecode(response.body);
      } on FormatException {
        return fail('Invalid JSON in /.well-known/lotus-connect.json');
      }
      if (decoded is! Map<String, Object?>) {
        return fail('Well-known document must be a JSON object');
      }
      if (decoded['version'] != 1) {
        return fail('Unsupported well-known document version');
      }
      final keys = decoded['keys'];
      if (keys is! List) {
        return fail('Well-known document missing keys array');
      }

      Uint8List? pubKeyBytes;
      for (final entry in keys) {
        if (entry is! Map<String, Object?>) continue;
        if (entry['kid'] == proof.keyId && entry['alg'] == 'Ed25519') {
          final rawPub = entry['publicKey'];
          if (rawPub is String) {
            try {
              final decodedPub = decodeBase64UrlNoPad(rawPub);
              if (decodedPub.length == 32) {
                pubKeyBytes = decodedPub;
                break;
              }
            } on RelayUriException {
              return fail('Malformed Ed25519 publicKey in well-known document');
            }
          }
        }
      }
      if (pubKeyBytes == null) {
        return fail('Matching Ed25519 key "${proof.keyId}" not found');
      }

      final Uint8List sigBytes;
      try {
        sigBytes = decodeBase64UrlNoPad(proof.signature);
      } on RelayUriException {
        return fail('Malformed base64url signature');
      }
      if (sigBytes.length != 64) {
        return fail('Ed25519 signature must be 64 bytes');
      }

      final message = buildAttestationMessage(
        pairTopicBytes: pairTopicBytes,
        dappPub: dappPub,
        origin: proof.origin,
      );
      final ok = await _ed25519.verify(
        message,
        signature: Signature(
          sigBytes,
          publicKey: SimplePublicKey(pubKeyBytes, type: KeyPairType.ed25519),
        ),
      );
      if (!ok) {
        return fail('Ed25519 signature verification failed');
      }

      return DomainAttestationResult(
        attestation: DomainAttestedOrigin(
          origin: proof.origin,
          keyId: proof.keyId,
        ),
        verified: true,
      );
    } catch (e) {
      return fail('Domain attestation fetch/verify failed: $e');
    } finally {
      if (ownsClient) {
        client.close();
      }
    }
  }
}
