import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:vase/features/numpad/numpad_view.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/utils/currency.dart';
import 'package:vase/features/wallet/wallet_model.dart';

class RequestPage extends HookWidget {
  const RequestPage({Key? key, this.initialAmount, this.onBack})
    : super(key: key);

  static const _requestForeground = Color(0xFFFFD6EE);

  final BigInt? initialAmount;
  String _createAddressUri(String address, String amount) {
    // Can't mutate the URI, so need a way to add query strings.
    final parsedAddress = Uri.parse(address);
    final amountSats = lotusToSats(amount);
    return Uri(
      scheme: parsedAddress.scheme,
      path: parsedAddress.path,
      queryParameters: {'amount': '$amountSats'},
    ).toString();
  }

  final VoidCallback? onBack;

  @override
  Widget build(BuildContext context) {
    final keys = context.watch<WalletModel>().wallet?.keys.keys?.sublist(0);
    final requestAmount = useState(initialAmount ?? BigInt.zero);
    final amount = satsToLotus(requestAmount.value);
    final hideAmount = useState(requestAmount.value == BigInt.zero);
    final copying = useState(false);
    final copyMessengerKey = useMemoized(GlobalKey<ScaffoldMessengerState>.new);
    final copyAbandoned = useRef(false);
    final location = GoRouter.maybeOf(context)?.routeInformationProvider;
    useEffect(() {
      if (location == null) return null;
      void watchLocation() {
        if (location.value.uri.path != '/request') copyAbandoned.value = true;
      }

      // The wallet pager keeps Request mounted when it switches to Home.
      location.addListener(watchLocation);
      return () => location.removeListener(watchLocation);
    }, [location]);
    final amountController = useTextEditingController(text: '$amount XPI');
    amountController.text = '$amount XPI';

    final keyInfo = keys?.firstWhere(
      (keyInfo) => keyInfo.isChange == false && keyInfo.isDeprecated == false,
    );
    final address = keyInfo?.address?.toXAddress() ?? '';
    final addressController = useTextEditingController(text: address);
    addressController.text = address;

    Future<void> copyRequest() async {
      if (copying.value) return;
      final data = ClipboardData(
        text: _createAddressUri(address, hideAmount.value ? '0' : amount),
      );
      final route = ModalRoute.of(context);
      final messenger = copyMessengerKey.currentState;
      copying.value = true;
      copyAbandoned.value =
          location != null && location.value.uri.path != '/request';
      messenger?.removeCurrentSnackBar();

      String message;
      try {
        await Clipboard.setData(data);
        message = 'Copied payment request to Clipboard';
      } catch (_) {
        message = 'Could not copy the payment request. Try again.';
      }

      if (!context.mounted) return;
      copying.value = false;
      if (copyAbandoned.value || route?.isCurrent == false) return;
      messenger?.showSnackBar(
        SnackBar(content: Text(message), duration: const Duration(seconds: 3)),
      );
    }

    final page = Scaffold(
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
      body: address.isEmpty
          ? const Center(child: CircularProgressIndicator())
          : SafeArea(
              top: false,
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(16),
                child: Column(
                  children: [
                    Container(
                      constraints: const BoxConstraints(maxWidth: 300),
                      color: Colors.white,
                      child: QrImageView(
                        data: _createAddressUri(
                          address,
                          hideAmount.value ? '0' : amount,
                        ),
                        version: QrVersions.auto,
                      ),
                    ),
                    const SizedBox(height: 16),
                    TextButton(
                      style: TextButton.styleFrom(
                        foregroundColor: _requestForeground,
                      ),
                      onPressed: () async {
                        final result = await showAmountCalculator(
                          context,
                          initialAmount: requestAmount.value,
                          requireBalance: false,
                        );
                        if (context.mounted && result != null) {
                          requestAmount.value = result;
                          hideAmount.value = false;
                        }
                      },
                      child: const Text('Set request amount'),
                    ),
                    if (!hideAmount.value)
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
                                color: _requestForeground,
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
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Expanded(
                          child: TextField(
                            minLines: 1,
                            maxLines: null,
                            readOnly: true,
                            decoration: const InputDecoration(
                              labelText: 'Address',
                              labelStyle: TextStyle(color: _requestForeground),
                              border: InputBorder.none,
                            ),
                            controller: addressController,
                          ),
                        ),
                        const SizedBox(width: 16),
                        TextButton(
                          // Refresh the native accessibility frame when this row moves.
                          key: ValueKey(hideAmount.value),
                          style: TextButton.styleFrom(
                            backgroundColor: Colors.white24,
                            shape: const CircleBorder(),
                            padding: const EdgeInsets.all(12),
                            elevation: 0,
                          ),
                          onPressed: copying.value ? null : copyRequest,
                          child: const Icon(
                            Icons.copy,
                            color: Colors.white,
                            semanticLabel: 'Copy payment request',
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
    );
    return ScaffoldMessenger(key: copyMessengerKey, child: page);
  }
}
