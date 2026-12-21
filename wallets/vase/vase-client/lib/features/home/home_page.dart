import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart' show walletNetworkLabel;
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/connect/browser_connect.dart';
import 'package:vase/features/connect/browser_connect_sheet.dart';
import 'package:vase/features/connect/relay_approval_sheet.dart';
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/features/notifications/inbox_controller.dart';
import 'package:vase/features/notifications/inbox_sheet.dart';
import 'package:vase/features/pairing/vase_pairing.dart';
import 'package:vase/features/send/qr_view.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/utils/currency.dart';
import 'package:vase/utils/payment.dart';

typedef ScannerBuilder = Widget Function(ValueChanged<String?> onScanResult);

/// Snapchat-style QR-first home screen: camera viewfinder is the primary
/// canvas with frosted-glass pill overlays and tactile haptic feedback.
class HomePage extends StatefulWidget {
  const HomePage({
    super.key,
    this.scannerBuilder,
    this.active = true,
    this.onSettings,
    this.onBalanceTap,
    this.onReceive,
    this.onContacts,
    this.inboxController,
    this.onInboxTap,
    this.onPayRequest,
  });

  final ScannerBuilder? scannerBuilder;
  final bool active;
  final VoidCallback? onSettings;
  final VoidCallback? onBalanceTap;
  final VoidCallback? onReceive;
  final VoidCallback? onContacts;
  final InboxController? inboxController;
  final VoidCallback? onInboxTap;
  final ValueChanged<InboxItem>? onPayRequest;

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  bool _detailsOpen = false;
  double _verticalDrag = 0;
  InboxController? _ownedInbox;

  InboxController _resolveInbox(BuildContext context) {
    if (widget.inboxController != null) return widget.inboxController!;
    try {
      return context.read<InboxController>();
    } on ProviderNotFoundException {
      return _ownedInbox ??= InboxController();
    }
  }

  @override
  void dispose() {
    _ownedInbox?.dispose();
    super.dispose();
  }

  Future<void> _openInbox(InboxController controller) async {
    if (_detailsOpen) return;
    setState(() => _detailsOpen = true);
    try {
      await showInboxSheet(
        context,
        controller: controller,
        onPayRequest: widget.onPayRequest,
      );
    } finally {
      if (mounted) setState(() => _detailsOpen = false);
    }
  }

  Future<void> _openPage(String path) async {
    if (_detailsOpen) return;
    setState(() => _detailsOpen = true);
    try {
      await context.push(path);
    } finally {
      if (mounted) setState(() => _detailsOpen = false);
    }
  }

  bool get _scannerActive =>
      widget.active &&
      !_detailsOpen &&
      (ModalRoute.isCurrentOf(context) ?? true);

