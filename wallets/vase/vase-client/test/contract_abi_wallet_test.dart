import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/wallet/wallet.dart';

import 'support/fake_chronik.dart';
import 'support/v2_fixture.dart';

Uint8List _hex(String h) => Uint8List.fromList(HEX.decode(h));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  final fixtureJson =
      jsonDecode(
            File(
              '../../../sdk/dart/test/fixtures/v2/canonical_contract_artifacts.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  final artifactsJson = fixtureJson['artifacts'] as Map<String, dynamic>;
  final issuerKey = V2KeyPair.fromSecret(
    _hex(fixtureJson['issuerSecret'] as String),
  );
  final metaHash = _hex(fixtureJson['metaHash'] as String);
  final underlyingToken = _hex(fixtureJson['underlyingToken'] as String);
  final tokenB = _hex(fixtureJson['tokenB'] as String);

  late LotusContractArtifact stdRules;
  late LotusContractArtifact lrc20Mint;
  late LotusContractArtifact statefulRules;
  late LotusContractArtifact statefulMint;
  late LotusContractArtifact wrappedVault;
  late LotusContractArtifact wrappedToken;
  late LotusContractArtifact dexPool;
  late Wallet wallet;

  setUp(() {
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
    final chronik = FakeChronik();
    wallet = Wallet(
      fixtureKeys(),
      chronik: chronik.client,
      socketFactory: (_) async => FakeSocket(),
      auxRand: () => Uint8List(32),
    );
  });

  test(
    'Vase Wallet builds & signs Stateless LRC-20 mint + [[0, 1]] multi-branch transfer',
    () {
      final holder = wallet.keys.receiveKey.key;
      final recipient = wallet.keys.changeKey(0).key;

      final mintPlan = wallet.prepareContractCall(
        inputs: [
          ContractSpendInput(
            prevTxid: _hex('10' * 32),
            prevIndex: 0,
            coin: V2Output.payment(BigInt.from(50000), holder.branchRoot),
            witnesses: [KeyHashWitnessSpec.forKey(holder)],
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
            ownerBranch: holder.branchRoot,
            transferRulesBranch: stdRules.root,
          ),
          V2Output.payment(BigInt.from(40000), holder.branchRoot),
        ],
      );

      final mintFinal = wallet.signContractCall(
        mintPlan,
        extraKeys: {HEX.encode(issuerKey.xOnlyPublicKey): issuerKey},
      );
      expect(mintFinal.tx.inputs[1].isMint, isTrue);

      final transferPlan = wallet.prepareContractCall(
        inputs: [
          ContractSpendInput(
            prevTxid: mintFinal.txid,
            prevIndex: 0,
            coin: mintFinal.tx.outputs[0],
            pathIndex: 0,
            witnesses: [
              KeyHashWitnessSpec.forKey(holder),
              ContractWitnessSpec(artifact: stdRules, methodName: 'transfer'),
            ],
          ),
        ],
        outputs: [
          V2Output.token(
            value: BigInt.from(750),
            tokenId: lrc20Mint.root,
            ownerBranch: recipient.branchRoot,
            transferRulesBranch: stdRules.root,
          ),
          V2Output.token(
            value: BigInt.from(250),
            tokenId: lrc20Mint.root,
            ownerBranch: holder.branchRoot,
            transferRulesBranch: stdRules.root,
          ),
        ],
      );

      final transferFinal = wallet.signContractCall(transferPlan);
      expect(transferPlan.requests.length, 1);
      final sig = transferFinal.tx.inputs[0].witnesses[0].arguments[0];
      expect(
        verifyV2Signature(
          sig,
          transferPlan.requests.single.digest,
          holder.xOnlyPublicKey,
        ),
        isTrue,
      );
    },
  );

  test(
    'Vase Wallet builds & signs Stateful LRC-20 2-to-1 merge with stateRoot',
    () {
      final holder = wallet.keys.receiveKey.key;
      final s60 = stateHash([
        encodeLotusInt128(BigInt.from(60)),
        encodeLotusInt128(BigInt.from(10)),
      ]);
      final s40 = stateHash([
        encodeLotusInt128(BigInt.from(40)),
        encodeLotusInt128(BigInt.from(10)),
      ]);
      final s100 = stateHash([
        encodeLotusInt128(BigInt.from(100)),
        encodeLotusInt128(BigInt.from(10)),
      ]);

      final plan = wallet.prepareContractCall(
        inputs: [
          ContractSpendInput(
            prevTxid: _hex('21' * 32),
            prevIndex: 0,
            coin: V2Output.token(
              value: BigInt.from(600),
              tokenId: statefulMint.root,
              ownerBranch: holder.branchRoot,
              transferRulesBranch: statefulRules.root,
              stateRoot: s60,
            ),
            witnesses: [
              KeyHashWitnessSpec.forKey(holder),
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
            coin: V2Output.token(
              value: BigInt.from(400),
              tokenId: statefulMint.root,
              ownerBranch: holder.branchRoot,
              transferRulesBranch: statefulRules.root,
              stateRoot: s40,
            ),
            witnesses: [
              KeyHashWitnessSpec.forKey(holder),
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
            tokenId: statefulMint.root,
            ownerBranch: holder.branchRoot,
            transferRulesBranch: statefulRules.root,
            stateRoot: s100,
          ),
        ],
      );

      final finalized = wallet.signContractCall(plan);
      expect(finalized.tx.inputs.length, 2);
      expect(plan.requests.length, 2);
      for (final req in plan.requests) {
        final sig = finalized
            .tx
            .inputs[req.inputIndex]
            .witnesses[req.witnessIndex]
            .arguments[req.argumentIndex];
        expect(
          verifyV2Signature(sig, req.digest, holder.xOnlyPublicKey),
          isTrue,
        );
      }
    },
  );

  test(
    'Vase Wallet builds & signs Wrapped-Token Vault atomic deposit+mint and burn+withdraw',
    () {
      final holder = wallet.keys.receiveKey.key;
      final vaultState = stateHash([wrappedToken.root]);
      final vaultCoin = V2Output.token(
        value: BigInt.from(1000),
        tokenId: underlyingToken,
        ownerBranch: wrappedVault.root,
        transferRulesBranch: stdRules.root,
        stateRoot: vaultState,
      );
      final wrappedCoin = V2Output.token(
        value: BigInt.from(1000),
        tokenId: wrappedToken.root,
        ownerBranch: holder.branchRoot,
        transferRulesBranch: stdRules.root,
      );

      final depositPlan = wallet.prepareContractCall(
        inputs: [
          ContractSpendInput(
            prevTxid: _hex('31' * 32),
            prevIndex: 0,
            coin: V2Output.token(
              value: BigInt.from(1000),
              tokenId: underlyingToken,
              ownerBranch: holder.branchRoot,
              transferRulesBranch: stdRules.root,
            ),
            witnesses: [
              KeyHashWitnessSpec.forKey(holder),
              ContractWitnessSpec(artifact: stdRules, methodName: 'transfer'),
            ],
          ),
          ContractMintInput(artifact: wrappedToken, methodName: 'mint_wrapped'),
        ],
        outputs: [vaultCoin, wrappedCoin],
      );
      final depositFinal = wallet.signContractCall(depositPlan);
      expect(depositFinal.tx.inputs[1].isMint, isTrue);

      final withdrawPlan = wallet.prepareContractCall(
        inputs: [
          ContractSpendInput(
            prevTxid: depositFinal.txid,
            prevIndex: 0,
            coin: vaultCoin,
            witnesses: [
              ContractWitnessSpec(
                artifact: wrappedVault,
                methodName: 'withdraw',
                args: {
                  'wrapped_token': wrappedToken.root,
                  'withdraw_amount': 400,
                },
              ),
              ContractWitnessSpec(artifact: stdRules, methodName: 'transfer'),
            ],
          ),
          ContractSpendInput(
            prevTxid: depositFinal.txid,
            prevIndex: 1,
            coin: wrappedCoin,
            witnesses: [
              KeyHashWitnessSpec.forKey(holder),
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
            ownerBranch: holder.branchRoot,
            transferRulesBranch: stdRules.root,
          ),
          V2Output.token(
            value: BigInt.from(600),
            tokenId: wrappedToken.root,
            ownerBranch: holder.branchRoot,
            transferRulesBranch: stdRules.root,
          ),
        ],
      );
      final withdrawFinal = wallet.signContractCall(withdrawPlan);
      expect(withdrawFinal.tx.inputs.length, 2);
    },
  );

  test(
    'Vase Wallet builds & signs Atomic DEX Swap (user token UTXO + pool UTXOs in 1 tx)',
    () {
      final holder = wallet.keys.receiveKey.key;
      final swapPlan = wallet.prepareContractCall(
        inputs: [
          ContractSpendInput(
            prevTxid: _hex('41' * 32),
            prevIndex: 0,
            coin: V2Output.token(
              value: BigInt.from(100000),
              tokenId: underlyingToken,
              ownerBranch: dexPool.root,
              transferRulesBranch: stdRules.root,
            ),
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
            coin: V2Output.token(
              value: BigInt.from(100000),
              tokenId: tokenB,
              ownerBranch: dexPool.root,
              transferRulesBranch: stdRules.root,
            ),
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
            coin: V2Output.token(
              value: BigInt.from(10000),
              tokenId: underlyingToken,
              ownerBranch: holder.branchRoot,
              transferRulesBranch: stdRules.root,
            ),
            witnesses: [
              KeyHashWitnessSpec.forKey(holder),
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
            ownerBranch: holder.branchRoot,
            transferRulesBranch: stdRules.root,
          ),
        ],
      );

      final swapFinal = wallet.signContractCall(swapPlan);
      expect(swapFinal.tx.inputs.length, 3);
      expect(swapPlan.requests.length, 1);
      final sig = swapFinal.tx.inputs[2].witnesses[0].arguments[0];
      expect(
        verifyV2Signature(
          sig,
          swapPlan.requests.single.digest,
          holder.xOnlyPublicKey,
        ),
        isTrue,
      );
    },
  );

  group('Vase Wallet read-only inputs & fee estimation', () {
    final indexedRates = FeeParameters(
      relayAtomsPerKcu: BigInt.from(10000),
      floorAtomsPerKcu: BigInt.from(10000),
      dustLimitAtoms: BigInt.from(546),
    );
    final feePolicy = FeePolicy(parameters: indexedRates);

    test(
      'prepareContractCall + signContractCall attach reads across all sighash modes and validate limits/duplicates',
      () {
        final holder = wallet.keys.receiveKey.key;
        final read1 = LotusReadInput(txid: _hex('55' * 32), index: 0);
        final read2 = LotusReadInput(txid: _hex('66' * 32), index: 1);
        final coin = V2Output.payment(BigInt.from(50000), holder.branchRoot);
        final out = V2Output.payment(BigInt.from(40000), holder.branchRoot);

        for (final mode in V2SigMode.values) {
          final plan = wallet.prepareContractCall(
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('10' * 32),
                prevIndex: 0,
                coin: coin,
                witnesses: [KeyHashWitnessSpec.forKey(holder, mode: mode)],
              ),
            ],
            reads: [read1, read2],
            outputs: [out],
          );
          expect(plan.unsignedTx.reads, equals([read1, read2]));

          final finalized = wallet.signContractCall(plan);
          expect(finalized.tx.reads, equals([read1, read2]));
          expect(finalized.wire.length, equals(plan.projectedWireBytes));

          final decoded = V2Transaction.decode(finalized.wire);
          expect(decoded.reads, equals([read1, read2]));
          expect(
            decoded.identities(wallet.network.chainId).readsRoot,
            isNotNull,
          );

          final sig = finalized.tx.inputs[0].witnesses[0].arguments[0];
          expect(sig.length, equals(mode == V2SigMode.full ? 64 : 65));
          expect(
            verifyV2Signature(
              sig,
              plan.requests.single.digest,
              holder.xOnlyPublicKey,
            ),
            isTrue,
          );

          final withoutSecondRead = wallet.prepareContractCall(
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('10' * 32),
                prevIndex: 0,
                coin: coin,
                witnesses: [KeyHashWitnessSpec.forKey(holder, mode: mode)],
              ),
            ],
            reads: [read1],
            outputs: [out],
          );
          expect(
            withoutSecondRead.requests.single.digest,
            isNot(equals(plan.requests.single.digest)),
          );
        }

        // Rejects inputs.length + reads.length > maxV2Inputs (1 + 256 = 257).
        expect(
          () => wallet.prepareContractCall(
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('10' * 32),
                prevIndex: 0,
                coin: coin,
                witnesses: [KeyHashWitnessSpec.forKey(holder)],
              ),
            ],
            reads: [
              for (var i = 0; i < maxV2Inputs; i++)
                LotusReadInput(txid: _hex('77' * 32), index: i),
            ],
            outputs: [out],
          ),
          throwsA(isA<V2FormatException>()),
        );

        // Rejects duplicate read outpoints and spend+read overlap.
        expect(
          () => wallet.prepareContractCall(
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('10' * 32),
                prevIndex: 0,
                coin: coin,
                witnesses: [KeyHashWitnessSpec.forKey(holder)],
              ),
            ],
            reads: [read1, read1],
            outputs: [out],
          ),
          throwsA(isA<V2FormatException>()),
        );
        expect(
          () => wallet.prepareContractCall(
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('10' * 32),
                prevIndex: 0,
                coin: coin,
                witnesses: [KeyHashWitnessSpec.forKey(holder)],
              ),
            ],
            reads: [LotusReadInput(txid: _hex('10' * 32), index: 0)],
            outputs: [out],
          ),
          throwsA(isA<V2FormatException>()),
        );
      },
    );

    test(
      'quoteContractCall & estimateContractCallFee account for +41 bytes per read with no dust removal credit',
      () {
        final indexedWallet = Wallet(
          fixtureKeys(),
          chronik: FakeChronik().client,
          socketFactory: (_) async => FakeSocket(),
          policy: V2FeePolicy.indexed(indexedRates),
          auxRand: () => Uint8List(32),
        );
        final holder = indexedWallet.keys.receiveKey.key;
        final coin = V2Output.payment(BigInt.from(50000), holder.branchRoot);
        final out1 = V2Output.payment(BigInt.from(20000), holder.branchRoot);
        final out2 = V2Output.payment(
          BigInt.from(20000),
          indexedWallet.keys.changeKey(0).key.branchRoot,
        );
        final reads = [
          LotusReadInput(txid: _hex('81' * 32), index: 0),
          LotusReadInput(txid: _hex('82' * 32), index: 1),
        ];

        final quoteNoReads = indexedWallet.quoteContractCall(
          inputs: [
            ContractSpendInput(
              prevTxid: _hex('10' * 32),
              prevIndex: 0,
              coin: coin,
              witnesses: [KeyHashWitnessSpec.forKey(holder)],
            ),
          ],
          outputs: [out1, out2],
        );
        final quoteWithReads = indexedWallet.quoteContractCall(
          inputs: [
            ContractSpendInput(
              prevTxid: _hex('10' * 32),
              prevIndex: 0,
              coin: coin,
              witnesses: [KeyHashWitnessSpec.forKey(holder)],
            ),
          ],
          reads: reads,
          outputs: [out1, out2],
        );

        expect(
          quoteWithReads.wireBytes - quoteNoReads.wireBytes,
          equals(readInputBytes * reads.length),
        );
        expect(
          quoteWithReads.transactionCostCu - quoteNoReads.transactionCostCu,
          equals(BigInt.from(2 * readInputBytes * reads.length)),
        );
        expect(quoteNoReads.relay.removalDiscountAtoms, equals(BigInt.zero));
        expect(quoteWithReads.relay.removalDiscountAtoms, equals(BigInt.zero));

        // Explicit FeePolicy override works on wallets without an indexed policy.
        final explicitQuote = wallet.quoteContractCall(
          inputs: [
            ContractSpendInput(
              prevTxid: _hex('10' * 32),
              prevIndex: 0,
              coin: coin,
              witnesses: [KeyHashWitnessSpec.forKey(holder)],
            ),
          ],
          reads: reads,
          outputs: [out1, out2],
          feePolicy: feePolicy,
        );
        expect(explicitQuote.wireBytes, equals(quoteWithReads.wireBytes));
        expect(
          explicitQuote.requiredFeeAtoms,
          equals(quoteWithReads.requiredFeeAtoms),
        );
      },
    );
  });

  group('Vase Wallet non-BIP340 signature scheme handling', () {
    final feePolicy = FeePolicy(
      parameters: FeeParameters(
        relayAtomsPerKcu: BigInt.from(10000),
        floorAtomsPerKcu: BigInt.from(10000),
        dustLimitAtoms: BigInt.from(546),
      ),
    );

    LotusContractArtifact schemeArtifact({
      required String name,
      required String keyType,
      required Uint8List pubkey,
      required String sigType,
      required String encoding,
      required int sighash,
      required int algorithm,
    }) {
      final w = V2Writer()
        ..u8(sighash == 0 ? 0x00 : 0x4d + sighash)
        ..u8(0xc2);
      if (pubkey.isNotEmpty && pubkey.length <= 75) {
        w
          ..u8(pubkey.length)
          ..raw(pubkey);
      } else {
        w
          ..u8(0x4c)
          ..bytes(pubkey);
      }
      w
        ..u8(algorithm == 0 ? 0x00 : 0x4d + algorithm)
        ..u8(0xc6)
        ..u8(0x4e);
      final script = w.toBytes();
      final leafHex = HEX.encode(branchLeaf(script));
      return LotusContractArtifact.fromJson({
        'schema': lotusContractArtifactSchema,
        'target': lotusContractArtifactTarget,
        'contract': name,
        'kind': 'contract',
        'constructor': [
          {'name': 'owner', 'type': keyType},
        ],
        'bindings': [
          {'name': 'owner', 'type': keyType, 'value': HEX.encode(pubkey)},
        ],
        'methods': [
          {
            'name': 'spend',
            'invocation': 'spend',
            'args': [
              {
                'name': 'signature',
                'type': sigType,
                'encoding': encoding,
                'signs': {'sighash': sighash, 'key': 'owner'},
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
      'Vase signs bip340-signature and secp256k1-ecdsa-signature natively with derived HD keys (no mode byte on partial sighash)',
      () {
        final holder = wallet.keys.receiveKey.key;

        // 1. bip340-signature (CHECKDATASIG, sighash mode 1) -> 64 bytes, no suffix
        final bipArt = schemeArtifact(
          name: 'Bip340DataWallet',
          keyType: 'PublicKey',
          pubkey: holder.xOnlyPublicKey,
          sigType: 'Bytes(64)',
          encoding: bip340SignatureEncoding,
          sighash: 1,
          algorithm: 0,
        );
        final bipPlan = wallet.prepareContractCall(
          inputs: [
            ContractSpendInput(
              prevTxid: _hex('91' * 32),
              prevIndex: 0,
              coin: V2Output.payment(BigInt.from(50000), bipArt.root),
              witnesses: [
                ContractWitnessSpec(
                  artifact: bipArt,
                  methodName: 'spend',
                  args: const {'signature': null},
                ),
              ],
            ),
          ],
          outputs: [V2Output.payment(BigInt.from(40000), holder.branchRoot)],
        );
        expect(
          bipPlan.requests.single.encoding,
          equals(bip340SignatureEncoding),
        );
        expect(
          bipPlan.requests.single.mode,
          equals(V2SigMode.ownInputAllOutputs),
        );
        expect(bipPlan.requests.single.appendModeByte, isFalse);

        final bipFinal = wallet.signContractCall(bipPlan);
        final bipSig = bipFinal.tx.inputs[0].witnesses[0].arguments[0];
        expect(bipSig, hasLength(64));
        expect(
          verifySchemeDigestSignature(
            encoding: bip340SignatureEncoding,
            signature: bipSig,
            digest: bipPlan.requests.single.digest,
            publicKey: holder.xOnlyPublicKey,
          ),
          isTrue,
        );

        // 2. secp256k1-ecdsa-signature (CHECKDATASIG, sighash mode 1) -> auto-resolves derived key by compressedPublicKey!
        final secpArt = schemeArtifact(
          name: 'SecpEcdsaWallet',
          keyType: 'Bytes(33)',
          pubkey: holder.compressedPublicKey,
          sigType: 'Bytes(64)',
          encoding: secp256k1EcdsaSignatureEncoding,
          sighash: 1,
          algorithm: 3,
        );
        final secpPlan = wallet.prepareContractCall(
          inputs: [
            ContractSpendInput(
              prevTxid: _hex('92' * 32),
              prevIndex: 0,
              coin: V2Output.payment(BigInt.from(50000), secpArt.root),
              witnesses: [
                ContractWitnessSpec(
                  artifact: secpArt,
                  methodName: 'spend',
                  args: const {'signature': null},
                ),
              ],
            ),
          ],
          outputs: [V2Output.payment(BigInt.from(40000), holder.branchRoot)],
        );
        final secpFinal = wallet.signContractCall(secpPlan);
        final secpSig = secpFinal.tx.inputs[0].witnesses[0].arguments[0];
        expect(secpSig, hasLength(64));
        expect(
          verifySecp256k1EcdsaRaw(
            secpSig,
            secpPlan.requests.single.digest,
            holder.compressedPublicKey,
          ),
          isTrue,
        );
      },
    );

    test(
      'Vase signs p256-signature via schemeKeys and never falls back to BIP340',
      () {
        final holder = wallet.keys.receiveKey.key;
        final p256Key = LotusSchemeKeyPair.p256(_hex('${'00' * 31}0b'));
        final p256Art = schemeArtifact(
          name: 'P256Wallet',
          keyType: 'Bytes(33)',
          pubkey: p256Key.publicKey,
          sigType: 'Bytes(64)',
          encoding: p256SignatureEncoding,
          sighash: 2,
          algorithm: 1,
        );

        final plan = wallet.prepareContractCall(
          inputs: [
            ContractSpendInput(
              prevTxid: _hex('93' * 32),
              prevIndex: 0,
              coin: V2Output.payment(BigInt.from(50000), p256Art.root),
              witnesses: [
                ContractWitnessSpec(
                  artifact: p256Art,
                  methodName: 'spend',
                  args: const {'signature': null},
                ),
              ],
            ),
          ],
          outputs: [V2Output.payment(BigInt.from(40000), holder.branchRoot)],
        );
        expect(plan.requests.single.mode, equals(V2SigMode.ownInputOneOutput));
        expect(plan.requests.single.appendModeByte, isFalse);

        // Missing P-256 schemeKey must throw (never silently sign with BIP340 HD key).
        expect(() => wallet.signContractCall(plan), throwsStateError);

        final finalized = wallet.signContractCall(
          plan,
          schemeKeys: {HEX.encode(p256Key.publicKey): p256Key},
        );
        final sig = finalized.tx.inputs[0].witnesses[0].arguments[0];
        expect(sig, hasLength(64));
        expect(
          verifyP256EcdsaRaw(
            sig,
            plan.requests.single.digest,
            p256Key.publicKey,
          ),
          isTrue,
        );
      },
    );

    test(
      'Vase prices Ed25519 and ML-DSA-44/65/87 accurately and fails closed on local signContractCall',
      () {
        final holder = wallet.keys.receiveKey.key;
        final schemes = [
          (encoding: ed25519SignatureEncoding, keyLen: 32, sigLen: 64, alg: 2),
          (
            encoding: mlDsa44SignatureEncoding,
            keyLen: 1312,
            sigLen: 2420,
            alg: 4,
          ),
          (
            encoding: mlDsa65SignatureEncoding,
            keyLen: 1952,
            sigLen: 3309,
            alg: 5,
          ),
          (
            encoding: mlDsa87SignatureEncoding,
            keyLen: 2592,
            sigLen: 4627,
            alg: 6,
          ),
        ];

        for (final s in schemes) {
          final pub = Uint8List(s.keyLen)..fillRange(0, s.keyLen, 0x33);
          final art = schemeArtifact(
            name: 'Scheme${s.alg}Vault',
            keyType: 'Bytes(${s.keyLen})',
            pubkey: pub,
            sigType: 'Bytes(${s.sigLen})',
            encoding: s.encoding,
            sighash: 0,
            algorithm: s.alg,
          );
          final plan = wallet.prepareContractCall(
            inputs: [
              ContractSpendInput(
                prevTxid: _hex('94' * 32),
                prevIndex: 0,
                coin: V2Output.payment(BigInt.from(1000000), art.root),
                witnesses: [
                  ContractWitnessSpec(
                    artifact: art,
                    methodName: 'spend',
                    args: const {'signature': null},
                  ),
                ],
              ),
            ],
            outputs: [V2Output.payment(BigInt.from(500000), holder.branchRoot)],
          );

          final quote = wallet.estimateContractCallFee(
            plan,
            feePolicy: feePolicy,
          );
          expect(quote.wireBytes, equals(plan.projectedWireBytes));
          expect(plan.requests.single.wireSignatureLength, equals(s.sigLen));

          // Fails closed without signExternal — never silently signs with BIP340.
          expect(
            () => wallet.signContractCall(plan),
            throwsA(
              isA<UnsupportedSignatureSchemeException>().having(
                (e) => e.encoding,
                'encoding',
                s.encoding,
              ),
            ),
          );

          // External signer completes and matches quoted wire bytes.
          final extSig = Uint8List(s.sigLen)..fillRange(0, s.sigLen, 0x55);
          final finalized = wallet.signContractCall(
            plan,
            signExternal: (_) => extSig,
          );
          expect(finalized.wire.length, equals(quote.wireBytes));
        }
      },
    );

    test(
      'Vase fails closed on shrincs-signature and unknown signature encodings',
      () {
        final holder = wallet.keys.receiveKey.key;
        final leafHex = HEX.encode(
          branchLeaf(Uint8List.fromList(const [0x4e])),
        );

        for (final enc in [
          shrincsSignatureEncoding,
          'unknown-scheme-signature',
        ]) {
          final art = LotusContractArtifact.fromJson({
            'schema': lotusContractArtifactSchema,
            'target': lotusContractArtifactTarget,
            'contract': 'UnsupportedVault',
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
                    'type': 'Bytes(5777)',
                    'encoding': enc,
                    'signs': {'sighash': 0},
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

          expect(
            () => wallet.prepareContractCall(
              inputs: [
                ContractSpendInput(
                  prevTxid: _hex('95' * 32),
                  prevIndex: 0,
                  coin: V2Output.payment(BigInt.from(50000), art.root),
                  witnesses: [
                    ContractWitnessSpec(
                      artifact: art,
                      methodName: 'spend',
                      args: const {'signature': null},
                    ),
                  ],
                ),
              ],
              outputs: [
                V2Output.payment(BigInt.from(40000), holder.branchRoot),
              ],
            ),
            throwsA(
              isA<UnsupportedSignatureSchemeException>().having(
                (e) => e.encoding,
                'encoding',
                enc,
              ),
            ),
          );
        }
      },
    );
  });
}
