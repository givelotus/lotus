import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/connect/browser_connect.dart'
    show buildShortUniversalPairUrl;
import 'package:vase/features/pairing/vase_pairing.dart';

/// Pair / Add Device screen supporting domain-separated `vase-pair:v1` QR
/// pairing using the shared [VaseServerConfig].
class PairingPage extends StatefulWidget {
  const PairingPage({
    super.key,
    this.initialPairingCode,
    this.initialBouncerUrl,
    this.serverConfig,
  });

  final String? initialPairingCode;
  final String? initialBouncerUrl;
  final VaseServerConfig? serverConfig;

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
  String? _statusMessage;
  String? _errorMessage;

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
          _PairingModePill(
            receiving: _receiving,
            onChanged: (next) {
              if (_receiving != next) {
                HapticFeedback.selectionClick();
                setState(() => _receiving = next);
              }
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

class _PairingModePill extends StatelessWidget {
  const _PairingModePill({
    required this.receiving,
    required this.onChanged,
  });

  final bool receiving;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) => Container(
    key: const ValueKey('pairing-mode-pill'),
    height: 44,
    padding: const EdgeInsets.all(LotusTokens.space1),
    decoration: BoxDecoration(
      color: LotusTokens.darkSurfaceSubtle,
      borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
      border: Border.all(color: LotusTokens.darkBorderDefault),
    ),
    child: LayoutBuilder(
      builder: (context, constraints) {
        final segmentWidth = constraints.maxWidth / 2;
        return Stack(
          children: [
            AnimatedAlign(
              duration: const Duration(milliseconds: 220),
              curve: Curves.easeOutCubic,
              alignment:
                  receiving ? Alignment.centerRight : Alignment.centerLeft,
              child: Container(
                width: segmentWidth,
                height: double.infinity,
                decoration: BoxDecoration(
                  color: LotusTokens.darkAccentPrimary,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                ),
              ),
            ),
            Row(
              children: [
                Expanded(
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => onChanged(false),
                    child: Center(
                      child: Text(
                        'Send Wallet',
                        style: TextStyle(
                          color: !receiving
                              ? LotusTokens.darkInkOnAccent
                              : LotusTokens.darkInkMuted,
                          fontSize: LotusTokens.fontSizeSm,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
                ),
                Expanded(
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => onChanged(true),
                    child: Center(
                      child: Text(
                        'Receive Wallet',
                        style: TextStyle(
                          color: receiving
                              ? LotusTokens.darkInkOnAccent
                              : LotusTokens.darkInkMuted,
                          fontSize: LotusTokens.fontSizeSm,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ],
        );
      },
    ),
  );
}
