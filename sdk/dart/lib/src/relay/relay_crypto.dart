import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart';
import 'package:hex/hex.dart';

import 'relay_uri.dart';

/// Maximum plaintext byte length allowed in a single padded frame (`65,531` bytes).
const int relayMaxPlaintextBytes = 65531;

/// Fixed bucket size for plaintext padding (`256` bytes).
const int relayPaddingBucketBytes = 256;

/// Wire envelope version byte (`0x01`).
const int relayWireVersion = 0x01;

/// Maximum 24-bit unsigned epoch value (`0xFFFFFF`).
const int relayMaxEpoch = 0xFFFFFF;

/// Default symmetric ratchet message threshold (`100` messages per epoch).
const int relayRatchetMaxMessages = 100;

/// Default symmetric ratchet time threshold (`300,000 ms` = 5 minutes).
const Duration relayRatchetMaxAge = Duration(minutes: 5);

/// Out-of-order grace window for retiring previous epoch keys (`30 seconds`).
const Duration relayRatchetGraceWindow = Duration(seconds: 30);

/// Maximum forward epoch jump accepted in a single step to prevent CPU DoS.
const int relayMaxEpochJump = 64;

/// Direction byte separating dapp→wallet and wallet→dapp streams.
enum RelayDirection {
  /// Dapp → Wallet (`0x01`).
  d2w(0x01),

  /// Wallet → Dapp (`0x02`).
  w2d(0x02);

  final int byte;
  const RelayDirection(this.byte);

  /// The opposite direction.
  RelayDirection get opposite =>
      this == RelayDirection.d2w ? RelayDirection.w2d : RelayDirection.d2w;

  static RelayDirection fromByte(int value) {
    if (value == 0x01) return RelayDirection.d2w;
    if (value == 0x02) return RelayDirection.w2d;
    throw RelayCryptoException(
      RelayCryptoErrorCode.invalidEnvelope,
      'Invalid direction byte: 0x${value.toRadixString(16)}',
    );
  }
}

/// Error codes for `lotus-relay/v1` cryptographic and replay checks.
enum RelayCryptoErrorCode {
  zeroSharedSecret,
  invalidKeyLength,
  invalidEnvelope,
  invalidPadding,
  directionReflection,
  replayOutOfWindow,
  duplicateSeqAttack,
  epochOverflow,
  decryptionFailed,
  sessionKilled,
}

/// Exception thrown by [RelayCrypto] and [RelayChannelCrypto].
class RelayCryptoException implements Exception {
  final RelayCryptoErrorCode code;
  final String message;

  const RelayCryptoException(this.code, this.message);

  @override
  String toString() => 'RelayCryptoException(${code.name}): $message';
}

/// Ephemeral X25519 keypair with explicit [zeroize].
class RelayKeyPair {
  final Uint8List privateKey;
  final Uint8List publicKey;

  const RelayKeyPair({required this.privateKey, required this.publicKey});

  String get publicKeyHex => HEX.encode(publicKey);

  void zeroize() {
    RelayCrypto.zeroize(privateKey);
  }
}

/// Pairing-phase topic and keys derived from `symKey`.
class PairingKeys {
  final Uint8List pairTopicBytes;
  final String pairTopic;
  final Uint8List kPairD2W;
  final Uint8List kPairW2D;
  final Uint8List kPairRelayAuth;

  const PairingKeys({
    required this.pairTopicBytes,
    required this.pairTopic,
    required this.kPairD2W,
    required this.kPairW2D,
    required this.kPairRelayAuth,
  });

  Uint8List keyForDirection(RelayDirection direction) =>
      direction == RelayDirection.d2w ? kPairD2W : kPairW2D;

  void zeroize() {
    RelayCrypto.zeroize(kPairD2W);
    RelayCrypto.zeroize(kPairW2D);
    RelayCrypto.zeroize(kPairRelayAuth);
  }
}

/// PSK-bound session key schedule derived after X25519 handshake.
class SessionKeys {
  final Uint8List transcriptInput;
  final Uint8List transcriptHash;
  final Uint8List prk;
  final Uint8List sessionTopicBytes;
  final String sessionTopic;
  final Uint8List kD2W;
  final Uint8List kW2D;
  final Uint8List kSas;
  final String sasCode;
  final Uint8List kRelayAuth;

  const SessionKeys({
    required this.transcriptInput,
    required this.transcriptHash,
    required this.prk,
    required this.sessionTopicBytes,
    required this.sessionTopic,
    required this.kD2W,
    required this.kW2D,
    required this.kSas,
    required this.sasCode,
    required this.kRelayAuth,
  });

  /// Human-readable 6-digit SAS formatted as `XXX XXX`.
  String get sasDisplay => '${sasCode.substring(0, 3)} ${sasCode.substring(3)}';

