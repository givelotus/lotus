import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/contacts/contacts_page.dart';
import 'package:vase/features/dashboard/dashboard_view.dart';
import 'package:vase/features/home/home_page.dart';
import 'package:vase/features/request/request_page.dart';
import 'package:vase/features/settings/settings_page.dart';

const _paths = ['/contacts', '/', '/request'];

/// These mutually exclusive routes share a page key so URL changes preserve the
/// pager, its controller, and the state of the wallet's adjacent screens.
List<RouteBase> walletPageRoutes({
  ScannerBuilder? scannerBuilder,
  Widget Function(VoidCallback)? contactsBuilder,
}) => [
  for (final path in _paths)
    GoRoute(
      path: path,
      pageBuilder: (_, state) => NoTransitionPage<void>(
        key: const ValueKey('wallet-pager'),
        child: WalletPager(
          location: state.uri.path,
          scannerBuilder: scannerBuilder,
          contactsBuilder: contactsBuilder,
          initialRequestAmount: state.extra is BigInt
              ? state.extra as BigInt
              : null,
        ),
      ),
    ),
  GoRoute(
    path: '/history',
    pageBuilder: (context, state) => CustomTransitionPage<void>(
      key: state.pageKey,
      opaque: false,
      barrierColor: Colors.black.withValues(alpha: 0.45),
      child: _PullDownDismissPage(
        onDismiss: () => context.canPop() ? context.pop() : context.go('/'),
        child: Scaffold(
          appBar: AppBar(
            title: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  key: const ValueKey('history-pulldown-grabber'),
                  width: 38,
                  height: 4,
                  margin: const EdgeInsets.only(bottom: 6),
                  decoration: BoxDecoration(
                    color: LotusTokens.darkInkMuted.withValues(alpha: 0.5),
                    borderRadius: BorderRadius.circular(
                      LotusTokens.radiusPill,
                    ),
                  ),
                ),
                const Text('History'),
              ],
            ),
            centerTitle: true,
            leading: IconButton(
              icon: const Icon(Icons.arrow_back),
              onPressed: () =>
                  context.canPop() ? context.pop() : context.go('/'),
            ),
          ),
          body: const DashboardView(),
        ),
      ),
      transitionsBuilder: (_, animation, _, child) => SlideTransition(
        position: Tween(
          begin: const Offset(0, 1),
          end: Offset.zero,
        ).animate(CurvedAnimation(parent: animation, curve: Curves.easeOutCubic)),
        child: child,
      ),
    ),
  ),
  GoRoute(
    path: '/settings',
    pageBuilder: (context, state) => CustomTransitionPage<void>(
      key: state.pageKey,
      child: SettingsPage(
        onBack: () => context.canPop() ? context.pop() : context.go('/'),
      ),
      transitionsBuilder: (_, animation, _, child) => SlideTransition(
        position: Tween(
          begin: const Offset(0, -1),
          end: Offset.zero,
        ).animate(CurvedAnimation(parent: animation, curve: Curves.easeInOut)),
        child: child,
      ),
    ),
  ),
];

class WalletPager extends StatefulWidget {
  const WalletPager({
    super.key,
    required this.location,
    this.scannerBuilder,
    this.contactsBuilder,
    this.initialRequestAmount,
  });

  final String location;
  final ScannerBuilder? scannerBuilder;
  final Widget Function(VoidCallback)? contactsBuilder;
  final BigInt? initialRequestAmount;

  @override
  State<WalletPager> createState() => _WalletPagerState();
}

class _WalletPagerState extends State<WalletPager> {
  late final PageController _controller;
  late int _index;
  int? _routeTarget;

  @override
  void initState() {
    super.initState();
    _index = _paths.indexOf(widget.location);
    _controller = PageController(initialPage: _index);
  }

