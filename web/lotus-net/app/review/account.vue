<script setup>
import LotusiaCard from './LotusiaCard.vue'
import MemberMeetupInbox from './MemberMeetupInbox.vue'
import MemberMeetupEmail from './MemberMeetupEmail.vue'
import MemberMining from './MemberMining.vue'
import MemberDistributionAddress from './MemberDistributionAddress.vue'
import MemberWalletAddress from './MemberWalletAddress.vue'
import { pendingTradeInvitationKey, tradeInvitationFromHash } from './trade-invitation.js'

useHead({ title: 'Your Lotus account' })
const route = useRoute()
const { hostedReview, localMemberPilot, firstFundsPilot, mailboxEnrollment } = useRuntimeConfig().public
const emailHashes = new Set(['#email-preferences', '#newsletter-heading', '#meetup-email'])
const emailDestination = computed(() => emailHashes.has(route.hash) ? route.hash : '')
const sponsorshipHash = '#support-title'
const sponsorshipDestination = computed(() => route.hash === sponsorshipHash)
const firstFundsHash = '#distribution-heading'
const miningHash = '#member-mining-heading'
const walletAddressHash = '#vase-address'
const firstFundsDestination = computed(() => firstFundsPilot && route.hash === firstFundsHash)
const accountDestination = computed(() => firstFundsDestination.value ? firstFundsHash
  : route.hash === walletAddressHash ? walletAddressHash
  : sponsorshipDestination.value ? sponsorshipHash : emailDestination.value)

const mode = ref('signup')
const emailOnly = computed(() => mode.value === 'recover' || mode.value === 'verify'
  || (mailboxEnrollment && mode.value === 'signup'))
const email = ref('')
const password = ref('')
const confirmation = ref('')
let enrollmentToken = ''
const member = ref(null)
const hostedMiningTarget = ref('')
const miningTarget = computed(() => {
  if (member.value?.miningSession) return miningHash
  return member.value?.canLinkWallet ? hostedMiningTarget.value : ''
})
const canUseMeetups = computed(() => !hostedReview || Boolean(member.value?.meetupSession))
const meetupSummary = ref(null)
const testFundsState = ref(null)
const testFundsAction = computed(() => ({
  available: 'Request test XPI',
  waiting: 'Check your test XPI request',
  confirmed: 'View your test XPI payment',
}[testFundsState.value]))
const meetupInboxLabel = computed(() => {
  if (!meetupSummary.value?.unread) return 'Meetup notifications'
  return 'Meetup notifications · ' + meetupSummary.value.unread + ' unread' + (meetupSummary.value.limited ? ' shown' : '')
})
const subscribed = ref(false)
const newsletterStatus = computed(() => ({
  local: 'Email delivery is paused in this preview. You can still save your choice.',
  off: 'Email updates are off.',
  pending: 'Your choice is saved. The mailing list update is pending. Reload to check again.',
  subscribed: 'The mailing list confirmed your last opt-in.',
  unsubscribed: 'The mailing list confirmed your last opt-out.',
  suppressed: 'The mailing list kept email updates off for this address.',
  unconfirmed: 'Your choice is saved. Mailing list confirmation is unavailable.',
}[member.value?.newsletterDelivery]))
const loading = ref(true)
const authHeading = ref(null)
const firstSteps = ref(null)
const meetupReturn = ref(null)
const tradeReturn = ref(null)
const tradeCode = ref('')
const busy = ref(false)
const message = ref('')
const error = ref('')
const meetupCode = ref('')
const meetupKey = 'lotus.pending-meetup.v1'
const listingCode = /^listing-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const meetupListing = computed(() => listingCode.test(meetupCode.value) ? meetupCode.value : '')
const verificationReturn = computed(() => '/review/account/?verified=1' +
  (accountDestination.value || (meetupListing.value ? '#meetup=' + meetupListing.value : '')))
