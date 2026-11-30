<script setup>
useHead({ title: 'Meet up with Lotusia' })

const { localMemberPilot } = useRuntimeConfig().public
const origin = '/api/member/meetups'
const route = useRoute()
const selectedMeetup = computed(() => /^#meetup-[0-9a-f-]{36}$/.test(route.hash) ? route.hash.slice(8) : '')
const signedIn = ref(false)
const busy = ref(false)
const loading = ref(true)
const error = ref('')
const errorAlert = ref(null)
const message = ref('')
const refreshStatus = ref('')
const code = ref('')
const invited = ref(null)
let pendingInviteHash = null
const view = ref({ meetups: [], notices: [], requests: [] })
const hasUpcomingMeetup = computed(() => view.value.meetups.some(event =>
  event.status === 'scheduled' && (event.role === 'host' || event.going)))
const meetupSession = ref('')
const discovery = ref([])
const discoveryFailed = ref(false)
const discoveryReady = ref(false)
const listingTarget = computed(() => route.hash.startsWith('#listing-') ? route.hash.slice(1) : '')
const listedTargetAvailable = computed(() => discovery.value.some(event => 'listing-' + event.id === listingTarget.value))
const locationFilter = ref('')
const requestedLocation = computed(() => normalizeLocation(locationFilter.value).trim())
const matchingMeetups = computed(() => requestedLocation.value
  ? discovery.value.filter(event => normalizeLocation(event.city).includes(requestedLocation.value))
  : discovery.value)
const filterStatus = computed(() => {
  const count = matchingMeetups.value.length
  if (!requestedLocation.value) return count + (count === 1 ? ' upcoming meetup.' : ' upcoming meetups.')
  if (!count) return 'No meetups match this location.'
  return count + (count === 1 ? ' meetup matches.' : ' meetups match.')
})
const cities = reactive({})
const requestNotes = reactive({})
const hostingInvite = computed(() => view.value.meetups.some((event) => event.role === 'host' && event.invite === code.value))
const editId = ref('')
const editTime = ref('')
const editRevision = ref(0)
const draft = reactive({ title: '', host: '', time: '', venue: '' })
const zone = ref('')

function normalizeLocation(value) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
}

function dateLabel(event) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'full', timeStyle: 'short', timeZone: event.zone,
  }).format(new Date(event.starts)) + ' (' + event.zone + ')'
}

function sharedCalendarUrl({ id, starts, title, revision }) {
  return meetupCalendarUrl({ id, starts, title, sequence: revision - 1, duration: null })
}

function listingSummary(event) {
  if (!event.city) return 'List this meetup'
  const pending = event.requests.filter(({ status }) => status === 'pending').length
  if (!pending) return 'Listing and guest requests'
  return 'Listing and guest requests · ' + pending + (pending === 1 ? ' request to review' : ' requests to review')
}

function localTime(iso, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(iso)).map(({ type, value }) => [type, value]))
  return parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute
}

async function openInvite() {
  const entered = code.value.trim()
  if (!entered || busy.value) return
  busy.value = true
  error.value = ''
  invited.value = null
  try {
    invited.value = await $fetch(origin + '/invite', { query: { invite: entered } })
    code.value = entered
  } catch (failure) {
    error.value = failure.data?.error ?? 'The invitation could not be opened.'
  } finally {
    busy.value = false
  }
}

async function readInviteHash(hash) {
  if (busy.value) {
    pendingInviteHash = hash
    return
  }
  const invite = new URLSearchParams(hash.slice(1)).get('invite')
  if (!invite) return
  code.value = invite
  await openInvite()
}

watch(() => route.hash, readInviteHash)
watch(busy, (isBusy) => {
  if (isBusy || pendingInviteHash === null) return
  const hash = pendingInviteHash
  pendingInviteHash = null
  void readInviteHash(hash)
})
watch([loading, signedIn, () => route.hash], async ([waiting, member, hash]) => {
  if (waiting || !member || (!selectedMeetup.value && hash !== '#meetup-requests')) return
  await nextTick()
  document.getElementById(selectedMeetup.value ? 'meetup-' + selectedMeetup.value : 'meetup-requests')?.focus()
})
watch([discoveryReady, listingTarget], async ([ready, target]) => {
  if (!ready || !target) return
  locationFilter.value = ''
  await nextTick()
  const heading = document.getElementById(listedTargetAvailable.value ? target : 'find-a-meetup')
  heading?.focus()
})
onMounted(async () => {
  zone.value = Intl.DateTimeFormat().resolvedOptions().timeZone
  await readInviteHash(location.hash)
  try {
    const { meetupSession: session, ...state } = await $fetch(origin)
    meetupSession.value = session ?? ''
    view.value = state
    signedIn.value = true
  } catch (failure) {
    if (failure.statusCode !== 401) error.value = 'Meetups could not be loaded. Reload to try again.'
  } finally {
    loading.value = false
  }
  await listUpcoming()
  discoveryReady.value = true
})

