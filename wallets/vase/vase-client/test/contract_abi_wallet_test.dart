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
        verifyV2Signature(sig, transferPlan.requests.single.digest, holder.xOnlyPublicKey),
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
        expect(verifyV2Signature(sig, req.digest, holder.xOnlyPublicKey), isTrue);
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
          ContractMintInput(
            artifact: wrappedToken,
            methodName: 'mint_wrapped',
          ),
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
                args: {'wrapped_token': wrappedToken.root, 'withdraw_amount': 400},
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
        verifyV2Signature(sig, swapPlan.requests.single.digest, holder.xOnlyPublicKey),
        isTrue,
      );
    },
  );
}
