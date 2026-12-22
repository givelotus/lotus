import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ChronikClient,
  ChronikStaleSnapshotError,
  JSON_CONTENT_TYPE,
  reverseHex32,
} from '../dist/index.js'

const LIVE_TESTNET_STATUS_JSON = {
  api_version: '1',
  authoritative_anchor: {
    block_id: '00000000d3ac8fc661121f88071b89c2125c1ebed54b477aa6211e5fda5b8f54',
    height: '2598',
  },
  binding: {
    chain_id: '351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806',
    genesis: '00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150',
    profile_id: '55b504e00d1e4e2b87c8d251e8174777b37a27253987de1849718e932699ec87',
  },
  block_size_limit: { height: '2598', limit: '32000000', median: '291', window: '2599' },
  capabilities: {
    accepted_pool: false,
    asset_events: true,
    assets: true,
    blocks: true,
    branches: true,
    detached_history: false,
    finality: false,
    outputs: true,
    price_oracle: true,
    stats: true,
    transaction_wire: true,
    transactions: true,
  },
  coin_lifespan: {
    height: '2598',
    max_blocks: '21024000',
    min_blocks: '262980',
    target_block_interval_seconds: '120',
  },
  coverage: {
    complete: true,
    from_height: '0',
    scope: 'canonical_confirmed',
    through_height: '2598',
  },
  dust_limit_atoms: '23535',
  fee_rate: {
    atoms_per_kcu: '34872',
    block_id: '00000000d3ac8fc661121f88071b89c2125c1ebed54b477aa6211e5fda5b8f54',
    floor_atoms_per_kcu: '8719',
    height: '2598',
  },
  generation: '5206',
  indexed_anchor: {
    block_id: '00000000d3ac8fc661121f88071b89c2125c1ebed54b477aa6211e5fda5b8f54',
    height: '2598',
  },
  limits: {
    cursor_bytes: '2048',
    examined_records: '1024',
    key_reads: '4096',
    page_size: '100',
    request_bytes: '32768',
    response_bytes: '262144',
    wire_chunk_bytes: '32768',
  },
  ready: true,
  reason: 'ready',
  rent_atoms_per_block_q32: '10108080869',
  service_epoch: '4e7ca0e84c5a6a5a9b6575f3c8a427ce',
}

const LIVE_TESTNET_BLOCK_1_JSON = {
  api_version: '1',
  coverage: {
    complete: true,
    from_height: '0',
    scope: 'canonical_confirmed',
    through_height: '2598',
  },
  data: {
    block_id: '000000024ba67bff413d883b6c59bb6239481e55f040c3fe47eab39151bc0868',
    body_availability: 'complete',
    confirmations: '2598',
    finality: 'unknown',
    header: {
      bits: '486866944',
      height: '1',
      nonce: '3301353994429',
      prev_id: '00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150',
      size: '352',
      state_root: 'e8b1c395a130e4bbd0d1877c1f3b6b539d85bf1105eecadd3cf7c42b0486eaa5',
      time: '1797476602',
      tx_root: '46c32db1844c2c909303bac5f6c5ecfbcb61e95fd9a63b8620bfc76bce9c3fc0',
      version: '2',
    },
    height: '1',
    prev_id: '00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150',
    size: '352',
    status: 'confirmed',
    time: '1797476602',
    tx_count: '1',
  },
  snapshot: {
    chain_id: '351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806',
    generation: '5206',
    genesis: '00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150',
    height: '2598',
    profile_id: '55b504e00d1e4e2b87c8d251e8174777b37a27253987de1849718e932699ec87',
    service_epoch: '4e7ca0e84c5a6a5a9b6575f3c8a427ce',
    tip: '00000000d3ac8fc661121f88071b89c2125c1ebed54b477aa6211e5fda5b8f54',
  },
  snapshot_token: 'snap-live-2598',
}

const LIVE_TESTNET_BRANCH_UTXOS_JSON = {
  api_version: '1',
  coverage: {
    complete: true,
    from_height: '0',
    scope: 'canonical_confirmed',
    through_height: '2865',
  },
  data: {
    exhausted: true,
    items: [
      {
        matching_positions: ['0'],
        record: {
          branches: ['d22288d0a6d2d61756ae8aace55602d4e2db87f335a622f52c68bf7a89e53ce3'],
          creation: {
            block_id: '0000000292ed4111297ca3e9b7881311d3ad4b14d0ddd623f7ecdc080e257c99',
            height: '2596',
            tx_index: '1',
            txhash: '49f365da5ce09cc1e2a9a9e4d96e2d53464b7192c03472ce3dbdcdae5186a6be',
            txid: 'ac052a43494887b5287a387a70e7de0c9cd390b0c049ae0270231257db7f4dfd',
          },
          expiry_height: '272541',
          flags: '0',
          has_state: false,
          has_token: false,
          is_burn: false,
          out_idx: '0',
          paths: [['0']],
          spend: null,
          state_root: '0000000000000000000000000000000000000000000000000000000000000000',
          token_id: '0000000000000000000000000000000000000000000000000000000000000000',
          tx_status: 'confirmed',
          txid: 'ac052a43494887b5287a387a70e7de0c9cd390b0c049ae0270231257db7f4dfd',
          value: '500000000000',
        },
      },
    ],
    next_cursor: null,
  },
  snapshot: {
    chain_id: '351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806',
    generation: '5740',
    genesis: '00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150',
    height: '2865',
    profile_id: '55b504e00d1e4e2b87c8d251e8174777b37a27253987de1849718e932699ec87',
    service_epoch: '4e7ca0e84c5a6a5a9b6575f3c8a427ce',
    tip: '0000000021a2cd6fd8bb33c01d1ca1429eaf7da806d4424d12ce90dc617db815',
  },
  snapshot_token: 'snap-live-2865',
}

