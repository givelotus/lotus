/// Single-key Lotus V2 wallet primitives: HD keys, the type-1 keyhash
/// template, fee policy, coin selection and a signed payment builder.
///
/// This layer owns no storage and no transport. It never logs, prints or
/// serializes secrets; callers keep the mnemonic in platform secure storage
/// and pass it in only to derive keys.
library;

import 'dart:typed_data';

import 'package:pointycastle/ecc/curves/secp256k1.dart';

import '../../bip39/bip39.dart';
import '../../hdprivatekey.dart';
import '../../networks.dart';
import 'address.dart';
import 'fees.dart';
import 'hash.dart';
import 'network.dart';
import 'node_hash_order.dart';
import 'sighash.dart';
import 'signature_schemes.dart';
import 'transaction.dart';
import 'units.dart';
import 'vm_cost.dart';

/// BIP32 account path for keys from a 32-byte wallet root, the wallet secret
/// Vase Web creates and its Recovery Code, backup file and pairing carry. The
/// root is the BIP32 seed itself. Receive keys are `/0/i`, change keys
/// `/1/i`. Matches `LOTUS_ACCOUNT_PATH` in sdk/typescript/lotus-wallet and the
/// vectors in sdk/fixtures/wallet-derivation.
const String lotusAccountPath = "m/44'/10605'/0'";

/// BIP32 account path Vase Mobile's BIP39 mnemonic wallets have always used.
/// Vase Web has no mnemonic wallets; this path is kept so existing mnemonic
/// wallets keep their keys. Every 32-byte root uses [lotusAccountPath].
const String v2AccountPath = "m/86'/10605'/0'";

/// Coinbase outputs can be spent once `tipHeight + 1 - height >= 100`.
const int v2CoinbaseMaturity = 100;

/// Wire size of a spend input revealing the keyhash program with
/// `[signature64, xonly32]` arguments.
const int v2KeyHashInputSize =
    32 + 4 + 4 + 1 + 1 + 1 + (1 + 37) + 1 + 1 + (1 + 64) + (1 + 32);

/// Wire size of a one-branch, one-path native output.
const int v2PaymentOutputSize = 45;

/// Exact signed size of a keyhash payment with [inputs] and [outputs].
/// Counts are fixed u16 fields, so the size is linear.
int v2EstimateKeyHashPaymentSize(int inputs, int outputs) =>
    16 + inputs * v2KeyHashInputSize + outputs * v2PaymentOutputSize;

final _curve = ECCurve_secp256k1();
final _keyHashSpendCu = staticInvocationCu(
  keyHashProgram(Uint8List(32)),
  const [64, 32],
  1,
  2,
);

/// A BIP340 key and its keyhash template, or with [isHolder] its
/// `HolderWallet` template. Treat instances as secret.
class V2KeyPair {
  final Uint8List _secret;
  final Uint8List xOnlyPublicKey;
  final Uint8List compressedPublicKey;
  final Uint8List keyHash;

  /// The key spends coins of `HolderWallet<key>`, not of its keyhash.
  final bool isHolder;

  V2KeyPair._(
    this._secret,
    this.xOnlyPublicKey,
    this.compressedPublicKey, {
    this.isHolder = false,
  }) : keyHash = nativeKeyHash(xOnlyPublicKey);

  /// A copy of this key that spends the coins of `HolderWallet<key>`.
  V2KeyPair holder() => V2KeyPair._(
    Uint8List.fromList(_secret),
    xOnlyPublicKey,
    compressedPublicKey,
    isHolder: true,
  );

  /// From a 32-byte secret scalar in [1, n). The parity of the public point
  /// does not matter: BIP340 signs for the x-only key either way.
  factory V2KeyPair.fromSecret(List<int> secret) {
    if (secret.length != 32) throw ArgumentError('secret must be 32 bytes');
    var d = BigInt.zero;
    for (final b in secret) {
      d = (d << 8) | BigInt.from(b);
    }
    if (d <= BigInt.zero || d >= _curve.n) {
      throw ArgumentError('secret out of range');
    }
    final point = (_curve.G * d)!;
    final x = point.x!.toBigInteger()!;
    final y = point.y!.toBigInteger()!;
    final xOnly = Uint8List(32);
    var t = x;
    for (var i = 31; i >= 0; i--) {
      xOnly[i] = (t & BigInt.from(255)).toInt();
      t >>= 8;
    }
    final compressed = Uint8List(33);
    compressed[0] = y.isOdd ? 0x03 : 0x02;
    compressed.setRange(1, 33, xOnly);
    return V2KeyPair._(Uint8List.fromList(secret), xOnly, compressed);
  }

