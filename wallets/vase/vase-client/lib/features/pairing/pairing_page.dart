import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/widgets/lotus_segmented_pill.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/connect/browser_connect.dart'
    show buildShortUniversalPairUrl;
import 'package:vase/features/pairing/vase_pairing.dart';
import 'package:vase/services/biometric_lock_service.dart';

/// Pair / Add Device screen supporting domain-separated `vase-pair:v1` QR
/// pairing using the shared [VaseServerConfig].
class PairingPage extends StatefulWidget {
  const PairingPage({
    super.key,
    this.initialPairingCode,
    this.initialBouncerUrl,
    this.serverConfig,
    this.biometricLockService,
  });

  final String? initialPairingCode;
  final String? initialBouncerUrl;
  final VaseServerConfig? serverConfig;
  final BiometricLockService? biometricLockService;

  @override
  State<PairingPage> createState() => _PairingPageState();
}

class _PairingPageState extends State<PairingPage> {
  late String _sessionId;
  late String _pin;
  late final VaseServerConfig _serverConfig;
  late final TextEditingController _codeController;
  late final TextEditingController _pinController;

  String? _parsedCodeBouncerUrl;
  bool _receiving = false;
  bool _sendWalletAuthorized = false;
  String? _statusMessage;
  String? _errorMessage;

  BiometricLockService? _resolveBiometricService() =>
      widget.biometricLockService ??
      Provider.of<BiometricLockService?>(context, listen: false);

  bool get _requiresSendAuth {
    final bio = _resolveBiometricService();
    return bio != null && bio.enabled && !_sendWalletAuthorized;
  }

  Future<void> _authorizeSendWallet() async {
    final bio = _resolveBiometricService();
    if (bio == null || !bio.enabled) {
      setState(() => _sendWalletAuthorized = true);
      return;
    }
    final ok = await bio.authenticateForAction(
      SensitiveWalletAction.pairDevice,
    );
    if (!mounted) return;
    setState(() {
      if (ok) {
        _sendWalletAuthorized = true;
        _errorMessage = null;
      } else {
        _errorMessage =
            bio.lastError ?? 'Authentication required to share your wallet.';
      }
    });
  }

  @override
  void initState() {
    super.initState();
    _sessionId = generatePairingSessionId();
    _pin = generatePairingPin();
    _serverConfig = widget.serverConfig ?? vaseServerConfig;
    _serverConfig.addListener(_onServerConfigChanged);
    if (!_serverConfig.loaded) {
      _serverConfig.load();
    }
    _codeController = TextEditingController(
      text: widget.initialPairingCode ?? '',
    );
    _pinController = TextEditingController();
    if (widget.initialPairingCode != null &&
        widget.initialPairingCode!.trim().isNotEmpty) {
      _receiving = true;
      _prefillFromCode(widget.initialPairingCode!);
    }
  }

  void _onServerConfigChanged() {
    if (mounted) setState(() {});
  }

  String get _activeBouncerUrl {
    final explicit = widget.initialBouncerUrl != null
        ? sanitizeBouncerBaseUrl(widget.initialBouncerUrl!)
        : null;
    return explicit ??
        _parsedCodeBouncerUrl ??
        _serverConfig.endpoints.walletOrigin;
  }

  void _prefillFromCode(String raw) {
    try {
      final parsed = parseVasePairingCode(raw);
      if (parsed.bouncerUrl != null) {
        _parsedCodeBouncerUrl = parsed.bouncerUrl!;
      }
      _pinController.text = parsed.pin;
    } on PairingDomainMismatchException catch (e) {
      _errorMessage = e.toString();
    } on FormatException {
      // Leave manual input editable.
    }
  }

  void _regenerateSession() {
    setState(() {
      _sessionId = generatePairingSessionId();
      _pin = generatePairingPin();
      _errorMessage = null;
      _statusMessage = 'Generated a fresh pairing code.';
    });
  }

