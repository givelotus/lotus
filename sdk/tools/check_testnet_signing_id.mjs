// Build sdk/typescript/nakamoto before running this check. Use a disposable,
// network-disabled testnet node with a confirmed single-branch keyhash coin
// funded for this test. Supply its 32-byte fixture key as binary standard input.
// node sdk/tools/check_testnet_signing_id.mjs <lotus-cli> <datadir> <rpc-port> \
//   <funding-txid> <output-index> <payment-fee-atoms> < "$PRIVATE_FIXTURE_KEY_FILE"
// Both payments use testmempoolaccept. This script never broadcasts.

import { spawnSync } from 'node:child_process'
import { randomFillSync } from 'node:crypto'
import { readFileSync, readSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { privateKeyFromSecretBytes, publicFromPrivate, signSchnorr } from '../typescript/nakamoto/dist/index.js'
import {
  LOTUS_REGTEST,
  lotusBranchLeaf,
  lotusKeyhashTemplate,
  lotusTransactionIdentities,
  signLotusTransaction,
  verifyLotusSignature,
} from '../typescript/nakamoto/dist/lotus.js'

const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

function check(condition, message) {
  if (!condition) throw new Error(message)
}

function main() {
  const [cli, dataDir, port, txid, indexArg, feeArg] = process.argv.slice(2)
  check(process.argv.length === 8 && isAbsolute(cli) && isAbsolute(dataDir) &&
    /^[1-9][0-9]{0,4}$/.test(port) && Number(port) <= 65535 && isDigest(txid) &&
    /^(0|[1-9][0-9]*)$/.test(indexArg) && Number(indexArg) <= 0x7fffffff &&
    /^[1-9][0-9]*$/.test(feeArg),
  'Expected absolute CLI and data paths, loopback RPC port, input digest, output index and fee in atoms.')
  const index = Number(indexArg)
  const fee = BigInt(feeArg)

  function rpc(method, ...args) {
    const result = spawnSync(cli, [
      '-conf=/dev/null', '-testnet', `-datadir=${dataDir}`, '-rpcconnect=127.0.0.1',
      `-rpcport=${port}`, '-rpcclienttimeout=10', '-stdin', method,
    ], {
      encoding: 'utf8',
      input: args.length
        ? args.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join('\n') + '\n'
        : '',
      timeout: 12000,
    })
    // Avoid printing RPC arguments or any details echoed in an RPC error.
    check(result.status === 0, `Local ${method} RPC failed.`)
    return result.stdout.trim() ? JSON.parse(result.stdout) : null
  }

  const profileDocument = JSON.parse(readFileSync(
    new URL('../../docs/lotus/network-profiles/v1.json', import.meta.url), 'utf8',
  ))
  const profile = profileDocument.profiles[profileDocument.signing_profiles?.testnet]
  const previousSigningId = profileDocument.profiles['lotus-public-testnet-2']?.signing_chain_id_hex
  const byteOrder = profile?.rpc_genesis_byte_order
  const reversesRpc = byteOrder === 'reverse-native'
  check(isDigest(previousSigningId) && isDigest(profile?.signing_chain_id_hex) &&
    profile.signing_chain_id_hex !== previousSigningId &&
    (byteOrder === 'native' || reversesRpc) &&
    isDigest(profile.genesis_rpc_hex) && isDigest(profile.genesis_chronik_hex),
  'The canonical profile must contain the reset testnet signing ID, byte order, and genesis.')
  const { chain } = rpc('getchainconfig')
  check(chain?.network === 'test' && chain.chainid === profile.signing_chain_id_hex &&
    chain.genesis === profile.genesis_rpc_hex,
  'The local node does not match the reset testnet profile.')

  function checkIsolation() {
    const network = rpc('getnetworkinfo')
    check(network?.networkactive === false && network.connections === 0,
      'The local node must have networking disabled and no peers.')
  }
  checkIsolation()

  const tip = rpc('getblockchaininfo')
  const source = rpc('gettxout', txid, index, true)
  check(source?.bestblock === tip.bestblockhash && source.confirmations > 0,
    'The node has no confirmed fixture coin at that outpoint.')
  check(!source.coinbase || source.confirmations >= 100, 'The fixture coinbase has not matured.')
  check(Number.isInteger(source.expiryheight) && source.expiryheight > tip.blocks + 1,
    'The fixture coin expires before this payment could be mined.')
  const original = source.output
  check(original?.flags === 0 && original.branches?.length === 1 && isDigest(original.branches[0]) &&
    original.paths?.length === 1 && original.paths[0]?.length === 1 && original.paths[0][0] === 0 &&
    Number.isSafeInteger(original.value) && BigInt(original.value) > fee,
  'Expected a native single-branch keyhash coin with enough exact value to pay the fee.')

  const secret = new Uint8Array(33)
  let key
  const aux = randomFillSync(new Uint8Array(32))
  try {
    let offset = 0
    while (offset < secret.length) {
      const read = readSync(0, secret, offset, secret.length - offset, null)
      if (read === 0) break
      offset += read
    }
    check(offset === 32, 'Supply exactly 32 binary key bytes over standard input.')
    const parsed = privateKeyFromSecretBytes(secret.subarray(0, 32), true)
    check(parsed.ok, 'The private fixture key is invalid.')
    key = parsed.value
    const point = publicFromPrivate(key)
    check(point.ok, 'The private fixture key has no public point.')
    const publicKey = point.value.xOnly
    const signer = {
      publicKey,
      sign(digest) {
        const signature = signSchnorr(key, digest, aux)
        check(signature.ok, 'Signing the fixture payment failed.')
        return signature.value
      },
    }

    // Both candidates use the node's current hash domains. Only the signing
    // chain ID changes. This qualification does not switch active clients.
    const current = {
      ...LOTUS_REGTEST,
      protocolId: 'lotus-testnet',
      network: 'testnet',
      chainId: profile.signing_chain_id_hex,
      genesisHash: profile.genesis_chronik_hex,
      hash: { ...LOTUS_REGTEST.hash, tagPrefix: 'Lotus/' },
    }
    const previous = { ...current, chainId: previousSigningId }
    const template = lotusKeyhashTemplate(publicKey)
    const root = lotusBranchLeaf(current, template.script)
    const formatRpcHash = bytes => (reversesRpc
      ? Buffer.from(bytes).reverse().toString('hex')
      : Buffer.from(bytes).toString('hex'))
    check(formatRpcHash(root) === original.branches[0],
      'The private fixture key does not match the funding coin.')
    const coin = { value: BigInt(original.value), branches: [root], paths: [[0]] }
    const rawPrevTxid = Buffer.from(txid, 'hex')
    if (reversesRpc) rawPrevTxid.reverse()
    const payment = {
      inputs: [{ prevTxid: Uint8Array.from(rawPrevTxid), prevIndex: index, coin, template, signer }],
      outputs: [{ ...coin, value: coin.value - fee }],
    }
    const oldPayment = signLotusTransaction({ ...payment, chain: previous })
    const newPayment = signLotusTransaction({ ...payment, chain: current })
    const intent = Buffer.from(newPayment.txid).toString('hex')
    const rpcIntent = formatRpcHash(newPayment.txid)
    // The node identifies both transactions under its own chain domain.
    const oldNodeIdentity = lotusTransactionIdentities(current, oldPayment.transaction)
    check(Buffer.from(oldNodeIdentity.txid).toString('hex') === intent &&
      !Buffer.from(oldNodeIdentity.txhash).equals(newPayment.txhash),
    'The two signed payments must have the same intent and distinct witnesses.')
    const target = { inputIndex: 0, witnessIndex: 0 }
    const verify = (descriptor, candidate) => verifyLotusSignature(
      descriptor, candidate.transaction, [coin], target,
      candidate.transaction.inputs[0].witnesses[0].arguments[0], publicKey,
    )
    check(verify(previous, oldPayment) && !verify(current, oldPayment) && verify(current, newPayment),
      'The two payment signatures did not isolate the signing ID.')

    const dryRun = candidate => {
      const response = rpc('testmempoolaccept', [Buffer.from(candidate.raw).toString('hex')], 0)
      check(Array.isArray(response) && response.length === 1 && response[0]?.txid === rpcIntent,
        'The node did not check the submitted payment intent.')
      return response[0]
    }
    const oldResult = dryRun(oldPayment)
    const newResult = dryRun(newPayment)
    check(rpc('getblockchaininfo').bestblockhash === tip.bestblockhash &&
      rpc('gettxout', txid, index, true)?.bestblock === tip.bestblockhash,
    'The chain or funding coin changed during the dry runs.')
    checkIsolation()

    console.log(JSON.stringify({
      signingId: current.chainId,
      height: tip.blocks,
      previous: {
        allowed: oldResult.allowed, reason: oldResult['reject-reason'], details: oldResult['reject-details'],
      },
      reset: {
        allowed: newResult.allowed, reason: newResult['reject-reason'], details: newResult['reject-details'],
      },
    }, null, 2))
    check(newResult.allowed === true && oldResult.allowed === false &&
      /signature|checksig|script.verify|script-verify|^sig-/i.test(
        [oldResult['reject-reason'], oldResult['reject-details']].join(' '),
      ),
    'Expected the reset payment to pass and the old payment to fail signature validation.')
  } finally {
    secret.fill(0)
    key?.bytes.fill(0)
    aux.fill(0)
  }
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
