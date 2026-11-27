<script setup>
useHead({ title: "Home" });
</script>

<template>
  <main id="content" class="home">
    <section class="hero">
      <div class="hero-text">
        <h1>How much of a day’s pay can you count on <em>later?</em></h1>
        <p>
          Set aside an hour’s pay for groceries. Next month it may buy a different
          bag. The price of Lotus changes too. With Lotus, you can keep your
          money in your own wallet and pay someone directly.
        </p>
        <figure class="founder">
          <span class="founder-photo"><img src="/assets/shammah-chancellor.jpg" alt="" width="80" height="80" /></span>
          <div>
            <blockquote>“Why should paying a neighbor require both of us to open an account with the same company?”</blockquote>
            <figcaption>Shammah Chancellor <span>Founder of Lotus</span></figcaption>
          </div>
        </figure>
        <p>Vase Web is in private testing. You can practice with test funds.</p>
        <div class="actions">
          <NuxtLink class="button" to="/get-started/"
            >How to try Vase Web</NuxtLink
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
        </div>
      </figure>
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
      <h2>Where to start</h2>
      <div class="twocol">
        <div>
          <h3>Receive your first payment</h3>
          <p>Open Receive in your wallet and share the address with the person paying you.
            In the private preview, use test funds and a sender on the same test network.</p>
          <NuxtLink to="/get-started/#get-xpi">How to get XPI</NuxtLink>
        </div>
        <div>
          <span class="status">In development</span>
          <h3>Vase Web, the Lotus browser wallet</h3>
          <p>
            The wallet preview uses test funds on a separate network. They have no
            cash value. Its planned web home is wallet.lotus.net.
          </p>
          <NuxtLink to="/wallets/#vase">See Vase Web availability</NuxtLink>
        </div>
      </div>
      <div class="resources">
        <NuxtLink to="/why-lotus/">Explore smart contracts and parallel validation</NuxtLink
        ><NuxtLink to="/learn/">Learn how Lotus works</NuxtLink
        ><NuxtLink to="/developers/">Build with Lotus</NuxtLink
        ><NuxtLink to="/downloads/">Find a release</NuxtLink>
      </div>
    </section>
  </main>
</template>
