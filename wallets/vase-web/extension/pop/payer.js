// Payers turn a checked lotus-xpi quote into a broadcast outpoint (C-17).
//
// A lotus-xpi payment needs two outputs: the payee output and a zero-value IS_BURN output whose
// only branch is the quote commitment. The Vase payer signs it with the extension's own vault
// (extension/wallet), using Frank's commitment output; it is ready only while the vault is
// unlocked. The demo payer exists only to exercise the flow against x402-lotus's demo-api
// (MockLotusVerifier, regtest, loopback); it moves no real coins.
import { NETWORK, assetTransferMethod, isLabOrigin, payToRoot, quoteCommitment } from './wire.js';

/**
 * The accepted entry's transfer method (`assetTransferMethod`, alias `paymentFlow`), checked again
 * at the payer: both payers settle only by the quote commitment output.
 */
function checkTransferMethod(accepted) {
  if (!accepted || typeof accepted !== 'object') throw new Error('The payer needs the accepted payment requirement.');
  try {
    return assetTransferMethod(accepted.extra);
  } catch (error) {
    throw new Error(`The payer settles only by commitment: ${error.message}`);
  }
}

const unavailable = reason => Object.freeze({
  id: 'vase',
  label: 'Vase wallet',
  ready: false,
  reason,
  async pay() {
    throw new Error(reason);
  },
});

/** Without a vault the Vase payer is unavailable. */
export const vasePayer = unavailable('Create a Vase vault in the extension options to pay.');

/**
 * The Vase payer over the extension vault, as it stands now. `wallet` is
 * `{ vault, chronik(url), pay({ vault, chronik, payeeRoot, amountAtoms, commitment }) }`.
 */
export async function vaultPayer(wallet) {
  const state = await wallet.vault.state();
  if (state.status === 'none') return vasePayer;
  if (state.status !== 'unlocked') return unavailable('The Vase vault is locked. Unlock it in the extension options, then approve again.');
  return Object.freeze({
    id: 'vase',
    label: 'Vase wallet (extension vault, Lotus regtest)',
    ready: true,
    reason: '',
    async pay({ accepted, payTo, quote, network, amountAtoms, commitment }) {
      if (network !== NETWORK) throw new Error('The Vase vault pays only on lotus:regtest.');
      checkTransferMethod(accepted);
      // wire.js checked these against the quote already; the signer checks again before signing.
      if (typeof quote !== 'string' || commitment !== quoteCommitment(quote)) {
        throw new Error('The commitment is not the commitment of the quote.');
      }
      const payeeRoot = payToRoot(payTo);
      const chronik = wallet.chronik(state.chronikUrl);
      const { txid, vout } = await wallet.pay({ vault: wallet.vault, chronik, payeeRoot, amountAtoms, commitment });
      return { txid, vout };
    },
  });
}

export function demoLoopbackPayer(fetchImpl = fetch) {
  return Object.freeze({
    id: 'demo-loopback',
    label: 'Demo wallet (loopback mock, no real coins)',
    ready: true,
    // `origin` is the origin that issued the quote; demo-api serves its mock wallet there.
    async pay({ origin, accepted, payTo, quote, network }) {
      if (network !== NETWORK || !isLabOrigin(origin)) throw new Error('The demo payer works only on the loopback regtest lab.');
      checkTransferMethod(accepted);
      const response = await fetchImpl(`${origin}/demo/wallet/pay`, {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ payTo, quote }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !/^[0-9a-f]{64}$/.test(body.txid ?? '') || !Number.isSafeInteger(body.vout)) {
        throw new Error(body.message || `The demo wallet refused (${response.status}).`);
      }
      return { txid: body.txid, vout: body.vout };
    },
  });
}

export async function selectPayer(settings, fetchImpl, wallet) {
  if (settings?.demoPayer === true) return demoLoopbackPayer(fetchImpl);
  return wallet ? vaultPayer(wallet) : vasePayer;
}
