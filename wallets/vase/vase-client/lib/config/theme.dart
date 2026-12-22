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
    appBarTheme: const AppBarTheme(
      backgroundColor: LotusTokens.darkSurfaceBg,
      foregroundColor: LotusTokens.darkInkPrimary,
      elevation: 0,
      centerTitle: true,
      titleTextStyle: TextStyle(
        fontFamily: 'Brandon',
        color: LotusTokens.darkInkPrimary,
        fontSize: LotusTokens.fontSizeLg,
        fontWeight: FontWeight.w700,
        letterSpacing: 0.2,
      ),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: LotusTokens.darkSurfaceElevated,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(LotusTokens.radiusXl),
        side: const BorderSide(color: LotusTokens.darkBorderDefault),
      ),
    ),
    bottomSheetTheme: const BottomSheetThemeData(
      backgroundColor: LotusTokens.darkSurfacePaper,
      modalBackgroundColor: LotusTokens.darkSurfacePaper,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(
          top: Radius.circular(LotusTokens.radiusXl),
        ),
      ),
    ),
    snackBarTheme: SnackBarThemeData(
      backgroundColor: LotusTokens.darkSurfaceElevated,
      contentTextStyle: const TextStyle(
        fontFamily: 'Brandon',
        color: LotusTokens.darkInkPrimary,
        fontSize: LotusTokens.fontSizeSm,
        fontWeight: FontWeight.w500,
      ),
      behavior: SnackBarBehavior.floating,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(LotusTokens.radiusLg),
        side: const BorderSide(color: LotusTokens.darkBorderDefault),
      ),
    ),
    elevatedButtonTheme: ElevatedButtonThemeData(
      style: ElevatedButton.styleFrom(
        elevation: 0,
        backgroundColor: LotusTokens.darkAccentPrimary,
        foregroundColor: LotusTokens.darkInkOnAccent,
        minimumSize: const Size(48, 48),
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
        shape: const StadiumBorder(),
        textStyle: const TextStyle(
          fontFamily: 'Brandon',
          fontSize: LotusTokens.fontSizeBase,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.2,
        ),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: LotusTokens.darkInkPrimary,
        minimumSize: const Size(48, 48),
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
        side: const BorderSide(color: LotusTokens.darkBorderStrong),
        shape: const StadiumBorder(),
        textStyle: const TextStyle(
          fontFamily: 'Brandon',
          fontSize: LotusTokens.fontSizeBase,
          fontWeight: FontWeight.w600,
        ),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        foregroundColor: LotusTokens.darkAccentPrimary,
        minimumSize: const Size(44, 44),
        textStyle: const TextStyle(
          fontFamily: 'Brandon',
          fontWeight: FontWeight.w600,
        ),
      ),
    ),
    textTheme: const TextTheme(
      displayLarge: TextStyle(
        color: LotusTokens.darkInkPrimary,
        fontSize: LotusTokens.fontSizeX3xl,
        fontWeight: FontWeight.w800,
        letterSpacing: -0.5,
      ),
      headlineMedium: TextStyle(
        color: LotusTokens.darkInkPrimary,
        fontSize: LotusTokens.fontSizeX2xl,
        fontWeight: FontWeight.w700,
      ),
      titleLarge: TextStyle(
        color: LotusTokens.darkInkPrimary,
        fontSize: LotusTokens.fontSizeXl,
        fontWeight: FontWeight.w700,
      ),
      titleMedium: TextStyle(
        color: LotusTokens.darkInkPrimary,
        fontSize: LotusTokens.fontSizeLg,
        fontWeight: FontWeight.w600,
      ),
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
        fontWeight: FontWeight.w700,
      ),
    ),
    iconTheme: const IconThemeData(color: LotusTokens.darkInkPrimary),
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
    dialogTheme: DialogThemeData(
      backgroundColor: LotusTokens.lightSurfaceElevated,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(LotusTokens.radiusXl),
      ),
    ),
    elevatedButtonTheme: ElevatedButtonThemeData(
      style: ElevatedButton.styleFrom(
        elevation: 0,
        backgroundColor: LotusTokens.lightAccentPrimary,
        foregroundColor: LotusTokens.lightInkOnAccent,
        minimumSize: const Size(48, 48),
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
        shape: const StadiumBorder(),
      ),
    ),
    dividerColor: LotusTokens.lightBorderDefault,
    focusColor: LotusTokens.lightFocusColor,
  );

  static const double splashRadius = 24;
  static const double xsHeight = 700;
}
