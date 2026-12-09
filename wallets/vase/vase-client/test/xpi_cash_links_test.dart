import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/features/connect/browser_connect.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/utils/payment.dart';

import 'support/v2_fixture.dart';

void main() {

  group('xpi.cash short Universal Links parsing', () {
    test('accepts https://xpi.cash/s and /send identically to wallet.lotus.net/send', () {
      final shortUrl = 'https://xpi.cash/s?to=$fixtureAddress&amount=12.5';
      final longShortHostUrl =
          'https://xpi.cash/send?to=$fixtureAddress&amount=12.5';

      expect(isUniversalSendLink(shortUrl), isTrue);
      expect(isUniversalSendLink(longShortHostUrl), isTrue);

      final parsedShort = parseUniversalSendRequest(
        shortUrl,
        network: V2Network.regtest,
      );
      expect(parsedShort.payment.address, fixtureAddress);
      expect(parsedShort.payment.amount, BigInt.from(12500000));

      final parsedAppLink = parseLotusAppLink(
        shortUrl,
        network: V2Network.regtest,
      );
      expect(parsedAppLink.address, fixtureAddress);
      expect(parsedAppLink.amount, BigInt.from(12500000));

      final parsedLongAppLink = parseLotusAppLink(
        longShortHostUrl,
        network: V2Network.regtest,
      );
      expect(parsedLongAppLink.address, fixtureAddress);
      expect(parsedLongAppLink.amount, BigInt.from(12500000));
    });

    test('accepts https://xpi.cash/a and /auth identically to wallet.lotus.net/auth', () {
      final now = DateTime.utc(2026, 12, 8, 0, 1);
      const query =
          'v=1&action=login'
          '&origin=https%3A%2F%2Flotus.net'
          '&callback=https%3A%2F%2Flotus.net%2Fcb'
          '&nonce=0123456789abcdef0123456789abcdef'
          '&issuedAt=2026-12-08T00%3A00%3A00Z'
          '&expiresAt=2026-12-08T00%3A05%3A00Z';

      for (final link in const [
        'https://xpi.cash/a?$query',
        'https://xpi.cash/auth?$query',
        'https://wallet.lotus.net/auth?$query',
      ]) {
        expect(isBrowserConnectLink(link), isTrue);
        final req = parseBrowserConnectLink(link, now: now);
        expect(req.action, BrowserConnectAction.login);
        expect(req.origin, 'https://lotus.net');
        expect(req.nonce, '0123456789abcdef0123456789abcdef');
      }
    });

    test('accepts https://xpi.cash/p and /pair and enforces zero-secret invariant', () {
      const session = '0123456789abcdef0123456789abcdef';
      const shortPair = 'https://xpi.cash/p?v=1&s=$session';
      const longPair =
          'https://xpi.cash/pair?v=1&scheme=vase-pair:v1&session=$session&bouncer=https%3A%2F%2Fwallet.lotus.net';

      expect(isUniversalPairLink(shortPair), isTrue);
      expect(isUniversalPairLink(longPair), isTrue);

      final parsedShort = parseUniversalPairLink(shortPair);
      expect(parsedShort.sessionId, session);
      expect(parsedShort.bouncerUrl, isNull);

      final parsedLong = parseUniversalPairLink(longPair);
      expect(parsedLong.sessionId, session);
      expect(parsedLong.bouncerUrl, constants.unifiedWalletOrigin);

      // Zero-secret invariant: PIN or secret parameter must be rejected.
      expect(
        () => parseUniversalPairLink('https://xpi.cash/p?v=1&s=$session&p=123456'),
        throwsA(isA<BrowserConnectException>()),
      );
    });
  });

  group('xpi.cash short Universal Links QR generation', () {
    test('buildShortUniversalSendUrl generates compact xpi.cash/s URLs that round-trip', () {
      final bare = buildShortUniversalSendUrl(to: fixtureAddress);
      expect(bare, 'https://xpi.cash/s?to=$fixtureAddress');
      expect(isUniversalSendLink(bare), isTrue);
      final parsedBare = parseUniversalSendRequest(
        bare,
        network: V2Network.regtest,
      );
      expect(parsedBare.payment.address, fixtureAddress);
      expect(parsedBare.payment.amount, BigInt.zero);

      final withAmount = buildShortUniversalSendUrl(
        to: fixtureAddress,
        amountAtoms: BigInt.from(5000000),
        memo: 'Lunch',
      );
      final uri = Uri.parse(withAmount);
      expect(uri.origin, 'https://xpi.cash');
      expect(uri.path, '/s');
      expect(uri.queryParameters['to'], fixtureAddress);
      expect(uri.queryParameters['amount'], '5');
      expect(uri.queryParameters['memo'], 'Lunch');

      final shareFallback = buildShareablePaymentRequestUrl(
        to: fixtureAddress,
        amountAtoms: BigInt.from(5000000),
        memo: 'Lunch',
      );
      expect(shareFallback, withAmount);
    });

    test('buildShortUniversalPairUrl generates zero-secret xpi.cash/p URLs that round-trip', () {
      const session = 'abcdef0123456789abcdef0123456789';
      final defaultBouncer = buildShortUniversalPairUrl(
        sessionId: session,
        bouncerUrl: constants.unifiedWalletOrigin,
      );
      expect(defaultBouncer, 'https://xpi.cash/p?v=1&s=$session');
      final parsedDefault = parseUniversalPairLink(defaultBouncer);
      expect(parsedDefault.sessionId, session);
      expect(parsedDefault.bouncerUrl, isNull);

      final customBouncer = buildShortUniversalPairUrl(
        sessionId: session,
        bouncerUrl: 'https://relay.example.com/',
      );
      final parsedCustom = parseUniversalPairLink(customBouncer);
      expect(parsedCustom.sessionId, session);
      expect(parsedCustom.bouncerUrl, 'https://relay.example.com');
    });
  });
}