const sponsorship = computed(() => member.value?.sponsorship)
const sponsorChoice = ref('')
const customSponsorship = ref('')
const sponsorMessage = ref('')
const sponsorError = ref('')
const stripeCheck = ref('stored')
const sponsorHeading = ref(null)
const sponsorSummary = ref(null)
const sponsorAlert = ref(null)
const stripeReturns = ['returned', 'cancelled', 'portal']
let stripeReturn = ''
const hasRecognition = computed(() => ['active', 'trialing'].includes(sponsorship.value?.status))
const sponsorshipStatus = computed(() => {
  const plan = sponsorship.value
  if (!plan) return ''
  if (hasRecognition.value) {
    if (plan.ending && plan.endsAt) {
      const end = new Intl.DateTimeFormat('en-US', {
        month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
      }).format(new Date(plan.endsAt))
      return stripeCheck.value === 'confirmed' ? 'Scheduled to end on ' + end + '.' : 'Last known end date · ' + end
    }
    if (plan.ending) return 'Your test sponsorship is still active. It is scheduled to end. See Stripe for the date.'
    return 'Your test sponsorship is active.'
  }
  if (plan.status === 'canceled') return 'Your test sponsorship has ended.'
  if (plan.status === 'incomplete_expired') return 'The previous signup for sponsorship expired. You can try again.'
  if (plan.status === 'none') return 'No sponsorship has started.'
  return 'Open Stripe to check your sponsorship payment.'
})
const usd = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)
const monthly = computed(() => {
  const value = sponsorship.value
  return usd((value?.canSubscribe ? value.defaultAmountCents : value?.amountCents) ?? value?.amountCents ?? 0)
})
const suggestions = computed(() => {
  const configured = sponsorship.value?.customAmounts
  if (!configured) return []
  return [...new Set([configured.defaultCents, 500, 1500, 5000])].sort((a, b) => a - b)
})
const chosenMonthlyCents = computed(() => {
  const configured = sponsorship.value?.customAmounts
  if (!configured) return null
  if (sponsorChoice.value !== 'other') return Number(sponsorChoice.value || configured.defaultCents)
  const parts = /^(\d{1,4})(?:\.(\d{1,2}))?$/.exec(customSponsorship.value.trim())
  if (!parts) return null
  const cents = Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0'))
  return cents >= configured.minCents && cents <= configured.maxCents ? cents : null
})

function beginSponsorship() {
  if (chosenMonthlyCents.value !== null) sponsor('checkout', { amountCents: chosenMonthlyCents.value })
}

function showMember(value) {
  if (member.value?.meetupSession !== value?.meetupSession) meetupSummary.value = null
  if (member.value?.distributionSession !== value?.distributionSession) testFundsState.value = null
  if (member.value?.email !== value?.email) {
    hostedMiningTarget.value = ''
    stripeCheck.value = 'stored'
    sponsorChoice.value = ''
    customSponsorship.value = ''
  }
  member.value = value
  subscribed.value = value?.subscribed ?? false
}

function showTestFundsState({ session, state }) {
  if (session === member.value?.distributionSession) testFundsState.value = state
}

function showMeetupSummary(summary) {
  if (summary.session && summary.session === member.value?.meetupSession) {
    meetupSummary.value = summary.unread === null ? null : summary
  }
}

async function accountSessionChanged() {
  showMember(null)
  mode.value = 'signin'
  error.value = 'Your account changed in another tab. Reload this page to continue.'
  await nextTick()
  if (document.activeElement === document.body) authHeading.value?.focus()
}

function readEnrollmentLink() {
  if (!mailboxEnrollment || !location.hash.startsWith('#enroll=')) return false
  const match = /^#enroll=([A-Za-z0-9_-]{43})$/.exec(location.hash)
  history.replaceState(history.state, '', location.pathname + location.search)
  if (busy.value) return true
  if (member.value) {
    message.value = 'Sign out before opening a link to create another account.'
    return true
  }
  if (!match) {
    setMode('signup')
    error.value = 'This account link is invalid or has expired. Request a new link.'
    return true
  }
  setMode('enroll')
  enrollmentToken = match[1]
  return true
}

async function handleEnrollmentHash() {
  if (readEnrollmentLink() && !loading.value) {
    await nextTick()
    if (document.activeElement === document.body) authHeading.value?.focus()
  }
}

onBeforeUnmount(() => {
  if (mailboxEnrollment) window.removeEventListener('hashchange', handleEnrollmentHash)
})