async function listUpcoming() {
  try {
    discovery.value = await $fetch(origin + '/discover')
    discoveryFailed.value = false
  } catch {
    discoveryFailed.value = true
  }
}

function endSession() {
  signedIn.value = false
  meetupSession.value = ''
  pendingInviteHash = null
  code.value = ''
  invited.value = null
  view.value = { meetups: [], notices: [], requests: [] }
  editId.value = ''
  editTime.value = ''
  editRevision.value = 0
  Object.assign(draft, { title: '', host: '', time: '', venue: '' })
  for (const id of Object.keys(cities)) delete cities[id]
  for (const id of Object.keys(requestNotes)) delete requestNotes[id]
}

function memberOptions() {
  const headers = meetupSession.value ? { 'x-lotus-meetup-session': meetupSession.value } : undefined
  return { headers, cache: 'no-store', retry: 0 }
}

async function showExpiredSession() {
  endSession()
  refreshStatus.value = ''
  error.value = 'Sign in again to see your meetups.'
  await nextTick()
  if (document.activeElement === document.body) {
    errorAlert.value?.focus({ preventScroll: true })
    errorAlert.value?.scrollIntoView({ block: 'center', behavior: 'instant' })
  }
}

async function checkUpdates(event) {
  if (busy.value) return
  const button = event.currentTarget
  busy.value = true
  error.value = ''
  message.value = ''
  refreshStatus.value = 'Checking for updates…'
  try {
    const updated = await $fetch(origin, memberOptions())
    if (updated.meetupSession !== meetupSession.value) {
      await showExpiredSession()
      return
    }
    const focused = document.activeElement
    view.value = updated
    await nextTick()
    if (focused && !focused.isConnected && document.activeElement === document.body) button.focus()
    await listUpcoming()
    refreshStatus.value = 'Your meetups and requests are up to date.'
  } catch (failure) {
    if (failure.statusCode !== 401) {
      refreshStatus.value = 'Could not check for updates. Try again.'
      return
    }
    await showExpiredSession()
  } finally {
    busy.value = false
  }
}

function requestFor(id) {
  return view.value.requests.find((request) => request.meetupId === id)
}

function attending(id) {
  return view.value.meetups.find((event) => event.id === id && event.going)
}

function requestStatus(request) {
  const saved = view.value.meetups.find(({ id }) => id === request.meetupId)
  return request.status === 'approved' && saved && !saved.going ? 'withdrawn' : request.status
}

async function askToJoin(event) {
  const note = requestNotes[event.id]?.trim()
  if (await change({ action: 'request', id: event.id, note: note || '' }, 'Request sent. Check your requests here for the host’s decision.')) {
    delete requestNotes[event.id]
  }
}

async function setListing(event, city) {
  if (await change({ action: 'list', id: event.id, city }, city ? 'Meetup listed under ' + city.trim() + '.' : 'Meetup removed from listings.')) {
    delete cities[event.id]
    await listUpcoming()
  }
}

async function change(command, confirmation) {
  if (busy.value) return false
  busy.value = true
  error.value = ''
  message.value = ''
  refreshStatus.value = ''
  try {
    view.value = await $fetch(origin, { ...memberOptions(), method: 'POST', body: command })
    message.value = confirmation
    return true
  } catch (failure) {
    if (failure.statusCode === 401) {
      await showExpiredSession()
      return false
    }
    if (failure.statusCode === 409) {
      try {
        view.value = await $fetch(origin, memberOptions())
      } catch (refreshError) {
        if (refreshError.statusCode === 401) {
          await showExpiredSession()
          return false
        }
      }
    }
    error.value = failure.data?.error ?? 'The change could not be saved.'
    return false
  } finally {
    busy.value = false
  }
}

