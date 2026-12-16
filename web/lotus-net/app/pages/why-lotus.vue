<script setup>
const lp = useLocalizedHref()
import { useI18n } from "vue-i18n"
import LotusButton from "../components/ui/LotusButton.vue"
import LotusCard from "../components/ui/LotusCard.vue"

const { t } = useI18n({ useScope: "global" })
const config = useRuntimeConfig().public
const vaseUrl = computed(() => config.publicWallet || "https://wallet.lotus.net/")

useHead({
  title: () => t("whyLotus.pageTitle"),
  meta: [{
    name: "description",
    content: () => t("whyLotus.metaDescription"),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article why-lotus">
    <p class="status">{{ t('whyLotus.status') }}</p>
    <h1>{{ t('whyLotus.heading') }}</h1>
    <p class="lead">{{ t('whyLotus.lead1') }}</p>
    <p class="lead">
      <strong>{{ t('whyLotus.lead2Strong') }}</strong>{{ t('whyLotus.lead2After') }}
    </p>

    <div class="hero-actions">
      <LotusButton :href="vaseUrl" external variant="primary">{{ t('whyLotus.cta.tryVase') }}</LotusButton>
      <LotusButton href="#why-not-bitcoin" variant="secondary">{{ t('whyLotus.cta.whyNotBitcoin') }}</LotusButton>
      <LotusButton href="#chain-matrix" variant="secondary">{{ t('whyLotus.cta.compareChains') }}</LotusButton>
      <LotusButton :to="lp('/vision/')" variant="secondary">{{ t('whyLotus.cta.vision') }}</LotusButton>
      <LotusButton :to="lp('/history/')" variant="secondary">{{ t('whyLotus.cta.history') }}</LotusButton>
    </div>

    <section aria-labelledby="four-promises" class="promises">
      <h2 id="four-promises">{{ t('whyLotus.promises.heading') }}</h2>
      <div class="promise-grid">
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t('whyLotus.promises.card1.title') }}</h3>
          <p>
            {{ t('whyLotus.promises.card1.bodyBefore') }}<strong>{{ t('whyLotus.promises.card1.bodyStrong') }}</strong>{{ t('whyLotus.promises.card1.bodyAfter') }}
          </p>
        </LotusCard>
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t('whyLotus.promises.card2.title') }}</h3>
          <p>{{ t('whyLotus.promises.card2.body') }}</p>
        </LotusCard>
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t('whyLotus.promises.card3.title') }}</h3>
          <p>{{ t('whyLotus.promises.card3.body') }}</p>
        </LotusCard>
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t('whyLotus.promises.card4.title') }}</h3>
          <p>{{ t('whyLotus.promises.card4.body') }}</p>
        </LotusCard>
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t('whyLotus.promises.card5.title') }}</h3>
          <p>{{ t('whyLotus.promises.card5.body') }}</p>
        </LotusCard>
        <LotusCard padding="compact" class="promise-card">
          <h3>{{ t('whyLotus.promises.card6.title') }}</h3>
          <p>{{ t('whyLotus.promises.card6.body') }}</p>
        </LotusCard>
      </div>
    </section>

    <LotusCard as="section" tone="tinted" padding="spacious" aria-labelledby="human-stakes-heading" class="stakes-band">
      <p class="eyebrow">{{ t('whyLotus.stakes.eyebrow') }}</p>
      <h2 id="human-stakes-heading">{{ t('whyLotus.stakes.heading') }}</h2>
      <p>{{ t('whyLotus.stakes.body1') }}</p>
      <p>{{ t('whyLotus.stakes.body2') }}</p>
      <p class="stakes-honest">{{ t('whyLotus.stakes.honest') }}</p>
      <div class="stakes-actions">
        <LotusButton to="/credit-money/" variant="primary">{{ t('whyLotus.stakes.ctaCredit') }}</LotusButton>
        <LotusButton to="/bitcoin-economics/" variant="secondary">{{ t('whyLotus.stakes.ctaBitcoin') }}</LotusButton>
        <LotusButton to="/currency-competition/" variant="secondary">{{ t('whyLotus.stakes.ctaCompetition') }}</LotusButton>
      </div>
    </LotusCard>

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

      <figure class="rapture-figure">
        <EconomicRaptureInfographic embedded :heading-level="3" />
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
              <td data-label="Lotus (XPI)">{{ t('whyLotus.skeptic.lotusScale') }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <LotusCard as="section" tone="tinted" padding="spacious" aria-labelledby="try-it-now" class="cta-band">
      <h2 id="try-it-now">{{ t('whyLotus.midCta.heading') }}</h2>
      <p>
        {{ t('whyLotus.midCta.bodyBefore') }}<strong>{{ t('whyLotus.midCta.bodyStrong') }}</strong>{{ t('whyLotus.midCta.bodyAfter') }}
      </p>
      <div class="hero-actions">
        <LotusButton :href="vaseUrl" external variant="primary">{{ t('whyLotus.midCta.openVase') }}</LotusButton>
        <LotusButton to="/get-started/" variant="secondary">{{ t('whyLotus.midCta.getStarted') }}</LotusButton>
      </div>
    </LotusCard>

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
        <strong>no price oracle and no monetary committee.</strong>
        <a href="/research/papers/consensus-energy-en.pdf">Read sections 4–6 (PDF)</a>.
      </p>

      <h3>{{ t('whyLotus.issuance.heading') }}</h3>
      <p>{{ t('whyLotus.issuance.body') }}</p>

      <h3>{{ t('whyLotus.underHood.coinPromise.heading') }}</h3>
      <p>{{ t('whyLotus.underHood.coinPromise.body') }}</p>

      <h3>What does a wallet know before you sign?</h3>
      <p>
        On account-based chains like Ethereum, contracts can call arbitrary external contracts and read
        mutable global state—which means the state your transaction executes against can change between
        wallet simulation and block inclusion. Lotus deliberately restricts spending programs to bounded
        loops, deterministic local inspection, and a static worst-case execution cost in unified
        <strong>Cost Units (cu).</strong>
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

      <h3>{{ t('whyLotus.underHood.settled.heading') }}</h3>
      <p>{{ t('whyLotus.underHood.settled.body') }}</p>

      <h3>Wallets, language, and developer tools</h3>
      <p>
        <NuxtLink :to="lp('/wallets/#vase')">Vase Web</NuxtLink> is the official browser wallet, backed by
        <NuxtLink :to="lp('/developers/#wallet-connection')">multi-chain wallet connection</NuxtLink>, a
        shared Chronik index, and the <NuxtLink :to="lp('/developers/#tools')">SDK directory</NuxtLink>.
        Developers writing vaults, tokens, escrows, or DeFi covenants can read the
        <a href="/developers/specs/lotus-language/">Lotus Language Reference</a>—complete with static
        <code>cu</code> analysis, nominal hash types, and compile-verified standard contracts.
      </p>

      <h3 id="research">Read the research behind every choice</h3>
      <p>
        <NuxtLink :to="lp('/research/')">Explore the Lotus research collection</NuxtLink> for papers on
        ethical money and mining energy, mempool reconciliation, and the CashWeb proposal for
        discouraging spam.
      </p>
    </section>

    <hr class="section-divider" />

    <section id="built-here" aria-labelledby="built-here-heading" class="built-here">
      <p class="eyebrow">{{ t('whyLotus.builtHere.eyebrow') }}</p>
      <h2 id="built-here-heading">{{ t('whyLotus.builtHere.heading') }}</h2>
      <p>{{ t('whyLotus.builtHere.intro') }}</p>

      <h3 id="snapblock">{{ t('whyLotus.builtHere.snap.heading') }}</h3>
      <p>{{ t('whyLotus.builtHere.snap.p1') }}</p>
      <p>{{ t('whyLotus.builtHere.snap.p2') }}</p>
      <p>{{ t('whyLotus.builtHere.snap.p3') }}</p>
      <blockquote class="built-here-quote">
        <p>{{ t('whyLotus.builtHere.snap.quote') }}</p>
      </blockquote>
      <div class="compare-wrap">
        <table class="compare-table built-here-table">
          <caption>{{ t('whyLotus.builtHere.snap.table.caption') }}</caption>
          <thead>
            <tr>
              <th scope="col">{{ t('whyLotus.builtHere.snap.table.colPayouts') }}</th>
              <th scope="col">{{ t('whyLotus.builtHere.snap.table.colHeader') }}</th>
              <th scope="col">{{ t('whyLotus.builtHere.snap.table.colReward') }}</th>
              <th scope="col">{{ t('whyLotus.builtHere.snap.table.colTotal') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{{ t('whyLotus.builtHere.snap.table.rowOne') }}</th>
              <td :data-label="t('whyLotus.builtHere.snap.table.colHeader')">{{ t('whyLotus.builtHere.snap.table.bytes', { n: 134 }) }}</td>
              <td :data-label="t('whyLotus.builtHere.snap.table.colReward')">{{ t('whyLotus.builtHere.snap.table.bytes', { n: 107 }) }}</td>
              <td :data-label="t('whyLotus.builtHere.snap.table.colTotal')">{{ t('whyLotus.builtHere.snap.table.bytes', { n: 241 }) }}</td>
            </tr>
            <tr>
              <th scope="row">{{ t('whyLotus.builtHere.snap.table.rowFour') }}</th>
              <td :data-label="t('whyLotus.builtHere.snap.table.colHeader')">{{ t('whyLotus.builtHere.snap.table.bytes', { n: 134 }) }}</td>
              <td :data-label="t('whyLotus.builtHere.snap.table.colReward')">{{ t('whyLotus.builtHere.snap.table.bytes', { n: 238 }) }}</td>
              <td :data-label="t('whyLotus.builtHere.snap.table.colTotal')">{{ t('whyLotus.builtHere.snap.table.bytes', { n: 372 }) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>{{ t('whyLotus.builtHere.snap.p4') }}</p>
      <p>{{ t('whyLotus.builtHere.snap.p5') }}</p>
      <p class="built-here-link">
        <a href="/developers/specs/snowstorm/">{{ t('whyLotus.builtHere.snap.link') }}</a>
      </p>

      <h3 id="censored-internet">{{ t('whyLotus.builtHere.net.heading') }}</h3>
      <p>{{ t('whyLotus.builtHere.net.p1') }}</p>
      <p>{{ t('whyLotus.builtHere.net.p2') }}</p>
      <p>{{ t('whyLotus.builtHere.net.p3') }}</p>
      <p class="built-here-link">
        <a href="/developers/specs/networking/">{{ t('whyLotus.builtHere.net.link') }}</a>
      </p>

      <h3>{{ t('whyLotus.builtHere.cost.heading') }}</h3>
      <p>{{ t('whyLotus.builtHere.cost.body') }}</p>
      <p class="built-here-link">
        <a href="/developers/specs/costs-and-fees/">{{ t('whyLotus.builtHere.cost.link') }}</a>
      </p>

      <h3 id="coin-expiry">{{ t('whyLotus.builtHere.expiry.heading') }}</h3>
      <p>{{ t('whyLotus.builtHere.expiry.body') }}</p>
      <p>{{ t('whyLotus.builtHere.expiry.why') }}</p>
      <p class="built-here-link">
        <a href="/developers/specs/monetary/#coin-expiry">{{ t('whyLotus.builtHere.expiry.link') }}</a>
      </p>

      <h3>{{ t('whyLotus.builtHere.rest.heading') }}</h3>
      <p>{{ t('whyLotus.builtHere.rest.sync') }}</p>
      <p>{{ t('whyLotus.builtHere.rest.coins') }}</p>
      <p>{{ t('whyLotus.builtHere.rest.pool') }}</p>
      <p class="built-here-link">
        <a href="/developers/specs/mining-pool/">{{ t('whyLotus.builtHere.rest.link') }}</a>
      </p>

      <p>{{ t('whyLotus.builtHere.closing') }}</p>
      <div class="hero-actions">
        <LotusButton href="/developers/specs/">{{ t('whyLotus.builtHere.cta') }}</LotusButton>
      </div>
    </section>

    <hr class="section-divider" />

    <section aria-labelledby="why-not-bitcoin" class="why-not-bitcoin">
      <p class="eyebrow">{{ t('whyLotus.whyNotBitcoin.eyebrow') }}</p>
      <h2 id="why-not-bitcoin">{{ t('whyLotus.whyNotBitcoin.heading') }}</h2>
      <p>{{ t('whyLotus.whyNotBitcoin.intro') }}</p>

      <div class="btc-realworld-card">
        <p class="eyebrow">{{ t('tourPage.s3.eyebrow') }}</p>
        <h3>{{ t('tourPage.s3.title') }}</h3>
        <p class="btc-realworld-lead">{{ t('tourPage.s3.lead') }}</p>
        <p class="btc-realworld-prompt">{{ t('tourPage.s3.prompt') }}</p>
        <div class="btc-bar-list">
          <div class="btc-bar-row">
            <div class="btc-bar-meta">
              <span>{{ t('tourPage.s3.barTrial') }}</span>
              <strong>~20%</strong>
            </div>
            <div class="btc-bar-track">
              <div class="btc-bar-fill btc-bar-fill--muted" style="width: 20%" />
            </div>
          </div>
          <div class="btc-bar-row">
            <div class="btc-bar-meta">
              <span>{{ t('tourPage.s3.barActive') }}</span>
              <strong>~1.5%</strong>
            </div>
            <div class="btc-bar-track">
              <div class="btc-bar-fill btc-bar-fill--warn" style="width: 3%" />
            </div>
          </div>
          <div class="btc-bar-row">
            <div class="btc-bar-meta">
              <span>{{ t('tourPage.s3.barHoard') }}</span>
              <strong>~98%</strong>
            </div>
            <div class="btc-bar-track">
              <div class="btc-bar-fill btc-bar-fill--blue" style="width: 98%" />
            </div>
          </div>
        </div>
        <p class="btc-realworld-citation">{{ t('tourPage.s3.citation') }}</p>
        <p class="btc-realworld-takeaway">{{ t('tourPage.s3.takeaway') }}</p>
        <p class="btc-realworld-link">
          <NuxtLink :to="lp('/bitcoin-economics/')">{{ t('tourPage.s3.deepLink') }}</NuxtLink>
        </p>
      </div>

      <ol class="protocol-changes">
        <LotusCard as="li" class="change-card">
          <i18n-t keypath="whyLotus.whyNotBitcoin.card1.title" tag="h3" scope="global">
            <template #cu><code>cu</code></template>
          </i18n-t>
          <p>
            <strong>{{ t('whyLotus.whyNotBitcoin.card6.label') }}</strong> <i18n-t keypath="whyLotus.whyNotBitcoin.card1.body" tag="span" scope="global">
              <template #cu><code>cu</code></template>
              <template #tps><strong>{{ t('whyLotus.whyNotBitcoin.card1.tps') }}</strong></template>
            </i18n-t>
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong> <a href="https://arxiv.org/abs/2012.00854" target="_blank" rel="noopener">Roughgarden, Transaction Fee Mechanism Design (2020)</a> ·
            <a href="/developers/specs/snowstorm/#sets-and-epochs">Lotus Mempool Reconciliation spec</a> ·
            <a href="/developers/specs/costs-and-fees/">Lotus Resources &amp; Parameters spec</a>
          </p>
        </LotusCard>

        <LotusCard as="li" class="change-card">
          <h3>2. Prefix-compressed UTXO state tree (<code>UtxoRoot</code> — Merklix / Patricia / Jellyfish SMT)</h3>
          <p>
            <strong>What changed &amp; why:</strong> Bitcoin block headers commit only to transactions,
            not to the live set of unspent coins. A node must either replay every block since 2009 or
            trust an unverified snapshot. Lotus commits the entire live UTXO set into every 134-byte
            header via a 16-ary prefix-compressed Sparse Merkle / Patricia (Jellyfish) tree, enabling
            compact stateless coin proofs, faster sync, and safe reverse pruning.
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong> <a href="https://www.cs.umd.edu/~mwh/papers/gpads.pdf" target="_blank" rel="noopener">Miller et al., Authenticated Data Structures (2012)</a> ·
            <a href="https://eprint.iacr.org/2016/683" target="_blank" rel="noopener">Dahlberg et al., Sparse Merkle Trees (2016)</a> ·
            <a href="https://developers.diem.com/papers/jellyfish-merkle-tree/2021-01-14.pdf" target="_blank" rel="noopener">Gao et al., Jellyfish Merkle Tree (2020)</a> ·
            <a href="https://eprint.iacr.org/2019/611" target="_blank" rel="noopener">Dryja, Utreexo (2019)</a> ·
            <a href="https://github.com/tomasvdw/merklix" target="_blank" rel="noopener">Merklix Tree</a> ·
            <a href="/developers/specs/state/">Lotus Commitments &amp; State spec</a>
          </p>
        </LotusCard>

        <LotusCard as="li" class="change-card">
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
            <strong>Research &amp; specs:</strong> <a href="https://github.com/bitcoin/bips/blob/master/bip-0143.mediawiki" target="_blank" rel="noopener">BIP 143 (Lau &amp; Wuille, 2016)</a> ·
            <a href="https://github.com/bitcoin/bips/blob/master/bip-0340.mediawiki" target="_blank" rel="noopener">BIP 340 Schnorr (Wuille et al., 2020)</a> ·
            <a href="https://github.com/BLAKE3-team/BLAKE3-specs/blob/master/blake3.pdf" target="_blank" rel="noopener">O’Connor et al., BLAKE3 (2020)</a> ·
            <a href="/developers/specs/serialization/">Lotus Encoding &amp; Signatures spec</a>
          </p>
        </LotusCard>

        <LotusCard as="li" class="change-card">
          <h3>4. Multi-branch MAST covenants, 8,192-bit big-int math &amp; static Compute-Unit (<code>cu</code>) VM</h3>
          <p>
            <strong>{{ t('whyLotus.whyNotBitcoin.card6.label') }}</strong> <i18n-t keypath="whyLotus.whyNotBitcoin.card4.body" tag="span" scope="global">
              <template #cu><code>cu</code></template>
              <template #mul><code>MUL</code></template>
              <template #div><code>DIV</code></template>
              <template #mod><code>MOD</code></template>
              <template #sqrt><code>SQRT</code></template>
              <template #log><code>LOG</code></template>
            </i18n-t>
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong> <a href="https://github.com/bitcoin/bips/blob/master/bip-0114.mediawiki" target="_blank" rel="noopener">BIP 114</a> /
            <a href="https://github.com/bitcoin/bips/blob/master/bip-0117.mediawiki" target="_blank" rel="noopener">BIP 117 (MAST)</a> ·
            <a href="https://github.com/bitcoin/bips/blob/master/bip-0341.mediawiki" target="_blank" rel="noopener">BIP 341 (Taproot)</a> ·
            <a href="/developers/specs/scripts/">Lotus VM spec</a> ·
            <a href="/developers/specs/lotus-language/">Lotus Language Reference</a>
          </p>
        </LotusCard>

        <LotusCard as="li" class="change-card">
          <h3>{{ t('whyLotus.whyNotBitcoin.card5.title') }}</h3>
          <p>
            <strong>{{ t('whyLotus.whyNotBitcoin.card6.label') }}</strong> {{ t('whyLotus.whyNotBitcoin.card5.body') }}
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong> <a href="https://arxiv.org/abs/1906.08936" target="_blank" rel="noopener">Team Rocket et al., Snowflake to Avalanche (2019)</a> ·
            <a href="https://e.cash/upgrade" target="_blank" rel="noopener">eCash Avalanche Post-Consensus</a> ·
            <a href="/developers/specs/snowstorm/">Lotus Snowstorm spec</a>
          </p>
        </LotusCard>

        <LotusCard as="li" class="change-card">
          <h3>6. Difficulty-governed monetary policy &amp; fee burning (no halving security cliff)</h3>
          <p>
            <strong>{{ t('whyLotus.whyNotBitcoin.card6.label') }}</strong> <i18n-t keypath="whyLotus.whyNotBitcoin.card6.body" tag="span" scope="global">
              <template #cu><code>cu</code></template>
            </i18n-t>
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong> <a href="https://www.cs.princeton.edu/~arvindn/publications/mining_CCS.pdf" target="_blank" rel="noopener">Carlsten et al., On the Instability of Bitcoin Without the Block Reward (ACM CCS 2016)</a> ·
            <a href="https://arxiv.org/abs/2012.00854" target="_blank" rel="noopener">Roughgarden, Transaction Fee Mechanism Design / EIP-1559 (2020)</a> ·
            <a href="/research/papers/consensus-energy-en.pdf">Chancellor, Consensus &amp; Energy</a> ·
            <a href="/developers/specs/monetary/">Lotus Issuance &amp; Time spec</a>
          </p>
        </LotusCard>

        <LotusCard as="li" class="change-card">
          <h3>7. Header history tree (<code>history_root</code>) &amp; fee-backed output expiry</h3>
          <p>
            <strong>{{ t('whyLotus.whyNotBitcoin.card7.label') }}</strong> <i18n-t keypath="whyLotus.whyNotBitcoin.card7.body" tag="span" scope="global">
              <template #historyRoot><code>history_root</code></template>
            </i18n-t>
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong> <a href="https://eprint.iacr.org/2019/226" target="_blank" rel="noopener">Bünz et al., FlyClient (IEEE S&amp;P 2020)</a> ·
            <a href="/developers/specs/state/#header-history-tree">Lotus Header History Tree spec</a> ·
            <a href="/developers/specs/costs-and-fees/">Resources &amp; Parameters spec</a>
          </p>
        </LotusCard>

        <LotusCard as="li" class="change-card">
          <h3>8. First-class native tokens &amp; parallel UTXO verification</h3>
          <p>
            <strong>What changed &amp; why:</strong> Bitcoin has no consensus-enforced token layer,
            forcing users onto fragile off-chain indexer protocols (BRC-20, Runes) where miners cannot
            enforce conservation. Lotus enforces native token balances directly in consensus
            (<code>TXTOKENBALANCE</code>) alongside XPI while verifying independent UTXO transactions
            in parallel across CPU cores with no global state lock.
          </p>
          <p class="citations">
            <strong>Research &amp; specs:</strong> <a href="https://cashtokens.org/docs/spec/chip/" target="_blank" rel="noopener">Dreyzehner, CashTokens (CHIP-2022-02)</a> ·
            <a href="/developers/specs/">Lotus Consensus spec</a>
          </p>
        </LotusCard>
      </ol>
    </section>

    <section aria-labelledby="chain-matrix" class="chain-matrix">
      <h2 id="chain-matrix">{{ t('whyLotus.chainMatrix.heading') }}</h2>
      <p>{{ t('whyLotus.chainMatrix.intro') }}</p>
      <div class="compare-wrap">
        <table class="compare-table chain-matrix-table">
          <thead>
            <tr>
              <th scope="col">{{ t('whyLotus.chainMatrix.columns.network') }}</th>
              <th scope="col">{{ t('whyLotus.chainMatrix.columns.tps') }}</th>
              <th scope="col">{{ t('whyLotus.chainMatrix.columns.fee') }}</th>
              <th scope="col">{{ t('whyLotus.chainMatrix.columns.finality') }}</th>
              <th scope="col">{{ t('whyLotus.chainMatrix.columns.consensus') }}</th>
              <th scope="col">{{ t('whyLotus.chainMatrix.columns.walletSafety') }}</th>
              <th scope="col">{{ t('whyLotus.chainMatrix.columns.monetaryPolicy') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr class="lotus-row">
              <th scope="row">Lotus (XPI)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~100,000 design load (12M tx / 120s; no fixed cap)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')"><i18n-t keypath="whyLotus.chainMatrix.lotusFee" tag="span" scope="global"><template #cu><code>cu</code></template></i18n-t></td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">{{ t('whyLotus.chainMatrix.lotusFinality') }}</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">PoW (BLAKE3) + Snowstorm polling</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')"><i18n-t keypath="whyLotus.chainMatrix.lotusWalletSafety" tag="span" scope="global"><template #cu><code>cu</code></template></i18n-t></td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">{{ t('whyLotus.chainMatrix.lotusMonetaryPolicy') }}</td>
            </tr>
            <tr>
              <th scope="row">Banks &amp; Fiat (Cards / ACH / Wire)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~65,000+ (card networks; centralized)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">2–3% merchant interchange; $15–$50 wires</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">Instant auth; 1–5 days settlement (reversible up to 120d)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">Central banks &amp; permissioned clearinghouses</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">Custodial; fraud reversible, accounts freezable</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">Discretionary central-bank &amp; commercial credit issuance</td>
            </tr>
            <tr>
              <th scope="row">Bitcoin (BTC)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~7 TPS base layer (4 MWU / 10 min cap)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">$1–$50+ during congestion</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">~10 min blocks; ~60 min economic finality</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">PoW (SHA-256d)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">Minimal stack script; no native covenants or tokens</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">Fixed 21M cap; 4-year halvings drop subsidy to 0</td>
            </tr>
            <tr>
              <th scope="row">Ethereum (ETH)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~15–30 TPS L1 (thousands via L2 rollups)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">$0.50–$20+ L1 (sub-cent on L2s)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">12s slots; ~13 min finality</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">Proof-of-Stake (Gasper)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">EVM global state; blind approvals &amp; revert gas loss</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">Staking issuance + EIP-1559 base-fee burn</td>
            </tr>
            <tr>
              <th scope="row">Solana (SOL)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~65,000 theoretical (~2,000–4,000 sustained non-vote)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">&lt;$0.01 (priority spikes on hot accounts)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">~400 ms slots; ~12s finalized</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">PoS + Proof-of-History</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">BPF programs; simulation can drift before inclusion</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">Disinflationary staking schedule + 50% fee burn</td>
            </tr>
            <tr>
              <th scope="row">XRP Ledger (XRP)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~1,500–3,400 TPS</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">&lt;$0.001 (fee burned)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">~3–5s deterministic ledger close</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">Federated Unique Node List (UNL)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">Built-in payment primitives; limited programmability</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">100B pre-mined supply; escrow release + fee burn</td>
            </tr>
            <tr>
              <th scope="row">BNB Chain (BNB)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~2,000–5,000 TPS (high gas-limit EVM)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">~$0.01–$0.10</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">~0.75–3s blocks; ~2–8s fast finality</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">Proof of Staked Authority (small validator set)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">EVM; same blind-approval &amp; revert-gas risks</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">Pre-mined supply with periodic auto-burn</td>
            </tr>
            <tr>
              <th scope="row">TRON (TRX)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~2,000 TPS</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">Bandwidth/Energy staking or ~$0.10–$2+</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">3s blocks; ~57s solidity</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">Delegated PoS (27 Super Representatives)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">TVM (EVM-derived); blind approvals &amp; energy drains</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">Block rewards to 27 delegates + energy fee burn</td>
            </tr>
            <tr>
              <th scope="row">Cardano (ADA)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~250–1,000 TPS (eUTXO; L2 Hydra higher)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">~$0.10–$0.30</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">~20s blocks; ~5–15 min settlement</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">Proof-of-Stake (Ouroboros)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">eUTXO (Plutus); deterministic fees, no header UTXO tree</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">45B cap with decaying staking reserve</td>
            </tr>
            <tr>
              <th scope="row">Dogecoin (DOGE)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~33 TPS (1 MB / 1 min cap)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">~$0.01–$0.10</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">1 min blocks; ~10–30 min finality</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">PoW (Scrypt AuxPoW merged with Litecoin)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">Legacy Bitcoin Script; no covenants or native tokens</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">Fixed 10,000 DOGE/block tail (no difficulty link)</td>
            </tr>
            <tr>
              <th scope="row">Bitcoin Cash / eCash (BCH/XEC)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~100–250 TPS (32 MB / 10 min; adaptive on BCH)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">&lt;$0.01</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">10 min blocks; eCash ~2–3s Avalanche finality</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">PoW (SHA-256d); eCash adds Avalanche staking</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">UTXO covenants (BCH CashTokens); no header UTXO tree or <code>cu</code> burn</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">Fixed 21M cap (4-year halvings)</td>
            </tr>
            <tr>
              <th scope="row">Monero (XMR)</th>
              <td :data-label="t('whyLotus.chainMatrix.columns.tps')">~30–100 TPS (dynamic block size)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.fee')">~$0.01–$0.05</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.finality')">2 min blocks; ~20 min (10-block lock)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.consensus')">PoW (RandomX CPU-oriented)</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.walletSafety')">Default privacy (ring sigs / Stealth / Bulletproofs); no smart contracts</td>
              <td :data-label="t('whyLotus.chainMatrix.columns.monetaryPolicy')">Fixed 0.6 XMR/block tail emission</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <LotusCard as="section" tone="tinted" padding="spacious" aria-labelledby="try-closing" class="cta-band">
      <h2 id="try-closing">{{ t('whyLotus.closingCta.heading') }}</h2>
      <p>{{ t('whyLotus.closingCta.body') }}</p>
      <div class="hero-actions">
        <LotusButton :href="vaseUrl" external variant="primary">{{ t('whyLotus.closingCta.openVase') }}</LotusButton>
        <LotusButton to="/get-started/" variant="secondary">{{ t('whyLotus.closingCta.getStarted') }}</LotusButton>
        <NuxtLink class="text-link" :to="lp('/vision/')">{{ t('whyLotus.cta.vision') }}</NuxtLink>
        <NuxtLink class="text-link" :to="lp('/credit-money/')">{{ t('creditMoney.hero.title') }}</NuxtLink>
        <NuxtLink class="text-link" :to="lp('/bitcoin-economics/')">{{ t('bitcoinEconomics.hero.title') }}</NuxtLink>
        <NuxtLink class="text-link" :to="lp('/currency-competition/')">{{ t('currencyComp.hero.title') }}</NuxtLink>
        <a class="text-link" href="/developers/specs/">{{ t('whyLotus.closingCta.readSpecs') }}</a>
      </div>
    </LotusCard>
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
.text-link {
  font-weight: 600;
}
.promises {
  margin: 2.5rem 0;
}
.promise-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  gap: 0.9rem;
  margin-top: 1.15rem;
}
.promise-card h3 {
  font-size: 1.06rem;
  color: var(--purple);
  margin: 0 0 0.45rem;
  line-height: 1.25;
}
.promise-card p {
  margin: 0;
  font-size: 0.91rem;
  line-height: 1.48;
}
.rapture-figure {
  margin: 2.2rem 0;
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
    display: block;
    padding: 0.75rem 1rem;
    border-bottom: 1px solid var(--line);
  }
  .compare-table tbody td:last-child {
    border-bottom: 0;
  }
  .compare-table tbody td::before {
    content: attr(data-label);
    display: block;
    margin-bottom: 0.2rem;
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
}
.cta-band h2 {
  color: var(--purple);
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.65rem;
}
.eyebrow + h2 {
  border-top: 0;
  padding-top: 0;
  margin-top: 0;
}
.cta-band .hero-actions {
  margin: 1.2rem 0 0;
}
.stakes-band {
  margin: 2.5rem 0;
}
.stakes-actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.75rem;
  margin: 1.2rem 0 0;
}
.stakes-actions :deep(.lotus-btn) {
  width: 100%;
  text-align: center;
  padding: 0.6rem 0.9rem;
  font-size: 0.9rem;
  line-height: 1.25;
}
@media (max-width: 48rem) {
  .stakes-actions {
    grid-template-columns: 1fr;
  }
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
.built-here h3 {
  margin-top: 2.2rem;
  margin-bottom: 0.55rem;
  font-size: 1.25rem;
}
.built-here-quote {
  margin: 1.6rem 0;
  padding: 0.2rem 0 0.2rem 1.1rem;
  border-left: 3px solid currentColor;
  font-size: 1.15rem;
  font-weight: 600;
  line-height: 1.5;
}
.built-here-quote p {
  margin: 0;
}
.built-here-table caption {
  caption-side: top;
  text-align: left;
  font-size: 0.9rem;
  font-weight: 600;
  padding-bottom: 0.5rem;
}
.built-here-link {
  font-size: 0.95rem;
  font-weight: 600;
}
.technical-part h3 {
  margin-top: 2rem;
  margin-bottom: 0.55rem;
  font-size: 1.25rem;
}
.btc-realworld-card {
  margin: 1.5rem 0 2rem;
  padding: clamp(1.25rem, 2.5vw, 1.75rem);
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: linear-gradient(160deg, #ffffff 30%, #faf5fc);
}

.btc-realworld-card h3 {
  margin: 0.15rem 0 0.5rem;
  font-size: 1.25rem;
  color: #2f1137;
}

.btc-realworld-lead,
.btc-realworld-takeaway {
  margin: 0 0 0.85rem;
  line-height: 1.55;
}

.btc-realworld-prompt {
  margin: 0 0 0.75rem;
  font-weight: 700;
  font-size: 0.94rem;
  color: #3b1644;
}

.btc-bar-list {
  display: grid;
  gap: 0.7rem;
  margin-bottom: 0.85rem;
}

.btc-bar-meta {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
  font-size: 0.92rem;
  margin-bottom: 0.25rem;
}

.btc-bar-track {
  height: 0.65rem;
  border-radius: 999px;
  background: #ede4f1;
  overflow: hidden;
}

.btc-bar-fill {
  height: 100%;
  border-radius: 999px;
}

.btc-bar-fill--muted { background: #9b88a6; }
.btc-bar-fill--warn { background: #d55e00; }
.btc-bar-fill--blue { background: #1768a1; }

.btc-realworld-citation {
  margin: 0 0 0.85rem;
  font-size: 0.84rem;
  color: var(--muted);
}

.btc-realworld-link {
  margin: 0;
  font-weight: 700;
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
.chain-matrix .compare-wrap {
  width: min(94vw, 72rem);
  max-width: none;
  margin-inline-start: 50%;
  transform: translateX(-50%);
}
.chain-matrix-table th,
.chain-matrix-table td {
  font-size: 0.83rem;
  padding: 0.55rem 0.6rem;
}
.chain-matrix-table thead th:last-child,
.chain-matrix-table tbody td:last-child {
  background: transparent;
  font-weight: inherit;
}
.chain-matrix-table tbody tr.lotus-row th,
.chain-matrix-table tbody tr.lotus-row td {
  background: #f6edf8;
  font-weight: 600;
}
.chain-matrix-table tbody tr.lotus-row th {
  color: var(--purple);
  font-weight: 800;
}
.chain-matrix-table tbody th {
  min-width: 8rem;
}
@media (max-width: 48rem) {
  .chain-matrix .compare-wrap {
    width: auto;
    margin-inline-start: 0;
    transform: none;
  }
}
</style>
