import 'dart:convert';
import 'dart:io';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:lotus_dart/src/v2/public_testnet.dart';
import 'package:lotus_dart/src/v2/regtest.g.dart';
import 'package:test/test.dart';

void main() {
  final dir = '../../docs/lotus/network-profiles';
  final registry = jsonDecode(File('$dir/v1.json').readAsStringSync());
  final name = registry['active_profiles']['regtest'];
  final profile = registry['profiles'][name];
  test(
    'RPC and Chronik have opposite genesis order; signing uses digest order',
    () {
      expect(
        txidToRpcHex(HEX.decode(profile['genesis_chronik_hex'])),
        profile['genesis_rpc_hex'],
      );
      expect(
        HEX.encode(V2Network.regtest.chainId),
        profile['signing_chain_id_hex'],
      );
      expect(() => V2Network.mainnet.chainId, throwsUnsupportedError);
    },
  );
  test(
    'public testnet pins and signing domain track the canonical profile',
    () {
      final testnet =
          registry['profiles'][registry['active_profiles']['testnet']];
      expect(testnet['owner_approved'], true);
      expect(testnet['release_eligible'], true);
      final reverses = testnet['rpc_genesis_byte_order'] == 'reverse-native';
      expect(publicTestnetRpcReversesHashes, reverses);
      expect(testnet['genesis_rpc_hex'], publicTestnetGenesisRpc);
      expect(testnet['genesis_chronik_hex'], publicTestnetGenesis);
      expect(testnet['chronik_index_profile_id'], publicTestnetIndexProfile);
      final checkpoint = HEX.decode(testnet['block_1_rpc_hex']);
      expect(
        HEX.encode(reverses ? checkpoint.reversed.toList() : checkpoint),
        publicTestnetBlockOne,
      );
      expect(
        testnet['signing_chain_id_hex'],
        HEX.encode(V2Network.testnet.chainId),
      );
      expect(
        V2Network.testnet.matchesNetwork(
          rpcGenesis: testnet['genesis_rpc_hex'],
          chronikGenesis: testnet['genesis_chronik_hex'],
          rpcDomain: testnet['signing_chain_id_hex'],
          chronikDomain: testnet['signing_chain_id_hex'],
          caip2: testnet['caip2'],
        ),
        isTrue,
      );
    },
  );
  test('transaction ID formatting follows admitted profile byte order', () {
    final wire = List.generate(32, (index) => index);
    for (final network in [V2Network.testnet, V2Network.regtest]) {
      final native =
          registry['profiles'][registry['active_profiles'][network
              .name]]['rpc_genesis_byte_order'] ==
          'native';
      final expected = HEX.encode(native ? wire : wire.reversed.toList());
      expect(network.transactionIdHex(wire), expected);
      expect(network.transactionIdFromHex(expected), wire);
      expect(
        () => network.transactionIdHex(List.filled(32, 256)),
        throwsArgumentError,
      );
      expect(
        () => network.transactionIdFromHex('zz' * 32),
        throwsArgumentError,
      );
    }
    expect(
      () => V2Network.mainnet.transactionIdHex(wire),
      throwsUnsupportedError,
    );
    expect(
      () => V2Network.mainnet.transactionIdFromHex(HEX.encode(wire)),
      throwsUnsupportedError,
    );
    // Public testnet protobuf lookup still uses reversed IDs, independently of
    // the display format above.
    expect(txidToRpcHex(wire), HEX.encode(wire.reversed.toList()));
  });

  test('wallet binding tracks the active registry', () {
    expect(regtestProfileId, name);
    expect(regtestHrp, profile['native_address_hrp']);
    expect(regtestChronikIndexProfile, profile['chronik_index_profile_id']);

    bool matches({
      String? rpcGenesis,
      String? chronikGenesis,
      String? rpcDomain,
      String? chronikDomain,
      String? caip2,
    }) => V2Network.regtest.matchesNetwork(
      rpcGenesis: rpcGenesis ?? profile['genesis_rpc_hex'],
      chronikGenesis: chronikGenesis ?? profile['genesis_chronik_hex'],
      rpcDomain: rpcDomain ?? profile['signing_chain_id_hex'],
      chronikDomain: chronikDomain ?? profile['signing_chain_id_hex'],
      caip2: caip2 ?? profile['caip2'],
    );

    expect(matches(), isTrue);
    expect(matches(rpcGenesis: profile['genesis_chronik_hex']), isFalse);
    expect(matches(chronikGenesis: profile['genesis_rpc_hex']), isFalse);
    expect(matches(rpcDomain: 'ff' * 32), isFalse);
    expect(matches(chronikDomain: 'ff' * 32), isFalse);
    expect(matches(caip2: 'bip122:${'ff' * 16}'), isFalse);
  });
}
