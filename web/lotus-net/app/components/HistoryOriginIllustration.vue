<script setup>
defineProps({
  subject: { type: String, required: true },
  description: { type: String, required: true },
})
</script>

<template>
  <figure class="origin-art" role="img" :aria-label="description">
    <div v-if="subject === 'blind-signature'" class="art-flow" aria-hidden="true">
      <div class="art-step"><span class="hidden-coin"><i></i><i></i><i></i></span><span>Blind coin</span></div>
      <span class="flow-arrow">→</span>
      <div class="art-step"><span class="bank-stamp">✓</span><span>Bank signs</span></div>
      <span class="flow-arrow">→</span>
      <div class="art-step"><span class="signed-coin">✓</span><span>Unblind coin</span></div>
    </div>

    <div v-else-if="subject === 'linked-timestamps'" class="art-flow" aria-hidden="true">
      <div class="time-slip"><span>Record 1</span><i></i><i></i><small>Time 1</small></div>
      <span class="flow-arrow">←</span>
      <div class="time-slip"><span>Record 2</span><i></i><i></i><small>Time 2</small></div>
      <span class="flow-arrow">←</span>
      <div class="time-slip"><span>Record 3</span><i></i><i></i><small>Time 3</small></div>
    </div>

    <div v-else-if="subject === 'encrypted-mail'" class="art-flow" aria-hidden="true">
      <div class="art-step"><span class="envelope"></span><span>Message</span></div>
      <div class="cipher-arrow"><span>→</span><small>Encrypt</small></div>
      <div class="art-step"><span class="cipher-text">hQEM 8qf3<br>Rk7v mN2X</span><span>Ciphertext</span></div>
    </div>

    <div v-else-if="subject === 'shared-ledgers'" class="ledger-row" aria-hidden="true">
      <div class="account-sheet"><i></i><span>+3</span><span>−2</span></div>
      <div class="account-sheet"><i></i><span>+3</span><span>−2</span></div>
      <div class="account-sheet"><i></i><span>+3</span><span>−2</span></div>
      <span class="ledger-label">Each participant keeps a copy</span>
    </div>

    <div v-else-if="subject === 'hash-puzzle'" class="art-flow" aria-hidden="true">
      <div class="art-step">
        <span class="hash-guesses"><i>71a…</i><i>a6f…</i><i>0cb…</i></span>
        <span>Try hashes</span>
      </div>
      <span class="flow-arrow">→</span>
      <div class="art-step">
        <span class="hash-match"><b>000</b>3… <span>✓</span></span>
        <span>Check match</span>
      </div>
    </div>

    <div v-else-if="subject === 'proof-exchange'" class="art-flow" aria-hidden="true">
      <div class="art-step"><span class="proof-ticket spent-ticket">A</span><span>Old token</span></div>
      <span class="flow-arrow">→</span>
      <div class="art-step"><span class="exchange-stamp">↻</span><span>Server</span></div>
      <span class="flow-arrow">→</span>
      <div class="art-step"><span class="proof-ticket">B</span><span>New token</span></div>
    </div>

    <div v-else-if="subject === 'work-chain'" class="art-flow" aria-hidden="true">
      <div class="gold-proof"><i></i><b>Proof A</b><small>Timestamp</small></div>
      <span class="flow-arrow">→</span>
      <div class="gold-proof"><i></i><b>Proof B</b><small>Timestamp</small></div>
      <span class="flow-arrow">→</span>
      <div class="gold-proof"><i></i><b>Proof C</b><small>Timestamp</small></div>
    </div>
  </figure>
</template>

