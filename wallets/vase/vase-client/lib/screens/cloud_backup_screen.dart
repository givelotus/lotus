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

/// Encrypted Cloud Backup screen (RFC 9807 OPAQUE password + AES-256-GCM
/// wallet envelope parity with Vase PWA `/api/v1/backups`).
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
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  bool _obscurePassword = true;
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
    super.dispose();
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
    return 'Cloud backup request failed: $error';
  }

  bool _validateInputs() {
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
    if (_busy || !_validateInputs()) return;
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
    if (_busy || !_validateInputs()) return;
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
          'Encrypted Cloud Backup',
          style: TextStyle(fontSize: 20),
        ),
        centerTitle: true,
      ),
      body: ListView(
        padding: const EdgeInsets.symmetric(
          horizontal: LotusTokens.space3,
          vertical: LotusTokens.space2,
        ),
        children: [
          if (!_service.isNetworkReady) ...[
            const Text(
              cloudBackupTestnetResetMessage,
              key: ValueKey('cloud-backup-testnet-reset-banner'),
            ),
            const SizedBox(height: LotusTokens.space3),
          ],
          if (!nativeReady) ...[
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
                  const Text(
                    'End-to-end encrypted with your Lotus account password via '
                    'RFC 9807 OPAQUE. Your password and wallet seed never leave '
                    'this device.',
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
                        onPressed: () => setState(
                          () => _obscurePassword = !_obscurePassword,
                        ),
                        icon: Icon(
                          _obscurePassword
                              ? Icons.visibility_outlined
                              : Icons.visibility_off_outlined,
                        ),
                      ),
                    ),
                  ),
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
                  const SizedBox(height: LotusTokens.space4),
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
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