  void zeroize() {
    RelayCrypto.zeroize(prk);
    RelayCrypto.zeroize(kD2W);
    RelayCrypto.zeroize(kW2D);
    RelayCrypto.zeroize(kSas);
    RelayCrypto.zeroize(kRelayAuth);
  }
}

/// Decrypted wire envelope metadata and plaintext.
class DecryptedEnvelope {
  final RelayDirection direction;
  final int epoch;
  final int seq;
  final Uint8List plaintext;

  const DecryptedEnvelope({
    required this.direction,
    required this.epoch,
    required this.seq,
    required this.plaintext,
  });
}

/// Outcome of processing an inbound envelope through [RelayChannelCrypto].
class ChannelReceiveResult {
  /// `true` when this envelope was a benign duplicate redelivery of an already
  /// accepted `(epoch, seq)` with an identical wire-envelope digest.
  final bool isDuplicateRedelivery;
  final DecryptedEnvelope? envelope;

  const ChannelReceiveResult._({
    required this.isDuplicateRedelivery,
    this.envelope,
  });

  factory ChannelReceiveResult.accepted(DecryptedEnvelope envelope) =>
      ChannelReceiveResult._(isDuplicateRedelivery: false, envelope: envelope);

  factory ChannelReceiveResult.duplicateRedelivery() =>
      const ChannelReceiveResult._(isDuplicateRedelivery: true);
}

/// Pure-Dart cryptographic primitives for `lotus-relay/v1`.
class RelayCrypto {
  RelayCrypto._();

  static final X25519 _x25519 = X25519();
  static final Sha256 _sha256 = Sha256();
  static final Hmac _hmacSha256 = Hmac.sha256();
  static final AesGcm _aesGcm = AesGcm.with256bits();
  static final Uint8List _zeroSalt32 = Uint8List(32);

  /// Overwrites [bytes] with zeros.
  static void zeroize(Uint8List bytes) {
    bytes.fillRange(0, bytes.length, 0);
  }

  /// Constant-time byte slice equality check.
  static bool constantTimeEquals(Uint8List a, Uint8List b) {
    if (a.length != b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) {
      diff |= a[i] ^ b[i];
    }
    return diff == 0;
  }

  /// Constant-time all-zero check (used for mandatory X25519 zero-secret abort).
  static bool isAllZeroConstantTime(Uint8List bytes) {
    var acc = 0;
    for (var i = 0; i < bytes.length; i++) {
      acc |= bytes[i];
    }
    return acc == 0;
  }

  /// Generates a 32-byte cryptographically random `symKey`.
  static Uint8List generateSymKey([Random? random]) {
    final rng = random ?? Random.secure();
    final out = Uint8List(32);
    for (var i = 0; i < 32; i++) {
      out[i] = rng.nextInt(256);
    }
    return out;
  }

  /// Generates a fresh ephemeral X25519 keypair.
  static Future<RelayKeyPair> generateX25519KeyPair() async {
    final kp = await _x25519.newKeyPair();
    final priv = Uint8List.fromList(await kp.extractPrivateKeyBytes());
    final pub = Uint8List.fromList((await kp.extractPublicKey()).bytes);
    return RelayKeyPair(privateKey: priv, publicKey: pub);
  }

  /// Derives the 32-byte X25519 public key corresponding to [privateKey].
  static Future<Uint8List> x25519PublicKeyFromPrivate(
    Uint8List privateKey,
  ) async {
    _requireLength(privateKey, 32, 'privateKey');
    final kp = await _x25519.newKeyPairFromSeed(privateKey);
    final pub = await kp.extractPublicKey();
    return Uint8List.fromList(pub.bytes);
  }

  /// Computes `X25519(privateKey, peerPublicKey)` and aborts if the result is
  /// all-zero (`0x00 * 32`).
  static Future<Uint8List> x25519SharedSecret({
    required Uint8List privateKey,
    required Uint8List peerPublicKey,
  }) async {
    _requireLength(privateKey, 32, 'privateKey');
    _requireLength(peerPublicKey, 32, 'peerPublicKey');
    final kp = await _x25519.newKeyPairFromSeed(privateKey);
    final remote = SimplePublicKey(peerPublicKey, type: KeyPairType.x25519);
    final secretKey = await _x25519.sharedSecretKey(
      keyPair: kp,
      remotePublicKey: remote,
    );
    final ss = Uint8List.fromList(await secretKey.extractBytes());
    if (isAllZeroConstantTime(ss)) {
      zeroize(ss);
      throw const RelayCryptoException(
        RelayCryptoErrorCode.zeroSharedSecret,
        'X25519 shared secret is all-zero; aborting handshake',
      );
    }
    return ss;
  }

