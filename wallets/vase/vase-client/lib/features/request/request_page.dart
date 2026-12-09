import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:lotus_dart/nakamoto.dart'
    show deriveLotusPaymentCodeKeys, encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart'
    show atomsToXpi, maxNativePaymentAtoms, V2FeePolicy;
import 'package:qr_flutter/qr_flutter.dart';
import 'package:vase/features/connect/browser_connect.dart'
    show buildShortUniversalSendUrl;
import 'package:vase/features/numpad/numpad_view.dart';
import 'package:vase/config/colors.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/utils/currency.dart';
import 'package:vase/utils/payment.dart' show formatMiddleEllipsis;
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/wallet/recovery_material.dart';

class RequestPage extends HookWidget {
  const RequestPage({super.key, this.initialAmount, this.onBack});

  final BigInt? initialAmount;

  final VoidCallback? onBack;

  @override
  Widget build(BuildContext context) {
    final walletModel = context.watch<WalletModel>();
    final receive = walletModel.wallet?.keys.receiveKey;
    final paymentCodeAddress = useMemoized(() {
      final fromWallet = walletModel.paymentCodeAddress;
      if (fromWallet != null && fromWallet.isNotEmpty) return fromWallet;
      final material = walletModel.seed;
      if (material == null || material.isEmpty) return null;
      final network = walletModel.paymentCodeNetwork;
      final seed = walletSeedBytes(material, walletModel.password ?? '');
      try {
        final keys = deriveLotusPaymentCodeKeys(seed);
        try {
          return encodeLotusPaymentCodeAddress(network, keys.code);
        } finally {
          keys.scanSecret.fillRange(0, keys.scanSecret.length, 0);
          keys.spendSecret.fillRange(0, keys.spendSecret.length, 0);
        }
      } finally {
        seed.fillRange(0, seed.length, 0);
      }
    }, [
      walletModel.paymentCodeAddress,
      walletModel.seed,
      walletModel.password,
      walletModel.network,
    ]);
    final hasInitialAmount =
        initialAmount != null && initialAmount! > BigInt.zero;
    final paymentCodeMode = useState(!hasInitialAmount);
    final showingPaymentCode =
        paymentCodeMode.value && paymentCodeAddress != null;
    final requestAmount = useState(initialAmount ?? BigInt.zero);
    final amount = satsToLotus(requestAmount.value);
    final hideAmount = useState(requestAmount.value == BigInt.zero);
    final amountController = useTextEditingController(text: '$amount XPI');
    amountController.text = '$amount XPI';

    final address = receive?.address.encode() ?? '';
    final shownAddress = showingPaymentCode
        ? paymentCodeAddress
        : address;
    final hasExplicitAmount =
        !showingPaymentCode &&
        !hideAmount.value &&
        requestAmount.value > BigInt.zero;
    final copyPayload = hasExplicitAmount
        ? buildShortUniversalSendUrl(
            to: shownAddress,
            amountAtoms: requestAmount.value,
          )
        : shownAddress;
    void copyDestination() {
      HapticFeedback.selectionClick();
      Clipboard.setData(ClipboardData(text: copyPayload));
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            showingPaymentCode
                ? 'Copied payment code to Clipboard'
                : hasExplicitAmount
                ? 'Copied payment request to Clipboard'
                : 'Copied address to Clipboard',
          ),
          duration: const Duration(seconds: 3),
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        leading: IconButton(
          splashRadius: AppTheme.splashRadius,
          onPressed: onBack ?? () => context.pop(),
          icon: const Icon(Icons.navigate_before),
        ),
        title: const Text('Request'),
        centerTitle: true,
      ),
      body: Padding(
        padding: const EdgeInsets.all(16),
        child: address.isNotEmpty
            ? SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    _ReceiveModePill(
                      paymentCodeSelected: showingPaymentCode,
                      paymentCodeEnabled: paymentCodeAddress != null,
                      onChanged: (selected) {
                        if (selected && paymentCodeAddress == null) return;
                        if (paymentCodeMode.value != selected) {
                          HapticFeedback.selectionClick();
                          paymentCodeMode.value = selected;
                        }
                      },
                    ),
                    const SizedBox(height: LotusTokens.space2),
                    Text(
                      showingPaymentCode
                          ? 'Reusable private payment code — fresh address for every payment.'
                          : 'Direct Lotus address — supports optional requested amounts.',
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        color: LotusTokens.darkInkMuted,
                        fontSize: LotusTokens.fontSizeXs,
                      ),
                    ),
                    const SizedBox(height: LotusTokens.space4),
                    Container(
                      padding: const EdgeInsets.all(LotusTokens.space4),
                      decoration: BoxDecoration(
                        color: LotusTokens.darkSurfacePaper,
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusXl,
                        ),
                        border: Border.all(
                          color: showingPaymentCode
                              ? LotusTokens.darkAccentBorder
                              : LotusTokens.darkBorderDefault,
                        ),
                      ),
                      child: Column(
                        children: [
                          Container(
                            padding: const EdgeInsets.all(LotusTokens.space3),
                            decoration: BoxDecoration(
                              color: Colors.white,
                              borderRadius: BorderRadius.circular(
                                LotusTokens.radiusMd,
                              ),
                            ),
                            child: QrImageView(
                              data: buildShortUniversalSendUrl(
                                to: shownAddress,
                                amountAtoms:
                                    showingPaymentCode ||
                                        hideAmount.value ||
                                        requestAmount.value == BigInt.zero
                                    ? null
                                    : requestAmount.value,
                              ),
                              version: QrVersions.auto,
                              size: 260,
                            ),
                          ),
                          if (showingPaymentCode) ...[
                            const SizedBox(height: LotusTokens.space3),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: LotusTokens.space3,
                                vertical: LotusTokens.space1,
                              ),
                              decoration: BoxDecoration(
                                color: LotusTokens.darkAccentBg,
                                borderRadius: BorderRadius.circular(
                                  LotusTokens.radiusPill,
                                ),
                                border: Border.all(
                                  color: LotusTokens.darkAccentBorder,
                                ),
                              ),
                              child: const Text(
                                'Reusable payment code · Private',
                                style: TextStyle(
                                  color: LotusTokens.darkAccentText,
                                  fontSize: LotusTokens.fontSizeXs,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(height: 16),
                    if (!showingPaymentCode)
                      TextButton(
                        onPressed: () async {
                          final result = await showAmountCalculator(
                            context,
                            initialAmount: requestAmount.value,
                            requireBalance: false,
                          );
                          if (!context.mounted || result == null) return;
                          final minimum = V2FeePolicy.recommended.dustLimit;
                          if (result < minimum ||
                              result > maxNativePaymentAtoms) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(
                                  'Enter a payable amount of at least ${atomsToXpi(minimum)} XPI.',
                                ),
                              ),
                            );
                            return;
                          }
                          requestAmount.value = result;
                          hideAmount.value = false;
                        },
                        child: const Text('Set request amount'),
                      ),
                    if (!showingPaymentCode && !hideAmount.value)
                      Align(
                        alignment: Alignment.centerLeft,
                        child: IntrinsicWidth(
                          child: TextField(
                            minLines: 1,
                            maxLines: 2,
                            readOnly: true,
                            decoration: InputDecoration(
                              labelText: 'Amount',
                              labelStyle: const TextStyle(
                                color: AppColors.lotusPink,
                              ),
                              border: InputBorder.none,
                              suffixIcon: IconButton(
                                splashRadius: AppTheme.splashRadius,
                                icon: const Icon(
                                  Icons.close,
                                  color: Colors.white70,
                                ),
                                onPressed: () {
                                  hideAmount.value = true;
                                },
                              ),
                            ),
                            controller: amountController,
                          ),
                        ),
                      ),
                    if (showingPaymentCode)
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: 8),
                        child: Text(
                          'This code does not include a requested amount.',
                        ),
                      ),
                    Material(
                      color: LotusTokens.darkSurfacePaper,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusLg,
                        ),
                        side: BorderSide(
                          color: showingPaymentCode
                              ? LotusTokens.darkAccentBorder
                              : LotusTokens.darkBorderDefault,
                        ),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: InkWell(
                        key: const ValueKey('receive-destination-card'),
                        onTap: copyDestination,
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: LotusTokens.space4,
                            vertical: LotusTokens.space3,
                          ),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.center,
                            children: [
                              Expanded(
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      showingPaymentCode
                                          ? 'Payment code'
                                          : 'Address',
                                      style: const TextStyle(
                                        color: LotusTokens.darkAccentText,
                                        fontSize: LotusTokens.fontSizeXs,
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                    const SizedBox(height: LotusTokens.space1),
                                    Text(
                                      formatMiddleEllipsis(shownAddress),
                                      key: const ValueKey(
                                        'receive-destination-text',
                                      ),
                                      maxLines: 1,
                                      softWrap: false,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(
                                        color: LotusTokens.darkInkPrimary,
                                        fontSize: LotusTokens.fontSizeSm,
                                        fontFamily: 'monospace',
                                        fontFeatures: [
                                          FontFeature.tabularFigures(),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(width: LotusTokens.space3),
                              IconButton(
                                key: const ValueKey('receive-copy-button'),
                                tooltip: showingPaymentCode
                                    ? 'Copy payment code'
                                    : 'Copy address',
                                style: IconButton.styleFrom(
                                  backgroundColor:
                                      LotusTokens.darkSurfaceElevated,
                                  foregroundColor: LotusTokens.darkInkPrimary,
                                  padding: const EdgeInsets.all(10),
                                ),
                                onPressed: copyDestination,
                                icon: const Icon(Icons.copy, size: 18),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              )
            : const Center(child: CircularProgressIndicator()),
      ),
    );
  }
}

class _ReceiveModePill extends StatelessWidget {
  const _ReceiveModePill({
    required this.paymentCodeSelected,
    required this.paymentCodeEnabled,
    required this.onChanged,
  });

  final bool paymentCodeSelected;
  final bool paymentCodeEnabled;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) => Container(
    key: const ValueKey('receive-mode-pill'),
    height: 44,
    padding: const EdgeInsets.all(LotusTokens.space1),
    decoration: BoxDecoration(
      color: LotusTokens.darkSurfaceSubtle,
      borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
      border: Border.all(color: LotusTokens.darkBorderDefault),
    ),
    child: LayoutBuilder(
      builder: (context, constraints) {
        final segmentWidth = constraints.maxWidth / 2;
        return Stack(
          children: [
            AnimatedAlign(
              duration: const Duration(milliseconds: 220),
              curve: Curves.easeOutCubic,
              alignment: paymentCodeSelected
                  ? Alignment.centerLeft
                  : Alignment.centerRight,
              child: Container(
                width: segmentWidth,
                height: double.infinity,
                decoration: BoxDecoration(
                  color: LotusTokens.darkAccentPrimary,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                ),
              ),
            ),
            Row(
              children: [
                Expanded(
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: paymentCodeEnabled ? () => onChanged(true) : null,
                    child: Center(
                      child: Text(
                        'Payment code',
                        style: TextStyle(
                          color: paymentCodeSelected
                              ? LotusTokens.darkInkOnAccent
                              : (paymentCodeEnabled
                                    ? LotusTokens.darkInkMuted
                                    : LotusTokens.darkInkMuted.withValues(
                                        alpha: 0.45,
                                      )),
                          fontSize: LotusTokens.fontSizeSm,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
                ),
                Expanded(
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => onChanged(false),
                    child: Center(
                      child: Text(
                        'Address',
                        style: TextStyle(
                          color: !paymentCodeSelected
                              ? LotusTokens.darkInkOnAccent
                              : LotusTokens.darkInkMuted,
                          fontSize: LotusTokens.fontSizeSm,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ],
        );
      },
    ),
  );
}
