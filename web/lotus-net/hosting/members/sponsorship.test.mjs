import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import Stripe from 'stripe'
import { openSponsorship } from './sponsorship.mjs'

test('test checkout, signed event replay, opt-in title, scheduled and completed cancellation', async () => {
  const env = {
    LOTUS_STRIPE_TEST_KEY: 'sk_test_fixture',
    LOTUS_STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
    LOTUS_STRIPE_PRICE: 'price_fixture',
  }
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE user (id TEXT PRIMARY KEY); INSERT INTO user VALUES (\'member\'), (\'other\');')
    const sdk = new Stripe(env.LOTUS_STRIPE_TEST_KEY)
    let current = [], open = [], created = 0, reads = 0
    const stripe = {
      webhooks: sdk.webhooks,
      prices: { retrieve: async () => ({ active: true, livemode: false, currency: 'usd', unit_amount: 1000, recurring: { interval: 'month', interval_count: 1 } }) },
      customers: { create: async () => ({ id: 'cus_member' }) },
      subscriptions: { async *list() { reads++; yield* current } },
      checkout: { sessions: {
        list: async () => ({ data: open }),
        create: async ({ mode, metadata }) => {
          created++
          const value = { mode, metadata, url: 'https://checkout.stripe.com/c/pay/cs_test_fixture' }
          open = [value]
          return value
        },
      } },
      billingPortal: { sessions: { create: async ({ customer }) => {
        assert.equal(customer, 'cus_member')
        return { url: 'https://billing.stripe.com/p/session/test_fixture' }
      } } },
    }
    const origin = 'http://127.0.0.1:4283'
    const funding = await openSponsorship({ db, origin, env, stripe })
    const user = { id: 'member', email: 'member@example.test' }
    assert.equal(funding.state(user.id).status, 'none')
    const [first, second] = await Promise.all([funding.checkout(user), funding.checkout(user)])
    assert.equal(created, 1)
    assert.equal(first.url, second.url)
    assert.equal(funding.state(user.id).status, 'none', 'Checkout redirect never grants membership recognition')

    function event(id, type, livemode = false) {
      const payload = JSON.stringify({ id, type, livemode, data: { object: { customer: 'cus_member' } } })
      const signature = sdk.webhooks.generateTestHeaderString({ payload, secret: env.LOTUS_STRIPE_WEBHOOK_SECRET })
      return funding.verify(payload, signature)
    }
    assert.throws(() => event('evt_live', 'checkout.session.completed', true), /Expected a Stripe test event/)
    assert.throws(() => funding.verify('{}', 't=1,v1=bad'))
    current = [{ livemode: false, status: 'active', items: { data: [{ price: { id: 'price_fixture' } }] } }]
    const paid = event('evt_paid', 'checkout.session.completed')
    await funding.update(paid)
    const beforeReplay = reads
    await funding.update(paid)
    assert.equal(reads, beforeReplay)
    assert.equal(funding.state(user.id).status, 'active')
    assert.equal(funding.state('other').title, null)
    assert.equal(funding.state(user.id).title, null)
    assert.equal(funding.setTitle(user.id, true), true)
    assert.equal(funding.state(user.id).title, 'Sponsor')
    assert.match((await funding.portal(user.id)).url, /^https:\/\/billing\.stripe\.com\//)
    assert.ok((await funding.checkout(user)).error)

    current[0].cancel_at_period_end = true
    await funding.update(event('evt_ending', 'customer.subscription.updated'))
    assert.equal(funding.state(user.id).ending, true)
    current[0].status = 'canceled'
    current[0].cancel_at_period_end = false
    await funding.update(event('evt_cancelled', 'customer.subscription.deleted'))
    await funding.update(event('evt_old_arrived_late', 'customer.subscription.created'))
    assert.equal(funding.state(user.id).status, 'canceled')
    assert.equal(funding.state(user.id).title, null)
    assert.equal(funding.setTitle(user.id, true), false)
    await assert.rejects(openSponsorship({ db, origin, env: { ...env, LOTUS_STRIPE_TEST_KEY: 'sk_live_fixture' }, stripe }), /test key/)
  } finally {
    db.close()
  }
})
