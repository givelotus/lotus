import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { readNodeIdentity } from './mining-worker.mjs'

const reverse = hash => Buffer.from(hash, 'hex').reverse().toString('hex')
const b64 = hash => Buffer.from(hash, 'hex').toString('base64')
const genesis = '14027b3cbe7691fbfdc1630045e31ea2aba4bf592c8ef8c132f390fb00000000'
const blockOne = '4256490bb814558c2a5ecea8aa9aeca3840ad9183cd524b400a4ee8b70350000'
const indexProfile = '1693d44e85f9945f581763315cdbe113ccba2ecd1643e3c1bf1737bde5f99e88'

// A node that prints hashes through `print`, beside an index that stores them as given.
function node(print, indexed = { genesis, blockOne }) {
  return async (url, { body } = {}) => {
    const json = value => ({ ok: true, json: async () => value })
    if (!body) {
      return json({ snapshot: { genesis: b64(indexed.genesis), profile_id: b64(indexProfile) },
        block: { summary: { block_id: b64(indexed.blockOne) } } })
    }
    const { method, params } = JSON.parse(body)
    assert.equal(method, 'getblockhash')
    return json({ id: 'mining-worker', error: null, result: print(params[0] === 0 ? genesis : blockOne) })
  }
}

test('the worker takes its chain identity from the node and its index, in either hash order', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lotus-mining-worker-'))
  try {
    const cookie = path.join(directory, 'pool-rpc')
    await writeFile(cookie, 'pool-rpc:secret\n')
    const read = fetchNode => readNodeIdentity({ rpcPort: '11604', chronikPort: '18331', cookie, fetchNode })

    assert.deepEqual(await read(node(reverse)), {
      checkpoint: reverse(blockOne), wireCheckpoint: blockOne,
      genesisRpc: reverse(genesis), genesisChronik: genesis, indexProfile,
    })
    assert.deepEqual(await read(node(hash => hash)), {
      checkpoint: blockOne, wireCheckpoint: blockOne, genesisRpc: genesis, genesisChronik: genesis, indexProfile,
    })
    // An index on another chain, or one that disagrees about block 1, stops the worker.
    await assert.rejects(read(node(reverse, { genesis: indexProfile, blockOne })), /different chains/)
    await assert.rejects(read(node(reverse, { genesis, blockOne: indexProfile })), /different chains/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
