<script setup>
const localReview = useLocalReview()
const config = useRuntimeConfig().public
useHead({ title: "Wallets" });
</script>

<template>
  <main id="content" class="article">
    <h1>Choose a wallet.</h1>
    <p>
      A wallet keeps the keys that let you spend your Lotus. Start with an empty
      one and make a backup before you receive money.
    </p>
    <h2 id="vase">Vase</h2>
    <p>
      Vase is the official Lotus web wallet. Its public home will be
      <strong>wallet.lotus.net</strong>. The current private preview runs on
      a separate test network and uses test funds only.
    </p>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/wallets/vase"
        >Explore the Vase project</a
      >
    </p>
    <p v-if="localReview"><a :href="config.reviewWallet">Open Vase on the private test network</a></p>
    <h2 id="vase-extension">Vase browser extension</h2>
    <p>The Chromium extension is in private testing. It lets a website request a connection
      to Vase using <code>lotus-connect/1</code>. Signing a website’s payment request is disabled.</p>
    <div v-if="localReview && config.vaseExtensionAvailable">
      <p><a href="/review/downloads/vase-chromium.zip" download>Download the Vase Chromium extension (ZIP)</a></p>
      <p>Unzip the file. In Chromium, open Extensions, enable Developer mode, choose
        <strong>Load unpacked</strong> and select the folder containing <code>manifest.json</code>.</p>
    </div>
    <h2 id="rapture">Rapture</h2>
    <p>Rapture is a wallet for several networks with built-in messaging.
      The Rapture name is coming to signet.mx.</p>
    <p><a href="https://signet.mx/">Visit signet.mx</a></p>
  </main>
</template>