  /// Computes SHA-256 digest of [data].
  static Future<Uint8List> sha256(List<int> data) async {
    final hash = await _sha256.hash(data);
    return Uint8List.fromList(hash.bytes);
  }

  /// Computes HMAC-SHA256(key, msg).
  static Future<Uint8List> hmacSha256({
    required Uint8List key,
    required List<int> message,
  }) async {
    final mac = await _hmacSha256.calculateMac(
      message,
      secretKey: SecretKey(key),
    );
    return Uint8List.fromList(mac.bytes);
  }

  /// Computes RFC 5869 `HKDF-SHA256(ikm, salt, info, length)`.
  static Future<Uint8List> hkdfSha256({
    required Uint8List ikm,
    required Uint8List salt,
    required List<int> info,
    required int length,
  }) async {
    final hkdf = Hkdf(hmac: _hmacSha256, outputLength: length);
    final derived = await hkdf.deriveKey(
      secretKey: SecretKey(ikm),
      nonce: salt,
      info: info,
    );
    return Uint8List.fromList(await derived.extractBytes());
  }

  /// Encodes `uint16_be(len(utf8(s))) || utf8(s)`.
  static Uint8List lenPrefixed(String s) {
    final utf8Bytes = utf8.encode(s);
    if (utf8Bytes.length > 0xFFFF) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.invalidEnvelope,
        'Length-prefixed string exceeds 65535 bytes',
      );
    }
    final out = Uint8List(2 + utf8Bytes.length);
    out[0] = (utf8Bytes.length >> 8) & 0xFF;
    out[1] = utf8Bytes.length & 0xFF;
    out.setRange(2, out.length, utf8Bytes);
    return out;
  }

  /// Derives `pairTopic` and pairing-phase keys from 32-byte [symKey].
  static Future<PairingKeys> derivePairingKeys(Uint8List symKey) async {
    _requireLength(symKey, 32, 'symKey');
    final topicInput = _concat([
      utf8.encode('lotus-relay/v1/pair-topic'),
      symKey,
    ]);
    final pairTopicBytes = await sha256(topicInput);
    final kPairD2W = await hkdfSha256(
      ikm: symKey,
      salt: _zeroSalt32,
      info: utf8.encode('lotus-relay/v1/pair-d2w'),
      length: 32,
    );
    final kPairW2D = await hkdfSha256(
      ikm: symKey,
      salt: _zeroSalt32,
      info: utf8.encode('lotus-relay/v1/pair-w2d'),
      length: 32,
    );
    final kPairRelayAuth = await hkdfSha256(
      ikm: symKey,
      salt: _zeroSalt32,
      info: utf8.encode('lotus-relay/v1/pair-relay-auth'),
      length: 32,
    );
    return PairingKeys(
      pairTopicBytes: pairTopicBytes,
      pairTopic: HEX.encode(pairTopicBytes),
      kPairD2W: kPairD2W,
      kPairW2D: kPairW2D,
      kPairRelayAuth: kPairRelayAuth,
    );
  }

  /// Builds the exact domain-separated, length-delimited transcript input bytes.
  static Uint8List buildTranscriptInput({
    required Uint8List pairTopicBytes,
    required Uint8List dappPub,
    required Uint8List walletPub,
    required String relayOrigin,
    required String claimedOrigin,
  }) {
    _requireLength(pairTopicBytes, 32, 'pairTopicBytes');
    _requireLength(dappPub, 32, 'dappPub');
    _requireLength(walletPub, 32, 'walletPub');
    return _concat([
      utf8.encode('lotus-relay/v1/transcript'),
      pairTopicBytes,
      dappPub,
      walletPub,
      lenPrefixed(relayOrigin),
      lenPrefixed(claimedOrigin),
    ]);
  }

  /// Derives the PSK-bound session key schedule and 6-digit SAS.
  static Future<SessionKeys> deriveSessionKeys({
    required Uint8List symKey,
    required Uint8List sharedSecret,
    required Uint8List pairTopicBytes,
    required Uint8List dappPub,
    required Uint8List walletPub,
    required String relayOrigin,
    required String claimedOrigin,
  }) async {
    _requireLength(symKey, 32, 'symKey');
    _requireLength(sharedSecret, 32, 'sharedSecret');
    if (isAllZeroConstantTime(sharedSecret)) {
      throw const RelayCryptoException(
        RelayCryptoErrorCode.zeroSharedSecret,
        'Shared secret is all-zero; aborting key derivation',
      );
    }

    final transcriptInput = buildTranscriptInput(
      pairTopicBytes: pairTopicBytes,
      dappPub: dappPub,
      walletPub: walletPub,
      relayOrigin: relayOrigin,
      claimedOrigin: claimedOrigin,
    );
    final transcriptHash = await sha256(transcriptInput);
    final prk = await hmacSha256(key: symKey, message: sharedSecret);

    final sessionTopicBytes = await hkdfSha256(
      ikm: sharedSecret,
      salt: symKey,
      info: _concat([
        utf8.encode('lotus-relay/v1/session-topic'),
        transcriptHash,
      ]),
      length: 32,
    );
    final kD2W = await hkdfSha256(
      ikm: sharedSecret,
      salt: symKey,
      info: _concat([utf8.encode('lotus-relay/v1/k-d2w'), transcriptHash]),
      length: 32,
    );
    final kW2D = await hkdfSha256(
      ikm: sharedSecret,
      salt: symKey,
      info: _concat([utf8.encode('lotus-relay/v1/k-w2d'), transcriptHash]),
      length: 32,
    );
    final kSas = await hkdfSha256(
      ikm: sharedSecret,
      salt: symKey,
      info: _concat([utf8.encode('lotus-relay/v1/k-sas'), transcriptHash]),
      length: 8,
    );
    final kRelayAuth = await hkdfSha256(
      ikm: sharedSecret,
      salt: symKey,
      info: _concat([utf8.encode('lotus-relay/v1/relay-auth'), transcriptHash]),
      length: 32,
    );

    return SessionKeys(
      transcriptInput: transcriptInput,
      transcriptHash: transcriptHash,
      prk: prk,
      sessionTopicBytes: sessionTopicBytes,
      sessionTopic: HEX.encode(sessionTopicBytes),
      kD2W: kD2W,
      kW2D: kW2D,
      kSas: kSas,
      sasCode: computeSasCode(kSas),
      kRelayAuth: kRelayAuth,
    );
  }

  /// Computes the 6-digit zero-padded Short Authentication String from 8-byte [kSas].
  ///
  /// Uses the 53-bit-safe formula so VM and Web/JS produce identical results:
  /// `(((uint32_be(k_sas[0..4]) % 1_000_000) * 967296) + uint32_be(k_sas[4..8])) % 1_000_000`.
  static String computeSasCode(Uint8List kSas) {
    _requireLength(kSas, 8, 'kSas');
    final bd = ByteData.sublistView(kSas);
    final hi = bd.getUint32(0, Endian.big);
    final lo = bd.getUint32(4, Endian.big);
    final sasInt = (((hi % 1000000) * 967296) + lo) % 1000000;
    return sasInt.toString().padLeft(6, '0');
  }

  /// Derives the next-epoch symmetric ratchet key for [direction].
  static Future<Uint8List> ratchetKey({
    required Uint8List currentKey,
    required Uint8List sessionTopicBytes,
    required RelayDirection direction,
    required int nextEpoch,
  }) async {
    _requireLength(currentKey, 32, 'currentKey');
    _requireLength(sessionTopicBytes, 32, 'sessionTopicBytes');
    if (nextEpoch < 0 || nextEpoch > relayMaxEpoch) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.epochOverflow,
        'Ratchet epoch $nextEpoch exceeds 24-bit maximum $relayMaxEpoch',
      );
    }
    final info = _concat([
      utf8.encode('lotus-relay/v1/ratchet'),
      [
        direction.byte,
        (nextEpoch >> 16) & 0xFF,
        (nextEpoch >> 8) & 0xFF,
        nextEpoch & 0xFF,
      ],
    ]);
    return hkdfSha256(
      ikm: currentKey,
      salt: sessionTopicBytes,
      info: info,
      length: 32,
    );
  }

  /// Computes the base64url HMAC-SHA256 `ack` authentication tag.
  static Future<String> computeAckAuth({
    required Uint8List relayAuthKey,
    required Uint8List topicBytes,
    required int relaySeq,
  }) async {
    _requireLength(relayAuthKey, 32, 'relayAuthKey');
    _requireLength(topicBytes, 32, 'topicBytes');
    if (relaySeq < 0) {
      throw const RelayCryptoException(
        RelayCryptoErrorCode.invalidEnvelope,
        'relaySeq must be non-negative',
      );
    }
    final seqBytes = _encodeUint64Be(relaySeq);
    final msg = _concat([
      utf8.encode('lotus-relay/v1/ack'),
      topicBytes,
      seqBytes,
    ]);
    final mac = await hmacSha256(key: relayAuthKey, message: msg);
    return encodeBase64UrlNoPad(mac);
  }

  /// Applies 256-byte fixed bucket plaintext padding:
  /// `uint32_be(N) || P || (0x00 * (paddedLen - 4 - N))`.
  static Uint8List padPlaintext(Uint8List plaintext) {
    final n = plaintext.length;
    if (n > relayMaxPlaintextBytes) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.invalidPadding,
        'Plaintext length $n exceeds maximum $relayMaxPlaintextBytes',
      );
    }
    final total = 4 + n;
    final buckets =
        (total + relayPaddingBucketBytes - 1) ~/ relayPaddingBucketBytes;
    final paddedLen = buckets * relayPaddingBucketBytes;
    final out = Uint8List(paddedLen);
    final bd = ByteData.sublistView(out);
    bd.setUint32(0, n, Endian.big);
    out.setRange(4, 4 + n, plaintext);
    // Remaining bytes are already 0x00.
    return out;
  }

  /// Validates and strips 256-byte fixed bucket plaintext padding.
  static Uint8List unpadPlaintext(Uint8List padded) {
    if (padded.length < relayPaddingBucketBytes ||
        padded.length % relayPaddingBucketBytes != 0) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.invalidPadding,
        'Padded plaintext length ${padded.length} is not a positive multiple of 256',
      );
    }
    final bd = ByteData.sublistView(padded);
    final n = bd.getUint32(0, Endian.big);
    if (n > relayMaxPlaintextBytes || 4 + n > padded.length) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.invalidPadding,
        'Declared plaintext length $n exceeds padded buffer (${padded.length})',
      );
    }
    for (var i = 4 + n; i < padded.length; i++) {
      if (padded[i] != 0) {
        throw RelayCryptoException(
          RelayCryptoErrorCode.invalidPadding,
          'Non-zero trailing padding byte at offset $i',
        );
      }
    }
    return Uint8List.fromList(padded.sublist(4, 4 + n));
  }

  /// Builds the 12-byte AES-256-GCM nonce:
  /// `direction (1B) || uint24_be(epoch) || uint64_be(seq)`.
  static Uint8List buildNonce({
    required RelayDirection direction,
    required int epoch,
    required int seq,
  }) {
    if (epoch < 0 || epoch > relayMaxEpoch) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.epochOverflow,
        'Epoch $epoch out of 24-bit range',
      );
    }
    if (seq < 0) {
      throw const RelayCryptoException(
        RelayCryptoErrorCode.invalidEnvelope,
        'Sequence number must be non-negative',
      );
    }
    final nonce = Uint8List(12);
    nonce[0] = direction.byte;
    nonce[1] = (epoch >> 16) & 0xFF;
    nonce[2] = (epoch >> 8) & 0xFF;
    nonce[3] = epoch & 0xFF;
    nonce.setRange(4, 12, _encodeUint64Be(seq));
    return nonce;
  }

  /// Builds the 44-byte AAD: `topicBytes (32B) || nonce (12B)`.
  static Uint8List buildAad({
    required Uint8List topicBytes,
    required Uint8List nonce,
  }) {
    _requireLength(topicBytes, 32, 'topicBytes');
    _requireLength(nonce, 12, 'nonce');
    return _concat([topicBytes, nonce]);
  }

  /// Encrypts [plaintext] into the canonical wire envelope:
  /// `0x01 (1B) || nonce (12B) || ctAndTag (paddedLen + 16B)`.
  static Future<Uint8List> encryptEnvelope({
    required Uint8List key,
    required Uint8List topicBytes,
    required RelayDirection direction,
    required int epoch,
    required int seq,
    required Uint8List plaintext,
  }) async {
    _requireLength(key, 32, 'key');
    _requireLength(topicBytes, 32, 'topicBytes');
    final padded = padPlaintext(plaintext);
    final nonce = buildNonce(direction: direction, epoch: epoch, seq: seq);
    final aad = buildAad(topicBytes: topicBytes, nonce: nonce);
    final secretBox = await _aesGcm.encrypt(
      padded,
      secretKey: SecretKey(key),
      nonce: nonce,
      aad: aad,
    );
    return _concat([
      [relayWireVersion],
      nonce,
      secretBox.cipherText,
      secretBox.mac.bytes,
    ]);
  }

  /// Parses the unauthenticated 13-byte wire envelope header.
  static ({RelayDirection direction, int epoch, int seq, Uint8List nonce})
  parseEnvelopeHeader(Uint8List wireEnvelope) {
    // Minimum size: 1B version + 12B nonce + 256B padded + 16B GCM tag = 285 bytes
    if (wireEnvelope.length < 1 + 12 + relayPaddingBucketBytes + 16) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.invalidEnvelope,
        'Wire envelope too short (${wireEnvelope.length} bytes)',
      );
    }
    if (wireEnvelope[0] != relayWireVersion) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.invalidEnvelope,
        'Unsupported wire envelope version 0x${wireEnvelope[0].toRadixString(16)}',
      );
    }
    final nonce = Uint8List.sublistView(wireEnvelope, 1, 13);
    final direction = RelayDirection.fromByte(nonce[0]);
    final epoch = (nonce[1] << 16) | (nonce[2] << 8) | nonce[3];
    final seq = _decodeUint64Be(nonce, 4);
    return (direction: direction, epoch: epoch, seq: seq, nonce: nonce);
  }

  /// Decrypts and validates a wire envelope under [key] and [topicBytes].
  ///
  /// Enforces direction separation (`expectedDirection`), AES-256-GCM tag
  /// authentication with `AAD = topicBytes || nonce`, and 256-byte bucket
  /// padding validation.
  static Future<DecryptedEnvelope> decryptEnvelope({
    required Uint8List key,
    required Uint8List topicBytes,
    required RelayDirection expectedDirection,
    required Uint8List wireEnvelope,
  }) async {
    _requireLength(key, 32, 'key');
    _requireLength(topicBytes, 32, 'topicBytes');
    final header = parseEnvelopeHeader(wireEnvelope);
    if (header.direction != expectedDirection) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.directionReflection,
        'Direction mismatch: expected ${expectedDirection.name}, got ${header.direction.name}',
      );
    }

    final aad = buildAad(topicBytes: topicBytes, nonce: header.nonce);
    final ctStart = 13;
    final tagStart = wireEnvelope.length - 16;
    final cipherText = Uint8List.sublistView(wireEnvelope, ctStart, tagStart);
    final macBytes = Uint8List.sublistView(wireEnvelope, tagStart);
    final box = SecretBox(cipherText, nonce: header.nonce, mac: Mac(macBytes));

    final List<int> decrypted;
    try {
      decrypted = await _aesGcm.decrypt(
        box,
        secretKey: SecretKey(key),
        aad: aad,
      );
    } on SecretBoxAuthenticationError {
      throw const RelayCryptoException(
        RelayCryptoErrorCode.decryptionFailed,
        'AES-256-GCM authentication failed',
      );
    }

    final plaintext = unpadPlaintext(Uint8List.fromList(decrypted));
    return DecryptedEnvelope(
      direction: header.direction,
      epoch: header.epoch,
      seq: header.seq,
      plaintext: plaintext,
    );
  }

  static void _requireLength(Uint8List bytes, int expected, String name) {
    if (bytes.length != expected) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.invalidKeyLength,
        '$name must be $expected bytes (got ${bytes.length})',
      );
    }
  }

  static Uint8List _concat(List<List<int>> parts) {
    var total = 0;
    for (final p in parts) {
      total += p.length;
    }
    final out = Uint8List(total);
    var offset = 0;
    for (final p in parts) {
      out.setRange(offset, offset + p.length, p);
      offset += p.length;
    }
    return out;
  }

  static Uint8List _encodeUint64Be(int value) {
    final out = Uint8List(8);
    var v = BigInt.from(value);
    for (var i = 7; i >= 0; i--) {
      out[i] = (v & BigInt.from(0xFF)).toInt();
      v >>= 8;
    }
    return out;
  }

  static int _decodeUint64Be(Uint8List bytes, int offset) {
    var v = BigInt.zero;
    for (var i = 0; i < 8; i++) {
      v = (v << 8) | BigInt.from(bytes[offset + i]);
    }
    return v.toInt();
  }
}

