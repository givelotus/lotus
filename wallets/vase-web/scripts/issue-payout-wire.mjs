import { createHash } from 'node:crypto'
import { coreHashHex } from '@givelotus/chronik-client'
import {
  LOTUS_REGTEST, decodeLotusAddress, decodeLotusTransaction, lotusTransactionIdentities,
} from '@givelotus/nakamoto/lotus'
import { capturedRegtestPaymentChain, qualifiedHostedPaymentChain } from '../src/payment-chain.js'
import { regtestProfile } from '../src/connect-check.js'

const hex = bytes => Buffer.from(bytes).toString('hex')

function keyRoot(chain, address) {
  const decoded = decodeLotusAddress(chain, address)
  if (!decoded.ok || decoded.value.type !== 1) throw new Error(`Use a native Vase ${chain.network} receiving address.`)
  return hex(decoded.value.root)
}

function decodeWire(chain, rpcHashOrder, signedHex) {
  if (typeof signedHex !== 'string' || !/^(?:[a-f0-9]{2}){1,100000}$/.test(signedHex)) {
    throw new Error('Provide a lowercase hex file containing one signed transaction.')
  }
  const bytes = Uint8Array.from(Buffer.from(signedHex, 'hex'))
  const tx = decodeLotusTransaction(chain, bytes)
  const { txid } = lotusTransactionIdentities(chain, tx)
  return {
    tx, txid: hex(txid), rpcTxid: coreHashHex(txid, rpcHashOrder),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

function inspectPayment(chain, decode, signedHex, address, amount) {
  const { tx, ...identifiers } = decode(signedHex)
  const root = keyRoot(chain, address)
  if (!tx.inputs.length || tx.inputs.some(input => input.kind !== 'spend')) {
    throw new Error('The funding transaction must spend existing coins.')
  }
  const matches = tx.outputs.filter(({ value, branches, paths, burn, tokenId, stateRoot }) =>
    value === amount && !burn && !tokenId && !stateRoot && branches.length === 1
      && paths.length === 1 && paths[0].length === 1 && paths[0][0] === 0 && hex(branches[0]) === root)
  if (matches.length !== 1) throw new Error('The payment does not identify one output for this address and amount.')
  return identifiers
}

function inspectPayout(chain, decode, signedHex, changeAddress) {
  const { tx, ...identifiers } = decode(signedHex)
  const changeRoot = keyRoot(chain, changeAddress)
  if (tx.lock.kind !== 0 || !tx.inputs.length || tx.inputs.some(input => input.kind !== 'spend')) {
    throw new Error('The payout must spend existing coins without a time lock.')
  }
  const payments = tx.outputs.map(({ value, branches, paths, burn, tokenId, stateRoot }) => {
    if (value <= 0n || burn || tokenId || stateRoot || branches.length !== 1 || paths.length !== 1
        || paths[0].length !== 1 || paths[0][0] !== 0) {
      throw new Error('Each payout output must pay a plain native address.')
    }
    return { amount: value, root: hex(branches[0]) }
  })

  return {
    ...identifiers,
    assertRecipients(addresses, amount) {
      const expected = new Map()
      for (const address of addresses) {
        const root = keyRoot(chain, address)
        if (root === changeRoot) throw new Error('The change address must differ from every recipient.')
        expected.set(root, (expected.get(root) ?? 0) + 1)
      }
      let change = false
      for (const payment of payments) {
        if (payment.root === changeRoot && !change) {
          change = true
          continue
        }
        const remaining = expected.get(payment.root)
        if (!remaining || payment.amount !== amount) throw new Error('The signed outputs differ from the approved issue preview.')
        if (remaining === 1) expected.delete(payment.root)
        else expected.set(payment.root, remaining - 1)
      }
      if (expected.size) throw new Error('The signed outputs differ from the approved issue preview.')
    },
  }
}

function payoutInspector(chain, rpcHashOrder) {
  const decode = signedHex => decodeWire(chain, rpcHashOrder, signedHex)
  return Object.freeze({
    rpcHashOrder,
    decodeIssuePayout: decode,
    inspectFirstFundsPayment: (signedHex, address, amount) => inspectPayment(chain, decode, signedHex, address, amount),
    inspectIssuePayout: (signedHex, changeAddress) => inspectPayout(chain, decode, signedHex, changeAddress),
  })
}

export function regtestPayoutInspector(capture) {
  const profile = capture?.profile ?? regtestProfile
  const chain = capture ? capturedRegtestPaymentChain(capture) : LOTUS_REGTEST
  return payoutInspector(chain, profile.rpc_genesis_byte_order)
}

export const { decodeIssuePayout, inspectFirstFundsPayment, inspectIssuePayout } = regtestPayoutInspector()

/** Inspect transaction bytes using the exact hosted profile. A node must still validate the spend. */
export function hostedPayoutInspector(id, checkpoint, profiles) {
  const { chain, profile } = qualifiedHostedPaymentChain(id, checkpoint, profiles)
  return payoutInspector(chain, profile.rpc_genesis_byte_order)
}
