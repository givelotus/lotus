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
import '../multichain/curve.dart' show CurveException, validatePublicKey;
import 'address.dart';
import 'hash.dart';
import 'network.dart';
import 'sighash.dart';
import 'transaction.dart';

/// BIP32 account path for V2 keys: BIP86's purpose (single-key BIP340
/// x-only outputs) with Lotus's SLIP-44 coin type 10605. Receive keys are
/// `/0/i`, change keys `/1/i`.
///
/// PROPOSED, awaiting owner sign-off. The specification defines no V2
/// derivation path. A separate purpose from V1 Vase's `m/44'/10605'/0'`
/// keeps V1 and V2 public keys unlinkable from the same seed.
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

/// A BIP340 key and its keyhash template. Treat instances as secret.
class V2KeyPair {
  final Uint8List _secret;
  final Uint8List xOnlyPublicKey;
  final Uint8List keyHash;

  V2KeyPair._(this._secret, this.xOnlyPublicKey)
    : keyHash = nativeKeyHash(xOnlyPublicKey);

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
    final xOnly = Uint8List(32);
    var t = x;
    for (var i = 31; i >= 0; i--) {
      xOnly[i] = (t & BigInt.from(255)).toInt();
      t >>= 8;
    }
    return V2KeyPair._(Uint8List.fromList(secret), xOnly);
  }

  /// `7a ba 20 <keyhash> 92 bb`.
  Uint8List get program => keyHashProgram(keyHash);

  /// The branch root outputs paying this key commit to.
  Uint8List get branchRoot => branchLeaf(program);

  /// The type-1 address on [network].
  V2Address address(V2Network network) =>
      V2Address.fromKeyHash(network, keyHash);

  /// A spend witness revealing the program, with an empty (zero-length)
  /// signature slot, as in the compiler runtime and native PSBT, and
  /// the public key: `[signature, xonly]`, public key on top.
  V2Witness unsignedWitness() =>
      V2Witness(script: program, arguments: [Uint8List(0), xOnlyPublicKey]);

  /// Signs a 32-byte V2 signature message.
  Uint8List sign(
    Uint8List message, {
    required Uint8List auxRand,
    V2SigMode mode = V2SigMode.full,
  }) => signV2Message(message, _secret, auxRand: auxRand, mode: mode);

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

