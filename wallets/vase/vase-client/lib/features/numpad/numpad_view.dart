import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/avu/avu_rate_service.dart';
import 'package:vase/features/numpad/numpad.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/utils/currency.dart';

class NumpadView extends HookWidget {
  const NumpadView({
    super.key,
    this.onDoneTap,
    this.onAmountDone,
    this.requireBalance = true,
    this.avuRateService,
  });

  final Function? onDoneTap;
  final ValueChanged<BigInt>? onAmountDone;
  final bool requireBalance;
  final AvuRateService? avuRateService;

  @override
  Widget build(BuildContext context) {
    final walletBalance = context.select<WalletModel, BigInt?>(
      (model) => model.balance?.balance,
    );
    final walletError = context.select<WalletModel, dynamic>(
      (model) => model.balance?.error,
    );
    final controller = useAnimationController(
      duration: const Duration(milliseconds: 200),
    );
    final finishing = useState(false);
    final unit = useState<AmountUnit>(AmountUnit.xpi);
    final providedRateService =
        avuRateService ?? Provider.of<AvuRateService?>(context, listen: false);
    final ownedRateService = useMemoized<AvuRateService?>(
      () => providedRateService == null ? AvuRateService() : null,
      [providedRateService],
    );
    useEffect(() {
      return () {
        ownedRateService?.dispose();
      };
    }, [ownedRateService]);
    final rateService = providedRateService ?? ownedRateService!;
    useListenable(rateService);
    useEffect(() {
      if (rateService.current == null) {
        rateService.loadCached().then((_) => rateService.refresh());
      } else if (rateService.isStale) {
        rateService.refresh();
      }
      return null;
    }, [rateService]);
    final activeRate = rateService.current;
    final rateIsStale = rateService.isStale;
    final height = MediaQuery.of(context).size.height;
    final width = MediaQuery.of(context).size.width;
    final scaleFactor = MediaQuery.textScalerOf(context).scale(1);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
      child: Column(
        children: [
          Expanded(
            child: Consumer<NumpadModel>(
              builder: (context, numpadModel, widget) {
                final stack = numpadModel.stackDisplay;
                return AnimatedBuilder(
                  animation: controller,
                  builder: (context, child) {
                    return Transform.translate(
                      offset: Offset(10 * sin(controller.value * 5 * pi), 0),
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          if (stack.isNotEmpty)
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                                vertical: 4,
                              ),
                              margin: const EdgeInsets.only(bottom: 4),
                              decoration: BoxDecoration(
                                color: LotusTokens.darkSurfaceSubtle,
                                borderRadius: BorderRadius.circular(
                                  LotusTokens.radiusPill,
                                ),
                                border: Border.all(
                                  color: LotusTokens.darkBorderDefault,
                                ),
                              ),
                              child: SingleChildScrollView(
                                scrollDirection: Axis.horizontal,
                                reverse: true,
                                child: Text(
                                  'STACK: ${stack.join('  ·  ')}',
                                  key: const ValueKey('calculator-stack'),
                                  style: const TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.w600,
                                    color: LotusTokens.darkInkSecondary,
                                    letterSpacing: 0.4,
                                  ),
                                ),
                              ),
                            ),
                          Flexible(
                            child: SingleChildScrollView(
                              scrollDirection: Axis.horizontal,
                              reverse: true,
                              child: Text(
                                numpadModel.expression,
                                key: const ValueKey('calculator-expression'),
                                style: const TextStyle(
                                  fontSize: 20,
                                  color: LotusTokens.darkInkMuted,
                                ),
                              ),
                            ),
                          ),
                          Expanded(
                            flex: 3,
                            child: FittedBox(
                              fit: BoxFit.scaleDown,
                              child: Text(
                                unit.value == AmountUnit.xpi
                                    ? '${numpadModel.value} XPI'
                                    : '\$${numpadModel.value} USD',
                                key: const ValueKey('calculator-result'),
                                style: const TextStyle(
                                  fontSize: 60,
                                  fontWeight: FontWeight.w700,
                                  color: LotusTokens.darkInkPrimary,
                                ),
                              ),
                            ),
                          ),
                          _ConvertedEquivalentRow(
                            numpadModel: numpadModel,
                            unit: unit.value,
                            rate: activeRate,
                            isStale: rateIsStale,
                          ),
                          // Reserve the same flex slot for validation in every
                          // editing state so amount entry never jumps on errors.
                          Expanded(
                            child: Semantics(
                              liveRegion: true,
                              child: Center(
                                child: FittedBox(
                                  fit: BoxFit.scaleDown,
                                  child: Text(
                                    numpadModel.error ?? '',
                                    key: const ValueKey('calculator-error'),
                                    style: const TextStyle(
                                      color: LotusTokens.darkSemanticDanger,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    );
                  },
                );
              },
            ),
          ),
          const SizedBox(height: 8),
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: height * 0.64),
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: Column(
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      _UnitTogglePill(
                        unit: unit.value,
                        onToggle: () {
                          HapticFeedback.selectionClick();
                          unit.value = unit.value == AmountUnit.xpi
                              ? AmountUnit.usd
                              : AmountUnit.xpi;
                        },
                      ),
                      const SizedBox(width: 8),
                      Container(
                        constraints: BoxConstraints(
                          minHeight: 36 * scaleFactor,
                        ),
                        width: 200,
                        child: TextButton(
                      style: TextButton.styleFrom(
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(
                            LotusTokens.radiusPill,
                          ),
                          side: const BorderSide(
                            color: LotusTokens.darkBorderDefault,
                          ),
                        ),
                        foregroundColor: LotusTokens.darkInkPrimary,
                        backgroundColor: LotusTokens.darkSurfacePaper,
                        padding: const EdgeInsets.symmetric(
                          vertical: 8,
                          horizontal: 16,
                        ),
                      ),
                      onPressed: walletError != null
                          ? () {
                              HapticFeedback.lightImpact();
                              final walletModel = context.read<WalletModel>();
                              walletModel.resetBalance();
                              walletModel.updateWallet();
                            }
                          : null,
                      child: walletBalance == null && walletError == null
                          ? SizedBox(
                              height: 16 * scaleFactor,
                              width: 16 * scaleFactor,
                              child: const CircularProgressIndicator(
                                strokeWidth: 2,
                              ),
                            )
                          : walletBalance == null
                          ? FittedBox(
                              child: Row(
                                children: [
                                  Text(
                                    '${walletError ?? 'Error fetching balance'}',
                                    textAlign: TextAlign.center,
                                    style: const TextStyle(
                                      fontSize: 15,
                                      color: LotusTokens.darkInkPrimary,
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  const Icon(Icons.replay, size: 16),
                                ],
                              ),
                            )
                          : Text(
                              formatAmount(
                                amount: walletBalance,
                                maximumFractionDigits: 2,
                              ),
                              textAlign: TextAlign.center,
                              style: const TextStyle(
                                fontSize: 15,
                                fontWeight: FontWeight.w600,
                                color: LotusTokens.darkInkPrimary,
                              ),
                            ),
                    ),
                  ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  SizedBox(
                    width: width - 32,
                    child: NumpadWidget(controller: controller),
                  ),
                  const SizedBox(height: 20),
                  if (onDoneTap != null || onAmountDone != null)
                    SizedBox(
                      width: min(width - 32, 240),
                      child: ElevatedButton(
                        style: ElevatedButton.styleFrom(
                          elevation: 0,
                          backgroundColor: LotusTokens.darkAccentPrimary,
                          foregroundColor: LotusTokens.darkInkOnAccent,
                          padding: const EdgeInsets.symmetric(vertical: 15),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                          ),
                        ),
                        child: const Text(
                          'Done',
                          style: TextStyle(
                            color: LotusTokens.darkInkOnAccent,
                            fontSize: 16,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        onPressed: () async {
                          if (finishing.value) return;
                          finishing.value = true;
                          final amount = resolveNumpadAmountAtoms(
                            context.read<NumpadModel>(),
                            unit.value,
                            activeRate,
                          );
                          if (await isValid(
                            context,
                            controller,
                            requireBalance: requireBalance,
                            transfer: false,
                            resolvedAmount: amount,
                          )) {
                            HapticFeedback.lightImpact();
                            if (!context.mounted || amount == null) return;
                            if (onAmountDone != null) {
                              onAmountDone!(amount);
                            } else {
                              context.read<SendModel>().setAmount(amount);
                              onDoneTap?.call();
                            }
                          } else if (context.mounted) {
                            finishing.value = false;
                          }
                        },
                      ),
                    )
                  else
                    SizedBox(
                      width: width - 32,
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Expanded(
                            child: ElevatedButton(
                              style: ElevatedButton.styleFrom(
                                elevation: 0,
                                backgroundColor: LotusTokens.darkSurfaceElevated,
                                foregroundColor: LotusTokens.darkInkPrimary,
                                padding: const EdgeInsets.symmetric(
                                  vertical: 15,
                                ),
                                shape: RoundedRectangleBorder(
                                  borderRadius: BorderRadius.circular(
                                    LotusTokens.radiusPill,
                                  ),
                                  side: const BorderSide(
                                    color: LotusTokens.darkBorderDefault,
                                  ),
                                ),
                              ),
                              child: const Text(
                                'Request',
                                style: TextStyle(
                                  color: LotusTokens.darkInkPrimary,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                              onPressed: () async {
                                final amount = resolveNumpadAmountAtoms(
                                  context.read<NumpadModel>(),
                                  unit.value,
                                  activeRate,
                                );
                                if (await isValid(
                                  context,
                                  controller,
                                  requireBalance: false,
                                  transfer: false,
                                  resolvedAmount: amount,
                                )) {
                                  HapticFeedback.lightImpact();
                                  if (context.mounted && amount != null) {
                                    context.push(
                                      '/request',
                                      extra: amount,
                                    );
                                  }
                                }
                              },
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: ElevatedButton(
                              style: ElevatedButton.styleFrom(
                                elevation: 0,
                                backgroundColor: LotusTokens.darkAccentPrimary,
                                foregroundColor: LotusTokens.darkInkOnAccent,
                                padding: const EdgeInsets.symmetric(
                                  vertical: 15,
                                ),
                                shape: RoundedRectangleBorder(
                                  borderRadius: BorderRadius.circular(
                                    LotusTokens.radiusPill,
                                  ),
                                ),
                              ),
                              child: const Text(
                                'Send',
                                style: TextStyle(
                                  color: LotusTokens.darkInkOnAccent,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                              onPressed: () async {
                                final amount = resolveNumpadAmountAtoms(
                                  context.read<NumpadModel>(),
                                  unit.value,
                                  activeRate,
                                );
                                if (await isValid(
                                  context,
                                  controller,
                                  resolvedAmount: amount,
                                )) {
                                  HapticFeedback.lightImpact();
                                  if (context.mounted) context.push('/send');
                                }
                              },
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Resolves the current calculator entry into Lotus base units (atoms),
/// converting from USD using [rate] when [unit] is [AmountUnit.usd].
BigInt? resolveNumpadAmountAtoms(
  NumpadModel numpadModel,
  AmountUnit unit,
  AvuRateSnapshot? rate,
) {
  if (unit == AmountUnit.xpi) {
    return numpadModel.amount;
  }
  if (numpadModel.error != null || rate == null) return null;
  final usdValue = double.tryParse(numpadModel.value);
  if (usdValue == null || !usdValue.isFinite || usdValue < 0) return null;
  return rate.usdToAtoms(usdValue);
}

class _UnitTogglePill extends StatelessWidget {
  const _UnitTogglePill({required this.unit, required this.onToggle});

  final AmountUnit unit;
  final VoidCallback onToggle;

  @override
  Widget build(BuildContext context) {
    final isXpi = unit == AmountUnit.xpi;
    return Material(
      color: LotusTokens.darkSurfaceSubtle,
      shape: StadiumBorder(
        side: BorderSide(
          color: isXpi
              ? LotusTokens.darkBorderDefault
              : LotusTokens.darkAccentPrimary,
        ),
      ),
      child: InkWell(
        key: const ValueKey('unit-toggle-pill'),
        onTap: onToggle,
        customBorder: const StadiumBorder(),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                'XPI',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: isXpi
                      ? LotusTokens.darkAccentPrimary
                      : LotusTokens.darkInkMuted,
                ),
              ),
              const Padding(
                padding: EdgeInsets.symmetric(horizontal: 4),
                child: Text(
                  '⇄',
                  style: TextStyle(
                    fontSize: 13,
                    color: LotusTokens.darkInkSecondary,
                  ),
                ),
              ),
              Text(
                'USD',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: !isXpi
                      ? LotusTokens.darkAccentPrimary
                      : LotusTokens.darkInkMuted,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ConvertedEquivalentRow extends StatelessWidget {
  const _ConvertedEquivalentRow({
    required this.numpadModel,
    required this.unit,
    required this.rate,
    required this.isStale,
  });

  final NumpadModel numpadModel;
  final AmountUnit unit;
  final AvuRateSnapshot? rate;
  final bool isStale;

  @override
  Widget build(BuildContext context) {
    final rateLabel = isStale ? 'Stale rate' : 'Reference rate';
    String? line;
    if (unit == AmountUnit.usd) {
      if (rate == null) {
        line = 'Rate unavailable · Switch to XPI to send';
      } else {
        final atoms = resolveNumpadAmountAtoms(numpadModel, unit, rate);
        final formatted = formatAmount(
          amount: atoms ?? BigInt.zero,
          maximumFractionDigits: 6,
        );
        line = '≈ $formatted · $rateLabel';
      }
    } else if (rate != null) {
      final atoms = numpadModel.amount ?? BigInt.zero;
      final usdText = AvuRateSnapshot.formatUsd(rate!.atomsToUsd(atoms));
      line = '≈ $usdText USD · $rateLabel';
    }

    if (line == null) return const SizedBox.shrink();

    return Padding(
      padding: const EdgeInsets.only(top: 2),
      child: FittedBox(
        fit: BoxFit.scaleDown,
        child: Text(
          line,
          key: const ValueKey('calculator-converted'),
          style: TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w500,
            color: isStale
                ? LotusTokens.darkSemanticWarning
                : LotusTokens.darkInkSecondary,
          ),
        ),
      ),
    );
  }
}

Future<bool> isValid(
  BuildContext ctx,
  AnimationController controller, {
  bool requireBalance = true,
  bool transfer = true,
  BigInt? resolvedAmount,
}) async {
  final walletModel = ctx.read<WalletModel>();
  final numpadModel = ctx.read<NumpadModel>();
  final balance = walletModel.balance?.balance;
  final amount = resolvedAmount ?? numpadModel.amount;

  if (amount == null ||
      amount <= BigInt.zero ||
      (requireBalance && (balance == null || balance <= amount))) {
    controller.forward(from: 0);
    await HapticFeedback.heavyImpact();
    return false;
  }

  if (transfer) ctx.read<SendModel>().setAmount(amount);
  return true;
}

/// A fresh, route-scoped draft. Cancelling never mutates the sender or request.
Future<BigInt?> showAmountCalculator(
  BuildContext context, {
  required BigInt initialAmount,
  bool requireBalance = true,
}) {
  return showModalBottomSheet<BigInt>(
    context: context,
    isScrollControlled: true,
    backgroundColor: LotusTokens.darkSurfacePaper,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(
        top: Radius.circular(LotusTokens.radiusXl),
      ),
    ),
    builder: (sheetContext) => ChangeNotifierProvider(
      create: (_) => NumpadModel()..setValue(satsToLotus(initialAmount)),
      child: SizedBox(
        height: min(MediaQuery.sizeOf(sheetContext).height * 0.9, 720),
        child: NumpadView(
          requireBalance: requireBalance,
          onAmountDone: (amount) => Navigator.of(sheetContext).pop(amount),
        ),
      ),
    ),
  );
}
