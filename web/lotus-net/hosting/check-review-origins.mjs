import { parseArgs } from 'node:util'
import { profileIdentityFailure } from '../../../wallets/vase-web/src/connect-check.js'
import { selectTestnetReviewProfile } from '../../../wallets/vase-web/src/testnet-review-profile.js'

const hashPattern = /^[0-9a-f]{64}$/
const explorerApi = '/api/v1/explorer'
const localHosts = new Set(['127.0.0.1', '[::1]', 'localhost'])

function readOrigin(value, canonical) {
  const url = new URL(value)
  const loopback = url.protocol === 'http:' && localHosts.has(url.hostname)
  if ((!loopback && url.origin !== canonical) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`Use ${canonical} or an HTTP loopback origin without credentials or a path.`)
  }
  return url.origin
}

async function request(origin, route) {
  const response = await fetch(origin + route, {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error(`GET ${origin}${route} returned HTTP ${response.status}.`)
  return response
}

const matchesFields = (observed, expected) =>
  Object.entries(expected).every(([field, value]) => observed?.[field] === value)

async function checkOrigins({ wallet, explorer, profile: profileId, checkpoint }) {
  const profile = selectTestnetReviewProfile(profileId)
  if (!hashPattern.test(checkpoint ?? '')) throw new Error('Provide the trusted block-one RPC hash.')
  const walletOrigin = readOrigin(wallet, 'https://wallet.lotus.net')
  const explorerOrigin = readOrigin(explorer, 'https://explorer.lotus.net')
  const checkpointWire = Buffer.from(checkpoint, 'hex').reverse().toString('hex')
  const [walletResponse, statusResponse, readyResponse] = await Promise.all([
    request(walletOrigin, '/node-profile'),
    request(explorerOrigin, explorerApi + '/status'),
    request(explorerOrigin, '/readyz'),
  ])
  const [identity, status, ready] = await Promise.all([
    walletResponse.json(), statusResponse.json(), readyResponse.text(),
  ])
  if (identity.profileId !== profileId || identity.expectedCheckpoint !== checkpoint ||
      profileIdentityFailure(identity, profile, true)) {
    throw new Error('Vase did not verify the selected peer testnet profile and checkpoint.')
  }

  const binding = {
    chain_id: profile.signing_chain_id_hex,
    genesis: profile.genesis_chronik_hex,
    profile_id: profile.chronik_index_profile_id,
  }
  if (ready !== 'ready' || status.api_version !== '1' || status.ready !== true ||
      !matchesFields(status.binding, binding) ||
      typeof status.service_epoch !== 'string' || !status.service_epoch ||
      typeof status.generation !== 'string' || !status.generation) {
    throw new Error('The explorer is unready or does not serve the selected Chronik binding.')
  }

  const { height, block_id: tip } = identity.explorer.indexed_anchor
  if ([status.indexed_anchor, status.authoritative_anchor].some(anchor =>
    anchor?.height !== height || anchor.block_id !== tip)) {
    throw new Error(`The explorer and Vase tips disagree. Vase is at height ${height}, explorer at ${status.indexed_anchor?.height ?? 'unknown'}. If a block just arrived, repeat the check.`)
  }

  const expectedSnapshot = {
    ...binding, height, tip, service_epoch: status.service_epoch, generation: status.generation,
  }
  const blocks = await Promise.all([['1', checkpointWire], [height, tip]].map(async ([number, hash]) => {
    const result = await (await request(explorerOrigin, explorerApi + '/blocks/by-height/' + number)).json()
    if (result.api_version !== '1' || !matchesFields(result.snapshot, expectedSnapshot) ||
        result.data?.height !== number || result.data.block_id !== hash) {
      throw new Error(`Explorer block ${number} did not match the same indexed snapshot and expected hash. If a block just arrived, repeat the check.`)
    }
    return { height: number, hash }
  }))

  return {
    verifiedAt: new Date().toISOString(),
    profile: profileId,
    registrySourceCommit: profile.source_commit,
    walletOrigin,
    explorerOrigin,
    signingChainId: profile.signing_chain_id_hex,
    genesisRpc: profile.genesis_rpc_hex,
    checkpointRpc: checkpoint,
    checkpointChronik: blocks[0].hash,
    tipRpc: identity.rpcAfter.bestblockhash,
    tipChronik: blocks[1].hash,
    height: Number(height),
    walletPeerCount: identity.peerCount,
  }
}

try {
  const { values } = parseArgs({ options: {
    wallet: { type: 'string', default: 'https://wallet.lotus.net' },
    explorer: { type: 'string', default: 'https://explorer.lotus.net' },
    profile: { type: 'string' },
    checkpoint: { type: 'string' },
  } })
  console.log(JSON.stringify(await checkOrigins(values), null, 2))
} catch (error) {
  console.error(`Hosted testnet preflight failed. ${error.message}`)
  process.exitCode = 1
}