onNuxtReady(async () => {
  const fromEnrollmentLink = readEnrollmentLink()
  if (mailboxEnrollment) window.addEventListener('hashchange', handleEnrollmentHash)
  const entry = new URL(location.href)
  const tradeInvitation = localMemberPilot ? tradeInvitationFromHash(entry.hash) : ''
  tradeCode.value = tradeInvitation
  try {
    if (tradeInvitation) sessionStorage.setItem(pendingTradeInvitationKey, tradeInvitation)
    else if (localMemberPilot && entry.searchParams.has('verified')) tradeCode.value = sessionStorage.getItem(pendingTradeInvitationKey) ?? ''
    else sessionStorage.removeItem(pendingTradeInvitationKey)
  } catch { /* Keep the link usable when storage is unavailable. */ }
  const returnKind = entry.searchParams.get('sponsorship')
  if (!fromEnrollmentLink && stripeReturns.includes(returnKind)) {
    stripeReturn = returnKind
    entry.searchParams.delete('sponsorship')
    history.replaceState(history.state, '', entry.pathname + entry.search + entry.hash)
    setMode('signin')
  } else if (!fromEnrollmentLink && (entry.searchParams.has('signin') || entry.hash === '#meetup-inbox-title' || emailHashes.has(entry.hash))) {
    setMode('signin')
  }
  const code = new URLSearchParams(location.hash.slice(1)).get('meetup')
  const validCode = code === 'discover' || /^[a-zA-Z0-9_-]{32}$/.test(code ?? '') || listingCode.test(code ?? '')
  try {
    if (validCode) sessionStorage.setItem(meetupKey, code)
    meetupCode.value = sessionStorage.getItem(meetupKey) ?? ''
  } catch {
    if (validCode) meetupCode.value = code
  }
  try {
    showMember(await $fetch('/api/member'))
  } catch (failure) {
    if (failure.status !== 401 && failure.statusCode !== 401) error.value = 'The member service is unavailable.'
  } finally {
    loading.value = false
  }
  if (fromEnrollmentLink) {
    if (member.value) {
      setMode('signup')
      message.value = 'Sign out before opening a link to create another account.'
    } else {
      await nextTick()
      if (document.activeElement === document.body) authHeading.value?.focus()
    }
    return
  }
  if (!mailboxEnrollment && new URL(location.href).searchParams.has('verified')) {
    if (new URL(location.href).searchParams.has('error')) {
      setMode('verify')
      error.value = 'That verification link could not be used. Enter your email to request a new one.'
      await nextTick()
      if (document.activeElement === document.body) authHeading.value?.focus()
    } else {
      mode.value = 'signin'
      message.value = 'Email verified. Sign in to open your account.'
    }
    history.replaceState(history.state, '', '/review/account/' + location.hash)
  }
  if (member.value) await showStripeReturn(document.activeElement === document.body)
  else if (stripeReturn && !error.value && !message.value) message.value = 'Sign in to check your sponsorship.'
})

function focusAccountDestination(destination = accountDestination.value) {
  const heading = document.getElementById(destination.slice(1))
  heading?.focus({ preventScroll: true })
  heading?.scrollIntoView({ block: 'center', behavior: 'instant' })
}

function focusFirstFunds() {
  if (firstFundsDestination.value && document.activeElement === document.body) focusAccountDestination()
}

function focusAccountLink(event, hash) {
  if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) focusAccountDestination(hash)
}

watch([member, accountDestination, loading], ([account, destination, pending]) => {
  if (pending || !destination || stripeReturn || document.activeElement !== document.body) return
  if (account) focusAccountDestination()
  else if (destination === firstFundsHash) authHeading.value?.focus()
}, { flush: 'post' })

function clearMeetup() {
  try { sessionStorage.removeItem(meetupKey) } catch { /* Storage may be unavailable. */ }
}

function clearTradeInvitation() {
  try { sessionStorage.removeItem(pendingTradeInvitationKey) } catch { /* Storage may be unavailable. */ }
}

function setMode(next) {
  mode.value = next
  enrollmentToken = ''
  password.value = ''
  confirmation.value = ''
  message.value = ''
  error.value = ''
}

async function switchMode(next) {
  setMode(next)
  await nextTick()
  authHeading.value?.focus()
}

