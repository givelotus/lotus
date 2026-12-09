import 'package:flutter/foundation.dart';
import 'package:flutter_contacts/flutter_contacts.dart';
import 'contacts_model.dart';

class DeviceContactLink {
  const DeviceContactLink(this.id, this.name, this.address);
  final String id, name;
  final String? address;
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

/// Opt-in bridge to native OS Contacts supporting read sync and write-back of
/// `lotus:<address-or-payment-code>` Website entries so contacts sync via
/// iCloud / Android Contacts and export cleanly in `.vcf` vCards.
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
    final contacts = await FlutterContacts.getAll(
      properties: {ContactProperty.website},
    );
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
        DeviceContactLink(contact.id!, contact.displayName ?? '', address),
      );
    }
    final canWrite = await hasWritePermission();
    return DeviceContactsSnapshot(status, result, canWrite: canWrite);
  }

  /// Writes or updates a `lotus:<address-or-payment-code>` Website entry on the
  /// native OS Contact, preserving all existing non-Lotus websites. Requests
  /// `PermissionType.readWrite` if not yet determined, returning `false` on
  /// denial so callers fall back cleanly to local-only storage.
  Future<bool> writeLotusWebsite(
    String contactId,
    String addressOrPaymentCode,
  ) async {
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
    final full = await FlutterContacts.get(
      contactId,
      properties: {ContactProperty.website},
    );
    if (full == null) return false;
    final updatedWebsites = mergeLotusWebsite(
      full.websites,
      addressOrPaymentCode,
    );
    await FlutterContacts.update(full.copyWith(websites: updatedWebsites));
    return true;
  }

  Future<DeviceContactLink?> pick() async {
    final chosen = await FlutterContacts.native.showPicker();
    if (chosen?.id == null) return null;
    String? address;
    if (await FlutterContacts.permissions.has(PermissionType.read)) {
      final full = await FlutterContacts.get(
        chosen!.id!,
        properties: {ContactProperty.website},
      );
      for (final website in full?.websites ?? <Website>[]) {
        try {
          address = contactAddress(website.url);
          break;
        } catch (_) {}
      }
    }
    return DeviceContactLink(chosen!.id!, chosen.displayName ?? '', address);
  }
}
