<script setup>
import { useI18n } from 'vue-i18n'
import MemberUpdatesNote from './MemberUpdatesNote.vue'

// Writing Lotus Updates and sending them. A post is saved as Markdown; the
// account service makes the page, the feed and the email from it.
defineProps({ canSend: { type: Boolean, required: true } })
const emit = defineEmits(['sign-in-again'])
const { t, locale } = useI18n({ useScope: 'global' })
const { fetch: citizensFetch } = useCitizensApi()
const posts = ref(null)
const post = ref(null) // the one being edited
const bouncesMissing = ref(false)
const place = ref('list') // where the last press was: 'list', 'form' or 'send'
const slugFollowsTitle = ref(false)
const busy = ref(false)
const problem = ref('')
const notice = ref('')
const asking = ref('') // 'send' or 'delete', after the first press
const preview = ref(null)
const view = ref('page')

const count = n => n.toLocaleString(locale.value)
const day = value => new Date(value).toLocaleDateString(locale.value, { dateStyle: 'medium', timeZone: 'UTC' })
const fields = ['id', 'slug', 'date', 'title', 'summary', 'body', 'published']
const text = value => JSON.stringify(fields.map(key => value?.[key]))
const saved = computed(() => posts.value?.find(({ id }) => id === post.value?.id))
const changed = computed(() => saved.value ? text(saved.value) !== text(post.value) : typed.some(key => post.value?.[key].trim()))

// Text that is not saved yet stays in this browser until it is, so that
// nothing is lost by leaving the editor, the page or the browser. Each draft
// has the saved text that it started from: if that has changed since, the
// draft is only offered. Each has an entry of its own in the storage, since tabs
// see what another one wrote only after a moment.
const typed = ['title', 'summary', 'body']
const textOf = value => Object.fromEntries(['slug', 'date', ...typed].map(key => [key, value[key]]))
const words = value => JSON.stringify(textOf(value))
const draftsKey = 'lotus-updates-unsaved:'
const drafts = ref({})
const unstored = {} // what the browser did not take lives as long as this page
const base = ref('') // the saved text that the editor started from
const offer = ref(null) // a draft that started from an older one
const offerBox = ref(null)
const gone = ref(false) // the post was deleted elsewhere; its text stays until dropped
function readDrafts() {
  const stored = {}
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(draftsKey)) stored[key.slice(draftsKey.length)] = JSON.parse(localStorage.getItem(key))
    }
  } catch { /* Nothing was kept. */ }
  drafts.value = { ...stored, ...unstored }
}
function keepDraft(id, draft) {
  delete unstored[id]
  try {
    if (draft) localStorage.setItem(draftsKey + id, JSON.stringify(draft))
    else localStorage.removeItem(draftsKey + id)
  } catch { if (draft) unstored[id] = draft }
  readDrafts()
}
// The first version of this page kept all drafts in one entry.
function moveDrafts() {
  try {
    for (const [id, draft] of Object.entries(JSON.parse(localStorage.getItem('lotus-updates-unsaved')) ?? {})) keepDraft(id, draft)
    localStorage.removeItem('lotus-updates-unsaved')
  } catch { /* Nothing was kept. */ }
}
function keepText(value) {
  const differs = gone.value || (value.id ? words(value) !== base.value : typed.some(key => value[key].trim()))
  keepDraft(value.id, differs && { from: base.value, text: textOf(value) })
}
watch(post, value => value && !offer.value && keepText(value), { deep: true, flush: 'sync' })
watch(offer, value => value && nextTick(() => offerBox.value?.focus()))
const complete = computed(() => ['slug', 'date', 'title', 'summary', 'body'].every(key => post.value?.[key].trim()))
const progress = value => ['sent', 'waiting', 'skipped', 'failed', 'unknown'].filter(key => value?.deliveries[key])
  .map(key => `${t(`adminArea.post.${key}`)}: ${count(value.deliveries[key])}`)
