import 'dart:async';
import 'package:flutter_contacts/flutter_contacts.dart' show PermissionStatus;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/features/payreq/payreq_sheets.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'contacts_model.dart';
import 'device_contacts.dart';

class ContactsPage extends StatefulWidget {
  const ContactsPage({
    super.key,
    this.onBack,
    this.active = true,
    this.model,
    this.deviceContacts = const DeviceContacts(),
    this.payreqClient,
  });
  final bool active;
  final VoidCallback? onBack;
  final ContactsModel? model;
  final DeviceContacts deviceContacts;
  final PayreqClient? payreqClient;
  @override
  State<ContactsPage> createState() => _ContactsPageState();
}

class _ContactsPageState extends State<ContactsPage>
    with WidgetsBindingObserver {
  late final ContactsModel _model = widget.model ?? ContactsModel();
  String _query = '';
  bool _deviceBusy = false;
  List<DeviceContactLink> _phoneContacts = [];
  PermissionStatus? _permission;
  bool _canWritePhoneContacts = false;
  String? _syncError;
  bool _syncing = false,
      _syncAgain = false,
      _permissionAttempted = false,
      _phoneSyncEnabled = false;
  StreamSubscription<void>? _changes;

  Future<void> _enablePhoneSync() async {
    if (!mounted || !widget.deviceContacts.supported) return;
    if (!_phoneSyncEnabled) {
      setState(() => _phoneSyncEnabled = true);
      _changes ??= widget.deviceContacts.changes.listen(
        (_) => _sync(),
        onError: (Object _) {
          if (mounted) {
            setState(() => _syncError = 'Phone contacts could not refresh.');
          }
        },
      );
    }
    await _sync(requestPermission: true);
  }

  Future<void> _sync({bool requestPermission = false}) async {
    if (!mounted ||
        !widget.active ||
        !widget.deviceContacts.supported ||
        !_phoneSyncEnabled) {
      return;
    }
    if (_syncing) {
      _syncAgain = true;
      return;
    }
    setState(() => _syncing = true);
    try {
      var shouldRequest = requestPermission && !_permissionAttempted;
      do {
        _syncAgain = false;
        if (shouldRequest) _permissionAttempted = true;
        final snapshot = await widget.deviceContacts.read(
          requestPermission: shouldRequest,
        );
        shouldRequest = false;
        if (!mounted) return;
        setState(() {
          _permission = snapshot.status;
          _canWritePhoneContacts = snapshot.canWrite;
          _phoneContacts = snapshot.contacts;
          _syncError = null;
        });
      } while (_syncAgain && widget.active);
    } catch (_) {
      if (mounted) {
        setState(() => _syncError = 'Phone contacts could not refresh.');
      }
    } finally {
      if (mounted) setState(() => _syncing = false);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _phoneSyncEnabled) _sync();
  }

  @override
  void didUpdateWidget(ContactsPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.active && !oldWidget.active && _phoneSyncEnabled) _sync();
  }

  @override
  void initState() {
    super.initState();
    _model.load();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _changes?.cancel();
    if (widget.model == null) _model.dispose();
    super.dispose();
  }

  void _message(String text) {
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
    }
  }

  Future<void> _edit({WalletContact? contact, DeviceContactLink? link}) async {
    final payAddress = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => _ContactEditorSheet(
        model: _model,
        deviceContacts: widget.deviceContacts,
        contact: contact,
        link: link,
      ),
    );
    if (payAddress != null && mounted) {
      context.read<SendModel>().setPayment(payAddress, BigInt.zero);
      await context.push('/send');
    }
  }

  Future<void> _pick({WalletContact? contact}) async {
    setState(() => _deviceBusy = true);
    try {
      final link = await widget.deviceContacts.pick();
      if (mounted && link != null) await _edit(contact: contact, link: link);
    } catch (_) {
      _message('Unable to open phone contacts');
    } finally {
      if (mounted) setState(() => _deviceBusy = false);
    }
  }

  WalletModel? _tryReadWalletModel() {
    try {
      return Provider.of<WalletModel>(context, listen: false);
    } on ProviderNotFoundException {
      return null;
    }
  }

  Future<void> _requestFromContact(WalletContact contact) async {
    final walletModel = _tryReadWalletModel();
    final replyDestination =
        walletModel?.paymentCodeAddress ??
        walletModel?.wallet?.keys.receiveKey.address.encode();
    final result = await showRequestFromContactSheet(
      context: context,
      contact: contact,
      network: _model.network,
      replyDestination: replyDestination,
      senderPaymentCode: walletModel?.paymentCodeAddress,
      senderSecretKey: walletModel?.wallet?.keys.paymentCodeKeys?.scanSecret,
      payreqClient: widget.payreqClient,
    );
    if (result == null || !mounted) return;
    _message(
      result.bounced
          ? 'Encrypted payment request sent to ${contact.name}'
          : 'Shareable payment request link copied',
    );
  }

  Future<void> _showDetails(WalletContact contact) async {
    final isPayCode = contact.isPaymentCode(network: _model.network);
    await showModalBottomSheet<void>(
      context: context,
      backgroundColor: LotusTokens.darkSurfaceElevated,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(
          top: Radius.circular(LotusTokens.radiusXl),
        ),
      ),
      builder: (sheetCtx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(LotusTokens.space5),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  CircleAvatar(
                    backgroundColor: LotusTokens.darkAccentBg,
                    foregroundColor: LotusTokens.darkAccentPrimary,
                    child: Icon(
                      isPayCode ? Icons.qr_code_2 : Icons.person,
                    ),
                  ),
                  const SizedBox(width: LotusTokens.space3),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          contact.name,
                          style: const TextStyle(
                            color: LotusTokens.darkInkPrimary,
                            fontSize: LotusTokens.fontSizeLg,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: LotusTokens.space1),
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: LotusTokens.space2,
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
                            isPayCode ? 'Payment code' : 'Lotus address',
                            style: const TextStyle(
                              color: LotusTokens.darkAccentText,
                              fontSize: LotusTokens.fontSizeXs,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  TextButton.icon(
                    onPressed: () async {
                      await Clipboard.setData(
                        ClipboardData(text: contact.address),
                      );
                      if (sheetCtx.mounted) Navigator.pop(sheetCtx);
                      _message('Address copied');
                    },
                    style: TextButton.styleFrom(
                      foregroundColor: LotusTokens.darkInkSecondary,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusPill,
                        ),
                      ),
                    ),
                    icon: const Icon(Icons.copy, size: 16),
                    label: const Text('Copy'),
                  ),
                ],
              ),
              const SizedBox(height: LotusTokens.space4),
              Container(
                padding: const EdgeInsets.all(LotusTokens.space3),
                decoration: BoxDecoration(
                  color: LotusTokens.darkSurfacePaper,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                  border: Border.all(color: LotusTokens.darkBorderDefault),
                ),
                child: SelectableText(
                  contact.address,
                  style: const TextStyle(
                    color: LotusTokens.darkInkSecondary,
                    fontSize: LotusTokens.fontSizeXs,
                    fontFamily: 'monospace',
                  ),
                ),
              ),
              if (contact.note != null && contact.note!.trim().isNotEmpty) ...[
                const SizedBox(height: LotusTokens.space3),
                Container(
                  padding: const EdgeInsets.all(LotusTokens.space3),
                  decoration: BoxDecoration(
                    color: LotusTokens.darkSurfacePaper,
                    borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                    border: Border.all(color: LotusTokens.darkBorderDefault),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Notes',
                        style: TextStyle(
                          color: LotusTokens.darkInkMuted,
                          fontSize: LotusTokens.fontSizeXs,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        contact.note!.trim(),
                        style: const TextStyle(
                          color: LotusTokens.darkInkSecondary,
                          fontSize: LotusTokens.fontSizeSm,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
              const SizedBox(height: LotusTokens.space4),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: LotusTokens.darkInkPrimary,
                        side: const BorderSide(
                          color: LotusTokens.darkBorderStrong,
                        ),
                        padding: const EdgeInsets.symmetric(
                          vertical: LotusTokens.space3,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(
                            LotusTokens.radiusPill,
                          ),
                        ),
                      ),
                      onPressed: () async {
                        Navigator.pop(sheetCtx);
                        await _requestFromContact(contact);
                      },
                      icon: const Icon(Icons.request_quote_outlined, size: 18),
                      label: const Text('Request XPI'),
                    ),
                  ),
                  const SizedBox(width: LotusTokens.space3),
                  Expanded(
                    child: ElevatedButton.icon(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: LotusTokens.darkAccentPrimary,
                        foregroundColor: LotusTokens.darkInkOnAccent,
                        padding: const EdgeInsets.symmetric(
                          vertical: LotusTokens.space3,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(
                            LotusTokens.radiusPill,
                          ),
                        ),
                      ),
                      onPressed: () async {
                        Navigator.pop(sheetCtx);
                        context.read<SendModel>().setPayment(
                          contact.address,
                          BigInt.zero,
                        );
                        await context.push('/send');
                      },
                      icon: const Icon(Icons.send, size: 18),
                      label: const Text('Send XPI'),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _delete(WalletContact contact) async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Remove ${contact.name}?'),
        content: const Text(
          'This removes the Vase contact only. Your phone contact is kept.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Remove'),
          ),
        ],
      ),
    );
    if (yes != true) return;
    try {
      await _model.remove(contact.id);
    } catch (_) {
      _message('Unable to save contacts');
    }
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: _model,
    builder: (context, _) {
      final savedByPhone = <String, WalletContact>{};
      for (final contact in _model.contacts) {
        if (contact.deviceContactId != null) {
          savedByPhone.putIfAbsent(contact.deviceContactId!, () => contact);
        }
      }
      final phoneRecords =
          _phoneContacts
              .where(
                (c) =>
                    c.name.toLowerCase().contains(_query.toLowerCase()) ||
                    (c.address?.contains(_query) ?? false) ||
                    (savedByPhone[c.id]?.address.contains(_query) ?? false),
              )
              .toList()
            ..sort(
              (a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()),
            );
      final records = _model.contacts
          .where(
            (c) =>
                c.name.toLowerCase().contains(_query.toLowerCase()) ||
                c.address.contains(_query),
          )
          .toList();
      final enabled =
          _model.loaded && !_model.unavailable && !_model.busy && !_deviceBusy;
      return Scaffold(
        appBar: AppBar(
          title: const Text('Contacts'),
          leading: IconButton(
            tooltip: 'Back to scanner',
            icon: const Icon(Icons.navigate_before),
            onPressed: widget.onBack ?? () => context.pop(),
          ),
          actions: [
            if (widget.deviceContacts.supported)
              IconButton(
                tooltip: 'Import phone contact',
                icon: const Icon(Icons.contact_phone),
                onPressed: enabled ? () => _pick() : null,
              ),
            IconButton(
              tooltip: 'Add contact',
              icon: const Icon(Icons.person_add),
              onPressed: enabled ? () => _edit() : null,
            ),
          ],
        ),
        body: _model.unavailable
            ? Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text('Contacts unavailable'),
                    const Text('Your saved contacts have been kept.'),
                    TextButton(
                      onPressed: () => _model.load(),
                      child: const Text('Retry'),
                    ),
                  ],
                ),
              )
            : !_model.loaded
            ? const Center(child: CircularProgressIndicator())
            : Column(
                children: [
                  if (widget.deviceContacts.supported)
                    !_phoneSyncEnabled
                        ? ListTile(
                            dense: true,
                            leading: const Icon(Icons.contact_phone_outlined),
                            title: const Text(
                              'Import / Sync from phone contacts',
                            ),
                            subtitle: const Text(
                              'Sync Lotus addresses and payment codes with phone contacts.',
                            ),
                            trailing: const Icon(Icons.sync),
                            onTap: enabled ? _enablePhoneSync : null,
                          )
                        : ListTile(
                            dense: true,
                            title: Text(
                              _syncError ??
                                  (_permission == PermissionStatus.limited
                                      ? 'Showing selected phone contacts'
                                      : _permission == PermissionStatus.granted
                                      ? (_canWritePhoneContacts
                                            ? 'Phone contacts synced'
                                            : 'Phone contacts synced (read-only)')
                                      : _syncing
                                      ? 'Loading phone contacts…'
                                      : 'Allow Contacts access in Settings to sync your phone contacts'),
                            ),
                            trailing: _syncing
                                ? const SizedBox(
                                    width: 20,
                                    height: 20,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                    ),
                                  )
                                : IconButton(
                                    tooltip:
                                        _syncError != null ||
                                            _permission ==
                                                PermissionStatus.granted
                                        ? 'Refresh phone contacts'
                                        : 'Manage contacts access',
                                    icon: Icon(
                                      _syncError != null ||
                                              _permission ==
                                                  PermissionStatus.granted
                                          ? Icons.refresh
                                          : Icons.settings,
                                    ),
                                    onPressed: () async {
                                      if (_syncError != null ||
                                          _permission ==
                                              PermissionStatus.granted) {
                                        await _sync();
                                      } else {
                                        try {
                                          await widget.deviceContacts
                                              .openSettings();
                                        } catch (_) {
                                          _message(
                                            'Unable to open contacts settings',
                                          );
                                        }
                                      }
                                    },
                                  ),
                          ),
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: TextField(
                      onChanged: (value) => setState(() => _query = value),
                      decoration: const InputDecoration(
                        labelText: 'Search contacts',
                        prefixIcon: Icon(Icons.search),
                      ),
                    ),
                  ),
                  Expanded(
                    child: records.isEmpty && phoneRecords.isEmpty
                        ? Center(
                            child: Text(
                              _query.isEmpty
                                  ? 'Add someone to pay by name'
                                  : 'No matching contacts',
                            ),
                          )
                        : ListView.builder(
                            itemCount:
                                records.length +
                                phoneRecords.length +
                                (records.isEmpty ? 0 : 1) +
                                (phoneRecords.isEmpty ? 0 : 1),
                            itemBuilder: (context, index) {
                              if (records.isNotEmpty) {
                                if (index == 0) {
                                  return const ListTile(
                                    dense: true,
                                    title: Text('Saved in Vase'),
                                  );
                                }
                                index--;
                              }
                              if (index >= records.length) {
                                final phoneIndex = index - records.length;
                                if (phoneIndex == 0) {
                                  return const ListTile(
                                    dense: true,
                                    title: Text('Phone contacts'),
                                  );
                                }
                                final phone = phoneRecords[phoneIndex - 1];
                                final saved = savedByPhone[phone.id];
                                final address = phone.address ?? saved?.address;
                                return ListTile(
                                  leading: const CircleAvatar(
                                    child: Icon(Icons.person_outline),
                                  ),
                                  title: Text(
                                    phone.name.isEmpty
                                        ? 'Unnamed contact'
                                        : phone.name,
                                  ),
                                  subtitle: Text(
                                    address ?? 'Add Lotus address',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                  onTap: enabled
                                      ? () async {
                                          if (address == null) {
                                            await _edit(
                                              contact: saved,
                                              link: phone,
                                            );
                                          } else {
                                            context
                                                .read<SendModel>()
                                                .setPayment(
                                                  address,
                                                  BigInt.zero,
                                                );
                                            await context.push('/send');
                                          }
                                        }
                                      : null,
                                  trailing: IconButton(
                                    tooltip: saved == null
                                        ? 'Save in Vase'
                                        : 'Edit saved contact',
                                    icon: const Icon(Icons.person_add_alt),
                                    onPressed: enabled
                                        ? () =>
                                              _edit(contact: saved, link: phone)
                                        : null,
                                  ),
                                );
                              }
                              final contact = records[index];
                              final isPayCode = contact.isPaymentCode(
                                network: _model.network,
                              );
                              return ListTile(
                                title: Row(
                                  children: [
                                    Flexible(
                                      child: Text(
                                        contact.name,
                                        overflow: TextOverflow.ellipsis,
                                      ),
                                    ),
                                    if (isPayCode) ...[
                                      const SizedBox(width: LotusTokens.space2),
                                      Container(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: LotusTokens.space2,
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
                                        child: const Text(
                                          'Payment code',
                                          style: TextStyle(
                                            color: LotusTokens.darkAccentText,
                                            fontSize: 10,
                                            fontWeight: FontWeight.w600,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ],
                                ),
                                subtitle: Text(
                                  contact.address,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                                leading: CircleAvatar(
                                  backgroundColor: LotusTokens.darkAccentBg,
                                  foregroundColor:
                                      LotusTokens.darkAccentPrimary,
                                  child: Icon(
                                    isPayCode ? Icons.qr_code_2 : Icons.person,
                                  ),
                                ),
                                onTap: enabled
                                    ? () async {
                                        context.read<SendModel>().setPayment(
                                          contact.address,
                                          BigInt.zero,
                                        );
                                        await context.push('/send');
                                      }
                                    : null,
                                trailing: PopupMenuButton<String>(
                                  enabled: enabled,
                                  tooltip: 'Contact actions',
                                  onSelected: (action) async {
                                    switch (action) {
                                      case 'details':
                                        await _showDetails(contact);
                                      case 'edit':
                                        await _edit(contact: contact);
                                      case 'copy':
                                        await Clipboard.setData(
                                          ClipboardData(text: contact.address),
                                        );
                                        _message('Address copied');
                                      case 'link':
                                        await _pick(contact: contact);
                                      case 'delete':
                                        await _delete(contact);
                                    }
                                  },
                                  itemBuilder: (_) => [
                                    const PopupMenuItem(
                                      value: 'details',
                                      child: Text('Details'),
                                    ),
                                    const PopupMenuItem(
                                      value: 'edit',
                                      child: Text('Edit'),
                                    ),
                                    const PopupMenuItem(
                                      value: 'copy',
                                      child: Text('Copy address'),
                                    ),
                                    if (widget.deviceContacts.supported)
                                      const PopupMenuItem(
                                        value: 'link',
                                        child: Text('Link phone contact'),
                                      ),
                                    const PopupMenuItem(
                                      value: 'delete',
                                      child: Text('Remove'),
                                    ),
                                  ],
                                ),
                              );
                            },
                          ),
                  ),
                ],
              ),
      );
    },
  );
}

