import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/connect/browser_connect.dart';
import 'package:vase/features/connect/browser_connect_sheet.dart';
import 'package:vase/features/pairing/vase_pairing.dart';
import 'package:vase/utils/payment.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/send/qr_view.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/utils/currency.dart';

typedef ScannerBuilder = Widget Function(ValueChanged<String?> onScanResult);

/// The scanner is the starting point; payment details stay on their own route.
class HomePage extends StatefulWidget {
  const HomePage({
    super.key,
    this.scannerBuilder,
    this.active = true,
    this.onSettings,
    this.onReceive,
    this.onContacts,
  });

  final ScannerBuilder? scannerBuilder;
  final bool active;
  final VoidCallback? onSettings;
  final VoidCallback? onReceive;
  final VoidCallback? onContacts;

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  bool _detailsOpen = false;
  double _verticalDrag = 0;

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
      setState(() => _detailsOpen = true);
      context.push('/pair', extra: raw).whenComplete(() {
        if (mounted) setState(() => _detailsOpen = false);
      });
      return;
    }

    if (isBrowserConnectLink(raw)) {
      try {
        final request = parseBrowserConnectLink(raw);
        if (_detailsOpen) return;
        setState(() => _detailsOpen = true);
        showBrowserConnectSheet(context, request).whenComplete(() {
          if (mounted) setState(() => _detailsOpen = false);
        });
        return;
      } on FormatException catch (e) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.message)),
        );
        return;
      }
    }

    try {
      final payment = isUniversalSendLink(raw)
          ? parseUniversalSendLink(raw)
          : parsePayment(raw);
      final send = context.read<SendModel>();
      send.setPayment(payment.address, payment.amount);
      _openPage('/send');
    } catch (_) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Unable to parse QR code')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final balance = context.select<WalletModel, BigInt?>(
      (wallet) => wallet.balance?.balance,
    );
    final initialized = context.select<WalletModel, bool>(
      (wallet) => wallet.initialized,
    );
    final walletError = context.select<WalletModel, Object?>(
      (wallet) => wallet.balance?.error,
    );
    return Scaffold(
      body: GestureDetector(
        onVerticalDragStart: (_) => _verticalDrag = 0,
        onVerticalDragUpdate: (details) => _verticalDrag += details.delta.dy,
        onVerticalDragEnd: (_) {
          if (_scannerActive && _verticalDrag >= 64) {
            _openPage('/settings');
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
            Center(
              child: IgnorePointer(
                child: Container(
                  width: MediaQuery.sizeOf(context).width * 0.8,
                  height: MediaQuery.sizeOf(context).width * 0.8,
                  decoration: BoxDecoration(
                    border: Border.all(
                      color: LotusTokens.darkAccentPrimary,
                      width: 3,
                    ),
                    borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                  ),
                ),
              ),
            ),
            SafeArea(
              child: Column(
                children: [
                  Container(
                    margin: const EdgeInsets.all(16),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 16,
                      vertical: 8,
                    ),
                    decoration: BoxDecoration(
                      color: LotusTokens.darkSurfaceOverlay,
                      borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                      border: Border.all(color: LotusTokens.darkBorderDefault),
                    ),
                    child: Text(
                      balance == null
                          ? (walletError == null
                                ? 'Loading balance…'
                                : initialized
                                ? 'Balance unavailable'
                                : 'Wallet unavailable')
                          : formatAmount(amount: balance),
                      style: const TextStyle(color: Colors.white, fontSize: 24),
                    ),
                  ),
                  const Spacer(),
                  Padding(
                    padding: const EdgeInsets.all(20),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            IconButton(
                              tooltip: 'Settings',
                              icon: const Icon(Icons.settings),
                              iconSize: 28,
                              onPressed:
                                  widget.onSettings ??
                                  () => _openPage('/settings'),
                            ),
                            if (widget.onContacts != null)
                              IconButton(
                                tooltip: 'Contacts',
                                icon: const Icon(Icons.contacts),
                                iconSize: 40,
                                onPressed: widget.onContacts,
                              ),
                          ],
                        ),
                        IconButton(
                          tooltip: 'Send',
                          icon: const Icon(Icons.send),
                          iconSize: 80,
                          onPressed: () {
                            if (_detailsOpen) return;
                            context.read<SendModel>().clear();
                            _openPage('/send');
                          },
                        ),
                        IconButton(
                          tooltip: 'Receive',
                          icon: const Icon(Icons.save_alt),
                          iconSize: 48,
                          onPressed:
                              widget.onReceive ?? () => _openPage('/request'),
                        ),
                      ],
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
