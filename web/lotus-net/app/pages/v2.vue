<script setup>
useHead({
  title: "Lotus V2",
  meta: [
    {
      name: "description",
      content:
        "Follow the Lotus V2 wallet in development, see a conditional payment example, and read the validation design.",
    },
  ],
});
const specs = "/developers/specs/00505898";
const snapshot = "https://github.com/givelotus/lotus/blob/00505898840826b09be2ecbb4c176f37b4e040c9/";
const escrow = snapshot + "docs/lotus-v2/examples/evm-porting/";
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
    <p>The V2 preview runs on a separate test network. Its balances are for
      practice. You can’t move live XPI into the preview or spend its test funds
      on the live network.</p>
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
      A shop could send the wallet the amount and the receiving address without
      needing to see your balance. The proposed browser extension would show
      the site that sent the request. Your wallet would show the fee and total
      for your approval. Developers can read how this would work in the
      <a :href="specs + '/browser-connect/'"
        >Lotus browser connection specification</a
      >.
    </p>
    <h2>Smart contracts for conditional payments</h2>
    <p>
      Say you buy access to a download. In the V2 example, you put test funds in escrow under two
      spending rules. The seller can claim it by signing and revealing the
      secret you agreed to accept. If the money is still there when the chain
      reaches a block height you agreed on, you can sign a refund. From then
      on, either spend can go through. Whichever is confirmed first spends
      the money. The rules check the secret and signatures. You still need a
      way to verify that the secret gives you the download you agreed to buy.
    </p>
    <p>
      This smart contract is a development example. The reference tests
      accepted the valid claim and the refund at its required transaction
      lock and rejected a wrong secret and a refund lock set too early. The
      tests supplied the input coin and left block eligibility untested.
      <a :href="escrow + 'markets.md#hash-escrow-and-refunds'"
        >Read the escrow example and its test limits</a
      > or <a :href="specs + '/script-abi/#test-vectors'">get the test vectors</a>.
    </p>
    <h2>How parallel validation makes room for more payments</h2>
    <p>
      Two payments that spend different coins can have their spending rules
      checked at the same time. That lets a node use more than one processor
      core when it has independent work. Two people trying to spend the same
      coin still compete. A busy contract that keeps updating the same coin
      can hit that limit even while unrelated payments are checked in parallel.
    </p>
    <p>
      The draft describes which checks can run together and which checks still
      have to pass for the whole transaction. The project has published
      <a :href="specs + '/consensus/#test-vectors'">validation test cases</a>
      and recorded earlier tests with three nodes on one machine.
      Capacity across a public network also depends on how quickly peers
      can share and verify blocks under sustained load. That remains to be
      measured.
      <a :href="specs + '/deferred-checks/'">Read the parallel validation rules</a>.
    </p>
    <h2>Read the rules or try an example</h2>
    <ul>
      <li>
        <a :href="specs + '/addresses/'">Address formats</a> describe how
        wallets identify a payment destination.
      </li>
      <li>
        <a :href="specs + '/psbt/'">Transaction signing format</a> describes
        what a wallet receives when a payment is ready for review.
      </li>
      <li>
        <a :href="specs + '/consensus/'">Consensus specification</a> sets out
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
