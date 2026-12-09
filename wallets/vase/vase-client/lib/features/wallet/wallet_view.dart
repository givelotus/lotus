import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/utils/currency.dart';

const _shortMonths = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/// Formats a transaction timestamp in the device's local timezone.
String formatLocalLedgerTimestamp(DateTime? timestamp, {DateTime? now}) {
  if (timestamp == null) return 'Pending';
  final local = timestamp.toLocal();
  final reference = (now ?? DateTime.now()).toLocal();
  final hh = local.hour.toString().padLeft(2, '0');
  final mm = local.minute.toString().padLeft(2, '0');

  final isToday =
      local.year == reference.year &&
      local.month == reference.month &&
      local.day == reference.day;
  if (isToday) {
    return 'Today · $hh:$mm';
  }
  final month = _shortMonths[local.month - 1];
  if (local.year == reference.year) {
    return '$month ${local.day} · $hh:$mm';
  }
  return '$month ${local.day}, ${local.year}';
}

/// Formats a signed XPI atom delta (`+12.5 XPI` or `−4.25 XPI`).
String formatSignedLedgerAmount(BigInt signedAtoms) {
  final negative = signedAtoms < BigInt.zero;
  final absAtoms = negative ? -signedAtoms : signedAtoms;
  final formatted = formatAmount(amount: absAtoms, maximumFractionDigits: 6);
  if (signedAtoms == BigInt.zero) return formatted;
  return negative ? '−$formatted' : '+$formatted';
}

/// A single unified transaction ledger entry displayed in [WalletView] and
/// [DashboardView].
class WalletLedgerEntry {
  const WalletLedgerEntry({
    required this.txid,
    required this.amountAtoms,
    this.timestamp,
    this.pending = false,
    this.counterpartyLabel,
    this.memo,
  });

  final String txid;

  /// Positive for received XPI, negative for sent XPI.
  final BigInt amountAtoms;

  /// UTC or local timestamp; always rendered in the device's local timezone.
  final DateTime? timestamp;
  final bool pending;
  final String? counterpartyLabel;
  final String? memo;
}

/// Smooth infinite-scroll transaction ledger with local-time timestamps and
/// signed XPI amounts.
class WalletLedgerList extends StatefulWidget {
  const WalletLedgerList({
    super.key,
    required this.entries,
    this.hasMore = false,
    this.loadingMore = false,
    this.onLoadMore,
    this.onEntryTap,
    this.now,
    this.shrinkWrap = false,
  });

  final List<WalletLedgerEntry> entries;
  final bool hasMore;
  final bool loadingMore;
  final VoidCallback? onLoadMore;
  final ValueChanged<WalletLedgerEntry>? onEntryTap;
  final DateTime? now;
  final bool shrinkWrap;

  @override
  State<WalletLedgerList> createState() => _WalletLedgerListState();
}

class _WalletLedgerListState extends State<WalletLedgerList> {
  final ScrollController _scrollController = ScrollController();

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_onScroll);
  }

  void _onScroll() {
    if (!widget.hasMore || widget.loadingMore || widget.onLoadMore == null) {
      return;
    }
    if (!_scrollController.hasClients) return;
    final position = _scrollController.position;
    if (position.pixels >= position.maxScrollExtent - 160) {
      widget.onLoadMore!();
    }
  }

  @override
  void dispose() {
    _scrollController
      ..removeListener(_onScroll)
      ..dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (widget.entries.isEmpty) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 24, horizontal: 16),
        child: Center(
          child: Text(
            'No transactions yet',
            style: TextStyle(color: LotusTokens.darkInkMuted, fontSize: 15),
          ),
        ),
      );
    }

    final itemCount =
        widget.entries.length + (widget.hasMore || widget.loadingMore ? 1 : 0);

    return ListView.separated(
      key: const ValueKey('wallet-ledger-list'),
      controller: widget.shrinkWrap ? null : _scrollController,
      shrinkWrap: widget.shrinkWrap,
      physics: widget.shrinkWrap
          ? const NeverScrollableScrollPhysics()
          : const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      itemCount: itemCount,
      separatorBuilder: (_, _) => const SizedBox(height: 8),
      itemBuilder: (context, index) {
        if (index >= widget.entries.length) {
          return const Padding(
            padding: EdgeInsets.symmetric(vertical: 16),
            child: Center(
              child: SizedBox(
                width: 20,
                height: 20,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ),
          );
        }
        final entry = widget.entries[index];
        final isIncoming = entry.amountAtoms > BigInt.zero;
        final title = (entry.counterpartyLabel?.trim().isNotEmpty ?? false)
            ? entry.counterpartyLabel!.trim()
            : (isIncoming ? 'Received XPI' : 'Sent XPI');
        final subtitle = entry.pending
            ? 'Pending · ${formatLocalLedgerTimestamp(entry.timestamp, now: widget.now)}'
            : formatLocalLedgerTimestamp(entry.timestamp, now: widget.now);

        return Material(
          color: LotusTokens.darkSurfacePaper,
          borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
          child: InkWell(
            borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
            onTap: widget.onEntryTap == null
                ? null
                : () => widget.onEntryTap!(entry),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                border: Border.all(color: LotusTokens.darkBorderDefault),
              ),
              child: Row(
                children: [
                  Container(
                    width: 38,
                    height: 38,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: isIncoming
                          ? LotusTokens.darkSemanticSuccess.withValues(
                              alpha: 0.14,
                            )
                          : LotusTokens.darkAccentBg,
                    ),
                    child: Icon(
                      isIncoming
                          ? Icons.south_west_rounded
                          : Icons.north_east_rounded,
                      size: 18,
                      color: isIncoming
                          ? LotusTokens.darkSemanticSuccess
                          : LotusTokens.darkAccentPrimary,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: LotusTokens.darkInkPrimary,
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          subtitle,
                          style: const TextStyle(
                            color: LotusTokens.darkInkMuted,
                            fontSize: 12,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 10),
                  Text(
                    formatSignedLedgerAmount(entry.amountAtoms),
                    style: TextStyle(
                      color: isIncoming
                          ? LotusTokens.darkSemanticSuccess
                          : LotusTokens.darkInkPrimary,
                      fontSize: 15,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}

class WalletView extends StatelessWidget {
  const WalletView({
    super.key,
    this.entries = const [],
    this.hasMore = false,
    this.loadingMore = false,
    this.onLoadMore,
    this.onEntryTap,
  });

  final List<WalletLedgerEntry> entries;
  final bool hasMore;
  final bool loadingMore;
  final VoidCallback? onLoadMore;
  final ValueChanged<WalletLedgerEntry>? onEntryTap;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.all(16),
          child: Center(
            child: Consumer<NumpadModel>(
              builder: (context, model, widget) {
                return Text(
                  model.value,
                  style: const TextStyle(
                    fontSize: 56,
                    fontWeight: FontWeight.w800,
                    color: LotusTokens.darkInkPrimary,
                  ),
                );
              },
            ),
          ),
        ),
        if (entries.isNotEmpty)
          Expanded(
            child: WalletLedgerList(
              entries: entries,
              hasMore: hasMore,
              loadingMore: loadingMore,
              onLoadMore: onLoadMore,
              onEntryTap: onEntryTap,
            ),
          ),
      ],
    );
  }
}
