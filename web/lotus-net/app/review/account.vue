<script setup>
import { useI18n } from 'vue-i18n'
import { encode as encodeQr } from 'uqr'
import { createSharedAccountClient, supportsPasskey } from './shared-account.mjs'
import {
  WalletConnectClientError,
  parseAuthFragmentResponse,
  requestWalletAuth,
} from '../../../../sdk/typescript/browser-connect/src/client.ts'
import MemberAccountSecurity from './MemberAccountSecurity.vue'
import LotusiaCard from './LotusiaCard.vue'
import CitizenTierGallery from './CitizenTierGallery.vue'
import CitizenProfileEditor from './CitizenProfileEditor.vue'
import CitizenCardOrder from './CitizenCardOrder.vue'
import './citizens-theme.css'
import { resolveTier, unlockedTiers } from './citizen-tiers.js'
import MemberMeetupInbox from './MemberMeetupInbox.vue'
import MemberMeetupEmail from './MemberMeetupEmail.vue'
import MemberMining from './MemberMining.vue'
import MemberDistributionAddress from './MemberDistributionAddress.vue'
import MemberAdmin from './MemberAdmin.vue'
import MemberUpdates from './MemberUpdates.vue'
import MemberWalletAddress from './MemberWalletAddress.vue'
import { pendingTradeInvitationKey, tradeInvitationFromHash } from './trade-invitation.js'

useHead({ title: 'Citizens' })
const route = useRoute()
const router = useRouter()
// Mailbox proof is transient: never retain it in browser storage or show it in markup.
const emailChangeToken = shallowRef('')
const { hostedReview: reviewBuild, publicCitizens, localMemberPilot, firstFundsPilot, mailboxEnrollment, sharedAccountAuth } = useRuntimeConfig().public
const { origin: citizensApiOrigin, fetch: citizensFetch } = useCitizensApi()
const hostedReview = reviewBuild || publicCitizens
if (publicCitizens) useHead({ script: [{
  key: 'citizens-entry',
  innerHTML: "if(location.search||location.hash)document.documentElement.setAttribute('data-citizens-deep-link','')",
}] })
const emailHashes = new Set(['#email-preferences', '#newsletter-heading', '#meetup-email'])
const emailDestination = computed(() => emailHashes.has(route.hash) ? route.hash : '')
const sponsorshipHash = '#support-title'
const sponsorshipDestination = computed(() => route.hash === sponsorshipHash)
const firstFundsHash = '#distribution-heading'
const miningHash = '#member-mining-heading'
const walletAddressHash = '#vase-address'
const adminHash = '#admin'
const adminPeopleHash = '#admin-people'
const adminHashes = [adminHash, adminPeopleHash]
const miningDestination = computed(() => route.hash === miningHash)
const walletAddressDestination = computed(() => route.hash === walletAddressHash)
const firstFundsDestination = computed(() => firstFundsPilot && route.hash === firstFundsHash)
const accountDestination = computed(() => sharedAccountAuth && (emailChangeToken.value || route.hash === '#account-security') ? '#account-security'
  : firstFundsDestination.value ? firstFundsHash
  : [walletAddressHash, miningHash].includes(route.hash) ? route.hash
  : sponsorshipDestination.value ? sponsorshipHash
  : permissions.value.length && adminHashes.includes(route.hash) ? route.hash : emailDestination.value)
const activePanel = computed(() => {
  if (sharedAccountAuth && (emailChangeToken.value || route.hash === '#account-security')) return 'security'
  if (route.hash === miningHash && publicCitizens) return 'mining'
  if (route.hash === walletAddressHash || route.hash === miningHash) return 'wallet'
  if (emailDestination.value) return 'email'
  if (sponsorshipDestination.value || route.hash === '#membership') return 'membership'
  if (permissions.value.length && adminHashes.includes(route.hash)) return 'admin'
  return 'overview'
})
const showPanel = panel => !publicCitizens || activePanel.value === panel
const { t } = useI18n({ useScope: 'global' })
const sections = computed(() => [
  ['overview', '#overview', 'Overview', 'Overview'],
  ['wallet', walletAddressHash, 'Receiving address', 'Address'],
  ...(!publicCitizens ? [['mining', miningHash, 'Mining Pool', 'Mining']] : []),
  ['email', '#email-preferences', 'Email', 'Email'],
  ['membership', '#membership', 'Membership', 'Membership'],
  ...(sharedAccountAuth ? [['security', '#account-security', t('accountSecurity.heading'), 'Security']] : []),
  ...(permissions.value.length ? [['admin', adminHash, t('adminArea.tab'), t('adminArea.tab')]] : []),
])
const primarySectionIds = new Set(['overview', 'wallet', 'security'])
const primarySections = computed(() => sections.value.filter(([panel]) => primarySectionIds.has(panel)))
const secondarySections = computed(() => sections.value.filter(([panel]) => !primarySectionIds.has(panel)))
const secondaryActive = computed(() => secondarySections.value.some(([panel]) => panel === activePanel.value))

const accountClient = createSharedAccountClient()
const passkeyAvailable = ref(false)
// Values a browser or password manager placed in the server-rendered inputs
// before hydration. v-model would otherwise reset them to '' when it mounts.
let prehydrationAuth = null
onBeforeMount(() => {
  if (typeof document === 'undefined') return
  const read = (id) => document.getElementById(id)?.value ?? ''
  prehydrationAuth = { email: read('citizens-auth-email'), password: read('citizens-auth-password') }
})
onMounted(() => {
  if (prehydrationAuth) {
    if (prehydrationAuth.email && !email.value) email.value = prehydrationAuth.email
    if (prehydrationAuth.password && !password.value) password.value = prehydrationAuth.password
    prehydrationAuth = null
  }
  passkeyAvailable.value = supportsPasskey()
  void consumeVaseFragmentAuth()
})
onBeforeUnmount(() => { stopVaseQrPolling() })
const mode = ref(publicCitizens ? 'signin' : 'signup')
const signupEmail = ref('')
const emailInput = ref(null)
const emailOnly = computed(() => mode.value === 'recover' || mode.value === 'verify'
  || (mailboxEnrollment && mode.value === 'signup'))
const email = ref('')
const password = ref('')
const passwordInput = ref(null)
const confirmation = ref('')
let enrollmentToken = ''
const enrollmentEmail = ref('')
const showPassword = ref(false)
const requestedEmail = ref('')
let requestedAt = 0
const member = ref(null)
// An account service from before roles only says "admin", which allows all.
const permissions = computed(() => member.value?.permissions ?? (member.value?.admin ? ['people', 'roles', 'send', 'updates'] : []))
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
const newsletterStatus = computed(() => (localMemberPilot ? { // it copies the choice to a mailing list
  local: 'Email delivery is paused in this preview. You can still save your choice.',
  off: 'Email updates are off.',
  pending: 'Your choice is saved. The mailing list update is pending. Reload to check again.',
  subscribed: 'The mailing list confirmed your last opt-in.',
  unsubscribed: 'The mailing list confirmed your last opt-out.',
  suppressed: 'The mailing list kept email updates off for this address.',
  unconfirmed: 'Your choice is saved. Mailing list confirmation is unavailable.',
} : {
  on: 'Email updates are on.',
  off: 'Email updates are off.',
  unsubscribed: 'Email updates are off: you unsubscribed through your mail program.',
  suppressed: 'Email updates are off: the mail service reported that mail to this address came back or was marked as unwanted.',
})[member.value?.newsletterDelivery])
const loading = ref(true)
const authHeading = ref(null)
const citizensRail = ref(null)
const citizensRailHeight = ref(0)
const drawerOpen = ref(false)
const drawerButton = ref(null)
const miningPanel = ref(null)
const miningActive = ref(false)
const shellMiningStatus = ref(null)
const stoppedFromShell = ref(false)

