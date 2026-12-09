import 'dart:async';
import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:local_auth/local_auth.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/wallet/storage/secure_storage.dart';

/// Persisted preference key for whether biometric / device passcode lock is on.
const String biometricLockEnabledStorageKey = 'vase_biometric_lock_enabled_v1';

/// Persisted flag indicating whether the post-create/restore onboarding prompt
/// has already been shown or dismissed.
const String biometricOnboardingPromptedStorageKey =
    'vase_biometric_onboarding_prompted_v1';

/// Default grace period before re-locking when returning from background.
const Duration defaultBiometricGracePeriod = Duration(seconds: 30);

/// Detected local authentication capability on the current device.
enum BiometricCapabilityKind {
  faceId,
  touchId,
  biometrics,
  devicePasscode,
  unavailable,
}

/// Sensitive actions gated by biometric / device passcode confirmation when
/// lock is enabled.
enum SensitiveWalletAction {
  sendPayment('Authenticate to confirm and send XPI'),
  revealRecoveryCode('Authenticate to reveal your Recovery Code'),
  pairDevice('Authenticate to share your wallet with another device');

  const SensitiveWalletAction(this.localizedReason);
  final String localizedReason;
}

/// Manages hardware biometric capability detection, persisted lock preference,
/// fail-closed cold-launch/resume lock state, and sensitive-action gating.
class BiometricLockService extends ChangeNotifier {
  BiometricLockService({
    LocalAuthentication? localAuth,
    FlutterSecureStorage? storage,
    this.gracePeriod = defaultBiometricGracePeriod,
    DateTime Function()? clock,
    TargetPlatform? platformOverride,
  }) : _localAuth = localAuth ?? LocalAuthentication(),
       _storage = storage ?? walletSecureStorage,
       _clock = clock ?? DateTime.now,
       _platformOverride = platformOverride;

  final LocalAuthentication _localAuth;
  final FlutterSecureStorage _storage;
  final Duration gracePeriod;
  final DateTime Function() _clock;
  final TargetPlatform? _platformOverride;

  bool _loaded = false;
  bool _enabled = false;
  bool _locked = false;
  bool _authenticating = false;
  bool _onboardingPrompted = false;
  BiometricCapabilityKind _capability = BiometricCapabilityKind.unavailable;
  List<BiometricType> _availableBiometrics = const <BiometricType>[];
  DateTime? _backgroundedAt;
  String? _lastError;
  bool _disposed = false;

  bool get loaded => _loaded;
  bool get enabled => _enabled;
  bool get locked => _locked;
  bool get authenticating => _authenticating;
  bool get onboardingPrompted => _onboardingPrompted;
  BiometricCapabilityKind get capability => _capability;
  List<BiometricType> get availableBiometrics =>
      List<BiometricType>.unmodifiable(_availableBiometrics);
  String? get lastError => _lastError;

  /// True when the device supports either biometrics or a device passcode/PIN.
  bool get isSupported => _capability != BiometricCapabilityKind.unavailable;

  /// True when the device has enrolled biometric hardware (Face ID / Touch ID /
  /// Fingerprint / Biometrics).
  bool get hasBiometrics =>
      _capability == BiometricCapabilityKind.faceId ||
      _capability == BiometricCapabilityKind.touchId ||
      _capability == BiometricCapabilityKind.biometrics;

  /// True when it is appropriate to offer the dismissible post-create/restore
  /// onboarding prompt.
  bool get shouldPromptOnboarding =>
      _loaded && isSupported && !_enabled && !_onboardingPrompted;

  /// Human-readable label for the detected authentication method.
  String get capabilityLabel => switch (_capability) {
    BiometricCapabilityKind.faceId => 'Face ID',
    BiometricCapabilityKind.touchId => 'Touch ID',
    BiometricCapabilityKind.biometrics => 'Biometrics',
    BiometricCapabilityKind.devicePasscode => 'Device Passcode',
    BiometricCapabilityKind.unavailable => 'Biometric Lock',
  };

