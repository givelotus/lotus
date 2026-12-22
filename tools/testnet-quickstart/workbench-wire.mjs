import { parseTransaction, XPI_REGTEST } from '../../sdk/typescript/nakamoto/dist/index.js';
import * as lotus from '../../sdk/typescript/nakamoto/dist/lotus.js';
import { ChronikClient } from '../../sdk/typescript/chronik-client/dist/client.js';
import { convertBlock } from '../../sdk/typescript/chronik-client/dist/convert.js';
import { Block, TxHistoryPage } from '../../sdk/typescript/chronik-client/dist/proto/chronik.js';

const zeroHash = '00'.repeat(32);
const hex = bytes => Buffer.from(bytes).toString('hex');
export const DEFAULT_WORKBENCH_HASH_ORDER = 'reverse-native';

export function workbenchNodeHashOrder(value = process.env.LOTUS_WORKBENCH_HASH_ORDER) {
  if (value === undefined || value === '') return DEFAULT_WORKBENCH_HASH_ORDER;
  if (value === 'native' || value === 'reverse-native') return value;
  throw new Error(`Unsupported LOTUS_WORKBENCH_HASH_ORDER: ${value}`);
}

// The same conversion handles node strings and digests in either direction.
export function convertNodeHash(value, order = workbenchNodeHashOrder()) {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'hex') : Buffer.from(value);
  if (order === 'reverse-native') bytes.reverse();
  return bytes.toString('hex');
}

export function workbenchChronikClient(baseUrl, { coreHashOrder = workbenchNodeHashOrder(), fetch } = {}) {
  return new ChronikClient({ baseUrl, coreHashOrder, fetch });
}

export function wireBytes(wireHex) {
  if (typeof wireHex !== 'string' || !wireHex || wireHex.length % 2 || /[^0-9a-f]/i.test(wireHex)) {
    throw new Error('Expected complete hexadecimal wire bytes');
  }
  return Uint8Array.from(Buffer.from(wireHex, 'hex'));
}

export function inspectBlockHeader(wireHex) {
  try {
    const bytes = wireBytes(wireHex);
    const header = lotus.decodeLotusBlockHeader(bytes);
    return {
      raw_hex: wireHex,
      byte_length: bytes.length,
      prev_block_hash_display: convertNodeHash(header.prevId),
      prev_id_wire: hex(header.prevId),
      bits_u32: String(header.bits),
      bits_hex: header.bits.toString(16).padStart(8, '0'),
      time: String(header.time),
      nonce: String(header.nonce),
      version: String(header.version),
      size: String(header.size),
      height: String(header.height),
      tx_root_display: convertNodeHash(header.txRoot),
      tx_root_wire: hex(header.txRoot),
      state_root_display: convertNodeHash(header.stateRoot),
      state_root_wire: hex(header.stateRoot),
    };
  } catch {
    return null;
  }
}

function outputRecord(output) {
  return {
    flags: String(lotus.lotusOutputFlags(output)),
    value: String(output.value),
    has_token: output.tokenId !== undefined,
    token_id: output.tokenId ? hex(output.tokenId) : zeroHash,
    is_burn: Boolean(output.burn),
    has_state: output.stateRoot !== undefined,
    state_root: output.stateRoot ? hex(output.stateRoot) : zeroHash,
    branches: output.branches.map(hex),
    paths: output.paths.map(path => path.map(String)),
  };
}

export function inspectNativeOutput(wireHex) {
  try {
    const bytes = wireBytes(wireHex);
    // An RPC script view may prefix the native output with OP_RETURN.
    const output = lotus.decodeLotusOutput(bytes[0] === 0x6a ? bytes.subarray(1) : bytes);
    return outputRecord(output);
  } catch {
    return null;
  }
}

function rangeRecord({ offset, length }) {
  return { offset: String(offset), length: String(length) };
}

function witnessRecord(witness, ranges, index) {
  return {
    witness_index: String(index),
    script: rangeRecord(ranges.script),
    script_hex: hex(witness.script),
    siblings: {
      count: String(witness.siblings.length),
      table_ref: rangeRecord(ranges.siblings),
      inline: witness.siblings.map(hex),
    },
    arguments: {
      count: String(witness.arguments.length),
      table_ref: rangeRecord(ranges.arguments),
      inline: ranges.argumentItems.map(rangeRecord),
      hex_values: witness.arguments.map(hex),
    },
  };
}

function inputRecord(input, ranges, index) {
  const mint = input.kind === 'mint';
  const prevTxid = mint ? input.tokenId : input.prevTxid;
  const proofs = input.kind === 'spend' ? input.witnesses : mint ? [input.witness] : [];
  const witnesses = proofs.map((proof, i) => witnessRecord(proof, ranges.witnesses[i], i));
  return {
    input_index: String(index),
    flags: String(lotus.LOTUS_INPUT_FLAGS[input.kind]),
    kind: input.kind,
    prev_txid_wire: hex(prevTxid),
    prev_txid_display: convertNodeHash(prevTxid),
    prev_index: String(mint ? 0 : input.prevIndex),
    sequence: String(input.sequence ?? lotus.LOTUS_SEQUENCE_FINAL),
    path_index: input.kind === 'spend' ? String(input.pathIndex) : null,
    witness_count: String(witnesses.length),
    coinbase_data: ranges.coinbaseData
      ? { present: true, wire_ref: rangeRecord(ranges.coinbaseData), hex: hex(input.data) }
      : { present: false, wire_ref: null, hex: null },
    witnesses,
  };
}

