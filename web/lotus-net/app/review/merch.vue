<script setup>
import teeImage from '~/assets/merch/tee.webp'
import capImage from '~/assets/merch/cap.webp'
import mugImage from '~/assets/merch/mug.webp'
import stickerImage from '~/assets/merch/sticker.webp'

useHead({ title: 'Lotus merch preview' })

const makeIt = 'Money is what we make it.'
const whatCounts = 'We decide what counts.'
const destination = ref('us')
const memberPilot = useRuntimeConfig().public.memberPilot
const interest = ref('')
const interestState = ref('loading')
const interestBusy = ref(false)
const interestMessage = ref('')
const interestError = ref('')
const interestEndpoint = '/api/member/merch-interest'
let selectionSession = ''
let refreshingInterest = false
let refreshPending = false

async function refreshInterest() {
  if (refreshingInterest || interestBusy.value) {
    refreshPending = true
    return
  }
  refreshPending = false
  refreshingInterest = true
  try {
    const saved = await $fetch(interestEndpoint)
    if (saved.selectionSession !== selectionSession) {
      interest.value = saved.item ?? ''
      interestMessage.value = ''
      interestError.value = ''
    }
    selectionSession = saved.selectionSession
    interestState.value = 'member'
  } catch (failure) {
    interest.value = ''
    selectionSession = ''
    interestMessage.value = ''
    interestState.value = failure.statusCode === 401 ? 'guest' : 'unavailable'
  } finally {
    refreshingInterest = false
    if (refreshPending) void refreshInterest()
  }
}

function refreshVisibleInterest() {
  if (document.visibilityState === 'visible') void refreshInterest()
}

onMounted(() => {
  if (!memberPilot) return
  void refreshInterest()
  document.addEventListener('visibilitychange', refreshVisibleInterest)
  window.addEventListener('pageshow', refreshVisibleInterest)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', refreshVisibleInterest)
  window.removeEventListener('pageshow', refreshVisibleInterest)
})