class _EpochReceiveState {
  final int epoch;
  final Uint8List key;
  DateTime? retiredAt;
  int highestSeq = -1;
  BigInt windowMask = BigInt.zero;
  final Map<int, Uint8List> acceptedDigests = <int, Uint8List>{};

  _EpochReceiveState({required this.epoch, required this.key});

  bool isAccepted(int seq) {
    if (highestSeq < 0 || seq > highestSeq) return false;
    final diff = highestSeq - seq;
    if (diff >= 64) return false;
    return ((windowMask >> diff) & BigInt.one) == BigInt.one;
  }

  bool isBelowWindow(int seq) {
    if (highestSeq < 0) return false;
    return seq <= highestSeq - 64;
  }

  void recordAccepted(int seq, Uint8List envelopeDigest) {
    if (highestSeq < 0) {
      highestSeq = seq;
      windowMask = BigInt.one;
    } else if (seq > highestSeq) {
      final shift = seq - highestSeq;
      if (shift >= 64) {
        windowMask = BigInt.one;
      } else {
        windowMask = ((windowMask << shift) | BigInt.one) & _mask64;
      }
      highestSeq = seq;
    } else {
      final diff = highestSeq - seq;
      windowMask |= BigInt.one << diff;
    }
    acceptedDigests[seq] = envelopeDigest;
    final minKeep = highestSeq - 63;
    acceptedDigests.removeWhere((k, _) => k < minKeep);
  }

