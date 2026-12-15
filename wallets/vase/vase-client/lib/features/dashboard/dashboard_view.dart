import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/tx_csv_export.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/features/wallet/wallet_view.dart';
import 'package:vase/utils/currency.dart';

class DashboardView extends HookWidget {
  const DashboardView({
    super.key,
    this.entries,
    this.notesStore,
    this.hasMore = false,
    this.loadingMore = false,
    this.onLoadMore,
    this.onEntryTap,
    this.onExportCsv,
  });

  static const int _livePageSize = 25;

  /// Explicit ledger entries to display. When `null`, [DashboardView] reads
  /// live transaction history from [WalletModel] (with counterparty labels
  /// resolved via [ContactsModel] when available).
  final List<WalletLedgerEntry>? entries;
  final TxNotesStore? notesStore;
  final bool hasMore;
  final bool loadingMore;
  final VoidCallback? onLoadMore;
  final ValueChanged<WalletLedgerEntry>? onEntryTap;
  final Future<bool> Function(String filePath, String csv)? onExportCsv;

  @override
  Widget build(BuildContext context) {
    final walletModel = context.watch<WalletModel>();
    ContactsModel? contactsModel;
    if (entries == null) {
      try {
        contactsModel = context.watch<ContactsModel>();
      } on ProviderNotFoundException {
        contactsModel = null;
      }
    }
    final walletBalance = walletModel.balance?.balance;
    final walletError = walletModel.balance?.error;
    final paymentBalances = (
      confirmed: walletModel.balance?.confirmedBalance,
      unconfirmed: walletModel.balance?.unconfirmedBalance,
      frozen: walletModel.balance?.frozenBalance,
    );
    final visibleCount = useState(_livePageSize);
    final allLiveEntries = entries == null
        ? walletModel.ledgerEntries(contacts: contactsModel)
        : null;
    final activeEntries = entries ??
        (allLiveEntries!.length > visibleCount.value
            ? allLiveEntries.sublist(0, visibleCount.value)
            : allLiveEntries);
    final exportEntries = entries ?? allLiveEntries!;
    final activeHasMore = entries != null
        ? hasMore
        : allLiveEntries!.length > visibleCount.value;
    final activeOnLoadMore = entries != null
        ? onLoadMore
        : () => visibleCount.value += _livePageSize;
    final ownedNotesStore = useMemoized(
      () => notesStore == null ? TxNotesStore() : null,
      [notesStore],
    );
    useEffect(() {
      if (ownedNotesStore != null) {
        ownedNotesStore.load();
        return ownedNotesStore.dispose;
      }
      return null;
    }, [ownedNotesStore]);

    final activeNotesStore = notesStore ?? ownedNotesStore;
    final searchQuery = useState('');

    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        children: [
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 22),
            decoration: BoxDecoration(
              color: LotusTokens.darkSurfacePaper,
              borderRadius: BorderRadius.circular(LotusTokens.radiusXl),
              border: Border.all(color: LotusTokens.darkBorderDefault),
            ),
            child: Column(
              children: [
                const Text(
                  'BALANCE',
                  style: TextStyle(
                    color: LotusTokens.darkInkMuted,
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 1.4,
                  ),
                ),
                const SizedBox(height: 8),
                FittedBox(
                  fit: BoxFit.scaleDown,
                  child: walletBalance == null && walletError == null
                      ? const Padding(
                          padding: EdgeInsets.symmetric(vertical: 16),
                          child: CircularProgressIndicator(strokeWidth: 2.5),
                        )
                      : walletBalance == null
                      ? InkWell(
                          onTap: () {
                            HapticFeedback.lightImpact();
                            final walletModel = context.read<WalletModel>();
                            walletModel.resetBalance();
                            walletModel.updateWallet();
                          },
                          borderRadius: BorderRadius.circular(
                            LotusTokens.radiusMd,
                          ),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 8,
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  '${walletError ?? 'Error fetching balance'}',
                                  textAlign: TextAlign.center,
                                  style: const TextStyle(
                                    fontSize: 20,
                                    color: LotusTokens.darkInkPrimary,
                                  ),
                                ),
                                const SizedBox(width: 8),
                                const Icon(Icons.replay, size: 18),
                              ],
                            ),
                          ),
                        )
                      : Text(
                          formatAmount(
                            amount: walletBalance,
                            maximumFractionDigits: 2,
                          ),
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            color: LotusTokens.darkInkPrimary,
                            fontSize: 56,
                            fontWeight: FontWeight.w800,
                            letterSpacing: -0.8,
                          ),
                        ),
                ),
                if (paymentBalances.confirmed case final confirmed?) ...[
                  const SizedBox(height: 8),
                  Wrap(
                    alignment: WrapAlignment.center,
                    spacing: 16,
                    runSpacing: 4,
                    children: [
                      _paymentBalance('Confirmed', confirmed),
                      if (paymentBalances.unconfirmed case final amount?
                          when amount > BigInt.zero)
                        _paymentBalance('Unconfirmed', amount),
                      if (paymentBalances.frozen case final amount?
                          when amount > BigInt.zero)
                        _paymentBalance('Frozen', amount),
                    ],
                  ),
                ],
                const SizedBox(height: 20),
                Wrap(
                  alignment: WrapAlignment.center,
                  spacing: 14,
                  runSpacing: 8,
                  children: [
                    QuickAction(
                      icon: Icons.send_rounded,
                      label: 'Send',
                      primary: true,
                      onPressed: () {
                        HapticFeedback.lightImpact();
                        context.read<SendModel>().clear();
                        context.push('/send');
                      },
                    ),
                    QuickAction(
                      icon: Icons.qr_code_rounded,
                      label: 'Receive',
                      onPressed: () {
                        HapticFeedback.lightImpact();
                        context.push('/request');
                      },
                    ),
                  ],
                ),
              ],
            ),
          ),
          if (exportEntries.isNotEmpty) ...[
            const SizedBox(height: 16),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text(
                  'RECENT ACTIVITY',
                  style: TextStyle(
                    color: LotusTokens.darkInkMuted,
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 1.2,
                  ),
                ),
                TextButton.icon(
                  key: const ValueKey('history-export-csv-btn'),
                  onPressed: () async {
                    HapticFeedback.lightImpact();
                    final result = await exportTransactionsCsv(
                      exportEntries,
                      notesStore: activeNotesStore,
                      onShareFile: onExportCsv,
                    );
                    if (!context.mounted) return;
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text(
                          result.method == TxCsvExportMethod.shareSheet
                              ? 'Exported ${exportEntries.length} transactions to CSV'
                              : 'Copied CSV (${exportEntries.length} transactions) to clipboard',
                        ),
                      ),
                    );
                  },
                  style: TextButton.styleFrom(
                    foregroundColor: LotusTokens.darkAccentPrimary,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 4,
                    ),
                    minimumSize: const Size(0, 32),
                  ),
                  icon: const Icon(Icons.ios_share_rounded, size: 16),
                  label: const Text(
                    'Export CSV',
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            TextField(
              key: const ValueKey('history-search-input'),
              onChanged: (value) => searchQuery.value = value,
              style: const TextStyle(color: LotusTokens.darkInkPrimary),
              decoration: InputDecoration(
                prefixIcon: const Icon(
                  Icons.search_rounded,
                  color: LotusTokens.darkInkMuted,
                  size: 20,
                ),
                hintText: 'Search transactions, contacts, or notes…',
                hintStyle: const TextStyle(color: LotusTokens.darkInkMuted),
                filled: true,
                fillColor: LotusTokens.darkSurfaceSubtle,
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 12,
                ),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                  borderSide: const BorderSide(
                    color: LotusTokens.darkBorderDefault,
                  ),
                ),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                  borderSide: const BorderSide(
                    color: LotusTokens.darkBorderDefault,
                  ),
                ),
              ),
            ),
            const SizedBox(height: 8),
            Expanded(
              child: activeNotesStore == null
                  ? WalletLedgerList(
                      entries: filterLedgerEntries(
                        activeEntries,
                        searchQuery.value,
                      ),
                      hasMore: activeHasMore,
                      loadingMore: loadingMore,
                      onLoadMore: activeOnLoadMore,
                      onEntryTap: onEntryTap,
                    )
                  : ListenableBuilder(
                      listenable: activeNotesStore,
                      builder: (context, _) => WalletLedgerList(
                        entries: filterLedgerEntries(
                          activeEntries,
                          searchQuery.value,
                          notesStore: activeNotesStore,
                        ),
                        notesStore: activeNotesStore,
                        hasMore: activeHasMore,
                        loadingMore: loadingMore,
                        onLoadMore: activeOnLoadMore,
                        onEntryTap: onEntryTap,
                      ),
                    ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _paymentBalance(String label, BigInt amount) => Text(
    '$label ${formatAmount(amount: amount)}',
    textAlign: TextAlign.center,
    style: const TextStyle(color: LotusTokens.darkInkMuted, fontSize: 12),
  );
}

class QuickAction extends StatelessWidget {
  const QuickAction({
    Key? key,
    required this.icon,
    required this.label,
    required this.onPressed,
    this.primary = false,
  }) : super(key: key);

  final IconData icon;
  final String label;
  final VoidCallback onPressed;
  final bool primary;

  @override
  Widget build(BuildContext context) {
    final background = primary
        ? LotusTokens.darkAccentPrimary
        : LotusTokens.darkSurfaceElevated;
    final foreground = primary
        ? LotusTokens.darkInkOnAccent
        : LotusTokens.darkInkPrimary;

    return TextButton.icon(
      onPressed: onPressed,
      style: TextButton.styleFrom(
        backgroundColor: background,
        foregroundColor: foreground,
        minimumSize: const Size(116, 48),
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
          side: primary
              ? BorderSide.none
              : const BorderSide(color: LotusTokens.darkBorderDefault),
        ),
      ),
      icon: Icon(icon, color: foreground, size: 20),
      label: Text(
        label,
        style: TextStyle(
          color: foreground,
          fontSize: 15,
          fontWeight: FontWeight.w700,
        ),
      ),
    );
  }
}
