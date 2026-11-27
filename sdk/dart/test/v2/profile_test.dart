import 'dart:convert';
import 'dart:io';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

void main() {
  final dir = '../../docs/lotus-v2/network-profiles';
  final registry = jsonDecode(File('$dir/v1.json').readAsStringSync());
  final name = registry['active_profiles']['regtest'];
  final profile = registry['profiles'][name];
  final vectors = jsonDecode(File('$dir/v1-vectors.json').readAsStringSync());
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
      for (final network in [V2Network.mainnet, V2Network.testnet]) {
        expect(() => network.chainId, throwsUnsupportedError);
      }
    },
  );
  for (final vector in vectors['vectors']) {
    if (vector['profile'] != name) continue;
    test(vector['name'], () {
      final observed = {
        'genesis_rpc_hex': profile['genesis_rpc_hex'],
        'genesis_chronik_hex': profile['genesis_chronik_hex'],
        'rpc_signing_chain_id_hex': profile['signing_chain_id_hex'],
        'chronik_signing_chain_id_hex': profile['signing_chain_id_hex'],
        'caip2': profile['caip2'],
        'chronik_ready': true,
        ...vector['observation_overrides'] as Map,
      };
      final ok =
          V2Network.regtest.matchesNetwork(
            rpcGenesis: observed['genesis_rpc_hex'],
            chronikGenesis: observed['genesis_chronik_hex'],
            rpcDomain: observed['rpc_signing_chain_id_hex'],
            chronikDomain: observed['chronik_signing_chain_id_hex'],
            caip2: observed['caip2'],
          ) &&
          observed['chronik_ready'] == true;
      expect(ok, vector['reject'] == null);
    });
  }
}