async function submit(event) {
  if (busy.value) return
  const form = event.currentTarget
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    if (mode.value === 'recover') {
      await $fetch('/api/auth/request-password-reset', {
        method: 'POST',
        body: { email: email.value.trim() },
      })
      message.value = 'If this email belongs to a verified account, check for a reset link.'
    } else if (mode.value === 'enroll') {
      if (password.value !== confirmation.value) {
        error.value = 'The passwords must match.'
        return
      }
      await $fetch('/api/auth/complete-enrollment', {
        method: 'POST',
        retry: 0,
        body: { token: enrollmentToken, password: password.value },
      })
      await switchMode('signin')
      message.value = 'Account created. Sign in with the password you just chose.'
    } else if (mailboxEnrollment && (mode.value === 'signup' || mode.value === 'verify')) {
      await $fetch('/api/auth/start-enrollment', {
        method: 'POST',
        retry: 0,
        body: { email: email.value.trim() },
      })
      message.value = 'If you can create an account with this address, check your inbox for a link.'
    } else if (mode.value === 'verify') {
      await $fetch('/api/auth/send-verification-email', {
        method: 'POST',
        body: { email: email.value.trim(), callbackURL: verificationReturn.value },
      })
      message.value = 'If the account still needs verification, check for a new link.'
    } else if (mode.value === 'signup') {
      await $fetch('/api/auth/sign-up/email', {
        method: 'POST',
        body: { name: 'Lotus member', email: email.value.trim(), password: password.value, callbackURL: verificationReturn.value },
      })
      setMode('signin')
      message.value = 'Follow the verification link before signing in.'
    } else {
      await $fetch('/api/auth/sign-in/email', {
        method: 'POST',
        body: { email: email.value.trim(), password: password.value },
      })
      showMember(await $fetch('/api/member'))
      password.value = ''
      await nextTick()
      const mayMoveFocus = document.activeElement === document.body || form.contains(document.activeElement)
      if (stripeReturn) await showStripeReturn(mayMoveFocus)
      else if (mayMoveFocus && accountDestination.value) focusAccountDestination()
      else if (mayMoveFocus) {
        const action = (tradeReturn.value ?? meetupReturn.value ?? firstSteps.value)?.querySelector('a')
        action?.focus({ preventScroll: true })
        action?.scrollIntoView({ block: 'center', behavior: 'instant' })
      }
    }
  } catch (failure) {
    if (failure.statusCode === 429) error.value = 'Too many attempts. Wait a moment and try again.'
    else if (mode.value === 'enroll' && failure.data?.code === 'INVALID_ENROLLMENT_TOKEN') {
      await switchMode('signup')
      error.value = 'This account link is invalid or has expired. Request a new link.'
    } else if (mode.value === 'enroll') error.value = 'Your password could not be saved. Try again shortly.'
    else if (mailboxEnrollment && (mode.value === 'signup' || mode.value === 'verify')) {
      error.value = 'An account link could not be requested. Check your email address and try again.'
    } else if (failure.data?.code === 'EMAIL_NOT_VERIFIED') error.value = 'Verify your email before signing in.'
    else if (mode.value === 'verify') error.value = 'A new link could not be requested. Check your email address and try again.'
    else if (mode.value === 'recover') error.value = 'A reset link could not be requested. Try again shortly.'
    else error.value = mode.value === 'signin' ? 'Sign-in failed. Check your email and password.' : 'The account could not be created. Try again.'
  } finally {
    busy.value = false
  }
}

async function save() {
  const account = member.value
  if (busy.value || !account) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    const scope = account.updatesSession
    const saved = await $fetch('/api/member', {
      method: 'PUT', retry: 0,
      ...(scope && { headers: { 'x-lotus-updates-session': scope } }),
      body: { subscribed: subscribed.value },
    })
    if (member.value !== account) return
    showMember(saved)
    message.value = member.value.subscribed ? 'You opted in to Lotus Updates.' : 'You opted out of Lotus Updates.'
  } catch (failure) {
    if (member.value !== account) return
    if (failure.statusCode === 401) await accountSessionChanged()
    else error.value = 'Your choice could not be saved. Try again.'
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
    sponsorMessage.value = ''
    sponsorError.value = ''
    clearMeetup()
    meetupCode.value = ''
    clearTradeInvitation()
    tradeCode.value = ''
    email.value = ''
    setMode('signin')
    message.value = 'You signed out.'
  } catch {
    error.value = 'You’re still signed in. Try signing out again.'
  } finally {
    busy.value = false
  }
}

