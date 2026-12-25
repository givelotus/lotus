import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/wallet/wallet.dart';

import 'support/fake_chronik.dart';
import 'support/v2_fixture.dart';

void main() {
  group('A5 mobile wallet: ordinary coins carrying state (flags & 4 != 0)', () {
    test(
      'Wallet shows a stamped ordinary native XPI coin in balance and spends it cleanly',
      () async {
        final keys = fixtureKeys();
        final chronik = FakeChronik();
        final socket = FakeSocket();
        final wallet = Wallet(
          keys,
          chronik: chronik.client,
          paymentCodeHttpClient: chronik.paymentCodeHttpClient,
          socketFactory: (_) async => socket,
          auxRand: () => Uint8List(32),
        );
        addTearDown(wallet.close);

        final receiveKey = keys.keys.first;
        final stateRoot = Uint8List.fromList(List.filled(32, 0x33));
        final stampedOutput = V2Output(
          flags: V2OutputFlags.hasState,
          value: BigInt.from(2000000),
          stateRoot: stateRoot,
          branches: [receiveKey.branchRoot],
          paths: const [
            [0],
          ],
        );

        chronik.confirmed.add(
          FakeCoin(
            Uint8List.fromList(HEX.decode('aa' * 32)),
            0,
            stampedOutput,
            10,
            1,
          ),
        );

        await wallet.updateUtxosChronik();
        wallet.refreshBalanceLocal();

        expect(
          wallet.balanceSatoshis(),
          BigInt.from(2000000),
          reason: 'Stamped ordinary native XPI coin must show in balance',
        );
        expect(wallet.spendableCoins, hasLength(1));
        expect(wallet.spendableCoins.single.output.hasState, isTrue);
        expect(
          wallet.spendableCoins.single.output.stateRoot,
          orderedEquals(stateRoot),
        );

        final recipient = V2KeyPair.fromSecret(
          Uint8List.fromList(List.filled(32, 7)),
        );
        final recipientAddr = V2Address.keyHash(
          keys.network,
          recipient.keyHash,
        );

        final built = await wallet.sendTransaction(
          recipientAddr,
          BigInt.from(500000),
        );
        expect(built.txid, hasLength(32));
        expect(chronik.broadcasts, hasLength(1));

        // Verify the broadcast transaction's signature against the flags=4 prevout.
        final tx = V2Transaction.decode(chronik.broadcasts.single);
        final msg = v2SignatureMessage(
          tx: tx,
          chainId: keys.network.chainId,
          coins: [stampedOutput],
          inputIndex: 0,
          witnessIndex: 0,
          commitments: keys.commitments,
        );
        final sig = tx.inputs.single.witnesses.single.arguments.first;
        expect(
          verifyV2Signature(sig, msg, receiveKey.key.xOnlyPublicKey),
          isTrue,
        );
        expect(tx.outputs.every((o) => !o.hasState), isTrue);
      },
    );
  });
}