export function inspectNativeTransaction(wireHex) {
  try {
    const bytes = wireBytes(wireHex);
    const { transaction, inputRanges } = lotus.decodeLotusTransactionWithRanges(lotus.LOTUS_REGTEST, bytes);
    return {
      is_v7: true,
      version: String(lotus.LOTUS_REGTEST.transactionVersion),
      lock: String((transaction.lock.value << 8n) | BigInt(transaction.lock.kind)),
      wire_size: String(bytes.length),
      inputs: transaction.inputs.map((input, i) => inputRecord(input, inputRanges[i], i)),
      outputs: transaction.outputs.map((output, i) => ({ out_idx: String(i), ...outputRecord(output) })),
    };
  } catch {
    return null;
  }
}

export function transactionOutputAtoms(wireHex, native = inspectNativeTransaction(wireHex)) {
  if (native) return native.outputs.map(output => BigInt(output.value));
  if (!wireHex) return null;
  const parsed = parseTransaction(wireBytes(wireHex), XPI_REGTEST);
  return parsed.ok && parsed.value.version !== lotus.LOTUS_REGTEST.transactionVersion
    ? parsed.value.outputs.map(output => output.value)
    : null;
}

/** Derive native totals when the index page resolves every input in the requested block. */
export function inspectNativeBlockTotals(
  response,
  { blockId, height, transactions },
  order = workbenchNodeHashOrder(),
) {
  if (response?.status !== 200 || transactions.length === 0) return null;
  let page;
  try {
    page = TxHistoryPage.decode(response.buffer);
  } catch {
    return null;
  }
  if (page.numPages !== 1 || page.numTxs !== transactions.length || page.txs.length !== transactions.length) {
    return null;
  }
  const indexedTransactions = new Map(page.txs.map(tx => [hex(tx.txid), tx]));
  const totals = { spent_atoms: 0n, reward_atoms: 0n, sent_atoms: 0n, burned_atoms: 0n };
  for (const tx of transactions) {
    const txid = convertNodeHash(tx.txid, order);
    const indexed = indexedTransactions.get(txid);
    const native = tx.v7Details;
    if (!indexed?.block || indexed.block.height !== height || hex(indexed.block.hash) !== blockId || !native ||
      tx.isCoinbase !== (native.inputs[0]?.kind === 'coinbase')) return null;
    indexedTransactions.delete(txid);

    if (!tx.isCoinbase) {
      if (indexed.inputs.length !== native.inputs.length) return null;
      for (const [i, input] of native.inputs.entries()) {
        const coin = indexed.inputs[i];
        const isMint = input.kind === 'mint';
        if (!coin.prevOut || hex(coin.prevOut.txid) !== input.prev_txid_wire ||
          String(coin.prevOut.outIdx) !== input.prev_index || Boolean(coin.isMint) !== isMint) return null;
        if (isMint) {
          if (coin.sats !== 0n || coin.outputScript.length !== 0 || coin.isLegacy || coin.token) return null;
          continue;
        }
        if (coin.isLegacy) {
          if (coin.sats < 0n || coin.sats > lotus.LOTUS_MAX_MONEY) return null;
          totals.spent_atoms += coin.sats;
          continue;
        }
        const output = inspectNativeOutput(hex(coin.outputScript));
        if (!output) return null;
        if (output.has_token) {
          if (coin.sats !== 0n || coin.token?.tokenId !== convertNodeHash(output.token_id, order) ||
            coin.token.atoms !== BigInt(output.value)) return null;
        } else {
          if (coin.token || coin.sats !== BigInt(output.value)) return null;
          totals.spent_atoms += coin.sats;
        }
      }
    }

    for (const output of native.outputs) {
      if (output.has_token) continue;
      const atoms = BigInt(output.value);
      totals[tx.isCoinbase ? 'reward_atoms' : 'sent_atoms'] += atoms;
      if (output.is_burn) totals.burned_atoms += atoms;
    }
  }
  return Object.fromEntries(Object.entries(totals).map(([name, atoms]) => [name, atoms.toString()]));
}

export function inspectBlockTotals(response, { blockId, height }) {
  if (response?.status !== 200) return null;
  try {
    const { blockInfo } = convertBlock(Block.decode(response.buffer), hex);
    if (blockInfo.hash !== blockId || String(blockInfo.height) !== String(height)) return null;
    return {
      spent_atoms: blockInfo.sumInputSats.toString(),
      reward_atoms: blockInfo.sumCoinbaseOutputSats.toString(),
      sent_atoms: blockInfo.sumNormalOutputSats.toString(),
      burned_atoms: blockInfo.sumBurnedSats.toString(),
    };
  } catch {
    return null;
  }
}
