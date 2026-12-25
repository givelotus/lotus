import 'dart:async';

import 'package:app_links/app_links.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/connect/browser_connect.dart';
import 'package:vase/features/connect/browser_connect_sheet.dart';
import 'package:vase/features/connect/relay_approval_sheet.dart';
import 'package:vase/features/connect/relay_contract_executor.dart';
import 'package:vase/features/connect/relay_session_banner.dart';
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/features/gift/gift_claim_crypto.dart';
import 'package:vase/features/gift/gift_claim_sheet.dart';
import 'package:vase/features/home/home_page.dart';
import 'package:vase/features/home/wallet_pager.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/features/pairing/pairing_page.dart';
import 'package:vase/features/pairing/vase_pairing.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/send/send_page.dart';
import 'package:vase/features/wallet/network_switcher.dart';
import 'package:vase/features/wallet/wallet_lifecycle_watcher.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/services/biometric_lock_service.dart';
import 'package:vase/utils/payment.dart';
import 'package:vase/wallet/storage/secure_storage.dart';

Future<void> main() async {
  checkV2NetworkSelector(walletNetworkSelector);
  WidgetsFlutterBinding.ensureInitialized();
  GoRouter.optionURLReflectsImperativeAPIs = true;

  final nativeLinks =
      !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.android ||
          defaultTargetPlatform == TargetPlatform.iOS);
  final appLinks = nativeLinks ? AppLinks() : null;
  String? initialLink;
  try {
    initialLink = await appLinks?.getInitialLinkString();
  } on PlatformException {
    // Listen for the native stream even if cold-link lookup is unavailable.
  }
  final startup = await readStartupNetwork(walletSecureStorage);
  final switcher = NetworkSwitcher(
    startup,
    chronik: startup == null
        ? null
        : await openConfiguredChronik(network: startup),
  );
  final biometricLock = BiometricLockService();
  await biometricLock.load();
  runApp(
    VaseRoot(
      switcher: switcher,
      biometricLock: biometricLock,
      initialPaymentLink: initialLink,
      paymentLinks: appLinks?.stringLinkStream.asBroadcastStream(),
    ),
  );
}

/// Mounts the app for the switcher's network and mounts it again, from the
/// home screen, after every switch. Only the opening link is replayed, and
/// only into the first mount.
class VaseRoot extends StatefulWidget {
  const VaseRoot({
    super.key,
    required this.switcher,
    required this.biometricLock,
    this.initialPaymentLink,
    this.paymentLinks,
  });

  final NetworkSwitcher switcher;
  final BiometricLockService biometricLock;
  final String? initialPaymentLink;
  final Stream<String>? paymentLinks;

  @override
  State<VaseRoot> createState() => _VaseRootState();
}

class _VaseRootState extends State<VaseRoot> {
  late String? _openingLink = widget.initialPaymentLink;

  @override
  void initState() {
    super.initState();
    widget.switcher.addListener(_remount);
  }

  void _remount() => setState(() => _openingLink = null);

  @override
  void dispose() {
    widget.switcher.removeListener(_remount);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final switcher = widget.switcher;
    return MultiProvider(
      key: ValueKey(switcher.network),
      providers: [
        ChangeNotifierProvider<NetworkSwitcher>.value(value: switcher),
        ChangeNotifierProvider(create: (_) => switcher.createWalletModel()),
        ChangeNotifierProvider(create: (_) => SendModel()),
        ChangeNotifierProvider(create: (_) => NumpadModel()),
        ChangeNotifierProvider<BiometricLockService>.value(
          value: widget.biometricLock,
        ),
        ChangeNotifierProvider<RelaySessionManager>(
          create: (_) =>
              RelaySessionManager()..attachBiometricLock(widget.biometricLock),
        ),
      ],
      child: VaseApp(
        initialPaymentLink: _openingLink,
        paymentLinks: widget.paymentLinks,
      ),
    );
  }
}

class VaseApp extends StatefulWidget {
  const VaseApp({
    super.key,
    this.initialPaymentLink,
    this.paymentLinks,
    this.scannerBuilder,
  });

