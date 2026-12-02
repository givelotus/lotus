# EVM behavior translated into Lotus V2 transactions

Status: **architecture candidate, not EVM compatibility or a contract release**. The executable files use today's compiler. LC-1 listings use the proposed [language and policy ABI](../../script-abi.md#composition-proposal-lc-1-not-implemented); they deliberately have no generated artifacts until implemented. Economic parameters, genesis values, and D10–D14 remain outside this work.

| Conversion | Working evidence here | Proposed or different behavior |
| --- | --- | --- |
| [ERC20, cap, burn, allowance, permit](erc20.md) | Issuer signature and per-mint limit; repeated mint demonstrates why it is not a cap | Authenticated controller, allowance state and nonce permits; expiry and Ethereum signatures differ |
| [ERC721](erc721.md) | Reuses tested holder signature primitive only | Singleton issuance, collection identity, approvals, receiver acceptance; no callback |
| [Safe threshold, timelock, vesting](controls.md) | All three pairs of a 2-of-3 policy; bad signature rejection | Generic threshold helper, stateful key changes, operation tickets, linear vesting |
| [Escrow, 0x-style orders, Uniswap V2](markets.md) | Hash escrow claim/refund and lock operand checks; bounded swap arithmetic | Partial-fill roles, authenticated pool/reserve transitions, LP accounting; expiry/TWAP/callback differences |
| [Proxy upgrade and calls](upgrade-and-calls.md) | Existing CABI-08 linked-library test gate | Explicit authorized state migration; no delegatecall or synchronous reentrancy |

The [bootstrap correction](bootstrap.md) defines acyclic controller/authority/reserve/LP dependencies and external identity checks; it supersedes the original self-bound authority constructor. Its counterexamples are review obligations, not new executed cases.

These are behavioral decompositions. A passing authorization slice does not prove its surrounding protocol. Every proposed conversion states which coins carry authority, which transitions must execute, and which original behavior is unavailable. Primary EIPs and exact upstream source revisions are linked beside the relevant claims; [sources.json](sources.json) records immutable commits and source SHA-256 values. Local designs and recommendations are our inference, not claims made by those projects. No upstream contract code is copied into the Lotus sources.

## Run the executable slices

From the repository root, use an isolated Python 3.13 environment with the two checked-in requirements files and build the unchanged compiler:

```sh
npm --prefix tools/lotus-v2-compiler ci --ignore-scripts
npm --prefix tools/lotus-v2-compiler run build
python3.13 -m venv /tmp/lotus-language-examples
/tmp/lotus-language-examples/bin/python -m pip install \
  -r tools/lotus-v2-reference/requirements-vm.txt \
  -r tools/lotus-v2-compiler/test/requirements-vm.txt
LOTUS_V2_PYTHON=/tmp/lotus-language-examples/bin/python \
  node docs/lotus-v2/examples/evm-porting/run.mjs
```

The runner rewrites [evidence/](evidence/) in place; pass a directory to write elsewhere.

The checked-in [summary](evidence/summary.json) records 5 artifacts, 16 VM invocations (9 accepted, 7 rejected), and 4 frontend rejections. [cases.json](evidence/cases.json) retains script bytes, arguments, complete transaction bytes/resolved output bytes when applicable, explicit cost schedule, final stacks and exact engine outcomes. Individual artifact files retain source digest, script/proof/root, ABI, source maps and static resource counts. The runner independently hashes scripts and folds every method's membership proof. Public test scalars 3, 4 and 5 sign only the local examples.

Threshold, escrow and mint cases derive signing/invocation contexts from complete transaction bytes through the Python reference runner. Their input coins are supplied fixtures: outpoint existence, maturity, block lock eligibility and complete block connection are **not** checked. In particular, the successful refund case proves `tx.lock >= bound` with the right lock kind, not that chain height reached that lock. The AMM cases check only arithmetic over supplied witnesses. Costs use an illustrative schedule; these are not selected production CU prices.

The [frontend failure record](evidence/frontend-gaps.json) keeps each source and its diagnostic. `entry`, `policy`, state syntax, division and a data-signature binding are unavailable. Rejected frontend cases have `bytecode: null` and were not sent to a VM. Expected VM rejections retain their bytecode and engine output.

Python 3.14 setup failed while building coincurve 21.0.0 because its cffi distribution license metadata was not found. Python 3.13's pinned wheel succeeded. This is environment evidence, not a contract failure. Existing CABI-08/transaction-runtime checks and exact command outcomes are recorded in the [work plan](../../research/plans/lotus-v2-language-composition.md).

---

## References

1. **[Vogelsteller & Buterin 2015]** Fabian Vogelsteller and Vitalik Buterin, *"EIP-20: Token Standard"*, Ethereum Improvement Proposals, November 2015.
2. **[Entriken, Shirley, Evans, & Sachs 2018]** William Entriken, Dieter Shirley, Jacob Evans, and Nastassia Sachs, *"EIP-721: Non-Fungible Token Standard"*, Ethereum Improvement Proposals, January 2018.
3. **[Adams, Zinsmeister, & Robinson 2020]** Hayden Adams, Noah Zinsmeister, and Dan Robinson, *"Uniswap v2 Core"*, March 2020.
4. **[O'Connor & Piekarska 2017]** Russell O'Connor and Marta Piekarska, *"Enhancing Bitcoin Transactions with Covenants"*, in *Financial Cryptography and Data Security (FC 2017)*, LNCS vol. 10323, pp. 191–198, 2017.
5. **[Wuille, Nick, & Towns 2020a]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 341: Taproot: SegWit version 1 spending rules"*, Bitcoin Improvement Proposals, January 2020.
