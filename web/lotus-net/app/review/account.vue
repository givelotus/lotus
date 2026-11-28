<script setup>
useHead({ title: 'Your Lotus account' })

const mode = ref('signup')
const email = ref('')
const password = ref('')
const member = ref(null)
const subscribed = ref(false)
const loading = ref(true)
const busy = ref(false)
const message = ref('')
const error = ref('')

function showMember(value) {
  member.value = value
  subscribed.value = value?.subscribed ?? false
}

onMounted(async () => {
  try {
    showMember(await $fetch('/api/member'))
  } catch (failure) {
    if (failure.status !== 401 && failure.statusCode !== 401) error.value = 'The member service is unavailable.'
  } finally {
    loading.value = false
  }
  if (new URL(location.href).searchParams.has('verified')) {
    if (new URL(location.href).searchParams.has('error')) {
      mode.value = 'signin'
      error.value = 'That verification link could not be used. Request a new one below.'
    } else {
      mode.value = 'signin'
      message.value = 'Email verified. Sign in to open your account.'
    }
    history.replaceState(history.state, '', '/review/account/')
  }
})

function setMode(next) {
  mode.value = next
  password.value = ''
  message.value = ''
  error.value = ''
}

async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    if (mode.value === 'signup') {
      await $fetch('/api/auth/sign-up/email', {
        method: 'POST',
        body: { name: 'Lotus member', email: email.value.trim(), password: password.value, callbackURL: '/review/account/?verified=1' },
      })
      setMode('signin')
      message.value = 'Follow the verification link before signing in. The private pilot saves it to the local outbox.'
    } else {
      await $fetch('/api/auth/sign-in/email', {
        method: 'POST',
        body: { email: email.value.trim(), password: password.value },
      })
      showMember(await $fetch('/api/member'))
      password.value = ''
    }
  } catch (failure) {
    if (failure.statusCode === 429) error.value = 'Too many attempts. Wait a moment and try again.'
    else if (failure.data?.code === 'EMAIL_NOT_VERIFIED') error.value = 'Verify your email before signing in.'
    else error.value = mode.value === 'signin' ? 'Sign-in failed. Check your email and password.' : 'The account could not be created. Try again.'
  } finally {
    busy.value = false
  }
}

async function save() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    showMember(await $fetch('/api/member', { method: 'PUT', body: { subscribed: subscribed.value } }))
    message.value = member.value.subscribed ? 'You opted in to Lotus Updates.' : 'You opted out of Lotus Updates.'
  } catch {
    error.value = 'Your choice could not be saved. Try again.'
  } finally {
    busy.value = false
  }
}

async function resend() {
  if (busy.value) return
  if (!email.value.trim()) {
    error.value = 'Enter the email address you used for the account.'
    return
  }
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    await $fetch('/api/auth/send-verification-email', {
      method: 'POST',
      body: { email: email.value.trim(), callbackURL: '/review/account/?verified=1' },
    })
    message.value = 'If the account still needs verification, a new link will appear in the private outbox.'
  } catch {
    error.value = 'A new link could not be requested. Check the email address and try again shortly.'
  } finally {
    busy.value = false
  }
}

async function signOut() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await $fetch('/api/auth/sign-out', { method: 'POST', body: {} })
    showMember(null)
    email.value = ''
    setMode('signin')
    message.value = 'You signed out.'
  } catch {
    error.value = 'You’re still signed in. Try signing out again.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main id="content" class="article">
    <h1>Your Lotus account</h1>
    <p>Private pilot. Use a test email and a password you haven’t used anywhere else.</p>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="loading" role="status">Checking your session…</p>
    <template v-else-if="member">
      <p>Signed in as <strong>{{ member.email }}</strong></p>
      <form class="member-form" @submit.prevent="save">
        <h2>Lotus Updates</h2>
        <p>Choose whether to hear about new releases and ways to take part. This pilot saves your choice locally.</p>
        <label class="choice"><input v-model="subscribed" type="checkbox" :disabled="busy"> Send me Lotus Updates</label>
        <button type="submit" :disabled="busy">Save email preference</button>
      </form>
      <p><button class="secondary-action" type="button" :disabled="busy" @click="signOut">Sign out</button></p>
    </template>
    <form v-else class="member-form" @submit.prevent="submit">
      <h2>{{ mode === 'signup' ? 'Create an account' : 'Sign in' }}</h2>
      <label>Email address
        <input v-model="email" type="email" name="email" autocomplete="username" required :disabled="busy">
      </label>
      <label>Password
        <input v-model="password" type="password" name="password" :autocomplete="mode === 'signup' ? 'new-password' : 'current-password'"
          :minlength="mode === 'signup' ? 12 : undefined" maxlength="128" required :disabled="busy">
      </label>
      <p v-if="mode === 'signup'">Use at least 12 characters.</p>
      <button type="submit" :disabled="busy">{{ mode === 'signup' ? 'Create account' : 'Sign in' }}</button>
      <button v-if="mode === 'signin'" class="secondary-action" type="button" :disabled="busy" @click="resend">Request a new verification link</button>
      <button class="secondary-action" type="button" :disabled="busy" @click="setMode(mode === 'signup' ? 'signin' : 'signup')">
        {{ mode === 'signup' ? 'I already have an account' : 'Create an account instead' }}
      </button>
    </form>
    <p><NuxtLink to="/community/">Visit the Lotus community</NuxtLink></p>
  </main>
</template>

<style scoped>
h1 { overflow-wrap: anywhere; }
.member-form {
  display: grid;
  gap: .8rem;
  max-inline-size: 30rem;
  margin-block: 1.5rem;
}
.member-form > :is(h2, p) { margin: 0; }
label:not(.choice) { display: grid; gap: .35rem; }
input:not([type="checkbox"]) {
  min-inline-size: 0;
  min-block-size: 44px;
  padding: .6rem;
  font: inherit;
}
.choice { display: flex; align-items: center; gap: .6rem; min-block-size: 44px; }
.choice input { inline-size: 1.2rem; block-size: 1.2rem; }
button {
  min-block-size: 44px;
  justify-self: start;
  padding: .6rem .9rem;
  border: 1px solid #54244e;
  border-radius: .4rem;
  background: #54244e;
  color: white;
  font: inherit;
}
button.secondary-action { background: transparent; color: #54244e; }
button:disabled { opacity: .6; }
strong { overflow-wrap: anywhere; }
</style>
