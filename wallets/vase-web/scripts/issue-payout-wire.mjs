import { createHash } from 'node:crypto'
import {
  LOTUS_V2_REGTEST, decodeLotusV2Address, decodeLotusV2Transaction, lotusV2TransactionIdentities,
} from '@frank/nakamoto/lotus-v2'

const hex = bytes => Buffer.from(bytes).toString('hex')

function keyRoot(address) {
  const decoded = decodeLotusV2Address(LOTUS_V2_REGTEST, address)
  if (!decoded.ok || decoded.value.type !== 1) throw new Error('Use a native Vase regtest receiving address.')
  return hex(decoded.value.root)
}

export function decodeIssuePayout(signedHex) {
  if (typeof signedHex !== 'string' || !/^(?:[a-f0-9]{2}){1,100000}$/.test(signedHex)) {
    throw new Error('Provide a lowercase hex file containing one signed transaction.')
  }
  const bytes = Uint8Array.from(Buffer.from(signedHex, 'hex'))
  const tx = decodeLotusV2Transaction(LOTUS_V2_REGTEST, bytes)
  const { txid } = lotusV2TransactionIdentities(LOTUS_V2_REGTEST, tx)
  return {
    tx, txid: hex(txid), rpcTxid: hex(Uint8Array.from(txid).reverse()),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

export function inspectFirstFundsPayment(signedHex, address, amount) {
  const { tx, ...identifiers } = decodeIssuePayout(signedHex)
  const root = keyRoot(address)
  if (!tx.inputs.length || tx.inputs.some(input => input.kind !== 'spend')) {
    throw new Error('The funding transaction must spend existing coins.')
  }
  const matches = tx.outputs.filter(({ value, branches, paths, burn, tokenId, stateRoot }) =>
    value === amount && !burn && !tokenId && !stateRoot && branches.length === 1
      && paths.length === 1 && paths[0].length === 1 && paths[0][0] === 0 && hex(branches[0]) === root)
  if (matches.length !== 1) throw new Error('The payment does not identify one output for this address and amount.')
  return identifiers
}

export function inspectIssuePayout(signedHex, changeAddress) {
  const { tx, ...identifiers } = decodeIssuePayout(signedHex)
  const changeRoot = keyRoot(changeAddress)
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
      for (const root of addresses.map(keyRoot)) {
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
