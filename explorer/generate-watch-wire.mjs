import {readFile, writeFile} from 'node:fs/promises';

const schema = await readFile(process.argv[2] ?? new URL('../sdk/typescript/chronik-client/proto/chronik.proto', import.meta.url), 'utf8');
const wanted = {
  WsSub: ['blocks', 'script', 'txid', 'txs'],
  WsSubScript: ['script_type', 'payload'],
  WsSubTxId: ['txid'],
  WsMsg: ['block', 'tx'],
  MsgBlock: ['msg_type', 'block_hash', 'block_height', 'block_timestamp'],
  MsgTx: ['msg_type', 'txid', 'tx_status'],
  BlockMsgType: ['BLK_CONNECTED', 'BLK_DISCONNECTED', 'BLK_INVALIDATED'],
  TxMsgType: ['TX_ADDED_TO_MEMPOOL', 'TX_REMOVED_FROM_MEMPOOL', 'TX_CONFIRMED', 'TX_INVALIDATED', 'TX_STATUS_CHANGED'],
  TxStatus: ['TX_STATUS_UNCONFIRMED', 'TX_STATUS_FROZEN'],
};
const fields = Object.fromEntries(Object.entries(wanted).map(([type, names]) => {
  const block = new RegExp('^(?:message|enum) ' + type + ' {([\\s\\S]*?)^}', 'm').exec(schema)?.[1];
  if (!block) throw new Error('Missing Chronik declaration ' + type);
  return [type, Object.fromEntries(names.map(name => {
    const value = new RegExp('^\\s*(?:\\w+ )?' + name + ' = ([0-9]+);', 'm').exec(block)?.[1];
    if (value === undefined) throw new Error('Missing Chronik field ' + type + '.' + name);
    return [name, Number(value)];
  }))];
}));

await writeFile(new URL('./watch-wire.generated.mjs', import.meta.url),
  '// Generated from Chronik chronik.proto by generate-watch-wire.mjs.\nexport const watchWire = ' +
  JSON.stringify(fields, null, 2) + ';\n');
