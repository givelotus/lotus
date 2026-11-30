<script setup>
import TradeReceivingAddress from './TradeReceivingAddress.vue'
import { parseLiveAmount } from '../../../../wallets/vase-web/src/live-amount.js'
import { tradeInvitationFromHash } from './trade-invitation.js'

useHead({ title: 'Trade with people you know' })

const endpoint = '/api/member/trade'
const route = useRoute()
const config = useRuntimeConfig().public
const wallet = config.reviewTradeWallet || config.reviewWallet
const walletPayments = wallet ? wallet + '#payments' : ''
const groups = ref([])
const groupId = ref('')
const groupHeading = ref(null)
const group = computed(() => groups.value.find(({ id }) => id === groupId.value))
const listingFilter = ref('all')
const visibleListings = computed(() => {
  const listings = group.value?.listings ?? []
  if (listingFilter.value === 'all') return listings
  if (listingFilter.value === 'conversations') return listings.filter(item => item.responses.length > 0)
  return listings.filter(item => item.kind === listingFilter.value)
})
const listingCount = computed(() => {
  const count = visibleListings.value.length
  if (listingFilter.value === 'conversations' && count === 0) return 'No conversations in this group yet.'
  return count ? count + (count === 1 ? ' listing shown.' : ' listings shown.') : 'No listings match this filter.'
})
const loading = ref(true)
const signedIn = ref(false)
const busy = ref(false)
const error = ref('')
const pageError = ref(null)
const listingError = ref(null)
const message = ref('')
const refreshNotice = ref('')
const name = ref('')
const invite = ref('')
const inviteFromLink = computed(() => tradeInvitationFromHash(route.hash))
const invitationUrl = ref(null)
const siteOrigin = ref('')
const inviteCopied = ref('')
const listing = reactive({ kind: 'offer', title: '', details: '', price: '' })
const notes = reactive({})
const paymentAddresses = reactive({})
const paymentReferences = reactive({})
const reportReasons = {
  misleading: 'Misleading offer or payment request',
  'private-info': 'Shares private information',
  spam: 'Spam',
  other: 'Something else',
}
const reportStatus = {
  open: 'Waiting for the host to review',
  kept: 'The host kept the listing up when they reviewed this report',
  removed: 'The listing was removed',
}
const selectedReasons = reactive({})
const reportedListings = computed(() => new Set(group.value?.myReports?.map(report => report.listingId)))

watch(groupId, () => {
  listingFilter.value = 'all'
  listingError.value = null
  refreshNotice.value = ''
  Object.assign(listing, { kind: 'offer', title: '', details: '', price: '' })
  for (const key of Object.keys(notes)) delete notes[key]
  for (const key of Object.keys(paymentAddresses)) delete paymentAddresses[key]
  for (const key of Object.keys(paymentReferences)) delete paymentReferences[key]
  for (const key of Object.keys(selectedReasons)) delete selectedReasons[key]
})

function updateGroups(value) {
  groups.value = value
  if (!groups.value.some(({ id }) => id === groupId.value)) groupId.value = groups.value[0]?.id ?? ''
}

function focusPageError() {
  pageError.value?.focus({ preventScroll: true })
  pageError.value?.scrollIntoView({ block: 'center', behavior: 'instant' })
}

async function focusActionError(control) {
  await nextTick()
  if (document.activeElement === control || document.activeElement === document.body) focusPageError()
}

async function refreshTrade(event) {
  if (busy.value) return
  const button = event.currentTarget
  const previousGroup = groupId.value
  busy.value = true
  error.value = ''
  refreshNotice.value = 'Checking for replies…'
  try {
    updateGroups(await $fetch(endpoint, { cache: 'no-store', retry: 0 }))
    if (previousGroup !== groupId.value) {
      error.value = 'You no longer have access to that trade group.'
      await nextTick()
      if (document.activeElement === button || document.activeElement === document.body) focusPageError()
      return
    }
    refreshNotice.value = 'Trade group refreshed.'
  } catch (failure) {
    if (failure.statusCode !== 401) {
      refreshNotice.value = 'Could not check for replies. Try again.'
      return
    }
    error.value = failure.data?.error ?? 'Sign in with a verified email first.'
    signedIn.value = false
    updateGroups([])
    await nextTick()
    if (document.activeElement === document.body) focusPageError()
  } finally {
    busy.value = false
  }
}

