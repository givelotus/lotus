import 'package:flutter/material.dart';
import 'package:vase/config/lotus_tokens.dart';

/// Standalone settings card explaining how iOS users can optionally enable the
/// bundled **Vase for Safari** Web Extension for in-browser Sign in with Vase
/// and Buy with Vase (`browser-connect/1`).
class SafariExtensionCard extends StatelessWidget {
  const SafariExtensionCard({
    super.key,
    this.onOpenSetupGuide,
    this.isEnabled = false,
  });

  /// Optional callback invoked when the user taps the setup action pill.
  /// When omitted, tapping opens an in-app setup guide sheet.
  final VoidCallback? onOpenSetupGuide;

  /// Whether the host app has detected that the Safari extension is enabled.
  final bool isEnabled;

  static const String enablementPath = 'Settings → Safari → Extensions → Vase';

  static const List<String> setupSteps = <String>[
    'Open the iOS Settings app and select Safari.',
    'Tap Extensions, then choose Vase.',
    'Turn on Allow Extension and grant website access as needed.',
  ];

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final surface = isDark
        ? LotusTokens.darkSurfacePaper
        : LotusTokens.lightSurfacePaper;
    final subtleSurface = isDark
        ? LotusTokens.darkSurfaceSubtle
        : LotusTokens.lightSurfaceSubtle;
    final border = isDark
        ? LotusTokens.darkBorderDefault
        : LotusTokens.lightBorderDefault;
    final inkPrimary = isDark
        ? LotusTokens.darkInkPrimary
        : LotusTokens.lightInkPrimary;
    final inkSecondary = isDark
        ? LotusTokens.darkInkSecondary
        : LotusTokens.lightInkSecondary;
    final inkMuted = isDark
        ? LotusTokens.darkInkMuted
        : LotusTokens.lightInkMuted;
    final accentPrimary = isDark
        ? LotusTokens.darkAccentPrimary
        : LotusTokens.lightAccentPrimary;
    final accentBg = isDark
        ? LotusTokens.darkAccentBg
        : LotusTokens.lightAccentBg;
    final accentBorder = isDark
        ? LotusTokens.darkAccentBorder
        : LotusTokens.lightAccentBorder;
    final accentText = isDark
        ? LotusTokens.darkAccentText
        : LotusTokens.lightAccentText;
    final onAccent = isDark
        ? LotusTokens.darkInkOnAccent
        : LotusTokens.lightInkOnAccent;
    final successBg = isDark
        ? LotusTokens.darkSemanticSuccessBg
        : LotusTokens.lightSemanticSuccessBg;
    final successBorder = isDark
        ? LotusTokens.darkSemanticSuccessBorder
        : LotusTokens.lightSemanticSuccessBorder;
    final successText = isDark
        ? LotusTokens.darkSemanticSuccessText
        : LotusTokens.lightSemanticSuccessText;

