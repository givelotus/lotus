import { createHash } from 'node:crypto'

const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const b64ToHex = value => typeof value === 'string' && value.length > 0 ? Buffer.from(value, 'base64').toString('hex') : ''
const snapshotFields = ['chain_id', 'profile_id', 'genesis', 'height', 'tip', 'generation', 'service_epoch']
const sameSnapshot = (a, b) => a && b && snapshotFields.every(key => a[key] === b[key])

function isCheckpointToken(token) {
  if (typeof token !== 'string' || (token.length !== 322 && token.length !== 340)
      || !/^[a-f0-9]+$/.test(token)) return false
  if (token.length === 322) return token.startsWith('01')
  if (!token.startsWith('02')) return false
  const finality = token.slice(322)
  return finality.startsWith('01') || finality === '000000000000000000'
}

function normalizeProtoSnapshot(raw, rpcHash) {
  if (!raw || typeof raw !== 'object') return null
  return {
    chain_id: b64ToHex(raw.chain_id),
    profile_id: b64ToHex(raw.profile_id),
    genesis: rpcHash(b64ToHex(raw.genesis)),
    height: raw.height,
    tip: rpcHash(b64ToHex(raw.tip)),
    generation: raw.generation,
    service_epoch: b64ToHex(raw.service_epoch),
  }
}

function explorerSnapshot({ explorer, rpcAfter }, rpcHash) {
  const { generation, service_epoch, binding, indexed_anchor, authoritative_anchor } = explorer
  const { blocks, bestblockhash } = rpcAfter
  if (explorer.api_version !== '1' || explorer.ready !== true
      || ![binding?.chain_id, binding?.profile_id, binding?.genesis, bestblockhash].every(isHash)
      || !Number.isSafeInteger(blocks) || blocks < 1
      || indexed_anchor?.height !== String(blocks) || indexed_anchor?.block_id !== rpcHash(bestblockhash)
      || authoritative_anchor?.height !== indexed_anchor.height || authoritative_anchor?.block_id !== indexed_anchor.block_id
      || typeof generation !== 'string' || !/^\d+$/.test(generation)
      || typeof service_epoch !== 'string' || !/^[a-f0-9]{32}$/.test(service_epoch)) {
    throw new Error('Chronik did not identify the current explorer snapshot.')
  }
  const { chain_id, profile_id, genesis } = binding
  return { chain_id, profile_id, genesis, height: indexed_anchor.height, tip: indexed_anchor.block_id, generation, service_epoch }
}

function observedWire(signedHex, expectedHash) {
  if (typeof signedHex !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(signedHex)) {
    throw new Error('The isolated node did not return the transaction wire bytes.')
  }
  return createHash('sha256').update(Buffer.from(signedHex, 'hex')).digest('hex') === expectedHash
}

// This is a status observation only. A missing transaction is never authorization to submit it.
export async function observeIssueDistribution({ txid, sha256 }, { identity, rpc, chronikUrl, rpcHashOrder, fetchChronik }, fetchRequest = fetchChronik ?? fetch) {
  if (!isHash(txid) || !isHash(sha256)) throw new Error('The prepared payout record has invalid transaction identifiers.')
  if (rpcHashOrder !== 'native' && rpcHashOrder !== 'reverse-native') throw new Error('Unknown payout RPC hash order.')
  const rpcHash = value => rpcHashOrder === 'native' ? value : Buffer.from(value, 'hex').reverse().toString('hex')
  const options = { pinNativeCheckpoints: true }
  const before = await identity(options)
  const snapshot = explorerSnapshot(before, rpcHash)
  const rpcTxid = rpcHash(txid)
  const token = before.nativeCheckpoints?.[1]?.token
  if (!isCheckpointToken(token)) {
    throw new Error('Chronik did not supply the pinned checkpoint token.')
  }
  const url = chronikUrl + '/explorer/transactions/by-id/' + rpcTxid
    + '?' + new URLSearchParams({ snapshot_token: token })
  const response = await fetchRequest(url, {
    headers: { Accept: 'application/json' },
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  if (response.status !== 200 && response.status !== 404) {
    throw new Error('Chronik could not check the prepared transaction.')
  }
  const result = await response.json()
  const coverage = result.coverage
  const observedSnapshot = normalizeProtoSnapshot(result.snapshot, rpcHash)
  if (!sameSnapshot(snapshot, observedSnapshot)
      || (response.status === 200 && result.snapshot_token !== token)
      || coverage?.complete !== true || coverage.scope !== 'canonical_confirmed'
      || coverage.from_height !== '0' || coverage.through_height !== snapshot.height) {
    throw new Error('Chronik did not provide a stable, complete view of the selected chain.')
  }

  let observation
  if (response.status === 200) {
    const summary = result.tx?.summary
    const height = Number(summary?.location?.height)
    const blockId = rpcHash(b64ToHex(summary?.location?.block_id))
    if (rpcHash(b64ToHex(summary?.txid)) !== txid || summary.status !== 'confirmed' || !isHash(blockId)
        || !Number.isSafeInteger(height) || height < 1 || height > before.rpcAfter.blocks
        || String(height) !== summary.location.height) {
      throw new Error('Chronik did not identify the prepared transaction in a canonical block.')
    }
    const blockhash = rpcHash(blockId)
    if (await rpc('getblockhash', [height]) !== blockhash) {
      throw new Error('RPC and Chronik disagreed on the payout block.')
    }
    const wire = await rpc('getrawtransaction', [rpcTxid, false, blockhash])
    observation = { state: observedWire(wire, sha256) ? 'confirmed' : 'wire-mismatch', height, blockId }
  } else {
    if (result.code !== 'not_in_covered_chain') {
      throw new Error('Chronik could not establish whether the prepared transaction is confirmed.')
    }
    const mempool = await rpc('getrawmempool')
    if (!Array.isArray(mempool) || !mempool.every(isHash)) throw new Error('The isolated node did not return its mempool.')
    if (mempool.includes(rpcTxid)) {
      const wire = await rpc('getrawtransaction', [rpcTxid])
      observation = { state: observedWire(wire, sha256) ? 'pending' : 'wire-mismatch' }
    } else {
      observation = { state: 'unseen' }
    }
  }
  const after = await identity(options)
  // Chronik deterministically includes finality in its newer token, so even a same-tip change makes the view stale.
  if (!sameSnapshot(snapshot, explorerSnapshot(after, rpcHash)) || after.nativeCheckpoints?.[1]?.token !== token) {
    throw new Error('The chain changed during payout reconciliation. Retry the status check.')
  }
  return observation
}
