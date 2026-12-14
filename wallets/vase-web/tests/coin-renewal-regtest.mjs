// The wallet engine and its Chronik adapter against a real, isolated regtest node whose coins
// live a short time. Shows that a wallet which is opened renews its ageing coins, that the
// renewed coin has the life the wallet said it bought, and what a wallet opened late reports.
//
// Needs a disposable regtest lotusd with peer networking off and launch fee rules on:
//   VASE_RPC_PORT, VASE_CHRONIK_PORT, VASE_REGTEST_COOKIE (the node's .cookie file).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { ChronikClient } from '@givelotus/chronik-client';
import { Block as BlockReply } from '@givelotus/chronik-client/proto/chronik';

const rpcUrl = `http://127.0.0.1:${Number(process.env.VASE_RPC_PORT ?? 42457)}/`;
const chronikUrl = `http://127.0.0.1:${Number(process.env.VASE_CHRONIK_PORT ?? 42458)}`;
const authorization = `Basic ${Buffer.from((await readFile(process.env.VASE_REGTEST_COOKIE, 'utf8')).trim()).toString('base64')}`;

async function rpc(method, params = []) {
  const response = await fetch(rpcUrl, {
    method: 'POST', headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'renewal', method, params }),
  });
  const { error, result } = await response.json();
  if (error) throw new Error(`${method}: ${error.message}`);
  return result;
}
// The wallet names a transaction in wire order; the node's RPC reverses it.
const reverseHash = (hash) => hash.match(/../g).reverse().join('');
const network = await rpc('getnetworkinfo');
assert.equal((await rpc('getblockchaininfo')).chain, 'regtest');
assert.equal(network.connections, 0, 'the node must have no peers');
assert.equal(network.networkactive, false, 'peer networking must be disabled');
const chronik = new ChronikClient(chronikUrl);
const status = await chronik.status();
const rpcGenesis = await rpc('getblockhash', [0]);
const discovery = await rpc('getchainconfig');
const { chainId, genesis, profileId } = status.binding;
assert.equal(chainId, discovery.chain.chainid);
assert.ok(genesis === rpcGenesis || reverseHash(genesis) === rpcGenesis);
assert.equal(status.dustLimitAtoms, 10_000n, 'launch rules must be enabled');
const rpcOrder = genesis === rpcGenesis ? 'native' : 'reverse-native';
const rpcId = (txid) => rpcOrder === 'native' ? txid : reverseHash(txid);

