<script setup>
import { useI18n } from 'vue-i18n'
import { toCsv } from '~/utils/csv.mjs'

// The account service decides who may see this; this page only shows its answers.
const { t, te, locale } = useI18n({ useScope: 'global' })
const { fetch: citizensFetch } = useCitizensApi()
const people = ref(null)
const failed = ref(false)
// Searched here, so that nobody's address ends up in a request.
const search = ref('')

const day = value => value ? new Date(value).toLocaleDateString(locale.value, { dateStyle: 'medium', timeZone: 'UTC' }) : ''
const updatesText = ({ updates, updatesBy, updatesBlocked }) => {
  if (updatesBlocked) return t(updatesBlocked === 'suppressed' ? 'adminArea.updatesRejected' : 'adminArea.updatesUnsubscribed')
  const state = t(updates ? 'adminArea.on' : 'adminArea.off')
  return updatesBy ? `${state} (${t(updatesBy === 'us' ? 'adminArea.byUs' : 'adminArea.byMember')})` : state
}
// Roles come only to those who may see them. No role at all is a citizen.
const rolesOf = ({ roles }) => roles.length ? roles : ['citizen']
const roleName = role => te(`adminArea.role.${role}`) ? t(`adminArea.role.${role}`) : role
const roleText = person => rolesOf(person).map(roleName).join(', ')
const showRoles = computed(() => people.value.some(({ roles }) => roles))
const role = ref('') // '' is everyone
const roleCounts = computed(() => {
  const counts = new Map()
  for (const key of people.value.flatMap(rolesOf).sort()) counts.set(key, (counts.get(key) ?? 0) + 1)
  return [['', t('adminArea.everyone'), people.value.length], ...[...counts].map(([key, count]) => [key, roleName(key), count])]
})
const columns = computed(() => ['email', ...(showRoles.value ? ['roles'] : []), 'updates', 'address', 'joined', 'lastSignIn']
  .map(key => ({ key, label: t(`adminArea.${key}`) })))
const totals = computed(() => [
  ['accounts', () => true],
  ['verified', person => person.verified],
  ['updatesOn', person => person.updates],
  ['withAddress', person => person.address],
].map(([key, counts]) => [t(`adminArea.${key}`), people.value.filter(counts).length.toLocaleString(locale.value)]))
const shown = computed(() => {
  const wanted = search.value.trim().toLowerCase()
  return people.value.filter(person => (!role.value || rolesOf(person).includes(role.value))
    && (!wanted || person.email?.includes(wanted) || person.address?.includes(wanted)))
})

async function load() {
  failed.value = false
  try {
    people.value = (await citizensFetch('/api/v1/admin/people', { retry: 0 })).people
  } catch {
    failed.value = true
  }
}
onMounted(load)

function exportCsv() {
  const head = [...columns.value.map(({ label }) => label), t('adminArea.verified')]
  const body = shown.value.map(person => [person.email, ...(showRoles.value ? [roleText(person)] : []), updatesText(person), person.address,
    person.joined.slice(0, 10), person.lastSignIn?.slice(0, 10), person.verified])
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([toCsv([head, ...body])], { type: 'text/csv;charset=utf-8' }))
  link.download = `lotus-citizens-${new Date().toISOString().slice(0, 10)}.csv`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
</script>

<template>
  <div class="member-admin">
    <p v-if="failed" role="alert">{{ t('adminArea.loadFailed') }}
      <LotusButton variant="secondary" size="sm" @click="load">{{ t('adminArea.retry') }}</LotusButton>
    </p>
    <p v-else-if="!people" role="status">{{ t('adminArea.loading') }}</p>
    <template v-else>
      <dl class="admin-totals">
        <div v-for="[label, count] in totals" :key="label"><dt>{{ label }}</dt><dd>{{ count }}</dd></div>
      </dl>
      <div class="admin-tools">
        <label>{{ t('adminArea.search') }}<input v-model="search" type="search" autocomplete="off" spellcheck="false"></label>
        <LotusButton variant="secondary" @click="exportCsv">{{ t('adminArea.exportCsv') }}</LotusButton>
      </div>
      <div v-if="showRoles" class="admin-roles" role="group" :aria-label="t('adminArea.byRole')">
        <LotusButton v-for="[key, label, count] in roleCounts" :key="key" size="sm" :variant="role === key ? 'primary' : 'secondary'"
          :aria-pressed="role === key" @click="role = key">{{ label }} {{ count.toLocaleString(locale) }}</LotusButton>
      </div>
      <LotusTable :columns="columns" :rows="shown" :empty-text="t('adminArea.noMatch')">
        <template #cell-email="{ row }">
          <span v-if="row.email" class="admin-email">{{ row.email }}</span>
          <em v-else>{{ t('adminArea.noEmail') }}</em>
          <LotusBadge v-if="!row.verified" variant="warning" size="sm">{{ t('adminArea.notVerified') }}</LotusBadge>
        </template>
        <template #cell-roles="{ row }">{{ roleText(row) }}</template>
        <template #cell-updates="{ row }">{{ updatesText(row) }}</template>
        <template #cell-address="{ row }">
          <code v-if="row.address">{{ row.address }}</code>
          <template v-else>—</template>
        </template>
        <template #cell-joined="{ row }"><span class="admin-day">{{ day(row.joined) }}</span></template>
        <template #cell-lastSignIn="{ row }"><span class="admin-day">{{ day(row.lastSignIn) || '—' }}</span></template>
      </LotusTable>
    </template>
  </div>
</template>

<style scoped>
.admin-totals {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
  gap: 0.75rem;
  margin: 0 0 1.25rem;
}
.admin-totals div {
  padding: 0.75rem 1rem;
  border: 1px solid var(--lotus-border, #ddd5e0);
  border-radius: var(--lotus-radius-lg, 0.875rem);
  background: var(--lotus-surface, #fff);
}
.admin-totals dt { font-size: 0.85rem; color: var(--lotus-ink-muted, #62586a); }
.admin-totals dd { margin: 0; font-size: 1.6rem; font-weight: 700; font-variant-numeric: tabular-nums; }
.admin-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 0.75rem;
  margin-bottom: 1rem;
}
.admin-tools label { flex: 1 1 16rem; display: grid; gap: 0.3rem; font-weight: 600; }
.admin-tools input {
  min-height: 2.75rem;
  padding: 0.5rem 0.85rem;
  border: 1px solid var(--lotus-border, #ddd5e0);
  border-radius: var(--lotus-radius-md, 0.625rem);
  background: var(--lotus-surface, #fff);
  color: inherit;
  font: inherit;
  font-weight: 400;
}
.admin-roles { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1rem; }
.admin-email { display: inline-block; min-width: 11rem; overflow-wrap: anywhere; margin-right: 0.4rem; }
.admin-day { white-space: nowrap; }
code { display: inline-block; min-width: 17rem; font-size: 0.78rem; line-height: 1.4; overflow-wrap: anywhere; }
</style>
