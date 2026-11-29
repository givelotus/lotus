<script setup>
const props = defineProps({ session: String })
const emit = defineEmits(['session-changed'])
const emailEndpoint = '/api/member/meetup-email'
const emailHeading = ref(null)
const emailEnabled = ref(null)
const emailBusy = ref(false)
const emailError = ref('')
const emailMessage = ref('')

async function loadEmail(save = false, focusResults = false) {
  if (emailBusy.value) return
  const previousFocus = focusResults ? document.activeElement : null
  emailBusy.value = true
  emailError.value = ''
  emailMessage.value = ''
  try {
    const preference = await $fetch(emailEndpoint, {
      cache: 'no-store', retry: 0,
      ...(props.session && { headers: { 'x-lotus-meetup-session': props.session } }),
      ...(save && { method: 'PUT', body: { enabled: emailEnabled.value } }),
    })
    emailEnabled.value = preference.enabled
    if (save) emailMessage.value = preference.enabled
      ? 'Choice saved. Meetup email drafts are on.'
      : 'Choice saved. Meetup email drafts are off.'
  } catch (failure) {
    if (failure.statusCode === 401) {
      emailEnabled.value = null
      emit('session-changed')
      return
    }
    emailError.value = save ? 'Your choice could not be saved. Try again.' : 'Could not load your meetup email preference.'
  } finally {
    emailBusy.value = false
    if (focusResults) {
      await nextTick()
      if (document.activeElement === previousFocus || document.activeElement === document.body) {
        emailHeading.value?.focus()
      }
    }
  }
}

onMounted(() => loadEmail())
</script>

<template>
  <form class="email-choice" aria-labelledby="meetup-email" @submit.prevent="loadEmail(true, true)">
    <h3 id="meetup-email" ref="emailHeading" tabindex="-1">Meetup schedule emails</h3>
    <p>Choose whether to get updates when a meetup you’re going to changes time or is cancelled. This choice is separate from Lotus Updates.</p>
    <p>The private pilot saves drafts on this machine. Email delivery is disabled.</p>
    <p v-if="emailError" role="alert">{{ emailError }}</p>
    <p v-if="emailMessage" role="status">{{ emailMessage }}</p>
    <template v-if="emailEnabled !== null">
      <label><input v-model="emailEnabled" type="checkbox" :disabled="emailBusy"> Email me about changes to my meetups</label>
      <button type="submit" :disabled="emailBusy">Save meetup email preference</button>
    </template>
    <button v-else-if="emailError" type="button" @click="loadEmail(false, true)">Retry loading your preference</button>
  </form>
</template>

<style scoped>
.email-choice { max-inline-size: 30rem; margin-block: 1.5rem; overflow-wrap: anywhere; }
.email-choice label { display: flex; align-items: baseline; gap: .55rem; margin-block: .85rem; }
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
