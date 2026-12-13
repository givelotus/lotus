// Current-Lotus payment proof against an isolated regtest node.
// LOTUS_CLI names a CLI or Compose CLI wrapper. CHRONIK_URL must be loopback.
// Supply LOTUS_REGTEST_PROFILE with the verified local chain capture, or
// LOTUS_REGTEST_BLOCK_ONE with the RPC hash of block 1 for the built-in profile.
// LOTUS_DATADIR and LOTUS_RPC_PORT select the disposable node for a standalone CLI.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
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
    if (_env['LOTUS_RPC_PORT'] case final port?) '-rpcport=$port',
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
      (_env.containsKey('LOTUS_REGTEST_PROFILE') ||
          _env.containsKey('LOTUS_REGTEST_BLOCK_ONE'));

  test(
    'mine to Vase, spend exact URI amount, confirm through Chronik and RPC',
    () async {
      expect(constants.v2Network, V2Network.regtest);
      final chronik = await constants.openConfiguredChronik(
        network: V2Network.regtest,
        url: _env['CHRONIK_URL']!,
        checkpoint: _env['LOTUS_REGTEST_BLOCK_ONE'] ?? '',
        resetProfile: _env['LOTUS_REGTEST_PROFILE'],
      );
      if (chronik == null) {
        fail('Expected a loopback Chronik URL and a verified chain profile');
      }
      addTearDown(chronik.close);
      await chronik.verifyIdentity();
      final info = jsonDecode(await cli(['getblockchaininfo'])) as Map;
      final network = jsonDecode(await cli(['getnetworkinfo'])) as Map;
      expect(info['chain'], 'regtest');
      expect(network['networkactive'], isFalse);
      expect(network['connections'], 0);
      final pinned = chronik.regtestProfile;
      final expectedGenesis = pinned == null
          ? regtestGenesisRpc
          : chronik.formatRpcHash(HEX.decode(pinned.genesis));
      expect(await cli(['getblockhash', '0']), expectedGenesis);
      expect(await cli(['getblockhash', '1']), chronik.checkpoint);

      Future<Keys> freshKeys() {
        final mnemonic = Mnemonic().generateMnemonic();
        return pinned == null
            ? Keys.construct(mnemonic)
            : Keys.constructForProfile(mnemonic, null, pinned.wallet);
      }

      final keys = await freshKeys();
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

      final receiver = await freshKeys();
      final recipient = receiver.receiveKey.address;
      final payment = parseV2PaymentUri(
        'lotus:$recipient?amount=1.000001',
        network: V2Network.regtest,
      );
      final amount = payment.amount!;
      expect(amount, BigInt.from(1000001));

      final fixture = File(
        '../../../tools/lotus-v2-reference/vectors/fee_vectors.json',
      );
      final fees =
          jsonDecode(fixture.readAsStringSync()) as Map<String, dynamic>;
      expect(fees['schema'], 'lotus/fee-vectors/9');
      final vector = (fees['vectors'] as List)
          .cast<Map<String, dynamic>>()
          .singleWhere(
            (v) =>
                v['name'] == 'keyhash-payment-1in-2out' &&
                v['scenario'] == 'I=1',
          );
      final cost = BigInt.from(vector['cost']['transaction_cost_cu'] as int);
      final rpcQuote =
          jsonDecode(await cli(['getfeerateinfo'])) as Map<String, dynamic>;
      final quote = await chronik.feeParameters();
      expect(
        quote.relayAtomsPerKcu,
        BigInt.parse(rpcQuote['indexed_feerate_per_kcu'].toString()),
      );
      expect(
        quote.floorAtomsPerKcu,
        BigInt.parse(rpcQuote['floor_feerate_per_kcu'].toString()),
      );
      expect(
        quote.dustLimitAtoms,
        BigInt.parse(rpcQuote['dust_limit'].toString()),
      );
      expect(vector['coins_removed'], 0);
      final kcu = BigInt.from(1000);
      final paymentFee =
          (cost * quote.relayAtomsPerKcu + kcu - BigInt.one) ~/ kcu;
      if (quote.relayAtomsPerKcu ==
          BigInt.parse(vector['rate_per_kcu'] as String)) {
        expect(paymentFee, BigInt.parse(vector['relay_fee_atoms'] as String));
      }

      final first = await wallet.sendTransaction(payment.address, amount);
      final firstRpc = chronik.formatRpcHash(first.txid);
      final pool = jsonDecode(await cli(['getrawmempool'])) as List;
      expect(pool, contains(firstRpc));
      expect(balance, mined - amount - first.fee);

      final second = await wallet.sendTransaction(recipient, amount);
      for (final payment in [first, second]) {
        expect(payment.wire, hasLength(vector['size_bytes'] as int));
        expect(payment.tx.inputs, hasLength(vector['coins_spent'] as int));
        expect(payment.tx.outputs, hasLength(vector['coins_created'] as int));
        expect(payment.spent.every((coin) => coin.output.isNativeCoin), isTrue);
        expect(
          payment.tx.outputs.every((output) => output.isNativeCoin),
          isTrue,
        );
        expect(payment.fee, paymentFee);
      }
      expect(
        jsonDecode(await cli(['getrawmempool'])) as List,
        containsAll([firstRpc, chronik.formatRpcHash(second.txid)]),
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
        final rpc = chronik.formatRpcHash(t.txid);
        final info =
            jsonDecode(await cli(['getrawtransaction', rpc, '1', block]))
                as Map<String, dynamic>;
        expect(info['confirmations'], 1);
        final confirmed = await chronik.tx(t.txid);
        expect(confirmed.height, start + 102);
        expect(confirmed.outputs.first!.value, amount);
        expect(
          confirmed.outputs.first!.branches.single,
          receiver.receiveKey.branchRoot,
        );
      }
      stdout.writeln(
        'e2e: mined=$mined fees=${first.fee},${second.fee} '
        'txids=$firstRpc,${chronik.formatRpcHash(second.txid)} '
        'sizes=${first.wire.length},${second.wire.length} '
        'final=$balance',
      );
    },
    skip: configured
        ? false
        : 'set LOTUS_CLI, CHRONIK_URL and LOTUS_REGTEST_PROFILE or the block-one pin',
    timeout: const Timeout(Duration(minutes: 5)),
  );
}
