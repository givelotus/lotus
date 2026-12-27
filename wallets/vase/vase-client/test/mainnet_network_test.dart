// The public build opens a new install on mainnet, keeps an existing testnet
// install on testnet, and switches between the two with each network's
// wallet and contacts intact.
import 'dart:convert';
import 'dart:typed_data';

import 'package:fixnum/fixnum.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/lotus.dart' show Mnemonic;
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeKeys,
        LotusPaymentCodeNetwork,
        deriveLotusPaymentCodeKeys,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart' as config;
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/wallet/network_switcher.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/main.dart';
import 'package:vase/services/biometric_lock_service.dart';
import 'package:vase/services/cloud_backup_service.dart';
import 'package:vase/utils/payment.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

import 'secure_storage_test.dart' show MemoryStorage;
import 'support/fake_chronik.dart';
import 'support/v2_fixture.dart';

/// The hosted mainnet gateway while the chain is only its genesis block.
http.Client _tipZeroGateway(List<String> paths) => MockClient((request) async {
  const base = '/mainnet/api/v1/chronik/';
  final path = request.url.path;
  paths.add(path.replaceFirst(base, ''));
  final profile = HEX.decode('48' * 32);
  final snapshot = LotusSnapshot(
    genesis: HEX.decode(mainnetGenesisChronik),
    chainId: HEX.decode(mainnetSigningChainId),
    profileId: profile,
    tip: HEX.decode(mainnetGenesisChronik),
    height: Int64(0),
  );
  final body = switch (path.replaceFirst(base, '')) {
    'status' => LotusStatusResponse(
      ready: true,
      reason: 'ready',
      binding: LotusBinding(
        genesis: HEX.decode(mainnetGenesisChronik),
        chainId: HEX.decode(mainnetSigningChainId),
        profileId: profile,
      ),
      capabilities: LotusCapabilities(branches: true, outputs: true),
    ).writeToBuffer(),
    'explorer/blocks/by-height/0' => LotusBlockResponse(
      snapshotToken: 'abcd',
      snapshot: snapshot,
      block: LotusBlockDetail(
        summary: LotusBlockSummary(
          height: Int64(0),
          blockId: HEX.decode(mainnetGenesisChronik),
          status: 'confirmed',
        ),
      ),
    ).writeToBuffer(),
    'branches/utxos' || 'branches/outputs' => BranchQueryResponse(
      snapshotToken: 'abcd',
      snapshot: snapshot,
      coverage: LotusCoverage(
        complete: true,
        scope: 'canonical_confirmed',
        fromHeight: Int64(0),
        throughHeight: Int64(0),
      ),
      exhausted: true,
    ).writeToBuffer(),
    _ => fail('Unexpected gateway request: $path'),
  };
  return http.Response.bytes(body, 200);
});

String _seedRecord(String seed) => jsonEncode({'seed': seed, 'password': ''});

