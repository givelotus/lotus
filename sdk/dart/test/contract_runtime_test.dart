import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:lotus_dart/contract_runtime.dart';
import 'package:lotus_dart/src/multichain/curve.dart'
    show signSchnorrBip340, verifySchnorrBip340;
import 'package:lotus_dart/v2.dart'
    show
        LotusBlock,
        LotusReadInput,
        V2Output,
        V2SigMode,
        V2Transaction,
        V2Writer,
        branchLeaf,
        v2SignatureMessage;
import 'package:test/test.dart';

String _repoRoot() {
  var dir = Directory.current.absolute;
  while (true) {
    if (Directory('${dir.path}/tools/lotus-compiler/fixtures').existsSync()) {
      return dir.path;
    }
    final parent = dir.parent;
    if (parent.path == dir.path) {
      throw StateError('Could not locate repo root from ${Directory.current}');
    }
    dir = parent;
  }
}

Map<String, dynamic> _readJson(String relativePath) {
  final file = File('${_repoRoot()}/$relativePath');
  return jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
}

AssetOutput _parseFixtureOutput(Map<String, dynamic> json) => AssetOutput(
  flags: (json['flags'] as num?)?.toInt() ?? 0,
  value: BigInt.parse(json['valueAtoms'] as String),
  tokenId: json['tokenId'] as String?,
  stateRoot: json['stateRoot'] as String?,
  branches: [for (final b in (json['branches'] as List<dynamic>)) b as String],
  paths: [
    for (final p in (json['paths'] as List<dynamic>))
      [for (final i in (p as List<dynamic>)) (i as num).toInt()],
  ],
);

final testRates = FeeParameters(
  relayAtomsPerKcu: BigInt.from(400),
  floorAtomsPerKcu: BigInt.from(100),
  dustLimitAtoms: BigInt.from(546),
);

