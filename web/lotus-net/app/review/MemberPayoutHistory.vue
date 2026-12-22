<script setup>
import { useI18n } from 'vue-i18n'
// testCoins names the amounts "test XPI". Without it the caller is a testnet
// or private review panel, as before. explorerBase is the Explorer of the
// network the payouts are on.
const props = defineProps({ receipt: String, testnet: Boolean, testCoins: { type: Boolean, default: true }, explorerBase: String, fetchPage: { type: Function, required: true } })
const { t } = useI18n({ useScope: 'global' })
const configuredExplorer = useRuntimeConfig().public.memberPoolExplorer
const explorer = computed(() => configuredExplorer && (props.explorerBase || configuredExplorer))
const headingId = useId()
const history = ref(null)
const pageCursors = ref([null])
const loading = ref(false)
const error = ref('')
let request
let receiptPending = false

function formatXpi(atoms, units) {
  const value = BigInt(atoms)
  const divisor = BigInt(units)
  const fraction = (value % divisor).toString().padStart(units.length - 1, '0').replace(/0+$/, '')
  return (value / divisor).toString() + (fraction ? '.' + fraction : '')
}

function maturityLabel(blocks) {
  if (blocks === null || blocks === undefined) return 'Spend timing unknown'
  if (blocks === 0) return 'Block wait complete'
  return 'Wait ' + blocks + ' more ' + (blocks === 1 ? 'block' : 'blocks') + ' before spending'
}

async function load(cursors = [null], fromReceipt = false) {
  if (loading.value) return
  request?.abort()
  const controller = new AbortController()
  request = controller
  if (!fromReceipt) {
    loading.value = true
    error.value = ''
  }
  const cursor = cursors.at(-1)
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
      error.value = ''
    }
  } catch (failure) {
    if (!controller.signal.aborted && !fromReceipt) {
      error.value = failure.data?.error || 'Payout history could not be loaded.'
    }
  } finally {
    if (!controller.signal.aborted) {
      request = null
      loading.value = false
      if (receiptPending) {
        receiptPending = false
        refreshForReceipt()
      }
    }
  }
}

function refreshForReceipt() {
  if (pageCursors.value.length !== 1) return
  if (request) {
    receiptPending = true
  } else {
    void load([null], true)
  }
}

function previousPage() {
  if (pageCursors.value.length > 1) void load(pageCursors.value.slice(0, -1))
}

function nextPage() {
  if (history.value?.nextCursor) void load([...pageCursors.value, history.value.nextCursor])
}

onMounted(() => load())
watch(() => props.receipt, (receipt) => { if (receipt) refreshForReceipt() })
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <section class="payout-history" :aria-labelledby="headingId">
    <div class="payout-header">
      <h3 :id="headingId">Mining payouts</h3>
      <button type="button" :aria-disabled="loading" @click="load()">Refresh payouts</button>
    </div>
    <p v-if="testnet" class="payout-description">Check the wallet that owns this address for your available balance. Vase only shows network status for this testnet.</p>
    <p v-else class="payout-description">Rewards sent to your linked address. Check Vase for your current balance.</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="!history && loading" role="status">Checking confirmed blocks…</p>
    <template v-else-if="history">
      <p v-if="history.payouts.length === 0">No rewards on this page.</p>
      <table v-else role="table" :aria-labelledby="headingId">
        <thead role="rowgroup">
          <tr role="row"><th role="columnheader" scope="col">Reward</th><th role="columnheader" scope="col">Block</th></tr>
        </thead>
        <tbody role="rowgroup">
          <tr role="row" v-for="reward in history.payouts" :key="reward.txid + ':' + reward.output">
            <td role="cell">
              <strong>{{ formatXpi(reward.atoms, history.atomicUnitsPerCoin) }} {{ testCoins ? t('citizenProfilePage.testXpiUnit') : 'XPI' }}</strong>
              <span class="payout-detail">{{ maturityLabel(reward.blocksToMaturity) }}</span>
            </td>
            <td role="cell">
              <a v-if="explorer" :href="explorer + '/#/outputs/' + reward.txid + '/' + reward.output"
                :aria-label="'View reward at block ' + reward.height + ', output ' + reward.output + ' in Explorer'"
                target="_blank" rel="noopener noreferrer">Block {{ reward.height }}</a>
              <span v-else>Block {{ reward.height }}</span>
              <span class="payout-detail">Output {{ reward.output }}</span>
            </td>
          </tr>
        </tbody>
      </table>
      <nav class="payout-pages" aria-label="Payout pages">
        <p>Page {{ pageCursors.length }}</p>
        <button type="button" :aria-disabled="loading || pageCursors.length === 1" @click="previousPage">Previous page</button>
        <button type="button" :aria-disabled="loading || !history.nextCursor" @click="nextPage">Next page</button>
      </nav>
      <p class="payout-check">Checked through block {{ history.throughHeight }}.</p>
    </template>
  </section>
</template>

<style scoped>
.payout-history { margin-block-start: 1.5rem; min-inline-size: 0; container: payout-history / inline-size; }
.payout-header { display: flex; flex-wrap: wrap; gap: .65rem; align-items: center; justify-content: space-between; }
.payout-header h3 { margin: 0; }
.payout-description, .payout-check, .payout-detail { color: #5f5260; font-size: .875em; }
.payout-description { margin-block: .6rem .9rem; }
.payout-check { margin-block: .5rem 0; }
table { inline-size: 100%; table-layout: fixed; border-collapse: collapse; border-block: 1px solid #e6dbe7; }
th, td { padding: .55rem .65rem; text-align: start; vertical-align: top; overflow-wrap: anywhere; }
th:last-child { inline-size: 36%; }
thead { background: #f5eff6; }
tbody tr + tr { border-block-start: 1px solid #e6dbe7; }
.payout-detail { display: block; margin-block-start: .14rem; }
.payout-pages {
  display: flex;
  flex-wrap: wrap;
  gap: .5rem;
  align-items: center;
  justify-content: flex-end;
  margin: .65rem 0 0;
}
.payout-pages p { margin: 0 auto 0 0; }
button {
  min-block-size: 44px;
  padding: .55rem .8rem;
  font: inherit;
  border: 1px solid #54244e;
  border-radius: .4rem;
  color: #54244e;
  background: transparent;
}
button[aria-disabled="true"] { opacity: .55; cursor: default; }
@container payout-history (max-width: 18em) {
  table, tbody, tr, td { display: block; }
  thead { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); }
  th, td { padding: .3em; }
  td + td { padding-block-start: 0; }
}
</style>
