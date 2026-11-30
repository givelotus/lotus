import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart' as proto;
import 'package:lotus_dart/v2.dart';
import 'package:vase_client_v2/watch.dart';

import '../tool/native_attempt_journal.dart';
import '../tool/native_send_fixture.dart';

const _fundingWire =
    '8abe87e5b3db9ee8dc5c50802372e7f1c48ac02612bfcdeac872a9726e5107f0';
const _blockOne =
    '42e2128140f5b6b20965108b357b5ce6ef7701f7071c64627737f5a28382b17c';
const _senderRoot =
    '84f3ac422780d391bc9210fa6e19dc8d0fd2bb1acd390e065c6a0acda9f667bb';
const _senderPublic =
    '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const _changeRoot =
    'f1a62e80b4baa35348e20f484d7d67ea244c686c0373aaa7188227e81435c399';
const _recipientRoot =
    'be6e751ee18c3e94d5e0b555f763348a519af96bdfabc6eeb98cadf86408dde3';
const _fundingAtoms = 4999999755;

class _MemoryJournal implements NativeAttemptStore {
  String? saved;
  bool failLoad = false;
  bool failReserve = false;
  Completer<void>? waitingCommit;

  @override
  Future<String?> load() async {
    if (failLoad) throw const AttemptJournalBlocked();
    return saved;
  }

  @override
  Future<void> reserve(String txidWire) async {
    if (failReserve || saved != null) throw const AttemptJournalBlocked();
    await waitingCommit?.future;
    saved = txidWire;
  }
}

class _Chronik {
  int height = 100;
  int posts = 0;
  int requests = 0;
  int lookups = 0;
  int mempoolMin = 1000;
  bool policyLoaded = true;
  String? feeTipOverride;
  bool loseResponse = false;
  bool hideReceipt = false;
  bool duplicateFunding = false;
  bool mismatchFunding = false;
  bool wrongDomain = false;
  int? paymentHeight;
  String? payment;

  String get _tip => HEX.encode(Uint8List(32)..last = height);
  String _block(int h) => switch (h) {
    0 => genesisChronik,
    1 => _blockOne,
    _ => HEX.encode(Uint8List(32)..last = h),
  };
  String get _domain => wrongDomain ? 'cc' * 32 : signingDomain;
  Map<String, Object> get _anchor => {'height': '$height', 'block_id': _tip};
  Map<String, Object> get _snapshot => {
    'height': '$height',
    'tip': _tip,
    'chain_id': _domain,
    'profile_id': indexProfile,
  };

  final _prevout = V2Output.payment(
    BigInt.from(_fundingAtoms),
    HEX.decode(_senderRoot),
  );

  NativeSendFixture app({
    int maxFee = 287,
    String? checkpoint,
    NativeAttemptStore? journal,
  }) => NativeSendFixture(
    config: WatchConfig(
      network: 'regtest',
      endpoint: 'http://127.0.0.1:46151',
      checkpoint: checkpoint ?? txidToRpcHex(HEX.decode(_blockOne)),
    ),
    funding: NativeTxId.parse(_fundingWire),
    client: MockClient(_request),
    journal: journal ?? _MemoryJournal(),
    maxFeeAtoms: maxFee,
  );

  http.Response _json(Map<String, Object?> data) =>
      http.Response(jsonEncode(data), 200);

