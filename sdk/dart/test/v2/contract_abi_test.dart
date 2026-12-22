import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

Uint8List _hex(String h) => Uint8List.fromList(HEX.decode(h));
Uint8List _zeros32() => Uint8List(32);

void main() {
  final fixtureJson =
      jsonDecode(
            File(
              'test/fixtures/v2/canonical_contract_artifacts.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  final artifactsJson = fixtureJson['artifacts'] as Map<String, dynamic>;
  final chainId = _hex(fixtureJson['chainId'] as String);
  final issuerKey = V2KeyPair.fromSecret(
    _hex(fixtureJson['issuerSecret'] as String),
  );
  final aliceKey = V2KeyPair.fromSecret(
    _hex(fixtureJson['aliceSecret'] as String),
  );
  final bobKey = V2KeyPair.fromSecret(_hex('${'00' * 31}04'));
  final metaHash = _hex(fixtureJson['metaHash'] as String);
  final underlyingToken = _hex(fixtureJson['underlyingToken'] as String);
  final tokenB = _hex(fixtureJson['tokenB'] as String);

  late LotusContractArtifact aliceWallet;
  late LotusContractArtifact stdRules;
  late LotusContractArtifact lrc20Mint;
  late LotusContractArtifact statefulRules;
  late LotusContractArtifact statefulMint;
  late LotusContractArtifact wrappedVault;
  late LotusContractArtifact wrappedToken;
  late LotusContractArtifact dexPool;

  setUpAll(() {
    aliceWallet = LotusContractArtifact.fromJson(
      artifactsJson['aliceWallet'] as Map<String, dynamic>,
    );
    stdRules = LotusContractArtifact.fromJson(
      artifactsJson['stdRules'] as Map<String, dynamic>,
    );
    lrc20Mint = LotusContractArtifact.fromJson(
      artifactsJson['lrc20Mint'] as Map<String, dynamic>,
    );
    statefulRules = LotusContractArtifact.fromJson(
      artifactsJson['statefulRules'] as Map<String, dynamic>,
    );
    statefulMint = LotusContractArtifact.fromJson(
      artifactsJson['statefulMint'] as Map<String, dynamic>,
    );
    wrappedVault = LotusContractArtifact.fromJson(
      artifactsJson['wrappedVault'] as Map<String, dynamic>,
    );
    wrappedToken = LotusContractArtifact.fromJson(
      artifactsJson['wrappedToken'] as Map<String, dynamic>,
    );
    dexPool = LotusContractArtifact.fromJson(
      artifactsJson['dexPool'] as Map<String, dynamic>,
    );
  });

  test(
    'rejects tampered lotus/contract-artifact/2 script, proof, or policy root',
    () {
      final tampered = Map<String, dynamic>.from(
        jsonDecode(jsonEncode(artifactsJson['stdRules'])) as Map,
      );
      final methods = (tampered['methods'] as List)
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();
      methods[0]['scriptHex'] = '00';
      tampered['methods'] = methods;
      expect(
        () => LotusContractArtifact.fromJson(tampered),
        throwsA(isA<V2FormatException>()),
      );
    },
  );

  test(
    '1. Stateless LRC-20: byte-for-byte wire/TxID/TxHash parity with compiler runtime + multi-branch [[0, 1]] transfer',
    () {
      expect(
        stdRules.rootHex,
        '97b42911d2a5144b075b0951058bf238a074296cf00e9123ef1c9921883dfa32',
      );
      expect(lrc20Mint.isToken, isTrue);
      expect(lrc20Mint.method('issue').mintAmountParam, 'amount');

      final mintPlan = prepareContractTransaction(
        chainId: chainId,
        inputs: [
          ContractSpendInput(
            prevTxid: _hex('10' * 32),
            prevIndex: 0,
            coin: V2Output.payment(BigInt.from(50000), aliceWallet.root),
            witnesses: [
              ContractWitnessSpec(
                artifact: aliceWallet,
                methodName: 'spend',
                args: {'signature': const LotusSignatureSlot.full()},
              ),
            ],
          ),
          ContractMintInput(
            artifact: lrc20Mint,
            methodName: 'issue',
            args: {
              'commitment': metaHash,
              'signature': const LotusSignatureSlot.full(),
            },
          ),
        ],
        outputs: [
          V2Output.token(
            value: BigInt.from(1000),
            tokenId: lrc20Mint.root,
            ownerBranch: aliceWallet.root,
            transferRulesBranch: stdRules.root,
          ),
          V2Output.payment(BigInt.from(40000), aliceWallet.root),
        ],
      );

      expect(mintPlan.tokenDeltas[lrc20Mint.rootHex], BigInt.from(1000));
      expect(mintPlan.requests.length, 2);

      final mintFinal = signContractTransaction(
        mintPlan,
        resolveKey: (req) => req.tokenId != null ? issuerKey : aliceKey,
        auxRand: _zeros32,
      );

      // Exact byte-for-byte cross-implementation parity with TypeScript lotus-compiler!
      final ref = fixtureJson['referenceMintTx'] as Map<String, dynamic>;
      expect(mintFinal.txidHex, ref['txid']);
      expect(mintFinal.txhashHex, ref['txhash']);
      expect(HEX.encode(mintFinal.wire), ref['wireHex']);

      // Multi-branch [owner, transfer_rules] spend with paths: [[0, 1]]
      final tokenCoin = mintFinal.tx.outputs[0];
      expect(tokenCoin.paths, [
        [0, 1],
      ]);

      final transferPlan = prepareContractTransaction(
        chainId: chainId,
        inputs: [
          ContractSpendInput(
            prevTxid: mintFinal.txid,
            prevIndex: 0,
            coin: tokenCoin,
            pathIndex: 0,
            witnesses: [
              ContractWitnessSpec(
                artifact: aliceWallet,
                methodName: 'spend',
                args: {'signature': const LotusSignatureSlot.full()},
              ),
              ContractWitnessSpec(artifact: stdRules, methodName: 'transfer'),
            ],
          ),
        ],
        outputs: [
          V2Output.token(
            value: BigInt.from(600),
            tokenId: lrc20Mint.root,
            ownerBranch: bobKey.branchRoot,
            transferRulesBranch: stdRules.root,
          ),
          V2Output.token(
            value: BigInt.from(400),
            tokenId: lrc20Mint.root,
            ownerBranch: aliceWallet.root,
            transferRulesBranch: stdRules.root,
          ),
        ],
      );

      final transferFinal = signContractTransaction(
        transferPlan,
        resolveKey: (_) => aliceKey,
        auxRand: _zeros32,
      );
      expect(transferFinal.txidHex, transferPlan.txidHex);
      expect(V2Transaction.decode(transferFinal.wire).inputs.length, 1);
      expect(
        V2Transaction.decode(transferFinal.wire).inputs.single.witnesses.length,
        2,
      );
    },
  );

  test(
    '2. Stateful LRC-20: StatefulTokenRules transfer, split, and 2-to-1 merge',
    () {
      expect(statefulRules.methods.map((m) => m.name).toList()..sort(), [
        'merge',
        'split',
        'transfer',
      ]);
      final tokenId = statefulMint.root;
      final state60 = stateHash([
        encodeLotusInt128(BigInt.from(60)),
        encodeLotusInt128(BigInt.from(10)),
      ]);
      final state40 = stateHash([
        encodeLotusInt128(BigInt.from(40)),
        encodeLotusInt128(BigInt.from(10)),
      ]);
      final state100 = stateHash([
        encodeLotusInt128(BigInt.from(100)),
        encodeLotusInt128(BigInt.from(10)),
      ]);

      final coinA = V2Output.token(
        value: BigInt.from(600),
        tokenId: tokenId,
        ownerBranch: aliceKey.branchRoot,
        transferRulesBranch: statefulRules.root,
        stateRoot: state60,
      );
      final coinB = V2Output.token(
        value: BigInt.from(400),
        tokenId: tokenId,
        ownerBranch: aliceKey.branchRoot,
        transferRulesBranch: statefulRules.root,
        stateRoot: state40,
      );
      expect(coinA.hasState, isTrue);

      final mergePlan = prepareContractTransaction(
        chainId: chainId,
        inputs: [
          ContractSpendInput(
            prevTxid: _hex('21' * 32),
            prevIndex: 0,
            coin: coinA,
            witnesses: [
              KeyHashWitnessSpec.forKey(aliceKey),
              ContractWitnessSpec(
                artifact: statefulRules,
                methodName: 'merge',
                args: {
                  'weight_a': 60,
                  'lock_a': 10,
                  'weight_b': 40,
                  'lock_b': 10,
                },
              ),
            ],
          ),
          ContractSpendInput(
            prevTxid: _hex('22' * 32),
            prevIndex: 0,
            coin: coinB,
            witnesses: [
              KeyHashWitnessSpec.forKey(aliceKey),
              ContractWitnessSpec(
                artifact: statefulRules,
                methodName: 'merge',
                args: {
                  'weight_a': 60,
                  'lock_a': 10,
                  'weight_b': 40,
                  'lock_b': 10,
                },
              ),
            ],
          ),
        ],
        outputs: [
          V2Output.token(
            value: BigInt.from(1000),
            tokenId: tokenId,
            ownerBranch: aliceKey.branchRoot,
            transferRulesBranch: statefulRules.root,
            stateRoot: state100,
          ),
        ],
      );

      final mergeFinal = signContractTransaction(
        mergePlan,
        resolveKey: (_) => aliceKey,
        auxRand: _zeros32,
      );
      expect(mergeFinal.tx.inputs.length, 2);
      expect(mergeFinal.tx.outputs.single.hasState, isTrue);
      for (final req in mergePlan.requests) {
        final sig = mergeFinal
            .tx
            .inputs[req.inputIndex]
            .witnesses[req.witnessIndex]
            .arguments[req.argumentIndex];
        expect(
          verifyV2Signature(sig, req.digest, aliceKey.xOnlyPublicKey),
          isTrue,
        );
      }
    },
  );

  test(
    '3. Wrapped-Token Vault: atomic deposit+mint in 1 tx and burn+withdraw in 1 tx',
    () {
      final wrappedId = wrappedToken.root;
      final vaultState = stateHash([wrappedId]);

      final userUnderlying = V2Output.token(
        value: BigInt.from(1000),
        tokenId: underlyingToken,
        ownerBranch: aliceKey.branchRoot,
        transferRulesBranch: stdRules.root,
      );
      final vaultCustody = V2Output.token(
        value: BigInt.from(1000),
        tokenId: underlyingToken,
        ownerBranch: wrappedVault.root,
        transferRulesBranch: stdRules.root,
        stateRoot: vaultState,
      );
      final userWrapped = V2Output.token(
        value: BigInt.from(1000),
        tokenId: wrappedId,
        ownerBranch: aliceKey.branchRoot,
        transferRulesBranch: stdRules.root,
      );

      // Atomic Deposit + Mint in 1 tx
      final depositMintPlan = prepareContractTransaction(
        chainId: chainId,
        inputs: [
          ContractSpendInput(
            prevTxid: _hex('31' * 32),
            prevIndex: 0,
            coin: userUnderlying,
            witnesses: [
              KeyHashWitnessSpec.forKey(aliceKey),
              ContractWitnessSpec(artifact: stdRules, methodName: 'transfer'),
            ],
          ),
          ContractMintInput(
            artifact: wrappedToken,
            methodName: 'mint_wrapped',
            args: const {},
          ),
        ],
        outputs: [vaultCustody, userWrapped],
      );
      expect(
        depositMintPlan.tokenDeltas[wrappedToken.rootHex],
        BigInt.from(1000),
      );
      final depositMintFinal = signContractTransaction(
        depositMintPlan,
        resolveKey: (_) => aliceKey,
        auxRand: _zeros32,
      );
      expect(depositMintFinal.tx.inputs[1].isMint, isTrue);

      // Atomic Burn + Withdraw in 1 tx
      final burnWithdrawPlan = prepareContractTransaction(
        chainId: chainId,
        inputs: [
          ContractSpendInput(
            prevTxid: depositMintFinal.txid,
            prevIndex: 0,
            coin: vaultCustody,
            witnesses: [
              ContractWitnessSpec(
                artifact: wrappedVault,
                methodName: 'withdraw',
                args: {'wrapped_token': wrappedId, 'withdraw_amount': 400},
              ),
              ContractWitnessSpec(artifact: stdRules, methodName: 'transfer'),
            ],
          ),
          ContractSpendInput(
            prevTxid: depositMintFinal.txid,
            prevIndex: 1,
            coin: userWrapped,
            witnesses: [
              KeyHashWitnessSpec.forKey(aliceKey),
              ContractWitnessSpec(artifact: stdRules, methodName: 'transfer'),
            ],
          ),
        ],
        outputs: [
          V2Output.token(
            value: BigInt.from(600),
            tokenId: underlyingToken,
            ownerBranch: wrappedVault.root,
            transferRulesBranch: stdRules.root,
            stateRoot: vaultState,
          ),
          V2Output.token(
            value: BigInt.from(400),
            tokenId: underlyingToken,
            ownerBranch: aliceKey.branchRoot,
            transferRulesBranch: stdRules.root,
          ),
          V2Output.token(
            value: BigInt.from(600),
            tokenId: wrappedId,
            ownerBranch: aliceKey.branchRoot,
            transferRulesBranch: stdRules.root,
          ),
        ],
      );
      final burnWithdrawFinal = signContractTransaction(
        burnWithdrawPlan,
        resolveKey: (_) => aliceKey,
        auxRand: _zeros32,
      );
      expect(burnWithdrawFinal.tx.inputs.length, 2);
      expect(burnWithdrawFinal.tx.outputs.length, 3);
    },
  );

  test(
    '4. Atomic DEX Swap: spend user token UTXO + pool reserve UTXOs in 1 atomic tx',
    () {
      final poolA = V2Output.token(
        value: BigInt.from(100000),
        tokenId: underlyingToken,
        ownerBranch: dexPool.root,
        transferRulesBranch: stdRules.root,
      );
      final poolB = V2Output.token(
        value: BigInt.from(100000),
        tokenId: tokenB,
        ownerBranch: dexPool.root,
        transferRulesBranch: stdRules.root,
      );
      final userA = V2Output.token(
        value: BigInt.from(10000),
        tokenId: underlyingToken,
        ownerBranch: aliceKey.branchRoot,
        transferRulesBranch: stdRules.root,
      );

      final swapPlan = prepareContractTransaction(
        chainId: chainId,
        inputs: [
          ContractSpendInput(
            prevTxid: _hex('41' * 32),
            prevIndex: 0,
            coin: poolA,
            witnesses: [
              ContractWitnessSpec(
                artifact: dexPool,
                methodName: 'swap_a_for_b',
                args: {'min_out': 9000},
              ),
              ContractWitnessSpec(artifact: stdRules, methodName: 'transfer'),
            ],
          ),
          ContractSpendInput(
            prevTxid: _hex('42' * 32),
            prevIndex: 0,
            coin: poolB,
            witnesses: [
              ContractWitnessSpec(
                artifact: dexPool,
                methodName: 'swap_a_for_b',
                args: {'min_out': 9000},
              ),
              ContractWitnessSpec(artifact: stdRules, methodName: 'transfer'),
            ],
          ),
          ContractSpendInput(
            prevTxid: _hex('43' * 32),
            prevIndex: 0,
            coin: userA,
            witnesses: [
              KeyHashWitnessSpec.forKey(aliceKey),
              ContractWitnessSpec(artifact: stdRules, methodName: 'transfer'),
            ],
          ),
        ],
        outputs: [
          V2Output.token(
            value: BigInt.from(110000),
            tokenId: underlyingToken,
            ownerBranch: dexPool.root,
            transferRulesBranch: stdRules.root,
          ),
          V2Output.token(
            value: BigInt.from(90934),
            tokenId: tokenB,
            ownerBranch: dexPool.root,
            transferRulesBranch: stdRules.root,
          ),
          V2Output.token(
            value: BigInt.from(9066),
            tokenId: tokenB,
            ownerBranch: aliceKey.branchRoot,
            transferRulesBranch: stdRules.root,
          ),
        ],
      );

      final swapFinal = signContractTransaction(
        swapPlan,
        resolveKey: (_) => aliceKey,
        auxRand: _zeros32,
      );
      expect(swapFinal.tx.inputs.length, 3);
      expect(swapFinal.tx.outputs.length, 3);
      expect(
        V2Transaction.decode(swapFinal.wire).identities(chainId).txid,
        swapFinal.txid,
      );
    },
  );

  group(
    'Read inputs in prepareContractTransaction & finalizeContractTransaction',
    () {
      final read1 = LotusReadInput(txid: _hex('22' * 32), index: 1);
      final read2 = LotusReadInput(txid: _hex('33' * 32), index: 2);

      test(
        'attaches reads, signs modes 00/01/02 with ReadsRoot, and preserves reads on finalize',
        () {
          final coin = V2Output.payment(BigInt.from(50000), aliceWallet.root);
          final out = V2Output.payment(BigInt.from(40000), aliceWallet.root);

          for (final mode in V2SigMode.values) {
            final plan = prepareContractTransaction(
              chainId: chainId,
              inputs: [
                ContractSpendInput(
                  prevTxid: _hex('10' * 32),
                  prevIndex: 0,
                  coin: coin,
                  witnesses: [
                    ContractWitnessSpec(
                      artifact: aliceWallet,
                      methodName: 'spend',
                      args: {'signature': LotusSignatureSlot(mode: mode)},
                    ),
                  ],
                ),
              ],
              reads: [read1, read2],
              outputs: [out],
            );
            expect(plan.unsignedTx.reads, equals([read1, read2]));
            expect(plan.requests, hasLength(1));

            final finalized = signContractTransaction(
              plan,
              resolveKey: (_) => aliceKey,
              auxRand: _zeros32,
            );
            expect(finalized.tx.reads, equals([read1, read2]));
            final decoded = V2Transaction.decode(finalized.wire);
            expect(decoded.reads, equals([read1, read2]));
            expect(decoded.identities(chainId).txid, equals(finalized.txid));
            expect(decoded.identities(chainId).readsRoot, isNotNull);

            final expectedDigest = v2SignatureMessage(
              tx: decoded,
              chainId: chainId,
              coins: [coin],
              inputIndex: 0,
              witnessIndex: 0,
              mode: mode,
            );
            expect(plan.requests.single.digest, equals(expectedDigest));

            // Dropping a read changes the digest in every signing mode.
            final fewer = prepareContractTransaction(
              chainId: chainId,
              inputs: [
                ContractSpendInput(
                  prevTxid: _hex('10' * 32),
                  prevIndex: 0,
                  coin: coin,
                  witnesses: [
                    ContractWitnessSpec(
                      artifact: aliceWallet,
                      methodName: 'spend',
                      args: {'signature': LotusSignatureSlot(mode: mode)},
                    ),
                  ],
                ),
              ],
              reads: [read1],
              outputs: [out],
            );
            expect(
              fewer.requests.single.digest,
              isNot(equals(plan.requests.single.digest)),
            );
          }
        },
      );

      test(
        'rejects >256 total inputs+reads and duplicate outpoints across inputs and reads',
        () {
          final coin = V2Output.payment(BigInt.from(50000), aliceWallet.root);
          final out = V2Output.payment(BigInt.from(40000), aliceWallet.root);
          final spend = ContractSpendInput(
            prevTxid: _hex('10' * 32),
            prevIndex: 0,
            coin: coin,
            witnesses: [
              ContractWitnessSpec(
                artifact: aliceWallet,
                methodName: 'spend',
                args: {'signature': const LotusSignatureSlot.full()},
              ),
            ],
          );

          // 1 spend + 256 reads = 257 > maxV2Inputs
          expect(
            () => prepareContractTransaction(
              chainId: chainId,
              inputs: [spend],
              reads: [
                for (var i = 0; i < 256; i++)
                  LotusReadInput(txid: _hex('44' * 32), index: i),
              ],
              outputs: [out],
            ),
            throwsA(isA<V2FormatException>()),
          );

          // duplicate read + read
          expect(
            () => prepareContractTransaction(
              chainId: chainId,
              inputs: [spend],
              reads: [read1, read1],
              outputs: [out],
            ),
            throwsA(isA<V2FormatException>()),
          );

          // duplicate spend + read
          expect(
            () => prepareContractTransaction(
              chainId: chainId,
              inputs: [spend],
              reads: [LotusReadInput(txid: _hex('10' * 32), index: 0)],
              outputs: [out],
            ),
            throwsA(isA<V2FormatException>()),
          );
        },
      );
    },
  );

  group('LotusContractParam encoding and signs metadata', () {
    test(
      'parses encoding and signs metadata on LotusContractParam and artifacts',
      () {
        final single = LotusContractParam.fromJson({
          'name': 'signature',
          'type': 'Bytes(2420)',
          'encoding': 'ml-dsa-44-signature',
          'signs': {'sighash': 0, 'key': 'owner'},
        });
        expect(single.encoding, equals('ml-dsa-44-signature'));
        expect(
          single.signs,
          equals(const ContractParamSigns(sighash: 0, key: 'owner')),
        );
        expect(
          single.toJson(),
          equals({
            'name': 'signature',
            'type': 'Bytes(2420)',
            'encoding': 'ml-dsa-44-signature',
            'signs': {'sighash': 0, 'key': 'owner'},
          }),
        );

        final multi = LotusContractParam.fromJson({
          'name': 'sig2',
          'type': 'Bytes(64)',
          'encoding': 'p256-signature',
          'signs': {
            'sighash': 2,
            'keys': ['k1', 'k2', 'k3'],
            'bitfield': 'signers',
            'index': 1,
          },
        });
        expect(multi.encoding, equals('p256-signature'));
        expect(
          multi.signs,
          equals(
            const ContractParamSigns(
              sighash: 2,
              keys: ['k1', 'k2', 'k3'],
              bitfield: 'signers',
              index: 1,
            ),
          ),
        );

        final plain = LotusContractParam.fromJson({
          'name': 'sig',
          'type': 'Signature',
        });
        expect(plain.encoding, isNull);
        expect(plain.signs, isNull);
        expect(plain.toJson(), equals({'name': 'sig', 'type': 'Signature'}));

        // Full LotusContractArtifact parsing retains method param metadata.
        final script = Uint8List.fromList(const [0x4e]);
        final leafHex = HEX.encode(branchLeaf(script));
        final artifact = LotusContractArtifact.fromJson({
          'schema': lotusContractArtifactSchema,
          'target': lotusContractArtifactTarget,
          'contract': 'P256Multisig',
          'kind': 'contract',
          'constructor': [
            {'name': 'k1', 'type': 'Bytes(33)'},
            {'name': 'k2', 'type': 'Bytes(33)'},
          ],
          'bindings': [
            {'name': 'k1', 'type': 'Bytes(33)', 'value': '02${'11' * 32}'},
            {'name': 'k2', 'type': 'Bytes(33)', 'value': '02${'22' * 32}'},
          ],
          'methods': [
            {
              'name': 'spend',
              'invocation': 'spend',
              'args': [
                {'name': 'signers', 'type': 'Bytes(1)'},
                {
                  'name': 'sig1',
                  'type': 'Bytes(64)',
                  'encoding': 'p256-signature',
                  'signs': {
                    'sighash': 0,
                    'keys': ['k1', 'k2'],
                    'bitfield': 'signers',
                    'index': 0,
                  },
                },
              ],
              'scriptHex': '4e',
              'leaf': leafHex,
              'proof': const <String>[],
              'root': leafHex,
            },
          ],
          'policy': {
            'branches': [leafHex],
            'paths': const [
              [0],
            ],
            'root': leafHex,
            'treeRecipe': lotusContractTreeRecipe,
          },
        });
        final args = artifact.method('spend').args;
        expect(args[0].encoding, isNull);
        expect(args[0].signs, isNull);
        expect(args[1].encoding, equals('p256-signature'));
        expect(
          args[1].signs,
          equals(
            const ContractParamSigns(
              sighash: 0,
              keys: ['k1', 'k2'],
              bitfield: 'signers',
              index: 0,
            ),
          ),
        );
      },
    );

    test('rejects malformed encoding and signs with V2FormatException', () {
      for (final bad in [
        {'name': 's', 'type': 'Bytes(64)', 'encoding': ''},
        {'name': 's', 'type': 'Bytes(64)', 'encoding': 123},
        {'name': 's', 'type': 'Bytes(64)', 'signs': 'invalid'},
        {'name': 's', 'type': 'Bytes(64)', 'signs': <String, dynamic>{}},
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 256},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 0, 'key': '9bad'},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 0, 'keys': <String>[]},
        },
        {
          'name': 's',
          'type': 'Bytes(64)',
          'signs': {'sighash': 0, 'index': 64},
        },
      ]) {
        expect(
          () => LotusContractParam.fromJson(bad),
          throwsA(isA<V2FormatException>()),
          reason: '$bad',
        );
      }
    });
  });

  group('Native signature schemes (P-256 & secp256k1 ECDSA) and vectors', () {
    test(
      'P-256 ECDSA matches RFC 6979 Appendix A.2.5 and Lotus reference vector',
      () {
        // RFC 6979 Appendix A.2.5 (P-256, SHA-256, message "sample")
        final rfcSecret = _hex(
          'c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721',
        );
        final rfcDigest = _hex(
          'af2bdbe1aa9b6ec1e2ade1d694f41fc71a831d0268e9891562113d8a62add1bf',
        );
        final rfcR =
            'efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716';
        final rfcHighS =
            'f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8';
        final rfcLowS =
            '0834e36ad29a83bf2bc9385e491d6099c8fdf9d1ed67aa7ea5f51f93782857a9';

        final rfcKey = LotusSchemeKeyPair.p256(rfcSecret);
        final rfcSig = rfcKey.signDigest(rfcDigest);
        expect(HEX.encode(rfcSig), equals('$rfcR$rfcLowS'));
        expect(rfcKey.verifyDigest(rfcSig, rfcDigest), isTrue);
        // Deterministic across repeated calls.
        expect(rfcKey.signDigest(rfcDigest), equals(rfcSig));
        // High-S is strictly rejected per CHECKDATASIG profile 1.
        expect(
          verifyP256EcdsaRaw(
            _hex('$rfcR$rfcHighS'),
            rfcDigest,
            rfcKey.publicKey,
          ),
          isFalse,
        );
        // Trailing mode byte (65 bytes) is rejected.
        expect(
          verifyP256EcdsaRaw(
            Uint8List.fromList([...rfcSig, 0x01]),
            rfcDigest,
            rfcKey.publicKey,
          ),
          isFalse,
        );

        // Lotus consensus reference vector (data_multisig_vectors.json, P-256 1-of-1)
        final vecSecret = _hex('${'00' * 31}0b'); // secret = 11
        final vecPub = p256CompressedPublicKey(vecSecret);
        expect(
          HEX.encode(vecPub),
          equals(
            '023ed113b7883b4c590638379db0c21cda16742ed0255048bf433391d374bc21d1',
          ),
        );
        final vecDigest = _hex(
          '9e2f67029864995e851da8e566ce3d07a33f51bf43effdb0c3c5d995b21bd296',
        );
        final vecSig = _hex(
          '3ea0adcf74bd1f6c669158cf9cbac33d448e8bc867d1b81d73f6134d420c9770'
          '686b9ec6b896153af70d7d67185275712fa3dfc5e2004db41e4d9ce1ee04e462',
        );
        expect(verifyP256EcdsaRaw(vecSig, vecDigest, vecPub), isTrue);
        expect(
          verifyP256EcdsaRaw(
            signP256EcdsaRaw(vecDigest, vecSecret),
            vecDigest,
            vecPub,
          ),
          isTrue,
        );
      },
    );

    test('secp256k1 ECDSA matches Lotus reference vector and enforces low-S', () {
      // Lotus consensus reference vector (data_multisig_vectors.json, secp256k1 ECDSA 1-of-1)
      final vecSecret = _hex('${'00' * 31}0b'); // secret = 11
      final vecPub = secp256k1CompressedPublicKey(vecSecret);
      final v2Key = V2KeyPair.fromSecret(vecSecret);
      const expectedPub =
          '03774ae7f858a9411e5ef4246b70c65aac5649980be5c17891bbec17895da008cb';
      expect(HEX.encode(vecPub), equals(expectedPub));
      expect(HEX.encode(v2Key.compressedPublicKey), equals(expectedPub));

      final vecDigest = _hex(
        '9e2f67029864995e851da8e566ce3d07a33f51bf43effdb0c3c5d995b21bd296',
      );
      final vecSig = _hex(
        'ea64dd3af9241e059663ede4c2e07eae204678ba5251bcb31ed9476f4ad32e7f6'
        '2bb1dc2eb2a1d966ad0d3afa282f9a3253f3822bfa8ff3f626b16a30a4732ca',
      );
      expect(verifySecp256k1EcdsaRaw(vecSig, vecDigest, vecPub), isTrue);

      final sig = v2Key.signSecp256k1Ecdsa(vecDigest);
      expect(sig, hasLength(64));
      expect(verifySecp256k1EcdsaRaw(sig, vecDigest, vecPub), isTrue);
      expect(v2Key.signSecp256k1Ecdsa(vecDigest), equals(sig));

      // Flip s to n - s (high-S) and confirm strict rejection.
      final secpN = BigInt.parse(
        'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
        radix: 16,
      );
      var s = BigInt.zero;
      for (final b in sig.sublist(32, 64)) {
        s = (s << 8) | BigInt.from(b);
      }
      var highS = secpN - s;
      final highSig = Uint8List.fromList(sig);
      for (var i = 63; i >= 32; i--) {
        highSig[i] = (highS & BigInt.from(0xff)).toInt();
        highS >>= 8;
      }
      expect(verifySecp256k1EcdsaRaw(highSig, vecDigest, vecPub), isFalse);
    });
  });

  group('Fee estimation with read inputs & scheme-tagged signature routing', () {
    final feePolicy = FeePolicy(
      parameters: FeeParameters(
        relayAtomsPerKcu: BigInt.from(10000),
        floorAtomsPerKcu: BigInt.from(10000),
        dustLimitAtoms: BigInt.from(546),
      ),
    );

    Uint8List buildCheckDataSigScript(
      int mode,
      List<int> pubkey,
      int algorithm,
    ) {
      final w = V2Writer();
      // mode literal (0x00, 0x4e, 0x4f) + SIGHASH (0xc2)
      w.u8(mode == 0 ? 0x00 : 0x4d + mode);
      w.u8(0xc2);
      // push pubkey
      if (pubkey.isNotEmpty && pubkey.length <= 75) {
        w
          ..u8(pubkey.length)
          ..raw(pubkey);
      } else {
        w
          ..u8(0x4c)
          ..bytes(pubkey);
      }
      // algorithm literal + CHECKDATASIGVERIFY (0xc6) + ONE (0x4e)
      w.u8(algorithm == 0 ? 0x00 : 0x4d + algorithm);
      w.u8(0xc6);
      w.u8(0x4e);
      return w.toBytes();
    }

    LotusContractArtifact buildSchemeArtifact({
      required String contractName,
      required String keyType,
      required Uint8List pubkeyBytes,
      required String sigType,
      required String sigEncoding,
      required int sighashMode,
      required int algorithm,
      bool includeSigns = true,
      bool includeKeyInSigns = true,
    }) {
      final script = buildCheckDataSigScript(
        sighashMode,
        pubkeyBytes,
        algorithm,
      );
      final leafHex = HEX.encode(branchLeaf(script));
      return LotusContractArtifact.fromJson({
        'schema': lotusContractArtifactSchema,
        'target': lotusContractArtifactTarget,
        'contract': contractName,
        'kind': 'contract',
        'constructor': [
          {'name': 'owner', 'type': keyType},
        ],
        'bindings': [
          {'name': 'owner', 'type': keyType, 'value': HEX.encode(pubkeyBytes)},
        ],
        'methods': [
          {
            'name': 'spend',
            'invocation': 'spend',
            'args': [
              {
                'name': 'signature',
                'type': sigType,
                'encoding': sigEncoding,
                if (includeSigns)
                  'signs': {
                    'sighash': sighashMode,
                    if (includeKeyInSigns) 'key': 'owner',
                  },
              },
            ],
            'scriptHex': HEX.encode(script),
            'leaf': leafHex,
            'proof': const <String>[],
            'root': leafHex,
          },
        ],
        'policy': {
          'branches': [leafHex],
          'paths': const [
            [0],
          ],
          'root': leafHex,
          'treeRecipe': lotusContractTreeRecipe,
        },
      });
    }

    test(
      'estimateContractCallFee charges +41 wire bytes (+82 cu) per read with zero dust removal credit',
      () {
        final coin = V2Output.payment(BigInt.from(50000), aliceWallet.root);
        final out1 = V2Output.payment(BigInt.from(20000), aliceWallet.root);
        final out2 = V2Output.payment(BigInt.from(20000), bobKey.branchRoot);
        final reads = [
          LotusReadInput(txid: _hex('22' * 32), index: 0),
          LotusReadInput(txid: _hex('33' * 32), index: 1),
          LotusReadInput(txid: _hex('44' * 32), index: 2),
        ];

        final planNoReads = prepareContractTransaction(
          chainId: chainId,
          inputs: [
            ContractSpendInput(
              prevTxid: _hex('10' * 32),
              prevIndex: 0,
              coin: coin,
              witnesses: [
                ContractWitnessSpec(
                  artifact: aliceWallet,
                  methodName: 'spend',
                  args: {'signature': const LotusSignatureSlot.full()},
                ),
              ],
            ),
          ],
          outputs: [out1, out2],
        );
        final planWithReads = prepareContractTransaction(
          chainId: chainId,
          inputs: [
            ContractSpendInput(
              prevTxid: _hex('10' * 32),
              prevIndex: 0,
              coin: coin,
              witnesses: [
                ContractWitnessSpec(
                  artifact: aliceWallet,
                  methodName: 'spend',
                  args: {'signature': const LotusSignatureSlot.full()},
                ),
              ],
            ),
          ],
          reads: reads,
          outputs: [out1, out2],
        );

        final feeNoReads = planNoReads.estimateFee(feePolicy);
        final feeWithReads = planWithReads.estimateFee(feePolicy);

        expect(
          feeWithReads.wireBytes - feeNoReads.wireBytes,
          equals(readInputBytes * reads.length),
        );
        expect(
          feeWithReads.transactionCostCu - feeNoReads.transactionCostCu,
          equals(BigInt.from(2 * readInputBytes * reads.length)),
        );
        // 1 spent coin, 2 created coins, 3 read coins: reads earn zero removal discount.
        expect(feeNoReads.relay.removalDiscountAtoms, equals(BigInt.zero));
        expect(feeWithReads.relay.removalDiscountAtoms, equals(BigInt.zero));

        // Finalized wire bytes match projectedWireBytes exactly.
        final signed = signContractTransaction(
          planWithReads,
          resolveKey: (_) => aliceKey,
          auxRand: _zeros32,
        );
        expect(signed.wire.length, equals(planWithReads.projectedWireBytes));
        expect(signed.wire.length, equals(feeWithReads.wireBytes));
      },
    );

    test(
      'scheme-tagged bip340-signature, p256-signature, and secp256k1-ecdsa-signature honour signs.sighash (0/1/2) without mode suffix',
      () {
        final p256Key = LotusSchemeKeyPair.p256(_hex('${'00' * 31}0b'));
        final secpEcdsaKey = LotusSchemeKeyPair.secp256k1Ecdsa(
          _hex('${'00' * 31}0c'),
        );
        final bip340Key = LotusSchemeKeyPair.bip340(_hex('${'00' * 31}0d'));
        final read = LotusReadInput(txid: _hex('77' * 32), index: 3);

        for (final mode in V2SigMode.values) {
          // 1. P-256 CHECKDATASIG (never invokes BIP340 resolveKey, no mode byte)
          final p256Artifact = buildSchemeArtifact(
            contractName: 'P256Vault',
            keyType: 'Bytes(33)',
            pubkeyBytes: p256Key.publicKey,
            sigType: 'Bytes(64)',
            sigEncoding: p256SignatureEncoding,
            sighashMode: mode.byte,
            algorithm: 1,
          );
          final p256Coin = V2Output.payment(
            BigInt.from(50000),
            p256Artifact.root,
          );
          final p256Plan = prepareContractTransaction(
            chainId: chainId,
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('11' * 32),
                prevIndex: 0,
                coin: p256Coin,
                witnesses: [
                  ContractWitnessSpec(
                    artifact: p256Artifact,
                    methodName: 'spend',
                    args: const {'signature': null},
                  ),
                ],
              ),
            ],
            reads: [read],
            outputs: [
              V2Output.payment(BigInt.from(40000), aliceKey.branchRoot),
            ],
          );
          final p256Req = p256Plan.requests.single;
          expect(p256Req.encoding, equals(p256SignatureEncoding));
          expect(p256Req.mode, equals(mode));
          expect(p256Req.signs?.sighash, equals(mode.byte));
          expect(p256Req.appendModeByte, isFalse);
          expect(p256Req.rawSignatureLength, equals(64));
          expect(p256Req.wireSignatureLength, equals(64));
          expect(p256Req.expectedPublicKey, equals(p256Key.publicKey));

          // Without a P-256 scheme key, signing must fail closed (never fall back to BIP340).
          expect(
            () => signContractTransaction(
              p256Plan,
              resolveKey: (_) => fail('resolveKey must not run for p256'),
              auxRand: _zeros32,
            ),
            throwsStateError,
          );

          final p256Final = signContractTransaction(
            p256Plan,
            resolveKey: (_) => fail('resolveKey must not run for p256'),
            resolveSchemeKey: (_) => p256Key,
            auxRand: _zeros32,
          );
          final p256Sig = p256Final.tx.inputs[0].witnesses[0].arguments[0];
          // Even in modes 1 and 2, CHECKDATASIG takes 64 raw bytes (NO mode byte!).
          expect(p256Sig, hasLength(64));
          expect(p256Final.wire.length, equals(p256Plan.projectedWireBytes));
          expect(
            verifyP256EcdsaRaw(p256Sig, p256Req.digest, p256Key.publicKey),
            isTrue,
          );

          // Finalize rejects 65-byte signature with accidental mode suffix.
          expect(
            () => finalizeContractTransaction(p256Plan, {
              p256Req.key: [...p256Sig, mode.byte],
            }),
            throwsArgumentError,
          );

          // 2. secp256k1 ECDSA CHECKDATASIG (64 bytes, no mode byte)
          final secpArtifact = buildSchemeArtifact(
            contractName: 'SecpEcdsaVault',
            keyType: 'Bytes(33)',
            pubkeyBytes: secpEcdsaKey.publicKey,
            sigType: 'Bytes(64)',
            sigEncoding: secp256k1EcdsaSignatureEncoding,
            sighashMode: mode.byte,
            algorithm: 3,
          );
          final secpPlan = prepareContractTransaction(
            chainId: chainId,
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('12' * 32),
                prevIndex: 0,
                coin: V2Output.payment(BigInt.from(50000), secpArtifact.root),
                witnesses: [
                  ContractWitnessSpec(
                    artifact: secpArtifact,
                    methodName: 'spend',
                    args: const {'signature': null},
                  ),
                ],
              ),
            ],
            reads: [read],
            outputs: [
              V2Output.payment(BigInt.from(40000), aliceKey.branchRoot),
            ],
          );
          final secpFinal = signContractTransaction(
            secpPlan,
            resolveKey: (_) => fail('resolveSchemeKey handles it'),
            resolveSchemeKey: (_) => secpEcdsaKey,
            auxRand: _zeros32,
          );
          final secpSig = secpFinal.tx.inputs[0].witnesses[0].arguments[0];
          expect(secpSig, hasLength(64));
          expect(
            verifySecp256k1EcdsaRaw(
              secpSig,
              secpPlan.requests.single.digest,
              secpEcdsaKey.publicKey,
            ),
            isTrue,
          );

          // 3. bip340-signature on Bytes(64) (CHECKDATASIG: 64 bytes, no mode byte)
          final bipArtifact = buildSchemeArtifact(
            contractName: 'Bip340DataVault',
            keyType: 'PublicKey',
            pubkeyBytes: bip340Key.publicKey,
            sigType: 'Bytes(64)',
            sigEncoding: bip340SignatureEncoding,
            sighashMode: mode.byte,
            algorithm: 0,
          );
          final bipPlan = prepareContractTransaction(
            chainId: chainId,
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('13' * 32),
                prevIndex: 0,
                coin: V2Output.payment(BigInt.from(50000), bipArtifact.root),
                witnesses: [
                  ContractWitnessSpec(
                    artifact: bipArtifact,
                    methodName: 'spend',
                    args: const {'signature': null},
                  ),
                ],
              ),
            ],
            reads: [read],
            outputs: [
              V2Output.payment(BigInt.from(40000), aliceKey.branchRoot),
            ],
          );
          expect(bipPlan.requests.single.appendModeByte, isFalse);
          expect(bipPlan.requests.single.wireSignatureLength, equals(64));
          final bipFinal = signContractTransaction(
            bipPlan,
            resolveKey: (_) => V2KeyPair.fromSecret(_hex('${'00' * 31}0d')),
            auxRand: _zeros32,
          );
          final bipSig = bipFinal.tx.inputs[0].witnesses[0].arguments[0];
          // Must stay 64 bytes even for sighash mode 1 or 2!
          expect(bipSig, hasLength(64));
          expect(
            verifySchemeDigestSignature(
              encoding: bip340SignatureEncoding,
              signature: bipSig,
              digest: bipPlan.requests.single.digest,
              publicKey: bip340Key.publicKey,
            ),
            isTrue,
          );
        }
      },
    );

    test(
      'P-256 2-of-3 multisig resolves expectedPublicKey per slot from bitfield + keys',
      () {
        final k1 = LotusSchemeKeyPair.p256(_hex('${'00' * 31}0b'));
        final k2 = LotusSchemeKeyPair.p256(_hex('${'00' * 31}0c'));
        final k3 = LotusSchemeKeyPair.p256(_hex('${'00' * 31}0d'));
        final script = Uint8List.fromList(const [0x4e]);
        final leafHex = HEX.encode(branchLeaf(script));
        final artifact = LotusContractArtifact.fromJson({
          'schema': lotusContractArtifactSchema,
          'target': lotusContractArtifactTarget,
          'contract': 'P256Multisig2of3',
          'kind': 'contract',
          'constructor': [
            {'name': 'k1', 'type': 'Bytes(33)'},
            {'name': 'k2', 'type': 'Bytes(33)'},
            {'name': 'k3', 'type': 'Bytes(33)'},
          ],
          'bindings': [
            {
              'name': 'k1',
              'type': 'Bytes(33)',
              'value': HEX.encode(k1.publicKey),
            },
            {
              'name': 'k2',
              'type': 'Bytes(33)',
              'value': HEX.encode(k2.publicKey),
            },
            {
              'name': 'k3',
              'type': 'Bytes(33)',
              'value': HEX.encode(k3.publicKey),
            },
          ],
          'methods': [
            {
              'name': 'spend',
              'invocation': 'spend',
              'args': [
                {'name': 'signers', 'type': 'Bytes(1)'},
                {
                  'name': 'sig1',
                  'type': 'Bytes(64)',
                  'encoding': p256SignatureEncoding,
                  'signs': {
                    'sighash': 1,
                    'keys': ['k1', 'k2', 'k3'],
                    'bitfield': 'signers',
                    'index': 0,
                  },
                },
                {
                  'name': 'sig2',
                  'type': 'Bytes(64)',
                  'encoding': p256SignatureEncoding,
                  'signs': {
                    'sighash': 1,
                    'keys': ['k1', 'k2', 'k3'],
                    'bitfield': 'signers',
                    'index': 1,
                  },
                },
              ],
              'scriptHex': '4e',
              'leaf': leafHex,
              'proof': const <String>[],
              'root': leafHex,
            },
          ],
          'policy': {
            'branches': [leafHex],
            'paths': const [
              [0],
            ],
            'root': leafHex,
            'treeRecipe': lotusContractTreeRecipe,
          },
        });

        final plan = prepareContractTransaction(
          chainId: chainId,
          inputs: [
            ContractSpendInput(
              prevTxid: _hex('14' * 32),
              prevIndex: 0,
              coin: V2Output.payment(BigInt.from(50000), artifact.root),
              witnesses: [
                ContractWitnessSpec(
                  artifact: artifact,
                  methodName: 'spend',
                  // Bitfield 0x05 selects k1 (bit 0) and k3 (bit 2).
                  args: {
                    'signers': Uint8List.fromList(const [0x05]),
                    'sig1': null,
                    'sig2': null,
                  },
                ),
              ],
            ),
          ],
          outputs: [V2Output.payment(BigInt.from(40000), aliceKey.branchRoot)],
        );

        expect(plan.requests, hasLength(2));
        expect(plan.requests[0].expectedPublicKey, equals(k1.publicKey));
        expect(plan.requests[1].expectedPublicKey, equals(k3.publicKey));
        expect(plan.requests[0].mode, equals(V2SigMode.ownInputAllOutputs));
        expect(plan.requests[1].mode, equals(V2SigMode.ownInputAllOutputs));

        final byPubHex = {
          HEX.encode(k1.publicKey): k1,
          HEX.encode(k2.publicKey): k2,
          HEX.encode(k3.publicKey): k3,
        };
        final finalized = signContractTransaction(
          plan,
          resolveKey: (_) => fail('must not call BIP340 resolveKey'),
          resolveSchemeKey: (req) =>
              byPubHex[HEX.encode(req.expectedPublicKey!)],
          auxRand: _zeros32,
        );
        expect(
          verifyP256EcdsaRaw(
            finalized.tx.inputs[0].witnesses[0].arguments[1],
            plan.requests[0].digest,
            k1.publicKey,
          ),
          isTrue,
        );
        expect(
          verifyP256EcdsaRaw(
            finalized.tx.inputs[0].witnesses[0].arguments[2],
            plan.requests[1].digest,
            k3.publicKey,
          ),
          isTrue,
        );
      },
    );

    test(
      'Ed25519 and ML-DSA-44/65/87 use exact placeholder lengths, price fees accurately, fail closed on local sign, and finalize with external signatures',
      () {
        final cases = [
          (
            name: 'Ed25519Vault',
            encoding: ed25519SignatureEncoding,
            keyLen: 32,
            sigLen: 64,
            alg: 2,
            sighash: 1,
          ),
          (
            name: 'MlDsa44Vault',
            encoding: mlDsa44SignatureEncoding,
            keyLen: 1312,
            sigLen: 2420,
            alg: 4,
            sighash: 0,
          ),
          (
            name: 'MlDsa65Vault',
            encoding: mlDsa65SignatureEncoding,
            keyLen: 1952,
            sigLen: 3309,
            alg: 5,
            sighash: 1,
          ),
          (
            name: 'MlDsa87Vault',
            encoding: mlDsa87SignatureEncoding,
            keyLen: 2592,
            sigLen: 4627,
            alg: 6,
            sighash: 2,
          ),
        ];

        for (final c in cases) {
          final pub = Uint8List(c.keyLen)..fillRange(0, c.keyLen, 0x42);
          final artifact = buildSchemeArtifact(
            contractName: c.name,
            keyType: 'Bytes(${c.keyLen})',
            pubkeyBytes: pub,
            sigType: 'Bytes(${c.sigLen})',
            sigEncoding: c.encoding,
            sighashMode: c.sighash,
            algorithm: c.alg,
          );
          final plan = prepareContractTransaction(
            chainId: chainId,
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('15' * 32),
                prevIndex: 0,
                coin: V2Output.payment(BigInt.from(1000000), artifact.root),
                witnesses: [
                  ContractWitnessSpec(
                    artifact: artifact,
                    methodName: 'spend',
                    args: const {'signature': null},
                  ),
                ],
              ),
            ],
            outputs: [
              V2Output.payment(BigInt.from(500000), aliceKey.branchRoot),
            ],
          );

          final req = plan.requests.single;
          expect(req.encoding, equals(c.encoding));
          expect(req.mode.byte, equals(c.sighash));
          expect(req.appendModeByte, isFalse);
          expect(req.rawSignatureLength, equals(c.sigLen));
          expect(req.wireSignatureLength, equals(c.sigLen));
          expect(req.expectedPublicKey, equals(pub));

          final fee = plan.estimateFee(feePolicy);
          expect(fee.wireBytes, equals(plan.projectedWireBytes));
          // Wire bytes must include full signature + CompactSize framing.
          expect(fee.wireBytes, greaterThan(c.sigLen + c.keyLen));

          // Local signing without external signer MUST fail closed (never BIP340!).
          expect(
            () => signContractTransaction(
              plan,
              resolveKey: (_) => fail('must never fall back to BIP340'),
              auxRand: _zeros32,
            ),
            throwsA(
              isA<UnsupportedSignatureSchemeException>().having(
                (e) => e.encoding,
                'encoding',
                c.encoding,
              ),
            ),
          );

          // Wrong signature length (e.g. 64 bytes for ML-DSA or +1 mode byte) rejected.
          expect(
            () => finalizeContractTransaction(plan, {
              req.key: Uint8List(c.sigLen + 1),
            }),
            throwsArgumentError,
          );

          // External signature of exact length finalizes cleanly without mode byte.
          final extSig = Uint8List(c.sigLen)..fillRange(0, c.sigLen, 0x7a);
          final finalized = signContractTransaction(
            plan,
            resolveKey: (_) => fail('must never fall back to BIP340'),
            signExternal: (r) {
              expect(r.encoding, equals(c.encoding));
              return extSig;
            },
            auxRand: _zeros32,
          );
          expect(finalized.wire.length, equals(plan.projectedWireBytes));
          expect(
            finalized.tx.inputs[0].witnesses[0].arguments[0],
            equals(extSig),
          );
        }
      },
    );

    test(
      'fails closed on shrincs-signature, unknown schemes, and contradictory sighash modes',
      () {
        final shrincsPub = Uint8List(48)..fillRange(0, 48, 0xab);
        final shrincsScript = Uint8List.fromList(const [0x4e]);
        final shrincsLeaf = HEX.encode(branchLeaf(shrincsScript));
        final shrincsArtifact = LotusContractArtifact.fromJson({
          'schema': lotusContractArtifactSchema,
          'target': lotusContractArtifactTarget,
          'contract': 'ShrincsVault',
          'kind': 'contract',
          'constructor': [
            {'name': 'owner', 'type': 'Bytes(48)'},
          ],
          'bindings': [
            {
              'name': 'owner',
              'type': 'Bytes(48)',
              'value': HEX.encode(shrincsPub),
            },
          ],
          'methods': [
            {
              'name': 'spend',
              'invocation': 'spend',
              'args': [
                {
                  'name': 'signature',
                  'type': 'Bytes(5777)',
                  'encoding': shrincsSignatureEncoding,
                  'signs': {'sighash': 0, 'key': 'owner'},
                },
              ],
              'scriptHex': '4e',
              'leaf': shrincsLeaf,
              'proof': const <String>[],
              'root': shrincsLeaf,
            },
          ],
          'policy': {
            'branches': [shrincsLeaf],
            'paths': const [
              [0],
            ],
            'root': shrincsLeaf,
            'treeRecipe': lotusContractTreeRecipe,
          },
        });

        expect(
          () => prepareContractTransaction(
            chainId: chainId,
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('16' * 32),
                prevIndex: 0,
                coin: V2Output.payment(
                  BigInt.from(50000),
                  shrincsArtifact.root,
                ),
                witnesses: [
                  ContractWitnessSpec(
                    artifact: shrincsArtifact,
                    methodName: 'spend',
                    args: const {'signature': null},
                  ),
                ],
              ),
            ],
            outputs: [
              V2Output.payment(BigInt.from(40000), aliceKey.branchRoot),
            ],
          ),
          throwsA(
            isA<UnsupportedSignatureSchemeException>().having(
              (e) => e.encoding,
              'encoding',
              shrincsSignatureEncoding,
            ),
          ),
        );

        // Unknown signature encoding fails closed.
        final unknownArtifact = buildSchemeArtifact(
          contractName: 'UnknownSchemeVault',
          keyType: 'Bytes(32)',
          pubkeyBytes: Uint8List(32),
          sigType: 'Bytes(64)',
          sigEncoding: 'falcon-512-signature',
          sighashMode: 0,
          algorithm: 0,
        );
        expect(
          () => prepareContractTransaction(
            chainId: chainId,
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('17' * 32),
                prevIndex: 0,
                coin: V2Output.payment(
                  BigInt.from(50000),
                  unknownArtifact.root,
                ),
                witnesses: [
                  ContractWitnessSpec(
                    artifact: unknownArtifact,
                    methodName: 'spend',
                    args: const {'signature': null},
                  ),
                ],
              ),
            ],
            outputs: [
              V2Output.payment(BigInt.from(40000), aliceKey.branchRoot),
            ],
          ),
          throwsA(
            isA<UnsupportedSignatureSchemeException>().having(
              (e) => e.encoding,
              'encoding',
              'falcon-512-signature',
            ),
          ),
        );

        // Contradictory explicit slot mode vs artifact signs.sighash fails closed.
        final p256Key = LotusSchemeKeyPair.p256(_hex('${'00' * 31}0b'));
        final p256Mode1 = buildSchemeArtifact(
          contractName: 'P256Mode1',
          keyType: 'Bytes(33)',
          pubkeyBytes: p256Key.publicKey,
          sigType: 'Bytes(64)',
          sigEncoding: p256SignatureEncoding,
          sighashMode: 1,
          algorithm: 1,
        );
        expect(
          () => prepareContractTransaction(
            chainId: chainId,
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('18' * 32),
                prevIndex: 0,
                coin: V2Output.payment(BigInt.from(50000), p256Mode1.root),
                witnesses: [
                  ContractWitnessSpec(
                    artifact: p256Mode1,
                    methodName: 'spend',
                    args: {'signature': const LotusSignatureSlot.full()},
                  ),
                ],
              ),
            ],
            outputs: [
              V2Output.payment(BigInt.from(40000), aliceKey.branchRoot),
            ],
          ),
          throwsArgumentError,
        );

        // Unsupported signs.sighash (e.g. 3) fails closed.
        final badSighashScript = Uint8List.fromList(const [0x4e]);
        final badSighashLeaf = HEX.encode(branchLeaf(badSighashScript));
        final badSighashArtifact = LotusContractArtifact.fromJson({
          'schema': lotusContractArtifactSchema,
          'target': lotusContractArtifactTarget,
          'contract': 'BadSighash',
          'kind': 'contract',
          'constructor': const <Map<String, dynamic>>[],
          'bindings': const <Map<String, dynamic>>[],
          'methods': [
            {
              'name': 'spend',
              'invocation': 'spend',
              'args': [
                {
                  'name': 'signature',
                  'type': 'Bytes(64)',
                  'encoding': p256SignatureEncoding,
                  'signs': {'sighash': 3},
                },
              ],
              'scriptHex': '4e',
              'leaf': badSighashLeaf,
              'proof': const <String>[],
              'root': badSighashLeaf,
            },
          ],
          'policy': {
            'branches': [badSighashLeaf],
            'paths': const [
              [0],
            ],
            'root': badSighashLeaf,
            'treeRecipe': lotusContractTreeRecipe,
          },
        });
        expect(
          () => prepareContractTransaction(
            chainId: chainId,
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('19' * 32),
                prevIndex: 0,
                coin: V2Output.payment(
                  BigInt.from(50000),
                  badSighashArtifact.root,
                ),
                witnesses: [
                  ContractWitnessSpec(
                    artifact: badSighashArtifact,
                    methodName: 'spend',
                    args: const {'signature': null},
                  ),
                ],
              ),
            ],
            outputs: [
              V2Output.payment(BigInt.from(40000), aliceKey.branchRoot),
            ],
          ),
          throwsA(isA<V2FormatException>()),
        );
      },
    );
  });
}
