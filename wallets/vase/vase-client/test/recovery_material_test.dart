import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/bip39/bip39.dart';
import 'package:lotus_dart/codex32.dart';
import 'package:lotus_dart/nakamoto.dart' show deriveLotusPaymentCodeKeys;
import 'package:lotus_dart/v2.dart' show lotusAccountPath, v2AccountPath;
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/recovery_material.dart';

const words =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
Uint8List random(int n) =>
    Uint8List.fromList(List.generate(n, (i) => (i * 17 + 9) & 255));

void main() {
  test('legacy mnemonic material preserves BIP39 seed bytes', () {
    for (final passphrase in ['', 'TREZOR', ' Secret ', 'é', 'e\u0301']) {
      final actual = walletSeedBytes(words, passphrase);
      expect(actual, Mnemonic().toSeed(words, passphrase));
      actual.fillRange(0, actual.length, 0);
    }
    expect(walletAccountPath(words), v2AccountPath);
  });

  test('BIP39 backups recover the same native Lotus wallet keys', () async {
    final original = await Keys.construct(words, ' Mixed Case ');
    final shares = backupWalletMaterial(
      words,
      ' Mixed Case ',
      randomBytes: random,
    );
    final restored = await Keys.construct(materialFromShares(shares));
    expect(restored.rootKey.toString(), original.rootKey.toString());
    expect(
      restored.keys.map((key) => key.address.encode()).toList(),
      original.keys.map((key) => key.address.encode()).toList(),
    );
    final originalSeed = walletSeedBytes(words, ' Mixed Case ');
    final restoredSeed = walletSeedBytes(materialFromShares(shares), '');
    final originalPaymentCode = deriveLotusPaymentCodeKeys(originalSeed);
    final restoredPaymentCode = deriveLotusPaymentCodeKeys(restoredSeed);
    try {
      expect(
        restoredPaymentCode.code.scanPublicKey,
        originalPaymentCode.code.scanPublicKey,
      );
      expect(
        restoredPaymentCode.code.spendPublicKey,
        originalPaymentCode.code.spendPublicKey,
      );
    } finally {
      originalSeed.fillRange(0, originalSeed.length, 0);
      restoredSeed.fillRange(0, restoredSeed.length, 0);
      originalPaymentCode.destroy();
      restoredPaymentCode.destroy();
    }
    expect(
      walletSeedBytes(
        materialFromShares(
          backupWalletMaterial(
            materialFromShares(shares),
            '',
            randomBytes: random,
          ),
        ),
        '',
      ),
      walletSeedBytes(words, ' Mixed Case '),
    );
  });

  test('a root restored from shares is the BIP32 seed, as in Vase Web', () {
    final root = Uint8List.fromList(List.generate(32, (i) => i));
    final shares = exportRecoveryShares(
      format: RecoverySecretFormat.root,
      secret: root,
      threshold: 2,
      shareCount: 3,
      randomBytes: random,
    );
    final material = materialFromShares(shares);
    expect(walletSeedBytes(material, ''), root);
    expect(walletAccountPath(material), lotusAccountPath);
    expect(
      recoverFrankBackup(
        backupWalletMaterial(material, '', randomBytes: random),
      ).format,
      RecoverySecretFormat.root,
    );
  });

  test('malformed typed recovery material fails closed', () {
    expect(
      () => walletSeedBytes('vase-frank-root-v1:00', ''),
      throwsFormatException,
    );
  });
}