enum _DestinationKind { paymentCode, address }

String _contactInitials(String name) {
  final parts = name
      .trim()
      .split(RegExp(r'\s+'))
      .where((p) => p.isNotEmpty)
      .toList();
  if (parts.isEmpty) return '';
  final first = String.fromCharCode(parts.first.runes.first).toUpperCase();
  if (parts.length == 1) return first;
  final last = String.fromCharCode(parts.last.runes.first).toUpperCase();
  return '$first$last';
}

class _ContactEditorSheet extends StatefulWidget {
  const _ContactEditorSheet({
    required this.model,
    required this.deviceContacts,
    this.contact,
    this.link,
  });
  final ContactsModel model;
  final DeviceContacts deviceContacts;
  final WalletContact? contact;
  final DeviceContactLink? link;
  @override
  State<_ContactEditorSheet> createState() => _ContactEditorSheetState();
}

class _ContactEditorSheetState extends State<_ContactEditorSheet> {
  late final _name = TextEditingController(
    text: widget.contact?.name ?? widget.link?.name,
  );
  late final _address = TextEditingController(
    text: widget.contact?.address ?? widget.link?.address,
  );
  late final _note = TextEditingController(
    text: widget.contact?.note ?? widget.link?.note,
  );
  final _nameFocus = FocusNode();
  final _addressFocus = FocusNode();
  final _noteFocus = FocusNode();
  bool _saving = false;
  String? _error;