const views = computed(() => ['page', 'email', 'plain'].map(value => ({ value, label: t(`adminArea.post.view.${value}`) })))

const problems = {
  post_incomplete: 'incomplete', slug_taken: 'slugTaken', reauthentication_required: 'signInAgain',
  no_email: 'noEmail', mail_refused: 'mailRefused', nobody_left: 'nobodyLeft',
}
async function call(path, options = {}) {
  return citizensFetch(`/api/v1/admin/posts${path}`, { retry: 0, ...options })
}
async function act(where, work) {
  busy.value = true
  place.value = where
  problem.value = notice.value = asking.value = ''
  try {
    await work()
  } catch (failure) {
    problem.value = failure.statusCode === 413 ? 'tooLarge' : problems[failure.data?.code] ?? 'failed'
  } finally {
    busy.value = false
  }
}

let timer
const isSaved = id => posts.value.some(item => item.id === id)
async function load() {
  clearTimeout(timer)
  const answer = await call('')
  posts.value = answer.posts
  bouncesMissing.value = answer.bouncesMissing
  readDrafts()
  for (const id of Object.keys(drafts.value)) {
    // The text of a post that was deleted elsewhere stays, if there is any.
    if (id && id !== post.value?.id && !isSaved(id) && !typed.some(key => drafts.value[id].text[key]?.trim())) keepDraft(id)
  }
  // While messages are going out, keep the numbers moving.
  if (posts.value.some(({ deliveries }) => deliveries.waiting)) timer = setTimeout(() => load().catch(() => {}), 3000)
}
onMounted(() => {
  moveDrafts()
  return act('list', load)
})
onBeforeUnmount(() => { clearTimeout(timer); clearTimeout(previewTimer) })

const slugOf = title => title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
function open(value) {
  problem.value = notice.value = asking.value = ''
  const from = value ?? { id: '', slug: '', date: new Date().toISOString().slice(0, 10), title: '', summary: '', body: '', published: false }
  readDrafts()
  const draft = drafts.value[from.id]
  base.value = value ? words(value) : ''
  offer.value = draft && draft.from !== base.value && words(draft.text) !== base.value ? draft.text : null
  gone.value = Boolean(from.id) && !isSaved(from.id)
  if (gone.value) { place.value = 'form'; problem.value = 'deletedElsewhere' }
  const opened = { ...Object.fromEntries(fields.map(key => [key, from[key]])), ...(!offer.value && draft?.text) }
  slugFollowsTitle.value = !value && opened.slug === slugOf(opened.title)
  post.value = opened
}
// The list may be older than what another tab or person has saved.
const openSaved = id => act('list', async () => {
  await load()
  const item = [...posts.value, ...orphans.value].find(item => item.id === id)
  if (item) open(item)
})
function useDraft() {
  const text = offer.value
  offer.value = null
  Object.assign(post.value, text)
}
function discard() {
  keepDraft(post.value.id)
  if (gone.value) post.value = null
  else open(saved.value)
}
const orphans = computed(() => Object.entries(drafts.value).filter(([id]) => id && posts.value && !isSaved(id))
  .map(([id, { text }]) => ({ ...text, id, published: false })))
watch(() => post.value?.title, (title) => {
  if (title !== undefined && slugFollowsTitle.value) post.value.slug = slugOf(title)
})

// upToDate asks for the saved version. If it is not the one that the editor
// started from, that is shown instead and the press has to be repeated.
async function upToDate() {
  const editing = post.value
  await load()
  const now = saved.value
  if (now?.published === editing.published && [base.value, words(editing)].includes(words(now))) return true
  if (!now) {
    gone.value = true
    editing.published = false
  }
  keepText(editing)
  if (now) open(now)
  if (!now?.published) place.value = 'form' // the send box is gone
  if (!offer.value) problem.value = now ? 'savedElsewhere' : 'deletedElsewhere'
  return false
}

