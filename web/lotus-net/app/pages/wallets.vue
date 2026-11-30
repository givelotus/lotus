<script setup>
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const canTryPayment = computed(() => localReview.value && config.firstFundsPilot)
useHead({ title: "Wallets" });
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>Lotus wallets</h1>
    <p>
      A wallet keeps the keys that let you spend your Lotus. Start with an empty
      one and make a backup before you receive money.
    </p>
    <h2 id="vase">Vase Web</h2>
    <p>Vase Web is the browser wallet for Lotus.
      <template v-if="config.hostedReview && canTryPayment">Use it to send and receive test XPI.</template>
      <template v-else-if="config.hostedReview">Check which test network it is connected to.</template>
      <template v-else>The network-connected version is in private testing.</template>
    </p>
    <p><NuxtLink to="/learn/payment/">Follow a payment made with Vase</NuxtLink>.</p>
    <p v-if="localReview && config.reviewGcpWallet"><a :href="config.reviewGcpWallet">Open Vase Web on the GCP regtest preview</a></p>
    <p v-else-if="localReview && config.reviewWallet"><a :href="config.reviewWallet">Open Vase Web on private regtest</a></p>
    <PrivateTestnetLinks />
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
    <p>Rapture combines messaging with a wallet for several networks. Open it at Signet. Lotus payment support is in private testing.</p>
    <p><NuxtLink to="/rapture/">Explore Rapture</NuxtLink> · <a href="https://signet.mx/">Open the app at Signet</a></p>
  </main>
</template>
