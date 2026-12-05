<script setup>
useHead({
  title: "Why Lotus",
  meta: [{
    name: "description",
    content: "Money people can actually choose: instant, safe to click, impossible to silently inflate, and started by giving it away.",
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article why-lotus">
    <p class="status">Public testnet · test XPI has no cash value</p>
    <h1>Why Lotus?</h1>
    <p class="lead">
      Money is the operating system of human cooperation—and almost nobody alive gets to choose the rules
      of the money they work for. Traditional money quietly shrinks in your pocket while someone else
      controls the printer. Most crypto promised an exit, then turned into a slow, scam-ridden casino
      where one bad click can drain your savings.
    </p>
    <p class="lead">
      <strong>Lotus (XPI)</strong> is digital cash built from first principles for the whole planet:
      fast enough for everyday checkout, honest enough that nobody controls issuance, safe enough that
      your wallet tells you the exact truth before you sign—and started by giving it away.
    </p>

    <div class="hero-actions">
      <NuxtLink class="btn-primary" to="/wallets/#vase">Try Vase Web (free test XPI)</NuxtLink>
      <a class="btn-secondary" href="#why-not-bitcoin">Why not Bitcoin?</a>
      <a class="text-link" href="#chain-matrix">Compare chains</a>
      <NuxtLink class="text-link" to="/history/">Read the story from Bitcoin to Lotus</NuxtLink>
    </div>

    <section aria-labelledby="four-promises" class="promises">
      <h2 id="four-promises">What makes Lotus different in plain English</h2>
      <div class="promise-grid">
        <article class="promise-card">
          <h3>Your wallet tells the exact truth</h3>
          <p>
            On smart-contract chains, a website can trick you into signing an “unlimited approval” or
            change state between preview and execution. On Lotus, every coin’s spending rules and maximum
            fee are verified <strong>before</strong> you click Send. No blind signing, no surprise drains,
            and you never lose fees to a failed transaction.
          </p>
        </article>
        <article class="promise-card">
          <h3>Nobody controls the printer</h3>
          <p>
            New XPI enters circulation under an open rule anchored directly to verifiable mining work,
            and part of every transaction fee is permanently burned. There is no central bank, no
            monetary committee, and no insider presale printing coins behind closed doors.
          </p>
        </article>
        <article class="promise-card">
          <h3>Your coffee never waits in line</h3>
          <p>
            Two neighbors paying different shops have no reason to wait for each other. Lotus verifies
            independent payments in parallel across CPU cores and pairs mining with fast finality polling,
            so everyday payments settle in seconds—not ten minutes, and without fee spikes from someone
            else’s crowded auction.
          </p>
        </article>
        <article class="promise-card">
          <h3>Started by giving, not dumping</h3>
          <p>
            Most crypto projects ask you to buy their token first and figure out usefulness later.
            Lotus starts with a gift: putting a first balance directly into people’s hands so neighbors,
            shops, and communities can build a real circle of trade from day one.
          </p>
        </article>
      </div>
    </section>

    <section aria-labelledby="how-lotus-grows">
      <h2 id="how-lotus-grows">Money works when people agree to take it</h2>
      <p>
        If you’re just getting by, you can’t vote out inflation or rewrite the rules of the currency
        you’re paid in. Choosing what to accept is one decision you and the people around you can make together.
      </p>
      <p>
        Say a neighbor gives you Lotus. You use it to buy bread. The baker pays the miller with it
        because the miller can spend it too. Every person who takes Lotus gives everyone else someone
        new to pay or be paid by.
      </p>

      <figure class="spending-chart">
        <figcaption><strong>People you can pay or be paid by</strong><br>How a local circle of trade compounds</figcaption>
        <div class="chart-plot" aria-hidden="true">
          <svg viewBox="0 0 600 160" preserveAspectRatio="none" focusable="false">
            <path d="M 8 142 C 152 142 207 134 300 80 S 448 18 592 18" vector-effect="non-scaling-stroke" />
          </svg>
        </div>
        <ol>
          <li><strong>At first</strong><span>You and a friend—a gift creates a first balance.</span></li>
          <li><strong>Then</strong><span>Shops and neighbors join as more people spend nearby.</span></li>
          <li><strong>Later</strong><span>A self-sustaining local economy that doesn’t need anyone’s permission.</span></li>
        </ol>
      </figure>

      <p>
        Imagine a generation of people choosing to pay each other in Lotus. When enough people ask to be
        paid in it and spend it with businesses that take it, employers and shops have a direct reason
        to join. You invite someone in; they invite someone else. That is how honest money goes around the world.
      </p>
      <p>
        No protocol can promise a fixed grocery price—what one XPI buys will always move with real-world
        supply and demand. What Lotus <em>can</em> give you is an open, auditable monetary rule that cannot
        be silently bent against the people who earn it.
      </p>
    </section>

    <figure class="reading-quote spotlight-quote">
      <blockquote>“I give it to anyone who asks, and I hope you will do so too.”</blockquote>
      <figcaption>
        Shammah Chancellor,
        <NuxtLink to="/writing/the-need-for-ethical-money/">The Need for Ethical Money</NuxtLink>
        · <a href="/why-lotus/why-lotus.pdf">Download Why Lotus? (PDF, seven slides)</a>
      </figcaption>
    </figure>

    <section aria-labelledby="skeptic-comparison">
      <h2 id="skeptic-comparison">If you think crypto is a scam, you’re asking the right questions</h2>
      <p>
        Most skepticism of crypto is earned. People have watched insiders dump pre-mined tokens, wallets
        get drained by a single deceptive signature, fees spike to fifty dollars, and transactions fail
        while still charging gas. Lotus was designed specifically to eliminate those failure modes at the
        protocol level:
      </p>
      <div class="compare-wrap">
        <table class="compare-table">
          <thead>
            <tr>
              <th scope="col">Everyday question</th>
              <th scope="col">Banks &amp; Fiat</th>
              <th scope="col">First-Gen Crypto</th>
              <th scope="col">Lotus (XPI)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Who controls the supply?</th>
              <td data-label="Banks &amp; Fiat">Central banks &amp; commercial credit</td>
              <td data-label="First-Gen Crypto">Fixed schedule (Bitcoin) or committees/stakers</td>
              <td data-label="Lotus (XPI)">Open rule anchored to verifiable mining work + fee burn</td>
            </tr>
            <tr>
              <th scope="row">Can one bad click drain my wallet?</th>
              <td data-label="Banks &amp; Fiat">Fraud can be reversed, but accounts can be frozen</td>
              <td data-label="First-Gen Crypto">Yes—blind approvals &amp; shifting contract state</td>
              <td data-label="Lotus (XPI)">No—exact coins, outputs &amp; max fee verified before signing</td>
            </tr>
            <tr>
              <th scope="row">What happens when a transaction fails?</th>
              <td data-label="Banks &amp; Fiat">Declined cleanly</td>
              <td data-label="First-Gen Crypto">You still lose your gas fee on many chains</td>
              <td data-label="Lotus (XPI)">Static cost bounds—never pay gas for a half-executed revert</td>
            </tr>
            <tr>
              <th scope="row">Can it scale to everyday checkout?</th>
              <td data-label="Banks &amp; Fiat">Yes, through intermediaries taking 2–3%</td>
              <td data-label="First-Gen Crypto">Slow blocks or shared-state fee spikes</td>
              <td data-label="Lotus (XPI)">Parallel UTXO verification + fast finality polling</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section aria-labelledby="try-it-now" class="cta-band">
      <h2 id="try-it-now">Feel it in 30 seconds</h2>
      <p>
        Reading about better money only goes so far. Open <strong>Vase Web</strong> on the public testnet,
        claim free test XPI, and send a payment to a friend or watch it settle in Explorer—zero cash value,
        zero signup, zero risk.
      </p>
      <div class="hero-actions">
        <NuxtLink class="btn-primary" to="/wallets/#vase">Open Vase Web</NuxtLink>
        <NuxtLink class="btn-secondary" to="/get-started/">Get started guide</NuxtLink>
      </div>
    </section>

    <hr class="section-divider" />

    <section aria-labelledby="under-the-hood" class="technical-part">
      <p class="eyebrow">For engineers &amp; protocol skeptics</p>
      <h2 id="under-the-hood">Under the hood—and every honest tradeoff</h2>
      <p>
        Below is how Lotus actually works at the consensus and VM layer, including the real engineering
        tradeoffs we chose on purpose rather than hiding them.
      </p>

      <h3>Why keep proof-of-work mining?</h3>
      <p>
        Whenever a block reward is worth competing for, participants spend real resources to win it.
        Proof-of-stake removes the visible hash race, but as Shammah Chancellor argues in his paper on
        consensus and energy, reward competition still drives spending on redundant infrastructure,
        low-latency connections, and transaction-ordering control—costs that counting validator watts
        leaves out.
      </p>
      <p>
        Lotus keeps proof-of-work because difficulty gives every node an unforgeable, externally anchored
        signal it can verify cheaply. Although difficulty responds to mining changes with a lag, comparing
        observed work against the block reward lets the protocol adjust issuance automatically—with
        <strong>no price oracle and no monetary committee</strong>.
        <a href="/research/papers/consensus-energy-en.pdf">Read sections 4–6 (PDF)</a>.
      </p>

      <h3>Where do new coins come from?</h3>
      <p>
        Instead of Bitcoin’s abrupt four-year halving cliffs, Lotus separates initial distribution from
        long-run miner security. An initial reward tapers smoothly while a second component responds to
        changes in observed mining work, and a share of every transaction fee is permanently burned.
        No formula can read grocery prices directly, but every node computes the exact same issuance and
        burn math independently from block headers alone.
      </p>

      <h3>What can a coin promise?</h3>
      <p>
        Building on the UTXO lineage of Bitcoin and Bitcoin Cash (including CashTokens), every Lotus
        output commits to 1–16 independent script branches combined into spending paths—so a single coin
        can enforce composable AND/OR policies (such as a vault with guardian recovery, an escrow, or a
        native token whose transfer rules cannot be bypassed). Consensus enforces token conservation
        directly alongside native XPI, with no wrapper contracts required.
      </p>

      <h3>What does a wallet know before you sign?</h3>
      <p>
        On account-based chains like Ethereum, contracts can call arbitrary external contracts and read
        mutable global state—which means the state your transaction executes against can change between
        wallet simulation and block inclusion. Lotus deliberately restricts spending programs to bounded
        loops, deterministic local inspection, and a static worst-case execution cost in unified
        <strong>Cost Units (<code>cu</code>)</strong>.
      </p>
      <p>
        The tradeoff is explicit in application design: an on-chain auction or AMM explicitly names the
        coin holding its state rather than querying arbitrary global storage. In return, your wallet can
        verify the exact inputs, outputs, and maximum fee before you sign—and scripts never silently
        fail halfway through while burning your gas.
      </p>

      <h3>What happens when millions of people pay at once?</h3>
      <p>
        Because every transaction declares the exact coins it spends and never reads mutable global
        state or block height, nodes verify independent transactions in parallel across CPU cores
        without global locks. Contending spends on the same auction or liquidity-pool coin still
        serialize cleanly, while ordinary payments scale horizontally with hardware.
      </p>
      <p>
        On the wire, peers reconcile mempools using compact summaries rather than re-broadcasting full
        transactions, and every 134-byte block header commits to both the prefix-compressed unspent
        coin tree (<code>UtxoRoot</code>) and the full header history tree—giving light wallets and
        bridges compact cryptographic proofs against a single header.
      </p>

      <h3>Who pays for an expensive block?</h3>
      <p>
        A small payment with a heavy verification script can cost far more CPU than a simple transfer.
        Pricing blocks by bytes alone misses that reality. Lotus prices both data and computation in
        <code>cu</code>, and as a block becomes more demanding, consensus requires progressively more
        value to be burned to include it—leaving room for real bursts of activity while ensuring miners
        internalize the verification cost imposed on every other node.
      </p>

      <h3>When can a shop count a payment as settled?</h3>
      <p>
        Mining produces blocks and anchors long-term security; Snowstorm polling (drawing on eCash’s
        Avalanche design) lets participating nodes converge rapidly on transaction and block finality.
        Every node still enforces all spending rules itself, and honest wallets display finality only
        when they can verify it—giving merchants sub-second confidence without asking them to trust a
        centralized payment processor.
      </p>

      <h3>Wallets, language, and developer tools</h3>
      <p>
        <NuxtLink to="/wallets/#vase">Vase Web</NuxtLink> is the official browser wallet, backed by
        <NuxtLink to="/developers/#wallet-connection">multi-chain wallet connection</NuxtLink>, a
        shared Chronik index, and the <NuxtLink to="/developers/#tools">SDK directory</NuxtLink>.
        Developers writing vaults, tokens, escrows, or DeFi covenants can read the
        <a href="/developers/specs/lotus-language/">Lotus Language Reference</a>—complete with static
        <code>cu</code> analysis, nominal hash types, and compile-verified standard contracts.
      </p>

      <h3 id="research">Read the research behind every choice</h3>
      <p>
        <NuxtLink to="/research/">Explore the Lotus research collection</NuxtLink> for papers on
        ethical money and mining energy, mempool reconciliation, and the CashWeb proposal for
        discouraging spam.
      </p>
    </section>

    <hr class="section-divider" />

    <section aria-labelledby="why-not-bitcoin" class="why-not-bitcoin">
      <p class="eyebrow">Protocol engineering</p>
      <h2 id="why-not-bitcoin">Why not Bitcoin?</h2>
      <p>
        Bitcoin proved that peer-to-peer electronic cash works without a central bank. Lotus keeps
        Bitcoin’s strongest foundations—permissionless Proof-of-Work and UTXO accounting—while making
        clean-slate fixes to the structural limits Bitcoin cannot change without breaking backwards
        compatibility:
      </p>

      <ol class="protocol-changes">
        <li class="change-card">
          <h3>1. Removing the ~7 TPS throughput ceiling &amp; fee spikes (unified <code>cu</code> parabolic pricing)</h3>
          <p>
            <strong>What changed &amp; why:</strong> Bitcoin caps base-layer block weight at 4 MWU every
            10 minutes—roughly 3–7 transactions per second for the entire planet—causing fees to spike
            to $10–$100+ under congestion and pricing out everyday payments. Lotus removes the arbitrary
            fixed block-size cap in favor of parallel UTXO verification, compact mempool reconciliation,
            and unified Cost Unit (<code>cu</code>) parabolic congestion pricing—targeting
            <strong>~100,000 TPS</strong> at design load (12 million standard payments per 120-second
            block) with sub-cent everyday fees.
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong>
            <a href="https://arxiv.org/abs/2012.00854" target="_blank" rel="noopener">Roughgarden, Transaction Fee Mechanism Design (2020)</a> ·
            <a href="/developers/specs/mempool-reconciliation/">Lotus Mempool Reconciliation spec</a> ·
            <a href="/developers/specs/decisions/resources-and-parameters/">Lotus Resources &amp; Parameters spec</a>
          </p>
        </li>

        <li class="change-card">
          <h3>2. Prefix-compressed UTXO state tree (<code>UtxoRoot</code> — Merklix / Patricia / Jellyfish SMT)</h3>
          <p>
            <strong>What changed &amp; why:</strong> Bitcoin block headers commit only to transactions,
            not to the live set of unspent coins. A node must either replay every block since 2009 or
            trust an unverified snapshot. Lotus commits the entire live UTXO set into every 134-byte
            header via a 16-ary prefix-compressed Sparse Merkle / Patricia (Jellyfish) tree, enabling
            compact stateless coin proofs, faster sync, and safe reverse pruning.
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong>
            <a href="https://www.cs.umd.edu/~mwh/papers/gpads.pdf" target="_blank" rel="noopener">Miller et al., Authenticated Data Structures (2012)</a> ·
            <a href="https://eprint.iacr.org/2016/683" target="_blank" rel="noopener">Dahlberg et al., Sparse Merkle Trees (2016)</a> ·
            <a href="https://developers.diem.com/papers/jellyfish-merkle-tree/2021-01-14.pdf" target="_blank" rel="noopener">Gao et al., Jellyfish Merkle Tree (2020)</a> ·
            <a href="https://eprint.iacr.org/2019/611" target="_blank" rel="noopener">Dryja, Utreexo (2019)</a> ·
            <a href="https://github.com/tomasvdw/merklix" target="_blank" rel="noopener">Merklix Tree</a> ·
            <a href="/developers/specs/decisions/commitments-and-state/">Lotus Commitments &amp; State spec</a>
          </p>
        </li>

        <li class="change-card">
          <h3>3. Fixing quadratic sighash hashing &amp; malleability (<code>CoreTxId</code> + BLAKE3 <code>SigMessage</code>)</h3>
          <p>
            <strong>What changed &amp; why:</strong> Bitcoin’s legacy sighash algorithm re-hashed the
            transaction once per input—O(n²) hashing that allowed pathological blocks to stall
            validation for tens of seconds—while embedding witness signatures inside the TxID caused
            transaction malleability. BIP 143 repaired SegWit sighash to O(n) using SHA-256d; Lotus
            replaces the entire transaction format from genesis so <code>CoreTxId</code> strips witness
            bytes completely, <code>SigMessage</code> commits once via BLAKE3 Merkle roots
            (<code>CoinsRoot</code>, <code>OutputsRoot</code>), and BIP-340 Schnorr signatures
            batch-verify in parallel in O(n).
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong>
            <a href="https://github.com/bitcoin/bips/blob/master/bip-0143.mediawiki" target="_blank" rel="noopener">BIP 143 (Lau &amp; Wuille, 2016)</a> ·
            <a href="https://github.com/bitcoin/bips/blob/master/bip-0340.mediawiki" target="_blank" rel="noopener">BIP 340 Schnorr (Wuille et al., 2020)</a> ·
            <a href="https://github.com/BLAKE3-team/BLAKE3-specs/blob/master/blake3.pdf" target="_blank" rel="noopener">O’Connor et al., BLAKE3 (2020)</a> ·
            <a href="/developers/specs/decisions/encoding-and-signatures/">Lotus Encoding &amp; Signatures spec</a>
          </p>
        </li>

        <li class="change-card">
          <h3>4. Multi-branch MAST covenants &amp; static Compute-Unit (<code>cu</code>) VM</h3>
          <p>
            <strong>What changed &amp; why:</strong> Bitcoin Script lacks native transaction
            introspection and covenants, making vaults, escrows, and token rules require brittle
            pre-signed transactions or external layers. Lotus gives every output 1–16 composable
            MAST branches (AND/OR spending paths with branch privacy) executed by a capability-bounded
            VM with deterministic <code>cu</code> cost bounds—so wallets verify exact outputs and
            maximum fees before signing.
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong>
            <a href="https://github.com/bitcoin/bips/blob/master/bip-0114.mediawiki" target="_blank" rel="noopener">BIP 114</a> /
            <a href="https://github.com/bitcoin/bips/blob/master/bip-0117.mediawiki" target="_blank" rel="noopener">BIP 117 (MAST)</a> ·
            <a href="https://github.com/bitcoin/bips/blob/master/bip-0341.mediawiki" target="_blank" rel="noopener">BIP 341 (Taproot)</a> ·
            <a href="/developers/specs/lotus-vm/">Lotus VM spec</a> ·
            <a href="/developers/specs/lotus-language/">Lotus Language Reference</a>
          </p>
        </li>

        <li class="change-card">
          <h3>5. Pre-consensus &amp; post-consensus finality (Snowstorm / Avalanche over PoW)</h3>
          <p>
            <strong>What changed &amp; why:</strong> Pure PoW requires waiting 10–60 minutes for strong
            settlement certainty and provides no reliable defense against zero-confirmation
            double-spends at a checkout counter. Lotus layers <strong>Snowstorm</strong> metastable
            polling on top of PoW for sub-second pre-consensus conflict resolution and rapid
            post-consensus reorg resistance, while keeping PoW as the permissionless sybil anchor.
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong>
            <a href="https://arxiv.org/abs/1906.08936" target="_blank" rel="noopener">Team Rocket et al., Snowflake to Avalanche (2019)</a> ·
            <a href="https://e.cash/upgrade" target="_blank" rel="noopener">eCash Avalanche Post-Consensus</a> ·
            <a href="/developers/specs/snowstorm/">Lotus Snowstorm spec</a>
          </p>
        </li>

        <li class="change-card">
          <h3>6. Difficulty-governed monetary policy &amp; fee burning (no halving security cliff)</h3>
          <p>
            <strong>What changed &amp; why:</strong> Bitcoin’s fixed four-year halvings drive block
            subsidies to zero regardless of network demand, exposing the chain to fee-sniping and
            long-run security instability once fees dominate rewards. Lotus anchors tail issuance to
            adversarially-revealed PoW work (√work) and burns 50% of base fees plus parabolic
            <code>cu</code> congestion charges—aligning miner incentives with verification costs
            without any central committee or price oracle.
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong>
            <a href="https://www.cs.princeton.edu/~arvindn/publications/mining_CCS.pdf" target="_blank" rel="noopener">Carlsten et al., On the Instability of Bitcoin Without the Block Reward (ACM CCS 2016)</a> ·
            <a href="https://arxiv.org/abs/2012.00854" target="_blank" rel="noopener">Roughgarden, Transaction Fee Mechanism Design / EIP-1559 (2020)</a> ·
            <a href="/research/papers/consensus-energy-en.pdf">Chancellor, Consensus &amp; Energy</a> ·
            <a href="/developers/specs/decisions/issuance-and-time/">Lotus Issuance &amp; Time spec</a>
          </p>
        </li>

        <li class="change-card">
          <h3>7. Header history tree (<code>history_root</code>) &amp; fee-backed UTXO expiry</h3>
          <p>
            <strong>What changed &amp; why:</strong> Bitcoin light clients must download all headers
            linearly or trust hardcoded checkpoints, and abandoned dust outputs stay in the UTXO set
            forever. Lotus commits an incremental Merkle Mountain Range (<code>history_root</code>)
            into every 134-byte header for logarithmic light-client proofs, and attaches a deterministic
            fee-backed lifespan to every UTXO so dead dust expires cleanly without affecting active coins.
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong>
            <a href="https://eprint.iacr.org/2019/226" target="_blank" rel="noopener">Bünz et al., FlyClient (IEEE S&amp;P 2020)</a> ·
            <a href="/developers/specs/header-history-tree/">Lotus Header History Tree spec</a> ·
            <a href="/developers/specs/decisions/resources-and-parameters/">Resources &amp; Parameters spec</a>
          </p>
        </li>

        <li class="change-card">
          <h3>8. First-class native tokens &amp; parallel UTXO verification</h3>
          <p>
            <strong>What changed &amp; why:</strong> Bitcoin has no consensus-enforced token layer,
            forcing users onto fragile off-chain indexer protocols (BRC-20, Runes) where miners cannot
            enforce conservation. Lotus enforces native token balances directly in consensus
            (<code>TXTOKENBALANCE</code>) alongside XPI while verifying independent UTXO transactions
            in parallel across CPU cores with no global state lock.
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong>
            <a href="https://cashtokens.org/docs/spec/chip/" target="_blank" rel="noopener">Dreyzehner, CashTokens (CHIP-2022-02)</a> ·
            <a href="/developers/specs/consensus/">Lotus Consensus spec</a>
          </p>
        </li>
      </ol>
    </section>

    <section aria-labelledby="chain-matrix" class="chain-matrix">
      <h2 id="chain-matrix">How Lotus compares to other chains</h2>
      <p>
        Every blockchain makes real engineering tradeoffs. Here is how Lotus compares factually
        against Bitcoin, Ethereum, Solana, and Bitcoin Cash / eCash across the properties that matter
        for everyday payments, wallets, and smart contracts:
      </p>
      <div class="compare-wrap">
        <table class="compare-table chain-matrix-table">
          <thead>
            <tr>
              <th scope="col">Dimension</th>
              <th scope="col">Bitcoin (BTC)</th>
              <th scope="col">Ethereum (ETH)</th>
              <th scope="col">Solana (SOL)</th>
              <th scope="col">Bitcoin Cash / eCash</th>
              <th scope="col">Lotus (XPI)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Theoretical / design-load TPS</th>
              <td data-label="Bitcoin (BTC)">~7 TPS base layer (4 MWU / 10 min cap)</td>
              <td data-label="Ethereum (ETH)">~15–30 TPS L1 (higher via L2 rollups)</td>
              <td data-label="Solana (SOL)">~65,000 theoretical (~2,000–4,000 sustained non-vote)</td>
              <td data-label="Bitcoin Cash / eCash">~100–250 TPS (32 MB / 10 min; adaptive on BCH)</td>
              <td data-label="Lotus (XPI)">~100,000 TPS design load (12M standard payments / 120s block; no fixed cap)</td>
            </tr>
            <tr>
              <th scope="row">Typical payment fee</th>
              <td data-label="Bitcoin (BTC)">$1–$50+ during congestion</td>
              <td data-label="Ethereum (ETH)">$0.50–$20+ on L1 (sub-cent on L2s)</td>
              <td data-label="Solana (SOL)">&lt;$0.01 (priority spikes on hot-account contention)</td>
              <td data-label="Bitcoin Cash / eCash">&lt;$0.01</td>
              <td data-label="Lotus (XPI)">Sub-cent (unified <code>cu</code> parabolic pricing)</td>
            </tr>
            <tr>
              <th scope="row">Consensus &amp; sybil anchor</th>
              <td data-label="Bitcoin (BTC)">PoW (SHA-256d)</td>
              <td data-label="Ethereum (ETH)">Proof-of-Stake (Gasper)</td>
              <td data-label="Solana (SOL)">PoS + Proof-of-History</td>
              <td data-label="Bitcoin Cash / eCash">PoW (SHA-256d); eCash adds Avalanche staking</td>
              <td data-label="Lotus (XPI)">PoW (BLAKE3) + Snowstorm finality polling</td>
            </tr>
            <tr>
              <th scope="row">Finality &amp; checkout speed</th>
              <td data-label="Bitcoin (BTC)">~10 min blocks; ~60 min economic finality</td>
              <td data-label="Ethereum (ETH)">12s slots; ~13 min finality</td>
              <td data-label="Solana (SOL)">~400 ms slots; ~12s finalized</td>
              <td data-label="Bitcoin Cash / eCash">~10 min blocks; eCash ~2–3s Avalanche finality</td>
              <td data-label="Lotus (XPI)">Sub-second Snowstorm pre-consensus + 2 min PoW blocks</td>
            </tr>
            <tr>
              <th scope="row">Execution &amp; parallelism</th>
              <td data-label="Bitcoin (BTC)">UTXO; parallel sig checks, limited script</td>
              <td data-label="Ethereum (ETH)">Account / shared global state (sequential per block)</td>
              <td data-label="Solana (SOL)">Account / declared read-write locks (Sealevel)</td>
              <td data-label="Bitcoin Cash / eCash">UTXO; parallel verification across disjoint coins</td>
              <td data-label="Lotus (XPI)">UTXO; parallel verification across cores, zero global state locks</td>
            </tr>
            <tr>
              <th scope="row">Smart contracts &amp; wallet safety</th>
              <td data-label="Bitcoin (BTC)">Minimal stack script; no native covenants</td>
              <td data-label="Ethereum (ETH)">Turing-complete EVM; blind approvals &amp; revert gas loss</td>
              <td data-label="Solana (SOL)">BPF/SBF programs; simulation can drift before inclusion</td>
              <td data-label="Bitcoin Cash / eCash">UTXO covenants (BCH CashScript); no static <code>cu</code> cap</td>
              <td data-label="Lotus (XPI)">Multi-branch MAST covenants + static <code>cu</code> VM; zero blind signing or revert gas loss</td>
            </tr>
            <tr>
              <th scope="row">UTXO / state commitment</th>
              <td data-label="Bitcoin (BTC)">None in header (external Utreexo optional)</td>
              <td data-label="Ethereum (ETH)">Merkle Patricia Trie in header</td>
              <td data-label="Solana (SOL)">Accounts Lattice Hash (bank snapshots)</td>
              <td data-label="Bitcoin Cash / eCash">None in header</td>
              <td data-label="Lotus (XPI)">Prefix-compressed 16-ary UTXO SMT (<code>UtxoRoot</code>) in every 134B header</td>
            </tr>
            <tr>
              <th scope="row">Native tokens</th>
              <td data-label="Bitcoin (BTC)">Indexer overlays only (BRC-20, Runes)</td>
              <td data-label="Ethereum (ETH)">Contract-level (ERC-20 / ERC-721)</td>
              <td data-label="Solana (SOL)">SPL Token program accounts</td>
              <td data-label="Bitcoin Cash / eCash">CashTokens (BCH) / ALP &amp; SLP (eCash)</td>
              <td data-label="Lotus (XPI)">Consensus-enforced native tokens + mandatory transfer rules</td>
            </tr>
            <tr>
              <th scope="row">Monetary policy &amp; security budget</th>
              <td data-label="Bitcoin (BTC)">Fixed 21M cap; halvings drop subsidy to 0</td>
              <td data-label="Ethereum (ETH)">Staking issuance + EIP-1559 base-fee burn</td>
              <td data-label="Solana (SOL)">Disinflationary staking schedule + 50% fee burn</td>
              <td data-label="Bitcoin Cash / eCash">Fixed 21M cap (halvings)</td>
              <td data-label="Lotus (XPI)">Difficulty-governed PoW tail (√work) + 50% base-fee &amp; congestion burn</td>
            </tr>
            <tr>
              <th scope="row">Fee &amp; state-bloat model</th>
              <td data-label="Bitcoin (BTC)">Weight-unit auction; UTXOs live forever</td>
              <td data-label="Ethereum (ETH)">Gas + EIP-1559 base fee; state grows indefinitely</td>
              <td data-label="Solana (SOL)">Compute units + rent-exempt account deposits</td>
              <td data-label="Bitcoin Cash / eCash">Byte fee; UTXOs live forever</td>
              <td data-label="Lotus (XPI)">Unified <code>cu</code> parabolic pricing + fee-backed UTXO expiry sweep</td>
            </tr>
            <tr>
              <th scope="row">Light-client history proofs</th>
              <td data-label="Bitcoin (BTC)">Linear header chain (SPV)</td>
              <td data-label="Ethereum (ETH)">Sync committee BLS light client</td>
              <td data-label="Solana (SOL)">Trusted RPC / validator checkpoints</td>
              <td data-label="Bitcoin Cash / eCash">Linear header chain (SPV)</td>
              <td data-label="Lotus (XPI)">Logarithmic MMR <code>history_root</code> in every header</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </main>
</template>

<style scoped>
.why-lotus .lead {
  font-size: clamp(1.08rem, 1.5vw, 1.24rem);
  line-height: 1.62;
  max-width: 62ch;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem 1.25rem;
  margin: 1.5rem 0 2.4rem;
}
.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.7rem 1.35rem;
  border-radius: 2rem;
  font-weight: 700;
  text-decoration: none;
  line-height: 1.2;
}
.btn-primary {
  background: var(--purple);
  color: #fff;
  border: 1px solid var(--purple);
}
.btn-primary:hover {
  filter: brightness(1.12);
}
.btn-secondary {
  background: transparent;
  color: var(--purple);
  border: 1px solid var(--purple);
}
.btn-secondary:hover {
  background: #f6edf8;
}
.text-link {
  font-weight: 600;
}
.promises {
  margin: 2.5rem 0;
}
.promise-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(15.5rem, 1fr));
  gap: 1.1rem;
  margin-top: 1.25rem;
}
.promise-card {
  padding: 1.25rem 1.35rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.promise-card h3 {
  font-size: 1.15rem;
  color: var(--purple);
  margin-bottom: 0.55rem;
}
.promise-card p {
  margin: 0;
  font-size: 0.96rem;
  line-height: 1.55;
}
.spending-chart {
  margin: 1.75rem 0;
  padding: clamp(1rem, 4vw, 1.6rem);
  border-radius: 1rem;
  background: #f6edf8;
}
.spending-chart figcaption strong {
  color: var(--purple);
  font-size: 1.25rem;
}
.chart-plot {
  height: clamp(7rem, 24vw, 11rem);
  margin-top: 1.2rem;
  border-inline-start: 1px solid #a68eae;
  border-bottom: 1px solid #a68eae;
  background: repeating-linear-gradient(to top, transparent 0 calc(25% - 1px), #e4d5e8 calc(25% - 1px) 25%);
}
.chart-plot svg {
  display: block;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: var(--purple);
  stroke-width: 4px;
  stroke-linecap: round;
}
.spending-chart ol {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: clamp(0.45rem, 2vw, 1rem);
  list-style: none;
  padding: 0;
  margin: 0.7rem 0 0;
}
.spending-chart li {
  display: grid;
  align-content: start;
  gap: 0.2rem;
  font-size: 0.9rem;
  line-height: 1.35;
}
.spending-chart li:last-child strong {
  color: var(--purple);
}
.spotlight-quote {
  margin: 2.4rem 0;
  padding: 1.6rem 1.8rem;
  border-inline-start: 4px solid var(--purple);
  background: #f6edf8;
  border-radius: 0 1rem 1rem 0;
}
.spotlight-quote blockquote {
  margin: 0 0 0.65rem;
  font-size: clamp(1.25rem, 2.2vw, 1.65rem);
  font-weight: 800;
  line-height: 1.28;
  color: var(--ink);
}
.spotlight-quote figcaption {
  font-size: 0.95rem;
}
.compare-wrap {
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  margin: 1.25rem 0 2rem;
}
.compare-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.93rem;
  line-height: 1.45;
}
.compare-table th,
.compare-table td {
  text-align: left;
  vertical-align: top;
  padding: 0.75rem 0.85rem;
  border-bottom: 1px solid var(--line);
}
.compare-table thead th {
  font-weight: 800;
  border-bottom: 2px solid var(--ink);
}
.compare-table thead th:last-child,
.compare-table tbody td:last-child {
  background: #f6edf8;
  font-weight: 600;
}
.compare-table tbody th {
  font-weight: 700;
  min-width: 11rem;
}
@media (max-width: 48rem) {
  .compare-wrap {
    overflow-x: visible;
  }
  .compare-table thead {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .compare-table,
  .compare-table tbody {
    display: grid;
    gap: 1rem;
  }
  .compare-table tbody tr {
    display: grid;
    border: 1px solid var(--line);
    border-radius: 0.9rem;
    overflow: hidden;
    background: var(--paper);
  }
  .compare-table tbody th {
    display: block;
    min-width: 0;
    padding: 0.85rem 1rem;
    background: #faf6fb;
    border-bottom: 1px solid var(--line);
    font-size: 1rem;
    color: var(--ink);
  }
  .compare-table tbody td {
    display: grid;
    gap: 0.2rem;
    padding: 0.75rem 1rem;
    border-bottom: 1px solid var(--line);
  }
  .compare-table tbody td:last-child {
    border-bottom: 0;
  }
  .compare-table tbody td::before {
    content: attr(data-label);
    font-size: 0.78rem;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #5b4660;
  }
  .compare-table tbody td:last-child::before {
    color: var(--purple);
  }
}
.cta-band {
  margin: 2.5rem 0;
  padding: clamp(1.3rem, 3.5vw, 2rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #f6edf8;
}
.cta-band h2 {
  color: var(--purple);
  margin-bottom: 0.65rem;
}
.cta-band .hero-actions {
  margin: 1.2rem 0 0;
}
.section-divider {
  border: 0;
  border-top: 1px solid var(--line);
  margin: 3rem 0 2.5rem;
}
.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin-bottom: 0.45rem;
}
.technical-part h3 {
  margin-top: 2rem;
  margin-bottom: 0.55rem;
  font-size: 1.25rem;
}
.why-not-bitcoin {
  margin: 2.5rem 0;
}
.protocol-changes {
  list-style: none;
  padding: 0;
  margin: 1.5rem 0 2.5rem;
  display: grid;
  gap: 1.1rem;
}
.change-card {
  padding: 1.25rem 1.4rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.change-card h3 {
  margin: 0 0 0.55rem;
  font-size: 1.12rem;
  color: var(--purple);
  line-height: 1.3;
}
.change-card p {
  margin: 0 0 0.65rem;
  font-size: 0.96rem;
  line-height: 1.56;
}
.change-card .citations {
  margin: 0;
  font-size: 0.87rem;
  line-height: 1.5;
  color: #5b4660;
}
.chain-matrix {
  margin: 2.5rem 0 1.5rem;
}
.chain-matrix-table th,
.chain-matrix-table td {
  font-size: 0.88rem;
  padding: 0.65rem 0.7rem;
}
.chain-matrix-table tbody th {
  min-width: 9.5rem;
}
</style>
