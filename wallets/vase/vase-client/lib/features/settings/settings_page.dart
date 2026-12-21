import 'package:flutter/material.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:go_router/go_router.dart';
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:provider/provider.dart';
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
import 'package:vase/features/wallet/network_switcher.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/screens/cloud_backup_screen.dart';
import 'package:vase/services/biometric_lock_service.dart';
import 'package:vase/wallet/wallet.dart' show PendingPaymentException;

final packageInfoFuture = PackageInfo.fromPlatform();

Future<void> _launchExternalUrl(String url) async {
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
}

class SettingsPage extends HookWidget {
  const SettingsPage({
    super.key,
    this.onBack,
    this.serverConfig,
    this.biometricLockService,
  });

  final VoidCallback? onBack;
  final VaseServerConfig? serverConfig;
  final BiometricLockService? biometricLockService;

  @override
  Widget build(BuildContext context) {
    final activeServerConfig = serverConfig ?? vaseServerConfig;
    useListenable(activeServerConfig);
    final providedBio =
        biometricLockService ??
        Provider.of<BiometricLockService?>(context, listen: false);
    final fallbackBio = useMemoized(
      () => providedBio == null ? BiometricLockService() : null,
      [providedBio],
    );
    final activeBio = providedBio ?? fallbackBio!;
    useListenable(activeBio);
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
      if (!activeBio.loaded) {
        activeBio.load();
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
            const _SettingsSectionHeader('Wallet & Security'),
            _SettingsCard(
              children: [
                ListTile(
                  dense: true,
                  title: const Text('Recovery Code'),
                  subtitle: const Text('Back up code & recovery shares'),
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
                  subtitle: const Text('From recovery code or shares'),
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
                  key: const ValueKey('settings-cloud-backup-row'),
                  dense: true,
                  title: const Text('Lotus Account & Cloud Backup'),
                  subtitle: Text(
                    'Sign in, create account, or restore via ${activeServerConfig.displayHost}',
                  ),
                  leading: const Icon(
                    Icons.cloud_done_outlined,
                    color: LotusTokens.darkAccentPrimary,
                  ),
                  trailing: const Icon(Icons.keyboard_arrow_right),
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) =>
                          CloudBackupScreen(serverConfig: activeServerConfig),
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
                  key: const ValueKey('settings-biometric-lock-toggle'),
                  dense: true,
                  secondary: Icon(
                    activeBio.capabilityIcon,
                    color: LotusTokens.darkAccentPrimary,
                  ),
                  title: Text('${activeBio.capabilityLabel} Lock'),
                  subtitle: Text(
                    activeBio.isSupported
                        ? 'Lock app & confirm Send, Recovery, and Pairing'
                        : 'Not available on this device',
                  ),
                  activeThumbColor: LotusTokens.darkAccentPrimary,
                  value: activeBio.enabled,
                  onChanged: activeBio.isSupported || activeBio.enabled
                      ? (next) async {
                          final ok = await activeBio.setEnabled(next);
                          if (!ok &&
                              context.mounted &&
                              activeBio.lastError != null) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(content: Text(activeBio.lastError!)),
                            );
                          }
                        }
                      : null,
                ),
              ],
            ),
            const SizedBox(height: LotusTokens.space3),
            const _SettingsSectionHeader('Notifications'),
            _SettingsCard(
              children: [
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
            const SizedBox(height: LotusTokens.space3),
            const _SettingsSectionHeader('More'),
            _SettingsCard(
              children: [
                ListTile(
                  key: const ValueKey('settings-network-server-row'),
                  dense: true,
                  title: const Text('Network & Server'),
                  subtitle: Text(
                    '${activeServerConfig.displayHost} · ${walletNetworkLabel(activeNetwork)}',
                  ),
                  leading: const Icon(
                    Icons.dns_outlined,
                    color: LotusTokens.darkAccentPrimary,
                  ),
                  trailing: const Icon(Icons.keyboard_arrow_right),
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) =>
                          _NetworkAndServerPage(config: activeServerConfig),
                    ),
                  ),
                ),
                const Divider(height: 1),
                ListTile(
                  key: const ValueKey('settings-help-community-row'),
                  dense: true,
                  title: const Text('Help & Community'),
                  subtitle: const Text('Help, website & community'),
                  leading: const Icon(
                    Icons.help_outline_rounded,
                    color: LotusTokens.darkAccentPrimary,
                  ),
                  trailing: const Icon(Icons.keyboard_arrow_right),
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => const _HelpAndCommunityPage(),
                    ),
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

class _SettingsSectionHeader extends StatelessWidget {
  const _SettingsSectionHeader(this.title);

  final String title;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(
      LotusTokens.space2,
      LotusTokens.space1,
      LotusTokens.space2,
      LotusTokens.space1,
    ),
    child: Text(
      title,
      style: const TextStyle(
        color: LotusTokens.darkAccentText,
        fontSize: LotusTokens.fontSizeXs,
        fontWeight: FontWeight.w700,
        letterSpacing: 0.8,
      ),
    ),
  );
}

