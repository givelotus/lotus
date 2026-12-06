import 'package:flutter/foundation.dart';
import 'package:flutter_contacts/flutter_contacts.dart';
import 'contacts_model.dart';

class DeviceContactLink {
  const DeviceContactLink(this.id, this.name, this.address);
  final String id, name;
  final String? address;
}

class DeviceContactsSnapshot {
  const DeviceContactsSnapshot(this.status, this.contacts);
  final PermissionStatus status;
  final List<DeviceContactLink> contacts;
}

/// Strictly opt-in, read-only bridge to native OS Contacts.
///
/// Vase never requests Contacts write permission and never writes addresses,
/// payment keys, or payment codes back into OS Contacts.
class DeviceContacts {
  const DeviceContacts();
  bool get supported =>
      !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.iOS ||
          defaultTargetPlatform == TargetPlatform.android);

  Stream<void> get changes => FlutterContacts.onDatabaseChange;
  Future<void> openSettings() => FlutterContacts.permissions.openSettings();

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
    return DeviceContactsSnapshot(status, result);
  }

  Future<DeviceContactLink?> pick() async {
    // Keep the picker for explicitly linking a saved Vase contact (read-only).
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
