import 'package:flutter/material.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:go_router/go_router.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:sentry_flutter/sentry_flutter.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/location/location_consent_modal.dart';
import 'package:vase/features/pairing/pairing_page.dart';
import 'package:vase/features/push/lotus_fortunes.dart';
import 'package:vase/features/push/push_client.dart';
import 'package:vase/features/settings/recovery_page.dart';

final packageInfoFuture = PackageInfo.fromPlatform();

class SettingsPage extends HookWidget {
  const SettingsPage({super.key, this.onBack, this.serverConfig});

  final VoidCallback? onBack;
  final VaseServerConfig? serverConfig;

  @override
  Widget build(BuildContext context) {
    final activeServerConfig = serverConfig ?? vaseServerConfig;
    useListenable(activeServerConfig);
    final scrollController = useScrollController();
    final swipeStart = useRef<Offset?>(null);
    void dismiss() => onBack != null
        ? onBack!()
        : context.canPop()
        ? context.pop()
        : context.go('/');

    final pushPrefs = useMemoized(() => SecurePushPreferencesStore(), const []);
    final fortuneStore = useMemoized(() => SecureLotusFortuneStore(), const []);
    final fortuneScheduler = useMemoized(
      () => LotusFortuneScheduler(store: fortuneStore),
      const [],
    );
    final coarseLocationEnabled = useState<bool>(false);
    final fortunesEnabled = useState<bool>(true);

    useEffect(() {
      var active = true;
      if (!activeServerConfig.loaded) {
        activeServerConfig.load();
      }
      pushPrefs.getCoarseLocationConsent().then((value) {
        if (active && value != null) {
          coarseLocationEnabled.value = value;
        }
      });
      fortuneStore.getFortunesEnabled().then((value) {
        if (active) {
          fortunesEnabled.value = value;
        }
      });
      return () {
        active = false;
      };
    }, const []);

    Future<void> Function() launchExternalUrl(String url) => () async {
      final uri = Uri.tryParse(url);
      if (uri == null) {
        Sentry.captureMessage('Invalid URL: $url');
        return;
      }

      if (!await canLaunchUrl(uri)) {
        Sentry.captureMessage('Could not launch $url');
        return;
      }

      await launchUrl(uri);
    };

    return Listener(
      // Observe without stealing the ListView's drag recognizer. Only a new
      // upward swipe at the bottom dismisses; scrolling to the bottom does not.
      onPointerDown: (event) {
        swipeStart.value =
            ModalRoute.of(context)?.isCurrent == true &&
                scrollController.hasClients &&
                scrollController.position.extentAfter <= 1
            ? event.position
            : null;
      },
      onPointerCancel: (_) => swipeStart.value = null,
      onPointerUp: (event) {
        final start = swipeStart.value;
        swipeStart.value = null;
        if (start == null || ModalRoute.of(context)?.isCurrent != true) return;
        final delta = event.position - start;
        if (delta.dy <= -64 && -delta.dy > delta.dx.abs() * 1.5) dismiss();
      },
      child: Scaffold(
        appBar: AppBar(
          backgroundColor: Colors.transparent,
          elevation: 0,
          leading: IconButton(
            splashRadius: AppTheme.splashRadius,
            onPressed: dismiss,
            icon: const Icon(Icons.navigate_before),
          ),
          title: const Text('Settings', style: TextStyle(fontSize: 20)),
          centerTitle: true,
        ),
        body: ListView(
          controller: scrollController,
          padding: const EdgeInsets.symmetric(
            horizontal: LotusTokens.space3,
            vertical: LotusTokens.space2,
          ),
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(
                LotusTokens.space2,
                LotusTokens.space2,
                LotusTokens.space2,
                LotusTokens.space1,
              ),
              child: Text(
                'Wallet & Security',
                style: TextStyle(
                  color: LotusTokens.darkAccentText,
                  fontSize: LotusTokens.fontSizeXs,
                  fontWeight: FontWeight.w700,
                  letterSpacing: 0.8,
                ),
              ),
            ),
            Material(
              color: LotusTokens.darkSurfacePaper,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                side: const BorderSide(color: LotusTokens.darkBorderDefault),
              ),
              clipBehavior: Clip.antiAlias,
              child: Column(
                children: [
                  ListTile(
                    dense: true,
                    title: const Text('Recovery Code'),
                    subtitle: const Text(
                      'Codex32 backup & Shamir Recovery Shares',
                    ),
                    leading: const Icon(
                      Icons.key_outlined,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => const RecoveryPage(),
                      ),
                    ),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Restore Recovery Code'),
                    subtitle: const Text(
                      'Restore from Codex32 code or Recovery Shares',
                    ),
                    leading: const Icon(
                      Icons.upload,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => const RecoveryPage(initialRestore: true),
                      ),
                    ),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Pair / Add Device'),
                    subtitle: Text(
                      'QR + 6-digit PIN via ${activeServerConfig.displayHost}',
                    ),
                    leading: const Icon(
                      Icons.devices_outlined,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            PairingPage(serverConfig: activeServerConfig),
                      ),
                    ),
                  ),
                  const Divider(height: 1),
                  SwitchListTile(
                    dense: true,
                    secondary: const Icon(
                      Icons.notifications_active_outlined,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    title: const Text('Coarse Location'),
                    subtitle: const Text('Local alerts & protection'),
                    activeThumbColor: LotusTokens.darkAccentPrimary,
                    value: coarseLocationEnabled.value,
                    onChanged: (next) async {
                      if (next) {
                        final approved = await showCoarseLocationConsentModal(
                          context,
                        );
                        if (approved != true) return;
                        await pushPrefs.setCoarseLocationConsent(true);
                        coarseLocationEnabled.value = true;
                      } else {
                        await pushPrefs.setCoarseLocationConsent(false);
                        coarseLocationEnabled.value = false;
                      }
                    },
                  ),
                  const Divider(height: 1),
                  SwitchListTile(
                    dense: true,
                    secondary: const Icon(
                      Icons.auto_awesome_outlined,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    title: const Text('Lotus Fortunes'),
                    subtitle: const Text('Weekly reminders'),
                    activeThumbColor: LotusTokens.darkAccentPrimary,
                    value: fortunesEnabled.value,
                    onChanged: (next) async {
                      await fortuneScheduler.setEnabled(next);
                      fortunesEnabled.value = next;
                    },
                  ),
                ],
              ),
            ),
            const SizedBox(height: LotusTokens.space3),
            const Padding(
              padding: EdgeInsets.fromLTRB(
                LotusTokens.space2,
                LotusTokens.space1,
                LotusTokens.space2,
                LotusTokens.space1,
              ),
              child: Text(
                'More',
                style: TextStyle(
                  color: LotusTokens.darkAccentText,
                  fontSize: LotusTokens.fontSizeXs,
                  fontWeight: FontWeight.w700,
                  letterSpacing: 0.8,
                ),
              ),
            ),
            Material(
              color: LotusTokens.darkSurfacePaper,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
                side: const BorderSide(color: LotusTokens.darkBorderDefault),
              ),
              clipBehavior: Clip.antiAlias,
              child: Column(
                children: [
                  ListTile(
                    key: const ValueKey('settings-server-row'),
                    dense: true,
                    title: const Text('Server'),
                    subtitle: Text(activeServerConfig.displayHost),
                    leading: const Icon(
                      Icons.dns_outlined,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: () => showModalBottomSheet<void>(
                      context: context,
                      isScrollControlled: true,
                      backgroundColor: LotusTokens.darkSurfacePaper,
                      shape: const RoundedRectangleBorder(
                        borderRadius: BorderRadius.vertical(
                          top: Radius.circular(LotusTokens.radiusXl),
                        ),
                      ),
                      builder: (_) =>
                          _ServerConfigSheet(config: activeServerConfig),
                    ),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Network'),
                    subtitle: Text(walletProfileId),
                    leading: const Icon(
                      Icons.public,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Help'),
                    subtitle: const Text('lotus.net/help'),
                    leading: const Icon(Icons.help),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: launchExternalUrl('https://lotus.net/help'),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Website'),
                    subtitle: const Text('lotus.net'),
                    leading: const Icon(Icons.web),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: launchExternalUrl('https://lotus.net'),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Community'),
                    subtitle: const Text('lotus.net/community'),
                    leading: const Icon(Icons.group),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: launchExternalUrl('https://lotus.net/community'),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Version'),
                    subtitle: FutureBuilder<PackageInfo>(
                      future: packageInfoFuture,
                      builder: (context, snapshot) {
                        if (snapshot.hasData) {
                          return Text('${snapshot.data?.version}');
                        }
                        return const SizedBox.shrink();
                      },
                    ),
                    leading: const Icon(Icons.info),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ServerConfigSheet extends StatefulWidget {
  const _ServerConfigSheet({required this.config});

  final VaseServerConfig config;

  @override
  State<_ServerConfigSheet> createState() => _ServerConfigSheetState();
}

class _ServerConfigSheetState extends State<_ServerConfigSheet> {
  late final TextEditingController _controller;
  String? _error;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _controller = TextEditingController(text: widget.config.origin);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await widget.config.setOrigin(_controller.text);
      if (mounted) Navigator.of(context).pop();
    } on FormatException catch (e) {
      if (mounted) {
        setState(() {
          _error = e.message;
          _saving = false;
        });
      }
    }
  }

  Future<void> _reset() async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    await widget.config.resetToDefault();
    if (mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.viewInsetsOf(context).bottom;
    return SafeArea(
      top: false,
      child: Padding(
        padding: EdgeInsets.fromLTRB(20, 12, 20, 20 + bottomInset),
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
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                ),
              ),
            ),
            const SizedBox(height: 16),
            const Text(
              'Server',
              style: TextStyle(
                color: LotusTokens.darkInkPrimary,
                fontSize: LotusTokens.fontSizeXl,
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 6),
            const Text(
              'Used for device pairing, encrypted inbox, and push notifications.',
              style: TextStyle(
                color: LotusTokens.darkInkMuted,
                fontSize: LotusTokens.fontSizeSm,
              ),
            ),
            const SizedBox(height: 16),
            TextField(
              key: const ValueKey('settings-server-input'),
              controller: _controller,
              keyboardType: TextInputType.url,
              autocorrect: false,
              enableSuggestions: false,
              decoration: InputDecoration(
                labelText: 'Server URL',
                hintText: widget.config.defaultOrigin,
                errorText: _error,
                border: const OutlineInputBorder(),
              ),
              onSubmitted: (_) => _save(),
            ),
            const SizedBox(height: 16),
            Row(
              children: [
                TextButton(
                  key: const ValueKey('settings-server-reset-btn'),
                  onPressed: _saving ? null : _reset,
                  child: const Text('Reset to default'),
                ),
                const Spacer(),
                FilledButton(
                  key: const ValueKey('settings-server-save-btn'),
                  onPressed: _saving ? null : _save,
                  style: FilledButton.styleFrom(
                    backgroundColor: LotusTokens.darkAccentPrimary,
                    foregroundColor: LotusTokens.darkInkOnAccent,
                    shape: const StadiumBorder(),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 20,
                      vertical: 12,
                    ),
                  ),
                  child: const Text(
                    'Save',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
