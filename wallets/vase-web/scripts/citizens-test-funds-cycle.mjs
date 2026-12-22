import { setTimeout as delay } from 'node:timers/promises';
import { keyhashPaymentFee } from '@givelotus/lotus-wallet';

const positive = /^[1-9][0-9]{0,15}$/;

export async function superviseStarterFunds({ advance, reportFailure, signal, intervalMs = 10_000 }) {
    while (!signal.aborted) {
        try {
            await advance();
        } catch {
            reportFailure();
        }
        if (signal.aborted) return;
        try {
            await delay(intervalMs, undefined, { signal });
        } catch (error) {
            if (error.name !== 'AbortError' || !signal.aborted) throw error;
        }
    }
}

export async function processStarterFunds({ payout, sign, maxGrant, fundingAddress }) {
    const [earlier] = await payout({ action: 'check-confirmed' });
    if (earlier) {
        if (earlier.fundingAddress !== fundingAddress) throw new Error('The campaign payout wallet changed.');
        await payout({ action: 'reconcile', id: earlier.requestId });
    }

    const [next] = await payout({ action: 'next' });
    if (!next) return { state: 'empty' };
    if (next.fundingAddress !== fundingAddress) throw new Error('The campaign payout wallet does not match.');
    if (!positive.test(next.amountAtoms) || BigInt(next.amountAtoms) > maxGrant) {
        throw new Error('Request amount exceeds the testnet campaign limit.');
    }
    const id = next.requestId;
    if (next.state === 'reserved') {
        const payment = await sign(next.address, BigInt(next.amountAtoms));
        await payout({ action: 'prepare', id, ...payment });
    }
    // Submit checks the canonical view and mempool first, even after an ambiguous attempt.
    return payout({ action: 'submit', id });
}

export async function signStarterFunds({ reader, codec, key, funding, address, value, maturity, maxFee, rates }) {
    const dust = rates.dustLimitAtoms;
    if (value < dust) throw new Error('Starter amount is below the native output minimum.');
    const recipient = codec.addressRoot(address);
    if (recipient === funding.root) throw new Error('The payout cannot reuse the campaign wallet address.');
    const tip = await reader.tipHeight();
    if (tip !== rates.height) throw new Error('The testnet tip changed. Check again.');
    const coins = (await reader.listUnspent(funding.root))
        .filter(coin => !coin.coinbase || tip + 1 - coin.height >= maturity)
        .sort((a, b) => a.value === b.value ? 0 : a.value > b.value ? -1 : 1);
    const inputs = [];
    let total = 0n;
    for (const coin of coins) {
        inputs.push({ txid: coin.txid, outIdx: coin.outIdx, value: coin.value, secret: key });
        total += coin.value;
        const minimumFee = keyhashPaymentFee(inputs.length, 1, rates);
        if (minimumFee > maxFee) continue;
        const feeWithChange = keyhashPaymentFee(inputs.length, 2, rates);
        const change = total - value - feeWithChange;
        const outputs = [{ value, root: recipient }];
        if (change >= dust && feeWithChange <= maxFee) {
            outputs.push({ value: change, root: funding.root });
        } else {
            const feeWithoutChange = total - value;
            if (feeWithoutChange < minimumFee || feeWithoutChange > maxFee) continue;
        }
        const transaction = codec.signPayment({ inputs, outputs });
        return { signedHex: transaction.raw, changeAddress: funding.address };
    }
    throw new Error('The campaign wallet has insufficient mature testnet funds within the fee limit.');
}
