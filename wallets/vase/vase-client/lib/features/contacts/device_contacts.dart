import 'package:flutter/foundation.dart';
import 'package:flutter_contacts/flutter_contacts.dart';
import 'contacts_model.dart';

class DeviceContactLink {
  const DeviceContactLink(this.id, this.name, this.address, {this.note});
  final String id, name;
  final String? address;
  final String? note;
}

class DeviceContactsSnapshot {
  const DeviceContactsSnapshot(
    this.status,
    this.contacts, {
    this.canWrite = false,
  });
  final PermissionStatus status;
  final List<DeviceContactLink> contacts;
  final bool canWrite;
}

const _lotusWebsiteLabel = Label(WebsiteLabel.custom, 'Lotus');

bool _isLotusWebsite(Website website) {
  final trimmed = website.url.trim();
  if (trimmed.toLowerCase().startsWith('lotus:')) return true;
  if (website.label.label == WebsiteLabel.custom &&
      website.label.customLabel?.trim().toLowerCase() == 'lotus') {
    return true;
  }
  try {
    contactAddress(trimmed);
    return true;
  } catch (_) {
    return false;
  }
}

/// Returns a new websites list preserving all non-Lotus entries in order and
/// updating any existing Lotus entry in place (eliminating duplicates) or
/// appending `lotus:<addressOrPaymentCode>` labeled `Lotus`.
List<Website> mergeLotusWebsite(
  List<Website> existing,
  String addressOrPaymentCode,
) {
  final trimmed = addressOrPaymentCode.trim();
  final clean = trimmed.toLowerCase().startsWith('lotus:')
      ? trimmed.substring(6).trim()
      : trimmed;
  final lotusUrl = 'lotus:$clean';

  final merged = <Website>[];
  var replaced = false;
  for (final site in existing) {
    if (_isLotusWebsite(site)) {
      if (!replaced) {
        merged.add(site.copyWith(url: lotusUrl, label: _lotusWebsiteLabel));
        replaced = true;
      }
      // Drop any duplicate Lotus website entries.
      continue;
    }
    merged.add(site);
  }
  if (!replaced) {
    merged.add(Website(url: lotusUrl, label: _lotusWebsiteLabel));
  }
  return merged;
}

/// Merges an updated [note] into an OS Contact's [existing] notes list.
///
/// - When [note] is `null`, returns [existing] unchanged.
/// - When [note] is blank/empty, clears notes.
/// - Otherwise updates the primary note in place (preserving metadata) or
///   creates a new [Note] entry.
List<Note> mergeContactNotes(List<Note> existing, String? note) {
  if (note == null) return existing;
  final trimmed = note.trim();
  if (trimmed.isEmpty) return const <Note>[];
  if (existing.isEmpty) return <Note>[Note(note: trimmed)];
  return <Note>[
    existing.first.copyWith(note: trimmed),
    ...existing.skip(1),
  ];
}

String? _firstNote(List<Note> notes) {
  for (final entry in notes) {
    final trimmed = entry.note.trim();
    if (trimmed.isNotEmpty) return trimmed;
  }
  return null;
}

