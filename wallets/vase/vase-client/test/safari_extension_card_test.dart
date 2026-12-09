import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/settings/safari_extension_card.dart';

void main() {
  group('SafariExtensionCard', () {
    testWidgets('renders optional iOS Safari extension copy and path in dark theme', (
      tester,
    ) async {
      var tapped = false;
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: Scaffold(
            body: Padding(
              padding: const EdgeInsets.all(16),
              child: SafariExtensionCard(
                onOpenSetupGuide: () => tapped = true,
              ),
            ),
          ),
        ),
      );

      expect(find.byKey(const Key('safari_extension_card')), findsOneWidget);
      expect(find.text('Vase for Safari'), findsOneWidget);
      expect(find.text('Optional'), findsOneWidget);
      expect(
        find.text('In-browser Sign in with Vase & Buy with Vase'),
        findsOneWidget,
      );
      expect(
        find.text('Settings → Safari → Extensions → Vase'),
        findsOneWidget,
      );
      expect(find.text('How to Enable in Safari'), findsOneWidget);

      final cardContainer = tester.widget<Container>(
        find.byKey(const Key('safari_extension_card')),
      );
      final decoration = cardContainer.decoration! as BoxDecoration;
      expect(decoration.color, LotusTokens.darkSurfacePaper);

      await tester.tap(find.byKey(const Key('safari_extension_setup_button')));
      await tester.pump();
      expect(tapped, isTrue);
    });

    testWidgets('shows Enabled badge and default setup bottom sheet when tapped', (
      tester,
    ) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusLightTheme,
          home: const Scaffold(
            body: Padding(
              padding: EdgeInsets.all(16),
              child: SafariExtensionCard(isEnabled: true),
            ),
          ),
        ),
      );

      expect(find.text('Enabled'), findsOneWidget);
      expect(find.text('Manage Safari Extension'), findsOneWidget);

      final cardContainer = tester.widget<Container>(
        find.byKey(const Key('safari_extension_card')),
      );
      final decoration = cardContainer.decoration! as BoxDecoration;
      expect(decoration.color, LotusTokens.lightSurfacePaper);

      await tester.tap(find.byKey(const Key('safari_extension_setup_button')));
      await tester.pumpAndSettle();

      expect(find.text('Enable Vase for Safari'), findsOneWidget);
      for (final step in SafariExtensionCard.setupSteps) {
        expect(find.text(step), findsOneWidget);
      }
    });
  });

  group('iOS Safari Web Extension scaffold', () {
    test('Info.plist, entitlements, Swift handler, and bundler script satisfy security invariants', () {
      final infoPlist = File('ios/VaseSafariExtension/Info.plist');
      final entitlements = File(
        'ios/VaseSafariExtension/VaseSafariExtension.entitlements',
      );
      final handler = File(
        'ios/VaseSafariExtension/SafariWebExtensionHandler.swift',
      );
      final bundler = File('../tool/bundle-safari-extension.sh');

      expect(infoPlist.existsSync(), isTrue);
      expect(entitlements.existsSync(), isTrue);
      expect(handler.existsSync(), isTrue);
      expect(bundler.existsSync(), isTrue);

      final plistText = infoPlist.readAsStringSync();
      expect(plistText, contains('com.apple.Safari.web-extension'));
      expect(plistText, contains('SafariWebExtensionHandler'));

      final entText = entitlements.readAsStringSync();
      expect(entText, contains('com.apple.security.application-groups'));
      expect(entText, contains('group.net.lotus.vase'));
      expect(entText, contains('keychain-access-groups'));

      final handlerText = handler.readAsStringSync();
      expect(handlerText, contains('group.net.lotus.vase'));
      expect(handlerText, contains('browser-connect/1'));
      expect(handlerText, contains('wallet_authenticate'));
      expect(handlerText, contains('wallet_fulfillIntent'));
      expect(handlerText, contains('SecItemCopyMatching'));

      final bundlerText = bundler.readAsStringSync();
      expect(bundlerText, contains('VITE_VASE_ENABLE_MINING=0'));
      expect(bundlerText, contains('BrowserPoolMiner'));
      expect(bundlerText, contains('/mining/pool'));
      expect(bundlerText, contains('blake3.wgsl'));

      for (final text in [plistText, entText, handlerText, bundlerText]) {
        expect(text.toLowerCase(), isNot(contains('lotus-v2')));
      }
    });
  });
}
