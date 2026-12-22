import Stripe from 'stripe'
import { randomUUID } from 'node:crypto'

const events = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
])
const activeStatuses = new Set(['active', 'trialing'])
const endedStatuses = new Set(['canceled', 'incomplete_expired'])
const minAmount = 100
const maxAmount = 100_000
const validAmount = value => Number.isSafeInteger(value) && value >= minAmount && value <= maxAmount
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const monthlyUsd = price => price?.livemode === false && price.currency === 'usd'
  && Number.isSafeInteger(price.unit_amount) && price.unit_amount > 0
  && price.recurring?.interval === 'month' && price.recurring.interval_count === 1

export async function openSponsorship({ db, origin, env, stripe }) {
  const { LOTUS_STRIPE_TEST_KEY: key, LOTUS_STRIPE_WEBHOOK_SECRET: secret, LOTUS_STRIPE_PRICE: priceId } = env
  if (!key && !secret && !priceId) return null
  if (!/^(?:sk|rk|rkcs)_test_/.test(key) || !secret?.startsWith('whsec_') || !priceId?.startsWith('price_')) {
    throw new Error('Set a Stripe test key, webhook secret and recurring test Price together.')
  }
  stripe ??= new Stripe(key, { timeout: 8000, maxNetworkRetries: 1 })
  const price = await stripe.prices.retrieve(priceId)
  if (!price.active || !monthlyUsd(price)) {
    throw new Error('The sponsorship pilot requires an active monthly USD test Price.')
  }

  const product = typeof price.product === 'string' && price.product.startsWith('prod_') ? price.product : null
  const customAmounts = env.LOTUS_STRIPE_CUSTOM_AMOUNTS === '1'
  if (customAmounts && (!product || !validAmount(price.unit_amount))) {
    throw new Error('Chosen amounts require an approved sponsorship Product and an in-range default Price.')
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS sponsorship (
      user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
      customer_id TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'none',
      ending INTEGER NOT NULL DEFAULT 0 CHECK (ending IN (0, 1)),
      ends_at TEXT,
      amount_cents INTEGER,
      show_title INTEGER NOT NULL DEFAULT 0 CHECK (show_title IN (0, 1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sponsorship_event (id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS sponsorship_checkout (
      customer_id TEXT PRIMARY KEY REFERENCES sponsorship(customer_id) ON DELETE CASCADE,
      attempt TEXT UNIQUE NOT NULL,
      started INTEGER NOT NULL,
      session_id TEXT,
      amount_cents INTEGER,
      product_id TEXT,
      price_id TEXT
    ) STRICT;
  `)
  const column = db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?')
  if (!column.get('sponsorship', 'ends_at')) db.exec('ALTER TABLE sponsorship ADD COLUMN ends_at TEXT')
  if (!column.get('sponsorship', 'amount_cents')) db.exec('ALTER TABLE sponsorship ADD COLUMN amount_cents INTEGER')
  if (!column.get('sponsorship_checkout', 'amount_cents')) db.exec('ALTER TABLE sponsorship_checkout ADD COLUMN amount_cents INTEGER')
  if (!column.get('sponsorship_checkout', 'product_id')) db.exec('ALTER TABLE sponsorship_checkout ADD COLUMN product_id TEXT')
  if (!column.get('sponsorship_checkout', 'price_id')) db.exec('ALTER TABLE sponsorship_checkout ADD COLUMN price_id TEXT')
  const account = db.prepare('SELECT * FROM sponsorship WHERE user_id = ?')
  const byCustomer = db.prepare('SELECT * FROM sponsorship WHERE customer_id = ?')
  const insertAccount = db.prepare('INSERT OR IGNORE INTO sponsorship (user_id, customer_id) VALUES (?, ?)')
  const setState = db.prepare('UPDATE sponsorship SET status = ?, ending = ?, ends_at = ?, amount_cents = ? WHERE customer_id = ?')
  const setTitle = db.prepare('UPDATE sponsorship SET show_title = ? WHERE user_id = ?')
  const seenEvent = db.prepare('SELECT 1 FROM sponsorship_event WHERE id = ?')
  const addEvent = db.prepare('INSERT INTO sponsorship_event (id) VALUES (?)')
  const checkoutAttempt = db.prepare('SELECT * FROM sponsorship_checkout WHERE customer_id = ?')
  const reserveCheckout = db.prepare('INSERT OR IGNORE INTO sponsorship_checkout (customer_id, attempt, started, amount_cents, product_id, price_id) VALUES (?, ?, ?, ?, ?, ?)')
  const recordSession = db.prepare('UPDATE sponsorship_checkout SET session_id = ? WHERE attempt = ?')
  const clearCheckout = db.prepare('DELETE FROM sponsorship_checkout WHERE attempt = ?')

  let tail = Promise.resolve()
  function serialize(action) {
    const result = tail.then(action)
    tail = result.catch(() => {})
    return result
  }

  async function subscriptions(customer) {
    const matching = []
    for await (const subscription of stripe.subscriptions.list({ customer, status: 'all', limit: 100 })) {
      if (subscription.livemode !== false) throw new Error('Unexpected live subscription.')
      const { data, has_more: more } = subscription.items
      const item = data.find(({ price }) => price.id === priceId || (product && price.product === product))
      if (!item) continue
      if (data.length !== 1 || more || (item.quantity ?? 1) !== 1
          || (item.price.id !== priceId && (!monthlyUsd(item.price) || !validAmount(item.price.unit_amount)))) {
        throw new Error('Unexpected sponsorship subscription terms.')
      }
      matching.push({ ...subscription, amountCents: item.price.id === priceId ? price.unit_amount : item.price.unit_amount })
    }
    return matching
  }

  function state(userId) {
    const row = account.get(userId)
    const active = activeStatuses.has(row?.status)
    return {
      amountCents: row?.amount_cents ?? price.unit_amount,
      defaultAmountCents: price.unit_amount,
      ...(customAmounts ? { customAmounts: { defaultCents: price.unit_amount, minCents: minAmount, maxCents: maxAmount } } : {}),
      status: row?.status ?? 'none',
      ending: row?.ending === 1,
      endsAt: row?.ends_at ?? null,
      hasCustomer: !!row,
      canSubscribe: !row || ['none', 'canceled', 'incomplete_expired'].includes(row.status),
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

  async function checkoutSession(row, requestedAmount) {
    const customer = row.customer_id
    let pending = checkoutAttempt.get(customer)
    // Search all statuses under this customer before retiring an unresolved
    // idempotency key. Do not retry the old key after Stripe may have pruned it.
    const aged = pending && Date.now() - pending.started > 23 * 60 * 60 * 1000
    if (pending && !pending.session_id && (aged || pending.price_id === null)) {
      let inspected = 0
      const params = { customer, created: { gte: Math.floor(pending.started / 1000) - 120 }, limit: 100 }
      for await (const session of stripe.checkout.sessions.list(params)) {
        if (session.metadata?.lotus_attempt === pending.attempt) {
          recordSession.run(session.id, pending.attempt)
          break
        }
        if (++inspected >= 500) return { error: 'A previous checkout needs support before you try again.' }
      }
      const recovered = checkoutAttempt.get(customer)
      if (recovered?.attempt === pending.attempt && !recovered.session_id) {
        if (!aged) return { error: 'Stripe is still confirming your earlier checkout.' }
        clearCheckout.run(pending.attempt)
      }
      pending = checkoutAttempt.get(customer)
    }
    const offeredAmount = requestedAmount ?? price.unit_amount
    function retryAmount(amount) {
      return offeredAmount === amount ? null : {
        error: `Your earlier Checkout is for ${usd.format(amount / 100)} per month. ` + (customAmounts
          ? 'Resume it at that amount or wait for it to expire.' : 'Wait for it to expire before starting a new Checkout.'),
      }
    }
    if (pending?.session_id) {
      const session = await stripe.checkout.sessions.retrieve(pending.session_id)
      if (session.status === 'open') {
        const amount = pending.amount_cents ?? session.amount_subtotal
        if (!Number.isSafeInteger(amount) || amount <= 0
            || (session.amount_subtotal !== undefined && session.amount_subtotal !== amount)) {
          return { error: 'Stripe could not verify the amount of your earlier checkout.' }
        }
        return retryAmount(amount) ?? { url: hostedUrl(session.url, 'checkout.stripe.com') }
      }
      if (session.status === 'complete') {
        if (typeof session.subscription !== 'string') return { error: 'Stripe is still confirming your checkout.' }
        const subscription = await stripe.subscriptions.retrieve(session.subscription)
        if (subscription.livemode !== false || !endedStatuses.has(subscription.status)) {
          return { error: 'Manage your existing sponsorship in Stripe.' }
        }
      } else if (session.status !== 'expired') {
        return { error: 'Stripe is still confirming your checkout.' }
      }
      clearCheckout.run(pending.attempt)
      pending = checkoutAttempt.get(customer)
    }
    if (!pending) {
      const existing = (await subscriptions(customer)).find(({ status }) => !endedStatuses.has(status))
      if (existing) return { error: 'Manage your existing sponsorship in Stripe.' }
      reserveCheckout.run(customer, randomUUID(), Date.now(), offeredAmount,
        offeredAmount === price.unit_amount ? null : product, priceId)
      pending = checkoutAttempt.get(customer)
    }
    const mismatch = retryAmount(pending.amount_cents)
    if (mismatch) return mismatch
    if (pending.product_id !== null && (!product || pending.product_id !== product)) {
      throw new Error('The original sponsorship Product is unavailable.')
    }
    const terms = pending.product_id === null ? { price: pending.price_id } : {
      price_data: { currency: 'usd', product: pending.product_id, unit_amount: pending.amount_cents, recurring: { interval: 'month' } },
    }
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ ...terms, quantity: 1 }],
      customer,
      metadata: { lotus_price: pending.price_id, lotus_attempt: pending.attempt },
      allowed_payment_method_types: ['card'],
      success_url: origin + '/review/account/?sponsorship=returned',
      cancel_url: origin + '/review/account/?sponsorship=cancelled',
    }, { idempotencyKey: 'lotus-checkout-' + pending.attempt })
    recordSession.run(session.id, pending.attempt)
    if (session.status !== 'open') return { error: 'Stripe is still confirming your checkout.' }
    return { url: hostedUrl(session.url, 'checkout.stripe.com') }
  }

  async function reconcile(customer, eventId) {
    const rows = await subscriptions(customer)
    const current = rows.find((sub) => activeStatuses.has(sub.status))
      ?? rows.find((sub) => !endedStatuses.has(sub.status))
      ?? rows[0]
    const cancelAt = current?.cancel_at
    let endsAt = null
    if (activeStatuses.has(current?.status) && Number.isSafeInteger(cancelAt) && cancelAt > 0) {
      const date = new Date(cancelAt * 1000)
      if (Number.isFinite(date.getTime())) endsAt = date.toISOString()
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      setState.run(current?.status ?? 'none', Number(!!(current?.cancel_at_period_end || cancelAt)), endsAt, current?.amountCents ?? null, customer)
      if (eventId) addEvent.run(eventId)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    state,
    checkout(user, amountCents) {
      if (amountCents !== undefined && (!customAmounts || !validAmount(amountCents))) {
        return { error: 'Choose a valid monthly test sponsorship amount.' }
      }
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
        return checkoutSession(row, amountCents)
      })
    },
    async portal(userId) {
      const row = account.get(userId)
      if (!row) return { error: 'Start a sponsorship first.' }
      const session = await stripe.billingPortal.sessions.create({
        customer: row.customer_id,
        return_url: origin + '/review/account/?sponsorship=portal',
      })
      return { url: hostedUrl(session.url, 'billing.stripe.com') }
    },
    refresh(userId) {
      return serialize(async () => {
        const row = account.get(userId)
        if (row) await reconcile(row.customer_id)
        return state(userId)
      })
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
        await reconcile(customer, event.id)
      })
    },
  }
}