  void _onScan(String? result) {
    if (!mounted ||
        !_scannerActive ||
        result == null ||
        result.trim().isEmpty) {
      return;
    }
    final raw = result.trim();

    if (isVasePairingQr(raw)) {
      if (_detailsOpen) return;
      HapticFeedback.lightImpact();
      setState(() => _detailsOpen = true);
      context.push('/pair', extra: raw).whenComplete(() {
        if (mounted) setState(() => _detailsOpen = false);
      });
      return;
    }

    if (isRelayPairingLink(raw)) {
      if (_detailsOpen) return;
      HapticFeedback.lightImpact();
      setState(() => _detailsOpen = true);
      handleRelayPairingUri(context, raw).whenComplete(() {
        if (mounted) setState(() => _detailsOpen = false);
      });
      return;
    }

    if (isBrowserConnectLink(raw)) {
      try {
        final request = parseBrowserConnectLink(raw);
        if (_detailsOpen) return;
        HapticFeedback.lightImpact();
        setState(() => _detailsOpen = true);
        showBrowserConnectSheet(context, request).whenComplete(() {
          if (mounted) setState(() => _detailsOpen = false);
        });
        return;
      } on FormatException catch (e) {
        HapticFeedback.heavyImpact();
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(e.message)));
        return;
      }
    }

    try {
      final payment = isUniversalSendLink(raw)
          ? parseUniversalSendLink(raw)
          : parsePayment(raw);
      HapticFeedback.lightImpact();
      final send = context.read<SendModel>();
      send.setPayment(payment.address, payment.amount);
      _openPage('/send');
    } catch (_) {
      HapticFeedback.heavyImpact();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(otherNetworkMessage(raw) ?? 'Unable to parse QR code'),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final network = context.select<WalletModel, V2Network>(
      (wallet) => wallet.network,
    );
    final balance = context.select<WalletModel, BigInt?>(
      (wallet) => wallet.balance?.balance,
    );
    final initialized = context.select<WalletModel, bool>(
      (wallet) => wallet.initialized,
    );
    final walletError = context.select<WalletModel, Object?>(
      (wallet) => wallet.balance?.error,
    );
    final screenWidth = MediaQuery.sizeOf(context).width;
    final reticleSize = (screenWidth * 0.72).clamp(200.0, 320.0);

    return Scaffold(
      backgroundColor: Colors.black,
      body: GestureDetector(
        behavior: HitTestBehavior.translucent,
        onVerticalDragStart: (_) => _verticalDrag = 0,
        onVerticalDragUpdate: (details) => _verticalDrag += details.delta.dy,
        onVerticalDragEnd: (_) {
          if (_scannerActive && _verticalDrag >= 64) {
            HapticFeedback.lightImpact();
            _openPage('/settings');
          } else if (_scannerActive && _verticalDrag <= -64) {
            HapticFeedback.lightImpact();
            if (widget.onBalanceTap != null) {
              widget.onBalanceTap!();
            } else {
              _openPage('/history');
            }
          }
          _verticalDrag = 0;
        },
        child: Stack(
          fit: StackFit.expand,
          children: [
            // Unmount the camera while another page is open, then resume on return.
            if (_scannerActive)
              widget.scannerBuilder?.call(_onScan) ??
                  QRView(onScanResult: _onScan)
            else
              const ColoredBox(color: Colors.black),
            // Subtle top & bottom scrims so frosted pills stay crisp on any scene.
            IgnorePointer(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      Colors.black.withValues(alpha: 0.45),
                      Colors.transparent,
                      Colors.transparent,
                      Colors.black.withValues(alpha: 0.62),
                    ],
                    stops: const [0.0, 0.24, 0.68, 1.0],
                  ),
                ),
              ),
            ),
            // Centered QR viewfinder reticle with Lotus magenta corner brackets.
            Center(
              child: IgnorePointer(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    SizedBox(
                      width: reticleSize,
                      height: reticleSize,
                      child: CustomPaint(
                        painter: _ReticleBracketsPainter(
                          color: LotusTokens.darkAccentPrimary,
                          radius: LotusTokens.radiusLg,
                        ),
                      ),
                    ),
                    const SizedBox(height: 14),
                    _FrostedPill(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 14,
                        vertical: 6,
                      ),
                      child: const Text(
                        'Scan QR · Pay · Sign in · Pair',
                        style: TextStyle(
                          color: LotusTokens.darkInkSecondary,
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                          letterSpacing: 0.3,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            SafeArea(
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: IgnorePointer(
                      child: Column(
                        key: const ValueKey('home-pulldown-indicator'),
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Container(
                            width: 36,
                            height: 4,
                            decoration: BoxDecoration(
                              color: LotusTokens.darkInkMuted.withValues(
                                alpha: 0.45,
                              ),
                              borderRadius: BorderRadius.circular(
                                LotusTokens.radiusPill,
                              ),
                            ),
                          ),
                          Icon(
                            Icons.keyboard_arrow_down_rounded,
                            size: 16,
                            color: LotusTokens.darkInkMuted.withValues(
                              alpha: 0.55,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
                    child: SizedBox(
                      width: double.infinity,
                      child: Stack(
                        alignment: Alignment.center,
                        children: [
                          Semantics(
                            button: true,
                            label: 'Open balance and transaction history',
                            child: GestureDetector(
                              key: const ValueKey('home-balance-pill'),
                              onTap: () {
                                HapticFeedback.lightImpact();
                                if (widget.onBalanceTap != null) {
                                  widget.onBalanceTap!();
                                } else {
                                  _openPage('/history');
                                }
                              },
                              child: _FrostedPill(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 18,
                                  vertical: 10,
                                ),
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Container(
                                          width: 8,
                                          height: 8,
                                          margin: const EdgeInsets.only(
                                            right: 10,
                                          ),
                                          decoration: BoxDecoration(
                                            shape: BoxShape.circle,
                                            color: balance != null
                                                ? LotusTokens
                                                      .darkSemanticSuccess
                                                : walletError != null
                                                ? LotusTokens.darkSemanticDanger
                                                : LotusTokens.darkAccentPrimary,
                                          ),
                                        ),
                                        Text(
                                          balance == null
                                              ? (walletError == null
                                                    ? 'Loading balance…'
                                                    : initialized
                                                    ? "Lotus can't be reached right now"
                                                    : 'Wallet unavailable')
                                              : formatAmount(amount: balance),
                                          style: const TextStyle(
                                            color: LotusTokens.darkInkPrimary,
                                            fontSize: 22,
                                            fontWeight: FontWeight.w700,
                                            letterSpacing: -0.2,
                                          ),
                                        ),
                                      ],
                                    ),
                                    Text(
                                      walletNetworkLabel(network),
                                      key: const ValueKey('home-network-label'),
                                      style: const TextStyle(
                                        color: LotusTokens.darkInkMuted,
                                        fontSize: LotusTokens.fontSizeSm,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                          Align(
                            alignment: Alignment.centerRight,
                            child: ListenableBuilder(
                              listenable: _resolveInbox(context),
                              builder: (context, _) {
                                final inbox = _resolveInbox(context);
                                final hasUnread = inbox.hasUnread;
                                return Semantics(
                                  button: true,
                                  label: hasUnread
                                      ? 'Open inbox (${inbox.unreadCount} unread)'
                                      : 'Open inbox',
                                  child: GestureDetector(
                                    key: const ValueKey(
                                      'home-notification-bell',
                                    ),
                                    onTap: () {
                                      HapticFeedback.lightImpact();
                                      if (widget.onInboxTap != null) {
                                        widget.onInboxTap!();
                                      } else {
                                        _openInbox(inbox);
                                      }
                                    },
                                    child: _FrostedPill(
                                      padding: const EdgeInsets.all(11),
                                      child: Stack(
                                        clipBehavior: Clip.none,
                                        children: [
                                          Icon(
                                            hasUnread
                                                ? Icons.notifications_rounded
                                                : Icons
                                                      .notifications_none_rounded,
                                            size: 22,
                                            color: LotusTokens.darkInkPrimary,
                                          ),
                                          if (hasUnread)
                                            Positioned(
                                              top: -1,
                                              right: -1,
                                              child: Container(
                                                key: const ValueKey(
                                                  'home-notification-unread-dot',
                                                ),
                                                width: 8,
                                                height: 8,
                                                decoration: BoxDecoration(
                                                  shape: BoxShape.circle,
                                                  color: LotusTokens
                                                      .darkAccentPrimary,
                                                  border: Border.all(
                                                    color: LotusTokens
                                                        .darkSurfaceBg,
                                                    width: 1.5,
                                                  ),
                                                ),
                                              ),
                                            ),
                                        ],
                                      ),
                                    ),
                                  ),
                                );
                              },
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const Spacer(),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(20, 0, 20, 6),
                    child: _FrostedPill(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 10,
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.center,
                        children: [
                          _DockActionButton(
                            tooltip: 'Settings',
                            icon: Icons.settings_rounded,
                            onPressed: () {
                              HapticFeedback.lightImpact();
                              (widget.onSettings ??
                                  () => _openPage('/settings'))();
                            },
                          ),
                          if (widget.onContacts != null) ...[
                            const SizedBox(width: 8),
                            _DockActionButton(
                              tooltip: 'Contacts',
                              icon: Icons.contacts_rounded,
                              onPressed: () {
                                HapticFeedback.lightImpact();
                                widget.onContacts!();
                              },
                            ),
                          ],
                          const SizedBox(width: 14),
                          Material(
                            color: LotusTokens.darkAccentPrimary,
                            shape: const CircleBorder(),
                            elevation: 4,
                            shadowColor: LotusTokens.darkAccentPrimary
                                .withValues(alpha: 0.45),
                            child: IconButton(
                              tooltip: 'Send',
                              icon: const Icon(
                                Icons.send_rounded,
                                color: LotusTokens.darkInkOnAccent,
                              ),
                              iconSize: 30,
                              padding: const EdgeInsets.all(16),
                              constraints: const BoxConstraints(
                                minWidth: 64,
                                minHeight: 64,
                              ),
                              onPressed: () {
                                if (_detailsOpen) return;
                                HapticFeedback.lightImpact();
                                context.read<SendModel>().clear();
                                _openPage('/send');
                              },
                            ),
                          ),
                          const SizedBox(width: 14),
                          _DockActionButton(
                            tooltip: 'Receive',
                            icon: Icons.save_alt_rounded,
                            onPressed: () {
                              HapticFeedback.lightImpact();
                              (widget.onReceive ??
                                  () => _openPage('/request'))();
                            },
                          ),
                        ],
                      ),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.only(bottom: 24),
                    child: IgnorePointer(
                      child: Column(
                        key: const ValueKey('home-swipeup-indicator'),
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            Icons.keyboard_arrow_up_rounded,
                            size: 16,
                            color: LotusTokens.darkInkMuted.withValues(
                              alpha: 0.55,
                            ),
                          ),
                          Container(
                            width: 36,
                            height: 4,
                            decoration: BoxDecoration(
                              color: LotusTokens.darkInkMuted.withValues(
                                alpha: 0.45,
                              ),
                              borderRadius: BorderRadius.circular(
                                LotusTokens.radiusPill,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _FrostedPill extends StatelessWidget {
  const _FrostedPill({required this.child, required this.padding});

  final Widget child;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 12, sigmaY: 12),
        child: Container(
          padding: padding,
          decoration: BoxDecoration(
            color: LotusTokens.darkSurfaceOverlay,
            borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
            border: Border.all(
              color: LotusTokens.darkBorderStrong.withValues(alpha: 0.65),
            ),
          ),
          child: child,
        ),
      ),
    );
  }
}

class _DockActionButton extends StatelessWidget {
  const _DockActionButton({
    required this.tooltip,
    required this.icon,
    required this.onPressed,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      tooltip: tooltip,
      icon: Icon(icon, color: LotusTokens.darkInkPrimary),
      iconSize: 26,
      constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
      onPressed: onPressed,
    );
  }
}

class _ReticleBracketsPainter extends CustomPainter {
  const _ReticleBracketsPainter({required this.color, required this.radius});

  final Color color;
  final double radius;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 3.5
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round;

    const arm = 28.0;
    final r = radius;
    final w = size.width;
    final h = size.height;

    final path = Path()
      // Top-left
      ..moveTo(0, arm)
      ..lineTo(0, r)
      ..quadraticBezierTo(0, 0, r, 0)
      ..lineTo(arm, 0)
      // Top-right
      ..moveTo(w - arm, 0)
      ..lineTo(w - r, 0)
      ..quadraticBezierTo(w, 0, w, r)
      ..lineTo(w, arm)
      // Bottom-right
      ..moveTo(w, h - arm)
      ..lineTo(w, h - r)
      ..quadraticBezierTo(w, h, w - r, h)
      ..lineTo(w - arm, h)
      // Bottom-left
      ..moveTo(arm, h)
      ..lineTo(r, h)
      ..quadraticBezierTo(0, h, 0, h - r)
      ..lineTo(0, h - arm);

    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(_ReticleBracketsPainter oldDelegate) =>
      oldDelegate.color != color || oldDelegate.radius != radius;
}
