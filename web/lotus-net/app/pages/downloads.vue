<script setup>
useHead({ title: "Downloads" });
</script>

<template>
  <main id="content" class="article">
    <h1>Downloads</h1>
    <h2>Lotus V2 development files</h2>
    <p>
      The specifications and examples are available to read and test. A verified
      V2 node or wallet installer is still pending.
    </p>
    <ul>
      <li>
        <a
          href="https://raw.githubusercontent.com/givelotus/lotus/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2/browser-connect.md"
          >Lotus Wallet Connect · candidate protocol (Markdown)</a
        >
      </li>
      <li>
        <a
          href="https://raw.githubusercontent.com/givelotus/lotus/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2/examples/psbt-profile-vectors.json"
          >Lotus V2 · transaction-format test cases (JSON)</a
        >
      </li>
    </ul>
    <p>Both files come from public source revision <code>00505898</code>.</p>
    <h2>Get a wallet</h2>
    <p>
      To receive Lotus or pay someone,
      <NuxtLink to="/wallets/">choose a wallet</NuxtLink> for your device.
    </p>
    <h2>Node software</h2>
    <p>
      Lotus V2 is in development. Find earlier node software in
      <NuxtLink to="/build/documentation/legacy-releases/"
        >Legacy releases</NuxtLink
      >.
    </p>
  </main>
</template>