    return Container(
      key: const Key('safari_extension_card'),
      padding: const EdgeInsets.all(LotusTokens.space4),
      decoration: BoxDecoration(
        color: surface,
        borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
        border: Border.all(color: border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Container(
                width: 36,
                height: 36,
                decoration: BoxDecoration(
                  color: accentBg,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
                  border: Border.all(color: accentBorder),
                ),
                child: Icon(
                  Icons.extension_outlined,
                  color: accentPrimary,
                  size: 20,
                ),
              ),
              const SizedBox(width: LotusTokens.space3),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Vase for Safari',
                      style: TextStyle(
                        color: inkPrimary,
                        fontSize: LotusTokens.fontSizeBase,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      'In-browser Sign in with Vase & Buy with Vase',
                      style: TextStyle(
                        color: inkMuted,
                        fontSize: LotusTokens.fontSizeXs,
                      ),
                    ),
                  ],
                ),
              ),
              Container(
                key: const Key('safari_extension_status_badge'),
                padding: const EdgeInsets.symmetric(
                  horizontal: LotusTokens.space2,
                  vertical: LotusTokens.space1,
                ),
                decoration: BoxDecoration(
                  color: isEnabled ? successBg : accentBg,
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                  border: Border.all(
                    color: isEnabled ? successBorder : accentBorder,
                  ),
                ),
                child: Text(
                  isEnabled ? 'Enabled' : 'Optional',
                  style: TextStyle(
                    color: isEnabled ? successText : accentText,
                    fontSize: LotusTokens.fontSizeXs,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: LotusTokens.space3),
          Text(
            'Enable the bundled Safari extension to approve Lotus websites directly from Safari using browser-connect/1. Your recovery phrase stays inside Vase and is never exposed to web pages.',
            style: TextStyle(
              color: inkSecondary,
              fontSize: LotusTokens.fontSizeSm,
              height: 1.4,
            ),
          ),
          const SizedBox(height: LotusTokens.space3),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(
              horizontal: LotusTokens.space3,
              vertical: LotusTokens.space2,
            ),
            decoration: BoxDecoration(
              color: subtleSurface,
              borderRadius: BorderRadius.circular(LotusTokens.radiusMd),
              border: Border.all(color: border),
            ),
            child: Row(
              children: [
                Icon(Icons.settings_outlined, size: 16, color: accentPrimary),
                const SizedBox(width: LotusTokens.space2),
                Expanded(
                  child: Text(
                    enablementPath,
                    key: const Key('safari_extension_path'),
                    style: TextStyle(
                      color: inkPrimary,
                      fontSize: LotusTokens.fontSizeXs,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: LotusTokens.space3),
          SizedBox(
            width: double.infinity,
            child: FilledButton.icon(
              key: const Key('safari_extension_setup_button'),
              onPressed: onOpenSetupGuide ?? () => _showSetupSheet(context),
              style: FilledButton.styleFrom(
                backgroundColor: accentPrimary,
                foregroundColor: onAccent,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(LotusTokens.radiusPill),
                ),
                padding: const EdgeInsets.symmetric(
                  horizontal: LotusTokens.space4,
                  vertical: LotusTokens.space3,
                ),
              ),
              icon: const Icon(Icons.open_in_new_rounded, size: 18),
              label: Text(
                isEnabled ? 'Manage Safari Extension' : 'How to Enable in Safari',
                style: const TextStyle(
                  fontSize: LotusTokens.fontSizeSm,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  void _showSetupSheet(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final surface = isDark
        ? LotusTokens.darkSurfaceElevated
        : LotusTokens.lightSurfaceElevated;
    final inkPrimary = isDark
        ? LotusTokens.darkInkPrimary
        : LotusTokens.lightInkPrimary;
    final inkSecondary = isDark
        ? LotusTokens.darkInkSecondary
        : LotusTokens.lightInkSecondary;
    final accentPrimary = isDark
        ? LotusTokens.darkAccentPrimary
        : LotusTokens.lightAccentPrimary;

    showModalBottomSheet<void>(
      context: context,
      backgroundColor: surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(
          top: Radius.circular(LotusTokens.radiusXl),
        ),
      ),
      builder: (sheetContext) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(LotusTokens.space5),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Enable Vase for Safari',
                  style: TextStyle(
                    color: inkPrimary,
                    fontSize: LotusTokens.fontSizeLg,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: LotusTokens.space2),
                Text(
                  enablementPath,
                  style: TextStyle(
                    color: accentPrimary,
                    fontSize: LotusTokens.fontSizeSm,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                const SizedBox(height: LotusTokens.space4),
                for (var i = 0; i < setupSteps.length; i++) ...[
                  Padding(
                    padding: const EdgeInsets.only(bottom: LotusTokens.space3),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '${i + 1}.',
                          style: TextStyle(
                            color: accentPrimary,
                            fontSize: LotusTokens.fontSizeSm,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(width: LotusTokens.space2),
                        Expanded(
                          child: Text(
                            setupSteps[i],
                            style: TextStyle(
                              color: inkSecondary,
                              fontSize: LotusTokens.fontSizeSm,
                              height: 1.4,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ],
            ),
          ),
        );
      },
    );
  }
}
