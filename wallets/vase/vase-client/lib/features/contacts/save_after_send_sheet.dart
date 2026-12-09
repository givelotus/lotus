import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/device_contacts.dart';

/// Outcome of the post-send "Save to Contacts?" bottom sheet.
enum SaveAfterSendOutcome {
  savedNew,
  attachedExisting,
  dismissed,
}

/// Returns `true` when [destination] is already saved in [contactsModel].
bool isDestinationSavedInContacts(
  ContactsModel contactsModel,
  String destination, {
  V2Network? network,
}) {
  final effectiveNetwork = network ?? contactsModel.network;
  final String normalized;
  try {
    normalized = contactAddress(destination, network: effectiveNetwork);
  } on FormatException {
    return false;
  }
  return contactsModel.contacts.any((c) => c.address.trim() == normalized);
}

/// Shortens a Lotus address or reusable Payment Code for compact chip display.
String shortenLotusDestination(String value, {int head = 12, int tail = 8}) {
  final trimmed = value.trim();
  if (trimmed.length <= head + tail + 3) return trimmed;
  return '${trimmed.substring(0, head)}…${trimmed.substring(trimmed.length - tail)}';
}

/// Shows the non-intrusive "Save to Contacts?" bottom sheet after a successful
/// send if [destination] is not yet in [contactsModel].
///
/// Returns `null` without showing any UI if [destination] is already saved,
/// invalid, or [contactsModel] is unavailable.
Future<SaveAfterSendOutcome?> showSaveAfterSendSheet(
  BuildContext context, {
  required String destination,
  required ContactsModel contactsModel,
  DeviceContacts deviceContacts = const DeviceContacts(),
  List<DeviceContactLink>? preloadedDeviceContacts,
  String? suggestedName,
}) async {
  if (!contactsModel.loaded && !contactsModel.unavailable) {
    await contactsModel.load();
  }
  if (!context.mounted || contactsModel.unavailable) return null;

  final String normalized;
  try {
    normalized = contactAddress(destination, network: contactsModel.network);
  } on FormatException {
    return null;
  }

  if (isDestinationSavedInContacts(contactsModel, normalized)) {
    return null;
  }

  return showModalBottomSheet<SaveAfterSendOutcome>(
    context: context,
    isScrollControlled: true,
    backgroundColor: LotusTokens.darkSurfaceElevated,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(
        top: Radius.circular(LotusTokens.radiusXl),
      ),
    ),
    builder: (sheetContext) => SaveAfterSendSheet(
      destination: normalized,
      contactsModel: contactsModel,
      deviceContacts: deviceContacts,
      preloadedDeviceContacts: preloadedDeviceContacts,
      suggestedName: suggestedName,
    ),
  );
}

class _AttachCandidate {
  const _AttachCandidate({
    required this.displayName,
    required this.isPhoneContact,
    this.walletContact,
    this.deviceContact,
  });

  final String displayName;
  final bool isPhoneContact;
  final WalletContact? walletContact;
  final DeviceContactLink? deviceContact;
}

/// Clean `LotusTokens` bottom sheet offering to save an unknown post-send
/// destination as a new contact or attach it to an existing Vase / phone contact.
class SaveAfterSendSheet extends StatefulWidget {
  const SaveAfterSendSheet({
    super.key,
    required this.destination,
    required this.contactsModel,
    this.deviceContacts = const DeviceContacts(),
    this.preloadedDeviceContacts,
    this.suggestedName,
  });

  final String destination;
  final ContactsModel contactsModel;
  final DeviceContacts deviceContacts;
  final List<DeviceContactLink>? preloadedDeviceContacts;
  final String? suggestedName;

  @override
  State<SaveAfterSendSheet> createState() => _SaveAfterSendSheetState();
}

class _SaveAfterSendSheetState extends State<SaveAfterSendSheet> {
  late final TextEditingController _nameCtrl;
  final TextEditingController _searchCtrl = TextEditingController();
  bool _attachMode = false;
  bool _saving = false;
  String? _error;
  List<DeviceContactLink> _phoneContacts = const [];

  bool get _isPaymentCode => isPaymentCodeContact(
    widget.destination,
    network: widget.contactsModel.network,
  );

