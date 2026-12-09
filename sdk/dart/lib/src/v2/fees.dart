/// Fee floors for planned transactions (C14a, C14b, C14c and P05): exact port
/// of `tools/lotus-compiler/src/fees.ts`.
library;

import 'dart:math' as math;

/// C16a: `MAX_MONEY = 2^62` atoms bounds every amount, native or token.
final BigInt maxMoney = BigInt.one << 62;

final BigInt _u64Max = (BigInt.one << 64) - BigInt.one;
final BigInt _defaultMaxFeeMultiple = BigInt.from(10);

/// Default `maxFeeAtoms` multiplier (10x `requiredFeeAtoms`).
BigInt get defaultMaxFeeMultiple => _defaultMaxFeeMultiple;

/// Validates C16a `MoneyRange` (`0 <= value <= 2^62`).
void assertMoneyRange(BigInt value, String what) {
  if (value.isNegative || value > maxMoney) {
    throw ArgumentError('$what $value is outside MoneyRange 0..2^62 (C16a)');
  }
}

/// P05's approved cost schedule (2026-11-18).
class CostSchedule {
  final BigInt wireByteCu;
  final BigInt txKneeShift;
  final BigInt emaMin;
  final BigInt linearShift;
  final BigInt quadShift;

  const CostSchedule({
    required this.wireByteCu,
    required this.txKneeShift,
    required this.emaMin,
    required this.linearShift,
    required this.quadShift,
  });
}

final CostSchedule approvedCostSchedule = CostSchedule(
  wireByteCu: BigInt.from(2),
  txKneeShift: BigInt.from(18),
  emaMin: BigInt.one << 34,
  linearShift: BigInt.from(32),
  quadShift: BigInt.from(32),
);

/// Chain-dependent parameters for C14a, C14b, C14c and P05 fee floors.
class FeeParameters extends CostSchedule {
  final BigInt minFeePerKb;
  final BigInt dustLimitAtoms;
  final BigInt genesisTail;
  final BigInt genesisWork;
  final BigInt byteIndexSubsidy;
  final BigInt byteIndexWork;
  final BigInt blockSubsidy;
  final BigInt parentWork;
  final BigInt ema;
  final BigInt? blockCostCu;

  const FeeParameters({
    required super.wireByteCu,
    required super.txKneeShift,
    required super.emaMin,
    required super.linearShift,
    required super.quadShift,
    required this.minFeePerKb,
    required this.dustLimitAtoms,
    required this.genesisTail,
    required this.genesisWork,
    required this.byteIndexSubsidy,
    required this.byteIndexWork,
    required this.blockSubsidy,
    required this.parentWork,
    required this.ema,
    this.blockCostCu,
  });

  FeeParameters copyWith({
    BigInt? wireByteCu,
    BigInt? txKneeShift,
    BigInt? emaMin,
    BigInt? linearShift,
    BigInt? quadShift,
    BigInt? minFeePerKb,
    BigInt? dustLimitAtoms,
    BigInt? genesisTail,
    BigInt? genesisWork,
    BigInt? byteIndexSubsidy,
    BigInt? byteIndexWork,
    BigInt? blockSubsidy,
    BigInt? parentWork,
    BigInt? ema,
    BigInt? blockCostCu,
    bool clearBlockCostCu = false,
  }) => FeeParameters(
    wireByteCu: wireByteCu ?? this.wireByteCu,
    txKneeShift: txKneeShift ?? this.txKneeShift,
    emaMin: emaMin ?? this.emaMin,
    linearShift: linearShift ?? this.linearShift,
    quadShift: quadShift ?? this.quadShift,
    minFeePerKb: minFeePerKb ?? this.minFeePerKb,
    dustLimitAtoms: dustLimitAtoms ?? this.dustLimitAtoms,
    genesisTail: genesisTail ?? this.genesisTail,
    genesisWork: genesisWork ?? this.genesisWork,
    byteIndexSubsidy: byteIndexSubsidy ?? this.byteIndexSubsidy,
    byteIndexWork: byteIndexWork ?? this.byteIndexWork,
    blockSubsidy: blockSubsidy ?? this.blockSubsidy,
    parentWork: parentWork ?? this.parentWork,
    ema: ema ?? this.ema,
    blockCostCu: clearBlockCostCu ? null : (blockCostCu ?? this.blockCostCu),
  );
}

