import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { convertNodeHash } from './workbench-wire.mjs';
import { fileURLToPath } from 'node:url';
import { encodeLotusError, encodeLotusStatusResponse } from '../../explorer/chronik-proto.mjs';
import { Block, BlockInfo, BlockMetadata, BroadcastTxRequest, BroadcastTxResponse, Tx, TxHistoryPage, TxInput, TxMsgType, TxStatus, WsMsg, WsSub } from '../../sdk/typescript/chronik-client/dist/proto/chronik.js';
import { LotusStatusResponse } from '../../sdk/typescript/chronik-client/dist/proto/lotus_index.js';
import { LOTUS_NO_LOCK, LOTUS_REGTEST, LOTUS_SEQUENCE_FINAL, decodeLotusAddress, decodeLotusTransaction, encodeLotusKeyhashAddress, encodeLotusTransaction, lotusTransactionIdentities, parseLotusXpiToAtoms } from '../../sdk/typescript/nakamoto/dist/lotus.js';
import { chainDiscovery } from '../../wallets/node-pwa/test/helpers/chain-discovery.mjs';

async function listen(t, handler, onUpgrade) {
  const server = http.createServer(handler);
  const sockets = new Set();
  if (onUpgrade) server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    onUpgrade(req, socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return server.address().port;
}

function chronikUpgrade(req, socket, subscribed) {
  assert.equal(req.url, '/ws');
  const accept = createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  let buffered = Buffer.alloc(0);
  socket.on('data', chunk => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 6) {
      const [opcode, size] = [buffered[0] & 15, buffered[1] & 127];
      assert.ok(size < 126 && (buffered[1] & 128), 'expected a short masked client frame');
      if (buffered.length < 6 + size) return;
      const frame = Buffer.from(buffered.subarray(6, 6 + size));
      for (let i = 0; i < size; i++) frame[i] ^= buffered[2 + (i % 4)];
      buffered = buffered.subarray(6 + size);
      if (opcode === 8) {
        socket.end(Buffer.concat([Buffer.of(0x88, size), frame]));
        return;
      }
      assert.equal(opcode, 2);
      subscribed.emit('watch', WsSub.decode(frame), socket);
    }
  });
}

function writeChronikTxEvent(socket, txid, msgType, txStatus = TxStatus.TX_STATUS_UNCONFIRMED) {
  const payload = WsMsg.encode({ tx: { txid: Buffer.from(txid, 'hex'), msgType, txStatus } }).finish();
  assert.ok(payload.length < 126);
  socket.write(Buffer.concat([Buffer.of(0x82, payload.length), payload]));
}

function watchEvents(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  return {
    close: () => reader.cancel(),
    async next() {
      for (;;) {
        const end = buffered.indexOf('\n\n');
        if (end >= 0) {
          const frame = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          const event = /^event: (\w+)\ndata: (.+)$/.exec(frame);
          if (event) return { event: event[1], ...JSON.parse(event[2]) };
        } else {
          const { value, done } = await reader.read();
          if (done) return null;
          buffered += decoder.decode(value, { stream: true });
        }
      }
    },
  };
}

async function startWorkbench(t, node, env = {}) {
  const script = fileURLToPath(new URL('./workbench-server.mjs', import.meta.url));
  const nodes = [{ name: 'Test wallet', wallet: 'demo', ...node }];
  const child = spawn(process.execPath, [script, '--port', '0', '--bind', '127.0.0.1', '--nodes-json', JSON.stringify(nodes)], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exit;
  });
  const stdout = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(stdout, 'line'),
    exit.then(([code]) => { throw new Error(`Workbench exited with code ${code}`); }),
  ]);
  const baseUrl = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(baseUrl, line);
  return baseUrl;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  return JSON.parse(await readBody(req));
}

test('overview shows the published treasury and staking shares in exact atoms', async (t) => {
  const hash = '01'.repeat(32);
  const coinbase = 36_028_797_018_963_975n;
  const first = 9_007_199_254_740_993n;
  const second = 1n;
  const stake = 9_007_199_254_740_993n;
  const stakingScript = '4e';
  const treasuryRewards = [{ script: '51', amount: String(first) }, { script: '52', amount: String(second) }];
  let stakingFields = '';
  const rpcPort = await listen(t, async (req, res) => {
    const { method, params } = await readJsonBody(req);
    if (method === 'getblocktemplate') {
      const treasury = `[{"script":"51","amount":${first}},{"script":"52","amount":${second}}]`;
      res.end(`{"result":{"height":1,"coinbasevalue":${coinbase},"treasuryrewards":${treasury}${stakingFields}}}`);
      return;
    }
    const result = {
      getblockchaininfo: { chain: 'regtest', blocks: 0, bestblockhash: hash },
      getmempoolinfo: {}, getrawmempool: {}, getchaintips: [], getconnectioncount: 0,
      getbalance: 0, getwalletinfo: { balance: 0 }, getblockhash: hash,
      getblockheader: params[1] ? {} : '00'.repeat(134),
    }[method];
    res.end(JSON.stringify({ result }));
  });
  const chronikPort = await listen(t, (_, res) => res.writeHead(404).end());
  const baseUrl = await startWorkbench(t, { rpcPort, chronikPort });
  for (const [fields, expectedStake] of [
    ['', 0n],
    [` ,"coinbasetxn":{"stakingrewards":{"payoutscript":{"hex":"${stakingScript}"},"minimumvalue":${stake}}}`, stake],
    [` ,"stakingrewards":{"script":"${stakingScript}","amount":${stake}}`, stake],
  ]) {
    stakingFields = fields;
    const response = await fetch(new URL('api/overview', baseUrl));
    assert.equal(response.status, 200);
    const { template } = await response.json();
    assert.deepEqual(template.coinbaseSplit, {
      totalCoinbaseSats: String(coinbase),
      treasurySats: String(first + second),
      stakingRewardSats: String(expectedStake),
      minerNetSats: String(coinbase - first - second - expectedStake),
      treasuryRewards,
    });
    assert.equal(Object.hasOwn(template, 'coinbasetxn'), false);
  }
});

