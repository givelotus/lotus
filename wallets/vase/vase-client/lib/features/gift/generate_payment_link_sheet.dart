import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lotus_dart/v2.dart' show atomsToXpi;
import 'package:provider/provider.dart';
import 'package:vase/config/colors.dart';
import 'package:vase/features/gift/gift_claim_crypto.dart';
import 'package:vase/features/gift/gift_claim_service.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/features/wallet/wallet_model.dart';

typedef ShareTextCallback = Future<void> Function(String text);

Future<CreatedGiftResult?> showGeneratePaymentLinkSheet(
  BuildContext context, {
  required BigInt amountAtoms,
  String initialNote = '',
  PendingGiftsStore? pendingGiftsStore,
  ClaimBlobClient? claimBlobClient,
  TxNotesStore? notesStore,
  ShareTextCallback? onShareText,
}) {
  return showModalBottomSheet<CreatedGiftResult>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (_) => GeneratePaymentLinkSheet(
      amountAtoms: amountAtoms,
      initialNote: initialNote,
      pendingGiftsStore: pendingGiftsStore,
      claimBlobClient: claimBlobClient,
      notesStore: notesStore,
      onShareText: onShareText,
    ),
  );
}

class GeneratePaymentLinkSheet extends StatefulWidget {
  const GeneratePaymentLinkSheet({
    super.key,
    required this.amountAtoms,
    this.initialNote = '',
    this.pendingGiftsStore,
    this.claimBlobClient,
    this.notesStore,
    this.onShareText,
  });

  final BigInt amountAtoms;
  final String initialNote;
  final PendingGiftsStore? pendingGiftsStore;
  final ClaimBlobClient? claimBlobClient;
  final TxNotesStore? notesStore;
  final ShareTextCallback? onShareText;

  @override
  State<GeneratePaymentLinkSheet> createState() =>
      _GeneratePaymentLinkSheetState();
}

class _GeneratePaymentLinkSheetState extends State<GeneratePaymentLinkSheet> {
  late final TextEditingController _noteCtrl;
  late final TextEditingController _pinCtrl;
  late final PendingGiftsStore _store;
  String _theme = giftClaimDefaultTheme;
  bool _pinEnabled = true;
  bool _includePinInShare = true;
  bool _creating = false;
  String? _error;
  CreatedGiftResult? _created;

  static const _themeLabels = <String, String>{
    'lotus': 'Lotus',
    'red-envelope': 'Red Envelope',
    'gold-seal': 'Gold Seal',
    'celebration': 'Celebration',
  };

  @override
  void initState() {
    super.initState();
    _noteCtrl = TextEditingController(text: widget.initialNote);
    _pinCtrl = TextEditingController(text: generateRandomGiftPin());
    _store = widget.pendingGiftsStore ?? PendingGiftsStore();
    if (!_store.loaded) {
      _store.load();
    }
  }

  @override
  void dispose() {
    _noteCtrl.dispose();
    _pinCtrl.dispose();
    super.dispose();
  }

  Future<void> _createLink() async {
    final walletModel = context.read<WalletModel>();
    final wallet = walletModel.wallet;
    if (wallet == null) {
      setState(() => _error = 'Wallet is not ready yet.');
      return;
    }
    final pin = _pinEnabled ? _pinCtrl.text.trim() : '';
    if (_pinEnabled) {
      try {
        normalizeGiftPin(pin);
      } on FormatException catch (e) {
        setState(() => _error = e.message);
        return;
      }
    }

    setState(() {
      _creating = true;
      _error = null;
    });
    try {
      final result = await createAndFundGift(
        wallet: wallet,
        giftAtoms: widget.amountAtoms,
        pendingGiftsStore: _store,
        note: _noteCtrl.text,
        theme: _theme,
        pin: pin,
        includePinInShare: _includePinInShare,
        senderPaymentCode: walletModel.paymentCodeAddress ?? '',
        claimBlobClient: widget.claimBlobClient,
        notesStore: widget.notesStore,
      );
      if (!mounted) return;
      setState(() {
        _created = result;
        _creating = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _creating = false;
        _error = redactGiftSecret('$e');
      });
    }
  }

