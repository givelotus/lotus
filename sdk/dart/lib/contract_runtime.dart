/// Generic Lotus `lotus/contract-artifact/2` transaction runtime for Dart.
///
/// Byte-exact peer to `@givelotus/compiler/transaction-runtime` and
/// `python/lotus_v2_transaction_runtime.py`:
/// - `ContractArtifact.fromJson(...)` & `assertContractArtifact(...)`
/// - `prepareTransactionCall(intent)` & `finalizeTransactionCall(plan, signatures)`
/// - `estimateTransactionCuAndFee(intent)` & `simulateFeeAndAdjustChange(intent)`
/// - C14a token burn, C14b indexed byte fee, P05 `cu-share` & static VM cost
/// - P01 BIP-340 signing modes (`FULL`, `OWN_INPUT_ALL_OUTPUTS`,
///   `OWN_INPUT_ONE_OUTPUT`, `ABSTAIN`)
///
/// Browser safe: no `dart:io`.
library;

export 'src/v2/contract_artifact.dart';
export 'src/v2/fees.dart';
export 'src/v2/hash.dart' show LotusCommitmentDomain;
export 'src/v2/transaction_runtime.dart';
export 'src/v2/vm_cost.dart';
