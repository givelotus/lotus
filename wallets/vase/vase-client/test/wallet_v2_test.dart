import 'dart:async';
import 'dart:convert';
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
  final payee = fixtureKey(3).address(config.v2Network);
  final xpi = atomsPerXpi;

  test('only admitted test networks can open the native preview', () {
    expect(config.v2Network, V2Network.testnet);
    config.checkV2NetworkSelector('regtest');
    config.checkV2NetworkSelector('testnet');
    final chronik = config.configuredChronik(network: V2Network.testnet)!;
    expect(chronik.isPublicTestnet, isTrue);
    chronik.close();
    expect(
      () => config.configuredChronik(
        network: V2Network.testnet,
        url: 'https://other.example',
      ),
      throwsUnsupportedError,
    );
    for (final selector in ['mainnet', 'devnet', '', 'typo']) {
      expect(
        () => config.checkV2NetworkSelector(selector),
        throwsUnsupportedError,
      );
    }
  });

  test('the branch group switch applies only to pinned regtest', () {
    final publicTestnet = config.configuredChronik(
      network: V2Network.testnet,
      regtestUsesBranchGroup: true,
    )!;
    addTearDown(publicTestnet.close);
    final root = Uint8List(32)..[0] = 1;
    expect(publicTestnet.branchSubscription(root), v2BranchSubscription(root));
    for (final enable in [false, true]) {
      final regtest = config.configuredChronik(
        network: V2Network.regtest,
        url: 'http://127.0.0.1:18442',
        checkpoint: 'ab' * 32,
        regtestUsesBranchGroup: enable,
      )!;
      addTearDown(regtest.close);
      final sub = WsSub.fromBuffer(regtest.branchSubscription(root));
      expect(
        sub.script.scriptType,
        enable
            ? 'branch'
            : WsSub.fromBuffer(v2BranchSubscription(root)).script.scriptType,
      );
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
    expect(
      socket.sent.map(HEX.encode),
      containsAll(
        keys.keys.map((key) => HEX.encode(v2BranchSubscription(key.branchRoot))),
      ),
    );
    expect(subs.any((s) => s.hasBlocks()), isTrue);
    await wallet.close();
  });

  test('the regtest wallet socket sends the configured branch group', () async {
    await wallet.close();
    chronik = FakeChronik(
      network: V2Network.regtest,
      branchSubscriptions: ChronikBranchSubscriptionType.branch,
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

  test('a mempool receive counts once, before and after it confirms', () async {
    final incoming = _txid(9);
    chronik.mempool[txidToRpcHex(incoming)] = FakeChronik.pbTx(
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
    chronik.mempool[txidToRpcHex(incoming)] = FakeChronik.pbTx(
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
    // The pending change stays counted once it confirms.
    chronik.mineMempool();
    await refresh();
    expect(wallet.balanceSatoshis(), change);
    expect(wallet.spendableCoins.single.txid, built.txid);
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

  test(
    'a pinned local wallet recovers and spends reset-domain coins',
    () async {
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
      final restored = await Keys.constructForProfile(
        seed,
        null,
        pins.wallet,
      );
      final receive = restored.receiveKey;
      final oldRoot = HEX.encode(receive.key.branchRoot);
      final receiveRoot = HEX.encode(receive.branchRoot);
      expect(receiveRoot, isNot(oldRoot));
      final funding = V2Output.payment(xpi * BigInt.two, receive.branchRoot);
      final paths = <String>[];
      final broadcasts = <List<int>>[];
      var blockOne = pins.blockOne;
      V2BuiltTransaction? confirmed;
      final transport = MockClient((request) async {
        final path = request.url.path;
        paths.add(path);
        final tipHeight = confirmed == null ? 200 : 201;
        final tip = _txid(confirmed == null ? 99 : 100);
        if (path.startsWith('/tx/')) {
          final payment = confirmed!;
          expect(path, '/tx/${HEX.encode(payment.txid.reversed.toList())}');
          return http.Response.bytes(
            FakeChronik.pbTx(payment.txid, payment.tx.outputs, [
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
          '/branches/utxos' => () {
            final query = BranchQueryRequest.fromBuffer(request.bodyBytes);
            final roots = query.anyBranch.map(HEX.encode).toSet();
            expect(roots, restored.branchRoots.map(HEX.encode).toSet());
            expect(roots, isNot(contains(oldRoot)));
            final payment = confirmed;
            final output = payment?.change ?? funding;
            return BranchQueryResponse(
              snapshot: LotusSnapshot(
                chainId: pins.wallet.chainId,
                genesis: HEX.decode(pins.genesis),
                profileId: HEX.decode(pins.indexProfile),
                tip: tip,
                height: Int64(tipHeight),
              ),
              items: [
                BranchMatch(
                  record: LotusOutputRecord(
                    txid: payment?.txid ?? _txid(1),
                    outIdx: payment == null ? 0 : payment.tx.outputs.length - 1,
                    value: Int64.parseInt(output.value.toString()),
                    branches: output.branches,
                    paths: [
                      LotusBranchPath(indices: [0]),
                    ],
                    creation: LotusTxLocation(
                      blockId: _txid(2),
                      height: Int64(payment == null ? 42 : tipHeight),
                      txIndex: 1,
                    ),
                  ),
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
              txid: tx
                  .identities(pins.wallet.chainId, commitments: domain)
                  .txid,
            ).writeToBuffer();
          }(),
          _ => throw StateError('Unexpected request: $path'),
        };
        return http.Response.bytes(data, 200);
      });
      addTearDown(transport.close);
      final client = await ChronikV2Client.openPinnedRegtest(
        'http://127.0.0.1',
        profile: pins,
        nodeHashOrder: LotusNodeHashOrder.reverseDigest,
        branchSubscriptions: ChronikBranchSubscriptionType.branch,
        client: transport,
      );
      final storage = _MemoryPaymentStorage();
      final balanceReady = Completer<void>();
      final local = Wallet(
        restored,
        chronik: client,
        paymentStorage: storage,
        socketFactory: (_) async => fail('Pinned wallet opened a WebSocket'),
        balanceUpdateHandler: (balance) {
          if (balance.balance == funding.value && !balanceReady.isCompleted) {
            balanceReady.complete();
          }
        },
      );
      addTearDown(local.close);

      expect(local.supportsPaymentCodes, isFalse);
      expect(local.supportsGiftLinks, isFalse);
      expect(restored.paymentCodeKeys, isNull);
      final unsupportedCode = deriveLotusPaymentCodeKeys(_txid(11));
      addTearDown(unsupportedCode.destroy);
      paths.clear();
      await expectLater(
        () => local.sendPaymentCodeTransaction(
          unsupportedCode.code,
          xpi,
        ),
        throwsA(isA<V2PaymentException>()),
      );
      await expectLater(
        local.sendTransaction(
          V2Address.root(local.network, receive.branchRoot),
          xpi,
        ),
        throwsA(isA<V2PaymentException>()),
      );
      final gifts = PendingGiftsStore(storage: storage);
      addTearDown(gifts.dispose);
      await expectLater(
        createAndFundGift(
          wallet: local,
          giftAtoms: xpi,
          pendingGiftsStore: gifts,
        ),
        throwsStateError,
      );
      expect(paths, isEmpty);

      blockOne = '55' * 32;
      await expectLater(local.updateUtxosChronik(), throwsStateError);
      expect(paths, ['/status', '/block/0', '/block/1']);
      blockOne = pins.blockOne;
      paths.clear();
      local.initialize();
      await balanceReady.future.timeout(const Duration(seconds: 5));
      expect(local.balanceSatoshis(), funding.value);
      expect(paths, ['/status', '/block/0', '/block/1', '/branches/utxos']);

      final recipient = fixtureKey(7).address(local.network);
      final built = await local.sendTransaction(recipient, xpi);
      expect(broadcasts.single, built.wire);
      expect(
        built.tx.outputs.first.branches.single,
        recipient.branchRootFor(domain),
      );
      expect(built.change!.branches.single, restored.changeKey(0).branchRoot);
      expect(local.balanceSatoshis(), built.change!.value);
      final message = v2SignatureMessage(
        tx: built.tx,
        chainId: pins.wallet.chainId,
        coins: [funding],
        inputIndex: 0,
        witnessIndex: 0,
        commitments: domain,
      );
      final signature = built.tx.inputs.single.witnesses.single.arguments.first;
      expect(
        verifyV2Signature(signature, message, receive.key.xOnlyPublicKey),
        isTrue,
      );
      confirmed = built;
      await local.updateUtxosChronik();
      local.refreshBalanceLocal();
      expect(local.balanceSatoshis(), built.change!.value);
      expect(local.spendableCoins.single.txid, built.txid);
      expect(local.spendableCoins.single.height, 201);
    },
  );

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
    expect(recovered.outpointKey, '${txidToRpcHex(_txid(55))}:1');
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

  test(
    'testnet displays digest-order payment IDs and reconciles core Chronik lookups',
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
      expect(testWallet.receiptTransactionId(asymmetrical), '01${'00' * 30}fe');
      expect(
        regtestWallet.receiptTransactionId(asymmetrical),
        txidToRpcHex(asymmetrical),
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
      final displayId = HEX.encode(indexed.txid);
      expect(testChronik.mempool.keys.single, txidToRpcHex(indexed.txid));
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
      final ref = txidToRpcHex(first.txid);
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
      expect(chronik.broadcasts, hasLength(1));

      chronik.mempool[ref] = indexed;
      await reopened.updateUtxosChronik();
      expect(reopened.spendableCoins.single.txid, first.txid);
    },
  );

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
    final otherNetwork = config.v2Network == V2Network.testnet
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
