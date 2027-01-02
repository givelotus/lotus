import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/chronik_v2.dart' show ChronikV2Exception;
import 'package:lotus_dart/relay_connect.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/features/connect/relay_contract_executor.dart';
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/recovery_material.dart';
import 'package:vase/wallet/wallet.dart';

import 'support/fake_chronik.dart';
import 'support/v2_fixture.dart';

/// The money that a site such as PadmaSwap locks for the user, and pays back to
/// the sign-in key of the user (P1, items A4 and A5).
void main() {
  const seed =
      'abandon abandon abandon abandon abandon abandon abandon abandon '
      'abandon abandon abandon about';
  const site = 'https://app.padmaswap.com';
  final xpi = atomsPerXpi;
  final order =
      jsonDecode(
            File(
              'test/fixtures/indexed_limit_order_artifact.json',
            ).readAsStringSync(),
          )
          as Map<String, Object?>;

  late FakeChronik chronik;
  late Keys keys;
  late RelayContractCallSummary shown;

  // A wallet with a seed, and without a scan for payments to its code.
  Keys openKeys() {
    final own = fixtureKeys();
    return Keys(seed, null, own.rootKey, own.keys);
  }

  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    chronik = FakeChronik();
    keys = openKeys();
  });

  Wallet open() {
    final wallet = Wallet(
      keys,
      chronik: chronik.client,
      paymentStorage: const FlutterSecureStorage(),
      socketFactory: (_) async => FakeSocket(),
    );
    addTearDown(wallet.close);
    return wallet;
  }

  /// Locks [atoms] in an order, as the site [origin] asks for it.
  Future<RelayRpcExecutionResult> lock(
    Wallet wallet,
    BigInt atoms, {
    String origin = site,
  }) =>
      RelayContractCallExecutor(
        getWallet: () => wallet,
        approveContractCall: (_, summary) async {
          shown = summary;
          return true;
        },
      ).execute(
        ActiveRelaySession(
          sessionTopic: 'topic',
          client: RelaySessionClient(role: RelayRole.wallet),
          proposal: SessionProposal(
            dappPubHex: '11' * 32,
            claimedOrigin: origin,
            requestedChains: const [],
            requestedMethods: const ['wallet_fulfillIntent'],
          ),
          originAttestation: DomainAttestedOrigin(origin: origin, keyId: 'k1'),
          sasCode: '',
          sasDisplay: '',
          relayHost: 'relay.example',
          isDefaultRelay: true,
          connectedAt: DateTime.now(),
        ),
        {
          'method': 'wallet_fulfillIntent',
          'params': {
            'caip2': constants.walletProfileId(wallet.network),
            'intent': {
              'kind': 'contractCall',
              'artifact': order,
              'method': 'cancel',
              'contractInputs': const <Object?>[],
              'outputs': [
                {
                  'value': '$atoms',
                  'branches': [LotusContractArtifact.fromJson(order).rootHex],
                  'paths': [
                    [0],
                  ],
                },
              ],
            },
          },
        },
        autoApproved: false,
      );

  FakeCoin coin(int n, BigInt value, List<int> root) =>
      FakeCoin(Uint8List(32)..[0] = n, 0, V2Output.payment(value, root), 10, 1);

  Future<BigInt> balance(Wallet wallet) async {
    await wallet.updateUtxosChronik();
    wallet.refreshBalanceLocal();
    return wallet.balanceSatoshis();
  }

  Uint8List siteKey(String origin) =>
      deriveSlip13AuthKey(walletSeedBytes(seed, ''), origin).pubkeyBytes;

  test('a call of a site pays the fee that the node asks for', () async {
    chronik.confirmed.add(
      coin(1, xpi * BigInt.from(5), keys.receiveKey.branchRoot),
    );
    final wallet = open();
    await balance(wallet);
    final result = await lock(wallet, xpi * BigInt.from(3));
    expect(result.isOk, isTrue, reason: result.errorMessage);
    expect(
      shown.feeAtoms * BigInt.from(1000),
      greaterThanOrEqualTo(
        shown.estimatedCu * BigInt.from(chronik.feeRelayAtomsPerKcu),
      ),
      reason: 'the phone offers a fee that the node refuses',
    );
    expect(chronik.broadcasts, hasLength(1));
  });

  test(
    'money that a site pays back is in the balance and can be spent',
    () async {
      final five = xpi * BigInt.from(5), three = xpi * BigInt.from(3);
      chronik.confirmed.add(coin(1, five, keys.receiveKey.branchRoot));
      final wallet = open();
      await balance(wallet);
      expect((await lock(wallet, xpi)).isOk, isTrue);
      chronik.mempool.clear();
      chronik.confirmed.clear();

      // A higher bid was mined: the site pays the bid back to the sign-in key.
      final holder = lotusHolderWalletProgram(siteKey(site));
      chronik.confirmed.add(coin(2, three, branchLeaf(holder)));
      expect(
        await balance(wallet),
        three,
        reason: 'the phone does not show the money that came back',
      );

      // Also after a restart. A payment spends it with the sign-in key.
      await wallet.close();
      keys = openKeys();
      final reopened = open();
      expect(await balance(reopened), three, reason: 'gone after a restart');
      final paid = await reopened.sendTransaction(
        V2Address.decode(fixtureAddress, network: reopened.network),
        xpi,
      );
      expect(paid.tx.inputs.single.witnesses.single.script, holder);
      expect(paid.wire.length, v2EstimateKeyHashPaymentSize(1, 2) - 35);
      chronik.mempool.clear();
      chronik.confirmed
        ..clear()
        ..add(coin(3, three, branchLeaf(holder)));
      await balance(reopened);

      // The site that paid it can use it. Another site cannot.
      expect(
        (await lock(reopened, xpi, origin: 'https://x.example')).isOk,
        isFalse,
      );
      final again = await lock(reopened, xpi);
      expect(again.isOk, isTrue, reason: again.errorMessage);
      expect(
        V2Transaction.decode(
          chronik.broadcasts.last,
        ).inputs.single.witnesses.single.script,
        holder,
      );
    },
  );

  /// A wallet with one coin, and what the site hears about a call for 3 XPI.
  late Wallet wallet;
  Future<RelayRpcExecutionResult> lockOnBadNetwork() async {
    chronik.confirmed.add(
      coin(1, xpi * BigInt.from(5), keys.receiveKey.branchRoot),
    );
    wallet = open();
    await balance(wallet);
    return lock(wallet, xpi * BigInt.from(3));
  }

  test('a call whose answer is lost is not reported as failed', () async {
    chronik.loseBroadcastResponse = true;
    var sent = false;
    try {
      sent = (await lockOnBadNetwork()).isOk;
    } on ChronikV2Exception {
      // The site hears this as a failure.
    }
    expect(chronik.mempool, hasLength(1));
    expect(
      sent,
      isTrue,
      reason: 'the phone says that a call failed, but the node has it',
    );
    expect(chronik.broadcasts, hasLength(1));
  });

  test('a call that did not arrive is sent again with the same bytes', () async {
    chronik.loseBroadcastRequests = 1;
    final result = await lockOnBadNetwork();
    expect(result.isOk, isTrue, reason: result.errorMessage);
    expect(chronik.mempool, hasLength(1));
  });

  test('without any answer the phone says that it does not know', () async {
    chronik.loseBroadcastRequests = 99;
    final result = await lockOnBadNetwork();
    expect(result.isOk, isFalse);
    expect(result.errorDataCode, 'SUBMISSION_UNKNOWN');
    expect(
      result.errorMessage,
      matches('may still go through.*balance in Vase before you try again'),
      reason:
          'A4 A5 FAIL: the user looks where it may never show, and pays twice',
    );
    // The node does not have it, and the balance says so.
    expect(await balance(wallet), xpi * BigInt.from(5));
  });

  test('a call that the node refuses says why', () async {
    chronik.rejectBroadcast = 'txn-mempool-conflict';
    await expectLater(
      lockOnBadNetwork(),
      throwsA(
        isA<ChronikV2Exception>().having(
          (error) => error.message,
          'message',
          contains('txn-mempool-conflict'),
        ),
      ),
    );
    expect(chronik.broadcasts, hasLength(1));
  });
}
