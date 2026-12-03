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
    let current = [], created = 0, reads = 0, loseReply = true
    const sessions = new Map()
    const attempts = new Map()
    const stripe = {
      webhooks: sdk.webhooks,
      prices: { retrieve: async () => ({ active: true, livemode: false, currency: 'usd', unit_amount: 1000, recurring: { interval: 'month', interval_count: 1 } }) },
      customers: { create: async () => ({ id: 'cus_member' }) },
      subscriptions: {
        async *list() { reads++; yield* current },
        retrieve: async () => current[0],
      },
      checkout: { sessions: {
        retrieve: async (id) => sessions.get(id),
        async *list() { yield* sessions.values() },
        create: async ({ mode, metadata, allowed_payment_method_types, payment_method_types }, { idempotencyKey }) => {
          assert.ok(idempotencyKey.startsWith('lotus-checkout-'))
          assert.deepEqual(allowed_payment_method_types, ['card'])
          assert.equal(payment_method_types, undefined)
          if (attempts.has(idempotencyKey)) return attempts.get(idempotencyKey)
          created++
          const id = 'cs_test_fixture_' + created
          const value = { id, status: 'open', mode, metadata, url: 'https://checkout.stripe.com/c/pay/' + id }
          attempts.set(idempotencyKey, value)
          sessions.set(id, value)
          if (loseReply) { loseReply = false; throw new Error('Connection lost after Stripe created session') }
          return value
        },
      } },
      billingPortal: { sessions: { create: async ({ customer, return_url }) => {
        assert.equal(customer, 'cus_member')
        assert.equal(return_url, 'http://127.0.0.1:4283/review/account/?sponsorship=portal')
        return { url: 'https://billing.stripe.com/p/session/test_fixture' }
      } } },
    }
    const origin = 'http://127.0.0.1:4283'
    let funding = await openSponsorship({ db, origin, env, stripe })
    const user = { id: 'member', email: 'member@example.test' }
    assert.equal(funding.state(user.id).status, 'none')
    await assert.rejects(funding.checkout(user), /Connection lost/)
    funding = await openSponsorship({ db, origin, env, stripe })
    db.exec('UPDATE sponsorship_checkout SET started = started - 86400000')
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
    const firstSession = sessions.get('cs_test_fixture_1')
    firstSession.status = 'complete'
    firstSession.subscription = 'sub_first'
    assert.equal(funding.state(user.id).hasCustomer, true)
    assert.ok((await funding.checkout(user)).error, 'Completed Checkout must not create a second session while the event is pending')
    assert.equal(created, 1)
    assert.equal((await funding.refresh(user.id)).status, 'active', 'A missed webhook can be reconciled by the signed-in owner')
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

    // Reopen a database created before the cancellation date was stored.
    if (db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get('sponsorship', 'ends_at')) {
      db.exec('ALTER TABLE sponsorship DROP COLUMN ends_at')
    }
    funding = await openSponsorship({ db, origin, env, stripe })
    assert.equal(funding.state(user.id).title, 'Sponsor')
    current[0].cancel_at_period_end = true
    await funding.update(event('evt_ending', 'customer.subscription.updated'))
    assert.equal(funding.state(user.id).ending, true)
    assert.equal(funding.state(user.id).endsAt, null)
    current[0].cancel_at = 1798473600
    await funding.update(event('evt_dated', 'customer.subscription.updated'))
    funding = await openSponsorship({ db, origin, env, stripe })
    assert.equal(funding.state(user.id).endsAt, '2026-12-28T16:00:00.000Z')
    assert.equal(funding.state('other').endsAt, null)
    current[0].cancel_at = null
    current[0].cancel_at_period_end = false
    await funding.refresh(user.id)
    assert.equal(funding.state(user.id).ending, false)
    assert.equal(funding.state(user.id).endsAt, null)
    current[0].cancel_at = 1798473600
    current[0].status = 'canceled'
    current[0].cancel_at_period_end = false
    await funding.update(event('evt_cancelled', 'customer.subscription.deleted'))
    await funding.update(event('evt_old_arrived_late', 'customer.subscription.created'))
    assert.equal(funding.state(user.id).status, 'canceled')
    assert.equal(funding.state(user.id).endsAt, null)
    assert.equal(funding.state(user.id).title, null)
    assert.equal(funding.setTitle(user.id, true), false)
    assert.ok((await funding.checkout(user)).url, 'A canceled subscription can start a new attempt')
    assert.equal(created, 2)
    db.exec(`
      INSERT INTO sponsorship (user_id, customer_id) VALUES ('other', 'cus_other');
      INSERT INTO sponsorship_checkout (customer_id, attempt, started)
      VALUES ('cus_other', 'missing-stripe-attempt', 1);
    `)
    assert.ok((await funding.checkout({ id: 'other' })).url, 'An exhaustive search can clear an old attempt absent from Stripe')
    assert.equal(created, 3)
    await openSponsorship({ db, origin, env: { ...env, LOTUS_STRIPE_TEST_KEY: 'rkcs_test_fixture' }, stripe })
    for (const key of ['sk_live_fixture', 'rk_live_fixture', 'rkcs_live_fixture', 'pk_test_fixture']) {
      await assert.rejects(openSponsorship({ db, origin, env: { ...env, LOTUS_STRIPE_TEST_KEY: key }, stripe }), /test key/)
    }
    for (const livemode of [true, undefined]) {
      const unverifiedPrice = { ...stripe, prices: { retrieve: async () => ({ ...await stripe.prices.retrieve(), livemode }) } }
      await assert.rejects(openSponsorship({ db, origin, env, stripe: unverifiedPrice }), /monthly USD test Price/)
    }
  } finally {
    db.close()
  }
})

