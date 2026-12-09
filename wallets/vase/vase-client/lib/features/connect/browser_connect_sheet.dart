import 'package:flutter/material.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCodeNetwork, encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/connect/browser_connect.dart';
import 'package:vase/features/wallet/wallet_model.dart';

/// Prompts the user to review and approve a verified `browser-connect/1`
/// Sign in with Vase or payout address/payment code request, then returns to
/// the verified same-origin HTTPS callback URL.
Future<bool> showBrowserConnectSheet(
  BuildContext context,
  BrowserConnectRequest request, {
  Future<bool> Function(Uri uri)? launchCallback,
}) async {
  final walletModel = context.read<WalletModel>();
  final wallet = walletModel.wallet;
  if (wallet == null) {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Wallet is still opening. Try again.')),
    );
    return false;
  }

  final receiveKey = wallet.keys.receiveKey;
  final address = receiveKey.address.encode();
  final paymentCodeKeys = wallet.keys.paymentCodeKeys;
  final paymentCode = paymentCodeKeys == null
      ? null
      : encodeLotusPaymentCodeAddress(
          walletModel.network == V2Network.testnet
              ? LotusPaymentCodeNetwork.testnet
              : LotusPaymentCodeNetwork.regtest,
          paymentCodeKeys.code,
        );
  final isAuth = request.action == BrowserConnectAction.auth;
  final shareValue = (!isAuth && request.preferPaymentCode && paymentCode != null)
      ? paymentCode
      : address;

  final approved = await showModalBottomSheet<bool>(
    context: context,
    backgroundColor: LotusTokens.darkSurfaceElevated,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(
        top: Radius.circular(LotusTokens.radiusXl),
      ),
    ),
    builder: (sheetContext) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(LotusTokens.space5),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(
                  isAuth ? Icons.verified_user_outlined : Icons.account_balance_wallet_outlined,
                  color: LotusTokens.darkAccentPrimary,
                ),
                const SizedBox(width: LotusTokens.space3),
                Expanded(
                  child: Text(
                    isAuth ? 'Sign in with Vase' : 'Share Payout Address',
                    style: const TextStyle(
                      color: LotusTokens.darkInkPrimary,
                      fontSize: LotusTokens.fontSizeLg,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: LotusTokens.space3),
            Container(
              padding: const EdgeInsets.all(LotusTokens.space3),
              decoration: BoxDecoration(
                color: LotusTokens.darkSurfacePaper,
                borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                border: Border.all(color: LotusTokens.darkBorderDefault),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    request.appName ?? request.displayHost,
                    style: const TextStyle(
                      color: LotusTokens.darkInkPrimary,
                      fontSize: LotusTokens.fontSizeBase,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space1),
                  Text(
                    request.origin,
                    style: const TextStyle(
                      color: LotusTokens.darkAccentText,
                      fontSize: LotusTokens.fontSizeXs,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space3),
                  Text(
                    isAuth
                        ? 'This site is asking to verify your Lotus wallet identity.'
                        : 'This site is asking for your Lotus payout address.',
                    style: const TextStyle(
                      color: LotusTokens.darkInkSecondary,
                      fontSize: LotusTokens.fontSizeSm,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space2),
                  Text(
                    shareValue,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      color: LotusTokens.darkInkMuted,
                      fontSize: LotusTokens.fontSizeXs,
                      fontFamily: 'monospace',
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: LotusTokens.space4),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      foregroundColor: LotusTokens.darkInkSecondary,
                      side: const BorderSide(color: LotusTokens.darkBorderStrong),
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    onPressed: () => Navigator.of(sheetContext).pop(false),
                    child: const Text('Cancel'),
                  ),
                ),
                const SizedBox(width: LotusTokens.space3),
                Expanded(
                  child: ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: LotusTokens.darkAccentPrimary,
                      foregroundColor: LotusTokens.darkInkOnAccent,
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    onPressed: () => Navigator.of(sheetContext).pop(true),
                    child: Text(isAuth ? 'Approve Sign-In' : 'Share Address'),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    ),
  );

  if (approved != true) return false;

  String? publicKeyHex;
  String? signatureHex;
  if (isAuth) {
    publicKeyHex = HEX.encode(receiveKey.key.xOnlyPublicKey);
    signatureHex = signBrowserConnectChallenge(
      receiveKey.key,
      origin: request.origin,
      nonce: request.nonce,
      challenge: request.challenge,
    );
  }

  final chainId = walletModel.network == V2Network.testnet
      ? constants.publicTestnetProfileId
      : constants.walletProfileId;

  final callbackUri = buildBrowserConnectCallbackUri(
    request,
    address: address,
    paymentCode: paymentCode,
    chainId: chainId,
    publicKeyHex: publicKeyHex,
    signatureHex: signatureHex,
  );

  final launcher =
      launchCallback ??
      (uri) => launchUrl(uri, mode: LaunchMode.externalApplication);
  return launcher(callbackUri);
}
