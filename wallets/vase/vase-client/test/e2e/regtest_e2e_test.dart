// Current-Lotus payment proof against an isolated regtest node.
// Supply loopback LOTUS_RPC_URL, LOTUS_RPC_COOKIE (the cookie file path), and
// CHRONIK_URL. A LOTUS_CLI wrapper can also provide the node RPC connection.
// Supply LOTUS_REGTEST_PROFILE with the verified local chain capture, or
// LOTUS_REGTEST_BLOCK_ONE with the RPC hash of block 1 for the built-in profile.
// LOTUS_DATADIR and LOTUS_RPC_PORT select the disposable node for a standalone CLI.
// LOTUS_TOKEN_BRANCH_ROOT selects a funded token branch fixture on the same node.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:lotus_dart/chronik.dart' as core;
import 'package:lotus_dart/chronik_v2.dart' show ChronikV2Exception;
import 'package:lotus_dart/lotus.dart' show Mnemonic;
import 'package:lotus_dart/src/v2/regtest.g.dart' show regtestGenesisRpc;
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

final _env = Platform.environment;

Future<String> rpc(List<String> args) async {
  if (_env['LOTUS_RPC_URL'] case final String address) {
    final url = Uri.parse(address);
    if (!const {'http', 'https'}.contains(url.scheme) ||
        !const {'localhost', '127.0.0.1', '::1'}.contains(url.host) ||
        url.userInfo.isNotEmpty ||
        url.hasFragment ||
        url.hasQuery) {
      throw ArgumentError('Expected a loopback RPC URL without credentials');
    }
    final cookiePath = _env['LOTUS_RPC_COOKIE'];
    if (cookiePath == null) {
      throw ArgumentError(
        'Set LOTUS_RPC_COOKIE to the private RPC cookie file',
      );
    }
    final cookie = File(cookiePath).readAsStringSync().trim();
    final method = args.first;
    final params = switch (method) {
      'generatetoaddress' ||
      'getblockhash' => [int.parse(args[1]), ...args.skip(2)],
      'getrawtransaction' => [args[1], int.parse(args[2]), args[3]],
      _ => args.sublist(1),
    };
    final req = http.Request('POST', url)
      ..followRedirects = false
      ..headers['authorization'] = 'Basic ${base64Encode(utf8.encode(cookie))}'
      ..headers['content-type'] = 'application/json'
      ..body = jsonEncode({
        'jsonrpc': '1.0',
        'id': 'mobile',
        'method': method,
        'params': params,
      });
    final client = http.Client();
    try {
      final response = await http.Response.fromStream(await client.send(req))
          .timeout(const Duration(seconds: 60));
      if (response.statusCode != 200) {
        throw StateError('The private node rejected $method');
      }
      final decoded = jsonDecode(response.body) as Map<String, dynamic>;
      if (decoded['error'] != null) {
        throw StateError('The private node rejected $method');
      }
      final result = decoded['result'];
      return result is String ? result : jsonEncode(result);
    } finally {
      client.close();
    }
  }
  final r = await Process.run(_env['LOTUS_CLI']!, [
    '-regtest',
    if (_env['LOTUS_DATADIR'] case final dir?) '-datadir=$dir',
    if (_env['LOTUS_RPC_PORT'] case final port?) '-rpcport=$port',
    ...args,
  ]);
  if (r.exitCode != 0) throw StateError('lotus-cli rejected ${args.first}');
  return (r.stdout as String).trim();
}

Future<void> until(FutureOr<bool> Function() done, String what) async {
  final deadline = DateTime.now().add(const Duration(seconds: 60));
  while (!await done()) {
    if (DateTime.now().isAfter(deadline)) throw TimeoutException(what);
    await Future<void>.delayed(const Duration(milliseconds: 200));
  }
}

