<script setup>
import developerSections from '../../data/developer-sections.json'
import catalog from '../../data/tooling.json'

useHead({
  title: 'Developers',
  meta: [{
    name: 'description',
    content: 'Build on Lotus: statically typed smart contracts with deterministic cu bounds, multi-branch MAST, native tokens, and the embedded Chronik indexer.',
  }],
  link: [{ rel: 'stylesheet', href: '/developer-sections.css' }],
})

const config = useRuntimeConfig().public
const integratedReview = config.integratedReview
const specs = '/developers/specs/'
const chapters = [
  ['consensus', 'Consensus rules'],
  ['development-profile', 'Development network profile'],
  ['lotus-vm', 'Lotus VM specification'],
  ['lotus-language', 'Lotus language and compiler'],
  ['decisions/vm-semantics', 'VM semantics and opcodes'],
  ['script-abi', 'Script and wallet ABI'],
  ['addresses', 'Addresses'],
  ['psbt', 'Transaction signing format'],
  ['browser-connect', 'Multi-chain wallet connection'],
  ['message-signing', 'Sign a message'],
  ['decisions', 'Protocol decisions'],
]

const sampleContract = `pragma edition "2026.2";
pragma optimizer "v2";

state separate VaultState {
    nonce: Int,
    recovery_root: BranchRoot,
}

contract RateLimitedVault<owner: PublicKey, cap: Amount> {
    function withdraw(sig: Signature, nonce: Int, recovery_root: BranchRoot) {
        require(checksig(sig, owner));
        require(VaultState.verify(nonce, recovery_root));
        require(tx.outputs[0].value <= cap);
        require(tx.outputs[1].continues_branch(this.root));
        require(VaultState.matches(tx.outputs[1], nonce + 1, recovery_root));
    }
}`

const stack = [
  {
    title: 'Lotus Compiler & Standard Contracts',
    meta: '@givelotus/compiler v0.2.0 · edition "2026.2"',
    body: 'Statically typed contract language compiling to P03 bytecode, MAST policy trees, and typed ABI bindings. Install via npm or standalone tarball, including audited std/ templates with compile-time staticInvocationCu bounds.',
    href: '/developers/specs/lotus-language/',
    linkLabel: 'Language reference',
  },
  {
    title: 'Lotus VM & cu Pricing',
    meta: 'P03 bytecode · P05 fee model',
    body: 'Deterministic UTXO virtual machine with 16-branch MAST spending paths, monotone validity, and bounded loops. Every execution path has a known worst-case cu cost before broadcast.',
    href: '/developers/specs/lotus-vm/',
    linkLabel: 'VM specification',
  },
  {
    title: 'Chronik Indexer',
    meta: 'Embedded in lotusd · HTTP & WebSocket',
    body: 'First-class Protocol Buffers indexer running inside the node. Query blocks, UTXOs, native token balances, and transaction streams with zero external database sync.',
    href: '#testnet-api',
    linkLabel: 'Query Chronik locally',
  },
  {
    title: 'Multi-Chain Wallet Connect',
    meta: 'lotus-connect/1',
    body: 'Unified browser connection envelope spanning Lotus, Bitcoin-family, Ethereum, and Solana signing flows over a user-initiated private channel.',
    href: '/developers/specs/browser-connect/',
    linkLabel: 'Connection spec',
  },
  {
    title: 'SDKs',
    meta: 'Rust · TypeScript · Dart',
    body: 'Native transaction builders, address codecs, PSBT helpers, and Chronik clients across backend services, web apps, and Vase mobile wallets.',
    href: '#tools',
    linkLabel: 'Browse SDK sources',
  },
]
</script>

