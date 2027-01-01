import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:fixnum/fixnum.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeBinding,
        LotusPaymentCodeNetwork,
        createLotusPaymentCodePayment,
        deriveLotusPaymentCodeKeys,
        lotusPaymentCodeNotificationMarker;
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as config;
import 'package:vase/features/gift/gift_claim_service.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

import 'support/fake_chronik.dart';
import 'support/v2_fixture.dart';

Uint8List _txid(int n) => Uint8List(32)..[0] = n;

class _MemoryPaymentStorage extends FlutterSecureStorage {
  final values = <String, String>{};

  @override
  Future<String?> read({
    required String key,
    AndroidOptions? aOptions,
    AppleOptions? iOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async => values[key];

  @override
  Future<void> write({
    required String key,
    required String? value,
    AndroidOptions? aOptions,
    AppleOptions? iOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    if (value == null) {
      values.remove(key);
    } else {
      values[key] = value;
    }
  }
}

class _UnavailablePaymentStorage extends FlutterSecureStorage {
  var readAvailable = false;

  @override
  Future<String?> read({
    required String key,
    AndroidOptions? aOptions,
    AppleOptions? iOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    if (!readAvailable) throw StateError('Secure storage unavailable');
    return super.read(key: key);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Keys keys;
  late FakeChronik chronik;
  late FakeSocket socket;
  late Wallet wallet;
  late List<WalletBalance> updates;
  final payee = fixtureKey(3).address(config.activeNetwork);
  final xpi = atomsPerXpi;

  test('only admitted test networks can open the native preview', () {
    // The public build (no selector) opens on mainnet.
    expect(config.activeNetwork, V2Network.mainnet);
    config.checkV2NetworkSelector('');
    config.checkV2NetworkSelector('regtest');
    config.checkV2NetworkSelector('testnet');
    for (final network in [V2Network.mainnet, V2Network.testnet]) {
      final chronik = config.configuredChronik(network: network)!;
      expect(chronik.publicNetwork, network);
      chronik.close();
      expect(
        () => config.configuredChronik(
          network: network,
          url: 'https://other.example',
        ),
        throwsUnsupportedError,
      );
      expect(
        () => config.configuredChronik(network: network, checkpoint: 'ab' * 32),
        throwsUnsupportedError,
      );
    }
    for (final selector in ['mainnet', 'devnet', 'typo']) {
      expect(
        () => config.checkV2NetworkSelector(selector),
        throwsUnsupportedError,
      );
    }
  });

  test('every configured client subscribes with the "branch" group', () {
    final root = Uint8List(32)..[0] = 1;
    for (final client in [
      config.configuredChronik(network: V2Network.testnet)!,
      config.configuredChronik(
        network: V2Network.regtest,
        url: 'http://127.0.0.1:18442',
        checkpoint: 'ab' * 32,
      )!,
    ]) {
      addTearDown(client.close);
      final sub = WsSub.fromBuffer(client.branchSubscription(root));
      expect(sub.script.scriptType, 'branch');
      expect(sub.script.payload, root);
    }
  });

  FakeCoin coinTo(KeyInfo key, BigInt value, {int n = 1, int height = 10}) =>
      FakeCoin(_txid(n), 0, V2Output.payment(value, key.branchRoot), height, 1);

  setUp(() {
    keys = fixtureKeys();
    chronik = FakeChronik();
    socket = FakeSocket();
    updates = [];
    wallet = Wallet(
      keys,
      chronik: chronik.client,
      paymentCodeHttpClient: chronik.paymentCodeHttpClient,
      socketFactory: (_) async => socket,
      auxRand: () => Uint8List(32),
      balanceUpdateHandler: updates.add,
    );
  });

  Future<void> refresh() async {
    await wallet.updateUtxosChronik();
    wallet.refreshBalanceLocal();
  }

  test('queries and subscribes to every key branch root', () async {
    wallet.initialize();
    await pumpEventQueue();
    final roots = {for (final k in keys.keys) HEX.encode(k.branchRoot)};
    expect(chronik.requestedRoots.last, roots);
    final subs = [for (final m in socket.sent) WsSub.fromBuffer(m)];
    expect(subs.where((s) => s.hasScript()), hasLength(roots.length));
    for (final sub in subs.where((s) => s.hasScript())) {
      expect(sub.script.scriptType, 'branch');
    }
    expect(
      socket.sent.map(HEX.encode),
      containsAll(
        keys.keys.map((key) => HEX.encode(v2BranchSubscription(key.branchRoot))),
      ),
    );
    expect(subs.any((s) => s.hasBlocks()), isTrue);
    await wallet.close();
  });

  test(
    'reconnect reloads watched addresses without a transaction event',
    () async {
      final resumed = FakeSocket();
      final firstRead = Completer<void>();
      final caughtUp = Completer<void>();
      final incoming = _txid(9);
      final output = V2Output.payment(xpi, keys.receiveKey.branchRoot);
      chronik.unconfirmed.add(
        FakeCoin(
          incoming,
          0,
          output,
          -1,
          0,
          status: TxStatus.TX_STATUS_UNCONFIRMED,
        ),
      );
      var connections = 0;
      wallet = Wallet(
        keys,
        chronik: chronik.client,
        socketFactory: (_) async => connections++ == 0 ? socket : resumed,
        reconnectDelay: const Duration(milliseconds: 1),
        balanceUpdateHandler: (balance) {
          if (socket.sent.isNotEmpty &&
              balance.unconfirmedBalance == xpi &&
              !firstRead.isCompleted) {
            firstRead.complete();
          }
          if (resumed.sent.isNotEmpty &&
              balance.frozenBalance == xpi &&
              !caughtUp.isCompleted) {
            caughtUp.complete();
          }
        },
      );
      addTearDown(wallet.close);
      wallet.initialize();
      await firstRead.future.timeout(const Duration(seconds: 5));
      chronik.unconfirmed[0] = FakeCoin(
        incoming,
        0,
        output,
        -1,
        0,
        status: TxStatus.TX_STATUS_FROZEN,
      );
      await socket.close();
      await caughtUp.future.timeout(const Duration(seconds: 5));
      expect(connections, 2);
      expect(wallet.balanceSatoshis(), xpi);
    },
  );

  test('the regtest wallet socket sends the configured branch group', () async {
    await wallet.close();
    chronik = FakeChronik(
      network: V2Network.regtest,
    );
    keys = fixtureKeys(
      network: V2Network.regtest,
      paymentCodeKeys: deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29),
    );
    wallet = Wallet(
      keys,
      chronik: chronik.client,
      paymentCodeHttpClient: chronik.paymentCodeHttpClient,
      socketFactory: (_) async => socket,
    );
    addTearDown(wallet.close);
    wallet.initialize();
    await pumpEventQueue();

    final subs = [for (final message in socket.sent) WsSub.fromBuffer(message)];
    final scripts = subs
        .where((sub) => sub.hasScript())
        .map((sub) => sub.script);
    final binding = LotusPaymentCodeBinding.forNetwork(
      LotusPaymentCodeNetwork.regtest,
    );
    expect(scripts.map((script) => script.scriptType), everyElement('branch'));
    expect(
      scripts.map((script) => HEX.encode(script.payload)),
      unorderedEquals([
        ...keys.branchRoots.map(HEX.encode),
        HEX.encode(lotusPaymentCodeNotificationMarker(binding)),
      ]),
    );
    expect(subs.where((sub) => sub.hasBlocks()), hasLength(1));
  });

  test('confirmed balance and expiry survive a failed refresh', () async {
    const expiryHeight = 262990;
    chronik.confirmed.add(
      FakeCoin(
        _txid(1),
        0,
        V2Output.payment(xpi * BigInt.two, keys.receiveKey.branchRoot),
        10,
        1,
        expiryHeight: expiryHeight,
      ),
    );
    await refresh();
    expect(wallet.balanceSatoshis(), xpi * BigInt.two);
    expect(
      wallet.spendableCoins.single.expiryHeight,
      BigInt.from(expiryHeight),
    );
    chronik.failUtxos = true;
    await expectLater(
      wallet.updateUtxosChronik(),
      throwsA(isA<ChronikV2Exception>()),
    );
    wallet.refreshBalanceLocal();
    expect(wallet.balanceSatoshis(), xpi * BigInt.two);
    expect(
      wallet.spendableCoins.single.expiryHeight,
      BigInt.from(expiryHeight),
    );
  });

  test('outputs to other branch roots are ignored', () async {
    chronik.confirmed.add(
      FakeCoin(_txid(1), 0, V2Output.payment(xpi, payee.branchRoot), 10, 1),
    );
    await refresh();
    expect(wallet.balanceSatoshis(), BigInt.zero);
  });

  test(
    'native payment state and pending spends follow index updates',
    () async {
      final original = BigInt.parse('9007199254740993');
      final received = xpi * BigInt.from(2);
      final root = keys.receiveKey.branchRoot;
      final firstSpend = LotusUnconfirmedSpend(
        txid: _txid(2),
        txStatus: TxStatus.TX_STATUS_UNCONFIRMED,
      );
      final nextSpend = LotusUnconfirmedSpend(
        txid: _txid(3),
        txStatus: TxStatus.TX_STATUS_UNCONFIRMED,
      );
      chronik.confirmed.add(
        FakeCoin(
          _txid(1),
          0,
          V2Output.payment(original, root),
          10,
          1,
          unconfirmedSpend: firstSpend,
        ),
      );
      chronik.unconfirmed.addAll([
        FakeCoin(
          _txid(2),
          0,
          V2Output.payment(received * BigInt.two, root),
          -1,
          0,
          status: TxStatus.TX_STATUS_UNCONFIRMED,
          unconfirmedSpend: nextSpend,
        ),
        FakeCoin(
          _txid(3),
          0,
          V2Output.payment(received, root),
          -1,
          0,
          status: TxStatus.TX_STATUS_UNCONFIRMED,
        ),
      ]);

      await refresh();
      expect(updates.last.confirmedBalance, original);
      expect(updates.last.unconfirmedBalance, received);
      expect(updates.last.frozenBalance, BigInt.zero);
      expect(wallet.balanceSatoshis(), received);
      expect(wallet.spendableCoins.single.txid, _txid(3));
      expect(wallet.spendableCoins.single.height, isNull);
      expect(wallet.spendableCoins.single.isCoinbase, isFalse);
      expect(
        wallet
            .constructTransaction([V2Recipient(payee, xpi)])
            .spent
            .single
            .txid,
        _txid(3),
      );

      final connected = Completer<void>();
      final frozenUpdate = Completer<WalletBalance>();
      wallet = Wallet(
        keys,
        chronik: chronik.client,
        socketFactory: (_) async => socket,
        pollingInterval: const Duration(milliseconds: 20),
        balanceUpdateHandler: (balance) {
          updates.add(balance);
          if (socket.sent.isNotEmpty && !connected.isCompleted) {
            connected.complete();
          }
          if (balance.frozenBalance == received && !frozenUpdate.isCompleted) {
            frozenUpdate.complete(balance);
          }
        },
      );
      addTearDown(wallet.close);
      wallet.initialize();
      await connected.future.timeout(const Duration(seconds: 5));
      chronik.unconfirmed[1] = FakeCoin(
        _txid(3),
        0,
        V2Output.payment(received, root),
        -1,
        0,
        status: TxStatus.TX_STATUS_FROZEN,
      );
      final frozen = await frozenUpdate.future.timeout(
        const Duration(seconds: 5),
      );
      expect(frozen.confirmedBalance, original);
      expect(frozen.unconfirmedBalance, BigInt.zero);
      expect(frozen.frozenBalance, received);
      expect(wallet.spendableCoins.single.txid, _txid(3));
      expect(
        wallet
            .constructTransaction([V2Recipient(payee, xpi)])
            .spent
            .single
            .txid,
        _txid(3),
      );

      chronik.confirmed
        ..clear()
        ..add(
          coinTo(keys.receiveKey, received, n: 3, height: chronik.tipHeight),
        );
      chronik.unconfirmed.clear();
      await refresh();
      expect(updates.last.confirmedBalance, received);
      expect(updates.last.unconfirmedBalance, BigInt.zero);
      expect(updates.last.frozenBalance, BigInt.zero);
      expect(wallet.balanceSatoshis(), received);
      expect(wallet.spendableCoins.single.height, chronik.tipHeight);
    },
  );

  test('a mempool receive counts once, before and after it confirms', () async {
    final incoming = _txid(9);
    final lookup = chronik.formatRpcHash(incoming);
    chronik.mempool[lookup] = FakeChronik.pbTx(
      incoming,
      [V2Output.payment(xpi, keys.receiveKey.branchRoot)],
      [V2Outpoint(_txid(8), 0)],
    );
    await wallet.handleSocketMessage(
      txMsg(TxMsgType.TX_ADDED_TO_MEMPOOL, incoming),
    );
    expect(wallet.balanceSatoshis(), xpi);
    chronik.mineMempool();
    await wallet.handleSocketMessage(txMsg(TxMsgType.TX_CONFIRMED, incoming));
    expect(wallet.balanceSatoshis(), xpi);
    expect(wallet.spendableCoins.single.height, chronik.tipHeight);
  });

  test('a mempool receive that is removed stops counting', () async {
    final incoming = _txid(9);
    final lookup = chronik.formatRpcHash(incoming);
    chronik.mempool[lookup] = FakeChronik.pbTx(
      incoming,
      [V2Output.payment(xpi, keys.receiveKey.branchRoot)],
      [V2Outpoint(_txid(8), 0)],
    );
    await wallet.handleSocketMessage(
      txMsg(TxMsgType.TX_ADDED_TO_MEMPOOL, incoming),
    );
    chronik.mempool.clear();
    await wallet.handleSocketMessage(
      txMsg(TxMsgType.TX_REMOVED_FROM_MEMPOOL, incoming),
    );
    expect(wallet.balanceSatoshis(), BigInt.zero);
  });

  test(
    'freeze events change a watched receive without an HTTP request',
    () async {
      final incoming = _txid(9);
      final lookup = chronik.formatRpcHash(incoming);
      final output = V2Output.payment(xpi, keys.receiveKey.branchRoot);
      chronik.mempool[lookup] = FakeChronik.pbTx(
        incoming,
        [output],
        [V2Outpoint(_txid(8), 0)],
      );
      chronik.unconfirmed.add(
        FakeCoin(
          incoming,
          0,
          output,
          -1,
          0,
          status: TxStatus.TX_STATUS_UNCONFIRMED,
        ),
      );
      await wallet.handleSocketMessage(
        txMsg(TxMsgType.TX_ADDED_TO_MEMPOOL, incoming),
      );
      expect(updates.last.unconfirmedBalance, xpi);
      final requests = chronik.requestedPaths.length;

      for (final status in [
        TxStatus.TX_STATUS_FROZEN,
        null, // The node omits the zero value when a payment leaves the frozen set.
        TxStatus.TX_STATUS_FROZEN,
      ]) {
        await wallet.handleSocketMessage(
          txMsg(TxMsgType.TX_STATUS_CHANGED, incoming, status: status),
        );
        final frozen = status == TxStatus.TX_STATUS_FROZEN;
        expect(updates.last.frozenBalance, frozen ? xpi : BigInt.zero);
        expect(updates.last.unconfirmedBalance, frozen ? BigInt.zero : xpi);
        expect(wallet.balanceSatoshis(), xpi);
        expect(chronik.requestedPaths, hasLength(requests));
      }

      final unknown = MsgTx(txid: incoming);
      unknown.unknownFields.mergeVarintField(
        unknown.getTagNumber('msgType')!,
        Int64(125),
      );
      final notifications = updates.length;
      await wallet.handleSocketMessage(WsMsg(tx: unknown).writeToBuffer());
      expect(updates, hasLength(notifications));
      expect(chronik.requestedPaths, hasLength(requests));
      expect(updates.last.frozenBalance, xpi);

      chronik.unconfirmed.clear();
      chronik.mineMempool();
      await wallet.handleSocketMessage(txMsg(TxMsgType.TX_CONFIRMED, incoming));
      expect(updates.skip(notifications), hasLength(1));
      expect(updates.last.frozenBalance, BigInt.zero);
      expect(updates.last.unconfirmedBalance, BigInt.zero);
      expect(updates.last.confirmedBalance, xpi);
    },
  );

  test('send signs, broadcasts and leaves only pending change', () async {
    chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.two));
    await refresh();
    final built = await wallet.sendTransaction(payee, xpi);
    expect(chronik.broadcasts.single, built.wire);
    final tx = V2Transaction.decode(built.wire);
    expect(tx.outputs.first.value, xpi);
    expect(tx.outputs.first.branches.single, payee.branchRoot);
    expect(tx.outputs.last.branches.single, keys.changeKey(0).branchRoot);
    expect(
      built.fee,
      V2FeePolicy.indexed(await chronik.client.feeParameters()).requiredFee(
        built.wire.length,
        1,
        coinsCreated: 2,
      ),
    );
    final change = xpi - built.fee;
    expect(wallet.balanceSatoshis(), change);
    final requests = chronik.requestedPaths.length;
    await wallet.handleSocketMessage(
      txMsg(
        TxMsgType.TX_STATUS_CHANGED,
        built.txid,
        status: TxStatus.TX_STATUS_FROZEN,
      ),
    );
    expect(updates.last.frozenBalance, change);
    expect(updates.last.unconfirmedBalance, BigInt.zero);
    expect(chronik.requestedPaths, hasLength(requests));
    // The pending change stays counted once it confirms.
    chronik.mineMempool();
    await wallet.handleSocketMessage(txMsg(TxMsgType.TX_CONFIRMED, built.txid));
    expect(wallet.balanceSatoshis(), change);
    expect(updates.last.confirmedBalance, change);
    expect(updates.last.frozenBalance, BigInt.zero);
    expect(wallet.spendableCoins.single.txid, built.txid);
  });

  for (final staysMismatched in [false, true]) {
    test(
      staysMismatched
          ? 'send leaves no reservation when the fee tip still differs after a refresh'
          : 'send refreshes its inputs when the fee tip changes at the same height',
      () async {
        await wallet.close();
        final storage = _MemoryPaymentStorage();
        var signatures = 0;
        wallet = Wallet(
          keys,
          chronik: chronik.client,
          paymentStorage: storage,
          auxRand: () {
            signatures++;
            return Uint8List(32);
          },
        );
        addTearDown(wallet.close);
        final vectors =
            jsonDecode(
                  File(
                    '../../../tools/lotus-v2-reference/vectors/fee_vectors.json',
                  ).readAsStringSync(),
                )
                as Map<String, dynamic>;
        expect(vectors['schema'], 'lotus/fee-vectors/11');
        final rate = (vectors['rate_vectors'] as List)
            .cast<Map<String, dynamic>>()
            .singleWhere((row) => row['name'] == 'regtest-launch-h=101');
        final payment = (vectors['vectors'] as List)
            .cast<Map<String, dynamic>>()
            .singleWhere(
              (row) =>
                  row['name'] == 'keyhash-payment-1in-2out' &&
                  row['scenario'] == 'I=1',
            );
        chronik.feeRelayAtomsPerKcu = int.parse(rate['rate_per_kcu'] as String);
        chronik.feeFloorAtomsPerKcu = int.parse(
          rate['floor_rate_per_kcu'] as String,
        );
        chronik.feeDustAtoms = int.parse(rate['dust_limit_atoms'] as String);
        chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.from(10)));
        await refresh();
        final height = wallet.tipHeight;
        final reads = chronik.requestedRoots.length;
        expect(wallet.spendableCoins.single.txid, _txid(1));

        chronik.tipHash = '01${'ee' * 31}';
        chronik.confirmed
          ..clear()
          ..add(coinTo(keys.receiveKey, xpi * BigInt.from(10), n: 2));
        if (staysMismatched) {
          chronik.feeTipHash = '02${'ee' * 31}';
          await expectLater(
            wallet.sendTransaction(payee, xpi * BigInt.from(3)),
            throwsStateError,
          );
          expect(chronik.requestedRoots, hasLength(reads + 1));
          expect(signatures, 0);
          expect(storage.values, isEmpty);
          expect(chronik.broadcasts, isEmpty);
          chronik.feeTipHash = null;
        }

        final sent = await wallet.sendTransaction(payee, xpi * BigInt.from(3));
        expect(chronik.requestedRoots, hasLength(reads + 1));
        expect(wallet.tipHeight, height);
        expect(sent.spent.single.txid, _txid(2));
        expect(sent.wire, hasLength(payment['size_bytes'] as int));
        expect(sent.fee, BigInt.parse(payment['relay_fee_atoms'] as String));
        expect(signatures, 1);
        expect(chronik.broadcasts.single, sent.wire);
      },
    );
  }

