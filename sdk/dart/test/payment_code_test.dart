import 'dart:typed_data';
import 'dart:convert';

import 'package:lotus_dart/nakamoto.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:test/test.dart';

Uint8List bytes(String hex) => Uint8List.fromList(HEX.decode(hex));
String hex(List<int> data) => HEX.encode(data).toLowerCase();

void main() {
  test('BLAKE3 empty, short and multi-block single-chunk vectors', () {
    expect(
      hex(blake3Hash(Uint8List(0))),
      'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262',
    );
    expect(
      hex(blake3Hash(Uint8List.fromList('abc'.codeUnits))),
      '6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85',
    );
    expect(
      hex(blake3Hash(Uint8List.fromList(List.generate(129, (i) => i)))),
      '683aaae9f3c5ba37eaaf072aed0f9e30bac0865137bae68b1fde4ca2aebdcb12',
    );
  });

  test('payment-code BIP32 derivation matches the TypeScript vector', () {
    final seed = Uint8List(32)..[31] = 0x29;
    final keys = deriveLotusPaymentCodeKeys(seed);
    expect(
      hex(keys.code.scanPublicKey),
      '3ed7ed9b6c0be727d2cb89ac730e1321cb4245f76c2ee137ef105928667386e1',
    );
    expect(
      hex(keys.code.spendPublicKey),
      '91effef81f471ddc8bcc4235899dc725f33279027fd45f4d4ad83adb66ace573',
    );
  });

  test('selector-2 payment-code address round-trips and is not spendable', () {
    final chain = LotusPaymentCodeNetwork.testnet;
    final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
    final address = encodeLotusPaymentCodeAddress(chain, keys.code);
    expect(address, startsWith('txpi1'));
    expect(address.length, 118); // txpi + separator + selector/payload/checksum
    final decoded = decodeLotusPaymentCodeAddress(chain, address);
    expect(hex(decoded.scanPublicKey), hex(keys.code.scanPublicKey));
    expect(hex(decoded.spendPublicKey), hex(keys.code.spendPublicKey));
  });

  test(
    'notification marker is network-bound, recognition tag is ECDH-bound',
    () {
      final binding = LotusPaymentCodeBinding.forNetwork(
        LotusPaymentCodeNetwork.regtest,
      );
      final other = LotusPaymentCodeBinding(
        chainId: binding.chainId,
        genesis:
            '2222222222222222222222222222222222222222222222222222222222222222',
      );
      expect(
        lotusPaymentCodeNotificationMarker(binding),
        isNot(lotusPaymentCodeNotificationMarker(other)),
      );
      final shared = curveEcdh(
        bytes('00' * 31 + '03'),
        bytes(
          '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        ),
      );
      expect(
        lotusPaymentCodeRecognitionTag(binding, shared),
        isNot(lotusPaymentCodeRecognitionTag(other, shared)),
      );
    },
  );

  test(
    'sender and receiver derive the same destination; wrong tag is ignored',
    () {
      final chain = LotusPaymentCodeNetwork.testnet;
      final binding = LotusPaymentCodeBinding.forNetwork(
        LotusPaymentCodeNetwork.testnet,
      );
      final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
      final sender = createLotusPaymentCodePayment(
        chain,
        binding,
        keys.code,
        bytes('00' * 31 + '07'),
      );
      final receiver = recoverLotusPaymentCodeNotification(
        chain,
        binding,
        keys,
        sender.ephemeralPublicKey,
        sender.recognitionTag,
      );
      expect(receiver, isNotNull);
      expect(hex(receiver!.destinationKey), hex(sender.destinationKey));
      expect(hex(receiver.destinationRoot), hex(sender.destinationRoot));
      expect(receiver.destinationAddress, sender.destinationAddress);
      expect(receiver.destinationSecret, isNotNull);
      expect(
        ChainKey.fromBytes(receiver.destinationSecret!).publicKey.sublist(1),
        receiver.destinationKey,
      );
      receiver.destroy();
      expect(receiver.destinationSecret, everyElement(0));
      expect(
        recoverLotusPaymentCodeNotification(
          chain,
          binding,
          keys,
          sender.ephemeralPublicKey,
          Uint8List(32),
        ),
        isNull,
      );
    },
  );

  test(
    'matches the cross-language notification and one-time output vector',
    () {
      final chain = LotusPaymentCodeNetwork.regtest;
      final binding = LotusPaymentCodeBinding.forNetwork(
        LotusPaymentCodeNetwork.regtest,
      );
      final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
      final sender = createLotusPaymentCodePayment(
        chain,
        binding,
        keys.code,
        bytes('00' * 31 + '07'),
      );
      expect(
        hex(lotusPaymentCodeNotificationMarker(binding)),
        '81640b27c1a6821bd257c0dcd90553f58672e70bf374524d2f9e9d92049f3f93',
      );
      expect(
        hex(sender.ephemeralPublicKey),
        '5cbdf0646e5db4eaa398f365f2ea7a0e3d419b7e0330e39ce92bddedcac4f9bc',
      );
      expect(
        hex(sender.recognitionTag),
        '21b2f58f601b6bacf931297f6fc3fa38912e30aa127a88c37979e5f495bbe313',
      );
      expect(
        hex(sender.destinationKey),
        '94d424ea793de0b39cd2d781d85b990146a68200ae9cef62a3ca18be51a4d1f6',
      );
      expect(
        hex(sender.destinationRoot),
        '27769988261862e865fda444269a1a5365b29197a478215ae880f69886592f14',
      );
      expect(
        sender.destinationAddress,
        'rxpi1p06aruz95a6xznk4xvqxe2e3s6zyrnescgsnjar7xj68wh3l0q5asl24ag3t6',
      );
    },
  );

  test('rejects a binding that does not match the selected Lotus chain', () {
    final wrongNetwork = LotusPaymentCodeBinding(
      chainId: LotusPaymentCodeNetwork.regtest.chainId,
      genesis: List.filled(32, '11').join(),
    );
    expect(
      () => createLotusPaymentCodePayment(
        LotusPaymentCodeNetwork.regtest,
        wrongNetwork,
        deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29).code,
        bytes('00' * 31 + '07'),
      ),
      throwsA(isA<FormatException>()),
    );
  });

  test(
    'Chronik recovery pages and pins both indexed queries to a snapshot',
    () async {
      final chain = LotusPaymentCodeNetwork.testnet;
      final binding = LotusPaymentCodeBinding.forNetwork(
        LotusPaymentCodeNetwork.testnet,
      );
      final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
      final sender = createLotusPaymentCodePayment(
        chain,
        binding,
        keys.code,
        bytes('00' * 31 + '07'),
      );
      final marker = hex(lotusPaymentCodeNotificationMarker(binding));
      var notificationPage = 0;
      final calls = <http.Request>[];
      final client = MockClient((request) async {
        calls.add(request);
        if (request.method == 'GET') {
          return http.Response(
            jsonEncode({
              'ready': true,
              'binding': {
                'chain_id': binding.chainId,
                'genesis': binding.genesis,
              },
              'capabilities': {'branches': true, 'outputs': true},
            }),
            200,
          );
        }
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        final branches = (body['any_branch'] as List).cast<String>();
        if (branches.single == marker) {
          notificationPage++;
          expect(body['include_burn'], isTrue);
          if (notificationPage == 1) {
            expect(request.url.queryParameters, isEmpty);
            return http.Response(
              jsonEncode({
                'snapshot_token': 'snapshot-a',
                'data': {
                  'items': [],
                  'exhausted': false,
                  'next_cursor': 'cursor-a',
                },
              }),
              200,
            );
          }
          expect(request.url.queryParameters['snapshot_token'], 'snapshot-a');
          expect(body['cursor'], 'cursor-a');
          return http.Response(
            jsonEncode({
              'snapshot_token': 'snapshot-a',
              'data': {
                'items': [
                  {
                    'outpoint': {'txid': '01' * 32, 'out_idx': 0},
                    'record': {
                      'is_burn': true,
                      'txid': '01' * 32,
                      'out_idx': 0,
                      'branches': [
                        marker,
                        hex(sender.ephemeralPublicKey),
                        hex(sender.recognitionTag),
                      ],
                    },
                  },
                ],
                'exhausted': true,
                'next_cursor': null,
              },
            }),
            200,
          );
        }
        expect(body['include_burn'], isFalse);
        expect(request.url.queryParameters['snapshot_token'], 'snapshot-a');
        expect(branches, [hex(sender.destinationRoot)]);
        return http.Response(
          jsonEncode({
            'snapshot_token': 'snapshot-a',
            'data': {
              'items': [
                {
                  'outpoint': {'txid': '01' * 32, 'out_idx': 1},
                  'record': {'is_burn': false, 'branches': branches},
                },
              ],
              'exhausted': true,
              'next_cursor': null,
            },
          }),
          200,
        );
      });

      final result = await fetchLotusPaymentCodeRecovery(
        'https://chronik.example',
        chain,
        binding,
        keys,
        client: client,
        knownNotificationOutpoints: ['${'01' * 32}:0'],
      );
      expect(calls.map((request) => request.method), ['GET', 'POST', 'POST']);
      expect(result.snapshotToken, 'snapshot-a');
      expect(result.notifications, hasLength(1));
      expect(result.targets, hasLength(1));
      expect(result.targets.single.notificationOutpoint, '${'01' * 32}:0');
      expect(result.activeNotificationOutpoints, ['${'01' * 32}:0']);
      // Cached notifications still yield their one-time spend key for the
      // wallet's snapshot-pinned UTXO query, but do not refetch output history.
      expect(result.targets.single.destinationSecret, isNotNull);
      expect(result.outputs, isEmpty);
    },
  );
}

Uint8List curveEcdh(Uint8List secret, Uint8List publicKey) =>
    ecdh(secret, publicKey);
