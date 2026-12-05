<script setup>
useHead({
  title: 'Lotus explorer',
  meta: [{
    name: 'description',
    content: 'Inspect Lotus transactions, MAST spending paths, native asset conservation, static cu budgets, and Snowstorm finality via Chronik.',
  }],
})
const localReview = useLocalReview()
const config = useRuntimeConfig().public

const localExplorerCommands = `git clone https://github.com/givelotus/lotus.git
cd lotus/explorer && npm ci
npm run build
node server.mjs --port 32181 --api http://127.0.0.1:18331`
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <p><NuxtLink to="/developers/">&larr; Developers</NuxtLink></p>
    <h1>Lotus explorer</h1>
    <p class="lead">
      Every Lotus transaction is self-describing: inputs expose their selected MAST spending path,
      outputs separate native assets from XPI, and execution costs are statically bounded in
      <code>cu</code>—all indexed directly by Chronik inside the node.
    </p>

    <div class="review-links">
      <a class="button" :href="config.publicExplorer || 'https://explorer.lotus.net/'" target="_blank" rel="noopener">Open Lotus Explorer (explorer.lotus.net) ↗</a>
      <a class="button-secondary" href="#run-locally">Run locally against Chronik</a>
      <a v-if="localReview && config.reviewGcpExplorer" class="button-secondary" :href="config.reviewGcpExplorer">Open GCP regtest explorer</a>
      <a v-if="localReview && config.reviewExplorer" class="button-secondary" :href="config.reviewExplorer">Open local regtest explorer</a>
    </div>
    <PrivateTestnetLinks />

    <section class="tx-preview" aria-label="Annotated Lotus transaction breakdown">
      <div class="tx-header">
        <div>
          <p class="tx-eyebrow">Annotated transaction preview</p>
          <p class="tx-id"><code>1dbb9f9d3616b4eb25a0721fc969618289f6898974e432888ba9dfd9d1e151fc</code></p>
        </div>
        <div class="tx-badges">
          <span class="badge-final">Snowstorm Finalized</span>
          <span class="badge-meta">Block #103</span>
        </div>
      </div>

      <div class="tx-grid">
        <div class="tx-col">
          <h3>Inputs (1)</h3>
          <div class="tx-row">
            <span class="row-tag">UTXO Spend</span>
            <p class="row-main"><code>a84c…91e2 : 0</code> · <code>1.250000 XPI</code></p>
            <p class="row-detail">
              <strong>MAST path:</strong> <code>path[0]</code> &rarr; <code>spend(sig)</code>
              (1 of 2 branches revealed; recovery branch stays hashed)
            </p>
          </div>
        </div>

        <div class="tx-col">
          <h3>Outputs (2)</h3>
          <div class="tx-row">
            <span class="row-tag">Output #0 · Payment</span>
            <p class="row-main"><code>txpi1q…9v4k</code> · <strong>1.000000 XPI</strong></p>
            <p class="row-detail">Native asset: none · State root: none</p>
          </div>
          <div class="tx-row">
            <span class="row-tag">Output #1 · Change</span>
            <p class="row-main"><code>txpi1q…3m8c</code> · <strong>0.249713 XPI</strong></p>
            <p class="row-detail">Continues vault branch · Unspent</p>
          </div>
        </div>
      </div>

      <div class="tx-footer">
        <div>
          <span class="foot-label">Native asset conservation</span>
          <strong>Verified (&Sigma; in = &Sigma; out + 287 atoms fee)</strong>
        </div>
        <div>
          <span class="foot-label">Execution &amp; wire budget</span>
          <strong>410 cu · 287 bytes</strong>
        </div>
        <div>
          <span class="foot-label">Settlement</span>
          <strong>Snowstorm pre-consensus + PoW block</strong>
        </div>
      </div>
    </section>

    <p>
      Want a full walkthrough of a live payment record?
      <NuxtLink to="/learn/payment/">See how Explorer records a Vase test payment</NuxtLink>.
    </p>

    <h2>What every transaction exposes</h2>
    <dl class="transaction-fields">
      <div>
        <dt>Inputs &amp; MAST paths</dt>
        <dd>Each spend links to its parent UTXO and identifies the exact MAST spending path executed—keeping unexecuted branches private while distinguishing spends, coinbase rewards, and native asset mints.</dd>
      </div>
      <div>
        <dt>Outputs &amp; assets</dt>
        <dd>Inspect XPI value, spending branches, native <code>TokenId</code> quantities, and declarative state commitments, with forward links once an output is spent.</dd>
      </div>
      <div>
        <dt>Public witnesses &amp; <code>cu</code></dt>
        <dd>Review the witness data satisfying each branch alongside deterministic compute-unit (<code>cu</code>) usage and block finality status.</dd>
      </div>
    </dl>

    <h2 id="run-locally">Run Explorer locally against Chronik</h2>
    <p>
      Point the explorer frontend at any <code>lotusd</code> node running with the embedded Chronik
      schema 3 index enabled (<NuxtLink to="/developers/#testnet-api">start a local Chronik node</NuxtLink>).
    </p>
    <pre tabindex="0" aria-label="Run the Lotus Explorer locally against Chronik"><code>{{ localExplorerCommands }}</code></pre>
    <p>
      Explore the live public testnet right now at
      <a :href="config.publicExplorer || 'https://explorer.lotus.net/'" target="_blank" rel="noopener">explorer.lotus.net ↗</a>,
      or <a href="https://github.com/givelotus/lotus/tree/main/explorer" target="_blank" rel="noopener">browse the Explorer source and Chronik API contract &rarr;</a>
    </p>
  </main>