  test('send refuses a hostile index fee rate before signing', () async {
    chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.from(1000000)));
    await refresh();
    chronik.feeRelayAtomsPerKcu = 1000000000000;
    chronik.feeFloorAtomsPerKcu = 1000000000000;
    await expectLater(
      wallet.sendTransaction(payee, xpi),
      throwsA(isA<PaymentFeeExceededException>()),
    );
    expect(chronik.broadcasts, isEmpty);
    expect(wallet.balanceSatoshis(), xpi * BigInt.from(1000000));
  });

  test('send pays the quoted fee and refuses a higher live fee', () async {
    chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.two));
    await refresh();
    final quoted = await wallet.quoteTransaction(payee, xpi);
    chronik.feeRelayAtomsPerKcu *= 2;
    await expectLater(
      wallet.sendTransaction(payee, xpi, expectedFee: quoted),
      throwsA(
        isA<PaymentFeeChangedException>().having(
          (e) => e.fee,
          'fee',
          isNot(quoted),
        ),
      ),
    );
    expect(chronik.broadcasts, isEmpty);
    final requoted = await wallet.quoteTransaction(payee, xpi);
    expect(requoted, greaterThan(quoted));
    final sent = await wallet.sendTransaction(
      payee,
      xpi,
      expectedFee: requoted,
    );
    expect(sent.fee, requoted);
    expect(chronik.broadcasts.single, sent.wire);
  });

  test('send requires the node fee quote before broadcasting', () async {
    chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.two));
    await refresh();
    chronik.omitFeeQuote = true;
    await expectLater(
      wallet.sendTransaction(payee, xpi),
      throwsFormatException,
    );
    expect(chronik.broadcasts, isEmpty);
    expect(wallet.balanceSatoshis(), xpi * BigInt.two);
  });

  test('pinned regtest wallets send and recover a payment to a code', () async {
    const seed =
        'abandon abandon abandon abandon abandon abandon abandon '
        'abandon abandon abandon abandon about';
    const domain = LotusCommitmentDomain.reset;
    final pins = ChronikRegtestProfile(
      wallet: LotusWalletProfile.explicit(
        network: V2Network.regtest,
        chainId: HEX.decode('11' * 32),
        commitments: domain,
      ),
      genesis: '22' * 32,
      indexProfile: '33' * 32,
      blockOne: '44' * 32,
    );
    final senderKeys = await Keys.constructForProfile(seed, null, pins.wallet);
    final receiverKeys = await Keys.constructForProfile(
      seed,
      'receiver',
      pins.wallet,
    );
    final fundingRoot = senderKeys.receiveKey.branchRoot;
    final funding = V2Output.payment(xpi * BigInt.two, fundingRoot);
    final descriptor = LotusPaymentCodeNetwork.forRegtestProfile(pins);
    final marker = lotusPaymentCodeNotificationMarker(
      LotusPaymentCodeBinding.forNetwork(descriptor),
    );
    expect(
      marker,
      isNot(
        lotusPaymentCodeNotificationMarker(
          LotusPaymentCodeBinding.forNetwork(LotusPaymentCodeNetwork.regtest),
        ),
      ),
    );

    final paths = <String>[];
    final broadcasts = <List<int>>[];
    final destinationQueries = <List<int>>[];
    var blockOne = pins.blockOne;
    V2BuiltTransaction? confirmed;
    V2BuiltTransaction? pending;
    String? incompleteRoute;

    BranchMatch record(
      List<int> txid,
      int outIndex,
      V2Output output,
      int? height, {
      TxStatus status = TxStatus.TX_STATUS_CONFIRMED,
    }) => BranchMatch(
      record: LotusOutputRecord(
        txid: txid,
        outIdx: outIndex,
        flags: output.flags,
        isBurn: output.isBurn,
        value: Int64.parseInt(output.value.toString()),
        branches: output.branches,
        paths: [
          for (final path in output.paths) LotusBranchPath(indices: path),
        ],
        creation: height == null
            ? null
            : LotusTxLocation(
                blockId: _txid(2),
                height: Int64(height),
                txIndex: 1,
              ),
        txStatus: status,
      ),
    );

    late final ChronikV2Client client;
    final transport = MockClient((request) async {
      final path = request.url.path;
      paths.add(path);
      expect(request.followRedirects, isFalse);
      final payment = confirmed;
      final waiting = pending;
      final tipHeight = payment == null ? 200 : 201;
      final tip = _txid(payment == null ? 99 : 100);
      final complete = path != incompleteRoute;
      final coverage = LotusCoverage(
        throughHeight: Int64(tipHeight),
        complete: complete,
        scope: 'canonical_confirmed',
      );
      LotusSnapshot snapshot() => LotusSnapshot(
        chainId: pins.wallet.chainId,
        genesis: HEX.decode(pins.genesis),
        profileId: HEX.decode(pins.indexProfile),
        tip: tip,
        height: Int64(tipHeight),
      );
      if (path.startsWith('/tx/')) {
        final confirmedPayment = payment!;
        expect(
          path,
          '/tx/${client.formatRpcHash(confirmedPayment.txid)}',
        );
        return http.Response.bytes(
          FakeChronik.pbTx(confirmedPayment.txid, confirmedPayment.tx.outputs, [
            V2Outpoint(_txid(1), 0),
          ], height: tipHeight).writeToBuffer(),
          200,
        );
      }
      final data = switch (path) {
        '/status' => LotusStatusResponse(
          ready: true,
          binding: LotusBinding(
            chainId: pins.wallet.chainId,
            genesis: HEX.decode(pins.genesis),
            profileId: HEX.decode(pins.indexProfile),
          ),
          capabilities: LotusCapabilities(branches: true, outputs: true),
          authoritativeAnchor: LotusAnchor(
            blockId: tip,
            height: Int64(tipHeight),
          ),
          feeRate: LotusFeeRate(
            height: Int64(tipHeight),
            atomsPerKcu: Int64(14800),
            floorAtomsPerKcu: Int64(3700),
          ),
          dustLimitAtoms: Int64(10000),
        ).writeToBuffer(),
        '/block/0' => Block(
          blockInfo: BlockInfo(height: 0, hash: HEX.decode(pins.genesis)),
        ).writeToBuffer(),
        '/block/1' => Block(
          blockInfo: BlockInfo(height: 1, hash: HEX.decode(blockOne)),
        ).writeToBuffer(),
        '/branches/outputs' => () {
          final query = BranchQueryRequest.fromBuffer(request.bodyBytes);
          final items = <BranchMatch>[];
          if (query.includeBurn) {
            expect(query.anyBranch.single, marker);
            if (payment != null) {
              items.add(
                record(payment.txid, 1, payment.tx.outputs[1], tipHeight),
              );
            }
          } else {
            final destination = payment!.tx.outputs.first;
            expect(request.url.queryParameters['snapshot_token'], 'aabb');
            expect(query.anyBranch.single, destination.branches.single);
            destinationQueries.add(query.anyBranch.single);
            items.add(record(payment.txid, 0, destination, tipHeight));
          }
          return BranchQueryResponse(
            snapshot: snapshot(),
            snapshotToken: 'aabb',
            coverage: coverage,
            items: complete ? items : [],
            unconfirmedItems: [
              if (complete && query.includeBurn && waiting != null)
                record(
                  waiting.txid,
                  1,
                  waiting.tx.outputs[1],
                  null,
                  status: TxStatus.TX_STATUS_FROZEN,
                ),
            ],
            exhausted: true,
          ).writeToBuffer();
        }(),
        '/branches/utxos' => () {
          final query = BranchQueryRequest.fromBuffer(request.bodyBytes);
          final roots = query.anyBranch.map(HEX.encode).toSet();
          expect(request.url.queryParameters['snapshot_token'], 'aabb');
          return BranchQueryResponse(
            snapshot: snapshot(),
            snapshotToken: 'aabb',
            coverage: coverage,
            items: [
              if (complete &&
                  payment == null &&
                  roots.contains(HEX.encode(fundingRoot)))
                record(_txid(1), 0, funding, 42),
              if (complete && payment != null)
                for (var i = 0; i < payment.tx.outputs.length; i++)
                  if (!payment.tx.outputs[i].isBurn &&
                      roots.contains(
                        HEX.encode(payment.tx.outputs[i].branches.single),
                      ))
                    record(payment.txid, i, payment.tx.outputs[i], tipHeight),
            ],
            unconfirmedItems: [
              if (complete && waiting != null)
                for (var i = 0; i < waiting.tx.outputs.length; i++)
                  if (!waiting.tx.outputs[i].isBurn &&
                      roots.contains(
                        HEX.encode(waiting.tx.outputs[i].branches.single),
                      ))
                    record(
                      waiting.txid,
                      i,
                      waiting.tx.outputs[i],
                      null,
                      status: TxStatus.TX_STATUS_FROZEN,
                    ),
            ],
            exhausted: true,
          ).writeToBuffer();
        }(),
        '/broadcast-tx' => () {
          final wire = BroadcastTxRequest.fromBuffer(request.bodyBytes).rawTx;
          broadcasts.add(wire);
          final tx = V2Transaction.decode(Uint8List.fromList(wire));
          return BroadcastTxResponse(
            txid: tx.identities(pins.wallet.chainId, commitments: domain).txid,
          ).writeToBuffer();
        }(),
        _ => throw StateError('Unexpected request: $path'),
      };
      return http.Response.bytes(data, 200);
    });
    addTearDown(transport.close);
    client = await ChronikV2Client.openPinnedRegtest(
      'https://127.0.0.1',
      profile: pins,
      client: transport,
    );
    final storage = _MemoryPaymentStorage();
    final balanceReady = Completer<void>();
    final sender = Wallet(
      senderKeys,
      chronik: client,
      paymentStorage: storage,
      socketFactory: (_) async => fail('Pinned HTTPS wallet opened a socket'),
      balanceUpdateHandler: (balance) {
        if (balance.balance == funding.value && !balanceReady.isCompleted) {
          balanceReady.complete();
        }
      },
    );
    addTearDown(sender.close);

    expect(sender.supportsGiftLinks, isFalse);
    paths.clear();
    await expectLater(
      sender.sendTransaction(V2Address.root(sender.network, fundingRoot), xpi),
      throwsA(isA<V2PaymentException>()),
    );
    final gifts = PendingGiftsStore(storage: storage);
    addTearDown(gifts.dispose);
    await expectLater(
      createAndFundGift(
        wallet: sender,
        giftAtoms: xpi,
        pendingGiftsStore: gifts,
      ),
      throwsStateError,
    );
    expect(paths, isEmpty);

    blockOne = '55' * 32;
    await expectLater(sender.updateUtxosChronik(), throwsStateError);
    expect(paths, ['/status', '/status', '/block/0', '/block/1']);
    blockOne = pins.blockOne;
    paths.clear();
    sender.initialize();
    await balanceReady.future.timeout(const Duration(seconds: 5));
    expect(sender.balanceSatoshis(), funding.value);
    expect(paths.where((path) => path.startsWith('/branches/')), [
      '/branches/outputs',
      '/branches/utxos',
    ]);

    final built = await sender.sendPaymentCodeTransaction(
      receiverKeys.paymentCodeKeys!.code,
      xpi,
    );
    expect(broadcasts.single, built.wire);
    expect(built.tx.outputs[1].isBurn, isTrue);
    expect(built.tx.outputs[1].value, BigInt.zero);
    expect(built.tx.outputs[1].branches.first, marker);
    expect(built.change!.branches.single, senderKeys.changeKey(0).branchRoot);
    final receiverStorage = _MemoryPaymentStorage();
    final receiverUpdates = <WalletBalance>[];
    final receiver = Wallet(
      receiverKeys,
      chronik: client,
      paymentStorage: receiverStorage,
      balanceUpdateHandler: receiverUpdates.add,
    );
    addTearDown(receiver.close);
    pending = built;
    await receiver.updateUtxosChronik();
    receiver.refreshBalanceLocal();
    expect(receiver.spendableCoins.single.txid, built.txid);
    expect(receiver.spendableCoins.single.height, isNull);
    expect(receiverUpdates.last.confirmedBalance, BigInt.zero);
    expect(receiverUpdates.last.frozenBalance, xpi);
    expect(destinationQueries, isEmpty);
    expect(jsonDecode(receiverStorage.values.values.single), {
      'version': 1,
      'outpoints': [],
    });

    pending = null;
    await receiver.updateUtxosChronik();
    receiver.refreshBalanceLocal();
    expect(receiver.spendableCoins, isEmpty);
    expect(receiverUpdates.last.frozenBalance, BigInt.zero);

    confirmed = built;
    await sender.updateUtxosChronik();
    sender.refreshBalanceLocal();
    expect(sender.spendableCoins.single.height, 201);
    expect(sender.balanceSatoshis(), built.change!.value);

    await receiver.updateUtxosChronik();
    receiver.refreshBalanceLocal();
    expect(destinationQueries.single, built.tx.outputs.first.branches.single);
    expect(receiver.balanceSatoshis(), xpi);
    expect(receiverUpdates.last.confirmedBalance, xpi);
    expect(receiver.spendableCoins.single.txid, built.txid);

    final recoveredStorage = Map.of(receiverStorage.values);
    for (final route in ['/branches/outputs', '/branches/utxos']) {
      incompleteRoute = route;
      await expectLater(receiver.updateUtxosChronik(), throwsStateError);
      receiver.refreshBalanceLocal();
      expect(receiver.balanceSatoshis(), xpi);
      expect(receiver.spendableCoins.single.txid, built.txid);
      expect(receiverStorage.values, recoveredStorage);
    }
    incompleteRoute = null;

    final recovered = await receiver.sendTransaction(
      fixtureKey(7).address(receiver.network),
      xpi ~/ BigInt.two,
    );
    expect(broadcasts.last, recovered.wire);
    expect(recovered.spent.single.txid, built.txid);
    final message = v2SignatureMessage(
      tx: recovered.tx,
      chainId: pins.wallet.chainId,
      coins: [built.tx.outputs.first],
      inputIndex: 0,
      witnessIndex: 0,
      commitments: domain,
    );
    final args = recovered.tx.inputs.single.witnesses.single.arguments;
    expect(verifyV2Signature(args.first, message, args.last), isTrue);
  });

  test(
    'payment-code send includes one-time payment and recognition burn',
    () async {
      chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.two));
      await refresh();

      final paymentCode = deriveLotusPaymentCodeKeys(
        Uint8List(32)..[31] = 0x29,
      ).code;
      final built = await wallet.sendPaymentCodeTransaction(paymentCode, xpi);
      expect(chronik.broadcasts.single, built.wire);

      final transaction = V2Transaction.decode(built.wire);
      final burns = transaction.outputs
          .where((output) => output.isBurn)
          .toList();
      expect(burns, hasLength(1));
      expect(burns.single.value, BigInt.zero);
      expect(burns.single.branches, hasLength(3));
      expect(
        burns.single.branches.every((branch) => branch.length == 32),
        isTrue,
      );
      expect(
        transaction.outputs.where(
          (output) => output.isNativeCoin && output.value == xpi,
        ),
        hasLength(1),
      );
    },
  );

  test('recovered payment-code output is added as a spendable coin', () async {
    await wallet.close();
    final paymentKeys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
    chronik = FakeChronik(network: V2Network.regtest);
    keys = fixtureKeys(
      network: V2Network.regtest,
      paymentCodeKeys: paymentKeys,
    );
    wallet = Wallet(
      keys,
      chronik: chronik.client,
      paymentCodeHttpClient: chronik.paymentCodeHttpClient,
      auxRand: () => Uint8List(32),
    );
    final descriptor = LotusPaymentCodeNetwork.regtest;
    final binding = LotusPaymentCodeBinding.forNetwork(descriptor);
    final target = createLotusPaymentCodePayment(
      descriptor,
      binding,
      paymentKeys.code,
      Uint8List(32)..[31] = 7,
    );
    chronik.explorerHistory[HEX.encode(target.notificationMarker)] = [
      {
        'outpoint': {'txid': HEX.encode(_txid(54)), 'out_idx': 0},
        'record': {
          'is_burn': true,
          'txid': HEX.encode(_txid(54)),
          'out_idx': 0,
          'branches': [
            HEX.encode(target.notificationMarker),
            HEX.encode(target.ephemeralPublicKey),
            HEX.encode(target.recognitionTag),
          ],
        },
      },
    ];
    chronik.explorerHistory[HEX.encode(target.destinationRoot)] = [
      {
        'record': {
          'branches': [HEX.encode(target.destinationRoot)],
        },
      },
    ];
    chronik.confirmed.add(
      FakeCoin(
        _txid(55),
        1,
        V2Output.payment(xpi * BigInt.two, target.destinationRoot),
        20,
        1,
      ),
    );

    await refresh();

    expect(wallet.balanceSatoshis(), xpi * BigInt.two);
    expect(wallet.spendableCoins, hasLength(1));
    final recovered = wallet.spendableCoins.single;
    expect(recovered.key.branchRoot, target.destinationRoot);
    expect(
      recovered.outpointKey,
      '${V2Network.regtest.transactionIdHex(_txid(55))}:1',
    );
    final payment = wallet.constructTransaction([
      V2Recipient(fixtureKey(3).address(V2Network.regtest), xpi),
    ]);
    expect(payment.spent.single.key.branchRoot, target.destinationRoot);
    expect(
      chronik.requestedRoots.last,
      contains(HEX.encode(target.destinationRoot)),
    );
    for (final branch in target.notificationBranches) {
      expect(branch, hasLength(32));
    }
    target.destroy();
    paymentKeys.destroy();
  });

  test(
    'public wallet pins recovery to its verified checkpoint and keeps its last complete view',
    () async {
      final paymentKeys = deriveLotusPaymentCodeKeys(
        Uint8List(32)..[31] = 0x35,
      );
      final publicKeys = fixtureKeys(
        network: V2Network.testnet,
        paymentCodeKeys: paymentKeys,
      );
      final descriptor = LotusPaymentCodeNetwork.testnet;
      final target = createLotusPaymentCodePayment(
        descriptor,
        LotusPaymentCodeBinding.forNetwork(descriptor),
        paymentKeys.code,
        Uint8List(32)..[31] = 7,
      );
      addTearDown(target.destroy);

      final blockOne = '25' * 32;
      final indexProfile = '37' * 32;
      final binding = LotusBinding(
        chainId: HEX.decode(descriptor.chainId),
        genesis: HEX.decode(descriptor.genesisHash),
        profileId: HEX.decode(indexProfile),
      );
      final snapshot = LotusSnapshot(
        chainId: binding.chainId,
        genesis: binding.genesis,
        profileId: binding.profileId,
        tip: _txid(99),
        height: Int64(200),
      );
      var token = 'aabb';
      final root = publicKeys.receiveKey.branchRoot;
      final notificationId = _txid(50);
      final recoveredId = _txid(51);
      final normalId = _txid(52);
      final requests = <String>[];
      String? partialRoute;
      String? staleRoute;
      var blocksWhileReading = 0;
      var wrongCheckpoint = false;
      var removeNotification = false;
      var failPendingLookup = false;
      Tx? indexedPayment;

      BranchMatch coin(List<int> txid, List<int> branch, int expiry) =>
          BranchMatch(
            record: LotusOutputRecord(
              txid: txid,
              value: Int64.parseInt(xpi.toString()),
              branches: [branch],
              paths: [
                LotusBranchPath(indices: [0]),
              ],
              expiryHeight: Int64(expiry),
              creation: LotusTxLocation(
                blockId: _txid(2),
                height: Int64(42),
                txIndex: 1,
              ),
            ),
          );

      final transport = MockClient((request) async {
        expect(request.url.origin, ChronikV2Client.publicTestnetGateway);
        final path = request.url.pathSegments.last;
        requests.add(path);
        if (path == 'status') {
          expect(request.url.path, '/api/v1/chronik/status');
          return http.Response.bytes(
            LotusStatusResponse(
              ready: true,
              binding: binding,
              capabilities: LotusCapabilities(branches: true, outputs: true),
              authoritativeAnchor: LotusAnchor(
                blockId: snapshot.tip,
                height: snapshot.height,
              ),
              feeRate: LotusFeeRate(
                atomsPerKcu: Int64(14800),
                floorAtomsPerKcu: Int64(3700),
                height: snapshot.height,
              ),
              dustLimitAtoms: Int64(10000),
            ).writeToBuffer(),
            200,
          );
        }
        if (path == '0' || path == '1') {
          expect(
            request.url.path,
            '/api/v1/chronik/explorer/blocks/by-height/$path',
          );
          final height = int.parse(path);
          expect(
            request.url.queryParameters['snapshot_token'],
            height == 0 ? null : token,
          );
          return http.Response.bytes(
            LotusBlockResponse(
              snapshot: snapshot,
              snapshotToken: token,
              block: LotusBlockDetail(
                summary: LotusBlockSummary(
                  height: Int64(height),
                  blockId: height == 0
                      ? binding.genesis
                      : wrongCheckpoint
                      ? _txid(1)
                      : HEX.decode(blockOne),
                  status: 'confirmed',
                ),
              ),
            ).writeToBuffer(),
            200,
          );
        }
        if (path == 'broadcast-tx') {
          final raw = BroadcastTxRequest.fromBuffer(request.bodyBytes).rawTx;
          final tx = V2Transaction.decode(Uint8List.fromList(raw));
          final id = tx.identities(binding.chainId).txid;
          indexedPayment = FakeChronik.pbTx(id, tx.outputs, [
            for (final input in tx.inputs)
              V2Outpoint(input.prevTxid, input.prevIndex),
          ]);
          return http.Response.bytes(
            BroadcastTxResponse(txid: id).writeToBuffer(),
            200,
          );
        }
        if (request.url.pathSegments.contains('tx')) {
          final payment = indexedPayment!;
          expect(
            path,
            V2Network.testnet.transactionIdHex(payment.txid),
          );
          if (failPendingLookup) {
            return http.Response.bytes(
              LotusError(
                code: 'index_unavailable',
                message: 'Try again',
              ).writeToBuffer(),
              503,
            );
          }
          return http.Response.bytes(payment.writeToBuffer(), 200);
        }
        expect(path, anyOf('outputs', 'utxos'));
        expect(request.url.path, '/api/v1/chronik/branches/$path');
        expect(request.headers['origin'], ChronikV2Client.publicTestnetGateway);
        expect(request.followRedirects, isFalse);
        expect(request.url.queryParameters['snapshot_token'], token);
        if (path == 'utxos' && blocksWhileReading > 0) {
          snapshot.tip = _txid(100 + blocksWhileReading--);
          return http.Response.bytes(
            LotusError(
              code: 'stale_snapshot',
              message: 'The tip changed',
            ).writeToBuffer(),
            409,
          );
        }
        if (path == staleRoute) {
          return http.Response.bytes(
            LotusError(
              code: 'stale_snapshot',
              message: 'The tip changed',
            ).writeToBuffer(),
            409,
          );
        }
        final query = BranchQueryRequest.fromBuffer(request.bodyBytes);
        final queries = query.anyBranch.map(HEX.encode).toSet();
        final complete = path != partialRoute;
        final page = BranchQueryResponse(
          snapshot: snapshot,
          snapshotToken: token,
          coverage: LotusCoverage(
            complete: complete,
            scope: 'canonical_confirmed',
            throughHeight: snapshot.height,
          ),
          exhausted: true,
          items: [
            if (complete && !removeNotification && query.includeBurn)
              BranchMatch(
                record: LotusOutputRecord(
                  txid: notificationId,
                  isBurn: true,
                  branches: target.notificationBranches,
                ),
              ),
            if (complete && path == 'utxos') ...[
              if (queries.contains(HEX.encode(root))) coin(normalId, root, 900),
              if (!removeNotification &&
                  queries.contains(HEX.encode(target.destinationRoot)))
                coin(recoveredId, target.destinationRoot, 1100),
            ],
          ],
        );
        return http.Response.bytes(page.writeToBuffer(), 200);
      });
      addTearDown(transport.close);
      final client = ChronikV2Client.publicTestnetFixture(
        client: transport,
        blockOne: blockOne,
        indexProfile: indexProfile,
      );
      addTearDown(client.close);
      final storage = _MemoryPaymentStorage();
      final publicWallet = Wallet(
        publicKeys,
        chronik: client,
        paymentCodeHttpClient: transport,
        paymentStorage: storage,
      );
      addTearDown(publicWallet.close);

      await publicWallet.updateUtxosChronik();
      publicWallet.refreshBalanceLocal();
      expect(requests, ['status', '0', '1', 'outputs', 'outputs', 'utxos']);
      final saved = Map.of(storage.values);
      final notificationCacheKey = saved.keys.single;
      expect(saved.values.single, contains('${HEX.encode(notificationId)}:0'));

      void expectInstalledView() {
        publicWallet.refreshBalanceLocal();
        expect(publicWallet.balanceSatoshis(), xpi * BigInt.two);
        expect(
          {
            for (final coin in publicWallet.spendableCoins)
              HEX.encode(coin.txid): coin.expiryHeight,
          },
          {
            HEX.encode(normalId): BigInt.from(900),
            HEX.encode(recoveredId): BigInt.from(1100),
          },
        );
        expect(storage.values, saved);
      }

      expectInstalledView();

      requests.clear();
      wrongCheckpoint = true;
      await expectLater(publicWallet.updateUtxosChronik(), throwsStateError);
      expect(requests, ['status', '0', '1']);
      expectInstalledView();
      wrongCheckpoint = false;

      for (final route in ['outputs', 'utxos']) {
        partialRoute = route;
        await expectLater(publicWallet.updateUtxosChronik(), throwsStateError);
        expectInstalledView();
      }
      partialRoute = null;
      for (final route in ['outputs', 'utxos']) {
        staleRoute = route;
        await expectLater(
          publicWallet.updateUtxosChronik(),
          throwsA(
            isA<ChronikV2Exception>().having(
              (error) => error.code,
              'code',
              'stale_snapshot',
            ),
          ),
        );
        expectInstalledView();
      }
      staleRoute = null;
      // Coins of strangers can make a reading longer than the time to a block (A9).
      blocksWhileReading = 6;
      await publicWallet.updateUtxosChronik();
      expect(blocksWhileReading, 0);
      expectInstalledView();
      token = 'bbcc';
      snapshot.tip = _txid(98);
      removeNotification = true;
      await publicWallet.updateUtxosChronik();
      publicWallet.refreshBalanceLocal();
      expect(publicWallet.balanceSatoshis(), xpi);
      expect(publicWallet.spendableCoins.single.txid, normalId);
      expect(jsonDecode(storage.values.values.single)['outpoints'], isEmpty);

      final sent = await publicWallet.sendTransaction(
        fixtureKey(3).address(V2Network.testnet),
        xpi ~/ BigInt.two,
      );
      final beforeLookup = Map.of(storage.values);
      final pendingChange = sent.change!.value;
      expect(publicWallet.balanceSatoshis(), pendingChange);

      token = 'ccdd';
      snapshot.tip = _txid(97);
      removeNotification = false;
      failPendingLookup = true;
      await expectLater(
        publicWallet.updateUtxosChronik(),
        throwsA(
          isA<ChronikV2Exception>().having(
            (error) => error.statusCode,
            'status',
            503,
          ),
        ),
      );
      publicWallet.refreshBalanceLocal();
      expect(publicWallet.balanceSatoshis(), pendingChange);
      expect(storage.values, beforeLookup);

      failPendingLookup = false;
      await publicWallet.updateUtxosChronik();
      publicWallet.refreshBalanceLocal();
      expect(publicWallet.balanceSatoshis(), xpi + pendingChange);
      expect(jsonDecode(storage.values[notificationCacheKey]!)['outpoints'], [
        '${HEX.encode(notificationId)}:0',
      ]);
      expect(
        publicWallet.spendableCoins
            .singleWhere(
              (coin) => HEX.encode(coin.txid) == HEX.encode(recoveredId),
            )
            .expiryHeight,
        BigInt.from(1100),
      );
    },
  );

  test('notification cache is replaced when a reorg removes a burn', () async {
    await wallet.close();
    final paymentKeys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
    chronik = FakeChronik(network: V2Network.regtest);
    keys = fixtureKeys(
      network: V2Network.regtest,
      paymentCodeKeys: paymentKeys,
    );
    final storage = _MemoryPaymentStorage();
    wallet = Wallet(
      keys,
      chronik: chronik.client,
      paymentCodeHttpClient: chronik.paymentCodeHttpClient,
      paymentStorage: storage,
      auxRand: () => Uint8List(32),
    );
    final descriptor = LotusPaymentCodeNetwork.regtest;
    final binding = LotusPaymentCodeBinding.forNetwork(descriptor);
    final target = createLotusPaymentCodePayment(
      descriptor,
      binding,
      paymentKeys.code,
      Uint8List(32)..[31] = 7,
    );
    final notification = {
      'outpoint': {'txid': HEX.encode(_txid(56)), 'out_idx': 0},
      'record': {
        'is_burn': true,
        'txid': HEX.encode(_txid(56)),
        'out_idx': 0,
        'branches': [
          HEX.encode(target.notificationMarker),
          HEX.encode(target.ephemeralPublicKey),
          HEX.encode(target.recognitionTag),
        ],
      },
    };
    final marker = HEX.encode(target.notificationMarker);
    chronik.explorerHistory[marker] = [notification];
    chronik.confirmed.add(
      FakeCoin(
        _txid(57),
        1,
        V2Output.payment(xpi, target.destinationRoot),
        20,
        1,
      ),
    );

    await refresh();
    final cached = storage.values.values
        .map((value) => jsonDecode(value))
        .whereType<Map>()
        .firstWhere((record) => record['outpoints'] != null);
    expect(cached['outpoints'], ['${HEX.encode(_txid(56))}:0']);
    expect(wallet.balanceSatoshis(), xpi);

    chronik.explorerHistory.remove(marker);
    chronik.confirmed.clear();
    await refresh();
    final reconciled = storage.values.values
        .map((value) => jsonDecode(value))
        .whereType<Map>()
        .firstWhere((record) => record['outpoints'] != null);
    expect(reconciled['outpoints'], isEmpty);
    expect(wallet.balanceSatoshis(), BigInt.zero);
    target.destroy();
    paymentKeys.destroy();
  });

  test('a rejected broadcast leaves coins spendable for a retry', () async {
    chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.two));
    await refresh();
    chronik.rejectBroadcast = 'insufficient priority';
    await expectLater(
      wallet.sendTransaction(payee, xpi),
      throwsA(
        isA<ChronikV2Exception>().having(
          (e) => e.message,
          'message',
          'insufficient priority',
        ),
      ),
    );
    expect(wallet.balanceSatoshis(), xpi * BigInt.two);
    chronik.rejectBroadcast = null;
    await wallet.sendTransaction(payee, xpi);
    expect(chronik.broadcasts, hasLength(2));
  });

  test('simultaneous confirmations cannot create two broadcasts', () async {
    chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.from(5)));
    await refresh();
    final first = wallet.sendTransaction(payee, xpi);
    await expectLater(
      wallet.sendTransaction(payee, xpi),
      throwsA(isA<PendingPaymentException>()),
    );
    await first;
    expect(chronik.broadcasts, hasLength(1));
  });

  test('a wrong broadcast ID keeps the original payment pending', () async {
    chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.from(5)));
    await refresh();
    chronik.reverseBroadcastTxid = true;
    await expectLater(
      wallet.sendTransaction(payee, xpi),
      throwsA(isA<PendingPaymentException>()),
    );
    final accepted = chronik.mempool.values.single;
    expect(
      await wallet.checkPendingPayment(),
      wallet.receiptTransactionId(accepted.txid),
    );
    expect(chronik.broadcasts, hasLength(1));
  });

  test(
    'every network displays profile-order payment IDs and reconciles core Chronik lookups',
    () async {
      final testKeys = fixtureKeys(network: V2Network.testnet);
      final testChronik = FakeChronik(network: V2Network.testnet);
      final testWallet = Wallet(
        testKeys,
        chronik: testChronik.client,
        auxRand: () => Uint8List(32),
      );
      addTearDown(testWallet.close);
      final asymmetrical = Uint8List(32)..[0] = 0x01;
      asymmetrical[31] = 0xfe;
      final regtestWallet = Wallet(
        fixtureKeys(network: V2Network.regtest),
        chronik: FakeChronik(network: V2Network.regtest).client,
        auxRand: () => Uint8List(32),
      );
      addTearDown(regtestWallet.close);
      expect(
        testWallet.receiptTransactionId(asymmetrical),
        V2Network.testnet.transactionIdHex(asymmetrical),
      );
      expect(
        regtestWallet.receiptTransactionId(asymmetrical),
        V2Network.regtest.transactionIdHex(asymmetrical),
      );
      testChronik.confirmed.add(
        coinTo(testKeys.receiveKey, xpi * BigInt.from(5)),
      );
      await testWallet.updateUtxosChronik();
      testChronik.loseBroadcastResponse = true;
      final recipient = fixtureKey(3).address(V2Network.testnet);
      await expectLater(
        testWallet.sendTransaction(recipient, xpi),
        throwsA(isA<PendingPaymentException>()),
      );
      final indexed = testChronik.mempool.values.single;
      final displayId = testWallet.receiptTransactionId(indexed.txid);
      expect(testChronik.mempool.keys.single, testChronik.formatRpcHash(indexed.txid));
      expect(await testWallet.checkPendingPayment(), displayId);
      expect(testChronik.broadcasts, hasLength(1));
    },
  );

  test(
    'a lost response survives reopening and reconciles the original TxID',
    () async {
      FlutterSecureStorage.setMockInitialValues({});
      const storage = FlutterSecureStorage();
      Wallet open() => Wallet(
        keys,
        chronik: chronik.client,
        paymentStorage: storage,
        auxRand: () => Uint8List(32),
      );

      chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.from(5)));
      final before = open();
      addTearDown(before.close);
      await before.updateUtxosChronik();
      chronik.loseBroadcastResponse = true;
      await expectLater(
        before.sendTransaction(payee, xpi),
        throwsA(isA<PendingPaymentException>()),
      );
      expect(chronik.broadcasts, hasLength(1));

      final after = open();
      addTearDown(after.close);
      chronik.loseBroadcastResponse = false;
      await after.updateUtxosChronik();
      await expectLater(
        after.sendTransaction(payee, xpi),
        throwsA(
          isA<PendingPaymentException>().having(
            (error) => error.located,
            'original transaction located',
            isTrue,
          ),
        ),
      );
      expect(chronik.broadcasts, hasLength(1));
      expect(after.balanceSatoshis(), lessThan(xpi * BigInt.from(4)));

      final reconciledBalance = after.balanceSatoshis();
      await after.close();
      final reopened = open();
      addTearDown(reopened.close);
      await reopened.updateUtxosChronik();
      reopened.refreshBalanceLocal();
      expect(reopened.balanceSatoshis(), reconciledBalance);
      expect(await reopened.checkPendingPayment(), isNull);
    },
  );

  test(
    'acknowledged change survives repeated reopen before confirmation',
    () async {
      FlutterSecureStorage.setMockInitialValues({});
      const storage = FlutterSecureStorage();
      Wallet open() =>
          Wallet(keys, chronik: chronik.client, paymentStorage: storage);
      Future<void> load(Wallet wallet) async {
        addTearDown(wallet.close);
        await wallet.updateUtxosChronik();
        wallet.refreshBalanceLocal();
      }

      chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.from(5)));
      final firstWallet = open();
      await load(firstWallet);
      final first = await firstWallet.sendTransaction(payee, xpi);
      await firstWallet.close();

      final secondWallet = open();
      await load(secondWallet);
      expect(secondWallet.spendableCoins.single.txid, first.txid);
      expect(secondWallet.balanceSatoshis(), xpi * BigInt.from(4) - first.fee);
      final second = await secondWallet.sendTransaction(payee, xpi);
      expect(second.spent.single.txid, first.txid);
      await secondWallet.close();

      final reopened = open();
      await load(reopened);
      final expected = xpi * BigInt.from(3) - first.fee - second.fee;
      expect(reopened.spendableCoins.single.txid, second.txid);
      expect(reopened.balanceSatoshis(), expected);
      chronik.mineMempool();
      await reopened.updateUtxosChronik();
      reopened.refreshBalanceLocal();
      expect(reopened.balanceSatoshis(), expected);
    },
  );

  test(
    'a missing accepted transaction retains inputs and hides change',
    () async {
      FlutterSecureStorage.setMockInitialValues({});
      const storage = FlutterSecureStorage();
      Wallet open() =>
          Wallet(keys, chronik: chronik.client, paymentStorage: storage);
      chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.from(5)));
      final firstWallet = open();
      addTearDown(firstWallet.close);
      await firstWallet.updateUtxosChronik();
      final first = await firstWallet.sendTransaction(payee, xpi);
      final ref = chronik.formatRpcHash(first.txid);
      final indexed = chronik.mempool.remove(ref)!;
      await firstWallet.close();

      final reopened = open();
      addTearDown(reopened.close);
      await reopened.updateUtxosChronik();
      expect(reopened.spendableCoins, isEmpty);
      await expectLater(
        reopened.sendTransaction(payee, xpi),
        throwsA(isA<V2PaymentException>()),
      );
      // The node gets the same bytes again, never another payment.
      expect(chronik.broadcasts, everyElement(first.wire));

      chronik.mempool[ref] = indexed;
      await reopened.updateUtxosChronik();
      expect(reopened.spendableCoins.single.txid, first.txid);
    },
  );

  for (final olderVersion in [false, true]) {
    test('a payment that can never be mined gives its other coins back '
        '(${olderVersion ? 'journal of an older version' : 'refused by the node'})', () async {
      final storage = _MemoryPaymentStorage();
      Wallet open() =>
          Wallet(keys, chronik: chronik.client, paymentStorage: storage);
      // The change of a bid that waits, and a coin that has nothing to do with it.
      final change = coinTo(keys.changeKey(0), xpi * BigInt.two);
      final other = coinTo(keys.receiveKey, xpi * BigInt.two, n: 2);
      chronik.confirmed.addAll([change, other]);
      final sender = open();
      addTearDown(sender.close);
      await sender.updateUtxosChronik();
      final paid = await sender.sendTransaction(payee, xpi * BigInt.from(3));
      expect(paid.spent, hasLength(2));
      await sender.close();
      if (olderVersion) {
        storage.values.updateAll((key, value) {
          final journal = jsonDecode(value) as Map;
          if (journal['payments'] case final Map payments) {
            for (final payment in payments.values) {
              (payment as Map).remove('wire');
            }
          }
          return jsonEncode(journal);
        });
      }

      // The block has a higher bid of somebody else: bid and payment are gone.
      chronik.confirmed.remove(change);
      chronik.mempool.clear();
      chronik.rejectBroadcast = 'bad-txns-inputs-missingorspent';
      final reopened = open();
      addTearDown(reopened.close);
      await reopened.updateUtxosChronik();
      reopened.refreshBalanceLocal();
      expect(
        reopened.balanceSatoshis(),
        xpi * BigInt.two,
        reason: 'the phone holds back a coin that nobody spent',
      );
      expect(reopened.recentTransactions.where((t) => t.amountAtoms < BigInt.zero), isEmpty);
      chronik.rejectBroadcast = null;
      await reopened.sendTransaction(payee, xpi);
    });
  }

  for (final refused in [false, true]) {
    test('a payment that never arrived does not stop the wallet '
        '(${refused ? 'refused later' : 'sent again'})', () async {
      final storage = _MemoryPaymentStorage();
      Wallet open() =>
          Wallet(keys, chronik: chronik.client, paymentStorage: storage);
      final refund = coinTo(keys.changeKey(0), xpi * BigInt.from(3));
      final other = coinTo(keys.receiveKey, xpi * BigInt.two, n: 2);
      chronik.confirmed.addAll([refund, other]);
      final sender = open();
      addTearDown(sender.close);
      await sender.updateUtxosChronik();
      chronik.loseBroadcastRequests = 1;
      await expectLater(
        sender.sendTransaction(payee, xpi * BigInt.two),
        throwsA(isA<PendingPaymentException>()),
      );
      expect(chronik.mempool, isEmpty);
      await sender.close();
      if (refused) {
        // A reorg took back the coin that it spends.
        chronik.confirmed.remove(refund);
        chronik.rejectBroadcast = 'bad-txns-inputs-missingorspent';
      }

      // The network is good again, also after a restart.
      final reopened = open();
      addTearDown(reopened.close);
      String? found;
      try {
        found = await reopened.checkPendingPayment();
      } on PendingPaymentException {
        fail('the phone can never pay again');
      }
      expect(
        found,
        refused
            ? isNull
            : reopened.receiptTransactionId(chronik.mempool.values.single.txid),
      );
      expect(chronik.broadcasts, hasLength(1));
      chronik.rejectBroadcast = null;
      await reopened.updateUtxosChronik();
      await reopened.sendTransaction(payee, xpi);
      expect(chronik.mempool, hasLength(refused ? 1 : 2));
    });
  }

  test(
    'wallet can retry an unreadable journal without losing reservations',
    () async {
      FlutterSecureStorage.setMockInitialValues({});
      const storage = FlutterSecureStorage();
      chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.from(5)));
      final original = Wallet(
        keys,
        chronik: chronik.client,
        paymentStorage: storage,
      );
      addTearDown(original.close);
      await original.updateUtxosChronik();
      final payment = await original.sendTransaction(payee, xpi);
      await original.close();

      final storageWithFault = _UnavailablePaymentStorage();
      final reopened = Wallet(
        keys,
        chronik: chronik.client,
        paymentStorage: storageWithFault,
      );
      addTearDown(reopened.close);
      await expectLater(reopened.updateUtxosChronik(), throwsStateError);
      expect(reopened.spendableCoins, isEmpty);
      await expectLater(reopened.sendTransaction(payee, xpi), throwsStateError);
      expect(chronik.broadcasts, hasLength(1));

      storageWithFault.readAvailable = true;
      await reopened.updateUtxosChronik();
      expect(reopened.spendableCoins.single.txid, payment.txid);
    },
  );

  test('insufficient funds and bad amounts change nothing', () async {
    chronik.confirmed.add(coinTo(keys.receiveKey, xpi));
    await refresh();
    await expectLater(
      wallet.sendTransaction(payee, xpi),
      throwsA(isA<V2PaymentException>()),
    );
    await expectLater(
      wallet.sendTransaction(payee, BigInt.zero),
      throwsArgumentError,
    );
    expect(chronik.broadcasts, isEmpty);
    expect(wallet.balanceSatoshis(), xpi);
  });

  test('an address for another network is refused before signing', () async {
    chronik.confirmed.add(coinTo(keys.receiveKey, xpi * BigInt.two));
    await refresh();
    final otherNetwork = config.activeNetwork == V2Network.testnet
        ? V2Network.regtest
        : V2Network.testnet;
    await expectLater(
      wallet.sendTransaction(
        fixtureKey(3).address(otherNetwork),
        BigInt.one,
      ),
      throwsArgumentError,
    );
    expect(chronik.broadcasts, isEmpty);
  });

  test('immature coinbase counts in the balance but cannot be spent', () async {
    chronik.tipHeight = 105;
    chronik.confirmed.add(
      FakeCoin(
        _txid(1),
        0,
        V2Output.payment(xpi * BigInt.from(50), keys.receiveKey.branchRoot),
        10,
        0,
      ),
    );
    await refresh();
    expect(wallet.balanceSatoshis(), xpi * BigInt.from(50));
    await expectLater(
      wallet.sendTransaction(payee, xpi),
      throwsA(isA<V2PaymentException>()),
    );
    chronik.tipHeight = 109;
    await refresh();
    await wallet.sendTransaction(payee, xpi);
    expect(chronik.broadcasts, hasLength(1));
  });

  test('without a Chronik URL the wallet fails closed', () async {
    final offline = Wallet(keys, balanceUpdateHandler: updates.add);
    offline.initialize();
    expect(updates.single.error, isA<StateError>());
    expect(updates.single.balance, isNull);
    await expectLater(
      offline.sendTransaction(payee, BigInt.one),
      throwsA(anything),
    );
  });
}
