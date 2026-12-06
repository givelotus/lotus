<script setup>
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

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
            Open Vase Web, mine free test XPI in Citizens or ask a friend for a first gift,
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

    <section aria-labelledby="real-world-flywheel" class="flywheel-section">
      <p class="eyebrow">Open utility in practice</p>
      <h2 id="real-world-flywheel">How Lotus works in the real world</h2>
      <p>
        An open currency sticks when someone can earn a small balance on an ordinary phone, hold their
        own keys without a bank account, and spend that balance on something they actually need.
        Independent apps and open-source tools across the Lotus ecosystem connect those four steps:
      </p>

      <figure class="flywheel-figure">
        <picture>
          <source srcset="/assets/gameplan/lotus-real-world-flywheel.avif" type="image/avif" />
          <source srcset="/assets/gameplan/lotus-real-world-flywheel.webp" type="image/webp" />
          <img
            src="/assets/gameplan/lotus-real-world-flywheel.jpg"
            alt="Diagram of how Lotus works in the real world: 1. Earn by learning and contributing on apps like LearnGains; 2. Hold and pay in one tap with non-custodial Lotus Vase wallets; 3. Spend on everyday prepaid essentials like mobile data, electricity, and travel eSIMs; 4. Open web commerce and x402 pay-per-call AI APIs."
            width="1376"
            height="768"
            loading="lazy"
            decoding="async"
          />
        </picture>
        <figcaption>
          Four stages of an open, everyday digital economy built around the Lotus network—each tool
          independent or open-source so anyone can run or integrate it.
        </figcaption>
      </figure>

      <details class="flywheel-transcript">
        <summary>Read full text description of the diagram</summary>
        <ol>
          <li>
            <strong>Earn by learning &amp; contributing:</strong> Free 3G learning apps like
            LearnGains reward students in XPI for mastering math, English, and digital skills, funded
            by study sponsors, opt-in research, and AI datasets.
          </li>
          <li>
            <strong>Hold &amp; pay in 1 tap:</strong> Non-custodial wallets (Lotus Vase on web and
            mobile) keep keys on the user’s own phone—no bank account or international Visa card
            required.
          </li>
          <li>
            <strong>Spend on everyday essentials:</strong> Open-source, white-label merchant tools
            let independent operators sell prepaid mobile data and airtime (such as Econet, Roshan,
            and Safaricom), prepaid electricity (such as ZESA), and travel eSIMs for XPI.
          </li>
          <li>
            <strong>Open web commerce &amp; AI APIs:</strong> HTTP 402 (<code>x402</code>)
            pay-per-call APIs and AI credits for developers and agents, alongside independent
            publishers, classifieds, and auctions (FairGazette, FairClassifieds, BidEnvelope).
          </li>
        </ol>
      </details>

      <ol class="flywheel-cards">
        <li>
          <div class="flywheel-card-head">
            <h3>1. Earn by learning &amp; contributing</h3>
            <span class="status-pill status-live">Live today</span>
          </div>
          <p>
            <a href="https://learngains.com" rel="noopener noreferrer">LearnGains</a> is a free,
            lightweight 3G spaced-repetition web app (math, English, science, and digital literacy).
            Learners who opt in earn a floating share of XPI funded by research tasks, AI labeling
            datasets, and community study sponsors—never a paywall on learning.
          </p>
        </li>
        <li>
          <div class="flywheel-card-head">
            <h3>2. Hold &amp; pay on an ordinary phone</h3>
            <span class="status-pill status-live">Live today</span>
          </div>
          <p>
            <strong>Lotus Vase</strong> (web and mobile) and <NuxtLink to="/rapture/">Rapture</NuxtLink>
            let people keep their own keys and pay directly without a bank account or international
            card. <a href="https://explorer.lotus.net/" target="_blank" rel="noopener noreferrer">Explorer</a> publishes open chain data and
            reference metrics anyone can verify.
          </p>
        </li>
        <li>
          <div class="flywheel-card-head">
            <h3>3. Spend on everyday digital essentials</h3>
            <span class="status-pill status-roadmap">Open-source roadmap</span>
          </div>
          <p>
            An open-source, self-hostable white-label top-up app (dual MIT/Apache-2.0) is in
            development so independent merchants can sell prepaid mobile data, airtime, prepaid
            electricity tokens, and travel eSIMs directly for XPI—strictly prepaid digital goods,
            never cash remittance.
          </p>
        </li>
        <li>
          <div class="flywheel-card-head">
            <h3>4. Open web commerce &amp; pay-per-call APIs</h3>
            <span class="status-pill status-mixed">Live &amp; roadmap</span>
          </div>
          <p>
            Independent apps already live today include
            <a href="https://bidenvelope.com" rel="noopener noreferrer">BidEnvelope</a> (sealed-bid
            auctions with optional XPI settlement via <code>lotus-connect/1</code>) and
            <a href="https://fairgazette.com" rel="noopener noreferrer">FairGazette</a> (zero-tracking
            global &amp; local news; optional XPI support on roadmap). In progress:
            <strong>FairClassifieds</strong> (beta, with an XPI listing discount) and
            <strong><code>x402</code> pay-per-call middleware</strong> so developers and AI agents can
            pay per API request in XPI without accounts or credit cards.
          </p>
        </li>
      </ol>

      <p class="honest-limit">
        <strong>Honest limits:</strong> XPI’s buying power varies, test XPI has no cash value, and
        learning pools float with actual research or sponsor funding rather than promising a fixed
        wage. Every app listed above is independent or open-source software; Lotus.net never holds
        your keys and makes no price forecasts.
      </p>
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

    <LotusCard as="section" tone="tinted" padding="spacious" class="gameplan-cta" aria-labelledby="gameplan-cta-heading">
      <h2 id="gameplan-cta-heading">Start the first circle where you live</h2>
      <p>
        Open Vase Web on the public testnet to try your first payment, or print a free sheet of
        Lotus stickers for your next local meetup or shop counter.
      </p>
      <div class="gameplan-cta-actions">
        <LotusButton to="/get-started/" variant="primary">Get started</LotusButton>
        <LotusButton to="/community/stickers/" variant="secondary">Print the sticker sheet</LotusButton>
      </div>
    </LotusCard>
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
.flywheel-section {
  margin: 2.2rem 0 2.6rem;
}
.flywheel-section h2 {
  margin-top: 0;
}
.flywheel-figure {
  margin: 1.25rem 0 0.85rem;
}
.flywheel-figure picture {
  display: block;
}
.flywheel-figure img {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 0.9rem;
  border: 1px solid var(--line);
  background: #0f172a;
}
.flywheel-figure figcaption {
  margin-top: 0.55rem;
  font-size: 0.9rem;
  line-height: 1.48;
  color: var(--ink);
  opacity: 0.85;
}
.flywheel-transcript {
  margin: 0.65rem 0 1.45rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--line);
  border-radius: 0.75rem;
  background: #fcf9fd;
  font-size: 0.92rem;
}
.flywheel-transcript summary {
  cursor: pointer;
  font-weight: 700;
  color: var(--purple);
}
.flywheel-transcript ol {
  margin: 0.75rem 0 0.15rem;
  padding-inline-start: 1.3rem;
}
.flywheel-transcript li + li {
  margin-top: 0.45rem;
}
.flywheel-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17.5rem), 1fr));
  gap: 1rem;
  margin: 1.1rem 0 1.35rem;
  padding: 0;
  list-style: none;
}
.flywheel-cards li {
  min-width: 0;
  margin: 0;
  padding: 1.1rem 1.2rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.flywheel-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem 0.6rem;
  margin-bottom: 0.5rem;
}
.flywheel-cards h3 {
  margin: 0;
  font-size: 1.05rem;
  line-height: 1.3;
  color: var(--purple);
}
.flywheel-cards p {
  margin: 0;
  font-size: 0.94rem;
  line-height: 1.52;
  overflow-wrap: anywhere;
}
.status-pill {
  display: inline-block;
  padding: 0.18rem 0.58rem;
  border-radius: 999px;
  font-size: 0.74rem;
  font-weight: 800;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  white-space: nowrap;
}
.status-live {
  background: #e6f6ec;
  color: #14532d;
  border: 1px solid #a7dfc0;
}
.status-roadmap {
  background: #f3e8ff;
  color: #581c87;
  border: 1px solid #d8b4fe;
}
.status-mixed {
  background: #e0f2fe;
  color: #0c4a6e;
  border: 1px solid #bae6fd;
}
.honest-limit {
  margin: 0;
  padding: 0.9rem 1.1rem;
  border-inline-start: 4px solid var(--purple);
  background: #f6edf8;
  border-radius: 0 0.75rem 0.75rem 0;
  font-size: 0.91rem;
  line-height: 1.5;
}
.gameplan-cta {
  margin-top: 2.5rem;
  gap: 0.75rem;
}
.gameplan-cta h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0;
  font-size: 1.45rem;
  color: var(--purple);
}
.gameplan-cta p {
  margin: 0;
}
.gameplan-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 0.35rem;
}
</style>