<template>
  <main id="content" tabindex="-1" class="article dev-page">
    <h1>Developers</h1>
    <nav class="developer-sections" aria-label="Developers sections">
      <a v-for="section in developerSections" :key="section.href" :href="section.href"
        :aria-current="section.href === '/developers/' ? 'page' : undefined">{{ section.label }}</a>
    </nav>

    <p class="lead">
      Write UTXO-native smart contracts with strict nominal hash typing, declarative state,
      and compile-time <code>cu</code> bounds—backed by an embedded Chronik indexer and
      native consensus-enforced tokens.
    </p>

    <div class="hero-actions">
      <a class="button" :href="specs + 'lotus-language/'">Lotus Language Reference</a>
      <a class="button-secondary" :href="specs + 'lotus-vm/'">Lotus VM Spec</a>
      <NuxtLink class="text-link" to="/developers/exchanges/">Exchange integration &rarr;</NuxtLink>
    </div>

    <section class="code-showcase" aria-label="Lotus Language edition 2026.2 example">
      <div class="code-header">
        <span class="code-title">vault.lotus</span>
        <span class="code-badges">
          <span>edition &quot;2026.2&quot;</span>
          <span>nominal BranchRoot</span>
          <span>static cu bound</span>
        </span>
      </div>
      <pre tabindex="0" aria-label="Example Lotus smart contract (vault.lotus)"><code>{{ sampleContract }}</code></pre>
      <p class="code-caption">
        Nominal 32-byte hash domains (<code>TxId</code>, <code>BranchRoot</code>, <code>TokenId</code>,
        <code>StateRoot</code>) prevent cross-domain substitution at compile time with
        <strong>0 VM instructions</strong> and <strong>0 <code>cu</code></strong> overhead.
      </p>
    </section>

    <h2 id="quickstart">Quickstart</h2>
    <p>Install the published Lotus Compiler in seconds, inspect deterministic <code>cu</code> costs, and query Chronik locally.</p>

    <h3>1. Install the Lotus Compiler (<code>@givelotus/compiler</code> v0.2.0)</h3>
    <p>
      Install <a href="https://www.npmjs.com/package/@givelotus/compiler" target="_blank" rel="noopener noreferrer"><code>@givelotus/compiler</code></a>
      (<code>v0.2.0</code>) globally from npm (Node.js 20+), or run it directly with <code>npx</code>. The package ships
      <code>lotus-contract-compile</code>, the <code>lotus-token</code> CLI (scaffold projects with <code>lotus-token init</code>),
      and the built-in <code>std@0.2.0</code> standard contract library. Browse complete examples in the
      <a href="https://github.com/givelotus/lotus/blob/main/tools/lotus-compiler/examples/gallery/README.md" target="_blank" rel="noopener noreferrer">Contract Gallery</a>
      or view source build instructions on <NuxtLink to="/downloads/#compiler">Downloads</NuxtLink>.
    </p>
    <pre tabindex="0" aria-label="Install @givelotus/compiler from npm"><code>npm install -g @givelotus/compiler
lotus-contract-compile --explain W0701
lotus-token init my-token

# Or run without a global install:
npx -p @givelotus/compiler lotus-contract-compile --explain W0701</code></pre>

    <h3>2. Inspect Standard Contracts &amp; static <code>cu</code> costs</h3>
    <p>
      Every contract compiles deterministically to P03 bytecode, MAST roots, and typed ABI schemas with exact worst-case
      <code>staticInvocationCu</code> bounds. Clone the repo to run the full test suite and inspect the audited <code>std/</code> contract library:
    </p>
    <pre tabindex="0" aria-label="Clone, test, and inspect standard contracts"><code>git clone https://github.com/givelotus/lotus.git
cd lotus/tools/lotus-compiler
npm ci &amp;&amp; npm test
ls std/</code></pre>

    <h3 id="testnet-api" tabindex="-1">3. Query Chronik &amp; daemon RPC</h3>
    <p>
      Start an isolated local testnet node from the Linux x86-64 <code>0.34.1-testnet.1</code>
      release (<NuxtLink to="/downloads/#linux-testnet">download &amp; verify</NuxtLink>).
      With networking disabled, the node exposes both JSON-RPC and the embedded Chronik
      Protocol Buffers API immediately.
    </p>
    <pre tabindex="0" aria-label="Start an isolated testnet node with local Chronik"><code>mkdir -p api-testnet-data
