<script setup>
useHead({ title: 'Trade with people you know' })

const endpoint = '/api/member/trade'
const wallet = useRuntimeConfig().public.reviewWallet
const groups = ref([])
const groupId = ref('')
const group = computed(() => groups.value.find(({ id }) => id === groupId.value))
const loading = ref(true)
const signedIn = ref(false)
const busy = ref(false)
const error = ref('')
const message = ref('')
const name = ref('')
const invite = ref('')
const listing = reactive({ kind: 'offer', title: '', details: '', price: '' })
const notes = reactive({})

watch(groupId, () => {
  Object.assign(listing, { kind: 'offer', title: '', details: '', price: '' })
  for (const key of Object.keys(notes)) delete notes[key]
})

function updateGroups(value) {
  groups.value = value
  if (!groups.value.some(({ id }) => id === groupId.value)) groupId.value = groups.value[0]?.id ?? ''
}

onMounted(async () => {
  try {
    updateGroups(await $fetch(endpoint))
    signedIn.value = true
  } catch (failure) {
    if (failure.statusCode !== 401) error.value = 'The trade pilot could not be opened. Reload to try again.'
  } finally {
    loading.value = false
  }
})

async function change(input, confirmation) {
  if (busy.value) return false
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    updateGroups(await $fetch(endpoint, { method: 'POST', body: input }))
    message.value = confirmation
    return true
  } catch (failure) {
    if (failure.statusCode === 401) signedIn.value = false
    error.value = failure.data?.error ?? 'The change could not be saved.'
    return false
  } finally {
    busy.value = false
  }
}

async function createGroup() {
  const previous = new Set(groups.value.map(({ id }) => id))
  if (await change({ action: 'create', name: name.value }, 'Group created. Share the invitation code with someone you’d like to trade with.')) {
    groupId.value = groups.value.find(({ id }) => !previous.has(id))?.id ?? groupId.value
    name.value = ''
  }
}

async function joinGroup() {
  const previous = new Set(groups.value.map(({ id }) => id))
  if (await change({ action: 'join', invite: invite.value.trim() }, 'You joined the group.')) {
    groupId.value = groups.value.find(({ id }) => !previous.has(id))?.id ?? groupId.value
    invite.value = ''
  }
}

async function post() {
  if (await change({ action: 'post', circleId: groupId.value, ...listing }, 'Your listing is visible in this group.')) {
    Object.assign(listing, { kind: 'offer', title: '', details: '', price: '' })
  }
}

async function sendNote(item, response) {
  const key = response?.id ?? item.id
  const input = { action: 'respond', circleId: groupId.value, listingId: item.id, note: notes[key] }
  if (response) Object.assign(input, { action: 'reply', responseId: response.id })
  if (await change(input, response ? 'Reply sent.' : 'Interest sent. Check here for a reply.')) notes[key] = ''
}

function displayPrice(price) {
  return price.replace(/0+$/, '').replace(/\.$/, '')
}

function remove(item) {
  if (window.confirm('Remove this listing and its private replies?')) {
    return change({ action: 'hide', circleId: groupId.value, listingId: item.id }, 'Listing removed from this group.')
  }
}
</script>