const save = published => act('form', async () => {
  const editing = post.value
  if (editing.id && !gone.value && !await upToDate()) return
  const sent = { ...editing, id: gone.value ? '' : editing.id, published }
  const answer = await call('', { method: 'PUT', body: sent })
  slugFollowsTitle.value = false
  if (!sent.id) keepDraft(editing.id)
  gone.value = false
  base.value = words(answer)
  editing.id = answer.id
  // Words typed in the meantime are newer than the answer.
  for (const key of fields) if (editing[key] === sent[key] || key === 'published') editing[key] = answer[key]
  await load()
  keepText(editing) // the watcher is gone if the section was left meanwhile
  notice.value = t('adminArea.post.saved')
})
const remove = () => act('form', async () => {
  const { id } = post.value
  await call('', { method: 'DELETE', body: { id } })
  post.value = null
  keepDraft(id)
  await load()
})
const sendTest = () => act('form', async () => {
  const { sentTo } = await call('/test', { method: 'POST', body: post.value })
  notice.value = t('adminArea.post.testSent', { email: sentTo })
})
const send = () => act('send', async () => {
  if (!await upToDate()) return
  const { queued } = await call('/send', { method: 'POST', body: { id: post.value.id } })
  await load()
  notice.value = t('adminArea.post.queued', { count: count(queued) })
})

let previewTimer
watch([post, complete], () => {
  clearTimeout(previewTimer)
  if (!complete.value) { preview.value = null; return }
  previewTimer = setTimeout(async () => {
    const shown = text(post.value)
    const answer = await call('/preview', { method: 'POST', body: post.value }).catch(() => null)
    if (answer && shown === text(post.value)) preview.value = answer
  }, 400)
}, { deep: true })
</script>

