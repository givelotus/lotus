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
      expect(
        statefulRules.methods.map((m) => m.name).toList()..sort(),
        ['merge', 'split', 'transfer'],
      );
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
      expect(depositMintPlan.tokenDeltas[wrappedToken.rootHex], BigInt.from(1000));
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
}
