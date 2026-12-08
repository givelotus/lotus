import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:lotus_dart/v2.dart';
import 'package:vase/features/connect/sign_in_grants.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/wallet/recovery_material.dart';

/// Delivers `WalletAuthenticateResponse.result` JSON to a validated callback
/// URL via HTTP(S) `POST`. Returns the HTTP status code.
typedef AuthCallbackPoster =
    Future<int> Function(Uri callback, Map<String, Object?> payload);

Future<int> defaultAuthCallbackPoster(
  Uri callback,
  Map<String, Object?> payload,
) async {
  final response = await http
      .post(
        callback,
        headers: const {'content-type': 'application/json'},
        body: jsonEncode(payload),
      )
      .timeout(const Duration(seconds: 15));
  return response.statusCode;
}

/// Outcome of validating an incoming `lotus-auth://auth/v1?...` link.
sealed class AuthLinkResolution {
  const AuthLinkResolution();
}

/// Link is valid and fresh for identity-only authentication; show approval UI.
class AuthLinkReady extends AuthLinkResolution {
  const AuthLinkReady(this.request);
  final LotusAuthRequest request;
}

/// Link failed validation (malformed, cross-origin, expired, or unsupported
/// scope). Never POST to any callback URL.
class AuthLinkRejected extends AuthLinkResolution {
  const AuthLinkRejected(this.error);
  final BrowserConnectAuthException error;
}

/// Outcome of approving a sign-in request and POSTing to the website callback.
class AuthApproveOutcome {
  const AuthApproveOutcome.ok(this.result) : ok = true, errorMessage = null;
  const AuthApproveOutcome.fail(this.errorMessage) : ok = false, result = null;

  final bool ok;
  final WalletAuthenticateResult? result;
  final String? errorMessage;
}

/// Coordinates parsing, SLIP-0013 BIP-340 signing, grant storage, and HTTPS
/// `POST` callback delivery for `browser-connect/1` `wallet_authenticate`.
class SignInController {
  SignInController({
    SignInGrantsStore? grantsStore,
    AuthCallbackPoster? postCallback,
    DateTime Function()? now,
  }) : _grantsStore = grantsStore ?? SignInGrantsStore(),
       _postCallback = postCallback ?? defaultAuthCallbackPoster,
       _now = now ?? DateTime.now;

  final SignInGrantsStore _grantsStore;
  final AuthCallbackPoster _postCallback;
  final DateTime Function() _now;

  SignInGrantsStore get grantsStore => _grantsStore;

  /// Parse and validate an incoming `lotus-auth://auth/v1?...` link.
  /// Loopback `http://` callbacks are allowed only on `V2Network.regtest`.
  AuthLinkResolution resolveLink(String link, V2Network activeNetwork) {
    final allowLoopback = activeNetwork == V2Network.regtest;
    final LotusAuthRequest parsed;
    try {
      parsed = parseLotusAuthUri(
        link,
        allowLoopbackHttp: allowLoopback,
        now: _now(),
      );
    } on BrowserConnectAuthException catch (error) {
      return AuthLinkRejected(error);
    }
    if (parsed.hasExpandedScope) {
      return AuthLinkRejected(
        BrowserConnectAuthException(
          BrowserConnectAuthErrorCode.unsupportedScope,
        ),
      );
    }
    return AuthLinkReady(parsed);
  }

  /// Derive only the per-site sign-in ID (BIP-340 x-only hex) for display on
  /// the approval screen, wiping temporary seed and secret copies before
  /// returning.
  String? previewSignInId(
    WalletModel walletModel,
    String origin,
    V2Network activeNetwork,
  ) {
    final seed = walletModel.seed;
    if (!walletModel.initialized || seed == null || seed.isEmpty) {
      return null;
    }
    final seedBytes = walletSeedBytes(seed, walletModel.password ?? '');
    Slip13AuthKey? derived;
    try {
      derived = deriveSlip13AuthKey(
        seedBytes,
        origin,
        allowLoopbackHttp: activeNetwork == V2Network.regtest,
      );
      return derived.pubkeyHex;
    } finally {
      seedBytes.fillRange(0, seedBytes.length, 0);
      derived?.dispose();
    }
  }

  /// Approve [request]: re-check expiry, derive SLIP-0013 key from wallet seed,
  /// sign the `browser-connect-auth/1` challenge, wipe secret copies, persist
  /// the `(origin, pubkey)` grant, and `POST` the JSON result to
  /// `request.callback`.
  Future<AuthApproveOutcome> approve(
    LotusAuthRequest request,
    WalletModel walletModel,
  ) async {
    final current = _now().toUtc();
    if (!parseAuthTimestamp(request.expiresAt).isAfter(current)) {
      return AuthApproveOutcome.fail(
        BrowserConnectAuthErrorCode.expired.defaultMessage,
      );
    }
    final seed = walletModel.seed;
    if (!walletModel.initialized || seed == null || seed.isEmpty) {
      return AuthApproveOutcome.fail(
        BrowserConnectAuthErrorCode.walletUnavailable.defaultMessage,
      );
    }

    final allowLoopback = walletModel.network == V2Network.regtest;
    final seedBytes = walletSeedBytes(seed, walletModel.password ?? '');
    late final WalletAuthenticateResult result;
    try {
      result = signAuthChallenge(
        seed: seedBytes,
        origin: request.origin,
        nonce: request.nonce,
        issuedAt: request.issuedAt,
        expiresAt: request.expiresAt,
        action: request.action,
        now: current,
        allowLoopbackHttp: allowLoopback,
      );
    } on BrowserConnectAuthException catch (error) {
      return AuthApproveOutcome.fail(error.message);
    } finally {
      seedBytes.fillRange(0, seedBytes.length, 0);
    }

    try {
      final statusCode = await _postCallback(request.callback, result.toJson());
      if (statusCode < 200 || statusCode >= 300) {
        return const AuthApproveOutcome.fail(
          'The website did not accept the sign-in response. Please try again.',
        );
      }
    } catch (_) {
      return const AuthApproveOutcome.fail(
        'Could not send the sign-in response to the website.',
      );
    }

    try {
      await _grantsStore.saveGrant(
        SignInGrant(
          origin: result.origin,
          pubkey: result.pubkey,
          createdAt: current.toIso8601String(),
          lastAction: result.action.wireValue,
        ),
      );
    } catch (error) {
      debugPrint('Failed to persist sign-in grant: ${error.runtimeType}');
    }

    return AuthApproveOutcome.ok(result);
  }
}
