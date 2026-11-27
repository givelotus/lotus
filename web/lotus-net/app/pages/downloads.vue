<script setup>
const practiceWallet = useRuntimeConfig().public.practiceWallet
useHead({ title: "Downloads" });
</script>

<template>
  <main id="content" class="article">
    <h1>Downloads</h1>
    <h2>Lotus development files</h2>
    <p>
      The specifications and examples are available to read and test. A verified
      node or wallet installer is still pending.
    </p>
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
    <p><a :href="practiceWallet">Open the Vase practice wallet</a> or
      <NuxtLink to="/wallets/#vase-extension">find the Chromium extension preview</NuxtLink>.</p>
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
