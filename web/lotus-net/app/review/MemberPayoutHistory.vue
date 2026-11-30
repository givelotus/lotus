<script setup>
const props = defineProps({ receipt: String, testnet: Boolean, fetchPage: { type: Function, required: true } })
const explorer = useRuntimeConfig().public.memberPoolExplorer
const heading = ref(null)
const pageLabel = ref(null)
const errorAlert = ref(null)
const history = ref(null)
const pageCursors = ref([null])
const busy = ref(true)
const error = ref('')
let request

function formatXpi(atoms, units) {
  const value = BigInt(atoms)
  const divisor = BigInt(units)
  const fraction = (value % divisor).toString().padStart(units.length - 1, '0').replace(/0+$/, '')
  return (value / divisor).toString() + (fraction ? '.' + fraction : '')
}

function maturityLabel(blocks) {
  if (blocks == null) return 'Spend timing unknown'
  if (blocks === 0) return 'Block wait complete. Check your available balance in Vase.'
  return 'Wait ' + blocks + ' more ' + (blocks === 1 ? 'block' : 'blocks') + ' before spending'
}

async function load(cursors = [null], moveFocus = false) {
  const cursor = cursors.at(-1)
  const trigger = moveFocus ? document.activeElement : null
  request?.abort()
  const controller = new AbortController()
  request = controller
  busy.value = true
  error.value = ''
  try {
    const page = await props.fetchPage('/api/member/mining/payouts', {
      query: cursor ? { cursor } : undefined,
      signal: controller.signal,
      retry: cursor ? 0 : 1,
      retryDelay: 180,
    })
    if (!controller.signal.aborted) {
      history.value = page
      pageCursors.value = cursors
    }
  } catch (failure) {
    if (!controller.signal.aborted) {
      history.value = null
      pageCursors.value = [null]
      error.value = failure.data?.error || 'Payout history could not be loaded.'
    }
  } finally {
    if (!controller.signal.aborted) {
      busy.value = false
      if (moveFocus) {
        await nextTick()
        if (!controller.signal.aborted && (document.activeElement === document.body || document.activeElement === trigger)) {
          const target = errorAlert.value ?? (moveFocus === 'page' ? pageLabel.value : null) ?? heading.value
          target?.focus()
        }
      }
    }
  }
}

onMounted(() => load())
watch(() => props.receipt, (receipt) => { if (receipt) void load() })
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <section class="payout-history" aria-labelledby="payout-history-heading">
    <h3 id="payout-history-heading" ref="heading" tabindex="-1">Mining payouts</h3>
    <p v-if="error" ref="errorAlert" role="alert" tabindex="-1">{{ error }}</p>
    <button type="button" :disabled="busy" @click="load([null], true)">Refresh payouts</button>
    <p v-if="busy" role="status">Checking confirmed blocks…</p>
    <template v-else-if="history">
      <nav v-if="pageCursors.length > 1 || history.nextCursor" class="payout-pages" aria-label="Payout pages">
        <p ref="pageLabel" tabindex="-1">Page {{ pageCursors.length }}</p>
        <button v-if="pageCursors.length > 1" type="button"
          @click="load(pageCursors.slice(0, -1), 'page')">Previous page</button>
        <button v-if="history.nextCursor" type="button"
          @click="load([...pageCursors, history.nextCursor], 'page')">Next page</button>
      </nav>
      <p>See rewards sent to your linked address, including from blocks other people mine. Rewards may already have been spent.</p>
      <p v-if="testnet">For your available balance, open the wallet that owns this address. The Vase status preview only shows network status.</p>
      <p v-else>Check Vase for your available balance.</p>
      <p v-if="history.payouts.length === 0">No rewards on this page.</p>
      <ul v-else>
        <li v-for="reward in history.payouts" :key="reward.txid + ':' + reward.output">
          <strong>{{ formatXpi(reward.atoms, history.atomicUnitsPerCoin) }} test XPI</strong>
          <span>Block {{ reward.height }} · output {{ reward.output }}</span>
          <span>{{ maturityLabel(reward.blocksToMaturity) }}</span>
          <a v-if="explorer" :href="explorer + '/#/outputs/' + reward.txid + '/' + reward.output"
            :aria-label="'View reward at block ' + reward.height + ', output ' + reward.output + ' in explorer'"
            target="_blank" rel="noopener noreferrer">View reward output in explorer</a>
        </li>
      </ul>
      <p role="status">Checked through block {{ history.throughHeight }}.</p>
    </template>
  </section>
</template>

<style scoped>
.payout-history { margin-block-start: 1.5rem; }
ul { padding-inline-start: 1.2rem; }
li { padding-block: .35rem; }
li > * { display: block; }
.payout-pages { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; margin-block-start: .75rem; }
.payout-pages p { margin: 0; flex-basis: 100%; }
button {
  min-block-size: 44px;
  padding: .6rem .9rem;
  font: inherit;
  border: 1px solid #54244e;
  border-radius: .4rem;
  color: #54244e;
  background: transparent;
}
button:disabled { opacity: .6; }
</style>