test('workbench forwards exact payment amounts to the wallet', { timeout: 10_000 }, async (t) => {
  const requests = [];
  const rpcPort = await listen(t, async (req, res) => {
    const rpc = await readJsonBody(req);
    requests.push({ ...rpc, route: req.url });
    res.end(JSON.stringify({ result: rpc.method === 'getnewaddress' ? 'native-demo-address' : 'a'.repeat(64) }));
  });
  const baseUrl = await startWorkbench(t, { rpcPort });

  const exactAmount = '4.5678910000000001';
  const post = (amountField) => fetch(new URL('api/send-tx', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: `{"address":"recipient"${amountField}}`,
  });
  for (const [amountField, expected] of [
    [`,"amount":${exactAmount}`, exactAmount],
    [',"amount":" 4.567891 "', '4.567891'],
    [',"amount":0', '0'],
    ['', '25'],
  ]) {
    const response = await post(amountField);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).amountXpi, expected);
    assert.equal(requests.at(-1).method, 'sendtoaddress');
    assert.deepEqual(requests.at(-1).params, ['recipient', expected]);
  }
  assert.equal((await post(',"amount":true')).status, 500);
  assert.equal(requests.length, 4);

  const automatic = await fetch(new URL('api/send-tx', baseUrl), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: '4.567891' }),
  });
  assert.equal(automatic.status, 200);
  assert.equal((await automatic.json()).recipient, 'native-demo-address');
  assert.deepEqual(requests.slice(-2).map(({ method, params, route }) => ({ method, params, route })), [
    { method: 'getnewaddress', params: ['', 'native'], route: '/wallet/demo' },
    { method: 'sendtoaddress', params: ['native-demo-address', '4.567891'], route: '/wallet/demo' },
  ]);
});

test('workbench shows payment status and hides a funding coin spent in the mempool', { timeout: 10_000 }, async (t) => {
  const fundingId = 'ab'.repeat(31) + '01';
  const paymentId = 'cd'.repeat(31) + '02';
  let paymentStatus;
  const rpcPort = await listen(t, async (req, res) => {
    const { method, params } = await readJsonBody(req);
    const [id, vout, includeMempool] = params;
    let result = null;
    switch (method) {
      case 'getrawtransaction':
        result = { txid: id, vout: [] };
        break;
      case 'getmempoolentry':
        if (id === paymentId && paymentStatus !== TxStatus.TX_STATUS_CONFIRMED) result = {};
        break;
      case 'gettxout':
        if (vout === 0 && (id === paymentId || paymentStatus === undefined || !includeMempool)) {
          result = { value: 10, scriptPubKey: {} };
        }
        break;
    }
    res.end(JSON.stringify({ result }));
  });
  const chronikPort = await listen(t, (req, res) => {
    const id = req.url.slice('/tx/'.length);
    if (id !== fundingId && id !== paymentId) {
      res.writeHead(404).end();
      return;
    }
    // An old Chronik reply with a block and no status still means confirmed.
    const txStatus = id === fundingId ? TxStatus.TX_STATUS_UNCONFIRMED : paymentStatus;
    const block = id === fundingId || txStatus === TxStatus.TX_STATUS_CONFIRMED
      ? { ...BlockMetadata.decode(new Uint8Array()), height: 42, hash: Buffer.alloc(32, 1) }
      : undefined;
    const tx = { ...Tx.decode(new Uint8Array()), txid: Buffer.from(convertNodeHash(id), 'hex'), txStatus, block };
    res.end(Buffer.from(Tx.encode(tx).finish()));
  });
  const baseUrl = await startWorkbench(t, { rpcPort, chronikPort });
  const read = async path => {
    const response = await fetch(new URL(path, baseUrl));
    assert.equal(response.status, 200);
    return response.json();
  };
  const fundingPath = `api/utxo/${fundingId}/0`;
  const funding = await read(fundingPath);
  assert.equal(funding.txStatus, 'confirmed');
  assert.equal(funding.unspent, true);
  for (const [status, label] of [
    [TxStatus.TX_STATUS_UNCONFIRMED, 'unconfirmed'],
    [TxStatus.TX_STATUS_FROZEN, 'frozen'],
    [TxStatus.TX_STATUS_CONFIRMED, 'confirmed'],
  ]) {
    paymentStatus = status;
    const payment = await read(`api/tx/${paymentId}`);
    assert.equal(payment.txStatus, label);
    assert.equal(payment.inMempool, label !== 'confirmed');
    assert.ok(payment.chronik.protobufBytes > 0);
    const incoming = await read(`api/utxo/${paymentId}/0`);
    assert.equal(incoming.txStatus, label);
    assert.equal(incoming.unspent, true);
    const spent = await read(fundingPath);
    assert.equal(spent.txStatus, 'confirmed');
    assert.equal(spent.unspent, false);
  }
});

