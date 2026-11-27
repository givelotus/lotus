<script setup>
useHead({
  title: "Rapture",
  meta: [{ name: "description", content: "Rapture brings encrypted messages and a wallet together. See how a message can carry a payment, and try the app at Signet." }],
})
</script>

<template>
  <main id="content" class="article rapture">
    <h1>Rapture</h1>
    <p class="rapture-lead">Send a message. Send something with it.</p>
    <p>Rapture brings encrypted conversations and a wallet together. If you’re paying someone for
      work, you can ask a question, agree on the job, and have a place to talk again after you pay.</p>
    <p><a class="button" href="https://signet.mx/">Open the app at Signet</a></p>
    <p>The app currently appears as <strong>Frank</strong>. Its Lotus payment path is in private testing.</p>

    <h2 id="message-stamps">Let a stranger reach you</h2>
    <p>You want to hear from a new customer. You also want a way to make sending ten thousand
      unwanted messages cost something. CashWeb explores letting a sender attach a small payment,
      called a stamp, when they reach out. A direct-message stamp goes to the person receiving
      the message.</p>
    <p>A price that discourages spam can also keep out someone with a good reason to write.
      That’s the tradeoff the design has to get right.</p>

    <h2>Who can see what?</h2>
    <p>Rapture encrypts the text of direct messages. When a payment settles on a public network,
      that network has its own transaction record. A message reaching your inbox and its payment
      being confirmed are separate events.</p>

    <h2>From Stamp to Rapture</h2>
    <p>The project started with Stamp, a wallet described in Shammah Chancellor’s 2020 essay
      about who controls online identities. Frank carried that idea into a working app on Monad.
      The Lotus work asks what a payment network should do when checking small payments is part of
      delivering messages at scale.</p>
    <ul>
      <li><a href="https://schancel.github.io/2020-02-09-taking-back-our-identities.html">Read Taking Back Our Identities</a></li>
      <li><NuxtLink to="/research/#applications">Read the CashWeb research</NuxtLink></li>
      <li><NuxtLink to="/developers/">Browse the Lotus specifications and developer tools</NuxtLink></li>
    </ul>
    <p>For a simple Lotus payment, <NuxtLink to="/get-started/">try sending and receiving in Vase</NuxtLink>.</p>
  </main>
</template>

<style scoped>
.rapture-lead {
  font-weight: 750;
  font-size: clamp(1.55rem, 4vw, 2.3rem);
  line-height: 1.2;
  color: var(--purple);
}
.rapture .button { display: inline-block; }
</style>
