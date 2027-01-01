import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:lotus_dart/v2.dart' show quoteForeignName;
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/connect/browser_connect.dart';
import 'package:vase/features/connect/relay_session_manager.dart'
    show singleLineSiteText;
import 'package:vase/features/wallet/wallet_model.dart';

/// Prompts the user to review and approve a verified `browser-connect/1`
/// Sign in with Vase, Payout Address, or combined Sign-In + Payout request,
/// then delivers the response via `responseMode=fragment` or `responseMode=post`.
Future<bool> showBrowserConnectSheet(
  BuildContext context,
  BrowserConnectRequest request, {
  Future<bool> Function(Uri uri)? launchCallback,
  http.Client? httpClient,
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
  final paymentCode = walletModel.paymentCodeAddress;

  final wantsSignature = request.action.requiresSignature;
  final wantsPayout = request.action.requestsPayout;
  final shareValue =
      (wantsPayout && request.preferPaymentCode && paymentCode != null)
      ? paymentCode
      : address;

  final String title;
  final String tierLabel;
  final String subtitle;
  final String approveLabel;
  if (request.action == BrowserConnectAction.loginPayout) {
    title = 'Sign in & Share Payout';
    tierLabel = 'Identity + Payout';
    subtitle =
        'This site is asking to verify your Lotus identity and receive a payout destination.';
    approveLabel = 'Approve';
  } else if (wantsSignature) {
    title = 'Sign in with Vase';
    tierLabel = 'Identity Only';
    subtitle =
        'Verify your Lotus wallet identity. No wallet address, balance, or spending permission is shared.';
    approveLabel = 'Approve Sign-In';
  } else {
    title = 'Share Payout Address';
    tierLabel = request.preferPaymentCode && paymentCode != null
        ? 'Payment Code'
        : 'Payout Address';
    subtitle =
        'Share a Lotus destination for payouts. No balance or spending permission is granted.';
    approveLabel = 'Share Address';
  }

  final approved = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    backgroundColor: LotusTokens.darkSurfaceElevated,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(
        top: Radius.circular(LotusTokens.radiusXl),
      ),
    ),
    builder: (sheetContext) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(
          LotusTokens.space5,
          LotusTokens.space3,
          LotusTokens.space5,
          LotusTokens.space5,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: LotusTokens.space4),
                decoration: BoxDecoration(
                  color: LotusTokens.darkBorderStrong,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                ),
              ),
            ),
            Row(
              children: [
                Container(
                  width: 40,
                  height: 40,
                  decoration: BoxDecoration(
                    color: LotusTokens.darkAccentBg,
                    borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    border: Border.all(color: LotusTokens.darkAccentBorder),
                  ),
                  child: Icon(
                    wantsSignature
                        ? Icons.verified_user_outlined
                        : Icons.account_balance_wallet_outlined,
                    color: LotusTokens.darkAccentPrimary,
                    size: 22,
                  ),
                ),
                const SizedBox(width: LotusTokens.space3),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: const TextStyle(
                          color: LotusTokens.darkInkPrimary,
                          fontSize: LotusTokens.fontSizeLg,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 2,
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
                        child: Text(
                          tierLabel,
                          style: const TextStyle(
                            color: LotusTokens.darkAccentText,
                            fontSize: 11,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: LotusTokens.space4),
            Container(
              padding: const EdgeInsets.all(LotusTokens.space4),
              decoration: BoxDecoration(
                color: LotusTokens.darkSurfacePaper,
                borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                border: Border.all(color: LotusTokens.darkBorderDefault),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      const Icon(
                        Icons.lock_outline,
                        size: 14,
                        color: LotusTokens.darkSemanticSuccess,
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          request.displayHost,
                          style: const TextStyle(
                            color: LotusTokens.darkInkPrimary,
                            fontSize: LotusTokens.fontSizeBase,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 2),
                  Text(
                    request.origin,
                    style: const TextStyle(
                      color: LotusTokens.darkAccentText,
                      fontSize: LotusTokens.fontSizeXs,
                    ),
                  ),
                  if (request.appName != null)
                    Text(
                      'The site calls itself ${quoteForeignName(singleLineSiteText(request.appName!))}',
                      style: const TextStyle(
                        color: LotusTokens.darkInkMuted,
                        fontSize: LotusTokens.fontSizeXs,
                      ),
                    ),
                  const SizedBox(height: LotusTokens.space3),
                  Text(
                    subtitle,
                    style: const TextStyle(
                      color: LotusTokens.darkInkSecondary,
                      fontSize: LotusTokens.fontSizeSm,
                      height: 1.4,
                    ),
                  ),
                  if (request.statement != null) ...[
                    const SizedBox(height: LotusTokens.space3),
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.all(LotusTokens.space3),
                      decoration: BoxDecoration(
                        color: LotusTokens.darkSurfaceSubtle,
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusMd,
                        ),
                        border: Border.all(color: LotusTokens.darkBorderSubtle),
                      ),
                      child: Text(
                        'Note from the site: ${singleLineSiteText(request.statement!)}',
                        style: const TextStyle(
                          color: LotusTokens.darkInkPrimary,
                          fontSize: LotusTokens.fontSizeSm,
                        ),
                      ),
                    ),
                  ],
                  if (wantsPayout) ...[
                    const SizedBox(height: LotusTokens.space3),
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.all(LotusTokens.space3),
                      decoration: BoxDecoration(
                        color: LotusTokens.darkSurfaceSubtle,
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusMd,
                        ),
                      ),
                      child: Text(
                        shareValue,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          color: LotusTokens.darkInkMuted,
                          fontSize: LotusTokens.fontSizeXs,
                          fontFamily: 'monospace',
                        ),
                      ),
                    ),
                  ],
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
                      side: const BorderSide(
                        color: LotusTokens.darkBorderStrong,
                      ),
                      shape: const StadiumBorder(),
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    onPressed: () {
                      HapticFeedback.lightImpact();
                      Navigator.of(sheetContext).pop(false);
                    },
                    child: const Text('Deny'),
                  ),
                ),
                const SizedBox(width: LotusTokens.space3),
                Expanded(
                  child: ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: LotusTokens.darkAccentPrimary,
                      foregroundColor: LotusTokens.darkInkOnAccent,
                      shape: const StadiumBorder(),
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    onPressed: () {
                      HapticFeedback.lightImpact();
                      Navigator.of(sheetContext).pop(true);
                    },
                    child: Text(
                      approveLabel,
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    ),
  );

  final launcher =
      launchCallback ??
      (uri) => launchUrl(uri, mode: LaunchMode.externalApplication);

  if (approved != true) {
    if (request.responseMode == BrowserConnectResponseMode.post) {
      await deliverBrowserConnectPost(
        request.callbackUri,
        buildBrowserConnectPostEnvelope(
          state: request.state,
          errorCode: BrowserConnectErrorCode.userRejected,
          errorMessage: 'User declined the request.',
        ),
        httpClient: httpClient,
      );
    } else {
      final errUri = buildBrowserConnectErrorFragmentUri(
        request.callbackUri,
        code: BrowserConnectErrorCode.userRejected,
        message: 'User declined the request.',
        state: request.state,
      );
      await launcher(errUri);
    }
    return false;
  }

  final nowUtc = DateTime.now().toUtc();
  final resolvedIssuedAt = request.issuedAt ?? nowUtc.toIso8601String();
  final resolvedExpiresAt =
      request.expiresAt ??
      nowUtc.add(const Duration(minutes: 5)).toIso8601String();
  final resolvedChain =
      request.chainId ??
      (request.requestedChains.isNotEmpty
          ? request.requestedChains.first
          : constants.walletProfileId(walletModel.network));

  String? publicKeyHex;
  String? signatureHex;
  if (wantsSignature) {
    final siteKey = browserConnectSiteKey(
      wallet.keys.seed!,
      wallet.keys.password ?? '',
      request.origin,
    );
    publicKeyHex = HEX.encode(siteKey.xOnlyPublicKey);
    signatureHex = signBrowserConnectChallenge(
      siteKey,
      origin: request.origin,
      nonce: request.nonce ?? '',
      issuedAt: resolvedIssuedAt,
      expiresAt: resolvedExpiresAt,
      action: request.action,
      payoutBindings: request.action == BrowserConnectAction.loginPayout
          ? <String, String>{resolvedChain: shareValue}
          : null,
    );
  }

  if (request.responseMode == BrowserConnectResponseMode.post) {
    final Map<String, Object?> result = wantsSignature
        ? buildBrowserConnectAuthResult(
            pubkeyHex: publicKeyHex!,
            signatureHex: signatureHex!,
            origin: request.origin,
            nonce: request.nonce ?? '',
            issuedAt: resolvedIssuedAt,
            expiresAt: resolvedExpiresAt,
            action: request.action,
            destinationKind: wantsPayout ? request.destinationKind : null,
            receiveAddress: wantsPayout && !request.preferPaymentCode
                ? address
                : null,
            paymentCode: wantsPayout && request.preferPaymentCode
                ? paymentCode
                : null,
          )
        : buildBrowserConnectPayoutResult(
            origin: request.origin,
            chainId: resolvedChain,
            destinationKind: request.destinationKind,
            receiveAddress: !request.preferPaymentCode ? address : null,
            paymentCode: request.preferPaymentCode ? paymentCode : null,
          );
    return deliverBrowserConnectPost(
      request.callbackUri,
      buildBrowserConnectPostEnvelope(state: request.state, result: result),
      httpClient: httpClient,
    );
  }

  final callbackUri = buildBrowserConnectCallbackUri(
    request,
    address: address,
    paymentCode: paymentCode,
    chainId: resolvedChain,
    publicKeyHex: publicKeyHex,
    signatureHex: signatureHex,
    issuedAt: resolvedIssuedAt,
    expiresAt: resolvedExpiresAt,
  );
  return launcher(callbackUri);
}
