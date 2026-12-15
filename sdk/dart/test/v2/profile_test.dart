import 'dart:convert';
import 'dart:io';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:lotus_dart/src/v2/public_testnet.dart';
import 'package:lotus_dart/src/v2/regtest.g.dart';
import 'package:lotus_dart/src/v2/signing_profiles.g.dart';
import 'package:test/test.dart';

void main() {
  final dir = '../../docs/lotus/network-profiles';
  final registry = jsonDecode(File('$dir/v1.json').readAsStringSync());
  final name = registry['active_profiles']['regtest'];
  final profile = registry['profiles'][name];
  test(
    'RPC and Chronik genesis representations and signing domain match the registry',
    () {
      // The node writes every hash in digest order on every network.
      for (final network in [V2Network.testnet, V2Network.regtest]) {
        final signing =
            registry['profiles'][registry['signing_profiles'][network.name]];
        expect(signing['rpc_genesis_byte_order'], 'native');
        expect(
          network.transactionIdHex(HEX.decode(signing['genesis_chronik_hex'])),
          signing['genesis_rpc_hex'],
        );
      }
      expect(
        HEX.encode(const LotusWalletProfile(V2Network.regtest).chainId),
        profile['signing_chain_id_hex'],
      );
      expect(() => V2Network.mainnet.chainId, throwsUnsupportedError);
    },
  );
  test(
    'SDK signing identities are derived from the named network profiles',
    () {
      for (final network in V2Network.values) {
        final key = registry['signing_profiles'][network.name];
        final signing = registry['profiles'][key];
        final name = signing['signing_network_name'] as String;
        final expected = signing['signing_chain_id_hex'] as String;
        expect(network.signingNetworkName, name);
        expect(HEX.encode(deriveLotusSigningChainId(name)), expected);
        if (network == V2Network.mainnet) {
          expect(mainnetSigningChainId, expected);
          expect(signing['genesis_rpc_hex'], isNull);
          expect(signing['genesis_chronik_hex'], isNull);
          expect(signing['block_1_rpc_hex'], isNull);
          expect(signing['chronik_index_profile_id'], isNull);
          expect(() => network.chainId, throwsUnsupportedError);
          expect(
            () => LotusWalletProfile.explicit(
              network: network,
              chainId: HEX.decode(expected),
              commitments: LotusCommitmentDomain.reset,
            ),
            throwsUnsupportedError,
          );
        } else {
          expect(HEX.encode(network.chainId), expected);
        }
      }
    },
  );
  test('public testnet pins and signing domain track the reset profile', () {
    final testnet =
        registry['profiles'][registry['signing_profiles']['testnet']];
    expect(
      publicTestnetSigningProfileId,
      registry['signing_profiles']['testnet'],
    );
    final reverses = testnet['rpc_genesis_byte_order'] == 'reverse-native';
    expect(publicTestnetRpcReversesHashes, reverses);
    expect(testnet['genesis_rpc_hex'], publicTestnetGenesisRpc);
    expect(testnet['genesis_chronik_hex'], publicTestnetGenesis);
    expect(testnet['chronik_index_profile_id'], publicTestnetIndexProfile);
    final checkpoint = testnet['block_1_rpc_hex'] as String?;
    expect(
      reverses && checkpoint != null
          ? HEX.encode(HEX.decode(checkpoint).reversed.toList())
          : checkpoint,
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
  });
  test('transaction IDs are shown in digest order on every network', () {
    final wire = List.generate(32, (index) => index);
    for (final network in [V2Network.testnet, V2Network.regtest]) {
      final expected = HEX.encode(wire);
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
    expect(matches(rpcGenesis: 'ff' * 32), isFalse);
    expect(matches(chronikGenesis: 'ff' * 32), isFalse);
    expect(matches(rpcDomain: 'ff' * 32), isFalse);
    expect(matches(chronikDomain: 'ff' * 32), isFalse);
    expect(matches(caip2: 'bip122:${'ff' * 16}'), isFalse);
  });
}