  void zeroize() {
    RelayCrypto.zeroize(key);
    acceptedDigests.clear();
  }

  static final BigInt _mask64 = (BigInt.one << 64) - BigInt.one;
}

/// Stateful bidirectional session channel implementing:
/// - Directional key & nonce separation (zero reflection)
/// - 64-bit sliding replay window per `(direction, epoch)`
/// - Duplicate-`seq` kill switch (distinguishing benign redelivery from key-cloning)
/// - Automatic symmetric key ratchet (100 messages or 5 minutes) with 30s grace window
class RelayChannelCrypto {
  final Uint8List sessionTopicBytes;
  final RelayDirection outboundDirection;
  final RelayDirection inboundDirection;
  final int ratchetMaxMessages;
  final Duration ratchetMaxAge;
  final Duration ratchetGraceWindow;
  final DateTime Function() _clock;

  Uint8List _outboundKey;
  int _outboundEpoch = 0;
  int _outboundSeq = 0;
  int _outboundMessagesInEpoch = 0;
  DateTime _outboundEpochStartedAt;

  int _inboundLatestEpoch = 0;
  final Map<int, _EpochReceiveState> _inboundEpochs =
      <int, _EpochReceiveState>{};

  bool _killed = false;
  bool _disposed = false;

  RelayChannelCrypto({
    required Uint8List sessionTopicBytes,
    required this.outboundDirection,
    required Uint8List outboundKey,
    required Uint8List inboundKey,
    this.ratchetMaxMessages = relayRatchetMaxMessages,
    this.ratchetMaxAge = relayRatchetMaxAge,
    this.ratchetGraceWindow = relayRatchetGraceWindow,
    DateTime Function()? clock,
  }) : sessionTopicBytes = Uint8List.fromList(sessionTopicBytes),
       inboundDirection = outboundDirection.opposite,
       _outboundKey = Uint8List.fromList(outboundKey),
       _clock = clock ?? DateTime.now,
       _outboundEpochStartedAt = (clock ?? DateTime.now)() {
    _inboundEpochs[0] = _EpochReceiveState(
      epoch: 0,
      key: Uint8List.fromList(inboundKey),
    );
  }

