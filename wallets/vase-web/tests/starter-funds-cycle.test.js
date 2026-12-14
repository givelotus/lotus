import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { processStarterFunds, signStarterFunds, superviseStarterFunds } from '../scripts/citizens-test-funds-cycle.mjs';

const funding = { root: 'campaign-root', address: 'campaign-address' };
const request = { requestId: 'request', amountAtoms: '2000', address: 'recipient', fundingAddress: funding.address };

function queue(state, confirmed = null) {
    const calls = [];
    const args = {
        payout: async input => {
            calls.push(input);
            switch (input.action) {
                case 'check-confirmed': return confirmed ? [confirmed] : [];
                case 'next': return state ? [{ ...request, state }] : [];
                case 'submit': return { state: 'pending', requestId: input.id };
                default: return {};
            }
        },
        sign: async (address, value) => {
            calls.push({ action: 'sign', address, value });
            return { signedHex: 'ab', changeAddress: funding.address };
        },
        fundingAddress: funding.address, maxGrant: 2_000n,
    };
    return { args, calls };
}

test('worker persists the signed payout before submission and rechecks confirmed receipts', async () => {
    const previous = { requestId: 'earlier', fundingAddress: funding.address };
    const { args, calls } = queue('reserved', previous);
    assert.deepEqual(await processStarterFunds(args), { state: 'pending', requestId: 'request' });
    assert.deepEqual(calls, [
        { action: 'check-confirmed' }, { action: 'reconcile', id: 'earlier' }, { action: 'next' },
        { action: 'sign', address: 'recipient', value: 2_000n },
        { action: 'prepare', id: 'request', signedHex: 'ab', changeAddress: funding.address },
        { action: 'submit', id: 'request' },
    ]);
});

test('worker only resumes the original signed payment and enforces its campaign wallet and grant limit', async () => {
    for (const state of ['prepared', 'pending', 'unseen']) {
        const { args, calls } = queue(state);
        assert.equal((await processStarterFunds(args)).state, 'pending');
        assert.deepEqual(calls.map(({ action }) => action), ['check-confirmed', 'next', 'submit']);
    }
    const { args, calls } = queue('reserved');
    await assert.rejects(processStarterFunds({ ...args, fundingAddress: 'another wallet' }), /wallet does not match/);
    await assert.rejects(processStarterFunds({ ...args, maxGrant: 1_999n }), /campaign limit/);
    assert(!calls.some(({ action }) => ['sign', 'prepare', 'submit'].includes(action)));
    const prepared = queue('prepared');
    await assert.rejects(processStarterFunds({ ...prepared.args, maxGrant: 1_999n }), /campaign limit/);
    assert.deepEqual(prepared.calls.map(({ action }) => action), ['check-confirmed', 'next']);
});

test('signer spends only mature coins and limits network fees while returning change to the campaign wallet', async () => {
    const vectors = JSON.parse(readFileSync(new URL(
        '../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url,
    ), 'utf8'));
    assert.equal(vectors.schema, 'lotus/fee-vectors/11');
    const row = vectors.vectors.find(({ name }) => name === 'keyhash-payment-1in-2out');
    const fee = BigInt(row.relay_fee_atoms);
    const rates = {
        relayAtomsPerKcu: BigInt(row.inputs.rate_per_kcu),
        floorAtomsPerKcu: BigInt(row.inputs.floor_rate_per_kcu),
        dustLimitAtoms: BigInt(row.inputs.dust_limit_atoms),
        height: 200,
    };
    const value = rates.dustLimitAtoms;
    const change = 2n * rates.dustLimitAtoms;
    const balance = value + change + fee;
    const key = new Uint8Array(32);
    const coins = [
        { txid: 'immature', outIdx: 0, value: balance * 2n, height: 102, coinbase: true },
        { txid: 'mature', outIdx: 1, value: balance, height: 101, coinbase: true },
    ];
    const transactions = [];
    const args = {
        reader: { tipHeight: async () => 200, listUnspent: async root => {
            assert.equal(root, funding.root);
            return coins;
        } },
        codec: {
            addressRoot: address => address === funding.address ? funding.root : 'recipient-root',
            signPayment: tx => { transactions.push(tx); return { raw: 'ab' }; },
        },
        key, funding, address: request.address, value, maturity: 100, maxFee: fee, rates,
    };
    assert.deepEqual(await signStarterFunds(args), { signedHex: 'ab', changeAddress: funding.address });
    assert.deepEqual(transactions, [{
        inputs: [{ txid: 'mature', outIdx: 1, value: balance, secret: key }],
        outputs: [{ value, root: 'recipient-root' }, { value: change, root: funding.root }],
    }]);
    await assert.rejects(signStarterFunds({ ...args, maxFee: fee - 1n }), /fee limit/);
    await assert.rejects(signStarterFunds({ ...args, value: value - 1n }), /native output minimum/);
    await assert.rejects(signStarterFunds({ ...args, rates: { ...rates, height: 199 } }), /tip changed/);
    await assert.rejects(signStarterFunds({ ...args, address: funding.address }), /cannot reuse/);
    assert.equal(transactions.length, 1);

    // The removal discount can bring a larger set of inputs under the fee limit.
    const consolidationBudget = fee - rates.dustLimitAtoms / 5n;
    const first = { ...coins[1], value: value + consolidationBudget - rates.dustLimitAtoms };
    const second = { ...first, outIdx: 2, value: rates.dustLimitAtoms };
    const reader = { ...args.reader, listUnspent: async () => [first, second] };
    await signStarterFunds({ ...args, reader, maxFee: consolidationBudget });
    assert.deepEqual(transactions[1].inputs.map(input => input.outIdx), [1, 2]);
    assert.deepEqual(transactions[1].outputs, [{ value, root: 'recipient-root' }]);
});

test('continuous payout worker retries failures, keeps work serial, and completes the active cycle before stopping', async () => {
    const stop = new AbortController();
    const history = [];
    let cycles = 0;
    await superviseStarterFunds({
        signal: stop.signal,
        intervalMs: 0,
        reportFailure: () => history.push('failure'),
        advance: async () => {
            const cycle = ++cycles;
            history.push(`begin ${cycle}`);
            if (cycle === 1) throw new Error('temporary outage');
            stop.abort();
            await Promise.resolve();
            history.push(`end ${cycle}`);
        },
    });
    assert.deepEqual(history, ['begin 1', 'failure', 'begin 2', 'end 2']);
});

test('continuous payout worker exits promptly when stopped between cycles', async () => {
    const stop = new AbortController();
    let cycles = 0;
    await superviseStarterFunds({
        signal: stop.signal,
        intervalMs: 60_000,
        reportFailure: assert.fail,
        advance: () => {
            cycles++;
            setImmediate(() => stop.abort());
        },
    });
    assert.equal(cycles, 1);
});
