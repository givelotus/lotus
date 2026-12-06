<script setup>
useHead({
  title: 'Lotus exchange integration',
  meta: [{
    name: 'description',
    content: 'Integrate Lotus (XPI) deposits, withdrawals, Chronik indexing, and network pins for exchanges and custodians.',
  }],
})

const networkPins = [
  { param: 'Address prefix (testnet)', value: 'txpi', note: 'Validate against the pinned network before assigning deposit addresses.' },
  { param: 'Base accounting unit', value: '1 XPI = 1,000,000 atoms', note: 'Store and reconcile all balances in exact integer atoms.' },
  { param: 'Native asset separation', value: 'Consensus-enforced TokenId', note: 'Native token outputs carry distinct TokenIds and never mix into XPI balances.' },
  { param: 'Indexer API', value: 'Chronik HTTP & WebSocket (Protobuf)', note: 'Runs embedded inside lotusd; stream deposits and query confirmed UTXOs directly.' },
  { param: 'Fee model', value: 'P05 deterministic cu + wire bytes', note: 'Compute worst-case execution cost statically before signing withdrawals.' },
  { param: 'Legacy chain isolation', value: 'Separate from Lotus Legacy', note: 'Keep keys, address books, nodes, and ledgers strictly isolated from Lotus Legacy.' },
]
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <p><NuxtLink to="/developers/">&larr; Developers</NuxtLink></p>
    <h1>Lotus exchange integration</h1>
    <p class="lead">
      Everything an exchange or custody engineering team needs to scope and qualify Lotus (XPI)
      deposits, withdrawals, and reconciliation—using the same <code>lotusd</code> node and
      embedded Chronik indexer.
    </p>

    <h2 id="parameters">Network parameters &amp; integration pins</h2>
    <p>
      Qualify your integration against the Lotus testnet first (test XPI has no cash value), then
      pin the approved mainnet release, genesis hash, block-one checkpoint, and signing
      <code>ChainID</code> before opening production markets.
    </p>
    <div class="table-scroll">
      <table class="pins-table">
        <thead>
          <tr>
            <th scope="col">Parameter</th>
            <th scope="col">Specification</th>
            <th scope="col">Operational requirement</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in networkPins" :key="row.param">
            <th scope="row">{{ row.param }}</th>
            <td><code>{{ row.value }}</code></td>
            <td>{{ row.note }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <h2 id="flow">Integration flow</h2>
    <ol class="flow-steps">
      <li>
        <strong>Pin node &amp; Chronik on startup</strong>
        <p>
          Run one reviewed <code>lotusd</code> release with its embedded Chronik indexer. On every
          start or restart, assert the genesis block, block-one checkpoint, signing <code>ChainID</code>,
          address prefix, and RPC network selector. Pause deposits and withdrawals automatically if
          any pin diverges.
        </p>
      </li>
      <li>
        <strong>Watch deposits via Chronik</strong>
        <p>
          Subscribe to customer deposit scripts over Chronik WebSocket or poll confirmed blocks over
          HTTP. Key every credit by <code>(txid, output_index)</code> so each XPI output is credited
          exactly once in integer atoms. Ignore or segregate outputs carrying a native <code>TokenId</code>.
        </p>
      </li>
      <li>
        <strong>Verify finality via daemon RPC</strong>
        <p>
          Record the confirming block hash and height for every deposit. Cross-check Chronik events
          against <code>lotusd</code> RPC before crediting accounts, enforce your confirmation
          threshold, and reconcile automatically on reorganization or indexer lag.
        </p>
      </li>
      <li>
        <strong>Build, sign &amp; reconcile withdrawals</strong>
        <p>
          Construct transactions under Lotus consensus and signature rules, validating destination,
          amount, change, and P05 <code>cu</code> fee budget prior to signing. Persist internal
          request IDs alongside resulting <code>txid</code>s so retries never double-spend, then
          verify final inclusion independently via RPC and Chronik.
        </p>
      </li>
    </ol>

    <section class="callout">
      <h3>Quick local verification</h3>
      <p>
        <NuxtLink to="/downloads/#linux-testnet">Download and verify the Linux testnet node</NuxtLink>,
        then <NuxtLink to="/developers/#testnet-api">run local RPC and Chronik reads</NuxtLink>.
        Follow the hash byte order documented for your pinned release (RPC hex hashes are reversed
        relative to Chronik Protocol Buffers).
      </p>
      <p class="callout-links">
        <a href="/developers/specs/addresses/#test-vectors">Address test vectors</a> ·
        <a href="/developers/specs/psbt/">Transaction signing format</a> ·
        <a href="/developers/docs/">Protocol documentation</a>
      </p>
    </section>

    <h2 id="readiness">Pre-launch qualification checklist</h2>
    <ul>
      <li>Keep Lotus and <NuxtLink to="/legacy/">Lotus Legacy</NuxtLink> wallets, nodes, and accounting tables strictly separate.</li>
      <li>Execute an end-to-end test deposit and withdrawal, then repeat across a full node and Chronik restart.</li>
      <li>Simulate a duplicate Chronik event and a chain reorganization to verify idempotent crediting and rollback.</li>
      <li>Confirm your operations runbook can halt credits/withdrawals and reconcile balances from chain state.</li>
    </ul>
  </main>
</template>

<style scoped>
.lead {
  font-size: 1.12rem;
  max-width: 64ch;
}

.table-scroll {
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  max-width: 100%;
  margin: 1.25rem 0 2rem;
  border: 1px solid #e4d7e7;
  border-radius: .75rem;
}

.pins-table {
  width: 100%;
  min-width: 34rem;
  border-collapse: collapse;
  font-size: .95rem;
  background: var(--paper);
}

.pins-table th,
.pins-table td {
  text-align: left;
  padding: .75rem .95rem;
  border-bottom: 1px solid #ece3ee;
  vertical-align: top;
}

.pins-table thead th {
  background: #f6edf8;
  color: var(--ink);
  font-weight: 800;
  border-bottom: 1px solid #decce2;
}

.pins-table tbody tr:last-child th,
.pins-table tbody tr:last-child td {
  border-bottom: 0;
}

.pins-table tbody th {
  font-weight: 700;
  white-space: nowrap;
}

.flow-steps {
  padding-left: 1.35rem;
  margin: 1.25rem 0 2rem;
}

.flow-steps li {
  margin-bottom: 1.15rem;
}

.flow-steps li p {
  margin: .3rem 0 0;
}

.callout {
  padding: 1.15rem 1.25rem;
  border-radius: .75rem;
  border: 1px solid #decce2;
  border-left: 4px solid var(--purple);
  background: #f6edf8;
  margin: 1.75rem 0;
}

.callout h3 {
  margin: 0 0 .45rem;
  font-size: 1.25rem;
}

.callout p {
  margin: .4rem 0;
}

.callout-links {
  font-weight: 650;
}
</style>