  Future<http.Response> _request(http.Request request) async {
    requests++;
    expectSync(request.url.origin, 'http://127.0.0.1:46151');
    expectSync(request.followRedirects, isFalse);
    final path = request.url.path;
    if (path == '/v2/explorer/v1/status') {
      return _json({
        'api_version': '1',
        'ready': true,
        'binding': {
          'profile_id': indexProfile,
          'chain_id': _domain,
          'genesis': genesisChronik,
        },
        'indexed_anchor': _anchor,
        'authoritative_anchor': _anchor,
        'generation': '$height',
        'service_epoch': 'test',
      });
    }
    if (path == '/v2/status') {
      return _json({
        'version': 2,
        'ready': true,
        'confirmed_only': true,
        'pool_indexed': false,
        'generation': '$height',
        'snapshot': _snapshot,
      });
    }
    if (path == '/__fixture/fee-policy') {
      expectSync(request.method, 'GET');
      return _json({
        'loaded': policyLoaded,
        'tip_rpc': feeTipOverride ?? txidToRpcHex(HEX.decode(_tip)),
        'rpc_admission_feerate_sats_per_kb': 1000,
        'p2p_relay_feerate_sats_per_kb': 1000,
        'min_relay_atoms_per_kb': 1000,
        'mempool_min_atoms_per_kb': mempoolMin,
      });
    }
    if (path == '/blockchain-info') {
      return http.Response.bytes(
        proto.BlockchainInfo(
          tipHash: HEX.decode(_tip),
          tipHeight: height,
        ).writeToBuffer(),
        200,
      );
    }
    if (path.startsWith('/block/')) {
      final h = int.parse(path.split('/').last);
      return http.Response.bytes(
        proto.Block(
          blockInfo: proto.BlockInfo(height: h, hash: HEX.decode(_block(h))),
        ).writeToBuffer(),
        200,
      );
    }
    if (path == '/v2/branches/utxos') {
      expectSync(request.method, 'POST');
      expectSync((jsonDecode(request.body) as Map)['any_branch'], [
        _senderRoot,
      ]);
      final record = {
        'record': {
          'txid': _fundingWire,
          'out_idx': 0,
          'flags': 0,
          'value': '$_fundingAtoms',
          'token_id': '00' * 32,
          'branches': [_senderRoot],
          'paths': [
            [0],
          ],
          'creation': {
            'height': '1',
            'txid': _fundingWire,
            'tx_index': 0,
            'block_id': _blockOne,
          },
          'spend': null,
        },
      };
      return _json({
        'version': 2,
        'confirmed_only': true,
        'generation': '$height',
        'snapshot': _snapshot,
        'outputs': [record, if (duplicateFunding) record],
      });
    }
    if (path == '/tx/${txidToRpcHex(HEX.decode(_fundingWire))}') {
      final output = proto.TxOutput(outputScript: _prevout.encode());
      output.sats = output.sats + (_fundingAtoms + (mismatchFunding ? 1 : 0));
      return http.Response.bytes(
        proto.Tx(
          txid: HEX.decode(_fundingWire),
          version: 7,
          isCoinbase: true,
          block: proto.BlockMetadata(height: 1, hash: HEX.decode(_blockOne)),
          outputs: [output],
        ).writeToBuffer(),
        200,
      );
    }
    if (path == '/broadcast-tx') {
      posts++;
      expectSync(request.method, 'POST');
      expectSync(request.headers['content-type'], 'application/x-protobuf');
      final raw = proto.BroadcastTxRequest.fromBuffer(request.bodyBytes).rawTx;
      expectSync(raw.length, 287);
      final tx = V2Transaction.decode(Uint8List.fromList(raw));
      final input = tx.inputs.single;
      expectSync(HEX.encode(input.prevTxid), _fundingWire);
      expectSync(input.prevIndex, 0);
      expectSync(tx.outputs.map((output) => output.value), [
        BigInt.from(1234567),
        BigInt.from(4998764901),
      ]);
      expectSync(
        tx.outputs.map((output) => HEX.encode(output.branches.single)),
        [_recipientRoot, _changeRoot],
      );
      final witness = input.witnesses.single;
      expectSync(HEX.encode(witness.arguments.last), _senderPublic);
      final message = v2SignatureMessage(
        tx: tx,
        chainId: V2Network.regtest.chainId,
        coins: [_prevout],
        inputIndex: 0,
        witnessIndex: 0,
      );
      expectSync(
        verifyV2Signature(
          witness.arguments.first,
          message,
          witness.arguments.last,
        ),
        isTrue,
      );
      final id = tx.identities(V2Network.regtest.chainId).txid;
      payment = HEX.encode(id);
      return loseResponse
          ? http.Response('', 503)
          : http.Response.bytes(
              proto.BroadcastTxResponse(txid: id).writeToBuffer(),
              200,
            );
    }
    final paymentId = payment;
    if (paymentId != null &&
        path == '/tx/${txidToRpcHex(HEX.decode(paymentId))}') {
      lookups++;
      expectSync(request.method, 'GET');
      if (hideReceipt) return http.Response('', 404);
      return http.Response.bytes(
        proto.Tx(
          txid: HEX.decode(paymentId),
          version: 7,
          outputs: [proto.TxOutput(), proto.TxOutput()],
          block: paymentHeight == null
              ? null
              : proto.BlockMetadata(
                  height: paymentHeight,
                  hash: HEX.decode(_block(paymentHeight!)),
                ),
        ).writeToBuffer(),
        200,
      );
    }
    throw StateError('Unexpected fixture request ${request.method} $path');
  }
}

Future<void> _open(WidgetTester tester, NativeSendFixture app) async {
  await tester.pumpWidget(app);
  await tester.pumpAndSettle();
}

