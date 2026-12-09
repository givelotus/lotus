import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lotus_dart/nakamoto.dart' show LotusPaymentCodeNetwork;
import 'package:lotus_dart/v2.dart' show V2Network, atomsToXpi, xpiToAtoms;
import 'package:provider/provider.dart';
import 'package:vase/config/colors.dart';
import 'package:vase/features/avu/avu_rate_service.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/features/rain/rain_service.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/features/wallet/wallet_model.dart';

enum RainAmountUnit { xpi, avu, usd }

Future<RainResult?> showRainSheet(
  BuildContext context, {
  required ContactsModel contactsModel,
  AvuRateService? avuRateService,
  PayreqClient? payreqClient,
  TxNotesStore? notesStore,
}) {
  return showModalBottomSheet<RainResult>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (_) => RainSheet(
      contactsModel: contactsModel,
      avuRateService: avuRateService,
      payreqClient: payreqClient,
      notesStore: notesStore,
    ),
  );
}

class RainSheet extends StatefulWidget {
  const RainSheet({
    super.key,
    required this.contactsModel,
    this.avuRateService,
    this.payreqClient,
    this.notesStore,
    this.random,
  });

  final ContactsModel contactsModel;
  final AvuRateService? avuRateService;
  final PayreqClient? payreqClient;
  final TxNotesStore? notesStore;
  final Random? random;

  @override
  State<RainSheet> createState() => _RainSheetState();
}

class _RainSheetState extends State<RainSheet> {
  final _amountCtrl = TextEditingController();
  final _messageCtrl = TextEditingController();
  RainAmountUnit _unit = RainAmountUnit.xpi;
  int? _selectedPercent;
  int _randomCount = 5;
  List<WalletContact> _selected = [];
  bool _sending = false;
  String? _error;
  RainResult? _result;

  @override
  void initState() {
    super.initState();
    _shuffleContacts();
  }

  @override
  void dispose() {
    _amountCtrl.dispose();
    _messageCtrl.dispose();
    super.dispose();
  }

  List<WalletContact> get _allContacts => widget.contactsModel.contacts;

  void _shuffleContacts() {
    final contacts = _allContacts;
    if (contacts.isEmpty) {
      setState(() => _selected = []);
      return;
    }
    final count = _randomCount
        .clamp(rainMinRecipients, min(rainMaxRecipients, contacts.length))
        .toInt();
    setState(() {
      _selected = pickRandomRainContacts(
        contacts,
        count,
        random: widget.random,
      );
      _error = null;
    });
  }

  BigInt? _resolveTotalAtoms(BigInt spendable) {
    if (_selectedPercent != null) {
      return computeRainAmountFromPercent(spendable, _selectedPercent!);
    }
    final raw = _amountCtrl.text.trim();
    if (raw.isEmpty) return null;
    switch (_unit) {
      case RainAmountUnit.xpi:
        try {
          return xpiToAtoms(raw);
        } catch (_) {
          return null;
        }
      case RainAmountUnit.avu:
        final parsed = double.tryParse(raw);
        final rate = widget.avuRateService?.current?.avuPerXpi;
        if (parsed == null || parsed <= 0 || rate == null || rate <= 0) {
          return null;
        }
        return BigInt.from((parsed / rate * 1e6).round());
      case RainAmountUnit.usd:
        final parsed = double.tryParse(raw);
        final rate = widget.avuRateService?.current?.effectiveUsdPerXpi;
        if (parsed == null || parsed <= 0 || rate == null || rate <= 0) {
          return null;
        }
        return BigInt.from((parsed / rate * 1e6).round());
    }
  }

