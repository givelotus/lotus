import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lotus_dart/chronik_v2.dart' show TxStatus;
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/notifications/inbox_controller.dart';
import 'package:vase/features/notifications/inbox_sheet.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/features/wallet/snowstorm_status_stepper.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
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

const lotusExplorerTxBaseUrl = 'https://explorer.lotus.net/tx/';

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
    this.txStatus,
    this.counterpartyLabel,
    this.memo,
  });

  final String txid;

  /// Positive for received XPI, negative for sent XPI.
  final BigInt amountAtoms;

  /// UTC or local timestamp; always rendered in the device's local timezone.
  final DateTime? timestamp;
  final bool pending;
  final TxStatus? txStatus;
  final String? counterpartyLabel;
  final String? memo;

  /// Resolved Snowstorm / block finality status.
  TxStatus get effectiveTxStatus =>
      txStatus ??
      (pending ? TxStatus.TX_STATUS_UNCONFIRMED : TxStatus.TX_STATUS_CONFIRMED);
}

/// Filters ledger entries by counterparty, txid, on-chain memo, or private note.
List<WalletLedgerEntry> filterLedgerEntries(
  List<WalletLedgerEntry> entries,
  String query, {
  TxNotesStore? notesStore,
}) {
  final needle = query.trim().toLowerCase();
  if (needle.isEmpty) return entries;
  return entries.where((entry) {
    if (entry.txid.toLowerCase().contains(needle)) return true;
    if ((entry.counterpartyLabel ?? '').toLowerCase().contains(needle)) {
      return true;
    }
    if ((entry.memo ?? '').toLowerCase().contains(needle)) return true;
    final ann = notesStore?.annotationFor(entry.txid);
    if ((ann?.note ?? '').toLowerCase().contains(needle)) return true;
    return (ann?.tag ?? '').toLowerCase().contains(needle);
  }).toList();
}

/// Opens a polished [LotusTokens] Transaction Details bottom sheet showing
/// signed amount, local timestamp, status, matched contact, full txid with Copy
/// & Explorer link, and an editable private note persisted via [TxNotesStore].
Future<void> showTransactionDetailsSheet(
  BuildContext context,
  WalletLedgerEntry entry, {
  TxNotesStore? notesStore,
  DateTime? now,
  Future<bool> Function(Uri uri)? onLaunchExplorer,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: LotusTokens.darkSurfacePaper,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(
        top: Radius.circular(LotusTokens.radiusXl),
      ),
    ),
    builder: (sheetContext) => _TransactionDetailsSheet(
      entry: entry,
      notesStore: notesStore,
      now: now,
      onLaunchExplorer: onLaunchExplorer,
    ),
  );
}

class _TransactionDetailsSheet extends StatefulWidget {
  const _TransactionDetailsSheet({
    required this.entry,
    this.notesStore,
    this.now,
    this.onLaunchExplorer,
  });

  final WalletLedgerEntry entry;
  final TxNotesStore? notesStore;
  final DateTime? now;
  final Future<bool> Function(Uri uri)? onLaunchExplorer;

  @override
  State<_TransactionDetailsSheet> createState() =>
      _TransactionDetailsSheetState();
}

class _TransactionDetailsSheetState extends State<_TransactionDetailsSheet> {
  late final TextEditingController _noteController;
  late final TextEditingController _tagController;
  bool _saving = false;
  bool _copiedTxid = false;
  String? _statusMessage;

  @override
  void initState() {
    super.initState();
    final ann = widget.notesStore?.annotationFor(widget.entry.txid);
    _noteController = TextEditingController(text: ann?.note ?? '');
    _tagController = TextEditingController(text: ann?.tag ?? '');
  }

  @override
  void dispose() {
    _noteController.dispose();
    _tagController.dispose();
    super.dispose();
  }

  Future<void> _copyTxid() async {
    await Clipboard.setData(ClipboardData(text: widget.entry.txid));
    HapticFeedback.lightImpact();
    if (!mounted) return;
    setState(() => _copiedTxid = true);
    Future.delayed(const Duration(seconds: 2), () {
      if (mounted) setState(() => _copiedTxid = false);
    });
  }

