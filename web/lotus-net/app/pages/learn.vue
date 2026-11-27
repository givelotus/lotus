<script setup>
useHead({ title: "Learn" });
</script>

<template>
  <main id="content" class="article">
    <h1>What happens when you pay?</h1>
    <h2>From an exchange balance to a wallet</h2>
    <p>
      When an exchange holds coins for you, it controls withdrawals. In a
      wallet where you keep your own keys, you approve payments yourself. Keep
      the wallet’s backup private and make it before you receive money.
      XPI is the currency of the Lotus network. To try Lotus today, you can
      ask someone who already has XPI to send a small amount to your Lotus
      receiving address.
    </p>
    <h2>Your wallet holds a key</h2>
    <p>
      Imagine paying a neighbor for a used bicycle. They show you their
      receiving address, often as a square code you can scan. Your wallet
      prepares the payment and uses your private key to sign it. That signature
      tells the network you approved the payment.
    </p>
    <h2>What others can see</h2>
    <p>
      Lotus keeps a public record of transactions. Someone who knows your
      address can look up payments involving that address. Share a receiving
      address when someone needs to pay you. Keep the backup and any recovery
      password private.
    </p>
    <h2>Read the whole amount</h2>
    <p>
      If the bike costs 10 XPI and your wallet shows a fee of 0.01 XPI, your
      neighbor gets 10 and you spend 10.01. These are example amounts. Use the
      fee for your own payment when you decide whether to send it.
    </p>
    <h2>How a shop checks a payment</h2>
    <p>
      Agree on a price in XPI and ask the customer to pay the shop’s receiving
      address. Check the amount in the shop’s own wallet. A pending payment
      gets its first confirmation when the network includes it in a block.
      Wait for the number of confirmations your shop requires before marking
      the bill paid.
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
      development. Its wallet work includes showing the cost and status of a
      payment. V2 development balances are for testing.
      <NuxtLink to="/v2/"
        >See how V2 would handle a conditional payment</NuxtLink
      >.
    </p>
    <p>
      <NuxtLink to="/get-started/">Walk through your first payment</NuxtLink> or
      <NuxtLink to="/developers/">read the protocol specifications</NuxtLink>.
    </p>
    <p><a href="https://shablag.substack.com/p/bitcoins-real-breakthrough-and-why">Read Shammah Chancellor’s essay on Bitcoin and everyday payments</a>.</p>
    <p><NuxtLink to="/v2/#research">Read the research on mining, monetary policy and CashWeb</NuxtLink>.</p>
  </main>
</template>