  Future<void> _submit() async {
    final walletModel = context.read<WalletModel>();
    final wallet = walletModel.wallet;
    if (wallet == null) {
      setState(() => _error = 'Wallet is not ready yet.');
      return;
    }
    final spendable = wallet.balanceSatoshis();
    final totalAtoms = _resolveTotalAtoms(spendable);
    if (totalAtoms == null || totalAtoms <= BigInt.zero) {
      setState(() => _error = 'Enter a valid Rain amount or select a % preset.');
      return;
    }
    final pcNet = wallet.network == V2Network.testnet
        ? LotusPaymentCodeNetwork.testnet
        : LotusPaymentCodeNetwork.regtest;
    final recipients = [
      for (final c in _selected)
        RainRecipient.fromContact(c, paymentCodeNetwork: pcNet),
    ];
    try {
      computeRainSplit(totalAtoms, recipients);
    } on ArgumentError catch (e) {
      setState(() => _error = '${e.message}');
      return;
    }

    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final result = await executeLotusRain(
        wallet: wallet,
        totalAtoms: totalAtoms,
        recipients: recipients,
        message: _messageCtrl.text,
        senderPaymentCode: walletModel.paymentCodeAddress,
        payreqClient: widget.payreqClient,
        notesStore: widget.notesStore,
        random: widget.random,
      );
      if (!mounted) return;
      setState(() {
        _result = result;
        _sending = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _sending = false;
        _error = 'Rain could not be broadcast: $e';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final walletModel = context.watch<WalletModel>();
    final spendable = walletModel.balance?.balance ?? BigInt.zero;
    final totalAtoms = _resolveTotalAtoms(spendable);
    final perRecipientAtoms =
        (totalAtoms != null && totalAtoms > BigInt.zero && _selected.isNotEmpty)
        ? totalAtoms ~/ BigInt.from(_selected.length)
        : null;
    final belowDust =
        perRecipientAtoms != null && perRecipientAtoms < rainDustLimitAtoms;

    if (_result case final res?) {
      return Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Icon(Icons.water_drop, size: 40, color: AppColors.lotusPink),
            const SizedBox(height: 12),
            Text(
              res.summaryMessage,
              style: Theme.of(context).textTheme.titleLarge,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text(
              '${atomsToXpi(res.totalAtoms)} XPI across ${res.allocations.length} recipients',
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 12),
            SelectableText(res.txid, textAlign: TextAlign.center),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(res),
              child: const Text('Done'),
            ),
          ],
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
                const Icon(Icons.water_drop, color: AppColors.lotusPink),
                const SizedBox(width: 8),
                Text(
                  'Lotus Rain',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                const Spacer(),
                IconButton(
                  icon: const Icon(Icons.close),
                  onPressed: _sending ? null : () => Navigator.of(context).pop(),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              children: [
                for (final pct in rainPresetPercentages)
                  ChoiceChip(
                    label: Text('$pct%'),
                    selected: _selectedPercent == pct,
                    onSelected: _sending
                        ? null
                        : (selected) {
                            setState(() {
                              _selectedPercent = selected ? pct : null;
                              if (selected) _amountCtrl.clear();
                              _error = null;
                            });
                          },
                  ),
              ],
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _amountCtrl,
                    enabled: !_sending,
                    keyboardType: const TextInputType.numberWithOptions(
                      decimal: true,
                    ),
                    inputFormatters: [
                      FilteringTextInputFormatter.allow(RegExp(r'[0-9.]')),
                    ],
                    decoration: InputDecoration(
                      labelText: 'Exact amount (${_unit.name.toUpperCase()})',
                      hintText: '0.00',
                    ),
                    onChanged: (_) => setState(() {
                      _selectedPercent = null;
                      _error = null;
                    }),
                  ),
                ),
                const SizedBox(width: 8),
                SegmentedButton<RainAmountUnit>(
                  segments: const [
                    ButtonSegment(value: RainAmountUnit.xpi, label: Text('XPI')),
                    ButtonSegment(value: RainAmountUnit.avu, label: Text('AVU')),
                    ButtonSegment(value: RainAmountUnit.usd, label: Text('USD')),
                  ],
                  selected: {_unit},
                  onSelectionChanged: _sending
                      ? null
                      : (s) => setState(() => _unit = s.first),
                ),
              ],
            ),
            const SizedBox(height: 16),
            Row(
              children: [
                Text(
                  'Recipients (${_selected.length}/${min(rainMaxRecipients, _allContacts.length)})',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                const Spacer(),
                OutlinedButton.icon(
                  onPressed: _sending || _allContacts.isEmpty
                      ? null
                      : _shuffleContacts,
                  icon: const Icon(Icons.shuffle, size: 18),
                  label: const Text('Shuffle'),
                ),
              ],
            ),
            if (_allContacts.isEmpty)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 8),
                child: Text(
                  'Add Lotus contacts first to Rain XPI to them.',
                ),
              )
            else ...[
              if (_allContacts.length > 1)
                Slider(
                  min: 1,
                  max: min(rainMaxRecipients, _allContacts.length).toDouble(),
                  divisions: max(
                    1,
                    min(rainMaxRecipients, _allContacts.length) - 1,
                  ),
                  value: _randomCount
                      .clamp(1, min(rainMaxRecipients, _allContacts.length))
                      .toDouble(),
                  label: '$_randomCount',
                  onChanged: _sending
                      ? null
                      : (v) {
                          _randomCount = v.round();
                          _shuffleContacts();
                        },
                ),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final contact in _selected)
                    InputChip(
                      label: Text(contact.name),
                      onDeleted: _sending
                          ? null
                          : () => setState(() => _selected.remove(contact)),
                    ),
                  for (final contact in _allContacts)
                    if (!_selected.any((s) => s.id == contact.id) &&
                        _selected.length < rainMaxRecipients)
                      ActionChip(
                        label: Text('+ ${contact.name}'),
                        onPressed: _sending
                            ? null
                            : () => setState(() => _selected.add(contact)),
                      ),
                ],
              ),
            ],
            const SizedBox(height: 12),
            TextField(
              controller: _messageCtrl,
              enabled: !_sending,
              maxLength: 160,
              decoration: const InputDecoration(
                labelText: 'Optional message',
                hintText: 'Make it rain!',
              ),
            ),
            if (perRecipientAtoms != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(
                  belowDust
                      ? 'Per-recipient amount (${atomsToXpi(perRecipientAtoms)} XPI) is below dust limit (${atomsToXpi(rainDustLimitAtoms)} XPI).'
                      : 'Each recipient gets ~${atomsToXpi(perRecipientAtoms)} XPI in 1 atomic transaction.',
                  style: TextStyle(
                    color: belowDust ? Colors.redAccent : Colors.white70,
                  ),
                ),
              ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(
                  _error!,
                  style: const TextStyle(color: Colors.redAccent),
                ),
              ),
            FilledButton(
              onPressed:
                  _sending ||
                      _selected.isEmpty ||
                      totalAtoms == null ||
                      totalAtoms <= BigInt.zero ||
                      belowDust
                  ? null
                  : _submit,
              child: _sending
                  ? const SizedBox(
                      width: 20,
                      height: 20,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text(
                      totalAtoms != null && totalAtoms > BigInt.zero
                          ? 'Rain ${atomsToXpi(totalAtoms)} XPI to ${_selected.length}'
                          : 'Rain XPI',
                    ),
            ),
          ],
        ),
      ),
    );
  }
}
