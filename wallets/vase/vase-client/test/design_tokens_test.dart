import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vase/config/colors.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/config/theme.dart';

Color _hexToColor(String hex) {
  final clean = hex.replaceFirst('#', '').toUpperCase();
  return Color(int.parse('FF$clean', radix: 16));
}

void main() {
  test('LotusTokens matches canonical web/lotus-ui/tokens.json', () {
    final tokensFile = File('../../../web/lotus-ui/tokens.json');
    expect(tokensFile.existsSync(), isTrue, reason: 'tokens.json should exist');
    final json = jsonDecode(tokensFile.readAsStringSync()) as Map<String, dynamic>;
    final themes = json['themes'] as Map<String, dynamic>;
    final dark = themes['dark'] as Map<String, dynamic>;
    final light = themes['light'] as Map<String, dynamic>;

    expect(LotusTokens.version, json['version']);
    expect(
      LotusTokens.darkSurfaceBg,
      _hexToColor((dark['surface'] as Map<String, dynamic>)['bg'] as String),
    );
    expect(
      LotusTokens.darkSurfacePaper,
      _hexToColor((dark['surface'] as Map<String, dynamic>)['paper'] as String),
    );
    expect(
      LotusTokens.darkAccentPrimary,
      _hexToColor((dark['accent'] as Map<String, dynamic>)['primary'] as String),
    );
    expect(
      LotusTokens.lightAccentPrimary,
      _hexToColor((light['accent'] as Map<String, dynamic>)['primary'] as String),
    );
    expect(
      LotusTokens.lightSurfaceBg,
      _hexToColor((light['surface'] as Map<String, dynamic>)['bg'] as String),
    );
  });

  test('AppColors and AppTheme derive from LotusTokens', () {
    expect(AppColors.bg, LotusTokens.darkSurfaceBg);
    expect(AppColors.surface, LotusTokens.darkSurfacePaper);
    expect(AppColors.lotusPink, LotusTokens.darkAccentPrimary);
    expect(AppColors.lotusPurple3, LotusTokens.lightAccentPrimary);
    expect(AppColors.lotusPurple4, LotusTokens.darkSurfaceBg);
    expect(AppColors.lotusGrey, LotusTokens.darkInkMuted);
    expect(AppColors.lotusRed, LotusTokens.darkSemanticDanger);

    expect(AppTheme.lotusTheme.scaffoldBackgroundColor, LotusTokens.darkSurfaceBg);
    expect(AppTheme.lotusTheme.colorScheme.primary, LotusTokens.darkAccentPrimary);
    expect(AppTheme.lotusTheme.colorScheme.surface, LotusTokens.darkSurfacePaper);
    expect(AppTheme.lotusLightTheme.scaffoldBackgroundColor, LotusTokens.lightSurfaceBg);
    expect(AppTheme.lotusLightTheme.colorScheme.primary, LotusTokens.lightAccentPrimary);
  });
}
