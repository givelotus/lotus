import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';

// A transaction alert as the backend writes it to the wallet's encrypted inbox.
// The same bytes are pinned in the backend's test
// (web/lotus-net/hosting/members/go/internal/txalerts/envelope_test.go), so the
// two cannot drift apart.
const _alert =
    '01034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa2222222222222222222222224f528eaf2b9e4ae99356c9a1bd3af2ac8d6f6c262ee43d4bb3cc027f958b5b26f812d97772b2f1d631d173eb39112775450bf6832cb191f336629f56c44e8ed7fe458c5bd7338c45a500c3dc3f35e29f8baf95e09cfe7bfd9cc44ea1ea6d95d2b2c6aad09004290848d5e04e1719247c119f29c1b4e7698f52f71015de561ca94190e4529cf13a9973eff67ea5c3a17b1e3f50e37779c2d2e7dfb652baf6043293';

void main() {
  test('the wallet decrypts a transaction alert from the backend', () {
    final secretKey = Uint8List.fromList(List.filled(32, 0x07));
    final envelope = decryptPayreqEnvelopeBytes(
      blob: Uint8List.fromList(HEX.decode(_alert)),
      recipientSecretKey: secretKey,
      recipientXOnlyPubkey: Uint8List.fromList(
        HEX.decode(
          '989c0b76cb563971fdc9bef31ec06c3560f3249d6ee9e5d83c57625596e05f6f',
        ),
      ),
    );

    expect(envelope.kindCode, 4);
    expect(envelope.body['memo'], 'Open Vase to refresh your wallet.');
    expect(
      envelope.body['txid'],
      '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
    );
    expect(envelope.isPaymentRequest, isFalse);
    expect(envelope.expiresAt.difference(envelope.createdAt).inDays, 7);
  });
}
