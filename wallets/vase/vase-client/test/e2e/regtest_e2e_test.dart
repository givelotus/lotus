// End-to-end check of the Vase wallet against a local regtest lotusd with
// Chronik. Plain `flutter test` skips it; run it with:
//
//   LOTUS_CLI=.../lotus-cli LOTUS_DATADIR=.../data CHRONIK_URL=http://127.0.0.1:<port> \
//   flutter test --dart-define=LOTUS_NETWORK=regtest test/e2e
//
// The node must be started with -regtest -chronik=1 in its own datadir.
// A fresh seed is generated per run and never printed.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/lotus.dart' show Mnemonic;
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

final _env = Platform.environment;

Future<String> cli(List<String> args) async {
  final r = await Process.run(_env['LOTUS_CLI']!, [
    '-regtest',
    '-datadir=${_env['LOTUS_DATADIR']}',
    ...args,
  ]);
  if (r.exitCode != 0) throw StateError('lotus-cli ${args.first}: ${r.stderr}');
  return (r.stdout as String).trim();
}

Future<void> until(bool Function() done, String what) async {
  final deadline = DateTime.now().add(const Duration(seconds: 60));
  while (!done()) {
    if (DateTime.now().isAfter(deadline)) throw TimeoutException(what);
    await Future<void>.delayed(const Duration(milliseconds: 200));
  }
}

void main() {
  final configured =
      _env.containsKey('LOTUS_CLI') &&
      _env.containsKey('LOTUS_DATADIR') &&
      _env.containsKey('CHRONIK_URL');

  test(
    'mine to Vase, send to the node wallet, confirm through Chronik and RPC',
    () async {
      expect(constants.v2Network, V2Network.regtest);
      final keys = await Keys.construct(Mnemonic().generateMnemonic());
      final receive = keys.receiveKey.address.encode();
      expect(receive, startsWith('rxpi1'));

      final chronik = ChronikV2Client(_env['CHRONIK_URL']!);
      BigInt? balance;
      Object? lastError;
      final wallet = Wallet(
        keys,
        chronik: chronik,
        reconnectDelay: const Duration(milliseconds: 500),
        balanceUpdateHandler: (b) {
          if (b.balance != null) balance = b.balance;
          if (b.error != null) lastError = b.error;
        },
      );
      addTearDown(wallet.close);

      final start = int.parse(await cli(['getblockcount']));
      await cli(['generatetoaddress', '101', receive]);
      wallet.initialize();
      // 101 coinbases of 50 * COIN (regtest halves every 150 blocks).
      await until(
        () => wallet.spendableCoins.length >= 101 && balance != null,
        'mined coins in Chronik (last error: $lastError)',
      );
      final mined = balance!;
      expect(wallet.tipHeight, start + 101);

      // The node wallet's native address is the same type-1 template.
      try {
        await cli(['createwallet', 'e2e']);
      } on StateError {
        await cli(['loadwallet', 'e2e']).catchError((_) => '');
      }
      final nodeAddress = V2Address.decode(
        await cli(['getnewaddress', 'e2e', 'native']),
        network: V2Network.regtest,
      );
      final amount = atomsPerXpi; // 1 XPI in the SDK's units.

      final first = await wallet.sendTransaction(nodeAddress, amount);
      final firstRpc = txidToRpcHex(first.txid);
      final pool = jsonDecode(await cli(['getrawmempool'])) as List;
      expect(pool, contains(firstRpc));
      expect(balance, mined - amount - first.fee);

      // A second payment may spend the first one's pending change.
      final second = await wallet.sendTransaction(nodeAddress, amount);
      expect(
        jsonDecode(await cli(['getrawmempool'])) as List,
        containsAll([firstRpc, txidToRpcHex(second.txid)]),
      );
      final expected = mined - amount * BigInt.two - first.fee - second.fee;
      expect(balance, expected);

      final other = await cli(['getnewaddress', 'e2e', 'native']);
      await cli(['generatetoaddress', '1', other]);
      await until(
        () => wallet.tipHeight == start + 102,
        'block notification (last error: $lastError)',
      );
      await wallet.updateUtxosChronik();
      wallet.refreshBalanceLocal();
      expect(balance, expected);

      // Both payments are confirmed on chain and visible to the node wallet.
      final block = await cli(['getblockhash', '${start + 102}']);
      for (final t in [first, second]) {
        final rpc = txidToRpcHex(t.txid);
        final info =
            jsonDecode(await cli(['getrawtransaction', rpc, '1', block]))
                as Map<String, dynamic>;
        expect(info['confirmations'], 1);
        final received =
            jsonDecode(await cli(['-rpcwallet=e2e', 'gettransaction', rpc]))
                as Map<String, dynamic>;
        expect(received['confirmations'], 1);
        expect(received['blockhash'], block);
        final confirmed = await chronik.tx(t.txid);
        expect(confirmed.height, start + 102);
        expect(confirmed.outputs.first!.value, amount);
      }
      stdout.writeln(
        'e2e: mined=$mined fees=${first.fee},${second.fee} '
        'txids=$firstRpc,${txidToRpcHex(second.txid)} '
        'sizes=${first.wire.length},${second.wire.length} '
        'final=$balance',
      );
    },
    skip: configured ? false : 'set LOTUS_CLI, LOTUS_DATADIR and CHRONIK_URL',
    timeout: const Timeout(Duration(minutes: 5)),
  );
}