Future<void> _tap(WidgetTester tester, String label) async {
  await tester.tap(find.text(label));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'stale review needs fresh confirmation and only one approved POST',
    (tester) async {
      final mock = _Chronik();
      await _open(tester, mock.app());
      await _tap(tester, 'Build review');
      expect(find.text('Review payment'), findsOneWidget);
      expect(find.text(fixtureRecipient), findsOneWidget);
      expect(find.text('Recipient gets 1.234567 XPI'), findsOneWidget);
      expect(find.text('Network fee 0.000287 XPI'), findsOneWidget);
      expect(find.text('Total from balance 1.234854 XPI'), findsOneWidget);
      expect(find.text('Returned as change 4998.764901 XPI'), findsOneWidget);
      await _tap(tester, 'Edit payment');
      await _tap(tester, 'Build review');
      await _tap(tester, 'Cancel payment');
      await _tap(tester, 'Build review');
      mock.height++;
      await _tap(tester, 'Confirm payment');
      expect(
        find.text('Payment changed. Build a fresh review before confirming.'),
        findsOneWidget,
      );
      expect(mock.posts, 0);
      await _tap(tester, 'Build review');
      final approve = tester
          .widget<ElevatedButton>(
            find.widgetWithText(ElevatedButton, 'Confirm payment'),
          )
          .onPressed!;
      approve();
      approve();
      await tester.pumpAndSettle();
      expect(find.text('Payment submitted'), findsOneWidget);
      expect(mock.posts, 1);
      expect(find.text('Confirm payment'), findsNothing);
      mock.paymentHeight = ++mock.height;
      await _tap(tester, 'Check receipt');
      expect(find.text('Confirmed at block 102'), findsOneWidget);
      expect(mock.posts, 1);
    },
  );

  testWidgets('invalidates the review when live fees change at the same tip', (
    tester,
  ) async {
    final mock = _Chronik();
    await _open(tester, mock.app());
    await _tap(tester, 'Build review');
    expect(find.text('Review payment'), findsOneWidget);
    mock.mempoolMin = 2000;
    await _tap(tester, 'Confirm payment');
    expect(
      find.text('Payment changed. Build a fresh review before confirming.'),
      findsOneWidget,
    );
    expect(mock.posts, 0);
    await _tap(tester, 'Build review');
    expect(
      find.text('The live fee policy is outside this fixture.'),
      findsOneWidget,
    );
    expect(find.text('Confirm payment'), findsNothing);
    mock.mempoolMin = 1000;
    mock.policyLoaded = false;
    await _tap(tester, 'Build review');
    expect(
      find.text('The private fixture could not verify loaded fee policy.'),
      findsOneWidget,
    );
    expect(mock.posts, 0);
    mock.policyLoaded = true;
    mock.feeTipOverride = '66' * 32;
    await _tap(tester, 'Build review');
    expect(
      find.text('The fee policy does not match the verified tip.'),
      findsOneWidget,
    );
    expect(mock.posts, 0);
    mock.feeTipOverride = null;
    await _tap(tester, 'Build review');
    await _tap(tester, 'Confirm payment');
    expect(find.text('Payment submitted'), findsOneWidget);
    expect(mock.posts, 1);
  });

  testWidgets('ambiguous accepted submission retains a read-only receipt', (
    tester,
  ) async {
    final mock = _Chronik()..loseResponse = true;
    final journal = _MemoryJournal();
    await _open(tester, mock.app(journal: journal));
    await _tap(tester, 'Build review');
    await _tap(tester, 'Confirm payment');
    expect(find.text('Submission status unknown'), findsOneWidget);
    expect(find.text('Confirm payment'), findsNothing);
    expect(mock.posts, 1);
    expect(journal.saved, mock.payment);
    await tester.pumpWidget(const SizedBox());
    final beforeRelaunch = mock.requests;
    await _open(tester, mock.app(journal: journal));
    expect(find.text('Submission status unknown'), findsOneWidget);
    expect(find.text('Build review'), findsNothing);
    expect(find.text('Confirm payment'), findsNothing);
    expect(mock.requests, beforeRelaunch);
    mock.hideReceipt = true;
    await _tap(tester, 'Check receipt');
    expect(find.text('Submission status unknown'), findsOneWidget);
    mock.hideReceipt = false;
    await _tap(tester, 'Check receipt');
    expect(find.text('Payment submitted'), findsOneWidget);
    expect(mock.posts, 1);
  });

  testWidgets('refuses wrong checkpoint, wrong recipient network and fee cap', (
    tester,
  ) async {
    final wrong = _Chronik();
    await _open(tester, wrong.app(checkpoint: '11' * 32));
    await _tap(tester, 'Build review');
    expect(
      find.text('Block-one checkpoint mismatch. Verify the private source.'),
      findsOneWidget,
    );
    expect(wrong.posts, 0);

    await tester.pumpWidget(const SizedBox());
    final capped = _Chronik();
    await _open(tester, capped.app(maxFee: 286));
    await tester.enterText(
      find.widgetWithText(TextField, 'Recipient address'),
      V2Address.root(V2Network.testnet, HEX.decode(_recipientRoot)).encode(),
    );
    await _tap(tester, 'Build review');
    expect(
      find.text('Enter a valid Lotus V2 regtest receive address.'),
      findsOneWidget,
    );
    await tester.enterText(
      find.widgetWithText(TextField, 'Recipient address'),
      fixtureRecipient,
    );
    await _tap(tester, 'Build review');
    expect(find.textContaining('Could not review payment.'), findsOneWidget);
    expect(find.text('Confirm payment'), findsNothing);
    expect(capped.posts, 0);
  });

  testWidgets(
    'waits for committed reservation before the only external write',
    (tester) async {
      final mock = _Chronik();
      final commit = Completer<void>();
      final journal = _MemoryJournal()..waitingCommit = commit;
      await _open(tester, mock.app(journal: journal));
      await _tap(tester, 'Build review');
      await tester.tap(find.text('Confirm payment'));
      await tester.pump();
      expect(journal.saved, isNull);
      expect(mock.posts, 0);
      commit.complete();
      await tester.pumpAndSettle();
      expect(journal.saved, mock.payment);
      expect(mock.posts, 1);
      expect(find.text('Payment submitted'), findsOneWidget);
    },
  );

  testWidgets(
    'fee drift during reservation permits only lookup of the saved ID',
    (tester) async {
      final mock = _Chronik();
      final commit = Completer<void>();
      final journal = _MemoryJournal()..waitingCommit = commit;
      await _open(tester, mock.app(journal: journal));
      await _tap(tester, 'Build review');
      await tester.tap(find.text('Confirm payment'));
      await tester.pump();
      expect(journal.saved, isNull);
      expect(mock.posts, 0);
      mock.mempoolMin = 2000;
      commit.complete();
      await tester.pumpAndSettle();
      expect(journal.saved, isNotNull);
      expect(mock.posts, 0);
      expect(find.text('Submission status unknown'), findsOneWidget);
      expect(find.text('Check receipt'), findsOneWidget);
      expect(find.text('Build review'), findsNothing);
      expect(find.text('Confirm payment'), findsNothing);
    },
  );

  testWidgets('saved ID lookup rechecks the live admitted identity', (
    tester,
  ) async {
    final known = 'ab' * 32;
    final mock = _Chronik()
      ..payment = known
      ..wrongDomain = true;
    final journal = _MemoryJournal()..saved = known;
    await _open(tester, mock.app(journal: journal));
    expect(mock.requests, 0);
    await _tap(tester, 'Check receipt');
    expect(find.text('Submission status unknown'), findsOneWidget);
    expect(mock.lookups, 0);
    expect(mock.posts, 0);
    mock.wrongDomain = false;
    await _tap(tester, 'Check receipt');
    expect(find.text('Payment submitted'), findsOneWidget);
    expect(mock.lookups, 1);
    expect(mock.posts, 0);
  });

  testWidgets('unreadable startup and failed reservation block all sends', (
    tester,
  ) async {
    final mock = _Chronik();
    final journal = _MemoryJournal()..failLoad = true;
    await _open(tester, mock.app(journal: journal));
    expect(find.text('Saved payment attempt is blocked'), findsOneWidget);
    expect(find.text('Build review'), findsNothing);
    expect(find.text('Check receipt'), findsNothing);
    expect(mock.requests, 0);

    await tester.pumpWidget(const SizedBox());
    journal
      ..failLoad = false
      ..failReserve = true;
    await _open(tester, mock.app(journal: journal));
    await _tap(tester, 'Build review');
    await _tap(tester, 'Confirm payment');
    expect(find.text('Saved payment attempt is blocked'), findsOneWidget);
    expect(find.text('Build review'), findsNothing);
    expect(find.text('Check receipt'), findsNothing);
    expect(mock.posts, 0);
  });

  testWidgets('rejects duplicate and conflicting confirmed funding facts', (
    tester,
  ) async {
    final mock = _Chronik()..duplicateFunding = true;
    await _open(tester, mock.app());
    await _tap(tester, 'Build review');
    expect(
      find.text(
        'The private fixture requires exactly one unspent funding output.',
      ),
      findsOneWidget,
    );
    mock.duplicateFunding = false;
    mock.mismatchFunding = true;
    await _tap(tester, 'Build review');
    expect(
      find.text('The confirmed and protobuf funding outputs disagree.'),
      findsOneWidget,
    );
    expect(find.text('Confirm payment'), findsNothing);
    expect(mock.posts, 0);
  });
}
