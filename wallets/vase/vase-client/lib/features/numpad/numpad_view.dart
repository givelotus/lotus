import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/numpad/numpad.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/utils/currency.dart';

class NumpadView extends HookWidget {
  const NumpadView({
    Key? key,
    this.onDoneTap,
    this.onAmountDone,
    this.requireBalance = true,
  }) : super(key: key);

  final Function? onDoneTap;
  final ValueChanged<BigInt>? onAmountDone;
  final bool requireBalance;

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
                                '${numpadModel.value} XPI',
                                key: const ValueKey('calculator-result'),
                                style: const TextStyle(
                                  fontSize: 60,
                                  fontWeight: FontWeight.w700,
                                  color: LotusTokens.darkInkPrimary,
                                ),
                              ),
                            ),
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
                  Container(
                    constraints: BoxConstraints(minHeight: 36 * scaleFactor),
                    width: 220,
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
                          final amount = context.read<NumpadModel>().amount;
                          if (await isValid(
                            context,
                            controller,
                            requireBalance: requireBalance,
                            transfer: false,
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
                                if (await isValid(
                                  context,
                                  controller,
                                  requireBalance: false,
                                  transfer: false,
                                )) {
                                  HapticFeedback.lightImpact();
                                  if (context.mounted) {
                                    context.push(
                                      '/request',
                                      extra: context.read<NumpadModel>().amount,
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
                                if (await isValid(context, controller)) {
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

Future<bool> isValid(
  BuildContext ctx,
  AnimationController controller, {
  bool requireBalance = true,
  bool transfer = true,
}) async {
  final walletModel = ctx.read<WalletModel>();
  final numpadModel = ctx.read<NumpadModel>();
  final balance = walletModel.balance?.balance;
  final amount = numpadModel.amount;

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