test('the live inspector relays status in wire order and qualifies again after disconnecting', { timeout: 10_000 }, async (t) => {
  const paymentId = 'cd'.repeat(31) + '01';
  const nextId = 'ef'.repeat(31) + '02';
  const genesis = 'ab'.repeat(31) + '03';
  const discovery = chainDiscovery({ native: true, reset: true, genesis });
  const { chainid } = discovery.chain;
  const subscribed = new EventEmitter();
  let upstreamWatches = 0;
  let bindingReads = 0;
  let txReads = 0;
  let indexedGenesis = convertNodeHash(genesis);
  const rpcPort = await listen(t, async (req, res) => {
    const { method } = await readJsonBody(req);
    assert.ok(method === 'getchainconfig' || method === 'getblockhash');
    res.end(JSON.stringify({ result: method === 'getchainconfig' ? discovery : genesis }));
  });
  const chronikPort = await listen(t, (req, res) => {
    if (req.url !== '/status') {
      txReads++;
      res.writeHead(404).end();
      return;
    }
    bindingReads++;
    res.setHeader('Content-Type', 'application/x-protobuf');
    res.end(LotusStatusResponse.encode({
      ...LotusStatusResponse.decode(new Uint8Array()),
      ready: true,
      binding: {
        chainId: Buffer.from(chainid, 'hex'),
        genesis: Buffer.from(indexedGenesis, 'hex'),
        profileId: Buffer.alloc(32, 4),
      },
    }).finish());
  }, (req, socket) => {
    upstreamWatches++;
    chronikUpgrade(req, socket, subscribed);
  });
  const baseUrl = await startWorkbench(t, { rpcPort, chronikPort });
  const url = id => new URL(`api/v1/workbench/transactions/${id}/events`, baseUrl);
  const denied = await fetch(url(paymentId), { headers: { origin: 'https://other.invalid' } });
  assert.equal(denied.status, 403);
  assert.equal(upstreamWatches, 0);

  async function open(id) {
    const observed = once(subscribed, 'watch');
    const response = await fetch(url(id));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const events = watchEvents(response);
    const [sub, socket] = await observed;
    assert.equal(sub.txid.txid, id);
    assert.deepEqual(await events.next(), { event: 'reload' });
    return { socket, events };
  }

  const first = await open(paymentId);
  const changed = TxMsgType.TX_STATUS_CHANGED;
  const { TX_STATUS_FROZEN: frozen, TX_STATUS_UNCONFIRMED: unconfirmed } = TxStatus;
  writeChronikTxEvent(first.socket, convertNodeHash(nextId), changed, frozen);
  writeChronikTxEvent(first.socket, convertNodeHash(paymentId), changed, frozen);
  assert.deepEqual(await first.events.next(), { event: 'status', txStatus: 'frozen' });
  writeChronikTxEvent(first.socket, convertNodeHash(paymentId), 113, frozen);
  writeChronikTxEvent(first.socket, convertNodeHash(paymentId), changed, unconfirmed);
  assert.deepEqual(await first.events.next(), { event: 'status', txStatus: 'unconfirmed' });
  writeChronikTxEvent(first.socket, convertNodeHash(paymentId), changed, frozen);
  writeChronikTxEvent(first.socket, convertNodeHash(paymentId), TxMsgType.TX_CONFIRMED);
  assert.deepEqual(await first.events.next(), { event: 'status', txStatus: 'frozen' });
  assert.deepEqual(await first.events.next(), { event: 'status', txStatus: 'confirmed' });
  assert.deepEqual(await first.events.next(), { event: 'reload' });
  assert.equal(txReads, 0);
  first.socket.destroy();
  assert.equal(await first.events.next(), null);

  indexedGenesis = '99'.repeat(32);
  const invalid = watchEvents(await fetch(url(paymentId)));
  assert.equal(await invalid.next(), null);
  assert.equal(upstreamWatches, 1);
  indexedGenesis = convertNodeHash(genesis);
  const reconnected = await open(paymentId);
  const closed = once(reconnected.socket, 'close');
  await reconnected.events.close();
  await closed;
  const other = await open(nextId);
  await other.events.close();
  assert.equal(upstreamWatches, 3);
  assert.equal(bindingReads, 4);
});

test('workbench distinguishes a refused wallet payment from a missing record', { timeout: 10_000 }, async (t) => {
  let refusal;
  const requests = [];
  const rpcPort = await listen(t, async (req, res) => {
    const { method } = await readJsonBody(req);
    requests.push(method);
    const error = method === 'sendtoaddress' ? refusal : { code: -5, message: 'Block not found' };
    res.end(JSON.stringify({ error }));
  });
  const baseUrl = await startWorkbench(t, { rpcPort });

  for (const error of [
    { code: -3, message: 'Invalid amount' },
    { code: -5, message: 'This address uses an inherited form' },
    { code: -6, message: 'Insufficient funds' },
    { code: -8, message: 'Invalid parameter' },
    { code: -26, message: 'Indexed fee is too low' },
  ]) {
    refusal = error;
    const response = await fetch(new URL('api/send-tx', baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: 'recipient', amount: '1' }),
    });
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { ok: false, error: error.message, rpcCode: error.code });
  }
  assert.deepEqual(requests, Array(5).fill('sendtoaddress'));

  const missing = await fetch(new URL('api/block/' + 'ff'.repeat(32), baseUrl));
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { ok: false, error: { code: 'not_found', message: 'Block not found' } });
});

function readFeeVectors() {
  const fixture = JSON.parse(readFileSync(new URL(
    '../lotus-v2-reference/vectors/fee_vectors.json', import.meta.url,
  ), 'utf8'));
  assert.equal(fixture.schema, 'lotus/fee-vectors/11');
  return fixture;
}

