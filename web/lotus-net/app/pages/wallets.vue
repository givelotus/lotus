<script setup>
const practiceWallet = useRuntimeConfig().public.practiceWallet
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
    <h2 id="vase">Vase Web</h2>
    <p>Explore Vase Web with 25 simulated XPI. Choose Receive to see a practice address, or Send
      to try a 1 XPI payment. Reloading starts a fresh session. The network-connected wallet is in private testing.</p>
    <p><a class="button" :href="practiceWallet">Open the Vase practice wallet</a></p>
    <p v-if="localReview"><a :href="config.reviewWallet">Open Vase Web on the private test network</a></p>
    <h3 id="vase-extension">Vase Web browser extension</h3>
    <p>The Chromium extension is in private testing. It lets a website request a connection
      to Vase using <code>lotus-connect/1</code>. Signing a website’s payment request is disabled.</p>
    <div v-if="localReview && config.vaseExtensionAvailable">
      <p><a href="/review/downloads/vase-chromium.zip" download>Download the Vase Chromium extension (ZIP)</a></p>
      <p>Unzip the file. In Chromium, open Extensions, enable Developer mode, choose
        <strong>Load unpacked</strong> and select the folder containing <code>manifest.json</code>.</p>
    </div>
    <p v-if="localReview"><a href="http://127.0.0.1:4180/merchant.html">Try the Vase extension walkthrough</a>
      after loading the unpacked preview. It uses a practice balance that resets on reload.</p>
    <h2 id="vase-native">Vase Native</h2>
    <p>The native Lotus phone app is built with Dart and Flutter for iOS and Android.
      It is in development. A public App Store or Google Play release is pending.</p>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/wallets/vase"
        >View the Vase Native source</a
      >
    </p>
    <h2 id="rapture">Rapture</h2>
    <p>Rapture combines messaging with a wallet for several networks. The app at signet.mx currently
      appears as Frank. Lotus payment support for the network in development is being tested privately.</p>
    <p><NuxtLink to="/rapture/">Explore Rapture</NuxtLink> · <a href="https://signet.mx/">Open the app at Signet</a></p>
  </main>
</template>
