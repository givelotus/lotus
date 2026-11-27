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
    <h2>Vase</h2>
    <p>
      <strong>Web version in development.</strong> The V2 preview uses test funds. Send live XPI only to a wallet for the current Lotus network. Vase is the simple Lotus
      wallet. It opens with the camera so you can scan the other person’s
      payment code. Its intended web home is <strong>wallet.lotus.net</strong>.
    </p>
    <p>
      <a
        href="https://github.com/givelotus/lotus/tree/00505898840826b09be2ecbb4c176f37b4e040c9/wallets/vase"
        >Explore the Vase project</a
      >
    </p>
    <p v-if="localReview"><a :href="config.reviewWallet">Open Vase on the private test network</a></p>
    <h2>Lotusia Web Wallet</h2>
    <p>
      <strong>Available in the browser.</strong> This community wallet runs on a
      phone or computer and keeps its keys on your device. Create a wallet,
      follow its backup instructions, then open Receive for your Lotus address.
    </p>
    <p>
      <a href="https://lotusia.network/wallet/">Open the Lotusia Web Wallet</a>
    </p>
    <h2 id="rapture">Rapture</h2>
    <p>
      <strong>Private development.</strong> Rapture is a wallet built from the
      Frank project. Its Lotus V2 preview uses test funds. A public Rapture
      download has yet to be verified.
    </p>
    <p>
      <a href="https://github.com/schancel/frank"
        >Read about the underlying Frank project</a
      >
    </p>
    <h2>Frank web wallet</h2>
    <p>
      <strong>Web app available.</strong> Frank on signet.mx combines a wallet
      for several networks with messaging. Check the selected network before
      receiving money. We haven’t verified a live Lotus mainnet payment in this
      build.
    </p>
    <p><a href="https://signet.mx/">Open Frank on signet.mx</a></p>
    <h2>Frank browser extension</h2>
    <p>
      <strong>Desktop downloads available.</strong> Frank also offers a wallet
      that opens alongside a website. These packages require manual
      installation. Choose the package for the browser you use.
    </p>
    <ul>
      <li>
        <a href="https://signet.mx/downloads/frank-extension-chrome.zip"
          >Chrome or Brave extension (ZIP)</a
        >
      </li>
      <li>
        <a href="https://signet.mx/downloads/frank-extension-firefox.zip"
          >Firefox temporary extension (ZIP)</a
        >
      </li>
      <li>
        <a href="https://signet.mx/downloads/frank-extension-safari.zip"
          >Safari conversion package (ZIP)</a
        >
      </li>
    </ul>
  </main>
</template>
