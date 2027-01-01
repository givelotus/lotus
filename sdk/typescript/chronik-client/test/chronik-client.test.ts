import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ChronikBroadcastRefusedError,
  ChronikClient,
  ChronikHttpError,
  ChronikQuorumError,
  ChronikStaleSnapshotError,
  parseIndexedFeeTooLow,
  CoreProto,
  LotusProto,
  PROTOBUF_CONTENT_TYPE,
  deriveWsUrl,
  fromHex,
  fromReversedHex,
  normalizeBaseUrl,
} from '../dist/index.js'

function pbResponse(bytes: Uint8Array, status = 200): Response {
  return new Response(Uint8Array.from(bytes), {
    status,
    headers: { 'content-type': PROTOBUF_CONTENT_TYPE },
  })
}

void test('block totals retain amounts above 64 bits and require canonical decimal strings', async () => {
  const { totals, invalid } = JSON.parse(readFileSync(new URL('../../../fixtures/chronik-block-totals.json', import.meta.url), 'utf8'))
  const blockInfo = {
    hash: new Uint8Array(32), prevHash: new Uint8Array(32), height: 10,
    nBits: 0, timestamp: 1n, isFinal: false, blockSize: 1n,
    numTxs: 1n, numInputs: 1n, numOutputs: 1n,
    sumInputSats: totals.spent_atoms, sumCoinbaseOutputSats: totals.reward_atoms,
    sumNormalOutputSats: totals.sent_atoms, sumBurnedSats: totals.burned_atoms,
  }
  let reply = blockInfo
  const client = new ChronikClient({
    baseUrl: 'https://n1.example',
    fetch: async () => pbResponse(CoreProto.Block.encode({ blockInfo: reply }).finish()),
  })
  const block = await client.block(10)
  assert.equal(block.blockInfo.sumInputSats.toString(), totals.spent_atoms)
  assert.equal(block.blockInfo.sumCoinbaseOutputSats.toString(), totals.reward_atoms)
  assert.equal(block.blockInfo.sumNormalOutputSats.toString(), totals.sent_atoms)
  assert.equal(block.blockInfo.sumBurnedSats.toString(), totals.burned_atoms)
  for (const amount of invalid) {
    reply = { ...blockInfo, sumInputSats: amount }
    await assert.rejects(() => client.block(10), /Block aggregate/, JSON.stringify(amount))
  }
})

// Standalone hash text follows rpc_genesis_byte_order: byte-reversed by default
// (d77e93ddce+, regtest, mainnet) and digest order when coreHashOrder is 'native' (preview.7).
void test('default and profile-configured clients read regtest and testnet checkpoints in their profile hash order', async () => {
  const registry = JSON.parse(readFileSync(new URL('../../../../docs/lotus/network-profiles/v1.json', import.meta.url), 'utf8'))
  const regtest = registry.profiles[registry.signing_profiles.regtest]
  const testnet = registry.profiles[registry.signing_profiles.testnet]

  // Default client uses reverse-native (matching regtest & d77e93ddce+).
  const regtestBlockInfo = {
    ...CoreProto.BlockInfo.decode(new Uint8Array()),
    height: 0,
    hash: fromHex(regtest.genesis_chronik_hex),
    sumInputSats: '0',
    sumCoinbaseOutputSats: '0',
    sumNormalOutputSats: '0',
    sumBurnedSats: '0',
  }
  const defaultPaths: string[] = []
  const defaultClient = new ChronikClient({
    baseUrl: 'https://n1.example',
    fetch: async input => {
      defaultPaths.push(new URL(String(input)).pathname)
      return pbResponse(CoreProto.Block.encode({ blockInfo: regtestBlockInfo }).finish())
    },
  })
  assert.equal(defaultClient.coreHashFromDigest(regtest.genesis_chronik_hex), regtest.genesis_rpc_hex)
  assert.equal((await defaultClient.block(regtest.genesis_rpc_hex)).blockInfo.hash, regtest.genesis_rpc_hex)
  assert.equal((await defaultClient.block(0)).blockInfo.hash, regtest.genesis_rpc_hex)
  assert.deepEqual(defaultPaths, [`/block/${regtest.genesis_rpc_hex}`, '/block/0'])

  // Profile-configured client follows lotus-testnet's rpc_genesis_byte_order (native on preview.7).
  const blockOneRpc: string = testnet.block_1_rpc_hex
  const blockOneDigest = testnet.rpc_genesis_byte_order === 'native'
    ? blockOneRpc
    : Buffer.from(blockOneRpc, 'hex').reverse().toString('hex')
  const testnetBlockInfo = {
    ...CoreProto.BlockInfo.decode(new Uint8Array()),
    height: 1,
    hash: fromHex(blockOneDigest),
    sumInputSats: '0',
    sumCoinbaseOutputSats: '0',
    sumNormalOutputSats: '0',
    sumBurnedSats: '0',
  }
  const testnetPaths: string[] = []
  const testnetClient = new ChronikClient({
    baseUrl: 'https://n1.example',
    coreHashOrder: testnet.rpc_genesis_byte_order,
    fetch: async input => {
      testnetPaths.push(new URL(String(input)).pathname)
      return pbResponse(CoreProto.Block.encode({ blockInfo: testnetBlockInfo }).finish())
    },
  })
  assert.equal(testnetClient.coreHashFromDigest(blockOneDigest), blockOneRpc)
  assert.equal((await testnetClient.block(blockOneRpc)).blockInfo.hash, blockOneRpc)
  assert.equal((await testnetClient.block(1)).blockInfo.hash, blockOneRpc)
  assert.deepEqual(testnetPaths, [`/block/${blockOneRpc}`, '/block/1'])
})

void test('block totals must match the requested height or block hash in either core order', async () => {
  const digest = '01' + '23'.repeat(30) + '89'
  const blockInfo = {
    ...CoreProto.BlockInfo.decode(new Uint8Array()),
    height: 10,
    hash: fromHex(digest),
    sumInputSats: '92',
    sumCoinbaseOutputSats: '10',
    sumNormalOutputSats: '51',
    sumBurnedSats: '0',
  }
  for (const coreHashOrder of ['native', 'reverse-native'] as const) {
    let reply = blockInfo
    const client = new ChronikClient({
      baseUrl: 'https://n1.example',
      coreHashOrder,
      fetch: async () => pbResponse(CoreProto.Block.encode({ blockInfo: reply }).finish()),
    })
    const hash = client.coreHashFromDigest(digest)
    assert.equal((await client.block(hash)).blockInfo.hash, hash)
    assert.equal((await client.block('10')).blockInfo.height, 10)

    reply = { ...blockInfo, height: 11 }
    await assert.rejects(() => client.block(10), /requested block/)
    reply = { ...blockInfo, hash: new Uint8Array(32).fill(0x12) }
    await assert.rejects(() => client.block(hash), /requested block/)
    reply = { ...blockInfo, hash: new Uint8Array(0) }
    await assert.rejects(() => client.block(10), /requested block/)
  }
})

void test('core block transaction pages keep every row in the requested block', async () => {
  const digest = '01' + '23'.repeat(30) + '89'
  const original = { hash: fromHex(digest), height: 10, timestamp: 1n, isFinal: false }
  const otherFork = { ...original, hash: new Uint8Array(32).fill(0x34) }
  const transaction = { ...CoreProto.Tx.decode(new Uint8Array()), block: original }
  for (const coreHashOrder of ['native', 'reverse-native'] as const) {
    let txs: CoreProto.Tx[] = [transaction]
    const client = new ChronikClient({
      baseUrl: 'https://n1.example',
      coreHashOrder,
      fetch: async () => pbResponse(CoreProto.TxHistoryPage.encode({ txs, numPages: 1, numTxs: 1 }).finish()),
    })
    const hash = client.coreHashFromDigest(digest)
    assert.equal((await client.blockTxs(hash.toUpperCase())).txs[0]?.block?.hash, hash)
    assert.equal((await client.blockTxs(10)).txs[0]?.block?.height, 10)
    txs = [{ ...transaction, block: otherFork }]
    await assert.rejects(() => client.blockTxs(hash), /requested block/)
    txs = [transaction, { ...transaction, block: otherFork }]
    await assert.rejects(() => client.blockTxs(10), /requested block/)
    txs = [{ ...transaction, block: { ...original, height: 11 } }]
    await assert.rejects(() => client.blockTxs(10), /requested block/)
    txs = [{ ...transaction, block: undefined }]
    await assert.rejects(() => client.blockTxs(10), /requested block/)
    txs = []
    assert.deepEqual((await client.blockTxs(10, 1)).txs, [])
  }
})

void test('transaction metadata must match the requested transaction ID in either core order', async () => {
  const digest = 'ab' + '23'.repeat(30) + '89'
  const tx = CoreProto.Tx.decode(new Uint8Array())
  for (const coreHashOrder of ['native', 'reverse-native'] as const) {
    tx.txid = fromHex(digest)
    const client = new ChronikClient({
      baseUrl: 'https://n1.example',
      coreHashOrder,
      fetch: async () => pbResponse(CoreProto.Tx.encode(tx).finish()),
    })
    const expected = client.coreHashFromDigest(digest)
    assert.equal((await client.tx(expected.toUpperCase())).txid, expected)
    tx.txid = new Uint8Array(32).fill(0x56)
    await assert.rejects(() => client.tx(expected), /requested transaction/)
  }
})

