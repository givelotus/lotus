import 'dart:typed_data';

import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/nakamoto.dart';
import 'package:lotus_dart/v2.dart'
    show LotusCommitmentDomain, LotusWalletProfile, V2Network;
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

  test('selector-2 payment-code address round-trips and matches canonical TS vectors', () {
    final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
    const mainnet = LotusPaymentCodeNetwork(
      protocolId: 'lotus-v2-mainnet',
      chainId:
          '0000000000000000000000000000000000000000000000000000000000000000',
      genesisHash:
          '0000000000000000000000000000000000000000000000000000000000000000',
      hrp: 'xpi',
      checksumConstantHex: 'b70061479e',
    );

    final mainnetAddress = encodeLotusPaymentCodeAddress(mainnet, keys.code);
    expect(mainnetAddress.length, 116); // xpi1 (4) + 112-symbol body
    expect(
      mainnetAddress,
      'xpi1z8mt7mxmvp0nj05kt3xk8xrsny895y30hdshwzdl0zpvjsennsmserml7lq05w8wu30xyydvfnhrjtuej0yp8l4zlf49dswkmv6kw2ucndwj2vw3',
    );

    final testnetAddress = encodeLotusPaymentCodeAddress(
      LotusPaymentCodeNetwork.testnet,
      keys.code,
    );
    expect(testnetAddress, startsWith('txpi1'));
    expect(testnetAddress.length, 117); // txpi1 (5) + 112-symbol body
    expect(
      testnetAddress,
      'txpi1z8mt7mxmvp0nj05kt3xk8xrsny895y30hdshwzdl0zpvjsennsmserml7lq05w8wu30xyydvfnhrjtuej0yp8l4zlf49dswkmv6kw2ucsxr5kcr6',
    );

    final regtestAddress = encodeLotusPaymentCodeAddress(
      LotusPaymentCodeNetwork.regtest,
      keys.code,
    );
    expect(regtestAddress.length, 117); // rxpi1 (5) + 112-symbol body
    expect(
      regtestAddress,
      'rxpi1z8mt7mxmvp0nj05kt3xk8xrsny895y30hdshwzdl0zpvjsennsmserml7lq05w8wu30xyydvfnhrjtuej0yp8l4zlf49dswkmv6kw2uc45hlq2ev',
    );

    final decoded = decodeLotusPaymentCodeAddress(
      LotusPaymentCodeNetwork.testnet,
      testnetAddress,
    );
    expect(hex(decoded.scanPublicKey), hex(keys.code.scanPublicKey));
    expect(hex(decoded.spendPublicKey), hex(keys.code.spendPublicKey));
  });

  test('P1-1: rejects 113-symbol body (104 payload symbols) and nonzero padding bits', () {
    const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
    BigInt polymod40(List<int> values) {
      const generators = [
        0x98f2bc8e61,
        0x79b76d99e2,
        0xf33e5fb3c4,
        0xae2eabe2a8,
        0x1e4f43e470,
      ];
      var checksum = BigInt.one;
      for (final value in values) {
        final top = checksum >> 35;
        checksum =
            ((checksum & BigInt.parse('07ffffffff', radix: 16)) << 5) ^
            BigInt.from(value);
        for (var i = 0; i < generators.length; i++) {
          if (((top >> i) & BigInt.one) != BigInt.zero) {
            checksum ^= BigInt.from(generators[i]);
          }
        }
      }
      return checksum;
    }

    String encodeRaw(LotusPaymentCodeNetwork chain, List<int> data) {
      final mod =
          polymod40([...data, ...List.filled(8, 0)]) ^ chain.checksumConstant;
      final out = [...data];
      for (var i = 0; i < 8; i++) {
        out.add(((mod >> (5 * (7 - i))) & BigInt.from(31)).toInt());
      }
      return '${chain.hrp}1${out.map((v) => alphabet[v]).join()}';
    }

    final chain = LotusPaymentCodeNetwork.regtest;
    final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
    final valid = encodeLotusPaymentCodeAddress(chain, keys.code);

    // 113-symbol body (selector 2 + 104 payload symbols + 8 checksum) with valid checksum.
    final overlong = encodeRaw(chain, [2, ...List.filled(104, 0)]);
    expect(overlong.substring('rxpi1'.length).length, 113);
    expect(
      () => decodeLotusPaymentCodeAddress(chain, overlong),
      throwsA(isA<FormatException>()),
    );

    // 112-symbol body with nonzero low-3 padding bit and valid checksum.
    final dataSymbols = valid
        .substring('rxpi1'.length, valid.length - 8)
        .split('')
        .map(alphabet.indexOf)
        .toList();
    dataSymbols[dataSymbols.length - 1] |= 1;
    final badPadding = encodeRaw(chain, dataSymbols);
    expect(
      () => decodeLotusPaymentCodeAddress(chain, badPadding),
      throwsA(isA<FormatException>()),
    );
  });

  test('P1-4: rejects 31-byte and 33-byte public keys, secrets, and ephemeral keys', () {
    final chain = LotusPaymentCodeNetwork.regtest;
    final binding = LotusPaymentCodeBinding.forNetwork(chain);
    final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
    final sent = createLotusPaymentCodePayment(
      chain,
      binding,
      keys.code,
      bytes('00' * 31 + '07'),
    );
    final short31 = Uint8List.fromList(List.filled(31, 1));
    final long33 = Uint8List.fromList(List.filled(33, 2));

    for (final bad in [short31, long33]) {
      expect(
        () => LotusPaymentCode(
          scanPublicKey: bad,
          spendPublicKey: keys.code.spendPublicKey,
        ),
        throwsA(isA<FormatException>()),
      );
      expect(
        () => LotusPaymentCode(
          scanPublicKey: keys.code.scanPublicKey,
          spendPublicKey: bad,
        ),
        throwsA(isA<FormatException>()),
      );
      expect(
        () => LotusPaymentCodeKeys(keys.code, bad, keys.spendSecret),
        throwsA(isA<FormatException>()),
      );
      expect(
        () => LotusPaymentCodeKeys(keys.code, keys.scanSecret, bad),
        throwsA(isA<FormatException>()),
      );
      expect(
        () => createLotusPaymentCodePayment(chain, binding, keys.code, bad),
        throwsA(isA<FormatException>()),
      );
      expect(
        () => recoverLotusPaymentCodeNotification(
          chain,
          binding,
          keys,
          bad,
          sent.recognitionTag,
        ),
        throwsA(isA<FormatException>()),
      );
      expect(
        () => recoverLotusPaymentCodeNotification(
          chain,
          binding,
          keys,
          sent.ephemeralPublicKey,
          bad,
        ),
        throwsA(isA<FormatException>()),
      );
    }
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
    'payment codes use the selected commitment domain in one process',
    () async {
      const commissioned = LotusPaymentCodeNetwork.regtest;
      final reset = LotusPaymentCodeNetwork.forRegtestProfile(
        ChronikRegtestProfile(
          wallet: LotusWalletProfile.explicit(
            network: V2Network.regtest,
            chainId: bytes(commissioned.chainId),
            commitments: LotusCommitmentDomain.reset,
          ),
          genesis: commissioned.genesisHash,
          indexProfile: '11' * 32,
          blockOne: '22' * 32,
        ),
      );
      final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
      addTearDown(keys.destroy);
      final oldBinding = LotusPaymentCodeBinding.forNetwork(commissioned);
      final resetBinding = LotusPaymentCodeBinding.forNetwork(reset);
      final ephemeral = Uint8List(32)..[31] = 7;
      expect(
        encodeLotusPaymentCodeAddress(reset, keys.code),
        encodeLotusPaymentCodeAddress(commissioned, keys.code),
      );
      expect(
        lotusPaymentCodeNotificationMarker(resetBinding),
        lotusPaymentCodeNotificationMarker(oldBinding),
      );
      for (final (network, binding, root) in [
        (
          reset,
          resetBinding,
          'db5404874b4d8f87055d3f752f5706abf6e6da61049881be700acf4cfb71c41d',
        ),
        (
          commissioned,
          oldBinding,
          '27769988261862e865fda444269a1a5365b29197a478215ae880f69886592f14',
        ),
      ]) {
        final sent = createLotusPaymentCodePayment(
          network,
          binding,
          keys.code,
          ephemeral,
        );
        final recovered = recoverLotusPaymentCodeNotification(
          network,
          binding,
          keys,
          sent.ephemeralPublicKey,
          sent.recognitionTag,
        )!;
        addTearDown(recovered.destroy);
        expect(hex(sent.destinationRoot), root);
        expect(hex(recovered.destinationRoot), root);
        expect(recovered.destinationSecret, isNotNull);
      }
      expect(
        () => createLotusPaymentCodePayment(
          reset,
          oldBinding,
          keys.code,
          ephemeral,
        ),
        throwsFormatException,
      );
      final transport = MockClient((_) async => fail('Unpinned request'));
      addTearDown(transport.close);
      await expectLater(
        fetchLotusPaymentCodeRecovery(
          'http://127.0.0.1',
          reset,
          resetBinding,
          keys,
          client: transport,
        ),
        throwsArgumentError,
      );
    },
  );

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
          expect(request.url.path, '/status');
          return http.Response.bytes(
            LotusStatusResponse(
              ready: true,
              binding: LotusBinding(
                chainId: bytes(binding.chainId),
                genesis: bytes(binding.genesis),
              ),
              capabilities: LotusCapabilities(branches: true, outputs: true),
            ).writeToBuffer(),
            200,
          );
        }
        expect(request.url.path, '/branches/outputs');
        final body = BranchQueryRequest.fromBuffer(request.bodyBytes);
        final branches = [for (final b in body.anyBranch) hex(b)];
        if (branches.single == marker) {
          notificationPage++;
          expect(body.includeBurn, isTrue);
          if (notificationPage == 1) {
            expect(request.url.queryParameters, isEmpty);
            return http.Response.bytes(
              BranchQueryResponse(
                snapshotToken: 'snapshot-a',
                exhausted: false,
                nextCursor: 'cursor-a',
              ).writeToBuffer(),
              200,
            );
          }
          expect(request.url.queryParameters['snapshot_token'], 'snapshot-a');
          expect(body.cursor, 'cursor-a');
          return http.Response.bytes(
            BranchQueryResponse(
              snapshotToken: 'snapshot-a',
              items: [
                BranchMatch(
                  record: LotusOutputRecord(
                    isBurn: true,
                    txid: bytes('01' * 32),
                    outIdx: 0,
                    branches: [
                      bytes(marker),
                      sender.ephemeralPublicKey,
                      sender.recognitionTag,
                    ],
                  ),
                ),
              ],
              exhausted: true,
            ).writeToBuffer(),
            200,
          );
        }
        expect(body.includeBurn, isFalse);
        expect(request.url.queryParameters['snapshot_token'], 'snapshot-a');
        expect(branches, [hex(sender.destinationRoot)]);
        return http.Response.bytes(
          BranchQueryResponse(
            snapshotToken: 'snapshot-a',
            items: [
              BranchMatch(
                record: LotusOutputRecord(
                  txid: bytes('01' * 32),
                  outIdx: 1,
                  isBurn: false,
                  branches: [for (final b in branches) bytes(b)],
                ),
              ),
            ],
            exhausted: true,
          ).writeToBuffer(),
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

  test(
    'P1-2: Stage-1 pagination rejects snapshot_token change and repeated cursors',
    () async {
      final chain = LotusPaymentCodeNetwork.regtest;
      final binding = LotusPaymentCodeBinding.forNetwork(chain);
      final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);

      var pageCalls = 0;
      final snapshotDriftClient = MockClient((request) async {
        if (request.method == 'GET') {
          return http.Response.bytes(
            LotusStatusResponse(
              ready: true,
              binding: LotusBinding(
                chainId: bytes(binding.chainId),
                genesis: bytes(binding.genesis),
              ),
              capabilities: LotusCapabilities(branches: true, outputs: true),
            ).writeToBuffer(),
            200,
          );
        }
        pageCalls++;
        return http.Response.bytes(
          BranchQueryResponse(
            snapshotToken: pageCalls == 1 ? 'snap-1' : 'snap-2',
            exhausted: pageCalls != 1,
            nextCursor: pageCalls == 1 ? 'cursor-2' : '',
          ).writeToBuffer(),
          200,
        );
      });

      await expectLater(
        fetchLotusPaymentCodeRecovery(
          'https://chronik.example',
          chain,
          binding,
          keys,
          client: snapshotDriftClient,
        ),
        throwsA(isA<FormatException>()),
      );
      expect(pageCalls, 2);

      var cursorCalls = 0;
      final repeatedCursorClient = MockClient((request) async {
        if (request.method == 'GET') {
          return http.Response.bytes(
            LotusStatusResponse(
              ready: true,
              binding: LotusBinding(
                chainId: bytes(binding.chainId),
                genesis: bytes(binding.genesis),
              ),
              capabilities: LotusCapabilities(branches: true, outputs: true),
            ).writeToBuffer(),
            200,
          );
        }
        cursorCalls++;
        return http.Response.bytes(
          BranchQueryResponse(
            snapshotToken: 'snap-1',
            exhausted: false,
            nextCursor: 'same-cursor',
          ).writeToBuffer(),
          200,
        );
      });

      await expectLater(
        fetchLotusPaymentCodeRecovery(
          'https://chronik.example',
          chain,
          binding,
          keys,
          client: repeatedCursorClient,
        ),
        throwsA(isA<FormatException>()),
      );
      expect(cursorCalls, 2);
    },
  );

  test(
    'P1-3: fetchLotusPaymentCodeRecovery validates secrets against code before querying Chronik',
    () async {
      final chain = LotusPaymentCodeNetwork.regtest;
      final binding = LotusPaymentCodeBinding.forNetwork(chain);
      final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
      final other = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x2b);
      var httpCalls = 0;
      final client = MockClient((request) async {
        httpCalls++;
        throw StateError('HTTP client must not be called on mismatched keys');
      });

      await expectLater(
        fetchLotusPaymentCodeRecovery(
          'https://chronik.example',
          chain,
          binding,
          LotusPaymentCodeKeys(keys.code, keys.scanSecret, other.spendSecret),
          client: client,
        ),
        throwsA(isA<FormatException>()),
      );
      await expectLater(
        fetchLotusPaymentCodeRecovery(
          'https://chronik.example',
          chain,
          binding,
          LotusPaymentCodeKeys(keys.code, other.scanSecret, keys.spendSecret),
          client: client,
        ),
        throwsA(isA<FormatException>()),
      );
      expect(httpCalls, 0);
    },
  );

  test(
    'P2-2 & P2-5: Stage 2 uses include_burn: false, filters burn outputs, skips bad points, and normalizes known outpoint case',
    () async {
      final chain = LotusPaymentCodeNetwork.regtest;
      final binding = LotusPaymentCodeBinding.forNetwork(chain);
      final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
      final sent = createLotusPaymentCodePayment(
        chain,
        binding,
        keys.code,
        bytes('00' * 31 + '07'),
      );
      final marker = hex(lotusPaymentCodeNotificationMarker(binding));
      final stageBodies = <BranchQueryRequest>[];

      final client = MockClient((request) async {
        if (request.method == 'GET') {
          return http.Response.bytes(
            LotusStatusResponse(
              ready: true,
              binding: LotusBinding(
                chainId: bytes(binding.chainId),
                genesis: bytes(binding.genesis),
              ),
              capabilities: LotusCapabilities(branches: true, outputs: true),
            ).writeToBuffer(),
            200,
          );
        }
        final body = BranchQueryRequest.fromBuffer(request.bodyBytes);
        stageBodies.add(body);
        final branches = [for (final b in body.anyBranch) hex(b)];
        final isNotification = branches.single == marker;
        return http.Response.bytes(
          BranchQueryResponse(
            snapshotToken: 'snap-burn-filter',
            items: isNotification
                ? [
                    // Invalid secp256k1 point (all 0xff) must be skipped, not fail recovery.
                    BranchMatch(
                      record: LotusOutputRecord(
                        isBurn: true,
                        txid: bytes('de' * 32),
                        outIdx: 2,
                        branches: [
                          bytes(marker),
                          bytes('ff' * 32),
                          bytes('00' * 32),
                        ],
                      ),
                    ),
                    BranchMatch(
                      record: LotusOutputRecord(
                        isBurn: true,
                        txid: bytes('ab' * 32),
                        outIdx: 0,
                        branches: [
                          bytes(marker),
                          sent.ephemeralPublicKey,
                          sent.recognitionTag,
                        ],
                      ),
                    ),
                  ]
                : [
                    // Burn output returned by a misbehaving indexer must be filtered out.
                    BranchMatch(
                      record: LotusOutputRecord(
                        isBurn: true,
                        branches: [sent.destinationRoot],
                      ),
                    ),
                    BranchMatch(
                      record: LotusOutputRecord(
                        isBurn: false,
                        branches: [sent.destinationRoot],
                      ),
                    ),
                  ],
            exhausted: true,
          ).writeToBuffer(),
          200,
        );
      });

      final first = await fetchLotusPaymentCodeRecovery(
        'https://chronik.example',
        chain,
        binding,
        keys,
        client: client,
      );
      expect(stageBodies[0].includeBurn, isTrue);
      expect(stageBodies[1].includeBurn, isFalse);
      expect(first.outputs, hasLength(1));
      expect(first.activeNotificationOutpoints, ['${'ab' * 32}:0']);

      // Uppercase known outpoint matches lowercase and skips Stage-2 query.
      final second = await fetchLotusPaymentCodeRecovery(
        'https://chronik.example',
        chain,
        binding,
        keys,
        client: client,
        knownNotificationOutpoints: ['${'AB' * 32}:0'],
      );
      expect(stageBodies, hasLength(3)); // only Stage 1 ran on second call
      expect(second.outputs, isEmpty);
      expect(second.activeNotificationOutpoints, ['${'ab' * 32}:0']);
      expect(second.targets, hasLength(1));
    },
  );

  test(
    'pending code notifications never become confirmed cache evidence',
    () async {
      final chain = LotusPaymentCodeNetwork.regtest;
      final binding = LotusPaymentCodeBinding.forNetwork(chain);
      final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
      final sent = createLotusPaymentCodePayment(
        chain,
        binding,
        keys.code,
        bytes('00' * 31 + '07'),
      );
      final outpoint = '${'ab' * 32}:0';
      TxStatus? status = TxStatus.TX_STATUS_FROZEN;
      final client = MockClient((request) async {
        if (request.method == 'GET') {
          return http.Response.bytes(
            LotusStatusResponse(
              ready: true,
              binding: LotusBinding(
                chainId: bytes(binding.chainId),
                genesis: bytes(binding.genesis),
              ),
              capabilities: LotusCapabilities(branches: true, outputs: true),
            ).writeToBuffer(),
            200,
          );
        }
        final query = BranchQueryRequest.fromBuffer(request.bodyBytes);
        final match = BranchMatch(
          record: LotusOutputRecord(
            isBurn: true,
            txid: bytes('ab' * 32),
            branches: sent.notificationBranches,
            txStatus: status,
          ),
        );
        final confirmed = status == TxStatus.TX_STATUS_CONFIRMED;
        return http.Response.bytes(
          BranchQueryResponse(
            snapshotToken: 'pending-state',
            exhausted: true,
            items: query.includeBurn && confirmed ? [match] : [],
            unconfirmedItems: query.includeBurn && !confirmed && status != null
                ? [match]
                : [],
          ).writeToBuffer(),
          200,
        );
      });
      addTearDown(client.close);

      Future<LotusPaymentCodeRecovery> fetch() => fetchLotusPaymentCodeRecovery(
        'https://chronik.example',
        chain,
        binding,
        keys,
        client: client,
      );

      for (final pending in [
        TxStatus.TX_STATUS_FROZEN,
        TxStatus.TX_STATUS_UNCONFIRMED,
      ]) {
        status = pending;
        final recovery = await fetch();
        expect(recovery.activeNotificationOutpoints, isEmpty);
        expect(recovery.targets, isEmpty);
        final pendingTarget = recovery.pendingTargets.single;
        expect(pendingTarget.status, pending);
        expect(pendingTarget.target.notificationOutpoint, outpoint);
        expect(pendingTarget.target.destinationRoot, sent.destinationRoot);
        pendingTarget.target.destroy();
      }

      status = null;
      final dropped = await fetch();
      expect(dropped.pendingTargets, isEmpty);
      expect(dropped.activeNotificationOutpoints, isEmpty);

      status = TxStatus.TX_STATUS_CONFIRMED;
      final mined = await fetch();
      expect(mined.pendingTargets, isEmpty);
      expect(mined.activeNotificationOutpoints, [outpoint]);
      expect(mined.targets.single.destinationRoot, sent.destinationRoot);
      mined.targets.single.destroy();
    },
  );
}

Uint8List curveEcdh(Uint8List secret, Uint8List publicKey) =>
    ecdh(secret, publicKey);