/// Spec values at the calibration point (`MIN_FEE_PER_KB = 1000`,
/// `DUST_LIMIT = 546`, approved schedule, both indices 1, `ema = 0`).
final FeeParameters specFeeParameters = FeeParameters(
  wireByteCu: approvedCostSchedule.wireByteCu,
  txKneeShift: approvedCostSchedule.txKneeShift,
  emaMin: approvedCostSchedule.emaMin,
  linearShift: approvedCostSchedule.linearShift,
  quadShift: approvedCostSchedule.quadShift,
  minFeePerKb: BigInt.from(1000),
  dustLimitAtoms: BigInt.from(546),
  genesisTail: BigInt.one,
  genesisWork: BigInt.one,
  byteIndexSubsidy: BigInt.one,
  byteIndexWork: BigInt.one,
  blockSubsidy: BigInt.one,
  parentWork: BigInt.one,
  ema: BigInt.zero,
);

/// How the required fee is computed.
enum FeeRule {
  cuShare('cu-share'),
  consensus('consensus');

  const FeeRule(this.wireName);
  final String wireName;

  static FeeRule parse(String value) => switch (value) {
    'cu-share' => FeeRule.cuShare,
    'consensus' => FeeRule.consensus,
    _ => throw ArgumentError('fee rule must be cu-share or consensus'),
  };
}

/// Fee policy attached to a `TransactionIntent`.
class FeePolicy {
  final FeeParameters parameters;
  final FeeRule rule;
  final BigInt? maxFeeAtoms;
  final Map<String, BigInt>? invocationCu;

  const FeePolicy({
    required this.parameters,
    this.rule = FeeRule.cuShare,
    this.maxFeeAtoms,
    this.invocationCu,
  });
}

void _nonnegative(BigInt value, String name) {
  if (value.isNegative) {
    throw ArgumentError('fee parameter $name must be a nonnegative bigint');
  }
}

void assertFeeParameters(FeeParameters p) {
  _nonnegative(p.wireByteCu, 'wireByteCu');
  _nonnegative(p.txKneeShift, 'txKneeShift');
  _nonnegative(p.emaMin, 'emaMin');
  _nonnegative(p.linearShift, 'linearShift');
  _nonnegative(p.quadShift, 'quadShift');
  _nonnegative(p.minFeePerKb, 'minFeePerKb');
  _nonnegative(p.dustLimitAtoms, 'dustLimitAtoms');
  _nonnegative(p.genesisTail, 'genesisTail');
  _nonnegative(p.genesisWork, 'genesisWork');
  _nonnegative(p.byteIndexSubsidy, 'byteIndexSubsidy');
  _nonnegative(p.byteIndexWork, 'byteIndexWork');
  _nonnegative(p.blockSubsidy, 'blockSubsidy');
  _nonnegative(p.parentWork, 'parentWork');
  _nonnegative(p.ema, 'ema');
  if (p.blockCostCu != null) _nonnegative(p.blockCostCu!, 'blockCostCu');

  for (final entry in [
    ('genesisTail', p.genesisTail),
    ('genesisWork', p.genesisWork),
    ('byteIndexWork', p.byteIndexWork),
    ('parentWork', p.parentWork),
    ('emaMin', p.emaMin),
    ('wireByteCu', p.wireByteCu),
  ]) {
    if (entry.$2 == BigInt.zero) {
      throw ArgumentError('fee parameter ${entry.$1} must be positive');
    }
  }
  if (p.dustLimitAtoms > maxMoney) {
    throw ArgumentError('fee parameter dustLimitAtoms exceeds MAX_MONEY');
  }
  final maxShift = BigInt.from(255);
  for (final entry in [
    ('txKneeShift', p.txKneeShift),
    ('linearShift', p.linearShift),
    ('quadShift', p.quadShift),
  ]) {
    if (entry.$2 > maxShift) {
      throw ArgumentError('fee parameter ${entry.$1} is not a shift');
    }
  }
}

final RegExp _invocationCuKeyRe = RegExp(
  r'^(0|[1-9][0-9]*):(0|[1-9][0-9]*)$',
);

void assertFeePolicy(FeePolicy policy) {
  assertFeeParameters(policy.parameters);
  final cuMap = policy.invocationCu;
  if (cuMap != null) {
    for (final e in cuMap.entries) {
      if (!_invocationCuKeyRe.hasMatch(e.key)) {
        throw ArgumentError('invocationCu key ${e.key} is not input:witness');
      }
      _nonnegative(e.value, 'invocationCu[${e.key}]');
    }
  }
  if (policy.maxFeeAtoms != null) {
    _nonnegative(policy.maxFeeAtoms!, 'maxFeeAtoms');
  }
}

/// Exact integer floor square root for arbitrary-precision [BigInt].
BigInt isqrt(BigInt n) {
  if (n.isNegative) throw ArgumentError('isqrt of a negative value');
  if (n < BigInt.two) return n;
  var x = BigInt.one << ((n.bitLength + 1) >> 1);
  while (true) {
    final y = (x + n ~/ x) >> 1;
    if (y >= x) return x;
    x = y;
  }
}

BigInt _ceilSqrt(BigInt n) {
  final r = isqrt(n);
  return r * r < n ? r + BigInt.one : r;
}

