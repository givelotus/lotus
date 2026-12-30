/**
 * Coins, a mempool and one block over the empty reads of `startSyntheticWalletReads`, for
 * browser tests that spend. Nothing leaves this process.
 */
import { CoreProto, LotusProto, fromHex } from '@givelotus/chronik-client';

const hex = bytes => (typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('hex'));
/** A message with every field at its default. */
const blank = message => message.decode(new Uint8Array(0));
const UNCONFIRMED = CoreProto.TxStatus?.TX_STATUS_UNCONFIRMED ?? 0;
const CONFIRMED = CoreProto.TxStatus?.TX_STATUS_CONFIRMED ?? 2;

export function fundedWalletChain({ upstream, blockId, chain, sdk }) {
  const outputs = [];
  const mined = new Set();
  const payments = [];
  const zero = new Uint8Array(32);
  const location = (txid, txIndex = 1) => ({
    blockId: fromHex(blockId), height: 1n, txIndex, txid: fromHex(txid), txhash: fromHex(txid),
  });
  const confirmed = output => output.deposit || mined.has(output.txid);
  const record = output => ({
    record: {
      txid: fromHex(output.txid), outIdx: output.outIdx, flags: 0, value: output.value,
      hasToken: false, tokenId: zero, isBurn: false, hasState: false, stateRoot: zero,
      branches: [fromHex(output.root)], paths: [{ indices: [0] }], isLegacy: false, legacyScript: new Uint8Array(0),
      ...(confirmed(output)
        ? { txStatus: CONFIRMED, creation: location(output.txid, output.maturing ? 0 : 1) }
        : { txStatus: UNCONFIRMED }),
      ...(!output.spender ? {} : mined.has(output.spender)
        ? { spend: { transaction: location(output.spender), inputIndex: 0, expired: false } }
        : { unconfirmedSpend: { txid: fromHex(output.spender), inputIndex: 0, txStatus: UNCONFIRMED } }),
    },
    matchingPositions: [0],
  });

  function broadcast(body) {
    const tx = sdk.decodeLotusTransaction(chain, Uint8Array.from(CoreProto.BroadcastTxRequest.decode(body).rawTx));
    const txid = hex(sdk.lotusTransactionIdentities(chain, tx).txid);
    const inputs = tx.inputs.map(input => outputs.find(o => o.txid === hex(input.prevTxid) && o.outIdx === input.prevIndex));
    if (inputs.some(input => !input || input.spender)) throw new Error('The payment spends an unknown or spent coin.');
    for (const input of inputs) input.spender = txid;
    tx.outputs.forEach((output, outIdx) => outputs.push({ txid, outIdx, value: output.value, root: hex(output.branches[0]) }));
    const sum = coins => coins.reduce((total, coin) => total + coin.value, 0n);
    payments.push({ txid, inputs: inputs.map(input => input.value), sent: tx.outputs[0].value, fee: sum(inputs) - sum(tx.outputs) });
    return CoreProto.BroadcastTxResponse.encode({ txid: fromHex(txid) }).finish();
  }

  return {
    payments,
    fund(root, value, { maturing = false } = {}) {
      outputs.push({ txid: (outputs.length + 1).toString(16).padStart(64, 'f'), outIdx: 0, value, root, deposit: true, maturing });
    },
    mine() { for (const { txid } of payments) mined.add(txid); },
    /** Answer one Chronik request as `{ status, bytes }`. */
    async answer(method, path, search, body) {
      if (path === '/broadcast-tx') return { status: 200, bytes: broadcast(body) };
      const known = id => payments.find(({ txid }) => txid === id || hex(fromHex(txid).toReversed()) === id);
      const status = /^\/tx\/([0-9a-f]{64})$/.exec(path);
      if (status) {
        const payment = known(status[1]);
        return payment
          ? { status: 200, bytes: CoreProto.Tx.encode({
            ...blank(CoreProto.Tx), txid: fromHex(payment.txid), txStatus: mined.has(payment.txid) ? CONFIRMED : UNCONFIRMED,
            ...(mined.has(payment.txid) ? { block: { ...blank(CoreProto.BlockMetadata), height: 1, hash: fromHex(blockId), timestamp: 0n } } : {}),
          }).finish() }
          : { status: 404, bytes: CoreProto.Error.encode({ errorCode: 'tx-not-found', msg: '404: not found' }).finish() };
      }
      const branches = /^\/branches\/(utxos|outputs)$/.test(path);
      const request = branches ? LotusProto.BranchQueryRequest.decode(body) : undefined;
      const response = await fetch(`${upstream}${path}${search}`, {
        method,
        ...(body.length ? { headers: { 'content-type': 'application/x-protobuf' } } : {}),
        // The empty fixture takes one branch at a time.
        body: request ? LotusProto.BranchQueryRequest.encode({ ...request, anyBranch: [zero], pageSize: 100 }).finish()
          : body.length ? body : undefined,
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (request && response.ok) {
        const page = LotusProto.BranchQueryResponse.decode(bytes);
        const roots = new Set(request.anyBranch.map(hex));
        const found = outputs.filter(output => roots.has(output.root));
        page.items = found.filter(confirmed).filter(o => path === '/branches/outputs' || !mined.has(o.spender)).map(record);
        page.unconfirmedItems = found.filter(output => !confirmed(output)).map(record);
        return { status: 200, bytes: LotusProto.BranchQueryResponse.encode(page).finish() };
      }
      if (path === '/status' && response.ok) {
        const node = LotusProto.LotusStatusResponse.decode(bytes);
        node.feeRate = { atomsPerKcu: 52_952n, floorAtomsPerKcu: 13_239n, height: 1n, blockId: fromHex(blockId) };
        node.dustLimitAtoms = 546n;
        return { status: 200, bytes: LotusProto.LotusStatusResponse.encode(node).finish() };
      }
      const byId = /^\/explorer\/transactions\/by-id\/([0-9a-f]{64})$/.exec(path);
      const txid = byId && known(byId[1])?.txid;
      if (mined.has(txid)) {
        const { snapshot, coverage } = LotusProto.LotusError.decode(bytes);
        return { status: 200, bytes: LotusProto.LotusTxResponse.encode({
          snapshotToken: new URLSearchParams(search).get('snapshot_token'), snapshot, coverage,
          tx: { ...blank(LotusProto.LotusTxDetail), summary: { ...blank(LotusProto.LotusTxSummary), txid: fromHex(txid), txhash: fromHex(txid), location: location(txid), status: 'confirmed', confirmations: 1n } },
        }).finish() };
      }
      return { status: response.status, bytes, type: response.headers.get('content-type') };
    },
  };
}