async function saveInterest() {
  if (interestBusy.value) return
  const submittedSession = selectionSession
  interestBusy.value = true
  interestMessage.value = ''
  interestError.value = ''
  try {
    const { item } = await $fetch(interestEndpoint, {
      method: 'PUT', body: { item: interest.value || null, selectionSession: submittedSession },
    })
    if (selectionSession === submittedSession) interestMessage.value = item ? 'Your choice is saved.' : 'Your choice was cleared.'
  } catch (failure) {
    if (selectionSession !== submittedSession) return
    if (failure.statusCode === 401) {
      interest.value = ''
      selectionSession = ''
      interestState.value = 'guest'
      interestError.value = 'Your account changed. Reload this page before saving a choice.'
    } else {
      interestError.value = 'Your choice could not be saved. Try again.'
    }
  } finally {
    interestBusy.value = false
    if (refreshPending) void refreshInterest()
  }
}
const delivery = {
  us: { label: 'United States', cap: '$5.09', mug: '$7.09', sticker: '$4.89' },
  canada: { label: 'Canada', cap: '$7.89', mug: '$8.09', sticker: '$5.19' },
  uk: { label: 'United Kingdom', cap: '$4.59', mug: '$5.19', sticker: '$4.29' },
  europe: { label: 'Printful Europe', cap: '$4.99', mug: '$5.39', sticker: '$4.29' },
  efta: { label: 'EFTA states', cap: '$10.39', mug: '$10.79', sticker: '$10.39' },
  anz: { label: 'Australia / NZ', cap: '$8.09', mug: '$8.69', sticker: '$5.89' },
  japan: { label: 'Japan', cap: '$4.89', mug: '$4.99', sticker: '$2.99' },
  brazil: { label: 'Brazil', cap: '$12.49', mug: '$12.49', sticker: '$8.29' },
}
const items = [
  {
    name: 'Lotus tee',
    artwork: 'lotus-tee',
    line: makeIt,
    treatment: 'One-color screen print on a Natural heavyweight Gildan tee.',
    availability: 'UberPrints screen printing · 12 tee minimum',
    price: '$15.54 each at 12',
    image: teeImage,
    alt: 'Ivory crew neck with a plum chest print',
    link: 'https://www.uberprints.com/products/gildan-ultra-cotton-tee',
    action: 'See the tee at UberPrints',
    separation: true,
  },
  {
    name: 'Lotus cap',
    shipping: 'cap',
    artwork: 'lotus-cap',
    line: whatCounts,
    treatment: 'Ivory embroidery on an adjustable cotton cap.',
    availability: 'One cap minimum',
    price: '$14.94 plus digitization',
    image: capImage,
    alt: 'Plum cap with ivory lettering above the curved brim',
    link: 'https://www.printful.com/custom/hats/dad-hats/classic-dad-cap-yupoong-6245cm',
    action: 'See the cap at Printful',
    sample: [
      'In Start designing, choose standard flat embroidery on the front. Try Cranberry if it is available for your address, and check the closest light thread color.',
      'Use the three-line cap PNG at its full 5.5 × 2-inch canvas size. Check the spacing between letters in the editor. On the stitched sample, check the thread color and make sure the small spaces inside letters such as A and D still show.',
    ],
  },
  {
    name: 'Lotus mug',
    shipping: 'mug',
    artwork: 'lotus-mug',
    line: makeIt,
    treatment: 'Plum lettering on an 11 oz glossy ceramic mug.',
    availability: 'One mug minimum',
    price: '$6.07',
    image: mugImage,
    alt: 'White ceramic mug with plum lettering',
    link: 'https://www.printful.com/custom/products/all/white-glossy-mug',
    action: 'See the mug at Printful',
    sample: [
      'Choose the 11 oz white glossy mug. Place the mug PNG once and keep it away from the handle. Check the preview for legibility and placement.',
      'Compare the print before and after dishwasher use on the sample.',
    ],
  },
  {
    name: 'Lotus sticker',
    shipping: 'sticker',
    artwork: 'lotus-sticker',
    line: whatCounts,
    treatment: 'Round kiss-cut vinyl with a plum border on a 3-inch square backing.',
    availability: 'One sticker minimum',
    price: '$2.34',
    image: stickerImage,
    alt: 'Round ivory and plum sticker on a square backing sheet',
    link: 'https://www.printful.com/custom/stickers/die-cut/kiss-cut-stickers',
    action: 'See the sticker at Printful',
    sample: [
      'Choose 3″ × 3″ kiss-cut and place the sticker PNG. Check that the editor shows a round cut line on a 3-inch square backing.',
      'Check the finished circle size in the editor preview. Check that the sticker peels cleanly from the backing on the sample.',
    ],
  },
]
</script>

