# Tokens

A Lotus token is named by the root of the script tree that may mint it. Token units move in ordinary outputs, are conserved per token ID, and are created only by a mint input that runs one of those scripts. Encodings are in [Serialization formats](serialization.md#tokens).

## Token identity

- A token ID is the root of its mint scripts: `TokenID = mint_root`, a branch root over the token's mint scripts, used directly. It is never zero.
- A token ID and a branch root are the same kind of value, so every script tree names a token whose ID is its root.
- A token ID identifies an immutable mint policy, not a unique invocation or organization. Two issuers who want different assets from otherwise identical code commit distinct constants in their programs; a script constructor should make that discriminator explicit.
- A token ID does not include the ChainID. The same ID names a token on every network and on both sides of a chain split, and an anchor coin that predates a split can be consumed once on each side. Wallets, indexers and registries key tokens by `(ChainID, TokenID)`.
- A token output sets `HAS_TOKEN` and carries the token ID; its `value` is a token amount ([Output flags](transactions.md#output-flags)).
- Token units are never interchangeable with native atoms, and tokens never pay native fees.
- A coinbase cannot carry or mint tokens ([Coinbase shape](transactions.md#coinbase-shape)).

## Mint inputs

A mint is an input with flags `03`. It resolves no coin and is not a consuming input.

| Field | Rule |
| --- | --- |
| `prev_txid` | The token ID: nonzero and equal to `mint_root` |
| `prev_index` | 0 |
| `sequence` | `ffffffff` |
| Authorization | One branch witness: mint script, membership proof and arguments |

- `mint_root` is computed from `Leaf(script)` and the supplied siblings exactly as a branch root is ([Scripts](scripts.md)). The root is already a domain-tagged BLAKE3 commitment, so it is not hashed again.
- The token ID, revealed script and membership proof are in the input's core; the method arguments are witness-only data, as with a spend input's branch witness.
- `input_count` counts mint inputs, and at most 256 of them (`MAX_MINTS`) fit one transaction ([Limits](transactions.md#limits)). A transaction that mints nothing carries no mint bytes.
- There is no native mint input.
- A real outpoint and a mint's pseudo-outpoint use different hash domains (`H_txid`, `H_branch`) and different flags.
- The node reads a mint input's `prev_txid` as the token ID (`src/validation.cpp:6430`; input flag 3 in `src/lotus_v2/transaction.h`).

### Mint policy

- A token's mint policy is a script tree like any branch.
- Several mint methods may be committed; only the one used is revealed. A single-script policy is the zero-sibling case.
- The spend/mint tag in the signature selector keeps a signature for one use from authorizing the other.

### Separate mint and spend trees

Spend and mint invocations use the same leaf function, so consensus does not distinguish a mint script from a spend script: any leaf of a tree can be proven in either kind of invocation.

- A design that needs both keeps them in separate trees.
- A token's mint scripts form the tree whose root is the token ID. Rules that must run on every spend form a second tree, which appears on outputs as a branch; the mint scripts name that second root as a constant.
- A mint script placed in a tree that outputs use as a required branch could be offered to satisfy that branch.

## Minting

| Rule | Reject reason |
| --- | --- |
| At most one mint input per token ID | `bad-txns-inputs-duplicate` |
| A mint input for a token whose outputs do not exceed its consuming inputs | `bad-txns-mint-without-positive-delta` |
| A token whose outputs exceed its consuming inputs with no mint input for it | `bad-txns-token-inflation` |

- Mint inputs exactly cover positive token deltas: one for every token whose output sum exceeds its consuming-input sum, and none for any other token.
- Exactly one matching mint input executes for each positive delta, in a dedicated mint context binding that token and delta.
- A mint input contributes no amount of its own; the positive delta is computed by accounting and bound into its invocation. It is at most `MAX_MONEY`, because the output total is ([Amounts](transactions.md#amounts)).
- Mint inputs may appear at any input position and are committed in wire order.
- Several mint inputs in one transaction mint several tokens.
- Two transactions minting the same token do not conflict through their mint inputs ([Coin resolution](transactions.md#coin-resolution)).

## Token conservation

For each token ID `a`, `I_a` is the sum of its consuming-input values and `O_a` the sum of its output values, token burns included ([Value accounting](transactions.md#value-accounting)).

| Case | Result |
| --- | --- |
| `O_a <= I_a` | The difference, and any `value` on a `0x03` token burn output, is burned |
| `O_a > I_a` | A mint input authorizes exactly the positive delta |

- Every token output a transaction creates, transfers, change and token burns included, owes a native token burn ([Costs and fees](costs-and-fees.md)).
- Token coins expire as other coins do. After a token coin's expiry height anyone may take its tokens, and no token script runs ([coin expiry](monetary.md#coin-expiry)).
- Consensus does not bound a token's total supply across mints; indexers sum supply with unbounded integers.

## What a token ID proves

- Holder authorization and transfer-policy preservation are separate obligations of the scripts.
- Program-derived identity lets the same policy authorize later mints; it is not intrinsically unique issuance.
- The chain shows only the mint leaves that have been used. A property of the policy, such as a cap or the absence of a backdoor leaf (including a leaf holding an unassigned `OP_SUCCESS_N` byte), holds only for someone who has the complete tree and recomputes its root. Indexers must not infer a token's policy from the mints they observe.
- A supply cap, revocation or circulating-supply claim needs authenticated cumulative state or an exclusively consumed initial allocation or authority. A stateless repeated signature check does not remember past issuance.
- A one-time mint consumes its unique anchor and checks the token-specific delta.
- New certificates do not revoke old ones. Consensus does not assume that an off-chain certificate disappears when replaced.
