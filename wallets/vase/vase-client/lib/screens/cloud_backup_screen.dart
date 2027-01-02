import 'package:flutter/material.dart';
import 'package:lotus_dart/account_backup_client.dart';
import 'package:lotus_dart/account_wallet_envelope.dart';
import 'package:lotus_dart/opaque_client.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/services/cloud_backup_service.dart';
import 'package:vase/widgets/lotus_segmented_pill.dart';

enum _AccountMode { signIn, createAccount, resetPassword }

/// Lotus Account & Encrypted Cloud Backup screen (RFC 9807 OPAQUE password +
/// AES-256-GCM wallet envelope parity with Vase Web `/api/auth/*` and
/// `/api/v1/backups`).
class CloudBackupScreen extends StatefulWidget {
  const CloudBackupScreen({
    super.key,
    this.service,
    this.serverConfig,
  });

  final CloudBackupService? service;
  final VaseServerConfig? serverConfig;

  @override
  State<CloudBackupScreen> createState() => _CloudBackupScreenState();
}

class _CloudBackupScreenState extends State<CloudBackupScreen> {
  late final CloudBackupService _service;
  _AccountMode _mode = _AccountMode.signIn;
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  final _enrollTokenController = TextEditingController();
  final _signupPasswordController = TextEditingController();
  final _signupConfirmController = TextEditingController();
  bool _obscurePassword = true;
  bool _obscureSignupPassword = true;
  bool _lotusUpdates = true;
  bool _hasEnrollLink = false;
  bool _busy = false;
  String? _statusMessage;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _service = widget.service ??
        CloudBackupService(
          serverConfig: widget.serverConfig ?? vaseServerConfig,
        );
  }

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    _enrollTokenController.dispose();
    _signupPasswordController.dispose();
    _signupConfirmController.dispose();
    super.dispose();
  }

  void _switchMode(_AccountMode next) {
    if (_busy || _mode == next) return;
    setState(() {
      _mode = next;
      _errorMessage = null;
      _statusMessage = null;
    });
  }

  String _formatError(Object error) {
    if (error is OpaqueNativeUnavailableException) return error.message;
    if (error is OpaqueProtocolException) {
      return 'Authentication failed. Check your email and Lotus account password.';
    }
    if (error is LotusAccountException) return error.message;
    if (error is BackupServiceException) return error.message;
    if (error is WalletEnvelopeUnlockException) return error.message;
    if (error is InvalidWalletEnvelopeException) return error.message;
    if (error is FormatException) return error.message;
    if (error is ArgumentError) return '${error.message}';
    return 'Lotus account request failed: $error';
  }

  bool _validateSignInInputs() {
    final email = _emailController.text.trim();
    final password = _passwordController.text;
    if (email.isEmpty || !email.contains('@')) {
      setState(() {
        _errorMessage = 'Enter your Lotus account email address.';
        _statusMessage = null;
      });
      return false;
    }
    if (password.isEmpty) {
      setState(() {
        _errorMessage = 'Enter your Lotus account password.';
        _statusMessage = null;
      });
      return false;
    }
    return true;
  }

  Future<void> _handleCreateBackup() async {
    if (_busy || !_validateSignInInputs()) return;
    final walletModel = context.read<WalletModel>();
    final seed = CloudBackupService.extractMasterSeed32(walletModel.seed);
    if (seed == null) {
      setState(() {
        _errorMessage =
            'This wallet uses a legacy recovery phrase. Back it up with a '
            'Recovery Code, or restore a cloud-backed wallet first.';
        _statusMessage = null;
      });
      return;
    }

    setState(() {
      _busy = true;
      _errorMessage = null;
      _statusMessage = null;
    });

    try {
      final result = await _service.createOrUpdateBackup(
        email: _emailController.text.trim(),
        password: _passwordController.text,
        seed: seed,
      );
      if (!mounted) return;
      _passwordController.clear();
      setState(() {
        _statusMessage =
            'Encrypted cloud backup saved and verified (revision ${result.revision}).';
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _errorMessage = _formatError(error));
    } finally {
      zeroBytes(seed);
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _handleRestoreBackup() async {
    if (_busy || !_validateSignInInputs()) return;
    final walletModel = context.read<WalletModel>();

    setState(() {
      _busy = true;
      _errorMessage = null;
      _statusMessage = null;
    });

    CloudBackupRestoreResult? restored;
    try {
      restored = await _service.unlockAndRestoreBackup(
        email: _emailController.text.trim(),
        password: _passwordController.text,
      );
      await walletModel.setSeed(restored.walletMaterial);
      if (!mounted) return;
      _passwordController.clear();
      setState(() {
        _statusMessage =
            'Wallet unlocked and restored from encrypted cloud backup '
            '(revision ${restored!.revision}).';
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _errorMessage = _formatError(error));
    } finally {
      restored?.clearSecrets();
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _handleSendVerificationLink() async {
    if (_busy) return;
    final email = _emailController.text.trim();
    if (email.isEmpty || !email.contains('@')) {
      setState(() {
        _errorMessage = 'Enter your email address.';
        _statusMessage = null;
      });
      return;
    }
    setState(() {
      _busy = true;
      _errorMessage = null;
      _statusMessage = null;
    });
    try {
      await _service.startEnrollment(email);
      if (!mounted) return;
      setState(() {
        _hasEnrollLink = true;
        _statusMessage =
            'Check your inbox (and spam folder) for your verification link. '
            'If you already have a Lotus account, we emailed a sign-in link instead.';
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _errorMessage = _formatError(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _handleCompleteEnrollment() async {
    if (_busy) return;
    final token =
        CloudBackupService.extractEnrollmentToken(_enrollTokenController.text);
    final password = _signupPasswordController.text;
    final confirm = _signupConfirmController.text;
    if (token.isEmpty) {
      setState(() {
        _errorMessage = 'Paste the verification link or code from your email.';
        _statusMessage = null;
      });
      return;
    }
    if (password.length < 12) {
      setState(() {
        _errorMessage = 'Use at least 12 characters for your account password.';
        _statusMessage = null;
      });
      return;
    }
    if (password != confirm) {
      setState(() {
        _errorMessage = 'Passwords do not match.';
        _statusMessage = null;
      });
      return;
    }
    final walletModel = context.read<WalletModel>();
    final seed = CloudBackupService.extractMasterSeed32(walletModel.seed);
    if (seed == null) {
      setState(() {
        _errorMessage =
            'This wallet uses a legacy recovery phrase. Back it up with a '
            'Recovery Code before linking to a Lotus account.';
        _statusMessage = null;
      });
      return;
    }

    setState(() {
      _busy = true;
      _errorMessage = null;
      _statusMessage = null;
    });
    try {
      final result = await _service.enrollAndCreateBackup(
        token: token,
        password: password,
        seed: seed,
        lotusUpdates: _lotusUpdates,
      );
      if (!mounted) return;
      _enrollTokenController.clear();
      _signupPasswordController.clear();
      _signupConfirmController.clear();
      setState(() {
        _mode = _AccountMode.signIn;
        _hasEnrollLink = false;
        _statusMessage =
            'Lotus account created and wallet backed up (revision ${result.revision}).';
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _errorMessage = _formatError(error));
    } finally {
      zeroBytes(seed);
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _handleRequestPasswordReset() async {
    if (_busy) return;
    final email = _emailController.text.trim();
    if (email.isEmpty || !email.contains('@')) {
      setState(() {
        _errorMessage = 'Enter your Lotus account email address.';
        _statusMessage = null;
      });
      return;
    }
    setState(() {
      _busy = true;
      _errorMessage = null;
      _statusMessage = null;
    });
    try {
      await _service.requestPasswordReset(email);
      if (!mounted) return;
      setState(() {
        _statusMessage =
            'If this email belongs to a verified account, check your inbox '
            'for a password reset link.';
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _errorMessage = _formatError(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final nativeReady = _service.isNativeOpaqueAvailable;
    final canBackUp = nativeReady && _service.isNetworkReady && !_busy;
    return Scaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        leading: IconButton(
          splashRadius: AppTheme.splashRadius,
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(Icons.navigate_before),
        ),
        title: const Text(
          'Lotus Account & Cloud Backup',
          style: TextStyle(fontSize: 19),
        ),
        centerTitle: true,
      ),
      body: ListView(
        padding: const EdgeInsets.symmetric(
          horizontal: LotusTokens.space3,
          vertical: LotusTokens.space2,
        ),
        children: [
          LotusSegmentedPill<_AccountMode>(
            selected: _mode,
            onChanged: _switchMode,
            options: const [
              LotusSegmentedOption(
                value: _AccountMode.signIn,
                label: 'Sign In',
              ),
              LotusSegmentedOption(
                value: _AccountMode.createAccount,
                label: 'Create',
              ),
              LotusSegmentedOption(
                value: _AccountMode.resetPassword,
                label: 'Reset',
              ),
            ],
          ),
          const SizedBox(height: LotusTokens.space3),
          if (!_service.isNetworkReady) ...[
            const Text(
              cloudBackupTestnetResetMessage,
              key: ValueKey('cloud-backup-testnet-reset-banner'),
            ),
            const SizedBox(height: LotusTokens.space3),
          ],
          if (!nativeReady && _mode != _AccountMode.resetPassword) ...[
            Material(
              key: const ValueKey('cloud-backup-native-unavailable-banner'),
              color: LotusTokens.darkSurfacePaper,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                side: const BorderSide(color: LotusTokens.darkAccentPrimary),
              ),
              child: const Padding(
                padding: EdgeInsets.all(LotusTokens.space4),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(
                      Icons.info_outline_rounded,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    SizedBox(width: LotusTokens.space3),
                    Expanded(
                      child: Text(
                        'Native RFC 9807 OPAQUE crypto library (liblotus_opaque) '
                        'is not bundled in this runtime. Build the native FFI '
                        'library with sdk/dart/native/opaque_ffi/build.sh to '
                        'enable encrypted cloud backups.',
                        style: TextStyle(
                          color: LotusTokens.darkInkMuted,
                          fontSize: LotusTokens.fontSizeSm,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: LotusTokens.space3),
          ],
          Material(
            color: LotusTokens.darkSurfacePaper,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
              side: const BorderSide(color: LotusTokens.darkBorderDefault),
            ),
            child: Padding(
              padding: const EdgeInsets.all(LotusTokens.space4),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (_mode == _AccountMode.signIn)
                    ..._buildSignInFields(context, canBackUp)
                  else if (_mode == _AccountMode.createAccount)
                    ..._buildCreateAccountFields(context, canBackUp)
                  else
                    ..._buildResetPasswordFields(context),
                  if (_errorMessage != null) ...[
                    const SizedBox(height: LotusTokens.space3),
                    Text(
                      _errorMessage!,
                      key: const ValueKey('cloud-backup-error-text'),
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                        fontSize: LotusTokens.fontSizeSm,
                      ),
                    ),
                  ],
                  if (_statusMessage != null) ...[
                    const SizedBox(height: LotusTokens.space3),
                    Text(
                      _statusMessage!,
                      key: const ValueKey('cloud-backup-status-text'),
                      style: const TextStyle(
                        color: LotusTokens.darkAccentText,
                        fontSize: LotusTokens.fontSizeSm,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  List<Widget> _buildSignInFields(BuildContext context, bool canBackUp) {
    return [
      const Text(
        'Your shared Lotus account works across Citizens and Vase. Backups '
        'are end-to-end encrypted via RFC 9807 OPAQUE — your password and '
        'wallet seed never leave this device.',
        style: TextStyle(
          color: LotusTokens.darkInkMuted,
          fontSize: LotusTokens.fontSizeSm,
        ),
      ),
      const SizedBox(height: LotusTokens.space4),
      TextField(
        key: const ValueKey('cloud-backup-email-input'),
        controller: _emailController,
        enabled: canBackUp,
        keyboardType: TextInputType.emailAddress,
        autocorrect: false,
        enableSuggestions: false,
        decoration: const InputDecoration(
          labelText: 'Lotus Account Email',
          border: OutlineInputBorder(),
        ),
      ),
      const SizedBox(height: LotusTokens.space3),
      TextField(
        key: const ValueKey('cloud-backup-password-input'),
        controller: _passwordController,
        enabled: canBackUp,
        obscureText: _obscurePassword,
        autocorrect: false,
        enableSuggestions: false,
        decoration: InputDecoration(
          labelText: 'Lotus Account Password',
          border: const OutlineInputBorder(),
          suffixIcon: IconButton(
            onPressed: () =>
                setState(() => _obscurePassword = !_obscurePassword),
            icon: Icon(
              _obscurePassword
                  ? Icons.visibility_outlined
                  : Icons.visibility_off_outlined,
            ),
          ),
        ),
      ),
      Align(
        alignment: Alignment.centerRight,
        child: TextButton(
          key: const ValueKey('cloud-backup-forgot-btn'),
          onPressed: _busy ? null : () => _switchMode(_AccountMode.resetPassword),
          child: const Text('Forgot password?'),
        ),
      ),
      const SizedBox(height: LotusTokens.space2),
      FilledButton.icon(
        key: const ValueKey('cloud-backup-upload-btn'),
        onPressed: canBackUp ? _handleCreateBackup : null,
        style: FilledButton.styleFrom(
          backgroundColor: LotusTokens.darkAccentPrimary,
          foregroundColor: LotusTokens.darkInkOnAccent,
          shape: const StadiumBorder(),
          padding: const EdgeInsets.symmetric(vertical: 14),
        ),
        icon: _busy
            ? const SizedBox(
                width: 16,
                height: 16,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            : const Icon(Icons.cloud_upload_outlined),
        label: const Text(
          'Back Up Wallet to Cloud',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      const SizedBox(height: LotusTokens.space2),
      OutlinedButton.icon(
        key: const ValueKey('cloud-backup-restore-btn'),
        onPressed: canBackUp ? _handleRestoreBackup : null,
        style: OutlinedButton.styleFrom(
          shape: const StadiumBorder(),
          padding: const EdgeInsets.symmetric(vertical: 14),
        ),
        icon: const Icon(Icons.cloud_download_outlined),
        label: const Text('Unlock & Restore from Cloud'),
      ),
    ];
  }

  List<Widget> _buildCreateAccountFields(BuildContext context, bool canBackUp) {
    return [
      const Text(
        'Create a free Lotus account (works in both Citizens and Vase) and '
        'encrypt your wallet backup to the cloud.',
        style: TextStyle(
          color: LotusTokens.darkInkMuted,
          fontSize: LotusTokens.fontSizeSm,
        ),
      ),
      const SizedBox(height: LotusTokens.space4),
      TextField(
        key: const ValueKey('cloud-backup-signup-email-input'),
        controller: _emailController,
        enabled: !_busy,
        keyboardType: TextInputType.emailAddress,
        autocorrect: false,
        enableSuggestions: false,
        decoration: const InputDecoration(
          labelText: 'Email Address',
          border: OutlineInputBorder(),
        ),
      ),
      const SizedBox(height: LotusTokens.space3),
      FilledButton.icon(
        key: const ValueKey('cloud-backup-signup-send-btn'),
        onPressed: _busy ? null : _handleSendVerificationLink,
        style: FilledButton.styleFrom(
          backgroundColor: LotusTokens.darkAccentPrimary,
          foregroundColor: LotusTokens.darkInkOnAccent,
          shape: const StadiumBorder(),
          padding: const EdgeInsets.symmetric(vertical: 14),
        ),
        icon: const Icon(Icons.mail_outline_rounded),
        label: const Text(
          'Send Verification Link',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      Align(
        alignment: Alignment.centerLeft,
        child: TextButton(
          key: const ValueKey('cloud-backup-have-link-btn'),
          onPressed: _busy
              ? null
              : () => setState(() => _hasEnrollLink = !_hasEnrollLink),
          child: Text(
            _hasEnrollLink
                ? 'Hide verification link form'
                : 'Already have a verification link?',
          ),
        ),
      ),
      if (_hasEnrollLink) ...[
        const Divider(height: 24),
        TextField(
          key: const ValueKey('cloud-backup-enroll-token-input'),
          controller: _enrollTokenController,
          enabled: canBackUp,
          autocorrect: false,
          enableSuggestions: false,
          decoration: const InputDecoration(
            labelText: 'Verification Link or Code',
            hintText: 'https://wallet.lotus.net/#enroll=…',
            border: OutlineInputBorder(),
          ),
        ),
        const SizedBox(height: LotusTokens.space3),
        TextField(
          key: const ValueKey('cloud-backup-signup-password-input'),
          controller: _signupPasswordController,
          enabled: canBackUp,
          obscureText: _obscureSignupPassword,
          autocorrect: false,
          enableSuggestions: false,
          decoration: InputDecoration(
            labelText: 'New Account Password (12+ chars)',
            border: const OutlineInputBorder(),
            suffixIcon: IconButton(
              onPressed: () => setState(
                () => _obscureSignupPassword = !_obscureSignupPassword,
              ),
              icon: Icon(
                _obscureSignupPassword
                    ? Icons.visibility_outlined
                    : Icons.visibility_off_outlined,
              ),
            ),
          ),
        ),
        const SizedBox(height: LotusTokens.space3),
        TextField(
          key: const ValueKey('cloud-backup-signup-confirm-input'),
          controller: _signupConfirmController,
          enabled: canBackUp,
          obscureText: _obscureSignupPassword,
          autocorrect: false,
          enableSuggestions: false,
          decoration: const InputDecoration(
            labelText: 'Confirm Account Password',
            border: OutlineInputBorder(),
          ),
        ),
        SwitchListTile(
          key: const ValueKey('cloud-backup-signup-updates'),
          contentPadding: EdgeInsets.zero,
          title: const Text('Send me Lotus Updates'),
          subtitle: const Text(
            'Release news and ways to take part, by email. '
            'You can turn it off anytime.',
          ),
          value: _lotusUpdates,
          onChanged: canBackUp
              ? (value) => setState(() => _lotusUpdates = value)
              : null,
        ),
        const SizedBox(height: LotusTokens.space3),
        FilledButton.icon(
          key: const ValueKey('cloud-backup-signup-complete-btn'),
          onPressed: canBackUp ? _handleCompleteEnrollment : null,
          style: FilledButton.styleFrom(
            backgroundColor: LotusTokens.darkAccentPrimary,
            foregroundColor: LotusTokens.darkInkOnAccent,
            shape: const StadiumBorder(),
            padding: const EdgeInsets.symmetric(vertical: 14),
          ),
          icon: const Icon(Icons.verified_user_outlined),
          label: const Text(
            'Create Account & Back Up Wallet',
            style: TextStyle(fontWeight: FontWeight.w700),
          ),
        ),
      ],
    ];
  }

  List<Widget> _buildResetPasswordFields(BuildContext context) {
    return [
      Container(
        key: const ValueKey('cloud-backup-reset-warning'),
        padding: const EdgeInsets.all(LotusTokens.space3),
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.error.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
          border: Border.all(
            color: Theme.of(context).colorScheme.error.withValues(alpha: 0.4),
          ),
        ),
        child: Text(
          'Resetting a forgotten password (instead of changing it while signed '
          'in) cannot decrypt an existing cloud wallet backup. Your wallet '
          'will be lost unless you have your Recovery Code or Recovery Shares.',
          style: TextStyle(
            color: Theme.of(context).colorScheme.error,
            fontSize: LotusTokens.fontSizeSm,
          ),
        ),
      ),
      const SizedBox(height: LotusTokens.space4),
      TextField(
        key: const ValueKey('cloud-backup-reset-email-input'),
        controller: _emailController,
        enabled: !_busy,
        keyboardType: TextInputType.emailAddress,
        autocorrect: false,
        enableSuggestions: false,
        decoration: const InputDecoration(
          labelText: 'Lotus Account Email',
          border: OutlineInputBorder(),
        ),
      ),
      const SizedBox(height: LotusTokens.space3),
      FilledButton.icon(
        key: const ValueKey('cloud-backup-reset-submit-btn'),
        onPressed: _busy ? null : _handleRequestPasswordReset,
        style: FilledButton.styleFrom(
          backgroundColor: LotusTokens.darkAccentPrimary,
          foregroundColor: LotusTokens.darkInkOnAccent,
          shape: const StadiumBorder(),
          padding: const EdgeInsets.symmetric(vertical: 14),
        ),
        icon: const Icon(Icons.lock_reset_rounded),
        label: const Text(
          'Send Password Reset Link',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
    ];
  }
}
