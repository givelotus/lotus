<script setup>
const config = useRuntimeConfig().public
const localReview = useLocalReview()

useHead({
  title: 'The Lotus Gameplan',
  meta: [{ name: 'description', content: 'How neighbors can start using Lotus together and build Lotusia from the ground up.' }],
})
</script>

<template>
  <main id="content" class="article gameplan">
    <h1>The Lotus Gameplan</h1>
    <p class="opening">A fairer economy starts with what we’re willing to do for each other.</p>
    <p><NuxtLink class="button" to="/community/#plan-meetup">Plan a first meetup</NuxtLink></p>
    <p>People with the most to gain from changing the rules often have the least say in them.
      But two people can choose what to accept in payment. Enough people making that choice
      together can give the shops they visit and the people they work with a reason to join in.</p>

    <h2>Start where you live</h2>
    <ol class="steps">
      <li>
        <h3>Find three people and one job</h3>
        <p>Ask what people already pay for and what they can do for each other. One person can
          fix a bike. Another can grow food. A third can help with a move. Choose a job and agree
          on what would make trying a different way to pay worthwhile for both sides.</p>
      </li>
      <li>
        <h3>Give people a way in</h3>
        <p>We want people with little money to spare to be among the first to receive Lotus.
          A gift gives someone a chance to participate without buying in. A giver, a recipient,
          and a place to spend it make a better start than a giveaway on its own. This is the
          distribution goal. <NuxtLink to="/learn/payment/">See a payment Vase made in a private wallet test</NuxtLink>.</p>
      </li>
      <li>
        <h3>Make the payment useful twice</h3>
        <p>Suppose someone pays the bike mechanic in Lotus. The mechanic can then pay the grower
          for vegetables. If it helps a customer get a repair and brings the mechanic work they
          might have missed, both have something to show for it. Lotus’s buying power can rise or
          fall. Judge the plan by what people can earn and buy with it.
          <NuxtLink to="/why-lotus/#how-lotus-grows">See how those connections can grow</NuxtLink>.</p>
      </li>
      <li>
        <h3>Share what works</h3>
        <p>Keep track of whether people come back, whether anyone gets paid for work they were
          struggling to sell, and where recipients can spend what they earn. If a meetup finds a
          way to make a few of those things happen, share the steps so another town can try them.</p>
      </li>
    </ol>

    <h2 id="lotusia">What is Lotusia?</h2>
    <p>Lotusia draws on the Bible’s idea of the Kingdom of Heaven. It can start among us whenever
      we change how we see and treat each other. A handful of people sharing what they have,
      keeping their word, and making room for someone new can change what life is like around
      them. Lotusia is the community we hope to build by practicing that together. Anyone can help.</p>
    <p><NuxtLink to="/writing/money-allegiance-and-the-kingdom/">Read Money, Allegiance, and the Kingdom of Heaven</NuxtLink></p>

    <h2 id="membership">Membership and sponsorship</h2>
    <p v-if="localReview && config.memberPilot"><NuxtLink class="button" to="/review/account/">Open your member account</NuxtLink></p>
    <p>The plan is for people to join Lotusia for free and have the option of a community membership card.
      People who want to contribute monthly could sponsor work like wallet development, local events or
      printed materials. Sponsors could choose a title for their card. Every member would have the
      same say in the community. The card would identify a Lotusia member. It would carry no government rights.</p>
    <p>Membership cards and recurring sponsorships are in development.</p>
    <p v-if="localReview && config.integratedReview"><NuxtLink to="/review/membership/">Preview a Lotusia membership card</NuxtLink></p>
    <p><NuxtLink to="/community/">Start with a Lotus meetup</NuxtLink></p>
  </main>
</template>

<style scoped>
.opening {
  font-size: clamp(1.3rem, 4vw, 1.8rem);
  font-weight: 600;
  line-height: 1.28;
}
.gameplan .button {
  display: inline-block;
}
.steps {
  padding-inline-start: 1.3rem;
}
</style>