watch(citizensRail, (rail, _oldRail, onCleanup) => {
  if (!rail) return
  const measure = () => { citizensRailHeight.value = Math.ceil(rail.getBoundingClientRect().height) }
  measure()
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(measure)
  observer.observe(rail)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

function setMiningActive(active) {
  miningActive.value = active
  if (active) stoppedFromShell.value = false
}

async function stopMiningFromShell() {
  miningPanel.value?.stopMiningFromShell()
  stoppedFromShell.value = true
  await nextTick()
  shellMiningStatus.value?.focus({ preventScroll: true })
}
const firstSteps = ref(null)
const meetupReturn = ref(null)
const tradeReturn = ref(null)
const tradeCode = ref('')
const busy = ref(false)
const message = ref('')
const error = ref('')
const serviceUnavailable = ref(false)
const vaseWebUrl = 'https://wallet.lotus.net/'
const vaseMiningUrl = `${vaseWebUrl}#mine`
// Mainnet unless the member chose the testnet; see the switch above the
// receiving address.
const { caip2: networkCaip2, explorerBase } = useCitizensNetwork()
const explorerUrl = computed(() => explorerBase.value + '/')
const meetupCode = ref('')
const meetupKey = 'lotus.pending-meetup.v1'
const listingCode = /^listing-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const meetupListing = computed(() => listingCode.test(meetupCode.value) ? meetupCode.value : '')
const verificationReturn = computed(() => '/review/account/?verified=1' +
  (accountDestination.value || (meetupListing.value ? '#meetup=' + meetupListing.value : '')))
const sponsorship = computed(() => member.value?.sponsorship)
const patreon = ref(null)
const patreonMessage = ref('')
const patreonError = ref('')
const adminTab = computed({
  get: () => adminTabs.value.find(({ value }) => value === (route.hash === adminPeopleHash ? 'people' : 'updates'))?.value ?? adminTabs.value[0]?.value,
  // A plain string keeps /citizens/. An object would go to this page's own
  // path, /review/account/, and load the page again.
  set: (tab) => { void router.replace(tab === 'people' ? adminPeopleHash : adminHash) },
})
const adminTabs = computed(() => [
  { value: 'updates', label: t('adminArea.updates') },
  { value: 'people', label: t('adminArea.people') },
].filter(({ value }) => permissions.value.includes(value)))
const membershipTab = ref('card')
const membershipTabs = computed(() => [
  { value: 'card', label: t('citizensUi.membershipTabs.card') },
  { value: 'print', label: t('citizensUi.membershipTabs.print') },
  { value: 'support', label: t('citizensUi.membershipTabs.support') },
  { value: 'editions', label: t('citizensUi.membershipTabs.editions') },
])
watch(sponsorshipDestination, (isSponsor) => {
  if (isSponsor) membershipTab.value = 'support'
}, { immediate: true })
const cardRecognition = computed(() => patreon.value?.cardTitle || sponsorship.value?.title || '')
const cardEntitledCents = computed(() => patreon.value?.patronStatus === 'active_patron' ? (patreon.value?.entitledCents || 0) : 0)
const cardShowTitle = computed(() => {
  if (patreon.value?.linked && patreon.value?.patronStatus === 'active_patron') return Boolean(patreon.value.showTitle)
  if (sponsorship.value?.hasCustomer) return Boolean(sponsorship.value.showTitle)
  return true
})
const activeMemberTier = computed(() => resolveTier({
  recognition: cardRecognition.value,
  entitledCents: cardEntitledCents.value,
  showTitle: cardShowTitle.value,
}))
const unlockedEditions = computed(() => unlockedTiers(activeMemberTier.value.id))
const preferredEdition = ref('')
const citizenProfile = ref({
  handle: '',
  displayName: '',
  city: '',
  publicEnabled: false,
  publicUrl: '',
  avatarUrl: '',
  backMode: 'standard',
  cardTagline: '',
  acceptsXpi: false,
  showStamps: false,
  stamps: [],
})
const cardQrUrl = computed(() => {
  if (citizenProfile.value.publicEnabled && citizenProfile.value.handle) {
    return `https://lotus.net/citizens/@${citizenProfile.value.handle}`
  }
  return 'https://lotus.net/citizens/'
})
const cardQrCaption = computed(() => {
  if (citizenProfile.value.publicEnabled && citizenProfile.value.handle) {
    return `@${citizenProfile.value.handle}`
  }
  return 'lotus.net/citizens'
})
const displayedEdition = computed(() => {
  if (!cardShowTitle.value) return 'citizen'
  if (preferredEdition.value && unlockedEditions.value.some(t => t.id === preferredEdition.value)) {
    return preferredEdition.value
  }
  return activeMemberTier.value.id
})

async function loadPatreon() {
  try {
    patreon.value = await citizensFetch('/api/member/patreon', { retry: 0 })
  } catch {
    patreon.value = null
  }
}

async function connectPatreon() {
  if (busy.value) return
  busy.value = true
  patreonError.value = ''
  patreonMessage.value = ''
  try {
    const result = await citizensFetch('/api/member/patreon/connect', { method: 'POST', body: {}, retry: 0 })
    if (result?.authorizeUrl) location.assign(result.authorizeUrl)
  } catch (failure) {
    patreonError.value = failure.data?.message || failure.data?.error || 'Could not start Patreon connection.'
  } finally {
    busy.value = false
  }
}

async function togglePatreonTitle(checked) {
  if (busy.value) return
  busy.value = true
  patreonError.value = ''
  patreonMessage.value = ''
  try {
    patreon.value = await citizensFetch('/api/member/patreon/title', {
      method: 'POST',
      retry: 0,
      body: { showTitle: Boolean(checked) },
    })
    patreonMessage.value = patreon.value?.showTitle
      ? 'Your Patreon tier will appear on your Lotusia card.'
      : 'Your Patreon tier is hidden from your Lotusia card.'
  } catch (failure) {
    patreonError.value = failure.data?.message || failure.data?.error || 'Could not update card badge preference.'
  } finally {
    busy.value = false
  }
}

async function disconnectPatreon() {
  if (busy.value) return
  busy.value = true
  patreonError.value = ''
  patreonMessage.value = ''
  try {
    patreon.value = await citizensFetch('/api/member/patreon/disconnect', { method: 'POST', body: {}, retry: 0 })
    patreonMessage.value = 'Patreon disconnected. Your Lotusia Citizens membership is unchanged.'
  } catch (failure) {
    patreonError.value = failure.data?.message || failure.data?.error || 'Could not disconnect Patreon.'
  } finally {
    busy.value = false
  }
}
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
// Reka SelectItem rejects value === '', so the default option uses a sentinel.
const SPONSOR_DEFAULT = 'default'
const sponsorSelectValue = computed({
  get: () => (sponsorChoice.value === '' ? SPONSOR_DEFAULT : sponsorChoice.value),
  set: (value) => { sponsorChoice.value = value === SPONSOR_DEFAULT ? '' : value },
})
const sponsorOptions = computed(() => {
  const configured = sponsorship.value?.customAmounts
  if (!configured) return []
  return [
    { value: SPONSOR_DEFAULT, label: usd(configured.defaultCents) },
    ...suggestions.value.filter(value => value !== configured.defaultCents)
      .map(cents => ({ value: String(cents), label: usd(cents) })),
    { value: 'other', label: 'Other amount' },
  ]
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
  if (chosenMonthlyCents.value !== null) void sponsor('checkout', { amountCents: chosenMonthlyCents.value })
}

function showMember(value) {
  if (member.value?.meetupSession !== value?.meetupSession) meetupSummary.value = null
  if (member.value?.distributionSession !== value?.distributionSession) testFundsState.value = null
  if (member.value?.email !== value?.email) {
    drawerOpen.value = false
    stoppedFromShell.value = false
    stripeCheck.value = 'stored'
    sponsorChoice.value = ''
    customSponsorship.value = ''
    patreon.value = null
  }
  member.value = value
  if (value) {
    serviceUnavailable.value = false
    signupEmail.value = ''
    if (patreon.value === null) void loadPatreon()
  }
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

function readEmailChangeLink() {
  if (!sharedAccountAuth || !location.hash.startsWith('#email-change=')) return false
  const match = /^#email-change=([a-zA-Z0-9_-]{43})$/.exec(location.hash)
  history.replaceState(history.state, '', location.pathname + location.search)
  void router.replace({ hash: '#account-security' })
  emailChangeToken.value = match?.[1] ?? ''
  if (!match) error.value = t('accountSecurity.emailLinkInvalid')
  else message.value = t('accountSecurity.emailLinkNotice')
  return true
}
function dismissEmailChangeLink() {
  emailChangeToken.value = ''
}
async function emailChanged() {
  dismissEmailChangeLink()
  try {
    showMember(await citizensFetch('/api/member', { retry: 0 }))
    message.value = t('accountSecurity.emailChanged')
    void router.replace({ hash: '#account-security' })
  } catch { await accountSessionChanged() }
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
  if (readEmailChangeLink()) return
  if (readEnrollmentLink() && !loading.value) {
    await resolveEnrollmentEmail()
    await nextTick()
    if (document.activeElement === document.body) authHeading.value?.focus()
  }
}

async function resolveEnrollmentEmail() {
  if (!publicCitizens) return
  const token = enrollmentToken
  if (!token) return
  try {
    const result = await citizensFetch('/api/auth/enrollment-details', { method: 'POST', retry: 0, body: { token } })
    if (enrollmentToken === token) enrollmentEmail.value = result.email
  } catch (failure) {
    if (enrollmentToken !== token) return
    setMode('signup')
    error.value = failure.data?.code === 'INVALID_ENROLLMENT_TOKEN'
      ? 'This account link is invalid or has expired. Request a new link.'
      : 'We couldn’t open this account link. Reopen it from your inbox to try again.'
  }
}

const onEnrollmentHashChange = () => {
  void handleEnrollmentHash()
}

onBeforeUnmount(() => {
  if (mailboxEnrollment) window.removeEventListener('hashchange', onEnrollmentHashChange)
})

onNuxtReady(async () => {
  const root = document.documentElement
  const knownGuest = publicCitizens && !citizensApiOrigin && root.hasAttribute('data-citizens-guest')
  readEmailChangeLink()
  const fromEnrollmentLink = readEnrollmentLink()
  if (mailboxEnrollment) window.addEventListener('hashchange', onEnrollmentHashChange)
  const entry = new URL(location.href)
  const tradeInvitation = localMemberPilot ? tradeInvitationFromHash(entry.hash) : ''
  tradeCode.value = tradeInvitation
  try {
    if (tradeInvitation) sessionStorage.setItem(pendingTradeInvitationKey, tradeInvitation)
    else if (localMemberPilot && entry.searchParams.has('verified')) tradeCode.value = sessionStorage.getItem(pendingTradeInvitationKey) ?? ''
    else sessionStorage.removeItem(pendingTradeInvitationKey)
  } catch { /* Keep the link usable when storage is unavailable. */ }
  const patreonReturn = entry.searchParams.get('patreon')
  if (!fromEnrollmentLink && patreonReturn) {
    membershipTab.value = 'support'
    entry.searchParams.delete('patreon')
    history.replaceState(history.state, '', entry.pathname + entry.search + entry.hash)
    if (patreonReturn === 'linked') patreonMessage.value = 'Patreon connected and membership tier synced.'
    else if (patreonReturn === 'cancelled') patreonMessage.value = 'Patreon connection was cancelled.'
    else if (patreonReturn === 'auth_required') patreonError.value = 'Sign in to Citizens before connecting Patreon.'
    else patreonError.value = 'Could not complete Patreon tier sync. Please try again.'
  }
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
    if (!knownGuest) {
      try {
        showMember(await citizensFetch('/api/member', { retry: 0 }))
        if (member.value) await loadPatreon()
      } catch (failure) {
        if (failure.status !== 401 && failure.statusCode !== 401) throw failure
      }
    }
    if (fromEnrollmentLink && !member.value) await resolveEnrollmentEmail()
  } catch (failure) {
    if (failure.status !== 401 && failure.statusCode !== 401) {
      if (publicCitizens) serviceUnavailable.value = true
      else error.value = 'The member service is unavailable.'
    }
  } finally {
    loading.value = false
    if (publicCitizens) {
      root.removeAttribute('data-citizens-guest')
      root.removeAttribute('data-citizens-deep-link')
    }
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
  // Both tabs of the admin area start at its one title. Its id is no hash of a
  // tab, or the router would move the focus there on each change of tab.
  const heading = document.getElementById(adminHashes.includes(destination) ? 'admin-title' : destination.slice(1))
  if (!heading?.getClientRects().length) return
  heading.focus({ preventScroll: true })
  heading.scrollIntoView({ block: publicCitizens ? 'start' : 'center', behavior: 'instant' })
}

function focusFirstFunds() {
  if (firstFundsDestination.value && document.activeElement === document.body) focusAccountDestination()
}

function focusSettledAccountDestination(hash) {
  const focusBeforeScroll = document.activeElement
  // Wait for the drawer height and router's hash scroll before focusing a section.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const previousControlHidden = document.activeElement === document.body && !focusBeforeScroll?.getClientRects().length
    if (route.hash === hash && (document.activeElement === focusBeforeScroll || previousControlHidden)) {
      focusAccountDestination(hash || '#overview')
    }
  }))
}

function focusAccountLink(event, hash) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  if (!publicCitizens || route.hash === hash) {
    if (drawerOpen.value) {
      drawerOpen.value = false
      focusSettledAccountDestination(hash)
    } else {
      focusAccountDestination(hash)
    }
  }
}

function closeDrawerFromKeyboard(event) {
  if (!drawerOpen.value || !drawerButton.value?.getClientRects().length) return
  event.preventDefault()
  drawerOpen.value = false
  drawerButton.value.focus({ preventScroll: true })
}

const citizensPanelHashes = new Set(['', '#overview', '#membership', walletAddressHash, miningHash, sponsorshipHash, ...adminHashes, ...emailHashes])
if (firstFundsPilot) citizensPanelHashes.add(firstFundsHash)
if (sharedAccountAuth) citizensPanelHashes.add('#account-security')
watch(() => route.hash, (hash, previous) => {
  if (!publicCitizens || !member.value) return
  if (adminHashes.includes(hash) && adminHashes.includes(previous)) return // the focus stays on the tab
  drawerOpen.value = false
  if (!citizensPanelHashes.has(hash)) return
  focusSettledAccountDestination(hash)
}, { flush: 'post' })

watch(() => route.query.signin, () => {
  if (publicCitizens && !loading.value && !member.value) void switchMode('signin')
})

watch([member, () => publicCitizens ? '' : accountDestination.value, loading], ([account, , pending]) => {
  const destination = accountDestination.value
  if (pending || !destination || stripeReturn || document.activeElement !== document.body) return
  if (account) focusAccountDestination()
  else if ([firstFundsHash, miningHash, walletAddressHash].includes(destination)) authHeading.value?.focus()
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
  enrollmentEmail.value = ''
  showPassword.value = false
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

async function useDifferentEmail() {
  await switchMode('signup')
  await nextTick()
  emailInput.value?.focus()
}

async function submit(event, signupCard = false) {
  if (busy.value || loading.value) return
  const form = event.currentTarget
  const submittedMode = signupCard ? 'signup' : mode.value
  // Password managers and some paste paths set .value without a Vue-visible
  // input event; trust the live field when it differs from the model.
  const liveEmail = emailInput.value?.value
  if (liveEmail && liveEmail !== email.value) email.value = liveEmail
  const livePassword = passwordInput.value?.value
  if (livePassword && livePassword !== password.value) password.value = livePassword
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    if (submittedMode === 'recover') {
      await citizensFetch('/api/auth/request-password-reset', {
        method: 'POST',
        body: { email: email.value.trim() },
      })
      message.value = 'If this email belongs to a verified account, check for a reset link.'
    } else if (submittedMode === 'enroll') {
      if (publicCitizens && !enrollmentEmail.value) return
      if (password.value !== confirmation.value) {
        error.value = 'The passwords must match.'
        return
      }
      if (sharedAccountAuth) {
        const session = await accountClient.registerOpaque(password.value, {
          purpose: 'enroll', token: enrollmentToken,
          lotusUpdates: event.submitter?.value !== 'account-only',
        })
        session.exportKey.fill(0)
        password.value = ''
        enrollmentToken = ''
        enrollmentEmail.value = ''
        showMember(await citizensFetch('/api/member'))
        mode.value = 'signin'
        message.value = t('accountSecurity.enrolled')
      } else {
        await citizensFetch('/api/auth/complete-enrollment', {
          method: 'POST',
          retry: 0,
          body: {
            token: enrollmentToken, password: password.value,
            ...(publicCitizens && { lotusUpdates: event.submitter?.value !== 'account-only' }),
          },
        })
        if (publicCitizens) email.value = enrollmentEmail.value
        await switchMode('signin')
        message.value = 'Account created. Sign in with the password you just chose.'
      }
    } else if (mailboxEnrollment && (submittedMode === 'signup' || submittedMode === 'verify')) {
      const address = (signupCard ? signupEmail.value : email.value).trim()
      if (address.toLowerCase() === requestedEmail.value.toLowerCase() && Date.now() - requestedAt < 120_000) {
        await switchMode('inbox')
        return
      }
      await citizensFetch('/api/auth/start-enrollment', {
        method: 'POST',
        retry: 0,
        body: { email: address },
      })
      requestedEmail.value = address
      requestedAt = Date.now()
      await switchMode('inbox')
    } else if (submittedMode === 'verify') {
      await citizensFetch('/api/auth/send-verification-email', {
        method: 'POST',
        body: { email: email.value.trim(), callbackURL: verificationReturn.value },
      })
      message.value = 'If the account still needs verification, check for a new link.'
    } else if (submittedMode === 'signup') {
      await citizensFetch('/api/auth/sign-up/email', {
        method: 'POST',
        body: { name: 'Lotus member', email: email.value.trim(), password: password.value, callbackURL: verificationReturn.value },
      })
      setMode('signin')
      message.value = 'Follow the verification link before signing in.'
    } else {
      if (sharedAccountAuth) {
        const session = await accountClient.loginOpaque(email.value, password.value)
        session.exportKey.fill(0)
      } else {
        await citizensFetch('/api/auth/sign-in/email', {
          method: 'POST',
          body: { email: email.value.trim(), password: password.value },
        })
      }
      showMember(await citizensFetch('/api/member'))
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
    if (publicCitizens && (!failure.statusCode || failure.statusCode === 404 || failure.statusCode >= 500)) {
      serviceUnavailable.value = true
    } else if (failure.statusCode === 429) error.value = 'Too many attempts. Wait a moment and try again.'
    else if (submittedMode === 'enroll' && (failure.data?.code === 'INVALID_ENROLLMENT_TOKEN' || failure.data?.code === 'INVALID_TOKEN')) {
      await switchMode('signup')
      error.value = 'This account link is invalid or has expired. Request a new link.'
    } else if (submittedMode === 'enroll') {
      const serverMsg = typeof failure.data?.error === 'string' && failure.data.error.trim()
        ? failure.data.error.trim()
        : typeof failure.data?.message === 'string' && failure.data.message.trim()
          ? failure.data.message.trim()
          : ''
      error.value = serverMsg || (failure.data?.code === 'ACCOUNT_UNTRUSTED'
        ? 'Security verification failed. Refresh the page and try again.'
        : 'Your password could not be saved. Your verification link may have expired — request a new link and try again.')
    }
    else if (mailboxEnrollment && (submittedMode === 'signup' || submittedMode === 'verify')) {
      error.value = 'An account link could not be requested. Check your email address and try again.'
    } else if (failure.data?.code === 'EMAIL_NOT_VERIFIED') error.value = 'Verify your email before signing in.'
    else if (submittedMode === 'verify') error.value = 'A new link could not be requested. Check your email address and try again.'
    else if (submittedMode === 'recover') error.value = 'A reset link could not be requested. Try again shortly.'
    else error.value = submittedMode === 'signin' ? (sharedAccountAuth ? t('accountSecurity.signinFailed') : 'Sign-in failed. Check your email and password.') : 'The account could not be created. Try again.'
  } finally {
    if (sharedAccountAuth) password.value = ''
    busy.value = false
  }
}

async function signInPasskey() {
  if (busy.value || !passkeyAvailable.value) return
  busy.value = true
  error.value = ''
  try {
    const session = await accountClient.loginPasskey()
    session.prfKey?.fill(0)
    password.value = ''
    showMember(await citizensFetch('/api/member'))
    await nextTick()
    if (accountDestination.value) focusAccountDestination()
  } catch {
    error.value = t('accountSecurity.passkeyFailed')
  } finally {
    busy.value = false
  }
}

const vaseQrOpen = ref(false)
const vaseQrChallenge = ref(null)
const vaseQrStatus = ref('pending')
let vaseQrTimer = null

const vaseQrMatrix = computed(() => {
  const target = vaseQrChallenge.value?.qrUrl || ''
  if (!target) return null
  const { size, data } = encodeQr(target, { ecc: 'M' })
  let d = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y][x]) d += `M${x} ${y}h1v1h-1z`
    }
  }
  return { size, d }
})

