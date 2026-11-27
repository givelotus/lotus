<script setup>
const practiceWallet = useRuntimeConfig().public.practiceWallet
const localReview = useLocalReview()
const config = useRuntimeConfig().public
useHead({ title: "Get started" });
</script>

<template>
  <main id="content" class="article">
    <h1>Try your first Lotus payment</h1>
    <p>Vase Web lets you practice paying someone. XPI is the unit you’ll see beside the amount.
      The practice balance is simulated.</p>
    <h2>Practice with Vase Web</h2>
    <p>The practice wallet starts with 25 simulated XPI and resets when you reload.</p>
    <p><a class="button" :href="practiceWallet">Open the Vase practice wallet</a></p>
    <ol>
      <li>Choose <strong>Send</strong>, then <strong>Use example payment</strong> to fill in a recipient and amount.</li>
      <li>Choose <strong>Review payment</strong>. Check what the recipient gets and the total that leaves your balance.</li>
      <li>Simulate the payment, then go back to your balance. To try receiving, choose <strong>Receive</strong> to see a practice address.</li>
    </ol>
    <p>To see how a payment gets confirmed on a network, <NuxtLink to="/learn/payment/">follow a recorded Vase payment</NuxtLink>.</p>
    <p v-if="localReview"><a :href="config.reviewWallet">Open Vase Web on the private test network</a></p>
    <p v-if="localReview"><NuxtLink to="/wallets/#vase-extension">Install the Vase extension and try a practice payment</NuxtLink>.</p>
    <h2 id="try-with-someone">Try it with someone you know</h2>
    <p>Send a friend this guide. Each of you can open Vase and try the example payment on your own
      practice balance. Take turns explaining what the other person would receive,
      how much would leave your wallet, and how you’d check it arrived.</p>
    <p>Then ask each other when you’d use it again. Would you use it to split a repair bill?
      What would the person getting paid need to be able to do with the money next?</p>
    <p><NuxtLink to="/learn/payment/">Follow a payment that reached a test network</NuxtLink>.</p>
    <h2 id="get-xpi">How to get XPI</h2>
    <p>If you already have a wallet for the live Lotus network, someone who holds XPI can pay you directly.</p>
    <ol>
      <li>
        Back up your wallet before receiving real funds. Open <strong>Receive</strong> and check that the sender is using the same network.
        In the private preview, ask for test funds only.
      </li>
      <li>
        Share the receiving address or its QR code with someone who already has
        XPI. For example, ask a friend to send a small amount first. Your
        recovery words stay with you.
      </li>
      <li>
        Check your own wallet for the payment. A pending payment has been seen
        by the network. A confirmation means it has been included in a block.
      </li>
    </ol>
    <p>
      Looking to buy? We haven’t verified a service where you can buy XPI and
      withdraw it to your own Lotus wallet.
    </p>
    <h2>Make a payment</h2>
    <p>
      Ask the other person for a Lotus receiving address. Scan or paste it into
      <strong>Send</strong>. Check the address, the amount they will receive and
      the network fee before you approve. Once the network confirms a payment,
      there’s no service desk that can reverse it.
    </p>
  </main>
</template>
