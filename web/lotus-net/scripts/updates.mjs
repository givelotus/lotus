import { mkdir, writeFile } from 'node:fs/promises'
import updates from '../app/data/updates.json' with { type: 'json' }

const base = 'https://lotus.net'
const archive = base + '/updates/'
const feed = archive + 'feed.xml'
const campaignEndpoint = 'https://api.brevo.com/v3/emailCampaigns'
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeMarkup = value => value.replace(/[&<>"']/g, ch => entities[ch])

const ids = new Set()
for (const [index, update] of updates.entries()) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(update.id) || ids.has(update.id)
    || !/^\d{4}-\d{2}-\d{2}$/.test(update.date)
    || new Date(update.date).toISOString().slice(0, 10) !== update.date
    || (index > 0 && updates[index - 1].date < update.date)
    || typeof update.title !== 'string' || !update.title.trim()
    || typeof update.summary !== 'string' || !update.summary.trim()
    || !Array.isArray(update.items) || !update.items.length) {
    throw new Error('Invalid update at index ' + index)
  }
  ids.add(update.id)
  for (const item of update.items) {
    if (!/^\/[a-z0-9][a-z0-9/-]*\/$/.test(item.path)
      || typeof item.label !== 'string' || !item.label.trim()
      || typeof item.text !== 'string' || !item.text.trim()) throw new Error('Invalid link in update ' + update.id)
  }
}

export function findUpdate(id) {
  const update = updates.find(entry => entry.id === id)
  if (!update) throw new Error('Unknown update. Available IDs: ' + updates.map(entry => entry.id).join(', '))
  return update
}

const url = update => archive + '#' + update.id

export function renderFeed() {
  const items = updates.map(update => `    <item>
      <title>${escapeMarkup(update.title)}</title>
      <link>${url(update)}</link>
      <guid isPermaLink="true">${url(update)}</guid>
      <pubDate>${new Date(update.date).toUTCString()}</pubDate>
      <description>${escapeMarkup(update.summary)}</description>
    </item>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Lotus Updates</title>
    <link>${archive}</link>
    <atom:link href="${feed}" rel="self" type="application/rss+xml"/>
    <description>What's new in Lotus and what you can try.</description>
${items}
  </channel>
</rss>
`
}

export function renderCampaign(update) {
  const entries = update.items.map(item => `<li>${escapeMarkup(item.text)} <a href="${base + item.path}">${escapeMarkup(item.label)}</a>.</li>`).join('\n')
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeMarkup(update.title)}</title>
<body style="font:16px/1.55 Arial,sans-serif;color:#221c25;max-width:40em;margin:0 auto;padding:1.25em">
  <h1>${escapeMarkup(update.title)}</h1>
  <p>${escapeMarkup(update.summary)}</p>
  <ul>
    ${entries}
  </ul>
  <p><a href="${url(update)}">Read this update on Lotus.net</a></p>
  <p><a href="{{ unsubscribe }}">Unsubscribe from Lotus Updates</a></p>
</body>
</html>
`
}

export async function createBrevoDraft(update, { senderId, apiKey }, request = fetch) {
  if (!Number.isSafeInteger(senderId) || senderId <= 0 || typeof apiKey !== 'string' || !apiKey.length) {
    throw new Error('Set LOTUS_BREVO_SENDER_ID and LOTUS_BREVO_API_KEY to create a draft.')
  }
  const response = await request(campaignEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'api-key': apiKey },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      name: 'Lotus Updates · ' + update.id,
      subject: update.title,
      sender: { id: senderId },
      htmlContent: renderCampaign(update),
    }),
  })
  if (response.status !== 201) throw new Error('Brevo draft request returned HTTP ' + response.status)
  const { id } = await response.json()
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Brevo did not return a draft ID')
  return id
}

if (process.argv[2] === '--feed') {
  const output = new URL('../public/updates/', import.meta.url)
  await mkdir(output, { recursive: true })
  await writeFile(new URL('feed.xml', output), renderFeed())
} else if (process.argv[2] === '--email') {
  process.stdout.write(renderCampaign(findUpdate(process.argv[3])))
} else if (process.argv[2] === '--brevo-draft') {
  const update = findUpdate(process.argv[3])
  const id = await createBrevoDraft(update, {
    senderId: Number(process.env.LOTUS_BREVO_SENDER_ID),
    apiKey: process.env.LOTUS_BREVO_API_KEY,
  })
  console.log('Created unscheduled Brevo draft ' + id + '. Choose the verified opt-in list in Brevo.')
}
