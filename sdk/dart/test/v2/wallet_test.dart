import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

Uint8List _hex(String s) => Uint8List.fromList(HEX.decode(s));
String _h(List<int> b) => HEX.encode(b);
final _zeroAux = Uint8List(32);

void main() {
  final commissionedRegtestId =
      const LotusWalletProfile.commissioned(V2Network.regtest).chainId;
  final fixture = jsonDecode(
    File('../fixtures/vase-v2-regtest/v2_transactions.json').readAsStringSync(),
  ) as Map<String, dynamic>;
  final scenarios = (fixture['scenarios'] as List).cast<Map<String, dynamic>>();
  late final sharedFees =
      jsonDecode(
            File(
              '../../tools/lotus-v2-reference/vectors/fee_vectors.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  setUpAll(() {
    if (sharedFees['schema'] != 'lotus/fee-vectors/11') {
      throw const FormatException('Expected fee vectors schema 11');
    }
  });

  group('compiler transaction-runtime vectors', () {
    for (final s in scenarios) {
      test(s['name'], () {
        final chainId = s['name'].endsWith(', regtest') == true
            ? commissionedRegtestId
            : _hex(s['chain_id']);
        expect(HEX.encode(chainId), s['chain_id']);
        final ins = (s['inputs'] as List).cast<Map<String, dynamic>>();
        final keys = [
          for (final i in ins) V2KeyPair.fromSecret(_hex(i['secret'])),
        ];
        for (var n = 0; n < ins.length; n++) {
          expect(_h(keys[n].xOnlyPublicKey), ins[n]['xonly']);
          expect(_h(keys[n].branchRoot), ins[n]['coin_root']);
        }
        final tx = V2Transaction(
          lock: BigInt.parse(s['lock']),
          inputs: [
            for (var n = 0; n < ins.length; n++)
              V2Input.spend(
                prevTxid: _hex(ins[n]['prev_txid']),
                prevIndex: ins[n]['prev_index'],
                witnesses: [keys[n].unsignedWitness()],
              ),
          ],
          outputs: [
            for (final o in (s['outputs'] as List).cast<Map<String, dynamic>>())
              V2Output.payment(BigInt.parse(o['value']), _hex(o['root'])),
          ],
        );
        expect(_h(tx.encode()), s['unsigned_wire']);
        final coins = [
          for (var n = 0; n < ins.length; n++)
            V2Output.payment(BigInt.parse(ins[n]['value']), keys[n].branchRoot),
        ];
        final digests = (s['digests'] as List).cast<String>();
        for (var n = 0; n < ins.length; n++) {
          final m = v2SignatureMessage(
            tx: tx,
            chainId: chainId,
            coins: coins,
            inputIndex: n,
            witnessIndex: 0,
          );
          expect(_h(m), digests[n]);
          tx.inputs[n].witnesses[0].arguments[0] = keys[n].sign(
            m,
            auxRand: _zeroAux,
          );
        }
        expect(_h(tx.encode()), s['wire']);
        final ids = tx.identities(chainId);
        expect(_h(ids.txid), s['txid']);
        expect(_h(ids.txhash), s['txhash']);
      });
    }
  });

  group('fee policy', () {
    test('recommended values and vsize', () {
      const p = V2FeePolicy.recommended;
      expect(p.feePerKb, BigInt.from(1000000));
      expect(p.dustLimit, BigInt.from(546000));
      expect(p.requiredFee(287, 1), BigInt.from(287000));
      // vsize is max(size, sigChecks * 50).
      expect(p.requiredFee(100, 3), BigInt.from(150000));
      // ceil, never zero.
      expect(V2FeePolicy.publicTestnet.requiredFee(1, 0), BigInt.one);
      expect(V2FeePolicy.publicTestnet.requiredFee(287, 1), BigInt.from(287));
      expect(V2FeePolicy.publicTestnet.dustLimit, BigInt.from(546000));
      expect(
        const V2FeePolicy(feePerKb: 1500).requiredFee(3, 0),
        BigInt.from(5),
      );
    });
    test('a keyhash input, an output and the header have fixed sizes', () {
      expect(v2KeyHashInputSize, 181);
      expect(v2PaymentOutputSize, 45);
      expect(v2EstimateKeyHashPaymentSize(1, 2), 287);
      expect(v2EstimateKeyHashPaymentSize(2, 1), 16 + 2 * 181 + 45);
    });
    test('the indexed standard payment fee matches the shared vector', () {
      final payment = (sharedFees['vectors'] as List)
          .cast<Map<String, dynamic>>()
          .firstWhere((row) => row['name'] == 'keyhash-payment-1in-2out');
      final fee = (sharedFees['fee_rule_vectors'] as List)
          .cast<Map<String, dynamic>>()
          .firstWhere(
            (row) =>
                '${row['rate_per_kcu']}' == '${payment['rate_per_kcu']}' &&
                '${row['floor_rate_per_kcu']}' ==
                    '${payment['floor_rate_per_kcu']}',
          );
      final policy = V2FeePolicy.indexed(
        FeeParameters(
          relayAtomsPerKcu: BigInt.parse('${fee['rate_per_kcu']}'),
          floorAtomsPerKcu: BigInt.parse('${fee['floor_rate_per_kcu']}'),
          dustLimitAtoms: BigInt.parse('${fee['dust_limit_atoms']}'),
        ),
      );
      expect(
        policy.requiredFee(
          payment['size_bytes'] as int,
          payment['coins_spent'] as int,
          coinsCreated: payment['coins_created'] as int,
          tokenOutputs: payment['token_outputs'] as int,
        ),
        BigInt.parse('${payment['relay_fee_atoms']}'),
      );
    });
  });

  group('wallet commitment profiles', () {
    test(
      'commissioned and reset payments sign their shared vectors together',
      () {
        final commissioned = scenarios.first;
        final reset = (sharedFees['vectors'] as List)
            .cast<Map<String, dynamic>>()
            .singleWhere((row) => row['name'] == 'keyhash-payment-1in-2out');
        const network = V2Network.regtest;
        final commissionedProfile = LotusWalletProfile.explicit(
          network: network,
          chainId: _hex(commissioned['chain_id']),
          commitments: LotusCommitmentDomain.commissioned,
        );
        final resetChainIdHex = sharedFees['profile']['chain_id'] as String;
        final resetChainId = _hex(resetChainIdHex);
        final resetProfile = LotusWalletProfile.explicit(
          network: network,
          chainId: resetChainId,
          commitments: LotusCommitmentDomain.reset,
        );
        resetChainId.fillRange(0, resetChainId.length, 0);
        resetProfile.chainId.fillRange(0, resetChainId.length, 0);
        expect(_h(resetProfile.chainId), resetChainIdHex);

        V2KeyPair key(int scalar) =>
            V2KeyPair.fromSecret(Uint8List(32)..[31] = scalar);
        final inputKey = key(1);
        final address = V2Address.decode(key(2).address(network).encode());
        final oldChangeKey = key(3);
        final oldInput = commissioned['inputs'][0];
        final oldCoin = V2SpendableCoin(
          txid: _hex(oldInput['prev_txid']),
          outIndex: oldInput['prev_index'],
          output: V2Output.payment(
            BigInt.parse(oldInput['value']),
            _hex(oldInput['coin_root']),
          ),
          key: inputKey,
          height: 1,
        );
        final resetInput = reset['spent_coins'][0];
        final resetCoin = V2SpendableCoin(
          txid: _hex(resetInput['outpoint_txid']),
          outIndex: resetInput['outpoint_index'],
          output: V2Output.decode(_hex(resetInput['coin_output_hex'])),
          key: inputKey,
          height: 1,
        );
        final coins = [oldCoin, resetCoin];
        final oldFee = BigInt.parse(commissioned['fee']);
        final oldSize = (commissioned['wire'] as String).length ~/ 2;
        final oldPolicy = V2FeePolicy(
          feePerKb: (oldFee * BigInt.from(1000) ~/ BigInt.from(oldSize))
              .toInt(),
        );
        final resetRates = reset['inputs'];
        final resetPolicy = V2FeePolicy.indexed(
          FeeParameters(
            relayAtomsPerKcu: BigInt.parse(resetRates['rate_per_kcu']),
            floorAtomsPerKcu: BigInt.parse(resetRates['floor_rate_per_kcu']),
            dustLimitAtoms: BigInt.parse(resetRates['dust_limit_atoms']),
          ),
        );
        final oldRecipients = [
          V2Recipient(
            address,
            BigInt.parse(commissioned['outputs'][0]['value']),
          ),
        ];
        final resetRecipients = [V2Recipient(address, BigInt.from(3000000))];

        late V2BuiltTransaction oldBuilt;
        final resetBuilt = buildV2PaymentForProfile(
          profile: resetProfile,
          coins: coins,
          recipients: resetRecipients,
          changeKey: inputKey,
          tipHeight: 200,
          policy: resetPolicy,
          auxRand: () {
            oldBuilt = buildV2PaymentForProfile(
              profile: commissionedProfile,
              coins: coins,
              recipients: oldRecipients,
              changeKey: oldChangeKey,
              tipHeight: 200,
              policy: oldPolicy,
              auxRand: () => _zeroAux,
            );
            return _zeroAux;
          },
        );
        expect(oldBuilt.spent, [oldCoin]);
        expect(_h(oldBuilt.wire), commissioned['wire']);
        expect(_h(oldBuilt.txid), commissioned['txid']);
        expect(
          _h(oldBuilt.tx.identities(commissionedProfile.chainId).txhash),
          commissioned['txhash'],
        );
        expect(oldBuilt.fee, oldFee);

        expect(resetBuilt.spent, [resetCoin]);
        expect(_h(resetBuilt.wire), reset['transaction_hex']);
        expect(_h(resetBuilt.txid), reset['txid']);
        expect(resetBuilt.fee, BigInt.parse(reset['relay_fee_atoms']));
        expect(
          resetBuilt.tx.identities(resetProfile.chainId).txid,
          isNot(resetBuilt.txid),
        );
        expect(
          () => v2SignatureMessage(
            tx: resetBuilt.tx,
            chainId: resetProfile.chainId,
            coins: [resetCoin.output],
            inputIndex: 0,
            witnessIndex: 0,
          ),
          throwsArgumentError,
        );
        expect(
          () => buildV2PaymentForProfile(
            profile: resetProfile,
            coins: coins,
            recipients: [
              V2Recipient(
                V2Address.root(network, address.branchRoot),
                BigInt.from(3000000),
              ),
            ],
            changeKey: inputKey,
            tipHeight: 200,
            policy: resetPolicy,
            auxRand: () => _zeroAux,
          ),
          throwsA(isA<V2PaymentException>()),
        );
      },
    );

    test('restored wallet keys recognize coins in their selected domain', () {
      const seed =
          'abandon abandon abandon abandon abandon abandon abandon '
          'abandon abandon abandon abandon about';
      final receive = deriveV2Keys(
        mnemonic: seed,
        change: false,
        start: 0,
        count: 1,
      ).single;
      final restored = deriveV2Keys(
        mnemonic: seed,
        change: false,
        start: 0,
        count: 1,
      ).single;
      expect(
        receive.address(V2Network.regtest),
        restored.address(V2Network.regtest),
      );

      final oldRoot = receive.branchRootFor(LotusCommitmentDomain.commissioned);
      final resetRoot = receive.branchRootFor(LotusCommitmentDomain.reset);
      expect(resetRoot, isNot(oldRoot));
      for (final (domain, root) in [
        (LotusCommitmentDomain.commissioned, oldRoot),
        (LotusCommitmentDomain.reset, resetRoot),
      ]) {
        final coin = V2SpendableCoin(
          txid: Uint8List(32),
          outIndex: 0,
          output: V2Output.payment(BigInt.from(1000000), root),
          key: restored,
          height: 1,
        );
        for (final candidate in LotusCommitmentDomain.values) {
          expect(
            coin.isSpendableAt(101, commitments: candidate),
            candidate == domain,
          );
        }
      }
    });
  });

  group('buildV2Payment', () {
    final s = scenarios.first;
    final input = (s['inputs'] as List).first as Map<String, dynamic>;
    late final key = V2KeyPair.fromSecret(_hex(input['secret']));
    late final recipient = V2KeyPair.fromSecret(
      _hex('${'0' * 63}2'),
    ).address(V2Network.regtest);
    late final change = V2KeyPair.fromSecret(_hex('${'0' * 63}3'));
    late final coin = V2SpendableCoin(
      txid: _hex(input['prev_txid']),
      outIndex: 0,
      output: V2Output.payment(BigInt.parse(input['value']), key.branchRoot),
      key: key,
      height: 1,
      isCoinbase: true,
    );

    group('indexed extra outputs', () {
      late final feeRow = (sharedFees['fee_rule_vectors'] as List)
          .cast<Map<String, dynamic>>()
          .singleWhere(
            (row) =>
                row['rate_vector'] == 'regtest-launch-h=101' &&
                row['transaction_cost_cu'] == '830' &&
                row['coins_spent'] == 1 &&
                row['coins_created'] == 2 &&
                row['token_outputs'] == 0,
          );
      late final policy = V2FeePolicy.indexed(
        FeeParameters(
          relayAtomsPerKcu: BigInt.parse(feeRow['rate_per_kcu']),
          floorAtomsPerKcu: BigInt.parse(feeRow['floor_rate_per_kcu']),
          dustLimitAtoms: BigInt.parse(feeRow['dust_limit_atoms']),
        ),
      );
      final recipientAmount = BigInt.from(1000000000);

      V2BuiltTransaction build(List<V2Output> extras, BigInt inputAmount) =>
          buildV2Payment(
            policy: policy,
            network: V2Network.regtest,
            coins: [
              V2SpendableCoin(
                txid: coin.txid,
                outIndex: coin.outIndex,
                output: V2Output.payment(inputAmount, key.branchRoot),
                key: key,
                height: coin.height,
                isCoinbase: coin.isCoinbase,
              ),
            ],
            recipients: [V2Recipient(recipient, recipientAmount)],
            extraOutputs: extras,
            changeBranchRoot: change.branchRoot,
            tipHeight: 101,
            auxRand: () => _zeroAux,
          );

      test('rejects a stateful native extra below the indexed dust limit', () {
        final extra = V2Output(
          flags: V2OutputFlags.hasState,
          value: policy.dustLimit - BigInt.one,
          stateRoot: Uint8List(32),
          branches: [change.branchRoot],
          paths: const [
            [0],
          ],
        );
        expect(
          () => build([extra], coin.output.value),
          throwsA(
            isA<V2PaymentException>().having(
              (e) => e.reason,
              'reason',
              'Amount is below the Lotus payment minimum.',
            ),
          ),
        );
      });

      test('funds a native extra at the indexed dust limit', () {
        final extra = V2Output.payment(policy.dustLimit, change.branchRoot);
        final exactFee = BigInt.parse(feeRow['fee_atoms']);
        final inputAmount = recipientAmount + extra.value + exactFee;
        final built = build([extra], inputAmount);
        expect(built.change, isNull);
        expect(built.tx.outputs.map((output) => output.value), [
          recipientAmount,
          extra.value,
        ]);
        expect(built.fee, exactFee);
        expect(
          () => build([extra], inputAmount - BigInt.one),
          throwsA(
            isA<V2PaymentException>().having(
              (e) => e.reason,
              'reason',
              'insufficient funds',
            ),
          ),
        );
      });

      test('refuses positive token outputs funded only by native coins', () {
        final row = (sharedFees['vectors'] as List)
            .cast<Map<String, dynamic>>()
            .singleWhere((row) => row['name'] == 'token-transfer');
        final transfer = V2Transaction.decode(_hex(row['transaction_hex']));
        final token = transfer.outputs.firstWhere((out) => out.hasToken);
        final burn = V2Output(
          flags: token.flags | V2OutputFlags.isBurn,
          value: token.value,
          tokenId: token.tokenId,
          branches: token.branches,
          paths: const [],
        );

        for (final extra in [token, burn]) {
          expect(
            () => build([extra], coin.output.value),
            throwsA(
              isA<V2PaymentException>().having(
                (error) => error.reason,
                'reason',
                'This payment can only use XPI.',
              ),
            ),
          );
        }
      });

      test('deducts a native burn below dust before making change', () {
        final burn = V2Output(
          flags: V2OutputFlags.isBurn,
          value: policy.dustLimit - BigInt.one,
          branches: [change.branchRoot],
          paths: const [],
        );
        final inputAmount = coin.output.value;
        final built = build([burn], inputAmount);
        expect(built.tx.outputs[1].value, burn.value);
        expect(
          built.change!.value,
          inputAmount - recipientAmount - burn.value - built.fee,
        );
      });
    });

    group('fee bounds', () {
      late final rates = FeeParameters(
        relayAtomsPerKcu: BigInt.from(14800),
        floorAtomsPerKcu: BigInt.from(3700),
        dustLimitAtoms: BigInt.from(10000),
      );
      // A hostile index can publish any rate. This one prices a one-input
      // payment at most of a 1,000,000 XPI coin.
      late final hostile = FeeParameters(
        relayAtomsPerKcu: BigInt.from(1000000000000),
        floorAtomsPerKcu: BigInt.from(1000000000000),
        dustLimitAtoms: BigInt.from(10000),
      );
      late final bigCoin = V2SpendableCoin(
        txid: coin.txid,
        outIndex: 0,
        output: V2Output.payment(
          BigInt.from(1000000) * atomsPerXpi,
          key.branchRoot,
        ),
        key: key,
        height: 1,
      );
      final amount = BigInt.from(1000000);

      V2BuiltTransaction send(FeeParameters rates, {BigInt? expectedFee}) =>
          buildV2Payment(
            policy: V2FeePolicy.indexed(rates),
            network: V2Network.regtest,
            coins: [bigCoin],
            recipients: [V2Recipient(recipient, amount)],
            changeBranchRoot: change.branchRoot,
            tipHeight: 200,
            auxRand: () => _zeroAux,
            expectedFee: expectedFee,
          );

      test('refuses to sign a fee above the hard ceiling', () {
        expect(
          () => send(hostile),
          throwsA(
            isA<PaymentFeeExceededException>().having(
              (e) => e.fee,
              'fee',
              greaterThan(maxPaymentFeeAtoms),
            ),
          ),
        );
      });

      test('quotes the fee it signs and refuses a higher live fee', () {
        final quoted = quotePayment(
          policy: V2FeePolicy.indexed(rates),
          network: V2Network.regtest,
          coins: [bigCoin],
          recipients: [V2Recipient(recipient, amount)],
          tipHeight: 200,
        );
        expect(send(rates, expectedFee: quoted).fee, quoted);
        final raised = FeeParameters(
          relayAtomsPerKcu: rates.relayAtomsPerKcu * BigInt.two,
          floorAtomsPerKcu: rates.floorAtomsPerKcu,
          dustLimitAtoms: rates.dustLimitAtoms,
        );
        expect(
          () => send(raised, expectedFee: quoted),
          throwsA(
            isA<PaymentFeeChangedException>().having(
              (e) => e.fee,
              'fee',
              greaterThan(quoted),
            ),
          ),
        );
        expect(
          () => quotePayment(
            policy: V2FeePolicy.indexed(hostile),
            network: V2Network.regtest,
            coins: [bigCoin],
            recipients: [V2Recipient(recipient, amount)],
            tipHeight: 200,
          ),
          throwsA(isA<PaymentFeeExceededException>()),
        );
      });
    });

    test('pays the recipient, returns change and pays the exact fee', () {
      final built = buildV2Payment(
        policy: V2FeePolicy.recommended,
        network: V2Network.regtest,
        coins: [coin],
        recipients: [V2Recipient(recipient, BigInt.from(1000000000))],
        changeBranchRoot: change.branchRoot,
        tipHeight: 200,
        auxRand: () => _zeroAux,
      );
      expect(built.wire.length, 287);
      expect(built.fee, BigInt.from(287000));
      expect(built.tx.outputs[0].value, BigInt.from(1000000000));
      expect(
        built.tx.outputs[1].value,
        BigInt.from(5000000000 - 1000000000 - 287000),
      );
      expect(built.tx.outputs[0].branches.single, recipient.branchRoot);
      final decoded = V2Transaction.decode(built.wire);
      final m = v2SignatureMessage(
        tx: decoded,
        chainId: commissionedRegtestId,
        coins: [coin.output],
        inputIndex: 0,
        witnessIndex: 0,
      );
      final args = decoded.inputs[0].witnesses[0].arguments;
      expect(verifyV2Signature(args[0], m, key.xOnlyPublicKey), isTrue);
      expect(args[1], key.xOnlyPublicKey);
      expect(built.txid, decoded.identities(commissionedRegtestId).txid);
    });

    test('accounts for and signs an indexed notification burn output', () {
      final burn = V2Output(
        flags: V2OutputFlags.isBurn,
        value: BigInt.zero,
        branches: [
          Uint8List.fromList(List.filled(32, 4)),
          Uint8List.fromList(List.filled(32, 5)),
          Uint8List.fromList(List.filled(32, 6)),
        ],
        paths: const [],
      );
      final built = buildV2Payment(
        policy: V2FeePolicy.recommended,
        network: V2Network.regtest,
        coins: [coin],
        recipients: [V2Recipient(recipient, BigInt.from(1000000000))],
        extraOutputs: [burn],
        changeBranchRoot: change.branchRoot,
        tipHeight: 200,
        auxRand: () => _zeroAux,
      );
      expect(built.wire.length, 394);
      expect(built.fee, BigInt.from(394000));
      expect(built.tx.outputs[1].isBurn, isTrue);
      expect(built.tx.outputs[1].branches, burn.branches);
      final decoded = V2Transaction.decode(built.wire);
      final message = v2SignatureMessage(
        tx: decoded,
        chainId: commissionedRegtestId,
        coins: [coin.output],
        inputIndex: 0,
        witnessIndex: 0,
      );
      expect(
        verifyV2Signature(
          decoded.inputs.single.witnesses.single.arguments.first,
          message,
          key.xOnlyPublicKey,
        ),
        isTrue,
      );
    });

    test(
      'payment totals respect the exact native money limit before signing',
      () {
        final cap = maxNativePaymentAtoms;
        final half = cap ~/ BigInt.two;
        final amount = cap - BigInt.from(10000000);
        var signatures = 0;

        V2SpendableCoin at(int index, BigInt value) => V2SpendableCoin(
          txid: coin.txid,
          outIndex: index,
          output: V2Output.payment(value, key.branchRoot),
          key: key,
          height: index,
        );
        V2BuiltTransaction build(
          List<V2SpendableCoin> coins, {
          List<V2Recipient>? recipients,
          List<V2Output> extras = const [],
        }) => buildV2Payment(
          policy: V2FeePolicy.recommended,
          network: V2Network.regtest,
          coins: coins,
          recipients: recipients ?? [V2Recipient(recipient, amount)],
          extraOutputs: extras,
          changeBranchRoot: change.branchRoot,
          tipHeight: 200,
          auxRand: () {
            signatures++;
            return _zeroAux;
          },
        );

        final exact = build([at(1, half), at(2, half)]);
        expect(exact.spent, hasLength(2));
        expect(
          exact.tx.outputs.fold(BigInt.zero, (sum, o) => sum + o.value),
          cap - exact.fee,
        );
        expect(signatures, 2);

        expect(
          () => build([at(1, half), at(2, half + BigInt.one)]),
          throwsA(isA<V2PaymentException>()),
        );
        expect(
          () => build(
            [at(1, cap)],
            recipients: [V2Recipient(recipient, cap)],
            extras: [
              V2Output(
                flags: V2OutputFlags.isBurn,
                value: BigInt.one,
                branches: [key.branchRoot],
                paths: const [],
              ),
            ],
          ),
          throwsA(
            isA<V2PaymentException>().having(
              (error) => error.reason,
              'reason',
              'Amount exceeds the Lotus payment limit.',
            ),
          ),
        );
        expect(signatures, 2);

        final large = at(2, cap);
        final funded = build([at(1, half), large]);
        expect(funded.spent, [large]);
        expect(signatures, 3);
      },
    );

    test('drops change below the dust limit into the fee', () {
      final amount =
          BigInt.from(5000000000) - BigInt.from(246000) - BigInt.from(500000);
      final built = buildV2Payment(
        policy: V2FeePolicy.recommended,
        network: V2Network.regtest,
        coins: [coin],
        recipients: [V2Recipient(recipient, amount)],
        changeBranchRoot: change.branchRoot,
        tipHeight: 200,
        auxRand: () => _zeroAux,
      );
      expect(built.tx.outputs.length, 1);
      expect(built.fee, BigInt.from(5000000000) - amount);
      expect(built.change, isNull);
    });

    test(
      'refuses immature coinbase coins, dust, other networks and shortfalls',
      () {
        expect(
          () => buildV2Payment(
            policy: V2FeePolicy.recommended,
            network: V2Network.regtest,
            coins: [coin],
            recipients: [V2Recipient(recipient, BigInt.from(1000))],
            changeBranchRoot: change.branchRoot,
            tipHeight: 200,
            auxRand: () => _zeroAux,
          ),
          throwsA(
            isA<V2PaymentException>().having(
              (e) => e.reason,
              'reason',
              'Amount is below the Lotus payment minimum.',
            ),
          ),
        );
        expect(
          () => buildV2Payment(
            policy: V2FeePolicy.recommended,
            network: V2Network.regtest,
            coins: [coin],
            recipients: [V2Recipient(recipient, BigInt.from(1000000000))],
            changeBranchRoot: change.branchRoot,
            tipHeight: 99,
            auxRand: () => _zeroAux,
          ),
          throwsA(
            isA<V2PaymentException>().having(
              (e) => e.reason,
              'reason',
              'insufficient funds',
            ),
          ),
        );
        expect(
          () => buildV2Payment(
            policy: V2FeePolicy.recommended,
            network: V2Network.regtest,
            coins: [coin],
            recipients: [
              V2Recipient(
                V2Address.root(V2Network.mainnet, Uint8List(32)),
                BigInt.from(1000000000),
              ),
            ],
            changeBranchRoot: change.branchRoot,
            tipHeight: 200,
            auxRand: () => _zeroAux,
          ),
          throwsA(
            isA<V2PaymentException>().having(
              (e) => e.reason,
              'reason',
              'wrong network',
            ),
          ),
        );
        expect(
          () => buildV2Payment(
            policy: V2FeePolicy.recommended,
            network: V2Network.regtest,
            coins: [coin],
            recipients: [V2Recipient(recipient, BigInt.from(4999999999))],
            changeBranchRoot: change.branchRoot,
            tipHeight: 200,
            auxRand: () => _zeroAux,
          ),
          throwsA(
            isA<V2PaymentException>().having(
              (e) => e.reason,
              'reason',
              'insufficient funds',
            ),
          ),
        );
      },
    );

    test('auxiliary randomness must be 32 bytes and fresh per signature', () {
      var calls = 0;
      buildV2Payment(
        policy: V2FeePolicy.recommended,
        network: V2Network.regtest,
        coins: [coin],
        recipients: [V2Recipient(recipient, BigInt.from(1000000000))],
        changeBranchRoot: change.branchRoot,
        tipHeight: 200,
        auxRand: () {
          calls++;
          return Uint8List(32);
        },
      );
      expect(calls, 1);
      expect(
        () => buildV2Payment(
          policy: V2FeePolicy.recommended,
          network: V2Network.regtest,
          coins: [coin],
          recipients: [V2Recipient(recipient, BigInt.from(1000000000))],
          changeBranchRoot: change.branchRoot,
          tipHeight: 200,
          auxRand: () => Uint8List(31),
        ),
        throwsArgumentError,
      );
    });
  });

  test('HD derivation uses the V2 account path and is deterministic', () {
    const mnemonic =
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    final a = deriveV2Keys(
      mnemonic: mnemonic,
      change: false,
      start: 0,
      count: 2,
    );
    final b = deriveV2Keys(
      mnemonic: mnemonic,
      change: false,
      start: 1,
      count: 1,
    );
    expect(a[1].xOnlyPublicKey, b[0].xOnlyPublicKey);
    final c = deriveV2Keys(
      mnemonic: mnemonic,
      change: true,
      start: 0,
      count: 1,
    );
    expect(c[0].xOnlyPublicKey, isNot(a[0].xOnlyPublicKey));
    expect(v2AccountPath, "m/86'/10605'/0'");
  });
}
