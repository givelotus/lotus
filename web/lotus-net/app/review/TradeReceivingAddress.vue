<script setup>
import CompactAddress from '../../../../wallets/vase-web/src/CompactAddress.vue'

const props = defineProps({ address: { type: String, required: true } })
const details = ref(null)
const fullAddress = ref(null)
const notice = ref('')

async function copyAddress() {
  try {
    await navigator.clipboard.writeText(props.address)
    notice.value = 'Receiving address copied.'
  } catch {
    if (!details.value || !fullAddress.value) return
    details.value.open = true
    fullAddress.value.focus()
    fullAddress.value.select()
    notice.value = 'Select and copy the full receiving address.'
  }
}
function clearNoticeOnClose(event) {
  if (!event.target.open) notice.value = ''
}
</script>

<template>
  <section class="receiving-address" aria-label="Seller’s Vase receiving address">
    <p>Seller’s Vase receiving address</p>
    <CompactAddress :address="address" :leading-chars="6" />
    <button type="button" @click="copyAddress">Copy receiving address</button>
    <details ref="details" @toggle="clearNoticeOnClose">
      <summary>Full receiving address</summary>
      <textarea ref="fullAddress" :value="address" aria-label="Full receiving address" readonly rows="5"></textarea>
    </details>
    <p class="copy-status" role="status">{{ notice }}</p>
  </section>
</template>

<style scoped>
.receiving-address { min-inline-size: 0; }
.receiving-address > p { margin: .5rem 0 .25rem; }
.receiving-address button {
  min-block-size: 44px;
  padding: .45rem .7rem;
  margin-block-start: .6rem;
  font: inherit;
}
.receiving-address summary { padding-block: .55rem; cursor: pointer; }
.receiving-address textarea {
  box-sizing: border-box;
  display: block;
  width: 100%;
  padding: .45rem;
  resize: none;
  font: .8rem/1.5 ui-monospace, monospace;
  overflow-wrap: anywhere;
}
.receiving-address .copy-status:empty { margin: 0; }
</style>
