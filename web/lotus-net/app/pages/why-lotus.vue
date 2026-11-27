<script setup>
useHead({
  title: "Why Lotus",
  meta: [{ name: "description", content: "Why Lotus uses mining, how its money supply responds to work, and what a wallet can check before you pay." }],
})
const specs = "/developers/specs/00505898"
</script>

<template>
  <main id="content" class="article">
    <h1>Why Lotus?</h1>
    <p class="status">In development · private network uses test funds</p>
    <p>Suppose you and a neighbor split the cost of a repair. Paying your share should be simple.
      You should also be able to find out who can spend the money, what the fee covers,
      and where new coins come from. Those questions shaped Lotus.</p>

    <section aria-labelledby="how-lotus-grows">
      <h2 id="how-lotus-grows">It starts with a loaf of bread</h2>
      <p>We want to give Lotus first to people with little money to spare. You buy bread in Lotus.
        The baker pays the miller in Lotus. The miller has a reason to earn more once the mechanic and grocer take it, too.</p>

      <figure class="spending-chart">
        <figcaption><strong>More places to spend Lotus</strong><br>One example of how it could spread</figcaption>
        <ol>
          <li><span>At first</span><div class="chart-track"><span style="--places: 1">1</span></div><span>Baker</span></li>
          <li><span>Then</span><div class="chart-track"><span style="--places: 2">2</span></div><span>Baker and miller</span></li>
          <li><span>Later</span><div class="chart-track"><span style="--places: 4">4</span></div><span>Baker, miller, mechanic and grocer</span></li>
        </ol>
      </figure>

      <p>Every new shop gives everyone another reason to earn Lotus. The aim is money people can
        count on for everyday needs. What one XPI buys can rise or fall as supply and demand change.</p>
    </section>

    <h2>How much of a day’s pay can you count on later?</h2>
    <p>Set aside an hour’s pay for groceries. Next month it may buy a different bag.
      The price of Lotus changes too. One thing you can check for yourself is how new money enters
      the system. That starts with the rules for mining.</p>
    <h2>Why keep mining?</h2>
    <p>When a block reward is worth competing for, people have a reason to spend real resources
      trying to win it. Bitcoin makes one part of that competition visible. Its miners use
      electricity to search for a valid block, and anyone can check the result cheaply.</p>
    <p>Ethereum’s proof of stake removes that mining race. Validators put ETH at risk.
      In his paper on consensus and energy, Shammah Chancellor argues that competition for rewards
      also drives spending on redundant infrastructure, faster connections and control over
      transaction ordering. Counting the electricity a validator draws leaves those costs out.
      How much energy they embody depends on where the spending goes.</p>
    <p>Lotus keeps mining because it gives the issuance rule a signal every node can check.
      Difficulty tells a node how many hashes a miner would expect to try for a block.
      A node can compare that work with the block reward and use changes in work to adjust
      issuance. It needs neither a price feed nor a committee to tell it how much work a block
      represents. The signal follows changes in mining with a lag.
      <a href="https://givelotus.github.io/pdfs/consensus-energy-en.pdf">Read the argument in sections 4–6 (PDF)</a>.</p>

    <h2>Where do new coins come from?</h2>
    <p>Bitcoin cuts its block subsidy in half at scheduled intervals. Lotus separates the job of putting money into
      circulation from the job of paying miners over the long run. An initial reward tapers smoothly.
      A second part adjusts as the work behind blocks changes. Part of each transaction fee is burned,
      permanently removing those coins from circulation.</p>
    <p>The rule responds to activity the network can observe. It has no reading for the price of groceries.
      Whether an hour’s pay keeps its buying power is an economic question, even when the issuance
      calculation is exact.</p>

    <h2>What can a payment promise?</h2>
    <p>Bitcoin, Bitcoin Cash and Lotus all let a payment spend specific coins. Bitcoin Cash also supports
      native tokens through CashTokens. Lotus builds on that family of ideas. Each output can have
      several ways to spend it. The network checks the asset amounts as well as the spending conditions.</p>
    <p>For example, a buyer can lock a payment that a seller can claim by signing and revealing a secret.
      After an agreed deadline, the buyer can refund any money still there. The buyer can inspect both
      paths before signing. The two people still have to agree what revealing the secret is worth.</p>

    <h2>What does a wallet know before you sign?</h2>
    <p>Ethereum applications can call other contracts and update shared accounts during execution.
      That flexibility lets developers compose applications, but the state those calls encounter can
      change between a wallet’s simulation and the transaction running. Lotus puts tighter limits
      on what a spending program can read and how much work it can do. A wallet can inspect the coins
      and outputs a full-payment signature will authorize, and the program has a calculable upper
      bound on its execution cost.</p>
    <p>The tradeoff shows up in application design. A developer building an auction has to say which
      coin holds the current bid and how the next bidder replaces it. There is no general-purpose
      lookup of another application’s latest balance from inside a spending rule.</p>

    <h2>What happens when many people pay at once?</h2>
    <p>Two neighbors paying different shops usually have no reason to wait for each other. By identifying
      the coins and rules each payment needs, Lotus lets nodes check independent work on separate cores.
      Two bids that spend the same auction coin still need an order. The choice of how to represent a
      busy market matters as much as the number of cores in the machine.</p>
    <p>Moving the data is a separate cost. Peers that already have many of the same transactions can
      compare compact summaries and request the missing entries. A block also commits to the state of
      unspent coins and to header history, so a verifier can check a proof against a known header.
      Someone must still keep and serve the underlying data.</p>

    <h2>Who pays for an expensive block?</h2>
    <p>A small payment with a costly spending rule can take longer to verify than a larger payment
      with simple rules. A byte limit alone misses that difference. Lotus accounts for both data and
      computation. As a block grows more demanding, the rules require more value to be burned to
      include it. That leaves room for useful bursts of activity while giving miners a reason
      to account for the work every other node will have to do.</p>

    <h2>When can a shop count a payment as settled?</h2>
    <p>A wallet can see a payment before a miner includes it in a block. Inclusion and finality answer
      different questions. The Lotus design draws on eCash’s Avalanche polling alongside mining. Mining produces
      blocks. Polling lets participating nodes report agreement about them. A node still applies the
      spending rules itself. If the wallet can’t verify a finality result, it should show the
      confirmation it can verify and leave finality unknown.</p>

    <h2>Try the wallet or build with Lotus</h2>
    <p><NuxtLink to="/wallets/#vase">Vase Web</NuxtLink> is the official browser wallet. In private testing you
      can send test funds and follow the payment in the explorer. For websites that want to request
      payments, see <NuxtLink to="/developers/#wallet-connection">multi-chain wallet connection</NuxtLink>.</p>
    <p>Wallets and explorers can use the same Chronik index and
      <NuxtLink to="/developers/#tools">SDK directory</NuxtLink>. Keeping the index, libraries,
      and examples together gives developers a common place to fix a disagreement about a payment.</p>

    <h2 id="research">Read the research behind the choices</h2>
    <p><NuxtLink to="/research/">Explore the Lotus research collection</NuxtLink> for papers on money and mining,
      a worked example of how nodes share payments, and the CashWeb proposal for discouraging spam.</p>
  </main>
</template>


<style scoped>
.spending-chart {
  margin: 1.5rem 0;
  padding: clamp(1rem, 4vw, 1.6rem);
  border-radius: 1rem;
  background: #f6edf8;
}
.spending-chart figcaption strong {
  color: var(--purple);
  font-size: 1.25rem;
}
.spending-chart ol {
  display: grid;
  gap: .85rem;
  list-style: none;
  padding: 0;
  margin: 1rem 0 0;
}
.spending-chart li {
  display: grid;
  grid-template-columns: 4rem minmax(0, 1fr);
  align-items: center;
  column-gap: .75rem;
}
.spending-chart li > :last-child {
  grid-column: 2;
  font-size: .9rem;
}
.chart-track {
  border-radius: .35rem;
  background: #ead8ef;
}
.chart-track span {
  display: block;
  box-sizing: border-box;
  width: calc(var(--places) * 25%);
  padding: .15rem .5rem;
  border-radius: .35rem;
  background: var(--purple);
  color: white;
  font-weight: 700;
}
</style>
