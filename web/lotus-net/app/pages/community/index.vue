<script setup>
const config = useRuntimeConfig().public
const storageKey = 'lotus.meetups.v1'
const meetups = ref([])
const form = ref(emptyForm())
const ready = ref(false)
const message = ref('')
const formHeading = ref(null)
const timeZone = ref('')
const route = useRoute()

useHead({ title: 'Community' })
const memberPilot = useRuntimeConfig().public.memberPilot
const localReview = useLocalReview()
const canOpenAccount = computed(() => config.hostedReview || (localReview.value && memberPilot))

function emptyForm() {
  return { id: '', title: '', starts: '', location: '', agenda: '' }
}

async function focusPlanner() {
  await nextTick()
  if (route.hash === '#plan-meetup') formHeading.value?.focus({ preventScroll: true })
}

onMounted(() => {
  timeZone.value = Intl.DateTimeFormat().resolvedOptions().timeZone
  try {
    meetups.value = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    ready.value = true
  } catch {
    message.value = 'Meetup plans could not be opened in this browser.'
  }
  focusPlanner()
})
watch(() => route.hash, focusPlanner, { flush: 'post' })

function store(nextMeetups) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(nextMeetups))
    meetups.value = nextMeetups
    return true
  } catch {
    message.value = 'The browser could not save your changes.'
    return false
  }
}

function save() {
  const { id, title, starts, location, agenda } = form.value
  const start = new Date(starts)
  if (!title.trim() || !location.trim() || !Number.isFinite(start.getTime())) {
    message.value = 'Enter a title, date and time, and place.'
    return
  }
  const entry = {
    id: id || crypto.randomUUID(),
    title: title.trim(),
    starts: start.toISOString(),
    location: location.trim(),
    agenda: agenda.trim(),
  }
  const next = id ? meetups.value.map(meetup => meetup.id === id ? entry : meetup) : [...meetups.value, entry]
  next.sort((a, b) => a.starts.localeCompare(b.starts))
  if (store(next)) {
    form.value = emptyForm()
    message.value = id ? 'Changes saved. Share the updated details with your guests.' : 'Meetup saved in this browser.'
  }
}

function localInput(iso) {
  const date = new Date(iso)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function displayTime(iso) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short' }).format(new Date(iso))
}

async function edit(meetup) {
  form.value = { ...meetup, starts: localInput(meetup.starts) }
  message.value = ''
  await nextTick()
  formHeading.value.focus()
}

function remove(meetup) {
  if (!window.confirm('Remove this saved meetup from this browser?')) return
  if (store(meetups.value.filter(entry => entry.id !== meetup.id))) {
    if (form.value.id === meetup.id) form.value = emptyForm()
    message.value = 'Meetup removed. Let your guests know if plans have changed.'
  }
}
</script>

<template>
  <main id="content" class="article community">
    <h1>Start a Lotus meetup</h1>
    <p v-if="canOpenAccount"><NuxtLink to="/citizens/">Open your member account</NuxtLink></p>
    <p>Meet at a library, a café, or online. Ask what would make Lotus worth using for a payment
      you already make. Group signup and automatic meetup emails are still in development.</p>
    <p><a class="button planner-link" href="#plan-meetup">Plan a meetup in this browser</a></p>
    <p v-if="!canOpenAccount">Lotus accounts aren’t open yet. You can plan a meetup now and share it with anyone.</p>
    <p v-if="localReview && memberPilot"><NuxtLink to="/review/meetups/">Host a shared meetup or open an invitation</NuxtLink></p>
    <p>Ask someone to host, someone to take notes, and everyone to bring one question.
      <NuxtLink to="/learn/payment/">Walk through a recorded payment together</NuxtLink>,
      then pick one thing you’d like to try or change before you meet again.</p>

    <h2 id="plan-meetup" ref="formHeading" tabindex="-1">{{ form.id ? 'Edit meetup' : 'Plan your meetup' }}</h2>
    <p>Meetups you save stay in this browser. Download a calendar file to share with the people you invite.
      Calendar files reserve one hour. If you change the plan, send them the new details.</p>
    <form v-if="ready" class="meetup-form" @submit.prevent="save">
      <label>Meetup name <input v-model="form.title" required maxlength="100" placeholder="Lotus meetup" /></label>
      <label>Date and time ({{ timeZone }}) <input v-model="form.starts" type="datetime-local" required /></label>
      <label>Place or call link <input v-model="form.location" required maxlength="300" /></label>
      <label>What you’ll do (optional) <textarea v-model="form.agenda" rows="3" maxlength="600"></textarea></label>
      <div class="actions">
        <button class="button" type="submit">{{ form.id ? 'Save changes' : 'Save meetup' }}</button>
        <button v-if="form.id" class="secondary" type="button" @click="form = emptyForm()">Cancel edit</button>
      </div>
    </form>
    <p v-if="message" role="status">{{ message }}</p>
    <section v-if="meetups.length" aria-labelledby="saved-meetups">
      <h2 id="saved-meetups">Your saved meetups</h2>
      <article v-for="meetup in meetups" :key="meetup.id" class="meetup">
        <h3>{{ meetup.title }}</h3>
        <p><time :datetime="meetup.starts">{{ displayTime(meetup.starts) }}</time><br />{{ meetup.location }}</p>
        <p v-if="meetup.agenda">{{ meetup.agenda }}</p>
        <div class="actions">
          <a :href="meetupCalendarUrl(meetup)" download="lotus-meetup.ics">Download calendar file</a>
          <button class="secondary" type="button" @click="edit(meetup)">Edit</button>
          <button class="secondary" type="button" @click="remove(meetup)">Remove</button>
        </div>
      </article>
    </section>

    <h2>Print and share</h2>
    <p><NuxtLink to="/community/stickers/">Print a sheet of Lotus stickers</NuxtLink> for a meetup.
      The <a href="/assets/lotus-primary.png" download>Lotus wordmark</a> and
      <a href="/assets/lotus-icon.png" download>Lotus icon</a> are available as PNG files.</p>

    <p v-if="localReview && config.integratedReview">
      <NuxtLink to="/review/merch/">Preview Lotus merchandise</NuxtLink>
    </p>
    <h2>Help shape Lotus</h2>
    <p>What did people want to try? Where did they get stuck? Share a specific suggestion in the
      <a href="https://github.com/givelotus/lotus/issues">Lotus public issue tracker</a>.
      Leave out attendee details and wallet information.</p>
    <p><NuxtLink to="/updates/">Read project updates</NuxtLink></p>
  </main>
</template>

<style scoped>
.planner-link {
  display: inline-block;
}
@media (max-width: 400px) {
  .planner-link {
    padding-inline: 1rem;
  }
  .meetup .actions a {
    flex-basis: 100%;
  }
}
.meetup-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.8rem;
  max-width: 32rem;
}
label {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.2rem;
  overflow-wrap: anywhere;
}
input, textarea {
  width: 100%;
  min-width: 0;
  padding: 0.55rem 0.65rem;
  border: 1px solid var(--line);
  border-radius: 0.35rem;
}
button, input, textarea {
  font: inherit;
}
button {
  min-height: 44px;
  cursor: pointer;
}
.secondary {
  padding: 0.4rem 0.8rem;
  border: 1px solid var(--line);
  border-radius: 2rem;
  color: var(--ink);
  background: var(--paper);
}
button.button {
  border: 0;
}
.meetup {
  overflow-wrap: anywhere;
}
.meetup p {
  white-space: pre-line;
}
.actions {
  gap: 0.8rem;
  margin-top: 0.3rem;
}
</style>
