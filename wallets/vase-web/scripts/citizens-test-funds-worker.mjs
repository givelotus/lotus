import { constants, openSync, closeSync, fstatSync, readSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chronikLotusIndexer } from '../src/lotus-wallet/chronik.ts';
import { LOTUS_COINBASE_MATURITY } from '../src/lotus-wallet/wallet.ts';
import { keyhashPaymentFee } from '@givelotus/lotus-wallet';
import { bindLotusPaymentCodec, lotusXOnlyKey } from '../src/lotus-wallet/network.ts';
import { qualifiedHostedPaymentChain } from '../src/payment-chain.js';
import { hostedPayoutInspector } from './issue-payout-wire.mjs';
import { handlePayout } from '../../../web/lotus-net/hosting/members/citizens-test-funds-store.mjs';
import { openHostedPayoutNode } from '../../../web/lotus-net/hosting/members/hosted-payout-node.mjs';
import { processStarterFunds, signStarterFunds, superviseStarterFunds } from './citizens-test-funds-cycle.mjs';

const maxAtoms = 2_100_000_000_000_000n;
const positive = /^[1-9][0-9]{0,15}$/;

function readCampaignKey(path) {
    // Open exactly one dedicated raw key using a read-only, owner-only mount.
    // The raw bytes never pass through arguments, environment values, or logs.
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const key = new Uint8Array(32);
    try {
        const file = fstatSync(fd);
        if (!file.isFile() || file.size !== key.length || (file.mode & 0o077) !== 0 ||
            file.uid !== process.getuid() || readSync(fd, key) !== key.length) {
            throw new Error('Use an owner-only 32-byte dedicated testnet key file.');
        }
        return key;
    } catch (reason) {
        key.fill(0);
        throw reason;
    } finally {
        closeSync(fd);
    }
}

function requirePayoutConfig() {
    const { LOTUS_MEMBER_FIRST_FUNDS: enabled, LOTUS_STARTER_FUNDS_MAX_GRANT_ATOMS: grant,
        LOTUS_STARTER_FUNDS_MAX_FEE_ATOMS: fee, PGDATABASE, PGSERVICE } = process.env;
    if (enabled !== '1' || (!PGDATABASE && !PGSERVICE) || !positive.test(grant ?? '') ||
        !positive.test(fee ?? '') || BigInt(grant) > maxAtoms || BigInt(fee) > BigInt(grant)) {
        throw new Error('Configure the enabled payout database, campaign amount and fee ceiling.');
    }
    return { grant: BigInt(grant), fee: BigInt(fee) };
}

async function perform(action, limits) {
    const { LOTUS_MEMBER_DISTRIBUTION_PROFILE: id, LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT: checkpoint,
        LOTUS_STARTER_FUNDS_KEY_FILE: keyFile } = process.env;
    if (!keyFile || !id || !checkpoint) throw new Error('Configure the dedicated qualified testnet campaign wallet.');
    const { chain, profile } = qualifiedHostedPaymentChain(id, checkpoint);
    const key = readCampaignKey(keyFile);
    try {
        const codec = bindLotusPaymentCodec(chain);
        const funding = codec.keyhashDestination(lotusXOnlyKey(key));
        if (action === 'address') {
            console.log(funding.address);
            return;
        }
        const payoutProfile = { id, checkpoint };
        const node = await openHostedPayoutNode(payoutProfile);
        const inspector = hostedPayoutInspector(id, checkpoint);
        const indexer = chronikLotusIndexer({
            url: node.chronikUrl, fetch: node.fetchChronik, nativeRead: {
                chainId: chain.chainId, genesis: profile.genesis_chronik_hex,
                indexProfile: profile.chronik_index_profile_id, rpcOrder: 'native',
            },
        });
        if (action === 'probe') {
            const identity = await node.identity();
            const reader = await indexer.readSnapshot({ height: 1, hash: checkpoint });
            const height = await reader.tipHeight();
            if (height !== identity.rpcAfter.blocks) throw new Error('The testnet tip changed. Check again.');
            const coins = (await reader.listUnspent(funding.root))
                .filter(coin => !coin.coinbase || height + 1 - coin.height >= LOTUS_COINBASE_MATURITY);
            console.log(JSON.stringify({ profile: id, indexedHeight: height,
                matureCoins: coins.length, spendableAtoms: String(coins.reduce((sum, coin) => sum + coin.value, 0n)) }));
            return;
        }
        const result = await processStarterFunds({
            payout: input => handlePayout({ ...input, profile: payoutProfile, node, inspector }),
            maxGrant: limits.grant, fundingAddress: funding.address,
            async sign(address, value) {
                // Price the payout at the rate the node publishes now; without one, pay nothing out.
                const rate = await indexer.feeRate();
                if (!rate) throw new Error('The node does not report a fee rate.');
                const reader = await indexer.readSnapshot({ height: 1, hash: checkpoint });
                return signStarterFunds({ reader, codec, key, funding, address, value,
                    maturity: LOTUS_COINBASE_MATURITY, maxFee: limits.fee,
                    paymentFee: (inputs, outputs) => keyhashPaymentFee(inputs, outputs, rate.atomsPerKcu) });
            },
        });
        console.log(JSON.stringify({ state: result.state, requestId: result.requestId, txid: result.txid }));
    } finally {
        key.fill(0);
    }
}

function reportFailure() {
    // Avoid writing details from keys, the daemon, Chronik or libpq to logs.
    console.error('Could not advance the testnet campaign payout. Check the campaign wallet and node readiness.');
}

async function main() {
    const [action] = process.argv.slice(2);
    if (process.argv.length !== 3 || !['address', 'probe', 'advance', 'run'].includes(action)) {
        throw new Error('Use address, probe, advance, or run.');
    }
    if (action === 'address' || action === 'probe') return perform(action);
    const limits = requirePayoutConfig();
    if (action === 'advance') return perform(action, limits);

    const stop = new AbortController();
    const stopAfterCurrentPayout = () => stop.abort();
    process.on('SIGTERM', stopAfterCurrentPayout);
    process.on('SIGINT', stopAfterCurrentPayout);
    try {
        await superviseStarterFunds({
            advance: () => perform('advance', limits),
            reportFailure,
            signal: stop.signal,
        });
    } finally {
        process.off('SIGTERM', stopAfterCurrentPayout);
        process.off('SIGINT', stopAfterCurrentPayout);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await main();
    } catch {
        // Avoid logging exception details from keys, RPC, Chronik, or libpq.
        if (process.argv[2] === 'address') console.error('Could not derive the testnet campaign address.');
        else reportFailure();
        process.exitCode = 1;
    }
}