function stopVaseQrPolling() {
  if (vaseQrTimer !== null) {
    window.clearInterval(vaseQrTimer)
    vaseQrTimer = null
  }
}

function closeVaseQrModal() {
  stopVaseQrPolling()
  vaseQrOpen.value = false
  vaseQrChallenge.value = null
  vaseQrStatus.value = 'pending'
}

function startVaseQrPolling(challenge) {
  stopVaseQrPolling()
  vaseQrChallenge.value = challenge
  vaseQrStatus.value = 'pending'
  vaseQrOpen.value = true
  const challengeId = challenge?.challengeId
  if (!challengeId) return

  vaseQrTimer = window.setInterval(async () => {
    if (!vaseQrOpen.value || vaseQrChallenge.value?.challengeId !== challengeId) {
      stopVaseQrPolling()
      return
    }
    try {
      const headers = challenge.pollToken ? { 'X-Lotus-Vase-Poll': challenge.pollToken } : undefined
      const res = await citizensFetch(`/api/member/vase-auth/status?challengeId=${encodeURIComponent(challengeId)}`, {
        method: 'GET',
        headers,
        retry: 0,
      })
      if (res?.status === 'approved') {
        closeVaseQrModal()
        password.value = ''
        showMember(await citizensFetch('/api/member'))
        await nextTick()
        if (accountDestination.value) focusAccountDestination()
      } else if (res?.status === 'expired') {
        vaseQrStatus.value = 'expired'
        stopVaseQrPolling()
      }
    } catch {
      // Transient network errors do not cancel the QR modal; next poll retries.
    }
  }, 2000)
}

async function refreshVaseQrChallenge() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const challenge = await citizensFetch('/api/member/vase-auth/challenge', {
      method: 'POST',
      body: { action: 'login' },
      retry: 0,
    })
    startVaseQrPolling(challenge)
  } catch {
    error.value = t('citizensAuth.vaseAuthFailed')
  } finally {
    busy.value = false
  }
}

async function consumeVaseFragmentAuth() {
  if (typeof window === 'undefined' || !window.location.hash) return
  let parsed
  try {
    parsed = parseAuthFragmentResponse(window.location.hash)
  } catch {
    return
  }
  window.history.replaceState(null, '', window.location.pathname + window.location.search)
  if (parsed.status !== 'ok' || !parsed.result || typeof parsed.result !== 'object') {
    if (parsed.status === 'error') {
      error.value = t('citizensAuth.vaseAuthFailed')
    }
    return
  }
  const authResult = parsed.result
  if (!authResult.scheme || !authResult.pubkey || !authResult.signature || !authResult.nonce) return
  busy.value = true
  error.value = ''
  try {
    await citizensFetch('/api/member/vase-auth/verify', {
      method: 'POST',
      body: {
        scheme: authResult.scheme,
        pubkey: authResult.pubkey,
        signature: authResult.signature,
        origin: authResult.origin,
        nonce: authResult.nonce,
        issuedAt: authResult.issuedAt,
        expiresAt: authResult.expiresAt,
        action: authResult.action || 'login',
        ...(authResult.chainAddresses ? { chainAddresses: authResult.chainAddresses } : {}),
      },
      retry: 0,
    })
    password.value = ''
    showMember(await citizensFetch('/api/member'))
    await nextTick()
    if (accountDestination.value) focusAccountDestination()
  } catch {
    error.value = t('citizensAuth.vaseAuthFailed')
  } finally {
    busy.value = false
  }
}

async function signInWithVase() {
  if (busy.value) return
  // Sign-in asks for a chain by name: mainnet, or the testnet when the member
  // chose it. Vase answers a request on a page loaded for the chain it names,
  // whichever network that browser has chosen. The account is the same on
  // both: the proof is of the wallet key, not of a chain.
  const targetCaip2 = networkCaip2.value
  if (!targetCaip2) {
    error.value = t('citizensAuth.vaseAuthFailed')
    return
  }
  busy.value = true
  error.value = ''
  let challenge = null
  const fetchChallenge = async () => {
    if (!challenge) {
      challenge = await citizensFetch('/api/member/vase-auth/challenge', {
        method: 'POST',
        body: { action: 'login' },
        retry: 0,
      })
    }
    return challenge
  }
  try {
    let authResult
    try {
      authResult = await requestWalletAuth({
        transport: 'extension',
        requestedChains: [targetCaip2],
        challenge: async () => {
          const ch = await fetchChallenge()
          return {
            nonce: ch.nonce,
            issuedAt: ch.issuedAt,
            expiresAt: ch.expiresAt,
            action: ch.action || 'login',
            statement: 'Sign in to Lotusia Citizens',
          }
        },
      })
    } catch (extErr) {
      if (extErr instanceof WalletConnectClientError && extErr.code === 'unavailable') {
        const ch = await fetchChallenge()
        if (ch?.qrUrl) {
          startVaseQrPolling(ch)
          return
        }
      }
      throw extErr
    }
    await citizensFetch('/api/member/vase-auth/verify', {
      method: 'POST',
      body: {
        scheme: authResult.scheme,
        pubkey: authResult.pubkey,
        signature: authResult.signature,
        origin: authResult.origin,
        nonce: authResult.nonce,
        issuedAt: authResult.issuedAt,
        expiresAt: authResult.expiresAt,
        action: authResult.action,
        ...(authResult.chainAddresses ? { chainAddresses: authResult.chainAddresses } : {}),
      },
      retry: 0,
    })
    password.value = ''
    showMember(await citizensFetch('/api/member'))
    await nextTick()
    if (accountDestination.value) focusAccountDestination()
  } catch (err) {
    if (err instanceof WalletConnectClientError && err.code === 'unavailable') {
      error.value = t('citizensAuth.vaseNotInstalled')
    } else {
      error.value = t('citizensAuth.vaseAuthFailed')
    }
  } finally {
    busy.value = false
  }
}

