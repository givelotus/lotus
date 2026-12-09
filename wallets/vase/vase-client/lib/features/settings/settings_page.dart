import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:go_router/go_router.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:provider/provider.dart';
import 'package:sentry_flutter/sentry_flutter.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/location/location_consent_modal.dart';
import 'package:vase/features/pairing/pairing_page.dart';
import 'package:vase/features/passwords/passwords_page.dart';
import 'package:vase/features/push/push_client.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/features/settings/recovery_page.dart';
import 'package:lotus_dart/bip39/bip39.dart';

final packageInfoFuture = PackageInfo.fromPlatform();

class SettingsPage extends HookWidget {
  const SettingsPage({Key? key, this.onBack}) : super(key: key);

  final VoidCallback? onBack;

  @override
  Widget build(BuildContext context) {
    final scrollController = useScrollController();
    final swipeStart = useRef<Offset?>(null);
    void dismiss() => onBack != null
        ? onBack!()
        : context.canPop()
        ? context.pop()
        : context.go('/');

    final showSeedTextController = useTextEditingController();
    final showPasswordTextController = useTextEditingController();
    final newSeedController = useTextEditingController();
    final newPasswordController = useTextEditingController();
    final pushPrefs = useMemoized(() => SecurePushPreferencesStore(), const []);
    final coarseLocationEnabled = useState<bool>(false);

    useEffect(() {
      var active = true;
      pushPrefs.getCoarseLocationConsent().then((value) {
        if (active && value != null) {
          coarseLocationEnabled.value = value;
        }
      });
      return () {
        active = false;
      };
    }, const []);

    void showSeedDialog() {
      showDialog(
        useSafeArea: false,
        context: context,
        builder: (context) {
          final walletModel = context.watch<WalletModel>();
          showSeedTextController.text = walletModel.seed ?? '';
          showPasswordTextController.text = walletModel.password ?? '';
          return Stack(
            children: [
              const IgnorePointer(
                child: Scaffold(backgroundColor: Colors.transparent),
              ),
              AlertDialog(
                title: showSeedTextController.text.isNotEmpty
                    ? const Text('Seed Phrase')
                    : null,
                content: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (showSeedTextController.text.isEmpty)
                      const Center(child: CircularProgressIndicator()),
                    if (showSeedTextController.text.isNotEmpty) ...[
                      Row(
                        children: [
                          Expanded(
                            child: TextField(
                              maxLines: null,
                              minLines: 2,
                              controller: showSeedTextController,
                              readOnly: true,
                              decoration: const InputDecoration(
                                border: OutlineInputBorder(),
                              ),
                            ),
                          ),
                          Container(
                            padding: const EdgeInsets.fromLTRB(6, 0, 6, 0),
                            child: OutlinedButton(
                              onPressed: () {
                                Clipboard.setData(
                                  ClipboardData(
                                    text: showSeedTextController.text,
                                  ),
                                );
                                ScaffoldMessenger.of(context).showSnackBar(
                                  const SnackBar(
                                    content: Text('Copied seed to Clipboard'),
                                    duration: Duration(seconds: 1),
                                  ),
                                );
                              },
                              child: const Icon(Icons.copy),
                            ),
                          ),
                        ],
                      ),
                      const Padding(
                        padding: EdgeInsets.fromLTRB(0, 12, 0, 12),
                        child: Text('Password (Optional)'),
                      ),
                      Row(
                        children: [
                          Expanded(
                            child: TextField(
                              maxLines: null,
                              minLines: 2,
                              controller: showPasswordTextController,
                              readOnly: true,
                              decoration: const InputDecoration(
                                border: OutlineInputBorder(),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ],
                ),
              ),
            ],
          );
        },
      );
    }

    void showEnterSeedDialog() {
      showDialog(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Enter Seed Phrase'),
          contentPadding: stdPadding,
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Padding(
                  padding: EdgeInsets.fromLTRB(0, 12, 0, 12),
                  child: Text('Seed'),
                ),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        maxLines: null,
                        minLines: 2,
                        controller: newSeedController,
                        readOnly: false,
                        decoration: const InputDecoration(
                          border: OutlineInputBorder(),
                        ),
                      ),
                    ),
                  ],
                ),
                const Padding(
                  padding: EdgeInsets.fromLTRB(0, 12, 0, 12),
                  child: Text('Password (Optional)'),
                ),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        maxLines: null,
                        minLines: 2,
                        controller: newPasswordController,
                        readOnly: false,
                        decoration: const InputDecoration(
                          border: OutlineInputBorder(),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () async {
                final mnemonicGenerator = Mnemonic();
                final enteredSeed = newSeedController.text.trim().toLowerCase();
                final enteredPassword = newPasswordController.text;

                if (!mnemonicGenerator.validateMnemonic(enteredSeed)) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(
                      content: Text('Invalid Seed Phrase'),
                      duration: Duration(seconds: 1),
                    ),
                  );
                  return;
                }

                final walletModel = context.read<WalletModel>();
                try {
                  await walletModel.setSeed(
                    enteredSeed,
                    password: enteredPassword,
                  );
                  if (context.mounted) Navigator.of(context).pop();
                } catch (_) {
                  if (!context.mounted) return;
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Could not save the wallet.')),
                  );
                }
              },
              child: const Text('Save'),
            ),
          ],
        ),
      );
    }

    Future<void> Function() _launchUrl(String url) => () async {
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
                    title: const Text('Seed Phrase'),
                    leading: const Icon(
                      Icons.key_outlined,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: () => showSeedDialog(),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Import Seed Phrase'),
                    leading: const Icon(
                      Icons.upload,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: () => showEnterSeedDialog(),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Recovery & backup'),
                    leading: const Icon(
                      Icons.shield_outlined,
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
                    title: const Text('Pair / Add Device'),
                    subtitle: const Text('QR + 6-digit PIN via wallet.lotus.net'),
                    leading: const Icon(
                      Icons.devices_outlined,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => const PairingPage(),
                      ),
                    ),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Passwords'),
                    subtitle: const Text(
                      'Deterministic site passwords & encrypted recipes',
                    ),
                    leading: const Icon(
                      Icons.password_outlined,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => const PasswordsPage(),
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
                    title: const Text('Coarse Location & Notifications'),
                    subtitle: const Text(
                      'Teleportation protection & localized notifications',
                    ),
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
                    dense: true,
                    title: const Text('Network'),
                    subtitle: Text('$walletProfileId · $unifiedWalletOrigin'),
                    leading: const Icon(
                      Icons.public,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                  ),
                  const Divider(height: 1),
                  const ListTile(
                    dense: true,
                    title: Text('Help'),
                    leading: Icon(Icons.help),
                    trailing: Icon(Icons.keyboard_arrow_right),
                    enabled: false,
                    subtitle: Text('Temporarily unavailable'),
                  ),
                  const Divider(height: 1),
                  const ListTile(
                    dense: true,
                    title: Text('Website'),
                    leading: Icon(Icons.web),
                    trailing: Icon(Icons.keyboard_arrow_right),
                    enabled: false,
                    subtitle: Text('Temporarily unavailable'),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    dense: true,
                    title: const Text('Community'),
                    leading: const Icon(Icons.group),
                    trailing: const Icon(Icons.keyboard_arrow_right),
                    onTap: _launchUrl('https://t.me/TheLotusNetwork'),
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