const server = await createServer({
  configFile: 'vite.live.config.js', server: { middlewareMode: true, watch: null, hmr: false }, appType: 'custom',
});
try {
  const { LotusWallet } = await server.ssrLoadModule('/src/lotus-wallet/wallet.ts');
  const { chronikLotusIndexer } = await server.ssrLoadModule('/src/lotus-wallet/chronik.ts');
  const net = await server.ssrLoadModule('/src/lotus-wallet/network.ts');
  const { expiryNotices } = await server.ssrLoadModule('/src/coin-expiry.js');
  const { renewalMarginBlocks } = await server.ssrLoadModule('@givelotus/lotus-wallet');
  const { encodeLotusTransaction, LOTUS_NO_LOCK } = await server.ssrLoadModule('@givelotus/nakamoto/lotus');
  const { relayFee } = await server.ssrLoadModule('@givelotus/compiler/fees');
  const signingChain = { ...net.lotusChain('regtest'), chainId, genesisHash: genesis };

  const elsewhere = net.lotusKeyhashDestination('regtest', net.lotusXOnlyKey(new Uint8Array(32).fill(99))).address;
  const indexed = async () => {
    await rpc('syncwithvalidationinterfacequeue');
  };
  const mine = async (count, to = elsewhere) => {
    for (let left = count; left > 0; left -= 500) await rpc('generatetoaddress', [Math.min(left, 500), to]);
    await indexed();
  };
  if (await rpc('getblockcount') === 0) await mine(1);
  const checkpoint = { height: 1, hash: await rpc('getblockhash', [1]) };
  const person = () => {
    const seed = new Uint8Array(randomBytes(32));
    const stored = { text: '' };
    return {
      stored,
      open: () => LotusWallet.create({
        chainIdentifier: 'lotus-regtest', seed, checkpoint, indexer: indexer(),
        storeFor: () => ({ load: () => stored.text || undefined, save: (text) => { stored.text = text; } }),
      }),
    };
  };
  const indexer = () => {
    // Payment-code recovery is covered separately and requires the pinned wallet genesis.
    const { paymentCodeApi: _unused, ...indexer } = chronikLotusIndexer({
      url: chronikUrl, nativeRead: { chainId, genesis, indexProfile: profileId, rpcOrder },
    });
    return indexer;
  };
  // Three people. The first keeps the wallet open; the other two are paid and then stay away.
  const [regular, late, tooLate] = [person(), person(), person()];
  const exactBlockTotals = async () => {
    const height = await rpc('getblockcount');
    const block = await chronik.block(height);
    const { value: wire } = await chronik.transport.read({
      path: `/block/${height}`,
      decode: bytes => BlockReply.decode(bytes),
    });
    const { sumInputSats, sumNormalOutputSats } = wire.blockInfo;
    assert.equal(sumInputSats, block.blockInfo.sumInputSats.toString());
    assert.equal(sumNormalOutputSats, block.blockInfo.sumNormalOutputSats.toString());
    return block.blockInfo;
  };
  const say = (label, outcome) => {
    const notices = expiryNotices(outcome);
    for (const notice of notices) console.log(`  [${label}] (${notice.tone}) ${notice.text}`);
    return notices;
  };

  let wallet = await regular.open();
  const lifespan = (await wallet.coinRenewalPlan())?.lifespan
    ?? (await chronikLotusIndexer({ url: chronikUrl }).coinRenewalStatus())?.lifespan;
  const margin = renewalMarginBlocks(lifespan);
  console.log(`node: coins live ${lifespan.minBlocks} blocks at least; the wallet renews with ${margin} blocks left`);

  // Funds: a mined reward (which lives the maximum), then a payment whose change is an
  // ordinary coin with an ordinary, short life.
  await mine(1, (await wallet.getReceiveAddress()).raw);
  await mine(100);
  const funded = await wallet.getBalance();
  assert.ok(funded > 0n);
  const pay = async (to, value) => {
    const theirs = await to.open();
    const address = (await theirs.getReceiveAddress()).raw;
    const payment = await wallet.sendNative({ recipient: wallet.parseRecipient(address), value });
    await mine(1);
    const totals = await exactBlockTotals();
    const posted = (await wallet.getNativeTransfers()).find((entry) => entry.txid === (payment.txid ?? payment.txHash));
    assert.ok(posted?.fee !== undefined && posted.state === 'confirmed');
    assert.equal(totals.sumInputSats - totals.sumNormalOutputSats, posted.fee);
    await wallet.getBalance();
    await theirs.getBalance();
    const [coin] = theirs.coins();
    return coin;
  };
  const lateCoin = await pay(late, 5_000_000n);
  await mine(3);
  const tooLateCoin = await pay(tooLate, 5_000_000n);
  assert.ok(tooLateCoin.expiryHeight > lateCoin.expiryHeight + 2, 'the two run out a few blocks apart');
  const [change] = wallet.coins().filter((c) => c.origin === 'change');
  const created = await rpc('getblockcount');
  assert.ok(change.expiryHeight >= created + lifespan.minBlocks && change.expiryHeight < created + lifespan.minBlocks + 100_000);
  assert.equal((await rpc('gettxout', [rpcId(change.txid), change.outIdx])).expiryheight, change.expiryHeight);
  console.log(`change coin of ${change.value} atoms, created at ${created}, expires at ${change.expiryHeight}`);

  // 1. Not yet due: nothing is sent.
  let outcome = await wallet.renewCoins();
  assert.deepEqual(outcome.renewed, []);
  assert.equal(say('young', outcome).length, 0);

  // 2. Inside the margin, wallet open: renewed once, quietly.
  await mine(change.expiryHeight - margin - 1 - created);
  await wallet.getBalance();
  outcome = await wallet.renewCoins();
  assert.equal(outcome.renewed.length, 1);
  const [first] = outcome.renewed;
  assert.equal(first.atRisk, false);
  assert.equal(first.coins, 1);
  assert.ok(first.fee * 50n <= first.value + first.fee, 'the fee is at most 2% of what was renewed');
  assert.deepEqual(say('routine', outcome).map((n) => n.id), ['refreshed']);
  assert.deepEqual((await wallet.renewCoins()).renewed, [], 'a second pass sends nothing');
  await mine(1);
  const confirmed = await rpc('getblockcount');
  const renewedOut = await rpc('gettxout', [rpcId(first.txid), 0]);
  assert.equal(renewedOut.expiryheight, confirmed + first.lifeBlocks);
  assert.equal(await rpc('gettxout', [rpcId(change.txid), change.outIdx]), null);
  console.log(`renewed in ${first.txid}: fee ${first.fee} atoms, new coin expires at ${renewedOut.expiryheight} = ${confirmed} + ${first.lifeBlocks}`);
  await wallet.getBalance();
  assert.deepEqual((await wallet.renewCoins()).renewed, []);

  // 3. A wallet that stayed closed until its coin had two blocks left, then was opened.
  await mine(lateCoin.expiryHeight - 3 - await rpc('getblockcount'));
  wallet = await late.open();
  await wallet.getBalance();
  outcome = await wallet.renewCoins();
  assert.equal(outcome.renewed.length, 1);
  assert.equal(outcome.renewed[0].atRisk, true);
  assert.ok(outcome.renewed[0].fee * 50n <= 5_000_000n);
  assert.deepEqual(say('opened late', outcome).map((n) => n.id), ['rescued']);
  await mine(1);
  const rescued = await rpc('gettxout', [rpcId(outcome.renewed[0].txid), 0]);
  assert.equal(rescued.expiryheight, await rpc('getblockcount') + outcome.renewed[0].lifeBlocks);
  console.log(`rescued with 2 blocks to spare: fee ${outcome.renewed[0].fee} atoms, new coin expires at ${rescued.expiryheight}`);

  // 4. A wallet opened when its coin's expiry height is the very next block. What the node does
  // with the attempt depends on its consensus rule. Whatever it does, the wallet must not record
  // a payment that was not accepted, and must tell the person.
  await mine(tooLateCoin.expiryHeight - 1 - await rpc('getblockcount'));
  wallet = await tooLate.open();
  await wallet.getBalance();
  outcome = await wallet.renewCoins();
  const notices = say('opened too late', outcome);
  assert.ok(notices.length > 0 && notices[0].tone !== 'quiet');
  if (outcome.renewed.length === 0) {
    assert.equal(outcome.failed, tooLateCoin.value);
    assert.equal(JSON.parse(tooLate.stored.text).pending.length, 0);
    console.log('the node refused the renewal of a coin whose expiry height is the next block');
  } else {
    assert.equal(outcome.renewed[0].atRisk, true);
    console.log('the node accepted the renewal of a coin whose expiry height is the next block');
    await mine(1);
  }
  // Use the SDK's expired-claim transaction and the wallet's Chronik broadcaster.
  wallet = await regular.open();
  const owner = person();
  const expired = await pay(owner, 5_000_000n);
  await mine(expired.expiryHeight - await rpc('getblockcount'));
  const claimedWallet = await owner.open();
  const claims = async () => (await claimedWallet.getNativeTransfers({ recoverConfirmedSends: true }))
    .filter((entry) => entry.purpose === 'expired-claim');
  assert.equal(await claimedWallet.getBalance(), expired.value);
  assert.deepEqual(await claims(), []);
  const sweepTo = net.lotusAddressRoot('regtest', (await wallet.getReceiveAddress()).raw);
  const claim = { kind: 'expired_spend', prevTxid: net.fromHex(expired.txid, 32), prevIndex: expired.outIdx };
  const encode = value => encodeLotusTransaction(signingChain, {
    lock: LOTUS_NO_LOCK, inputs: [claim],
    outputs: [{ value, branches: [net.fromHex(sweepTo, 32)], paths: [[0]] }],
  });
  const feeRates = await indexer().feeRate();
  const required = relayFee(BigInt(encode(expired.value).length) * 2n, 0, 1, 1, feeRates);
  const wire = encode(expired.value - required.minimumFeeAtoms);
  await indexer().broadcast(net.toHex(wire));
  assert.equal(await claimedWallet.getBalance(), expired.value);
  assert.deepEqual(await claims(), []);
  await mine(1);
  assert.equal(await rpc('gettxout', [rpcId(expired.txid), expired.outIdx]), null);
  assert.equal(await claimedWallet.getBalance(), 0n);
  const [claimRecord, ...otherClaims] = await claims();
  assert.deepEqual(otherClaims, []);
  assert.equal(claimRecord?.state, 'confirmed');
  assert.equal(claimRecord?.height, expired.expiryHeight + 1);
  assert.equal(claimRecord?.value, expired.value);
  const totals = await exactBlockTotals();
  assert.equal(totals.sumInputSats, expired.value);
  assert.equal(totals.sumNormalOutputSats, expired.value - required.minimumFeeAtoms);
  console.log('payment, renewal, expired claim, and exact block totals: ok');
} finally {
  await server.close();
}