test('chosen monthly amount survives a lost response and bounds subsequent Checkout attempts', async () => {
  const env = {
    LOTUS_STRIPE_TEST_KEY: 'rkcs_test_fixture',
    LOTUS_STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
    LOTUS_STRIPE_PRICE: 'price_fixed',
    LOTUS_STRIPE_CUSTOM_AMOUNTS: '1',
  }
  const db = new DatabaseSync(':memory:')
  try {
    db.exec("CREATE TABLE user (id TEXT PRIMARY KEY); INSERT INTO user VALUES ('member');")
    let current = [], customerCalls = 0, lost = true
    let currentProduct = 'prod_lotus'
    const created = []
    const returned = { id: 'cs_test_custom', status: 'open', url: 'https://checkout.stripe.com/c/pay/cs_test_custom' }
    const terms = { livemode: false, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } }
    const stripe = {
      prices: { retrieve: async () => ({ ...terms, active: true, product: currentProduct, unit_amount: 500 }) },
      customers: { create: async () => { customerCalls++; return { id: 'cus_member' } } },
      subscriptions: { async *list() { yield* current } },
      checkout: { sessions: {
        retrieve: async () => returned,
        create: async (request, options) => {
          created.push({ request, options })
          if (lost) { lost = false; throw new Error('lost reply') }
          return returned
        },
      } },
    }
    const origin = 'http://127.0.0.1:4283'
    const open = () => openSponsorship({ db, origin, env, stripe })
    let funding = await open()
    const user = { id: 'member', email: 'member@example.test' }
    for (const invalid of [null, 99, 1_500.1, 100_001, '1500']) {
      assert.match((await funding.checkout(user, invalid)).error, /valid monthly/)
    }
    assert.equal(customerCalls, 0)
    await assert.rejects(funding.checkout(user, 1_275), /lost reply/)
    assert.equal(created.length, 1)
    funding = await open()
    assert.match((await funding.checkout(user, 1_500)).error, /\$12\.75 per month/)
    assert.equal(created.length, 1)
    currentProduct = 'prod_other'
    const otherFunding = await open()
    await assert.rejects(otherFunding.checkout(user, 1_275), /original sponsorship Product/)
    currentProduct = 'prod_lotus'
    funding = await openSponsorship({ db, origin, stripe, env: { ...env, LOTUS_STRIPE_PRICE: 'price_rotated' } })
    const [first, second] = await Promise.all([funding.checkout(user, 1_275), funding.checkout(user, 1_275)])
    assert.equal(first.url, returned.url)
    assert.deepEqual(first, second)
    assert.equal(created.length, 2)
    assert.deepEqual(created[0], created[1])
    assert.deepEqual(created[0].request.line_items, [{
      quantity: 1,
      price_data: { product: 'prod_lotus', currency: 'usd', unit_amount: 1_275, recurring: { interval: 'month' } },
    }])
    assert.match((await funding.checkout(user, 1_500)).error, /\$12\.75 per month/)
    const fixedPending = await openSponsorship({ db, origin, stripe, env: { ...env, LOTUS_STRIPE_CUSTOM_AMOUNTS: '0' } })
    assert.match((await fixedPending.checkout(user)).error, /\$12\.75 per month/)
    assert.equal(funding.state(user.id).status, 'none')

    const line = { quantity: 1, price: { ...terms, id: 'price_custom', product: 'prod_lotus', unit_amount: 1_275 } }
    current = [{ livemode: false, status: 'active', items: { data: [line], has_more: false } }]
    const refresh = await funding.refresh(user.id)
    assert.equal(refresh.status, 'active')
    assert.equal(refresh.amountCents, 1_275)
    assert.equal((await open()).state(user.id).amountCents, 1_275)
    const fixedOnly = await openSponsorship({ db, origin, stripe, env: { ...env, LOTUS_STRIPE_CUSTOM_AMOUNTS: '0' } })
    assert.equal((await fixedOnly.refresh(user.id)).amountCents, 1_275, 'A flag rollback keeps recognizing the verified custom subscription')
    line.quantity = 2
    await assert.rejects(funding.refresh(user.id), /Unexpected sponsorship subscription terms/)
    line.quantity = 1
    current[0].status = 'canceled'
    const canceled = await fixedOnly.refresh(user.id)
    assert.equal(canceled.amountCents, 1_275)
    assert.equal(canceled.defaultAmountCents, 500)
    assert.equal(canceled.canSubscribe, true)
  } finally { db.close() }
})
