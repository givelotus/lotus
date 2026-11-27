<script setup>
import catalog from '../../data/tooling.json'
import profile from '../../../../../sdk/fixtures/vase-v2-regtest/1.json'
useHead({ title: "Developers" })
const integratedReview = useRuntimeConfig().public.integratedReview
const specs = '/developers/specs/00505898/'
const chapters = [
  ['consensus', 'Consensus rules'], ['development-profile', 'Development network profile'],
  ['addresses', 'Addresses'], ['psbt', 'Transaction signing format'],
  ['browser-connect', 'Multi-chain wallet connection'], ['message-signing', 'Sign a message'],
  ['script-abi', 'Script interface'], ['decisions', 'Protocol decisions']
]
</script>

<template>
  <main id="content" class="article">
    <h1>Developers</h1>
    <p>Building a wallet, an explorer or a payment app? Start with the same indexer, libraries and test cases the Lotus project uses. If a library is missing a feature, follow its source link below to contribute the change where other builders can use it.</p>
    <p><a class="button" href="/developers/docs/">Browse the full protocol documentation</a></p>
    <p><a href="#quickstart">Run your first encoding test</a> or <a href="#tools">choose an SDK and find its source</a>.</p>
    <p><NuxtLink to="/learn/payment/#check-the-receipt" no-prefetch>Verify a recorded Vase payment</NuxtLink> using
      the wallet receipt and the explorer record.</p>
    <h2 id="specifications">Lotus specifications</h2>
    <p>The reference describes the protocol at source revision <code>00505898</code>.</p>
    <ul><li v-for="[slug, label] in chapters" :key="slug"><a :href="specs + slug + '/'">{{ label }}</a></li></ul>
    <p><a :href="specs + 'addresses/#test-vectors'">Try the address test vectors</a> or <a :href="specs + 'vectors/index.json'">download the conformance vector directory</a>.</p>
    <section v-if="integratedReview">
      <h2>Private network profiles</h2>
      <p>Use the <a href="/review/network-profiles/v1.json">generated network registry</a> and
        <a href="/review/network-profiles/v1-vectors.json">network identity test vectors</a> to check
        which network your wallet or explorer is reading. Each private regtest instance also has its own
        block-one checkpoint. The proposed devnet still needs owner approval.</p>
    </section>
    <h2 id="quickstart">Run a transaction example</h2>
    <p>Check how Lotus encodes a transaction before connecting to a node. This Python example runs six encoding tests locally. It needs Git and Python 3.</p>
    <pre><code>git clone https://github.com/givelotus/lotus.git
cd lotus
git checkout --detach 00505898840826b09be2ecbb4c176f37b4e040c9
PYTHONPATH=tools/lotus-v2-reference python3 -m unittest discover \
  -s tools/lotus-v2-reference/tests -p test_encoding.py</code></pre>
    <h2 id="wallet-connection">Multi-chain wallet connection</h2>
    <p>The <a :href="specs + 'browser-connect/'">browser connection specification</a> defines
      <code>lotus-connect/1</code>. A site describes what it wants a wallet to do, identifies the
      network, and opens a private message channel after a user gesture. Bitcoin-family, Ethereum
      and Solana requests share an envelope. Each network has its own payment and signing rules.</p>
    <p>The Vase Chromium extension is a private prototype. It supports fixture approvals and checks
      the private Lotus network identity. Merchant-requested signing is disabled. The
      <NuxtLink to="/wallets/#vase">Vase PWA</NuxtLink> can send a test payment directly.</p>
    <h2 id="tools">Indexer, SDKs and compiler</h2>
    <p>Use these source checkouts during development. Package registry installs and release binaries will appear here as each distribution is verified.</p>
    <section v-for="tool in catalog.records" :key="tool.name">
      <h3>{{ tool.name }}</h3>
      <p>{{ tool.note }} <a :href="tool.source">{{ tool.name }} source at {{ tool.revision.slice(0,8) }}</a></p>
    </section>
    <p><a href="/developers/tooling-v1.json">Download the tooling directory (JSON)</a>.</p>
    <h2>What has been tested together?</h2>
    <p>On the private <code>{{ profile.profile }}</code> profile, Vase at <code>{{ profile.wallet.slice(0,8) }}</code> sent two payments using the Dart wallet code and the Chronik-enabled daemon at <code>{{ profile.daemon.slice(0,8) }}</code>. Each payment sent 1 test XPI and paid a fee of 0.287 test XPI. This is one local wallet and daemon pairing. Rust wallet payments still need their own compatibility check.</p>
    <p>The TypeScript wallet and Nakamoto SDK at <code>cca381de</code> passed 13 integration tests against that daemon, including receipt confirmation through Chronik. In the private Vase browser lab, a 1 XPI payment was signed in Chromium, mined at height {{ catalog.browserRegtestReceipt.height }} and looked up in the explorer. Its {{ catalog.browserRegtestReceipt.wireBytes }} bytes cost {{ catalog.browserRegtestReceipt.feeAtoms }} atoms at the TypeScript wallet’s regtest fee setting. The receipt and exact source revision are in the tooling directory.</p>
    <h2>Explore the chain</h2>
    <p><NuxtLink to="/developers/explorer/">Lotus explorer</NuxtLink> reads the node’s Chronik index. Check development status and find the explorer source.</p>
    <p><NuxtLink to="/downloads/">See available downloads</NuxtLink>.</p>
  </main>
</template>
