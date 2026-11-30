<script setup>
import receipt from '../../public/receipts/vase-206.json'
const localReview = useLocalReview()
const config = useRuntimeConfig().public
const canTryPayment = computed(() => localReview.value && config.firstFundsPilot)
const { amountAtoms, feeAtoms, blockHeight, txid } = receipt.wallet
const amount = atoms => (atoms / receipt.atomsPerXpi).toFixed(6)
const homepage = 'https://lotus.net/'
const title = 'Lotus · Money is what we make it.'
const description = 'Lotus is a digital currency you can keep in your own wallet and use to pay someone directly.'
const shareImage = homepage + 'assets/lotus-share-card.png'
const shareImageAlt = 'Lotus flower mark beside the words “Money is what we make it.”'

useHead({
  title: 'Home',
  link: [{ rel: 'canonical', href: homepage }],
})
useSeoMeta({
  description,
  ogTitle: title,
  ogDescription: description,
  ogSiteName: 'Lotus',
  ogType: 'website',
  ogUrl: homepage,
  ogImage: shareImage,
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageType: 'image/png',
  ogImageAlt: shareImageAlt,
  twitterCard: 'summary_large_image',
  twitterTitle: title,
  twitterDescription: description,
  twitterImage: shareImage,
  twitterImageAlt: shareImageAlt,
})
</script>

<template>
  <main id="content" class="home">
    <section class="hero">
      <div class="hero-text">
        <h1>What if we chose what counts as <em>money?</em></h1>
        <p>You and a neighbor can choose what to take in payment. Lotus is a digital currency you can keep in your own wallet and use to pay someone directly, if they agree to take it.</p>
        <div class="actions">
          <NuxtLink v-if="canTryPayment" class="button" to="/get-started/#get-xpi">Try a test payment</NuxtLink>
          <NuxtLink :class="{ button: !canTryPayment }" to="/learn/payment/">See a recorded Lotus payment</NuxtLink>
          <NuxtLink to="/gameplan/">Read the Gameplan</NuxtLink>
        </div>
        <div class="founder">
          <span class="founder-photo"><img src="/assets/shammah-chancellor.jpg" alt="" width="80" height="80" /></span>
          <div>
            <blockquote>“Why should paying a neighbor require both of us to open an account with the same company?”</blockquote>
            <p class="founder-credit">Shammah Chancellor <span>Founder of Lotus</span></p>
          </div>
        </div>
      </div>
      <figure class="print" aria-labelledby="receipt-title">
        <div class="receipt">
          <p class="receipt-title" id="receipt-title">Recorded Vase payment</p>
          <span class="receipt-sub">Private test network · Block {{ blockHeight }}</span>
          <dl>
            <div>
              <dt>Recipient received</dt>
              <dd>{{ amount(amountAtoms) }} test XPI</dd>
            </div>
            <div>
              <dt>Network fee</dt>
              <dd>{{ amount(feeAtoms) }} test XPI</dd>
            </div>
            <div class="total">
              <dt>Total spent</dt>
              <dd>{{ amount(amountAtoms + feeAtoms) }} test XPI</dd>
            </div>
          </dl>
          <NuxtLink to="/learn/payment/">Follow this payment</NuxtLink>
          <p v-if="localReview && config.reviewRecordedExplorer"><a :href="config.reviewRecordedExplorer + '#/transactions/by-id/' + txid">Open this transaction in the private explorer</a></p>
        </div>
      </figure>
    </section>
    <section class="next invitation" aria-labelledby="invitation-title">
      <h2 id="invitation-title">Money is what we make it.</h2>
      <div>
        <p>Start with someone you already pay. A friend who fixes your bike. A cousin who works
          in another city. A neighbor who helps you move. Ask them what would make a different
          way to pay worth trying together. What would they do with the money next?</p>
        <p><NuxtLink to="/why-lotus/#how-lotus-grows">See how Lotus could catch on</NuxtLink></p>
        <NuxtLink to="/get-started/#try-with-someone">Talk it over with someone you know</NuxtLink>
        <p><NuxtLink to="/community/">Meet the Lotus community</NuxtLink></p>
      </div>
    </section>
    <section class="next product-paths" aria-labelledby="wallet-paths">
      <h2 id="wallet-paths">A wallet to pay. A place to talk.</h2>
      <div class="twocol">
        <div>
          <h3>Vase · Pay and get paid</h3>
          <p>Vase is the Lotus wallet. It shows what the other person gets and what leaves your wallet.
            {{ canTryPayment ? 'Use test XPI to try it with a friend.' : 'The network-connected browser version is in private testing.' }}</p>
          <NuxtLink to="/get-started/">See how Vase works</NuxtLink>
        </div>
        <div>
          <h3>Rapture · Talk where you pay</h3>
          <p>A wallet with messaging gives you somewhere to agree on what you’re paying for and keep talking
            afterward. You can open it at Signet.</p>
          <NuxtLink to="/rapture/">Explore Rapture</NuxtLink>
        </div>
      </div>
    </section>
    <section class="walk">
      <div>
        <h2>Say you owe a friend <em>12 Lotus.</em></h2>
        <p>
          Wallets show Lotus amounts in XPI. A wallet is the app you use to receive it and pay someone. Here’s
          what to check before you send a payment.
        </p>
      </div>
      <ol>
        <li>
          <h3>Keep the keys</h3>
          <p>
            Choose a wallet that lets you keep your own keys. A key is a secret
            your wallet uses to approve a payment. Follow the wallet’s backup
            instructions before you receive money.
          </p>
        </li>
        <li>
          <h3>Check what leaves your wallet</h3>
          <p>
            Your friend should get the 12 you agreed on. The network charges a
            fee as well. Look for both amounts before you approve.
          </p>
        </li>
        <li>
          <h3>Pay your friend directly</h3>
          <p>
            Ask your friend for their Lotus receiving address. Check that the
            address you entered matches theirs, then approve the payment. Your
            friend can check their own wallet for it. The addresses and amounts
            are public. Share your receiving address when you need to, and keep
            your backup to yourself.
          </p>
        </li>
        <li>
          <h3>If you replace your phone</h3>
          <p>
            Use your wallet’s restore option on a compatible device. You’ll need
            the backup you made while you still had access. Anyone who gets that
            backup and any password it needs can spend the money.
          </p>
        </li>
      </ol>
    </section>
    <section class="next">
      <h2>Take the next step</h2>
      <div class="twocol">
        <div>
          <h3>How a Lotus payment works</h3>
          <p>When someone offers to pay you, check which network their wallet uses before you share an address.</p>
          <NuxtLink to="/get-started/">See how to send and receive</NuxtLink>
        </div>
        <div>
          <h3>Build a payment app</h3>
          <p>Start with the same libraries and indexer that Vase uses. Run an encoding test
            on your computer, then use the protocol reference to check what your app sends.</p>
          <NuxtLink to="/developers/#quickstart">Run the developer quickstart</NuxtLink>
        </div>
      </div>
      <div class="resources">
        <NuxtLink to="/why-lotus/">Explore smart contracts and parallel validation</NuxtLink
        ><NuxtLink to="/learn/">Learn how Lotus works</NuxtLink
        ><NuxtLink to="/get-started/#get-xpi">How to get XPI</NuxtLink
        ><NuxtLink to="/downloads/">Find a release</NuxtLink>
      </div>
    </section>
  </main>
</template>
