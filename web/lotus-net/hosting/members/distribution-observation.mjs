import { createHash } from 'node:crypto'

const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const reverseHash = value => Buffer.from(value, 'hex').reverse().toString('hex')
const snapshotFields = ['chain_id', 'profile_id', 'genesis', 'height', 'tip', 'generation', 'service_epoch']
const sameSnapshot = (a, b) => a && b && snapshotFields.every(key => a[key] === b[key])

function explorerSnapshot({ snapshot, explorer }) {
  const { generation, service_epoch } = explorer
  if (typeof generation !== 'string' || !/^\d+$/.test(generation)
      || typeof service_epoch !== 'string' || !/^[a-f0-9]{32}$/.test(service_epoch)) {
    throw new Error('Chronik did not identify the current explorer snapshot.')
  }
  return { ...snapshot.snapshot, genesis: explorer.binding.genesis, generation, service_epoch }
}

function observedWire(signedHex, expectedHash) {
  if (typeof signedHex !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(signedHex)) {
    throw new Error('The isolated node did not return the transaction wire bytes.')
  }
  return createHash('sha256').update(Buffer.from(signedHex, 'hex')).digest('hex') === expectedHash
}

// This is a status observation only. A missing transaction is never authorization to submit it.
export async function observeIssueDistribution({ txid, sha256 }, { identity, rpc, chronikUrl }, fetchRequest = fetch) {
  if (!isHash(txid) || !isHash(sha256)) throw new Error('The prepared payout record has invalid transaction identifiers.')
  const before = await identity()
  const snapshot = explorerSnapshot(before)
  const rpcTxid = reverseHash(txid)
  const response = await fetchRequest(chronikUrl + '/v2/explorer/v1/transactions/by-id/' + txid, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  if (response.status !== 200 && response.status !== 404) {
    throw new Error('Chronik could not check the prepared transaction.')
  }
  const result = await response.json()
  const coverage = result.coverage
  if (result.api_version !== '1' || !sameSnapshot(snapshot, result.snapshot)
      || coverage?.complete !== true || coverage.scope !== 'canonical_confirmed'
      || coverage.from_height !== '0' || coverage.through_height !== snapshot.height) {
    throw new Error('Chronik did not provide a stable, complete view of the selected chain.')
  }

  let observation
  if (response.status === 200) {
    const { data } = result
    const height = Number(data?.location?.height)
    const blockId = data?.location?.block_id
    if (data?.txid !== txid || data.status !== 'confirmed' || !isHash(blockId)
        || !Number.isSafeInteger(height) || height < 1 || height > before.rpcAfter.blocks
        || String(height) !== data.location.height) {
      throw new Error('Chronik did not identify the prepared transaction in a canonical block.')
    }
    const blockhash = reverseHash(blockId)
    if (await rpc('getblockhash', [height]) !== blockhash) {
      throw new Error('RPC and Chronik disagreed on the payout block.')
    }
    const wire = await rpc('getrawtransaction', [rpcTxid, false, blockhash])
    observation = { state: observedWire(wire, sha256) ? 'confirmed' : 'wire-mismatch', height, blockId }
  } else {
    if (result.error?.code !== 'not_in_covered_chain') {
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
  const after = await identity()
  if (!sameSnapshot(snapshot, explorerSnapshot(after)) || before.rpcAfter.bestblockhash !== after.rpcAfter.bestblockhash) {
    throw new Error('The chain changed during payout reconciliation. Retry the status check.')
  }
  return observation
}
