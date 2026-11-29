<script setup>
useHead({ title: "Downloads" });
const testnetRelease = 'https://github.com/givelotus/lotusd/releases/tag/lotus-v2-0.34.1-testnet.1';
const testnetAsset = 'https://github.com/givelotus/lotusd/releases/download/lotus-v2-0.34.1-testnet.1/lotus-v2-0.34.1-testnet.1-linux-amd64.tar.gz';
</script>

<template>
  <main id="content" class="article">
    <h1>Downloads</h1>
    <h2>Lotus node · Temporary testnet</h2>
    <p>Version 0.34.1-testnet.1 is available for Linux on Intel and AMD computers (x86-64).
      An ARM64 build is pending. The public bootstrap peer is still being set up.</p>
    <p>Use a separate data directory and fresh test keys. The test coins and chain data are disposable.</p>
    <ul>
      <li><a :href="testnetAsset">Download Linux x86-64 (.tar.gz)</a></li>
      <li><a :href="testnetRelease">Release notes and checksums</a></li>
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
