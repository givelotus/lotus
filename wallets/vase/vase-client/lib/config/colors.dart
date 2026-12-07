import 'package:flutter/widgets.dart';
import 'package:vase/config/lotus_tokens.dart';

/// Vase color palette aligned with canonical `@lotus/ui` design tokens
/// (`web/lotus-ui/tokens.json`).
///
/// Legacy `lotus*` constants are preserved as semantic aliases so existing
/// widget code continues to compile unchanged while adopting the unified
/// Lotus dark-mode surface and accent palette.
class AppColors {
  // Canonical dark-theme surfaces & borders
  static const Color bg = LotusTokens.darkSurfaceBg;
  static const Color surface = LotusTokens.darkSurfacePaper;
  static const Color surfaceSubtle = LotusTokens.darkSurfaceSubtle;
  static const Color surfaceMuted = LotusTokens.darkSurfaceMuted;
  static const Color surfaceElevated = LotusTokens.darkSurfaceElevated;
  static const Color border = LotusTokens.darkBorderDefault;
  static const Color borderStrong = LotusTokens.darkBorderStrong;

  // Canonical ink & semantic colors
  static const Color inkPrimary = LotusTokens.darkInkPrimary;
  static const Color inkSecondary = LotusTokens.darkInkSecondary;
  static const Color inkMuted = LotusTokens.darkInkMuted;
  static const Color onAccent = LotusTokens.darkInkOnAccent;
  static const Color accentPrimary = LotusTokens.darkAccentPrimary;
  static const Color accentHover = LotusTokens.darkAccentHover;
  static const Color success = LotusTokens.darkSemanticSuccess;
  static const Color warning = LotusTokens.darkSemanticWarning;
  static const Color danger = LotusTokens.darkSemanticDanger;
  static const Color info = LotusTokens.darkSemanticInfo;
  static const Color rose = LotusTokens.darkSemanticRose;

  // Preserved Vase semantic aliases backed by @lotus/ui tokens
  static const Color lotusPink = LotusTokens.darkAccentPrimary;
  static const Color lotusPurple1 = LotusTokens.darkSurfacePaper;
  static const Color lotusPurple2 = LotusTokens.darkAccentBorder;
  static const Color lotusPurple3 = LotusTokens.lightAccentPrimary;
  static const Color lotusPurple4 = LotusTokens.darkSurfaceBg;
  static const Color lotusGrey = LotusTokens.darkInkMuted;
  static const Color lotusRed = LotusTokens.darkSemanticDanger;
}
