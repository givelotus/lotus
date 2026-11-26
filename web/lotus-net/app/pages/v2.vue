<script setup>
useHead({
  title: "Lotus V2",
  meta: [
    {
      name: "description",
      content:
        "Follow development of the Lotus wallet, read the V2 specifications, and find versioned development files.",
    },
  ],
});
const specs =
  "https://github.com/givelotus/lotus/blob/00505898840826b09be2ecbb4c176f37b4e040c9/docs/lotus-v2";
</script>

<template>
  <main id="content" class="article">
    <h1>Lotus V2</h1>
    <p class="status">In development</p>
    <p>
      Imagine scanning a bill on your phone. Before you pay, you should be able
      to tell who gets the money, how much they get and what leaves your wallet.
      That’s the first job for the Lotus V2 wallet.
    </p>
    <h2>A wallet you can take with you</h2>
    <p>
      We’re planning a web wallet based on Vase. Start with a backup, show an
      address to receive money, scan a payment request, then review and send. If
      you replace your phone, the backup should let you recover access on
      another device.
    </p>
    <p>
      The web wallet is planned for wallet.lotus.net. To receive Lotus today,
      <NuxtLink to="/wallets/">find an available wallet</NuxtLink>.
    </p>
    <h2>Let a website ask you to pay</h2>
    <p>
      A shop should be able to ask for a payment without seeing your whole
      balance. The proposed browser extension would show which site made the
      request and ask you to approve it in your wallet. Developers can read how
      this works in the
      <a :href="specs + '/browser-connect.md'"
        >Lotus browser connection specification</a
      >.
    </p>
    <h2>Read the rules or try an example</h2>
    <ul>
      <li>
        <a :href="specs + '/addresses.md'">Address formats</a> describe how
        wallets identify a payment destination.
      </li>
      <li>
        <a :href="specs + '/psbt.md'">Transaction signing format</a> describes
        what a wallet receives when a payment is ready for review.
      </li>
      <li>
        <a :href="specs + '/consensus.md'">Consensus specification</a> sets out
        how a node checks the chain.
      </li>
      <li>
        <NuxtLink to="/downloads/"
          >Development files and release availability</NuxtLink
        >
        lists the files you can get today.
      </li>
    </ul>
    <p>
      These links identify the public development snapshot at revision
      <code>00505898</code>.
    </p>
    <h2>What did you come here to do?</h2>
    <p>
      If a file is missing or a step left you stuck, tell us what you tried and
      what you expected to happen.
      <a href="https://github.com/givelotus/lotus/issues/new"
        >Share feedback on GitHub</a
      >. Reports are public. Keep recovery words and payment details to
      yourself.
    </p>
  </main>
</template>