test('workbench can read confirmed token transactions when the verbose block fee fails', { timeout: 10_000 }, async (t) => {
  const vectors = readFeeVectors();
  const mint = vectors.vectors.find(vector => vector.name === 'token-mint');
  assert.ok(mint);
  const txid = convertNodeHash(mint.txid);
  const blockHash = '12' + 'ab'.repeat(30) + '34';
  const coinbaseId = 'ef'.repeat(31) + '01';
  const coinbaseValue = (1n << 53n) + 1n;
  const coinbaseWire = encodeLotusTransaction(LOTUS_REGTEST, {
    lock: LOTUS_NO_LOCK,
    inputs: [{ kind: 'coinbase', prevTxid: new Uint8Array(32).fill(1), prevIndex: 117, sequence: LOTUS_SEQUENCE_FINAL }],
    outputs: [{ value: coinbaseValue, branches: [new Uint8Array(32).fill(2)], paths: [[0]] }],
  });
  const block = { hash: blockHash, height: 117, nTx: 2, confirmations: 1 };
  const coinbase = { txid: coinbaseId, blockhash: blockHash, version: 7, hex: Buffer.from(coinbaseWire).toString('hex') };
  const token = { txid, blockhash: blockHash, version: 7, hex: mint.transaction_hex, vout: [{ n: 0 }] };
  let verboseError = { code: -1, message: 'Internal bug detected: "MoneyRange(fee)"\nsrc/core_write.cpp:320 (TxToUniv)' };
  let indexedToken = token;
  const calls = [];
  const rpcPort = await listen(t, async (req, res) => {
    const { method, params } = await readJsonBody(req);
    calls.push({ method, params });
    let result;
    if (method === 'getblockhash') result = blockHash;
    if (method === 'getblockheader') result = '00'.repeat(134);
    if (method === 'getblock' && params[1] === 1) result = { ...block, tx: [coinbaseId, txid] };
    if (method === 'getblock' && params[1] === 2) {
      if (verboseError) return res.end(JSON.stringify({ error: verboseError }));
      result = { ...block, tx: [coinbase, { ...token, fee: 27334 }] };
    }
    if (method === 'getrawtransaction') result = params[0] === coinbaseId ? coinbase : indexedToken;
    res.end(JSON.stringify({ result }));
  });
  const { totals } = JSON.parse(readFileSync(new URL(
    '../../sdk/fixtures/chronik-block-totals.json', import.meta.url,
  ), 'utf8'));
  const blockInfo = {
    ...BlockInfo.decode(new Uint8Array()),
    hash: Buffer.from(convertNodeHash(blockHash), 'hex'),
    height: block.height,
    sumInputSats: totals.spent_atoms,
    sumCoinbaseOutputSats: totals.reward_atoms,
    sumNormalOutputSats: totals.sent_atoms,
    sumBurnedSats: totals.burned_atoms,
  };
  let indexedBlock = blockInfo;
  let transactionPage;
  const chronikPort = await listen(t, (req, res) => {
    if (req.url === '/block-txs/' + blockHash && transactionPage) {
      res.setHeader('Content-Type', 'application/x-protobuf');
      return res.end(TxHistoryPage.encode(transactionPage).finish());
    }
    if (req.url !== '/block/' + blockHash) return res.writeHead(404).end();
    res.setHeader('Content-Type', 'application/x-protobuf');
    res.end(Block.encode({ blockInfo: indexedBlock }).finish());
  });
  const baseUrl = await startWorkbench(t, { rpcPort, chronikPort });
  const read = () => fetch(new URL('api/block/117', baseUrl));

  let response = await read();
  assert.equal(response.status, 200);
  let details = await response.json();
  assert.deepEqual(details.transactions.map(tx => tx.txid), [coinbaseId, txid]);
  assert.equal(details.transactions[1].raw.hex, mint.transaction_hex);
  assert.ok(details.transactions[1].v7Details.inputs.some(input => input.kind === 'mint'));
  assert.equal(Object.hasOwn(details.transactions[1], 'fee'), false);
  assert.deepEqual(calls.filter(call => call.method === 'getrawtransaction').map(call => call.params), [
    [coinbaseId, true, blockHash], [txid, true, blockHash],
  ]);

  indexedToken = { ...token, blockhash: 'ba'.repeat(32) };
  response = await read();
  assert.equal(response.status, 500);
  assert.match(await response.text(), /Unexpected transaction in block lookup/);

  calls.length = 0;
  verboseError = { code: -1, message: 'Other node read failure' };
  response = await read();
  assert.equal(response.status, 500);
  assert.match(await response.text(), /Other node read failure/);
  assert.equal(calls.some(call => call.method === 'getrawtransaction'), false);

  calls.length = 0;
  verboseError = null;
  response = await read();
  assert.equal(response.status, 200);
  details = await response.json();
  assert.equal(details.transactions[1].fee, 27334);
  assert.equal(calls.some(call => call.method === 'getrawtransaction'), false);

  for (const patch of [{ hash: Buffer.alloc(32, 0xcd) }, { height: block.height + 1 }]) {
    indexedBlock = { ...blockInfo, ...patch };
    const response = await read();
    assert.equal(response.status, 200);
    const { block: wrong } = await response.json();
    assert.equal(wrong.totals, undefined);
    assert.equal(wrong.totals_note, undefined);
  }
  assert.deepEqual(details.block.totals, totals);
  assert.match(details.block.totals_note, /XPI atoms and token units/);

  indexedBlock = blockInfo;
  const [spent, minted] = mint.spent_coins;
  const metadata = { ...BlockMetadata.decode(new Uint8Array()), hash: blockInfo.hash, height: block.height };
  const emptyTx = Tx.decode(new Uint8Array());
  const emptyInput = TxInput.decode(new Uint8Array());
  const inputs = [
    {
      ...emptyInput,
      prevOut: { txid: Buffer.from(spent.outpoint_txid, 'hex'), outIdx: spent.outpoint_index },
      outputScript: Buffer.from(spent.coin_output_hex, 'hex'),
      sats: BigInt(spent.value),
    },
    {
      ...emptyInput,
      prevOut: { txid: Buffer.from(minted.token_id, 'hex'), outIdx: 0 },
      isMint: true,
    },
  ];
  const indexedMint = { ...emptyTx, txid: Buffer.from(mint.txid, 'hex'), block: metadata, inputs };
  transactionPage = {
    numTxs: 2, numPages: 1,
    txs: [indexedMint, { ...emptyTx, txid: Buffer.from(convertNodeHash(coinbaseId), 'hex'), block: metadata }],
  };
  let qualified = (await (await read()).json()).block;
  const amountOut = BigInt(spent.value) - BigInt(mint.fee_paid_atoms);
  assert.deepEqual(qualified.totals, {
    spent_atoms: spent.value,
    reward_atoms: coinbaseValue.toString(),
    sent_atoms: amountOut.toString(),
    burned_atoms: '0',
  });
  assert.equal(qualified.totals_note, undefined);
  for (const replacement of [
    { ...transactionPage, numPages: 2 },
    { ...transactionPage, txs: [{ ...indexedMint, block: { ...metadata, height: 118 } }, transactionPage.txs[1]] },
    { ...transactionPage, txs: [{ ...indexedMint, inputs: [inputs[0]] }, transactionPage.txs[1]] },
    { ...transactionPage, txs: [{ ...indexedMint, inputs: [inputs[1], inputs[0]] }, transactionPage.txs[1]] },
    { ...transactionPage, txs: [{ ...indexedMint, inputs: [{ ...inputs[0], outputScript: new Uint8Array() }, inputs[1]] }, transactionPage.txs[1]] },
    { ...transactionPage, txs: [{ ...indexedMint, inputs: [{ ...inputs[0], prevOut: { ...inputs[0].prevOut, outIdx: 1 } }, inputs[1]] }, transactionPage.txs[1]] },
    { ...transactionPage, txs: [{ ...indexedMint, inputs: [inputs[0], { ...inputs[1], sats: 1n }] }, transactionPage.txs[1]] },
  ]) {
    transactionPage = replacement;
    qualified = (await (await read()).json()).block;
    assert.deepEqual(qualified.totals, totals);
    assert.match(qualified.totals_note, /XPI atoms and token units/);
  }
});

