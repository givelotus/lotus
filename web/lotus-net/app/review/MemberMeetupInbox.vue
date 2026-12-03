<script setup>
const props = defineProps({ session: String })
const emit = defineEmits(['session-changed', 'summary'])
const endpoint = '/api/member/meetup-inbox'
const route = useRoute()
const heading = ref(null)
const inbox = ref(null)
const busy = ref(false)
const error = ref('')
let mounted = false
let refreshPending = false
const unread = computed(() => inbox.value?.items.filter(item => !item.read).length ?? 0)

function summary(item) {
  switch (item.kind) {
    case 'request': return 'Someone asked to join.'
    case 'approved': return 'The host approved your request.'
    case 'declined': return 'Your request was closed.'
    case 'cancelled': return 'The meetup was cancelled.'
    case 'moved': {
      const time = new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium', timeStyle: 'short', timeZone: item.zone,
      }).format(new Date(item.starts))
      return 'The meetup moved to ' + time + ' (' + item.zone + ').'
    }
  }
}

function actionLabel(item) {
  if (item.kind === 'request') return 'Review guest requests'
  if (item.kind === 'declined') return 'View your requests'
  return 'View meetup'
}

async function load(write, focusResults = false) {
  if (busy.value) return
  const session = props.session
  busy.value = true
  error.value = ''
  try {
    const next = await $fetch(endpoint, {
      cache: 'no-store', retry: 0,
      ...(session && { headers: { 'x-lotus-meetup-session': session } }),
      ...(write && { method: 'PUT', body: write }),
    })
    if (!mounted || session !== props.session) return
    inbox.value = next
    emit('summary', { session, unread: unread.value, limited: inbox.value.limited })
  } catch (failure) {
    if (!mounted || session !== props.session) return
    emit('summary', { session, unread: null })
    if (failure.statusCode === 401) {
      refreshPending = false
      inbox.value = null
      emit('session-changed')
      return
    }
    error.value = failure.data?.error ?? 'Meetup notifications are temporarily unavailable.'
  } finally {
    busy.value = false
    if (focusResults && mounted && session === props.session) {
      await nextTick()
      heading.value?.focus()
    }
    if (refreshPending && mounted && session === props.session) {
      refreshPending = false
      refreshOnReturn()
    }
  }
}

function focusLinkedHeading() {
  if (route.hash === '#meetup-inbox-title' && document.activeElement === document.body) {
    heading.value?.focus({ preventScroll: true })
    heading.value?.scrollIntoView({ block: 'center', behavior: 'instant' })
  }
}

function refreshOnReturn() {
  if (document.visibilityState !== 'visible') return
  if (busy.value) refreshPending = true
  else void load()
}

onMounted(() => {
  mounted = true
  document.addEventListener('visibilitychange', refreshOnReturn)
  void load()
  focusLinkedHeading()
})
onBeforeUnmount(() => {
  mounted = false
  document.removeEventListener('visibilitychange', refreshOnReturn)
})
// Nuxt can commit the new fragment after the component has mounted.
watch(() => route.hash, focusLinkedHeading, { flush: 'post' })
</script>

<template>
  <section class="meetup-inbox" aria-labelledby="meetup-inbox-title">
    <h2 id="meetup-inbox-title" ref="heading" tabindex="-1">Meetup notifications</h2>
    <p>See replies to your requests, new requests for meetups you host, and schedule changes. These appear in your account.</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="busy && !inbox" role="status">Checking notifications…</p>
    <button type="button" :disabled="busy" @click="load(null, true)">Refresh notifications</button>
    <template v-if="inbox">
      <p v-if="!inbox.items.length">You have no meetup notifications.</p>
      <template v-else>
        <p role="status">{{ unread }} unread{{ inbox.limited ? ' in this view' : '' }}</p>
        <ul>
          <li v-for="item in inbox.items" :key="item.id">
            <p><strong>{{ item.title }}</strong><span v-if="!item.read"> · Unread</span></p>
            <p>{{ summary(item) }}</p>
            <div class="actions">
              <NuxtLink :to="{ path: '/review/meetups/', hash: item.kind === 'declined' ? '#meetup-requests' : '#meetup-' + item.meetupId }"
                :aria-label="actionLabel(item) + ' for ' + item.title">
                {{ actionLabel(item) }}
              </NuxtLink>
              <button type="button" :disabled="busy"
                :aria-label="(item.read ? 'Mark unread' : 'Mark read') + ' for ' + item.title"
                @click="load({ id: item.id, read: !item.read }, true)">{{ item.read ? 'Mark unread' : 'Mark read' }}</button>
            </div>
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>

<style scoped>
.meetup-inbox { max-inline-size: 36rem; margin-block: 1.5rem; overflow-wrap: anywhere; }
ul { padding-inline-start: 1.1rem; }
li { padding-block: .45rem; }
li p { margin-block: .3rem; }
.actions { display: flex; align-items: center; flex-wrap: wrap; gap: .55rem 1rem; }
button {
  min-block-size: 44px;
  padding: .5rem .85rem;
  border: 1px solid #54244e;
  border-radius: .4rem;
  background: transparent;
  color: #54244e;
  font: inherit;
}
button:disabled { opacity: .6; }
</style>
