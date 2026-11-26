<script setup>
useHead({ title: "Learn" });
</script>

<template>
  <main id="content" class="article">
    <h1>What happens when you pay?</h1>
    <h2>Your wallet holds a key</h2>
    <p>
      Imagine paying a neighbor for a used bicycle. They show you an address,
      usually as a square code you can scan. Your wallet prepares a payment and
      uses your private key to sign it. That signature tells the network you
      approved the payment. Your neighbor only needs to show you where to send
      it.
    </p>
    <h2>What others can see</h2>
    <p>
      Lotus keeps a public record of transactions. Someone who knows your
      address can look up payments involving that address. Think about who you
      share it with.
    </p>
    <h2>Read the whole amount</h2>
    <p>
      If the bike costs 10 XPI and your wallet shows a fee of 0.01 XPI, your
      neighbor gets 10 and you spend 10.01. These are example amounts. Use the
      fee for your own payment when you decide whether to send it.
    </p>
    <h2>What if you lose your phone?</h2>
    <p>
      Get a compatible wallet on the replacement device, choose its restore
      option and follow the instructions for your backup. Check that the
      receiving address and history match. If you lose both the keys and the
      backup, nobody can reset the wallet for you.
    </p>
    <h2>Today and in development</h2>
    <p>
      You can send and receive XPI on Lotus today. Lotus V2 is under
      development. Its wallet work includes showing the cost of a payment and
      how far it has progressed toward settlement. V2 development balances are
      for testing.
    </p>
    <p>
      <NuxtLink to="/get-started/">Walk through your first payment</NuxtLink> or
      <NuxtLink to="/developers/">read the protocol specifications</NuxtLink>.
    </p>
  </main>
</template>