  Future<void> _openExplorer() async {
    HapticFeedback.lightImpact();
    final uri = Uri.parse(
      '$lotusExplorerTxBaseUrl${Uri.encodeComponent(widget.entry.txid)}',
    );
    if (widget.onLaunchExplorer != null) {
      await widget.onLaunchExplorer!(uri);
      return;
    }
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  Future<void> _saveNote() async {
    if (widget.notesStore == null || _saving) return;
    setState(() {
      _saving = true;
      _statusMessage = null;
    });
    try {
      final saved = await widget.notesStore!.setAnnotation(
        widget.entry.txid,
        note: _noteController.text,
        tag: _tagController.text,
      );
      HapticFeedback.lightImpact();
      if (!mounted) return;
      _noteController.text = saved?.note ?? '';
      _tagController.text = saved?.tag ?? '';
      setState(() {
        _statusMessage = saved == null ? 'Cleared' : 'Private note & tag saved';
      });
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _clearNote() async {
    if (widget.notesStore == null || _saving) return;
    setState(() {
      _saving = true;
      _statusMessage = null;
    });
    try {
      await widget.notesStore!.clearAnnotation(widget.entry.txid);
      HapticFeedback.lightImpact();
      if (!mounted) return;
      _noteController.clear();
      _tagController.clear();
      setState(() => _statusMessage = 'Cleared');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final entry = widget.entry;
    final isIncoming = entry.amountAtoms > BigInt.zero;
    final bottomInset = MediaQuery.viewInsetsOf(context).bottom;

    return Padding(
      padding: EdgeInsets.fromLTRB(20, 12, 20, 20 + bottomInset),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: 16),
                decoration: BoxDecoration(
                  color: LotusTokens.darkBorderStrong,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                ),
              ),
            ),
            Row(
              children: [
                Container(
                  width: 42,
                  height: 42,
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
                        formatSignedLedgerAmount(entry.amountAtoms),
                        style: TextStyle(
                          fontSize: 22,
                          fontWeight: FontWeight.w800,
                          color: isIncoming
                              ? LotusTokens.darkSemanticSuccess
                              : LotusTokens.darkInkPrimary,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        '${formatTxStatusLabel(entry.effectiveTxStatus)} · ${formatLocalLedgerTimestamp(entry.timestamp, now: widget.now)}',
                        style: const TextStyle(
                          fontSize: 13,
                          color: LotusTokens.darkInkMuted,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            LiveSnowstormStatusStepper(
              txid: entry.txid,
              initialStatus: entry.effectiveTxStatus,
            ),
            if (entry.counterpartyLabel != null &&
                entry.counterpartyLabel!.trim().isNotEmpty) ...[
              const SizedBox(height: 14),
              _DetailRow(
                label: 'Contact',
                value: entry.counterpartyLabel!.trim(),
              ),
            ],
            const SizedBox(height: 14),
            const Text(
              'Transaction ID',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w700,
                color: LotusTokens.darkInkMuted,
              ),
            ),
            const SizedBox(height: 6),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: LotusTokens.darkSurfaceSubtle,
                borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                border: Border.all(color: LotusTokens.darkBorderDefault),
              ),
              child: SelectableText(
                entry.txid,
                style: const TextStyle(
                  fontFamily: 'monospace',
                  fontSize: 12,
                  color: LotusTokens.darkInkSecondary,
                ),
              ),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    key: const ValueKey('tx-details-copy-btn'),
                    onPressed: _copyTxid,
                    icon: Icon(
                      _copiedTxid ? Icons.check_rounded : Icons.copy_rounded,
                      size: 16,
                    ),
                    label: Text(_copiedTxid ? 'Copied' : 'Copy txid'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: OutlinedButton.icon(
                    key: const ValueKey('tx-details-explorer-btn'),
                    onPressed: _openExplorer,
                    icon: const Icon(Icons.open_in_new_rounded, size: 16),
                    label: const Text('Explorer'),
                  ),
                ),
              ],
            ),
            if (widget.notesStore != null) ...[
              const SizedBox(height: 18),
              const Text(
                'Tag',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: LotusTokens.darkInkPrimary,
                ),
              ),
              const SizedBox(height: 8),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final preset in txAnnotationPresetTags)
                    ChoiceChip(
                      label: Text(preset),
                      selected: _tagController.text.trim() == preset,
                      selectedColor: LotusTokens.darkAccentBg,
                      backgroundColor: LotusTokens.darkSurfaceSubtle,
                      labelStyle: TextStyle(
                        color: _tagController.text.trim() == preset
                            ? LotusTokens.darkAccentPrimary
                            : LotusTokens.darkInkSecondary,
                        fontWeight: FontWeight.w600,
                        fontSize: 12,
                      ),
                      side: BorderSide(
                        color: _tagController.text.trim() == preset
                            ? LotusTokens.darkAccentPrimary
                            : LotusTokens.darkBorderDefault,
                      ),
                      onSelected: (selected) {
                        HapticFeedback.selectionClick();
                        setState(() {
                          _tagController.text = selected ? preset : '';
                        });
                      },
                    ),
                ],
              ),
              const SizedBox(height: 8),
              TextField(
                key: const ValueKey('tx-details-tag-field'),
                controller: _tagController,
                maxLength: txTagMaxLength,
                onChanged: (_) => setState(() {}),
                style: const TextStyle(color: LotusTokens.darkInkPrimary),
                decoration: InputDecoration(
                  hintText: 'Or type a custom tag…',
                  hintStyle: const TextStyle(color: LotusTokens.darkInkMuted),
                  isDense: true,
                  counterText: '',
                  filled: true,
                  fillColor: LotusTokens.darkSurfaceSubtle,
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    borderSide: const BorderSide(
                      color: LotusTokens.darkBorderDefault,
                    ),
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    borderSide: const BorderSide(
                      color: LotusTokens.darkBorderDefault,
                    ),
                  ),
                  focusedBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    borderSide: const BorderSide(
                      color: LotusTokens.darkAccentPrimary,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 14),
              const Text(
                'Private note',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: LotusTokens.darkInkPrimary,
                ),
              ),
              const SizedBox(height: 6),
              TextField(
                key: const ValueKey('tx-details-note-field'),
                controller: _noteController,
                maxLength: txNoteMaxLength,
                maxLines: 2,
                style: const TextStyle(color: LotusTokens.darkInkPrimary),
                decoration: InputDecoration(
                  hintText: 'Add a private note (stored only on this device)…',
                  hintStyle: const TextStyle(color: LotusTokens.darkInkMuted),
                  filled: true,
                  fillColor: LotusTokens.darkSurfaceSubtle,
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    borderSide: const BorderSide(
                      color: LotusTokens.darkBorderDefault,
                    ),
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    borderSide: const BorderSide(
                      color: LotusTokens.darkBorderDefault,
                    ),
                  ),
                  focusedBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    borderSide: const BorderSide(
                      color: LotusTokens.darkAccentPrimary,
                    ),
                  ),
                ),
              ),
              if (_statusMessage != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Text(
                    _statusMessage!,
                    style: const TextStyle(
                      fontSize: 12,
                      color: LotusTokens.darkSemanticSuccess,
                    ),
                  ),
                ),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      key: const ValueKey('tx-details-clear-note'),
                      onPressed: _saving ? null : _clearNote,
                      child: const Text('Clear'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    flex: 2,
                    child: ElevatedButton(
                      key: const ValueKey('tx-details-save-note'),
                      onPressed: _saving ? null : _saveNote,
                      child: Text(_saving ? 'Saving…' : 'Save note'),
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _DetailRow extends StatelessWidget {
  const _DetailRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Text(
          label,
          style: const TextStyle(
            fontSize: 13,
            color: LotusTokens.darkInkMuted,
          ),
        ),
        Text(
          value,
          style: const TextStyle(
            fontSize: 14,
            fontWeight: FontWeight.w600,
            color: LotusTokens.darkInkPrimary,
          ),
        ),
      ],
    );
  }
}

