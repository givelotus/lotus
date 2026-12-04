import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

void main() {
  const addr =
      'xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx';

  test('decimal XPI to atoms uses xpiDecimals exactly', () {
    expect(xpiDecimals, 6);
    expect(xpiToAtoms('1'), BigInt.from(1000000));
    expect(xpiToAtoms('0.000001'), BigInt.one);
    expect(xpiToAtoms('12.5'), BigInt.from(12500000));
    expect(xpiToAtoms('1.0000000'), BigInt.from(1000000));
    for (final bad in [
      '',
      '-1',
      '1e3',
      '1,5',
      '.',
      '0.0000001',
      ' 1',
      '0x10',
    ]) {
      expect(() => xpiToAtoms(bad), throwsFormatException, reason: bad);
    }
  });

  test('atoms to decimal XPI and display rounding', () {
    expect(atomsToXpi(BigInt.from(1000000)), '1');
    expect(atomsToXpi(BigInt.from(1500001)), '1.500001');
    expect(atomsToXpi(BigInt.zero), '0');
    expect(formatXpi(BigInt.from(1234567)), '1.23');
    expect(formatXpi(BigInt.from(1235000)), '1.24');
    expect(formatXpi(BigInt.from(5000000)), '5.00');
  });

  test('parse a payment URI with a decimal amount', () {
    final p = parseV2PaymentUri('lotus:$addr?amount=1.25');
    expect(p.address.encode(), addr);
    expect(p.amount, BigInt.from(1250000));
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
      () => parseV2PaymentUri('lotus:$addr?amount=-1'),
      throwsFormatException,
    );
    expect(
      () => parseV2PaymentUri('lotus:$addr?amount=1&amount=2'),
      throwsFormatException,
    );
    expect(
      () => parseV2PaymentUri('lotus:$addr', network: V2Network.regtest),
      throwsA(isA<V2AddressException>()),
    );
  });

  test('payment URI rejects ambiguous or non-exact decimal syntax', () {
    for (final suffix in [
      '?amount=0',
      '?amount=1e2',
      '?amount=NaN',
      '?amount=0.0000001',
      '?amount=1.0000000',
      '?amount=%31',
      '?amount=1.',
      '?amount=.5',
      '?amount=1,5',
      '?amount=+1',
      '?amount=',
      '?amount=4611686018427.387905',
      '?amount=1&%61mount=2',
      '?amount=1&Amount=2',
      '?amount=1&req-extra=yes',
      '?amount=1#comment',
      '?amount=1&',
    ]) {
      expect(
        () => parseV2PaymentUri('lotus:$addr$suffix'),
        throwsA(isA<Exception>()),
        reason: suffix,
      );
    }
    expect(
      () => parseV2PaymentUri('lotus://$addr?amount=1'),
      throwsA(isA<V2AddressException>()),
    );
    final maximum = parseV2PaymentUri(
      'lotus:$addr?amount=4611686018427.387904',
    );
    expect(maximum.amount, BigInt.one << 62);
    expect(
      parseV2PaymentUri('lotus:$addr?amount=1.000001&label=Shop').amount,
      BigInt.from(1000001),
    );
  });

  test('format payment URI', () {
    final a = V2Address.decode(addr);
    expect(v2PaymentUri(a), 'lotus:$addr');
    expect(
      v2PaymentUri(a, amount: BigInt.from(1250000)),
      'lotus:$addr?amount=1.25',
    );
  });
}
