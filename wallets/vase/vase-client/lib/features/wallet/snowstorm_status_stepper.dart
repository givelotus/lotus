import 'dart:async';

import 'package:flutter/material.dart';
import 'package:lotus_dart/chronik_v2.dart' show TxStatus;
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/wallet/wallet_model.dart';

/// Human-readable finality label for a Lotus transaction [TxStatus].
String formatTxStatusLabel(TxStatus status) => switch (status) {
  TxStatus.TX_STATUS_CONFIRMED => 'Confirmed',
  TxStatus.TX_STATUS_FROZEN => 'Frozen by Snowstorm',
  _ => 'Broadcast',
};

/// 3-stage Snowstorm finality progress indicator:
/// `Broadcast -> Frozen by Snowstorm -> Confirmed`.
class SnowstormStatusStepper extends StatelessWidget {
  const SnowstormStatusStepper({
    super.key,
    required this.status,
  });

  final TxStatus status;

  int get _activeStage => switch (status) {
    TxStatus.TX_STATUS_CONFIRMED => 2,
    TxStatus.TX_STATUS_FROZEN => 1,
    _ => 0,
  };

  @override
  Widget build(BuildContext context) {
    final stage = _activeStage;
    const stages = [
      (key: ValueKey('snowstorm-stage-broadcast'), label: 'Broadcast'),
      (key: ValueKey('snowstorm-stage-frozen'), label: 'Frozen by Snowstorm'),
      (key: ValueKey('snowstorm-stage-confirmed'), label: 'Confirmed'),
    ];

    return Container(
      key: const ValueKey('snowstorm-stepper'),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
      decoration: BoxDecoration(
        color: LotusTokens.darkSurfaceSubtle,
        borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
        border: Border.all(color: LotusTokens.darkBorderDefault),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (var i = 0; i < stages.length; i++) ...[
            if (i > 0)
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.only(top: 11),
                  child: Container(
                    height: 2,
                    color: i <= stage
                        ? (stage == 2
                              ? LotusTokens.darkSemanticSuccess
                              : LotusTokens.darkAccentPrimary)
                        : LotusTokens.darkBorderStrong,
                  ),
                ),
              ),
            Expanded(
              flex: 2,
              child: _StageNode(
                key: stages[i].key,
                label: stages[i].label,
                completed: i < stage || (i == 2 && stage == 2),
                active: i == stage && stage < 2,
                confirmed: stage == 2,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _StageNode extends StatelessWidget {
  const _StageNode({
    super.key,
    required this.label,
    required this.completed,
    required this.active,
    required this.confirmed,
  });

  final String label;
  final bool completed;
  final bool active;
  final bool confirmed;

  @override
  Widget build(BuildContext context) {
    final Color fillColor;
    final Color borderColor;
    final Color iconColor;
    final Color textColor;

    if (completed) {
      fillColor = confirmed
          ? LotusTokens.darkSemanticSuccess
          : LotusTokens.darkAccentPrimary;
      borderColor = fillColor;
      iconColor = LotusTokens.darkInkOnAccent;
      textColor = confirmed
          ? LotusTokens.darkSemanticSuccessText
          : LotusTokens.darkInkPrimary;
    } else if (active) {
      fillColor = LotusTokens.darkAccentBg;
      borderColor = LotusTokens.darkAccentPrimary;
      iconColor = LotusTokens.darkAccentPrimary;
      textColor = LotusTokens.darkAccentText;
    } else {
      fillColor = LotusTokens.darkSurfacePaper;
      borderColor = LotusTokens.darkBorderStrong;
      iconColor = LotusTokens.darkInkMuted;
      textColor = LotusTokens.darkInkMuted;
    }

    return Semantics(
      label: '$label: ${completed ? 'complete' : (active ? 'in progress' : 'pending')}',
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 24,
            height: 24,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: fillColor,
              border: Border.all(color: borderColor, width: 1.5),
            ),
            child: Icon(
              completed
                  ? Icons.check_rounded
                  : (active
                        ? Icons.bolt_rounded
                        : Icons.radio_button_unchecked_rounded),
              size: 14,
              color: iconColor,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            label,
            textAlign: TextAlign.center,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 11,
              fontWeight: (completed || active)
                  ? FontWeight.w700
                  : FontWeight.w500,
              color: textColor,
            ),
          ),
        ],
      ),
    );
  }
}

/// Live-updating wrapper around [SnowstormStatusStepper] that watches
/// [WalletModel] (or injected stream/lookup/poller) and cleanly disposes all
/// subscriptions and timers when closed.
class LiveSnowstormStatusStepper extends StatefulWidget {
  const LiveSnowstormStatusStepper({
    super.key,
    required this.txid,
    this.initialStatus = TxStatus.TX_STATUS_UNCONFIRMED,
    this.statusStream,
    this.statusLookup,
    this.pollStatus,
    this.pollInterval = const Duration(seconds: 5),
  });