  bool get _isLinkedPhoneContact =>
      widget.link != null || widget.contact?.deviceContactId != null;

  _DestinationKind? _destinationKindFor(String text) {
    final raw = text.trim();
    if (raw.isEmpty) return null;
    try {
      final normalized = contactAddress(raw, network: widget.model.network);
      return isPaymentCodeContact(normalized, network: widget.model.network)
          ? _DestinationKind.paymentCode
          : _DestinationKind.address;
    } catch (_) {
      return null;
    }
  }

  void _clearErrorIfNeeded() {
    if (_error != null && mounted) {
      setState(() => _error = null);
    }
  }

  @override
  void dispose() {
    _name.dispose();
    _address.dispose();
    _note.dispose();
    _nameFocus.dispose();
    _addressFocus.dispose();
    _noteFocus.dispose();
    super.dispose();
  }

  Future<void> _pasteAddress() async {
    if (_saving) return;
    HapticFeedback.selectionClick();
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    final pasted = data?.text?.trim();
    if (pasted == null || pasted.isEmpty || !mounted) return;
    _clearErrorIfNeeded();
    _address.value = TextEditingValue(
      text: pasted,
      selection: TextSelection.collapsed(offset: pasted.length),
    );
  }

  Future<void> _save({bool payAfter = false}) async {
    if (_saving) return;
    HapticFeedback.lightImpact();
    final String normalizedAddress;
    try {
      if (_name.text.trim().isEmpty) throw const FormatException();
      normalizedAddress = contactAddress(
        _address.text,
        network: widget.model.network,
      );
    } catch (_) {
      setState(
        () => _error = 'Enter a name and valid payment code or Lotus address',
      );
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final linkedId = widget.link?.id ?? widget.contact?.deviceContactId;
      await widget.model.save(
        id: widget.contact?.id,
        name: _name.text,
        address: normalizedAddress,
        deviceContactId: linkedId,
        note: _note.text,
      );
      if (linkedId != null && widget.deviceContacts.supported) {
        try {
          await widget.deviceContacts.writeLotusContact(
            linkedId,
            normalizedAddress,
            note: _note.text,
          );
        } catch (_) {
          // Graceful fallback to local-only when OS write permission is denied.
        }
      }
      if (mounted) Navigator.pop(context, payAfter ? normalizedAddress : null);
    } catch (_) {
      if (mounted) {
        setState(
          () =>
              _error = 'Unable to save. Your existing contacts have been kept.',
        );
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  InputDecoration _inputDecoration({
    required String labelText,
    String? hintText,
    Widget? suffixIcon,
  }) => InputDecoration(
    labelText: labelText,
    hintText: hintText,
    labelStyle: const TextStyle(color: LotusTokens.darkInkSecondary),
    floatingLabelStyle: const TextStyle(
      color: LotusTokens.darkAccentText,
      fontWeight: FontWeight.w600,
    ),
    hintStyle: const TextStyle(color: LotusTokens.darkInkMuted),
    filled: true,
    fillColor: LotusTokens.darkSurfacePaper,
    counterText: '',
    isDense: true,
    contentPadding: const EdgeInsets.symmetric(
      horizontal: LotusTokens.space4,
      vertical: LotusTokens.space3,
    ),
    enabledBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
      borderSide: const BorderSide(color: LotusTokens.darkBorderDefault),
    ),
    focusedBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
      borderSide: const BorderSide(
        color: LotusTokens.darkAccentPrimary,
        width: 1.5,
      ),
    ),
    errorBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
      borderSide: const BorderSide(color: LotusTokens.darkSemanticDanger),
    ),
    focusedErrorBorder: OutlineInputBorder(
      borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
      borderSide: const BorderSide(
        color: LotusTokens.darkSemanticDanger,
        width: 1.5,
      ),
    ),
    suffixIcon: suffixIcon,
  );