test('contract demo checks the regtest identity, quote and commitment rules before wallet calls', { timeout: 10_000 }, async (t) => {
  const genesis = '01' + 'ab'.repeat(30) + '02';
  const chainId = '23'.repeat(32);
  const discoveryFor = (reset) => {
    const info = chainDiscovery({ native: true, reset, genesis });
    info.chain.chainid = info.mining.pow.chainid = chainId;
    return info;
  };
  let discovery = discoveryFor(false);
  const vectors = readFeeVectors();
  const quote = vectors.rate_vectors.find((row) => row.name === 'regtest-launch-genesis');
  const bytes = hex => Buffer.from(hex, 'hex');
  const ready = {
    ready: true,
    reason: 'ready',
    serviceEpoch: bytes('45'.repeat(16)),
    binding: { chainId: bytes(chainId), genesis: bytes(convertNodeHash(genesis)), profileId: bytes('34'.repeat(32)) },
    authoritativeAnchor: { blockId: bytes(convertNodeHash(genesis)), height: 0n },
    feeRate: { atomsPerKcu: BigInt(quote.rate_per_kcu), floorAtomsPerKcu: BigInt(quote.floor_rate_per_kcu), height: 0n, blockId: bytes(convertNodeHash(genesis)) },
    dustLimitAtoms: BigInt(quote.dust_limit_atoms),
  };
  let status = ready;
  let rpcGenesis = genesis;
  const walletMethods = [];
  const fundingAddresses = [];
  const changeAddress = encodeLotusKeyhashAddress(LOTUS_REGTEST, new Uint8Array(32).fill(0x45));
  const rpcPort = await listen(t, async (req, res) => {
    const { method, params } = await readJsonBody(req);
    if (method === 'getchainconfig') return res.end(JSON.stringify({ result: discovery }));
    if (method === 'getblockhash') return res.end(JSON.stringify({ result: rpcGenesis }));
    walletMethods.push(method);
    if (method === 'getnewaddress') return res.end(JSON.stringify({ result: changeAddress }));
    if (method === 'walletcreatefundednativepsbt') fundingAddresses.push(Object.keys(params[0][0])[0]);
    res.end(JSON.stringify({ error: { code: -1, message: 'Fixture stopped before wallet operation' } }));
  });
  const chronikPort = await listen(t, (req, res) => {
    assert.equal(req.url, '/status');
    res.setHeader('Content-Type', 'application/x-protobuf');
    res.end(LotusStatusResponse.encode(status).finish());
  });
  const baseUrl = await startWorkbench(t, { rpcPort, chronikPort });
  const runDemo = async () => {
    const response = await fetch(new URL('api/send-tx', baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'compiled_hashlock' }),
    });
    assert.equal(response.status, 500);
    return (await response.json()).error;
  };
  const compileDemo = async () => {
    const source = readFileSync(new URL('../lotus-compiler/examples/gallery/hashlock.lotus', import.meta.url), 'utf8');
    const digest = createHash('sha256').update(Buffer.alloc(32, 0x42)).digest('hex');
    const response = await fetch(new URL('api/compile', baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, contract: 'Hashlock', bindings: { Hashlock: { digest } } }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };

  for (const binding of [
    { ...ready.binding, chainId: bytes('56'.repeat(32)) },
    { ...ready.binding, genesis: bytes('12'.repeat(32)) },
    undefined,
  ]) {
    status = { ...ready, binding };
    assert.match(await runDemo(), /matching index/);
    const compiled = await compileDemo();
    assert.equal(compiled.ok, false);
    assert.match(compiled.error, /matching index/);
  }
  for (const patch of [
    { feeRate: undefined },
    { authoritativeAnchor: undefined },
    { authoritativeAnchor: { ...ready.authoritativeAnchor, blockId: bytes('ab'.repeat(31)) } },
    { authoritativeAnchor: { ...ready.authoritativeAnchor, height: 1n } },
    { feeRate: { ...ready.feeRate, blockId: bytes('56'.repeat(32)) } },
    { feeRate: { ...ready.feeRate, blockId: new Uint8Array() } },
    { feeRate: { ...ready.feeRate, floorAtomsPerKcu: ready.feeRate.atomsPerKcu + 1n } },
  ]) {
    status = { ...ready, ...patch };
    assert.match(await runDemo(), /current fee quote/);
  }
  status = ready;
  rpcGenesis = '32'.repeat(32);
  assert.match(await runDemo(), /matching index/);
  assert.deepEqual(walletMethods, []);

  rpcGenesis = genesis;
  for (const reset of [false, true, false]) {
    discovery = discoveryFor(reset);
    assert.match(await runDemo(), /Fixture stopped before wallet operation/);
    status = { ...ready, feeRate: undefined };
    const compiled = await compileDemo();
    assert.equal(compiled.ok, true);
    assert.equal(compiled.artifact.profile, 'reset');
    const funded = decodeLotusAddress(LOTUS_REGTEST, fundingAddresses.at(-1));
    assert.equal(funded.ok, true);
    assert.equal(compiled.artifact.commitments.rootHex, Buffer.from(funded.value.root).toString('hex'));
    status = ready;
  }
  assert.deepEqual(walletMethods, Array(3).fill(['getnewaddress', 'walletcreatefundednativepsbt']).flat());
  assert.equal(fundingAddresses[0], fundingAddresses[1]);
  assert.equal(fundingAddresses[0], fundingAddresses[2]);
});