  /// `7a ba 20 <keyhash> 92 bb`, or `20 <key> bc 4e` for a holder.
  Uint8List get program => isHolder
      ? lotusHolderWalletProgram(xOnlyPublicKey)
      : keyHashProgram(keyHash);

  /// The branch root outputs paying this key commit to.
  Uint8List get branchRoot => branchRootFor(LotusCommitmentDomain.reset);

  Uint8List branchRootFor(LotusCommitmentDomain commitments) =>
      branchLeaf(program, commitments: commitments);

  /// The type-1 address on [network].
  V2Address address(V2Network network) =>
      V2Address.fromKeyHash(network, keyHash);

  /// A spend witness revealing the program, with an empty (zero-length)
  /// signature slot, as in the compiler runtime and native PSBT, and
  /// the public key: `[signature, xonly]`, public key on top. The holder
  /// program has the key in it and takes the signature alone.
  V2Witness unsignedWitness() => V2Witness(
    script: program,
    arguments: [Uint8List(0), if (!isHolder) xOnlyPublicKey],
  );

  /// Signs a 32-byte Lotus signature message with BIP340 Schnorr.
  Uint8List sign(
    Uint8List message, {
    required Uint8List auxRand,
    V2SigMode mode = V2SigMode.full,
  }) => signV2Message(message, _secret, auxRand: auxRand, mode: mode);

  /// Deterministic RFC 6979 low-S secp256k1 ECDSA (`CHECKDATASIG` profile 3):
  /// signs a 32-byte digest directly and returns 64 raw bytes (`r || s`, no
  /// mode suffix).
  Uint8List signSecp256k1Ecdsa(Uint8List message) =>
      signSecp256k1EcdsaRaw(message, _secret);

  /// Overwrites this object's copy of the secret. Dart cannot guarantee no
  /// other copy exists (the garbage collector may have moved it).
  void destroy() => _secret.fillRange(0, 32, 0);

  @override
  String toString() => 'V2KeyPair(${address(V2Network.mainnet)})';
}

/// Derives keys at `v2AccountPath/{0|1}/i` from a BIP39 mnemonic.
List<V2KeyPair> deriveV2Keys({
  required String mnemonic,
  String passphrase = '',
  required bool change,
  required int start,
  required int count,
}) {
  final seed = Mnemonic().toSeedHex(mnemonic, passphrase);
  final root = HDPrivateKey.fromSeed(seed, NetworkType.MAIN);
  return deriveV2KeysFromRoot(root, change: change, start: start, count: count);
}

/// As [deriveV2Keys], from an existing BIP32 root, at [accountPath].
List<V2KeyPair> deriveV2KeysFromRoot(
  HDPrivateKey root, {
  required bool change,
  required int start,
  required int count,
  String accountPath = v2AccountPath,
}) {
  if (start < 0 || count < 0 || start + count > 0x80000000) {
    throw RangeError('child index range');
  }
  final chain = root.deriveChildKey('$accountPath/${change ? 1 : 0}');
  return [
    for (var i = start; i < start + count; i++)
      _keyFromHd(chain.deriveChildNumber(i)),
  ];
}

V2KeyPair _keyFromHd(HDPrivateKey node) {
  final d = node.privateKey.privateKey!;
  final secret = Uint8List(32);
  var t = d;
  for (var i = 31; i >= 0; i--) {
    secret[i] = (t & BigInt.from(255)).toInt();
    t >>= 8;
  }
  final key = V2KeyPair.fromSecret(secret);
  secret.fillRange(0, 32, 0);
  return key;
}

/// Wallet fee and minimum payment policy in native atoms.
class V2FeePolicy {
  final int _feePerKb;
  final int _dustLimit;
  final FeeParameters? _rates;
  final int bytesPerSigCheck;
  const V2FeePolicy({
    required int feePerKb,
    int dustLimit = 546000,
    this.bytesPerSigCheck = 50,
  }) : _feePerKb = feePerKb,
       _dustLimit = dustLimit,
       _rates = null;