<template>
  <div class="member-updates">
    <p v-if="problem && !post" role="alert">{{ t('adminArea.loadFailed') }}
      <LotusButton size="sm" variant="secondary" @click="act('list', load)">{{ t('adminArea.retry') }}</LotusButton>
    </p>

    <template v-if="!post">
      <p v-if="!posts && !problem" role="status">{{ t('adminArea.loading') }}</p>
      <template v-if="posts">
        <p v-if="bouncesMissing" class="post-off">{{ t('adminArea.post.problem.bouncesMissing') }}</p>
        <div class="post-facts">
          <LotusButton @click="open(null)">{{ t('adminArea.post.write') }}</LotusButton>
          <LotusBadge v-if="drafts['']" variant="warning" size="sm">{{ t('adminArea.post.unsaved') }}</LotusBadge>
        </div>
        <ul class="post-list">
          <li v-for="item in orphans" :key="item.id">
            <button type="button" @click="openSaved(item.id)">{{ item.title || item.slug }}</button>
            <span class="post-facts"><LotusBadge variant="warning" size="sm">{{ t('adminArea.post.unsaved') }}</LotusBadge></span>
          </li>
          <li v-for="item in posts" :key="item.id">
            <button type="button" @click="openSaved(item.id)">{{ item.title }}</button>
            <span class="post-facts">
              <LotusBadge :variant="item.published ? 'success' : 'neutral'" size="sm">{{ t(item.published ? 'adminArea.post.published' : 'adminArea.post.draft') }}</LotusBadge>
              <LotusBadge v-if="drafts[item.id]" variant="warning" size="sm">{{ t('adminArea.post.unsaved') }}</LotusBadge>
              <span>{{ day(item.date) }}</span>
              <span v-for="line in progress(item)" :key="line">{{ line }}</span>
            </span>
          </li>
        </ul>
      </template>
    </template>

    <template v-else>
      <LotusButton variant="ghost" size="sm" :disabled="busy" @click="post = null">← {{ t('adminArea.post.all') }}</LotusButton>
      <div v-if="offer" ref="offerBox" class="post-off" role="group" tabindex="-1" aria-labelledby="post-offer">
        <p id="post-offer">{{ t('adminArea.post.offer') }}</p>
        <div class="post-actions">
          <LotusButton @click="useDraft">{{ t('adminArea.post.useDraft') }}</LotusButton>
          <LotusButton variant="secondary" @click="discard">{{ t('adminArea.post.keepSaved') }}</LotusButton>
        </div>
      </div>
      <form @submit.prevent="save(post.published)"><fieldset class="post-form" :disabled="Boolean(offer)">
        <label>{{ t('adminArea.post.title') }}<input v-model="post.title" type="text" required></label>
        <div class="post-row">
          <label>{{ t('adminArea.post.link') }}<input v-model="post.slug" type="text" required pattern="[a-z0-9]+(-[a-z0-9]+)*" spellcheck="false" autocapitalize="none" @input="slugFollowsTitle = false"></label>
          <label>{{ t('adminArea.post.date') }}<input v-model="post.date" type="date" required></label>
        </div>
        <label>{{ t('adminArea.post.summary') }}<textarea v-model="post.summary" rows="3" required /></label>
        <label>{{ t('adminArea.post.body') }}<textarea v-model="post.body" rows="12" required /></label>
        <p class="post-hint">{{ t('adminArea.post.markdown') }} <code>**bold**</code> <code>[text](/downloads/)</code> <code>- item</code></p>
        <div class="post-actions">
          <template v-if="post.published">
            <LotusButton type="submit" :disabled="busy || !changed">{{ t('adminArea.post.save') }}</LotusButton>
            <LotusButton variant="secondary" :disabled="busy" @click="save(false)">{{ t('adminArea.post.takeDown') }}</LotusButton>
          </template>
          <template v-else>
            <LotusButton type="submit" variant="secondary" :disabled="busy || !changed">{{ t('adminArea.post.saveDraft') }}</LotusButton>
            <LotusButton :disabled="busy || !complete" @click="save(true)">{{ t('adminArea.post.publish') }}</LotusButton>
          </template>
          <LotusButton variant="secondary" :disabled="busy || !complete" @click="sendTest">{{ t('adminArea.post.test') }}</LotusButton>
          <LotusButton v-if="changed" variant="ghost" :disabled="busy" @click="discard">{{ t('adminArea.post.discard') }}</LotusButton>
          <template v-if="post.id && !gone">
            <LotusButton v-if="asking !== 'delete'" variant="ghost" :disabled="busy" @click="asking = 'delete'">{{ t('adminArea.post.delete') }}</LotusButton>
            <template v-else>
              <LotusButton variant="danger" :disabled="busy" @click="remove">{{ t('adminArea.post.deleteForGood') }}</LotusButton>
              <LotusButton variant="ghost" @click="asking = ''">{{ t('adminArea.post.cancel') }}</LotusButton>
            </template>
          </template>
        </div>
        <p v-if="preview?.droppedLinks?.length" role="status" class="post-off">{{ t('adminArea.post.linksDropped', { links: preview.droppedLinks.join(', ') }) }}</p>
        <MemberUpdatesNote v-bind="place === 'form' ? { problem, notice } : {}" />
      </fieldset></form>

      <section v-if="canSend && saved?.published && !offer" class="post-send" aria-labelledby="post-send">
        <h3 id="post-send">{{ t('adminArea.post.sendHeading') }}</h3>
        <p v-if="progress(saved).length" role="status">{{ progress(saved).join(' · ') }}</p>
        <p v-if="!saved.recipients">{{ t('adminArea.post.problem.nobodyLeft') }}</p>
        <p v-else><strong class="post-recipients">{{ t('adminArea.post.recipients', { count: count(saved.recipients) }) }}</strong></p>
        <p v-if="bouncesMissing" class="post-off">{{ t('adminArea.post.problem.bouncesMissing') }}</p>
        <p v-if="saved.recipients && changed">{{ t('adminArea.post.saveFirst') }}</p>
        <template v-else-if="saved.recipients">
          <LotusButton v-if="asking !== 'send'" :disabled="busy" @click="asking = 'send'">{{ t('adminArea.post.send') }}</LotusButton>
          <template v-else>
            <p>{{ t('adminArea.post.sendAsk') }}</p>
            <div class="post-actions">
              <LotusButton :disabled="busy" @click="send">{{ t('adminArea.post.sendNow') }}</LotusButton>
              <LotusButton variant="ghost" @click="asking = ''">{{ t('adminArea.post.cancel') }}</LotusButton>
            </div>
          </template>
        </template>
        <MemberUpdatesNote v-bind="place === 'send' ? { problem, notice } : {}" @sign-in-again="emit('sign-in-again')" />
      </section>

      <section v-if="preview" class="post-preview" aria-labelledby="post-preview">
        <h3 id="post-preview">{{ t('adminArea.post.preview') }}</h3>
        <LotusTabs v-model="view" :items="views" :aria-label="t('adminArea.post.preview')">
          <template #tab-page><UpdatePosts :html="preview.page" /></template>
          <template #tab-email><iframe :srcdoc="preview.email" sandbox="" :title="t('adminArea.post.view.email')" /></template>
          <template #tab-plain><pre>{{ preview.plain }}</pre></template>
        </LotusTabs>
      </section>
    </template>
  </div>
