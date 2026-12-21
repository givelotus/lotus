import 'dart:convert';
import 'dart:io';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:lotus_dart/src/multichain/payment_code.dart'
    show LotusPaymentCodeNetwork;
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
      for (final network in V2Network.values) {
        final signing =
            registry['profiles'][registry['signing_profiles'][network.name]];
        final orderName = signing['rpc_genesis_byte_order'] as String;
        final expectedOrder = LotusNodeHashOrder.fromProfile(orderName);
        expect(network.rpcGenesisByteOrder, orderName);
        expect(network.nodeHashOrder, expectedOrder);
        expect(
          network.transactionIdHex(HEX.decode(signing['genesis_chronik_hex'])),
          signing['genesis_rpc_hex'],
        );
        expect(
          HEX.encode(network.transactionIdFromHex(signing['genesis_rpc_hex'])),
          signing['genesis_chronik_hex'],
        );
      }
      expect(
        HEX.encode(const LotusWalletProfile(V2Network.regtest).chainId),
        profile['signing_chain_id_hex'],
      );
      expect(
        const LotusWalletProfile(V2Network.regtest).nodeHashOrder,
        LotusNodeHashOrder.fromProfile(
          profile['rpc_genesis_byte_order'] as String,
        ),
      );
      expect(
        const LotusWalletProfile(V2Network.testnet).nodeHashOrder,
        V2Network.testnet.nodeHashOrder,
      );
      for (final order in LotusNodeHashOrder.values) {
        final explicit = LotusWalletProfile.explicit(
          network: V2Network.regtest,
          chainId: HEX.decode('11' * 32),
          commitments: LotusCommitmentDomain.reset,
          nodeHashOrder: order,
        );
        expect(explicit.nodeHashOrder, order);
      }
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
        final expectedOrder = signing['rpc_genesis_byte_order'] as String;
        expect(network.signingNetworkName, name);
        expect(network.rpcGenesisByteOrder, expectedOrder);
        expect(
          network.nodeHashOrder,
          LotusNodeHashOrder.fromProfile(expectedOrder),
        );
        expect(HEX.encode(deriveLotusSigningChainId(name)), expected);
        if (network == V2Network.mainnet) {
          expect(mainnetSigningChainId, expected);
          expect(mainnetSigningRpcGenesisByteOrder, expectedOrder);
          expect(
            mainnetSigningRpcReversesHashes,
            expectedOrder == 'reverse-native',
          );
          expect(signing['genesis_rpc_hex'], mainnetGenesisRpc);
          expect(signing['genesis_chronik_hex'], mainnetGenesisChronik);
          expect(signing['caip2'], mainnetCaip2);
          // Mainnet has no block one before it opens.
          expect(signing['block_1_rpc_hex'], isNull);
          expect(signing['chronik_index_profile_id'], isNull);
          expect(
            network.matchesNetwork(
              rpcGenesis: mainnetGenesisRpc,
              chronikGenesis: mainnetGenesisChronik,
              rpcDomain: expected,
              chronikDomain: expected,
              caip2: mainnetCaip2,
            ),
            isTrue,
          );
          expect(
            network.matchesNetwork(
              rpcGenesis: mainnetGenesisChronik,
              chronikGenesis: mainnetGenesisChronik,
              rpcDomain: expected,
              chronikDomain: expected,
              caip2: mainnetCaip2,
            ),
            isFalse,
          );
          expect(
            LotusPaymentCodeNetwork.forNetwork(network).genesisHash,
            mainnetGenesisChronik,
          );
        }
        expect(HEX.encode(network.chainId), expected);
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
    final orderName = testnet['rpc_genesis_byte_order'] as String;
    final reverses = orderName == 'reverse-native';
    expect(publicTestnetRpcGenesisByteOrder, orderName);
    expect(publicTestnetRpcReversesHashes, reverses);
    expect(V2Network.testnet.rpcGenesisByteOrder, orderName);
    expect(
      V2Network.testnet.nodeHashOrder,
      LotusNodeHashOrder.fromProfile(orderName),
    );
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
  test('LotusNodeHashOrder defaults to reversed and parses both profiles', () {
    expect(lotusNodeHashOrder, LotusNodeHashOrder.reversed);
    expect(LotusNodeHashOrder.reversed.profileValue, 'reverse-native');
    expect(LotusNodeHashOrder.reversed.reversesBytes, isTrue);
    expect(LotusNodeHashOrder.digest.profileValue, 'native');
    expect(LotusNodeHashOrder.digest.reversesBytes, isFalse);
    expect(
      LotusNodeHashOrder.fromProfile('reverse-native'),
      LotusNodeHashOrder.reversed,
    );
    expect(LotusNodeHashOrder.fromProfile('native'), LotusNodeHashOrder.digest);
    for (final invalid in [
      '',
      'reversed',
      'reverse',
      'little',
      'big',
      'NATIVE',
      'REVERSE-NATIVE',
    ]) {
      expect(
        () => LotusNodeHashOrder.fromProfile(invalid),
        throwsArgumentError,
        reason: invalid,
      );
    }

    // Regtest genesis raw digest <-> reversed RPC text.
    const regtestRaw =
        'a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440';
    const regtestReversed =
        '40c4d549e3c74ebfafa991bdee3f79ef5dedf6d3179964821d5c5e4cf93f33a5';
    expect(
      LotusNodeHashOrder.reversed.formatDigest(HEX.decode(regtestRaw)),
      regtestReversed,
    );
    expect(
      HEX.encode(LotusNodeHashOrder.reversed.parseDigest(regtestReversed)),
      regtestRaw,
    );
    expect(
      LotusNodeHashOrder.reversed.formatDigestHex(regtestRaw.toUpperCase()),
      regtestReversed,
    );
    expect(
      LotusNodeHashOrder.reversed.parseDigestHex(regtestReversed.toUpperCase()),
      regtestRaw,
    );

    // Testnet genesis raw digest <-> reversed RPC text & preview.7 native text.
    const testnetRaw =
        '5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000';
    const testnetReversed =
        '00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150';
    expect(
      LotusNodeHashOrder.digest.formatDigest(HEX.decode(testnetRaw)),
      testnetRaw,
    );
    expect(
      HEX.encode(LotusNodeHashOrder.digest.parseDigest(testnetRaw)),
      testnetRaw,
    );
    expect(
      LotusNodeHashOrder.digest.formatDigestHex(testnetRaw.toUpperCase()),
      testnetRaw,
    );
    expect(
      LotusNodeHashOrder.digest.parseDigestHex(testnetRaw.toUpperCase()),
      testnetRaw,
    );
    expect(
      LotusNodeHashOrder.reversed.formatDigest(HEX.decode(testnetRaw)),
      testnetReversed,
    );
    expect(
      HEX.encode(LotusNodeHashOrder.reversed.parseDigest(testnetReversed)),
      testnetRaw,
    );

    for (final order in LotusNodeHashOrder.values) {
      expect(() => order.formatDigest(List.filled(31, 0)), throwsArgumentError);
      expect(
        () => order.formatDigest(List.filled(32, 256)),
        throwsArgumentError,
      );
      expect(() => order.parseDigest('00' * 31), throwsArgumentError);
      expect(() => order.parseDigest('zz' * 32), throwsArgumentError);
      expect(() => order.formatDigestHex('zz' * 32), throwsArgumentError);
      expect(() => order.parseDigestHex('00' * 33), throwsArgumentError);
    }
  });
  test('transaction ID formatting follows each network profile byte order', () {
    final wire = List.generate(32, (index) => index);
    for (final network in [V2Network.testnet, V2Network.regtest]) {
      final signing =
          registry['profiles'][registry['signing_profiles'][network.name]];
      final reverses = signing['rpc_genesis_byte_order'] == 'reverse-native';
      final expected = HEX.encode(reverses ? wire.reversed.toList() : wire);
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
    expect(V2Network.mainnet.nodeHashOrder, LotusNodeHashOrder.reversed);
    expect(V2Network.regtest.nodeHashOrder, LotusNodeHashOrder.reversed);
    expect(
      V2Network.testnet.nodeHashOrder,
      LotusNodeHashOrder.fromProfile(testnetSigningRpcGenesisByteOrder),
    );
  });

  test('wallet binding tracks the active registry', () {
    expect(regtestProfileId, name);
    expect(regtestHrp, profile['native_address_hrp']);
    expect(regtestChronikIndexProfile, profile['chronik_index_profile_id']);
    expect(regtestRpcGenesisByteOrder, profile['rpc_genesis_byte_order']);
    expect(
      regtestRpcReversesHashes,
      profile['rpc_genesis_byte_order'] == 'reverse-native',
    );
    expect(
      LotusNodeHashOrder.fromProfile(
        regtestRpcGenesisByteOrder,
      ).formatDigestHex(regtestGenesisChronik),
      regtestGenesisRpc,
    );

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
