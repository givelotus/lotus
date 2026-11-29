import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { observeIssueDistribution } from './distribution-observation.mjs'

const txid = '12' + '34'.repeat(31)
const rpcTxid = '34'.repeat(31) + '12'
const signedHex = '11112222'
const sha256 = createHash('sha256').update(Buffer.from(signedHex, 'hex')).digest('hex')
const snapshot = {
  chain_id: '00'.repeat(32), profile_id: '03'.repeat(32), genesis: '04'.repeat(32),
  height: '102', tip: '05' + '09'.repeat(31), generation: '1', service_epoch: '01'.repeat(16),
}
const blockId = '06' + '07'.repeat(31)
const blockhash = '07'.repeat(31) + '06'
const checkpointToken = 'ab'.repeat(161)

function fixture({ chain = false, mempool = false, wire = signedHex, status = chain ? 200 : 404,
  code = 'not_in_covered_chain', epoch = snapshot.service_epoch, complete = true, changeDuringRead = false,
  order = 'reverse-native', token = order === 'native' ? checkpointToken : null, responseToken = token,
  tip = order === 'native' ? snapshot.tip : '09'.repeat(31) + '05' } = {}) {
  let identityReads = 0
  const calls = []
  const node = {
    chronikUrl: 'http://127.0.0.1:60506',
    rpcHashOrder: order,
    async identity() {
      const service_epoch = changeDuringRead && ++identityReads > 1 ? '02'.repeat(16) : snapshot.service_epoch
      const anchor = { block_id: snapshot.tip, height: snapshot.height }
      return { explorer: { api_version: '1', ready: true, generation: '1', service_epoch,
        binding: { chain_id: snapshot.chain_id, profile_id: snapshot.profile_id, genesis: snapshot.genesis },
        indexed_anchor: anchor, authoritative_anchor: anchor },
        rpcAfter: { blocks: 102, bestblockhash: tip },
        ...(token && { nativeCheckpoints: [{ token }, { token }] }) }
    },
    async rpc(method, args) {
      calls.push([method, args])
      if (method === 'getrawmempool') return Array.isArray(mempool) ? mempool : mempool ? [order === 'native' ? txid : rpcTxid] : []
      if (method === 'getrawtransaction') return wire
      if (method === 'getblockhash') return order === 'native' ? blockId : blockhash
      assert.fail('Unexpected RPC: ' + method)
    },
  }
  const fetchRequest = async url => {
    assert.equal(url, node.chronikUrl + '/v2/explorer/v1/transactions/by-id/' + txid
      + (token ? '?snapshot_token=' + token : ''))
    const result = { api_version: '1', snapshot: { ...snapshot, service_epoch: epoch },
      coverage: { complete, scope: 'canonical_confirmed', from_height: '0', through_height: '102' } }
    if (chain) {
      result.data = { txid, status: 'confirmed', location: { block_id: blockId, height: '100' } }
      if (responseToken) result.snapshot_token = responseToken
    }
    else result.error = { code }
    return Response.json(result, { status })
  }
  return { observe: () => observeIssueDistribution({ txid, sha256 }, node, fetchRequest), calls }
}

test('an unseen, pending and confirmed payout have distinct observations and exact RPC byte orders', async () => {
  const unseen = fixture()
  assert.deepEqual(await unseen.observe(), { state: 'unseen' })
  assert.deepEqual(unseen.calls, [['getrawmempool', undefined]])
  const pending = fixture({ mempool: true })
  assert.deepEqual(await pending.observe(), { state: 'pending' })
  assert.deepEqual(pending.calls, [['getrawmempool', undefined], ['getrawtransaction', [rpcTxid]]])
  const confirmed = fixture({ chain: true })
  assert.deepEqual(await confirmed.observe(), { state: 'confirmed', height: 100, blockId })
  assert.deepEqual(confirmed.calls, [['getblockhash', [100]], ['getrawtransaction', [rpcTxid, false, blockhash]]])
})

test('peer testnet observations keep native hash order and pin the checkpoint snapshot', async () => {
  const pending = fixture({ order: 'native', mempool: true })
  assert.deepEqual(await pending.observe(), { state: 'pending' })
  assert.deepEqual(pending.calls, [['getrawmempool', undefined], ['getrawtransaction', [txid]]])
  const confirmed = fixture({ order: 'native', chain: true })
  assert.deepEqual(await confirmed.observe(), { state: 'confirmed', height: 100, blockId })
  assert.deepEqual(confirmed.calls, [['getblockhash', [100]], ['getrawtransaction', [txid, false, blockId]]])
  await assert.rejects(fixture({ order: 'native', token: null }).observe(), /checkpoint token/)
  await assert.rejects(fixture({ order: 'native', status: 409 }).observe(), /could not check/)
  await assert.rejects(fixture({ order: 'native', chain: true, responseToken: 'ff'.repeat(161) }).observe(), /stable, complete view/)
  await assert.rejects(fixture({ order: 'native', tip: '09'.repeat(31) + '05' }).observe(), /explorer snapshot/)
  await assert.rejects(fixture({ order: 'ambiguous' }).observe(), /hash order/)
})

test('witness mismatch, unavailable coverage and changed snapshots cannot produce a matching result', async () => {
  assert.deepEqual(await fixture({ chain: true, wire: '44332211' }).observe(), { state: 'wire-mismatch', height: 100, blockId })
  assert.deepEqual(await fixture({ mempool: true, wire: '44332211' }).observe(), { state: 'wire-mismatch' })
  await assert.rejects(fixture({ status: 503 }).observe(), /could not check/)
  await assert.rejects(fixture({ code: 'no-such-route' }).observe(), /could not establish/)
  await assert.rejects(fixture({ epoch: '03'.repeat(16) }).observe(), /stable, complete view/)
  await assert.rejects(fixture({ complete: false }).observe(), /stable, complete view/)
  for (const mempool of [[null], ['unparseable-txid'], [{ txid: rpcTxid }]]) {
    await assert.rejects(fixture({ mempool }).observe(), /did not return its mempool/)
  }
  await assert.rejects(fixture({ changeDuringRead: true }).observe(), /chain changed/)
})