void main() {
  test('artifact scripts can span the full 10000 bytes', () {
    ContractArtifact artifact(int length) {
      final fixture = _readJson(
        'tools/lotus-compiler/fixtures/generic-payment-v2.json',
      );
      final json = fixture['artifact'] as Map<String, dynamic>;
      final method = (json['methods'] as List).single as Map;
      final script = '60' * (length - 1) + '4e';
      final root = hexLower(branchLeaf(unhexLower(script)));
      method['scriptHex'] = script;
      method['root'] = method['leaf'] = root;
      (json['policy'] as Map)
        ..['root'] = root
        ..['branches'] = [root];
      return ContractArtifact.fromJson(json);
    }

    assertContractArtifact(artifact(10000));
    expect(() => assertContractArtifact(artifact(10001)), throwsArgumentError);
  });

  group('Cross-language fixture parity: generic-payment-v2.json', () {
    test('matches exact wire bytes, txid, txhash, sighash, and leaf', () {
      final fixture = _readJson(
        'tools/lotus-compiler/fixtures/generic-payment-v2.json',
      );
      final artifact = ContractArtifact.fromJson(
        fixture['artifact'] as Map<String, dynamic>,
      );
      assertContractArtifact(artifact);

      final ctx = fixture['context'] as Map<String, dynamic>;
      final valid = fixture['valid'] as Map<String, dynamic>;
      final coin = _parseFixtureOutput(ctx['coin'] as Map<String, dynamic>);

      expect(hexLower(encodeAssetOutput(coin)), equals(ctx['coinWire']));

      final outputs = [
        for (final o in (ctx['outputs'] as List<dynamic>))
          _parseFixtureOutput(o as Map<String, dynamic>),
      ];

      final intent = TransactionIntent(
        profile: ctx['profile'] as String,
        chainId: ctx['chainId'] as String,
        fee: FeePolicy(
          parameters: testRates,
          maxFeeAtoms: BigInt.from(1000000),
        ),
        inputs: [
          SpendInput(
            prevTxid: ctx['prevTxid'] as String,
            prevIndex: (ctx['prevIndex'] as num).toInt(),
            sequence: (ctx['sequence'] as num).toInt(),
            coin: coin,
            pathIndex: 0,
            witnesses: [
              SelectedWitness(
                artifact: artifact,
                methodName: 'spend',
                args: const {'signature': null},
              ),
            ],
          ),
        ],
        outputs: outputs,
      );

      final plan = prepareTransactionCall(intent);
      expect(plan.txid, equals(valid['txid']));
      expect(plan.feeAtoms, equals(BigInt.parse(valid['feeAtoms'] as String)));
      expect(plan.requests, hasLength(1));
      expect(plan.requests.single.key, equals('0:0:signature'));
      expect(plan.requests.single.mode, equals(0));
      expect(plan.requests.single.signingMode, equals(SigningMode.full));
      expect(plan.requests.single.digest, equals(valid['message']));
      expect(plan.requests.single.leaf, equals(valid['leaf']));
      expect(plan.stages.framing, equals('passed'));
      expect(plan.stages.proof, equals('passed'));
      expect(plan.stages.accounting, equals('passed'));
      expect(plan.stages.signature, equals('unavailable'));

      final sigBytes = unhexLower(valid['signature'] as String, 64);
      final pubBytes = unhexLower(fixture['publicTestKey'] as String, 32);
      expect(
        verifySchnorrBip340(
          sigBytes,
          unhexLower(plan.requests.single.digest, 32),
          pubBytes,
        ),
        isTrue,
      );

      final finalized = finalizeTransactionCall(plan, {
        '0:0:signature': sigBytes,
      });
      expect(hexLower(finalized.wire), equals(valid['wire']));
      expect(finalized.txid, equals(valid['txid']));
      expect(finalized.txhash, equals(valid['txhash']));

      // Also verify V2Transaction.decode round-trips our wire bytes cleanly.
      final decoded = V2Transaction.decode(finalized.wire);
      expect(hexLower(decoded.encode()), equals(valid['wire']));
    });
  });

  group('Cross-language fixture parity: fungible-token-v2.json', () {
    test('mint, transfer, and merge match byte-for-byte', () {
      final fixture = _readJson(
        'tools/lotus-compiler/fixtures/fungible-token-v2.json',
      );
      final artifactsJson = fixture['artifacts'] as Map<String, dynamic>;
      final artifacts = <String, ContractArtifact>{};
      for (final entry in artifactsJson.entries) {
        final a = ContractArtifact.fromJson(
          entry.value as Map<String, dynamic>,
        );
        assertContractArtifact(a);
        artifacts[entry.key] = a;
      }

      final txs = fixture['transactions'] as Map<String, dynamic>;
      for (final entry in txs.entries) {
        final txName = entry.key;
        final txJson = entry.value as Map<String, dynamic>;
        final dustLimit = BigInt.parse(txJson['dustLimitAtoms'] as String);

        final inputs = <PlannedInput>[];
        final coinWires = txJson['coinWires'] as List<dynamic>;
        var coinWireIdx = 0;

        for (final rawInput in (txJson['inputs'] as List<dynamic>)) {
          final inp = rawInput as Map<String, dynamic>;
          if (inp['kind'] == 'mint') {
            inputs.add(
              MintInput(
                artifact: artifacts[inp['artifact'] as String]!,
                methodName: inp['methodName'] as String,
                args: Map<String, Object?>.from(
                  inp['args'] as Map<String, dynamic>,
                ),
              ),
            );
          } else {
            final coin = _parseFixtureOutput(
              inp['coin'] as Map<String, dynamic>,
            );
            expect(
              hexLower(encodeAssetOutput(coin)),
              equals(coinWires[coinWireIdx++]),
              reason: '$txName coin wire mismatch',
            );
            inputs.add(
              SpendInput(
                prevTxid: inp['prevTxid'] as String,
                prevIndex: (inp['prevIndex'] as num).toInt(),
                sequence: (inp['sequence'] as num).toInt(),
                coin: coin,
                pathIndex: (inp['pathIndex'] as num).toInt(),
                witnesses: [
                  for (final rawW in (inp['witnesses'] as List<dynamic>))
                    SelectedWitness(
                      artifact:
                          artifacts[(rawW as Map<String, dynamic>)['artifact']
                              as String]!,
                      methodName: rawW['methodName'] as String,
                      args: Map<String, Object?>.from(
                        rawW['args'] as Map<String, dynamic>,
                      ),
                    ),
                ],
              ),
            );
          }
        }

        final outputs = [
          for (final o in (txJson['outputs'] as List<dynamic>))
            _parseFixtureOutput(o as Map<String, dynamic>),
        ];

        final intent = TransactionIntent(
          profile: txJson['profile'] as String,
          chainId: txJson['chainId'] as String,
          fee: FeePolicy(
            parameters: testRates.copyWith(dustLimitAtoms: dustLimit),
            maxFeeAtoms: BigInt.from(1000000),
          ),
          inputs: inputs,
          outputs: outputs,
        );

        final plan = prepareTransactionCall(intent);
        expect(
          hexLower(plan.unsignedWire),
          equals(txJson['unsignedWire']),
          reason: '$txName unsignedWire',
        );
        expect(plan.txid, equals(txJson['txid']), reason: '$txName txid');
        expect(
          plan.feeAtoms,
          equals(BigInt.parse(txJson['feeAtoms'] as String)),
          reason: '$txName feeAtoms',
        );
        expect(
          plan.minimumFeeAtoms,
          equals(BigInt.parse(txJson['minimumFeeAtoms'] as String)),
          reason: '$txName minimumFeeAtoms',
        );
        expect(
          plan.projectedFullBytes,
          equals((txJson['projectedFullBytes'] as num).toInt()),
          reason: '$txName projectedFullBytes',
        );

        final expectedDeltas = {
          for (final e
              in (txJson['tokenDeltas'] as Map<String, dynamic>).entries)
            e.key: BigInt.parse(e.value as String),
        };
        final expectedBurns = {
          for (final e
              in (txJson['tokenBurns'] as Map<String, dynamic>).entries)
            e.key: BigInt.parse(e.value as String),
        };
        expect(plan.tokenDeltas, equals(expectedDeltas), reason: txName);
        expect(plan.tokenBurns, equals(expectedBurns), reason: txName);

        final expectedReqs = txJson['requests'] as List<dynamic>;
        expect(plan.requests, hasLength(expectedReqs.length), reason: txName);
        final sigs = <String, Uint8List>{};
        for (var i = 0; i < expectedReqs.length; i++) {
          final want = expectedReqs[i] as Map<String, dynamic>;
          final got = plan.requests[i];
          expect(got.key, equals(want['key']), reason: '$txName req $i key');
          expect(
            got.digest,
            equals(want['digest']),
            reason: '$txName req $i digest',
          );
          expect(got.leaf, equals(want['leaf']), reason: '$txName req $i leaf');
          expect(got.inputIndex, equals((want['inputIndex'] as num).toInt()));
          expect(
            got.witnessIndex,
            equals((want['witnessIndex'] as num).toInt()),
          );
          if (want.containsKey('branchIndex')) {
            expect(
              got.branchIndex,
              equals((want['branchIndex'] as num).toInt()),
            );
          }
          if (want.containsKey('tokenId')) {
            expect(got.tokenId, equals(want['tokenId']));
            expect(
              got.positiveDelta,
              equals(BigInt.parse(want['positiveDelta'] as String)),
            );
          }
          sigs[got.key] = unhexLower(want['signature'] as String, 64);
        }

        final finalized = finalizeTransactionCall(plan, sigs);
        expect(
          hexLower(finalized.wire),
          equals(txJson['wire']),
          reason: '$txName final wire',
        );
        expect(finalized.txid, equals(txJson['txid']), reason: '$txName txid');
        expect(
          finalized.txhash,
          equals(txJson['txhash']),
          reason: '$txName txhash',
        );

        // Verify cu-share fee estimation runs cleanly and exceeds consensus floor.
        final cuEstimate = estimateTransactionCuAndFee(
          TransactionIntent(
            profile: intent.profile,
            chainId: intent.chainId,
            fee: FeePolicy(
              parameters: testRates.copyWith(dustLimitAtoms: dustLimit),
            ),
            inputs: intent.inputs,
            outputs: intent.outputs,
          ),
        );
        expect(cuEstimate.wireBytes, equals(plan.projectedFullBytes));
        expect(cuEstimate.transactionCostCu > BigInt.zero, isTrue);
        expect(
          cuEstimate.requiredFeeAtoms >= cuEstimate.minimumFeeAtoms,
          isTrue,
        );
      }
    });
  });

  group('Offline bundles artifact validation', () {
    for (final path in const [
      'tools/lotus-compiler/fixtures/offline/payment.json',
      'tools/lotus-compiler/fixtures/offline/fungible-token.json',
      'tools/lotus-compiler/fixtures/offline/linked.json',
    ]) {
      test('validates all artifacts in $path', () {
        final bundle = _readJson(path);
        final payload = bundle['payload'] as Map<String, dynamic>;
        final artifacts = payload['artifacts'] as Map<String, dynamic>;
        expect(artifacts, isNotEmpty);
        for (final entry in artifacts.entries) {
          final artifact = ContractArtifact.fromJson(
            entry.value as Map<String, dynamic>,
          );
          assertContractArtifact(artifact);
        }
      });
    }
  });

  test('static multisig cost matches every shared vector', () {
    final shared = _readJson(
      'tools/lotus-v2-reference/vectors/checkmultisig_vectors.json',
    );
    for (final row in (shared['cases'] as List).cast<Map<String, dynamic>>()) {
      final scriptHex = row['script'] as String;
      final script = unhexLower(scriptHex, scriptHex.length ~/ 2);
      final sizes = [
        for (final argument in (row['arguments'] as List).cast<String>())
          argument.length ~/ 2,
      ];
      expect(
        staticInvocationCu(script, sizes, 1, 1),
        BigInt.from(row['static_cost'] as int),
        reason: row['name'] as String,
      );
    }
  });

  group(
    'Shared reference fee vectors (tools/lotus-v2-reference/vectors/fee_vectors.json)',
    () {
      final sharedFees = _readJson(
        'tools/lotus-v2-reference/vectors/fee_vectors.json',
      );
      if (sharedFees['schema'] != 'lotus/fee-vectors/11') {
        throw const FormatException('Expected fee vectors schema 11');
      }
      BigInt integer(Map<String, dynamic> row, String key) =>
          BigInt.parse('${row[key]}');
      FeeParameters rates(Map<String, dynamic> row) => FeeParameters(
        relayAtomsPerKcu: integer(row, 'rate_per_kcu'),
        floorAtomsPerKcu: integer(row, 'floor_rate_per_kcu'),
        dustLimitAtoms: integer(row, 'dust_limit_atoms'),
      );

      test('round-trips the shared payment vector inside a block frame', () {
        final row = (sharedFees['vectors'] as List)
            .cast<Map<String, dynamic>>()
            .singleWhere((row) => row['name'] == 'keyhash-payment-1in-2out');
        final transactionHex = row['transaction_hex'] as String;
        final raw = unhexLower(transactionHex, transactionHex.length ~/ 2);
        const offset = 141;
        final writer = V2Writer()
          ..raw(Uint8List(54))
          ..u64(BigInt.from(offset + raw.length))
          ..raw(Uint8List(72))
          ..u32(1)
          ..bytes(raw);
        final frame = LotusBlock.decode(writer.toBytes()).transactions.single;
        expect(frame.offset, offset);
        expect(frame.length, raw.length);
        expect(frame.transaction.encode(), raw);
      });

      test('transaction and relay fee vectors match', () {
        expect(sharedFees['vectors'], isNotEmpty);
        expect(sharedFees['fee_rule_vectors'], isNotEmpty);
        for (final row
            in (sharedFees['vectors'] as List).cast<Map<String, dynamic>>()) {
          final charges = (row['cost']['invocation_charges_cu'] as List).map(
            (charge) => BigInt.parse('$charge'),
          );
          final cost = transactionCost(
            (row['transaction_hex'] as String).length ~/ 2,
            charges,
          );
          expect(
            cost,
            integer(row['cost'] as Map<String, dynamic>, 'transaction_cost_cu'),
            reason: row['name'] as String,
          );
          final quote = relayFee(
            cost,
            row['token_outputs'] as int,
            row['coins_spent'] as int,
            row['coins_created'] as int,
            rates(row['inputs'] as Map<String, dynamic>),
          );
          expect(
            quote.minimumFeeAtoms,
            integer(row, 'relay_fee_atoms'),
            reason: row['name'] as String,
          );
        }
        for (final row
            in (sharedFees['fee_rule_vectors'] as List)
                .cast<Map<String, dynamic>>()) {
          final quote = relayFee(
            integer(row, 'transaction_cost_cu'),
            row['token_outputs'] as int,
            row['coins_spent'] as int,
            row['coins_created'] as int,
            rates(row),
          );
          expect(quote.minimumFeeAtoms, integer(row, 'fee_atoms'));
          expect(quote.tokenOutputBurnAtoms, integer(row, 'token_burn_atoms'));
          expect(quote.floorFeeAtoms, integer(row, 'floor_fee_atoms'));
          expect(
            quote.removalDiscountAtoms,
            integer(row, 'removal_discount_atoms'),
          );
        }
      });

      test('fee floor vectors match', () {
        expect(sharedFees['fee_floor_vectors'], isNotEmpty);
        for (final row
            in (sharedFees['fee_floor_vectors'] as List)
                .cast<Map<String, dynamic>>()) {
          final floor = feeFloor(
            integer(row, 'block_size_limit'),
            integer(row, 'subsidy'),
            integer(row, 'floor_base_per_kcu'),
            integer(row, 'block_cost_cu'),
          );
          expect(floor.numerator, integer(row, 'numerator'));
          expect(floor.denominator, integer(row, 'denominator'));
          expect(floor.ratePerKcu, integer(row, 'floor_rate_per_kcu'));
          for (final tx
              in (row['transactions'] as List).cast<Map<String, dynamic>>()) {
            expect(
              floor.fee(integer(tx, 'transaction_cost_cu')),
              integer(tx, 'floor_fee_atoms'),
            );
          }
        }
      });
    },
  );

  group(
    'P01 signing modes (FULL, OWN_INPUT_ALL_OUTPUTS, OWN_INPUT_ONE_OUTPUT, ABSTAIN)',
    () {
      late ContractArtifact wallet;
      late Uint8List secretKey;
      const chainId =
          '6666666666666666666666666666666666666666666666666666666666666666';

      setUpAll(() {
        final fixture = _readJson(
          'tools/lotus-compiler/fixtures/generic-payment-v2.json',
        );
        wallet = ContractArtifact.fromJson(
          fixture['artifact'] as Map<String, dynamic>,
        );
        secretKey = unhexLower(
          '0000000000000000000000000000000000000000000000000000000000000003',
          32,
        );
        // Sanity check that fixture pubkey verifies signatures from secret key 3.
        final msg = Uint8List(32);
        final sig = signSchnorrBip340(msg, secretKey, auxRand: Uint8List(32));
        expect(
          verifySchnorrBip340(
            sig,
            msg,
            unhexLower(fixture['publicTestKey'] as String, 32),
          ),
          isTrue,
        );
      });

      AssetOutput nativeCoin(BigInt value) => AssetOutput(
        flags: 0,
        value: value,
        branches: [wallet.policy.root],
        paths: const [
          [0],
        ],
      );

      SpendInput spendWallet(
        Object? sigMode,
        BigInt value, {
        int prevIndex = 0,
      }) => SpendInput(
        prevTxid:
            '1111111111111111111111111111111111111111111111111111111111111111',
        prevIndex: prevIndex,
        sequence: 0xffffffff,
        coin: nativeCoin(value),
        pathIndex: 0,
        witnesses: [
          SelectedWitness(
            artifact: wallet,
            methodName: 'spend',
            args: {'signature': sigMode},
          ),
        ],
      );

      final consensusFee = FeePolicy(
        parameters: testRates,
        maxFeeAtoms: BigInt.from(1000000),
      );

      test(
        'modes 00, 01, 02 produce distinct digests and 64/65-byte slots',
        () {
          final plan = prepareTransactionCall(
            TransactionIntent(
              chainId: chainId,
              fee: consensusFee,
              inputs: [
                spendWallet(
                  SigningMode.ownInputAllOutputs,
                  BigInt.from(100000),
                  prevIndex: 0,
                ),
                spendWallet(
                  SigningMode.ownInputOneOutput,
                  BigInt.from(50000),
                  prevIndex: 1,
                ),
                spendWallet(null, BigInt.from(10000), prevIndex: 2),
              ],
              outputs: [
                nativeCoin(BigInt.from(90000)),
                nativeCoin(BigInt.from(40000)),
                nativeCoin(BigInt.from(20000)),
              ],
            ),
          );

          expect(
            plan.requests.map((r) => (r.mode, r.signingMode)).toList(),
            equals([
              (1, SigningMode.ownInputAllOutputs),
              (2, SigningMode.ownInputOneOutput),
              (0, SigningMode.full),
            ]),
          );
          expect(plan.requests.map((r) => r.digest).toSet().length, equals(3));

          final aux = Uint8List(32);
          final sigs = {
            for (final r in plan.requests)
              r.key: signSchnorrBip340(
                unhexLower(r.digest, 32),
                secretKey,
                auxRand: aux,
              ),
          };
          final finalized = finalizeTransactionCall(plan, sigs);
          expect(finalized.wire.length, equals(plan.projectedFullBytes));
          final wireHex = hexLower(finalized.wire);
          expect(wireHex, contains('41${hexLower(sigs['0:0:signature']!)}01'));
          expect(wireHex, contains('41${hexLower(sigs['1:0:signature']!)}02'));
          expect(wireHex, contains('40${hexLower(sigs['2:0:signature']!)}'));

          // Passing 65 bytes to finalizeTransactionCall is rejected.
          final badSigs = Map<String, Uint8List>.of(sigs)
            ..['0:0:signature'] = Uint8List(65);
          expect(
            () => finalizeTransactionCall(plan, badSigs),
            throwsA(isA<ArgumentError>()),
          );
        },
      );

      test('mode 01 survives added inputs; mode 02 survives added outputs', () {
        final baseInputs = [
          spendWallet(
            SigningMode.ownInputAllOutputs,
            BigInt.from(100000),
            prevIndex: 0,
          ),
          spendWallet(
            SigningMode.ownInputOneOutput,
            BigInt.from(50000),
            prevIndex: 1,
          ),
        ];
        final a = prepareTransactionCall(
          TransactionIntent(
            chainId: chainId,
            fee: consensusFee,
            inputs: baseInputs,
            outputs: [
              nativeCoin(BigInt.from(90000)),
              nativeCoin(BigInt.from(40000)),
            ],
          ),
        );
        final b = prepareTransactionCall(
          TransactionIntent(
            chainId: chainId,
            fee: consensusFee,
            inputs: [
              ...baseInputs,
              spendWallet(null, BigInt.from(30000), prevIndex: 2),
            ],
            outputs: [
              nativeCoin(BigInt.from(90000)),
              nativeCoin(BigInt.from(40000)),
            ],
          ),
        );
        expect(b.requests[0].digest, equals(a.requests[0].digest));
        expect(b.requests[1].digest, equals(a.requests[1].digest));

        final c = prepareTransactionCall(
          TransactionIntent(
            chainId: chainId,
            fee: consensusFee,
            inputs: baseInputs,
            outputs: [
              nativeCoin(BigInt.from(90000)),
              nativeCoin(BigInt.from(40000)),
              nativeCoin(BigInt.from(5000)),
            ],
          ),
        );
        expect(c.requests[0].digest, isNot(equals(a.requests[0].digest)));
        expect(c.requests[1].digest, equals(a.requests[1].digest));
      });

      test('ABSTAIN leaves the slot empty and omits the signature request', () {
        final plan = prepareTransactionCall(
          TransactionIntent(
            chainId: chainId,
            fee: consensusFee,
            inputs: [spendWallet(SigningMode.abstain, BigInt.from(100000))],
            outputs: [nativeCoin(BigInt.from(90000))],
          ),
        );
        expect(plan.requests, isEmpty);
        final finalized = finalizeTransactionCall(plan, const {});
        expect(finalized.wire.length, equals(plan.projectedFullBytes));
        expect(hexLower(finalized.wire), isNot(contains('40${'00' * 64}')));
      });

      test(
        'rejects mode 02 without paired output and invalid signing mode',
        () {
          expect(
            () => prepareTransactionCall(
              TransactionIntent(
                chainId: chainId,
                fee: consensusFee,
                inputs: [
                  spendWallet(null, BigInt.from(100000), prevIndex: 0),
                  spendWallet(
                    SigningMode.ownInputOneOutput,
                    BigInt.from(10000),
                    prevIndex: 1,
                  ),
                ],
                outputs: [nativeCoin(BigInt.from(90000))],
              ),
            ),
            throwsA(
              isA<ArgumentError>().having(
                (e) => e.message,
                'message',
                contains('has no output 1'),
              ),
            ),
          );

          expect(
            () => prepareTransactionCall(
              TransactionIntent(
                chainId: chainId,
                fee: consensusFee,
                inputs: [spendWallet('SINGLE', BigInt.from(100000))],
                outputs: [nativeCoin(BigInt.from(90000))],
              ),
            ),
            throwsA(isA<ArgumentError>()),
          );
        },
      );
    },
  );

  group(
    'intent.change, estimateTransactionCuAndFee & simulateFeeAndAdjustChange',
    () {
      late ContractArtifact wallet;
      const chainId =
          '4444444444444444444444444444444444444444444444444444444444444444';

      setUpAll(() {
        final fixture = _readJson(
          'tools/lotus-compiler/fixtures/generic-payment-v2.json',
        );
        wallet = ContractArtifact.fromJson(
          fixture['artifact'] as Map<String, dynamic>,
        );
      });

      AssetOutput nativeOut(BigInt value) => AssetOutput(
        flags: 0,
        value: value,
        branches: [wallet.policy.root],
        paths: const [
          [0],
        ],
      );

      SpendInput spendIn(BigInt value) => SpendInput(
        prevTxid:
            '2121212121212121212121212121212121212121212121212121212121212121',
        prevIndex: 0,
        sequence: 0xffffffff,
        coin: nativeOut(value),
        pathIndex: 0,
        witnesses: [
          SelectedWitness(
            artifact: wallet,
            methodName: 'spend',
            args: const {'signature': null},
          ),
        ],
      );

      test('intent.change computes exact fee and places change output', () {
        final intent = TransactionIntent(
          chainId: chainId,
          fee: FeePolicy(parameters: testRates),
          inputs: [spendIn(BigInt.from(1000000))],
          outputs: [nativeOut(BigInt.from(50000))],
          change: TransactionChange(output: nativeOut(BigInt.zero)),
        );
        final estimate = estimateTransactionCuAndFee(intent);
        final plan = prepareTransactionCall(intent);
        expect(plan.changeIndex, equals(1));
        expect(plan.feeAtoms, equals(estimate.requiredFeeAtoms));
        expect(plan.requiredFeeAtoms, equals(estimate.requiredFeeAtoms));
        expect(
          plan.intent.outputs[1].value,
          equals(
            BigInt.from(1000000) - BigInt.from(50000) - plan.requiredFeeAtoms,
          ),
        );
      });

      test('intent.change drops dust change into fee', () {
        final probeIntent = TransactionIntent(
          chainId: chainId,
          fee: FeePolicy(parameters: testRates),
          inputs: [spendIn(BigInt.from(1000000))],
          outputs: [nativeOut(BigInt.from(50000))],
          change: TransactionChange(output: nativeOut(BigInt.zero)),
        );
        final withChangeFee = estimateTransactionCuAndFee(
          probeIntent,
        ).requiredFeeAtoms;
        // Leave remainder = withChangeFee + 100 (< 546 dust limit).
        final sendValue =
            BigInt.from(1000000) - withChangeFee - BigInt.from(100);
        final plan = prepareTransactionCall(
          TransactionIntent(
            chainId: chainId,
            fee: FeePolicy(parameters: testRates),
            inputs: [spendIn(BigInt.from(1000000))],
            outputs: [nativeOut(sendValue)],
            change: TransactionChange(output: nativeOut(BigInt.zero)),
          ),
        );
        expect(plan.changeIndex, isNull);
        expect(plan.intent.outputs, hasLength(1));
        expect(plan.feeAtoms, equals(BigInt.from(1000000) - sendValue));
      });

      test('simulateFeeAndAdjustChange adjusts change and rejects dust', () {
        final sim = simulateFeeAndAdjustChange(
          TransactionIntent(
            chainId: chainId,
            fee: FeePolicy(parameters: testRates),
            inputs: [spendIn(BigInt.from(1000000))],
            outputs: [
              nativeOut(BigInt.from(50000)),
              nativeOut(BigInt.from(1000)),
            ],
          ),
        );
        expect(sim.changeOutputIndex, equals(1));
        expect(sim.feeAtoms, equals(sim.requiredFeeAtoms));
        expect(
          sim.changeValue,
          equals(
            BigInt.from(1000000) - BigInt.from(50000) - sim.requiredFeeAtoms,
          ),
        );
        expect(sim.adjustedOutputs[1].value, equals(sim.changeValue));

        // Rejects when resulting change is below dust limit.
        final tooLargeSend =
            BigInt.from(1000000) - sim.requiredFeeAtoms - BigInt.from(100);
        expect(
          () => simulateFeeAndAdjustChange(
            TransactionIntent(
              chainId: chainId,
              fee: FeePolicy(parameters: testRates),
              inputs: [spendIn(BigInt.from(1000000))],
              outputs: [nativeOut(tooLargeSend), nativeOut(BigInt.from(1000))],
            ),
          ),
          throwsA(
            isA<ArgumentError>().having(
              (e) => e.message,
              'message',
              contains('below the dust limit'),
            ),
          ),
        );
      });
    },
  );

  group(
    'Validation bounds (C06, C14, C16a, duplicates, contractSpendIntent)',
    () {
      late ContractArtifact wallet;
      const chainId =
          '4444444444444444444444444444444444444444444444444444444444444444';

      setUpAll(() {
        final fixture = _readJson(
          'tools/lotus-compiler/fixtures/generic-payment-v2.json',
        );
        wallet = ContractArtifact.fromJson(
          fixture['artifact'] as Map<String, dynamic>,
        );
      });

      AssetOutput nativeOut(BigInt value) => AssetOutput(
        flags: 0,
        value: value,
        branches: [wallet.policy.root],
        paths: const [
          [0],
        ],
      );

      test('checks input and output totals separately for each asset', () {
        final half = maxMoney ~/ BigInt.two;
        final fee = BigInt.from(10000);
        final tokenA = 'ab' * 32;
        final tokenB = 'cd' * 32;
        AssetOutput tokenOut(String id, BigInt value, {bool burn = false}) =>
            AssetOutput(
              flags: burn ? 3 : 1,
              value: value,
              tokenId: id,
              branches: [wallet.policy.root],
              paths: burn
                  ? const []
                  : const [
                      [0],
                    ],
            );
        TransactionPlan prepare(
          List<AssetOutput> inputs,
          List<AssetOutput> outputs,
        ) => prepareTransactionCall(
          TransactionIntent(
            chainId: chainId,
            fee: FeePolicy(parameters: testRates, maxFeeAtoms: fee),
            inputs: [
              for (var index = 0; index < inputs.length; index++)
                SpendInput(
                  prevTxid: '11' * 32,
                  prevIndex: index,
                  coin: inputs[index],
                  witnesses: [
                    SelectedWitness(
                      artifact: wallet,
                      methodName: 'spend',
                      args: const {'signature': null},
                    ),
                  ],
                ),
            ],
            outputs: outputs,
          ),
        );

        final inputs = [
          nativeOut(half),
          nativeOut(half),
          tokenOut(tokenA, half),
          tokenOut(tokenA, half),
          tokenOut(tokenB, maxMoney),
        ];
        final outputs = [
          nativeOut(maxMoney - fee),
          tokenOut(tokenA, half),
          tokenOut(tokenA, half, burn: true),
          tokenOut(tokenB, maxMoney),
        ];
        expect(prepare(inputs, outputs).feeAtoms, fee);

        Matcher outsideRange(String total) => throwsA(
          isA<ArgumentError>().having(
            (error) => error.message,
            'message',
            contains('$total '),
          ),
        );
        expect(
          () => prepare([...inputs, nativeOut(BigInt.one)], outputs),
          outsideRange('native input total'),
        );
        expect(
          () => prepare(inputs, [
            nativeOut(maxMoney),
            AssetOutput(
              flags: 2,
              value: BigInt.one,
              branches: [wallet.policy.root],
              paths: const [],
            ),
            ...outputs.skip(1),
          ]),
          outsideRange('native output total'),
        );
        expect(
          () => prepare([...inputs, tokenOut(tokenA, BigInt.one)], outputs),
          outsideRange('input total for token $tokenA'),
        );
        expect(
          () => prepare(inputs, [
            ...outputs,
            tokenOut(tokenA, BigInt.one, burn: true),
          ]),
          outsideRange('output total for token $tokenA'),
        );
      });

      test(
        'rejects MoneyRange overflow (> 2^62), duplicate outpoints, dust, and bad lock',
        () {
          final overMoney = (BigInt.one << 62) + BigInt.one;
          final fee = FeePolicy(
            parameters: testRates,
            maxFeeAtoms: BigInt.from(1000000),
          );

          // MoneyRange overflow
          expect(
            () => prepareTransactionCall(
              TransactionIntent(
                chainId: chainId,
                fee: fee,
                inputs: [
                  SpendInput(
                    prevTxid: '11' * 32,
                    prevIndex: 0,
                    coin: nativeOut(overMoney),
                    witnesses: [
                      SelectedWitness(
                        artifact: wallet,
                        methodName: 'spend',
                        args: const {'signature': null},
                      ),
                    ],
                  ),
                ],
                outputs: [nativeOut(BigInt.from(1000))],
              ),
            ),
            throwsA(
              isA<ArgumentError>().having(
                (e) => e.message,
                'message',
                contains('MoneyRange'),
              ),
            ),
          );

          // Duplicate outpoint
          final spend = SpendInput(
            prevTxid: '11' * 32,
            prevIndex: 0,
            coin: nativeOut(BigInt.from(10000)),
            witnesses: [
              SelectedWitness(
                artifact: wallet,
                methodName: 'spend',
                args: const {'signature': null},
              ),
            ],
          );
          expect(
            () => prepareTransactionCall(
              TransactionIntent(
                chainId: chainId,
                fee: fee,
                inputs: [spend, spend],
                outputs: [nativeOut(BigInt.from(10000))],
              ),
            ),
            throwsA(
              isA<ArgumentError>().having(
                (e) => e.message,
                'message',
                contains('duplicate input outpoint'),
              ),
            ),
          );

          // Dust output
          expect(
            () => prepareTransactionCall(
              TransactionIntent(
                chainId: chainId,
                fee: fee,
                inputs: [spend],
                outputs: [nativeOut(BigInt.from(100))],
              ),
            ),
            throwsA(
              isA<ArgumentError>().having(
                (e) => e.message,
                'message',
                contains('dust limit'),
              ),
            ),
          );

          // Invalid P01 lock (kind 3)
          expect(
            () => prepareTransactionCall(
              TransactionIntent(
                chainId: chainId,
                lock: BigInt.from(3),
                fee: fee,
                inputs: [spend],
                outputs: [nativeOut(BigInt.from(5000))],
              ),
            ),
            throwsA(
              isA<ArgumentError>().having(
                (e) => e.message,
                'message',
                contains('invalid P01 lock'),
              ),
            ),
          );
        },
      );

      test('contractSpendIntent and planInvokes work end-to-end', () {
        final intent = contractSpendIntent(
          wallet,
          'spend',
          ContractSpendContext(
            chainId: chainId,
            prevTxid: '11' * 32,
            prevIndex: 0,
            coin: nativeOut(BigInt.from(100000)),
            outputs: [nativeOut(BigInt.from(50000))],
            change: TransactionChange(output: nativeOut(BigInt.zero)),
            fee: FeePolicy(parameters: testRates),
          ),
          const {'signature': null},
        );
        final plan = prepareTransactionCall(intent);
        expect(planInvokes(plan, wallet, 'spend'), isTrue);
        expect(planInvokes(plan, wallet, 'other'), isFalse);
        expect(plan.changeIndex, equals(1));
      });
    },
  );

  group('GiftClaim template instantiation and runtime parity', () {
    Map<String, dynamic> loadGiftFixture(String filename) {
      final repoFixture = File(
        '${_repoRoot()}/tools/lotus-compiler/fixtures/$filename',
      );
      final dartFixture = File(
        '${_repoRoot()}/sdk/dart/test/fixtures/$filename',
      );
      final dartText = dartFixture.readAsStringSync();
      if (repoFixture.existsSync()) {
        expect(
          dartText,
          equals(repoFixture.readAsStringSync()),
          reason: '$filename matches canonical tools/lotus-compiler/fixtures',
        );
      }
      return jsonDecode(dartText) as Map<String, dynamic>;
    }

    Map<String, dynamic> loadTemplate(LotusCommitmentDomain commitments) =>
        commitments == LotusCommitmentDomain.reset
        ? _readJson('sdk/dart/test/fixtures/gift-claim-reset-template.json')
        : loadGiftFixture('gift-claim-template.json');

    Map<String, dynamic> loadRuntime(LotusCommitmentDomain commitments) =>
        commitments == LotusCommitmentDomain.reset
        ? _readJson('tools/lotus-compiler/test/fixtures/reset-gift-claim.json')
        : loadGiftFixture('gift-claim-runtime.json');

    test(
      'instantiateContractArtifact matches TS/Python for instance & secondInstance',
      () {
        for (final commitments in LotusCommitmentDomain.values) {
          final template = ContractArtifact.fromJson(
            loadTemplate(commitments),
            commitments: commitments,
          );
          final runtimeJson = loadRuntime(commitments);
          assertContractArtifact(template);
          if (commitments == LotusCommitmentDomain.reset) {
            expect(template.policy.root, runtimeJson['templateRoot']);
          }

          for (final key in const ['instance', 'secondInstance']) {
            final instJson = runtimeJson[key] as Map<String, dynamic>;
            final bindings = Map<String, Object?>.from(
              instJson['bindings'] as Map<String, dynamic>,
            );
            final instantiated = instantiateContractArtifact(
              template,
              bindings,
            );
            final roundTrip = ContractArtifact.fromJson(
              instantiated.toJson(),
              commitments: commitments,
            );
            assertContractArtifact(roundTrip);
            expect(
              roundTrip.policy.root,
              equals(instJson['policyRoot']),
              reason: '$key policyRoot',
            );

            final wantMethods = instJson['methods'] as List<dynamic>;
            expect(roundTrip.methods, hasLength(wantMethods.length));
            for (var i = 0; i < wantMethods.length; i++) {
              final want = wantMethods[i] as Map<String, dynamic>;
              final got = roundTrip.methods[i];
              expect(got.name, equals(want['name']));
              expect(got.scriptHex, equals(want['scriptHex']));
              expect(got.leaf, equals(want['leaf']));
              expect(got.proof, equals(want['proof']));
              expect(got.root, equals(want['root']));
            }
          }
        }

        // Rejects missing / unexpected bindings and invalid BIP340 pubkey.
        final template = ContractArtifact.fromJson(
          loadTemplate(LotusCommitmentDomain.reset),
        );
        expect(
          () => instantiateContractArtifact(template, const {
            'claim_key':
                '774ae7f858a9411e5ef4246b70c65aac5649980be5c17891bbec17895da008cb',
          }),
          throwsA(isA<ArgumentError>()),
        );
        expect(
          () => instantiateContractArtifact(template, const {
            'claim_key':
                'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
            'refund_key':
                '421f5fc9a21065445c96fdb91c0c1e2f2431741c72713b4b99ddcb316f31e9fc',
            'refund_height': '850000',
          }),
          throwsA(isA<ArgumentError>()),
        );
      },
    );

    test('claim and refund match the reset fixture exactly', () {
      void verifyDomain(LotusCommitmentDomain commitments) {
        final template = ContractArtifact.fromJson(
          loadTemplate(commitments),
          commitments: commitments,
        );
        final runtimeJson = loadRuntime(commitments);
        // The same flow signed under the retired tags.
        final otherRuntime = _readJson(
          'sdk/dart/test/fixtures/gift-claim-retired-runtime.json',
        );
        final instJson = runtimeJson['instance'] as Map<String, dynamic>;
        final giftArtifact = template.instantiate(
          Map<String, Object?>.from(
            instJson['bindings'] as Map<String, dynamic>,
          ),
        );

        final chainId = runtimeJson['chainId'] as String;
        final rates = runtimeJson['feeParameters'] as Map<String, dynamic>;
        BigInt rate(String field) => BigInt.parse(rates[field] as String);
        final feePolicy = FeePolicy(
          parameters: FeeParameters(
            relayAtomsPerKcu: rate('relayAtomsPerKcu'),
            floorAtomsPerKcu: rate('floorAtomsPerKcu'),
            dustLimitAtoms: rate('dustLimitAtoms'),
          ),
        );

        void verifyFlow(String methodName, Map<String, dynamic> vec) {
          final giftValue = BigInt.parse(vec['giftValueAtoms'] as String);
          final recipientRoot = vec['recipientBranchRoot'] as String;
          final lock = BigInt.parse(vec['lock'] as String);
          if (methodName == 'refund') {
            expect(
              lock,
              equals(encodeP01HeightLock((vec['refundHeight'] as num).toInt())),
            );
          }

          final coin = AssetOutput(
            flags: 0,
            value: giftValue,
            branches: [giftArtifact.policy.root],
            paths: const [
              [0],
            ],
          );

          TransactionIntent intentFor(LotusCommitmentDomain domain) =>
              contractSpendIntent(
                giftArtifact,
                methodName,
                ContractSpendContext(
                  commitments: domain,
                  chainId: chainId,
                  prevTxid: vec['prevTxid'] as String,
                  prevIndex: (vec['prevIndex'] as num).toInt(),
                  sequence: (vec['sequence'] as num).toInt(),
                  coin: coin,
                  outputs: const [],
                  change: TransactionChange(
                    output: AssetOutput(
                      flags: 0,
                      value: BigInt.zero,
                      branches: [recipientRoot],
                      paths: const [
                        [0],
                      ],
                    ),
                  ),
                  lock: lock,
                  fee: feePolicy,
                ),
                const {'signature': null},
              );

          final intent = intentFor(commitments);
          final plan = prepareTransactionCall(intent);
          final wantFeeReq = vec['feeRequirement'] as Map<String, dynamic>;
          expect(
            estimateTransactionCuAndFee(intent).requiredFeeAtoms,
            equals(plan.requiredFeeAtoms),
          );
          expect(
            simulateFeeAndAdjustChange(plan.intent).feeAtoms,
            equals(plan.feeAtoms),
          );
          expect(plan.projectedFullBytes, equals(vec['projectedFullBytes']));
          expect(
            plan.feeAtoms,
            equals(BigInt.parse(vec['feeAtoms'] as String)),
          );
          expect(
            plan.minimumFeeAtoms,
            equals(BigInt.parse(vec['minimumFeeAtoms'] as String)),
          );
          expect(
            plan.requiredFeeAtoms,
            equals(BigInt.parse(vec['requiredFeeAtoms'] as String)),
          );
          expect(
            plan.maxFeeAtoms,
            equals(BigInt.parse(vec['maxFeeAtoms'] as String)),
          );
          expect(
            plan.intent.outputs.single.value,
            equals(BigInt.parse(vec['outputValueAtoms'] as String)),
          );
          expect(
            plan.feeRequirement.transactionCostCu,
            equals(BigInt.parse(wantFeeReq['transactionCostCu'] as String)),
          );
          expect(
            hexLower(plan.unsignedWire),
            equals(vec['unsignedWireHex']),
            reason: '$methodName unsignedWireHex',
          );

          final wantReq = vec['request'] as Map<String, dynamic>;
          expect(plan.requests, hasLength(1));
          final req = plan.requests.single;
          expect(req.key, equals(wantReq['key']));
          expect(req.digest, equals(wantReq['digest']));
          expect(req.leaf, equals(wantReq['leaf']));
          expect(
            req.feeAtoms,
            equals(BigInt.parse(wantReq['feeAtoms'] as String)),
          );

          final sig = unhexLower(vec['signatureHex'] as String, 64);
          final bindings = instJson['bindings'] as Map<String, dynamic>;
          final pubKey = unhexLower(
            bindings['${methodName}_key'] as String,
            32,
          );
          expect(
            verifySchnorrBip340(sig, unhexLower(req.digest, 32), pubKey),
            isTrue,
          );
          final otherRequest = otherRuntime[methodName]['request'] as Map;
          expect(
            verifySchnorrBip340(
              sig,
              unhexLower(otherRequest['digest'] as String, 32),
              pubKey,
            ),
            isFalse,
          );
          final finalized = finalizeTransactionCall(plan, {req.key: sig});
          expect(finalized.txid, equals(vec['txid']));
          expect(finalized.txhash, equals(vec['txhash']));
          expect(
            hexLower(finalized.wire),
            equals(vec['wireHex']),
            reason: '$methodName wireHex',
          );
        }

        verifyFlow('claim', runtimeJson['claim'] as Map<String, dynamic>);
        verifyFlow('refund', runtimeJson['refund'] as Map<String, dynamic>);
      }

      verifyDomain(LotusCommitmentDomain.reset);
    });

    test('reset contract plans enforce staged output topology', () {
      const commitments = LotusCommitmentDomain.reset;
      final fixture = loadRuntime(commitments);
      final instance = fixture['instance'] as Map<String, dynamic>;
      final artifact = ContractArtifact.fromJson(
        loadTemplate(commitments),
        commitments: commitments,
      ).instantiate(Map<String, Object?>.from(instance['bindings'] as Map));
      final feeParameters = fixture['feeParameters'] as Map<String, dynamic>;
      BigInt rate(String field) => BigInt.parse(feeParameters[field] as String);

      final roots = [artifact.policy.root, '11' * 32, '22' * 32, '33' * 32];
      const paths = [
        [0],
        [0, 1],
        [0, 2],
        [0, 3],
        [1],
        [1, 2],
      ];
      final destination = AssetOutput(
        flags: 0,
        value: BigInt.from(100000),
        branches: roots,
        paths: paths,
      );
      final coin = destination.copyWith(
        value: BigInt.from(200000),
        branches: [artifact.policy.root],
        paths: [
          [0],
        ],
      );
      TransactionPlan prepare(AssetOutput output, {AssetOutput? spending}) =>
          prepareTransactionCall(
            contractSpendIntent(
              artifact,
              'claim',
              ContractSpendContext(
                commitments: commitments,
                chainId: fixture['chainId'] as String,
                prevTxid: 'dd' * 32,
                prevIndex: 0,
                coin: spending ?? coin,
                outputs: [output],
                fee: FeePolicy(
                  parameters: FeeParameters(
                    relayAtomsPerKcu: rate('relayAtomsPerKcu'),
                    floorAtomsPerKcu: rate('floorAtomsPerKcu'),
                    dustLimitAtoms: rate('dustLimitAtoms'),
                  ),
                  maxFeeAtoms: BigInt.from(100000),
                ),
              ),
              const {'signature': null},
            ),
          );

      expect(prepare(destination).requests, hasLength(1));
      expect(
        () => prepare(destination.copyWith(branches: [...roots, '44' * 32])),
        throwsArgumentError,
      );
      expect(
        () => prepare(
          destination.copyWith(
            paths: [
              ...paths,
              [2],
            ],
          ),
        ),
        throwsArgumentError,
      );
      expect(
        () => prepare(
          destination,
          spending: coin.copyWith(branches: [...roots, '44' * 32]),
        ),
        throwsArgumentError,
      );
    });

    test('refuses GiftClaim templates built with the retired tags', () {
      const reset = LotusCommitmentDomain.reset;
      final bindings = Map<String, Object?>.from(
        loadRuntime(reset)['instance']['bindings'] as Map<String, dynamic>,
      );
      expect(
        ContractArtifact.fromJson(loadTemplate(reset)).instantiate(bindings),
        isA<ContractArtifact>(),
      );
      expect(
        () => ContractArtifact.fromJson(
          _readJson('sdk/dart/test/fixtures/gift-claim-retired-template.json'),
        ).instantiate(bindings),
        throwsArgumentError,
      );
    });
  });

  group('Read inputs (flags = 5) in transaction_runtime and fees', () {
    late ContractArtifact wallet;
    late Uint8List secretKey;
    final nodeChainId = hexLower(
      Uint8List.fromList(List.generate(32, (i) => i)),
    );
    final read1 = ReadInput(prevTxid: '22' * 32, prevIndex: 1);
    final read2 = ReadInput(prevTxid: '33' * 32, prevIndex: 2);

    setUpAll(() {
      final fixture = _readJson(
        'tools/lotus-compiler/fixtures/generic-payment-v2.json',
      );
      wallet = ContractArtifact.fromJson(
        fixture['artifact'] as Map<String, dynamic>,
      );
      secretKey = unhexLower(
        '0000000000000000000000000000000000000000000000000000000000000003',
        32,
      );
    });

    AssetOutput nativeOut(BigInt value, {String? root}) => AssetOutput(
      flags: 0,
      value: value,
      branches: [root ?? wallet.policy.root],
      paths: const [
        [0],
      ],
    );

    SpendInput spendWallet(
      Object? sigMode,
      BigInt value, {
      String? prevTxid,
      int prevIndex = 0,
    }) => SpendInput(
      prevTxid: prevTxid ?? ('11' * 32),
      prevIndex: prevIndex,
      sequence: 0xffffffff,
      coin: nativeOut(value),
      pathIndex: 0,
      witnesses: [
        SelectedWitness(
          artifact: wallet,
          methodName: 'spend',
          args: {'signature': sigMode},
        ),
      ],
    );

    test('readInputBytes and encodeReadInput produce exact 41 wire bytes', () {
      expect(readInputBytes, equals(41));
      final encoded1 = encodeReadInput(read1);
      final encoded2 = encodeReadInput(read2);
      expect(encoded1, hasLength(readInputBytes));
      expect(hexLower(encoded1), equals('${'22' * 32}01000000ffffffff05'));
      expect(hexLower(encoded2), equals('${'33' * 32}02000000ffffffff05'));
      expect(
        encoded1,
        equals(
          LotusReadInput(txid: unhexLower('22' * 32, 32), index: 1).encode(),
        ),
      );
      expect(
        () => encodeReadInput(ReadInput(prevTxid: 'AA' * 32, prevIndex: 0)),
        throwsArgumentError,
      );
      expect(
        () => encodeReadInput(const ReadInput(prevTxid: '22', prevIndex: 0)),
        throwsArgumentError,
      );
      expect(
        () => encodeReadInput(ReadInput(prevTxid: '22' * 32, prevIndex: -1)),
        throwsArgumentError,
      );
      expect(
        () => encodeReadInput(
          ReadInput(prevTxid: '22' * 32, prevIndex: 0x100000000),
        ),
        throwsArgumentError,
      );
    });

    test('matches exact node read-input vector wire, txid, and txhash', () {
      final leaf = hexLower(branchLeaf(Uint8List.fromList(const [0x4e])));
      final alwaysTrue = ContractArtifact(
        schema: contractArtifactSchema,
        target: contractRuntimeProfile,
        contract: 'AlwaysTrue',
        constructorParams: const [],
        bindings: const [],
        methods: [
          ContractMethod(
            name: 'ok',
            args: const [],
            scriptHex: '4e',
            leaf: leaf,
            proof: const [],
            root: leaf,
          ),
        ],
        policy: ContractPolicy(
          branches: [leaf],
          paths: const [
            [0],
          ],
          root: leaf,
          treeRecipe: supportedTreeRecipe,
        ),
      );
      assertContractArtifact(alwaysTrue);

      final intent = TransactionIntent(
        chainId: nodeChainId,
        fee: FeePolicy(
          parameters: testRates,
          maxFeeAtoms: BigInt.from(1000000),
        ),
        inputs: [
          SpendInput(
            prevTxid: '11' * 32,
            prevIndex: 0,
            sequence: 0xffffffff,
            coin: nativeOut(BigInt.from(2000), root: leaf),
            pathIndex: 0,
            witnesses: [
              SelectedWitness(
                artifact: alwaysTrue,
                methodName: 'ok',
                args: const {},
              ),
            ],
          ),
        ],
        reads: [read1, read2],
        outputs: [nativeOut(BigInt.from(1000), root: leaf)],
      );
      final plan = prepareTransactionCall(intent);
      final finalized = finalizeTransactionCall(plan, const {});
      expect(
        finalized.txid,
        equals(
          '73cf20d92415fc0f48c34deec623c6008a6a9602172c4ae896b890e35dca5fc7',
        ),
      );
      expect(
        finalized.txhash,
        equals(
          '5ee318d87056d9e81e3ba5f821634c6356e179c39e3b98c00be31bd57e390abc',
        ),
      );
      final decoded = V2Transaction.decode(finalized.wire);
      expect(decoded.inputs, hasLength(1));
      expect(decoded.reads, hasLength(2));
      expect(
        hexLower(decoded.identities(unhexLower(nodeChainId, 32)).readsRoot!),
        equals(
          '3da5ae603c55a50b917c1180905d7a76a8989a29a26c612eaade38f6e59fb37d',
        ),
      );
    });

    test('matches transaction.dart and sighash.dart across modes 00, 01, 02', () {
      final feePolicy = FeePolicy(
        parameters: testRates,
        maxFeeAtoms: BigInt.from(1000000),
      );
      final coin = nativeOut(BigInt.from(100000));
      final v2Coin = V2Output.decode(encodeAssetOutput(coin));
      final chainBytes = unhexLower(nodeChainId, 32);

      for (final entry in const [
        (SigningMode.full, V2SigMode.full),
        (SigningMode.ownInputAllOutputs, V2SigMode.ownInputAllOutputs),
        (SigningMode.ownInputOneOutput, V2SigMode.ownInputOneOutput),
      ]) {
        final intent = TransactionIntent(
          chainId: nodeChainId,
          fee: feePolicy,
          inputs: [spendWallet(entry.$1, BigInt.from(100000))],
          reads: [read1, read2],
          outputs: [nativeOut(BigInt.from(90000))],
        );
        final plan = prepareTransactionCall(intent);
        final req = plan.requests.single;
        final sig = signSchnorrBip340(
          unhexLower(req.digest, 32),
          secretKey,
          auxRand: Uint8List(32),
        );
        final finalized = finalizeTransactionCall(plan, {req.key: sig});
        final decoded = V2Transaction.decode(finalized.wire);
        expect(decoded.inputs, hasLength(1));
        expect(decoded.reads, hasLength(2));
        expect(hexLower(decoded.reads[0].txid), equals(read1.prevTxid));
        expect(decoded.reads[0].index, equals(read1.prevIndex));
        expect(hexLower(decoded.reads[1].txid), equals(read2.prevTxid));
        expect(decoded.reads[1].index, equals(read2.prevIndex));

        final ids = decoded.identities(chainBytes);
        expect(hexLower(ids.txid), equals(finalized.txid));
        expect(hexLower(ids.txhash), equals(finalized.txhash));
        expect(ids.readsRoot, isNotNull);

        final expectedDigest = v2SignatureMessage(
          tx: decoded,
          chainId: chainBytes,
          coins: [v2Coin],
          inputIndex: 0,
          witnessIndex: 0,
          mode: entry.$2,
        );
        expect(req.digest, equals(hexLower(expectedDigest)));

        // Dropping a read changes the digest in every mode (including 01 & 02).
        final fewer = prepareTransactionCall(
          TransactionIntent(
            chainId: nodeChainId,
            fee: feePolicy,
            inputs: [spendWallet(entry.$1, BigInt.from(100000))],
            reads: [read2],
            outputs: [nativeOut(BigInt.from(90000))],
          ),
        );
        expect(fewer.requests.single.digest, isNot(equals(req.digest)));
      }

      // Empty reads list produces the exact same plan as omitted reads.
      final omitted = prepareTransactionCall(
        TransactionIntent(
          chainId: nodeChainId,
          fee: feePolicy,
          inputs: [
            spendWallet(SigningMode.ownInputAllOutputs, BigInt.from(100000)),
          ],
          outputs: [nativeOut(BigInt.from(90000))],
        ),
      );
      final explicitEmpty = prepareTransactionCall(
        TransactionIntent(
          chainId: nodeChainId,
          fee: feePolicy,
          inputs: [
            spendWallet(SigningMode.ownInputAllOutputs, BigInt.from(100000)),
          ],
          reads: const [],
          outputs: [nativeOut(BigInt.from(90000))],
        ),
      );
      expect(explicitEmpty.txid, equals(omitted.txid));
      expect(explicitEmpty.unsignedWire, equals(omitted.unsignedWire));
      expect(
        explicitEmpty.requests.single.digest,
        equals(omitted.requests.single.digest),
      );
    });

    test(
      'reads add 41 wire bytes (82 cu) each with zero script CU and no dust removal credit',
      () {
        final feePolicy = FeePolicy(
          parameters: FeeParameters(
            relayAtomsPerKcu: BigInt.from(1000),
            floorAtomsPerKcu: BigInt.from(100),
            dustLimitAtoms: BigInt.from(546),
          ),
        );
        TransactionIntent makeIntent(List<ReadInput> reads) =>
            TransactionIntent(
              chainId: nodeChainId,
              fee: feePolicy,
              inputs: [
                spendWallet(null, BigInt.from(100000), prevIndex: 0),
                spendWallet(null, BigInt.from(50000), prevIndex: 1),
              ],
              reads: reads,
              outputs: [nativeOut(BigInt.from(90000))],
            );

        final without = estimateTransactionCuAndFee(makeIntent(const []));
        final withOne = estimateTransactionCuAndFee(makeIntent([read1]));
        final withTwo = estimateTransactionCuAndFee(makeIntent([read1, read2]));

        expect(withOne.wireBytes - without.wireBytes, equals(readInputBytes));
        expect(
          withTwo.wireBytes - without.wireBytes,
          equals(2 * readInputBytes),
        );
        expect(
          withOne.transactionCostCu - without.transactionCostCu,
          equals(BigInt.from(82)),
        );
        expect(
          withTwo.transactionCostCu - without.transactionCostCu,
          equals(BigInt.from(164)),
        );
        // 2 spends -> 1 output gives a 1-coin removal discount; reads add none.
        expect(
          withTwo.relay.removalDiscountAtoms,
          equals(without.relay.removalDiscountAtoms),
        );
        expect(withTwo.relay.removalDiscountAtoms, equals(BigInt.from(546)));
      },
    );

    test(
      'preserves reads across change planning, estimation, and fee simulation',
      () {
        final feePolicy = FeePolicy(parameters: testRates);
        final baseWithChange = TransactionIntent(
          chainId: nodeChainId,
          fee: feePolicy,
          inputs: [spendWallet(null, BigInt.from(1000000))],
          outputs: [nativeOut(BigInt.from(50000))],
          change: TransactionChange(output: nativeOut(BigInt.zero)),
        );
        final withReadsChange = TransactionIntent(
          chainId: nodeChainId,
          fee: feePolicy,
          inputs: [spendWallet(null, BigInt.from(1000000))],
          reads: [read1, read2],
          outputs: [nativeOut(BigInt.from(50000))],
          change: TransactionChange(output: nativeOut(BigInt.zero)),
        );

        final estBase = estimateTransactionCuAndFee(baseWithChange);
        final estReads = estimateTransactionCuAndFee(withReadsChange);
        expect(estReads.wireBytes - estBase.wireBytes, equals(82));

        final plan = prepareTransactionCall(withReadsChange);
        expect(plan.changeIndex, equals(1));
        expect(plan.intent.reads, equals([read1, read2]));
        expect(plan.projectedFullBytes, equals(estReads.wireBytes));
        expect(plan.feeAtoms, equals(estReads.requiredFeeAtoms));
        final sig = signSchnorrBip340(
          unhexLower(plan.requests.single.digest, 32),
          secretKey,
          auxRand: Uint8List(32),
        );
        final finalized = finalizeTransactionCall(plan, {
          plan.requests.single.key: sig,
        });
        expect(V2Transaction.decode(finalized.wire).reads, hasLength(2));

        // Dust change dropped: reads must still be preserved on the fallback plan.
        final dustSend =
            BigInt.from(1000000) - estReads.requiredFeeAtoms - BigInt.from(100);
        final droppedPlan = prepareTransactionCall(
          TransactionIntent(
            chainId: nodeChainId,
            fee: feePolicy,
            inputs: [spendWallet(null, BigInt.from(1000000))],
            reads: [read1],
            outputs: [nativeOut(dustSend)],
            change: TransactionChange(output: nativeOut(BigInt.zero)),
          ),
        );
        expect(droppedPlan.changeIndex, isNull);
        expect(droppedPlan.intent.reads, equals([read1]));

        // simulateFeeAndAdjustChange preserves reads too.
        final sim = simulateFeeAndAdjustChange(
          TransactionIntent(
            chainId: nodeChainId,
            fee: feePolicy,
            inputs: [spendWallet(null, BigInt.from(1000000))],
            reads: [read1, read2],
            outputs: [
              nativeOut(BigInt.from(50000)),
              nativeOut(BigInt.from(1000)),
            ],
          ),
        );
        expect(sim.adjustedIntent.reads, equals([read1, read2]));
        expect(sim.estimate.wireBytes, equals(estReads.wireBytes));
        expect(sim.feeAtoms, equals(estReads.requiredFeeAtoms));
      },
    );

    test(
      'rejects duplicate outpoints (read+read, spend+read, mint+read) and >256 total inputs+reads',
      () {
        final feePolicy = FeePolicy(
          parameters: testRates,
          maxFeeAtoms: BigInt.from(1000000),
        );

        // read + read duplicate
        expect(
          () => prepareTransactionCall(
            TransactionIntent(
              chainId: nodeChainId,
              fee: feePolicy,
              inputs: [spendWallet(null, BigInt.from(100000))],
              reads: [read1, read1],
              outputs: [nativeOut(BigInt.from(90000))],
            ),
          ),
          throwsA(
            isA<ArgumentError>().having(
              (e) => e.message,
              'message',
              contains('duplicate input outpoint'),
            ),
          ),
        );

        // spend + read duplicate
        expect(
          () => prepareTransactionCall(
            TransactionIntent(
              chainId: nodeChainId,
              fee: feePolicy,
              inputs: [spendWallet(null, BigInt.from(100000))],
              reads: [ReadInput(prevTxid: '11' * 32, prevIndex: 0)],
              outputs: [nativeOut(BigInt.from(90000))],
            ),
          ),
          throwsA(
            isA<ArgumentError>().having(
              (e) => e.message,
              'message',
              contains('duplicate input outpoint'),
            ),
          ),
        );

        // mint + read duplicate (tokenId:0)
        final tokenFixture = _readJson(
          'tools/lotus-compiler/fixtures/fungible-token-v2.json',
        );
        final tokenArts = tokenFixture['artifacts'] as Map<String, dynamic>;
        final mintArt = ContractArtifact.fromJson(
          tokenArts['FungibleToken'] as Map<String, dynamic>,
        );
        final rulesArt = ContractArtifact.fromJson(
          tokenArts['FungibleRules'] as Map<String, dynamic>,
        );
        final tokenId = mintArt.policy.root;
        expect(
          () => prepareTransactionCall(
            TransactionIntent(
              chainId: nodeChainId,
              fee: feePolicy,
              inputs: [
                spendWallet(null, BigInt.from(100000)),
                MintInput(
                  artifact: mintArt,
                  methodName: 'issue',
                  args: const {'signature': null},
                ),
              ],
              reads: [ReadInput(prevTxid: tokenId, prevIndex: 0)],
              outputs: [
                AssetOutput(
                  flags: 1,
                  value: BigInt.from(100),
                  tokenId: tokenId,
                  branches: [wallet.policy.root, rulesArt.policy.root],
                  paths: const [
                    [0, 1],
                  ],
                ),
                nativeOut(BigInt.from(90000)),
              ],
            ),
          ),
          throwsA(
            isA<ArgumentError>().having(
              (e) => e.message,
              'message',
              contains('duplicate input outpoint'),
            ),
          ),
        );

        // 1 spend + 256 reads = 257 > 256 rejected
        expect(
          () => prepareTransactionCall(
            TransactionIntent(
              chainId: nodeChainId,
              fee: feePolicy,
              inputs: [spendWallet(null, BigInt.from(1000000))],
              reads: [
                for (var i = 0; i < 256; i++)
                  ReadInput(prevTxid: '44' * 32, prevIndex: i),
              ],
              outputs: [nativeOut(BigInt.from(500000))],
            ),
          ),
          throwsA(
            isA<ArgumentError>().having(
              (e) => e.message,
              'message',
              contains('256'),
            ),
          ),
        );

        // 1 spend + 255 reads = 256 accepted
        final maxPlan = prepareTransactionCall(
          TransactionIntent(
            chainId: nodeChainId,
            fee: feePolicy,
            inputs: [spendWallet(null, BigInt.from(1000000))],
            reads: [
              for (var i = 0; i < 255; i++)
                ReadInput(prevTxid: '44' * 32, prevIndex: i),
            ],
            outputs: [nativeOut(BigInt.from(500000))],
          ),
        );
        expect(maxPlan.intent.reads, hasLength(255));
      },
    );

    test('ContractSpendContext and ContractMintContext forward reads', () {
      final feePolicy = FeePolicy(
        parameters: testRates,
        maxFeeAtoms: BigInt.from(1000000),
      );
      final spendIntent = contractSpendIntent(
        wallet,
        'spend',
        ContractSpendContext(
          chainId: nodeChainId,
          prevTxid: '11' * 32,
          prevIndex: 0,
          coin: nativeOut(BigInt.from(100000)),
          reads: [read1, read2],
          outputs: [nativeOut(BigInt.from(90000))],
          fee: feePolicy,
        ),
        const {'signature': null},
      );
      expect(spendIntent.reads, equals([read1, read2]));
      final spendPlan = prepareTransactionCall(spendIntent);
      final spendSig = signSchnorrBip340(
        unhexLower(spendPlan.requests.single.digest, 32),
        secretKey,
        auxRand: Uint8List(32),
      );
      final spendFinal = finalizeTransactionCall(spendPlan, {
        spendPlan.requests.single.key: spendSig,
      });
      expect(V2Transaction.decode(spendFinal.wire).reads, hasLength(2));

      final tokenFixture = _readJson(
        'tools/lotus-compiler/fixtures/fungible-token-v2.json',
      );
      final tokenArts = tokenFixture['artifacts'] as Map<String, dynamic>;
      final mintArt = ContractArtifact.fromJson(
        tokenArts['FungibleToken'] as Map<String, dynamic>,
      );
      final rulesArt = ContractArtifact.fromJson(
        tokenArts['FungibleRules'] as Map<String, dynamic>,
      );
      final mintIntent = contractMintIntent(
        mintArt,
        'issue',
        ContractMintContext(
          chainId: nodeChainId,
          inputs: [spendWallet(null, BigInt.from(100000))],
          reads: [read1],
          outputs: [
            AssetOutput(
              flags: 1,
              value: BigInt.from(100),
              tokenId: mintArt.policy.root,
              branches: [wallet.policy.root, rulesArt.policy.root],
              paths: const [
                [0, 1],
              ],
            ),
            nativeOut(BigInt.from(90000)),
          ],
          fee: feePolicy,
        ),
        const {'signature': null},
      );
      expect(mintIntent.reads, equals([read1]));
      final mintPlan = prepareTransactionCall(mintIntent);
      expect(mintPlan.intent.reads, equals([read1]));
    });
  });

  group('Artifact parameter encoding and signs metadata (ContractParam)', () {
    test('parses, retains, and round-trips encoding and signs metadata', () {
      final mldsaParam = ContractParam.fromJson({
        'name': 'pqSignature',
        'type': 'Bytes(2420)',
        'encoding': 'ml-dsa-44-signature',
        'signs': {'sighash': 0, 'key': 'owner'},
      });
      expect(mldsaParam.name, equals('pqSignature'));
      expect(mldsaParam.type, equals('Bytes(2420)'));
      expect(mldsaParam.encoding, equals('ml-dsa-44-signature'));
      expect(
        mldsaParam.signs,
        equals(const ContractParamSigns(sighash: 0, key: 'owner')),
      );
      expect(
        mldsaParam.toJson(),
        equals({
          'name': 'pqSignature',
          'type': 'Bytes(2420)',
          'encoding': 'ml-dsa-44-signature',
          'signs': {'sighash': 0, 'key': 'owner'},
        }),
      );

      final multisigParam = ContractParam.fromJson({
        'name': 'sig1',
        'type': 'Bytes(64)',
        'encoding': 'p256-signature',
        'signs': {
          'sighash': 1,
          'keys': ['k1', 'k2', 'k3'],
          'bitfield': 'signers',
          'index': 0,
        },
      });
      expect(multisigParam.encoding, equals('p256-signature'));
      expect(
        multisigParam.signs,
        equals(
          const ContractParamSigns(
            sighash: 1,
            keys: ['k1', 'k2', 'k3'],
            bitfield: 'signers',
            index: 0,
          ),
        ),
      );
      expect(
        multisigParam.signs.hashCode,
        equals(
          const ContractParamSigns(
            sighash: 1,
            keys: ['k1', 'k2', 'k3'],
            bitfield: 'signers',
            index: 0,
          ).hashCode,
        ),
      );
      expect(
        multisigParam.toJson(),
        equals({
          'name': 'sig1',
          'type': 'Bytes(64)',
          'encoding': 'p256-signature',
          'signs': {
            'sighash': 1,
            'keys': ['k1', 'k2', 'k3'],
            'bitfield': 'signers',
            'index': 0,
          },
        }),
      );

      // Sighash-only signs (key passed as argument) and encoding-only param
      final keyless = ContractParam.fromJson({
        'name': 'signature',
        'type': 'Bytes(5777)',
        'encoding': 'shrincs-signature',
        'signs': {'sighash': 0},
      });
      expect(keyless.signs, equals(const ContractParamSigns(sighash: 0)));
      expect(keyless.signs!.key, isNull);
      expect(keyless.signs!.keys, isNull);
      expect(keyless.signs!.bitfield, isNull);
      expect(keyless.signs!.index, isNull);

      final blsPoint = ContractParam.fromJson({
        'name': 'point',
        'type': 'Bytes(48)',
        'encoding': 'bls12-381-g1',
      });
      expect(blsPoint.encoding, equals('bls12-381-g1'));
      expect(blsPoint.signs, isNull);

      // Omitted metadata keeps exact minimal JSON shape
      final plain = ContractParam.fromJson({
        'name': 'amount',
        'type': 'Amount',
      });
      expect(plain.encoding, isNull);
      expect(plain.signs, isNull);
      expect(plain.toJson(), equals({'name': 'amount', 'type': 'Amount'}));
    });

    test(
      'full ContractArtifact preserves encoding and signs across JSON and instantiation',
      () {
        final leaf = hexLower(branchLeaf(Uint8List.fromList(const [0x4e])));
        final rawArtifact = {
          'schema': contractArtifactSchema,
          'target': contractRuntimeProfile,
          'contract': 'PqVault',
          'kind': 'contract',
          'constructor': [
            {'name': 'owner', 'type': 'Bytes(48)'},
          ],
          'bindings': [
            {'name': 'owner', 'type': 'Bytes(48)', 'value': 'ab' * 48},
          ],
          'methods': [
            {
              'name': 'spend',
              'invocation': 'spend',
              'args': [
                {
                  'name': 'signature',
                  'type': 'Bytes(5777)',
                  'encoding': 'shrincs-signature',
                  'signs': {'sighash': 0, 'key': 'owner'},
                },
              ],
              'scriptHex': '4e',
              'leaf': leaf,
              'proof': const <String>[],
              'root': leaf,
              'templateSlots': const <Map<String, dynamic>>[],
            },
          ],
          'policy': {
            'branches': [leaf],
            'paths': const [
              [0],
            ],
            'root': leaf,
            'treeRecipe': supportedTreeRecipe,
          },
        };
        final parsed = ContractArtifact.fromJson(rawArtifact);
        assertContractArtifact(parsed);
        final arg = parsed.methods.single.args.single;
        expect(arg.encoding, equals('shrincs-signature'));
        expect(
          arg.signs,
          equals(const ContractParamSigns(sighash: 0, key: 'owner')),
        );

        final roundTripped = ContractArtifact.fromJson(parsed.toJson());
        assertContractArtifact(roundTripped);
        expect(
          roundTripped.methods.single.args.single.encoding,
          equals('shrincs-signature'),
        );
        expect(
          roundTripped.methods.single.args.single.signs,
          equals(const ContractParamSigns(sighash: 0, key: 'owner')),
        );

        final instantiated = parsed.instantiate({'owner': 'cd' * 48});
        expect(
          instantiated.methods.single.args.single.encoding,
          equals('shrincs-signature'),
        );
        expect(
          instantiated.methods.single.args.single.signs,
          equals(const ContractParamSigns(sighash: 0, key: 'owner')),
        );
      },
    );

    test('rejects malformed encoding and signs metadata', () {
      for (final bad in [
        {'name': 's', 'type': 'Bytes(64)', 'encoding': ''},
        {'name': 's', 'type': 'Bytes(64)', 'encoding': 42},
        {'name': 's', 'type': 'Bytes(64)', 'signs': 'not-an-object'},
        {'name': 's', 'type': 'Bytes(64)', 'signs': <String, dynamic>{}},
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': -1},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 256},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': '0'},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 0, 'key': '1bad'},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 0, 'keys': <String>[]},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 0, 'keys': List.generate(65, (i) => 'k$i')},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {
            'sighash': 0,
            'keys': ['ok', 'bad-name'],
          },
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 0, 'bitfield': '0bad'},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 0, 'index': -1},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 0, 'index': 64},
        },
      ]) {
        expect(
          () => ContractParam.fromJson(bad),
          throwsArgumentError,
          reason: '$bad',
        );
      }

      // assertContractArtifact also rejects invalid programmatically built signs
      final leaf = hexLower(branchLeaf(Uint8List.fromList(const [0x4e])));
      final invalidArtifact = ContractArtifact(
        schema: contractArtifactSchema,
        target: contractRuntimeProfile,
        contract: 'BadSigns',
        constructorParams: const [],
        bindings: const [],
        methods: [
          ContractMethod(
            name: 'spend',
            args: const [
              ContractParam(
                name: 'sig',
                type: 'Bytes(64)',
                encoding: 'p256-signature',
                signs: ContractParamSigns(sighash: 300),
              ),
            ],
            scriptHex: '4e',
            leaf: leaf,
            proof: const [],
            root: leaf,
          ),
        ],
        policy: ContractPolicy(
          branches: [leaf],
          paths: const [
            [0],
          ],
          root: leaf,
          treeRecipe: supportedTreeRecipe,
        ),
      );
      expect(
        () => assertContractArtifact(invalidArtifact),
        throwsArgumentError,
      );
    });
  });
}
