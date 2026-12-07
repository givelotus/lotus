import 'package:flutter/material.dart';
import 'package:vase/config/colors.dart';
import 'package:vase/config/lotus_tokens.dart';

class AppTheme {
  static final ThemeData lotusTheme = ThemeData(
    useMaterial3: false,
    brightness: Brightness.dark,
    fontFamily: 'Brandon',
    colorScheme: const ColorScheme.dark(
      primary: LotusTokens.darkAccentPrimary,
      onPrimary: LotusTokens.darkInkOnAccent,
      secondary: LotusTokens.darkSemanticRose,
      onSecondary: LotusTokens.darkInkOnAccent,
      surface: LotusTokens.darkSurfacePaper,
      onSurface: LotusTokens.darkInkPrimary,
      error: LotusTokens.darkSemanticDanger,
      onError: LotusTokens.darkInkOnAccent,
      outline: LotusTokens.darkBorderDefault,
    ),
    scaffoldBackgroundColor: AppColors.lotusPurple4,
    canvasColor: LotusTokens.darkSurfaceBg,
    cardColor: LotusTokens.darkSurfacePaper,
    dialogTheme: const DialogThemeData(
      backgroundColor: LotusTokens.darkSurfaceElevated,
    ),
    textTheme: const TextTheme(
      bodyLarge: TextStyle(
        color: LotusTokens.darkInkPrimary,
        fontSize: LotusTokens.fontSizeBase,
      ),
      bodyMedium: TextStyle(
        color: LotusTokens.darkInkPrimary,
        fontSize: LotusTokens.fontSizeSm,
      ),
      bodySmall: TextStyle(
        color: LotusTokens.darkInkMuted,
        fontSize: LotusTokens.fontSizeXs,
      ),
      labelLarge: TextStyle(
        color: LotusTokens.darkInkPrimary,
        fontSize: LotusTokens.fontSizeSm,
      ),
      titleLarge: TextStyle(
        color: LotusTokens.darkInkPrimary,
        fontSize: LotusTokens.fontSizeXl,
      ),
    ),
    iconTheme: const IconThemeData(
      color: LotusTokens.darkInkPrimary,
    ),
    listTileTheme: const ListTileThemeData(
      iconColor: LotusTokens.darkInkPrimary,
      textColor: LotusTokens.darkInkPrimary,
    ),
    dividerColor: LotusTokens.darkBorderDefault,
    focusColor: LotusTokens.darkFocusColor,
  );

  static final ThemeData lotusLightTheme = ThemeData(
    useMaterial3: false,
    brightness: Brightness.light,
    fontFamily: 'Brandon',
    colorScheme: const ColorScheme.light(
      primary: LotusTokens.lightAccentPrimary,
      onPrimary: LotusTokens.lightInkOnAccent,
      secondary: LotusTokens.lightSemanticRose,
      onSecondary: LotusTokens.lightInkOnAccent,
      surface: LotusTokens.lightSurfacePaper,
      onSurface: LotusTokens.lightInkPrimary,
      error: LotusTokens.lightSemanticDanger,
      onError: LotusTokens.lightInkOnAccent,
      outline: LotusTokens.lightBorderDefault,
    ),
    scaffoldBackgroundColor: LotusTokens.lightSurfaceBg,
    canvasColor: LotusTokens.lightSurfaceBg,
    cardColor: LotusTokens.lightSurfacePaper,
    dialogTheme: const DialogThemeData(
      backgroundColor: LotusTokens.lightSurfaceElevated,
    ),
    dividerColor: LotusTokens.lightBorderDefault,
    focusColor: LotusTokens.lightFocusColor,
  );

  static const double splashRadius = 24;
  static const double xsHeight = 700;
}
