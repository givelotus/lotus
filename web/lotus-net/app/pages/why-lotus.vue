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
      <a class="btn-secondary" href="#under-the-hood">Skip to how it works</a>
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
</style>
