<script setup>
useHead({ title: "Downloads" });
const repository = 'https://github.com/givelotus/lotusd/releases';
const testnetVersion = 'lotus-v2-0.34.1-testnet.1';
const testnetRelease = repository + '/tag/' + testnetVersion;
const testnetAssets = repository + '/download/' + testnetVersion;
const testnetArchive = testnetAssets + '/' + testnetVersion + '-linux-amd64.tar.gz';
</script>

<template>
  <main id="content" class="article">
    <h1>Downloads</h1>
    <h2>Lotus node · Temporary testnet</h2>
    <p>Run the Linux x86-64 prerelease <code>0.34.1-testnet.1</code> to try peering. On November 30, 2026,
      a fresh node joined the public seed over WebSocket and synced block 1. Vase Web payments are still in private testing.</p>
    <p>Start with <code>-testnet</code> and a separate data directory. The built-in peer is
      <code>wss://testnet.lotus.net:11605/p2p/ws</code>.
      Use fresh test keys. This test chain can be reset.</p>
    <ul>
      <li><a :href="testnetArchive">Download Linux x86-64 (.tar.gz)</a></li>
      <li><a :href="testnetAssets + '/SHA256SUMS'">Download SHA-256 checksums</a></li>
      <li><a :href="testnetRelease">Release notes and setup details</a></li>
    </ul>
    <h2>Lotus development files</h2>
    <ul>
      <li>
        <a
          href="/developers/specs/00505898/browser-connect/"
          >Multi-chain wallet connection · protocol specification</a
        >
      </li>
      <li>
        <a
          href="/developers/specs/00505898/examples/psbt-profile-vectors.json"
          >Lotus · transaction-format test cases (JSON)</a
        >
      </li>
    </ul>
    <p>Both files come from public source revision <code>00505898</code>.</p>
    <h2>Vase Web</h2>
    <p><NuxtLink to="/wallets/#vase">Check Vase Web release status</NuxtLink>.</p>
    <h2>Vase Native</h2>
    <p>The <NuxtLink to="/wallets/#vase-native">iOS and Android app</NuxtLink> is in development.
      A verified APK, TestFlight build and app store downloads are pending.</p>
    <h2>Developer tools</h2>
    <p>Find the <NuxtLink to="/developers/#tools">SDK and compiler source directories</NuxtLink> or <NuxtLink to="/developers/#quickstart">run the transaction encoding example</NuxtLink>.</p>
    <p>Looking for an earlier node binary? <NuxtLink to="/legacy/#releases">Find versioned legacy releases and checksums</NuxtLink>.</p>
    <h2>Get a wallet</h2>
    <p>
      To receive Lotus or pay someone,
      <NuxtLink to="/wallets/">choose a wallet</NuxtLink> for your device.
    </p>
  </main>
</template>