async function showStripeReturn(mayMoveFocus) {
  if (!stripeReturn) return
  const kind = stripeReturn
  stripeReturn = ''
  const checkStatus = kind !== 'cancelled' && sponsorship.value?.hasCustomer
  if (checkStatus) stripeCheck.value = 'unavailable'
  sponsorMessage.value = kind === 'cancelled'
    ? 'You closed Stripe Checkout. You can return whenever you like.'
    : checkStatus ? 'Checking your sponsorship with Stripe…' : 'Your account has no Stripe sponsorship to check.'
  await nextTick()
  if (mayMoveFocus && sponsorHeading.value) {
    sponsorHeading.value.focus({ preventScroll: true })
    sponsorSummary.value?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }
  if (checkStatus) await sponsor('refresh', undefined, kind)
}

async function sponsor(action, body = {}, returnKind = '') {
  const account = member.value
  if (!account || (busy.value && !returnKind)) return
  busy.value = true
  if (action === 'refresh') stripeCheck.value = 'unavailable'
  sponsorError.value = ''
  if (!returnKind) sponsorMessage.value = ''
  try {
    const scope = account.sponsorshipSession
    const result = await $fetch('/api/member/sponsorship/' + action, {
      method: 'POST', body, retry: 0,
      ...(scope && { headers: { 'x-lotus-sponsorship-session': scope } }),
    })
    if (member.value !== account) return
    if (result.url) {
      location.assign(result.url)
    } else {
      member.value.sponsorship = result
      if (action === 'refresh') stripeCheck.value = 'confirmed'
      if (returnKind === 'returned' && result.status === 'none') {
        sponsorMessage.value = 'Waiting for Stripe confirmation.'
      } else {
        sponsorMessage.value = action === 'refresh' ? 'Sponsorship status refreshed.'
          : body.show ? 'Sponsor added to your card.' : 'Sponsor removed from your card.'
      }
    }
  } catch (failure) {
    if (member.value !== account) return
    if (failure.statusCode === 401) {
      await accountSessionChanged()
      return
    }
    sponsorMessage.value = ''
    sponsorError.value = failure.data?.error ?? 'Sponsorship is temporarily unavailable. Try again.'
    if (returnKind) {
      await nextTick()
      if (document.activeElement === sponsorHeading.value || document.activeElement === document.body) {
        sponsorAlert.value?.focus({ preventScroll: true })
        sponsorAlert.value?.scrollIntoView({ block: 'center', behavior: 'instant' })
      }
    }
  } finally {
    busy.value = false
  }
}