BigInt _radicand(
  BigInt v,
  BigInt subsidy,
  BigInt work,
  FeeParameters p,
) => ((v * v * subsidy * p.genesisWork) ~/ work) ~/ p.genesisTail;

/// C14b `ByteFee(b) = ceil(MIN_FEE_PER_KB * b / 1000)`.
BigInt byteFee(int size, FeeParameters p) {
  if (size < 0) throw ArgumentError('byte count must be nonnegative');
  return (p.minFeePerKb * BigInt.from(size) + BigInt.from(999)) ~/
      BigInt.from(1000);
}

/// C14b `IndexedByteFee = ceil(sqrt(floor(ByteFee(b)^2 * I_sub)))`.
BigInt indexedByteFee(int size, FeeParameters p) =>
    _ceilSqrt(_radicand(byteFee(size, p), p.byteIndexSubsidy, p.byteIndexWork, p));

/// C14a: `2 * DUST_LIMIT` per token-bearing output created.
BigInt tokenOutputBurn(int tokenOutputs, FeeParameters p) =>
    BigInt.two * p.dustLimitAtoms * BigInt.from(tokenOutputs);

/// `C_tx = L + ((L * L) >> S_tx_knee)`.
BigInt transactionCost(BigInt linear, CostSchedule p) {
  if (linear.isNegative || linear > _u64Max) {
    throw ArgumentError('linear cost out of u64 range');
  }
  final c = linear + ((linear * linear) >> p.txKneeShift.toInt());
  if (c > _u64Max) {
    throw ArgumentError('transaction cost exceeds u64');
  }
  return c;
}

/// P05 `Q = max(C^2 >> S_quad, floor(S * e^2 / E_min^2))`, `e = max(0, C - E_min)`.
BigInt concentration(BigInt cost, FeeParameters p, {bool up = false}) {
  BigInt div(BigInt a, BigInt b) => up ? (a + b - BigInt.one) ~/ b : a ~/ b;
  final excess = cost > p.emaMin ? cost - p.emaMin : BigInt.zero;
  final fixed = div(cost * cost, BigInt.one << p.quadShift.toInt());
  final counted = div(p.blockSubsidy * excess * excess, p.emaMin * p.emaMin);
  return fixed > counted ? fixed : counted;
}

/// P05 transaction cu share in atoms.
BigInt cuShareAtoms(BigInt costCu, FeeParameters p) {
  final m = p.ema > p.emaMin ? p.ema : p.emaMin;
  final shift = BigInt.one << p.linearShift.toInt();
  final linear = (costCu * m + shift - BigInt.one) ~/ shift;
  final indexed = _ceilSqrt(_radicand(linear, p.blockSubsidy, p.parentWork, p));
  final block = p.blockCostCu ?? BigInt.zero;
  final after = block + costCu;
  return BigInt.two *
      (indexed +
          concentration(after, p, up: true) -
          concentration(block, p, up: false));
}

// ---------------------------------------------------------------------------
// L(tx): outer (non-VM) weights of the approved schedule.

final BigInt _wHashBlock = BigInt.one;
final BigInt _wInvocationBase = BigInt.from(6);
final BigInt _wCoinRead = BigInt.from(64);
final BigInt _wCoinByte = BigInt.one;
final BigInt _wKeyRead = BigInt.from(64);
final BigInt _wKeyLevels = BigInt.from(27);
final BigInt _wPathMatch = BigInt.two;
final BigInt _wAssetRecord = BigInt.one;
final BigInt _wMintLookup = BigInt.two;

class CostShapeWitness {
  final int scriptBytes;
  final int siblings;
  final BigInt vmCu;
  const CostShapeWitness({
    required this.scriptBytes,
    required this.siblings,
    required this.vmCu,
  });
}

sealed class CostShapeInput {
  final int coreBytes;
  final int fullBytes;
  final List<CostShapeWitness> witnesses;
  const CostShapeInput({
    required this.coreBytes,
    required this.fullBytes,
    required this.witnesses,
  });
}

final class CostShapeSpendInput extends CostShapeInput {
  final int coinOutputBytes;
  const CostShapeSpendInput({
    required super.coreBytes,
    required super.fullBytes,
    required this.coinOutputBytes,
    required super.witnesses,
  });
}

final class CostShapeMintInput extends CostShapeInput {
  const CostShapeMintInput({
    required super.coreBytes,
    required super.fullBytes,
    required super.witnesses,
  });
}

class CostShapeOutput {
  final int bytes;
  final bool burn;
  const CostShapeOutput({required this.bytes, required this.burn});
}

class CostShape {
  final int wireBytes;
  final List<CostShapeInput> inputs;
  final List<CostShapeOutput> outputs;
  const CostShape({
    required this.wireBytes,
    required this.inputs,
    required this.outputs,
  });
}