  /// Icon matching the detected authentication method.
  IconData get capabilityIcon => switch (_capability) {
    BiometricCapabilityKind.faceId => Icons.face_outlined,
    BiometricCapabilityKind.touchId => Icons.fingerprint,
    BiometricCapabilityKind.biometrics => Icons.fingerprint,
    BiometricCapabilityKind.devicePasscode => Icons.lock_outline,
    BiometricCapabilityKind.unavailable => Icons.lock_outline,
  };

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  /// Loads persisted lock preference and queries hardware biometric capability.
  /// Fail-closed: if the user previously enabled biometric lock, sets [locked]
  /// to `true` before returning so balances/screens stay hidden until unlocked.
  Future<void> load() async {
    await refreshCapability();
    try {
      final rawEnabled = await _storage.read(
        key: biometricLockEnabledStorageKey,
      );
      final rawPrompted = await _storage.read(
        key: biometricOnboardingPromptedStorageKey,
      );
      _enabled = rawEnabled == 'true';
      _onboardingPrompted = rawPrompted == 'true' || _enabled;
      if (_enabled) {
        _locked = true;
      }
    } catch (_) {
      // Fail-closed: preserve existing _enabled/_locked state on storage error.
    } finally {
      _loaded = true;
      _notify();
    }
  }

  /// Queries [LocalAuthentication] for device support and enrolled biometrics.
  Future<BiometricCapabilityKind> refreshCapability() async {
    try {
      final supported = await _localAuth.isDeviceSupported();
      final canCheck = await _localAuth.canCheckBiometrics;
      final available = canCheck
          ? await _localAuth.getAvailableBiometrics()
          : const <BiometricType>[];
      _availableBiometrics = List<BiometricType>.unmodifiable(available);
      _capability = _resolveCapability(
        deviceSupported: supported,
        canCheckBiometrics: canCheck,
        available: available,
      );
    } on PlatformException {
      _availableBiometrics = const <BiometricType>[];
      _capability = BiometricCapabilityKind.unavailable;
    } on LocalAuthException {
      _availableBiometrics = const <BiometricType>[];
      _capability = BiometricCapabilityKind.unavailable;
    } on MissingPluginException {
      _availableBiometrics = const <BiometricType>[];
      _capability = BiometricCapabilityKind.unavailable;
    } catch (_) {
      _availableBiometrics = const <BiometricType>[];
      _capability = BiometricCapabilityKind.unavailable;
    }
    _notify();
    return _capability;
  }

  BiometricCapabilityKind _resolveCapability({
    required bool deviceSupported,
    required bool canCheckBiometrics,
    required List<BiometricType> available,
  }) {
    if (!deviceSupported && !canCheckBiometrics) {
      return BiometricCapabilityKind.unavailable;
    }
    final platform = _platformOverride ?? defaultTargetPlatform;
    final isApple =
        platform == TargetPlatform.iOS || platform == TargetPlatform.macOS;

    if (available.contains(BiometricType.face)) {
      return isApple
          ? BiometricCapabilityKind.faceId
          : BiometricCapabilityKind.biometrics;
    }
    if (available.contains(BiometricType.fingerprint)) {
      return isApple
          ? BiometricCapabilityKind.touchId
          : BiometricCapabilityKind.biometrics;
    }
    if (available.contains(BiometricType.strong) ||
        available.contains(BiometricType.weak) ||
        available.contains(BiometricType.iris)) {
      return BiometricCapabilityKind.biometrics;
    }
    if (deviceSupported) {
      return BiometricCapabilityKind.devicePasscode;
    }
    return BiometricCapabilityKind.unavailable;
  }

  /// Marks the onboarding prompt as shown/dismissed so it is not repeated.
  Future<void> markOnboardingPrompted() async {
    _onboardingPrompted = true;
    try {
      await _storage.write(
        key: biometricOnboardingPromptedStorageKey,
        value: 'true',
      );
    } catch (_) {
      // Best-effort persistence.
    }
    _notify();
  }