<template>
  <main id="content" tabindex="-1" class="merch">
    <NuxtLink class="back" to="/community/">← Back to Lotus Community</NuxtLink>

    <div class="intro">
      <div>
        <p class="preview">Private design preview</p>
        <h1>Lotus merch</h1>
      </div>
      <p class="handoff">Download the sample art to check an item with a printer. Supplier links open blanks or a quote form. Lotus orders are closed.</p>
    </div>

    <details class="delivery">
      <summary>Check sample shipping</summary>
      <p>Printful shipping estimates as of Nov 28, 2026, for one item in US dollars. Product cost, tax and any import charges are extra. Check the supplier for your address and for orders with several items.</p>
      <label for="sample-destination">Delivery region</label>
      <select id="sample-destination" v-model="destination">
        <option v-for="(rates, id) in delivery" :key="id" :value="id">{{ rates.label }}</option>
      </select>
      <dl aria-live="polite">
        <div v-for="item in items.filter(item => item.shipping)" :key="item.shipping">
          <dt>{{ item.name }}</dt>
          <dd>{{ delivery[destination][item.shipping] }}</dd>
        </div>
      </dl>
      <p v-if="destination === 'us'">Includes Printful’s temporary US surcharge of $0.40 per order through Jan 17, 2027.</p>
      <p v-if="destination === 'europe' || destination === 'efta'">Choose EFTA states for Iceland, Liechtenstein, Norway, and Switzerland. <a href="https://help.printful.com/hc/en-us/articles/50265219092753-Which-countries-apply-to-which-Printful-shipping-regions">See Printful’s region definitions</a>.</p>
      <p><a href="https://www.printful.com/shipping">See Printful rates and more regions</a>.</p>
      <p>UberPrints lists free standard delivery on screen-printed orders within the continental US. <a href="https://www.uberprints.com/help/shipping-and-delivery">See UberPrints shipping</a>.</p>
    </details>

    <div class="catalog">
      <article v-for="(item, index) in items" :key="item.name" class="product">
        <img :src="item.image" :alt="item.alt" width="880" height="660" :loading="index < 2 ? 'eager' : 'lazy'" />
        <div class="product-copy">
          <h2>{{ item.name }}</h2>
          <p class="slogan">{{ item.line }}</p>
          <p class="treatment">{{ item.treatment }}</p>
          <p class="availability">{{ item.availability }}</p>
          <p class="price">{{ item.price }}</p>
          <div class="product-links">
            <a :href="'/review/merch-art/' + item.artwork + '.png'" download>Download {{ item.name }} sample art (PNG)</a>
            <a v-if="item.separation" href="/review/merch-art/lotus-tee-one-ink.pdf" download>Download tee screen-print art (PDF)</a>
            <a class="supplier" :href="item.link">{{ item.action }} <span aria-hidden="true">↗</span></a>
          </div>
          <details v-if="item.separation" class="sample-quote">
            <summary>Get a quote for one tee</summary>
            <p>Ask Battle Born for one screen-printed sample and a delivered price.</p>
            <p>Choose <strong>Under 24</strong>, <strong>Screen printing</strong>, one location, and one color. Paste the quote brief into the project details.</p>
            <div class="product-links">
              <a href="/review/merch-art/lotus-tee-sample-brief.txt" download>Download the quote brief</a>
              <a class="supplier" href="https://battlebornclothing.com/pages/request-a-quote">Open the Battle Born quote form <span aria-hidden="true">↗</span></a>
            </div>
          </details>
          <details v-else-if="item.sample" class="sample-quote">
            <summary>Set up a {{ item.shipping }} sample</summary>
            <figure v-if="item.shipping === 'cap'" class="stitch-art">
              <img src="/review/merch-art/lotus-cap.png" width="1650" height="600" loading="lazy"
                alt="We decide what counts in three widely spaced lines" />
              <figcaption>Cap sample artwork. The mockup shows an earlier design.</figcaption>
            </figure>
            <ol>
              <li v-for="step in item.sample" :key="step">{{ step }}</li>
            </ol>
          </details>
        </div>
      </article>
    </div>
    <p class="price-note">Supplier estimates in USD as of Nov 27, 2026. Shipping and tax vary by order.</p>

    <section v-if="memberPilot" class="merch-interest" aria-labelledby="merch-interest-heading">
      <h2 id="merch-interest-heading">Pick the first sample</h2>
      <p>Your choice helps us decide which item to test. You can change or clear it any time. This saves a preference only.</p>
      <p v-if="interestState === 'loading'" role="status">Checking your account…</p>
      <p v-else-if="interestState === 'guest'"><NuxtLink to="/review/account/">Open your Lotus account to save a choice</NuxtLink></p>
      <p v-else-if="interestState === 'unavailable'">Choices are unavailable right now. You can still browse the designs.</p>
      <form v-else-if="interestState === 'member'" @submit.prevent="saveInterest">
        <label for="merch-interest-item">Design you’d try first</label>
        <select id="merch-interest-item" v-model="interest" :disabled="interestBusy">
          <option value="">No preference</option>
          <option value="tee">Lotus tee</option>
          <option value="cap">Lotus cap</option>
          <option value="mug">Lotus mug</option>
          <option value="sticker">Lotus sticker</option>
        </select>
        <button type="submit" class="button" :aria-disabled="interestBusy">Save choice</button>
      </form>
      <p v-if="interestMessage" role="status">{{ interestMessage }}</p>
      <p v-if="interestError" role="alert">{{ interestError }}</p>
    </section>

    <aside class="print-at-home" aria-labelledby="print-heading">
      <div>
        <h2 id="print-heading">Stickers you can print today</h2>
        <p>Print the free Lotus logo sheet at home in US Letter or A4.</p>
      </div>
      <NuxtLink class="button" to="/community/stickers/">Print Lotus stickers</NuxtLink>
    </aside>
  </main>
</template>