watch(inviteFromLink, code => {
  invite.value = code
}, { immediate: true })
watch(() => group.value?.invite, () => { inviteCopied.value = '' })

onMounted(async () => {
  siteOrigin.value = location.origin
  try {
    updateGroups(await $fetch(endpoint))
    signedIn.value = true
  } catch (failure) {
    if (failure.statusCode !== 401) error.value = 'The trade pilot could not be opened. Reload to try again.'
  } finally {
    loading.value = false
  }
})

async function change(input, confirmation, onFailure) {
  if (busy.value) return false
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    const result = await $fetch(endpoint, { method: 'POST', body: input })
    updateGroups(result.groups ?? result)
    if (result.joinedGroupId) groupId.value = result.joinedGroupId
    message.value = confirmation
    return true
  } catch (failure) {
    const explanation = failure.data?.error ?? 'The change could not be saved.'
    if (failure.statusCode === 401) {
      error.value = explanation
      signedIn.value = false
    } else if (onFailure) onFailure(explanation)
    else error.value = explanation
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

async function joinGroup(event) {
  const form = event.currentTarget
  if (await change({ action: 'join', invite: invite.value.trim(), returnJoinedGroup: true }, 'Trade group opened.')) {
    invite.value = ''
    if (inviteFromLink.value) {
      await navigateTo({ path: route.path, query: route.query, hash: '#trade-group-heading' }, { replace: true })
      await nextTick()
      if (document.activeElement === document.body || form.contains(document.activeElement)) {
        groupHeading.value?.focus({ preventScroll: true })
        groupHeading.value?.scrollIntoView({ block: 'center', behavior: 'instant' })
      }
    }
  }
}

async function copyInvitationLink() {
  const field = invitationUrl.value
  try {
    await navigator.clipboard.writeText(field.value)
    inviteCopied.value = 'Invitation link copied.'
  } catch {
    field.focus()
    field.select()
    inviteCopied.value = 'Copy the selected link from the field.'
  }
}

async function post() {
  if (await change({ action: 'post', circleId: groupId.value, ...listing }, 'Your listing is visible in this group.')) {
    if (listingFilter.value !== 'all' && listingFilter.value !== listing.kind) listingFilter.value = 'all'
    Object.assign(listing, { kind: 'offer', title: '', details: '', price: '' })
  }
}

async function toggleListing(event, item) {
  const button = event.currentTarget
  const hadFocus = document.activeElement === button
  const closed = !item.closed
  if (closed && !window.confirm('Close this listing? Its replies will stay. Any shared payment addresses will be removed from the listing.')) return
  listingError.value = null
  const saved = await change({ action: 'set-listing-closed', circleId: groupId.value, listingId: item.id, closed },
    closed ? 'Listing closed. Its replies are still here.' : 'Listing reopened. Share a payment address again if needed.',
    explanation => { listingError.value = { id: item.id, explanation } })
  if (saved && closed) {
    for (const response of item.responses) delete paymentAddresses[response.id]
  }
  await nextTick()
  if (!hadFocus || (document.activeElement !== button && document.activeElement !== document.body)) return
  if (!signedIn.value) {
    focusPageError()
    return
  }
  const target = !saved && button.isConnected ? button : document.getElementById('listing-' + item.id)
  target?.focus({ preventScroll: true })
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

function vaseAcceptsPrice(price) {
  try {
    parseLiveAmount(price)
    return true
  } catch {
    return false
  }
}

function sellsItem(item, response) {
  return item.kind === 'offer' ? item.mine : response.mine
}

async function shareAddress(event, item, response, address) {
  if (busy.value) return
  const control = event.currentTarget.contains(document.activeElement) ? document.activeElement : event.currentTarget
  const saved = await change({ action: 'receiving-address', circleId: groupId.value, listingId: item.id, responseId: response.id,
    addressEpoch: response.addressEpoch ?? 0, address },
    address ? 'Receiving address shared with the buyer.' : 'Receiving address removed from this reply.')
  if (saved) delete paymentAddresses[response.id]
  else await focusActionError(control)
}

function referenceDraft(response) {
  const draft = paymentReferences[response.id]
  return draft && draft.version === response.paymentVersion ? draft.value : (response.transactionId ?? '')
}

async function sharePaymentReference(event, item, response, transactionId) {
  if (busy.value) return
  const form = event.currentTarget.closest('form')
  const control = form?.contains(document.activeElement) ? document.activeElement : event.currentTarget
  const saved = await change({
    action: 'payment-reference', circleId: groupId.value, listingId: item.id, responseId: response.id,
    paymentVersion: response.paymentVersion, transactionId,
  }, transactionId ? 'Transaction ID shared with the seller.' : 'Transaction ID removed from this reply.')
  if (!saved) return await focusActionError(control)
  delete paymentReferences[response.id]
  if (transactionId !== null) return
  await nextTick()
  if (document.activeElement === control || document.activeElement === document.body) form?.querySelector('input')?.focus()
}

async function changeMemberAccess(event, member) {
  if (busy.value) return
  const button = event.currentTarget
  const suspended = !member.suspended
  if (suspended && !window.confirm('Suspend this member? Their listings will close and shared payment addresses involving them will be removed from the board. Other participants keep their messages.')) return
  const saved = await change({ action: 'set-member-suspended', circleId: groupId.value, memberRef: member.memberRef, suspended },
    suspended ? 'Member suspended.' : 'Member access restored. Their old listings stay closed.')
  if (saved && suspended) {
    for (const listing of group.value.listings) {
      for (const response of listing.responses) {
        if (response.responderRef === member.memberRef || listing.authorRef === member.memberRef) {
          delete paymentAddresses[response.id]
        }
      }
    }
  }
  if (!saved) await focusActionError(button)
}

function reportReference(report) {
  return report.id.replaceAll('-', '').slice(0, 12).toUpperCase()
}

async function sendReport(item) {
  if (await change({ action: 'report', circleId: groupId.value, listingId: item.id, reason: selectedReasons[item.id] },
    'Report sent to the group host. Check Your reports for the outcome.')) {
    const report = group.value?.myReports?.find(entry => entry.listingId === item.id)
    if (report) message.value += ' Reference ' + reportReference(report) + '.'
    delete selectedReasons[item.id]
    await nextTick()
    groupHeading.value?.focus()
  }
}

async function decideReport(report, outcome) {
  if (outcome === 'removed' && !window.confirm('Remove this listing and its private replies?')) return
  if (await change({ action: 'review-report', circleId: groupId.value, reportId: report.id, outcome },
    outcome === 'removed' ? 'Reported listing removed.' : 'Report reviewed. The listing stays visible.')) {
    await nextTick()
    groupHeading.value?.focus()
  }
}

async function openReportedListing(event, id) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  if (visibleListings.value.some(item => item.id === id)) return
  event.preventDefault()
  listingFilter.value = 'all'
  await nextTick()
  const heading = document.getElementById('listing-' + id)
  if (heading) {
    location.hash = heading.id
    heading.focus()
  }
}

function remove(item) {
  if (window.confirm('Remove this listing and its private replies?')) {
    return change({ action: 'hide', circleId: groupId.value, listingId: item.id }, 'Listing removed from this group.')
  }
}
</script>

<template>
  <main id="content" tabindex="-1" class="article trade">
    <p><NuxtLink to="/review/account/">Member account</NuxtLink></p>
    <h1>Trade with people you know</h1>
    <p>Offer something you can make or do, or ask for something you need. Only members of your invited group can see its listings.</p>
    <p class="pilot">Private pilot · Test XPI only. Share a receiving address in a private reply and send the payment yourself in Vase. This pilot offers no cash withdrawal.</p>
    <p v-if="wallet"><a :href="wallet">Open Vase on private regtest</a></p>
    <p><NuxtLink to="/review/circulation/">See a test payment spent again</NuxtLink></p>
    <p v-if="error" ref="pageError" tabindex="-1" role="alert">{{ error }}</p>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="loading">Opening the trade pilot…</p>
    <p v-else-if="!signedIn">
      <NuxtLink v-if="inviteFromLink" class="button" :to="{ path: '/review/account/', hash: '#trade=' + inviteFromLink }">Sign in or join Lotusia to use this invitation</NuxtLink>
      <NuxtLink v-else class="button" to="/review/account/">Open your member account to join or post</NuxtLink>
    </p>
    <template v-else>
      <p v-if="inviteFromLink">This link filled in your invitation code. Choose Join a group to use it.</p>
      <p v-else>To join an existing group, ask a host for an invitation link or code.</p>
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
        <h2 id="trade-group-heading" ref="groupHeading" tabindex="-1">{{ group.name }}</h2>
        <button type="button" :aria-disabled="busy" @click="refreshTrade">Check for replies</button>
        <p class="refresh-status" role="status">{{ refreshNotice }}</p>
        <p v-if="group.paused">The host has paused new listings and replies.</p>
        <details v-if="group.role === 'owner'">
          <summary>Manage invitations and listings</summary>
          <label>Invitation link <input ref="invitationUrl" :value="siteOrigin + '/review/trade/#trade=' + group.invite" readonly></label>
          <button type="button" @click="copyInvitationLink">Copy invitation link</button>
          <p v-if="inviteCopied" role="status">{{ inviteCopied }}</p>
          <p>Share only with people you want to invite. Anyone with this link and a verified account can join.</p>
          <label>Code to share <input :value="group.invite" readonly></label>
          <div class="controls">
            <button type="button" :disabled="busy" @click="change({ action: 'rotate', circleId: groupId }, 'Invitation code replaced.')">Replace code</button>
            <button type="button" :disabled="busy" @click="change({ action: 'pause', circleId: groupId, paused: !group.paused }, group.paused ? 'Trading resumed.' : 'Trading paused.')">
              {{ group.paused ? 'Resume trading' : 'Pause trading' }}
            </button>
          </div>
        </details>
        <details v-if="group.members?.length">
          <summary>Manage group members</summary>
          <p>Match a member’s code here to the one by their listing or reply. These codes belong to this group.</p>
          <p>Suspending a member closes their listings and removes their group access. It removes payment addresses shared in conversations involving them. An address already copied can still receive payments.</p>
          <ul>
            <li v-for="member in group.members" :key="member.memberRef">
              <p>Member {{ member.memberRef }} · {{ member.suspended ? 'Suspended' : 'Active' }}</p>
              <button type="button" :aria-disabled="busy"
                :aria-label="(member.suspended ? 'Restore access for member ' : 'Suspend member ') + member.memberRef"
                @click="changeMemberAccess($event, member)">{{ member.suspended ? 'Restore access' : 'Suspend member' }}</button>
            </li>
          </ul>
        </details>
        <section v-if="group.reportsToReview?.length" aria-labelledby="report-queue-title">
          <h3 id="report-queue-title">Reports to review</h3>
          <ul>
            <li v-for="report in group.reportsToReview" :key="report.id">
              <p><strong>{{ report.title }}</strong> · {{ reportReasons[report.reason] }}</p>
              <div class="controls">
                <a :href="'#listing-' + report.listingId" @click="openReportedListing($event, report.listingId)">View listing</a>
                <button type="button" :disabled="busy" @click="decideReport(report, 'kept')">Keep listing</button>
                <button type="button" :disabled="busy" @click="decideReport(report, 'removed')">Remove reported listing</button>
              </div>
            </li>
          </ul>
        </section>
        <details v-if="group.myReports?.length">
          <summary>Your reports</summary>
          <ul>
            <li v-for="report in group.myReports" :key="report.id">
              <strong>{{ report.title ?? reportReasons[report.reason] }}</strong> · {{ reportStatus[report.status] }}
              <p>Reference {{ reportReference(report) }}</p>
            </li>
          </ul>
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
        <div v-else class="listing-filter">
          <label>Show listings
            <select v-model="listingFilter">
              <option value="all">All listings</option>
              <option value="offer">Offers</option>
              <option value="wanted">Requests</option>
              <option value="conversations">My conversations</option>
            </select>
          </label>
          <p role="status">{{ listingCount }}</p>
        </div>
        <article v-for="item in visibleListings" :key="item.id" class="listing">
          <p>{{ item.closed ? 'Closed listing' : item.kind === 'offer' ? 'Offering' : 'Looking for' }}
            <span v-if="item.price && !item.closed">· {{ displayPrice(item.price) }} test XPI</span>
          </p>
          <h3 :id="'listing-' + item.id" tabindex="-1">{{ item.title }}</h3>
          <p v-if="item.authorRef && !item.mine">Posted by Member {{ item.authorRef }}</p>
          <p class="user-text">{{ item.details }}</p>
          <div v-if="item.mine || group.role === 'owner'" class="controls">
            <button v-if="item.mine && (!item.closed || !group.paused)" type="button" :disabled="busy" @click="toggleListing($event, item)">
              {{ item.closed ? 'Reopen listing' : 'Close listing' }}
            </button>
            <button type="button" :disabled="busy" @click="remove(item)">Remove listing</button>
          </div>
          <p v-if="listingError?.id === item.id" role="alert">{{ listingError.explanation }}</p>
          <details v-if="!item.mine && !reportedListings.has(item.id)">
            <summary>Report listing</summary>
            <form class="trade-form" @submit.prevent="sendReport(item)">
              <p>The host sees the reason you choose. The report shows no name or email.</p>
              <label>Why are you reporting this?
                <select :value="selectedReasons[item.id] ?? ''"
                  @change="selectedReasons[item.id] = $event.target.value" required>
                  <option disabled value="">Choose a reason</option>
                  <option v-for="(label, value) in reportReasons" :key="value" :value="value">{{ label }}</option>
                </select>
              </label>
              <button type="submit" :disabled="busy || !selectedReasons[item.id]">Send report</button>
            </form>
          </details>
          <section v-for="response in item.responses" :key="response.id" class="reply" aria-label="Private reply">
            <p class="user-text">{{ response.mine ? 'You wrote: ' : response.responderRef ? 'Member ' + response.responderRef + ' wrote: ' : 'A member wrote: ' }}{{ response.note }}</p>
            <p v-if="response.reply" class="user-text">{{ item.mine ? 'Your reply: ' : 'Their reply: ' }}{{ response.reply }}</p>
            <p v-if="response.suspended">This member’s access is suspended.</p>
            <form v-else-if="item.mine && !item.closed && !group.paused" class="trade-form" @submit.prevent="sendNote(item, response)">
              <label>Private reply <textarea v-model="notes[response.id]" maxlength="500" rows="2" required /></label>
              <button type="submit" :disabled="busy">Reply privately</button>
            </form>
            <template v-if="!response.suspended && !item.closed && item.price && item.price !== '0.000000'">
              <p v-if="!vaseAcceptsPrice(item.price)">This price exceeds Vase’s test payment limit. Agree on a different price before paying.</p>
              <form v-else-if="sellsItem(item, response) && !group.paused" class="trade-form"
                @submit.prevent="shareAddress($event, item, response, (paymentAddresses[response.id] ?? response.receivingAddress ?? '').trim())">
                <label>Share your Vase receiving address
                  <input :value="paymentAddresses[response.id] ?? response.receivingAddress ?? ''"
                    @input="paymentAddresses[response.id] = $event.target.value" maxlength="96" spellcheck="false" autocomplete="off" required>
                </label>
                <button type="submit" :disabled="busy">Share address with buyer</button>
              </form>
              <template v-if="sellsItem(item, response) && response.receivingAddress">
                <p v-if="walletPayments && !group.paused && !response.transactionId">Ask the buyer to share the transaction ID in this reply.</p>
                <template v-if="response.transactionId">
                  <label>Transaction ID reported by the buyer
                    <textarea :value="response.transactionId" readonly rows="3" @focus="$event.target.select()"></textarea>
                  </label>
                  <p>Find this ID in Vase and check what you received before treating the sale as paid.</p>
                </template>
                <p v-if="walletPayments">If Vase is already unlocked in another tab, check Payments there.</p>
                <div class="controls">
                  <a v-if="walletPayments && response.transactionId" :href="walletPayments + '=' + response.transactionId"
                    target="_blank" rel="noopener noreferrer">Find this transaction in Vase (new tab)</a>
                  <a v-else-if="walletPayments" :href="walletPayments" target="_blank" rel="noopener noreferrer">Check for payment in Vase (new tab)</a>
                  <button type="button" :disabled="busy"
                    @click="shareAddress($event, item, response, null)">Remove shared address</button>
                </div>
              </template>
              <template v-else-if="!sellsItem(item, response) && response.receivingAddress && vaseAcceptsPrice(item.price)">
                <TradeReceivingAddress :key="response.receivingAddress" :address="response.receivingAddress"
                  :amount="displayPrice(item.price)" />
                <div class="controls">
                  <a v-if="wallet" :href="wallet" target="_blank" rel="noopener noreferrer">Open Vase to pay (new tab)</a>
                </div>
                <p>Check the address and amount in Vase before sending.</p>
                <form v-if="response.paymentVersion" class="trade-form"
                  @submit.prevent="sharePaymentReference($event, item, response, referenceDraft(response))">
                  <p>After you send the payment, copy the transaction ID from your Vase receipt and share it here.</p>
                  <label>Transaction ID from Vase
                    <input :value="referenceDraft(response)" :readonly="busy" spellcheck="false" autocomplete="off" autocapitalize="off"
                      @input="paymentReferences[response.id] = { version: response.paymentVersion, value: $event.target.value }" required>
                  </label>
                  <button type="submit" :aria-disabled="busy">Share transaction ID with seller</button>
                  <button v-if="response.transactionId" type="button" :aria-disabled="busy"
                    @click="sharePaymentReference($event, item, response, null)">Remove shared transaction ID</button>
                </form>
              </template>
            </template>
          </section>
          <details v-if="!item.mine && !item.closed && !item.responses.length && !group.paused">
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
.refresh-status:empty { margin: 0; }
.trade-form, label { display: grid; gap: .4rem; max-inline-size: 36rem; }
.trade-form { grid-template-columns: minmax(0, 1fr); gap: .7rem; margin-block: 1rem; }
input, textarea, select, button, summary { box-sizing: border-box; font: inherit; min-block-size: 44px; }
input, textarea, select { min-inline-size: 0; width: 100%; padding: .45rem; }
button { justify-self: start; padding: .45rem .7rem; overflow-wrap: anywhere; }
summary { padding-block: .55rem; cursor: pointer; }
.controls { display: flex; flex-wrap: wrap; gap: .7rem; margin-block: .75rem; }
.listing-filter { max-inline-size: 19rem; margin-block: 1.25rem; }
.listing-filter p { margin-block: .4rem 0; }
.listing { margin-block: 1.4rem; padding-block-start: .7rem; border-block-start: 1px solid #b4a3b1; }
.listing > h3, .listing > p { margin-block: .4rem; }
.reply { border-inline-start: .2rem solid #b4a3b1; margin-block: .7rem; padding-inline-start: .7rem; }
.user-text { white-space: pre-wrap; }
</style>
