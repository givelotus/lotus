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
    <p><NuxtLink class="button" to="/community/#plan-meetup">Plan a meetup in this browser</NuxtLink></p>
    <p>Anyone can come without buying Lotus or giving money. Save the plan, then download a calendar file to share.</p>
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
          A gift lets someone try it without buying in. Before you give it, talk together about
          where they could spend it. This is our goal for early gifts. There’s no giveaway to sign up for here.
          <NuxtLink to="/learn/payment/">See a recorded payment from a private wallet test</NuxtLink>.</p>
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

    <h2 id="help-more-people-join">Help more people join</h2>
    <p>When people come back to pay again, invite more shops and people who can exchange Lotus
      for local money. That gives the next person more places to spend what they earn and gives
      shops a chance to see the same customers again. As more people join, we want small payments
      to stay cheap even when the network is busy.</p>
    <p>Some people may use Lotus without a phone. We’re exploring printed Lotusnotes that people
      could hand to each other like cash. Before making them widely available, we’d test how
      someone can check a note is genuine, spend it nearby, or exchange it when they need to.</p>

    <h2 id="lotusia">What is Lotusia?</h2>
    <p>Lotusia draws on the Bible’s idea of the Kingdom of Heaven. It can start among us whenever
      we change how we see and treat each other. A handful of people sharing what they have,
      keeping their word, and making room for someone new can change what life is like around
      them. Lotusia is the community we hope to build by practicing that together. Anyone can help.</p>
    <p>Think of the early internet chat rooms where the same names showed up every night.
      People traded advice, worked on things together, and sometimes became friends in person.
      <NuxtLink to="/rapture/">Rapture</NuxtLink> gives Lotus a first job in conversations like
      those. When someone asks for a little postage to accept a message, sending spam in bulk gets
      more expensive. The person who receives the postage can spend it again.</p>
    <p>People who already pass Lotus around online have a reason to try it for things they do
      in person. A few who live near each other might meet up, trade a skill, or pay for a repair.
      That’s one way Lotusia could begin.</p>
    <h3>Anointed money</h3>
    <p>Money should serve life. The image behind “anointed money” is a king anointed with oil.
      The act has spiritual meaning, and the king also becomes someone people recognize and turn to.
      We imagine a currency people come to recognize in a similar way. An idea about money becomes real
      when people start paying one another with it.</p>
    <p>We want the people who take that first risk to be among the first to receive Lotus.
      The point of the gift is to let them put the idea to work and help decide what it becomes.</p>
    <p><NuxtLink to="/writing/money-allegiance-and-the-kingdom/">Read Money, Allegiance, and the Kingdom of Heaven</NuxtLink></p>

    <h2 id="membership">Membership and sponsorship</h2>
    <p>Membership cards and recurring sponsorships are in development.</p>
    <p>Joining Lotusia would be free. Members who choose to sponsor could help fund Vase, the explorer,
      and tools for testing Lotus together. Every member would have the same say in the community.
      Sponsors could choose to show their support on their card. The card would identify a Lotusia member.</p>
    <p v-if="localReview && config.memberPilot"><NuxtLink class="button" to="/review/account/#support-title">{{ config.hostedReview ? 'See what development sponsorship funds' : 'See sponsorship in the private pilot' }}</NuxtLink></p>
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