  /// The node's quote for one tip, used when building payments for broadcast.
  const V2FeePolicy.indexed(FeeParameters rates)
    : _rates = rates,
      _feePerKb = 0,
      _dustLimit = 0,
      bytesPerSigCheck = 0;

  /// Historic conservative policy retained for existing isolated regtest
  /// callers. This is a wallet policy, not the current consensus fee floor.
  static const recommended = V2FeePolicy(feePerKb: 1000000, dustLimit: 546000);

  /// Fixed fee policy retained for callers testing the earlier profile.
  static const publicTestnet = V2FeePolicy(feePerKb: 1000);

  BigInt get feePerKb => BigInt.from(_feePerKb);

  /// The indexed fee parameters when constructed via [V2FeePolicy.indexed].
  FeeParameters? get feeParameters => _rates;

  /// The smallest native output or change this policy creates. With the
  /// node's rates it is the dust limit plus a one-percent margin, rounded up,
  /// as Vase Web uses: the next block may raise the dust limit.
  BigInt get dustLimit => switch (_rates) {
    final rates? =>
      rates.dustLimitAtoms +
          (rates.dustLimitAtoms + BigInt.from(99)) ~/ BigInt.from(100),
    null => BigInt.from(_dustLimit),
  };

  /// Price keyhash inputs and the outputs produced by this payment.
  /// Indexed rates need the generated coin count to apply the removal discount.
  BigInt requiredFee(
    int size,
    int sigChecks, {
    int? coinsCreated,
    int tokenOutputs = 0,
  }) {
    if (_rates case final rates?) {
      if (coinsCreated == null) {
        throw ArgumentError.notNull('coinsCreated');
      }
      final cost = transactionCost(
        size,
        List.filled(sigChecks, _keyHashSpendCu),
      );
      return relayFee(
        cost,
        tokenOutputs,
        sigChecks,
        coinsCreated,
        rates,
      ).minimumFeeAtoms;
    }
    final vsize = size > sigChecks * bytesPerSigCheck
        ? size
        : sigChecks * bytesPerSigCheck;
    final fee =
        (feePerKb * BigInt.from(vsize) + BigInt.from(999)) ~/ BigInt.from(1000);
    return fee > BigInt.zero ? fee : BigInt.one;
  }
}

/// A confirmed or pending coin the wallet controls through [key].
class V2SpendableCoin {
  final Uint8List txid;
  final int outIndex;
  final V2Output output;
  final V2KeyPair key;

  /// Confirmation height, or null while unconfirmed.
  final int? height;
  final bool isCoinbase;

  /// First block in which anyone may claim the coin, if the node reports it.
  final BigInt? expiryHeight;

  V2SpendableCoin({
    required List<int> txid,
    required this.outIndex,
    required this.output,
    required this.key,
    this.height,
    this.isCoinbase = false,
    this.expiryHeight,
  }) : txid = Uint8List.fromList(txid);

  /// Plain XPI that [key]'s keyhash template can spend.
  bool get isKeyHashCoin => isKeyHashCoinFor(LotusCommitmentDomain.reset);

  bool isKeyHashCoinFor(LotusCommitmentDomain commitments) =>
      output.isNativeCoin &&
      output.branches.length == 1 &&
      output.paths.length == 1 &&
      output.paths.single.length == 1 &&
      output.paths.single.single == 0 &&
      _equal(output.branches.single, key.branchRootFor(commitments));

  bool isSpendableAt(
    int tipHeight, {
    LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
  }) =>
      isKeyHashCoinFor(commitments) &&
      (!isCoinbase ||
          (height != null && tipHeight + 1 - height! >= v2CoinbaseMaturity));

  /// Stable outpoint key: the default standalone TxID text and output index.
  String get outpointKey => '${txidToRpcHex(txid)}:$outIndex';

  /// Outpoint key with the TxID rendered in [order].
  String outpointKeyFor(LotusNodeHashOrder order) =>
      '${order.formatDigest(txid)}:$outIndex';
}

