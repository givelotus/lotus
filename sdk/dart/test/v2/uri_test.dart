import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

void main() {
  const addr =
      'xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx';

  test('decimal XPI to atoms uses xpiDecimals exactly', () {
    expect(xpiDecimals, 9);
    expect(xpiToAtoms('1'), BigInt.from(1000000000));
    expect(xpiToAtoms('0.000000001'), BigInt.one);
    expect(xpiToAtoms('12.5'), BigInt.from(12500000000));
    expect(xpiToAtoms('1.0000000000'), BigInt.from(1000000000));
    for (final bad in [
      '',
      '-1',
      '1e3',
      '1,5',
      '.',
      '0.0000000001',
      ' 1',
      '0x10',
    ]) {
      expect(() => xpiToAtoms(bad), throwsFormatException, reason: bad);
    }
  });

  test('atoms to decimal XPI and display rounding', () {
    expect(atomsToXpi(BigInt.from(1000000000)), '1');
    expect(atomsToXpi(BigInt.from(1500000001)), '1.500000001');
    expect(atomsToXpi(BigInt.zero), '0');
    expect(formatXpi(BigInt.from(1234567890)), '1.23');
    expect(formatXpi(BigInt.from(1235000000)), '1.24');
    expect(formatXpi(BigInt.from(5000000000)), '5.00');
  });

  test('parse a payment URI with a decimal amount', () {
    final p = parseV2PaymentUri('xpi:$addr?amount=1.25');
    expect(p.address.encode(), addr);
    expect(p.amount, BigInt.from(1250000000));
    expect(parseV2PaymentUri('XPI:${addr.toUpperCase()}').amount, isNull);
    expect(parseV2PaymentUri(addr).address.encode(), addr);
    expect(parseV2PaymentUri('  $addr\n').address.encode(), addr);
  });

  test('payment URI rejects other schemes, networks and amounts', () {
    expect(
      () => parseV2PaymentUri('lotus_16PSJ...'),
      throwsA(isA<V2AddressException>()),
    );
    expect(() => parseV2PaymentUri('bitcoin:$addr'), throwsFormatException);
    expect(
      () => parseV2PaymentUri('xpi:$addr?amount=-1'),
      throwsFormatException,
    );
    expect(
      () => parseV2PaymentUri('xpi:$addr?amount=1&amount=2'),
      throwsFormatException,
    );
    expect(
      () => parseV2PaymentUri('xpi:$addr', network: V2Network.regtest),
      throwsA(isA<V2AddressException>()),
    );
  });

  test('format payment URI', () {
    final a = V2Address.decode(addr);
    expect(v2PaymentUri(a), 'XPI:${addr.toUpperCase()}');
    expect(
      v2PaymentUri(a, amount: BigInt.from(1250000000)),
      'xpi:$addr?amount=1.25',
    );
  });
}
