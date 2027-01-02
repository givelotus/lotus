// Collects the published Lotus Updates shown on /updates/ and its feed.
//
// The posts are written in Citizens, and the account service turns them into
// the page's HTML and the feed. The edge fills both in on every request; this
// puts a recent copy in the site itself, for when the service cannot be
// reached. When that happens during a build, the committed copy in
// app/data/updates.json is kept.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const source = 'https://citizens.lotus.net/api/v1/updates'
const copy = new URL('../app/data/updates.json', import.meta.url)
const feed = new URL('../public/updates/feed.xml', import.meta.url)

export async function collect(request = fetch) {
  const response = await request(source, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  const { html, feed } = await response.json()
  if (typeof html !== 'string' || typeof feed !== 'string' || !feed.startsWith('<?xml')) throw new Error('an unexpected answer')
  return { html, feed }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let updates = JSON.parse(await readFile(copy, 'utf8'))
  try {
    updates = await collect()
    await writeFile(copy, JSON.stringify(updates, null, 2) + '\n')
    console.log('updates: collected from the account service')
  } catch (error) {
    console.warn('updates: ' + error.message + '; keeping the committed copy')
  }
  await mkdir(new URL('.', feed), { recursive: true })
  await writeFile(feed, updates.feed)
}