test('the token demo verifies funding outputs and broadcast IDs', { timeout: 10_000 }, async (t) => {
  const vectors = readFeeVectors();
  const funding = vectors.vectors.find(row => row.name === 'keyhash-payment-1in-2out');
  const quote = vectors.rate_vectors.find(row => row.name === 'regtest-launch-genesis');
  const chainId = vectors.profile.chain_id;
  const genesis = '01' + 'ab'.repeat(30) + '02';
  const bytes = hex => Uint8Array.from(Buffer.from(hex, 'hex'));
  const status = {
    ready: true,
    reason: 'ready',
    serviceEpoch: bytes('45'.repeat(16)),
    binding: { chainId: bytes(chainId), genesis: bytes(convertNodeHash(genesis)), profileId: bytes('34'.repeat(32)) },
    authoritativeAnchor: { blockId: bytes(convertNodeHash(genesis)), height: 0n },
    feeRate: { atomsPerKcu: BigInt(quote.rate_per_kcu), floorAtomsPerKcu: BigInt(quote.floor_rate_per_kcu), height: 0n, blockId: bytes(convertNodeHash(genesis)) },
    dustLimitAtoms: BigInt(quote.dust_limit_atoms),
  };
  let reset = false;
  let failAt = 'mint';
  let fundingHex;
  let changePosition = 1;
  const methods = [];
  const broadcasts = [];
  const chain = () => ({
    ...LOTUS_REGTEST, chainId,
    hash: reset ? { ...LOTUS_REGTEST.hash, tagPrefix: 'Lotus/' } : LOTUS_REGTEST.hash,
  });
  const digestId = wire => lotusTransactionIdentities(chain(), decodeLotusTransaction(chain(), Uint8Array.from(wire))).txid;

  const rpcPort = await listen(t, async (req, res) => {
    const { method, params } = await readJsonBody(req);
    methods.push(method);
    if (method === 'walletcreatefundednativepsbt') {
      const [[address, amount]] = Object.entries(params[0][0]);
      const recipient = decodeLotusAddress(chain(), address);
      assert.ok(recipient.ok && recipient.value.type === 0);
      const value = parseLotusXpiToAtoms(amount);
      const transaction = decodeLotusTransaction(chain(), bytes(funding.transaction_hex));
      const payment = {
        value: failAt === 'amount' ? value + 1n : value,
        branches: [failAt === 'recipient' ? bytes('ab'.repeat(32)) : recipient.value.root],
        paths: [[0]],
        ...(failAt === 'state' && { stateRoot: bytes('de'.repeat(32)) }),
      };
      const change = transaction.outputs[1];
      const outputs = changePosition === -1 ? [payment]
        : changePosition === 0 ? [change, payment] : [payment, change];
      fundingHex = Buffer.from(encodeLotusTransaction(chain(), { ...transaction, outputs })).toString('hex');
    }
    const discovery = chainDiscovery({ native: true, reset, genesis });
    discovery.chain.chainid = discovery.mining.pow.chainid = chainId;
    const results = {
      getchainconfig: discovery,
      getblockhash: genesis,
      walletcreatefundednativepsbt: { psbt: 'funded', changepos: failAt === 'change' ? 2 : changePosition },
      walletprocesspsbt: { psbt: 'signed', complete: true },
      finalizepsbt: { hex: fundingHex, complete: true },
      sendrawtransaction: method === 'sendrawtransaction'
        ? (failAt === 'funding' ? '56'.repeat(32) : convertNodeHash(digestId(bytes(fundingHex))))
        : undefined,
      getnewaddress: encodeLotusKeyhashAddress(chain(), bytes('45'.repeat(32))),
    };
    assert.ok(Object.hasOwn(results, method), method);
    if (method === 'sendrawtransaction') assert.deepEqual(params, [fundingHex]);
    res.end(JSON.stringify({ result: results[method] }));
  });
  const chronikPort = await listen(t, async (req, res) => {
    res.setHeader('Content-Type', 'application/x-protobuf');
    if (req.url === '/status') return res.end(LotusStatusResponse.encode(status).finish());
    assert.equal(req.url, '/broadcast-tx');
    const { rawTx } = BroadcastTxRequest.decode(await readBody(req));
    broadcasts.push(rawTx);
    const txid = failAt === 'mint' ? bytes('78'.repeat(32)) : digestId(rawTx);
    res.end(BroadcastTxResponse.encode({ txid }).finish());
  });
  const baseUrl = await startWorkbench(t, { rpcPort, chronikPort });
  const runDemo = () => fetch(new URL('api/send-tx', baseUrl), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'v2_token_mint_transfer' }),
  });

  for (const [stage, sent, error] of [
    ['mint', 1, /different transaction ID.*demo spend/],
    ['funding', 0, /different transaction ID.*funding transaction/],
  ]) {
    failAt = stage;
    methods.length = broadcasts.length = 0;
    const response = await runDemo();
    assert.equal(response.status, 500, stage);
    assert.match((await response.json()).error, error);
    assert.equal(broadcasts.length, sent, stage);
    assert.ok(!methods.includes('getnewaddress'), stage);
  }

  for (const fault of ['amount', 'recipient', 'state', 'change']) {
    failAt = fault;
    methods.length = broadcasts.length = 0;
    const response = await runDemo();
    assert.equal(response.status, 500, fault);
    assert.match((await response.json()).error, /finalized funding does not match the contract payment/);
    assert.equal(broadcasts.length, 0, fault);
    assert.ok(!methods.includes('sendrawtransaction'), fault);
  }

  failAt = null;
  for (const [selectedProfile, position] of [[false, -1], [true, 0], [true, 1]]) {
    reset = selectedProfile;
    changePosition = position;
    broadcasts.length = 0;
    const response = await runDemo();
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(broadcasts.length, 2);
    assert.equal(result.fundingTxid, convertNodeHash(digestId(bytes(fundingHex))));
    const mintDigest = digestId(broadcasts[0]);
    const mint = decodeLotusTransaction(chain(), Uint8Array.from(broadcasts[0]));
    assert.equal(mint.inputs[0].prevIndex, position === 0 ? 1 : 0);
    const transfer = decodeLotusTransaction(chain(), Uint8Array.from(broadcasts[1]));
    assert.ok(transfer.inputs.every(input => Buffer.from(input.prevTxid).equals(mintDigest)));
    assert.equal(result.mintTxid, convertNodeHash(mintDigest));
    assert.equal(result.transferTxid, convertNodeHash(digestId(broadcasts[1])));
    assert.equal(result.txid, result.transferTxid);
  }
});

