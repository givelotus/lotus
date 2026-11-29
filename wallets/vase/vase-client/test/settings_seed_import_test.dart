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
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(model.imports, hasLength(1));
  });
}
