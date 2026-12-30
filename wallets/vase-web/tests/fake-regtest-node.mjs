/**
 * The replies a wallet needs from the regtest gateway, made up in this process: one
 * verified chain at height 2 and the coins the test puts on it. Nothing is broadcast.
 */
import { CoreProto, LotusProto, fromHex, toHex } from '@givelotus/chronik-client';
import { fixtureIdentity } from './connect-fixture.js';

export function fakeRegtestNode() {
  const identity = fixtureIdentity();
  const { binding } = identity.explorer;
  const blockOne = identity.chronikCheckpoint;
  const snapshot = {
    chainId: fromHex(binding.chain_id), genesis: fromHex(binding.genesis), profileId: fromHex(binding.profile_id),
    tip: fromHex(identity.snapshot.snapshot.tip), height: 2n, serviceEpoch: Buffer.from('fake regtest 000'), generation: 1n,
  };
  const coverage = { complete: true, scope: 'canonical_confirmed', fromHeight: 0n, throughHeight: 2n };
  const view = { snapshotToken: 'fake-regtest-view', snapshot, coverage };
  const coins = [];
  const paths = [];

  const record = ({ root, value }, index) => {
    const txid = fromHex((index + 1).toString(16).padStart(64, 'f'));
    return {
      record: {
        txid, outIdx: 0, value, flags: 0, tokenId: new Uint8Array(32), hasToken: false, hasState: false,
        isBurn: false, isLegacy: false, txStatus: CoreProto.TxStatus.TX_STATUS_CONFIRMED,
        stateRoot: new Uint8Array(32), legacyScript: new Uint8Array(0), branches: [fromHex(root)], paths: [{ indices: [0] }],
        creation: { height: 1n, blockId: fromHex(blockOne), txIndex: 1, txid, txhash: txid },
      },
      matchingPositions: [0],
    };
  };
  const proto = (message, value) => ({
    status: 200, type: 'application/x-protobuf', body: Buffer.from(message.encode(value).finish()),
  });

  return {
    paths,
    fund(root, value) { coins.push({ root, value }); },
    /** The reply to one request, or nothing when the gateway has no such path. */
    answer(pathname, body) {
      paths.push(pathname);
      if (pathname === '/node-profile') return { status: 200, type: 'application/json', body: JSON.stringify(identity) };
      const path = /^\/api\/v1\/chronik(\/.*)$/.exec(pathname)?.[1];
      if (path === '/explorer/blocks/by-height/1') {
        return proto(LotusProto.LotusBlockResponse, { ...view, block: {
          summary: { blockId: fromHex(blockOne), prevId: snapshot.genesis, height: 1n,
            time: 0n, size: 0n, txCount: 1, status: 'confirmed', confirmations: 2n },
          headerWire: new Uint8Array(0), bodyAvailability: 'complete', finality: 'none',
        } });
      }
      if (path === '/status') {
        const anchor = { blockId: snapshot.tip, height: snapshot.height };
        return proto(LotusProto.LotusStatusResponse, {
          ...LotusProto.LotusStatusResponse.decode(new Uint8Array()), ready: true, reason: 'ready',
          binding: { chainId: snapshot.chainId, genesis: snapshot.genesis, profileId: snapshot.profileId },
          indexedAnchor: anchor, authoritativeAnchor: anchor,
          serviceEpoch: snapshot.serviceEpoch, generation: snapshot.generation, coverage,
          feeRate: { atomsPerKcu: 8_000n, floorAtomsPerKcu: 2_000n, height: 2n, blockId: snapshot.tip }, dustLimitAtoms: 546n,
        });
      }
      if (path === '/branches/utxos' || path === '/branches/outputs') {
        const roots = new Set(LotusProto.BranchQueryRequest.decode(body).anyBranch.map(root => toHex(root)));
        const items = coins.map(record).filter((_, index) => roots.has(coins[index].root));
        return proto(LotusProto.BranchQueryResponse, {
          ...view, items, unconfirmedItems: [], exhausted: true, nextCursor: '', postingReads: 0n, work: 0n,
        });
      }
    },
  };
}
