// Balance and lotus-xpi payments from the extension vault.
//
// A payment reads the chain, then chooses coins, signs and records its claim under the vault's
// lock, and broadcasts. The claim (exact bytes and the coins they spend) is written before any
// byte leaves, so a crash or an unknown broadcast outcome resends the same bytes later and never
// pays again. A node refusal of bytes it does not know frees the coins. Chronik `/v2` is
// confirmed-only, so a send's change becomes spendable once it is mined.
import { BroadcastRefused } from './chronik.js';
import { COINBASE_MATURITY, fromHex, paymentOutputs, planPayment, signTransaction } from './lotus.js';

const key = ({ txid, outIdx }) => `${txid}:${outIdx}`;

/** Resend or settle earlier claims: mined ones are dropped, refused unknown ones are freed. */
export async function reconcileClaims(vault, chronik) {
  const kept = [];
  for (const claim of await vault.claims()) {
    let state;
    try { state = await chronik.transactionState(claim.txid); } catch { kept.push(claim); continue; }
    if (state === 'confirmed') continue;
    if (state === 'unknown') {
      try {
        await chronik.broadcast(claim.raw);
      } catch (error) {
        if (error instanceof BroadcastRefused) continue;
      }
    }
    kept.push(claim);
  }
  await vault.setClaims(kept);
  return kept;
}

async function spendableCoins(rec, chronik, claims) {
  const { height } = await chronik.status();
  const claimed = new Set(claims.flatMap(claim => claim.inputs.map(key)));
  const coins = [];
  for (const [role, root] of [['receive', rec.receive.root], ['change', rec.change.root]]) {
    for (const coin of await chronik.listUnspent(root)) {
      // A coinbase output is spendable by a block 100 above its own.
      if (coin.coinbase && height + 1 - coin.height < COINBASE_MATURITY) continue;
      if (!claimed.has(key(coin))) coins.push({ ...coin, role });
    }
  }
  return coins;
}

/** Mined, unclaimed coins, in atoms. Settles mined claims and resends unknown ones first. Needs no unlock. */
export async function vaultBalance(vault, chronik) {
  const rec = await vault.publicRecord();
  const claims = await reconcileClaims(vault, chronik);
  const coins = await spendableCoins(rec, chronik, claims);
  return { balance: coins.reduce((sum, coin) => sum + coin.value, 0n), pending: claims.length };
}

/**
 * Pay `amountAtoms` to `payeeRoot` with the zero-value IS_BURN output carrying `commitment`
 * (32-byte hex). Returns the outpoint x402 presents: the Lotus TxID and vout 0.
 */
export async function payWithVault({ vault, chronik, payeeRoot, amountAtoms, commitment, maxFeeAtoms = 100_000n }) {
  const rec = await vault.publicRecord();
  if (rec.chronikUrl !== chronik.url) throw new Error('The vault belongs to another Chronik.');
  const outputs = paymentOutputs({ payeeRoot, value: BigInt(amountAtoms), commitment: fromHex(commitment, 32) });
  const claims = await reconcileClaims(vault, chronik);
  const coins = await spendableCoins(rec, chronik, claims);
  const signed = await vault.withKeys(async keys => {
    const latest = await vault.claims();
    const claimed = new Set(latest.flatMap(claim => claim.inputs.map(key)));
    const free = coins.filter(coin => !claimed.has(key(coin)));
    const plan = planPayment(free, outputs, keys.change.root);
    if (plan.fee > maxFeeAtoms) throw new Error(`The network fee ${plan.fee} atoms is above the limit.`);
    const tx = signTransaction({
      inputs: plan.inputs.map(coin => ({ ...coin, secret: keys[coin.role].secret })),
      outputs: plan.outputs,
    });
    await vault.setClaims([...latest, {
      txid: tx.txid, raw: tx.raw, inputs: plan.inputs.map(({ txid, outIdx }) => ({ txid, outIdx })),
      amountAtoms: BigInt(amountAtoms).toString(), fee: plan.fee.toString(), createdAt: Date.now(),
    }]);
    return { ...tx, fee: plan.fee, outputs: plan.outputs };
  });
  try {
    await chronik.broadcast(signed.raw);
  } catch (error) {
    if (!(error instanceof BroadcastRefused)) {
      throw new Error(`The payment ${signed.txid} was signed; its broadcast outcome is unknown. It will be resent, never paid again.`);
    }
    // These exact bytes may still be known elsewhere: free the coins only if the node lacks them.
    if (await chronik.transactionState(signed.txid).catch(() => 'pending') === 'unknown') {
      await vault.setClaims((await vault.claims()).filter(claim => claim.txid !== signed.txid));
      throw error;
    }
  }
  return { txid: signed.txid, vout: 0, fee: signed.fee, raw: signed.raw };
}