./lotusd -testnet -datadir="$PWD/api-testnet-data" -listen=0 -networkactive=0 \
  -rpcbind=127.0.0.1 -rpcallowip=127.0.0.1 \
  -chronik=1 -chronikbind=127.0.0.1:18331 -chronikpubliconrpcport=0</code></pre>
    <p>From a second terminal in the extracted folder, read chain state via RPC and Chronik:</p>
    <pre tabindex="0" aria-label="Read testnet state through RPC and Chronik"><code>./lotus-cli -testnet -datadir="$PWD/api-testnet-data" getblockchaininfo
./lotus-cli -testnet -datadir="$PWD/api-testnet-data" getblockhash 0
curl -fsS http://127.0.0.1:18331/blockchain-info -o chain-tip.pb
curl -fsS http://127.0.0.1:18331/block/0 -o genesis.pb</code></pre>
    <p class="note">
      RPC returns JSON (<code>chain: test</code>); Chronik serves Protocol Buffers. Note that RPC
      displays block hashes in reverse byte order relative to Chronik. Ready to join peers?
      Follow the <NuxtLink to="/downloads/#linux-testnet">testnet peering steps</NuxtLink>.
    </p>

    <h2 id="stack">Protocol stack</h2>
    <div class="stack-grid">
      <article v-for="item in stack" :key="item.title" class="stack-card">
        <p class="stack-meta">{{ item.meta }}</p>
        <h3>{{ item.title }}</h3>
        <p>{{ item.body }}</p>
        <p class="stack-link">
          <a :href="item.href">{{ item.linkLabel }} &rarr;</a>
        </p>
      </article>
    </div>

    <h2 id="wallet-connection">Multi-chain wallet connection</h2>
    <p>
      The <a :href="specs + 'browser-connect/'">browser connection specification</a> defines
      <code>lotus-connect/1</code>: an app declares requested capabilities and target network,
      then opens a private message channel after an explicit user gesture. Lotus, Bitcoin-family,
      Ethereum, and Solana requests share one typed envelope while preserving each chain’s
      native signing rules.
    </p>
    <p>
      Try direct payments with <NuxtLink to="/wallets/#vase">Vase Web</NuxtLink>
      <template v-if="config.publicWallet"> on the public Lotus testnet</template>, or
      <NuxtLink to="/learn/payment/#check-the-receipt" no-prefetch>inspect a recorded Vase transaction receipt</NuxtLink>.
    </p>

    <h2 id="tools">Compiler, indexer &amp; SDK sources</h2>
    <p>Pin these source directories for local builds and integration testing. Machine-readable metadata is published in the <a href="/developers/tooling-v1.json">tooling directory (JSON)</a>.</p>
    <div class="tool-list">
      <section v-for="tool in catalog.records" :key="tool.name" class="tool-item">
        <div class="tool-head">
          <h3>{{ tool.name }}</h3>
          <a class="rev-pill" :href="tool.source">source @ {{ tool.revision.slice(0, 8) }}</a>
        </div>
        <p>{{ tool.note }}</p>
      </section>
    </div>

    <h2 id="specifications">Protocol specifications</h2>
    <ul class="spec-grid">
      <li v-for="[slug, label] in chapters" :key="slug">
        <a :href="specs + slug + '/'">{{ label }}</a>
      </li>
    </ul>
    <p>
      Conformance assets:
      <a :href="specs + 'addresses/#test-vectors'">address test vectors</a> ·
      <a :href="specs + 'library/opcodes.html'">Lotus VM opcode index</a> ·
      <a :href="specs + 'vectors/index.json'">conformance vector directory (JSON)</a>.
    </p>

    <section v-if="integratedReview" class="review-box">
      <h2>Private network profiles</h2>
      <p>
        Use the <a href="/review/network-profiles/v1.json">generated network registry</a> and
        <a href="/review/network-profiles/v1-vectors.json">network identity test vectors</a> to verify
        which network your wallet or explorer is reading. Each private regtest instance carries its own
        block-one checkpoint.
      </p>
    </section>

    <section class="explore-strip">
      <div>
        <h2>Explore &amp; download</h2>
        <p>
          Inspect transactions in the <a href="https://explorer.lotus.net/" target="_blank" rel="noopener noreferrer">Lotus Explorer</a>,
          scope listing requirements in <NuxtLink to="/developers/exchanges/">Exchange integration</NuxtLink>,
          or grab binaries on <NuxtLink to="/downloads/">Downloads</NuxtLink>.
        </p>
      </div>
      <p class="source-rev">Protocol reference tracks source revision <code>8d4359de</code>.</p>
    </section>
  </main>