/// As [deriveV2Keys], from an existing BIP32 root.
List<V2KeyPair> deriveV2KeysFromRoot(
  HDPrivateKey root, {
  required bool change,
  required int start,
  required int count,
}) {
  if (start < 0 || count < 0 || start + count > 0x80000000) {
    throw RangeError('child index range');
  }
  final chain = root.deriveChildKey('$v2AccountPath/${change ? 1 : 0}');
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

/// Relay fee and dust parameters. Both are deployment parameters that the
/// specification's calibration is still settling, so the wallet takes them
/// as data. [recommended] is the specification draft's recommendation,
/// calibrated for the superseded 10^9-atom XPI; the rescaled values for
/// 1 XPI = 10^6 atoms are pending from the calibration lane. The daemon at
/// `phase6-legacy` accepts it (its own floor is 1 atom per byte).
class V2FeePolicy {
  final int _feePerKb;
  final int _dustLimit;
  final int bytesPerSigCheck;
  const V2FeePolicy({
    required int feePerKb,
    int dustLimit = 546000,
    this.bytesPerSigCheck = 50,
  }) : _feePerKb = feePerKb,
       _dustLimit = dustLimit;

  /// `MIN_FEE_PER_KB = 1,000,000` atoms per 1000 bytes and
  /// `DUST_LIMIT = 546,000` atoms (P05 / C14c recommendations).
  static const recommended = V2FeePolicy(feePerKb: 1000000, dustLimit: 546000);

  BigInt get feePerKb => BigInt.from(_feePerKb);
  BigInt get dustLimit => BigInt.from(_dustLimit);

  /// `ceil(feePerKb * vsize / 1000)`, at least 1, where
  /// `vsize = max(size, sigChecks * bytesPerSigCheck)`.
  BigInt requiredFee(int size, int sigChecks) {
    final byteSize = BigInt.from(size);
    final sigSize = BigInt.from(sigChecks) * BigInt.from(bytesPerSigCheck);
    final vsize = byteSize > sigSize ? byteSize : sigSize;
    final fee = _byteFee(feePerKb, vsize);
    return fee > BigInt.zero ? fee : BigInt.one;
  }
}

BigInt _byteFee(BigInt atomsPerKb, BigInt bytes) =>
    (atomsPerKb * bytes + BigInt.from(999)) ~/ BigInt.from(1000);

// The only admitted planner profile is lotus-v2-regtest-0464de78.
// Its MAX_MONEY and ordinary serialized-byte floor are consensus bounds.
final _regtestMaxMoney = BigInt.one << 62;
final _regtestMinFeePerKb = BigInt.from(1000);

/// A confirmed or pending coin the wallet controls through [key].
class V2SpendableCoin {
  final Uint8List txid;
  final int outIndex;
  final V2Output output;
  final V2KeyPair key;

  /// Confirmation height, or null while unconfirmed.
  final int? height;
  final bool isCoinbase;

  V2SpendableCoin({
    required List<int> txid,
    required this.outIndex,
    required this.output,
    required this.key,
    this.height,
    this.isCoinbase = false,
  }) : txid = Uint8List.fromList(txid);

  /// Plain XPI that [key]'s keyhash template can spend.
  bool get isKeyHashCoin =>
      _isSingleBranchOutput(output) &&
      _equal(output.branches.single, key.branchRoot);

  bool isSpendableAt(int tipHeight) =>
      isKeyHashCoin &&
      (!isCoinbase ||
          (height != null && tipHeight + 1 - height! >= v2CoinbaseMaturity));

  String get outpointKey => '${txidToRpcHex(txid)}:$outIndex';
}

bool _isSingleBranchOutput(V2Output output) =>
    output.isNativeCoin &&
    output.branches.length == 1 &&
    output.paths.length == 1 &&
    output.paths.single.length == 1 &&
    output.paths.single.single == 0;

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

/// Immutable public facts for a confirmed ordinary keyhash output.
///
/// [txid] uses wire (internal) order. The owner is identified by
/// [xOnlyPublicKey], and the canonical output must commit to that key's
/// single branch and path. The caller verifies these facts against a single
/// admitted chain snapshot. This type contains no signing key or proof of
/// confirmation.
final class V2PaymentCoin {
  final V2Network network;
  final Uint8List txid;
  final int outIndex;
  final Uint8List outputWire;
  final Uint8List xOnlyPublicKey;
  final int height;
  final bool isCoinbase;
  late final BigInt _value;

  BigInt get value => _value;

  V2PaymentCoin({
    required this.network,
    required List<int> txid,
    required this.outIndex,
    required V2Output output,
    required List<int> xOnlyPublicKey,
    required this.height,
    required this.isCoinbase,
  }) : txid = _copyBytes32(txid, 'transaction ID'),
       outputWire = Uint8List.fromList(output.encode()).asUnmodifiableView(),
       xOnlyPublicKey = _copyBytes32(xOnlyPublicKey, 'public key') {
    if (this.txid.every((byte) => byte == 0) ||
        outIndex < 0 ||
        outIndex >= maxV2Outputs ||
        height < 0 ||
        height > 0xffffffff) {
      throw const V2PaymentException('invalid previous output identity');
    }
    try {
      validatePublicKey(this.xOnlyPublicKey, allowXOnly: true);
    } on CurveException {
      throw const V2PaymentException('invalid x-only public key');
    }
    final root = branchLeaf(keyHashProgram(nativeKeyHash(this.xOnlyPublicKey)));
    final canonical = V2Output.decode(outputWire);
    if (canonical.value != output.value) {
      throw const V2PaymentException(
        'previous output value disagrees with its wire bytes',
      );
    }
    if (canonical.value <= BigInt.zero || canonical.value > _regtestMaxMoney) {
      throw const V2PaymentException('previous output amount out of range');
    }
    if (!_isSingleBranchOutput(canonical) ||
        !_equal(canonical.branches.single, root)) {
      throw const V2PaymentException(
        'previous output is not owned keyhash XPI',
      );
    }
    _value = canonical.value;
  }

  String get outpointKey => '${txidToRpcHex(txid)}:$outIndex';
}

Uint8List _copyBytes32(List<int> bytes, String field) {
  if (bytes.length != 32 || bytes.any((byte) => byte < 0 || byte > 255)) {
    throw V2PaymentException('invalid $field bytes');
  }
  return Uint8List.fromList(bytes).asUnmodifiableView();
}

/// Canonical address text and atom amount shown during payment review.
typedef V2PaymentRecipient = ({String address, BigInt amount});

/// An immutable, unsigned payment for review before the caller approves it.
///
/// [unsignedWire] has an empty signature argument per input and is unsuitable
/// for submission. [txid] is already determined (wire order). The hash of the
/// complete signed transaction is determined only after signing. The caller
/// owns approval and must revalidate the node's checkpoint, policy and coin
/// snapshot before using this plan.
final class V2PaymentPlan {
  final V2Network network;
  final Uint8List chainId;
  final int tipHeight;
  final V2FeePolicy feePolicy;
  final BigInt maxFee;
  final List<V2PaymentCoin> inputs;
  final List<V2PaymentRecipient> recipients;
  final BigInt amount;
  final BigInt fee;
  final BigInt totalDebit;
  final BigInt change;
  final Uint8List? changeBranchRoot;
  final int signedSize;
  final Uint8List unsignedWire;
  final Uint8List txid;

  V2PaymentPlan._({
    required this.network,
    required this.chainId,
    required this.tipHeight,
    required this.feePolicy,
    required this.maxFee,
    required this.inputs,
    required this.recipients,
    required this.amount,
    required this.fee,
    required this.change,
    required this.changeBranchRoot,
    required this.signedSize,
    required this.unsignedWire,
    required this.txid,
  }) : totalDebit = amount + fee;
}

/// Signed bytes and identifiers for the approved [plan]. Identifiers use wire
/// order. This result retains no signing keys.
final class V2SignedPayment {
  final V2PaymentPlan plan;
  final Uint8List wire;
  final Uint8List txhash;

  Uint8List get txid => plan.txid;

  V2SignedPayment._(this.plan, Uint8List wire, Uint8List txhash)
    : wire = wire.asUnmodifiableView(),
      txhash = txhash.asUnmodifiableView();
}

/// Prepares the exact unsigned payment using an admitted signing network,
/// explicit fee policy and maximum fee in atoms. Every supplied coin must
/// belong to the same network, be confirmed by [tipHeight], and be mature.
/// Duplicate outpoints are rejected even if their facts agree.
///
/// Coins are selected oldest first with a wire-order TxID and output index
/// tie break. Remainder below the dust threshold becomes fee only within
/// [maxFee]. The fee covers both the admitted profile's ordinary byte floor
/// and the supplied relay/virtual-size policy. A change root is required
/// even when no change output is selected.
V2PaymentPlan prepareV2Payment({
  required V2Network network,
  required List<V2PaymentCoin> coins,
  required List<V2Recipient> recipients,
  required List<int> changeBranchRoot,
  required int tipHeight,
  required V2FeePolicy policy,
  required BigInt maxFee,
}) {
  if (network != V2Network.regtest) {
    throw UnsupportedError('No admitted payment limits for ${network.name}');
  }
  final chainId = network.chainId.asUnmodifiableView();
  if (tipHeight < 0 || tipHeight > 0xffffffff) {
    throw const V2PaymentException('invalid tip height');
  }
  final checkedPolicy = V2FeePolicy(
    feePerKb: policy._feePerKb,
    dustLimit: policy._dustLimit,
    bytesPerSigCheck: policy.bytesPerSigCheck,
  );
  if (checkedPolicy.feePerKb <= BigInt.zero ||
      checkedPolicy.dustLimit <= BigInt.zero ||
      checkedPolicy.bytesPerSigCheck < 0 ||
      maxFee <= BigInt.zero ||
      maxFee.bitLength > 64) {
    throw const V2PaymentException('invalid fee policy or cap');
  }
  final changeRoot = _copyBytes32(changeBranchRoot, 'change branch root');
  final intendedRecipients = recipients.toList();
  _checkRecipientCount(intendedRecipients.length);
  final reviewRecipients = <V2PaymentRecipient>[];
  final outputs = <V2Output>[];
  var amount = BigInt.zero;
  for (final recipient in intendedRecipients) {
    final recipientAtoms = recipient.amount;
    final address = V2Address.decode(recipient.address.encode());
    _checkRecipient(address, recipientAtoms, network, checkedPolicy);
    if (recipientAtoms > _regtestMaxMoney) {
      throw const V2PaymentException('recipient amount out of range');
    }
    amount += recipientAtoms;
    if (amount > _regtestMaxMoney) {
      throw const V2PaymentException('recipient total out of range');
    }
    reviewRecipients.add((address: address.encode(), amount: recipientAtoms));
    outputs.add(V2Output.payment(recipientAtoms, address.branchRoot));
  }
  final ordered = coins.toList();
  final seen = <String>{};
  for (final coin in ordered) {
    if (coin.network != network ||
        coin.height > tipHeight ||
        (coin.isCoinbase && tipHeight - coin.height < v2CoinbaseMaturity - 1)) {
      throw const V2PaymentException(
        'coin is not mature on the selected chain',
      );
    }
    if (!seen.add(coin.outpointKey)) {
      throw const V2PaymentException('duplicate previous output');
    }
  }
  ordered.sort(_comparePaymentCoins);
  final selected = _selectPaymentCoins(
    ordered,
    (coin) => coin.value,
    amount,
    outputs.length,
    checkedPolicy,
    maxFee: maxFee,
  );
  final withChange = selected.change > BigInt.zero;
  if (withChange) outputs.add(V2Output.payment(selected.change, changeRoot));
  final tx = V2Transaction(
    inputs: [
      for (final coin in selected.coins)
        V2Input.spend(
          prevTxid: coin.txid,
          prevIndex: coin.outIndex,
          witnesses: [
            V2Witness(
              script: keyHashProgram(nativeKeyHash(coin.xOnlyPublicKey)),
              arguments: [Uint8List(0), coin.xOnlyPublicKey],
            ),
          ],
        ),
    ],
    outputs: outputs,
  );
  return V2PaymentPlan._(
    network: network,
    chainId: chainId,
    tipHeight: tipHeight,
    feePolicy: checkedPolicy,
    maxFee: maxFee,
    inputs: List.unmodifiable(selected.coins),
    recipients: List.unmodifiable(reviewRecipients),
    amount: amount,
    fee: selected.fee,
    change: selected.change,
    changeBranchRoot: withChange ? changeRoot : null,
    signedSize: v2EstimateKeyHashPaymentSize(
      tx.inputs.length,
      tx.outputs.length,
    ),
    unsignedWire: tx.encode().asUnmodifiableView(),
    txid: tx.identities(chainId).txid.asUnmodifiableView(),
  );
}

int _comparePaymentCoins(V2PaymentCoin a, V2PaymentCoin b) {
  final order = a.height.compareTo(b.height);
  if (order != 0) return order;
  for (var i = 0; i < 32; i++) {
    final order = a.txid[i].compareTo(b.txid[i]);
    if (order != 0) return order;
  }
  return a.outIndex.compareTo(b.outIndex);
}

/// Signs the reviewed plan using keys in [V2PaymentPlan.inputs] order.
/// [auxRand] must return 32 secure fresh bytes per signature. Any network or
/// key mismatch fails before invoking the randomness or signing callbacks.
V2SignedPayment signV2PaymentPlan({
  required V2PaymentPlan plan,
  required V2Network network,
  required List<V2KeyPair> keys,
  required Uint8List Function() auxRand,
}) {
  if (network != plan.network || !_equal(network.chainId, plan.chainId)) {
    throw const V2PaymentException('wrong signing network');
  }
  final signingKeys = List<V2KeyPair>.of(keys);
  if (signingKeys.length != plan.inputs.length) {
    throw const V2PaymentException('wrong signing key count');
  }
  final publicKeys = [for (final coin in plan.inputs) coin.xOnlyPublicKey];
  for (var i = 0; i < signingKeys.length; i++) {
    if (!_equal(signingKeys[i].xOnlyPublicKey, publicKeys[i])) {
      throw const V2PaymentException(
        'signing key does not match previous output',
      );
    }
  }
  final tx = V2Transaction.decode(plan.unsignedWire);
  final resolved = [
    for (final coin in plan.inputs) V2Output.decode(coin.outputWire),
  ];
  final wire = _signKeyHashPayment(
    tx,
    plan.chainId,
    resolved,
    signingKeys,
    publicKeys,
    auxRand,
    plan.signedSize,
  );
  final ids = tx.identities(plan.chainId);
  if (!_equal(plan.txid, ids.txid)) {
    throw const V2PaymentException('signed transaction does not match plan');
  }
  return V2SignedPayment._(plan, wire, ids.txhash);
}

void _checkRecipientCount(int count) {
  if (count == 0) throw const V2PaymentException('no recipients');
  if (count + 1 > maxV2Outputs) {
    throw const V2PaymentException('too many recipients');
  }
}

void _checkRecipient(
  V2Address address,
  BigInt amount,
  V2Network network,
  V2FeePolicy policy,
) {
  if (address.network != network) {
    throw const V2PaymentException('wrong network');
  }
  if (amount < policy.dustLimit) {
    throw const V2PaymentException('amount below dust limit');
  }
}

({List<T> coins, BigInt fee, BigInt change}) _selectPaymentCoins<T>(
  Iterable<T> candidates,
  BigInt Function(T) value,
  BigInt amount,
  int recipients,
  V2FeePolicy policy, {
  BigInt? maxFee,
}) {
  final selected = <T>[];
  var total = BigInt.zero;
  var exceededCap = false;
  BigInt requiredFee(int inputs, int outputs) {
    final size = v2EstimateKeyHashPaymentSize(inputs, outputs);
    final relayFee = policy.requiredFee(size, inputs);
    if (maxFee == null) return relayFee;
    final floor = _byteFee(_regtestMinFeePerKb, BigInt.from(size));
    return relayFee >= floor ? relayFee : floor;
  }

  for (final coin in candidates) {
    if (selected.length == maxV2Inputs) break;
    selected.add(coin);
    total += value(coin);
    if (maxFee != null && total > _regtestMaxMoney) {
      throw const V2PaymentException('selected input total out of range');
    }
    final n = selected.length;
    final withChange = requiredFee(n, recipients + 1);
    final remainder = total - amount;
    if (remainder >= withChange + policy.dustLimit) {
      if (maxFee != null && withChange > maxFee) {
        exceededCap = true;
        break;
      }
      return (coins: selected, fee: withChange, change: remainder - withChange);
    }
    final without = requiredFee(n, recipients);
    if (maxFee != null && without > maxFee) {
      exceededCap = true;
      break;
    }
    if (remainder >= without) {
      if (maxFee == null || remainder <= maxFee) {
        return (coins: selected, fee: remainder, change: BigInt.zero);
      }
      exceededCap = true;
    }
  }
  throw V2PaymentException(
    exceededCap ? 'fee exceeds cap' : 'insufficient funds',
  );
}

Uint8List _signKeyHashPayment(
  V2Transaction tx,
  Uint8List chainId,
  List<V2Output> resolved,
  List<V2KeyPair> keys,
  List<Uint8List> publicKeys,
  Uint8List Function() auxRand,
  int signedSize,
) {
  final messages = [
    for (var i = 0; i < keys.length; i++)
      v2SignatureMessage(
        tx: tx,
        chainId: chainId,
        coins: resolved,
        inputIndex: i,
        witnessIndex: 0,
      ),
  ];
  for (var i = 0; i < keys.length; i++) {
    final aux = auxRand();
    if (aux.length != 32) throw ArgumentError('auxRand must return 32 bytes');
    final message = messages[i].asUnmodifiableView();
    final sig = Uint8List.fromList(keys[i].sign(message, auxRand: aux));
    if (sig.length != 64 || !verifyV2Signature(sig, message, publicKeys[i])) {
      throw const V2PaymentException('signature self-check failed');
    }
    tx.inputs[i].witnesses[0].arguments[0] = sig;
  }
  final wire = tx.encode();
  if (wire.length != signedSize) {
    throw const V2PaymentException('size estimate mismatch');
  }
  return wire;
}

/// Selects coins (oldest first), adds change when it is at least the dust
/// limit, signs every input in full mode and checks each signature.
///
/// [auxRand] is called once per signature and must return 32 fresh bytes
/// from a secure random source. This combined API may use pending ordinary
/// coins; use [prepareV2Payment] for an independently reviewable plan.
V2BuiltTransaction buildV2Payment({
  required V2Network network,
  required List<V2SpendableCoin> coins,
  required List<V2Recipient> recipients,
  required List<int> changeBranchRoot,
  required int tipHeight,
  required Uint8List Function() auxRand,
  V2FeePolicy policy = V2FeePolicy.recommended,
}) {
  _checkRecipientCount(recipients.length);
  var amount = BigInt.zero;
  for (final r in recipients) {
    _checkRecipient(r.address, r.amount, network, policy);
    amount += r.amount;
  }
  final candidates = coins.where((c) => c.isSpendableAt(tipHeight)).toList()
    ..sort((a, b) => (a.height ?? 1 << 30).compareTo(b.height ?? 1 << 30));
  final seen = <String>{};
  final selected = _selectPaymentCoins(
    candidates.where((coin) => seen.add(coin.outpointKey)),
    (coin) => coin.output.value,
    amount,
    recipients.length,
    policy,
  );
  final withChange = selected.change > BigInt.zero;
  final outputs = [
    for (final r in recipients)
      V2Output.payment(r.amount, r.address.branchRoot),
    if (withChange) V2Output.payment(selected.change, changeBranchRoot),
  ];
  final tx = V2Transaction(
    inputs: [
      for (final coin in selected.coins)
        V2Input.spend(
          prevTxid: coin.txid,
          prevIndex: coin.outIndex,
          witnesses: [coin.key.unsignedWitness()],
        ),
    ],
    outputs: outputs,
  );
  final chainId = network.chainId;
  final keys = [for (final coin in selected.coins) coin.key];
  final wire = _signKeyHashPayment(
    tx,
    chainId,
    [for (final coin in selected.coins) coin.output],
    keys,
    [for (final key in keys) key.xOnlyPublicKey],
    auxRand,
    v2EstimateKeyHashPaymentSize(keys.length, outputs.length),
  );
  return V2BuiltTransaction(
    tx,
    wire,
    tx.identities(chainId).txid,
    selected.fee,
    selected.coins,
    withChange ? outputs.last : null,
  );
}
