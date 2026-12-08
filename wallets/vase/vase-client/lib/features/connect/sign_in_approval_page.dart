import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/connect/sign_in_controller.dart';
import 'package:vase/features/wallet/wallet_model.dart';

class SignInApprovalPage extends StatefulWidget {
  const SignInApprovalPage({
    super.key,
    required this.request,
    required this.controller,
  });

  final LotusAuthRequest request;
  final SignInController controller;

  @override
  State<SignInApprovalPage> createState() => _SignInApprovalPageState();
}

class _SignInApprovalPageState extends State<SignInApprovalPage> {
  bool _submitting = false;
  bool _completed = false;
  String? _cachedSignInId;
  String? _cachedSeedMarker;

  void _closePage({String? snackBarMessage}) {
    if (!mounted) return;
    final messenger = ScaffoldMessenger.maybeOf(context);
    if (context.canPop()) {
      context.pop();
    } else {
      context.go('/');
    }
    if (snackBarMessage != null) {
      messenger?.showSnackBar(SnackBar(content: Text(snackBarMessage)));
    }
  }

  Future<void> _handleApprove() async {
    if (_submitting || _completed) return;
    setState(() => _submitting = true);
    _completed = true;
    final outcome = await widget.controller.approve(
      widget.request,
      context.read<WalletModel>(),
    );
    _closePage(
      snackBarMessage: outcome.ok
          ? 'Signed in to ${widget.request.domain}.'
          : outcome.errorMessage,
    );
  }

  void _handleDecline() {
    if (_submitting || _completed) return;
    _completed = true;
    _closePage(snackBarMessage: 'Sign-in declined.');
  }

  String? _resolvePreviewId(WalletModel walletModel) {
    final marker = '${walletModel.initialized}:${walletModel.seed?.hashCode}';
    if (_cachedSeedMarker == marker) return _cachedSignInId;
    _cachedSeedMarker = marker;
    try {
      _cachedSignInId = widget.controller.previewSignInId(
        walletModel,
        widget.request.origin,
        walletModel.network,
      );
    } catch (_) {
      _cachedSignInId = null;
    }
    return _cachedSignInId;
  }

  String _actionLabel(WalletAuthenticateAction action) => switch (action) {
    WalletAuthenticateAction.login => 'Sign in',
    WalletAuthenticateAction.signup => 'Create account',
    WalletAuthenticateAction.link => 'Link to existing account',
  };

  @override
  Widget build(BuildContext context) {
    final walletModel = context.watch<WalletModel>();
    final signInId = _resolvePreviewId(walletModel);
    final walletUnavailable =
        !walletModel.initialized && walletModel.balance?.error != null;
    final canApprove =
        !_submitting && walletModel.initialized && signInId != null;
    final statement = widget.request.statement;
    final theme = Theme.of(context);

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) {
          _handleDecline();
        }
      },
      child: Scaffold(
        appBar: AppBar(
          backgroundColor: Colors.transparent,
          elevation: 0,
          leading: IconButton(
            splashRadius: AppTheme.splashRadius,
            onPressed: _submitting ? null : _handleDecline,
            icon: const Icon(Icons.close),
            tooltip: 'Close',
          ),
          title: const Text('Sign in with Vase', style: TextStyle(fontSize: 20)),
          centerTitle: true,
        ),
        body: SafeArea(
          child: Column(
            children: [
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
                  children: [
                    Card(
                      elevation: 0,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                        side: BorderSide(
                          color: theme.dividerColor.withValues(alpha: 0.4),
                        ),
                      ),
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Website',
                              style: theme.textTheme.labelMedium?.copyWith(
                                color: theme.hintColor,
                              ),
                            ),
                            const SizedBox(height: 6),
                            Text(
                              widget.request.origin,
                              style: theme.textTheme.titleLarge?.copyWith(
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                            const SizedBox(height: 8),
                            Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Icon(
                                  Icons.info_outline,
                                  size: 16,
                                  color: theme.hintColor,
                                ),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: Text(
                                    'Reported by the website. Vase cannot verify which app opened this link — check the web address before approving.',
                                    style: theme.textTheme.bodySmall?.copyWith(
                                      color: theme.hintColor,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(height: 12),
                    if (statement != null) ...[
                      Card(
                        elevation: 0,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(14),
                          side: BorderSide(
                            color: theme.dividerColor.withValues(alpha: 0.4),
                          ),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'Message from ${widget.request.domain}',
                                style: theme.textTheme.labelMedium?.copyWith(
                                  color: theme.hintColor,
                                ),
                              ),
                              const SizedBox(height: 6),
                              Text(
                                statement,
                                style: theme.textTheme.bodyLarge,
                              ),
                            ],
                          ),
                        ),
                      ),
                      const SizedBox(height: 12),
                    ],
                    Card(
                      elevation: 0,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                        side: BorderSide(
                          color: theme.dividerColor.withValues(alpha: 0.4),
                        ),
                      ),
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Icon(
                                  Icons.verified_user_outlined,
                                  size: 18,
                                  color: theme.colorScheme.primary,
                                ),
                                const SizedBox(width: 8),
                                Text(
                                  'Identity only',
                                  style: theme.textTheme.titleSmall?.copyWith(
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 6),
                            Text(
                              'Sign in only. This does not share your wallet balance, wallet addresses, or permission to spend funds.',
                              style: theme.textTheme.bodyMedium,
                            ),
                            const SizedBox(height: 12),
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Text(
                                  'Action',
                                  style: theme.textTheme.labelMedium?.copyWith(
                                    color: theme.hintColor,
                                  ),
                                ),
                                Text(
                                  _actionLabel(widget.request.action),
                                  style: theme.textTheme.bodyMedium?.copyWith(
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 12),
                            Text(
                              'Sign-in ID for this site',
                              style: theme.textTheme.labelMedium?.copyWith(
                                color: theme.hintColor,
                              ),
                            ),
                            const SizedBox(height: 4),
                            if (walletUnavailable)
                              Text(
                                'Wallet is unavailable on this device.',
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: theme.colorScheme.error,
                                ),
                              )
                            else if (signInId == null)
                              const Padding(
                                padding: EdgeInsets.symmetric(vertical: 4),
                                child: SizedBox(
                                  width: 16,
                                  height: 16,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                ),
                              )
                            else
                              SelectableText(
                                signInId,
                                style: theme.textTheme.bodySmall?.copyWith(
                                  fontFamily: 'monospace',
                                  fontSize: 11,
                                  color: theme.hintColor,
                                ),
                              ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 8, 20, 20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    ElevatedButton(
                      onPressed: canApprove ? _handleApprove : null,
                      style: ElevatedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                      child: _submitting
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Text('Approve'),
                    ),
                    const SizedBox(height: 10),
                    OutlinedButton(
                      onPressed: _submitting ? null : _handleDecline,
                      style: OutlinedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                      child: const Text('Decline'),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
