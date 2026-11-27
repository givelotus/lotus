<script setup>
useHead({
  title: "Lotus V2",
  meta: [{ name: "description", content: "Why Lotus uses mining, how its money supply responds to work, and what a wallet can check before you pay." }],
})
const specs = "/developers/specs/00505898"
</script>

<template>
  <main id="content" class="article">
    <h1>Why build Lotus V2?</h1>
    <p class="status">In development · private network uses test funds</p>
    <p>Suppose you and a neighbor split the cost of a repair. Paying your share should be simple.
      You should also be able to find out who can spend the money, what the fee covers,
      and where new coins come from. Those questions shaped Lotus V2.</p>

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
    <p>Bitcoin cuts its block subsidy in half at scheduled intervals. Lotus V1 already took a different
      path by tying issuance to mining difficulty. V2 separates the job of putting money into
      circulation from the job of paying miners over the long run. An initial reward tapers smoothly.
      A second part adjusts as the work behind blocks changes. Part of each transaction fee is burned,
      permanently removing those coins from circulation.</p>
    <p>The rule responds to activity the network can observe. It has no reading for the price of groceries.
      Whether an hour’s pay keeps its buying power is an economic question, even when the issuance
      calculation is exact.</p>

    <h2>What can a payment promise?</h2>
    <p>Bitcoin, Bitcoin Cash and Lotus all let a payment spend specific coins. Bitcoin Cash also supports
      native tokens through CashTokens. Lotus V2 builds on that family of ideas. Each output can have
      several ways to spend it. The network checks the asset amounts as well as the spending conditions.</p>
    <p>For example, a buyer can lock a payment that a seller can claim by signing and revealing a secret.
      After an agreed deadline, the buyer can refund any money still there. The buyer can inspect both
      paths before signing. The two people still have to agree what revealing the secret is worth.</p>

    <h2>What does a wallet know before you sign?</h2>
    <p>Ethereum applications can call other contracts and update shared accounts during execution.
      That flexibility lets developers compose applications, but the state those calls encounter can
      change between a wallet’s simulation and the transaction running. Lotus V2 puts tighter limits
      on what a spending program can read and how much work it can do. A wallet can inspect the coins
      and outputs a full-payment signature will authorize, and the program has a calculable upper
      bound on its execution cost.</p>
    <p>The tradeoff shows up in application design. A developer building an auction has to say which
      coin holds the current bid and how the next bidder replaces it. There is no general-purpose
      lookup of another application’s latest balance from inside a spending rule.</p>

    <h2>What happens when many people pay at once?</h2>
    <p>Two neighbors paying different shops usually have no reason to wait for each other. By identifying
      the coins and rules each payment needs, V2 lets nodes check independent work on separate cores.
      Two bids that spend the same auction coin still need an order. The choice of how to represent a
      busy market matters as much as the number of cores in the machine.</p>
    <p>Moving the data is a separate cost. Peers that already have many of the same transactions can
      compare compact summaries and request the missing entries. A block also commits to the state of
      unspent coins and to header history, so a verifier can check a proof against a known header.
      Someone must still keep and serve the underlying data.</p>

    <h2>Who pays for an expensive block?</h2>
    <p>A small payment with a costly spending rule can take longer to verify than a larger payment
      with simple rules. A byte limit alone misses that difference. V2 accounts for both data and
      computation. As a block grows more demanding, the rules require more value to be burned to
      include it. That leaves room for useful bursts of activity while giving miners a reason
      to account for the work every other node will have to do.</p>

    <h2>When can a shop count a payment as settled?</h2>
    <p>A wallet can see a payment before a miner includes it in a block. Inclusion and finality answer
      different questions. The V2 design draws on eCash’s Avalanche polling alongside mining. Mining produces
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
    <p>Shammah Chancellor’s three papers, dated February 21, 2026, follow one question from mining
      to monetary policy to an application that could use it.</p>
    <ul>
      <li><a href="https://givelotus.github.io/pdfs/consensus-energy-en.pdf">Security expenditure and energy (PDF)</a>
        asks which security costs a monetary protocol can actually observe.</li>
      <li><a href="https://givelotus.github.io/pdfs/adaptive-pow-en.pdf">Adaptive PoW monetary policy (PDF)</a>
        models when work-responsive issuance and fee burning can dampen fluctuations, and under which assumptions.</li>
      <li><a href="https://givelotus.github.io/pdfs/cashweb-en.pdf">CashWeb (PDF)</a>
        asks what happens if sending unsolicited messages costs the sender money. A charge high enough to deter
        spam can also price out legitimate senders.</li>
    </ul>
    <p><a href="https://givelotus.github.io/">Papers and translations</a> ·
      <a :href="specs + '/consensus/'">Protocol rules</a> ·
      <NuxtLink to="/downloads/">Release availability</NuxtLink></p>
  </main>
</template>