<style scoped>
.origin-art {
  --paper: #fff1e4;
  --cream: #ffe1b3;
  --rose: #d9a2c7;
  --plum: #362338;
  --muted: #edd8e8;
  display: grid;
  place-items: center;
  min-inline-size: 0;
  min-block-size: 6rem;
  margin: .8rem 0;
  padding: .75rem clamp(.35rem, 2vw, 1rem);
  border: 1px solid #694762;
  border-radius: .7rem;
  background:
    radial-gradient(ellipse at 53% 115%, #754361, transparent 82%),
    repeating-linear-gradient(125deg, transparent 0 15px, #ffffff09 16px 17px),
    #302034;
  color: var(--paper);
  text-align: center;
  font: 650 .75rem/1.15 system-ui, sans-serif;
}

.art-flow {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: clamp(.25rem, 1.4vw, .75rem);
  max-inline-size: 100%;
}

.art-step { display: grid; justify-items: center; gap: .35rem; }
.flow-arrow, .cipher-arrow > span { color: var(--cream); font: 700 1.2rem/1 system-ui, sans-serif; }

.hidden-coin,
.signed-coin,
.bank-stamp,
.exchange-stamp {
  display: grid;
  place-items: center;
  inline-size: 2.3rem;
  block-size: 2.3rem;
  border-radius: 50%;
}

.hidden-coin {
  display: flex;
  justify-content: center;
  gap: .12rem;
  border: 1px dashed var(--rose);
  background: repeating-linear-gradient(135deg, #966581 0 2px, #653e5c 2px 5px);
}

.hidden-coin i { inline-size: .2rem; block-size: .2rem; border-radius: 50%; background: var(--paper); }
.bank-stamp, .exchange-stamp { border: 1px solid var(--rose); color: var(--paper); background: #714266; font-size: 1.15rem; }
.signed-coin { border: 3px double #71422d; background: var(--cream); color: #563421; font-size: 1.1rem; }

.time-slip {
  display: grid;
  justify-items: start;
  gap: .17rem;
  padding: .35rem .3rem;
  border-radius: .15rem .55rem .15rem .15rem;
  background: var(--paper);
  color: var(--plum);
  box-shadow: .12rem .15rem var(--rose);
}
.time-slip i { inline-size: 1.45rem; block-size: 1px; background: #a78393; }
.time-slip i + i { inline-size: .95rem; }
.time-slip small {
  padding: .1rem .18rem;
  border: 1px solid #88486f;
  border-radius: .12rem;
  color: #6c3156;
  font: 700 .58rem/1.05 ui-monospace, monospace;
}

.envelope {
  display: block;
  inline-size: 3.25rem;
  block-size: 1.95rem;
  border-radius: .25rem;
  background: linear-gradient(145deg, transparent 49%, #9c6086 50%, transparent 52%) 0 0 / 50% 75% no-repeat,
    linear-gradient(35deg, transparent 49%, #9c6086 50%, transparent 52%) 100% 0 / 50% 75% no-repeat, var(--paper);
}
.cipher-arrow { display: grid; gap: .17rem; color: var(--muted); }
.cipher-text {
  padding: .28rem .4rem;
  border: 1px solid #bb8baa;
  border-radius: .2rem;
  color: var(--cream);
  font: 700 .72rem/1.1 ui-monospace, monospace;
}

.ledger-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 2.55rem));
  justify-content: center;
  gap: .4rem .55rem;
}
.account-sheet {
  display: grid;
  padding: .24rem .25rem;
  border-radius: .2rem .5rem .2rem .2rem;
  border-inline-start: .2rem solid #bb8baa;
  background: var(--paper);
  color: var(--plum);
  font: 700 .7rem/1.2 ui-monospace, monospace;
}
.account-sheet i { border-block-start: 2px solid #9c6086; margin-block-end: .12rem; }
.ledger-label { grid-column: 1 / -1; }

.hash-guesses { display: flex; align-items: center; gap: .12rem; }
.hash-guesses i, .hash-match {
  padding: .32rem .18rem;
  border: 1px solid #b682a7;
  border-radius: .2rem;
  color: var(--muted);
  font: 700 .68rem/1 ui-monospace, monospace;
}
.hash-guesses i { text-decoration: line-through; }
.hash-match { background: var(--cream); color: #553727; border-color: var(--cream); padding-inline: .35rem; }
.hash-match b { text-decoration: underline; text-underline-offset: .15rem; }

.proof-ticket {
  display: grid;
  place-items: center;
  inline-size: 2.65rem;
  min-block-size: 1.85rem;
  border-inline: .28rem dotted var(--plum);
  border-radius: .26rem;
  background: var(--cream);
  color: #553727;
  font: 800 1.05rem/1 ui-monospace, monospace;
}
.spent-ticket { background: var(--muted); text-decoration: line-through 2px #8d335f; }

.gold-proof {
  display: grid;
  justify-items: center;
  gap: .2rem;
}
.gold-proof i {
  display: block;
  inline-size: 1.45rem;
  block-size: .85rem;
  border-radius: .15rem;
  background: linear-gradient(155deg, #ffe5ac 40%, #efb772 41% 72%, #bf784c 73%);
  box-shadow: 0 .12rem #29192b;
}
.gold-proof small { color: var(--muted); }
</style>