bool _equal(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

class V2Recipient {
  final V2Address address;
  final BigInt amount;
  V2Recipient(this.address, this.amount);
}

class V2PaymentException implements Exception {
  final String reason;
  const V2PaymentException(this.reason);
  @override
  String toString() => 'V2PaymentException: $reason';
}

/// The most fee any payment built here may pay: 10 XPI, the default maximum
/// transaction fee of lotusd's own wallet (`DEFAULT_TRANSACTION_MAXFEE`).
/// The fee rate comes from an index the wallet does not control, so no rate
/// it publishes can make the wallet sign a larger fee.
final BigInt maxPaymentFeeAtoms = BigInt.from(10) * atomsPerXpi;

/// The payment's fee is above [maxPaymentFeeAtoms]. Nothing was signed.
class PaymentFeeExceededException extends V2PaymentException {
  final BigInt fee;
  const PaymentFeeExceededException(this.fee)
    : super('The network fee is too high, so this payment was not sent.');
}

/// The live fee is above the fee the user reviewed. Nothing was signed.
/// [fee] is the new fee to show for review.
class PaymentFeeChangedException extends V2PaymentException {
  final BigInt fee;
  const PaymentFeeChangedException(this.fee)
    : super('The network fee went up. Review the new fee before sending.');
}

class V2BuiltTransaction {
  final V2Transaction tx;
  final Uint8List wire;
  final Uint8List txid;
  final BigInt fee;
  final List<V2SpendableCoin> spent;

  /// The change output, at the last index, or null if change was dust.
  final V2Output? change;

  V2BuiltTransaction(
    this.tx,
    this.wire,
    this.txid,
    this.fee,
    this.spent,
    this.change,
  );
}

/// Selects coins (oldest first), adds change when it is at least the dust
/// limit, signs every input in full mode and checks each signature.
///
/// [auxRand] is called once per signature and must return 32 fresh bytes
/// from a secure random source.
///
/// [expectedFee] is the fee the user reviewed, from [quotePayment]. The
/// builder refuses to sign a larger fee with [PaymentFeeChangedException], and any
/// fee above [maxPaymentFeeAtoms] with [PaymentFeeExceededException].
V2BuiltTransaction buildV2Payment({
  required V2Network network,
  required List<V2SpendableCoin> coins,
  required List<V2Recipient> recipients,
  required List<int> changeBranchRoot,
  required int tipHeight,
  required Uint8List Function() auxRand,
  List<V2Output> extraOutputs = const [],
  required V2FeePolicy policy,
  BigInt? expectedFee,
}) => _buildV2Payment(
  profile: LotusWalletProfile(network),
  coins: coins,
  recipients: recipients,
  changeBranchRoot: changeBranchRoot,
  tipHeight: tipHeight,
  auxRand: auxRand,
  extraOutputs: extraOutputs,
  policy: policy,
  expectedFee: expectedFee,
);

/// The fee [buildV2Payment] would pay for this payment now, without signing.
/// Show it to the user and pass it back as `expectedFee`.
BigInt quotePayment({
  required V2Network network,
  required List<V2SpendableCoin> coins,
  required List<V2Recipient> recipients,
  required int tipHeight,
  List<V2Output> extraOutputs = const [],
  required V2FeePolicy policy,
}) => _planPayment(
  profile: LotusWalletProfile(network),
  coins: coins,
  recipients: recipients,
  tipHeight: tipHeight,
  extraOutputs: extraOutputs,
  policy: policy,
).fee;

/// The fee [buildV2PaymentForProfile] would pay now, without signing.
BigInt quotePaymentForProfile({
  required LotusWalletProfile profile,
  required List<V2SpendableCoin> coins,
  required List<V2Recipient> recipients,
  required int tipHeight,
  required V2FeePolicy policy,
  List<V2Output> paymentCodeNotifications = const [],
}) {
  _checkProfilePayment(recipients, paymentCodeNotifications);
  return _planPayment(
    profile: profile,
    coins: coins,
    recipients: recipients,
    tipHeight: tipHeight,
    extraOutputs: paymentCodeNotifications,
    policy: policy,
  ).fee;
}

void _checkProfilePayment(
  List<V2Recipient> recipients,
  List<V2Output> paymentCodeNotifications,
) {
  if (recipients.any((r) => r.address.type != V2AddressType.keyHash)) {
    throw const V2PaymentException('Payment requires a keyhash address.');
  }
  if (paymentCodeNotifications.any(
    (output) =>
        output.flags != V2OutputFlags.isBurn ||
        output.value != BigInt.zero ||
        output.branches.length != 3,
  )) {
    throw const V2PaymentException('Invalid payment code notification.');
  }
}

/// Builds and signs a keyhash payment with an explicit wallet profile.
/// The profile determines the recipient and change commitments.
V2BuiltTransaction buildV2PaymentForProfile({
  required LotusWalletProfile profile,
  required List<V2SpendableCoin> coins,
  required List<V2Recipient> recipients,
  required V2KeyPair changeKey,
  required int tipHeight,
  required Uint8List Function() auxRand,
  required V2FeePolicy policy,
  List<V2Output> paymentCodeNotifications = const [],
  BigInt? expectedFee,
}) {
  _checkProfilePayment(recipients, paymentCodeNotifications);
  return _buildV2Payment(
    profile: profile,
    coins: coins,
    recipients: recipients,
    changeBranchRoot: changeKey.branchRootFor(profile.commitments),
    tipHeight: tipHeight,
    auxRand: auxRand,
    extraOutputs: paymentCodeNotifications,
    policy: policy,
    expectedFee: expectedFee,
  );
}

typedef _PaymentPlan = ({
  List<V2SpendableCoin> selected,
  BigInt fee,
  BigInt change,
});

/// Selects coins and prices the payment. Refuses any fee above
/// [maxPaymentFeeAtoms].
_PaymentPlan _planPayment({
  required LotusWalletProfile profile,
  required List<V2SpendableCoin> coins,
  required List<V2Recipient> recipients,
  required int tipHeight,
  required List<V2Output> extraOutputs,
  required V2FeePolicy policy,
}) {
  final commitments = profile.commitments;
  if (recipients.isEmpty) throw const V2PaymentException('no recipients');
  if (recipients.length + extraOutputs.length + 1 > maxV2Outputs) {
    throw const V2PaymentException('too many recipients');
  }
  var amount = BigInt.zero;
  for (final r in recipients) {
    if (r.address.network != profile.network) {
      throw const V2PaymentException('wrong network');
    }
    if (r.amount < policy.dustLimit) {
      throw const V2PaymentException(
        'Amount is below the Lotus payment minimum.',
      );
    }
    amount += r.amount;
  }
  for (final output in extraOutputs) {
    if (output.hasToken) {
      // This builder only selects native inputs and cannot mint tokens.
      if (output.value > BigInt.zero) {
        throw const V2PaymentException('This payment can only use XPI.');
      }
      continue;
    }
    if (!output.isBurn && output.value < policy.dustLimit) {
      throw const V2PaymentException(
        'Amount is below the Lotus payment minimum.',
      );
    }
    amount += output.value;
  }
  if (amount > maxMoney) {
    throw const V2PaymentException('Amount exceeds the Lotus payment limit.');
  }
  final candidates =
      coins
          .where((c) => c.isSpendableAt(tipHeight, commitments: commitments))
          .toList()
        ..sort((a, b) => (a.height ?? 1 << 30).compareTo(b.height ?? 1 << 30));
  final selected = <V2SpendableCoin>[];
  final created =
      recipients.length + extraOutputs.where((output) => !output.isBurn).length;
  final tokens = extraOutputs.where((output) => output.hasToken).length;
  BigInt? fee;
  BigInt change = BigInt.zero;
  for (var attempt = 0; attempt < 2; attempt++) {
    final seen = <String>{};
    var total = BigInt.zero;
    var skippedForLimit = false;
    for (final c in candidates) {
      if (!seen.add(c.outpointKey)) continue;
      if (selected.length == maxV2Inputs) break;
      final nextTotal = total + c.output.value;
      if (nextTotal > maxMoney) {
        skippedForLimit = true;
        continue;
      }
      selected.add(c);
      total = nextTotal;
      final n = selected.length;
      final withChange = policy.requiredFee(
        _estimatePaymentOutputSize(
          selected,
          recipients.length + extraOutputs.length + 1,
          extraOutputs,
        ),
        n,
        coinsCreated: created + 1,
        tokenOutputs: tokens,
      );
      if (total >= amount + withChange + policy.dustLimit) {
        fee = withChange;
        change = total - amount - withChange;
        break;
      }
      final without = policy.requiredFee(
        _estimatePaymentOutputSize(
          selected,
          recipients.length + extraOutputs.length,
          extraOutputs,
        ),
        n,
        coinsCreated: created,
        tokenOutputs: tokens,
      );
      if (total >= amount + without) {
        fee = total - amount;
        break;
      }
    }
    if (fee != null || !skippedForLimit || attempt > 0) break;
    // Oldest-first can take a small coin before a larger coin covers the send
    // by itself. Try the larger coins once when the total limit blocked it.
    selected.clear();
    candidates.sort((a, b) => b.output.value.compareTo(a.output.value));
  }
  if (fee == null) throw const V2PaymentException('insufficient funds');
  if (fee > maxPaymentFeeAtoms) throw PaymentFeeExceededException(fee);
  return (selected: selected, fee: fee, change: change);
}

V2BuiltTransaction _buildV2Payment({
  required LotusWalletProfile profile,
  required List<V2SpendableCoin> coins,
  required List<V2Recipient> recipients,
  required List<int> changeBranchRoot,
  required int tipHeight,
  required Uint8List Function() auxRand,
  required List<V2Output> extraOutputs,
  required V2FeePolicy policy,
  BigInt? expectedFee,
}) {
  final commitments = profile.commitments;
  final (:selected, :fee, :change) = _planPayment(
    profile: profile,
    coins: coins,
    recipients: recipients,
    tipHeight: tipHeight,
    extraOutputs: extraOutputs,
    policy: policy,
  );
  if (expectedFee != null && fee > expectedFee) {
    throw PaymentFeeChangedException(fee);
  }

  final outputs = [
    for (final r in recipients)
      V2Output.payment(r.amount, r.address.branchRootFor(commitments)),
    ...extraOutputs,
    if (change > BigInt.zero) V2Output.payment(change, changeBranchRoot),
  ];
  final tx = V2Transaction(
    inputs: [
      for (final c in selected)
        V2Input.spend(
          prevTxid: c.txid,
          prevIndex: c.outIndex,
          witnesses: [c.key.unsignedWitness()],
        ),
    ],
    outputs: outputs,
  );
  final resolved = [for (final c in selected) c.output];
  final chainId = profile.chainId;
  final messages = [
    for (var i = 0; i < selected.length; i++)
      v2SignatureMessage(
        tx: tx,
        chainId: chainId,
        coins: resolved,
        inputIndex: i,
        witnessIndex: 0,
        commitments: commitments,
      ),
  ];
  for (var i = 0; i < selected.length; i++) {
    final aux = auxRand();
    if (aux.length != 32) throw ArgumentError('auxRand must return 32 bytes');
    final sig = selected[i].key.sign(messages[i], auxRand: aux);
    if (!verifyV2Signature(sig, messages[i], selected[i].key.xOnlyPublicKey)) {
      throw const V2PaymentException('signature self-check failed');
    }
    tx.inputs[i].witnesses[0].arguments[0] = sig;
  }
  final wire = tx.encode();
  if (wire.length !=
      _estimatePaymentOutputSize(selected, outputs.length, extraOutputs)) {
    throw const V2PaymentException('size estimate mismatch');
  }
  final ids = tx.identities(chainId, commitments: commitments);
  return V2BuiltTransaction(
    tx,
    wire,
    ids.txid,
    fee,
    selected,
    change > BigInt.zero ? outputs.last : null,
  );
}

int _estimatePaymentOutputSize(
  List<V2SpendableCoin> inputs,
  int outputCount,
  List<V2Output> extraOutputs,
) =>
    v2EstimateKeyHashPaymentSize(inputs.length, outputCount) -
    // A holder input has a program of 35 bytes, not 37, and no key argument.
    inputs.where((coin) => coin.key.isHolder).length * (2 + 33) +
    extraOutputs.fold<int>(
      0,
      (size, output) => size + output.encode().length - v2PaymentOutputSize,
    );