</template>

<style scoped>
.lead {
  font-size: 1.12rem;
  max-width: 64ch;
}

.review-links {
  display: flex;
  flex-wrap: wrap;
  gap: .75rem;
  margin: 1.2rem 0;
}

.button-secondary {
  display: inline-flex;
  align-items: center;
  border-radius: 2rem;
  border: 1.5px solid var(--purple);
  color: var(--purple);
  background: var(--paper);
  padding: .68rem 1.4rem;
  text-decoration: none;
  font-weight: 650;
}

.tx-preview {
  margin: 1.75rem 0 1.5rem;
  border: 1px solid #decce2;
  border-radius: .85rem;
  background: #faf6fb;
  overflow: hidden;
}

.tx-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: .75rem 1rem;
  padding: 1rem 1.2rem;
  background: #f6edf8;
  border-bottom: 1px solid #e4d7e7;
}

.tx-eyebrow {
  margin: 0 0 .25rem;
  font-size: .78rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: .06em;
  color: var(--purple);
}

.tx-id {
  margin: 0;
  font-size: .88rem;
  word-break: break-all;
}

.tx-badges {
  display: flex;
  flex-wrap: wrap;
  gap: .4rem;
}

.badge-final {
  padding: .22rem .65rem;
  border-radius: 999px;
  background: var(--purple);
  color: #fff;
  font-size: .8rem;
  font-weight: 700;
}

.badge-meta {
  padding: .22rem .65rem;
  border-radius: 999px;
  background: var(--paper);
  border: 1px solid #decce2;
  color: var(--ink);
  font-size: .8rem;
  font-weight: 650;
}

.tx-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
  gap: 1rem;
  padding: 1.15rem 1.2rem;
}

.tx-col h3 {
  margin: 0 0 .65rem;
  font-size: 1.05rem;
  color: #5b4660;
}

.tx-row {
  padding: .8rem .9rem;
  border: 1px solid #e4d7e7;
  border-radius: .6rem;
  background: var(--paper);
  margin-bottom: .65rem;
}

.tx-row:last-child {
  margin-bottom: 0;
}

.row-tag {
  display: inline-block;
  font-size: .76rem;
  font-weight: 750;
  color: var(--purple);
  text-transform: uppercase;
  letter-spacing: .04em;
}

.row-main {
  margin: .2rem 0 .25rem;
  font-size: .95rem;
}

.row-detail {
  margin: 0;
  font-size: .86rem;
  color: #4f4153;
}

.tx-footer {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
  gap: .75rem 1rem;
  padding: .9rem 1.2rem;
  background: var(--paper);
  border-top: 1px solid #e4d7e7;
  font-size: .88rem;
}

.foot-label {
  display: block;
  font-size: .76rem;
  text-transform: uppercase;
  letter-spacing: .04em;
  color: #5b4660;
}

.transaction-fields {
  margin: 1rem 0 2rem;
  border-bottom: 1px solid var(--line);
}

.transaction-fields > div {
  display: grid;
  grid-template-columns: minmax(0, 11rem) minmax(0, 1fr);
  gap: .35rem 1.4rem;
  padding: .85rem 0;
  border-top: 1px solid var(--line);
}

.transaction-fields dt {
  font-weight: 700;
}

.transaction-fields dd {
  margin: 0;
  max-width: 64ch;
}

@media (max-width: 42rem) {
  .transaction-fields > div {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
