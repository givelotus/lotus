import Stripe from 'stripe'

const events = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
])
const activeStatuses = new Set(['active', 'trialing'])

export async function openSponsorship({ db, origin, env, stripe }) {
  const { LOTUS_STRIPE_TEST_KEY: key, LOTUS_STRIPE_WEBHOOK_SECRET: secret, LOTUS_STRIPE_PRICE: priceId } = env
  if (!key && !secret && !priceId) return null
  if (!/^(?:sk|rk)_test_/.test(key) || !secret?.startsWith('whsec_') || !priceId?.startsWith('price_')) {
    throw new Error('Set a Stripe test key, webhook secret and recurring test Price together.')
  }
  stripe ??= new Stripe(key, { timeout: 8000, maxNetworkRetries: 1 })
  const price = await stripe.prices.retrieve(priceId)
  if (price.livemode || !price.active || price.currency !== 'usd' || !Number.isSafeInteger(price.unit_amount)
      || price.unit_amount <= 0 || price.recurring?.interval !== 'month' || price.recurring.interval_count !== 1) {
    throw new Error('The sponsorship pilot requires an active monthly USD test Price.')
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS sponsorship (
      user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
      customer_id TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'none',
      ending INTEGER NOT NULL DEFAULT 0 CHECK (ending IN (0, 1)),
      show_title INTEGER NOT NULL DEFAULT 0 CHECK (show_title IN (0, 1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sponsorship_event (id TEXT PRIMARY KEY) STRICT;
  `)
  const account = db.prepare('SELECT * FROM sponsorship WHERE user_id = ?')
  const byCustomer = db.prepare('SELECT * FROM sponsorship WHERE customer_id = ?')
  const insertAccount = db.prepare('INSERT INTO sponsorship (user_id, customer_id) VALUES (?, ?)')
  const setState = db.prepare('UPDATE sponsorship SET status = ?, ending = ? WHERE customer_id = ?')
  const setTitle = db.prepare('UPDATE sponsorship SET show_title = ? WHERE user_id = ?')
  const seenEvent = db.prepare('SELECT 1 FROM sponsorship_event WHERE id = ?')
  const addEvent = db.prepare('INSERT INTO sponsorship_event (id) VALUES (?)')

  let tail = Promise.resolve()
  function serialize(action) {
    const result = tail.then(action)
    tail = result.catch(() => {})
    return result
  }

  async function subscriptions(customer) {
    const matching = []
    for await (const subscription of stripe.subscriptions.list({ customer, status: 'all', limit: 100 })) {
      if (subscription.livemode) throw new Error('Unexpected live subscription.')
      if (subscription.items.data.some((item) => item.price.id === priceId)) matching.push(subscription)
    }
    return matching
  }

  function state(userId) {
    const row = account.get(userId)
    const active = activeStatuses.has(row?.status)
    return {
      amountCents: price.unit_amount,
      status: row?.status ?? 'none',
      ending: row?.ending === 1,
      canManage: !!row && !['none', 'canceled', 'incomplete_expired'].includes(row.status),
      showTitle: row?.show_title === 1,
      title: active && row?.show_title === 1 ? 'Sponsor' : null,
    }
  }

  function hostedUrl(value, host) {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.host !== host || url.username || url.password) {
      throw new Error('Unexpected Stripe-hosted URL.')
    }
    return url.href
  }

  return {
    state,
    checkout(user) {
      return serialize(async () => {
        let row = account.get(user.id)
        if (!row) {
          const customer = await stripe.customers.create(
            { email: user.email, metadata: { lotus_member_id: user.id } },
            { idempotencyKey: 'lotus-member-' + user.id },
          )
          insertAccount.run(user.id, customer.id)
          row = account.get(user.id)
        }
        const existing = (await subscriptions(row.customer_id)).find(({ status }) => !['canceled', 'incomplete_expired'].includes(status))
        if (existing) return { error: 'Manage your existing sponsorship in Stripe.' }
        const open = await stripe.checkout.sessions.list({ customer: row.customer_id, status: 'open', limit: 20 })
        const previous = open.data.find((session) => session.mode === 'subscription' && session.metadata?.lotus_price === priceId)
        if (previous) return { url: hostedUrl(previous.url, 'checkout.stripe.com') }
        const session = await stripe.checkout.sessions.create({
          mode: 'subscription',
          line_items: [{ price: priceId, quantity: 1 }],
          customer: row.customer_id,
          metadata: { lotus_price: priceId },
          payment_method_types: ['card'],
          success_url: origin + '/review/account/?sponsorship=returned',
          cancel_url: origin + '/review/account/?sponsorship=cancelled',
        })
        return { url: hostedUrl(session.url, 'checkout.stripe.com') }
      })
    },
    async portal(userId) {
      const row = account.get(userId)
      if (!row) return { error: 'Start a sponsorship first.' }
      const session = await stripe.billingPortal.sessions.create({
        customer: row.customer_id,
        return_url: origin + '/review/account/',
      })
      return { url: hostedUrl(session.url, 'billing.stripe.com') }
    },
    setTitle(userId, show) {
      if (!activeStatuses.has(account.get(userId)?.status)) return false
      setTitle.run(Number(show), userId)
      return true
    },
    verify(payload, signature) {
      const event = stripe.webhooks.constructEvent(payload, signature, secret)
      if (event.livemode !== false) throw new Error('Expected a Stripe test event.')
      return event
    },
    update(event) {
      if (!events.has(event.type)) return
      return serialize(async () => {
        if (seenEvent.get(event.id)) return
        const customer = event.data.object.customer
        if (typeof customer !== 'string' || !byCustomer.get(customer)) return
        const rows = await subscriptions(customer)
        const current = rows.find((sub) => activeStatuses.has(sub.status))
          ?? rows.find((sub) => !['canceled', 'incomplete_expired'].includes(sub.status))
          ?? rows[0]
        db.exec('BEGIN IMMEDIATE')
        try {
          setState.run(current?.status ?? 'none', Number(!!(current?.cancel_at_period_end || current?.cancel_at)), customer)
          addEvent.run(event.id)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      })
    },
  }
}
