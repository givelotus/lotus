import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBrevoDraft, findUpdate, renderCampaign, renderFeed } from './updates.mjs'

const update = findUpdate('a-gameplan-for-the-first-meetup')

test('An update has the same canonical link in its feed and email', () => {
  const archive = 'https://lotus.net/updates/#' + update.id
  assert.ok(renderFeed().includes('<guid isPermaLink="true">' + archive + '</guid>'))
  const email = renderCampaign(update)
  assert.ok(email.includes('href="' + archive + '"'))
  assert.ok(email.includes('href="https://lotus.net/gameplan/"'))
  assert.ok(email.includes('href="{{ unsubscribe }}"'))
})

test('Creating a campaign only asks Brevo for an unscheduled draft without recipients', async () => {
  const calls = []
  const request = async (url, options) => {
    calls.push(url)
    assert.equal(url, 'https://api.brevo.com/v3/emailCampaigns')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.deepEqual(JSON.parse(options.body), {
      name: 'Lotus Updates · ' + update.id,
      subject: update.title,
      sender: { id: 2 },
      htmlContent: renderCampaign(update),
    })
    return Response.json({ id: 42 }, { status: 201 })
  }
  assert.equal(await createBrevoDraft(update, { senderId: 2, apiKey: 'test-key' }, request), 42)
  await assert.rejects(createBrevoDraft(update, {}, request), /Set LOTUS_BREVO_SENDER_ID/)
  assert.equal(calls.length, 1)
})