function startAt(value) {
  const date = new Date(value)
  if (Number.isFinite(date.getTime()) && localTime(date.toISOString(), zone.value) === value) return date.toISOString()
  error.value = 'Choose a date and time that exists in your time zone.'
  return null
}

async function create() {
  const starts = startAt(draft.time)
  if (!starts) return
  if (await change({
    action: 'create', title: draft.title, host: draft.host,
    starts, zone: zone.value, venue: draft.venue,
  }, 'Meetup created. Share its invitation with your guests.')) {
    Object.assign(draft, { title: '', host: '', time: '', venue: '' })
  }
}

async function attend() {
  if (await change({ action: 'rsvp', invite: code.value }, 'RSVP saved. Your meetup and location are below.')) {
    invited.value = null
    code.value = ''
    history.replaceState(history.state, '', '/review/meetups/')
  }
}

async function move(event) {
  if (editRevision.value !== event.revision) {
    error.value = 'The meetup changed since you opened this form. Open Change time again to see the saved schedule.'
    return
  }
  const starts = startAt(editTime.value)
  if (!starts) return
  if (await change({ action: 'move', id: event.id, revision: editRevision.value, starts, zone: zone.value },
    'Meetup rescheduled. Guests who are going will see an update here.')) {
    editId.value = ''
    await listUpcoming()
  }
}

function openSchedule(event) {
  editId.value = event.id
  editTime.value = localTime(event.starts, zone.value)
  editRevision.value = event.revision
  error.value = ''
}

async function cancel(event) {
  if (window.confirm('Cancel this meetup? Guests who are going will see the cancellation.')) {
    if (await change({ action: 'cancel', id: event.id, revision: event.revision }, 'Meetup cancelled.')) await listUpcoming()
  }
}
</script>

