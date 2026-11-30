import 'dart:async';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:collection/collection.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';
import 'package:lotus_dart/chronik_v2.dart' as proto;
import 'package:lotus_dart/v2.dart';
import 'package:vase_client_v2/watch.dart';

import 'native_attempt_journal.dart';

const _title = 'Private regtest payment fixture';
const fixtureRecipient =
    'rxpi1pd8d203gdcvl32dlhr78pzfkt2285mtcpjpxfk83hcjwtgalzrhcqphrjrqs6';
const _fixtureSenderPublic =
    '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const _fixtureChangeBranch =
    'f1a62e80b4baa35348e20f484d7d67ea244c686c0373aaa7188227e81435c399';
const _qualifiedFixtureRate = 1000;
const _qualifiedFees = (
  rpcAdmission: _qualifiedFixtureRate,
  p2pRelay: _qualifiedFixtureRate,
  minRelay: _qualifiedFixtureRate,
  mempoolMin: _qualifiedFixtureRate,
);
const _fixtureFeePolicy = V2FeePolicy(
  feePerKb: _qualifiedFixtureRate,
  dustLimit: 546,
);

void main() {
  try {
    if (!kDebugMode || !Platform.isIOS) {
      throw const PreviewFailure('Open the private iOS debug fixture.');
    }
    final config = WatchConfig(
      network: const String.fromEnvironment('VASE_V2_NETWORK'),
      endpoint: const String.fromEnvironment('VASE_V2_CHRONIK_URL'),
      checkpoint: const String.fromEnvironment('VASE_V2_BLOCK_ONE_RPC'),
    );
    const rpcId = String.fromEnvironment('VASE_V2_FUNDING_TXID_RPC');
    if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(rpcId)) {
      throw const PreviewFailure(
        'Configure the independently enrolled funding transaction.',
      );
    }
    final funding = NativeTxId.parse(HEX.encode(txidFromRpcHex(rpcId)));
    final client = IOClient(HttpClient()..findProxy = (_) => 'DIRECT');
    final journal = NativeAttemptJournal.iosSandbox(
      home: Platform.environment['HOME'],
      fixedHome: Platform.environment['CFFIXED_USER_HOME'],
      explicitHome: Platform.environment['VASE_V2_FIXTURE_SANDBOX_HOME'],
      profile: profileId,
      checkpointRpc: config.checkpoint,
      fundingTxidWire: funding.hex,
    );
    runApp(
      NativeSendFixture(
        config: config,
        funding: funding,
        client: client,
        journal: journal,
      ),
    );
  } on PreviewFailure catch (error) {
    runApp(
      MaterialApp(
        home: Scaffold(
          appBar: AppBar(title: const Text(_title)),
          body: Text(error.message),
        ),
      ),
    );
  }
}

class NativeSendFixture extends StatefulWidget {
  const NativeSendFixture({
    super.key,
    required this.config,
    required this.funding,
    required this.client,
    required this.journal,
    this.maxFeeAtoms = 287,
  });

  final WatchConfig config;
  final NativeTxId funding;
  final http.Client client;
  final NativeAttemptStore journal;
  final int maxFeeAtoms;

  @override
  State<NativeSendFixture> createState() => _NativeSendFixtureState();
}

typedef _Review = ({
  ChainAnchor anchor,
  V2PaymentPlan plan,
  FixtureFeePolicy fees,
});

class _NativeSendFixtureState extends State<NativeSendFixture> {
  final _recipient = TextEditingController(text: fixtureRecipient);
  final _amount = TextEditingController(text: '1.234567');
  late final _reader = WatchReader(widget.config, widget.client);

  _Review? _review;
  NativeTxId? _attempt;
  bool _busy = false;
  bool _loadingAttempt = true;
  bool _blockedAttempt = false;
  String? _notice;
  String _receipt = 'Submission status unknown';

  @override
  void initState() {
    super.initState();
    unawaited(_loadAttempt());
  }

  Future<void> _loadAttempt() async {
    try {
      final saved = await widget.journal.load();
      if (!mounted) return;
      setState(() {
        _attempt = saved == null ? null : NativeTxId.parse(saved);
        _loadingAttempt = false;
      });
    } on AttemptJournalBlocked catch (error) {
      if (mounted) _blockAttempt(error.reason);
    } on Object {
      if (mounted) _blockAttempt();
    }
  }

  void _blockAttempt([String? reason]) {
    setState(() {
      _blockedAttempt = true;
      _loadingAttempt = false;
      _review = null;
      _notice = reason;
    });
  }

  bool get _canEditAttempt =>
      !_loadingAttempt && !_blockedAttempt && !_busy && _attempt == null;

