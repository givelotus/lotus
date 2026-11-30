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
    <p>Rapture brings encrypted conversations and a wallet together. It gives Lotus a first job
      online: digital postage you can spend again. A sender can attach a little value to a message,
      and the person who receives it can pass it on. When recipients require postage, sending the same
      unwanted pitch to ten thousand people means paying ten thousand times.</p>
    <p><a class="button" href="https://signet.mx/">Open the app at Signet</a></p>
    <p>Rapture’s Lotus payment path is in private testing.</p>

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

    <h2>Digital postage you can use again</h2>
    <p>In 2004, Hal Finney built a prototype for reusable, work-backed tokens. He imagined people
      passing them back and forth as digital postage. Bitcoin made work-backed value reusable
      without relying on Finney’s server. In 2020, Stamp tried using Bitcoin Cash as postage for
      encrypted messages. Rapture carries that idea forward.</p>
    <p>The proof of work happens when miners produce blocks. The value can then change hands again
      and again. That’s what reusable proof of work, or RPoW, means here. The same Lotus someone
      receives with a message could later pay for work or something they need in person.</p>
    <p>CashWeb’s design lets a receiver check that a payment belongs to a specific message. The
      proof can refer to the message without putting the text on the public ledger.</p>
    <p>For postage to work in a busy inbox, the wallet has to handle a tiny payment as easily as
      a larger one. Fees have to stay small enough for the stamp to make sense, and the network has
      to handle many payments at once. That is the job Lotus is designed to do.</p>
    <ul>
      <li><NuxtLink to="/history/#stamp">See where Stamp fits in Bitcoin’s history</NuxtLink></li>
      <li><NuxtLink to="/writing/taking-back-our-identities/">Read Taking Back Our Identities</NuxtLink></li>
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
