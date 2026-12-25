import 'dart:typed_data';

import 'package:fixnum/fixnum.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

List<int> _bytes(int fill) => List.filled(32, fill);

void main() {
  group('A5: ordinary wallet-owned coins carrying state (flags & 4 != 0)', () {
    test(
      'ChronikV2Client.branchUtxos parses stamped ordinary native XPI (flags=4) and token (flags=5) coins with stateRoot intact',
      () async {
        final key = V2KeyPair.fromSecret(Uint8List.fromList(_bytes(11)));
        final root = key.branchRoot;
        final stateRoot = Uint8List.fromList(_bytes(0x42));
        final tokenId = Uint8List.fromList(_bytes(0x77));
        final rulesRoot = Uint8List.fromList(_bytes(0x88));

        final client = ChronikV2Client(
          'http://h',
          client: MockClient((request) async {
            final page = BranchQueryResponse(
              snapshot: LotusSnapshot(tip: _bytes(50), height: Int64(12)),
              items: [
                BranchMatch(
                  record: LotusOutputRecord(
                    txid: _bytes(2),
                    outIdx: 0,
                    value: Int64(1000000),
                    flags: V2OutputFlags.hasState,
                    hasToken: false,
                    hasState: true,
                    stateRoot: stateRoot,
                    isBurn: false,
                    paths: [
                      LotusBranchPath(indices: [0]),
                    ],
                    branches: [root],
                    creation: LotusTxLocation(
                      height: Int64(5),
                      blockId: _bytes(10),
                      txIndex: 1,
                    ),
                    txStatus: TxStatus.TX_STATUS_CONFIRMED,
                  ),
                ),
                BranchMatch(
                  record: LotusOutputRecord(
                    txid: _bytes(3),
                    outIdx: 1,
                    value: Int64(500),
                    flags: V2OutputFlags.hasToken | V2OutputFlags.hasState,
                    hasToken: true,
                    tokenId: tokenId,
                    hasState: true,
                    stateRoot: stateRoot,
                    isBurn: false,
                    paths: [
                      LotusBranchPath(indices: [0, 1]),
                    ],
                    branches: [rulesRoot, root],
                    creation: LotusTxLocation(
                      height: Int64(6),
                      blockId: _bytes(10),
                      txIndex: 1,
                    ),
                    txStatus: TxStatus.TX_STATUS_CONFIRMED,
                  ),
                ),
              ],
            );
            return http.Response.bytes(page.writeToBuffer(), 200);
          }),
        );
        addTearDown(client.close);

        final page = await client.branchUtxos([root]);
        expect(page.confirmedUtxos, hasLength(2));

        final nativeCoin = page.confirmedUtxos.firstWhere(
          (u) => u.txid.first == 2,
        );
        expect(nativeCoin.output.flags, V2OutputFlags.hasState);
        expect(nativeCoin.output.hasState, isTrue);
        expect(nativeCoin.output.stateRoot, orderedEquals(stateRoot));
        expect(nativeCoin.output.isNativeCoin, isTrue);

        final tokenCoin = page.confirmedUtxos.firstWhere(
          (u) => u.txid.first == 3,
        );
        expect(
          tokenCoin.output.flags,
          V2OutputFlags.hasToken | V2OutputFlags.hasState,
        );
        expect(tokenCoin.output.hasState, isTrue);
        expect(tokenCoin.output.hasToken, isTrue);
        expect(tokenCoin.output.stateRoot, orderedEquals(stateRoot));
        expect(tokenCoin.output.tokenId, orderedEquals(tokenId));
      },
    );

    test(
      'V2SpendableCoin and buildV2Payment select and sign a flags=4 ordinary native coin with its stateRoot preserved in sighash',
      () {
        final sender = V2KeyPair.fromSecret(Uint8List.fromList(_bytes(11)));
        final recipient = V2KeyPair.fromSecret(Uint8List.fromList(_bytes(22)));
        final change = V2KeyPair.fromSecret(Uint8List.fromList(_bytes(33)));
        final stateRoot = Uint8List.fromList(_bytes(0x55));

        final stampedOutput = V2Output(
          flags: V2OutputFlags.hasState,
          value: BigInt.from(2000000),
          stateRoot: stateRoot,
          branches: [sender.branchRoot],
          paths: const [
            [0],
          ],
        );
        final coin = V2SpendableCoin(
          txid: _bytes(9),
          outIndex: 0,
          output: stampedOutput,
          key: sender,
          height: 10,
        );

        expect(coin.isKeyHashCoin, isTrue);
        expect(coin.isSpendableAt(200), isTrue);

        const policy = V2FeePolicy(
          feePerKb: 40000,
          dustLimit: 10000,
        );

        final built = buildV2Payment(
          network: V2Network.regtest,
          coins: [coin],
          recipients: [
            V2Recipient(
              V2Address.keyHash(V2Network.regtest, recipient.keyHash),
              BigInt.from(500000),
            ),
          ],
          changeBranchRoot: change.branchRoot,
          tipHeight: 200,
          auxRand: () => Uint8List(32),
          policy: policy,
        );

        expect(built.spent, hasLength(1));
        expect(built.spent.single.output.hasState, isTrue);
        expect(built.spent.single.output.stateRoot, orderedEquals(stateRoot));

        // Verify BIP340 signature against the flags=4 prevout carrying stateRoot.
        final msg = v2SignatureMessage(
          tx: built.tx,
          chainId: const LotusWalletProfile(V2Network.regtest).chainId,
          coins: [stampedOutput],
          inputIndex: 0,
          witnessIndex: 0,
        );
        final sig = built.tx.inputs.single.witnesses.single.arguments.first;
        expect(verifyV2Signature(sig, msg, sender.xOnlyPublicKey), isTrue);

        // Outgoing payment and change outputs must be clean (flags == 0).
        expect(built.tx.outputs.every((o) => !o.hasState), isTrue);
      },
    );
  });
}
