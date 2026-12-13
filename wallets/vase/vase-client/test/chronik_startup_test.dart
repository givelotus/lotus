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

Map<String, Map<String, Object>> _capture(LotusNodeHashOrder order) {
  final rpcGenesis = order.formatDigest(HEX.decode(_genesis));
  return {
    'profile_pins': {
      'rpc_network': 'regtest',
      'native_address_hrp': 'rxpi',
      'native_transaction_version': 7,
      'rpc_genesis_byte_order': order == LotusNodeHashOrder.digest
          ? 'native'
          : 'reverse-native',
      'genesis_rpc_hex': rpcGenesis,
      'genesis_chronik_hex': _genesis,
      'caip2': 'bip122:${rpcGenesis.substring(0, 32)}',
      'signing_chain_id_hex': _chainId,
      'chronik_index_profile_id': _indexProfile,
    },
    'block_one': {
      'height': 1,
      'block_id_hex': _blockOne,
      'rpc_block_id_hex': order.formatDigest(HEX.decode(_blockOne)),
    },
  };
}

void main() {
  test(
    'startup holds public admission and preserves commissioned regtest',
    () async {
      final digest = HEX.decode(_blockOne);
      final reversed = '${'78' * 31}56';
      final public = (await openConfiguredChronik(network: V2Network.testnet))!;
      addTearDown(public.close);
      expect(public.isPublicTestnet, isTrue);
      expect(public.formatRpcHash(digest), _blockOne);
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
        checkpoint: reversed,
      ))!;
      addTearDown(legacy.close);
      expect(legacy.checkpoint, reversed);
      expect(legacy.formatRpcHash(digest), reversed);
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
      final capture = _capture(LotusNodeHashOrder.reverseDigest);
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
          _capture(LotusNodeHashOrder.digest)
            ..['profile_pins']!.remove('chronik_index_profile_id'),
        ),
        jsonEncode(
          _capture(LotusNodeHashOrder.reverseDigest)
            ..['profile_pins']!['genesis_rpc_hex'] = _genesis,
        ),
        jsonEncode(
          _capture(LotusNodeHashOrder.reverseDigest)
            ..['block_one']!['rpc_block_id_hex'] = _blockOne,
        ),
        jsonEncode(
          _capture(LotusNodeHashOrder.digest)
            ..['profile_pins']!['rpc_network'] = 'test',
        ),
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

  test(
    'startup verifies the reset binding and both blocks before returning',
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
      Future<ChronikV2Client?> open(LotusNodeHashOrder order) =>
          openConfiguredChronik(
            network: V2Network.regtest,
            url: 'http://127.0.0.1:${server.port}',
            resetProfile: jsonEncode(_capture(order)),
          );

      for (final order in LotusNodeHashOrder.values) {
        requests.clear();
        final chronik = (await open(order))!;
        addTearDown(chronik.close);
        expect(requests, ['/status', '/block/0', '/block/1']);
        expect(chronik.checkpoint, order.formatDigest(HEX.decode(_blockOne)));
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
      }

      requests.clear();
      signingChain = 'ef' * 32;
      await expectLater(open(LotusNodeHashOrder.digest), throwsStateError);
      expect(requests, ['/status']);

      requests.clear();
      signingChain = _chainId;
      blockOne = 'ef' * 32;
      await expectLater(open(LotusNodeHashOrder.digest), throwsStateError);
      expect(requests, ['/status', '/block/0', '/block/1']);
    },
  );
}
