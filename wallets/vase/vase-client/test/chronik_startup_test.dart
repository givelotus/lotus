import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart'
    show LotusCommitmentDomain, V2Network, publicTestnetBlockOne;
import 'package:vase/config/constants.dart';

final _genesis = '12${'34' * 31}';
final _blockOne = '56${'78' * 31}';
final _chainId = '9a' * 32;
final _indexProfile = 'bc' * 32;

String _reversed(String hex) => HEX.encode(HEX.decode(hex).reversed.toList());

/// A capture from a node in the specified RPC hash byte order.
Map<String, Map<String, Object>> _capture({String order = 'reverse-native'}) {
  final rpcGenesis = order == 'native' ? _genesis : _reversed(_genesis);
  final rpcBlockOne = order == 'native' ? _blockOne : _reversed(_blockOne);
  return {
    'profile_pins': {
      'rpc_network': 'regtest',
      'native_address_hrp': 'rxpi',
      'native_transaction_version': 7,
      'rpc_genesis_byte_order': order,
      'genesis_rpc_hex': rpcGenesis,
      'genesis_chronik_hex': _genesis,
      'caip2': 'bip122:${rpcGenesis.substring(0, 32)}',
      'signing_chain_id_hex': _chainId,
      'chronik_index_profile_id': _indexProfile,
    },
    'block_one': {
      'height': 1,
      'block_id_hex': _blockOne,
      'rpc_block_id_hex': rpcBlockOne,
    },
  };
}

void main() {
  test(
    'startup holds public admission and aligns regtest RPC hash formatting with its network profile',
    () async {
      final digest = HEX.decode(_blockOne);
      final public = (await openConfiguredChronik(network: V2Network.testnet))!;
      addTearDown(public.close);
      expect(public.isPublicTestnet, isTrue);
      expect(
        public.formatRpcHash(digest),
        V2Network.testnet.transactionIdHex(digest),
      );
      if (publicTestnetBlockOne == null) {
        await expectLater(public.verifyIdentity(), throwsStateError);
      }
      expect(
        public.nativeExplorerBase,
        'https://wallet.lotus.net/api/v1/chronik',
      );

      final legacy = (await openConfiguredChronik(
        network: V2Network.regtest,
        url: 'http://127.0.0.1:1',
        checkpoint: _blockOne,
      ))!;
      addTearDown(legacy.close);
      expect(legacy.checkpoint, _blockOne);
      expect(
        legacy.formatRpcHash(digest),
        V2Network.regtest.transactionIdHex(digest),
      );
      expect(legacy.regtestProfile, isNull);
      expect(
        legacy.branchSubscription(HEX.decode(_genesis)),
        v2BranchSubscription(HEX.decode(_genesis)),
      );
    },
  );

  test(
    'explicit reset captures require complete and consistent loopback pins',
    () async {
      final capture = _capture();
      final encoded = jsonEncode(capture);
      const loopback = 'http://127.0.0.1:1';
      await expectLater(
        openConfiguredChronik(
          network: V2Network.testnet,
          url: loopback,
          resetProfile: encoded,
        ),
        throwsUnsupportedError,
      );
      await expectLater(
        openConfiguredChronik(
          network: V2Network.regtest,
          url: loopback,
          checkpoint: _blockOne,
          resetProfile: encoded,
        ),
        throwsFormatException,
      );
      await expectLater(
        openConfiguredChronik(
          network: V2Network.regtest,
          url: 'https://example.invalid',
          resetProfile: encoded,
        ),
        throwsArgumentError,
      );

      for (final invalid in [
        '',
        '{',
        jsonEncode({'profile_pins': capture['profile_pins']}),
        jsonEncode(
          _capture()..['profile_pins']!.remove('chronik_index_profile_id'),
        ),
        jsonEncode(
          _capture()..['profile_pins']!['rpc_genesis_byte_order'] = 'unknown',
        ),
        jsonEncode(
          _capture(order: 'reverse-native')
            ..['profile_pins']!['genesis_rpc_hex'] = _genesis,
        ),
        jsonEncode(
          _capture(order: 'reverse-native')
            ..['block_one']!['rpc_block_id_hex'] = _blockOne,
        ),
        jsonEncode(
          _capture(order: 'native')
            ..['profile_pins']!['genesis_rpc_hex'] = _reversed(_genesis),
        ),
        jsonEncode(
          _capture(order: 'native')
            ..['block_one']!['rpc_block_id_hex'] = _reversed(_blockOne),
        ),
        jsonEncode(_capture()..['profile_pins']!['rpc_network'] = 'test'),
      ]) {
        await expectLater(
          openConfiguredChronik(
            network: V2Network.regtest,
            url: loopback,
            resetProfile: invalid,
          ),
          throwsFormatException,
        );
      }
    },
  );

  for (final order in ['reverse-native', 'native']) {
    test(
      'startup verifies the $order reset binding and both blocks before returning',
      () async {
        final requests = <String>[];
        var signingChain = _chainId;
        var blockOne = _blockOne;
        final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
        addTearDown(() => server.close(force: true));
        server.listen((request) async {
          final path = request.uri.path;
          requests.add(path);
          final payload = switch (path) {
            '/status' => LotusStatusResponse(
              ready: true,
              binding: LotusBinding(
                chainId: HEX.decode(signingChain),
                genesis: HEX.decode(_genesis),
                profileId: HEX.decode(_indexProfile),
              ),
            ).writeToBuffer(),
            '/block/0' => Block(
              blockInfo: BlockInfo(height: 0, hash: HEX.decode(_genesis)),
            ).writeToBuffer(),
            '/block/1' => Block(
              blockInfo: BlockInfo(height: 1, hash: HEX.decode(blockOne)),
            ).writeToBuffer(),
            _ => throw StateError('Unexpected request: $path'),
          };
          request.response.add(payload);
          await request.response.close();
        });
        Future<ChronikV2Client?> open() => openConfiguredChronik(
          network: V2Network.regtest,
          url: 'http://127.0.0.1:${server.port}',
          resetProfile: jsonEncode(_capture(order: order)),
        );

        requests.clear();
        final chronik = (await open())!;
        addTearDown(chronik.close);
        expect(requests, ['/status', '/block/0', '/block/1']);
        expect(
          chronik.checkpoint,
          order == 'native' ? _blockOne : _reversed(_blockOne),
        );
        final pins = chronik.regtestProfile!;
        expect(pins.wallet.network, V2Network.regtest);
        expect(pins.wallet.commitments, LotusCommitmentDomain.reset);
        expect(HEX.encode(pins.wallet.chainId), _chainId);
        expect(pins.genesis, _genesis);
        expect(pins.indexProfile, _indexProfile);
        final sub = WsSub.fromBuffer(
          chronik.branchSubscription(HEX.decode(_genesis)),
        );
        expect(sub.script.scriptType, 'branch');

        requests.clear();
        signingChain = 'ef' * 32;
        await expectLater(open(), throwsStateError);
        expect(requests, ['/status']);

        requests.clear();
        signingChain = _chainId;
        blockOne = 'ef' * 32;
        await expectLater(open(), throwsStateError);
        expect(requests, ['/status', '/block/0', '/block/1']);
      },
    );
  }
}