  /// Whether the session was terminated by the duplicate-`seq` kill switch.
  bool get isKilled => _killed;

  /// Whether keys have been zeroized.
  bool get isDisposed => _disposed;

  /// Current outbound ratchet epoch.
  int get outboundEpoch => _outboundEpoch;

  /// Next outbound sequence number to be assigned.
  int get nextOutboundSeq => _outboundSeq;

  /// Highest inbound ratchet epoch seen.
  int get inboundEpoch => _inboundLatestEpoch;

  /// Encrypts [plaintext] for outbound transmission, ratcheting automatically
  /// if message count or epoch age thresholds have been reached.
  Future<Uint8List> encrypt(Uint8List plaintext) async {
    _ensureAlive();
    final now = _clock();
    final ageExceeded =
        now.difference(_outboundEpochStartedAt) >= ratchetMaxAge;
    final countExceeded = _outboundMessagesInEpoch >= ratchetMaxMessages;
    if (ageExceeded || countExceeded) {
      await _ratchetOutbound(now);
    }

    final seq = _outboundSeq;
    final envelope = await RelayCrypto.encryptEnvelope(
      key: _outboundKey,
      topicBytes: sessionTopicBytes,
      direction: outboundDirection,
      epoch: _outboundEpoch,
      seq: seq,
      plaintext: plaintext,
    );
    _outboundSeq++;
    _outboundMessagesInEpoch++;
    return envelope;
  }

