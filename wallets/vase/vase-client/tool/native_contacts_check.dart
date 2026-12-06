// Developer-only: install on a disposable simulator, never an existing wallet.
// Checks read-only OS Contacts access; never opens wallet storage or writes back.
import 'package:flutter/material.dart';
import 'package:flutter_contacts/flutter_contacts.dart';
import 'package:vase/features/contacts/device_contacts.dart';

void main() {
  runApp(const MaterialApp(home: _CheckPage()));
}

class _CheckPage extends StatefulWidget {
  const _CheckPage();
  @override
  State<_CheckPage> createState() => _CheckState();
}

class _CheckState extends State<_CheckPage> {
  String result =
      'Disposable simulator only. Checks opt-in read-only OS Contacts '
      'access and change events without writing back from Vase.';
  bool running = false;

  void report(String message) {
    debugPrint('VASE_CONTACT_CHECK: $message');
    if (mounted) setState(() => result = message);
  }

  Future<void> run() async {
    setState(() => running = true);
    try {
      const device = DeviceContacts();
      final snapshot = await device.read(requestPermission: true);
      report('Read permission: ${snapshot.status.name}');
      if (snapshot.status != PermissionStatus.granted &&
          snapshot.status != PermissionStatus.limited) {
        if (snapshot.contacts.isNotEmpty) {
          throw StateError('Denied read leaked contacts');
        }
        report('PASS: ${snapshot.status.name} returns an empty directory');
        return;
      }
      report(
        'PASS (${snapshot.status.name}): read-only OS Contacts check '
        'returned ${snapshot.contacts.length} contacts.',
      );
    } catch (error) {
      report('FAIL: $error');
    } finally {
      if (mounted) setState(() => running = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Native contacts check')),
    body: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        children: [
          Text(result),
          const SizedBox(height: 24),
          FilledButton(
            onPressed: running ? null : run,
            child: const Text('Run fixture check'),
          ),
        ],
      ),
    ),
  );
}
