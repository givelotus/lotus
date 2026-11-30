import 'dart:typed_data';

import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

const network = V2Network.regtest;
const policy = V2FeePolicy(feePerKb: 1000, dustLimit: 546);

V2KeyPair _fixtureKey(int scalar) =>
    V2KeyPair.fromSecret(Uint8List(32)..last = scalar);

Matcher _rejects(String reason) => throwsA(
  isA<V2PaymentException>().having((e) => e.reason, 'reason', reason),
);

class _AliasedOutput extends V2Output {
  final Uint8List sourceWire;
  _AliasedOutput(BigInt advertisedValue, Uint8List root, this.sourceWire)
    : super(
        flags: 0,
        value: advertisedValue,
        branches: [root],
        paths: [
          [0],
        ],
      );

  @override
  Uint8List encode() => sourceWire;
}

class _ChangingRecipient implements V2Recipient {
  final V2Address first;
  final V2Address later;
  int addressReads = 0;
  int amountReads = 0;

  _ChangingRecipient(this.first, this.later);

  @override
  V2Address get address => addressReads++ == 0 ? first : later;

  @override
  BigInt get amount => BigInt.from(amountReads++ == 0 ? 1234567 : 2000000);
}

void main() {
  final sender = _fixtureKey(1);
  final receiver = _fixtureKey(2);
  final change = _fixtureKey(3);

  V2PaymentCoin coin({
    int id = 1,
    int outIndex = 0,
    BigInt? nativeAtoms,
    int? atoms,
    int height = 1,
    bool coinbase = true,
    V2Network coinNetwork = network,
  }) => V2PaymentCoin(
    network: coinNetwork,
    txid: Uint8List(32)..last = id,
    outIndex: outIndex,
    output: V2Output.payment(
      nativeAtoms ?? BigInt.from(atoms ?? 4999999755),
      sender.branchRoot,
    ),
    xOnlyPublicKey: sender.xOnlyPublicKey,
    height: height,
    isCoinbase: coinbase,
  );

  V2PaymentPlan prepare({
    List<V2PaymentCoin>? coins,
    int? atoms,
    int tip = 100,
    int cap = 287,
    V2FeePolicy feePolicy = policy,
    V2Network activeNetwork = network,
    V2Address? address,
  }) => prepareV2Payment(
    network: activeNetwork,
    coins: coins ?? [coin()],
    recipients: [
      V2Recipient(
        address ?? receiver.address(network),
        BigInt.from(atoms ?? 1234567),
      ),
    ],
    changeBranchRoot: change.branchRoot,
    tipHeight: tip,
    policy: feePolicy,
    maxFee: BigInt.from(cap),
  );

  test('public plan pins exact fee, debit and wire before one signature', () {
    final funding = coin();
    final plan = prepare(coins: [funding]);
    expect(plan.network, network);
    expect(plan.tipHeight, 100);
    expect(plan.chainId, network.chainId);
    expect(plan.feePolicy.feePerKb, BigInt.from(1000));
    expect(plan.maxFee, BigInt.from(287));
    expect(plan.recipients.single.address, receiver.address(network).encode());
    expect(plan.amount, BigInt.from(1234567));
    expect(plan.fee, BigInt.from(287));
    expect(plan.totalDebit, BigInt.from(1234854));
    expect(plan.change, BigInt.from(4998764901));
    expect(plan.changeBranchRoot, change.branchRoot);
    expect(plan.signedSize, 287);
    final unsigned = V2Transaction.decode(plan.unsignedWire);
    expect(unsigned.inputs.single.witnesses.single.arguments.first, isEmpty);
    expect(unsigned.outputs.first.branches.single, receiver.branchRoot);
    expect(unsigned.outputs.last.branches.single, change.branchRoot);
    expect(
      txidToRpcHex(plan.txid),
      txidToRpcHex(unsigned.identities(plan.chainId).txid),
    );
    var auxCalls = 0;
    final signed = signV2PaymentPlan(
      plan: plan,
      network: network,
      keys: [sender],
      auxRand: () => Uint8List(32)..last = ++auxCalls,
    );
    final legacy = buildV2Payment(
      network: network,
      coins: [
        V2SpendableCoin(
          txid: funding.txid,
          outIndex: funding.outIndex,
          output: V2Output.decode(funding.outputWire),
          key: sender,
          height: funding.height,
          isCoinbase: funding.isCoinbase,
        ),
      ],
      recipients: [
        V2Recipient(receiver.address(network), BigInt.from(1234567)),
      ],
      changeBranchRoot: change.branchRoot,
      tipHeight: plan.tipHeight,
      policy: policy,
      auxRand: () => Uint8List(32)..last = 1,
    );
    expect(auxCalls, 1);
    expect(signed.wire, legacy.wire);
    expect(signed.txid, legacy.txid);
    final decoded = V2Transaction.decode(signed.wire);
    final ids = decoded.identities(plan.chainId);
    expect(signed.txhash, ids.txhash);
    expect(signed.txid, ids.txid);
    expect(signed.txhash, isNot(plan.txid));
    expect(
      V2Transaction.decode(
        plan.unsignedWire,
      ).inputs.single.witnesses.single.arguments.first,
      isEmpty,
    );
  });

  test('input, address, change and lists cannot alter an approved plan', () {
    final txid = Uint8List(32)..last = 9;
    final public = Uint8List.fromList(sender.xOnlyPublicKey);
    final output = V2Output.payment(BigInt.from(4999999755), sender.branchRoot);
    final funding = V2PaymentCoin(
      network: network,
      txid: txid,
      outIndex: 0,
      output: output,
      xOnlyPublicKey: public,
      height: 1,
      isCoinbase: true,
    );
    final inventory = [funding];
    final address = receiver.address(network);
    final addressText = address.encode();
    final changeRoot = change.branchRoot;
    final plan = prepareV2Payment(
      network: network,
      coins: inventory,
      recipients: [V2Recipient(address, BigInt.from(1234567))],
      changeBranchRoot: changeRoot,
      tipHeight: 100,
      policy: policy,
      maxFee: BigInt.from(287),
    );
    txid.last = 10;
    public.fillRange(0, 32, 0);
    output.branches.single[0] ^= 1;
    inventory.clear();
    address.payload[0] ^= 1;
    changeRoot[0] ^= 1;
    expect(plan.inputs.single.txid.last, 9);
    expect(plan.inputs.single.xOnlyPublicKey, sender.xOnlyPublicKey);
    expect(
      V2Output.decode(plan.inputs.single.outputWire).branches.single,
      sender.branchRoot,
    );
    expect(plan.recipients.single.address, addressText);
    expect(plan.changeBranchRoot, change.branchRoot);
    expect(() => plan.inputs.clear(), throwsUnsupportedError);
    expect(() => plan.recipients.clear(), throwsUnsupportedError);
    for (final bytes in [
      plan.inputs.single.txid,
      plan.inputs.single.xOnlyPublicKey,
      plan.inputs.single.outputWire,
      plan.chainId,
      plan.txid,
      plan.changeBranchRoot!,
      plan.unsignedWire,
    ]) {
      expect(() => bytes[0] ^= 1, throwsUnsupportedError);
      expect(() => bytes.buffer.asUint8List()[0] ^= 1, throwsUnsupportedError);
    }
  });

  test('dust absorption obeys fee cap and held change is exact', () {
    final one = coin(atoms: 20832);
    // 20,000 + 287 fee + 545 would produce change one atom below dust.
    final dustPlan = prepare(coins: [one], atoms: 20000, cap: 832);
    expect(dustPlan.change, BigInt.zero);
    expect(dustPlan.changeBranchRoot, isNull);
    expect(dustPlan.fee, BigInt.from(832));
    expect(dustPlan.signedSize, 242);
    expect(
      () => prepare(coins: [one], atoms: 20000, cap: 831),
      _rejects('fee exceeds cap'),
    );
    final changePlan = prepare(coins: [coin(atoms: 20833)], atoms: 20000);
    expect(changePlan.change, BigInt.from(546));
    final capped = prepare(
      coins: [one, coin(id: 2, atoms: 500, coinbase: false)],
      atoms: 20000,
      cap: 468,
    );
    expect(capped.inputs, hasLength(2));
    expect(capped.fee, BigInt.from(468));
    expect(capped.change, BigInt.from(864));
  });

  test(
    'rejects wrong chain, duplicates, maturity, range and invalid policy',
    () {
      expect(
        () => prepare(tip: 99),
        _rejects('coin is not mature on the selected chain'),
      );
      expect(
        () => prepare(coins: [coin(height: 101, coinbase: false)]),
        _rejects('coin is not mature on the selected chain'),
      );
      expect(
        () => prepare(coins: [coin(coinNetwork: V2Network.testnet)]),
        _rejects('coin is not mature on the selected chain'),
      );
      expect(
        () => prepare(activeNetwork: V2Network.testnet),
        throwsUnsupportedError,
      );
      expect(
        () => prepare(address: receiver.address(V2Network.testnet)),
        _rejects('wrong network'),
      );
      expect(
        () => prepare(coins: [coin(), coin()]),
        _rejects('duplicate previous output'),
      );
      expect(
        () => prepare(coins: [coin(), coin(atoms: 5)]),
        _rejects('duplicate previous output'),
      );
      expect(() => prepare(cap: 0), _rejects('invalid fee policy or cap'));
      expect(
        () => prepare(feePolicy: const V2FeePolicy(feePerKb: -1)),
        _rejects('invalid fee policy or cap'),
      );
      expect(() => prepare(atoms: 545), _rejects('amount below dust limit'));
      expect(
        () => prepare(coins: [coin(atoms: 1234568)]),
        _rejects('insufficient funds'),
      );
      expect(
        () => V2PaymentCoin(
          network: network,
          txid: Uint8List(32),
          outIndex: 0,
          output: V2Output.payment(BigInt.one, sender.branchRoot),
          xOnlyPublicKey: sender.xOnlyPublicKey,
          height: 0,
          isCoinbase: true,
        ),
        _rejects('invalid previous output identity'),
      );
      expect(
        () => V2PaymentCoin(
          network: network,
          txid: Uint8List(32)..last = 1,
          outIndex: 0,
          output: V2Output.payment(BigInt.one, receiver.branchRoot),
          xOnlyPublicKey: sender.xOnlyPublicKey,
          height: 0,
          isCoinbase: true,
        ),
        _rejects('previous output is not owned keyhash XPI'),
      );
    },
  );

  test('canonical prevout is copied and advertised amount must agree', () {
    final atoms = BigInt.from(4999999755);
    final root = sender.branchRoot;
    final sourceWire = V2Output.payment(atoms, root).encode();
    V2PaymentCoin capture(BigInt advertised) => V2PaymentCoin(
      network: network,
      txid: Uint8List(32)..last = 17,
      outIndex: 0,
      output: _AliasedOutput(advertised, root, sourceWire),
      xOnlyPublicKey: sender.xOnlyPublicKey,
      height: 1,
      isCoinbase: true,
    );
    expect(
      () => capture(atoms - BigInt.one),
      _rejects('previous output value disagrees with its wire bytes'),
    );
    final funding = capture(atoms);
    sourceWire[1] ^= 1;
    final plan = prepare(coins: [funding]);
    expect(plan.inputs.single.value, atoms);
    expect(V2Output.decode(plan.inputs.single.outputWire).value, atoms);
    expect(plan.totalDebit + plan.change, atoms);
  });

  test('recipient address and amount are captured exactly once', () {
    final selected = receiver.address(network);
    final recipient = _ChangingRecipient(selected, change.address(network));
    final plan = prepareV2Payment(
      network: network,
      coins: [coin()],
      recipients: [recipient],
      changeBranchRoot: change.branchRoot,
      tipHeight: 100,
      policy: policy,
      maxFee: BigInt.from(287),
    );
    final decoded = V2Transaction.decode(plan.unsignedWire);
    expect(recipient.addressReads, 1);
    expect(recipient.amountReads, 1);
    expect(plan.recipients.single.address, selected.encode());
    expect(plan.amount, BigInt.from(1234567));
    expect(plan.recipients.single.amount, plan.amount);
    expect(decoded.outputs.first.value, plan.amount);
    expect(decoded.outputs.first.branches.single, selected.branchRoot);
  });

  test('strict planner enforces native outpoint and MoneyRange bounds', () {
    final maxMoney = BigInt.one << 62;
    expect(coin(outIndex: 255).outIndex, 255);
    expect(
      () => coin(outIndex: 256),
      _rejects('invalid previous output identity'),
    );
    expect(
      () => coin(nativeAtoms: maxMoney + BigInt.one),
      _rejects('previous output amount out of range'),
    );
    V2PaymentPlan payment(List<V2PaymentCoin> coins, List<BigInt> amounts) =>
        prepareV2Payment(
          network: network,
          coins: coins,
          recipients: [
            for (final amount in amounts)
              V2Recipient(receiver.address(network), amount),
          ],
          changeBranchRoot: change.branchRoot,
          tipHeight: 100,
          policy: policy,
          maxFee: BigInt.from(468),
        );
    final half = maxMoney >> 1;
    expect(
      () => payment([coin(nativeAtoms: maxMoney)], [maxMoney + BigInt.one]),
      _rejects('recipient amount out of range'),
    );
    expect(
      () => payment([coin(nativeAtoms: maxMoney)], [half, half + BigInt.one]),
      _rejects('recipient total out of range'),
    );
    expect(
      () => payment(
        [coin(nativeAtoms: half), coin(id: 2, nativeAtoms: half + BigInt.one)],
        [maxMoney - BigInt.from(1000)],
      ),
      _rejects('selected input total out of range'),
    );
    final exact = payment(
      [coin(nativeAtoms: half), coin(id: 2, nativeAtoms: half)],
      [maxMoney - BigInt.from(1100)],
    );
    expect(exact.change, BigInt.from(632));
    expect(exact.totalDebit + exact.change, maxMoney);

    // Structural output codecs still round-trip the complete u64 field.
    final unsigned64 = (BigInt.one << 64) - BigInt.one;
    expect(
      V2Output.decode(
        V2Output.payment(unsigned64, sender.branchRoot).encode(),
      ).value,
      unsigned64,
    );
  });

  test('native serialized fee floor survives a lower relay estimate', () {
    const lower = V2FeePolicy(feePerKb: 996, dustLimit: 546);
    expect(lower.requiredFee(287, 1), BigInt.from(286));
    expect(prepare(feePolicy: lower).fee, BigInt.from(287));
    expect(
      () => prepare(feePolicy: lower, cap: 286),
      _rejects('fee exceeds cap'),
    );
    const higher = V2FeePolicy(feePerKb: 1050, dustLimit: 546);
    expect(prepare(feePolicy: higher, cap: 302).fee, BigInt.from(302));
  });

  test('large sigcheck policy is exact and cannot wrap below the fee cap', () {
    const sigcheckBytes = 0x4000000000000000;
    const largePolicy = V2FeePolicy(
      feePerKb: 1000,
      dustLimit: 546,
      bytesPerSigCheck: sigcheckBytes,
    );
    expect(
      largePolicy.requiredFee(468, 2),
      BigInt.from(sigcheckBytes) * BigInt.from(2),
    );
    expect(
      () => prepare(
        coins: [coin(id: 1, atoms: 620000), coin(id: 2, atoms: 620000)],
        cap: 468,
        feePolicy: largePolicy,
      ),
      _rejects('fee exceeds cap'),
    );
  });

  test(
    'stable ordering, one randomness call per key and exact native values',
    () {
      final first = coin(id: 1, atoms: 620000, coinbase: false);
      final second = coin(id: 2, atoms: 620000, coinbase: false);
      final plan = prepare(coins: [second, first], cap: 468);
      expect(plan.inputs, [first, second]);
      expect(
        plan.unsignedWire,
        prepare(coins: [first, second], cap: 468).unsignedWire,
      );
      var calls = 0;
      Uint8List random() => Uint8List(32)..last = ++calls;
      V2SignedPayment sign(
        List<V2KeyPair> keys, {
        V2Network withNetwork = network,
      }) => signV2PaymentPlan(
        plan: plan,
        network: withNetwork,
        keys: keys,
        auxRand: random,
      );
      expect(() => sign([sender]), _rejects('wrong signing key count'));
      expect(
        () => sign([sender, sender], withNetwork: V2Network.testnet),
        _rejects('wrong signing network'),
      );
      expect(
        () => sign([sender, receiver]),
        _rejects('signing key does not match previous output'),
      );
      expect(calls, 0);
      final signed = sign([sender, sender]);
      expect(calls, 2);
      expect(signed.wire.length, 468);
      final max = BigInt.one << 62;
      final giantCoin = V2PaymentCoin(
        network: network,
        txid: Uint8List(32)..last = 3,
        outIndex: 0,
        output: V2Output.payment(max, sender.branchRoot),
        xOnlyPublicKey: sender.xOnlyPublicKey,
        height: 1,
        isCoinbase: false,
      );
      final giant = prepareV2Payment(
        network: network,
        coins: [giantCoin],
        recipients: [
          V2Recipient(receiver.address(network), max - BigInt.from(1000)),
        ],
        changeBranchRoot: change.branchRoot,
        tipHeight: 100,
        policy: policy,
        maxFee: BigInt.from(287),
      );
      expect(giant.change, BigInt.from(713));
      expect(
        V2Transaction.decode(giant.unsignedWire).outputs.first.value,
        max - BigInt.from(1000),
      );
    },
  );
}
