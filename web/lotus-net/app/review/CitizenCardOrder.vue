<script setup>
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'global' })
const { fetch: citizensFetch } = useCitizensApi()

const props = defineProps({
  edition: { type: String, default: 'citizen' },
  displayName: { type: String, default: '' },
  cardCity: { type: String, default: '' },
})

const loading = ref(true)
const submitting = ref(false)
const state = ref({
  configured: false,
  eligible: false,
  canOrderNow: false,
  packSize: 0,
  cooldownDays: 0,
  nextEligibleAt: '',
  orders: [],
})
const okMessage = ref('')
const errMessage = ref('')

const recipientName = ref('')
const addressLine1 = ref('')
const addressLine2 = ref('')
const cityLocality = ref('')
const region = ref('')
const postalCode = ref('')
const country = ref('US')

const nextDateText = computed(() => {
  if (!state.value.nextEligibleAt) return ''
  try {
    return new Date(state.value.nextEligibleAt).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  } catch {
    return state.value.nextEligibleAt.slice(0, 10)
  }
})

async function loadOrders() {
  loading.value = true
  try {
    state.value = await citizensFetch('/api/member/card-orders', { retry: 0 })
  } catch {
    state.value = { configured: false, eligible: false, canOrderNow: false, orders: [] }
  } finally {
    loading.value = false
  }
}

async function submitOrder() {
  if (submitting.value) return
  submitting.value = true
  okMessage.value = ''
  errMessage.value = ''
  try {
    const res = await citizensFetch('/api/member/card-orders', {
      method: 'POST',
      body: {
        edition: props.edition,
        displayName: props.displayName,
        cardCity: props.cardCity,
        recipientName: recipientName.value,
        addressLine1: addressLine1.value,
        addressLine2: addressLine2.value,
        cityLocality: cityLocality.value,
        region: region.value,
        postalCode: postalCode.value,
        country: country.value,
      },
      retry: 0,
    })
    state.value = res
    okMessage.value = t('citizenCardOrder.queuedMessage', { count: res.packSize || state.value.packSize })
  } catch (err) {
    errMessage.value = err?.data?.error || t('citizenCardOrder.orderError')
  } finally {
    submitting.value = false
  }
}

onMounted(loadOrders)
</script>

