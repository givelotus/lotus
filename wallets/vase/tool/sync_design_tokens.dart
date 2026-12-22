#!/usr/bin/env dart
/// Generates `vase-client/lib/config/lotus_tokens.dart` from the canonical
/// `@lotus/ui` design token source at `../../../web/lotus-ui/tokens.json`.
///
/// Usage:
///   dart run tool/sync_design_tokens.dart          # regenerate Dart tokens
///   dart run tool/sync_design_tokens.dart --check  # verify generated file is in sync

import 'dart:convert';
import 'dart:io';

void main(List<String> args) {
  final checkOnly = args.contains('--check');
  final scriptDir = File.fromUri(Platform.script).parent;
  final vaseRoot = scriptDir.parent;
  final tokensFile = File('${vaseRoot.path}/../../web/lotus-ui/tokens.json');
  final outputFile = File('${vaseRoot.path}/vase-client/lib/config/lotus_tokens.dart');

  if (!tokensFile.existsSync()) {
    stderr.writeln('Error: canonical tokens.json not found at ${tokensFile.path}');
    exit(1);
  }

  final raw = jsonDecode(tokensFile.readAsStringSync()) as Map<String, dynamic>;
  final generated = generateDartTokens(raw);

  if (checkOnly) {
    if (!outputFile.existsSync()) {
      stderr.writeln('Error: ${outputFile.path} does not exist. Run sync_design_tokens.dart.');
      exit(1);
    }
    final current = outputFile.readAsStringSync();
    if (current != generated) {
      stderr.writeln(
        'Error: ${outputFile.path} is out of sync with web/lotus-ui/tokens.json.\n'
        'Run `dart run tool/sync_design_tokens.dart` from wallets/vase/ to update it.',
      );
      exit(1);
    }
    stdout.writeln('OK: lotus_tokens.dart is in sync with web/lotus-ui/tokens.json');
    return;
  }

  outputFile.writeAsStringSync(generated);
  stdout.writeln('Wrote ${outputFile.path}');
}

String parseColorToDart(String value) {
  final trimmed = value.trim();
  if (trimmed.startsWith('#')) {
    final hex = trimmed.substring(1);
    if (hex.length == 6) {
      return 'Color(0xFF${hex.toUpperCase()})';
    }
    if (hex.length == 8) {
      final rrggbb = hex.substring(0, 6).toUpperCase();
      final aa = hex.substring(6, 8).toUpperCase();
      return 'Color(0x$aa$rrggbb)';
    }
  }
  final rgbaMatch = RegExp(
    r'^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$',
  ).firstMatch(trimmed);
  if (rgbaMatch != null) {
    final r = int.parse(rgbaMatch.group(1)!);
    final g = int.parse(rgbaMatch.group(2)!);
    final b = int.parse(rgbaMatch.group(3)!);
    final a = (double.parse(rgbaMatch.group(4)!) * 255).round().clamp(0, 255);
    final hex =
        '${a.toRadixString(16).padLeft(2, '0')}'
        '${r.toRadixString(16).padLeft(2, '0')}'
        '${g.toRadixString(16).padLeft(2, '0')}'
        '${b.toRadixString(16).padLeft(2, '0')}';
    return 'Color(0x${hex.toUpperCase()})';
  }
  throw FormatException('Unsupported color token format: "$value"');
}

double parseRemToPx(String value) {
  final trimmed = value.trim();
  if (trimmed.endsWith('rem')) {
    return double.parse(trimmed.substring(0, trimmed.length - 3)) * 16.0;
  }
  if (trimmed.endsWith('px')) {
    return double.parse(trimmed.substring(0, trimmed.length - 2));
  }
  return double.parse(trimmed);
}

String toCamelCase(List<String> parts) {
  final buffer = StringBuffer();
  for (var i = 0; i < parts.length; i++) {
    final part = parts[i];
    if (part.isEmpty) continue;
    if (i == 0) {
      buffer.write(part[0].toLowerCase() + part.substring(1));
    } else {
      buffer.write(part[0].toUpperCase() + part.substring(1));
    }
  }
  return buffer.toString();
}

String generateDartTokens(Map<String, dynamic> tokens) {
  final version = tokens['version'] as String;
  final themes = tokens['themes'] as Map<String, dynamic>;
  final typography = tokens['typography'] as Map<String, dynamic>;
  final spacing = tokens['spacing'] as Map<String, dynamic>;
  final radii = tokens['radii'] as Map<String, dynamic>;

  final out = StringBuffer()
    ..writeln('// GENERATED CODE - DO NOT MODIFY BY HAND.')
    ..writeln('// Source: web/lotus-ui/tokens.json (v$version)')
    ..writeln('// Generator: wallets/vase/tool/sync_design_tokens.dart')
    ..writeln()
    ..writeln("import 'package:flutter/widgets.dart';")
    ..writeln()
    ..writeln('/// Canonical Lotus design tokens synced from `@lotus/ui/tokens.json`.')
    ..writeln('abstract final class LotusTokens {')
    ..writeln("  static const String version = '$version';");

  for (final themeName in ['dark', 'light']) {
    final theme = themes[themeName] as Map<String, dynamic>;
    out.writeln();
    out.writeln('  // ${themeName[0].toUpperCase()}${themeName.substring(1)} theme colors');
    for (final groupName in ['surface', 'ink', 'border', 'accent', 'semantic']) {
      final group = theme[groupName] as Map<String, dynamic>;
      for (final entry in group.entries) {
        final fieldName = toCamelCase([themeName, groupName, entry.key]);
        final dartColor = parseColorToDart(entry.value as String);
        out.writeln('  static const Color $fieldName = $dartColor;');
      }
    }
    final focus = theme['focus'] as Map<String, dynamic>;
    final focusField = toCamelCase([themeName, 'focus', 'color']);
    out.writeln('  static const Color $focusField = ${parseColorToDart(focus['color'] as String)};');
  }

  out.writeln();
  out.writeln('  // Typography scale (logical pixels, 1rem = 16px)');
  final scale = typography['scale'] as Map<String, dynamic>;
  for (final entry in scale.entries) {
    final cleanKey = entry.key.replaceFirstMapped(
      RegExp(r'^(\d)'),
      (m) => 'x${m.group(1)}',
    );
    final fieldName = toCamelCase(['fontSize', cleanKey]);
    final px = parseRemToPx(entry.value as String);
    out.writeln('  static const double $fieldName = $px;');
  }

  out.writeln();
  out.writeln('  // Spacing scale (logical pixels, 1rem = 16px)');
  for (final entry in spacing.entries) {
    final fieldName = 'space${entry.key}';
    final px = parseRemToPx(entry.value as String);
    out.writeln('  static const double $fieldName = $px;');
  }

  out.writeln();
  out.writeln('  // Border radii (logical pixels)');
  for (final entry in radii.entries) {
    final fieldName = toCamelCase(['radius', entry.key]);
    final px = parseRemToPx(entry.value as String);
    out.writeln('  static const double $fieldName = $px;');
  }

  out.writeln('}');
  return out.toString();
}