  @override
  Widget build(BuildContext context) {
    final sheetTitle = widget.contact != null
        ? 'Edit contact'
        : widget.link != null
        ? 'Add Lotus address'
        : 'Add contact';

    return Padding(
      padding: EdgeInsets.only(
        bottom: MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: Container(
        decoration: const BoxDecoration(
          color: LotusTokens.darkSurfaceElevated,
          borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
          border: Border(
            top: BorderSide(color: LotusTokens.darkBorderDefault),
            left: BorderSide(color: LotusTokens.darkBorderDefault),
            right: BorderSide(color: LotusTokens.darkBorderDefault),
          ),
        ),
        child: SafeArea(
          top: false,
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(
              LotusTokens.space5,
              LotusTokens.space3,
              LotusTokens.space5,
              LotusTokens.space5,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Center(
                  child: Container(
                    width: 40,
                    height: 4,
                    decoration: BoxDecoration(
                      color: LotusTokens.darkBorderStrong,
                      borderRadius: BorderRadius.circular(
                        LotusTokens.radiusPill,
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: LotusTokens.space4),
                Row(
                  children: [
                    ValueListenableBuilder<TextEditingValue>(
                      valueListenable: _name,
                      builder: (context, value, _) {
                        final initials = _contactInitials(value.text);
                        return Container(
                          width: 42,
                          height: 42,
                          decoration: BoxDecoration(
                            color: LotusTokens.darkAccentBg,
                            shape: BoxShape.circle,
                            border: Border.all(
                              color: LotusTokens.darkAccentBorder,
                            ),
                          ),
                          alignment: Alignment.center,
                          child: initials.isNotEmpty
                              ? Text(
                                  initials,
                                  style: const TextStyle(
                                    color: LotusTokens.darkAccentText,
                                    fontSize: LotusTokens.fontSizeSm,
                                    fontWeight: FontWeight.w700,
                                  ),
                                )
                              : Icon(
                                  widget.contact == null
                                      ? Icons.person_add_outlined
                                      : Icons.person_outline,
                                  color: LotusTokens.darkAccentPrimary,
                                  size: 20,
                                ),
                        );
                      },
                    ),
                    const SizedBox(width: LotusTokens.space3),
                    Expanded(
                      child: Text(
                        sheetTitle,
                        style: const TextStyle(
                          color: LotusTokens.darkInkPrimary,
                          fontSize: LotusTokens.fontSizeLg,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    ValueListenableBuilder<TextEditingValue>(
                      valueListenable: _address,
                      builder: (context, value, _) {
                        final destinationKind = _destinationKindFor(value.text);
                        if (destinationKind == null) {
                          return const SizedBox.shrink();
                        }
                        final isPayCode =
                            destinationKind == _DestinationKind.paymentCode;
                        return Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: LotusTokens.space2,
                            vertical: 4,
                          ),
                          decoration: BoxDecoration(
                            color: isPayCode
                                ? LotusTokens.darkAccentBg
                                : LotusTokens.darkSemanticSuccessBg,
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                            border: Border.all(
                              color: isPayCode
                                  ? LotusTokens.darkAccentBorder
                                  : LotusTokens.darkSemanticSuccessBorder,
                            ),
                          ),
                          child: Text(
                            isPayCode ? 'Payment code' : 'Lotus address',
                            style: TextStyle(
                              color: isPayCode
                                  ? LotusTokens.darkAccentText
                                  : LotusTokens.darkSemanticSuccessText,
                              fontSize: LotusTokens.fontSizeXs,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        );
                      },
                    ),
                  ],
                ),
                const SizedBox(height: LotusTokens.space4),
                TextField(
                  controller: _address,
                  focusNode: _addressFocus,
                  enabled: !_saving,
                  autofocus: widget.link != null,
                  maxLines: 1,
                  keyboardType: TextInputType.text,
                  textInputAction: TextInputAction.next,
                  onChanged: (_) => _clearErrorIfNeeded(),
                  onSubmitted: (_) => _nameFocus.requestFocus(),
                  autocorrect: false,
                  enableSuggestions: false,
                  style: const TextStyle(
                    color: LotusTokens.darkInkPrimary,
                    fontFamily: 'monospace',
                    fontSize: LotusTokens.fontSizeSm,
                  ),
                  decoration: _inputDecoration(
                    labelText: 'Payment code or address',
                    hintText: 'xpi1… or payment code',
                    suffixIcon: Padding(
                      padding: const EdgeInsets.only(right: LotusTokens.space1),
                      child: TextButton(
                        onPressed: _saving ? null : _pasteAddress,
                        style: TextButton.styleFrom(
                          foregroundColor: LotusTokens.darkAccentText,
                          padding: const EdgeInsets.symmetric(
                            horizontal: LotusTokens.space3,
                            vertical: LotusTokens.space1,
                          ),
                          minimumSize: const Size(0, 32),
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                          ),
                        ),
                        child: const Text(
                          'Paste',
                          style: TextStyle(
                            fontSize: LotusTokens.fontSizeXs,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: LotusTokens.space3),
                TextField(
                  controller: _name,
                  focusNode: _nameFocus,
                  enabled: !_saving,
                  autofocus: widget.contact == null && widget.link == null,
                  maxLength: 120,
                  textInputAction: TextInputAction.next,
                  onChanged: (_) => _clearErrorIfNeeded(),
                  onSubmitted: (_) => _noteFocus.requestFocus(),
                  textCapitalization: TextCapitalization.words,
                  style: const TextStyle(color: LotusTokens.darkInkPrimary),
                  decoration: _inputDecoration(
                    labelText: 'Name',
                    hintText: 'Alice',
                  ),
                ),
                const SizedBox(height: LotusTokens.space3),
                TextField(
                  controller: _note,
                  focusNode: _noteFocus,
                  enabled: !_saving,
                  minLines: 2,
                  maxLines: 4,
                  maxLength: 1000,
                  textInputAction: TextInputAction.newline,
                  textCapitalization: TextCapitalization.sentences,
                  onChanged: (_) => _clearErrorIfNeeded(),
                  style: const TextStyle(
                    color: LotusTokens.darkInkPrimary,
                    fontSize: LotusTokens.fontSizeSm,
                  ),
                  decoration: _inputDecoration(
                    labelText: 'Notes',
                    hintText: 'Met at Lotus meetup, favorite coffee, etc.',
                  ),
                ),
                if (_isLinkedPhoneContact) ...[
                  const SizedBox(height: LotusTokens.space2),
                  const Row(
                    children: [
                      Icon(
                        Icons.sync_rounded,
                        size: 14,
                        color: LotusTokens.darkInkMuted,
                      ),
                      SizedBox(width: LotusTokens.space2),
                      Expanded(
                        child: Text(
                          'Saves to Vase and updates this phone contact.',
                          style: TextStyle(
                            color: LotusTokens.darkInkMuted,
                            fontSize: LotusTokens.fontSizeXs,
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
                if (_error != null) ...[
                  const SizedBox(height: LotusTokens.space3),
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: LotusTokens.space3,
                      vertical: LotusTokens.space2,
                    ),
                    decoration: BoxDecoration(
                      color: LotusTokens.darkSemanticDangerBg,
                      borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                      border: Border.all(
                        color: LotusTokens.darkSemanticDangerBorder,
                      ),
                    ),
                    child: Text(
                      _error!,
                      style: const TextStyle(
                        color: LotusTokens.darkSemanticDangerText,
                        fontSize: LotusTokens.fontSizeXs,
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: LotusTokens.space5),
                Row(
                  children: [
                    TextButton(
                      onPressed: _saving
                          ? null
                          : () {
                              HapticFeedback.selectionClick();
                              Navigator.pop(context);
                            },
                      style: TextButton.styleFrom(
                        foregroundColor: LotusTokens.darkInkSecondary,
                        padding: const EdgeInsets.symmetric(
                          horizontal: LotusTokens.space3,
                          vertical: LotusTokens.space3,
                        ),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(
                            LotusTokens.radiusPill,
                          ),
                        ),
                      ),
                      child: const Text('Cancel'),
                    ),
                    const SizedBox(width: LotusTokens.space2),
                    Expanded(
                      child: OutlinedButton(
                        onPressed: _saving ? null : () => _save(),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: LotusTokens.darkInkPrimary,
                          side: const BorderSide(
                            color: LotusTokens.darkBorderStrong,
                          ),
                          padding: const EdgeInsets.symmetric(
                            horizontal: LotusTokens.space3,
                            vertical: LotusTokens.space3,
                          ),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                          ),
                        ),
                        child: Text(
                          _saving ? 'Saving…' : 'Save',
                          maxLines: 1,
                          softWrap: false,
                        ),
                      ),
                    ),
                    const SizedBox(width: LotusTokens.space2),
                    Expanded(
                      flex: 2,
                      child: ValueListenableBuilder<TextEditingValue>(
                        valueListenable: _address,
                        builder: (context, value, _) {
                          final canSaveAndPay =
                              !_saving &&
                              _destinationKindFor(value.text) != null;
                          return ElevatedButton.icon(
                            onPressed: canSaveAndPay
                                ? () => _save(payAfter: true)
                                : null,
                            style: ElevatedButton.styleFrom(
                              backgroundColor: LotusTokens.darkAccentPrimary,
                              foregroundColor: LotusTokens.darkInkOnAccent,
                              disabledBackgroundColor:
                                  LotusTokens.darkSurfaceMuted,
                              disabledForegroundColor: LotusTokens.darkInkMuted,
                              padding: const EdgeInsets.symmetric(
                                horizontal: LotusTokens.space4,
                                vertical: LotusTokens.space3,
                              ),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(
                                  LotusTokens.radiusPill,
                                ),
                              ),
                            ),
                            icon: const Icon(Icons.send_rounded, size: 16),
                            label: const Text(
                              'Save & Pay',
                              maxLines: 1,
                              softWrap: false,
                              style: TextStyle(fontWeight: FontWeight.w700),
                            ),
                          );
                        },
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