</template>

<style scoped>
.member-updates { display: grid; gap: 1rem; justify-items: start; }
.member-updates > * { margin: 0; max-width: 100%; min-width: 0; }
.post-off { overflow-wrap: anywhere; padding: 0.85rem 1rem; border: 1px solid var(--lotus-border, #ddd5e0); border-radius: var(--lotus-radius-md, 0.625rem); background: var(--lotus-surface-subtle, #f6f3f8); }
.post-list { width: 100%; padding: 0; list-style: none; }
.post-list li { display: grid; gap: 0.35rem; padding: 0.85rem 0; border-top: 1px solid var(--lotus-border, #ddd5e0); }
.post-list button {
  min-height: 2.75rem;
  padding: 0;
  border: 0;
  background: none;
  color: var(--purple);
  font: inherit;
  font-weight: 700;
  text-align: start;
  cursor: pointer;
}
.post-list button:hover { text-decoration: underline; }
.post-facts { display: flex; flex-wrap: wrap; align-items: center; gap: 0.3rem 0.9rem; font-size: 0.9rem; color: var(--lotus-ink-muted, #62586a); }
.member-updates form { width: 100%; }
.post-form { display: grid; gap: 1rem; min-width: 0; margin: 0; padding: 0; border: 0; }
.post-off p { margin: 0 0 0.7rem; }
.post-form label { display: grid; gap: 0.3rem; font-weight: 600; min-width: 0; }
.post-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: 1rem; }
.post-form input, .post-form textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 2.75rem;
  padding: 0.5rem 0.85rem;
  border: 1px solid var(--lotus-border, #ddd5e0);
  border-radius: var(--lotus-radius-md, 0.625rem);
  background: var(--lotus-surface, #fff);
  color: inherit;
  font: inherit;
  font-weight: 400;
}
.post-form textarea { resize: vertical; line-height: 1.5; }
.post-hint { margin: -0.5rem 0 0; font-size: 0.9rem; color: var(--lotus-ink-muted, #62586a); }
.post-actions { display: flex; flex-wrap: wrap; gap: 0.6rem; }
.post-send {
  box-sizing: border-box;
  width: 100%;
  padding: 1.1rem 1.25rem;
  border: 1px solid var(--lotus-border, #ddd5e0);
  border-radius: var(--lotus-radius-lg, 0.875rem);
  background: var(--lotus-surface, #fff);
}
.post-send > * { margin: 0 0 0.7rem; }
.post-recipients { font-size: 1.25rem; }
.post-preview { width: 100%; }
.post-preview iframe { width: 100%; height: 42rem; border: 1px solid var(--lotus-border, #ddd5e0); border-radius: var(--lotus-radius-md, 0.625rem); }
.post-preview pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.85rem; }
</style>
