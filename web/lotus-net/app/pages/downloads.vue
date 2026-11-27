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
          href="/developers/specs/00505898/browser-connect/"
          >Lotus Wallet Connect · candidate protocol (read online)</a
        >
      </li>
      <li>
        <a
          href="/developers/specs/00505898/examples/psbt-profile-vectors.json"
          >Lotus V2 · transaction-format test cases (JSON)</a
        >
      </li>
    </ul>
    <p>Both files come from public source revision <code>00505898</code>.</p>
    <h2>Vase for mobile</h2>
    <p>The Flutter wallet has no verified V2 Android APK or iPhone download here yet. Android testing and Google Play distribution, followed by iOS TestFlight and App Store distribution, are planned. The browser wallet is also in development.</p>
    <h2>Vase browser extension</h2>
    <p><NuxtLink to="/wallets/#vase-extension">Check Chromium preview availability</NuxtLink>.</p>
    <h2>Developer tools</h2>
    <p>Find the <NuxtLink to="/developers/#tools">SDK and compiler source directories</NuxtLink> and a runnable V2 example.</p>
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
