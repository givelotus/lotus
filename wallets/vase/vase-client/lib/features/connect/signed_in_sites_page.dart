import 'dart:async';

import 'package:flutter/material.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/connect/sign_in_grants.dart';

class SignedInSitesPage extends StatefulWidget {
  const SignedInSitesPage({super.key, this.store});

  final SignInGrantsStore? store;

  @override
  State<SignedInSitesPage> createState() => _SignedInSitesPageState();
}

class _SignedInSitesPageState extends State<SignedInSitesPage> {
  late final SignInGrantsStore _store;
  List<SignInGrant> _grants = const [];
  bool _loading = true;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _store = widget.store ?? SignInGrantsStore();
    unawaited(_load());
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final loaded = await _store.listGrants();
      if (!mounted) return;
      setState(() {
        _grants = loaded;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _failed = true;
        _loading = false;
      });
    }
  }

  Future<void> _signOut(SignInGrant grant) async {
    try {
      await _store.removeGrant(grant.origin);
      await _load();
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not remove that website.')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        leading: IconButton(
          splashRadius: AppTheme.splashRadius,
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(Icons.navigate_before),
        ),
        title: const Text('Signed-in sites', style: TextStyle(fontSize: 20)),
        centerTitle: true,
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _failed
          ? const Center(
              child: Padding(
                padding: EdgeInsets.all(24),
                child: Text('Could not load signed-in sites.'),
              ),
            )
          : _grants.isEmpty
          ? const Center(
              child: Padding(
                padding: EdgeInsets.all(24),
                child: Text(
                  'No websites are currently signed in with Vase.',
                  textAlign: TextAlign.center,
                ),
              ),
            )
          : ListView.separated(
              padding: const EdgeInsets.symmetric(vertical: 8),
              itemCount: _grants.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (context, index) {
                final grant = _grants[index];
                return ListTile(
                  title: Text(grant.origin),
                  subtitle: Text(
                    grant.pubkey,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.bodySmall?.copyWith(
                      fontFamily: 'monospace',
                      fontSize: 11,
                    ),
                  ),
                  trailing: TextButton(
                    onPressed: () => _signOut(grant),
                    child: const Text('Sign out'),
                  ),
                );
              },
            ),
    );
  }
}