  final String? initialPaymentLink;
  final Stream<String>? paymentLinks;
  final ScannerBuilder? scannerBuilder;

  @override
  State<VaseApp> createState() => _VaseAppState();
}

class _VaseAppState extends State<VaseApp> {
  final _messenger = GlobalKey<ScaffoldMessengerState>();
  late final GoRouter _router;
  StreamSubscription<String>? _links;
  bool _openingSend = false;
  bool _checkedFreshWalletOnboarding = false;
  WalletModel? _observedWallet;
  RelaySessionManager? _observedRelayManager;

  @override
  void initState() {
    super.initState();
    var opensPayment = false;
    var opensPairing = false;
    String? initialPairingCode;
    String? initialGiftLink;
    String? initialRelayPairingLink;
    BrowserConnectRequest? initialConnect;
    if (widget.initialPaymentLink case final link?) {
      if (isGiftClaimLink(link)) {
        initialGiftLink = link;
      } else if (isRelayPairingLink(link)) {
        initialRelayPairingLink = link;
      } else if (isBrowserConnectLink(link)) {
        try {
          initialConnect = parseBrowserConnectLink(link);
        } on Exception {
          _showInvalidLink();
        }
      } else if (isVasePairingQr(link)) {
        opensPairing = true;
        initialPairingCode = link.trim();
      } else {
        try {
          final payment = parseLotusAppLink(link);
          opensPayment = true;
          _afterFrame(() {
            context.read<SendModel>().setPayment(
              payment.address,
              payment.amount,
            );
          });
        } on Exception {
          _showInvalidLink(link);
        }
      }
    }
    _router = GoRouter(
      initialLocation: opensPayment ? '/send' : (opensPairing ? '/pair' : null),
      overridePlatformDefaultLocation: opensPayment || opensPairing,
      routes: [
        ...walletPageRoutes(scannerBuilder: widget.scannerBuilder),
        GoRoute(path: '/send', builder: (_, _) => const SendPage()),
        GoRoute(
          path: '/pair',
          builder: (_, state) => PairingPage(
            initialPairingCode: state.extra is String
                ? state.extra as String
                : initialPairingCode,
          ),
        ),
      ],
    );
    if (initialConnect case final req?) {
      _afterFrame(() {
        final ctx = _router.routerDelegate.navigatorKey.currentContext;
        if (ctx != null && ctx.mounted) {
          unawaited(showBrowserConnectSheet(ctx, req));
        }
      });
    }
    if (initialGiftLink case final giftLink?) {
      _afterFrame(() {
        final ctx = _router.routerDelegate.navigatorKey.currentContext;
        if (ctx != null && ctx.mounted) {
          unawaited(showGiftClaimSheet(ctx, rawLink: giftLink));
        }
      });
    }
    if (initialRelayPairingLink case final relayLink?) {
      _afterFrame(() {
        final ctx = _router.routerDelegate.navigatorKey.currentContext;
        if (ctx != null && ctx.mounted) {
          unawaited(handleRelayPairingUri(ctx, relayLink));
        }
      });
    }
    _links = widget.paymentLinks?.listen(
      _receiveLink,
      onError: (_) {
        _showInvalidLink();
      },
    );
    unawaited(
      SystemChrome.setPreferredOrientations([
        DeviceOrientation.portraitUp,
        DeviceOrientation.portraitDown,
      ]),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final wallet = Provider.of<WalletModel?>(context, listen: false);
    if (!identical(wallet, _observedWallet)) {
      _observedWallet?.removeListener(_onWalletChanged);
      _observedWallet = wallet;
      _observedWallet?.addListener(_onWalletChanged);
      _onWalletChanged();
    }
    final relayManager = Provider.of<RelaySessionManager?>(
      context,
      listen: false,
    );
    if (relayManager != null && !identical(relayManager, _observedRelayManager)) {
      _observedRelayManager = relayManager;
      final executor = RelayContractCallExecutor(
        getWallet: () => _observedWallet?.wallet,
        allowLocalhost: relayManager.allowLocalhost,
        approveContractCall: (session, summary) async {
          final ctx = _router.routerDelegate.navigatorKey.currentContext;
          if (ctx == null || !ctx.mounted) return false;
          return showRelayContractCallApprovalSheet(ctx, session, summary);
        },
      );
      relayManager.setRequestExecutor(executor.execute);
    }
  }

  void _onWalletChanged() {
    final wallet = _observedWallet;
    if (_checkedFreshWalletOnboarding ||
        wallet == null ||
        !wallet.initialized ||
        !wallet.createdFreshWallet) {
      return;
    }
    _checkedFreshWalletOnboarding = true;
    _afterFrame(() {
      final ctx = _router.routerDelegate.navigatorKey.currentContext;
      if (ctx != null && ctx.mounted) {
        unawaited(maybeShowBiometricOnboardingPrompt(ctx));
      }
    });
  }

  void _receiveLink(String link) {
    if (isGiftClaimLink(link)) {
      _afterFrame(() {
        final ctx = _router.routerDelegate.navigatorKey.currentContext;
        if (ctx != null && ctx.mounted) {
          unawaited(showGiftClaimSheet(ctx, rawLink: link));
        }
      });
      return;
    }
    if (isRelayPairingLink(link)) {
      _afterFrame(() {
        final ctx = _router.routerDelegate.navigatorKey.currentContext;
        if (ctx != null && ctx.mounted) {
          unawaited(handleRelayPairingUri(ctx, link));
        }
      });
      return;
    }
    if (isBrowserConnectLink(link)) {
      final BrowserConnectRequest req;
      try {
        req = parseBrowserConnectLink(link);
      } on Exception {
        _showInvalidLink();
        return;
      }
      _afterFrame(() {
        final ctx = _router.routerDelegate.navigatorKey.currentContext;
        if (ctx != null && ctx.mounted) {
          unawaited(showBrowserConnectSheet(ctx, req));
        }
      });
      return;
    }

    if (isVasePairingQr(link)) {
      _afterFrame(() {
        unawaited(_router.push<void>('/pair', extra: link.trim()));
      });
      return;
    }

    final ParsedPayment payment;
    try {
      payment = parseLotusAppLink(link);
    } on Exception {
      _showInvalidLink(link);
      return;
    }
    _afterFrame(() {
      final draft = context.read<SendModel>();
      if (draft.reviewOpen) {
        // A link cannot alter an in-progress confirmation. The user can open
        // the new link again after they finish or dismiss the review.
        _messenger.currentState?.showSnackBar(
          const SnackBar(
            content: Text(
              'Close the payment review before opening another link.',
            ),
          ),
        );
        return;
      }
      draft.setPayment(payment.address, payment.amount);
      final location = _router.state.uri.path;
      if (location != '/send' && !_openingSend) {
        _openingSend = true;
        unawaited(
          _router.push<void>('/send').whenComplete(() {
            _openingSend = false;
          }),
        );
      }
    });
  }

  void _showInvalidLink([String? link]) => _afterFrame(() {
    _messenger.currentState?.showSnackBar(
      SnackBar(
        content: Text(
          (link == null ? null : otherNetworkMessage(link)) ??
              'This Lotus link is invalid for this wallet.',
        ),
      ),
    );
  });

  void _afterFrame(VoidCallback action) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) action();
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  @override
  void dispose() {
    _observedWallet?.removeListener(_onWalletChanged);
    unawaited(_links?.cancel());
    _router.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => WalletLifecycleWatcher(
    child: BiometricLockGate(
      child: MaterialApp.router(
        title: 'Vase',
        debugShowCheckedModeBanner: false,
        theme: AppTheme.lotusTheme,
        routerConfig: _router,
        scaffoldMessengerKey: _messenger,
        builder: (context, child) => Column(
          children: [
            const RelaySessionBanner(),
            Expanded(child: child ?? const SizedBox.shrink()),
          ],
        ),
      ),
    ),
  );
}
