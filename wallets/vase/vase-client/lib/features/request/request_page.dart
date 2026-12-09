import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeNetwork,
        deriveLotusPaymentCodeKeys,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart'
    show
        atomsToXpi,
        maxNativePaymentAtoms,
        V2FeePolicy,
        V2Network,
        v2PaymentUri;
import 'package:qr_flutter/qr_flutter.dart';
import 'package:vase/features/numpad/numpad_view.dart';
import 'package:vase/config/colors.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/utils/currency.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/wallet/recovery_material.dart';

class RequestPage extends HookWidget {
  const RequestPage({Key? key, this.initialAmount, this.onBack})
    : super(key: key);

  final BigInt? initialAmount;

  final VoidCallback? onBack;

  @override
  Widget build(BuildContext context) {
    final walletModel = context.watch<WalletModel>();
    final receive = walletModel.wallet?.keys.receiveKey;
    final paymentCodeMode = useState(false);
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
    final requestAmount = useState(initialAmount ?? BigInt.zero);
    final amount = satsToLotus(requestAmount.value);
    final hideAmount = useState(requestAmount.value == BigInt.zero);
    final amountController = useTextEditingController(text: '$amount XPI');
    amountController.text = '$amount XPI';

    final address = receive?.address.encode() ?? '';
    final shownAddress = paymentCodeMode.value
        ? (paymentCodeAddress ?? '')
        : address;
    final addressController = useTextEditingController(text: address);
    addressController.text = shownAddress;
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
                    Material(
                      color: LotusTokens.darkSurfacePaper,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusLg,
                        ),
                        side: const BorderSide(
                          color: LotusTokens.darkBorderDefault,
                        ),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: SwitchListTile.adaptive(
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: LotusTokens.space4,
                          vertical: LotusTokens.space1,
                        ),
                        activeThumbColor: LotusTokens.darkAccentPrimary,
                        title: const Text(
                          'Vase payment code',
                          style: TextStyle(fontWeight: FontWeight.w600),
                        ),
                        subtitle: const Text(
                          'Reusable private ACN receive code — no address reuse.',
                        ),
                        value: paymentCodeMode.value,
                        onChanged: paymentCodeAddress == null
                            ? null
                            : (enabled) => paymentCodeMode.value = enabled,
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
                          color: paymentCodeMode.value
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
                              data: paymentCodeMode.value
                                  ? shownAddress
                                  : v2PaymentUri(
                                      receive!.address,
                                      amount:
                                          hideAmount.value ||
                                              requestAmount.value == BigInt.zero
                                          ? null
                                          : requestAmount.value,
                                    ),
                              version: QrVersions.auto,
                              size: 260,
                            ),
                          ),
                          if (paymentCodeMode.value) ...[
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
                                'Reusable Payment Code · Private ACN',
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
                    if (!paymentCodeMode.value)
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
                    if (!paymentCodeMode.value && !hideAmount.value)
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
                    if (paymentCodeMode.value)
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: 8),
                        child: Text(
                          'This code does not include a requested amount.',
                        ),
                      ),
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Expanded(
                          child: TextField(
                            minLines: 1,
                            maxLines: 2,
                            readOnly: true,
                            decoration: const InputDecoration(
                              labelText: 'Address',
                              labelStyle: TextStyle(color: AppColors.lotusPink),
                              border: InputBorder.none,
                            ),
                            controller: addressController,
                          ),
                        ),
                        const SizedBox(width: 16),
                        TextButton(
                          style: TextButton.styleFrom(
                            backgroundColor: Colors.white24,
                            shape: const CircleBorder(),
                            padding: const EdgeInsets.all(12),
                            elevation: 0,
                          ),
                          onPressed: () {
                            Clipboard.setData(
                              ClipboardData(
                                text: paymentCodeMode.value
                                    ? shownAddress
                                    : v2PaymentUri(
                                        receive!.address,
                                        amount:
                                            hideAmount.value ||
                                                requestAmount.value ==
                                                    BigInt.zero
                                            ? null
                                            : requestAmount.value,
                                      ),
                              ),
                            );
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(
                                content: Text(
                                  'Copied payment request to Clipboard',
                                ),
                                duration: Duration(seconds: 3),
                              ),
                            );
                          },
                          child: const Icon(Icons.copy, color: Colors.white),
                        ),
                      ],
                    ),
                  ],
                ),
              )
            : const Center(child: CircularProgressIndicator()),
      ),
    );
  }
}