  /// Enables or disables biometric lock, requiring authentication before
  /// applying the change. Returns `true` if the new state was applied.
  Future<bool> setEnabled(bool next) async {
    if (next == _enabled) return true;
    if (next) {
      await refreshCapability();
      if (!isSupported) {
        _lastError =
            'Biometrics and device passcode are unavailable on this device.';
        _notify();
        return false;
      }
      final verified = await _authenticateInternal(
        'Enable $capabilityLabel to protect Vase',
        sensitiveTransaction: true,
      );
      if (!verified) return false;
      _enabled = true;
      _locked = false;
      _onboardingPrompted = true;
      _lastError = null;
      await _storage.write(key: biometricLockEnabledStorageKey, value: 'true');
      await _storage.write(
        key: biometricOnboardingPromptedStorageKey,
        value: 'true',
      );
      _notify();
      return true;
    } else {
      // Require confirmation before turning off lock so an unlocked screen
      // cannot silently disable wallet protection.
      final verified = await _authenticateInternal(
        'Confirm your identity to disable $capabilityLabel lock',
        sensitiveTransaction: true,
      );
      if (!verified) return false;
      _enabled = false;
      _locked = false;
      _backgroundedAt = null;
      _lastError = null;
      await _storage.write(
        key: biometricLockEnabledStorageKey,
        value: 'false',
      );
      _notify();
      return true;
    }
  }

  /// Explicitly locks the wallet when lock is enabled.
  void lockNow() {
    if (!_enabled || _locked) return;
    _locked = true;
    _backgroundedAt = null;
    _lastError = null;
    _notify();
  }

  /// Prompts the user to unlock the app overlay.
  Future<bool> unlock({String? reason}) async {
    if (!_enabled) {
      if (_locked) {
        _locked = false;
        _notify();
      }
      return true;
    }
    final ok = await _authenticateInternal(
      reason ?? 'Unlock Vase with $capabilityLabel',
      sensitiveTransaction: false,
    );
    if (ok) {
      _locked = false;
      _backgroundedAt = null;
      _lastError = null;
      _notify();
      return true;
    }
    return false;
  }

  /// Gates a sensitive wallet action (Send, Reveal Recovery Code, Pair Device).
  /// Returns `true` immediately if lock is disabled; otherwise requires OS
  /// biometric or device passcode confirmation (never bypassed when enabled).
  Future<bool> authenticateForAction(SensitiveWalletAction action) =>
      authenticateForSensitiveAction(action.localizedReason);

  /// Gates an arbitrary sensitive action with [localizedReason].
  Future<bool> authenticateForSensitiveAction(String localizedReason) async {
    if (!_enabled) return true;
    return _authenticateInternal(localizedReason, sensitiveTransaction: true);
  }

  Future<bool> _authenticateInternal(
    String localizedReason, {
    required bool sensitiveTransaction,
  }) async {
    if (_authenticating) return false;
    _authenticating = true;
    _lastError = null;
    _notify();
    try {
      final ok = await _localAuth.authenticate(
        localizedReason: localizedReason,
        biometricOnly: false,
        sensitiveTransaction: sensitiveTransaction,
        persistAcrossBackgrounding: true,
      );
      if (!ok) {
        _lastError = 'Authentication canceled. Tap to try again.';
      }
      return ok;
    } on LocalAuthException catch (e) {
      _lastError = _friendlyLocalAuthError(e);
      return false;
    } on PlatformException catch (e) {
      _lastError = e.message?.trim().isNotEmpty == true
          ? e.message!.trim()
          : 'Authentication failed. Tap to try again.';
      return false;
    } catch (_) {
      _lastError = 'Authentication failed. Tap to try again.';
      return false;
    } finally {
      _authenticating = false;
      _notify();
    }
  }

