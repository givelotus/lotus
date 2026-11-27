<script setup>
useHead({ title: "Get started" });
</script>

<template>
  <main id="content" class="article">
    <h1>Receive your first Lotus payment.</h1>
    <p>
      A wallet gives you an address where someone can pay you. XPI is the name
      you’ll see beside the amount on the live Lotus network. The V2 wallet preview
      uses separate test funds.
    </p>
    <h2>Set up an empty wallet</h2>
    <p>
      Open the
      <a href="https://lotusia.network/wallet/">Lotusia Web Wallet</a> on a
      device you control and create a new wallet. You can also
      <NuxtLink to="/wallets/">compare wallet options</NuxtLink>. Follow its
      backup instructions while it is still empty. Anyone who has your recovery
      words can spend your money. Keep them somewhere private, away from the
      device.
    </p>
    <h2 id="get-xpi">How to get XPI</h2>
    <ol>
      <li>
        Open <strong>Receive</strong> in your wallet and select Lotus mainnet if
        it offers a choice. Mainnet is where real payments happen.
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