void test('native token coins carry their quantity without a legacy type and mint inputs stay in wire order', async () => {
  const txid = 'ad'.repeat(32)
  const tokenId = '01' + '23'.repeat(30) + '89'
  const token = {
    ...CoreProto.Token.decode(new Uint8Array()),
    tokenId, atoms: 7n, entryIdx: -1,
  }
  const nativeSpend = {
    ...CoreProto.TxInput.decode(new Uint8Array()),
    prevOut: { txid: fromHex('aa'.repeat(32)), outIdx: 5 }, sats: 1_000n,
  }
  const mint = {
    ...CoreProto.TxInput.decode(new Uint8Array()), isMint: true,
    prevOut: { txid: fromHex(tokenId), outIdx: 0 }, inputScript: fromHex('51'),
  }
  const tokenSpend = { ...nativeSpend, prevOut: { ...nativeSpend.prevOut, outIdx: 6 }, sats: 0n, token }
  const tx = {
    ...CoreProto.Tx.decode(new Uint8Array()), txid: fromHex(txid),
    inputs: [nativeSpend, mint, tokenSpend],
    outputs: [{ ...CoreProto.TxOutput.decode(new Uint8Array()), token }],
  }
  const client = new ChronikClient({
    baseUrl: 'https://n1.example', coreHashOrder: 'native',
    fetch: async () => pbResponse(CoreProto.Tx.encode(tx).finish()),
  })
  const found = await client.tx(txid)
  assert.deepEqual(found.inputs.map(input => input.prevOut.outIdx), [5, 0, 6])
  assert.deepEqual(found.inputs.map(input => input.isMint), [undefined, true, undefined])
  assert.deepEqual(found.inputs[1]?.prevOut, { txid: tokenId, outIdx: 0 })
  assert.equal(found.inputs[1]?.sats, 0n)
  assert.equal(found.inputs[1]?.outputScript, '')
  assert.equal(found.inputs[2]?.token?.atoms, 7n)
  assert.equal(found.outputs[0]?.token?.tokenId, tokenId)
  assert.equal(found.outputs[0]?.token?.tokenType, undefined)
  assert.equal(found.outputs[0]?.sats, 0n)
})

void test('native script aliases format URL payloads by hash order while batch protobuf stays raw', async () => {
  const branchRoot = '01' + '23'.repeat(30) + '45'
  const assetId = 'ab' + 'cd'.repeat(30) + 'ef'
  const p2pkhHash = '0102030405060708090a0b0c0d0e0f1011121314'
  const refs = [
    { scriptType: 'branch', payload: branchRoot },
    { scriptType: 'taproot', payload: branchRoot },
    { scriptType: 'asset', payload: assetId },
  ] as const
  const token = {
    ...CoreProto.Token.decode(new Uint8Array()),
    tokenId: assetId, atoms: 5n, entryIdx: -1,
  }
  const utxos = {
    script: new Uint8Array(),
    utxos: [
      { ...CoreProto.ScriptUtxo.decode(new Uint8Array()), sats: 3_001n },
      { ...CoreProto.ScriptUtxo.decode(new Uint8Array()), token },
    ],
  }
  const txidDigest = 'fe' + 'dc'.repeat(30) + 'ba'
  const tx = { ...CoreProto.Tx.decode(new Uint8Array()), txid: fromHex(txidDigest) }
  const scriptRefs = refs.map(ref => ({ ...ref, payload: fromHex(ref.payload) }))
  for (const coreHashOrder of [undefined, 'native'] as const) {
    const requests: string[] = []
    let wrongOrder = false
    const client = new ChronikClient({
      baseUrl: 'https://n1.example',
      ...(coreHashOrder === undefined ? {} : { coreHashOrder }),
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname
        requests.push(path)
        if (path.startsWith('/script/batch/')) {
          assert.equal(init?.method, 'POST')
          const body = new Uint8Array(init?.body as Uint8Array)
          if (path.endsWith('/utxos')) {
            assert.deepEqual(CoreProto.ScriptBatchUtxosRequest.decode(body).params?.scripts, scriptRefs)
            const returned = wrongOrder ? [...scriptRefs].reverse() : scriptRefs
            return pbResponse(CoreProto.ScriptBatchUtxosResponse.encode({
              rows: returned.map(script => ({ script, utxos })),
            }).finish())
          }
          assert.deepEqual(CoreProto.ScriptBatchSummaryRequest.decode(body).params?.scripts, scriptRefs)
          return pbResponse(CoreProto.ScriptBatchSummaryResponse.encode({
            rows: scriptRefs.map(script => ({ script, numTxs: 1, numUtxos: 2, latestTx: tx })),
          }).finish())
        }
        return path.endsWith('/utxos')
          ? pbResponse(CoreProto.ScriptUtxos.encode(utxos).finish())
          : pbResponse(CoreProto.TxHistoryPage.encode({ txs: [tx], numPages: 1, numTxs: 1 }).finish())
      },
    })
    for (const { scriptType, payload } of refs) {
      const view = client.script(scriptType, payload)
      const expectedUrlPayload = client.coreHashFromDigest(payload)
      const { utxos: coins } = await view.utxos()
      assert.equal(coins.reduce((sum, coin) => sum + coin.sats, 0n), 3_001n)
      assert.equal(coins[1]?.token?.atoms, 5n)
      assert.equal((await view.history()).numTxs, 1)
      assert.equal((await view.confirmedTxs()).numTxs, 1)
      assert.equal((await view.unconfirmedTxs()).numTxs, 1)
      for (const route of ['utxos', 'history', 'confirmed-txs', 'unconfirmed-txs']) {
        assert.ok(requests.includes(`/script/${scriptType}/${expectedUrlPayload}/${route}`))
      }
    }
    // Non-native script payloads (p2pkh, p2sh, p2pk, other) are never byte-reversed.
    await client.script('p2pkh', p2pkhHash).utxos()
    assert.ok(requests.includes(`/script/p2pkh/${p2pkhHash}/utxos`))

    assert.deepEqual((await client.scriptBatchUtxos(refs)).map(row => row.script), refs)
    const expectedTxid = client.coreHashFromDigest(txidDigest)
    assert.deepEqual((await client.scriptBatchSummary(refs)).map(row => row.latestTx?.txid), refs.map(() => expectedTxid))
    wrongOrder = true
    await assert.rejects(() => client.scriptBatchUtxos(refs), /requested scripts/)
    assert.throws(() => client.script('branch', 'ab'), /32 bytes/)
  }
})

void test('core transaction and UTXO statuses keep protocol values and recover old confirmation provenance', async () => {
  const txid = 'fe'.repeat(32)
  const confirmed = {
    ...CoreProto.Tx.decode(new Uint8Array()),
    txid: fromHex(txid),
    block: { hash: fromHex('01'.repeat(32)), height: 7, timestamp: 1n, isFinal: false },
  }
  const status = CoreProto.TxStatus
  const statuses = [
    { blockHeight: 7, txStatus: status.TX_STATUS_UNCONFIRMED },
    { blockHeight: -1, txStatus: status.TX_STATUS_UNCONFIRMED },
    { blockHeight: -1, txStatus: status.TX_STATUS_FROZEN },
    { blockHeight: 7, txStatus: status.TX_STATUS_CONFIRMED },
  ]
  let tx = confirmed
  const client = new ChronikClient({
    baseUrl: 'https://n1.example',
    fetch: async input => {
      const path = new URL(String(input)).pathname
      if (path === `/tx/${txid}`) return pbResponse(CoreProto.Tx.encode(tx).finish())
      if (path.startsWith('/script/')) {
        const utxos = statuses.map(fields => ({ ...CoreProto.ScriptUtxo.decode(new Uint8Array()), ...fields }))
        return pbResponse(CoreProto.ScriptUtxos.encode({ script: new Uint8Array(), utxos }).finish())
      }
      const utxos = statuses.map(fields => ({ ...CoreProto.Utxo.decode(new Uint8Array()), ...fields }))
      return pbResponse(CoreProto.Utxos.encode({ utxos }).finish())
    },
  })
  assert.equal((await client.tx(txid)).txStatus, 'confirmed')
  tx = { ...confirmed, block: undefined } as typeof tx
  assert.equal((await client.tx(txid)).txStatus, 'unconfirmed')
  tx = { ...tx, txStatus: status.TX_STATUS_FROZEN }
  assert.equal((await client.tx(txid)).txStatus, 'frozen')
  tx = { ...confirmed, txStatus: status.TX_STATUS_CONFIRMED }
  assert.equal((await client.tx(txid)).txStatus, 'confirmed')
  const expected = ['confirmed', 'unconfirmed', 'frozen', 'confirmed']
  const { utxos } = await client.script('branch', 'ab'.repeat(32)).utxos()
  assert.deepEqual(utxos.map(coin => coin.txStatus), expected)
  assert.deepEqual((await client.tokenId('cd'.repeat(32)).utxos()).map(coin => coin.txStatus), expected)
})