<template>
  <main id="content" tabindex="-1" class="article meetups">
    <p><NuxtLink to="/review/account/">Member account</NuxtLink></p>
    <h1>Meet up with Lotusia</h1>
    <p>Find a small get-together, host one, or open an invitation. You can browse before you sign in.</p>
    <p v-if="error" ref="errorAlert" tabindex="-1" role="alert">{{ error }}</p>
    <p v-if="message" role="status">{{ message }}</p>
    <div v-if="signedIn && meetupSession" class="refresh">
      <div class="updates-actions">
        <button type="button" :aria-disabled="busy" @click="checkUpdates">Check for meetup updates</button>
        <NuxtLink to="/review/account/#meetup-inbox-title">Open meetup notifications</NuxtLink>
      </div>
      <p role="status">{{ refreshStatus }}</p>
    </div>

    <form class="meetup-form" @submit.prevent="openInvite">
      <label>Invitation code
        <input v-model="code" maxlength="96" autocomplete="off" spellcheck="false" required :disabled="busy"
          @input="invited = null">
      </label>
      <button type="submit" :disabled="busy">Open invitation</button>
    </form>
    <section v-if="invited" aria-labelledby="invitation-title" class="event">
      <h2 id="invitation-title">{{ invited.title }}</h2>
      <p>Hosted by {{ invited.host }}</p>
      <p v-if="invited.status === 'scheduled'">{{ dateLabel(invited) }}</p>
      <p v-else>This meetup has been cancelled.</p>
      <template v-if="invited.status === 'scheduled'">
        <p>RSVP to see the meeting place. Attending is free.</p>
        <p v-if="hostingInvite">You’re hosting this meetup. Share this invitation with a guest.</p>
        <button v-else-if="signedIn" type="button" :disabled="busy" @click="attend">RSVP as going</button>
        <NuxtLink v-else-if="!loading" :to="{ path: '/review/account/', hash: '#meetup=' + encodeURIComponent(code) }">Sign in to RSVP</NuxtLink>
      </template>
    </section>

    <section aria-labelledby="find-a-meetup">
      <h2 id="find-a-meetup" tabindex="-1">Find a meetup</h2>
      <p>See the city and time. Ask the host for a spot. You’ll see the meeting place once they approve.</p>
      <p v-if="discoveryFailed">Meetup listings could not be loaded.</p>
      <p v-else-if="!discovery.length">No upcoming meetups are listed.</p>
      <p v-if="discoveryReady && !discoveryFailed && listingTarget && !listedTargetAvailable">That meetup is no longer listed. You can look for another one here.</p>
      <template v-if="discovery.length">
        <label for="meetup-location-filter">Filter by city or Online
          <input id="meetup-location-filter" v-model="locationFilter" type="search" maxlength="80" autocomplete="off">
        </label>
        <p role="status">{{ filterStatus }}</p>
      </template>
      <article v-for="event in matchingMeetups" :key="event.id" class="event">
        <h3 :id="'listing-' + event.id" tabindex="-1">{{ event.title }}</h3>
        <p>{{ event.city }} · Hosted by {{ event.host }}</p>
        <p>{{ dateLabel(event) }}</p>
        <p v-if="attending(event.id)">You’re {{ attending(event.id).role === 'host' ? 'hosting' : 'going to' }} this meetup.</p>
        <p v-else-if="requestFor(event.id)">Your request is {{ requestStatus(requestFor(event.id)) }}.</p>
        <form v-else-if="signedIn" class="meetup-form" @submit.prevent="askToJoin(event)">
          <label>Note for the host (optional)
            <input v-model="requestNotes[event.id]" maxlength="240" placeholder="Your first name or why you’d like to join">
          </label>
          <button type="submit" :disabled="busy">Ask for a spot</button>
        </form>
        <NuxtLink v-else-if="!loading" :to="{ path: '/review/account/', hash: '#meetup=listing-' + event.id }">Sign in to ask for a spot</NuxtLink>
      </article>
      <template v-if="view.requests.length">
        <h3 id="meetup-requests" tabindex="-1">Your requests</h3>
        <ul>
          <li v-for="request in view.requests" :key="request.id">
            {{ request.title }} · {{ requestStatus(request) }}
            <button v-if="request.status === 'pending'" type="button" :disabled="busy"
              @click="change({ action: 'withdraw-request', id: request.meetupId }, 'Request withdrawn.')">Withdraw request</button>
          </li>
        </ul>
      </template>
    </section>

    <p v-if="loading">Checking your member account…</p>
    <template v-else-if="signedIn">
      <section v-if="view.notices.length" aria-labelledby="updates-title">
        <h2 id="updates-title">Meetup updates</h2>
        <ul>
          <li v-for="notice in view.notices" :key="notice.id">
            {{ notice.title }} {{ notice.kind === 'cancelled' ? 'was cancelled.' : 'moved to ' + dateLabel(notice) + '.' }}
          </li>
        </ul>
      </section>
      <p><NuxtLink to="/review/account/#meetup-email">Choose emails for meetup schedule changes</NuxtLink></p>

      <details>
        <summary>Host a meetup</summary>
        <form class="meetup-form" @submit.prevent="create">
          <label>Meetup name <input v-model="draft.title" maxlength="120" required></label>
          <label>Host name to show on the invitation <input v-model="draft.host" maxlength="80" required></label>
          <label>Date and time ({{ zone }}) <input v-model="draft.time" type="datetime-local" required></label>
          <label>Meeting place or call link <input v-model="draft.venue" maxlength="400" required></label>
          <p class="hint">Only you and guests who RSVP can see the meeting place.</p>
          <button type="submit" :disabled="busy">Create meetup</button>
        </form>
      </details>

      <section v-if="view.meetups.length" aria-labelledby="meetups-title">
        <h2 id="meetups-title">Your meetups</h2>
        <article v-for="event in view.meetups" :key="event.id" class="event">
          <h3 :id="'meetup-' + event.id" tabindex="-1">{{ event.title }}</h3>
          <p>{{ event.status === 'scheduled' ? dateLabel(event) : 'Cancelled' }}</p>
          <p v-if="event.venue && event.status === 'scheduled'">{{ event.venue }}</p>
          <div v-if="event.status === 'scheduled' && event.going">
            <a :href="sharedCalendarUrl(event)" :aria-label="'Download calendar file for ' + event.title"
              class="calendar-link" download="lotus-meetup.ics">Download calendar file</a>
            <p class="hint">The file leaves out the meeting place. Check here for schedule changes and update your calendar if needed.</p>
          </div>
          <template v-if="event.role === 'host' && event.status === 'scheduled'">
            <p>{{ event.goingCount }} {{ event.goingCount === 1 ? 'guest is' : 'guests are' }} going.</p>
            <details :open="selectedMeetup === event.id">
              <summary>{{ listingSummary(event) }}</summary>
              <p>The meetup name, host name, city, and time appear in listings. Enter a city or “Online.” Keep addresses and call links in the meeting place field.</p>
              <form class="meetup-form" @submit.prevent="setListing(event, cities[event.id] ?? event.city ?? '')">
                <label>City or Online
                  <input :value="cities[event.id] ?? event.city ?? ''" maxlength="80" required @input="cities[event.id] = $event.target.value">
                </label>
                <button type="submit" :disabled="busy">{{ event.city ? 'Update listing' : 'List meetup' }}</button>
              </form>
              <button v-if="event.city" type="button" :disabled="busy" @click="setListing(event, '')">Remove from listings</button>
              <section v-for="request in event.requests" :key="request.id" class="event" aria-label="Guest request">
                <p>{{ request.note || 'This guest left no note.' }}</p>
                <p v-if="request.status !== 'pending'">{{ request.status }}</p>
                <div v-else class="actions">
                  <button type="button" :disabled="busy" @click="change({ action: 'decide', id: event.id, requestId: request.id, approved: true }, 'Guest approved.')">Approve guest</button>
                  <button type="button" :disabled="busy" @click="change({ action: 'decide', id: event.id, requestId: request.id, approved: false }, 'Request declined.')">Decline request</button>
                </div>
              </section>
            </details>
            <label>Invitation code to share <input :value="event.invite" readonly></label>
            <NuxtLink :to="{ path: '/review/meetups/', hash: '#invite=' + encodeURIComponent(event.invite) }">Open guest invitation</NuxtLink>
            <div class="actions">
              <button type="button" :disabled="busy" @click="change({ action: 'rotate', id: event.id }, 'New invitation code created.')">Replace invitation code</button>
              <button type="button" :disabled="busy" @click="openSchedule(event)">Change time</button>
              <button type="button" :disabled="busy" @click="cancel(event)">Cancel meetup</button>
            </div>
            <form v-if="editId === event.id" class="meetup-form" @submit.prevent="move(event)">
              <label>New date and time ({{ zone }}) <input v-model="editTime" type="datetime-local" required></label>
              <button type="submit" :disabled="busy">Save new time</button>
            </form>
          </template>
          <button v-else-if="event.going && event.status === 'scheduled'" type="button" :disabled="busy"
            @click="change({ action: 'leave', id: event.id }, 'RSVP withdrawn.')">Withdraw RSVP</button>
        </article>
        <p v-if="localMemberPilot && hasUpcomingMeetup">
          <NuxtLink to="/review/trade/">Open the trade board</NuxtLink> to offer something or ask for what you need.
          Joining a trade group takes a separate invitation code.
        </p>
      </section>
    </template>
    <p v-else-if="!invited">Have an invitation code? Open it above. <NuxtLink to="/review/account/">Sign in to host a meetup</NuxtLink>.</p>
  </main>
</template>

<style scoped>
.meetups { overflow-wrap: anywhere; }
.meetup-form, label { display: grid; grid-template-columns: minmax(0, 1fr); gap: .5rem; max-inline-size: 36rem; }
.meetup-form { margin-block: 1rem; }
input, button, summary { box-sizing: border-box; font: inherit; min-block-size: 44px; }
input { min-inline-size: 0; inline-size: 100%; padding: .45rem; }
button { justify-self: start; padding: .45rem .7rem; overflow-wrap: anywhere; }
.refresh { margin-block: 1rem; }
.updates-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1rem; }
.updates-actions a { display: inline-flex; align-items: center; min-block-size: 44px; }
.refresh p { margin-block: .45rem 0; }
.refresh p:empty { margin: 0; }
.calendar-link { display: inline-flex; align-items: center; min-block-size: 44px; }
summary { padding-block: .55rem; cursor: pointer; }
.actions { display: flex; flex-wrap: wrap; gap: .55rem; margin-block: .7rem; }
.event { margin-block: 1.2rem; padding: .9rem; border: 1px solid #b4a3b1; border-radius: .45rem; }
.event > :is(h2, h3, p, label) { margin-block: .4rem; }
.hint { margin: 0; }
</style>