  final String txid;
  final TxStatus initialStatus;
  final Stream<({String txid, TxStatus status})>? statusStream;
  final TxStatus? Function(String txid)? statusLookup;
  final Future<TxStatus?> Function(String txid)? pollStatus;
  final Duration pollInterval;

  @override
  State<LiveSnowstormStatusStepper> createState() =>
      _LiveSnowstormStatusStepperState();
}

class _LiveSnowstormStatusStepperState
    extends State<LiveSnowstormStatusStepper> {
  late TxStatus _status;
  WalletModel? _walletModel;
  StreamSubscription<({String txid, TxStatus status})>? _subscription;
  Timer? _pollTimer;

  String get _normalizedTxid => widget.txid.trim().toLowerCase();

  @override
  void initState() {
    super.initState();
    _status = widget.initialStatus;
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    WalletModel? nextWallet;
    try {
      nextWallet = Provider.of<WalletModel?>(context, listen: false);
    } catch (_) {
      nextWallet = null;
    }
    if (!identical(nextWallet, _walletModel) || _subscription == null) {
      _detach();
      _walletModel = nextWallet;
      _attach();
    }
  }

  @override
  void didUpdateWidget(LiveSnowstormStatusStepper oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.txid != widget.txid ||
        oldWidget.statusStream != widget.statusStream ||
        oldWidget.pollStatus != widget.pollStatus) {
      _detach();
      _status = widget.initialStatus;
      _attach();
    }
  }

  void _attach() {
    final resolved =
        widget.statusLookup?.call(widget.txid) ??
        _walletModel?.txStatusFor(widget.txid);
    if (resolved != null) {
      _status = resolved;
    }
    _walletModel?.addListener(_onWalletChanged);
    final stream = widget.statusStream ?? _walletModel?.txStatusUpdates;
    if (stream != null) {
      _subscription = stream.listen((event) {
        if (!mounted) return;
        if (event.txid.trim().toLowerCase() != _normalizedTxid) return;
        _applyStatus(event.status);
      });
    }
    if (widget.pollStatus != null && _status != TxStatus.TX_STATUS_CONFIRMED) {
      _pollTimer = Timer.periodic(widget.pollInterval, (_) {
        unawaited(_pollOnce());
      });
    }
  }

  void _detach() {
    _walletModel?.removeListener(_onWalletChanged);
    unawaited(_subscription?.cancel());
    _subscription = null;
    _pollTimer?.cancel();
    _pollTimer = null;
  }

  void _onWalletChanged() {
    if (!mounted) return;
    final next =
        widget.statusLookup?.call(widget.txid) ??
        _walletModel?.txStatusFor(widget.txid);
    if (next != null) _applyStatus(next);
  }

  Future<void> _pollOnce() async {
    final poller = widget.pollStatus;
    if (poller == null || !mounted) return;
    try {
      final next = await poller(widget.txid);
      if (!mounted || next == null) return;
      _applyStatus(next);
    } catch (_) {
      // Transient polling errors are non-fatal; wait for next tick or socket.
    }
  }

  void _applyStatus(TxStatus next) {
    if (next == TxStatus.TX_STATUS_CONFIRMED) {
      _pollTimer?.cancel();
      _pollTimer = null;
    }
    if (_status != next && mounted) {
      setState(() => _status = next);
    }
  }

  @override
  void dispose() {
    _detach();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SnowstormStatusStepper(status: _status);
}
