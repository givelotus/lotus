import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/settings/recovery_page.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/wallet/recovery_material.dart';

const legacyWords =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

Uint8List random(int n) =>
    Uint8List.fromList(List.generate(n, (i) => (i * 13 + 9) & 255));

class BackupWallet extends WalletModel {
  BackupWallet() : super(null, initialize: false);
  final imports = <({String material, String passphrase})>[];
  @override
  String get seed => legacyWords;
  @override
  String get password => 'Secret';
  @override
  bool get initialized => true;
  @override
  Future<void> setSeed(String value, {String password = ''}) async {
    imports.add((material: value, passphrase: password));
  }
}

Future<BackupWallet> mount(WidgetTester tester, {bool restore = true}) async {
  final wallet = BackupWallet();
  addTearDown(wallet.dispose);
  tester.view.physicalSize = const Size(800, 1600);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ChangeNotifierProvider<WalletModel>.value(
      value: wallet,
      child: MaterialApp(home: RecoveryPage(initialRestore: restore)),
    ),
  );
  return wallet;
}

void main() {
  testWidgets(
    'single Lotus Recovery Code shows live valid checksum and restores exact wallet seed',
    (tester) async {
      final wallet = await mount(tester);
      final code = encodeWalletRecoveryCode(legacyWords, 'Secret');
      expect(code.startsWith('ms10vase'), isTrue);

      await tester.enterText(
        find.byKey(const ValueKey('recovery-input')),
        code,
      );
      await tester.pumpAndSettle();

      expect(find.text('Valid Recovery Code'), findsOneWidget);
      await tester.tap(find.widgetWithText(FilledButton, 'Restore'));
      await tester.pumpAndSettle();
      expect(wallet.imports, isEmpty);

      await tester.tap(find.widgetWithText(FilledButton, 'Restore wallet'));
      await tester.pumpAndSettle();
      expect(wallet.imports.single.passphrase, '');
      expect(
        walletSeedBytes(wallet.imports.single.material, ''),
        walletSeedBytes(legacyWords, 'Secret'),
      );
    },
  );

  testWidgets('auto-detects arbitrary non-preset threshold (4-of-9), shows live progress, and restores', (
    tester,
  ) async {
    final wallet = await mount(tester);
    final shares = encodeWalletRecoveryShares(
      legacyWords,
      'Secret',
      threshold: 4,
      shareCount: 9,
      identifier: 'acde',
      randomBytes: random,
    );

    // 1 of 4 entered -> live progress shows ID abcd
    await tester.enterText(
      find.byKey(const ValueKey('recovery-input')),
      shares[0],
    );
    await tester.pumpAndSettle();
    expect(find.text('1 of 4 shares entered (ID acde)'), findsOneWidget);

    // 4 of 4 entered -> ready to restore
    await tester.enterText(
      find.byKey(const ValueKey('recovery-input')),
      '${shares[0]}\n${shares[3]}\n${shares[6]}\n${shares[8]}',
    );
    await tester.pumpAndSettle();
    expect(find.text('4 of 4 shares ready (ID acde)'), findsOneWidget);

    await tester.tap(find.widgetWithText(FilledButton, 'Restore'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Restore wallet'));
    await tester.pumpAndSettle();
    expect(wallet.imports.single.passphrase, '');
    expect(
      walletSeedBytes(wallet.imports.single.material, ''),
      walletSeedBytes(legacyWords, 'Secret'),
    );
  });

  testWidgets('invalid or incomplete shares cannot replace the wallet', (
    tester,
  ) async {
    final wallet = await mount(tester);
    final share = encodeWalletRecoveryShares(
      legacyWords,
      '',
      threshold: 2,
      shareCount: 3,
      randomBytes: random,
    ).first;
    await tester.enterText(find.byKey(const ValueKey('recovery-input')), share);
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('checksum-status')), findsOneWidget);

    await tester.tap(find.widgetWithText(FilledButton, 'Restore'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('recovery-error')), findsOneWidget);
    expect(find.text('Replace this wallet?'), findsNothing);
    expect(wallet.imports, isEmpty);
  });

  testWidgets('canceling restoration does not commit keys', (tester) async {
    final wallet = await mount(tester);
    final code = encodeWalletRecoveryCode(legacyWords, 'Secret');
    await tester.enterText(find.byKey(const ValueKey('recovery-input')), code);
    await tester.tap(find.widgetWithText(FilledButton, 'Restore'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(TextButton, 'Cancel'));
    await tester.pumpAndSettle();
    expect(wallet.imports, isEmpty);
  });

  testWidgets(
    'backup reveals Lotus Recovery Code on demand, generates Recovery Shares, and verifies them',
    (tester) async {
      final wallet = await mount(tester, restore: false);
      expect(find.byKey(const ValueKey('lotus-recovery-code')), findsNothing);
      expect(find.textContaining('BIP39'), findsNothing);

      await tester.tap(find.byKey(const ValueKey('reveal-recovery-code')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('lotus-recovery-code')), findsOneWidget);

      // Tap-to-cycle clicker pill rolls through 2 of 3 -> 3 of 5 -> 5 of 7 -> 6 of 10 -> 2 of 3
      final cyclePill = find.byKey(const ValueKey('scheme-cycle-pill'));
      expect(find.text('2 of 3'), findsOneWidget);
      await tester.tap(cyclePill);
      await tester.pumpAndSettle();
      expect(find.text('3 of 5'), findsOneWidget);
      await tester.tap(cyclePill);
      await tester.pumpAndSettle();
      expect(find.text('5 of 7'), findsOneWidget);
      await tester.tap(cyclePill);
      await tester.pumpAndSettle();
      expect(find.text('6 of 10'), findsOneWidget);
      await tester.tap(cyclePill);
      await tester.pumpAndSettle();
      expect(find.text('2 of 3'), findsOneWidget);

      await tester.tap(
        find.widgetWithText(FilledButton, 'Generate recovery shares'),
      );
      await tester.pumpAndSettle();
      expect(find.text('Share 1 of 3'), findsOneWidget);
      expect(find.text('Share 3 of 3'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('verify-backup-btn')));
      await tester.pumpAndSettle();
      final shares = encodeWalletRecoveryShares(
        legacyWords,
        'Secret',
        threshold: 2,
        shareCount: 3,
        randomBytes: random,
      );
      await tester.enterText(
        find.byKey(const ValueKey('verify-shares')),
        '${shares[0]}\n${shares[1]}',
      );
      await tester.tap(find.widgetWithText(TextButton, 'Verify'));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('backup-verified')), findsOneWidget);
      expect(wallet.imports, isEmpty);
    },
  );

  testWidgets(
    'Test my backup is always visible without generating shares and verifies single Recovery Code non-destructively',
    (tester) async {
      final wallet = await mount(tester, restore: false);
      final verifyBtn = find.byKey(const ValueKey('verify-backup-btn'));
      expect(verifyBtn, findsOneWidget);
      expect(find.text('Test my backup'), findsOneWidget);

      await tester.tap(verifyBtn);
      await tester.pumpAndSettle();
      expect(find.text('Verify Recovery Code'), findsOneWidget);

      // Mismatched code shows generalized error and does not mutate wallet.
      final wrongCode = encodeWalletRecoveryCode(legacyWords, 'Different');
      await tester.enterText(
        find.byKey(const ValueKey('verify-shares')),
        wrongCode,
      );
      await tester.tap(find.widgetWithText(TextButton, 'Verify'));
      await tester.pumpAndSettle();
      expect(
        find.text('Recovery Code or Recovery Shares do not match this wallet'),
        findsOneWidget,
      );
      expect(find.byKey(const ValueKey('backup-verified')), findsNothing);

      // Matching single Recovery Code succeeds without generating shares.
      final code = encodeWalletRecoveryCode(legacyWords, 'Secret');
      await tester.enterText(
        find.byKey(const ValueKey('verify-shares')),
        code,
      );
      await tester.tap(find.widgetWithText(TextButton, 'Verify'));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('backup-verified')), findsOneWidget);
      expect(wallet.imports, isEmpty);
    },
  );

  testWidgets('backgrounding clears revealed code, shares, and import input', (
    tester,
  ) async {
    await mount(tester, restore: false);
    await tester.tap(find.byKey(const ValueKey('reveal-recovery-code')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('lotus-recovery-code')), findsOneWidget);

    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('lotus-recovery-code')), findsNothing);

    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.tap(find.text('Restore'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('recovery-input')),
      'ms10vase',
    );
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await tester.pumpAndSettle();
    final input = tester.widget<TextField>(
      find.byKey(const ValueKey('recovery-input')),
    );
    expect(input.controller!.text, '');
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
  });
}