/// Opt-in bridge to native OS Contacts supporting read sync and bi-directional
/// write-back of `lotus:<address-or-payment-code>` Website entries and notes so
/// contacts sync via iCloud / Android Contacts and export cleanly in `.vcf` vCards.
class DeviceContacts {
  const DeviceContacts();
  bool get supported =>
      !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.iOS ||
          defaultTargetPlatform == TargetPlatform.android);

  Stream<void> get changes => FlutterContacts.onDatabaseChange;
  Future<void> openSettings() => FlutterContacts.permissions.openSettings();

  Future<bool> hasWritePermission() async {
    try {
      final status = await FlutterContacts.permissions.check(
        PermissionType.readWrite,
      );
      return status == PermissionStatus.granted ||
          status == PermissionStatus.limited;
    } catch (_) {
      return false;
    }
  }

  Future<DeviceContactsSnapshot> read({bool requestPermission = false}) async {
    var status = await FlutterContacts.permissions.check(PermissionType.read);
    if (requestPermission && status == PermissionStatus.notDetermined) {
      status = await FlutterContacts.permissions.request(PermissionType.read);
    }
    if (status != PermissionStatus.granted &&
        status != PermissionStatus.limited) {
      return DeviceContactsSnapshot(status, const []);
    }
    List<Contact> contacts;
    try {
      contacts = await FlutterContacts.getAll(
        properties: {ContactProperty.website, ContactProperty.note},
      );
    } catch (_) {
      // Gracefully fall back to websites-only if iOS notes entitlement is restricted.
      contacts = await FlutterContacts.getAll(
        properties: {ContactProperty.website},
      );
    }
    final result = <DeviceContactLink>[];
    for (final contact in contacts) {
      if (contact.id == null) continue;
      String? address;
      for (final website in contact.websites) {
        try {
          address = contactAddress(website.url);
          break;
        } catch (_) {
          /* Other websites are not payment destinations. */
        }
      }
      result.add(
        DeviceContactLink(
          contact.id!,
          contact.displayName ?? '',
          address,
          note: _firstNote(contact.notes),
        ),
      );
    }
    final canWrite = await hasWritePermission();
    return DeviceContactsSnapshot(status, result, canWrite: canWrite);
  }

  /// Writes or updates a `lotus:<address-or-payment-code>` Website entry (and
  /// optional [note]) on the native OS Contact in one update call, preserving
  /// all existing non-Lotus websites. Requests `PermissionType.readWrite` if
  /// not yet determined, returning `false` on denial.
  Future<bool> writeLotusContact(
    String contactId,
    String addressOrPaymentCode, {
    String? note,
  }) async {
    var status = await FlutterContacts.permissions.check(
      PermissionType.readWrite,
    );
    if (status == PermissionStatus.notDetermined) {
      status = await FlutterContacts.permissions.request(
        PermissionType.readWrite,
      );
    }
    if (status != PermissionStatus.granted &&
        status != PermissionStatus.limited) {
      return false;
    }
    Contact? full;
    var notesReadable = true;
    try {
      full = await FlutterContacts.get(
        contactId,
        properties: {ContactProperty.website, ContactProperty.note},
      );
    } catch (_) {
      notesReadable = false;
      full = await FlutterContacts.get(
        contactId,
        properties: {ContactProperty.website},
      );
    }
    if (full == null) return false;
    final updatedWebsites = mergeLotusWebsite(
      full.websites,
      addressOrPaymentCode,
    );
    final updatedNotes = (note != null && notesReadable)
        ? mergeContactNotes(full.notes, note)
        : full.notes;
    try {
      await FlutterContacts.update(
        full.copyWith(websites: updatedWebsites, notes: updatedNotes),
      );
    } catch (_) {
      if (note != null && notesReadable) {
        // Fallback if OS rejects note update due to restricted entitlement.
        await FlutterContacts.update(full.copyWith(websites: updatedWebsites));
      } else {
        rethrow;
      }
    }
    return true;
  }

  /// Backwards-compatible alias for [writeLotusContact] without note updates.
  Future<bool> writeLotusWebsite(
    String contactId,
    String addressOrPaymentCode,
  ) => writeLotusContact(contactId, addressOrPaymentCode);

  Future<DeviceContactLink?> pick() async {
    final chosen = await FlutterContacts.native.showPicker();
    if (chosen?.id == null) return null;
    String? address;
    String? note;
    if (await FlutterContacts.permissions.has(PermissionType.read)) {
      Contact? full;
      try {
        full = await FlutterContacts.get(
          chosen!.id!,
          properties: {ContactProperty.website, ContactProperty.note},
        );
      } catch (_) {
        full = await FlutterContacts.get(
          chosen!.id!,
          properties: {ContactProperty.website},
        );
      }
      for (final website in full?.websites ?? <Website>[]) {
        try {
          address = contactAddress(website.url);
          break;
        } catch (_) {}
      }
      if (full != null) {
        note = _firstNote(full.notes);
      }
    }
    return DeviceContactLink(
      chosen!.id!,
      chosen.displayName ?? '',
      address,
      note: note,
    );
  }
}
