<script setup>
const localReview = useLocalReview()
const config = useRuntimeConfig().public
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
  <main id="content" class="article">
    <h1>Send and receive Lotus</h1>
    <p>When you pay a neighbor, what actually lands in their wallet? Follow a payment from a Lotus test network
      to see what arrived, what it cost to send, and how both people could check it.</p>
    <p><NuxtLink class="button" to="/learn/payment/">Follow a recorded Vase payment</NuxtLink></p>
    <p v-if="config.hostedReview && config.firstFundsPilot">Want to try a payment with a friend? Check whether test XPI is available in your Lotus account. You’ll need a Vase wallet and a verified email.</p>
    <p v-else-if="config.hostedReview">The Vase preview shows the testnet status and opens blocks in the explorer. It’s read-only.</p>
    <p v-else>Network-connected Vase Web is in private testing.</p>
    <PrivateTestnetLinks />
    <h2 id="try-with-someone">Talk it over with someone you know</h2>
    <p>Think of a payment you already make together. Say a neighbor fixes your bike.
      Would they take Lotus for the repair? Ask what they could spend it on next.</p>
    <p><NuxtLink to="/gameplan/">See how a local group could start</NuxtLink>.</p>
    <h2 id="get-xpi" ref="fundsHeading" tabindex="-1">How to get XPI</h2>
    <p v-if="localReview && config.firstFundsPilot">
      <template v-if="!config.hostedReview">Taking part in the private wallet test? </template>
      <NuxtLink to="/review/account/#distribution-heading">Request test XPI</NuxtLink>.
      Open Vase from your account, save its receiving address, and send the request. Test XPI has no cash value.</p>
    <p v-else>Vase Web uses test XPI in the private preview. If you’re taking part in
      a test, ask the group running it for test funds.</p>
    <p>We haven’t verified a way to buy XPI for the network Vase Web is testing
      and withdraw it to your wallet. Existing balances from the original
      Lotus network can’t be sent to this preview, even though both use the name XPI.</p>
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
    <p>Have someone you’d like to try this with? <NuxtLink to="/community/#plan-meetup">Plan a Lotus meetup</NuxtLink>
      in your browser to walk through a recorded payment together.</p>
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