  @override
  void didUpdateWidget(WalletPager oldWidget) {
    super.didUpdateWidget(oldWidget);
    final target = _paths.indexOf(widget.location);
    if (target == _index && _routeTarget == null) return;
    _routeTarget = target;
    // Route updates arrive during build. Move the controller after layout.
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if (!mounted || _paths[target] != widget.location) return;
      await _controller.animateToPage(
        target,
        duration: const Duration(milliseconds: 280),
        curve: Curves.easeInOut,
      );
      if (mounted && _routeTarget == target) _routeTarget = null;
    });
  }

  void _pageChanged(int index) {
    if (_index != index) {
      HapticFeedback.selectionClick();
    }
    setState(() => _index = index);
    // A route-driven transition may cross the scanner; don't replace the
    // requested URL with that intermediate page.
    if (_routeTarget != null) return;
    if (widget.location != _paths[index]) context.go(_paths[index]);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => PopScope<void>(
    canPop: _index == 1,
    onPopInvokedWithResult: (didPop, _) {
      if (!didPop && _index != 1) context.go('/');
    },
    child: Stack(
      children: [
        PageView(
          key: const ValueKey('wallet-pages'),
          controller: _controller,
          onPageChanged: _pageChanged,
          children: [
            _KeptPage(
              child:
                  widget.contactsBuilder?.call(() => context.go('/')) ??
                  ContactsPage(
                    active: _index == 0 && widget.location == '/contacts',
                    onBack: () => context.go('/'),
                  ),
            ),
            HomePage(
              active: _index == 1,
              scannerBuilder: widget.scannerBuilder,
              onContacts: () => context.go('/contacts'),
              onReceive: () => context.go('/request'),
            ),
            _KeptPage(
              child: RequestPage(
                onBack: () => context.go('/'),
                initialAmount: widget.initialRequestAmount,
              ),
            ),
          ],
        ),
        Positioned(
          left: 0,
          right: 0,
          bottom: 8,
          child: SafeArea(
            top: false,
            child: IgnorePointer(
              child: Center(
                child: Container(
                  key: const ValueKey('wallet-pager-indicator'),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 5,
                  ),
                  decoration: BoxDecoration(
                    color: LotusTokens.darkSurfaceOverlay,
                    borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                    border: Border.all(color: LotusTokens.darkBorderDefault),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      for (var i = 0; i < _paths.length; i++)
                        AnimatedContainer(
                          duration: const Duration(milliseconds: 200),
                          curve: Curves.easeOutCubic,
                          margin: const EdgeInsets.symmetric(horizontal: 3),
                          width: i == _index ? 18 : 6,
                          height: 6,
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                            color: i == _index
                                ? LotusTokens.darkAccentPrimary
                                : LotusTokens.darkInkMuted.withValues(
                                    alpha: 0.55,
                                  ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    ),
  );
}

// Preserve drafts and scroll position while moving between adjacent pages.
class _KeptPage extends StatefulWidget {
  const _KeptPage({required this.child});
  final Widget child;
  @override
  State<_KeptPage> createState() => _KeptPageState();
}

class _KeptPageState extends State<_KeptPage>
    with AutomaticKeepAliveClientMixin {
  @override
  bool get wantKeepAlive => true;
  @override
  Widget build(BuildContext context) {
    super.build(context);
    return widget.child;
  }
}

/// Interactive pull-down-to-dismiss wrapper for push-up routes like `/history`.
///
/// Uses a raw [Listener] alongside a vertical [ScrollNotification] observer so
/// downward drags work reliably from the AppBar, grabber, empty body, or top
/// of a scrollable list without losing to Flutter's GestureArena.
class _PullDownDismissPage extends StatefulWidget {
  const _PullDownDismissPage({
    required this.onDismiss,
    required this.child,
  });

  final VoidCallback onDismiss;
  final Widget child;

  @override
  State<_PullDownDismissPage> createState() => _PullDownDismissPageState();
}

class _PullDownDismissPageState extends State<_PullDownDismissPage>
    with SingleTickerProviderStateMixin {
  static const double _dragSlop = 8.0;
  static const double _dismissDistance = 72.0;
  static const double _dismissVelocity = 350.0;

  late final AnimationController _snapController;
  Animation<double>? _snapAnimation;
  double _dragOffset = 0;
  bool _atTop = true;
  bool _dismissed = false;

  int? _activePointer;
  Offset? _startPosition;
  Duration? _startTimestamp;
  bool _dragging = false;

  @override
  void initState() {
    super.initState();
    _snapController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 220),
    )..addListener(() {
        final anim = _snapAnimation;
        if (anim != null && mounted) {
          setState(() => _dragOffset = anim.value);
        }
      });
  }

  @override
  void dispose() {
    _snapController.dispose();
    super.dispose();
  }

  void _updateDrag(double deltaY) {
    if (_dismissed) return;
    if (_snapController.isAnimating) {
      _snapController.stop();
    }
    final next = (_dragOffset + deltaY).clamp(0.0, 320.0);
    if (next != _dragOffset) {
      setState(() => _dragOffset = next);
    }
  }

  void _finishDrag({double velocity = 0}) {
    if (_dismissed) return;
    if (_dragOffset >= _dismissDistance ||
        (_dragOffset > 16 && velocity > _dismissVelocity)) {
      _dismissed = true;
      HapticFeedback.lightImpact();
      widget.onDismiss();
      return;
    }
    if (_dragOffset > 0) {
      _snapAnimation = Tween<double>(begin: _dragOffset, end: 0).animate(
        CurvedAnimation(parent: _snapController, curve: Curves.easeOutCubic),
      );
      _snapController.forward(from: 0);
    }
  }

  void _resetPointer() {
    _activePointer = null;
    _startPosition = null;
    _startTimestamp = null;
    _dragging = false;
  }

  void _onPointerDown(PointerDownEvent event) {
    if (_dismissed || _activePointer != null || !_atTop) return;
    if (ModalRoute.of(context)?.isCurrent == false) return;
    _activePointer = event.pointer;
    _startPosition = event.position;
    _startTimestamp = event.timeStamp;
    _dragging = false;
    if (_snapController.isAnimating) {
      _snapController.stop();
    }
  }

  void _onPointerMove(PointerMoveEvent event) {
    if (_dismissed ||
        event.pointer != _activePointer ||
        _startPosition == null) {
      return;
    }
    if (!_dragging) {
      if (!_atTop) {
        _resetPointer();
        return;
      }
      final total = event.position - _startPosition!;
      if (total.distance < _dragSlop) return;
      if (total.dy > 0 && total.dy.abs() > total.dx.abs()) {
        _dragging = true;
        _updateDrag(total.dy);
      } else {
        _resetPointer();
      }
      return;
    }
    _updateDrag(event.delta.dy);
  }

  void _onPointerEnd(PointerEvent event) {
    if (event.pointer != _activePointer) return;
    var velocity = 0.0;
    if (_startTimestamp != null && _startPosition != null) {
      final dtSeconds =
          (event.timeStamp - _startTimestamp!).inMicroseconds / 1000000.0;
      if (dtSeconds > 0.001) {
        velocity = (event.position.dy - _startPosition!.dy) / dtSeconds;
      }
    }
    final wasDragging = _dragging || _dragOffset > 0;
    _resetPointer();
    if (wasDragging) {
      _finishDrag(velocity: velocity);
    }
  }

  bool _handleScrollNotification(ScrollNotification notification) {
    if (notification.metrics.axis == Axis.vertical) {
      _atTop = notification.metrics.pixels <= 0.5;
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    final radius = _dragOffset > 0 ? LotusTokens.radiusXl : 0.0;
    return NotificationListener<ScrollNotification>(
      onNotification: _handleScrollNotification,
      child: Listener(
        key: const ValueKey('history-pulldown-dismiss'),
        behavior: HitTestBehavior.translucent,
        onPointerDown: _onPointerDown,
        onPointerMove: _onPointerMove,
        onPointerUp: _onPointerEnd,
        onPointerCancel: _onPointerEnd,
        child: Transform.translate(
          offset: Offset(0, _dragOffset),
          child: ClipRRect(
            borderRadius: BorderRadius.vertical(top: Radius.circular(radius)),
            child: widget.child,
          ),
        ),
      ),
    );
  }
}
