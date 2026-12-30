// The public page for a transaction. It is only a link: nothing is requested
// until the user opens it. Test networks without a page, and private networks,
// have none.

const PAGES = Object.freeze({
  lotus: Object.freeze({
    main: 'https://explorer.lotus.net/tx/',
    test: 'https://explorer.lotus.net/testnet/tx/',
  }),
  ecash: Object.freeze({ main: 'https://explorer.e.cash/tx/' }),
});

/** @returns {string|null} */
export function explorerTxUrl(profile, txid) {
  const page = PAGES[profile?.network.kind]?.[profile?.chain];
  return page && /^[0-9a-f]{64}$/.test(txid) ? page + txid : null;
}