test('the contract helper verifies the spend after giving it a second block', { timeout: 10_000 }, async (t) => {
  const txid = '12'.repeat(32);
  const blockhash = '34'.repeat(32);
  const root = '56'.repeat(32);
  let mined = 0;
  let confirm = true;
  const port = await listen(t, async (req, res) => {
    let body;
    if (req.url === '/api/overview') body = { presets: [{ id: 'hashlock', contract: 'Hashlock', source: '', bindings: {} }] };
    if (req.url === '/api/compile') body = { ok: true, artifact: { branches: [{ asm: [] }], commitments: { rootHex: root } } };
    if (req.url === '/api/send-tx') body = { ok: true, branchRoot: root, spendTxid: txid };
    if (req.url === '/api/mine') {
      assert.equal((await readJsonBody(req)).count, 1);
      mined += 1;
      body = { blocks: [blockhash], height: mined };
    }
    if (req.url === '/api/tx/' + txid) {
      body = { tx: { txid, confirmations: confirm && mined === 2 ? 1 : 0, blockhash } };
    }
    res.writeHead(body ? 200 : 404).end(JSON.stringify(body));
  });
  const script = fileURLToPath(new URL('./compile-and-deploy-contract.sh', import.meta.url));
  async function run() {
    const output = [];
    const child = spawn('bash', [script], {
      env: { ...process.env, WORKBENCH_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(() => child.kill());
    child.stdout.on('data', bytes => output.push(bytes));
    child.stderr.on('data', bytes => output.push(bytes));
    const [code] = await once(child, 'close');
    return { code, output: Buffer.concat(output).toString() };
  }
  const success = await run();
  assert.equal(success.code, 0, success.output);
  assert.match(success.output, new RegExp('Confirmed in block ' + blockhash));
  assert.equal(mined, 2);

  confirm = false;
  mined = 0;
  const pending = await run();
  assert.equal(pending.code, 1, pending.output);
  assert.match(pending.output, /still pending after two blocks/);
  assert.doesNotMatch(pending.output, /Contract transaction confirmed/);
  assert.equal(mined, 2);
});

for (const hashOrder of ['reverse-native', 'native']) {
test(`Explorer fallback requires a stable node and index snapshot (${hashOrder})`, { timeout: 10_000 }, async (t) => {
  const genesisWire = '02' + 'ab'.repeat(30) + '01';
  const genesis = convertNodeHash(genesisWire, hashOrder);
  const binding = { chain_id: '23'.repeat(32), genesis, profile_id: '34'.repeat(32) };
  const anchor = { block_id: genesis, height: '0' };
  const ready = {
    api_version: '1', ready: true, reason: 'ready', binding,
    service_epoch: '45'.repeat(16), generation: '9007199254740993',
    indexed_anchor: anchor, authoritative_anchor: anchor,
    coverage: { complete: true, scope: 'canonical_confirmed', from_height: '0', through_height: '0' },
    capabilities: null, limits: null,
  };
  let status = ready;
  let advanceDuringRead = false;
  const pendingId = 'ab'.repeat(31) + '42';
  const pendingSelector = convertNodeHash(pendingId, hashOrder);
  let pendingStatus = TxStatus.TX_STATUS_FROZEN;
  let pendingReads = 0;
  let capturedHeaderWire;
  let requestedTxid;
  let requestedBlockId;
  const rpc = {
    getblockchaininfo: { blocks: 0, bestblockhash: genesis },
    getchainconfig: { chain: { genesis, chainid: binding.chain_id } },
    getblockhash: genesis,
    getblockheader: { height: 0, time: 1, size: 200, nTx: 1, confirmations: 1 },
  };
  const expectedSnapshot = {
    ...binding, tip: genesis, height: '0', service_epoch: ready.service_epoch, generation: ready.generation,
  };
  const missing = {
    api_version: '1', error: { code: 'not_in_covered_chain', meaning: 'Absent' },
    snapshot: expectedSnapshot, coverage: ready.coverage,
  };
  const rpcPort = await listen(t, async (req, res) => {
    const { method, params } = await readJsonBody(req);
    if (method === 'getrawtransaction') requestedTxid = params[0];
    if (method === 'getblock') requestedBlockId = params[0];
    if (advanceDuringRead && method === 'getblockheader') status = { ...ready, generation: '9007199254740994' };
    const result = method === 'getblockheader' && params[1] === false && capturedHeaderWire
      ? capturedHeaderWire : rpc[method];
    res.end(JSON.stringify({ result }));
  });
  let branchQuery;
  let chronikRoute;
  const chronikPort = await listen(t, async (req, res) => {
    if (req.url.startsWith('/explorer/')) chronikRoute = req.url;
    if (req.url.startsWith('/branches/')) branchQuery = await readBody(req);
    if (req.url.startsWith('/block/')) return res.writeHead(404).end();
    if (req.url === `/tx/${pendingSelector}`) {
      pendingReads++;
      if (advanceDuringRead) status = { ...ready, generation: '9007199254740994' };
      const tx = {
        ...Tx.decode(new Uint8Array()),
        txid: Buffer.from(pendingId, 'hex'),
        txStatus: pendingStatus,
      };
      return res.end(Buffer.from(Tx.encode(tx).finish()));
    }
    assert.equal(req.headers.accept, 'application/x-protobuf');
    res.setHeader('Content-Type', 'application/x-protobuf');
    if (req.url === '/status' && status) {
      const wireAnchor = a => ({ ...a, block_id: convertNodeHash(a.block_id, hashOrder) });
      return res.end(encodeLotusStatusResponse({
        ...status, binding: { ...status.binding, genesis: convertNodeHash(status.binding.genesis, hashOrder) },
        indexed_anchor: wireAnchor(status.indexed_anchor), authoritative_anchor: wireAnchor(status.authoritative_anchor),
      }));
    }
    res.statusCode = 404;
    res.end(req.url === '/explorer/blocks/absent' ? encodeLotusError({
      ...missing, snapshot: { ...expectedSnapshot, genesis: genesisWire, tip: genesisWire },
    }) : undefined);
  });
  const baseUrl = await startWorkbench(
    t,
    { rpcPort, chronikPort },
    hashOrder === 'reverse-native' ? {} : { LOTUS_WORKBENCH_HASH_ORDER: hashOrder },
  );
  const read = async (route) => {
    const response = await fetch(new URL('api/v1/explorer' + route, baseUrl));
    return { status: response.status, json: await response.json() };
  };

  assert.deepEqual(await read('/status'), { status: 200, json: ready });
  for (const route of ['outputs', 'utxos']) {
    branchQuery = undefined;
    const response = await fetch(new URL('api/v1/explorer/branches/' + route, baseUrl), {
      method: 'POST', body: JSON.stringify({ any_branch: [genesis] }),
    });
    await response.text();
    assert.equal(branchQuery.subarray(0, 34).toString('hex'), '0a20' + genesisWire);
  }
  const pendingRoute = `/transactions/by-id/${pendingSelector}/pending`;
  assert.deepEqual(await read(pendingRoute), {
    status: 200, json: { api_version: '1', txid: pendingSelector, tx_status: 'frozen' },
  });
  pendingStatus = TxStatus.TX_STATUS_CONFIRMED;
  assert.equal((await read(pendingRoute)).status, 404);
  assert.equal((await read(pendingRoute + '?cursor=1')).status, 400);
  pendingStatus = TxStatus.TX_STATUS_FROZEN;
  advanceDuringRead = true;
  assert.equal((await read(pendingRoute)).status, 503);
  advanceDuringRead = false;
  status = { ...ready, binding: { ...binding, genesis: '56'.repeat(32) } };
  assert.equal((await read(pendingRoute)).status, 503);
  assert.equal(pendingReads, 3);
  status = ready;
  const blocks = await read('/blocks');
  assert.equal(blocks.status, 200);
  assert.deepEqual(blocks.json.snapshot, expectedSnapshot);
  assert.deepEqual(blocks.json.coverage, ready.coverage);
  assert.equal(blocks.json.data.items[0].block_id, genesis);
  rpc.getblockheader.nTx = 33_554_432;
  const listAtLimit = await read('/blocks');
  assert.equal(listAtLimit.status, 200);
  assert.equal(listAtLimit.json.data.items[0].tx_count, '33554432');
  rpc.getblockheader.nTx++;
  const invalidList = await read('/blocks');
  assert.equal(invalidList.status, 503);
  assert.equal(invalidList.json.error.code, 'index_unavailable');
  rpc.getblockheader.nTx = 1;
  assert.deepEqual(await read('/blocks/absent'), { status: 404, json: missing });
  assert.equal((await read('/assets')).status, 503);

  for (const invalid of [
    null,
    { ...ready, ready: false },
    { ...ready, binding: { ...binding, chain_id: '56'.repeat(32) } },
    { ...ready, binding: { ...binding, genesis: '56'.repeat(32) } },
    { ...ready, indexed_anchor: { ...anchor, block_id: '12'.repeat(32) } },
    { ...ready, coverage: { ...ready.coverage, from_height: '1' } },
  ]) {
    status = invalid;
    const unavailable = await read('/blocks');
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.json.error.code, 'index_unavailable');
    assert.equal(unavailable.json.snapshot, null);
  }
  status = null;
  assert.equal((await read('/status')).status, 503);

  const tipDisplay = '12' + '21'.repeat(30) + '34';
  const txid = '45' + '43'.repeat(30) + '67';
  const tipAnchor = { block_id: tipDisplay, height: '1' };
  status = { ...ready, indexed_anchor: tipAnchor, authoritative_anchor: tipAnchor,
    coverage: { ...ready.coverage, through_height: '1' } };
  rpc.getblockchaininfo = { blocks: 1, bestblockhash: tipDisplay };
  // The node emits 5100 as the height-one payload. The parent also contains those bytes.
  const parent = '5100' + '42'.repeat(30);
  const branch = '12' + '34'.repeat(31);
  const coinbaseWire = '07000000' + '00'.repeat(8) + '01000100' + parent +
    '01000000ffffffff0201025100' + '02' + '00'.repeat(8) + '01' + branch + '00';
  rpc.getrawtransaction = { txid, hash: txid, version: 7, blockhash: tipDisplay,
    hex: coinbaseWire, vin: [{ coinbase: '5100' }], vout: [{}], size: coinbaseWire.length / 2 };
  rpc.getblock = { hash: tipDisplay, height: 1, confirmations: 1, tx: [rpc.getrawtransaction] };
  const blockTransactions = await read(`/blocks/${tipDisplay}/transactions`);
  assert.equal(blockTransactions.status, 200);
  assert.equal(requestedBlockId, tipDisplay);
  assert.equal(chronikRoute, `/explorer/blocks/${tipDisplay}/transactions`);
  assert.equal(blockTransactions.json.data.items[0].txid, txid);

  rpc.getblock.tx = [txid];
  const output = await read(`/outputs/${txid}/0`);
  assert.deepEqual(output.json.data.branches, [convertNodeHash(branch, hashOrder)]);
  assert.equal(output.json.data.creation.block_id, tipDisplay);
  const inputPath = `/transactions/by-id/${txid}/inputs`;
  const nativeInputs = await read(inputPath);
  assert.equal(nativeInputs.status, 200);
  assert.equal(requestedTxid, txid);
  assert.equal(nativeInputs.json.data.items[0].prev_txid, convertNodeHash(parent, hashOrder));
  assert.equal(nativeInputs.json.data.items[0].prev_index, '1');
  assert.deepEqual(nativeInputs.json.data.items[0].coinbase_data, {
    present: true, wire_ref: { offset: '59', length: '2' },
  });
  rpc.getrawtransaction.hex = coinbaseWire.slice(0, -2);
  const unavailableInputs = await read(inputPath);
  assert.equal(unavailableInputs.status, 503);
  assert.equal(unavailableInputs.json.error.code, 'index_unavailable');
  assert.match(unavailableInputs.json.error.meaning, /decode the native transaction/);
  const overview = await read(`/transactions/by-id/${txid}`);
  assert.equal(overview.status, 200);
  assert.equal(overview.json.data.core_available, false);
  assert.equal(overview.json.data.witness_available, false);
  assert.equal(overview.json.data.wire_available, true);

  const archive = JSON.parse(readFileSync(new URL('../lotus-v2-reference/fixtures/regtest_node_blocks.json', import.meta.url)));
  const captured = archive.blocks.find(block => block.height === 115);
  const wire = Buffer.from(captured.wire, 'hex');
  const capturedCount = wire.readUInt32LE(134);
  assert.equal(capturedCount, 2);
  capturedHeaderWire = wire.subarray(0, 134).toString('hex');
  rpc.getblockchaininfo = { blocks: captured.height, bestblockhash: tipDisplay };
  rpc.getblockhash = tipDisplay;
  const archivedAnchor = { block_id: tipDisplay, height: String(captured.height) };
  status = { ...ready, indexed_anchor: archivedAnchor, authoritative_anchor: archivedAnchor,
    coverage: { ...ready.coverage, through_height: archivedAnchor.height } };
  for (const [count, expectedStatus] of [[capturedCount, 200], [33_554_432, 200], [33_554_433, 503]]) {
    rpc.getblockheader.nTx = count;
    const detail = await read('/blocks/by-height/115');
    assert.equal(detail.status, expectedStatus);
    if (expectedStatus === 200) {
      assert.equal(detail.json.data.header_wire, capturedHeaderWire);
      assert.equal(detail.json.data.header.tx_root, convertNodeHash(wire.subarray(70, 102), hashOrder));
      assert.equal(detail.json.data.height, '115');
      assert.equal(detail.json.data.tx_count, String(count));
    } else {
      assert.equal(detail.json.error.code, 'index_unavailable');
    }
  }

  rpc.getblockchaininfo = { blocks: 0, bestblockhash: genesis };
  rpc.getblockhash = genesis;
  rpc.getblockheader.nTx = 1;
  status = ready;
  advanceDuringRead = true;
  assert.equal((await read('/blocks')).status, 503);
});
}