  String _friendlyLocalAuthError(LocalAuthException e) {
    switch (e.code) {
      case LocalAuthExceptionCode.userCanceled:
      case LocalAuthExceptionCode.systemCanceled:
        return 'Authentication canceled. Tap to try again.';
      case LocalAuthExceptionCode.temporaryLockout:
      case LocalAuthExceptionCode.biometricLockout:
        return 'Too many attempts. Use your device passcode to unlock.';
      case LocalAuthExceptionCode.noBiometricsEnrolled:
      case LocalAuthExceptionCode.noCredentialsSet:
        return 'Set up a device passcode or biometrics in system settings.';
      default:
        return e.description?.trim().isNotEmpty == true
            ? e.description!.trim()
            : 'Authentication unavailable. Tap to try again.';
    }
  }

  /// Handles Flutter [AppLifecycleState] transitions to enforce the resume lock
  /// after [gracePeriod] has elapsed while backgrounded.
  void onAppLifecycleStateChanged(AppLifecycleState state) {
    if (!_enabled || _authenticating) return;
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      _backgroundedAt ??= _clock();
      return;
    }
    if (state == AppLifecycleState.resumed) {
      final since = _backgroundedAt;
      _backgroundedAt = null;
      if (since == null || _locked) return;
      final elapsed = _clock().difference(since);
      if (elapsed >= gracePeriod) {
        _locked = true;
        _lastError = null;
        _notify();
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

/// App-level overlay that observes lifecycle transitions and hides all wallet
/// balances/screens behind a blurred lock screen whenever [BiometricLockService]
/// is locked.
class BiometricLockGate extends StatefulWidget {
  const BiometricLockGate({
    super.key,
    required this.child,
    this.service,
    this.autoPrompt = true,
  });

  final Widget child;
  final BiometricLockService? service;
  final bool autoPrompt;

  @override
  State<BiometricLockGate> createState() => _BiometricLockGateState();
}

class _BiometricLockGateState extends State<BiometricLockGate>
    with WidgetsBindingObserver {
  BiometricLockService? _service;
  bool _wasLocked = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final resolved =
        widget.service ??
        Provider.of<BiometricLockService?>(context, listen: false);
    if (!identical(resolved, _service)) {
      _service?.removeListener(_onServiceChanged);
      _service = resolved;
      _service?.addListener(_onServiceChanged);
      _wasLocked = _service?.locked ?? false;
      if (_wasLocked && widget.autoPrompt) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && _service?.locked == true) {
            unawaited(_service!.unlock());
          }
        });
      }
    }
  }

  void _onServiceChanged() {
    final nowLocked = _service?.locked ?? false;
    final transitionedToLocked = nowLocked && !_wasLocked;
    _wasLocked = nowLocked;
    if (mounted) setState(() {});
    if (transitionedToLocked && widget.autoPrompt) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _service?.locked == true) {
          unawaited(_service!.unlock());
        }
      });
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _service?.onAppLifecycleStateChanged(state);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _service?.removeListener(_onServiceChanged);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final service = _service;
    final isLocked = service?.locked ?? false;
    if (!isLocked || service == null) {
      return widget.child;
    }

    return Stack(
      children: [
        ExcludeSemantics(
          child: AbsorbPointer(
            absorbing: true,
            child: widget.child,
          ),
        ),
        Positioned.fill(
          child: Directionality(
            textDirection: TextDirection.ltr,
            child: Material(
              key: const ValueKey('biometric-lock-overlay'),
              color: LotusTokens.darkSurfaceBg.withValues(alpha: 0.94),
              child: BackdropFilter(
                filter: ImageFilter.blur(sigmaX: 18, sigmaY: 18),
                child: SafeArea(
                  child: Center(
                    child: Padding(
                      padding: const EdgeInsets.all(LotusTokens.space6),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Container(
                            width: 72,
                            height: 72,
                            decoration: BoxDecoration(
                              color: LotusTokens.darkAccentBg,
                              shape: BoxShape.circle,
                              border: Border.all(
                                color: LotusTokens.darkAccentBorder,
                              ),
                            ),
                            child: Icon(
                              service.capabilityIcon,
                              size: 36,
                              color: LotusTokens.darkAccentPrimary,
                            ),
                          ),
                          const SizedBox(height: LotusTokens.space4),
                          const Text(
                            'Vase is Locked',
                            style: TextStyle(
                              color: LotusTokens.darkInkPrimary,
                              fontSize: LotusTokens.fontSizeXl,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          const SizedBox(height: LotusTokens.space2),
                          Text(
                            'Unlock with ${service.capabilityLabel} to view your wallet.',
                            textAlign: TextAlign.center,
                            style: const TextStyle(
                              color: LotusTokens.darkInkMuted,
                              fontSize: LotusTokens.fontSizeSm,
                            ),
                          ),
                          if (service.lastError != null) ...[
                            const SizedBox(height: LotusTokens.space3),
                            Text(
                              service.lastError!,
                              key: const ValueKey('biometric-lock-error'),
                              textAlign: TextAlign.center,
                              style: const TextStyle(
                                color: LotusTokens.darkSemanticDangerText,
                                fontSize: LotusTokens.fontSizeXs,
                              ),
                            ),
                          ],
                          const SizedBox(height: LotusTokens.space5),
                          FilledButton.icon(
                            key: const ValueKey('biometric-unlock-button'),
                            style: FilledButton.styleFrom(
                              backgroundColor: LotusTokens.darkAccentPrimary,
                              foregroundColor: LotusTokens.darkInkOnAccent,
                              padding: const EdgeInsets.symmetric(
                                horizontal: LotusTokens.space5,
                                vertical: LotusTokens.space3,
                              ),
                            ),
                            onPressed: service.authenticating
                                ? null
                                : () => unawaited(service.unlock()),
                            icon: Icon(service.capabilityIcon, size: 20),
                            label: Text(
                              service.authenticating
                                  ? 'Authenticating…'
                                  : 'Unlock with ${service.capabilityLabel}',
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

/// Shows a dismissible prompt offering to enable Face ID / Touch ID / Biometrics
/// right after wallet creation or restore. Returns `true` if enabled.
Future<bool> maybeShowBiometricOnboardingPrompt(
  BuildContext context, {
  BiometricLockService? service,
}) async {
  final resolved =
      service ?? Provider.of<BiometricLockService?>(context, listen: false);
  if (resolved == null) return false;
  if (!resolved.loaded) {
    await resolved.load();
  }
  if (!resolved.shouldPromptOnboarding || !context.mounted) return false;

  final enable = await showDialog<bool>(
    context: context,
    barrierDismissible: true,
    builder: (ctx) => AlertDialog(
      key: const ValueKey('biometric-onboarding-dialog'),
      backgroundColor: LotusTokens.darkSurfacePaper,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(LotusTokens.radiusXl),
        side: const BorderSide(color: LotusTokens.darkBorderDefault),
      ),
      icon: Icon(
        resolved.capabilityIcon,
        size: 36,
        color: LotusTokens.darkAccentPrimary,
      ),
      title: Text('Protect Vase with ${resolved.capabilityLabel}?'),
      content: Text(
        'Require ${resolved.capabilityLabel} (or your device passcode) when '
        'opening Vase, sending XPI, viewing your Recovery Code, or pairing devices.',
      ),
      actions: [
        TextButton(
          key: const ValueKey('biometric-onboarding-dismiss'),
          onPressed: () => Navigator.of(ctx).pop(false),
          child: const Text('Not now'),
        ),
        FilledButton(
          key: const ValueKey('biometric-onboarding-enable'),
          style: FilledButton.styleFrom(
            backgroundColor: LotusTokens.darkAccentPrimary,
            foregroundColor: LotusTokens.darkInkOnAccent,
          ),
          onPressed: () => Navigator.of(ctx).pop(true),
          child: Text('Enable ${resolved.capabilityLabel}'),
        ),
      ],
    ),
  );

  await resolved.markOnboardingPrompted();
  if (enable == true) {
    return resolved.setEnabled(true);
  }
  return false;
}
