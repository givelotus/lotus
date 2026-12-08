import 'dart:async';

import 'package:app_links/app_links.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:lotus_dart/v2.dart' show LotusAuthRequest, isLotusAuthLink;
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/connect/sign_in_approval_page.dart';
import 'package:vase/features/connect/sign_in_controller.dart';
import 'package:vase/features/home/home_page.dart';
import 'package:vase/features/home/wallet_pager.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/send/send_page.dart';
import 'package:vase/features/wallet/wallet_lifecycle_watcher.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/utils/payment.dart';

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
  final chronik = configuredChronik();
  runApp(
    MultiProvider(
      providers: [
        ChangeNotifierProvider(create: (_) => WalletModel(chronik)),
        ChangeNotifierProvider(create: (_) => SendModel()),
        ChangeNotifierProvider(create: (_) => NumpadModel()),
      ],
      child: VaseApp(
        initialPaymentLink: initialLink,
        paymentLinks: appLinks?.stringLinkStream,
      ),
    ),
  );
}

class VaseApp extends StatefulWidget {
  const VaseApp({
    super.key,
    this.initialPaymentLink,
    this.paymentLinks,
    this.scannerBuilder,
    this.signInController,
  });

  final String? initialPaymentLink;
  final Stream<String>? paymentLinks;
  final ScannerBuilder? scannerBuilder;
  final SignInController? signInController;

  @override
  State<VaseApp> createState() => _VaseAppState();
}

class _VaseAppState extends State<VaseApp> {
  final _messenger = GlobalKey<ScaffoldMessengerState>();
  late final GoRouter _router;
  late final SignInController _signInController;
  StreamSubscription<String>? _links;
  bool _openingSend = false;
  LotusAuthRequest? _initialAuthRequest;

  @override
  void initState() {
    super.initState();
    _signInController = widget.signInController ?? SignInController();
    String? initialLocation;
    if (widget.initialPaymentLink case final link?) {
      if (isLotusAuthLink(link)) {
        final activeNetwork = context.read<WalletModel>().network;
        switch (_signInController.resolveLink(link, activeNetwork)) {
          case AuthLinkReady(:final request):
            _initialAuthRequest = request;
            initialLocation = '/connect';
          case AuthLinkRejected(:final error):
            _showMessage(error.message);
        }
      } else {
        try {
          final payment = parseLotusAppLink(link);
          initialLocation = '/send';
          _afterFrame(() {
            context.read<SendModel>().setPayment(
              payment.address,
              payment.amount,
            );
          });
        } on Exception {
          _showInvalidLink();
        }
      }
    }
    _router = GoRouter(
      initialLocation: initialLocation,
      overridePlatformDefaultLocation: initialLocation != null,
      routes: [
        ...walletPageRoutes(scannerBuilder: widget.scannerBuilder),
        GoRoute(path: '/send', builder: (_, _) => const SendPage()),
        GoRoute(
          path: '/connect',
          builder: (_, state) {
            final request =
                state.extra as LotusAuthRequest? ?? _initialAuthRequest;
            if (request == null) {
              return const Scaffold(body: SizedBox.shrink());
            }
            return SignInApprovalPage(
              key: ValueKey('${request.origin}:${request.nonce}'),
              request: request,
              controller: _signInController,
            );
          },
        ),
      ],
    );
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

  void _receiveLink(String link) {
    if (isLotusAuthLink(link)) {
      _receiveAuthLink(link);
      return;
    }
    final ParsedPayment payment;
    try {
      payment = parseLotusAppLink(link);
    } on Exception {
      _showInvalidLink();
      return;
    }
    _afterFrame(() {
      final draft = context.read<SendModel>();
      if (draft.reviewOpen) {
        // A link cannot alter an in-progress confirmation. The user can open
        // the new link again after they finish or dismiss the review.
        _showMessage('Close the payment review before opening another link.');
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

  void _receiveAuthLink(String link) {
    final activeNetwork = context.read<WalletModel>().network;
    final resolution = _signInController.resolveLink(link, activeNetwork);
    _afterFrame(() {
      final draft = context.read<SendModel>();
      if (draft.reviewOpen) {
        _showMessage('Close the payment review before opening another link.');
        return;
      }
      switch (resolution) {
        case AuthLinkRejected(:final error):
          _showMessage(error.message);
        case AuthLinkReady(:final request):
          _messenger.currentState?.clearSnackBars();
          _initialAuthRequest = request;
          unawaited(_router.push<void>('/connect', extra: request));
      }
    });
  }

  void _showInvalidLink() =>
      _showMessage('This Lotus link is invalid for this wallet.');

  void _showMessage(String text) => _afterFrame(() {
    _messenger.currentState?.showSnackBar(SnackBar(content: Text(text)));
  });

  void _afterFrame(VoidCallback action) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) action();
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  @override
  void dispose() {
    unawaited(_links?.cancel());
    _router.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => WalletLifecycleWatcher(
    child: MaterialApp.router(
      title: 'Vase',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.lotusTheme,
      routerConfig: _router,
      scaffoldMessengerKey: _messenger,
    ),
  );
}