  void _validateIncomingCode() {
    try {
      final parsed = parseVasePairingCode(
        _codeController.text,
        separatePin: _pinController.text,
      );
      final effectiveBouncer = parsed.bouncerUrl ?? _activeBouncerUrl;
      setState(() {
        _errorMessage = null;
        _statusMessage =
            'Ready to pair session ${parsed.sessionId.substring(0, 8)}… via $effectiveBouncer';
      });
    } on PairingDomainMismatchException catch (e) {
      setState(() {
        _errorMessage = e.toString();
        _statusMessage = null;
      });
    } on FormatException catch (e) {
      setState(() {
        _errorMessage = e.message;
        _statusMessage = null;
      });
    }
  }

  @override
  void dispose() {
    _serverConfig.removeListener(_onServerConfigChanged);
    _codeController.dispose();
    _pinController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final bouncerUrl = _activeBouncerUrl;
    final qrUri = buildShortUniversalPairUrl(
      sessionId: _sessionId,
      bouncerUrl: bouncerUrl,
    );

    return Scaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        leading: IconButton(
          splashRadius: AppTheme.splashRadius,
          onPressed: () =>
              context.canPop() ? context.pop() : context.go('/settings'),
          icon: const Icon(Icons.navigate_before),
        ),
        title: const Text(
          'Pair / Add Device',
          style: TextStyle(fontSize: LotusTokens.fontSizeXl),
        ),
        centerTitle: true,
      ),
      body: ListView(
        padding: const EdgeInsets.all(LotusTokens.space4),
        children: [
          LotusSegmentedPill<bool>(
            key: const ValueKey('pairing-mode-pill'),
            selected: _receiving,
            options: const [
              LotusSegmentedOption<bool>(value: false, label: 'Send Wallet'),
              LotusSegmentedOption<bool>(value: true, label: 'Receive Wallet'),
            ],
            onChanged: (next) {
              setState(() => _receiving = next);
            },
          ),
          const SizedBox(height: LotusTokens.space3),
          if (!_receiving)
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: LotusTokens.space1),
              child: Text(
                "Copy this device's wallet to another device. Your wallet stays on this device.",
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: LotusTokens.darkInkMuted,
                  fontSize: LotusTokens.fontSizeXs,
                ),
              ),
            )
          else
            Container(
              padding: const EdgeInsets.all(LotusTokens.space3),
              decoration: BoxDecoration(
                color: LotusTokens.darkSemanticWarningBg,
                borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                border: Border.all(
                  color: LotusTokens.darkSemanticWarningBorder,
                ),
              ),
              child: const Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    Icons.warning_amber_rounded,
                    color: LotusTokens.darkSemanticWarningText,
                    size: 18,
                  ),
                  SizedBox(width: LotusTokens.space2),
                  Expanded(
                    child: Text(
                      'Import a wallet from another device. Warning: this replaces the wallet currently on this device.',
                      style: TextStyle(
                        color: LotusTokens.darkSemanticWarningText,
                        fontSize: LotusTokens.fontSizeXs,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          const SizedBox(height: LotusTokens.space4),
          if (!_receiving) ...[
            if (_requiresSendAuth)
              Container(
                key: const ValueKey('pairing-send-biometric-gate'),
                padding: const EdgeInsets.all(LotusTokens.space5),
                decoration: BoxDecoration(
                  color: LotusTokens.darkSurfacePaper,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                  border: Border.all(color: LotusTokens.darkBorderDefault),
                ),
                child: Column(
                  children: [
                    Icon(
                      _resolveBiometricService()?.capabilityIcon ??
                          Icons.lock_outline,
                      size: 40,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    const SizedBox(height: LotusTokens.space3),
                    const Text(
                      'Authentication required',
                      style: TextStyle(
                        color: LotusTokens.darkInkPrimary,
                        fontSize: LotusTokens.fontSizeLg,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: LotusTokens.space2),
                    Text(
                      'Confirm with ${_resolveBiometricService()?.capabilityLabel ?? 'Biometrics'} to reveal your Send Wallet pairing QR and PIN.',
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        color: LotusTokens.darkInkMuted,
                        fontSize: LotusTokens.fontSizeXs,
                      ),
                    ),
                    const SizedBox(height: LotusTokens.space4),
                    FilledButton.icon(
                      key: const ValueKey('pairing-send-unlock-button'),
                      style: FilledButton.styleFrom(
                        backgroundColor: LotusTokens.darkAccentPrimary,
                        foregroundColor: LotusTokens.darkInkOnAccent,
                      ),
                      onPressed: _authorizeSendWallet,
                      icon: Icon(
                        _resolveBiometricService()?.capabilityIcon ??
                            Icons.lock_open,
                        size: 18,
                      ),
                      label: Text(
                        'Unlock with ${_resolveBiometricService()?.capabilityLabel ?? 'Biometrics'}',
                      ),
                    ),
                  ],
                ),
              )
            else
              Container(
              padding: const EdgeInsets.all(LotusTokens.space4),
              decoration: BoxDecoration(
                color: LotusTokens.darkSurfacePaper,
                borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                border: Border.all(color: LotusTokens.darkBorderDefault),
              ),
              child: Column(
                children: [
                  Container(
                    padding: const EdgeInsets.all(LotusTokens.space3),
                    decoration: BoxDecoration(
                      color: Colors.white,
                      borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    ),
                    child: QrImageView(
                      data: qrUri,
                      version: QrVersions.auto,
                      size: 210,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space3),
                  const Text(
                    '6-digit pairing PIN',
                    style: TextStyle(
                      color: LotusTokens.darkInkMuted,
                      fontSize: LotusTokens.fontSizeXs,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space1),
                  Text(
                    '${_pin.substring(0, 3)} ${_pin.substring(3)}',
                    style: const TextStyle(
                      color: LotusTokens.darkInkPrimary,
                      fontSize: LotusTokens.fontSizeX2xl,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 4,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space3),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      OutlinedButton.icon(
                        onPressed: () {
                          Clipboard.setData(
                            ClipboardData(text: '$_sessionId-$_pin'),
                          );
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(
                              content: Text('Copied pairing code'),
                            ),
                          );
                        },
                        icon: const Icon(Icons.copy, size: 18),
                        label: const Text('Copy code'),
                      ),
                      const SizedBox(width: LotusTokens.space2),
                      TextButton.icon(
                        onPressed: _regenerateSession,
                        icon: const Icon(Icons.refresh, size: 18),
                        label: const Text('New code'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ] else ...[
            Container(
              padding: const EdgeInsets.all(LotusTokens.space4),
              decoration: BoxDecoration(
                color: LotusTokens.darkSurfacePaper,
                borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                border: Border.all(color: LotusTokens.darkBorderDefault),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text(
                    'Paste a vase-pair:v1 code or session ID',
                    style: TextStyle(
                      color: LotusTokens.darkInkSecondary,
                      fontSize: LotusTokens.fontSizeSm,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space2),
                  TextField(
                    controller: _codeController,
                    maxLines: 2,
                    decoration: const InputDecoration(
                      hintText: 'vase-pair:v1?s=...&p=...',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space3),
                  TextField(
                    controller: _pinController,
                    keyboardType: TextInputType.number,
                    maxLength: 6,
                    decoration: const InputDecoration(
                      labelText: '6-digit PIN (if entered separately)',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space2),
                  ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: LotusTokens.darkAccentPrimary,
                      foregroundColor: LotusTokens.darkInkOnAccent,
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                    onPressed: _validateIncomingCode,
                    child: const Text('Connect & Pair'),
                  ),
                ],
              ),
            ),
          ],
          if (_errorMessage != null) ...[
            const SizedBox(height: LotusTokens.space3),
            Text(
              _errorMessage!,
              style: const TextStyle(
                color: LotusTokens.darkSemanticDangerText,
                fontSize: LotusTokens.fontSizeSm,
              ),
            ),
          ],
          if (_statusMessage != null) ...[
            const SizedBox(height: LotusTokens.space3),
            Text(
              _statusMessage!,
              style: const TextStyle(
                color: LotusTokens.darkSemanticSuccessText,
                fontSize: LotusTokens.fontSizeSm,
              ),
            ),
          ],
        ],
      ),
    );
  }
}
