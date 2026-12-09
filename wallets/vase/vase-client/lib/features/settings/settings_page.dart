import 'package:flutter/material.dart';
import 'package:flutter_hooks/flutter_hooks.dart';
import 'package:go_router/go_router.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:sentry_flutter/sentry_flutter.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/location/location_consent_modal.dart';
import 'package:vase/features/pairing/pairing_page.dart';
import 'package:vase/features/push/lotus_fortunes.dart';
import 'package:vase/features/push/push_client.dart';
import 'package:vase/features/settings/recovery_page.dart';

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
                  const Divider(height: 1),
                  SwitchListTile(
                    dense: true,
                    secondary: const Icon(
                      Icons.auto_awesome_outlined,
                      color: LotusTokens.darkAccentPrimary,
                    ),
                    title: const Text('Weekly Lotus Fortunes'),
                    subtitle: const Text(
                      'Occasional daytime Lotus reminders (~1x/week)',
                    ),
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
                    dense: true,
                    title: const Text('Network'),
                    subtitle: Text('$walletProfileId · $unifiedWalletOrigin'),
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