  @override
  void initState() {
    super.initState();
    _nameCtrl = TextEditingController(text: widget.suggestedName?.trim() ?? '');
    if (widget.preloadedDeviceContacts != null) {
      _phoneContacts = widget.preloadedDeviceContacts!;
    } else if (widget.deviceContacts.supported) {
      unawaited(_loadPhoneContacts());
    }
  }

  Future<void> _loadPhoneContacts() async {
    try {
      final snapshot = await widget.deviceContacts.read(
        requestPermission: false,
      );
      if (!mounted) return;
      setState(() {
        _phoneContacts = snapshot.contacts;
      });
    } catch (_) {
      // Phone contacts are strictly optional; local contacts always remain usable.
    }
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _searchCtrl.dispose();
    super.dispose();
  }

  List<_AttachCandidate> _buildCandidates() {
    final query = _searchCtrl.text.trim().toLowerCase();
    final linkedPhoneIds = widget.contactsModel.contacts
        .map((c) => c.deviceContactId)
        .whereType<String>()
        .toSet();

    final list = <_AttachCandidate>[
      for (final c in widget.contactsModel.contacts)
        _AttachCandidate(
          displayName: c.name,
          isPhoneContact: c.deviceContactId != null,
          walletContact: c,
        ),
      for (final phone in _phoneContacts)
        if (phone.name.trim().isNotEmpty &&
            (phone.address == null || phone.address!.isEmpty) &&
            !linkedPhoneIds.contains(phone.id))
          _AttachCandidate(
            displayName: phone.name.trim(),
            isPhoneContact: true,
            deviceContact: phone,
          ),
    ];

    list.sort(
      (a, b) =>
          a.displayName.toLowerCase().compareTo(b.displayName.toLowerCase()),
    );

    if (query.isEmpty) return list;
    return list
        .where((item) => item.displayName.toLowerCase().contains(query))
        .toList(growable: false);
  }