/// Smooth infinite-scroll transaction ledger with local-time timestamps,
/// signed XPI amounts, and private per-txid note previews.
class WalletLedgerList extends StatefulWidget {
  const WalletLedgerList({
    super.key,
    required this.entries,
    this.notesStore,
    this.inboxController,
    this.onPayRequest,
    this.hasMore = false,
    this.loadingMore = false,
    this.onLoadMore,
    this.onEntryTap,
    this.now,
    this.shrinkWrap = false,
  });

  final List<WalletLedgerEntry> entries;
  final TxNotesStore? notesStore;
  final InboxController? inboxController;
  final ValueChanged<InboxItem>? onPayRequest;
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

  Widget _buildList(BuildContext context) {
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
        final status = entry.effectiveTxStatus;
        final subtitle = status == TxStatus.TX_STATUS_FROZEN
            ? 'Frozen · ${formatLocalLedgerTimestamp(entry.timestamp, now: widget.now)}'
            : entry.pending
            ? 'Pending · ${formatLocalLedgerTimestamp(entry.timestamp, now: widget.now)}'
            : formatLocalLedgerTimestamp(entry.timestamp, now: widget.now);
        final annotation = widget.notesStore?.annotationFor(entry.txid);
        final savedNote = annotation?.note?.trim() ?? '';
        final privateNote = savedNote.isNotEmpty
            ? savedNote
            : (entry.memo?.trim() ?? '');
        final privateTag = annotation?.tag ?? '';

        return Material(
          color: LotusTokens.darkSurfacePaper,
          borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
          child: InkWell(
            borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
            onTap: () {
              HapticFeedback.lightImpact();
              if (widget.onEntryTap != null) {
                widget.onEntryTap!(entry);
              } else {
                showTransactionDetailsSheet(
                  context,
                  entry,
                  notesStore: widget.notesStore,
                  now: widget.now,
                );
              }
            },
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
                        if (privateTag.isNotEmpty || privateNote.isNotEmpty) ...[
                          const SizedBox(height: 4),
                          Row(
                            children: [
                              if (privateTag.isNotEmpty)
                                Container(
                                  key: ValueKey('ledger-tag-${entry.txid}'),
                                  margin: const EdgeInsets.only(right: 6),
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 7,
                                    vertical: 2,
                                  ),
                                  decoration: BoxDecoration(
                                    color: LotusTokens.darkAccentBg,
                                    borderRadius: BorderRadius.circular(
                                      LotusTokens.radiusPill,
                                    ),
                                    border: Border.all(
                                      color: LotusTokens.darkAccentBorder,
                                    ),
                                  ),
                                  child: Text(
                                    privateTag,
                                    style: const TextStyle(
                                      color: LotusTokens.darkAccentText,
                                      fontSize: 11,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                ),
                              if (privateNote.isNotEmpty)
                                Expanded(
                                  child: Text(
                                    privateNote,
                                    key: ValueKey('ledger-note-${entry.txid}'),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      color: LotusTokens.darkInkSecondary,
                                      fontSize: 12,
                                      fontStyle: FontStyle.italic,
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ],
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

  InboxController? _resolveInbox(BuildContext context) {
    if (widget.inboxController != null) return widget.inboxController;
    try {
      return Provider.of<InboxController?>(context, listen: false);
    } on ProviderNotFoundException {
      return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    final store = widget.notesStore;
    final inbox = _resolveInbox(context);
    final ledger = store == null
        ? _buildList(context)
        : ListenableBuilder(
            listenable: store,
            builder: (context, _) => _buildList(context),
          );
    if (inbox == null) return ledger;

    final banner = PendingRequestsPinnedBanner(
      controller: inbox,
      onPayRequest: widget.onPayRequest,
    );
    if (widget.shrinkWrap) {
      return Column(
        mainAxisSize: MainAxisSize.min,
        children: [banner, ledger],
      );
    }
    return Column(
      children: [
        banner,
        Expanded(child: ledger),
      ],
    );
  }
}

class WalletView extends StatelessWidget {
  const WalletView({
    super.key,
    this.entries = const [],
    this.notesStore,
    this.inboxController,
    this.onPayRequest,
    this.hasMore = false,
    this.loadingMore = false,
    this.onLoadMore,
    this.onEntryTap,
  });

  final List<WalletLedgerEntry> entries;
  final TxNotesStore? notesStore;
  final InboxController? inboxController;
  final ValueChanged<InboxItem>? onPayRequest;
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
        if (entries.isNotEmpty || inboxController != null)
          Expanded(
            child: WalletLedgerList(
              entries: entries,
              notesStore: notesStore,
              inboxController: inboxController,
              onPayRequest: onPayRequest,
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
