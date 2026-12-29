import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { openSwapNotice, swapPair } from '../src/open-swaps.js';

/**
 * The page of an unlocked Vase: the real check of the open swaps and what it shows, with a clock of
 * its own. Only the chain code (`rpc`), the ledger and the Lotus wallet are given. `lotusWallet` is a
 * promise, so one that never settles is a Lotus server that never answers.
 */
export function openVasePage({ seed, listAllSwaps, rpc, lotusWallet, lockMinutes = 0 }) {
  // The check was on the home page (LiveWallet.vue) before it got a component of its own.
  const inHomePage = !existsSync(new URL('../src/OpenSwaps.vue', import.meta.url));
  const src = readFileSync(new URL(inHomePage ? '../src/LiveWallet.vue' : '../src/OpenSwaps.vue', import.meta.url), 'utf8');
  const cut = (from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
  const code = inHomePage
    ? `let mounted = true, wallet, syncInFlight = true, backgroundPollTimer;
       const crossChainRefundError = ref(''), openSwaps = ref('');
       ${cut('function startBackgroundPoll()', '\nfunction stopBlockSubscription')}
       ${cut('const SWAP_CHECK_MS', '\n/**\n * Refresh funds')}
       liveWallet.then((live) => live.openVaseWallet()).then((client) => { wallet = client; return checkExpiredCrossChainSwaps(client); });
       startBackgroundPoll();`
    : cut('const SWAP_CHECK_MS', '\n</script>');
  let clock = Date.now();
  let tick;
  const checks = [];
  const env = {
    props: { seed, checkpoint: '', lockMinutes }, listAllSwaps, swapPair, openSwapNotice, ref: (value) => ({ value }), console: { error() {} },
    currentNetwork: () => ({ id: 'regtest' }), liveWallet: Promise.resolve({ openVaseWallet: () => lotusWallet }),
    rpc: { resolveConfiguredForeignEndpoints: () => ({}), ...rpc, refundExpiredSwaps: (options) => {
      const check = rpc.refundExpiredSwaps(options);
      checks.push(check);
      return check;
    } },
    Date: { now: () => clock }, document: { hidden: false }, setInterval: (fn) => { tick = fn; }, clearInterval() {},
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), // never keeps the test running
    onMounted: (fn) => fn(), onBeforeUnmount() {}, window: { addEventListener() {} }, SWAP_LEDGER_STORAGE_KEY: '', WALLET_STATE_DIRTY_EVENT: '',
    balance: { value: 0n }, updateHistory: async () => {}, BACKGROUND_POLL_MS: 12_000, busy: { value: false },
  };
  const page = new Function(...Object.keys(env), `${code
    .replace("await import('./cross-chain-rpc.js')", 'rpc')
    .replace("import('./live-wallet.js')", 'liveWallet')}
    return { shown: crossChainRefundError, open: openSwaps };`)(...Object.values(env));
  return {
    checks,
    /** Vase stays open for `n` minutes. Waits at most `patience` ms for the checks that began. */
    minutes: async (n = 1, patience = 60_000) => {
      const before = checks.length;
      for (let i = 0; i < n * 6; i += 1) {
        clock += 12_000;
        tick();
        await delay(5);
      }
      await Promise.race([Promise.allSettled(checks.slice(before)), delay(patience, undefined, { ref: false })]);
      await delay(5);
    },
    notice: () => page.open.value,
    problem: () => page.shown.value,
  };
}