  Future<void> _saveNew() async {
    final name = _nameCtrl.text.trim();
    if (name.isEmpty) {
      setState(() => _error = 'Enter a contact name.');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await widget.contactsModel.save(
        name: name,
        address: widget.destination,
      );
      HapticFeedback.lightImpact();
      if (mounted) {
        Navigator.of(context).pop(SaveAfterSendOutcome.savedNew);
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = e is FormatException
              ? e.message
              : 'Could not save contact.';
        });
      }
    }
  }

  Future<void> _attachCandidate(_AttachCandidate candidate) async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      String? phoneIdToWrite;
      if (candidate.walletContact != null) {
        final existing = candidate.walletContact!;
        await widget.contactsModel.save(
          id: existing.id,
          name: existing.name,
          address: widget.destination,
          deviceContactId: existing.deviceContactId,
        );
        phoneIdToWrite = existing.deviceContactId;
      } else if (candidate.deviceContact != null) {
        final phone = candidate.deviceContact!;
        await widget.contactsModel.save(
          name: phone.name.trim(),
          address: widget.destination,
          deviceContactId: phone.id,
        );
        phoneIdToWrite = phone.id;
      }

      if (phoneIdToWrite != null) {
        try {
          await widget.deviceContacts.writeLotusWebsite(
            phoneIdToWrite,
            widget.destination,
          );
        } catch (_) {
          // Local contact is already saved; OS write-back is best-effort.
        }
      }

      HapticFeedback.lightImpact();
      if (mounted) {
        Navigator.of(context).pop(SaveAfterSendOutcome.attachedExisting);
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = 'Could not attach to contact.';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;
    final candidates = _attachMode ? _buildCandidates() : const <_AttachCandidate>[];

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(
          LotusTokens.space5,
          LotusTokens.space3,
          LotusTokens.space5,
          LotusTokens.space5 + bottomInset,
        ),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 40,
                  height: 4,
                  margin: const EdgeInsets.only(bottom: LotusTokens.space4),
                  decoration: BoxDecoration(
                    color: LotusTokens.darkBorderStrong,
                    borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                  ),
                ),
              ),
              Row(
                children: [
                  Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: LotusTokens.darkAccentBg,
                      borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                      border: Border.all(color: LotusTokens.darkAccentBorder),
                    ),
                    child: const Icon(
                      Icons.person_add_alt_1_outlined,
                      color: LotusTokens.darkAccentPrimary,
                      size: 22,
                    ),
                  ),
                  const SizedBox(width: LotusTokens.space3),
                  const Expanded(
                    child: Text(
                      'Save to Contacts?',
                      style: TextStyle(
                        color: LotusTokens.darkInkPrimary,
                        fontSize: LotusTokens.fontSizeLg,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: LotusTokens.space3),
              Container(
                key: const ValueKey('save-after-send-destination-chip'),
                padding: const EdgeInsets.symmetric(
                  horizontal: LotusTokens.space3,
                  vertical: LotusTokens.space2,
                ),
                decoration: BoxDecoration(
                  color: LotusTokens.darkSurfacePaper,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                  border: Border.all(color: LotusTokens.darkBorderDefault),
                ),
                child: Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 2,
                      ),
                      decoration: BoxDecoration(
                        color: LotusTokens.darkAccentBg,
                        borderRadius: BorderRadius.circular(
                          LotusTokens.radiusPill,
                        ),
                        border: Border.all(color: LotusTokens.darkAccentBorder),
                      ),
                      child: Text(
                        _isPaymentCode ? 'Payment code' : 'Address',
                        style: const TextStyle(
                          color: LotusTokens.darkAccentText,
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    const SizedBox(width: LotusTokens.space2),
                    Expanded(
                      child: Text(
                        shortenLotusDestination(widget.destination),
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          color: LotusTokens.darkInkSecondary,
                          fontSize: LotusTokens.fontSizeXs,
                          fontFamily: 'monospace',
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: LotusTokens.space4),
              Container(
                padding: const EdgeInsets.all(3),
                decoration: BoxDecoration(
                  color: LotusTokens.darkSurfacePaper,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                  border: Border.all(color: LotusTokens.darkBorderDefault),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: GestureDetector(
                        key: const ValueKey('save-after-send-tab-new'),
                        onTap: () {
                          HapticFeedback.selectionClick();
                          setState(() {
                            _attachMode = false;
                            _error = null;
                          });
                        },
                        child: AnimatedContainer(
                          duration: const Duration(milliseconds: 160),
                          padding: const EdgeInsets.symmetric(vertical: 10),
                          decoration: BoxDecoration(
                            color: !_attachMode
                                ? LotusTokens.darkAccentBg
                                : Colors.transparent,
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                            border: !_attachMode
                                ? Border.all(
                                    color: LotusTokens.darkAccentBorder,
                                  )
                                : null,
                          ),
                          alignment: Alignment.center,
                          child: Text(
                            'Create new contact',
                            style: TextStyle(
                              color: !_attachMode
                                  ? LotusTokens.darkAccentText
                                  : LotusTokens.darkInkMuted,
                              fontSize: LotusTokens.fontSizeSm,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ),
                    ),
                    Expanded(
                      child: GestureDetector(
                        key: const ValueKey('save-after-send-tab-attach'),
                        onTap: () {
                          HapticFeedback.selectionClick();
                          setState(() {
                            _attachMode = true;
                            _error = null;
                          });
                        },
                        child: AnimatedContainer(
                          duration: const Duration(milliseconds: 160),
                          padding: const EdgeInsets.symmetric(vertical: 10),
                          decoration: BoxDecoration(
                            color: _attachMode
                                ? LotusTokens.darkAccentBg
                                : Colors.transparent,
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusPill,
                            ),
                            border: _attachMode
                                ? Border.all(
                                    color: LotusTokens.darkAccentBorder,
                                  )
                                : null,
                          ),
                          alignment: Alignment.center,
                          child: Text(
                            'Attach to existing',
                            style: TextStyle(
                              color: _attachMode
                                  ? LotusTokens.darkAccentText
                                  : LotusTokens.darkInkMuted,
                              fontSize: LotusTokens.fontSizeSm,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: LotusTokens.space4),
              if (!_attachMode) ...[
                TextField(
                  key: const ValueKey('save-after-send-name'),
                  controller: _nameCtrl,
                  enabled: !_saving,
                  textInputAction: TextInputAction.done,
                  onSubmitted: (_) => _saveNew(),
                  style: const TextStyle(color: LotusTokens.darkInkPrimary),
                  decoration: InputDecoration(
                    labelText: 'Contact name',
                    hintText: 'e.g. Alice',
                    labelStyle: const TextStyle(
                      color: LotusTokens.darkAccentText,
                    ),
                    hintStyle: const TextStyle(color: LotusTokens.darkInkMuted),
                    filled: true,
                    fillColor: LotusTokens.darkSurfacePaper,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                      borderSide: const BorderSide(
                        color: LotusTokens.darkBorderDefault,
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: LotusTokens.space4),
                ElevatedButton(
                  key: const ValueKey('save-after-send-create-btn'),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: LotusTokens.darkAccentPrimary,
                    foregroundColor: LotusTokens.darkInkOnAccent,
                    shape: const StadiumBorder(),
                    padding: const EdgeInsets.symmetric(vertical: 14),
                  ),
                  onPressed: _saving ? null : _saveNew,
                  child: Text(
                    _saving ? 'Saving…' : 'Save contact',
                    style: const TextStyle(fontWeight: FontWeight.w700),
                  ),
                ),
              ] else ...[
                TextField(
                  key: const ValueKey('save-after-send-search'),
                  controller: _searchCtrl,
                  onChanged: (_) => setState(() {}),
                  style: const TextStyle(color: LotusTokens.darkInkPrimary),
                  decoration: InputDecoration(
                    prefixIcon: const Icon(
                      Icons.search,
                      color: LotusTokens.darkInkMuted,
                      size: 20,
                    ),
                    hintText: 'Search contacts…',
                    hintStyle: const TextStyle(color: LotusTokens.darkInkMuted),
                    isDense: true,
                    filled: true,
                    fillColor: LotusTokens.darkSurfacePaper,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(
                        LotusTokens.radiusPill,
                      ),
                      borderSide: const BorderSide(
                        color: LotusTokens.darkBorderDefault,
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: LotusTokens.space3),
                if (candidates.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: LotusTokens.space4),
                    child: Text(
                      'No matching contacts found.',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: LotusTokens.darkInkMuted,
                        fontSize: LotusTokens.fontSizeSm,
                      ),
                    ),
                  )
                else
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxHeight: 220),
                    child: ListView.separated(
                      shrinkWrap: true,
                      itemCount: candidates.length,
                      separatorBuilder: (_, __) => const Divider(
                        height: 1,
                        color: LotusTokens.darkBorderSubtle,
                      ),
                      itemBuilder: (_, index) {
                        final item = candidates[index];
                        return ListTile(
                          dense: true,
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: LotusTokens.space2,
                          ),
                          leading: CircleAvatar(
                            radius: 16,
                            backgroundColor: LotusTokens.darkAccentBg,
                            child: Text(
                              item.displayName.isNotEmpty
                                  ? item.displayName[0].toUpperCase()
                                  : '?',
                              style: const TextStyle(
                                color: LotusTokens.darkAccentText,
                                fontWeight: FontWeight.w700,
                                fontSize: 13,
                              ),
                            ),
                          ),
                          title: Text(
                            item.displayName,
                            style: const TextStyle(
                              color: LotusTokens.darkInkPrimary,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          subtitle: Text(
                            item.deviceContact != null
                                ? 'Phone contact · adds Lotus address'
                                : 'Vase contact · updates address',
                            style: const TextStyle(
                              color: LotusTokens.darkInkMuted,
                              fontSize: LotusTokens.fontSizeXs,
                            ),
                          ),
                          trailing: const Icon(
                            Icons.add_circle_outline,
                            color: LotusTokens.darkAccentPrimary,
                            size: 20,
                          ),
                          onTap: _saving ? null : () => _attachCandidate(item),
                        );
                      },
                    ),
                  ),
              ],
              if (_error != null) ...[
                const SizedBox(height: LotusTokens.space2),
                Text(
                  _error!,
                  style: const TextStyle(
                    color: LotusTokens.darkSemanticDangerText,
                    fontSize: LotusTokens.fontSizeXs,
                  ),
                ),
              ],
              const SizedBox(height: LotusTokens.space3),
              OutlinedButton(
                key: const ValueKey('save-after-send-dismiss'),
                style: OutlinedButton.styleFrom(
                  foregroundColor: LotusTokens.darkInkSecondary,
                  side: const BorderSide(color: LotusTokens.darkBorderStrong),
                  shape: const StadiumBorder(),
                  padding: const EdgeInsets.symmetric(vertical: 12),
                ),
                onPressed: _saving
                    ? null
                    : () {
                        HapticFeedback.lightImpact();
                        Navigator.of(context).pop(
                          SaveAfterSendOutcome.dismissed,
                        );
                      },
                child: const Text('Not now'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