<template>
  <section class="cco" aria-labelledby="cco-heading">
    <h3 id="cco-heading">{{ t('citizenCardOrder.heading') }}</h3>
    <p class="cco-lead">
      {{ t('citizenCardOrder.lead') }}
    </p>

    <div class="cco-options">
      <div class="cco-box">
        <h4>{{ t('citizenCardOrder.option1Title') }}</h4>
        <p>
          {{ t('citizenCardOrder.option1BeforeStrong') }}<strong>{{ t('citizenCardOrder.option1Strong') }}</strong>{{ t('citizenCardOrder.option1BetweenStrongAndCode') }}<code>1086 × 636 px</code>{{ t('citizenCardOrder.option1BetweenCodeAndLink') }}<a href="https://www.moo.com/us/business-cards" target="_blank" rel="noopener noreferrer">MOO.com ↗</a>{{ t('citizenCardOrder.option1AfterLink') }}
        </p>
      </div>

      <div class="cco-box">
        <h4>{{ t('citizenCardOrder.option2Title') }}</h4>
        <p>
          {{ t('citizenCardOrder.option2Intro') }} <strong>{{ t('citizenCardOrder.option2StewardLabel') }}</strong> {{ t('citizenCardOrder.option2StewardSchedule') }}
          <strong>{{ t('citizenCardOrder.option2PatronLabel') }}</strong> {{ t('citizenCardOrder.option2PatronSchedule') }}
          <strong>{{ t('citizenCardOrder.option2BenefactorLabel') }}</strong> {{ t('citizenCardOrder.option2BenefactorSchedule') }}
        </p>

        <p v-if="okMessage" class="cco-ok" role="status">{{ okMessage }}</p>
        <p v-if="errMessage" class="cco-err" role="alert">{{ errMessage }}</p>

        <template v-if="!loading && state.configured">
          <template v-if="state.eligible">
            <p v-if="!state.canOrderNow && nextDateText" class="cco-cooldown">
              {{ t('citizenCardOrder.cooldownBeforeDate', { count: state.packSize }) }}<strong>{{ nextDateText }}</strong>{{ t('citizenCardOrder.cooldownAfterDate') }}
            </p>
            <form v-else class="cco-form" @submit.prevent="submitOrder">
              <p class="cco-ready">
                {{ t('citizenCardOrder.readyBeforeStrong') }}<strong>{{ t('citizenCardOrder.readyStrong', { count: state.packSize }) }}</strong>{{ t('citizenCardOrder.readyAfterStrong', { edition, days: state.cooldownDays }) }}
              </p>
              <div class="cco-grid">
                <label>{{ t('citizenCardOrder.recipientName') }}
                  <input v-model="recipientName" required maxlength="100" autocomplete="name">
                </label>
                <label>{{ t('citizenCardOrder.addressLine1') }}
                  <input v-model="addressLine1" required maxlength="140" autocomplete="address-line1">
                </label>
                <label>{{ t('citizenCardOrder.addressLine2') }}
                  <input v-model="addressLine2" maxlength="140" autocomplete="address-line2">
                </label>
                <label>{{ t('citizenCardOrder.city') }}
                  <input v-model="cityLocality" required maxlength="80" autocomplete="address-level2">
                </label>
                <label>{{ t('citizenCardOrder.region') }}
                  <input v-model="region" maxlength="80" autocomplete="address-level1">
                </label>
                <label>{{ t('citizenCardOrder.postalCode') }}
                  <input v-model="postalCode" required maxlength="24" autocomplete="postal-code">
                </label>
                <label>{{ t('citizenCardOrder.country') }}
                  <input v-model="country" required maxlength="2" :placeholder="t('citizenCardOrder.countryPlaceholder')" autocomplete="country">
                </label>
              </div>
              <LotusButton type="submit" :disabled="submitting">
                {{ submitting ? t('citizenCardOrder.submitting') : t('citizenCardOrder.submitButton', { count: state.packSize }) }}
              </LotusButton>
            </form>

            <ul v-if="state.orders?.length" class="cco-history">
              <li v-for="o in state.orders" :key="o.id">
                <strong>{{ t('citizenCardOrder.historyCards', { count: o.packSize, edition: o.edition }) }}</strong> → {{ o.destination }} ·
                <span>{{ o.status }}</span> · {{ o.createdAt.slice(0, 10) }}
              </li>
            </ul>
          </template>
          <p v-else class="cco-note">
            {{ t('citizenCardOrder.ineligibleBefore') }}<strong>{{ t('citizenCardOrder.ineligibleSteward') }}</strong>, <strong>{{ t('citizenCardOrder.ineligiblePatron') }}</strong>{{ t('citizenCardOrder.ineligibleOr') }}<strong>{{ t('citizenCardOrder.ineligibleBenefactor') }}</strong>{{ t('citizenCardOrder.ineligibleAfter') }}
          </p>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.cco {
  margin-block: 0;
  padding: 1.15rem 1.25rem;
  border: 1px solid #d9cbe0;
  border-radius: 1rem;
  background: #fbf8fd;
}
.cco h3 {
  margin: 0 0 0.35rem;
  font-size: 1.08rem;
  color: #361942;
}
.cco-lead {
  margin: 0 0 0.95rem;
  font-size: 0.9rem;
  color: #53445d;
}
.cco-options {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
  gap: 0.85rem;
  align-items: start;
}
.cco-box {
  padding: 0.9rem 1rem;
  border: 1px solid #e2d6e8;
  border-radius: 0.75rem;
  background: #fff;
}
.cco-box h4 {
  margin: 0 0 0.35rem;
  font-size: 0.94rem;
  color: #291633;
}
.cco-box p {
  margin: 0 0 0.6rem;
  font-size: 0.88rem;
  line-height: 1.48;
  color: #463850;
}
.cco-box p:last-child {
  margin-bottom: 0;
}
.cco-ok {
  padding: 0.5rem 0.75rem;
  border-radius: 0.5rem;
  background: #e3f6ef;
  color: #0b5d47;
  font-weight: 700;
}
.cco-err {
  padding: 0.5rem 0.75rem;
  border-radius: 0.5rem;
  background: #fde8ec;
  color: #8f162c;
  font-weight: 700;
}
.cco-cooldown,
.cco-ready,
.cco-note {
  font-size: 0.86rem;
}
.cco-form {
  display: grid;
  gap: 0.7rem;
  margin-top: 0.6rem;
}
.cco-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11.5rem, 1fr));
  gap: 0.55rem;
}
.cco-form label {
  display: grid;
  gap: 0.22rem;
  font-size: 0.8rem;
  font-weight: 700;
  color: #3a2a44;
}
.cco-form input {
  font: inherit;
  font-weight: 400;
  padding: 0.44rem 0.6rem;
  border: 1px solid #cbbad4;
  border-radius: 0.45rem;
  background: #fff;
  color: #201428;
}
.cco-form button {
  justify-self: start;
  padding: 0.52rem 1.05rem;
  border: 0;
  border-radius: 999px;
  background: var(--purple, #6b0080);
  color: #fff;
  font: inherit;
  font-size: 0.88rem;
  font-weight: 800;
  cursor: pointer;
}
.cco-history {
  margin: 0.75rem 0 0;
  padding-inline-start: 1.1rem;
  font-size: 0.83rem;
  color: #52425c;
}
</style>