  @override
  void dispose() {
    _recipient.dispose();
    _amount.dispose();
    widget.client.close();
    super.dispose();
  }

  Future<({ChainAnchor anchor, V2PaymentCoin coin})> _readCoin() =>
      _reader.readFixtureCoin(
        funding: widget.funding,
        xOnlyPublicKey: HEX.decode(_fixtureSenderPublic),
      );

  Future<void> _prepare() async {
    if (!_canEditAttempt || _review != null) return;
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      final recipient = parseReceiveAddress(_recipient.text);
      if (recipient.encode() != fixtureRecipient) {
        throw const PreviewFailure('Use the commissioned fixture recipient.');
      }
      final amount = xpiToAtoms(_amount.text.trim());
      final (anchor: anchor, coin: coin) = await _readCoin();
      final fees = await _reader.readFixtureFeePolicy(anchor);
      if (!mounted) return;
      if (fees != _qualifiedFees) {
        throw const PreviewFailure(
          'The live fee policy is outside this fixture.',
        );
      }
      final plan = prepareV2Payment(
        network: V2Network.regtest,
        coins: [coin],
        recipients: [V2Recipient(recipient, amount)],
        changeBranchRoot: HEX.decode(_fixtureChangeBranch),
        tipHeight: anchor.height,
        policy: _fixtureFeePolicy,
        maxFee: BigInt.from(widget.maxFeeAtoms),
      );
      setState(() => _review = (anchor: anchor, plan: plan, fees: fees));
    } on Object catch (error) {
      if (mounted) {
        setState(
          () => _notice = switch (error) {
            PreviewFailure(:final message) => message,
            V2PaymentException(:final reason) =>
              'Could not review payment. $reason.',
            FormatException() =>
              'Enter an amount with up to six decimal places.',
            _ => 'The private fixture could not verify the funding output.',
          },
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _edit({required bool reset}) {
    if (!_canEditAttempt) return;
    if (reset) {
      _recipient.text = fixtureRecipient;
      _amount.text = '1.234567';
    }
    setState(() {
      _review = null;
      _notice = null;
    });
  }

  Future<void> _verifyReview(_Review review) async {
    final current = await _readCoin();
    final reviewedCoin = review.plan.inputs.single;
    const same = ListEquality<int>();
    if (current.anchor != review.anchor ||
        current.coin.network != reviewedCoin.network ||
        current.coin.outpointKey != reviewedCoin.outpointKey ||
        current.coin.height != reviewedCoin.height ||
        current.coin.isCoinbase != reviewedCoin.isCoinbase ||
        !same.equals(
          current.coin.xOnlyPublicKey,
          reviewedCoin.xOnlyPublicKey,
        ) ||
        !same.equals(current.coin.outputWire, reviewedCoin.outputWire)) {
      throw const PreviewFailure('Payment changed.', FailureKind.changed);
    }

    final fees = await _reader.readFixtureFeePolicy(current.anchor);
    if (fees != review.fees) {
      throw const PreviewFailure('Fee policy changed.', FailureKind.changed);
    }
  }

  Future<void> _confirm() async {
    final review = _review;
    if (!_canEditAttempt || review == null) return;
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      await _verifyReview(review);
      if (!mounted) return;
      final id = NativeTxId.parse(HEX.encode(review.plan.txid));
      // No external write is possible until the exact attempt is committed.
      try {
        await widget.journal.reserve(id.hex);
      } on Object {
        if (mounted) _blockAttempt();
        return;
      }
      if (!mounted) return;
      setState(() => _attempt = id);

      // Disk publication can outlast the reviewed chain or fee policy.
      // Any failure now retains the known ID and can only lead to lookup.
      await _verifyReview(review);
      if (!mounted) return;
      final secret = Uint8List(32)..last = 1;
      final auxiliary = Uint8List(32);
      V2KeyPair? key;
      late final V2SignedPayment signed;
      try {
        key = V2KeyPair.fromSecret(secret);
        final random = Random.secure();
        for (var i = 0; i < auxiliary.length; i++) {
          auxiliary[i] = random.nextInt(256);
        }
        signed = signV2PaymentPlan(
          plan: review.plan,
          network: V2Network.regtest,
          keys: [key],
          auxRand: () => auxiliary,
        );
      } finally {
        key?.destroy();
        secret.fillRange(0, secret.length, 0);
        auxiliary.fillRange(0, auxiliary.length, 0);
      }

      await _submitOnce(signed, id);
      if (mounted) setState(() => _receipt = 'Payment submitted');
    } on Object {
      if (!mounted) return;
      setState(() {
        if (_attempt == null) {
          _review = null;
          _notice = 'Payment changed. Build a fresh review before confirming.';
        } else {
          _receipt = 'Submission status unknown';
        }
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _submitOnce(V2SignedPayment signed, NativeTxId id) async {
    final abort = Completer<void>();
    final request =
        http.AbortableRequest(
            'POST',
            widget.config.endpoint.resolve('broadcast-tx'),
            abortTrigger: abort.future,
          )
          ..followRedirects = false
          ..persistentConnection = false
          ..headers['content-type'] = 'application/x-protobuf'
          ..headers['accept'] = 'application/x-protobuf'
          ..bodyBytes = proto.BroadcastTxRequest(
            rawTx: signed.wire,
          ).writeToBuffer();

    Future<void> send() async {
      final response = await widget.client.send(request);
      final body = BytesBuilder(copy: false);
      await for (final chunk in response.stream) {
        if (body.length + chunk.length > 1024) {
          throw const PreviewFailure('Oversized submission response.');
        }
        body.add(chunk);
      }
      if (response.statusCode != 200) {
        throw const PreviewFailure('Submission response was unsuccessful.');
      }
      final result = proto.BroadcastTxResponse.fromBuffer(body.takeBytes());
      if (result.txid.length != 32 || HEX.encode(result.txid) != id.hex) {
        throw const PreviewFailure(
          'Submission response identified another transaction.',
        );
      }
    }

    try {
      await send().timeout(const Duration(seconds: 4));
    } finally {
      abort.complete();
    }
  }

  Future<void> _lookup() async {
    final id = _attempt;
    if (_loadingAttempt || _blockedAttempt || _busy || id == null) return;
    setState(() => _busy = true);
    try {
      final anchor = await _reader.verify();
      final found = await _reader.lookup(id, anchor);
      if (!mounted) return;
      setState(
        () => _receipt = switch (found) {
          null => 'Submission status unknown',
          (:final height, id: _, outputs: _) when height != null =>
            'Confirmed at block $height',
          _ => 'Payment submitted',
        },
      );
    } on Object {
      if (mounted) setState(() => _receipt = 'Submission status unknown');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final plan = _review?.plan;
    final attempt = _attempt;
    return MaterialApp(
      home: Scaffold(
        appBar: AppBar(title: const Text(_title)),
        body: SafeArea(
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              const Text('Isolated regtest · Disposable test funds'),
              if (_notice case final notice?)
                Semantics(liveRegion: true, child: Text(notice)),
              if (_loadingAttempt)
                const Text('Checking saved payment attempt')
              else if (_blockedAttempt)
                const Text('Saved payment attempt is blocked')
              else if (attempt != null) ...[
                Semantics(
                  header: true,
                  liveRegion: true,
                  child: Text(_receipt),
                ),
                if (_receipt == 'Payment submitted')
                  const Text('Awaiting confirmation'),
                const Text('Transaction ID (native order)'),
                SelectableText(attempt.hex),
                ElevatedButton(
                  onPressed: _busy ? null : _lookup,
                  child: const Text('Check receipt'),
                ),
              ] else if (plan != null) ...[
                Semantics(header: true, child: const Text('Review payment')),
                const Text('Recipient address'),
                Text(plan.recipients.single.address),
                Text('Recipient gets ${atomsToXpi(plan.amount)} XPI'),
                Text('Network fee ${atomsToXpi(plan.fee)} XPI'),
                Text('Total from balance ${atomsToXpi(plan.totalDebit)} XPI'),
                Text('Returned as change ${atomsToXpi(plan.change)} XPI'),
                ElevatedButton(
                  onPressed: _busy ? null : _confirm,
                  child: const Text('Confirm payment'),
                ),
                OutlinedButton(
                  onPressed: _busy ? null : () => _edit(reset: false),
                  child: const Text('Edit payment'),
                ),
                TextButton(
                  onPressed: _busy ? null : () => _edit(reset: true),
                  child: const Text('Cancel payment'),
                ),
              ] else ...[
                Semantics(
                  header: true,
                  child: const Text('Enter payment details'),
                ),
                TextField(
                  controller: _recipient,
                  enabled: !_busy,
                  autocorrect: false,
                  decoration: const InputDecoration(
                    labelText: 'Recipient address',
                  ),
                ),
                TextField(
                  controller: _amount,
                  enabled: !_busy,
                  keyboardType: const TextInputType.numberWithOptions(
                    decimal: true,
                  ),
                  decoration: const InputDecoration(labelText: 'Amount (XPI)'),
                ),
                ElevatedButton(
                  onPressed: _busy ? null : _prepare,
                  child: const Text('Build review'),
                ),
              ],
              if (_busy)
                const LinearProgressIndicator(
                  semanticsLabel: 'Checking the private fixture',
                ),
            ],
          ),
        ),
      ),
    );
  }
}
