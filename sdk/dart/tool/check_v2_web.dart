import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';

/// Compile with dart2js and run with Node to check that the V2 primitives
/// give the VM's bytes under JavaScript numbers:
///
/// `dart compile js tool/check_v2_web.dart -o <dir>/v2.js && node <dir>/v2.js`
///
/// Values use the daemon's PaymentFixture, address vectors and a local
/// payment-plan case with public test keys.
void main() {
  Uint8List hex(String s) => Uint8List.fromList(HEX.decode(s));
  void check(bool ok, String what) {
    if (!ok) throw StateError('V2 web check failed: $what');
  }

  final big = Uint8List.fromList(List.generate(102400, (i) => i % 251));
  check(
    HEX.encode(blake3(big)) == HEX.encode(blake3(Uint8List.fromList(big))) &&
        HEX.encode(blake3(Uint8List(0))) ==
            'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262',
    'blake3',
  );
  const text =
      'xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx';
  check(V2Address.decode(text).encode() == text, 'address round trip');
  check(
    V2Address.keyHash(
          V2Network.regtest,
          hex(
            '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
          ),
        ).encode() ==
        'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u',
    'type-1 address',
  );

  const wire =
      '07000000000000000000000001000100'
      '1111111111111111111111111111111111111111111111111111111111111111'
      '00000000ffffffff0100012220f9308a019258c31049344f85f89d5229b531c845'
      '836f99b08601f113bce036f9bb000140'
      '170c710899dd02f994fe139b507662b88c0701019174aafa87329af0b65a9c0b84'
      '9c421cd740417ddeb4c6f70f4c1f50609b58c00fe8e41f9955a1091d5754aa'
      '00e80300000000000001d0c0707d9e50c9c3aedc8409e2df04bb920a3d9f669e80'
      'a36d2f68ea1e3f0d2a010100';
  final chain = Uint8List.fromList(List.generate(32, (i) => i));
  final tx = V2Transaction.decode(hex(wire));
  final coin = V2Output.decode(
    hex(
      '00d00700000000000001d0c0707d9e50c9c3aedc8409e2df04bb920a3d9f669e80a36d2f68ea1e3f0d2a010100',
    ),
  );
  check(HEX.encode(tx.encode()) == wire, 'transaction round trip');
  check(
    HEX.encode(tx.identities(chain).txid) ==
        '6f097525dfa73f4c9eb428ed6e0e2e70efe63224479b8e0cede896a7e4caab2c',
    'txid',
  );
  final m = v2SignatureMessage(
    tx: tx,
    chainId: chain,
    coins: [coin],
    inputIndex: 0,
    witnessIndex: 0,
  );
  check(
    HEX.encode(m) ==
        '04a85123186ad1a571dc9878c2f2ae8e27329e6f409dcece4e47368428067ecd',
    'signature message',
  );
  final sig = signV2Message(m, Uint8List(32)..[31] = 3, auxRand: Uint8List(32));
  check(
    HEX.encode(sig) == HEX.encode(tx.inputs[0].witnesses[0].arguments[0]),
    'BIP340',
  );
  final max = V2Output.payment(
    BigInt.parse('18446744073709551615'),
    Uint8List(32),
  );
  check(V2Output.decode(max.encode()).value == max.value, 'u64 value');
  final maxMoney = BigInt.one << 62;
  final sender = V2KeyPair.fromSecret(Uint8List(32)..last = 1);
  final recipient = V2KeyPair.fromSecret(Uint8List(32)..last = 2);
  final plan = prepareV2Payment(
    network: V2Network.regtest,
    coins: [
      V2PaymentCoin(
        network: V2Network.regtest,
        txid: Uint8List(32)..last = 1,
        outIndex: 0,
        output: V2Output.payment(maxMoney, sender.branchRoot),
        xOnlyPublicKey: sender.xOnlyPublicKey,
        height: 1,
        isCoinbase: false,
      ),
    ],
    recipients: [
      V2Recipient(
        recipient.address(V2Network.regtest),
        maxMoney - BigInt.from(1000),
      ),
    ],
    changeBranchRoot: sender.branchRoot,
    tipHeight: 100,
    policy: const V2FeePolicy(feePerKb: 1000, dustLimit: 546),
    maxFee: BigInt.from(287),
  );
  final signed = signV2PaymentPlan(
    plan: plan,
    network: V2Network.regtest,
    keys: [sender],
    auxRand: () => Uint8List(32),
  );
  check(
    plan.change == BigInt.from(713) &&
        signed.wire.length == 287 &&
        V2Transaction.decode(signed.wire).outputs.first.value ==
            maxMoney - BigInt.from(1000),
    'exact native MoneyRange payment plan',
  );
  const largeSigcheck = 0x4000000000000000;
  const largePolicy = V2FeePolicy(
    feePerKb: 1000,
    bytesPerSigCheck: largeSigcheck,
  );
  check(
    largePolicy.requiredFee(468, 2) ==
        BigInt.from(largeSigcheck) * BigInt.from(2),
    'large virtual size',
  );
  print('Lotus V2 web check passed');
}
