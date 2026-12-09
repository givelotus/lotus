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
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/widgets/lotus_segmented_pill.dart';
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
    final paymentCodeMode = useState(true);
    final showingPaymentCode =
        paymentCodeMode.value && paymentCodeAddress != null;
    final requestAmount = useState(initialAmount ?? BigInt.zero);
    final amount = satsToLotus(requestAmount.value);

    final address = receive?.address.encode() ?? '';
    final shownAddress = showingPaymentCode ? paymentCodeAddress : address;
    final hasExplicitAmount = requestAmount.value > BigInt.zero;
    final qrPayload = buildShortUniversalSendUrl(
      to: shownAddress,
      amountAtoms: hasExplicitAmount ? requestAmount.value : null,
    );
    final copyPayload = hasExplicitAmount ? qrPayload : shownAddress;

    Future<void> editAmount() async {
      final result = await showAmountCalculator(
        context,
        initialAmount: requestAmount.value,
        requireBalance: false,
      );
      if (!context.mounted || result == null) return;
      final minimum = V2FeePolicy.recommended.dustLimit;
      if (result < minimum || result > maxNativePaymentAtoms) {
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
    }

    void copyDestination() {
      HapticFeedback.selectionClick();
      Clipboard.setData(ClipboardData(text: copyPayload));
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            hasExplicitAmount
                ? 'Copied payment request to Clipboard'
                : showingPaymentCode
                ? 'Copied payment code to Clipboard'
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
                    LotusSegmentedPill<bool>(
                      key: const ValueKey('receive-mode-pill'),
                      selected: showingPaymentCode,
                      options: [
                        LotusSegmentedOption<bool>(
                          value: true,
                          label: 'Payment code',
                          enabled: paymentCodeAddress != null,
                        ),
                        const LotusSegmentedOption<bool>(
                          value: false,
                          label: 'Address',
                        ),
                      ],
                      onChanged: (selected) {
                        if (selected && paymentCodeAddress == null) return;
                        paymentCodeMode.value = selected;
                      },
                    ),
                    const SizedBox(height: LotusTokens.space2),
                    Text(
                      showingPaymentCode
                          ? 'Reusable private payment code — fresh address for every payment.'
                          : 'Direct Lotus address for one-time payments.',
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
                              key: const ValueKey('receive-qr-image'),
                              data: qrPayload,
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
                    const SizedBox(height: LotusTokens.space4),
                    if (!hasExplicitAmount)
                      OutlinedButton.icon(
                        key: const ValueKey('receive-set-amount-pill'),
                        onPressed: editAmount,
                        style: OutlinedButton.styleFrom(
                          backgroundColor: LotusTokens.darkSurfacePaper,
                          foregroundColor: LotusTokens.darkInkSecondary,
                          side: const BorderSide(
                            color: LotusTokens.darkBorderDefault,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                          ),
                          padding: const EdgeInsets.symmetric(
                            horizontal: LotusTokens.space4,
                            vertical: LotusTokens.space2,
                          ),
                        ),
                        icon: const Icon(Icons.add, size: 16),
                        label: const Text(
                          'Set amount',
                          style: TextStyle(
                            fontSize: LotusTokens.fontSizeSm,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      )
                    else
                      Material(
                        key: const ValueKey('receive-active-amount-pill'),
                        color: LotusTokens.darkAccentBg,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(
                            LotusTokens.radiusPill,
                          ),
                          side: const BorderSide(
                            color: LotusTokens.darkAccentBorder,
                          ),
                        ),
                        clipBehavior: Clip.antiAlias,
                        child: InkWell(
                          onTap: editAmount,
                          child: Padding(
                            padding: const EdgeInsets.fromLTRB(
                              LotusTokens.space4,
                              LotusTokens.space1,
                              LotusTokens.space1,
                              LotusTokens.space1,
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  'Requesting $amount XPI',
                                  style: const TextStyle(
                                    color: LotusTokens.darkAccentText,
                                    fontSize: LotusTokens.fontSizeSm,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                const SizedBox(width: LotusTokens.space1),
                                IconButton(
                                  key: const ValueKey(
                                    'receive-clear-amount-button',
                                  ),
                                  tooltip: 'Clear requested amount',
                                  constraints: const BoxConstraints(
                                    minWidth: 32,
                                    minHeight: 32,
                                  ),
                                  padding: EdgeInsets.zero,
                                  icon: const Icon(
                                    Icons.close,
                                    size: 16,
                                    color: LotusTokens.darkAccentText,
                                  ),
                                  onPressed: () {
                                    HapticFeedback.selectionClick();
                                    requestAmount.value = BigInt.zero;
                                  },
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    const SizedBox(height: LotusTokens.space3),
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