Future<void> _opened(WalletModel model) async {
  // Bounded by the test's own timeout: a busy machine can need over two seconds.
  while (!model.initialized) {
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
}

class _SendingWallet implements Wallet {
  @override
  bool get sending => true;

  @override
  Future<void> close() async {}

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  late V2Network previous;
  setUp(() => previous = config.activeNetwork);
  tearDown(() => config.activeNetwork = previous);

  test('a fresh install opens on mainnet with an xpi wallet', () async {
    final storage = MemoryStorage({});
    expect(await readStartupNetwork(storage), V2Network.mainnet);
    expect(storage.writes, isEmpty);

    final model = WalletModel(
      null,
      network: V2Network.mainnet,
      storage: storage,
      initialize: false,
    );
    addTearDown(model.dispose);
    await model.initializeModel();
    expect(model.createdFreshWallet, isTrue);
    expect(model.wallet!.keys.receiveKey.address.encode(), startsWith('xpi1'));
    expect(storage.writes, [walletSeedStorageKey(V2Network.mainnet)]);
    expect(
      walletSeedStorageKey(V2Network.mainnet),
      'vase_lotus_wallet_1_mainnet',
    );
  });

  test('a mainnet wallet reads a zero balance at tip height 0', () async {
    final paths = <String>[];
    final transport = _tipZeroGateway(paths);
    final chronik = ChronikV2Client.publicMainnetFixture(client: transport);
    addTearDown(chronik.close);
    expect(chronik.checkpoint, mainnetGenesisChronik);
    final keys = await Keys.constructForNetwork(
      Mnemonic().generateMnemonic(),
      '',
      V2Network.mainnet,
    );
    final wallet = Wallet(
      keys,
      chronik: chronik,
      paymentCodeHttpClient: transport,
      paymentStorage: MemoryStorage({}),
    );
    addTearDown(wallet.close);
    await wallet.updateUtxosChronik();
    wallet.refreshBalanceLocal();
    expect(wallet.balanceSatoshis(), BigInt.zero);
    expect(paths, isNot(contains('explorer/blocks/by-height/1')));
  });

  test('a mainnet payment signs over the mainnet chain id', () async {
    final keys = fixtureKeys(network: V2Network.mainnet);
    final chronik = FakeChronik(network: V2Network.mainnet);
    final wallet = Wallet(
      keys,
      chronik: chronik.client,
      paymentCodeHttpClient: chronik.paymentCodeHttpClient,
      socketFactory: (_) async => FakeSocket(),
      auxRand: () => Uint8List(32),
    );
    addTearDown(wallet.close);
    final coin = V2Output.payment(
      atomsPerXpi * BigInt.two,
      keys.receiveKey.branchRoot,
    );
    chronik.confirmed.add(FakeCoin(Uint8List(32)..[0] = 1, 0, coin, 10, 1));
    await wallet.updateUtxosChronik();
    wallet.refreshBalanceLocal();

    final payee = fixtureKey(3).address(V2Network.mainnet);
    expect(payee.encode(), startsWith('xpi1'));
    final sent = wallet.sendTransaction(payee, atomsPerXpi);
    expect(wallet.sending, isTrue);
    final built = await sent;
    expect(wallet.sending, isFalse);

    final tx = V2Transaction.decode(built.wire);
    final signature = tx.inputs.single.witnesses.single.arguments.first;
    Uint8List message(String chainId) => v2SignatureMessage(
      tx: tx,
      chainId: HEX.decode(chainId),
      coins: [coin],
      inputIndex: 0,
      witnessIndex: 0,
    );
    final key = keys.receiveKey.key.xOnlyPublicKey;
    expect(
      verifyV2Signature(signature, message(mainnetSigningChainId), key),
      isTrue,
    );
    expect(
      verifyV2Signature(signature, message(publicTestnetChainId), key),
      isFalse,
    );
  });

  test('an existing testnet install stays on testnet untouched', () async {
    final seed = Mnemonic().generateMnemonic();
    final contactsSource = MemoryStorage({});
    final contacts = ContactsModel(
      storage: contactsSource,
      network: V2Network.testnet,
    );
    await contacts.load();
    await contacts.save(
      name: 'Testnet friend',
      address: fixtureKey(4).address(V2Network.testnet).encode(),
    );
    contacts.dispose();
    final storage = MemoryStorage({
      walletSeedStorageKey(V2Network.testnet): _seedRecord(seed),
      ...contactsSource.values,
      'vase_lotus_payment_1:$publicTestnetBlockOne:txpi1example': '{}',
    });
    final before = Map.of(storage.values);

    final network = await readStartupNetwork(storage);
    expect(network, V2Network.testnet);
    final model = WalletModel(
      null,
      network: network,
      storage: storage,
      initialize: false,
    );
    addTearDown(model.dispose);
    await model.initializeModel();
    expect(model.seed, seed);
    final reopened = ContactsModel(storage: storage, network: network);
    addTearDown(reopened.dispose);
    await reopened.load();
    expect(reopened.contacts.single.name, 'Testnet friend');

    expect(storage.values, before);
    expect(storage.writes, isEmpty);
  });

  for (final (name, storage) in [
    ('the stored choice', MemoryStorage({}, failKey: networkStorageKey)),
    (
      'the testnet wallet record',
      MemoryStorage({}, failKey: walletSeedStorageKey(V2Network.testnet)),
    ),
    ('an unknown stored choice', MemoryStorage({networkStorageKey: 'devnet'})),
  ]) {
    test('startup picks no network when $name cannot be used', () async {
      final before = Map.of(storage.values);
      final network = await readStartupNetwork(storage);
      expect(network, isNull);

      final switcher = NetworkSwitcher(network, storage: storage);
      expect(switcher.canSwitch, isFalse);
      final model = switcher.createWalletModel();
      addTearDown(model.dispose);
      await pumpEventQueue();
      expect(model.initialized, isFalse);
      expect(model.wallet, isNull);
      expect(model.balance?.error, isNotNull);
      await expectLater(
        switcher.switchTo(V2Network.testnet),
        throwsUnsupportedError,
      );
      expect(storage.values, before);
      expect(storage.writes, isEmpty);
    });
  }

  test('switching keeps each network\'s seed and contacts', () async {
    final storage = MemoryStorage({});
    final switcher = NetworkSwitcher(
      V2Network.testnet,
      storage: storage,
      openChronik: (_) async => null,
    );
    expect(switcher.canSwitch, isTrue);
    expect(config.activeNetwork, V2Network.testnet);

    Future<(WalletModel, ContactsModel)> mount() async {
      final model = switcher.createWalletModel();
      addTearDown(model.dispose);
      await _opened(model);
      final contacts = ContactsModel(storage: storage);
      addTearDown(contacts.dispose);
      await contacts.load();
      return (model, contacts);
    }

    var (wallet, contacts) = await mount();
    final testnetSeed = wallet.seed;
    expect(wallet.network, V2Network.testnet);
    await contacts.save(
      name: 'Testnet friend',
      address: fixtureKey(4).address(V2Network.testnet).encode(),
    );

    await switcher.switchTo(V2Network.mainnet);
    expect(switcher.network, V2Network.mainnet);
    expect(config.activeNetwork, V2Network.mainnet);
    expect(wallet.wallet, isNull);
    expect(storage.values[networkStorageKey], 'mainnet');
    (wallet, contacts) = await mount();
    final mainnetSeed = wallet.seed;
    expect(mainnetSeed, isNot(testnetSeed));
    expect(wallet.wallet!.keys.receiveKey.address.encode(), startsWith('xpi1'));
    expect(contacts.contacts, isEmpty);
    await contacts.save(
      name: 'Mainnet friend',
      address: fixtureKey(5).address(V2Network.mainnet).encode(),
    );

    await switcher.switchTo(V2Network.testnet);
    expect(storage.values[networkStorageKey], 'testnet');
    (wallet, contacts) = await mount();
    expect(wallet.seed, testnetSeed);
    expect(contacts.contacts.single.name, 'Testnet friend');
    expect(await readStartupNetwork(storage), V2Network.testnet);

    await switcher.switchTo(V2Network.mainnet);
    (wallet, contacts) = await mount();
    expect(wallet.seed, mainnetSeed);
    expect(contacts.contacts.single.name, 'Mainnet friend');
  });

  testWidgets('a switch remounts the app with a new wallet model', (
    tester,
  ) async {
    final switcher = NetworkSwitcher(
      V2Network.testnet,
      storage: MemoryStorage({}),
      openChronik: (_) async => null,
    );
    await tester.pumpWidget(
      VaseRoot(switcher: switcher, biometricLock: BiometricLockService()),
    );
    WalletModel mounted() => Provider.of<WalletModel>(
      tester.element(find.byType(VaseApp)),
      listen: false,
    );
    final first = mounted();
    expect(first.network, V2Network.testnet);
    await tester.runAsync(() => switcher.switchTo(V2Network.mainnet));
    await tester.pump();
    final second = mounted();
    expect(second, isNot(same(first)));
    expect(second.network, V2Network.mainnet);
    await tester.pumpWidget(const SizedBox());
  });

  test('switching is refused while a payment is being sent', () async {
    final storage = MemoryStorage({});
    final switcher = NetworkSwitcher(
      V2Network.mainnet,
      storage: storage,
      openChronik: (_) async => null,
    );
    final model = switcher.createWalletModel();
    addTearDown(model.dispose);
    await _opened(model);
    final opened = model.wallet!;
    addTearDown(opened.close);
    model.wallet = _SendingWallet();
    expect(model.sending, isTrue);
    await expectLater(
      switcher.switchTo(V2Network.testnet),
      throwsA(isA<PendingPaymentException>()),
    );
    expect(switcher.network, V2Network.mainnet);
    expect(storage.values.containsKey(networkStorageKey), isFalse);
  });

  test('mainnet backups bind to the generated mainnet identity', () {
    final chain = CloudBackupService(
      network: V2Network.mainnet,
      autoLoadNative: false,
    ).chain;
    expect(chain.profileId, mainnetProfileId);
    expect(chain.chainId, mainnetSigningChainId);
    expect(chain.genesis, mainnetGenesisChronik);
    expect(chain.checkpoint, mainnetGenesisChronik);

    final testnet = backupChainFor(V2Network.testnet);
    expect(testnet.profileId, publicTestnetSigningProfileId);
    expect(testnet.chainId, publicTestnetChainId);
    expect(testnet.genesis, publicTestnetGenesis);
    expect(testnet.checkpoint, publicTestnetBlockOne);
  });

  test('payment codes are read only for the active network', () {
    LotusPaymentCodeKeys keys(int byte) =>
        deriveLotusPaymentCodeKeys(Uint8List.fromList(List.filled(64, byte)));
    final recipient = keys(91);
    final sender = keys(92);
    addTearDown(() {
      recipient.destroy();
      sender.destroy();
    });
    final senderCode = encodeLotusPaymentCodeAddress(
      LotusPaymentCodeNetwork.mainnet,
      sender.code,
    );
    expect(senderCode, startsWith('xpi1'));
    final blob = encryptPayreqEnvelopeBytes(
      envelope: PayreqEnvelope.paymentRequest(
        id: generatePayreqId(),
        amountSats: 1000,
        replyDestination: senderCode,
        sender: PayreqSender(name: 'Alice', paymentCode: senderCode),
      ),
      recipientXOnlyPubkey: recipient.code.scanPublicKey,
      senderSecretKey: sender.scanSecret,
    );
    bool verifiedOn(V2Network network) {
      config.activeNetwork = network;
      return decryptPayreqEnvelopeBytes(
        blob: blob,
        recipientSecretKey: recipient.scanSecret,
        recipientXOnlyPubkey: recipient.code.scanPublicKey,
      ).senderVerified;
    }

    expect(verifiedOn(V2Network.mainnet), isTrue);
    expect(verifiedOn(V2Network.testnet), isFalse);
  });

  test('a recipient or contact on the other network is refused by default', () {
    final mainnet = fixtureKey(3).address(V2Network.mainnet).encode();
    final testnet = fixtureKey(3).address(V2Network.testnet).encode();
    config.activeNetwork = V2Network.mainnet;
    expect(parseRecipient(mainnet).encode(), mainnet);
    expect(() => parseRecipient(testnet), throwsA(isA<V2AddressException>()));
    expect(contactAddress(mainnet), mainnet);
    expect(() => contactAddress(testnet), throwsFormatException);
    config.activeNetwork = V2Network.testnet;
    expect(parseRecipient(testnet).encode(), testnet);
    expect(() => parseRecipient(mainnet), throwsA(isA<V2AddressException>()));
    expect(() => contactAddress(mainnet), throwsFormatException);
  });
}
