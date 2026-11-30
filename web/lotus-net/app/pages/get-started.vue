<script setup>
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const canTryPayment = computed(() => localReview.value && config.firstFundsPilot)
const route = useRoute()
const fundsHeading = ref(null)
useHead({ title: "Get started" });

async function focusFundsHeading() {
  await nextTick()
  const heading = fundsHeading.value
  if (route.hash === '#get-xpi' && heading && !heading.parentElement.contains(document.activeElement)) {
    heading.focus({ preventScroll: true })
  }
}

onNuxtReady(focusFundsHeading)
watch(() => route.hash, focusFundsHeading, { flush: 'post' })
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>Send and receive Lotus</h1>
    <p>When you pay a neighbor, what lands in their wallet? Follow a payment we recorded in Vase
      to see what arrived and what the sender paid.</p>
    <p v-if="canTryPayment || config.hostedReview"><NuxtLink class="button" to="#get-xpi">Get test XPI</NuxtLink></p>
    <p><NuxtLink :class="{ button: !canTryPayment && !config.hostedReview }" to="/learn/payment/">Follow a recorded Vase payment</NuxtLink></p>
    <template v-if="!config.hostedReview && !canTryPayment">
      <p>Sending and receiving in Vase Web is in private testing.</p>
      <p>Want to see the public test network for yourself? <NuxtLink to="/downloads/#linux-testnet">Run a testnet node on Linux</NuxtLink>.</p>
    </template>
    <PrivateTestnetLinks />
    <h2 id="try-with-someone">Talk it over with someone you know</h2>
    <p>Think of a payment you already make together. Say a neighbor fixes your bike.
      Would they take Lotus for the repair? Ask what they could spend it on next.</p>
    <p><NuxtLink to="/gameplan/">See how a local group could start</NuxtLink>.</p>
    <h2 id="get-xpi" ref="fundsHeading" tabindex="-1">How to get XPI</h2>
    <p v-if="canTryPayment">
      <template v-if="!config.hostedReview">Taking part in the private wallet test? </template>
      <NuxtLink to="/review/account/#distribution-heading">Request test XPI</NuxtLink>.
      Verify your email, then open Vase from your account, save its receiving address, and send the request. When the funds arrive, try paying a friend. Test XPI has no cash value.</p>
    <p v-else-if="config.hostedReview"><NuxtLink to="/citizens/#vase-address">Join Citizens to make a test payment request</NuxtLink>.
      Link your Vase receiving address and ask someone with test XPI to send you some. Test XPI has no cash value.</p>
    <p v-else>In private testing, someone with test XPI can send you some to try a payment. Test XPI has no cash value.
      We’re also testing a way to earn it for your Vase wallet by mining in a browser.
      A mining reward can show up in Vase before it’s ready to spend.</p>
    <p>Use test XPI for these payments. Any XPI you already hold on the original Lotus network stays on that network.</p>
    <h3>Receive a test payment</h3>
    <p>First, both people need a wallet that can send and receive on the same test network. XPI is the unit shown beside the amount.</p>
    <ol>
      <li>Open <strong>Receive</strong> in the test wallet. Check that the sender is using the same test network.</li>
      <li>Share the receiving address or its QR code. Your recovery code stays with you.</li>
      <li>Check your own wallet for the payment. Confirmation means it was included in a block.</li>
    </ol>
    <p v-if="localReview && config.reviewGcpWallet"><a :href="config.reviewGcpWallet">Open Vase Web on the GCP regtest preview</a></p>
    <p v-else-if="localReview && config.reviewWallet"><a :href="config.reviewWallet">Open Vase Web on private regtest</a></p>
    <p v-if="localReview && config.localMemberPilot">
      <NuxtLink to="/review/trade/">Try trading with a private group</NuxtLink>.
      Agree on what to trade, then try a direct payment with test XPI.
    </p>
    <p>Want to meet other people interested in Lotus? <NuxtLink to="/community/">Visit the Lotus community</NuxtLink>.</p>
    <h2 id="cash-out">Can I turn Lotus into cash?</h2>
    <p>Test XPI has no cash value. For the network Vase Web is testing, we
      haven’t verified a way to sell Lotus for cash. If you’re fixing a bike
      and need cash for parts, agree on a cash payment for the parts before you start.</p>
    <p><NuxtLink to="/updates/">Read Lotus Updates</NuxtLink> for testing news.</p>
    <h2>Send a test payment</h2>
    <p>
      In a wallet that supports sending on that test network, ask the other person for their receiving address. Scan or paste it into
      <strong>Send</strong>. Check the address, the amount they will receive and
      the network fee before you approve. Once the network confirms a payment,
      there’s no service desk that can reverse it.
    </p>
  </main>
</template>
