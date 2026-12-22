/// Transaction cost and fees at the rates published for one chain tip.
library;

final BigInt maxMoney = BigInt.one << 62;
final BigInt defaultMaxFeeMultiple = BigInt.from(100);

/// Wire bytes of one read input (input kind 05). A read pays for itself by
/// these bytes (2 cu each, 82 cu) and nothing else: it runs no script, so it
/// adds no script charge, and it spends nothing, so it earns no dust discount.
const int readInputBytes = 41;

final BigInt _unitsPerRate = BigInt.from(1000);
final BigInt _percent = BigInt.from(100);

void assertMoneyRange(BigInt value, String what) {
  if (value.isNegative || value > maxMoney) {
    throw ArgumentError('$what $value is outside MoneyRange 0..2^62 (C16a)');
  }
}

class FeeParameters {
  final BigInt relayAtomsPerKcu;
  final BigInt floorAtomsPerKcu;
  final BigInt dustLimitAtoms;

  const FeeParameters({
    required this.relayAtomsPerKcu,
    required this.floorAtomsPerKcu,
    required this.dustLimitAtoms,
  });

  FeeParameters copyWith({BigInt? dustLimitAtoms}) => FeeParameters(
    relayAtomsPerKcu: relayAtomsPerKcu,
    floorAtomsPerKcu: floorAtomsPerKcu,
    dustLimitAtoms: dustLimitAtoms ?? this.dustLimitAtoms,
  );
}

class FeePolicy {
  final FeeParameters parameters;
  final BigInt? maxFeeAtoms;
  final Map<String, BigInt>? invocationCu;

  const FeePolicy({
    required this.parameters,
    this.maxFeeAtoms,
    this.invocationCu,
  });
}

BigInt _ceilDivide(BigInt numerator, BigInt denominator) =>
    (numerator + denominator - BigInt.one) ~/ denominator;

BigInt transactionCost(int wireBytes, Iterable<BigInt> scriptCosts) {
  if (wireBytes < 0) throw ArgumentError('negative transaction byte count');
  var cost = BigInt.from(wireBytes) * BigInt.two;
  for (final charge in scriptCosts) {
    if (charge.isNegative) throw ArgumentError('negative script cost');
    cost += charge;
  }
  if (cost >= BigInt.one << 64) {
    throw ArgumentError('transaction cost exceeds u64');
  }
  return cost;
}

typedef RelayFee = ({
  BigInt tokenOutputBurnAtoms,
  BigInt costFeeAtoms,
  BigInt floorFeeAtoms,
  BigInt removalDiscountAtoms,
  BigInt minimumFeeAtoms,
});

RelayFee relayFee(
  BigInt cost,
  int tokenOutputs,
  int coinsSpent,
  int coinsCreated,
  FeeParameters rates,
) {
  if (rates.relayAtomsPerKcu <= BigInt.zero ||
      rates.floorAtomsPerKcu <= BigInt.zero ||
      rates.dustLimitAtoms <= BigInt.zero) {
    throw ArgumentError('fee rates and dust limit must be positive');
  }
  if (cost.isNegative ||
      cost >= BigInt.one << 64 ||
      tokenOutputs < 0 ||
      coinsSpent < 0 ||
      coinsCreated < 0) {
    throw ArgumentError('invalid cost or coin count');
  }
  final tokenBurn =
      BigInt.two * rates.dustLimitAtoms * BigInt.from(tokenOutputs);
  final costFee = _ceilDivide(cost * rates.relayAtomsPerKcu, _unitsPerRate);
  final floorFee = _ceilDivide(cost * rates.floorAtomsPerKcu, _unitsPerRate);
  final removed = (coinsSpent - coinsCreated).clamp(0, coinsSpent);
  final discounted = costFee - rates.dustLimitAtoms * BigInt.from(removed);
  final afterDiscount = discounted > floorFee ? discounted : floorFee;
  return (
    tokenOutputBurnAtoms: tokenBurn,
    costFeeAtoms: costFee,
    floorFeeAtoms: floorFee,
    removalDiscountAtoms: costFee - afterDiscount,
    minimumFeeAtoms: tokenBurn + afterDiscount,
  );
}

class FeeFloor {
  final BigInt numerator;
  final BigInt denominator;

  const FeeFloor(this.numerator, this.denominator);

  BigInt get ratePerKcu => _ceilDivide(_unitsPerRate * numerator, denominator);

  BigInt fee(BigInt cost) => _ceilDivide(cost * numerator, denominator);
}

FeeFloor feeFloor(
  BigInt blockSizeLimit,
  BigInt subsidy,
  BigInt baseRate,
  BigInt blockCost,
) {
  if (blockSizeLimit <= BigInt.zero ||
      subsidy.isNegative ||
      baseRate.isNegative ||
      blockCost.isNegative) {
    throw ArgumentError('invalid fee floor parameters');
  }
  final capacityPower = (BigInt.two * blockSizeLimit).pow(10);
  return FeeFloor(
    baseRate * capacityPower + BigInt.from(2000) * subsidy * blockCost.pow(9),
    _unitsPerRate * capacityPower,
  );
}

class FeeRequirement {
  final int wireBytes;
  final BigInt transactionCostCu;
  final RelayFee relay;
  final BigInt requiredFeeAtoms;
  final BigInt maxFeeAtoms;

  const FeeRequirement({
    required this.wireBytes,
    required this.transactionCostCu,
    required this.relay,
    required this.requiredFeeAtoms,
    required this.maxFeeAtoms,
  });

  BigInt get minimumFeeAtoms => relay.minimumFeeAtoms;
  BigInt get tokenOutputBurnAtoms => relay.tokenOutputBurnAtoms;
}

FeeRequirement feeRequirement({
  required int wireBytes,
  required Iterable<BigInt> scriptCosts,
  required int tokenOutputs,
  required int coinsSpent,
  required int coinsCreated,
  required FeePolicy policy,
}) {
  if (policy.maxFeeAtoms?.isNegative == true) {
    throw ArgumentError('maximum fee must be nonnegative');
  }
  final invocationKey = RegExp(r'^(0|[1-9][0-9]*):(0|[1-9][0-9]*)$');
  for (final key in policy.invocationCu?.keys ?? const <String>[]) {
    if (!invocationKey.hasMatch(key)) {
      throw ArgumentError('invocation cost key $key is not input:witness');
    }
  }
  final cost = transactionCost(wireBytes, scriptCosts);
  final relay = relayFee(
    cost,
    tokenOutputs,
    coinsSpent,
    coinsCreated,
    policy.parameters,
  );
  final margin =
      BigInt.two *
      _ceilDivide(policy.parameters.dustLimitAtoms, _percent) *
      BigInt.from(tokenOutputs);
  return FeeRequirement(
    wireBytes: wireBytes,
    transactionCostCu: cost,
    relay: relay,
    requiredFeeAtoms: relay.minimumFeeAtoms + margin,
    maxFeeAtoms:
        policy.maxFeeAtoms ?? defaultMaxFeeMultiple * relay.minimumFeeAtoms,
  );
}
