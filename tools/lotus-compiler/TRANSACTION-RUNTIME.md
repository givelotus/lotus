# Explicit V2 transaction calls

`@givelotus/compiler/transaction-runtime` exposes `prepareTransactionCall(intent)` and `finalizeTransactionCall(plan, signatures)`. The maintained Python peer is `python/lotus_v2_transaction_runtime.py` (`prepare_transaction_call`, `finalize_transaction_call`). Both require every input coin, selected path, witness method, output, ChainID, and an explicit fee policy `fee` (below). They perform no RPC, signing, VM execution, lock or maturity check.

An intent has ordered `inputs` and `outputs`. A spend input gives its outpoint, sequence, resolved `coin`, `pathIndex`, and one `{artifact, methodName, args}` witness per index in `coin.paths[pathIndex]`. A mint input gives a token artifact, mint method, and witness args. Its token ID comes from the artifact root, and its positive delta is derived from checked per-token input/output sums. A mint Amount parameter is node-pushed and is absent from witness args. Each `Signature` arg names how its slot is filled (see [Signing modes](#signing-modes)); `null`/`None` means a FULL signature. A caller attaches 64-byte BIP340 signatures by request key `inputIndex:witnessIndex:argumentName` at finalization.

Outputs carry explicit `flags` (`0` native spendable, `1` token spendable, `2` native burn, `3` token burn), a `bigint`/checked Python `int` value, `tokenId` for flags 1 or 3, and `branches`/`paths`. Spendable outputs require ordered nonempty paths; burn outputs require `paths: []`. Amounts on wire are u64, and every amount must be in C16a's `MoneyRange`, `0..MAX_MONEY = 2^62`: each output value (native or token, spendable or burn), each spent coin's value, each mint amount (the positive token delta the node pushes) and the native fee. Per-asset sums use checked u128, so two token outputs of `2^62` each are valid only if the inputs cover them; minted, their sum is one mint amount and is rejected. The projected size counts each pending signature at its final length: 64 bytes in mode 00, 65 in modes 01 and 02.

The planner validates canonical framing, selected proof roots, positional witness counts, output policy grammar, asset accounting, duplicate outpoints, mint coverage, and fee floors. The tool candidate caps each script and argument at 8192 bytes, each proof at 64 siblings, each call at 32 arguments, each output at 16 branches and paths, and input/output counts at 256 (C06). These are tool bounds; the full network parameter manifest remains to be frozen. Plans report signature, VM invocation, contextual and block stages as `unavailable`. A required rules branch or successor path covenant becomes valid only when a validator executes every branch and applies chain context. See [browser-connect.md](../../docs/lotus/browser-connect.md) for how browser wallets accept partial `TransactionIntent`s with `$WALLET_FUNDING_INPUTS` and `$WALLET_FRESH_RECEIVE_POLICY` slots over W3C `MessagePort` channels before calling `prepareTransactionCall` and `finalizeTransactionCall`.

## Signing modes

P01 defines three CHECKSIG messages. A `Signature` arg selects one, or abstains:

| Value | Mode | The signature covers | Slot on the wire |
| --- | --- | --- | --- |
| `null` or `"FULL"` | 00 | the whole transaction (TxID and CoinsRoot) | 64 bytes |
| `"OWN_INPUT_ALL_OUTPUTS"` | 01 | the version, lock, this input and its coin, and every output | 64 bytes and `01` |
| `"OWN_INPUT_ONE_OUTPUT"` | 02 | the version, lock, this input and its coin, and the output at this input's index | 64 bytes and `02` |
| `"ABSTAIN"` | none | nothing; no request is made | empty |

Each request reports `mode` (0, 1 or 2) and `signingMode`, and its `digest` is the P01 message for that mode. The signer always returns the 64-byte BIP340 signature, and the planner appends the mode byte. Modes 01 and 02 are defined only for spends; a mint slot that asks for them is rejected. Mode 02 needs an output at the input's index. A partial-mode signature stays valid in any transaction that keeps what it covers, so another party can add inputs (and, in mode 02, outputs at other indices); a wallet must show the mode to the user.

`"ABSTAIN"` is for counting contracts such as k-of-n, where `if (checksig(s, key)) { n += 1; }` should count a missing signer as false. The planner leaves the slot empty: the plain forms `CHECKSIG` and `CHECKMULTISIG` push false for any signature that does not verify, the empty one included, and the VERIFY forms fail the script (P03, owner decision of 2026-12-15). There is no 64-zero abstain value. A slot read by `require(checksig(...))` compiles to `CHECKSIGVERIFY` and fails when it abstains.

`checkmultisig(bitfield, sig_1, .., sig_m, pk_1, .., pk_n)` takes its signatures like any other `Signature` slots: the caller supplies the bitfield argument naming the m keys that sign, and one signature for each of them in key order. If any of the m slots does not verify (an `"ABSTAIN"` slot, say) the plain call is false; a `require(checkmultisig(...))` compiles to `CHECKMULTISIGVERIFY` and fails the script.

## Fees

Pass `intent.fee = { parameters, maxFeeAtoms?, invocationCu? }`. The TypeScript and Python planners require `relayAtomsPerKcu`, `floorAtomsPerKcu`, and `dustLimitAtoms` from the same chain tip. Read the rates and dust limit from Chronik `GET /status` or `getfeerateinfo`. Both rates are in atoms per 1,000 cost units. The optional `invocationCu` map supplies known static script charges by `input:witness` index.

The planner measures the projected signed transaction. The cost is two cost units per serialized byte plus the static charge for each script invocation. It computes the relay-rate fee and the floor-rate fee separately, rounding each up to the next atom. The relay-rate fee gets a discount of one dust limit for each net coin removed. The planner takes the greater of that discounted fee and the floor-rate fee, then adds a burn of two dust limits for every token-bearing output.

`minimumFeeAtoms` reports the resulting relay minimum. `requiredFeeAtoms` includes an additional two times the rounded-up one-percent dust margin for each token-bearing output. `maxFeeAtoms` defaults to 100 times the minimum fee. Set an explicit limit to override it. The planner checks native spendable outputs against `dustLimitAtoms` and reports the cost and fee components in `feeRequirement`.

### Computing the fee and the change

With `intent.change = { output, index? }` the planner computes the fee itself. `output` is a native spendable output policy (flags 0; its value is ignored), placed at `index` (default: after the other outputs). The planner prices the final transaction, which has the same shape whatever the change value is, since values are fixed-width on the wire; it pays exactly `requiredFeeAtoms` and gives the change the rest. If that rest is below `dustLimitAtoms`, the change output is dropped and the rest is paid as fee, provided it covers the fee of the transaction without change and stays within `maxFeeAtoms`. If the inputs cannot cover the fee, the error names both amounts. The plan's `intent` is the resolved transaction (no `change` field) and `changeIndex` says where the change went, or `null`. Generated bindings accept the same `change` in their contexts.

`estimateTransactionCuAndFee(intent)` returns the same `FeeRequirement` for an intent without checking that it pays it (with `intent.change`, the change is priced in place). `simulateFeeAndAdjustChange(intent, { changeOutputIndex? })` sets an existing native output (by default the last native spendable one) to exactly the change and returns the adjusted intent; unlike `intent.change` it rejects change below the dust limit instead of dropping it. Both use the planner's fee model above, so their numbers are the ones the planner enforces.

## Generated bindings

The TypeScript and Python bindings from `generateContractTypeScript` / `generateContractPython` plan through this module. For a contract, `prepare<Method>(context, args)` takes a `ContractSpendContext`: the coin's outpoint, `coin`, optional `sequence`, `pathIndex` and `companions` (witnesses for the path's other branches, in path order), `otherInputs` such as fee-paying wallet coins, `inputIndex` for the contract input's position, `outputs`, optional `lock`, and `fee`. For a token, it takes a `ContractMintContext` with the other `inputs`. `finalize<Method>(plan, signatures)` takes signatures keyed by the plan's request keys. `contractSpendIntent`, `contractMintIntent` and `planInvokes` (Python `contract_spend_intent`, `contract_mint_intent`, `plan_invokes`) build the same intents without a generated class. The single-input `call-runtime` remains a byte-level primitive for fixtures and applies no fee policy.