void test('gateway transport decodes recorded live testnet Explorer status, block 1, and branches/utxos into digest order', async () => {
  const digestBranchRoot = 'e33ce5897abf682cf522a635f387dbe2d40256e5ac8aae5617d6d2a6d08822d2'
  const seenRequests: Array<{ path: string; body?: unknown }> = []

  const client = new ChronikClient({
    baseUrl: 'https://explorer.lotus.net',
    transport: 'gateway',
    fetch: async (input, init) => {
      const url = new URL(String(input))
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('accept'), JSON_CONTENT_TYPE)
      seenRequests.push({
        path: url.pathname,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      if (url.pathname === '/api/v1/explorer/status') {
        return Response.json(LIVE_TESTNET_STATUS_JSON)
      }
      if (url.pathname === '/api/v1/explorer/blocks/by-height/1') {
        return Response.json(LIVE_TESTNET_BLOCK_1_JSON)
      }
      if (url.pathname === '/api/v1/explorer/branches/utxos') {
        return Response.json(LIVE_TESTNET_BRANCH_UTXOS_JSON)
      }
      return new Response('Not Found', { status: 404 })
    },
  })

  const status = await client.status()
  assert.equal(status.ready, true)
  assert.equal(
    status.binding?.chainId,
    '351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806',
  )
  assert.equal(
    status.binding?.genesis,
    '5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000',
  )
  assert.equal(status.dustLimitAtoms, 23_535n)
  assert.equal(status.feeRate?.atomsPerKcu, 34_872n)
  assert.equal(status.feeRate?.floorAtomsPerKcu, 8_719n)

  const block1 = await client.explorerBlockByHeight(1)
  assert.equal(
    block1.block?.summary.blockId,
    '6808bc5191b3ea47fec340f0551e483962bb596c3b883d41ff7ba64b02000000',
  )
  assert.equal(
    block1.block?.summary.prevId,
    '5041555a85275ac0428b7aa9c65b65f70b2095e7cfa557676653d1bc03000000',
  )

  const utxos = await client.branchUtxos({ anyBranch: [digestBranchRoot], pageSize: 100 })
  assert.deepEqual(seenRequests[2]?.body, {
    any_branch: ['d22288d0a6d2d61756ae8aace55602d4e2db87f335a622f52c68bf7a89e53ce3'],
    page_size: '100',
  })
  assert.equal(utxos.items.length, 1)
  assert.deepEqual(utxos.items[0]?.record.branches, [digestBranchRoot])
  assert.equal(utxos.items[0]?.record.value, 500_000_000_000n)
  assert.equal(
    utxos.items[0]?.record.txid,
    reverseHex32('ac052a43494887b5287a387a70e7de0c9cd390b0c049ae0270231257db7f4dfd'),
  )
})

void test('gateway transport supports openSnapshot pagination, 503 retries, and 409 stale_snapshot errors', async () => {
  const digestBranchRoot = 'e33ce5897abf682cf522a635f387dbe2d40256e5ac8aae5617d6d2a6d08822d2'
  let calls = 0

  const client = new ChronikClient({
    baseUrl: 'https://explorer.example',
    transport: 'gateway',
    retryBaseDelayMs: 0,
    fetch: async (input, init) => {
      calls += 1
      const url = new URL(String(input))
      const token = url.searchParams.get('snapshot_token')
      const body = JSON.parse(String(init?.body ?? '{}')) as { cursor?: string }

      if (calls === 1) {
        return new Response('busy', { status: 503 })
      }
      if (!token) {
        return Response.json({
          ...LIVE_TESTNET_BRANCH_UTXOS_JSON,
          snapshot_token: 'pin-1',
          data: {
            ...LIVE_TESTNET_BRANCH_UTXOS_JSON.data,
            exhausted: false,
            next_cursor: 'c1',
          },
        })
      }
      if (body.cursor === 'c1') {
        return Response.json(
          { error: { code: 'stale_snapshot', message: 'Confirmed index snapshot expired' } },
          { status: 409 },
        )
      }
      return Response.json(LIVE_TESTNET_BRANCH_UTXOS_JSON)
    },
  })

  const session = client.openSnapshot()
  const page1 = await session.branchUtxos({ anyBranch: [digestBranchRoot] })
  assert.equal(page1.exhausted, false)
  assert.equal(session.snapshotToken, 'pin-1')

  await assert.rejects(
    () => session.branchUtxos({ anyBranch: [digestBranchRoot], cursor: page1.nextCursor }),
    ChronikStaleSnapshotError,
  )
})