void main() {
  final configured =
      (_env.containsKey('LOTUS_RPC_URL') || _env.containsKey('LOTUS_CLI')) &&
      _env.containsKey('CHRONIK_URL') &&
      (_env.containsKey('LOTUS_REGTEST_PROFILE') ||
          _env.containsKey('LOTUS_REGTEST_BLOCK_ONE'));

  test(
    'mine to Vase, spend exact URI amount, confirm through Chronik and RPC',
    () async {
      expect(constants.activeNetwork, V2Network.regtest);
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
      final info = jsonDecode(await rpc(['getblockchaininfo'])) as Map;
      final network = jsonDecode(await rpc(['getnetworkinfo'])) as Map;
      expect(info['chain'], 'regtest');
      expect(network['networkactive'], isFalse);
      expect(network['connections'], 0);
      final pinned = chronik.regtestProfile;
      final expectedGenesis = pinned == null
          ? regtestGenesisRpc
          : chronik.formatRpcHash(HEX.decode(pinned.genesis));
      expect(await rpc(['getblockhash', '0']), expectedGenesis);
      expect(await rpc(['getblockhash', '1']), chronik.checkpoint);

      if (_env['LOTUS_TOKEN_BRANCH_ROOT'] case final String root) {
        final coreChronik = core.ChronikClient(_env['CHRONIK_URL']!);
        addTearDown(coreChronik.close);
        final coins = await coreChronik.scriptUtxos('branch', root);
        final tokenCoins = coins.utxos.where(
          (coin) =>
              coin.blockHeight >= 0 &&
              coin.hasToken() &&
              !coin.token.hasTokenType(),
        );
        expect(tokenCoins, isNotEmpty);
        final nativeView = await chronik.branchUtxos([HEX.decode(root)]);
        for (final token in tokenCoins) {
          expect(token.sats.toString(), '0');
          expect(
            nativeView.utxos.where(
              (coin) =>
                  coin.output.isNativeCoin &&
                  coin.outIndex == token.outpoint.outIdx &&
                  HEX.encode(coin.txid) == HEX.encode(token.outpoint.txid),
            ),
            isEmpty,
          );
        }
      }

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

      final start = int.parse(await rpc(['getblockcount']));
      await rpc(['generatetoaddress', '101', receive]);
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
      expect(fees['schema'], 'lotus/fee-vectors/11');
      final vector = (fees['vectors'] as List)
          .cast<Map<String, dynamic>>()
          .singleWhere(
            (v) =>
                v['name'] == 'keyhash-payment-1in-2out' &&
                v['scenario'] == 'I=1',
          );
      final cost = BigInt.from(vector['cost']['transaction_cost_cu'] as int);
      final rpcQuote =
          jsonDecode(await rpc(['getfeerateinfo'])) as Map<String, dynamic>;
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
      final pool = jsonDecode(await rpc(['getrawmempool'])) as List;
      expect(pool, contains(firstRpc));
      expect(balance, mined - amount - first.fee);
      await until(() async {
        try {
          final pending = await chronik.tx(first.txid);
          expect(pending.isConfirmed, isFalse);
          expect(pending.outputs.first!.value, amount);
          return true;
        } on ChronikV2Exception catch (error) {
          if (error.statusCode == 404) return false;
          rethrow;
        }
      }, 'unconfirmed payment in Chronik');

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
        jsonDecode(await rpc(['getrawmempool'])) as List,
        containsAll([firstRpc, chronik.formatRpcHash(second.txid)]),
      );
      final expected = mined - amount * BigInt.two - first.fee - second.fee;
      expect(balance, expected);

      var tip = start + 101;
      var confirmed = false;
      for (var attempt = 0; attempt < 2 && !confirmed; attempt++) {
        await rpc(['generatetoaddress', '1', recipient.encode()]);
        tip++;
        await until(
          () => wallet.tipHeight == tip,
          'block notification (last error type: ${lastError.runtimeType})',
        );
        confirmed =
            (await chronik.tx(first.txid)).isConfirmed &&
            (await chronik.tx(second.txid)).isConfirmed;
      }
      expect(
        confirmed,
        isTrue,
        reason: 'Both payments should mine within two blocks',
      );
      await wallet.updateUtxosChronik();
      wallet.refreshBalanceLocal();
      expect(balance, expected);

      // Both payments are confirmed on chain and visible to the node wallet.
      for (final t in [first, second]) {
        final txidRpc = chronik.formatRpcHash(t.txid);
        final confirmed = await chronik.tx(t.txid);
        final height = confirmed.height!;
        expect(height, inInclusiveRange(start + 102, tip));
        final block = await rpc(['getblockhash', '$height']);
        final info = jsonDecode(
          await rpc(['getrawtransaction', txidRpc, '1', block]),
        ) as Map<String, dynamic>;
        expect(info['confirmations'], tip - height + 1);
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
    skip: configured ? false : 'set the private RPC and Chronik inputs and the verified profile or checkpoint',
    timeout: const Timeout(Duration(minutes: 5)),
  );
}