void test('uses the selected identifier order for core HTTP while keeping native hashes in digest order', async () => {
  const digest = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'
  const display = '1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100'
  const bytes = fromHex(digest)
  const tx = CoreProto.Tx.decode(new Uint8Array())
  tx.txid = bytes
  tx.inputs = [{
    ...CoreProto.TxInput.decode(new Uint8Array()),
    prevOut: { txid: bytes, outIdx: 2 },
  }]
  tx.outputs = [{
    ...CoreProto.TxOutput.decode(new Uint8Array()),
    spentBy: { txid: bytes, inputIdx: 3 },
    stateRoot: bytes,
  }]
  tx.block = { hash: bytes, height: 7, timestamp: 8n, isFinal: false }

  for (const [coreHashOrder, expected] of [[undefined, display], ['native', digest]] as const) {
    const client = new ChronikClient({
      baseUrl: 'https://n1.example',
      ...(coreHashOrder === undefined ? {} : { coreHashOrder }),
      fetch: async input => {
        const path = new URL(String(input)).pathname
        if (path === '/blockchain-info') {
          return pbResponse(CoreProto.BlockchainInfo.encode({ tipHash: bytes, tipHeight: 7 }).finish())
        }
        if (path === '/tx/' + expected) {
          return pbResponse(CoreProto.Tx.encode(tx).finish())
        }
        if (path === '/broadcast-tx') {
          return pbResponse(CoreProto.BroadcastTxResponse.encode({ txid: bytes }).finish())
        }
        if (path === '/status') {
          return pbResponse(LotusProto.LotusStatusResponse.encode({
            ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
            indexedAnchor: { blockId: bytes, height: 7n },
          }).finish())
        }
        throw new Error(`Unexpected HTTP path: ${path}`)
      },
    })

    assert.equal(client.coreHashFromDigest(digest), expected)
    assert.equal((await client.blockchainInfo()).tipHash, expected)
    const found = await client.tx(client.coreHashFromDigest(digest))
    assert.equal(found.txid, expected)
    assert.equal(found.inputs[0]?.prevOut.txid, expected)
    assert.equal(found.outputs[0]?.spentBy?.txid, expected)
    assert.equal(found.outputs[0]?.stateRoot, digest)
    assert.equal(found.block?.hash, expected)
    assert.equal((await client.broadcastTx('00')).txid, expected)
    assert.equal((await client.status()).indexedAnchor?.blockId, digest)
  }
})

