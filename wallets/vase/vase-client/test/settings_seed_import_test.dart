import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:vase/chronik-client/client.dart';
import 'package:vase/features/settings/settings_page.dart';
import 'package:vase/features/wallet/wallet_model.dart';

class _ImportWalletModel extends WalletModel {
  _ImportWalletModel()
    : super(ChronikClient('http://unused.invalid'), initialize: false);

  final imports = <({String mnemonic, String passphrase})>[];

  @override
  void setSeed(String newValue, {String password = ''}) {
    imports.add((mnemonic: newValue, passphrase: password));
  }
}

void main() {
  testWidgets('seed import normalizes the words and preserves the passphrase', (
    tester,
  ) async {
    const mnemonic =
        'abandon abandon abandon abandon abandon abandon '
        'abandon abandon abandon abandon abandon about';
    const passphrase = '  TrÉzOr “fixture”  ';
    final model = _ImportWalletModel();
    addTearDown(model.dispose);
    await tester.pumpWidget(
      ChangeNotifierProvider<WalletModel>.value(
        value: model,
        child: const MaterialApp(home: SettingsPage()),
      ),
    );
    await tester.tap(find.text('Import Seed Phrase'));
    await tester.pumpAndSettle();

    final fields = find.byType(TextField);
    await tester.enterText(fields.at(0), ' ${mnemonic.toUpperCase()} ');
    await tester.enterText(fields.at(1), passphrase);
    expect(model.imports, isEmpty);
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();

    expect(model.imports, [(mnemonic: mnemonic, passphrase: passphrase)]);
    expect(find.text('Enter Seed Phrase'), findsNothing);

    await tester.tap(find.text('Import Seed Phrase'));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('Capitalization and spaces matter'),
      findsOneWidget,
    );
    expect(find.textContaining('Earlier versions of Vase'), findsOneWidget);
    await tester.enterText(fields.at(0), 'invalid fixture words');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(find.text('Enter Seed Phrase'), findsOneWidget);
    expect(model.imports, hasLength(1));

    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(model.imports, hasLength(1));
  });

  testWidgets(
    'mnemonic-first import reaches the passphrase above the keyboard',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 568);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetViewInsets);

      const mnemonic =
          'abandon abandon abandon abandon abandon abandon '
          'abandon abandon abandon abandon abandon about';
      const passphrase = '  TrÉzOr “fixture”  ';
      final model = _ImportWalletModel();
      addTearDown(model.dispose);
      await tester.pumpWidget(
        ChangeNotifierProvider<WalletModel>.value(
          value: model,
          child: const MaterialApp(home: SettingsPage()),
        ),
      );
      await tester.tap(find.text('Import Seed Phrase'));
      await tester.pumpAndSettle();

      final fields = find.byType(TextField);
      final seed = fields.at(0);
      final password = fields.at(1);
      final save = find.widgetWithText(TextButton, 'Save');
      await tester.tap(seed);
      tester.view.viewInsets = const FakeViewPadding(bottom: 310);
      await tester.pumpAndSettle();

      final pastedMnemonic = '\n ${mnemonic.toUpperCase()} \n';
      tester.testTextInput.updateEditingValue(
        TextEditingValue(
          text: pastedMnemonic,
          selection: TextSelection.collapsed(offset: pastedMnemonic.length),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(seed).controller!.text, pastedMnemonic);
      expect(
        tester.testTextInput.setClientArgs?['inputAction'],
        'TextInputAction.next',
      );

      await tester.testTextInput.receiveAction(TextInputAction.next);
      await tester.pumpAndSettle();
      expect(password.hitTestable(), findsOneWidget);
      expect(
        tester
            .widget<EditableText>(
              find.descendant(
                of: password,
                matching: find.byType(EditableText),
              ),
            )
            .focusNode
            .hasFocus,
        isTrue,
      );
      final dialogScroll = find
          .descendant(
            of: find.byType(AlertDialog),
            matching: find.byType(SingleChildScrollView),
          )
          .first;
      final viewport = tester.getRect(dialogScroll);
      final passwordBounds = tester.getRect(password);
      expect(passwordBounds.top, greaterThanOrEqualTo(viewport.top - 1));
      expect(passwordBounds.bottom, lessThanOrEqualTo(viewport.bottom + 1));
      expect(tester.getRect(save).bottom, lessThanOrEqualTo(568 - 310));
      expect(save.hitTestable(), findsOneWidget);

      tester.testTextInput.enterText(passphrase);
      await tester.pumpAndSettle();
      expect(model.imports, isEmpty);
      await tester.tap(save);
      await tester.pumpAndSettle();
      expect(model.imports, [(mnemonic: mnemonic, passphrase: passphrase)]);
      expect(find.text('Enter Seed Phrase'), findsNothing);
    },
  );
}
