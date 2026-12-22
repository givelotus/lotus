import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/widgets/lotus_segmented_pill.dart';
import 'package:vase/crypto/recovery_code.dart' as lrc;
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/services/biometric_lock_service.dart';
import 'package:vase/wallet/recovery_material.dart';

class RecoveryPage extends StatefulWidget {
  const RecoveryPage({
    super.key,
    this.initialRestore = false,
    this.biometricLockService,
  });
  final bool initialRestore;
  final BiometricLockService? biometricLockService;

  @override
  State<RecoveryPage> createState() => _RecoveryPageState();
}

enum _ChecksumState { empty, valid, incomplete, invalid }

class _RecoveryPageState extends State<RecoveryPage>
    with WidgetsBindingObserver {
  final _input = TextEditingController();
  WalletModel? _wallet;
  String? _material;
  String? _password;
  String? _recoveryCode;
  bool _revealed = false;
  List<String> _shares = [];
  bool _restore = false, _busy = false, _verified = false;
  String? _error;
  int _scheme = 0;
  static const _schemes = [(2, 3), (3, 5), (5, 7), (6, 10)];

  @override
  void initState() {
    super.initState();
    _restore = widget.initialRestore;
    _input.addListener(_onInputChanged);
    WidgetsBinding.instance.addObserver(this);
  }

  void _onInputChanged() {
    if (mounted) setState(() {});
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final next = context.read<WalletModel>();
    if (!identical(next, _wallet)) {
      _wallet?.removeListener(_walletChanged);
      _wallet = next;
      _wallet!.addListener(_walletChanged);
      _material = next.seed;
      _password = next.password;
    }
  }

  void _walletChanged() {
    if (_wallet!.seed == _material && _wallet!.password == _password) return;
    _material = _wallet!.seed;
    _password = _wallet!.password;
    _clearSecrets();
  }

  void _clearSecrets() {
    if (!mounted) return;
    setState(() {
      _recoveryCode = null;
      _revealed = false;
      _shares = [];
      _verified = false;
      _error = null;
    });
    _input.clear();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) _clearSecrets();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _wallet?.removeListener(_walletChanged);
    _input.removeListener(_onInputChanged);
    _input.dispose();
    _recoveryCode = null;
    _shares = [];
    super.dispose();
  }

  BiometricLockService? _resolveBiometricService() =>
      widget.biometricLockService ??
      Provider.of<BiometricLockService?>(context, listen: false);

  Future<void> _toggleRevealRecoveryCode() async {
    if (_revealed) {
      setState(() {
        _revealed = false;
        _recoveryCode = null;
      });
      return;
    }
    final bio = _resolveBiometricService();
    if (bio != null && bio.enabled) {
      final ok = await bio.authenticateForAction(
        SensitiveWalletAction.revealRecoveryCode,
      );
      if (!mounted) return;
      if (!ok) {
        setState(
          () => _error =
              bio.lastError ??
              'Authentication required to reveal your Recovery Code.',
        );
        return;
      }
    }
    try {
      final material = _wallet?.seed;
      if (material == null || material.isEmpty || _wallet?.initialized != true) {
        throw StateError('Wallet unavailable');
      }
      final code = encodeWalletRecoveryCode(material, _wallet!.password ?? '');
      setState(() {
        _recoveryCode = code;
        _revealed = true;
        _error = null;
      });
    } catch (_) {
      setState(
        () => _error = 'Unable to derive your Recovery Code.',
      );
    }
  }

  Future<void> _generateShares() async {
    final bio = _resolveBiometricService();
    if (bio != null && bio.enabled) {
      final ok = await bio.authenticateForAction(
        SensitiveWalletAction.revealRecoveryCode,
      );
      if (!mounted) return;
      if (!ok) {
        setState(
          () => _error =
              bio.lastError ??
              'Authentication required to create recovery shares.',
        );
        return;
      }
    }
    setState(() {
      _shares = [];
      _verified = false;
      _error = null;
    });
    try {
      final material = _wallet?.seed;
      if (material == null || material.isEmpty || _wallet?.initialized != true) {
        throw StateError('Wallet unavailable');
      }
      final scheme = _schemes[_scheme];
      final shares = encodeWalletRecoveryShares(
        material,
        _wallet!.password ?? '',
        threshold: scheme.$1,
        shareCount: scheme.$2,
      );
      setState(() => _shares = shares);
    } catch (_) {
      setState(
        () => _error =
            'Unable to create recovery shares. Existing wallet is unchanged.',
      );
    }
  }

  ({
    _ChecksumState state,
    String message,
  }) _inspectInput(String raw) {
    final tokens =
        raw.trim().split(RegExp(r'\s+')).where((t) => t.isNotEmpty).toList();
    if (tokens.isEmpty) {
      return (state: _ChecksumState.empty, message: '');
    }
    if (tokens.first.toLowerCase().startsWith('fr1')) {
      try {
        materialFromShares(tokens);
        return (
          state: _ChecksumState.valid,
          message: 'Valid legacy recovery shares (${tokens.length})',
        );
      } catch (_) {
        return (
          state: _ChecksumState.invalid,
          message: 'Invalid or incomplete legacy recovery shares',
        );
      }
    }
    if (tokens.length == 1) {
      final token = tokens.first;
      if (!lrc.validateRecoveryCodeChecksum(token)) {
        return (
          state: _ChecksumState.invalid,
          message: 'Invalid recovery code checksum',
        );
      }
      try {
        final decoded = lrc.decodeRecoveryCode(token);
        if (decoded.threshold == 0 && decoded.index == lrc.recoveryCodeSecretIndex) {
          return (
            state: _ChecksumState.valid,
            message: 'Valid Recovery Code',
          );
        }
        return (
          state: _ChecksumState.incomplete,
          message:
              '1 of ${decoded.threshold} shares entered (ID ${decoded.identifier})',
        );
      } catch (_) {
        return (
          state: _ChecksumState.invalid,
          message: 'Invalid Recovery Code format',
        );
      }
    }

    for (var i = 0; i < tokens.length; i++) {
      if (!lrc.validateRecoveryCodeChecksum(tokens[i])) {
        return (
          state: _ChecksumState.invalid,
          message: 'Share ${i + 1} has an invalid checksum',
        );
      }
    }
    try {
      final parsed = <lrc.RecoveryShare>[
        for (final t in tokens) lrc.decodeRecoveryCode(t),
      ];
      final first = parsed.first;
      if (first.threshold == 0) {
        return (
          state: _ChecksumState.invalid,
          message: 'A Recovery Code cannot be combined with other shares',
        );
      }
      final seenIndices = <String>{};
      for (final share in parsed) {
        if (share.threshold != first.threshold ||
            share.identifier != first.identifier ||
            share.payload.length != first.payload.length) {
          return (
            state: _ChecksumState.invalid,
            message:
                'Mismatched share ID "${share.identifier}" (expected ID ${first.identifier})',
          );
        }
        if (share.index == lrc.recoveryCodeSecretIndex) {
          return (
            state: _ChecksumState.invalid,
            message: 'Unexpected secret share index "s"',
          );
        }
        if (!seenIndices.add(share.index)) {
          return (
            state: _ChecksumState.invalid,
            message: 'Duplicate share index "${share.index}"',
          );
        }
      }
      if (tokens.length < first.threshold) {
        return (
          state: _ChecksumState.incomplete,
          message:
              '${tokens.length} of ${first.threshold} shares entered (ID ${first.identifier})',
        );
      }
      if (tokens.length > first.threshold) {
        return (
          state: _ChecksumState.invalid,
          message:
              'Too many shares: enter exactly ${first.threshold} shares (ID ${first.identifier})',
        );
      }
      materialFromRecoveryInput(raw);
      return (
        state: _ChecksumState.valid,
        message:
            '${tokens.length} of ${first.threshold} shares ready (ID ${first.identifier})',
      );
    } catch (e) {
      return (
        state: _ChecksumState.invalid,
        message: e is FormatException
            ? e.message
            : 'Shares do not match or cannot be combined',
      );
    }
  }

  Future<void> _import() async {
    if (_busy) return;
    final text = _input.text.trim();
    String material;
    try {
      if (text.toLowerCase().startsWith('fr1')) {
        material = materialFromShares(
          text.split(RegExp(r'\s+')).where((t) => t.isNotEmpty).toList(),
        );
      } else {
        material = materialFromRecoveryInput(text);
      }
    } catch (_) {
      setState(
        () => _error =
            'Enter a valid Recovery Code or matching Recovery Shares.',
      );
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          backgroundColor: LotusTokens.darkSurfacePaper,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(LotusTokens.radiusXl),
            side: const BorderSide(color: LotusTokens.darkBorderDefault),
          ),
          title: const Text('Replace this wallet?'),
          content: const Text(
            'Make sure you have saved your current Recovery Code. This replaces the wallet on this device.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              style: FilledButton.styleFrom(
                backgroundColor: LotusTokens.darkAccentPrimary,
                foregroundColor: LotusTokens.darkInkOnAccent,
              ),
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Restore wallet'),
            ),
          ],
        ),
      );
      if (confirmed != true || !mounted) return;
      await _wallet!.setSeed(material, password: '');
      if (!mounted) return;
      _clearSecrets();
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Wallet restored')));
      await maybeShowBiometricOnboardingPrompt(
        context,
        service: _resolveBiometricService(),
      );
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = 'Unable to restore. Existing wallet was not replaced.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _verifyBackup() async {
    if (_material == null) return;
    final verified = await showDialog<bool>(
      context: context,
      builder: (_) => _VerifyBackupDialog(
        verify: (text) {
          final restored = text.trim().toLowerCase().startsWith('fr1')
              ? materialFromShares(
                  text.trim().split(RegExp(r'\s+')),
                )
              : materialFromRecoveryInput(text);
          final expected = walletSeedBytes(_material!, _password ?? '');
          final actual = walletSeedBytes(restored, '');
          try {
            var difference = actual.length ^ expected.length;
            for (var i = 0; i < actual.length && i < expected.length; i++) {
              difference |= actual[i] ^ expected[i];
            }
            return difference == 0;
          } finally {
            expected.fillRange(0, expected.length, 0);
            actual.fillRange(0, actual.length, 0);
          }
        },
      ),
    );
    if (!mounted || verified != true) return;
    setState(() {
      _verified = true;
      _error = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final validation = _inspectInput(_input.text);
    return Scaffold(
      backgroundColor: LotusTokens.darkSurfaceBg,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        title: Text(
          _restore ? 'Restore Recovery Code' : 'Recovery Code',
          style: const TextStyle(fontSize: 20),
        ),
        centerTitle: true,
      ),
      body: ListView(
        padding: const EdgeInsets.all(LotusTokens.space4),
        children: [
          LotusSegmentedPill<bool>(
            key: const ValueKey('recovery-mode-pill'),
            selected: _restore,
            options: const [
              LotusSegmentedOption<bool>(value: false, label: 'Recovery Code'),
              LotusSegmentedOption<bool>(value: true, label: 'Restore'),
            ],
            onChanged: _busy
                ? null
                : (next) {
                    _clearSecrets();
                    setState(() => _restore = next);
                  },
          ),
          const SizedBox(height: LotusTokens.space5),
          if (!_restore) ...[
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
                    'Recovery Code',
                    style: TextStyle(
                      color: LotusTokens.darkInkPrimary,
                      fontSize: LotusTokens.fontSizeBase,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space1),
                  const Text(
                    'Store this Recovery Code offline. Anyone with this code can restore your wallet.',
                    style: TextStyle(
                      color: LotusTokens.darkInkMuted,
                      fontSize: LotusTokens.fontSizeSm,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space3),
                  if (_revealed && _recoveryCode != null) ...[
                    Container(
                      padding: const EdgeInsets.all(LotusTokens.space3),
                      decoration: BoxDecoration(
                        color: LotusTokens.darkSurfaceSubtle,
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusMd,
                        ),
                      ),
                      child: SelectableText(
                        _recoveryCode!,
                        key: const ValueKey('lotus-recovery-code'),
                        style: const TextStyle(
                          fontFamily: 'monospace',
                          color: LotusTokens.darkInkPrimary,
                          fontSize: LotusTokens.fontSizeSm,
                        ),
                      ),
                    ),
                    const SizedBox(height: LotusTokens.space2),
                    Row(
                      children: [
                        OutlinedButton.icon(
                          onPressed: _toggleRevealRecoveryCode,
                          icon: const Icon(Icons.visibility_off, size: 18),
                          label: const Text('Hide'),
                        ),
                        const SizedBox(width: LotusTokens.space2),
                        FilledButton.icon(
                          style: FilledButton.styleFrom(
                            backgroundColor: LotusTokens.darkAccentPrimary,
                            foregroundColor: LotusTokens.darkInkOnAccent,
                          ),
                          onPressed: () {
                            Clipboard.setData(
                              ClipboardData(text: _recoveryCode!),
                            );
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(
                                content: Text('Copied Recovery Code'),
                                duration: Duration(seconds: 2),
                              ),
                            );
                          },
                          icon: const Icon(Icons.copy, size: 18),
                          label: const Text('Copy Recovery Code'),
                        ),
                      ],
                    ),
                  ] else
                    FilledButton.icon(
                      key: const ValueKey('reveal-recovery-code'),
                      style: FilledButton.styleFrom(
                        backgroundColor: LotusTokens.darkAccentPrimary,
                        foregroundColor: LotusTokens.darkInkOnAccent,
                      ),
                      onPressed: _toggleRevealRecoveryCode,
                      icon: const Icon(Icons.visibility, size: 18),
                      label: const Text('Reveal Recovery Code'),
                    ),
                  const SizedBox(height: LotusTokens.space3),
                  OutlinedButton.icon(
                    key: const ValueKey('verify-backup-btn'),
                    onPressed: _material == null ? null : _verifyBackup,
                    icon: const Icon(Icons.verified_user_outlined, size: 18),
                    label: const Text('Test my backup'),
                  ),
                  if (_verified)
                    const Padding(
                      padding: EdgeInsets.only(top: LotusTokens.space2),
                      child: Text(
                        'Recovery backup verified',
                        key: ValueKey('backup-verified'),
                        style: TextStyle(
                          color: LotusTokens.darkSemanticSuccessText,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: LotusTokens.space5),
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
                    'Recovery Shares (Optional)',
                    style: TextStyle(
                      color: LotusTokens.darkInkPrimary,
                      fontSize: LotusTokens.fontSizeBase,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space1),
                  const Text(
                    'Split your wallet into k-of-n Recovery Shares stored in separate places.',
                    style: TextStyle(
                      color: LotusTokens.darkInkMuted,
                      fontSize: LotusTokens.fontSizeSm,
                    ),
                  ),
                  const SizedBox(height: LotusTokens.space3),
                  Row(
                    children: [
                      const Text(
                        'Recovery scheme',
                        style: TextStyle(
                          color: LotusTokens.darkInkSecondary,
                          fontSize: LotusTokens.fontSizeSm,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const Spacer(),
                      OutlinedButton.icon(
                        key: const ValueKey('scheme-cycle-pill'),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: LotusTokens.darkAccentText,
                          backgroundColor: LotusTokens.darkAccentBg,
                          side: const BorderSide(
                            color: LotusTokens.darkAccentBorder,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                          ),
                          padding: const EdgeInsets.symmetric(
                            horizontal: LotusTokens.space4,
                            vertical: LotusTokens.space2,
                          ),
                        ),
                        onPressed: () {
                          HapticFeedback.selectionClick();
                          setState(() {
                            _scheme = (_scheme + 1) % _schemes.length;
                            _shares = [];
                            _verified = false;
                          });
                        },
                        icon: const Icon(Icons.tune, size: 16),
                        label: Text(
                          '${_schemes[_scheme].$1} of ${_schemes[_scheme].$2}',
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: LotusTokens.space3),
                  FilledButton(
                    onPressed: _generateShares,
                    child: const Text('Generate recovery shares'),
                  ),
                  if (_shares.isNotEmpty) ...[
                    const SizedBox(height: LotusTokens.space3),
                    for (var i = 0; i < _shares.length; i++)
                      Container(
                        margin: const EdgeInsets.only(bottom: LotusTokens.space2),
                        padding: const EdgeInsets.all(LotusTokens.space3),
                        decoration: BoxDecoration(
                          color: LotusTokens.darkSurfaceSubtle,
                          borderRadius: BorderRadius.circular(
                            LotusTokens.radiusMd,
                          ),
                          border: Border.all(
                            color: LotusTokens.darkBorderSubtle,
                          ),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Share ${i + 1} of ${_shares.length}',
                              style: const TextStyle(
                                color: LotusTokens.darkAccentText,
                                fontSize: LotusTokens.fontSizeXs,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            const SizedBox(height: 4),
                            SelectableText(
                              _shares[i],
                              style: const TextStyle(
                                fontFamily: 'monospace',
                                color: LotusTokens.darkInkPrimary,
                                fontSize: LotusTokens.fontSizeXs,
                              ),
                            ),
                            TextButton.icon(
                              onPressed: () => Clipboard.setData(
                                ClipboardData(text: _shares[i]),
                              ),
                              icon: const Icon(Icons.copy, size: 16),
                              label: Text('Copy share ${i + 1}'),
                            ),
                          ],
                        ),
                      ),
                  ],
                ],
              ),
            ),
          ] else ...[
            const Text(
              'Paste a single Recovery Code or your required Recovery Shares (one per line).',
              style: TextStyle(
                color: LotusTokens.darkInkSecondary,
                fontSize: LotusTokens.fontSizeSm,
              ),
            ),
            const SizedBox(height: LotusTokens.space3),
            TextField(
              key: const ValueKey('recovery-input'),
              controller: _input,
              minLines: 4,
              maxLines: 8,
              autocorrect: false,
              enableSuggestions: false,
              enableIMEPersonalizedLearning: false,
              style: const TextStyle(fontFamily: 'monospace'),
              decoration: InputDecoration(
                labelText: 'Recovery Code or Recovery Shares',
                filled: true,
                fillColor: LotusTokens.darkSurfacePaper,
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                ),
              ),
            ),
            if (validation.state != _ChecksumState.empty) ...[
              const SizedBox(height: LotusTokens.space2),
              Row(
                key: const ValueKey('checksum-status'),
                children: [
                  Icon(
                    validation.state == _ChecksumState.valid
                        ? Icons.check_circle_outline
                        : validation.state == _ChecksumState.incomplete
                            ? Icons.info_outline
                            : Icons.error_outline,
                    size: 18,
                    color: validation.state == _ChecksumState.valid
                        ? LotusTokens.darkSemanticSuccessText
                        : validation.state == _ChecksumState.incomplete
                            ? LotusTokens.darkSemanticInfoText
                            : LotusTokens.darkSemanticDangerText,
                  ),
                  const SizedBox(width: LotusTokens.space2),
                  Expanded(
                    child: Text(
                      validation.message,
                      style: TextStyle(
                        fontSize: LotusTokens.fontSizeXs,
                        color: validation.state == _ChecksumState.valid
                            ? LotusTokens.darkSemanticSuccessText
                            : validation.state == _ChecksumState.incomplete
                                ? LotusTokens.darkSemanticInfoText
                                : LotusTokens.darkSemanticDangerText,
                      ),
                    ),
                  ),
                ],
              ),
            ],
            const SizedBox(height: LotusTokens.space4),
            FilledButton(
              style: FilledButton.styleFrom(
                backgroundColor: LotusTokens.darkAccentPrimary,
                foregroundColor: LotusTokens.darkInkOnAccent,
              ),
              onPressed: _busy ? null : _import,
              child: Text(_busy ? 'Restoring…' : 'Restore'),
            ),
          ],
          if (_error != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: LotusTokens.space4),
              child: Text(
                _error!,
                key: const ValueKey('recovery-error'),
                style: const TextStyle(
                  color: LotusTokens.darkSemanticDangerText,
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _VerifyBackupDialog extends StatefulWidget {
  const _VerifyBackupDialog({required this.verify});
  final bool Function(String) verify;

  @override
  State<_VerifyBackupDialog> createState() => _VerifyBackupDialogState();
}

class _VerifyBackupDialogState extends State<_VerifyBackupDialog>
    with WidgetsBindingObserver {
  final _input = TextEditingController();
  bool _invalid = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) _input.clear();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
        backgroundColor: LotusTokens.darkSurfacePaper,
        title: const Text('Verify Recovery Code'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(
              'Paste your saved Recovery Code or Recovery Shares to confirm they match this wallet. Nothing will be changed.',
              style: TextStyle(
                color: LotusTokens.darkInkSecondary,
                fontSize: LotusTokens.fontSizeXs,
              ),
            ),
            const SizedBox(height: LotusTokens.space3),
            TextField(
              key: const ValueKey('verify-shares'),
              controller: _input,
              minLines: 3,
              maxLines: 6,
              autocorrect: false,
              enableSuggestions: false,
              enableIMEPersonalizedLearning: false,
              style: const TextStyle(fontFamily: 'monospace'),
              decoration: const InputDecoration(
                labelText: 'Recovery Code or Recovery Shares',
              ),
            ),
            if (_invalid)
              const Padding(
                padding: EdgeInsets.only(top: 8),
                child: Text(
                  'Recovery Code or Recovery Shares do not match this wallet',
                  style: TextStyle(color: LotusTokens.darkSemanticDangerText),
                ),
              ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () {
              try {
                if (widget.verify(_input.text)) {
                  Navigator.pop(context, true);
                  return;
                }
              } catch (_) {}
              setState(() => _invalid = true);
            },
            child: const Text('Verify'),
          ),
        ],
      );
}
