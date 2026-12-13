import { randomUUID } from 'node:crypto'
import { get } from 'node:http'
import registry from '../../../../docs/lotus/network-profiles/v1.json' with { type: 'json' }
import { configuredRegtestCapture, pinnedRegtestIdentityFailure, profileIdentityFailure, regtestIdentityFailure } from '../../../../wallets/vase-web/src/connect-check.js'
import { qualifiedHostedVaseProfile } from '../../../../wallets/vase-web/src/testnet-review-profile.js'
import { decodeTyped, XpiAddrError } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

export class DistributionAddressError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const hostedWalletOrigin = 'https://wallet.lotus.net'

export function distributionProfile(checkpoint, { profileId, profiles = registry } = {}) {
  if (profileId !== undefined) {
    const selected = qualifiedHostedVaseProfile(profiles, profileId, checkpoint)
    return Object.freeze({ id: profileId, checkpoint, addressHrp: selected.native_address_hrp, network: 'test' })
  }
  if (typeof checkpoint !== 'string' || !/^[a-f0-9]{64}$/.test(checkpoint)) throw new Error('Set the exact regtest block-one checkpoint for distributions.')
  const id = registry.active_profiles.regtest
  const network = registry.profiles[id]
  if (network?.rpc_network !== 'regtest') throw new Error('The distribution pilot requires the regtest profile.')
  return Object.freeze({ id, checkpoint, addressHrp: network.native_address_hrp })
}

export function openDistributionAddress(db, checkpoint = '', options) {
  if (!checkpoint && options?.profileId === undefined) return null
  const profile = distributionProfile(checkpoint, options)
  const { id } = profile
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_distribution_address (
      user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
      profile_id TEXT NOT NULL,
      checkpoint TEXT NOT NULL,
      address TEXT,
      revision TEXT NOT NULL,
      PRIMARY KEY (user_id, profile_id, checkpoint)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS member_distribution_verification (
      user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
      revision TEXT NOT NULL
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS member_distribution_retire_on_email_change
    AFTER UPDATE OF email, emailVerified ON user
    WHEN OLD.email IS NOT NEW.email OR (OLD.emailVerified = 1 AND NEW.emailVerified != 1)
    BEGIN
      DELETE FROM member_distribution_address WHERE user_id = OLD.id;
      INSERT INTO member_distribution_verification (user_id, revision) VALUES (OLD.id, hex(randomblob(16)))
      ON CONFLICT (user_id) DO UPDATE SET revision = excluded.revision;
    END;
  `)
  const isVerified = db.prepare('SELECT 1 FROM user WHERE id = ? AND email = ? AND emailVerified = 1')
  const verification = db.prepare('SELECT revision FROM member_distribution_verification WHERE user_id = ?')
  const find = db.prepare(`
    SELECT address, revision FROM member_distribution_address
    WHERE user_id = ? AND profile_id = ? AND checkpoint = ?
  `)
  const store = db.prepare(`
    INSERT INTO member_distribution_address (user_id, profile_id, checkpoint, address, revision)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, profile_id, checkpoint) DO UPDATE SET address = excluded.address, revision = excluded.revision
  `)

  function read(user) {
    if (!isVerified.get(user.id, user.email)) throw new DistributionAddressError(401, 'Sign in with a verified email first.')
    return { profile, ...(find.get(user.id, id, checkpoint) ?? { address: null, revision: verification.get(user.id)?.revision ?? null }) }
  }

  function update(user, input, beforeChange) {
    if (!input || typeof input !== 'object' || Object.keys(input).length !== 4
      || !['profileId', 'checkpoint', 'revision', 'address'].every(key => Object.hasOwn(input, key))) {
      throw new DistributionAddressError(400, 'Provide one receiving address choice for this test network.')
    }
    if (input.profileId !== id || input.checkpoint !== checkpoint) {
      throw new DistributionAddressError(409, 'The test network changed. Check the current network before saving.')
    }
    let address = input.address
    if (address !== null) {
      try {
        if (typeof address !== 'string' || decodeTyped(address.trim(), profile.addressHrp).type !== 1) {
          throw new DistributionAddressError(400, 'Enter a Vase receiving address from this private test network.')
        }
      } catch (failure) {
        if (!(failure instanceof XpiAddrError)) throw failure
        throw new DistributionAddressError(400, 'Enter a Vase receiving address from this private test network.')
      }
      address = address.trim().toLowerCase()
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = read(user)
      if (current.revision !== input.revision) {
        throw new DistributionAddressError(409, 'This address changed. Check the saved address before trying again.')
      }
      if (address !== current.address) {
        beforeChange?.(user, current)
        store.run(user.id, id, checkpoint, address, randomUUID())
      }
      const result = read(user)
      db.exec('COMMIT')
      return result
    } catch (failure) {
      db.exec('ROLLBACK')
      throw failure
    }
  }

  return { read, update }
}

export function hostedDistributionWallet(identity, profile, profileId, checkpoint) {
  return identity?.walletPayments === true && identity.profileId === profileId
    && identity.expectedCheckpoint === checkpoint && !profileIdentityFailure(identity, profile, true)
    ? hostedWalletOrigin + '/live.html' : null
}

export async function readHostedWalletIdentity(port) {
  const reply = await new Promise((resolve, reject) => {
    // Node fetch sets Host from the loopback URL instead of preserving the wallet Host.
    get({ hostname: '127.0.0.1', port, path: '/node-profile', agent: false, signal: AbortSignal.timeout(4000),
      headers: { host: new URL(hostedWalletOrigin).host, accept: 'application/json' } }, resolve).once('error', reject)
  })
  if (reply.statusCode !== 200 || reply.headers['content-type']?.split(';', 1)[0] !== 'application/json') {
    reply.destroy()
    return null
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of reply) {
    bytes += chunk.length
    if (bytes > 32_768) {
      reply.destroy()
      return null
    }
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function distributionWallet(checkpoint, port, { profileId } = {}) {
  const hostedProfile = profileId === undefined ? null : qualifiedHostedVaseProfile(registry, profileId, checkpoint)
  if (!checkpoint || !port) return async () => null
  if (!/^\d{4,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
    throw new Error('Set the distribution Vase gateway to a loopback port.')
  }
  const capture = hostedProfile ? null : configuredRegtestCapture(process.env)
  const origin = `http://127.0.0.1:${Number(port)}`
  return async () => {
    try {
      if (hostedProfile) {
        return hostedDistributionWallet(await readHostedWalletIdentity(port), hostedProfile, profileId, checkpoint)
      }
      const response = await fetch(origin + '/node-profile', {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000),
      })
      if (!response.ok) return null
      const identity = await response.json()
      const failure = capture ? pinnedRegtestIdentityFailure(identity, capture) : regtestIdentityFailure(identity)
      return identity.expectedCheckpoint === checkpoint && !failure
        ? origin + '/live.html' : null
    } catch {
      return null
    }
  }
}
