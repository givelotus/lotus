import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/features/wallet/wallet_model.dart';

class WalletLifecycleWatcher extends HookWidget {
  const WalletLifecycleWatcher({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    useOnAppLifecycleStateChange((previous, current) async {
      final relayManager = Provider.of<RelaySessionManager?>(
        context,
        listen: false,
      );
      if (relayManager != null) {
        unawaited(relayManager.onAppLifecycleStateChanged(current));
      }
      if (current != AppLifecycleState.resumed) return;
      final wallet = context.read<WalletModel>();
      if (wallet.initialized) await wallet.updateWallet();
    });
    return child;
  }
}