</template>

<style scoped>
.lead {
  font-size: 1.15rem;
  line-height: 1.55;
  max-width: 62ch;
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .85rem 1.2rem;
  margin: 1.4rem 0 1.8rem;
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

.button-secondary:hover {
  background: #f6edf8;
}

.text-link {
  font-weight: 650;
}

.code-showcase {
  margin: 1.5rem 0 2.4rem;
  border: 1px solid #e4d7e7;
  border-radius: .75rem;
  background: #faf6fb;
  overflow: hidden;
}

.code-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: .5rem 1rem;
  padding: .65rem 1rem;
  background: #f6edf8;
  border-bottom: 1px solid #e4d7e7;
  font-size: .9rem;
}

.code-title {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-weight: 700;
  color: var(--ink);
}

.code-badges {
  display: flex;
  flex-wrap: wrap;
  gap: .4rem;
}

.code-badges span {
  padding: .15rem .55rem;
  border-radius: 999px;
  background: var(--paper);
  border: 1px solid #decce2;
  color: var(--purple);
  font-size: .8rem;
  font-weight: 650;
}

.code-showcase pre {
  margin: 0;
  max-width: 100%;
  border-left: 0;
  border-radius: 0;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  background: #221c25;
  color: #f8f2fa;
  padding: 1.15rem 1.25rem;
  font-size: .92rem;
  line-height: 1.5;
}

.code-caption {
  margin: 0;
  padding: .75rem 1rem;
  font-size: .92rem;
  max-width: none;
  color: #463a49;
}

.note {
  font-size: .95rem;
  color: #463a49;
}

.stack-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14.5rem), 1fr));
  gap: 1rem;
  margin: 1.25rem 0 2rem;
}

.stack-card {
  display: flex;
  flex-direction: column;
  padding: 1.15rem 1.2rem;
  border: 1px solid #e4d7e7;
  border-radius: .75rem;
  background: #faf6fb;
}

.stack-meta {
  margin: 0 0 .35rem;
  font-size: .82rem;
  font-weight: 700;
  color: var(--purple);
  letter-spacing: .01em;
}

.stack-card h3 {
  margin: 0 0 .5rem;
  font-size: 1.25rem;
  line-height: 1.2;
}

.stack-card p {
  margin: 0 0 .75rem;
  font-size: .95rem;
}

.stack-link {
  margin-top: auto !important;
  margin-bottom: 0 !important;
  font-weight: 650;
}

.tool-list {
  display: grid;
  gap: .85rem;
  margin: 1.25rem 0 2rem;
}

.tool-item {
  padding: 1rem 1.15rem;
  border: 1px solid var(--line);
  border-radius: .65rem;
  background: var(--paper);
}

.tool-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: .4rem 1rem;
  margin-bottom: .35rem;
}

.tool-head h3 {
  margin: 0;
  font-size: 1.25rem;
}

.rev-pill {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: .84rem;
  font-weight: 600;
}

.tool-item p {
  margin: 0;
  font-size: .96rem;
}

.spec-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
  gap: .4rem 1.4rem;
  padding-left: 1.2rem;
  margin: 1rem 0 1.25rem;
}

.review-box {
  margin-top: 2rem;
  padding: 1.1rem 1.25rem;
  border: 1px solid #decce2;
  border-radius: .75rem;
  background: #f6edf8;
}

.review-box h2 {
  border-top: 0;
  padding-top: 0;
  margin-top: 0;
  font-size: 1.5rem;
}

.explore-strip {
  margin-top: 2.5rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--line);
}

.explore-strip h2 {
  border-top: 0;
  padding-top: 0;
  margin-top: 0;
}

.source-rev {
  margin-top: 1.25rem;
  font-size: .88rem;
  color: #5b4660;
}
</style>