<style scoped>
.merch-interest { margin-block: 2rem; }
.merch-interest h2 { font-size: clamp(1.25rem, 1rem + 1vw, 1.65rem); line-height: 1.15; }
.merch-interest form { display: grid; gap: .5rem; justify-items: start; }
.merch-interest select { max-inline-size: 100%; min-block-size: 44px; font: inherit; }
.stitch-art { margin: 1rem 0; }
.stitch-art img { display: block; width: 100%; height: auto; background: #54244e; border-radius: .4rem; }
.stitch-art figcaption { margin-block-start: .4rem; }
.merch {
  --shop-ink: #332338;
  --shop-line: #ded1dd;
  width: min(90%, 72rem);
  margin: clamp(2rem, 5vw, 4rem) auto 6rem;
  color: var(--shop-ink);
}
.back {
  display: inline-block;
  font-size: 0.94rem;
}
.intro {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 0.8rem 2rem;
  align-items: end;
  padding: clamp(1.8rem, 5vw, 3.8rem) 0 clamp(1.6rem, 4vw, 2.9rem);
  border-bottom: 1px solid var(--shop-line);
}
.preview {
  margin: 0 0 0.35rem;
  color: #623a67;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.13em;
  text-transform: uppercase;
}
.intro h1 {
  font-family: Georgia, serif;
  font-size: clamp(2.6rem, 7vw, 5.75rem);
  font-weight: 400;
  letter-spacing: -0.055em;
  text-wrap: wrap;
}
.handoff {
  max-width: 40ch;
  margin: 0;
  padding-bottom: 0.15rem;
  color: #5d475e;
}
.delivery {
  margin-block-start: 1.15rem;
  max-inline-size: 37rem;
}
.delivery summary { font-weight: 700; cursor: pointer; }
.delivery p { margin: .55rem 0 .85rem; }
.delivery label { display: block; }
.delivery select { inline-size: 100%; max-inline-size: 22rem; min-block-size: 44px; padding: .25rem; font: inherit; }
.delivery dl { margin-block: .6rem; }
.delivery dl div { display: flex; justify-content: space-between; flex-wrap: wrap; gap: .25rem 1rem; }
.delivery dd { margin: 0; font-weight: 650; }
.catalog {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: clamp(1.4rem, 4vw, 3rem);
  margin: clamp(1.6rem, 4vw, 3rem) 0 0;
}
.product {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--shop-line);
  border-radius: 0.7rem;
  overflow: hidden;
  background: #fcf9fc;
}
.product > img {
  display: block;
  width: 100%;
  height: auto;
  background: #ede2ed;
}
.product-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: flex-start;
  padding: clamp(1rem, 3vw, 1.7rem);
}
.product h2,
.print-at-home h2 {
  font-size: clamp(1.4rem, 3vw, 2.1rem);
  letter-spacing: -0.035em;
  text-wrap: wrap;
}
.slogan {
  margin: 0.5rem 0 0;
  font-family: Georgia, serif;
  font-size: 1.12rem;
  color: #623a67;
}
.treatment {
  margin: 0.6rem 0 0.85rem;
}
.availability {
  margin: auto 0 0;
  padding-top: 0.35rem;
  color: #5d475e;
  font-size: 0.9rem;
}
.price {
  margin: 0.15rem 0 0.25rem;
  font-weight: 700;
}
.sample-quote { border-block-start: 1px solid var(--shop-line); margin-block-start: 1rem; }
.sample-quote > summary { cursor: pointer; min-block-size: 44px; padding-block: .65rem; font-weight: 600; }
.sample-quote ol { padding-inline-start: 1.2em; }
.sample-quote li { padding-inline-start: .3em; }
.sample-quote li + li { margin-block-start: .5em; }
.product-links { display: grid; justify-items: start; gap: 0.4rem; margin-top: 0.55rem; }
.product-links a { display: inline-block; padding-block: 0.25rem; }
.supplier {
  display: inline-block;
  padding: 0.35rem 0;
  font-weight: 700;
}
.price-note {
  margin: 0.8rem 0 clamp(1.6rem, 4vw, 3rem);
  color: #5d475e;
  font-size: 0.9rem;
}
.print-at-home {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 1rem 2rem;
  border-block: 1px solid var(--shop-line);
  padding: 1.35rem 0;
}
.print-at-home p {
  margin: 0.35rem 0 0;
}
.print-at-home .button {
  max-width: 100%;
  white-space: normal;
}
@media (max-width: 37rem) {
  .intro,
  .catalog {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
