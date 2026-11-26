<script setup>
useHead({ title: "Home" });
</script>

<template>
  <main id="content" class="home">
    <section class="hero">
      <div class="hero-text">
        <h1>How much of a day’s pay can you count on <em>later?</em></h1>
        <p>
          Put an hour’s pay aside for groceries. Next month, the same amount
          may buy a different bag. Lotus is digital money, written as XPI.
          What you can buy with it can change, too.
        </p>
        <p>
          Then there’s the question of who gets to spend it. If a trading app
          holds your coins, the company has to approve a withdrawal. With
          Lotus, you can receive XPI in your own wallet and pay someone who
          accepts it. You decide when to send the payment.
        </p>
        <div class="actions">
          <NuxtLink class="button" to="/get-started/"
            >Receive your first Lotus payment</NuxtLink
          >
          <NuxtLink to="/wallets/">Find a wallet</NuxtLink>
        </div>
      </div>
      <figure class="print" aria-labelledby="receipt-title">
        <div class="receipt">
          <p class="receipt-title" id="receipt-title">Example payment</p>
          <span class="receipt-sub">Lotus · XPI</span>
          <dl>
            <div>
              <dt>Your friend receives</dt>
              <dd>12 XPI</dd>
            </div>
            <div>
              <dt>Network fee</dt>
              <dd>0.01 XPI</dd>
            </div>
            <div class="total">
              <dt>Total you spend</dt>
              <dd>12.01 XPI</dd>
            </div>
          </dl>
          <small
            >The fee here is an example. Check your wallet for the actual
            cost.</small
          >
        </div>
      </figure>
    </section>
    <section class="statement">
      <p>
        Bitcoin showed that two people could pay each other under rules they
        could both check. In my view, Bitcoin got stuck at the chasm between
        holding coins and using them in everyday life. I started Lotus to work
        on that gap. Why should paying a neighbor require both of us to open an
        account with the same company?
      </p>
      <p>
        <a href="https://shablag.substack.com/p/bitcoins-real-breakthrough-and-why"
          >Read Shammah Chancellor’s essay on Bitcoin</a
        >
      </p>
    </section>
    <section class="walk">
      <div>
        <h2>Say you owe a friend <em>12 Lotus.</em></h2>
        <p>
          A wallet is the app you use to receive Lotus and pay someone. Here’s
          what to check before you send a payment.
        </p>
        <span class="status">Available today</span>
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
      <h2>Where to start</h2>
      <div class="twocol">
        <div>
          <span class="status">Available today</span>
          <h3>Receive your first payment</h3>
          <p>
            You can receive Lotus from someone who already has it. Choose a
            wallet for the current Lotus network and follow its directions to
            receive your first payment.
          </p>
          <NuxtLink to="/get-started/">How to get XPI</NuxtLink>
        </div>
        <div>
          <span class="status">In development · Lotus V2</span>
          <h3>Vase, the simple Lotus wallet</h3>
          <p>
            Work on its V2 edition includes how you review a payment and recover
            your wallet. Its planned web home is wallet.lotus.net.
          </p>
          <NuxtLink to="/v2/"
            >Explore V2 smart contracts and parallel validation</NuxtLink
          >
        </div>
      </div>
      <div class="resources">
        <NuxtLink to="/learn/">Learn how Lotus works</NuxtLink
        ><NuxtLink to="/developers/">Build with Lotus</NuxtLink
        ><NuxtLink to="/downloads/">Find a release</NuxtLink>
      </div>
    </section>
  </main>
</template>