void test('raw-tx preserves the native transaction bytes in either hash text order', async () => {
  const fixtureUrl = new URL('../../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url)
  const fixture = JSON.parse(readFileSync(fixtureUrl, 'utf8')) as {
    schema: string
    vectors: { name: string; txid: string; transaction_hex: string }[]
  }
  assert.equal(fixture.schema, 'lotus/fee-vectors/11')
  const payment = fixture.vectors.find(vector => vector.name === 'keyhash-payment-1in-2out')
  assert.ok(payment)
  const rawTx = fromHex(payment.transaction_hex)
  const response = CoreProto.RawTx.encode({ rawTx }).finish()
  const reversedTxid = Buffer.from(payment.txid, 'hex').reverse().toString('hex')

  for (const [coreHashOrder, expectedTxid] of [[undefined, reversedTxid], ['native', payment.txid]] as const) {
    const paths: string[] = []
    const client = new ChronikClient({
      baseUrl: 'https://n1.example',
      ...(coreHashOrder === undefined ? {} : { coreHashOrder }),
      fetch: async input => {
        const path = new URL(String(input)).pathname
        paths.push(path)
        assert.equal(path, `/raw-tx/${expectedTxid}`)
        return pbResponse(response)
      },
    })

    assert.equal((await client.rawTx(client.coreHashFromDigest(payment.txid))).rawTx, payment.transaction_hex)
    assert.deepEqual(paths, [`/raw-tx/${expectedTxid}`])
  }
})

const CHAIN_ID = '11'.repeat(32)
const GENESIS = '22'.repeat(32)
const PROFILE_ID = '33'.repeat(32)
const TIP_A = 'aa'.repeat(32)
const TIP_B = 'bb'.repeat(32)
const TXID_1 = 'cc'.repeat(32)
const TXHASH_1 = 'dd'.repeat(32)
const BRANCH_1 = 'ee'.repeat(32)
const TOKEN_1 = 'ff'.repeat(32)

void test('native wire chunks match the selected transaction, range and pinned view', async () => {
  const vectorsPath = new URL('../../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url)
  const vectors = JSON.parse(readFileSync(vectorsPath, 'utf8')) as {
    schema: string
    vectors: { name: string; txid: string; transaction_hex: string; size_bytes: number }[]
  }
  assert.equal(vectors.schema, 'lotus/fee-vectors/11')
  const payment = vectors.vectors.find(row => row.name === 'keyhash-payment-1in-2out')
  assert.ok(payment)
  const frame = fromHex(payment.transaction_hex)
  const total = BigInt(payment.size_bytes)
  const token = 'one-view'
  const whole = {
    snapshotToken: token,
    txid: fromHex(payment.txid),
    txhash: fromHex(TXHASH_1),
    totalBytes: total,
    offset: 0n,
    wireBytes: frame,
  }
  const first = { ...whole, wireBytes: frame.slice(0, 117), nextOffset: 117n }
  const last = { ...whole, offset: 117n, wireBytes: frame.slice(117) }
  const reversedPaymentTxid = Buffer.from(payment.txid, 'hex').reverse().toString('hex')
  for (const [coreHashOrder, expectedUrlTxid] of [
    [undefined, reversedPaymentTxid],
    ['native', payment.txid],
  ] as const) {
    let reply: LotusProto.LotusTxWireResponse = whole
    let status = 200
    const requests: URL[] = []
    const client = new ChronikClient({
      baseUrl: 'https://index.example',
      ...(coreHashOrder === undefined ? {} : { coreHashOrder }),
      maxTransientRetries: 0,
      fetch: async input => {
        const url = new URL(String(input))
        requests.push(url)
        assert.equal(url.pathname, `/explorer/transactions/by-id/${expectedUrlTxid}/wire`)
        return status === 200
          ? pbResponse(LotusProto.LotusTxWireResponse.encode(reply).finish())
          : pbResponse(LotusProto.LotusError.encode({ code: 'invalid_range', message: 'outside transaction' }).finish(), status)
      },
    })
    assert.equal((await client.explorerTxWire(payment.txid)).wireBytes, payment.transaction_hex)
    reply = { ...whole, snapshotToken: '' }
    await assert.rejects(() => client.explorerTxWire(payment.txid, { snapshotToken: '' }),
      /requested transaction wire/)
    reply = first
    const prefix = await client.explorerTxWire(payment.txid, { length: 117 })
    reply = last
    const suffixOptions = { offset: prefix.nextOffset, length: 200n, snapshotToken: prefix.snapshotToken }
    const suffix = await client.explorerTxWire(payment.txid, suffixOptions)
    assert.equal(prefix.wireBytes + suffix.wireBytes, payment.transaction_hex)
    assert.deepEqual(Object.fromEntries(requests.at(-1)!.searchParams), {
      offset: '117', length: '200', snapshot_token: token,
    })
    await assert.rejects(() => client.explorerTxWire(payment.txid, { offset: 117, length: 200 }),
      /requested transaction wire/)

    for (const invalid of [
      { ...last, txid: fromHex(payment.txid).reverse() },
      { ...last, txhash: new Uint8Array(31) },
      { ...last, offset: 118n, wireBytes: frame.slice(118) },
      { ...last, snapshotToken: 'other-view' },
      { ...last, wireBytes: last.wireBytes.slice(1) },
      { ...last, wireBytes: frame },
      { ...last, nextOffset: total },
    ]) {
      reply = invalid
      await assert.rejects(() => client.explorerTxWire(payment.txid, suffixOptions), /requested transaction wire/)
    }
    for (const invalid of [
      { ...first, nextOffset: undefined },
      { ...first, nextOffset: 116n },
      { ...first, wireBytes: frame.slice(0, 116), nextOffset: 116n },
    ]) {
      reply = invalid
      await assert.rejects(() => client.explorerTxWire(payment.txid, { length: 117 }), /requested transaction wire/)
    }

    const eof = { offset: total, snapshotToken: token }
    reply = { ...whole, offset: total, wireBytes: new Uint8Array() }
    assert.equal((await client.explorerTxWire(payment.txid, eof)).wireBytes, '')
    reply = { ...whole, totalBytes: 0n, wireBytes: new Uint8Array() }
    await assert.rejects(() => client.explorerTxWire(payment.txid), /requested transaction wire/)
    status = 416
    await assert.rejects(() => client.explorerTxWire(payment.txid, { ...eof, offset: total + 1n }),
      error => error instanceof ChronikHttpError && error.status === 416)
  }
})

function makeSnapshot(overrides: Partial<LotusProto.LotusSnapshot> = {}): LotusProto.LotusSnapshot {
  return {
    chainId: fromHex(CHAIN_ID),
    genesis: fromHex(GENESIS),
    profileId: fromHex(PROFILE_ID),
    tip: fromHex(TIP_A),
    height: 100n,
    serviceEpoch: fromHex('01'.repeat(16)),
    generation: 7n,
    ...overrides,
  }
}

function makeCoverage(height = 100n): LotusProto.LotusCoverage {
  return {
    fromHeight: 0n,
    throughHeight: height,
    complete: true,
    scope: 'canonical_confirmed',
  }
}

function makeOutputRecord(value = 500_000n): LotusProto.LotusOutputRecord {
  return {
    txid: fromHex(TXID_1),
    outIdx: 0,
    flags: 0,
    value,
    hasToken: false,
    tokenId: new Uint8Array(32),
    isBurn: false,
    hasState: false,
    stateRoot: new Uint8Array(32),
    branches: [fromHex(BRANCH_1)],
    paths: [{ indices: [0] }],
    isLegacy: false,
    legacyScript: new Uint8Array(0),
    txStatus: CoreProto.TxStatus.TX_STATUS_UNCONFIRMED,
    creation: {
      blockId: fromHex(TIP_A),
      height: 100n,
      txIndex: 1,
      txid: fromHex(TXID_1),
      txhash: fromHex(TXHASH_1),
    },
  }
}

void test('native lookups format URL selectors by hash order while binding raw protobuf digests', async () => {
  const txid = '01' + '23'.repeat(30) + '45'
  const txhash = '67' + '89'.repeat(30) + 'ab'
  const reversedTxid = Buffer.from(txid, 'hex').reverse().toString('hex')
  const reversedTxhash = Buffer.from(txhash, 'hex').reverse().toString('hex')
  const outIdx = 3
  const output = { ...makeOutputRecord(), txid: fromHex(txid), outIdx }
  const summary = {
    ...LotusProto.LotusTxSummary.decode(new Uint8Array()),
    txid: fromHex(txid),
    txhash: fromHex(txhash),
  }
  for (const [coreHashOrder, urlTxid, urlTxhash] of [
    [undefined, reversedTxid, reversedTxhash],
    ['native', txid, txhash],
  ] as const) {
    let returnedOutput: LotusProto.LotusOutputRecord | undefined = output
    let returnedSummary: LotusProto.LotusTxSummary | undefined = summary
    const client = new ChronikClient({
      baseUrl: 'https://n1.example',
      ...(coreHashOrder === undefined ? {} : { coreHashOrder }),
      fetch: async input => {
        const path = new URL(input.toString()).pathname
        if (path === `/outputs/${urlTxid}/${outIdx}`) {
          return pbResponse(LotusProto.LotusOutputResponse.encode({
            snapshotToken: 'snapshot',
            output: returnedOutput,
          }).finish())
        }
        assert.ok(path === `/explorer/transactions/by-id/${urlTxid}` ||
          path === `/explorer/transactions/by-hash/${urlTxhash}`)
        return pbResponse(LotusProto.LotusTxResponse.encode({
          snapshotToken: 'snapshot',
          tx: returnedSummary ? {
            ...LotusProto.LotusTxDetail.decode(new Uint8Array()),
            summary: returnedSummary,
          } : undefined,
        }).finish())
      },
    })

    assert.equal((await client.output(txid, outIdx)).output?.outIdx, outIdx)
    for (const different of [
      { ...output, txid: fromHex(txhash) },
      { ...output, outIdx: outIdx + 1 },
      undefined,
    ]) {
      returnedOutput = different
      await assert.rejects(() => client.output(txid, outIdx), /requested outpoint/)
    }

    assert.equal((await client.explorerTxById(txid)).tx?.summary.txhash, txhash)
    assert.equal((await client.explorerTxByHash(txhash)).tx?.summary.txid, txid)
    returnedSummary = { ...summary, txid: fromHex(txhash) }
    await assert.rejects(() => client.explorerTxById(txid), /requested transaction/)
    returnedSummary = { ...summary, txhash: fromHex(txid) }
    await assert.rejects(() => client.explorerTxByHash(txhash), /requested transaction/)
    returnedSummary = undefined
    await assert.rejects(() => client.explorerTxById(txid), /requested transaction/)
  }
})

void test('native output and branch queries enforce the inclusive per-output amount limit', async () => {
  const max = 1n << 62n
  let record = makeOutputRecord(max)
  const client = new ChronikClient({
    baseUrl: 'https://n1.example',
    fetch: async input => {
      const path = new URL(input.toString()).pathname
      const envelope = { snapshotToken: 'snapshot', snapshot: makeSnapshot(), coverage: makeCoverage() }
      if (path === `/outputs/${TXID_1}/0`) {
        return pbResponse(LotusProto.LotusOutputResponse.encode({ ...envelope, output: record }).finish())
      }
      assert.ok(path === '/branches/utxos' || path === '/branches/outputs')
      return pbResponse(LotusProto.BranchQueryResponse.encode({
        ...envelope,
        items: [{ record, matchingPositions: [0] }],
        unconfirmedItems: [],
        nextCursor: '', exhausted: true, postingReads: 1n, work: 1n,
      }).finish())
    },
  })
  const query = { anyBranch: [BRANCH_1] }
  const reads = [
    async () => (await client.output(TXID_1, 0)).output?.value,
    async () => (await client.branchUtxos(query)).items[0]?.record.value,
    async () => (await client.branchOutputs(query)).items[0]?.record.value,
  ]
  for (const kind of [
    {},
    { flags: 1, hasToken: true, tokenId: fromHex(TXID_1) },
    { isLegacy: true, legacyScript: Uint8Array.of(0x51) },
  ]) {
    record = { ...makeOutputRecord(max), ...kind }
    for (const read of reads) assert.equal(await read(), max)
    record = { ...record, value: max + 1n }
    for (const read of reads) await assert.rejects(read, /output amount exceeds the consensus limit/)
  }
})

void describe('URL normalization & WS derivation', () => {
  void test('strips trailing slashes and deduplicates URLs', () => {
    assert.equal(normalizeBaseUrl('https://chronik.example///'), 'https://chronik.example')
    assert.equal(deriveWsUrl('http://127.0.0.1:19444/rpc/'), 'ws://127.0.0.1:19444/rpc/ws')
    assert.equal(deriveWsUrl('https://wallet.lotus.net/api/v1/idx/'), 'wss://wallet.lotus.net/api/v1/idx/ws')

    const client = new ChronikClient({
      urls: [
        'https://node1.example/',
        'https://node1.example///',
        'https://node2.example/rpc/',
      ],
      fetch: async () => pbResponse(new Uint8Array()),
    })
    assert.deepEqual(client.urls, [
      'https://node1.example',
      'https://node2.example/rpc',
    ])
  })
})

void describe('Multi-node strategies: failover, random, quorum', () => {
  void test('failover falls back on 5xx/network error but not on 404', async () => {
    const seen: string[] = []
    const client = new ChronikClient({
      urls: ['https://n1.example/', 'https://n2.example/'],
      strategy: 'failover',
      maxTransientRetries: 0,
      fetch: async input => {
        const url = String(input)
        seen.push(url)
        if (url.startsWith('https://n1.example/blockchain-info')) {
          throw new Error('ECONNREFUSED')
        }
        if (url.startsWith('https://n2.example/blockchain-info')) {
          return pbResponse(
            CoreProto.BlockchainInfo.encode({
              tipHash: fromReversedHex(TIP_A),
              tipHeight: 42,
            }).finish(),
          )
        }
        if (url.startsWith('https://n1.example/tx/')) {
          return pbResponse(
            CoreProto.Error.encode({ msg: 'tx not found' }).finish(),
            404,
          )
        }
        throw new Error(`unexpected ${url}`)
      },
    })

    const info = await client.blockchainInfo()
    assert.equal(info.tipHash, TIP_A)
    assert.equal(info.tipHeight, 42)
    assert.deepEqual(seen, [
      'https://n1.example/blockchain-info',
      'https://n2.example/blockchain-info',
    ])

    // 404 must NOT failover to n2
    seen.length = 0
    await assert.rejects(
      () => client.tx(TXID_1),
      (err: unknown) =>
        err instanceof ChronikHttpError &&
        err.status === 404 &&
        err.message === 'tx not found',
    )
    assert.deepEqual(seen, [`https://n1.example/tx/${TXID_1}`])
  })

  void test('random strategy samples node using injectable rng', async () => {
    const seen: string[] = []
    const client = new ChronikClient({
      urls: ['https://n1.example', 'https://n2.example', 'https://n3.example'],
      strategy: 'random',
      rng: () => 0.0, // Fisher-Yates places n1 at index 2, n2 at 0, n3 at 1
      fetch: async input => {
        seen.push(String(input))
        return pbResponse(
          CoreProto.ChronikInfo.encode({ version: '2.0.0' }).finish(),
        )
      },
    })

    const info = await client.chronikInfo()
    assert.equal(info.version, '2.0.0')
    assert.equal(seen.length, 1)
    assert.notEqual(seen[0], 'https://n1.example/chronik-info')
  })

  void test('quorum (2-of-3) agrees on canonical chain fields while ignoring node-local service_epoch and snapshot_token', async () => {
    const client = new ChronikClient({
      urls: ['https://n1.example', 'https://n2.example', 'https://n3.example'],
      strategy: 'quorum',
      quorum: 2,
      maxTransientRetries: 0,
      fetch: async input => {
        const url = String(input)
        if (url.endsWith('/status')) {
          if (url.startsWith('https://n1.example')) {
            return pbResponse(
              LotusProto.LotusStatusResponse.encode({
                ready: true,
                reason: 'ready',
                serviceEpoch: fromHex('11'.repeat(16)),
                generation: 10n,
                binding: {
                  chainId: fromHex(CHAIN_ID),
                  genesis: fromHex(GENESIS),
                  profileId: fromHex(PROFILE_ID),
                },
                indexedAnchor: { blockId: fromHex(TIP_A), height: 100n },
                authoritativeAnchor: { blockId: fromHex(TIP_A), height: 100n },
                coverage: makeCoverage(100n),
              }).finish(),
            )
          }
          if (url.startsWith('https://n2.example')) {
            // Different node-local serviceEpoch & generation, SAME canonical chain fields!
            return pbResponse(
              LotusProto.LotusStatusResponse.encode({
                ready: true,
                reason: 'ready',
                serviceEpoch: fromHex('99'.repeat(16)),
                generation: 999n,
                binding: {
                  chainId: fromHex(CHAIN_ID),
                  genesis: fromHex(GENESIS),
                  profileId: fromHex(PROFILE_ID),
                },
                indexedAnchor: { blockId: fromHex(TIP_A), height: 100n },
                authoritativeAnchor: { blockId: fromHex(TIP_A), height: 100n },
                coverage: makeCoverage(100n),
              }).finish(),
            )
          }
          // n3 is lagging behind at height 99
          return pbResponse(
            LotusProto.LotusStatusResponse.encode({
              ready: true,
              reason: 'ready',
              serviceEpoch: fromHex('33'.repeat(16)),
              generation: 5n,
              binding: {
                chainId: fromHex(CHAIN_ID),
                genesis: fromHex(GENESIS),
                profileId: fromHex(PROFILE_ID),
              },
              indexedAnchor: { blockId: fromHex(TIP_B), height: 99n },
              authoritativeAnchor: { blockId: fromHex(TIP_B), height: 99n },
              coverage: makeCoverage(99n),
            }).finish(),
          )
        }
        if (url.includes('/branches/utxos')) {
          // n1 and n2 return different snapshot_token & service_epoch & work, same canonical output
          const isN1 = url.startsWith('https://n1.example')
          const isN2 = url.startsWith('https://n2.example')
          return pbResponse(
            LotusProto.BranchQueryResponse.encode({
              snapshotToken: isN1 ? 'tok-n1' : isN2 ? 'tok-n2' : 'tok-n3',
              snapshot: makeSnapshot({
                tip: fromHex(isN1 || isN2 ? TIP_A : TIP_B),
                height: isN1 || isN2 ? 100n : 99n,
                serviceEpoch: fromHex(isN1 ? '01'.repeat(16) : isN2 ? '02'.repeat(16) : '03'.repeat(16)),
                generation: isN1 ? 1n : isN2 ? 50n : 3n,
              }),
              coverage: makeCoverage(isN1 || isN2 ? 100n : 99n),
              items: [
                {
                  record: { ...makeOutputRecord(isN1 || isN2 ? 500_000n : 123n),
                    ...(isN1 ? { unconfirmedSpend: {
                      txid: fromHex(TXID_1), inputIndex: 1, txStatus: CoreProto.TxStatus.TX_STATUS_FROZEN,
                    } } : {}),
                  },
                  matchingPositions: [0],
                },
              ],
              unconfirmedItems: [],
              nextCursor: '',
              exhausted: true,
              postingReads: isN1 ? 1n : 9n,
              work: isN1 ? 2n : 20n,
            }).finish(),
          )
        }
        throw new Error(`unexpected ${url}`)
      },
    })

    const status = await client.status()
    assert.equal(status.ready, true)
    assert.equal(status.indexedAnchor?.height, 100n)

    const utxos = await client.branchUtxos({ anyBranch: [BRANCH_1] })
    assert.equal(utxos.items.length, 1)
    assert.equal(utxos.items[0]!.record.value, 500_000n)
    assert.deepEqual(utxos.items[0]?.record.unconfirmedSpend, { txid: TXID_1, inputIndex: 1, txStatus: 'frozen' })
  })

  void test('quorum throws ChronikQuorumError when nodes disagree on canonical chain fields', async () => {
    const client = new ChronikClient({
      urls: ['https://n1.example', 'https://n2.example'],
      strategy: 'quorum',
      quorum: 2,
      fetch: async input => {
        const isN1 = String(input).startsWith('https://n1.example')
        return pbResponse(
          CoreProto.BlockchainInfo.encode({
            tipHash: fromReversedHex(isN1 ? TIP_A : TIP_B),
            tipHeight: isN1 ? 100 : 101,
          }).finish(),
        )
      },
    })

    await assert.rejects(
      () => client.blockchainInfo(),
      (err: unknown) =>
        err instanceof ChronikQuorumError &&
        err.required === 2 &&
        err.total === 2 &&
        err.outcomes.length === 2,
    )
  })
})

void describe('Pinned snapshot pagination & stale snapshot handling', () => {
  void test('openSnapshot pins all paginated calls to one node even under random/quorum strategy', async () => {
    const calls: string[] = []
    const client = new ChronikClient({
      urls: ['https://n1.example', 'https://n2.example', 'https://n3.example'],
      strategy: 'quorum',
      fetch: async (input, init) => {
        const url = String(input)
        calls.push(url)
        const req = LotusProto.BranchQueryRequest.decode(
          new Uint8Array(init?.body as Uint8Array),
        )
        assert.equal(req.anyBranch.length, 1)
        if (!req.cursor) {
          return pbResponse(
            LotusProto.BranchQueryResponse.encode({
              snapshotToken: 'pin-abc',
              snapshot: makeSnapshot(),
              coverage: makeCoverage(),
              items: [{ record: makeOutputRecord(100n), matchingPositions: [0] }],
              unconfirmedItems: [
                { record: { ...makeOutputRecord(7n), creation: undefined }, matchingPositions: [0] },
                { record: { ...makeOutputRecord(8n), creation: undefined, txStatus: CoreProto.TxStatus.TX_STATUS_FROZEN }, matchingPositions: [0] },
              ],
              nextCursor: 'cursor-page-2',
              exhausted: false,
              postingReads: 1n,
              work: 1n,
            }).finish(),
          )
        }
        assert.equal(req.cursor, 'cursor-page-2')
        assert.ok(url.includes('snapshot_token=pin-abc'))
        return pbResponse(
          LotusProto.BranchQueryResponse.encode({
            snapshotToken: 'pin-abc',
            snapshot: makeSnapshot(),
            coverage: makeCoverage(),
            items: [{ record: { ...makeOutputRecord(200n), unconfirmedSpend: {
              txid: fromHex(TXID_1), inputIndex: 2, txStatus: CoreProto.TxStatus.TX_STATUS_UNCONFIRMED,
            } }, matchingPositions: [0] }],
            unconfirmedItems: [],
            nextCursor: '',
            exhausted: true,
            postingReads: 1n,
            work: 1n,
          }).finish(),
        )
      },
    })

    const session = client.openSnapshot({ nodeUrl: 'https://n2.example/' })
    const result = await session.collectBranchOutputs({
      anyBranch: [BRANCH_1],
      pageSize: 1,
      includeBurn: true,
    })

    assert.equal(result.snapshotToken, 'pin-abc')
    assert.equal(result.items.length, 2)
    assert.equal(result.items[0]!.record.value, 100n)
    assert.equal(result.items[0]!.record.txStatus, 'confirmed')
    assert.equal(result.items[1]!.record.value, 200n)
    assert.deepEqual(result.items[1]!.record.unconfirmedSpend,
      { txid: TXID_1, inputIndex: 2, txStatus: 'unconfirmed' })
    assert.deepEqual(result.unconfirmedItems.map(item => [item.record.value, item.record.txStatus]),
      [[7n, 'unconfirmed'], [8n, 'frozen']])
    assert.ok(result.unconfirmedItems.every(item => item.record.creation === undefined))
    assert.deepEqual(calls, [
      'https://n2.example/branches/outputs',
      'https://n2.example/branches/outputs?snapshot_token=pin-abc',
    ])
  })

  void test('collectBranch reads every page, unless the caller asks for fewer', async () => {
    // Anyone can add coins under a branch, so a limit here lets a stranger stop its owner (A9).
    const pages = 1001
    let asked = 0
    const client = new ChronikClient({
      baseUrl: 'https://n1.example',
      fetch: async () => {
        asked += 1
        return pbResponse(
          LotusProto.BranchQueryResponse.encode({
            snapshotToken: 'pin-abc',
            snapshot: makeSnapshot(),
            coverage: makeCoverage(),
            items: [{ record: makeOutputRecord(BigInt(asked)), matchingPositions: [0] }],
            unconfirmedItems: [],
            nextCursor: asked < pages ? `cursor-${asked}` : '',
            exhausted: asked === pages,
            postingReads: 1n,
            work: 1n,
          }).finish(),
        )
      },
    })
    const { items } = await client.openSnapshot().collectBranchUtxos({ anyBranch: [BRANCH_1] })
    assert.equal(items.length, pages)

    asked = 0
    await assert.rejects(
      client.openSnapshot().collectBranchUtxos({ anyBranch: [BRANCH_1] }, { maxPages: 2 }),
      /exceeded maxPages \(2\)/,
    )
    assert.equal(asked, 2)
  })

  void test('HTTP 409 stale_snapshot throws ChronikStaleSnapshotError', async () => {
    const client = new ChronikClient({
      baseUrl: 'https://n1.example',
      fetch: async () =>
        pbResponse(
          LotusProto.LotusError.encode({
            code: 'stale_snapshot',
            message: 'snapshot expired',
            snapshot: makeSnapshot(),
          }).finish(),
          409,
        ),
    })

    await assert.rejects(
      () => client.branchUtxos({ anyBranch: [BRANCH_1] }, { snapshotToken: 'old' }),
      (err: unknown) => err instanceof ChronikStaleSnapshotError && err.status === 409,
    )
  })
})

void describe('Broadcast failover and fan-out semantics', () => {
  void test('broadcastTx failover retries next node on 5xx and throws ChronikBroadcastRefusedError on 400', async () => {
    const seen: string[] = []
    const client = new ChronikClient({
      urls: ['https://n1.example', 'https://n2.example'],
      strategy: 'random', // even if reads are random, broadcast uses failover
      broadcastStrategy: 'failover',
      maxTransientRetries: 0,
      fetch: async input => {
        const url = String(input)
        seen.push(url)
        if (url.startsWith('https://n1.example')) {
          return new Response(new Uint8Array(), { status: 503 })
        }
        return pbResponse(
          CoreProto.BroadcastTxResponse.encode({
            txid: fromReversedHex(TXID_1),
          }).finish(),
        )
      },
    })

    const res = await client.broadcastTx('01020304')
    assert.equal(res.txid, TXID_1)
    assert.deepEqual(seen, [
      'https://n1.example/broadcast-tx',
      'https://n2.example/broadcast-tx',
    ])

    const refusingClient = new ChronikClient({
      urls: ['https://n1.example', 'https://n2.example'],
      broadcastStrategy: 'failover',
      fetch: async () =>
        pbResponse(
          CoreProto.Error.encode({ msg: 'bad-txns-inputs-missingorspent' }).finish(),
          400,
        ),
    })
    await assert.rejects(
      () => refusingClient.broadcastTx('01020304'),
      (err: unknown) =>
        err instanceof ChronikBroadcastRefusedError &&
        err.reason === 'bad-txns-inputs-missingorspent',
    )
  })

  void test('broadcastTx fanout sends to all nodes in parallel and succeeds if any node accepts', async () => {
    const seen: string[] = []
    const client = new ChronikClient({
      urls: ['https://n1.example', 'https://n2.example', 'https://n3.example'],
      broadcastStrategy: 'fanout',
      maxTransientRetries: 0,
      fetch: async input => {
        const url = String(input)
        seen.push(url)
        if (url.startsWith('https://n2.example')) {
          return pbResponse(
            CoreProto.BroadcastTxResponse.encode({
              txid: fromReversedHex(TXID_1),
            }).finish(),
          )
        }
        throw new Error('node down')
      },
    })

    const res = await client.broadcastTx('deadbeef')
    assert.equal(res.txid, TXID_1)
    assert.equal(seen.length, 3)
  })
})

void describe('All Lotus confirmed-index & explorer routes', () => {
  void test('hits exact bare-root and /explorer/* paths with binary protobuf and decodes hex + bigint', async () => {
    const paths: string[] = []
    const client = new ChronikClient({
      baseUrl: 'https://chronik.example/',
      fetch: async (input, init) => {
        const url = new URL(String(input))
        paths.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`)
        const headers = new Headers(init?.headers)
        assert.equal(headers.get('accept'), PROTOBUF_CONTENT_TYPE)

        if (url.pathname === `/outputs/${TXID_1}/0`) {
          return pbResponse(
            LotusProto.LotusOutputResponse.encode({
              snapshotToken: 's1',
              snapshot: makeSnapshot(),
              coverage: makeCoverage(),
              output: makeOutputRecord(999n),
            }).finish(),
          )
        }
        if (url.pathname === '/explorer/blocks') {
          return pbResponse(
            LotusProto.LotusBlocksResponse.encode({
              snapshotToken: 's1',
              snapshot: makeSnapshot(),
              coverage: makeCoverage(),
              items: [
                {
                  blockId: fromHex(TIP_A),
                  prevId: fromHex(TIP_B),
                  height: 100n,
                  time: 1700000000n,
                  size: 1024n,
                  txCount: 3,
                  status: 'confirmed',
                  confirmations: 1n,
                },
              ],
              nextCursor: '',
              exhausted: true,
            }).finish(),
          )
        }
        if (url.pathname === '/explorer/blocks/by-height/100') {
          const headerWire = new Uint8Array(134)
          headerWire.set(fromHex(TIP_B))
          const fields = new DataView(headerWire.buffer)
          fields.setBigUint64(36, 1700000000n, true)
          fields.setBigUint64(54, 1024n, true)
          fields.setBigUint64(62, 100n, true)
          return pbResponse(
            LotusProto.LotusBlockResponse.encode({
              snapshotToken: 's1',
              snapshot: makeSnapshot(),
              coverage: makeCoverage(),
              block: {
                summary: {
                  blockId: fromHex(TIP_A),
                  prevId: fromHex(TIP_B),
                  height: 100n,
                  time: 1700000000n,
                  size: 1024n,
                  txCount: 1,
                  status: 'confirmed',
                  confirmations: 1n,
                },
                headerWire,
                bodyAvailability: 'complete',
                finality: 'none',
              },
            }).finish(),
          )
        }
        if (url.pathname === `/explorer/transactions/by-id/${TXID_1}/wire`) {
          return pbResponse(
            LotusProto.LotusTxWireResponse.encode({
              snapshotToken: 's1',
              snapshot: makeSnapshot(),
              coverage: makeCoverage(),
              txid: fromHex(TXID_1),
              txhash: fromHex(TXHASH_1),
              totalBytes: 4n,
              offset: 0n,
              wireBytes: fromHex('cafebabe'),
            }).finish(),
          )
        }
        if (url.pathname === `/explorer/assets/${TOKEN_1}`) {
          return pbResponse(
            LotusProto.LotusAssetResponse.encode({
              snapshotToken: 's1',
              snapshot: makeSnapshot(),
              coverage: makeCoverage(),
              asset: {
                tokenId: fromHex(TOKEN_1),
                eventCount: 5n,
                outputCount: 12n,
              },
            }).finish(),
          )
        }
        throw new Error(`unexpected route ${url.pathname}`)
      },
    })

    const out = await client.output(TXID_1, 0)
    assert.equal(out.output?.txid, TXID_1)
    assert.equal(out.output?.value, 999n)

    const blocks = await client.explorerBlocks({ pageSize: 10 })
    assert.equal(blocks.items[0]?.blockId, TIP_A)
    assert.equal(blocks.items[0]?.height, 100n)

    const block = await client.explorerBlockByHeight(100)
    assert.equal(block.block?.headerWire.length, 268)

    const wire = await client.explorerTxWire(TXID_1, { offset: 0, length: 4 })
    assert.equal(wire.wireBytes, 'cafebabe')
    assert.equal(wire.totalBytes, 4n)

    const asset = await client.explorerAsset(TOKEN_1)
    assert.equal(asset.asset?.tokenId, TOKEN_1)
    assert.equal(asset.asset?.outputCount, 12n)

    assert.deepEqual(paths, [
      `GET /outputs/${TXID_1}/0`,
      'GET /explorer/blocks?page_size=10',
      'GET /explorer/blocks/by-height/100',
      `GET /explorer/transactions/by-id/${TXID_1}/wire?offset=0&length=4`,
      `GET /explorer/assets/${TOKEN_1}`,
    ])
  })
})

void test('native block details bind exact height and digest while formatting URL selectors by hash order', async () => {
  const blockId = '01' + '23'.repeat(30) + '89'
  const reversed = Buffer.from(fromHex(blockId)).reverse().toString('hex')
  const height = 9_007_199_254_740_993n
  const summary = {
    ...LotusProto.LotusBlockSummary.decode(new Uint8Array()),
    blockId: fromHex(blockId),
    height,
  }
  const matching = { ...LotusProto.LotusBlockDetail.decode(new Uint8Array()), summary }
  for (const [coreHashOrder, expectedUrlBlockId] of [
    [undefined, reversed],
    ['native', blockId],
  ] as const) {
    let detail: LotusProto.LotusBlockDetail | undefined = matching
    let notFound = false
    const paths: string[] = []
    const client = new ChronikClient({
      baseUrl: 'https://chronik.example',
      ...(coreHashOrder === undefined ? {} : { coreHashOrder }),
      maxTransientRetries: 0,
      fetch: async input => {
        const url = new URL(String(input))
        paths.push(url.pathname)
        assert.equal(url.searchParams.get('snapshot_token'), 'block-view')
        return notFound
          ? pbResponse(LotusProto.LotusError.encode({ code: 'not_found', message: 'missing block' }).finish(), 404)
          : pbResponse(LotusProto.LotusBlockResponse.encode({ snapshotToken: 'block-view', block: detail }).finish())
      },
    })
    const opts = { snapshotToken: 'block-view' }
    assert.equal((await client.explorerBlockByHeight(height, opts)).block?.summary.height, height)
    assert.equal((await client.explorerBlock(blockId, opts)).block?.summary.blockId, blockId)
    assert.deepEqual(paths, [`/explorer/blocks/by-height/${height}`, `/explorer/blocks/${expectedUrlBlockId}`])
    detail = { ...matching, summary: { ...summary, height: height - 1n } }
    await assert.rejects(() => client.explorerBlockByHeight(height, opts), /requested block/)
    detail = { ...matching, summary: { ...summary, blockId: fromHex(reversed) } }
    await assert.rejects(() => client.explorerBlock(blockId, opts), /requested block/)
    detail = { ...matching, summary: { ...summary, blockId: new Uint8Array() } }
    await assert.rejects(() => client.explorerBlockByHeight(height, opts), /requested block/)
    detail = undefined
    await assert.rejects(() => client.explorerBlock(blockId, opts), /requested block/)
    notFound = true
    await assert.rejects(() => client.explorerBlock(blockId, opts),
      error => error instanceof ChronikHttpError && error.status === 404)
  }
})

void test('native block details keep the summary and typed header tied to the shared block wire', async () => {
  const archive = new URL('../../../../tools/lotus-v2-reference/fixtures/regtest_node_blocks.json', import.meta.url)
  const { blocks } = JSON.parse(readFileSync(archive, 'utf8'))
  const headerWire = fromHex(blocks[0].wire.slice(0, 268))
  const view = new DataView(headerWire.buffer, headerWire.byteOffset, headerWire.byteLength)
  const header = {
    prevId: headerWire.slice(0, 32),
    bits: view.getUint32(32, true),
    time: view.getBigUint64(36, true) & 0xffff_ffff_ffffn,
    nonce: view.getBigUint64(42, true),
    version: view.getUint32(50, true),
    size: BigInt(blocks[0].wire.length / 2),
    height: BigInt(blocks[0].height),
    txRoot: headerWire.slice(70, 102),
    stateRoot: headerWire.slice(102, 134),
  }
  const summary = {
    ...LotusProto.LotusBlockSummary.decode(new Uint8Array()),
    blockId: fromHex(TIP_A),
    prevId: header.prevId,
    time: header.time,
    size: header.size,
    height: header.height,
    status: 'confirmed',
    confirmations: 1n,
  }
  const matching = { summary, headerWire, header, bodyAvailability: 'complete', finality: 'unknown' }
  let block = matching
  const client = new ChronikClient({
    baseUrl: 'https://chronik.example',
    maxTransientRetries: 0,
    fetch: async input => {
      const { pathname } = new URL(String(input))
      if (pathname === '/explorer/blocks') {
        return pbResponse(LotusProto.LotusBlocksResponse.encode({
          snapshotToken: 'block-view', items: [summary, block.summary], exhausted: true,
        }).finish())
      }
      return pbResponse(LotusProto.LotusBlockResponse.encode({
        snapshotToken: 'block-view', block,
      }).finish())
    },
  })

  const options = { snapshotToken: 'block-view' }
  const readBlock = () => client.explorerBlockByHeight(header.height, options)
  assert.equal((await readBlock()).block?.header?.size, header.size)

  const wrongWire = headerWire.slice()
  wrongWire[36] = (wrongWire[36] ?? 0) ^ 1
  block = { ...matching, headerWire: wrongWire }
  await assert.rejects(readBlock, /block header/)

  block = { ...matching, header: { ...header, stateRoot: new Uint8Array(32) } }
  await assert.rejects(readBlock, /block header/)

  block = { ...matching, summary: { ...summary, size: summary.size + 1n } }
  await assert.rejects(readBlock, /block header/)

  block = { ...matching, headerWire: new Uint8Array() }
  assert.equal((await readBlock()).block?.header?.height, header.height)
  block = { ...block, header: { ...header, height: header.height + 1n } }
  await assert.rejects(readBlock, /block header/)

  block = { ...matching, headerWire: headerWire.slice(0, -1) }
  await assert.rejects(readBlock, /block header/)

  const maxTransactions = 1 << 25
  const readList = () => client.explorerBlocks(options)
  block = { ...matching, summary: { ...summary, txCount: maxTransactions } }
  assert.equal((await readBlock()).block?.summary.txCount, maxTransactions)
  assert.deepEqual((await readList()).items.map(item => item.txCount), [0, maxTransactions])

  block = { ...matching, summary: { ...summary, txCount: maxTransactions + 1 } }
  await assert.rejects(readBlock, /transaction count/)
  await assert.rejects(readList, /transaction count/)
})

void test('native block transaction pages require every row to name the selected block in either URL hash order', async () => {
  const blockId = '01' + '23'.repeat(30) + '89'
  const reversed = Buffer.from(fromHex(blockId)).reverse().toString('hex')
  const matching = {
    ...LotusProto.LotusTxSummary.decode(new Uint8Array()),
    txid: fromHex(TXID_1),
    txhash: fromHex(TXHASH_1),
    location: { blockId: fromHex(blockId), height: 1n, txIndex: 2 },
  }
  for (const [coreHashOrder, expectedUrlBlockId] of [
    [undefined, reversed],
    ['native', blockId],
  ] as const) {
    let items: LotusProto.LotusTxSummary[] = [matching]
    const client = new ChronikClient({
      baseUrl: 'https://chronik.example',
      ...(coreHashOrder === undefined ? {} : { coreHashOrder }),
      maxTransientRetries: 0,
      fetch: async input => {
        const url = new URL(String(input))
        assert.equal(url.pathname, `/explorer/blocks/${expectedUrlBlockId}/transactions`)
        assert.equal(url.searchParams.get('snapshot_token'), 'block-view')
        assert.equal(url.searchParams.get('cursor'), 'block-page')
        return pbResponse(LotusProto.LotusBlockTxsResponse.encode({
          snapshotToken: 'block-view', items, exhausted: true,
        }).finish())
      },
    })
    const opts = { snapshotToken: 'block-view', cursor: 'block-page' }
    assert.equal((await client.explorerBlockTransactions(blockId, opts)).items[0]?.location?.blockId, blockId)
    for (const location of [undefined, { ...matching.location, blockId: fromHex(TIP_B) }]) {
      items = [matching, { ...matching, location }]
      await assert.rejects(() => client.explorerBlockTransactions(blockId, opts), /requested block/)
    }
    items = []
    assert.deepEqual((await client.explorerBlockTransactions(blockId, opts)).items, [])
  }
})

void test('explorer tx subroutes and asset routes format non-palindromic URL hashes by coreHashOrder', async () => {
  const txid = '01' + '23'.repeat(30) + '45'
  const tokenId = '67' + '89'.repeat(30) + 'ab'
  const reversedTxid = Buffer.from(txid, 'hex').reverse().toString('hex')
  const reversedTokenId = Buffer.from(tokenId, 'hex').reverse().toString('hex')
  for (const [coreHashOrder, urlTxid, urlTokenId] of [
    [undefined, reversedTxid, reversedTokenId],
    ['native', txid, tokenId],
  ] as const) {
    const paths: string[] = []
    const client = new ChronikClient({
      baseUrl: 'https://chronik.example',
      ...(coreHashOrder === undefined ? {} : { coreHashOrder }),
      fetch: async input => {
        const path = new URL(String(input)).pathname
        paths.push(path)
        if (path.endsWith('/inputs')) {
          return pbResponse(LotusProto.LotusTxInputsResponse.encode({ snapshotToken: 's', items: [], nextCursor: '', exhausted: true }).finish())
        }
        if (path.endsWith('/outputs') && path.includes('/transactions/')) {
          return pbResponse(LotusProto.LotusTxOutputsResponse.encode({ snapshotToken: 's', items: [], nextCursor: '', exhausted: true }).finish())
        }
        if (path.endsWith('/witnesses')) {
          return pbResponse(LotusProto.LotusTxWitnessesResponse.encode({ snapshotToken: 's', items: [], nextCursor: '', exhausted: true }).finish())
        }
        if (path.endsWith('/events')) {
          return pbResponse(LotusProto.LotusAssetEventsResponse.encode({ snapshotToken: 's', items: [], nextCursor: '', exhausted: true }).finish())
        }
        if (path.endsWith('/outputs')) {
          return pbResponse(LotusProto.LotusAssetOutputsResponse.encode({ snapshotToken: 's', items: [], nextCursor: '', exhausted: true }).finish())
        }
        return pbResponse(LotusProto.LotusAssetResponse.encode({
          snapshotToken: 's',
          asset: { tokenId: fromHex(tokenId), eventCount: 1n, outputCount: 2n },
        }).finish())
      },
    })
    await client.explorerTxInputs(txid)
    await client.explorerTxOutputs(txid)
    await client.explorerTxWitnesses(txid)
    const asset = await client.explorerAsset(tokenId)
    assert.equal(asset.asset?.tokenId, tokenId)
    await client.explorerAssetEvents(tokenId)
    await client.explorerAssetOutputs(tokenId)
    assert.deepEqual(paths, [
      `/explorer/transactions/by-id/${urlTxid}/inputs`,
      `/explorer/transactions/by-id/${urlTxid}/outputs`,
      `/explorer/transactions/by-id/${urlTxid}/witnesses`,
      `/explorer/assets/${urlTokenId}`,
      `/explorer/assets/${urlTokenId}/events`,
      `/explorer/assets/${urlTokenId}/outputs`,
    ])
  }
})

void describe('Coin expiry', () => {
  const client = (bytes: Uint8Array) =>
    new ChronikClient({ baseUrl: 'https://n1.example', fetch: async () => pbResponse(bytes) })
  const base = { ready: true, reason: 'ready', serviceEpoch: fromHex('11'.repeat(16)) }

  void test('status() exposes coin_lifespan (field 12) and leaves it absent on a node without one', async () => {
    const lifespan = {
      height: 5_000n,
      targetBlockIntervalSeconds: 120,
      minBlocks: 262_980n,
      maxBlocks: 21_024_000n,
    }
    const status = await client(
      LotusProto.LotusStatusResponse.encode({ ...base, coinLifespan: lifespan }).finish(),
    ).status()
    assert.deepEqual(status.coinLifespan, lifespan)
    const old = await client(LotusProto.LotusStatusResponse.encode(base).finish()).status()
    assert.equal('coinLifespan' in old, false)
  })

  void test('coin_lifespan is field 12 and rent is field 15 on the wire', async () => {
    const wire = Uint8Array.from([
      0x08, 0x01, 0x62, 0x08, 0x08, 0x07, 0x10, 0x78, 0x18, 0x02, 0x20, 0x09,
      0x7a, 0x0a, ...new TextEncoder().encode('4294967296'),
    ])
    const status = await client(wire).status()
    assert.equal(status.rentAtomsPerBlockQ32, '4294967296')
    assert.deepEqual(status.coinLifespan, {
      height: 7n,
      targetBlockIntervalSeconds: 120,
      minBlocks: 2n,
      maxBlocks: 9n,
    })
  })

  void test('an output record carries expiry_height (field 16) only when the node sent one', async () => {
    const respond = (record: LotusProto.LotusOutputRecord) =>
      client(
        LotusProto.LotusOutputResponse.encode({ snapshotToken: 't', output: record }).finish(),
      ).output(TXID_1, 0)
    const unspent = await respond({ ...makeOutputRecord(), expiryHeight: 263_081n })
    assert.equal(unspent.output?.expiryHeight, 263_081n)
    const bare = await respond(makeOutputRecord())
    assert.equal('expiryHeight' in bare.output!, false)
    // Field 16 varint: tag 0x80 0x01.
    const encoded = LotusProto.LotusOutputRecord.encode({ ...makeOutputRecord(), expiryHeight: 5n }).finish()
    assert.deepEqual([...encoded.slice(-3)], [0x80, 0x01, 0x05])
  })

  void test('core transaction and history responses expose inputs spent under the expiry rule', async () => {
    const tx = Uint8Array.from([
      0x0a, 0x20, ...fromReversedHex(TXID_1), // Tx.txid (1)
      0x1a, 0x02, 0x58, 0x01, // Tx.inputs (3), expired_spend (11) true
      0x1a, 0x02, 0x58, 0x00, // Ordinary spend with an explicit false
      0x1a, 0x02, 0x50, 0x01, // Inherited spend with is_legacy (10) and no expired_spend
    ])
    const history = Uint8Array.of(0x0a, tx.length, ...tx) // TxHistoryPage.txs (1)
    const direct = await client(tx).tx(TXID_1)
    const page = await client(history).unconfirmedTxs()
    assert.equal(page.txs.length, 1)
    for (const { inputs } of [direct, page.txs[0]!]) {
      const [expired, ordinary, inherited] = inputs
      assert.equal(expired?.expiredSpend, true)
      assert.equal(ordinary?.isLegacy, false)
      assert.equal(inherited?.isLegacy, true)
      assert.equal(Object.hasOwn(ordinary!, 'expiredSpend'), false)
      assert.equal(Object.hasOwn(inherited!, 'expiredSpend'), false)
    }
  })

  void test('a spend says whether it took the coin under the expiry rule (field 3)', async () => {
    const location = {
      blockId: fromHex(TIP_A),
      height: 9n,
      txIndex: 1,
      txid: fromHex(TXID_1),
      txhash: fromHex(TXID_1),
    }
    const spent = async (expired: boolean) =>
      (
        await client(
          LotusProto.LotusOutputResponse.encode({
            snapshotToken: 't',
            output: { ...makeOutputRecord(), spend: { transaction: location, inputIndex: 0, expired } },
          }).finish(),
        ).output(TXID_1, 0)
      ).output?.spend?.expired
    assert.equal(await spent(true), true)
    assert.equal(await spent(false), false)
  })
})

void describe('Relay fee rate and fee refusals', () => {
  const statusClient = (bytes: Uint8Array) =>
    new ChronikClient({
      baseUrl: 'https://n1.example',
      fetch: async () => pbResponse(bytes),
    })
  const base = {
    ready: true,
    reason: 'ready',
    serviceEpoch: fromHex('11'.repeat(16)),
    generation: 10n,
  }

  void test('status() exposes fee_rate (field 11) and leaves it absent when the node cannot price', async () => {
    const blockId = '01' + '23'.repeat(30) + 'ab'
    const priced = await statusClient(
      LotusProto.LotusStatusResponse.encode({
        ...base,
        feeRate: { atomsPerKcu: 8_000n, height: 1_234n, floorAtomsPerKcu: 2_000n, blockId: fromHex(blockId) },
        blockSizeLimit: { limit: 32_000_000n, median: 0n, window: 5040, height: 1_234n },
        dustLimitAtoms: 10_000n,
        rentAtomsPerBlockQ32: '18446744073709551616',
      }).finish(),
    ).status()
    assert.deepEqual(priced.feeRate, { atomsPerKcu: 8_000n, height: 1_234n, floorAtomsPerKcu: 2_000n, blockId })
    assert.deepEqual(priced.blockSizeLimit, { limit: 32_000_000n, median: 0n, window: 5040, height: 1_234n })
    assert.equal(priced.dustLimitAtoms, 10_000n)
    assert.equal(priced.rentAtomsPerBlockQ32, '18446744073709551616')

    const unpriced = await statusClient(
      LotusProto.LotusStatusResponse.encode(base).finish(),
    ).status()
    assert.equal(unpriced.feeRate, undefined)
    assert.equal('feeRate' in unpriced, false)
  })

  void test('fee_rate is field 11 with atoms_per_kcu = 1 and height = 2 on the wire', async () => {
    // ready = true (field 1), then field 11 (tag 0x5a), length 5: 08 c0 3e (8000), 10 07 (7).
    const wire = Uint8Array.from([0x08, 0x01, 0x5a, 0x05, 0x08, 0xc0, 0x3e, 0x10, 0x07])
    const status = await statusClient(wire).status()
    assert.equal(status.ready, true)
    assert.deepEqual(status.feeRate, { atomsPerKcu: 8_000n, height: 7n, floorAtomsPerKcu: 0n })
    const encoded = LotusProto.LotusStatusResponse.encode({
      ready: true,
      reason: '',
      serviceEpoch: new Uint8Array(),
      feeRate: { atomsPerKcu: 8_000n, height: 7n, floorAtomsPerKcu: 0n, blockId: new Uint8Array() },
    }).finish()
    assert.deepEqual([...encoded], [...wire])
  })

  void test('parseIndexedFeeTooLow extracts required, paid and rate', () => {
    assert.deepEqual(
      parseIndexedFeeTooLow('indexed-fee-too-low, required=24592 paid=12296 rate=16000'),
      { required: 24_592n, paid: 12_296n, atomsPerKcu: 16_000n },
    )
    assert.deepEqual(
      parseIndexedFeeTooLow(
        'Broadcast failed: Transaction rejected by mempool: indexed-fee-too-low (required=18446744073709551616 paid=1 rate=3)',
      ),
      { required: 18_446_744_073_709_551_616n, paid: 1n, atomsPerKcu: 3n },
    )
    assert.equal(parseIndexedFeeTooLow('min relay fee not met, 287 < 12296'), undefined)
    assert.equal(parseIndexedFeeTooLow('indexed-fee-too-low'), undefined)
    assert.equal(parseIndexedFeeTooLow('required=1 paid=1 rate=1'), undefined)
    assert.equal(parseIndexedFeeTooLow(undefined), undefined)
  })

  void test('a refused broadcast carries the parsed fee figures', async () => {
    const refusing = (msg: string) =>
      new ChronikClient({
        baseUrl: 'https://n1.example',
        fetch: async () => pbResponse(CoreProto.Error.encode({ msg }).finish(), 400),
      })
    await assert.rejects(
      () =>
        refusing('400: Broadcast failed: indexed-fee-too-low, required=24592 paid=12296 rate=16000').broadcastTx(
          '01020304',
        ),
      (err: unknown) =>
        err instanceof ChronikBroadcastRefusedError &&
        err.indexedFeeTooLow?.required === 24_592n &&
        err.indexedFeeTooLow.paid === 12_296n &&
        err.indexedFeeTooLow.atomsPerKcu === 16_000n,
    )
    await assert.rejects(
      () => refusing('bad-txns-inputs-missingorspent').broadcastTx('01020304'),
      (err: unknown) =>
        err instanceof ChronikBroadcastRefusedError && err.indexedFeeTooLow === undefined,
    )
  })
})
