import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:vase/features/passwords/password_derivation.dart';
import 'package:vase/features/passwords/password_rules.dart';
import 'package:vase/features/passwords/password_vault.dart';

void main() {
  final seedA = Uint8List.fromList(List<int>.generate(32, (i) => i + 1));
  final seedB = Uint8List.fromList(List<int>.generate(32, (i) => 255 - i));

  group('@lotus/passwords cross-platform parity vectors', () {
    test('derives byte-for-byte identical site passwords and passphrases as TypeScript @lotus/passwords', () {
      final p1 = deriveSitePassword(
        masterSeed: seedA,
        origin: 'https://GitHub.com/login',
        username: '  alice@example.com  ',
        counter: 1,
      );
      final p2 = deriveSitePassword(
        masterSeed: seedA,
        origin: 'github.com',
        username: 'alice@example.com',
        counter: 2,
      );
      final phrase = deriveSitePassword(
        masterSeed: seedA,
        origin: 'vault.example',
        username: 'alice',
        counter: 1,
        rules: const PasswordRules(
          mode: 'passphrase',
          wordCount: 5,
          separator: '-',
          capitalize: true,
          includeDigit: true,
        ),
      );

      expect(p1, r'::J+fb#9(I=8gx@5(UKj');
      expect(p2, r'oqZ9E1Ngy$c_f-A?b7|f');
      expect(phrase, 'Bounty-Crocus-Honey-Jade-Badge2');
    });

    test('encryptRecipeVault / decryptRecipeVault matches TypeScript @lotus/passwords AES-256-GCM ciphertext', () {
      const recipe = PasswordRecipe(
        origin: 'github.com',
        username: 'alice@example.com',
        counter: 1,
        updatedAt: '2026-12-08T00:00:00.000Z',
      );
      final iv = Uint8List.fromList(List<int>.generate(12, (i) => i + 1));
      final vault = encryptRecipeVault(seedA, <PasswordRecipe>[recipe], iv: iv);

      expect(vault.version, 1);
      expect(vault.domain, passwordRecipesDomain);
      expect(vault.alg, 'AES-256-GCM');
      expect(vault.iv, 'AQIDBAUGBwgJCgsM');
      expect(
        vault.ciphertext,
        'Q4m7epIlHikiVKZwEsFY40xw8bl_qxwwJGnl32EydJGN49tbOFybXNPc-VGdLWCfPnW7TqSdERPISlvtDjq1_i7vC4r7W5EeoPCRo4u9AaF4ygYAemQu7AtPohlkFCs8g1eGNsvvCUBIHzeBAatrdnw-d6DIq5ZUmvaR9V8-NCmdXBmihiR3MXeDPtlfj_Ow4VwZ',
      );

      final decrypted = decryptRecipeVault(seedA, vault);
      expect(decrypted.length, 1);
      expect(decrypted.first.origin, 'github.com');
      expect(decrypted.first.username, 'alice@example.com');
      expect(decrypted.first.counter, 1);

      // Wrong seed must fail AES-GCM authentication
      expect(() => decryptRecipeVault(seedB, vault), throwsA(anything));
    });
  });

  group('Apple password rules & recipe vault invariants', () {
    test('parses Apple password-rules.json syntax and resolves curated subdomains', () {
      final parsed = parseApplePasswordRules(
        'minlength: 8; maxlength: 16; required: upper; required: lower; required: digit; required: [-_!@#]; max-consecutive: 2;',
      );
      expect(parsed.minLength, 8);
      expect(parsed.maxLength, 16);
      expect(parsed.maxConsecutive, 2);

      final chase = getDefaultSiteRules('https://secure.chase.com/web/auth');
      expect(chase.maxLength, 32);

      final unknown = getDefaultSiteRules('unknown.example');
      expect(unknown.length, 20);
    });

    test('forbids raw password field in recipes and rotates counter immutably', () {
      expect(
        () => PasswordRecipe.fromJson(<String, dynamic>{
          'origin': 'example.com',
          'username': 'alice',
          'counter': 1,
          'password': 'secret',
          'updatedAt': '2026-12-08T00:00:00.000Z',
        }),
        throwsFormatException,
      );

      const original = PasswordRecipe(
        origin: 'example.com',
        username: 'alice',
        counter: 1,
        updatedAt: '2026-12-08T00:00:00.000Z',
      );
      final rotated = original.rotateCounter('2026-12-08T01:00:00.000Z');
      expect(original.counter, 1);
      expect(rotated.counter, 2);
      expect(rotated.updatedAt, '2026-12-08T01:00:00.000Z');
    });
  });
}
