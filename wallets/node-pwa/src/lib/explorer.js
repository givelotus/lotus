// Public pages for a transaction. Only the Lotus networks have one here; a
// private network never does.

const LOTUS_EXPLORER = 'https://explorer.lotus.net';
const PATHS = Object.freeze({ main: '/tx/', test: '/testnet/tx/' });

/** @returns {string|null} */
export function explorerTxUrl(profile, txid) {
  if (profile?.network.kind !== 'lotus' || !Object.hasOwn(PATHS, profile.chain) || !/^[0-9a-f]{64}$/.test(txid)) return null;
  return LOTUS_EXPLORER + PATHS[profile.chain] + txid;
}
