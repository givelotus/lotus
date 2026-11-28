<script setup>
const localReview = useLocalReview()
const config = useRuntimeConfig().public
useHead({ title: "Get started" });
</script>

<template>
  <main id="content" class="article">
    <h1>Send and receive Lotus</h1>
    <p>Lotus payments go from one wallet to another. XPI is the unit shown beside the amount.
      See what Vase sent, the fee it paid, and how the recipient could check it.</p>
    <p><NuxtLink class="button" to="/learn/payment/">Follow a recorded Vase payment</NuxtLink></p>
    <p>Network-connected Vase Web is in private testing.</p>
    <p v-if="localReview && config.reviewGcpWallet"><a :href="config.reviewGcpWallet">Open Vase Web on the GCP regtest preview</a></p>
    <p v-else-if="localReview"><a :href="config.reviewWallet">Open Vase Web on private regtest</a></p>
    <PrivateTestnetLinks />
    <h2 id="try-with-someone">Talk it over with someone you know</h2>
    <p>Think of a payment you already make together. Say a neighbor fixes your bike.
      Would they take Lotus for the repair? Ask what they could spend it on next.</p>
    <p><NuxtLink to="/gameplan/">See how a local group could start</NuxtLink>.</p>
    <h2 id="get-xpi">How to get XPI</h2>
    <p>If you already use the original Lotus network, someone on that same network can pay you directly.
      The recorded Vase payment above uses test XPI on a separate network.</p>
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
      withdraw it to your own Lotus wallet for the network Vase Web is testing.
    </p>
    <p v-if="localReview && config.memberPilot">
      <NuxtLink to="/review/trade/">Try trading with a private group</NuxtLink>.
      Agree on what to trade, then try a direct payment with test XPI.
    </p>
    <h2 id="cash-out">Can I turn Lotus into cash?</h2>
    <p>For the new Lotus network, we haven’t verified a way to sell Lotus for cash.
      If you need cash for a bill, agree to be paid in money you can use for it.</p>
    <h2>Make a payment</h2>
    <p>
      Ask the other person for a Lotus receiving address. Scan or paste it into
      <strong>Send</strong>. Check the address, the amount they will receive and
      the network fee before you approve. Once the network confirms a payment,
      there’s no service desk that can reverse it.
    </p>
  </main>
</template>
