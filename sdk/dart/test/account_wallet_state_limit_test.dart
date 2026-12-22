import 'dart:convert';
import 'dart:typed_data';

import 'package:lotus_dart/account_wallet_envelope.dart';
import 'package:test/test.dart';

// The backup service behind wallet.lotus.net stores at most 256 KiB of state
// ciphertext (web/lotus-net/hosting/members/go/vase_backup_store.go,
// maxBackupStateCiphertextBytes), as does the TypeScript envelope
// (sdk/typescript/passkey-envelope, MAX_STATE_CIPHERTEXT_BYTES).
const serviceStateCiphertextLimit = 256 * 1024;

void main() {
  test('the largest state the SDK accepts fits the backup service', () {
    const accountId = '10000000-0000-4000-8000-000000000001';
    final chain = WalletChainIdentity(
      profileId: 'lotus-testnet',
      chainId: 'a' * 64,
      genesis: 'b' * 64,
      checkpoint: 'c' * 64,
    );
    final seed = Uint8List.fromList(List<int>.generate(32, (i) => i + 1));
    final scope = WalletScope(
      accountId: accountId,
      walletId: deriveAccountWalletId(
        accountId: accountId,
        chain: chain,
        seed: seed,
      ),
      profileId: chain.profileId,
      chainId: chain.chainId,
      genesis: chain.genesis,
      checkpoint: chain.checkpoint,
    );
    final credential = WalletWrapCredential(
      kind: wrapKindOpaque,
      credentialId: '10000000-0000-4000-8000-000000000002',
      keyEpoch: 1,
      secret: Uint8List.fromList(List<int>.generate(64, (i) => i)),
    );

    final envelope = createWalletEnvelope(
      scope,
      seed,
      credential,
      stateBytes: Uint8List(maxWalletStatePlaintextBytes),
    );
    final ciphertext = base64.decode(envelope.stateCiphertext!);
    expect(ciphertext.length, lessThanOrEqualTo(serviceStateCiphertextLimit));
    expect(WalletEnvelope.fromJson(envelope.toJson()).hasState, isTrue);
  });
}