int _csLen(int n) => n < 253
    ? 1
    : n <= 0xffff
    ? 3
    : n <= 0xffffffff
    ? 5
    : 9;

BigInt _hashCu(int n) => _wHashBlock * BigInt.from((n + 64 + 63) ~/ 64);

int _coinLength(int n) => 32 + 4 + _csLen(n) + n + 8 + 8 + 1 + 1 + 8 + 8;

BigInt _stateKey(int coin) =>
    _hashCu(36) +
    _hashCu(33 + _csLen(coin) + coin) +
    _wKeyLevels * _hashCu(67) +
    _wKeyRead;

/// `L(tx)` for an ordinary transaction.
BigInt linearCost(CostShape shape, CostSchedule p) {
  var total = p.wireByteCu * BigInt.from(shape.wireBytes) + BigInt.two * _hashCu(112);
  var spends = 0;
  for (final input in shape.inputs) {
    total += _hashCu(input.coreBytes) + _hashCu(input.fullBytes);
    for (final witness in input.witnesses) {
      total +=
          witness.vmCu +
          _wInvocationBase +
          _hashCu(1 + _csLen(witness.scriptBytes) + witness.scriptBytes) +
          BigInt.from(witness.siblings) * _hashCu(65);
    }
    switch (input) {
      case CostShapeSpendInput(:final coinOutputBytes):
        spends++;
        final coin = _coinLength(coinOutputBytes);
        total += _wCoinRead + _wCoinByte * BigInt.from(coin);
        total +=
            _hashCu(_csLen(coinOutputBytes) + coinOutputBytes) +
            _hashCu(input.coreBytes + _csLen(coinOutputBytes) + coinOutputBytes);
        total += _wPathMatch + _stateKey(coin);
      case CostShapeMintInput():
        total += _hashCu(0) + _wMintLookup;
    }
  }
  total +=
      (BigInt.from(6) * BigInt.from(math.max(shape.inputs.length, 1)) +
          BigInt.two * BigInt.from(math.max(shape.outputs.length, 1))) *
      _hashCu(66);
  for (final output in shape.outputs) {
    total += _hashCu(_csLen(output.bytes) + output.bytes);
    if (!output.burn) total += _stateKey(_coinLength(output.bytes));
  }
  total +=
      _wAssetRecord *
      BigInt.from(shape.inputs.length + shape.outputs.length + spends);
  if (total > _u64Max) {
    throw ArgumentError('transaction linear cost exceeds u64');
  }
  return total;
}

/// Complete fee breakdown computed for a transaction shape.
class FeeRequirement {
  final int wireBytes;
  final BigInt linearCostCu;
  final BigInt transactionCostCu;
  final BigInt byteFeeAtoms;
  final BigInt tokenOutputBurnAtoms;
  final BigInt cuShareAtoms;
  final BigInt minimumFeeAtoms;
  final BigInt requiredFeeAtoms;
  final BigInt maxFeeAtoms;
  final FeeRule rule;

  const FeeRequirement({
    required this.wireBytes,
    required this.linearCostCu,
    required this.transactionCostCu,
    required this.byteFeeAtoms,
    required this.tokenOutputBurnAtoms,
    required this.cuShareAtoms,
    required this.minimumFeeAtoms,
    required this.requiredFeeAtoms,
    required this.maxFeeAtoms,
    required this.rule,
  });
}

FeeRequirement feeRequirement(
  CostShape shape,
  int tokenOutputs,
  FeePolicy policy,
) {
  assertFeePolicy(policy);
  final p = policy.parameters;
  final rule = policy.rule;
  final linearCostCu = linearCost(shape, p);
  final transactionCostCu = transactionCost(linearCostCu, p);
  final byte = indexedByteFee(shape.wireBytes, p);
  final burn = tokenOutputBurn(tokenOutputs, p);
  final share = cuShareAtoms(transactionCostCu, p);
  final minimumFeeAtoms = byte > burn ? byte : burn;
  final withShare = burn + share;
  final requiredFeeAtoms = rule == FeeRule.consensus
      ? minimumFeeAtoms
      : (withShare > minimumFeeAtoms ? withShare : minimumFeeAtoms);
  final maxFeeAtoms =
      policy.maxFeeAtoms ?? defaultMaxFeeMultiple * requiredFeeAtoms;
  return FeeRequirement(
    wireBytes: shape.wireBytes,
    linearCostCu: linearCostCu,
    transactionCostCu: transactionCostCu,
    byteFeeAtoms: byte,
    tokenOutputBurnAtoms: burn,
    cuShareAtoms: share,
    minimumFeeAtoms: minimumFeeAtoms,
    requiredFeeAtoms: requiredFeeAtoms,
    maxFeeAtoms: maxFeeAtoms,
    rule: rule,
  );
}
