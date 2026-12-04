// Current-Lotus payment proof against an isolated regtest Compose node.
// LOTUS_CLI names a CLI or Compose CLI wrapper. CHRONIK_URL must be loopback,
// and LOTUS_REGTEST_BLOCK_ONE is the previously measured RPC hash of block 1.
// If using a standalone CLI, LOTUS_DATADIR names its disposable data directory.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/lotus.dart' show Mnemonic;
import 'package:lotus_dart/src/v2/regtest.g.dart' show regtestGenesisRpc;
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

final _env = Platform.environment;

Future<String> cli(List<String> args) async {
  final r = await Process.run(_env['LOTUS_CLI']!, [
    '-regtest',
    if (_env['LOTUS_DATADIR'] case final dir?) '-datadir=$dir',
    ...args,
  ]);
  if (r.exitCode != 0) throw StateError('lotus-cli rejected ${args.first}');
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
      _env.containsKey('CHRONIK_URL') &&
      _env.containsKey('LOTUS_REGTEST_BLOCK_ONE');

  test(
    'mine to Vase, spend exact URI amount, confirm through Chronik and RPC',
    () async {
      expect(constants.v2Network, V2Network.regtest);
      final checkpoint = _env['LOTUS_REGTEST_BLOCK_ONE']!;
      final chronik = ChronikV2Client(
        _env['CHRONIK_URL']!,
        regtestCheckpointRpc: checkpoint,
      );
      addTearDown(chronik.close);
      await chronik.verifyIdentity();
      final info = jsonDecode(await cli(['getblockchaininfo'])) as Map;
      final network = jsonDecode(await cli(['getnetworkinfo'])) as Map;
      expect(info['chain'], 'regtest');
      expect(network['networkactive'], isFalse);
      expect(network['connections'], 0);
      expect(await cli(['getblockhash', '0']), regtestGenesisRpc);
      expect(await cli(['getblockhash', '1']), checkpoint);

      final keys = await Keys.construct(Mnemonic().generateMnemonic());
      final receive = keys.receiveKey.address.encode();
      expect(receive, startsWith('rxpi1'));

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
      // Observe all generated outputs and give the oldest time to mature.
      await until(
        () => wallet.spendableCoins.length >= 101 && balance != null,
        'mined coins in Chronik (last error type: ${lastError.runtimeType})',
      );
      final mined = balance!;
      expect(wallet.tipHeight, start + 101);

      final receiver = await Keys.construct(Mnemonic().generateMnemonic());
      final recipient = receiver.receiveKey.address;
      final payment = parseV2PaymentUri(
        'lotus:$recipient?amount=1.000001',
        network: V2Network.regtest,
      );
      final amount = payment.amount!;
      expect(amount, BigInt.from(1000001));

      final first = await wallet.sendTransaction(payment.address, amount);
      final firstRpc = txidToRpcHex(first.txid);
      final pool = jsonDecode(await cli(['getrawmempool'])) as List;
      expect(pool, contains(firstRpc));
      expect(balance, mined - amount - first.fee);

      final second = await wallet.sendTransaction(recipient, amount);
      expect(
        jsonDecode(await cli(['getrawmempool'])) as List,
        containsAll([firstRpc, txidToRpcHex(second.txid)]),
      );
      final expected = mined - amount * BigInt.two - first.fee - second.fee;
      expect(balance, expected);

      await cli(['generatetoaddress', '1', recipient.encode()]);
      await until(
        () => wallet.tipHeight == start + 102,
        'block notification (last error type: ${lastError.runtimeType})',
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
        final confirmed = await chronik.tx(t.txid);
        expect(confirmed.height, start + 102);
        expect(confirmed.outputs.first!.value, amount);
        expect(confirmed.outputs.first!.branches.single, recipient.branchRoot);
      }
      stdout.writeln(
        'e2e: mined=$mined fees=${first.fee},${second.fee} '
        'txids=$firstRpc,${txidToRpcHex(second.txid)} '
        'sizes=${first.wire.length},${second.wire.length} '
        'final=$balance',
      );
    },
    skip: configured
        ? false
        : 'set LOTUS_CLI, CHRONIK_URL and LOTUS_REGTEST_BLOCK_ONE',
    timeout: const Timeout(Duration(minutes: 5)),
  );
}
