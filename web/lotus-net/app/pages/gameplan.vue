<script setup>
const config = useRuntimeConfig().public
const localReview = useLocalReview()
const canJoin = computed(() => config.publicCitizens || (localReview.value && config.memberPilot))

useHead({
  title: 'The Lotus Gameplan',
  meta: [{
    name: 'description',
    content: 'The public roadmap and manifesto for making Lotus everyday digital cash—from messaging and local classifieds to global circles of trade.',
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article gameplan">
    <p class="eyebrow">Public roadmap &amp; manifesto</p>
    <h1>The Lotus Gameplan</h1>
    <p class="opening">Give people a reason to show up, then give them something worth paying for.</p>
    <p class="lead">
      Money doesn’t become real because someone launches a token. It becomes real when neighbors,
      creators, and local shops have a reason to accept it—and somewhere meaningful to spend what
      they earn next. Here is how Lotus grows from a first gift into a self-sustaining economy.
    </p>
    <div class="hero-actions">
      <NuxtLink class="btn-primary" :to="canJoin ? '/citizens/' : '/community/'">
        {{ canJoin ? 'Join Lotusia' : 'Meet the Lotus community' }}
      </NuxtLink>
      <NuxtLink class="btn-secondary" to="/why-lotus/">Why Lotus?</NuxtLink>
    </div>

    <section aria-labelledby="lotusia" class="lotusia-card">
      <p class="eyebrow">The community behind the currency</p>
      <h2 id="lotusia">What is Lotusia?</h2>
      <p>
        Lotusia is the open community building and living out the vision behind Lotus. It draws on
        the Bible’s idea of the Kingdom of Heaven as something we can begin to practice here and now:
        paying attention to how our choices affect our neighbors, and asking what we can build for them
        with what we already have.
      </p>
      <p>
        In practice, that means giving freely to someone who needs a start, paying people fairly for
        their work, and giving communities a real voice in the tools they rely on. Lotus is our shared
        instrument for giving, trading, and deciding together—and anyone is welcome to take part.
      </p>
      <figure class="spotlight-quote">
        <blockquote>“Better rules serve community; they don’t create faithful hearts.”</blockquote>
        <figcaption>
          Shammah Chancellor ·
          <NuxtLink to="/writing/money-allegiance-and-the-kingdom/">Read Money, Allegiance, and the Kingdom of Heaven</NuxtLink>
        </figcaption>
      </figure>
    </section>

    <section aria-labelledby="try-today">
      <h2 id="try-today">Where you can take part today</h2>
      <ul class="join-paths">
        <li>
          <h3>Follow the build &amp; join the chat</h3>
          <p>Read what just shipped on the public testnet, or jump into Rapture to meet people building on Lotus.</p>
          <NuxtLink to="/updates/">Read Lotus Updates</NuxtLink> · <NuxtLink to="/rapture/">Explore Rapture</NuxtLink>
        </li>
        <li>
          <h3>Inspect a real payment</h3>
          <p>Walk through a confirmed Vase payment from amount sent and tiny fee to on-chain confirmation—no wallet required.</p>
          <NuxtLink to="/learn/payment/">See what a payment looks like</NuxtLink>
        </li>
        <li v-if="config.publicWallet">
          <h3>Send test XPI with a friend</h3>
          <p>
            Open Vase Web, claim free test XPI<template v-if="config.publicMining"> or mine it in your browser</template>,
            and feel how fast a payment settles. Test XPI has no cash value.
          </p>
          <NuxtLink to="/get-started/#get-xpi">Get test XPI</NuxtLink>
        </li>
        <li>
          <h3>Bring Lotus to your neighborhood</h3>
          <p>Have a local group, craft, or market in mind? Share what you’d love to buy, sell, or trade in XPI.</p>
          <NuxtLink to="/community/">Connect with the Lotus community</NuxtLink>
        </li>
      </ul>
    </section>

    <section aria-labelledby="help-more-people-join">
      <h2 id="help-more-people-join">The six stages of the Gameplan</h2>
      <ol class="stages">
        <li>
          <h3 id="email-and-messaging">Start with conversations people actually want</h3>
          <p>
            Every strong network begins with attention people give freely. Lotus Updates shares clear
            progress worth reading, and Rapture gives communities a private place to talk and organize.
            With optional XPI postage stamps, reaching someone new carries a tiny, verifiable payment
            that goes straight to the recipient—eliminating spam while putting a first balance into
            everyday hands.
          </p>
        </li>
        <li>
          <h3 id="ads">Spam-free local ads that reward subscribers</h3>
          <p>
            When local readers already gather around a newsletter or forum, a neighborhood bike shop
            has a real reason to place an ad. A small, transparent XPI posting fee keeps spam out while
            keeping prices honest. On Lotus.net-run platforms, posting fees are pooled and shared back
            with paying subscribers—aligning readers, local businesses, and the platform instead of
            selling attention to ad trackers.
          </p>
        </li>
        <li>
          <h3 id="sheaslist">Local buying and selling with FairClassifieds</h3>
          <p>
            FairClassifieds brings buyers and sellers together one neighborhood and one category at a
            time—starting with everyday goods like used bikes. Browsing is always free; sellers publish
            with photos, contact details, and a small XPI listing fee, then arrange the handoff directly
            with no middleman taking a cut of the sale.
          </p>
        </li>
        <li>
          <h3 id="xpi-auctions">Expand from local pickup to shipped goods &amp; auctions</h3>
          <p>
            Once local trade has momentum, the marketplace expands to shipped goods, fixed-price items,
            and XPI auctions with clear shipping and return terms up front. Sellers can set a reserve
            floor in the local currency they use for bills while buyers bid in XPI, with ordinary card
            checkout available alongside XPI so nobody is locked out while they make the switch.
          </p>
        </li>
        <li>
          <h3>Close the loop: earn XPI, spend XPI</h3>
          <p>
            Digital cash comes alive on the second transaction. A neighbor sells a bike for XPI, uses
            part of it for a tune-up, and the mechanic spends that XPI to promote their next weekend
            clinic or buy parts from another local seller. Every new place to spend XPI makes it easier
            for the next person to accept it with confidence.
          </p>
        </li>
        <li>
          <h3>Replicate across towns, then connect them</h3>
          <p>
            What works in one town becomes an open playbook for the next. Any community can adopt the
            same listing tools, transparent fees, and wallet support for the goods they already trade—then
            connect across regions as local circles overlap. That is how honest money grows from a single
            neighborhood into a currency people use around the world.
          </p>
        </li>
      </ol>
    </section>

    <section aria-labelledby="other-uses">
      <h2 id="other-uses">Beyond goods: creators &amp; community bounties</h2>
      <p>
        The same payment rails let independent creators sell repair guides, patterns, or digital tools
        directly—and let communities fund translations, documentation, or local work through open
        bounties without losing a chunk of every payment to platform fees.
      </p>
    </section>

    <section aria-labelledby="browser-connect-checkout">
      <h2 id="browser-connect-checkout">One-tap checkout with Browser Connect</h2>
      <p>
        Paying online in XPI should feel as smooth as tapping a card—without handing your private keys
        to a storefront. With Browser Connect, you can store your name and shipping address in Vase or
        Rapture, review the exact order total and requested fields in one prompt, and approve both the
        payment and delivery details in a single confirmation. Your shipping information travels
        directly to the merchant and never touches the public ledger.
      </p>
      <p><NuxtLink to="/developers/#wallet-connection">Read about Browser Connect</NuxtLink></p>
    </section>

    <hr class="section-divider" />

    <section aria-labelledby="membership" class="sustainability">
      <p class="eyebrow">Open &amp; self-sustaining</p>
      <h2 id="membership">How Lotus services sustain themselves</h2>
      <p>
        Citizens membership is always free. To keep hosting, tools, and ongoing development independent,
        we plan to offer optional monthly supporter tiers in USD alongside open sponsorship—giving
        individuals and businesses useful tools while funding the shared ecosystem:
      </p>
      <ul class="supporter-options">
        <li><strong>Individual supporter.</strong> Custom alerts and regular digests for the listings or payments you follow.</li>
        <li><strong>Power user.</strong> Saved searches, expanded payment tracking, and tailored notification rules.</li>
        <li><strong>Business supporter.</strong> Scheduled listings, inquiry insights, and tools for local merchants (each ad still carries its transparent XPI posting fee).</li>
      </ul>
      <p>
        Early protocol development is supported by a portion of the block reward, with the long-term
        goal of phasing out that allocation as community services and public sponsorship carry the work.
        Lotus is completely open: anyone can build their own apps, markets, or services on the network
        and set their own terms.
      </p>
      <p>
        Public sponsorship and citizen proposal voting are on the roadmap so the people using Lotus
        help steer what gets built next.
      </p>
      <p v-if="localReview && config.memberPilot"><NuxtLink to="/review/account/#support-title">Preview sponsorship in Citizens</NuxtLink></p>
      <p v-if="localReview && config.integratedReview"><NuxtLink to="/review/membership/">Preview a Lotusia membership card</NuxtLink></p>
    </section>
  </main>
</template>

<style scoped>
.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin-bottom: 0.35rem;
}
.opening {
  font-size: clamp(1.3rem, 3.6vw, 1.85rem);
  font-weight: 750;
  line-height: 1.24;
  color: var(--purple);
  margin: 0.35rem 0 0.9rem;
}
.gameplan .lead {
  font-size: clamp(1.06rem, 1.5vw, 1.2rem);
  line-height: 1.62;
  max-width: 62ch;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem 1.15rem;
  margin: 1.4rem 0 2.2rem;
}
.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.7rem 1.35rem;
  border-radius: 2rem;
  font-weight: 700;
  text-decoration: none;
  line-height: 1.2;
}
.btn-primary {
  background: var(--purple);
  color: #fff;
  border: 1px solid var(--purple);
}
.btn-primary:hover {
  filter: brightness(1.12);
}
.btn-secondary {
  background: transparent;
  color: var(--purple);
  border: 1px solid var(--purple);
}
.btn-secondary:hover {
  background: #f6edf8;
}
.lotusia-card {
  margin: 2rem 0 2.5rem;
  padding: clamp(1.25rem, 3.5vw, 2rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #fcf9fd;
}
.lotusia-card h2 {
  margin-top: 0;
  color: var(--purple);
}
.spotlight-quote {
  margin: 1.4rem 0 0;
  padding: 1.2rem 1.4rem;
  border-inline-start: 4px solid var(--purple);
  background: #f6edf8;
  border-radius: 0 0.85rem 0.85rem 0;
}
.spotlight-quote blockquote {
  margin: 0 0 0.5rem;
  font-size: clamp(1.15rem, 2vw, 1.45rem);
  font-weight: 800;
  line-height: 1.3;
  color: var(--ink);
}
.spotlight-quote figcaption {
  font-size: 0.92rem;
}
.join-paths {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
  gap: 1rem;
  margin-block: 1.2rem 2.2rem;
  padding: 0;
  list-style: none;
}
.join-paths li {
  min-width: 0;
  margin: 0;
  padding: 1.1rem 1.2rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.join-paths h3 {
  margin: 0 0 0.45rem;
  font-size: 1.1rem;
  color: var(--purple);
}
.join-paths p {
  margin: 0 0 0.65rem;
  font-size: 0.95rem;
  line-height: 1.5;
}
.stages,
.supporter-options {
  padding-inline-start: 1.4rem;
}
.stages li {
  padding-inline-start: 0.45rem;
}
.stages li + li {
  margin-block-start: 1.55rem;
}
.stages li::marker {
  color: var(--purple);
  font-weight: 800;
}
.stages h3 {
  margin-bottom: 0.45rem;
}
.section-divider {
  border: 0;
  border-top: 1px solid var(--line);
  margin: 2.8rem 0 2.3rem;
}
.sustainability h2 {
  margin-top: 0;
}
</style>