class _SettingsCard extends StatelessWidget {
  const _SettingsCard({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Material(
    color: LotusTokens.darkSurfacePaper,
    shape: RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
      side: const BorderSide(color: LotusTokens.darkBorderDefault),
    ),
    clipBehavior: Clip.antiAlias,
    child: Column(children: children),
  );
}

class _NetworkAndServerPage extends StatefulWidget {
  const _NetworkAndServerPage({required this.config});

  final VaseServerConfig config;

  @override
  State<_NetworkAndServerPage> createState() => _NetworkAndServerPageState();
}

class _NetworkAndServerPageState extends State<_NetworkAndServerPage> {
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
      if (mounted) {
        setState(() => _saving = false);
        Navigator.of(context).pop();
      }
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
    if (mounted) {
      _controller.text = widget.config.origin;
      setState(() => _saving = false);
      Navigator.of(context).pop();
    }
  }

  Future<void> _confirmSwitch(NetworkSwitcher switcher, V2Network next) async {
    final messenger = ScaffoldMessenger.of(context);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Switch to ${walletNetworkName(next)}?'),
        content: Text(
          'Your ${walletNetworkName(activeNetwork)} wallet stays on this '
          'phone and comes back when you switch again.',
        ),
        actions: [
          TextButton(
            key: const ValueKey('settings-network-cancel'),
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Cancel'),
          ),
          TextButton(
            key: const ValueKey('settings-network-confirm'),
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Switch'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await switcher.switchTo(next);
    } on PendingPaymentException {
      messenger.showSnackBar(
        const SnackBar(
          content: Text(
            'Finish the payment in progress before switching networks.',
          ),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final switcher = Provider.of<NetworkSwitcher?>(context, listen: false);
    final sending = context.select<WalletModel?, bool>(
      (w) => w?.sending ?? false,
    );
    return Scaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        leading: IconButton(
          splashRadius: AppTheme.splashRadius,
          onPressed: () => Navigator.of(context).pop(),
          icon: const Icon(Icons.navigate_before),
        ),
        title: const Text('Network & Server', style: TextStyle(fontSize: 20)),
        centerTitle: true,
      ),
      body: ListView(
        padding: const EdgeInsets.symmetric(
          horizontal: LotusTokens.space3,
          vertical: LotusTokens.space2,
        ),
        children: [
          const _SettingsSectionHeader('Active Network'),
          _SettingsCard(
            children: [
              ListTile(
                key: const ValueKey('settings-active-network'),
                dense: true,
                leading: const Icon(
                  Icons.public,
                  color: LotusTokens.darkAccentPrimary,
                ),
                title: Text(walletNetworkLabel(activeNetwork)),
              ),
              if (switcher != null && switcher.canSwitch) ...[
                for (final option in const [
                  (V2Network.mainnet, 'Lotus'),
                  (V2Network.testnet, 'Lotus testnet (test funds)'),
                ])
                  ListTile(
                    key: ValueKey('settings-network-${option.$1.name}'),
                    dense: true,
                    enabled: !sending,
                    title: Text(option.$2),
                    trailing: option.$1 == activeNetwork
                        ? const Icon(
                            Icons.check,
                            color: LotusTokens.darkAccentPrimary,
                          )
                        : null,
                    onTap: option.$1 == activeNetwork
                        ? null
                        : () => _confirmSwitch(switcher, option.$1),
                  ),
                if (sending)
                  const Padding(
                    padding: EdgeInsets.all(LotusTokens.space3),
                    child: Text(
                      'Finish the payment in progress before switching networks.',
                      style: TextStyle(
                        color: LotusTokens.darkInkMuted,
                        fontSize: LotusTokens.fontSizeSm,
                      ),
                    ),
                  ),
              ],
            ],
          ),
          const SizedBox(height: LotusTokens.space4),
          const _SettingsSectionHeader('Server'),
          _SettingsCard(
            children: [
              Padding(
                padding: const EdgeInsets.all(LotusTokens.space4),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const Text(
                      'Used for device pairing, encrypted inbox, and push notifications.',
                      style: TextStyle(
                        color: LotusTokens.darkInkMuted,
                        fontSize: LotusTokens.fontSizeSm,
                      ),
                    ),
                    const SizedBox(height: LotusTokens.space4),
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
                    const SizedBox(height: LotusTokens.space4),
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
            ],
          ),
        ],
      ),
    );
  }
}

class _HelpAndCommunityPage extends StatelessWidget {
  const _HelpAndCommunityPage();

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      backgroundColor: Colors.transparent,
      elevation: 0,
      leading: IconButton(
        splashRadius: AppTheme.splashRadius,
        onPressed: () => Navigator.of(context).pop(),
        icon: const Icon(Icons.navigate_before),
      ),
      title: const Text('Help & Community', style: TextStyle(fontSize: 20)),
      centerTitle: true,
    ),
    body: ListView(
      padding: const EdgeInsets.symmetric(
        horizontal: LotusTokens.space3,
        vertical: LotusTokens.space2,
      ),
      children: [
        const _SettingsSectionHeader('Resources'),
        _SettingsCard(
          children: [
            ListTile(
              dense: true,
              title: const Text('Help'),
              subtitle: const Text('lotus.net/support'),
              leading: const Icon(
                Icons.help_outline_rounded,
                color: LotusTokens.darkAccentPrimary,
              ),
              trailing: const Icon(Icons.keyboard_arrow_right),
              onTap: () => _launchExternalUrl('https://lotus.net/support'),
            ),
            const Divider(height: 1),
            ListTile(
              dense: true,
              title: const Text('Website'),
              subtitle: const Text('lotus.net'),
              leading: const Icon(
                Icons.language_rounded,
                color: LotusTokens.darkAccentPrimary,
              ),
              trailing: const Icon(Icons.keyboard_arrow_right),
              onTap: () => _launchExternalUrl('https://lotus.net'),
            ),
            const Divider(height: 1),
            ListTile(
              dense: true,
              title: const Text('Community'),
              subtitle: const Text('lotus.net/community'),
              leading: const Icon(
                Icons.groups_outlined,
                color: LotusTokens.darkAccentPrimary,
              ),
              trailing: const Icon(Icons.keyboard_arrow_right),
              onTap: () => _launchExternalUrl('https://lotus.net/community'),
            ),
            const Divider(height: 1),
            ListTile(
              dense: true,
              title: const Text('Privacy Policy'),
              subtitle: const Text('lotus.net/privacy'),
              leading: const Icon(
                Icons.privacy_tip_outlined,
                color: LotusTokens.darkAccentPrimary,
              ),
              trailing: const Icon(Icons.keyboard_arrow_right),
              onTap: () => _launchExternalUrl('https://lotus.net/privacy'),
            ),
          ],
        ),
        const SizedBox(height: LotusTokens.space3),
        const _SettingsSectionHeader('About'),
        _SettingsCard(
          children: [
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
              leading: const Icon(
                Icons.info_outline_rounded,
                color: LotusTokens.darkAccentPrimary,
              ),
            ),
          ],
        ),
      ],
    ),
  );
}
