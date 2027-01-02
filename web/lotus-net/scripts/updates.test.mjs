import { test } from 'node:test'
import assert from 'node:assert/strict'
import updates from '../app/data/updates.json' with { type: 'json' }
import { collect } from './updates.mjs'

test('The committed copy has the same posts on the page and in the feed', () => {
  const page = [...updates.html.matchAll(/<article id="([a-z0-9-]+)"/g)].map(match => match[1])
  const feed = [...updates.feed.matchAll(/<guid isPermaLink="true">https:\/\/lotus\.net\/updates\/#([a-z0-9-]+)<\/guid>/g)].map(match => match[1])
  assert.ok(page.length)
  assert.deepEqual(feed, page)
})

test('Only a whole answer of the account service replaces the copy', async () => {
  assert.deepEqual(await collect(async () => Response.json({ ...updates, more: 1 })), updates)
  for (const answer of [Response.json({ html: '' }), Response.json({ html: '', feed: 'x' }), Response.json(updates, { status: 503 }), new Response('<html>')]) {
    await assert.rejects(collect(async () => answer))
  }
})