  /// Explicitly forces an outbound ratchet to `outboundEpoch + 1`.
  Future<void> ratchetOutboundNow() async {
    _ensureAlive();
    await _ratchetOutbound(_clock());
  }

  Future<void> _ratchetOutbound(DateTime now) async {
    final nextEpoch = _outboundEpoch + 1;
    if (nextEpoch > relayMaxEpoch) {
      kill();
      throw const RelayCryptoException(
        RelayCryptoErrorCode.epochOverflow,
        'Outbound epoch overflow; session terminated',
      );
    }
    final nextKey = await RelayCrypto.ratchetKey(
      currentKey: _outboundKey,
      sessionTopicBytes: sessionTopicBytes,
      direction: outboundDirection,
      nextEpoch: nextEpoch,
    );
    RelayCrypto.zeroize(_outboundKey);
    _outboundKey = nextKey;
    _outboundEpoch = nextEpoch;
    _outboundSeq = 0;
    _outboundMessagesInEpoch = 0;
    _outboundEpochStartedAt = now;
  }

  /// Decrypts an inbound wire envelope with reflection protection, 64-bit
  /// sliding replay window, symmetric ratchet advancement, and duplicate-`seq`
  /// kill switch.
  Future<ChannelReceiveResult> decrypt(Uint8List wireEnvelope) async {
    _ensureAlive();
    final header = RelayCrypto.parseEnvelopeHeader(wireEnvelope);

    if (header.direction != inboundDirection) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.directionReflection,
        'Rejected reflected frame with direction ${header.direction.name}',
      );
    }

    final now = _clock();
    _pruneExpiredEpochs(now);

    final envelopeDigest = await RelayCrypto.sha256(wireEnvelope);
    final existingEpoch = _inboundEpochs[header.epoch];

    if (existingEpoch != null) {
      if (existingEpoch.isAccepted(header.seq)) {
        final storedDigest = existingEpoch.acceptedDigests[header.seq];
        if (storedDigest != null &&
            RelayCrypto.constantTimeEquals(storedDigest, envelopeDigest)) {
          return ChannelReceiveResult.duplicateRedelivery();
        }
        // Key-cloning / nonce-reuse detected: kill session immediately.
        kill();
        throw RelayCryptoException(
          RelayCryptoErrorCode.duplicateSeqAttack,
          'Duplicate (epoch=${header.epoch}, seq=${header.seq}) with differing ciphertext; session killed',
        );
      }
      if (existingEpoch.isBelowWindow(header.seq)) {
        throw RelayCryptoException(
          RelayCryptoErrorCode.replayOutOfWindow,
          'Sequence ${header.seq} is outside the 64-bit replay window (highest=${existingEpoch.highestSeq})',
        );
      }
    } else if (header.epoch < _inboundLatestEpoch) {
      throw RelayCryptoException(
        RelayCryptoErrorCode.replayOutOfWindow,
        'Epoch ${header.epoch} has already been retired',
      );
    } else {
      final jump = header.epoch - _inboundLatestEpoch;
      if (jump > relayMaxEpochJump) {
        throw RelayCryptoException(
          RelayCryptoErrorCode.epochOverflow,
          'Epoch jump $jump exceeds maximum allowed $relayMaxEpochJump',
        );
      }
    }

    // Derive candidate epoch keys without mutating state until AEAD succeeds.
    final derivedStates = <_EpochReceiveState>[];
    _EpochReceiveState targetState;
    if (existingEpoch != null) {
      targetState = existingEpoch;
    } else {
      var prev = _inboundEpochs[_inboundLatestEpoch]!;
      var curKey = prev.key;
      for (var ep = _inboundLatestEpoch + 1; ep <= header.epoch; ep++) {
        final nextKey = await RelayCrypto.ratchetKey(
          currentKey: curKey,
          sessionTopicBytes: sessionTopicBytes,
          direction: inboundDirection,
          nextEpoch: ep,
        );
        final st = _EpochReceiveState(epoch: ep, key: nextKey);
        derivedStates.add(st);
        curKey = nextKey;
      }
      targetState = derivedStates.last;
    }

    final DecryptedEnvelope decrypted;
    try {
      decrypted = await RelayCrypto.decryptEnvelope(
        key: targetState.key,
        topicBytes: sessionTopicBytes,
        expectedDirection: inboundDirection,
        wireEnvelope: wireEnvelope,
      );
    } catch (e) {
      for (final st in derivedStates) {
        st.zeroize();
      }
      rethrow;
    }

    // Commit derived epochs and update replay window ONLY after AEAD + padding pass.
    if (derivedStates.isNotEmpty) {
      for (final old in _inboundEpochs.values) {
        old.retiredAt ??= now;
      }
      for (final st in derivedStates) {
        if (st.epoch < header.epoch) {
          st.retiredAt = now;
        }
        _inboundEpochs[st.epoch] = st;
      }
      _inboundLatestEpoch = header.epoch;
    }

    targetState.recordAccepted(decrypted.seq, envelopeDigest);
    return ChannelReceiveResult.accepted(decrypted);
  }

  void _pruneExpiredEpochs(DateTime now) {
    final toRemove = <int>[];
    for (final entry in _inboundEpochs.entries) {
      final retiredAt = entry.value.retiredAt;
      if (entry.key < _inboundLatestEpoch &&
          retiredAt != null &&
          now.difference(retiredAt) >= ratchetGraceWindow) {
        entry.value.zeroize();
        toRemove.add(entry.key);
      }
    }
    for (final k in toRemove) {
      _inboundEpochs.remove(k);
    }
  }

  void _ensureAlive() {
    if (_killed) {
      throw const RelayCryptoException(
        RelayCryptoErrorCode.sessionKilled,
        'Session was terminated due to security violation',
      );
    }
    if (_disposed) {
      throw const RelayCryptoException(
        RelayCryptoErrorCode.sessionKilled,
        'Session keys have been zeroized',
      );
    }
  }

  /// Immediately terminates the session and zeroizes all key material.
  void kill() {
    _killed = true;
    dispose();
  }

  /// Zeroizes all outbound and inbound keys.
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    RelayCrypto.zeroize(_outboundKey);
    for (final st in _inboundEpochs.values) {
      st.zeroize();
    }
    _inboundEpochs.clear();
  }
}
