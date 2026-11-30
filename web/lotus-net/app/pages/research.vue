<script setup>
useHead({
  title: "Research",
  meta: [{ name: "description", content: "Explore the papers and experiments behind Lotus, from the cost of securing money to how nodes share payments." }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>Research</h1>
    <p>What does it cost to keep money secure? What happens when thousands of payments reach different computers
      in a different order? These questions shaped Lotus. Explore them through the original papers and experiments.</p>

    <h2 id="scaling">Scaling and network design</h2>
    <p>When a Bitcoin miner finds a block, other nodes often already have most of its transactions.
      Bitcoin’s compact blocks let them reconstruct the block from short identifiers and ask for what’s missing.
      <a href="https://bips.dev/152/">Read the compact block proposal</a>.</p>
    <p>Bitcoin Cash pursued larger blocks to make room for more payments. That raised a practical question:
      how do you spread the work of checking them? Shammah Chancellor explored splitting that work in his
      2018 essay <a href="https://www.bitcoinabc.org/2018-09-06-sharding-bitcoin-cash/">Sharding Bitcoin Cash</a>.</p>
    <p>eCash paired mining with Avalanche polling so nodes could check whether their peers agreed on a block.
      Lotus builds on that idea with Snowstorm. Peers compare the payments they have seen while miners are
      still looking for the next block. When the block arrives, a node can reuse work it has already checked.
      <a href="https://e.cash/blog/avalanche-faq">Read how eCash uses Avalanche</a>.</p>

    <h3 id="snowstorm">Snowstorm in numbers</h3>
    <p>In <a href="/research/papers/snowstorm-0.2.pdf">Snowball to Snowstorm (PDF, version 0.2)</a>,
      Team Twerp asks how much work peers can finish before the next block arrives. The simulations show a tradeoff.
      As the input rose from 7 to 250 transactions per second, peers sent about 4,609 bytes per committed
      transaction to reconcile their records at the lower rate and 1,016 at the higher rate.
      Mean time to inclusion in a candidate set rose from 2.44 to 4.15 seconds.</p>
    <p>Each rate was tested three times for ten minutes. Most peers started with each incoming transaction
      already delivered, and the cost of those deliveries was excluded. The rates describe the load offered
      to the simulator. They don’t establish a maximum payment rate or a time to confirmation.</p>
    <p>An earlier edition was shared on November 1.
      <a href="https://beige-worrying-unicorn-969.mypinata.cloud/ipfs/bafybeigsbdid4znwtmoqh55yid2etxkujci33dzqt3ia6bt5vwsnllfqym">Read the earlier Snowstorm paper on IPFS (PDF)</a>
      or <a href="https://delvingbitcoin.org/t/snowball-to-snowstorm/3014">see the original Delving Bitcoin post</a>.</p>
    <h3>How much data do peers need to compare?</h3>
    <p>Consider four peers comparing a batch of 10,000 transactions. One is missing 600 and has 25 extra.
      In the published example, walking a tree of differences took five network round trips. Snowstorm
      reconciled the sets in two. The messages describing the differences took 71,084 bytes for the tree
      walk and 20,980 bytes for Snowstorm.</p>
    <p>Those figures cover the exchange before a block arrives. Delivering the transactions themselves
      costs additional bandwidth. Measuring how many payments a public network can sustain would also
      require running nodes on separate machines under sustained load.
      <a href="/developers/specs/00505898/snowstorm/#8-benchmark-summary">See the setup and benchmark table in the Snowstorm protocol reference</a>.</p>

    <h2 id="money">Money and security</h2>
    <p>Who pays for the security of a currency? In his February 2026 paper on consensus and energy,
      Chancellor argues that mining makes some of that expenditure visible. Systems that reward staked
      coins also create incentives to spend on infrastructure and transaction ordering. A validator’s
      electricity meter captures only part of that competition.
      <a href="https://givelotus.github.io/pdfs/consensus-energy-en.pdf">Read the consensus and energy paper (PDF)</a>.</p>
    <p>Could issuance respond to the work miners do without asking anyone for a market price?
      A companion paper models how issuing coins in response to mining difficulty and burning fees
      could dampen fluctuations. Its conclusions depend on how miners and users respond.
      <a href="https://givelotus.github.io/pdfs/adaptive-pow-en.pdf">Read the monetary policy model (PDF)</a>.</p>

    <h2 id="applications">Applications</h2>
    <p>What if sending a million unsolicited messages meant paying a million small fees?
      CashWeb explores charging senders to discourage spam. The hard part is setting a cost
      that still lets someone you’ve never met send a message you actually want.
      <a href="https://givelotus.github.io/pdfs/cashweb-en.pdf">Read the CashWeb paper (PDF)</a>. <NuxtLink to="/rapture/#message-stamps">See how message stamps fit into Rapture</NuxtLink>.</p>
    <p>The three February 2026 preprints are available in five languages.
      <a href="https://givelotus.github.io/">Browse the papers and translations</a>.</p>
  </main>
</template>