<template>
  <main id="content" class="article trade">
    <p><NuxtLink to="/review/account/">Member account</NuxtLink></p>
    <h1>Trade with people you know</h1>
    <p>Offer something you can make or do, or ask for something you need. Only members of your invited group can see its listings.</p>
    <p class="pilot">Private pilot · Test XPI only. Arrange a trade here and use Vase separately for any test payment. This pilot offers no cash withdrawal.</p>
    <p v-if="wallet"><a :href="wallet">Open Vase on private regtest</a></p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="loading">Opening the trade pilot…</p>
    <p v-else-if="!signedIn"><NuxtLink class="button" to="/review/account/">Open your member account to join or post</NuxtLink></p>
    <template v-else>
      <p>To join an existing group, ask a host for its invitation code.</p>
      <form class="trade-form" @submit.prevent="joinGroup">
        <label>Invitation code <input v-model="invite" spellcheck="false" maxlength="96" required :disabled="busy"></label>
        <button type="submit" :disabled="busy">Join a group</button>
      </form>
      <details>
        <summary>Start a group</summary>
        <form class="trade-form" @submit.prevent="createGroup">
          <label>Group name <input v-model="name" maxlength="80" required :disabled="busy"></label>
          <button type="submit" :disabled="busy">Create group</button>
        </form>
      </details>

      <template v-if="group">
        <label v-if="groups.length > 1">Trade group
          <select v-model="groupId" :disabled="busy"><option v-for="entry in groups" :key="entry.id" :value="entry.id">{{ entry.name }}</option></select>
        </label>
        <h2>{{ group.name }}</h2>
        <p v-if="group.paused">The host has paused new listings and replies.</p>
        <details v-if="group.role === 'owner'">
          <summary>Manage invitations and listings</summary>
          <label>Code to share <input :value="group.invite" readonly></label>
          <div class="controls">
            <button type="button" :disabled="busy" @click="change({ action: 'rotate', circleId: groupId }, 'Invitation code replaced.')">Replace code</button>
            <button type="button" :disabled="busy" @click="change({ action: 'pause', circleId: groupId, paused: !group.paused }, group.paused ? 'Trading resumed.' : 'Trading paused.')">
              {{ group.paused ? 'Resume trading' : 'Pause trading' }}
            </button>
          </div>
        </details>
        <details v-if="!group.paused">
          <summary>Post an offer or request</summary>
          <form class="trade-form" @submit.prevent="post">
            <label>Listing type
              <select v-model="listing.kind"><option value="offer">I’m offering</option><option value="wanted">I’m looking for</option></select>
            </label>
            <label>What is it? <input v-model="listing.title" maxlength="120" required></label>
            <label>Details <textarea v-model="listing.details" maxlength="1000" rows="3" required /></label>
            <label>Price in test XPI (optional) <input v-model="listing.price" inputmode="decimal" maxlength="24"></label>
            <button type="submit" :disabled="busy">Post listing</button>
          </form>
        </details>
        <p v-if="!group.listings.length">No listings yet.</p>
        <article v-for="item in group.listings" :key="item.id" class="listing">
          <p>{{ item.kind === 'offer' ? 'Offering' : 'Looking for' }} <span v-if="item.price">· {{ displayPrice(item.price) }} test XPI</span></p>
          <h3>{{ item.title }}</h3>
          <p class="user-text">{{ item.details }}</p>
          <button v-if="item.mine || group.role === 'owner'" type="button" :disabled="busy" @click="remove(item)">
            Remove listing
          </button>
          <section v-for="response in item.responses" :key="response.id" class="reply" aria-label="Private reply">
            <p class="user-text">{{ response.mine ? 'You wrote: ' : 'A member wrote: ' }}{{ response.note }}</p>
            <p v-if="response.reply" class="user-text">{{ item.mine ? 'Your reply: ' : 'Their reply: ' }}{{ response.reply }}</p>
            <form v-if="item.mine && !group.paused" class="trade-form" @submit.prevent="sendNote(item, response)">
              <label>Private reply <textarea v-model="notes[response.id]" maxlength="500" rows="2" required /></label>
              <button type="submit" :disabled="busy">Reply privately</button>
            </form>
          </section>
          <details v-if="!item.mine && !item.responses.length && !group.paused">
            <summary>Express interest</summary>
            <form class="trade-form" @submit.prevent="sendNote(item)">
              <label>Message to the person who posted <textarea v-model="notes[item.id]" maxlength="500" rows="2" required /></label>
              <button type="submit" :disabled="busy">Send interest</button>
            </form>
          </details>
        </article>
      </template>
    </template>
  </main>
</template>

<style scoped>
.trade { overflow-wrap: anywhere; }
.pilot { color: #655466; }
.trade-form, label { display: grid; gap: .4rem; max-inline-size: 36rem; }
.trade-form { grid-template-columns: minmax(0, 1fr); gap: .7rem; margin-block: 1rem; }
input, textarea, select, button, summary { box-sizing: border-box; font: inherit; min-block-size: 44px; }
input, textarea, select { min-inline-size: 0; width: 100%; padding: .45rem; }
button { justify-self: start; padding: .45rem .7rem; overflow-wrap: anywhere; }
summary { padding-block: .55rem; cursor: pointer; }
.controls { display: flex; flex-wrap: wrap; gap: .7rem; margin-block: .75rem; }
.listing { margin-block: 1.4rem; padding-block-start: .7rem; border-block-start: 1px solid #b4a3b1; }
.listing > h3, .listing > p { margin-block: .4rem; }
.reply { border-inline-start: .2rem solid #b4a3b1; margin-block: .7rem; padding-inline-start: .7rem; }
.user-text { white-space: pre-wrap; }
</style>