  Future<void> _share(String text) async {
    if (widget.onShareText != null) {
      await widget.onShareText!(text);
      return;
    }
    await Clipboard.setData(ClipboardData(text: text));
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Payment link copied to clipboard.')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final amountText = atomsToXpi(widget.amountAtoms);

    if (_created case final created?) {
      return Padding(
        padding: const EdgeInsets.all(20),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Icon(Icons.card_giftcard, size: 40, color: AppColors.lotusPink),
              const SizedBox(height: 12),
              Text(
                'Payment Link Ready',
                style: Theme.of(context).textTheme.titleLarge,
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 6),
              Text(
                '$amountText XPI · Saved to Pending Claims',
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.white70),
              ),
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: Colors.white10,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: SelectableText(created.shareMessage),
              ),
              const SizedBox(height: 16),
              FilledButton.icon(
                onPressed: () => _share(created.shareMessage),
                icon: const Icon(Icons.share),
                label: const Text('Share Payment Link'),
              ),
              const SizedBox(height: 8),
              TextButton(
                onPressed: () => Navigator.of(context).pop(created),
                child: const Text('Done'),
              ),
            ],
          ),
        ),
      );
    }

    return Padding(
      padding: EdgeInsets.only(
        left: 16,
        right: 16,
        top: 16,
        bottom: MediaQuery.of(context).viewInsets.bottom + 16,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.link, color: AppColors.lotusPink),
                const SizedBox(width: 8),
                Text(
                  'Generate Payment Link',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                const Spacer(),
                IconButton(
                  icon: const Icon(Icons.close),
                  onPressed: _creating ? null : () => Navigator.of(context).pop(),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              '$amountText XPI · Reclaimable after ~7 days if unclaimed',
              style: const TextStyle(color: Colors.white70),
            ),
            const SizedBox(height: 12),
            Text('Envelope theme', style: Theme.of(context).textTheme.titleSmall),
            const SizedBox(height: 6),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                for (final t in giftClaimThemes)
                  ChoiceChip(
                    label: Text(_themeLabels[t] ?? t),
                    selected: _theme == t,
                    onSelected: _creating
                        ? null
                        : (_) => setState(() => _theme = t),
                  ),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _noteCtrl,
              enabled: !_creating,
              maxLength: giftClaimNoteMaxLength,
              decoration: const InputDecoration(
                labelText: 'Message (optional)',
                hintText: 'Enjoy some Lotus!',
              ),
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Require 4-digit PIN to unlock'),
              value: _pinEnabled,
              onChanged: _creating
                  ? null
                  : (v) => setState(() => _pinEnabled = v),
            ),
            if (_pinEnabled) ...[
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _pinCtrl,
                      enabled: !_creating,
                      keyboardType: TextInputType.number,
                      maxLength: 4,
                      inputFormatters: [
                        FilteringTextInputFormatter.digitsOnly,
                      ],
                      decoration: const InputDecoration(
                        labelText: '4-digit PIN',
                        counterText: '',
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton(
                    tooltip: 'Regenerate PIN',
                    onPressed: _creating
                        ? null
                        : () => setState(
                            () => _pinCtrl.text = generateRandomGiftPin(),
                          ),
                    icon: const Icon(Icons.refresh),
                  ),
                ],
              ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Include PIN in share text'),
                value: _includePinInShare,
                onChanged: _creating
                    ? null
                    : (v) => setState(() => _includePinInShare = v),
              ),
            ],
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(
                  _error!,
                  style: const TextStyle(color: Colors.redAccent),
                ),
              ),
            const SizedBox(height: 8),
            FilledButton(
              onPressed: _creating ? null : _createLink,
              child: _creating
                  ? const SizedBox(
                      width: 20,
                      height: 20,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text('Fund & Generate Link ($amountText XPI)'),
            ),
          ],
        ),
      ),
    );
  }
}
