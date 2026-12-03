import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBrevoAccountMail } from './account-mail.mjs'

const origin = 'https://lotus.net'
const sender = 'news@lotus.net'
const apiKey = 'test-account-key'
const recipient = 'member@example.test'
const verification = origin + '/api/auth/verify-email?token=verification-token'
const reset = origin + '/review/reset-password/#reset=reset-token'
const options = { sender, apiKey, origin }

test('account messages send only the requested transactional link to the member', async () => {
  const calls = []
  const send = createBrevoAccountMail({ ...options, fetchImpl(url, init) {
    assert.equal(url, 'https://api.brevo.com/v3/smtp/email')
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers['api-key'], apiKey)
    calls.push(JSON.parse(init.body))
    return Response.json({ messageId: '<received@example.test>' }, { status: 201 })
  } })
  await send(recipient, verification, 'verification')
  await send(recipient, reset, 'password-reset')
  assert.equal(calls.length, 2)
  for (const [body, link] of [[calls[0], verification], [calls[1], reset]]) {
    assert.deepEqual(Object.keys(body).sort(), ['sender', 'subject', 'textContent', 'to'])
    assert.deepEqual(body.sender, { name: 'Lotus', email: sender })
    assert.deepEqual(body.to, [{ email: recipient, contactPixelTrackingConsent: false }])
    assert.match(body.textContent, /15 minutes/)
    assert.ok(body.textContent.includes(link))
  }
})

test('invalid configuration and mismatched account links fail without contacting Brevo', async () => {
  assert.throws(() => createBrevoAccountMail({ ...options, apiKey: '' }), /verified sender/)
  assert.throws(() => createBrevoAccountMail({ ...options, sender: 'invalid' }), /verified sender/)
  const send = createBrevoAccountMail({ ...options, fetchImpl() { assert.fail('No request expected') } })
  await assert.rejects(send(recipient, reset, 'verification'), /Invalid Lotus account link/)
  await assert.rejects(send(recipient, verification.replace(origin, 'https://elsewhere.test'), 'verification'), /Invalid Lotus account link/)
  await assert.rejects(send(recipient, verification, 'newsletter'), /Invalid Lotus account link/)
})

test('failed and malformed provider responses are delivery failures', async () => {
  for (const response of [Response.json({ message: 'provider rejected' }, { status: 400 }), Response.json({})]) {
    const send = createBrevoAccountMail({ ...options, fetchImpl: () => response })
    await assert.rejects(send(recipient, verification, 'verification'), /delivery failed|confirm receipt/)
  }
})