async function changeSponsorRecognition(event) {
  const checkbox = event.currentTarget
  const hadFocus = document.activeElement === checkbox
  await sponsor('title', { show: checkbox.checked })
  checkbox.checked = sponsorship.value?.showTitle ?? false
  await nextTick()
  if (hadFocus && checkbox.isConnected && document.activeElement === document.body) {
    checkbox.focus({ preventScroll: true })
  }
}
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>Your Lotus account</h1>
    <p v-if="hostedReview">Use this account to take part in Lotus and manage your email preferences.</p>
    <p v-else>Private pilot. Use a test email and a password you haven’t used anywhere else.</p>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="loading" role="status">Checking your session…</p>
    <template v-else-if="member">
      <p>Signed in as <strong>{{ member.email }}</strong></p>
      <p v-if="meetupSummary">
        <NuxtLink class="meetup-shortcut" to="/review/account/#meetup-inbox-title"
          @click="focusAccountLink($event, '#meetup-inbox-title')">{{ meetupInboxLabel }}</NuxtLink>
      </p>
      <p v-if="tradeCode" ref="tradeReturn"><NuxtLink class="button" :to="{ path: '/review/trade/', hash: '#trade=' + tradeCode }" @click="clearTradeInvitation">Return to your trade invitation</NuxtLink></p>
      <template v-if="canUseMeetups">
        <p v-if="meetupCode === 'discover'" ref="meetupReturn"><NuxtLink class="button" to="/review/meetups/#find-a-meetup" @click="clearMeetup">Return to meetup listings</NuxtLink></p>
        <p v-else-if="meetupListing" ref="meetupReturn"><NuxtLink class="button" :to="{ path: '/review/meetups/', hash: '#' + meetupListing }" @click="clearMeetup">Return to the meetup you chose</NuxtLink></p>
        <p v-else-if="meetupCode" ref="meetupReturn"><NuxtLink class="button" :to="{ path: '/review/meetups/', hash: '#invite=' + meetupCode }" @click="clearMeetup">Return to your meetup invitation</NuxtLink></p>
      </template>
      <p v-else-if="meetupCode" role="status">Shared meetups are temporarily unavailable. Keep your meetup link to try again later.</p>
      <section ref="firstSteps" class="member-form" aria-labelledby="first-step-title">
        <h2 id="first-step-title">Pick a first step</h2>
        <NuxtLink v-if="miningTarget" :to="miningTarget"
          @click="focusAccountLink($event, miningTarget)">Mine test XPI</NuxtLink>
        <NuxtLink v-if="member.canLinkWallet" :to="walletAddressHash"
          @click="focusAccountLink($event, walletAddressHash)">Receive test XPI from someone</NuxtLink>
        <NuxtLink v-if="firstFundsPilot && testFundsAction" :to="{ path: '/review/account/', hash: firstFundsHash }"
          @click="focusAccountLink($event, firstFundsHash)">{{ testFundsAction }}</NuxtLink>
        <NuxtLink v-if="canUseMeetups" to="/review/meetups/#find-a-meetup">Find a meetup</NuxtLink>
        <NuxtLink v-if="localMemberPilot" to="/review/trade/">Offer or find something in a trade group</NuxtLink>
        <NuxtLink to="/learn/payment/">Follow a recorded Vase payment</NuxtLink>
        <NuxtLink v-if="canUseMeetups" to="/review/meetups/">Host or join a shared meetup</NuxtLink>
        <NuxtLink v-if="localMemberPilot" to="/review/merch/#merch-interest-heading">Help choose the first Lotus merch sample</NuxtLink>
      </section>
      <p><NuxtLink to="/review/account/#email-preferences" @click="focusAccountLink($event, '#email-preferences')">Manage email preferences</NuxtLink></p>
      <LotusiaCard :recognition="sponsorship?.title || ''" />
      <section class="member-form" aria-labelledby="support-title">
        <div ref="sponsorSummary" class="sponsor-summary">
          <h2 id="support-title" ref="sponsorHeading" tabindex="-1">Help fund Lotus development</h2>
          <p v-if="sponsorship && stripeCheck !== 'unavailable'">{{ sponsorshipStatus }}</p>
          <p v-if="sponsorMessage" role="status">{{ sponsorMessage }}</p>
          <p v-if="sponsorError" ref="sponsorAlert" tabindex="-1" role="alert">{{ sponsorError }}</p>
        </div>
        <p>Sponsorship helps pay for work you can follow, from <NuxtLink to="/learn/payment/">Vase wallet payments</NuxtLink>
          to the <NuxtLink to="/developers/explorer/">transaction explorer</NuxtLink> and tools for testing Lotus together.
          Membership is free and every member has the same voice.</p>
        <template v-if="sponsorship">
          <p v-if="!sponsorship.customAmounts || !sponsorship.canSubscribe">Stripe test mode · {{ monthly }} per month · No real charge</p>
          <p v-else>Stripe test mode · No real charge</p>
          <p>You can cancel in Stripe and keep your Lotusia membership.</p>
          <template v-if="sponsorship.hasCustomer">
            <button type="button" :disabled="busy" @click="sponsor('portal')">Manage or cancel in Stripe</button>
            <button type="button" class="secondary-action" :aria-disabled="busy" @click="sponsor('refresh')">Refresh sponsorship status</button>
            <label v-if="hasRecognition" class="choice">
              <input type="checkbox" :checked="sponsorship.showTitle" :disabled="busy"
                @change="changeSponsorRecognition"> Show Sponsor on my card
            </label>
          </template>
          <form v-if="sponsorship.canSubscribe && sponsorship.customAmounts" class="member-form" @submit.prevent="beginSponsorship">
            <label>Monthly amount in USD
              <select v-model="sponsorChoice">
                <option value="">{{ usd(sponsorship.customAmounts.defaultCents) }}</option>
                <option v-for="cents in suggestions.filter(value => value !== sponsorship.customAmounts.defaultCents)"
                  :key="cents" :value="String(cents)">{{ usd(cents) }}</option>
                <option value="other">Other amount</option>
              </select>
            </label>
            <label v-if="sponsorChoice === 'other'">Other amount in USD
              <input v-model="customSponsorship" inputmode="decimal" maxlength="7" required>
            </label>
            <p v-if="sponsorChoice === 'other' && chosenMonthlyCents === null">Enter {{ usd(sponsorship.customAmounts.minCents) }}
              to {{ usd(sponsorship.customAmounts.maxCents) }} with up to two decimal places.</p>
            <button type="submit" :disabled="busy || chosenMonthlyCents === null">Try monthly sponsorship</button>
          </form>
          <button v-else-if="sponsorship.canSubscribe" type="button" :disabled="busy" @click="sponsor('checkout')">Try monthly sponsorship</button>
        </template>
        <p v-else-if="hostedReview">Sponsorship checkout is planned.
          <NuxtLink to="/gameplan/">Read the Gameplan</NuxtLink> to see what your support would help build.</p>
        <p v-else>Test checkout is available when a Stripe sandbox is connected to this preview.</p>
      </section>
      <MemberMeetupInbox v-if="canUseMeetups" :key="member.meetupSession ?? member.email" :session="member.meetupSession"
        @session-changed="accountSessionChanged" @summary="showMeetupSummary" />
      <section class="email-preferences" aria-labelledby="email-preferences">
        <h2 id="email-preferences" tabindex="-1">Email preferences</h2>
        <p>Choose what Lotus emails you.<template v-if="canUseMeetups"> Meetup notices stay in your account.</template></p>
        <form class="member-form" aria-labelledby="newsletter-heading" @submit.prevent="save">
          <h3 id="newsletter-heading" tabindex="-1">Lotus Updates</h3>
          <p>New releases and ways to take part.</p>
          <p v-if="newsletterStatus" role="status">{{ newsletterStatus }}</p>
          <NuxtLink to="/updates/">Read Lotus Updates on the site</NuxtLink>
          <label class="choice"><input v-model="subscribed" type="checkbox" :disabled="busy"> Send me Lotus Updates</label>
          <button type="submit" :aria-disabled="busy">Save email preference</button>
        </form>
        <MemberMeetupEmail v-if="canUseMeetups" :key="member.meetupSession ?? member.email" :session="member.meetupSession"
          @session-changed="accountSessionChanged" />
      </section>
      <MemberWalletAddress v-if="member.canLinkWallet" :key="member.email" :email="member.email"
        @session-changed="accountSessionChanged"
        @mining-capability="hostedMiningTarget = $event ? ($event.addressSaved ? miningHash : walletAddressHash) : ''" />
      <MemberDistributionAddress v-if="member.distributionSession" :key="member.distributionSession"
        :session="member.distributionSession" :show-unavailable="firstFundsDestination"
        @ready="focusFirstFunds" @session-changed="accountSessionChanged" @request-state="showTestFundsState" />
      <section v-else-if="firstFundsDestination" class="member-form" aria-labelledby="distribution-heading">
        <h2 id="distribution-heading" tabindex="-1">Test XPI requests</h2>
        <p>Test XPI requests are unavailable right now. Check this page again later.</p>
      </section>
      <MemberMining v-if="!hostedReview || member.miningSession"
        :key="member.miningSession ?? member.email" :session="member.miningSession" @session-changed="accountSessionChanged" />
      <p><button class="secondary-action" type="button" :disabled="busy" @click="signOut">Sign out</button></p>
    </template>
    <form v-else class="member-form" @submit.prevent="submit">
      <h2 ref="authHeading" tabindex="-1">{{ ({
        recover: 'Reset your password', verify: 'Get a new verification link',
        signup: 'Create an account', signin: 'Sign in', enroll: 'Choose your password',
      })[mode] }}</h2>
      <p v-if="emailDestination">Sign in to change your email preferences.</p>
      <p v-if="firstFundsDestination">Verify your email and sign in to request test XPI for Vase.</p>
      <p v-if="sponsorshipDestination">After signing in, you can see what sponsorship supports and decide whether to try it.</p>
      <template v-if="tradeCode">
        <p>Once you sign in, you can return to the trade invitation and choose whether to join.</p>
        <p>If you verify your email in another tab, sign in there and reopen the original invitation.</p>
      </template>
      <template v-if="mode === 'signup'">
        <p v-if="hostedReview">Join Lotusia for free. You can join without a wallet.</p>
        <p v-else>Join Lotusia for free to find or host meetups. You can join without a wallet.</p>
        <NuxtLink v-if="!hostedReview && !meetupCode && !tradeCode" to="/review/meetups/#find-a-meetup">Browse meetups before joining</NuxtLink>
      </template>
      <label v-if="mode !== 'enroll'">Email address
        <input v-model="email" type="email" name="email" autocomplete="username" required :disabled="busy">
      </label>
      <label v-if="!emailOnly">{{ mode === 'enroll' ? 'New password' : 'Password' }}
        <input v-model="password" type="password" name="password" :autocomplete="mode === 'signin' ? 'current-password' : 'new-password'"
          :minlength="mode === 'signin' ? undefined : 12" maxlength="128" required :disabled="busy">
      </label>
      <label v-if="mode === 'enroll'">Confirm new password
        <input v-model="confirmation" type="password" autocomplete="new-password" minlength="12" maxlength="128"
          required :disabled="busy">
      </label>
      <p v-if="mode === 'enroll' || (!mailboxEnrollment && mode === 'signup')">Use at least 12 characters.</p>
      <button type="submit" :disabled="busy">{{ ({
        recover: 'Request a reset link', verify: 'Send verification link',
        signup: mailboxEnrollment ? 'Email me a link' : 'Create account', signin: 'Sign in', enroll: 'Create account',
      })[mode] }}</button>
      <button v-if="mode === 'signin'" class="secondary-action" type="button" :disabled="busy" @click="switchMode('recover')">Forgot your password?</button>
      <button v-if="mode === 'signin'" class="secondary-action" type="button" :disabled="busy" @click="switchMode(mailboxEnrollment ? 'signup' : 'verify')">
        {{ mailboxEnrollment ? 'Request a new account link' : 'Request a new verification link' }}
      </button>
      <button class="secondary-action" type="button" :disabled="busy" @click="switchMode(mode === 'signin' ? 'signup' : 'signin')">
        {{ mode === 'signup' ? 'I already have an account' : (emailOnly || mode === 'enroll') ? 'Back to sign in' : 'Create an account instead' }}
      </button>
    </form>
    <p><NuxtLink to="/community/">Visit the Lotus community</NuxtLink></p>
  </main>
</template>

<style scoped>
.member-form select {
  font: inherit;
  min-block-size: 44px;
  min-inline-size: 0;
  max-inline-size: 100%;
  padding: .3rem;
}
:is(h1, h2, p, label, button) { overflow-wrap: anywhere; }
.email-preferences > h2 { font-size: clamp(1.3rem, 1.05rem + 1vw, 1.75rem); line-height: 1.15; }
.meetup-shortcut { display: inline-flex; align-items: center; min-block-size: 44px; max-inline-size: 100%; }
.member-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: .8rem;
  max-inline-size: 30rem;
  margin-block: 1.5rem;
}
.member-form > :is(h2, h3, p), .sponsor-summary > :is(h2, p) { margin: 0; }
.sponsor-summary { display: grid; gap: .45rem; scroll-margin-block-start: 1rem; }
.sponsor-summary > h2 { font-size: clamp(1.35rem, 1rem + 1.2vw, 1.8rem); line-height: 1.18; }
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
button:is(:disabled, [aria-disabled="true"]) { opacity: .6; }
strong { overflow-wrap: anywhere; }
</style>
