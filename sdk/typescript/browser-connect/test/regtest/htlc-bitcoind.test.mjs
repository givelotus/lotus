// Runs the Bitcoin-family HTLC from vectors/htlc.json on a regtest bitcoind:
// a claim with the 32-byte preimage is accepted and mined; a claim with a
// 33-byte preimage whose SHA-256 matches is rejected by OP_SIZE 32
// OP_EQUALVERIFY (the same claim against the script without the size check is
// accepted, which is the attack the check stops).
//
// Needs BITCOIND_RPC_URL, e.g. http://user:pass@127.0.0.1:18443. Start one with
// scripts/regtest-bitcoind.sh, which runs this test and tears the node down.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { before, describe, it } from 'node:test'

import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha256.js'

import { buildBitcoinFamilyHtlcScript } from '../../dist/index.js'

const vectors = JSON.parse(readFileSync(new URL('../../vectors/htlc.json', import.meta.url), 'utf8'))
const RPC_URL = process.env.BITCOIND_RPC_URL
if (!RPC_URL) {
  throw new Error('BITCOIND_RPC_URL is required (run scripts/regtest-bitcoind.sh).')
}
const rpcUrl = new URL(RPC_URL)
const auth = Buffer.from(`${decodeURIComponent(rpcUrl.username)}:${decodeURIComponent(rpcUrl.password)}`).toString('base64')
rpcUrl.username = ''
rpcUrl.password = ''

async function rpc(method, params = [], wallet) {
  const url = wallet ? new URL(`wallet/${wallet}`, rpcUrl) : rpcUrl
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Basic ${auth}` },
    body: JSON.stringify({ jsonrpc: '1.0', id: method, method, params }),
  })
  const body = await res.json()
  if (body.error) throw new Error(`${method}: ${body.error.message}`)
  return body.result
}

const hex = (b) => Buffer.from(b).toString('hex')
const bytes = (h) => Uint8Array.from(Buffer.from(h, 'hex'))
const cat = (...parts) => Uint8Array.from(Buffer.concat(parts.map((p) => Buffer.from(p))))
const dsha = (b) => sha256(sha256(b))
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b }
const varint = (n) => (n < 0xfd ? Uint8Array.of(n) : cat(Uint8Array.of(0xfd), Buffer.from([n & 0xff, n >> 8])))
const withLen = (b) => cat(varint(b.length), b)

/** A one-input, one-output version 2 transaction spending a P2WSH HTLC by its claim branch. */
function claimTx({ txid, vout, amount, witnessScript, outScript, outValue, privkey, preimage }) {
  const outpoint = cat(bytes(txid).reverse(), u32(vout))
  const sequence = u32(0xffffffff)
  const output = cat(u64(outValue), withLen(outScript))
  const sighashPreimage = cat(
    u32(2), dsha(outpoint), dsha(sequence), outpoint, withLen(witnessScript),
    u64(amount), sequence, dsha(output), u32(0), u32(1),
  )
  const signature = secp256k1.sign(dsha(sighashPreimage), privkey).toDERRawBytes()
  const witness = [cat(signature, Uint8Array.of(1)), preimage, Uint8Array.of(1), witnessScript]
  return hex(cat(
    u32(2), Uint8Array.of(0, 1), varint(1), outpoint, varint(0), sequence,
    varint(1), output,
    varint(witness.length), ...witness.map(withLen),
    u32(0),
  ))
}

describe('Bitcoin-family HTLC on regtest bitcoind', () => {
  let wallet
  let minerAddress
  let outScript

  before(async () => {
    wallet = `htlc-${Date.now()}`
    await rpc('createwallet', [wallet])
    minerAddress = await rpc('getnewaddress', [], wallet)
    outScript = bytes((await rpc('getaddressinfo', [minerAddress], wallet)).scriptPubKey)
    await rpc('generatetoaddress', [101, minerAddress])
  })

  /** Funds a P2WSH output of `witnessScript` and returns the claim for `preimage`. */
  async function fundAndClaim(witnessScript, v, preimage) {
    const address = (await rpc('decodescript', [hex(witnessScript)])).segwit.address
    const fundingTxid = await rpc('sendtoaddress', [address, 1], wallet)
    await rpc('generatetoaddress', [1, minerAddress])
    const funding = await rpc('decoderawtransaction', [(await rpc('gettransaction', [fundingTxid], wallet)).hex])
    const p2wsh = `0020${hex(sha256(witnessScript))}`
    const out = funding.vout.find((o) => o.scriptPubKey.hex === p2wsh)
    assert.ok(out, 'funding output to the HTLC')
    const tx = claimTx({
      txid: fundingTxid,
      vout: out.n,
      amount: 100_000_000n,
      witnessScript,
      outScript,
      outValue: 99_990_000n,
      privkey: bytes(v.recipientPrivkeyHex),
      preimage: bytes(preimage),
    })
    return { tx, fundingTxid, vout: out.n }
  }

  for (const v of vectors.bitcoinFamilyScripts) {
    it(v.name, async () => {
      const script = buildBitcoinFamilyHtlcScript(v)
      assert.equal(hex(script), v.scriptHex)
      const { tx, fundingTxid, vout } = await fundAndClaim(script, v, v.claimPreimageHex)
      const [result] = await rpc('testmempoolaccept', [[tx]])
      assert.equal(result.allowed, v.claimAccepted, JSON.stringify(result))
      if (v.claimAccepted) {
        await rpc('sendrawtransaction', [tx])
        await rpc('generatetoaddress', [1, minerAddress])
        assert.equal(await rpc('gettxout', [fundingTxid, vout]), null, 'the HTLC output is spent')
      } else {
        assert.match(result['reject-reason'], /EQUALVERIFY/)
      }
    })
  }

  it('without OP_SIZE 32 OP_EQUALVERIFY the 33-byte claim would be accepted', async () => {
    const v = vectors.bitcoinFamilyScripts.find((s) => !s.claimAccepted)
    const script = buildBitcoinFamilyHtlcScript(v)
    assert.equal(hex(script.subarray(1, 5)), '82012088')
    const unchecked = cat(script.subarray(0, 1), script.subarray(5))
    const { tx } = await fundAndClaim(unchecked, v, v.claimPreimageHex)
    const [result] = await rpc('testmempoolaccept', [[tx]])
    assert.equal(result.allowed, true, JSON.stringify(result))
  })
})