async function retryService() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    showMember(await citizensFetch('/api/member', { retry: 0 }))
    serviceUnavailable.value = false
  } catch (failure) {
    if (failure.status === 401 || failure.statusCode === 401) {
      serviceUnavailable.value = false
    } else {
      serviceUnavailable.value = true
    }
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
    const saved = await citizensFetch('/api/member', {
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

async function clearSignedInState() {
  showMember(null)
  sponsorMessage.value = ''
  sponsorError.value = ''
  clearMeetup()
  meetupCode.value = ''
  clearTradeInvitation()
  tradeCode.value = ''
  email.value = ''
  signupEmail.value = ''
  dismissEmailChangeLink()
  setMode('signin')
  await nextTick()
  if (document.activeElement === document.body) authHeading.value?.focus({ preventScroll: true })
}
async function currentSessionRevoked() {
  await clearSignedInState()
  message.value = t('accountSecurity.sessionSignedOut')
}
async function signOut() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await citizensFetch('/api/auth/sign-out', { method: 'POST', body: {} })
    await clearSignedInState()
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
    const result = await citizensFetch('/api/member/sponsorship/' + action, {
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

async function changeSponsorRecognition(show) {
  await sponsor('title', { show: Boolean(show) })
}
</script>

<template>
  <main id="content" tabindex="-1" class="article" :data-ui-theme="publicCitizens && !member ? 'lotus-dark' : undefined" :class="{ 'citizens-console': publicCitizens, 'citizens-auth-screen': publicCitizens && !member }">
    <h1 v-if="!publicCitizens || member">{{ publicCitizens ? 'Citizens' : 'Your Lotus account' }}</h1>
    <p v-if="!publicCitizens && hostedReview">Use this account to take part in Lotus and manage your email preferences.</p>
    <p v-else-if="!publicCitizens">Private pilot. Use a test email and a password you haven’t used anywhere else.</p>
    <p v-if="message && (!publicCitizens || member)" role="status">{{ message }}</p>
    <p v-if="error && (!publicCitizens || member)" role="alert">{{ error }}</p>
    <p v-if="loading" class="session-status" role="status">Checking your session…</p>
    <div v-if="member" :class="{ 'citizens-dashboard': publicCitizens }">
      <div v-if="publicCitizens" ref="citizensRail" class="citizens-rail" @keydown.esc="closeDrawerFromKeyboard">
      <nav id="citizens-sections" class="citizens-sections" aria-label="Citizens sections">
        <div class="citizens-primary-tabs" :class="{ 'four-tabs': primarySections.length === 3 }">
          <NuxtLink v-for="[panel, target, label, shortLabel] in primarySections"
            :key="panel" :to="target" :aria-label="label" :aria-current="activePanel === panel ? 'page' : undefined"
            @click="focusAccountLink($event, target)">
            <span class="nav-icon" aria-hidden="true">
              <svg v-if="panel === 'overview'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5"/></svg>
              <svg v-else-if="panel === 'wallet'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M16 12h2"/></svg>
              <svg v-else-if="panel === 'mining'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
              <svg v-else-if="panel === 'security'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            </span>
            <span class="nav-label-full">{{ label }}</span>
            <span class="nav-label-short">{{ shortLabel }}</span>
          </NuxtLink>
          <LotusDialog v-model:open="drawerOpen" size="drawer" class="citizens-more-dialog"
            :title="t('citizensUi.moreTitle')" :close-label="t('citizensUi.close')">
            <template #trigger>
            <button ref="drawerButton" type="button" class="citizens-more-tab"
              :class="{ active: drawerOpen || secondaryActive }">
              <span class="nav-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><circle cx="5" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="19" cy="12" r="1.75"/></svg>
              </span>
              <span class="nav-label-short">{{ t('citizensUi.more') }}</span>
            </button>
            </template>
            <nav class="citizens-more-list" :aria-label="t('citizensUi.moreTitle')">
              <NuxtLink v-for="[panel, target, label] in secondarySections" :key="panel" :to="target"
                :aria-current="activePanel === panel ? 'page' : undefined" @click="focusAccountLink($event, target)">{{ label }}</NuxtLink>
              <a :href="vaseWebUrl" target="_blank" rel="noopener noreferrer">Vase</a>
              <a :href="explorerUrl" target="_blank" rel="noopener noreferrer">Explorer</a>
              <button type="button" :disabled="busy" @click="signOut">Sign out</button>
            </nav>
          </LotusDialog>
        </div>
        <div class="citizens-secondary-sheet">
          <NuxtLink v-for="[panel, target, label] in secondarySections"
            :key="panel" :to="target" :aria-current="activePanel === panel ? 'page' : undefined"
            @click="focusAccountLink($event, target)">
            <span class="nav-icon" aria-hidden="true">
              <svg v-if="panel === 'email'" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M22 7l-10 6L2 7"/></svg>
              <svg v-else-if="panel === 'membership'" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
              <svg v-else-if="panel === 'admin'" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4"/><path d="M18 14.6c2.1.8 3.5 2.7 3.5 5.4"/></svg>
            </span>
            <span class="nav-label-full">{{ label }}</span>
          </NuxtLink>
          <a :href="vaseWebUrl" target="_blank" rel="noopener noreferrer" aria-label="Vase (opens in a new tab)">
            <span class="nav-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/></svg>
            </span>
            <span class="nav-label-full">Vase</span>
          </a>
          <a :href="explorerUrl" target="_blank" rel="noopener noreferrer" aria-label="Explorer (opens in a new tab)">
            <span class="nav-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3a14.5 14.5 0 0 0 0 18 14.5 14.5 0 0 0 0-18"/><path d="M3 12h18"/></svg>
            </span>
            <span class="nav-label-full">Explorer</span>
          </a>
          <button class="rail-action" type="button" :disabled="busy" @click="signOut">
            <span class="nav-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
            </span>
            <span class="nav-label-full">Sign out</span>
          </button>
        </div>
      </nav>
      <div v-if="!showPanel('mining') && (miningActive || stoppedFromShell)" class="citizens-mining-status">
        <p ref="shellMiningStatus" role="status" tabindex="-1">{{ miningActive ? 'Mining active' : 'Mining stopped.' }}</p>
        <button v-if="miningActive" class="secondary-action" type="button" @click="stopMiningFromShell">Stop mining</button>
      </div>
      </div>
      <div class="citizens-panel" :style="{ '--citizens-rail-height': citizensRailHeight + 'px' }">
      <div v-show="showPanel('overview')">
      <p id="overview" tabindex="-1" class="citizens-identity">Signed in as <strong>{{ member.email }}</strong></p>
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
      <template v-if="publicCitizens">
        <section ref="firstSteps" class="citizens-home-hero" aria-labelledby="testnet-mining-hero-heading">
          <p class="citizens-eyebrow">Public testnet · Practice XPI</p>
          <h2 id="testnet-mining-hero-heading">Testnet Mining &amp; Payouts</h2>
          <p>{{ t('memberMining.accountHint') }}</p>
          <div class="citizens-hero-actions">
            <NuxtLink :to="miningHash" class="citizens-btn-primary" @click="focusAccountLink($event, miningHash)">Open Mining Pool</NuxtLink>
            <NuxtLink v-if="member.canLinkWallet" :to="walletAddressHash" class="citizens-btn-secondary"
              @click="focusAccountLink($event, walletAddressHash)">Save Vase address</NuxtLink>
            <a class="citizens-btn-secondary" :href="vaseMiningUrl" target="_blank" rel="noopener noreferrer">{{ t('memberMining.openVase') }}</a>
          </div>
        </section>

        <section class="citizens-card citizens-first-three" aria-labelledby="first-three-heading">
          <h2 id="first-three-heading">First 3 things to try</h2>
          <ol class="citizens-try-list">
            <li><strong>Send 1 XPI in Vase:</strong> Make a self-custodial payment with no public social feed and track it through confirmation.</li>
            <li><strong>Back an outcome on ClearForecasts:</strong> Try live testnet markets using practice XPI.</li>
            <li><strong>Trade on PadmaSwap or bid on BidEnvelope:</strong> Preview the exact amount, network fee, and outcome before you sign.</li>
          </ol>
        </section>

        <section class="citizens-card citizens-launchpad" aria-labelledby="launchpad-heading">
          <h2 id="launchpad-heading">Ecosystem Launchpad</h2>
          <div class="launchpad-group">
            <h3>Live Now</h3>
            <div class="launchpad-grid">
              <a class="launchpad-item" :href="vaseWebUrl" target="_blank" rel="noopener noreferrer">
                <strong>Vase Web ↗</strong>
                <span>Zero-install browser wallet for sending and receiving test XPI.</span>
              </a>
              <a class="launchpad-item" :href="explorerUrl" target="_blank" rel="noopener noreferrer">
                <strong>Lotus Explorer ↗</strong>
                <span>Inspect live transactions, blocks, and confirmations.</span>
              </a>
              <a class="launchpad-item" href="https://rapture.im/" target="_blank" rel="noopener noreferrer">
                <strong>Rapture ↗</strong>
                <span>Private encrypted messaging and forums with built-in Lotus payments.</span>
              </a>
            </div>
          </div>
          <div class="launchpad-group">
            <h3>Testnet Previews <span class="launchpad-note">(wallet connect coming soon)</span></h3>
            <div class="launchpad-grid">
              <a class="launchpad-item launchpad-preview" href="https://staging.padmaswap.com" target="_blank" rel="noopener noreferrer">
                <strong>PadmaSwap ↗</strong>
                <span>Non-custodial token swaps and partial-fill limit orders.</span>
              </a>
              <a class="launchpad-item launchpad-preview" href="https://staging.clearforecasts.com" target="_blank" rel="noopener noreferrer">
                <strong>ClearForecasts ↗</strong>
                <span>Non-custodial testnet prediction markets and bounded futures.</span>
              </a>
              <a class="launchpad-item launchpad-preview" href="https://staging.bidenvelope.com" target="_blank" rel="noopener noreferrer">
                <strong>BidEnvelope ↗</strong>
                <span>Snipe-free, sealed-bid online auctions.</span>
              </a>
              <a class="launchpad-item launchpad-preview" href="https://staging.fairclassifieds.com" target="_blank" rel="noopener noreferrer">
                <strong>FairClassifieds ↗</strong>
                <span>Direct local and community marketplace preview.</span>
              </a>
            </div>
          </div>
        </section>

        <section class="citizen-tasks" aria-labelledby="testnet-heading">
          <h2 id="testnet-heading">Your Citizens account</h2>
          <div class="citizen-task-list">
            <NuxtLink v-if="member.canLinkWallet" :to="walletAddressHash" class="citizen-task"
              @click="focusAccountLink($event, walletAddressHash)">
              <strong>Vase receiving address</strong>
              <span>Save your Vase address to receive test XPI.</span>
            </NuxtLink>
            <NuxtLink :to="miningHash" class="citizen-task" @click="focusAccountLink($event, miningHash)">
              <strong>Mining Pool</strong>
              <span>{{ t('memberMining.accountHint') }}</span>
            </NuxtLink>
            <NuxtLink to="#email-preferences" class="citizen-task" @click="focusAccountLink($event, '#email-preferences')">
              <strong>Lotus Updates</strong>
              <span>Choose whether to receive release notes and news by email.</span>
            </NuxtLink>
            <NuxtLink to="#membership" class="citizen-task" @click="focusAccountLink($event, '#membership')">
              <strong>Membership</strong>
              <span>View your member card and see how to support Lotus development.</span>
            </NuxtLink>
          </div>
        </section>
      </template>
      <section v-else ref="firstSteps" class="member-form" aria-labelledby="first-step-title">
        <h2 id="first-step-title">Pick a first step</h2>
        <NuxtLink v-if="member.miningSession" :to="miningHash"
          @click="focusAccountLink($event, miningHash)">Mine test XPI</NuxtLink>
        <a v-else-if="member.canLinkWallet" :href="vaseMiningUrl" target="_blank" rel="noopener noreferrer">{{ t('memberMining.openVase') }}</a>
        <NuxtLink v-if="member.canLinkWallet" :to="walletAddressHash"
          @click="focusAccountLink($event, walletAddressHash)">Receive test XPI from someone</NuxtLink>
        <NuxtLink v-if="firstFundsPilot && testFundsAction" :to="{ path: '/review/account/', hash: firstFundsHash }"
          @click="focusAccountLink($event, firstFundsHash)">{{ testFundsAction }}</NuxtLink>
        <NuxtLink v-if="canUseMeetups" to="/review/meetups/#find-a-meetup">Find a meetup</NuxtLink>
        <NuxtLink v-if="localMemberPilot" to="/review/trade/">Offer or find something in a trade group</NuxtLink>
        <NuxtLink v-if="canUseMeetups" to="/review/meetups/">Host or join a shared meetup</NuxtLink>
        <NuxtLink v-if="localMemberPilot" to="/review/merch/#merch-interest-heading">Help choose the first Lotus merch sample</NuxtLink>
      </section>
      <p v-if="!publicCitizens"><NuxtLink to="/review/account/#email-preferences" @click="focusAccountLink($event, '#email-preferences')">Manage email preferences</NuxtLink></p>
      </div>
      <div v-show="showPanel('membership')" id="membership" class="membership-panel" tabindex="-1">
      <LotusTabs
        v-model="membershipTab"
        class="membership-tabs"
        :items="membershipTabs"
        :aria-label="t('citizensUi.membershipTabs.label')"
      />
      <div v-show="membershipTab === 'card'" class="membership-tab-body">
      <LotusiaCard
        :recognition="cardRecognition"
        :entitled-cents="cardEntitledCents"
        :show-title="cardShowTitle"
        :tier="displayedEdition"
        :display-name="citizenProfile.displayName"
        :city="citizenProfile.city"
        :member-label="citizenProfile.handle ? `@${citizenProfile.handle}` : member.email"
        :qr-url="cardQrUrl"
        :qr-caption="cardQrCaption"
        :avatar-url="citizenProfile.avatarUrl"
        :back-mode="citizenProfile.backMode"
        :card-tagline="citizenProfile.cardTagline"
        :accepts-xpi="Boolean(citizenProfile.acceptsXpi)"
        :stamps="citizenProfile.showStamps ? (citizenProfile.stamps || []) : []"
        show-exports
      />
      <div v-if="unlockedEditions.length > 1 && cardShowTitle" class="edition-picker" role="group" aria-label="Choose unlocked card edition">
        <span>Card finish:</span>
        <button
          v-for="ed in unlockedEditions"
          :key="ed.id"
          type="button"
          class="edition-pill"
          :class="{ active: displayedEdition === ed.id }"
          @click="preferredEdition = ed.id"
        >{{ ed.edition }}</button>
      </div>
      <CitizenProfileEditor :preferred-edition="displayedEdition" @updated="citizenProfile = $event" />
      </div>
      <div v-show="membershipTab === 'print'" class="membership-print-panel">
      <CitizenCardOrder
        :edition="displayedEdition"
        :display-name="citizenProfile.displayName"
        :card-city="citizenProfile.city"
      />
      </div>
      <section v-show="membershipTab === 'support'" class="membership-support-panel" aria-labelledby="support-title">
        <div ref="sponsorSummary" class="sponsor-summary">
          <h2 id="support-title" ref="sponsorHeading" tabindex="-1">Help fund Lotus development</h2>
          <p v-if="sponsorship && stripeCheck !== 'unavailable'">{{ sponsorshipStatus }}</p>
          <p v-if="sponsorMessage" role="status">{{ sponsorMessage }}</p>
          <p v-if="sponsorError" ref="sponsorAlert" tabindex="-1" role="alert">{{ sponsorError }}</p>
        </div>
        <p>Sponsorship helps pay for work you can follow, from <NuxtLink to="/wallets/">Vase wallet</NuxtLink>
          to the <NuxtLink to="/developers/explorer/">transaction explorer</NuxtLink> and tools for using Lotus together.
          Membership is free and every member has the same voice.</p>
        <template v-if="sponsorship">
          <p v-if="!sponsorship.customAmounts || !sponsorship.canSubscribe">Stripe test mode · {{ monthly }} per month · No real charge</p>
          <p v-else>Stripe test mode · No real charge</p>
          <p>You can cancel in Stripe and keep your Lotusia membership.</p>
          <template v-if="sponsorship.hasCustomer">
            <button type="button" :disabled="busy" @click="sponsor('portal')">Manage or cancel in Stripe</button>
            <button type="button" class="secondary-action" :aria-disabled="busy" @click="sponsor('refresh')">Refresh sponsorship status</button>
            <LotusSwitch v-if="hasRecognition" :model-value="Boolean(sponsorship.showTitle)" :disabled="busy"
              label="Show Sponsor on my card" @update:model-value="changeSponsorRecognition" />
          </template>
          <form v-if="sponsorship.canSubscribe && sponsorship.customAmounts" class="member-form" @submit.prevent="beginSponsorship">
            <label>Monthly amount in USD
              <LotusSelect v-model="sponsorSelectValue" :options="sponsorOptions" full-width
                :placeholder="t('citizensUi.sponsorPlaceholder')" :aria-label="t('citizensUi.sponsorPlaceholder')" />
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
        <div class="patreon-support-box">
          <h3>Support Lotus on Patreon</h3>
          <p>
            You can back independent, open-source Lotus development directly on Patreon. Paid tiers
            include Patron development notes and automatic role sync in the
            <a href="https://discord.gg/KECbh3JEmm" target="_blank" rel="noopener noreferrer">Lotusia Discord</a>.
            Citizens membership remains free for everyone with equal voice.
          </p>
          <p v-if="patreonMessage" role="status">{{ patreonMessage }}</p>
          <p v-if="patreonError" role="alert">{{ patreonError }}</p>
          <template v-if="patreon?.configured">
            <template v-if="patreon.linked">
              <p v-if="patreon.patronStatus === 'active_patron' && patreon.tierTitle">
                Patreon connected · Active tier: <strong>{{ patreon.tierTitle }}</strong>
              </p>
              <p v-else>Patreon connected · No active paid tier found on Lotus Patreon.</p>
              <LotusSwitch v-if="patreon.patronStatus === 'active_patron' && patreon.tierTitle"
                :model-value="Boolean(patreon.showTitle)" :disabled="busy"
                :label="`Show ${patreon.tierTitle} on my Lotusia card`" @update:model-value="togglePatreonTitle" />
              <div class="patreon-support-actions">
                <button type="button" class="secondary-action" :disabled="busy" @click="connectPatreon">Re-sync Patreon tier</button>
                <button type="button" class="quiet-action" :disabled="busy" @click="disconnectPatreon">Disconnect Patreon</button>
              </div>
            </template>
            <div v-else class="patreon-support-actions">
              <button type="button" :disabled="busy" @click="connectPatreon">Connect Patreon to sync tier</button>
              <a class="patreon-support-cta" href="https://www.patreon.com/c/lotusnet" target="_blank" rel="noopener noreferrer">Join on Patreon ↗</a>
            </div>
          </template>
          <p v-else class="patreon-support-actions">
            <a class="patreon-support-cta" href="https://www.patreon.com/c/lotusnet" target="_blank" rel="noopener noreferrer">Support Lotus on Patreon ↗</a>
          </p>
        </div>
      </section>
      <div v-show="membershipTab === 'editions'" class="membership-editions-panel">
        <CitizenTierGallery :active-tier-id="activeMemberTier.id" :initial-tier="activeMemberTier.id === 'citizen' ? 'patron' : activeMemberTier.id" />
      </div>
      </div>
      <MemberMeetupInbox v-if="canUseMeetups" v-show="showPanel('overview')" :key="member.meetupSession ?? member.email" :session="member.meetupSession"
        @session-changed="accountSessionChanged" @summary="showMeetupSummary" />
      <section v-show="showPanel('email')" class="email-preferences" aria-labelledby="email-preferences">
        <h2 id="email-preferences" tabindex="-1">Email preferences</h2>
        <p>Choose what Lotus emails you.<template v-if="canUseMeetups"> Meetup notices stay in your account.</template></p>
        <form class="member-form" aria-labelledby="newsletter-heading" @submit.prevent="save">
          <h3 id="newsletter-heading" tabindex="-1">Lotus Updates</h3>
          <p>New releases and ways to take part.</p>
          <p v-if="newsletterStatus" role="status">{{ newsletterStatus }}</p>
          <NuxtLink to="/updates/">Read Lotus Updates on the site</NuxtLink>
          <LotusSwitch v-model="subscribed" :disabled="busy" label="Send me Lotus Updates" />
          <button type="submit" :aria-disabled="busy">Save email preference</button>
        </form>
        <MemberMeetupEmail v-if="canUseMeetups" :key="member.meetupSession ?? member.email" :session="member.meetupSession"
          @session-changed="accountSessionChanged" />
      </section>
      <MemberAccountSecurity v-if="sharedAccountAuth && showPanel('security')" :key="member.email" :email="member.email" :email-change-token="emailChangeToken"
        @session-changed="accountSessionChanged" @email-changed="emailChanged" @dismiss-email-change="dismissEmailChangeLink" @current-session-revoked="currentSessionRevoked" />
      <MemberWalletAddress v-if="member.canLinkWallet" :key="member.email" :email="member.email"
        :separate-mining="publicCitizens" :show-wallet="showPanel('wallet')" :show-mining="showPanel('mining')"
        :mining-url="vaseMiningUrl" @session-changed="accountSessionChanged" />
      <section v-else-if="publicCitizens && !member.miningSession" v-show="showPanel('mining')" class="member-form">
        <h2 id="member-mining-heading" tabindex="-1">Mining Pool</h2>
        <a class="citizens-btn-primary" :href="vaseMiningUrl" target="_blank" rel="noopener noreferrer">{{ t('memberMining.openVase') }}</a>
      </section>
      <div v-show="showPanel('wallet')">
      <MemberDistributionAddress v-if="member.distributionSession" :key="member.distributionSession"
        :session="member.distributionSession" :show-unavailable="firstFundsDestination"
        @ready="focusFirstFunds" @session-changed="accountSessionChanged" @request-state="showTestFundsState" />
      <section v-else-if="firstFundsDestination" class="member-form" aria-labelledby="distribution-heading">
        <h2 id="distribution-heading" tabindex="-1">Test XPI requests</h2>
        <p>Test XPI requests are unavailable right now. Check this page again later.</p>
      </section>
      </div>
      <MemberMining v-if="!hostedReview || (member.miningSession && (!publicCitizens || !member.canLinkWallet))" v-show="showPanel('mining')"
        ref="miningPanel" :key="member.miningSession ?? member.email" :session="member.miningSession" :active="showPanel('mining')"
        @session-changed="accountSessionChanged" @mining-active="setMiningActive" />
      <section v-if="permissions.length && showPanel('admin')" :key="member.email" class="membership-panel admin-panel" aria-labelledby="admin-title">
        <h2 id="admin-title" tabindex="-1">{{ t('adminArea.tab') }}</h2>
        <LotusTabs v-model="adminTab" :items="adminTabs" :aria-label="t('adminArea.tab')" keep-mounted>
          <template #tab-updates><MemberUpdates :can-send="permissions.includes('send')" @sign-in-again="signOut" /></template>
          <template #tab-people><MemberAdmin /></template>
        </LotusTabs>
      </section>
      <p v-if="!publicCitizens"><button class="secondary-action" type="button" :disabled="busy" @click="signOut">Sign out</button></p>
      </div>
    </div>
    <section v-else-if="publicCitizens && serviceUnavailable" class="auth-card citizens-fallback" role="alert" aria-labelledby="citizens-unavailable-heading">
      <h1 id="citizens-unavailable-heading" ref="authHeading" tabindex="-1" class="auth-card-title">Citizens sign-in is temporarily unavailable</h1>
      <p class="auth-card-subtitle">The Citizens account service could not be reached right now. You can still use Vase Web and explore the Lotus testnet while sign-in recovers.</p>
      <div class="citizens-hero-actions">
        <a class="citizens-btn-primary" :href="vaseWebUrl" target="_blank" rel="noopener noreferrer">Open Vase Web ↗</a>
        <a class="citizens-btn-secondary" :href="explorerUrl" target="_blank" rel="noopener noreferrer">Open Explorer ↗</a>
        <button class="secondary-action" type="button" :disabled="busy" @click="retryService">Try again</button>
      </div>
    </section>
    <section v-else-if="mode === 'inbox'" class="auth-card" aria-labelledby="inbox-heading">
      <component :is="publicCitizens ? 'h1' : 'h2'" id="inbox-heading" ref="authHeading" tabindex="-1" class="auth-card-title">Check your inbox</component>
      <p class="auth-card-subtitle">If this address can create an account, a link is on its way to <strong>{{ requestedEmail }}</strong>.</p>
      <p class="auth-card-note">It can take a minute. Check your spam folder if it doesn’t arrive.</p>
      <div class="auth-inline-actions">
        <button class="auth-secondary-btn" type="button" @click="useDifferentEmail">Use a different email</button>
        <button class="auth-secondary-btn" type="button" @click="switchMode('signin')">Back to sign in</button>
      </div>
    </section>
    <div v-else class="auth-shell">
      <form
        class="auth-card"
        :class="{ 'auth-pending': loading || (publicCitizens && mode === 'enroll' && !enrollmentEmail) }"
        :inert="loading || (publicCitizens && mode === 'enroll' && !enrollmentEmail)"
        aria-labelledby="auth-heading"
        autocomplete="on"
        method="post"
        @submit.prevent="submit"
      >
        <component :is="publicCitizens ? 'h1' : 'h2'" id="auth-heading" ref="authHeading" tabindex="-1" class="auth-card-title">
          {{ ({
            recover: 'Reset your password',
            verify: 'Get a new verification link',
            signup: t('citizensAuth.createHeading'),
            signin: publicCitizens ? t('citizensAuth.signInHeading') : t('citizensAuth.signIn'),
            enroll: 'Choose your password',
          })[mode] }}
        </component>
        <p v-if="publicCitizens && mode === 'signin'" class="auth-card-subtitle">{{ t('citizensAuth.subtitle') }}</p>
        <p v-else-if="mode === 'signup'" class="auth-card-subtitle">
          {{ publicCitizens || hostedReview ? t('citizensAuth.joinFree') : 'Join Lotusia for free to find or host meetups. You can join without a wallet.' }}
        </p>

        <UiTabs
          v-if="mode === 'signin' || mode === 'signup'"
          decoupled
          :model-value="mode"
          :items="[
            { value: 'signin', label: t('citizensAuth.signIn'), class: 'auth-tab', disabled: busy },
            { value: 'signup', label: t('citizensAuth.createTab'), class: 'auth-tab', disabled: busy },
          ]"
          :aria-label="t('citizensAuth.signIn')"
          list-class="auth-tabs"
          @update:model-value="switchMode"
        />

        <UiBanner v-if="message && publicCitizens" tone="info" rounded class="auth-banner auth-banner-status">{{ message }}</UiBanner>
        <UiBanner v-if="error && publicCitizens" tone="error" rounded role="alert" class="auth-banner auth-banner-error">{{ error }}</UiBanner>

        <UiBanner v-if="mode === 'recover' && sharedAccountAuth" tone="warning" rounded role="note" class="auth-banner auth-banner-error">{{ t('accountSecurity.resetWarning') }}</UiBanner>
        <p v-if="emailDestination" class="auth-card-note">Sign in to change your email preferences.</p>
        <p v-if="miningDestination" class="auth-card-note"><a :href="vaseMiningUrl" target="_blank" rel="noopener noreferrer">{{ t('memberMining.openVase') }}</a></p>
        <p v-if="walletAddressDestination" class="auth-card-note">Create an account or sign in to save your Vase receiving address.</p>
        <p v-if="firstFundsDestination" class="auth-card-note">Verify your email and sign in to request test XPI for Vase.</p>
        <p v-if="sponsorshipDestination" class="auth-card-note">After signing in, you can see what sponsorship supports and decide whether to try it.</p>
        <template v-if="tradeCode">
          <p class="auth-card-note">Once you sign in, you can return to the trade invitation and choose whether to join.</p>
          <p class="auth-card-note">If you verify your email in another tab, sign in there and reopen the original invitation.</p>
        </template>
        <NuxtLink v-if="mode === 'signup' && !publicCitizens && !hostedReview && !meetupCode && !tradeCode" to="/review/meetups/#find-a-meetup">
          Browse meetups before joining
        </NuxtLink>

        <div v-if="mode !== 'enroll'" class="auth-field">
          <label for="citizens-auth-email">{{ t('citizensAuth.email') }}</label>
          <input
            id="citizens-auth-email"
            ref="emailInput"
            v-model="email"
            type="email"
            name="username"
            autocomplete="username"
            placeholder="you@example.com"
            required
            :disabled="busy"
          >
        </div>
        <div v-else-if="publicCitizens" class="auth-field">
          <label for="citizens-enroll-email">Account email</label>
          <input id="citizens-enroll-email" :value="enrollmentEmail" type="email" name="username" autocomplete="username" readonly>
        </div>

        <div v-if="!emailOnly" class="auth-field">
          <div class="auth-field-header">
            <label for="citizens-auth-password">{{ mode === 'enroll' ? 'New password' : t('citizensAuth.password') }}</label>
            <button
              v-if="mode === 'signin'"
              type="button"
              class="auth-inline-link"
              :disabled="busy"
              @click="switchMode('recover')"
            >{{ t('citizensAuth.forgotPassword') }}</button>
          </div>
          <input
            id="citizens-auth-password"
            ref="passwordInput"
            v-model="password"
            :type="showPassword ? 'text' : 'password'"
            name="password"
            :autocomplete="mode === 'signin' ? 'current-password' : 'new-password'"
            :minlength="mode === 'signin' ? undefined : 12"
            maxlength="128"
            required
            :disabled="busy"
          >
          <UiPasswordStrength v-if="mode === 'enroll'" :password="password" :min-length="12" />
        </div>

        <div v-if="mode === 'enroll'" class="auth-field">
          <div class="auth-field-header">
            <label for="citizens-enroll-confirm">Confirm new password</label>
            <span
              v-if="confirmation.length > 0"
              class="pw-match-badge"
              :class="password === confirmation ? 'is-match' : 'is-mismatch'"
            >{{ password === confirmation ? '✓ Passwords match' : 'Passwords don’t match' }}</span>
          </div>
          <input
            id="citizens-enroll-confirm"
            v-model="confirmation"
            :type="showPassword ? 'text' : 'password'"
            autocomplete="new-password"
            minlength="12"
            maxlength="128"
            required
            :disabled="busy"
          >
        </div>

        <p v-if="mode === 'enroll' || (!mailboxEnrollment && mode === 'signup')" class="auth-card-note">Use at least 12 characters.</p>
        <button
          v-if="publicCitizens && mode === 'enroll'"
          class="quiet-action"
          type="button"
          :disabled="busy"
          @click="showPassword = !showPassword"
        >{{ showPassword ? 'Hide password' : 'Show password' }}</button>

        <template v-if="publicCitizens && mode === 'enroll'">
          <p class="auth-card-note">Get release news and ways to take part by email. You can turn it off anytime.</p>
          <button class="auth-primary-btn" type="submit" value="account-and-updates" :disabled="busy || password.length < 12 || password !== confirmation">Create account and get updates</button>
          <button class="auth-secondary-btn" type="submit" value="account-only" :disabled="busy || password.length < 12 || password !== confirmation">Create account only</button>
        </template>
        <button v-else class="auth-primary-btn" type="submit" :disabled="busy">{{ ({
          recover: 'Request a reset link',
          verify: 'Send verification link',
          signup: mailboxEnrollment ? t('citizensAuth.emailLink') : 'Create account',
          signin: t('citizensAuth.signInWithPassword'),
          enroll: 'Create account',
        })[mode] }}</button>

        <template v-if="mode === 'signin'">
          <div class="auth-divider" aria-hidden="true"><span>{{ t('citizensAuth.orContinueWith') }}</span></div>
          <div class="auth-provider-grid">
            <button class="auth-secondary-btn" type="button" :disabled="busy" @click="signInWithVase">
              {{ t('citizensAuth.signInWithVase') }}
            </button>
            <button
              v-if="sharedAccountAuth && passkeyAvailable"
              class="auth-secondary-btn"
              type="button"
              :disabled="busy"
              @click="signInPasskey"
            >
              {{ t('citizensAuth.continueWithPasskey') }}
            </button>
          </div>
        </template>

        <p v-if="mode === 'signin' && !mailboxEnrollment" class="auth-help">
          <span>{{ t('citizensAuth.signInHelp') }}</span>
          <button type="button" class="auth-inline-link" :disabled="busy" @click="switchMode('verify')">{{ t('citizensAuth.newVerificationLink') }}</button>
        </p>

        <LotusDialog :open="vaseQrOpen" size="sm" class="vase-qr-dialog"
          :title="t('citizensAuth.vaseQrTitle')" :description="t('citizensAuth.vaseQrDescription')"
          :close-label="t('citizensUi.close')" @update:open="(open) => { if (!open) closeVaseQrModal() }">
              <div v-if="vaseQrMatrix" class="vase-qr-frame">
                <svg
                  class="vase-qr-svg"
                  :viewBox="`-4 -4 ${vaseQrMatrix.size + 8} ${vaseQrMatrix.size + 8}`"
                  role="img"
                  :aria-label="t('citizensAuth.vaseQrTitle')"
                >
                  <rect :x="-4" :y="-4" :width="vaseQrMatrix.size + 8" :height="vaseQrMatrix.size + 8" fill="#ffffff" rx="2" />
                  <path :d="vaseQrMatrix.d" fill="#1b1122" />
                </svg>
              </div>
              <p class="vase-qr-status" :class="{ expired: vaseQrStatus === 'expired' }">
                {{ vaseQrStatus === 'expired' ? t('citizensAuth.vaseQrExpired') : t('citizensAuth.vaseQrWaiting') }}
              </p>
              <div class="vase-qr-actions">
                <button
                  v-if="vaseQrStatus === 'expired'"
                  class="auth-primary-btn"
                  type="button"
                  :disabled="busy"
                  @click="refreshVaseQrChallenge"
                >
                  {{ t('citizensAuth.vaseQrRefresh') }}
                </button>
                <a
                  v-if="vaseQrChallenge?.webVaseUrl"
                  class="auth-secondary-btn vase-qr-link"
                  :href="vaseQrChallenge.webVaseUrl"
                >
                  {{ t('citizensAuth.vaseQrOpenWeb') }}
                </a>
                <button class="auth-secondary-btn" type="button" @click="closeVaseQrModal">
                    {{ t('citizensAuth.vaseQrCancel') }}
                  </button>
              </div>
        </LotusDialog>

        <button
          v-if="mode !== 'signin' && mode !== 'signup'"
          class="auth-secondary-btn"
          type="button"
          :disabled="busy"
          @click="switchMode('signin')"
        >Back to sign in</button>
      </form>
      <p v-if="publicCitizens" class="auth-trust-footnote">{{ t('citizensAuth.trustFootnote') }}</p>
    </div>
    <CitizenTierGallery v-if="!member && !loading" initial-tier="benefactor" />
    <p v-if="!publicCitizens"><NuxtLink to="/community/">Visit the Lotus community</NuxtLink></p>
  </main>
</template>

<style scoped>
.session-status { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); }
.auth-pending { visibility: hidden; }
:global(html[data-citizens-guest]:not([data-citizens-deep-link]) .auth-pending) { visibility: visible; }
.citizens-console { min-block-size: 80svh; margin-block-start: 1.25rem; }
.citizens-console > h1 {
  margin: 0 0 .5rem;
  font-size: clamp(2rem, 4.5vw, 3rem);
  color: #3b1644;
}
.citizens-subtitle {
  margin: 0 0 .5rem;
  max-inline-size: 56ch;
  font-size: clamp(1.04rem, 1.4vw, 1.18rem);
  line-height: 1.55;
  color: #2b222e;
}
.citizens-trust-note {
  margin: 0 0 1.25rem;
  max-inline-size: 58ch;
  padding: .65rem .9rem;
  border-inline-start: 3px solid #884a8b;
  border-radius: .35rem;
  background: #f6edf8;
  font-size: .92rem;
  line-height: 1.48;
  color: #413644;
}
.citizens-console:has(.citizens-dashboard) {
  container: citizens-workspace / inline-size;
  min-block-size: 0;
  width: auto;
  margin: 0;
}
.citizens-console:has(.citizens-dashboard) > h1 {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
.citizens-console:has(.citizens-dashboard) > :is([role="status"], [role="alert"]):not(.session-status) {
  margin: .65rem clamp(.75rem, 3vw, 2rem);
}
.citizens-dashboard {
  --rail-text: #f8edf9;
  --rail-muted: #e2c7ea;
  --rail-hover: #3a2745;
  --rail-active: #54315f;
  --rail-line: #674775;
  --rail-focus: #f2aefa;
  display: grid;
  grid-template-columns: minmax(11rem, 15rem) minmax(0, 1fr);
  min-block-size: calc(100svh - 3.5rem);
  background: #25152e;
}
.citizens-panel {
  min-inline-size: 0;
  padding: clamp(.9rem, 4vw, 3rem);
  border-inline-start: 1px solid #e4d7e7;
  background: linear-gradient(#faf6fb, #fff 21rem);
}
.citizens-rail {
  position: sticky;
  inset-block-start: 0;
  align-self: start;
  max-block-size: 100svh;
  overflow-y: auto;
}
.citizens-sections {
  display: grid;
  align-content: start;
  gap: .3rem;
  margin: 0;
  padding: 1.1rem .85rem;
}
.citizens-mining-status {
  display: grid;
  gap: .5rem;
  margin: 0 .85rem .85rem;
  padding: .6rem;
  border: 1px solid var(--rail-line);
  border-radius: .65rem;
  background: var(--rail-hover);
  color: var(--rail-text);
}
.citizens-mining-status p { margin: 0; font-size: .875rem; }
.citizens-mining-status .secondary-action {
  border-color: var(--rail-muted);
  color: var(--rail-text);
  font-size: .875rem;
}
.citizens-identity { margin: 0 0 1.35rem; font-size: .875rem; color: #5d4b61; }
.citizens-home-hero,
.citizens-card {
  margin: 0 0 1.35rem;
  padding: clamp(1rem, 2.5vw, 1.6rem);
  border: 1px solid #e3d3e8;
  border-radius: 1rem;
  background: #fff;
  box-shadow: 0 .55rem 1rem -.75rem #54244e38;
}
.citizens-home-hero {
  border-color: #d9c0e0;
  background: linear-gradient(150deg, #faf4fc, #f3e6f7);
}
.citizens-eyebrow {
  margin: 0 0 .35rem;
  text-transform: uppercase;
  letter-spacing: .08em;
  font-size: .78rem;
  font-weight: 800;
  color: var(--purple);
}
.citizens-home-hero h2,
.citizens-card h2 {
  margin: 0 0 .55rem;
  padding: 0;
  border: 0;
  font-size: clamp(1.35rem, 2.4vw, 1.85rem);
  color: #3b1644;
}
.citizens-home-hero > p:not(.citizens-eyebrow) {
  margin: 0;
  max-inline-size: 62ch;
  line-height: 1.55;
  color: #2b222e;
}
.citizens-hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .65rem .85rem;
  margin-top: 1.05rem;
}
.citizens-btn-primary,
.citizens-btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: .55rem 1.15rem;
  border-radius: 2rem;
  font-weight: 700;
  text-decoration: none;
  line-height: 1.2;
}
.citizens-btn-primary {
  background: #54244e;
  color: #fff;
  border: 1px solid #54244e;
}
.citizens-btn-primary:hover { filter: brightness(1.12); }
.citizens-btn-secondary {
  background: #fff;
  color: #54244e;
  border: 1px solid #54244e;
}
.citizens-btn-secondary:hover { background: #faf4fc; }
.citizens-try-list {
  display: grid;
  gap: .65rem;
  margin: .35rem 0 0;
  padding-inline-start: 1.3rem;
  line-height: 1.55;
  color: #2b222e;
}
.launchpad-group + .launchpad-group {
  margin-top: 1.25rem;
  padding-top: 1.1rem;
  border-top: 1px solid #ece2ef;
}
.launchpad-group h3 {
  margin: 0 0 .65rem;
  font-size: 1.02rem;
  font-weight: 800;
  color: #3b1644;
}
.launchpad-note {
  font-weight: 600;
  font-size: .88rem;
  color: #5d4b61;
}
.launchpad-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
  gap: .75rem;
}
.launchpad-item {
  display: grid;
  align-content: start;
  gap: .3rem;
  min-inline-size: 0;
  padding: .85rem 1rem;
  border: 1px solid #e3d3e8;
  border-radius: .75rem;
  background: linear-gradient(#fff 45%, #faf6fb);
  color: #54244e;
  text-decoration: none;
}
.launchpad-item:is(:hover, :focus-visible) {
  border-color: #884a8b;
  background: #f1e5f2;
}
.launchpad-item span {
  color: #413644;
  font-size: .9rem;
  line-height: 1.42;
}
.launchpad-preview {
  border-style: dashed;
}
.member-form.citizens-fallback {
  max-inline-size: min(100%, 36rem);
  margin-inline: auto;
}
.citizen-tasks h2 { margin: 0 0 .95rem; padding: 0; border: 0; font-size: clamp(1.35rem, 2.4vw, 1.85rem); color: #3b1644; }
.citizen-task-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: .85rem; }
.citizen-task {
  display: grid;
  align-content: start;
  gap: .45rem;
  min-inline-size: 0;
  padding: clamp(.85rem, 2vw, 1.35rem);
  border: 1px solid #e3d3e8;
  border-block-start: 3px solid #d4b3db;
  border-radius: .85rem;
  background: linear-gradient(#fff 42%, #faf6fb);
  box-shadow: 0 .55rem 1rem -.65rem #54244e45;
  color: #54244e;
  text-decoration: none;
}
.citizen-task:is(:hover, :focus-visible) { border-color: #884a8b; background: #f1e5f2; }
.citizen-task span { color: #413644; font-size: .92em; line-height: 1.45; }
.citizens-panel :deep(h2[id]) {
  scroll-margin-block-start: 1rem;
  margin-block-start: 0;
  padding-block-start: 0;
  border-block-start: 0;
  letter-spacing: -0.015em;
}
.citizens-panel:focus,
.membership-panel:focus {
  outline: none;
}
.membership-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.25rem;
  max-inline-size: 72rem;
}
.membership-tabs {
  justify-self: start;
}
.admin-panel > h2 { margin: 0; }
.admin-panel :deep(.lotus-tabs__list) { align-self: start; }
.admin-panel :deep(.lotus-tabs__content) { min-inline-size: 0; }
.membership-tab-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.25rem;
}
.membership-support-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
  max-inline-size: 56rem;
}
.membership-support-panel > :is(h2, h3, p) {
  margin: 0;
}
.membership-editions-panel {
  min-inline-size: 0;
}
.citizens-panel > .member-form {
  margin-block-start: 0;
}
.citizens-panel > :is(.email-preferences, .member-form) > h2:first-child,
.citizens-console .auth-form > h2:first-child {
  margin-block-start: 0;
  padding-block-start: 0;
  border-block-start: 0;
}
.citizens-primary-tabs,
.citizens-secondary-sheet {
  display: contents;
}
.citizens-more-tab,
.nav-label-short {
  display: none;
}
.nav-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  opacity: .86;
}
.citizens-sections :is(a, .rail-action) {
  display: flex;
  align-items: center;
  gap: .65rem;
  min-block-size: 44px;
  padding: .35rem .65rem;
  border: 0;
  border-radius: .5rem;
  color: var(--rail-text);
  font: inherit;
  font-weight: 700;
  line-height: inherit;
  text-align: start;
  text-decoration: none;
}
.citizens-sections .rail-action {
  justify-self: stretch;
  margin-block-start: .3rem;
  border-block-start: 1px solid var(--rail-line);
  background: transparent;
  color: var(--rail-muted);
}
.citizens-sections :is(a, .rail-action):hover { background: var(--rail-hover); text-decoration: underline; }
.citizens-sections [aria-current] {
  background: var(--rail-active);
  color: #fff;
  box-shadow: inset .22em 0 var(--rail-focus);
}
.citizens-sections :is(a, button):focus-visible,
.citizens-mining-status :is(p, button):focus-visible,
.citizens-drawer-toggle:focus-visible {
  outline: 3px solid var(--rail-focus);
  outline-offset: -3px;
}
.citizens-console .auth-form {
  padding: clamp(.9rem, 3vw, 1.7rem);
  border: 1px solid #e4d7e7;
  border-radius: 1rem;
  background: linear-gradient(145deg, #fff 30%, #faf6fb);
  box-shadow: 0 .85rem 1.8rem -.85rem #54244e45;
}
.citizens-auth-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem;
  align-items: start;
}
.citizens-auth-grid > .auth-form { max-inline-size: none; margin-block: 0; }
@media (max-width: 700px) {
  .citizens-auth-grid { grid-template-columns: minmax(0, 1fr); }
}
.auth-form input[readonly] { background: #f8f0f7; }
@container citizens-workspace (width > 48rem) {
  .citizens-dashboard {
    flex: 1;
    grid-template-rows: minmax(0, 1fr);
    min-block-size: 0;
  }

  .citizens-panel,
  .citizens-rail {
    min-block-size: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .citizens-panel {
    scrollbar-gutter: stable;
  }

  .citizens-rail {
    position: static;
    align-self: stretch;
    max-block-size: none;
  }
}
@container citizens-workspace (max-width: 48rem) {
  .citizens-dashboard { grid-template-columns: minmax(0, 1fr); }
  .citizens-panel {
    min-block-size: 15rem;
    border-inline-start: 0;
    padding-block-end: calc(5.5rem + env(safe-area-inset-bottom));
  }
  .citizens-rail {
    position: fixed;
    inset-block-start: auto;
    inset-inline: 0;
    inset-block-end: 0;
    z-index: 20;
    display: flex;
    flex-direction: column-reverse;
    max-block-size: calc(100svh - 3.5rem);
    overflow: visible;
    border-block-end: 0;
    border-block-start: 1px solid var(--rail-line);
    background: #25152e;
    box-shadow: 0 -.45rem 1.2rem -.35rem #25152e80;
    padding-block-end: env(safe-area-inset-bottom);
  }
  .citizens-sections {
    display: block;
    position: relative;
    max-block-size: none;
    padding: 0;
    overflow: visible;
  }
  .citizens-primary-tabs {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    align-items: stretch;
    gap: .15rem;
    padding: .3rem .35rem;
  }
  .citizens-primary-tabs.four-tabs {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .citizens-primary-tabs .nav-label-full { display: none; }
  .citizens-primary-tabs .nav-label-short {
    display: block;
    font-size: .72rem;
    font-weight: 600;
    line-height: 1.1;
    letter-spacing: .01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-inline-size: 100%;
  }
  .citizens-primary-tabs :is(a, .citizens-more-tab) {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: .22rem;
    min-block-size: 52px;
    padding: .35rem .2rem;
    border: 0;
    border-radius: .65rem;
    background: transparent;
    color: var(--rail-muted);
    font: inherit;
    text-decoration: none;
    cursor: pointer;
  }
  .citizens-primary-tabs :is(a[aria-current], .citizens-more-tab.active) {
    background: var(--rail-active);
    color: #fff;
    box-shadow: inset 0 .18em 0 var(--rail-focus);
  }
  .citizens-primary-tabs :is(a[aria-current], .citizens-more-tab.active) .nav-icon {
    opacity: 1;
  }
  .citizens-secondary-sheet {
    display: none;
    position: absolute;
    inset-inline: .6rem;
    inset-block-end: calc(100% + .45rem);
    flex-direction: column;
    gap: .2rem;
    padding: .5rem;
    border: 1px solid var(--rail-line);
    border-radius: .95rem;
    background: #25152e;
    box-shadow: 0 -.5rem 1.8rem rgba(18, 9, 24, .55);
  }
  .citizens-secondary-sheet :is(a, .rail-action) {
    inline-size: 100%;
    min-block-size: 44px;
    padding: .5rem .8rem;
    font-size: .92rem;
  }
  .citizens-secondary-sheet .rail-action {
    margin-block-start: .25rem;
    margin-inline-start: 0;
    border-inline-start: 0;
    border-block-start: 1px solid var(--rail-line);
    padding-block-start: .65rem;
    border-radius: .35rem .35rem .5rem .5rem;
  }
  .citizens-mining-status {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    margin: .5rem .6rem 0;
  }
  .citizens-panel :is([id][tabindex]),
  .citizens-panel :deep(h2[id]) {
    scroll-margin-block-start: 1rem;
  }
}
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
button.quiet-action { background: transparent; color: #54244e; border-color: transparent; padding-inline: .35rem; text-decoration: underline; }
button:is(:disabled, [aria-disabled="true"]) { opacity: .6; }
strong { overflow-wrap: anywhere; }
.edition-picker {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  margin-block: 0.75rem 1.25rem;
  font-size: 0.88rem;
  color: #4b3e54;
}
.edition-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding: 0.4rem 0.85rem;
  border: 1px solid #d4c0dc;
  border-radius: 999px;
  background: #fff;
  color: #362242;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
  box-sizing: border-box;
}
.edition-pill.active {
  background: var(--purple, #6b0080);
  border-color: var(--purple, #6b0080);
  color: #fff;
}
.patreon-support-box {
  display: grid;
  gap: .55rem;
  margin-block-start: .6rem;
  padding: 1rem 1.1rem;
  border: 1px solid #d9c0e0;
  border-radius: .75rem;
  background: #faf6fb;
}
.patreon-support-box h3, .patreon-support-box p { margin: 0; }
.patreon-support-box h3 { font-size: 1.08rem; color: #54244e; }
.patreon-support-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; margin-block-start: .25rem; }
.patreon-support-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: .55rem 1.05rem;
  border-radius: .45rem;
  background: var(--purple, #6b0080);
  color: #fff;
  font-weight: 700;
  text-decoration: none;
}
.patreon-support-cta:hover { background: #4c005d; color: #fff; text-decoration: underline; }

/* ── Modern centered Citizens Auth Card ────────────────────────────── */
.citizens-auth-screen {
  padding-block-start: clamp(.5rem, 2.5vw, 1.5rem);
}
.auth-shell {
  display: grid;
  justify-items: center;
  gap: .85rem;
  margin-block: .5rem 2.25rem;
}
.auth-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.05rem;
  inline-size: 100%;
  max-inline-size: 29.5rem;
  margin-inline: auto;
  padding: clamp(1.4rem, 4vw, 2.15rem);
  border: 1px solid #e4dbe8;
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 10px 28px -18px rgba(59, 22, 68, 0.25);
  box-sizing: border-box;
}
.auth-card-title {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: clamp(1.45rem, 3vw, 1.78rem);
  line-height: 1.2;
  letter-spacing: -0.02em;
  color: #1f1724;
}
.auth-card-subtitle {
  margin: -.35rem 0 .15rem;
  font-size: .96rem;
  line-height: 1.5;
  color: #5a4d60;
}
.auth-card-note {
  margin: 0;
  font-size: .9rem;
  line-height: 1.48;
  color: #5a4d60;
}
:deep(.auth-tabs) {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  border: 1px solid #e5dce8;
  border-radius: 10px;
  background: #f4eff6;
}
:deep(.auth-tab) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  justify-self: stretch;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding: .5rem .75rem;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #5a4d60;
  font-size: .95rem;
  font-weight: 600;
  cursor: pointer;
  box-sizing: border-box;
  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease;
}
:deep(.auth-tab:hover:not([data-state="active"])) {
  color: #221c25;
}
:deep(.auth-tab[data-state="active"]) {
  background: #fff;
  color: #1f1724;
  font-weight: 700;
  box-shadow: 0 1px 3px rgba(34, 28, 37, 0.12);
}
.auth-banner {
  margin: 0;
  padding: .65rem .85rem;
  border-radius: 8px;
  font-size: .9rem;
  line-height: 1.45;
}
.auth-banner-status {
  background: #f6edf8;
  border: 1px solid #dcc7e4;
  color: #3b1644;
}
.auth-banner-error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
}
.auth-field {
  display: grid;
  gap: .4rem;
}
.auth-field label {
  font-size: .92rem;
  font-weight: 700;
  color: #221c25;
}
.auth-field-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
}
.auth-field input {
  inline-size: 100%;
  min-block-size: 46px;
  padding: .65rem .85rem;
  border: 1px solid #d5cadb;
  border-radius: 8px;
  background: #fff;
  color: #1f1724;
  font: inherit;
  font-size: 1rem;
  box-sizing: border-box;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.auth-field input::placeholder {
  color: #8f8295;
}
.auth-field input:focus {
  outline: none;
  border-color: var(--purple, #6b0080);
  box-shadow: 0 0 0 3px rgba(107, 0, 128, 0.14);
}
.auth-inline-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding: .25rem .45rem;
  margin-block: -.45rem 0;
  margin-inline-end: -.45rem;
  border: 0;
  background: transparent;
  color: var(--purple, #6b0080);
  font-size: .85rem;
  font-weight: 600;
  cursor: pointer;
  box-sizing: border-box;
}
.auth-inline-link:hover {
  text-decoration: underline;
}
.auth-primary-btn {
  justify-self: stretch;
  inline-size: 100%;
  min-block-size: 48px;
  padding: .7rem 1rem;
  border: 1px solid #54244e;
  border-radius: 8px;
  background: #54244e;
  color: #fff;
  font-size: 1rem;
  font-weight: 700;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}
.auth-primary-btn:hover:not(:disabled) {
  background: var(--purple, #6b0080);
  border-color: var(--purple, #6b0080);
}
.auth-divider {
  display: flex;
  align-items: center;
  gap: .75rem;
  margin-block: .15rem;
  color: #6c5e72;
  font-size: .88rem;
}
.auth-divider::before,
.auth-divider::after {
  content: "";
  flex: 1;
  block-size: 1px;
  background: #e5dce8;
}
.auth-provider-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: .65rem;
}
.auth-secondary-btn {
  justify-self: stretch;
  inline-size: 100%;
  min-block-size: 46px;
  padding: .65rem .9rem;
  border: 1px solid #d5cadb;
  border-radius: 8px;
  background: #fff;
  color: #1f1724;
  font-size: .95rem;
  font-weight: 700;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}
.auth-secondary-btn:hover:not(:disabled) {
  background: #faf6fb;
  border-color: #bca8c5;
}
.auth-inline-actions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: .65rem;
}
.auth-help {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  margin: 0;
  font-size: .85rem;
  color: #6c5e72;
}
.auth-help .auth-inline-link { margin: 0; }
.auth-trust-footnote {
  margin: 0;
  max-inline-size: 44ch;
  text-align: center;
  font-size: .84rem;
  line-height: 1.5;
  color: #6c5e72;
}
</style>

<style>
.citizens-more-list { display: grid; gap: .25rem; }
.citizens-more-list :is(a, button) {
  display: flex;
  align-items: center;
  min-block-size: 44px;
  padding: .5rem .8rem;
  border: 0;
  border-radius: .5rem;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  text-decoration: none;
  cursor: pointer;
}
.citizens-more-list :is(a, button):hover { background: var(--lotus-surface-subtle, #f6f3f8); }
.citizens-more-list [aria-current] { font-weight: 700; }
.vase-qr-frame {
  margin: 0.25rem auto;
  padding: 0.75rem;
  border-radius: 0.9rem;
  background: #ffffff;
  width: 232px;
  height: 232px;
  display: grid;
  place-items: center;
}
.vase-qr-svg {
  width: 100%;
  height: 100%;
  display: block;
}
.vase-qr-status {
  margin: 0;
  font-size: 0.86rem;
  text-align: center;
  color: var(--lotus-ink-muted, #62586a);
}
.vase-qr-status.expired {
  color: #b45309;
  font-weight: 600;
}
.vase-qr-actions {
  display: grid;
  gap: 0.55rem;
  margin-top: 0.25rem;
}
.vase-qr-link {
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.pw-match-badge {
  font-size: 0.8rem;
  font-weight: 600;
}
.pw-match-badge.is-match { color: #047857; }
.pw-match-badge.is-mismatch { color: #b91c1c; }
.auth-card {
  margin-bottom: max(2.5rem, env(safe-area-inset-bottom));
}
</style>
