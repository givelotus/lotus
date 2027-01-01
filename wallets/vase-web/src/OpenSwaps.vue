<script setup>
// Finishes the open cross-chain swaps of the user and says what they must know about them. It is
// next to every page of an unlocked Vase, also the question of a site in a window of its own, and
// needs no refresh of the wallet: a swap has a deadline, and nothing else may hold it up.
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { UiBanner } from '@givelotus/ui';
import { anySignal } from './any-signal.js';
import { SWAP_LEDGER_STORAGE_KEY, listAllSwaps } from './cross-chain-swap.js';
import { openSwapNotice, swapPair } from './open-swaps.js';
import { WALLET_STATE_DIRTY_EVENT } from './state-sync-bus.js';
import { currentNetwork } from './wallet-profile.js';

const props = defineProps({
  seed: { type: Uint8Array, required: true },
  checkpoint: { type: String, required: true },
  lockMinutes: { type: Number, default: 0 },
});

const SWAP_CHECK_MS = 60_000;
const crossChainRefundError = ref('');
const openSwaps = ref(openSwapNotice(listAllSwaps(), props));
let mounted = true;
let timer;
let lastSwapCheckMs = 0;
// The Lotus wallet, and every opening of it that still runs.
let lotusWallet;
let lastOpeningMs = 0;
const openings = new Set();
// What the last check of each pair of chains found. A pair whose check still runs is not in here.
const swapChecksRunning = new Set();
const swapErrors = new Map();

/** Whether `ms` went by since `then`, also when the clock of the computer was put back in between. */
const isOver = (then, ms) => Math.abs(Date.now() - then) >= ms;

/**
 * The requests of the open Lotus wallet end after a minute, like every other request of the check: one that
 * never does would stop the check of its swap for ever. Ended, and not only left behind: an answer that comes
 * late must not send a lock when its refund time is over. The opening may take longer (see `openWallet`).
 */
function fetchInTime(input, init = {}) {
  if (!lotusWallet) return fetch(input, init);
  const signals = [AbortSignal.timeout(SWAP_CHECK_MS), init.signal].filter(Boolean);
  return fetch(input, { ...init, signal: anySignal(signals) });
}

/**
 * The Lotus wallet, for the swaps that need it. A check waits a minute for it, but the opening goes on:
 * a slow server needs longer, and a later check uses what it opened. One that hangs is not the last:
 * another one starts after 1, 2, 4, ... minutes.
 */
async function openWallet() {
  if (lotusWallet) return lotusWallet;
  if (openings.size === 0 || isOver(lastOpeningMs, SWAP_CHECK_MS * 2 ** (openings.size - 1))) {
    lastOpeningMs = Date.now();
    const opening = import('./live-wallet.js').then(({ openVaseWallet }) => openVaseWallet(props.seed, ({ checkpoint }) => {
      if (!mounted || checkpoint !== props.checkpoint) throw new Error('Reopen Vase on the verified network.');
    }, { fetch: fetchInTime })).then((opened) => (lotusWallet ??= opened)).finally(() => openings.delete(opening));
    openings.add(opening);
  }
  let giveUp;
  const noAnswer = new Promise((_, reject) => {
    giveUp = setTimeout(() => reject(new Error('The Lotus network does not answer. Vase tries again.')), SWAP_CHECK_MS);
  });
  return Promise.race([...openings, noAnswer]).finally(() => clearTimeout(giveUp));
}

/** Each pair of chains is checked by itself: a server that never comes to an end holds up only its own swaps. */
async function checkExpiredCrossChainSwaps() {
  if (!mounted || !(props.seed instanceof Uint8Array)) return;
  lastSwapCheckMs = Date.now();
  const pairs = new Set(listAllSwaps().filter(
    (swap) =>
      swap.state === 'initiator_locked' ||
      swap.state === 'responder_locked' ||
      swap.state === 'counterparty_claimed' ||
      ((swap.state === 'refunded' || swap.state === 'claimed') &&
        Boolean(swap.lockTxid || swap.lotusHtlcRoot || swap.htlcAddress || swap.counterparty)),
  ).map(swapPair));
  for (const pair of swapErrors.keys()) if (!pairs.has(pair)) swapErrors.delete(pair);
  showSwaps();
  await Promise.all([...pairs].filter((pair) => !swapChecksRunning.has(pair)).map(checkSwapsOfPair));
}

function showSwaps() {
  const errors = [...swapErrors.values()].flat();
  // What only the user can do comes first: open the wallet or the network of the swap.
  const notes = new Set(errors.filter((entry) => entry.action === 'open').map((entry) => entry.message));
  const rest = errors.filter((entry) => entry.action !== 'open');
  const first = rest.find((entry) => entry.action !== 'save') ?? rest[0];
  if (first) {
    const prefix = first.action === 'claim' ? 'Auto-claim' : 'Auto-refund';
    notes.add(first.action === 'save' || first.action === 'check'
      ? first.message
      : `${prefix} failed for ${first.chain} swap (${first.message}).${first.code === 'counterparty_already_refunded' ? '' : ' Retrying on next sync.'}`);
  }
  crossChainRefundError.value = [...notes].join(' ');
  const elsewhere = new Set(errors.filter((entry) => entry.action === 'open').map((entry) => entry.swapId));
  openSwaps.value = openSwapNotice(listAllSwaps().filter((swap) => !elsewhere.has(swap.swapId)), props);
}

async function checkSwapsOfPair(onlyPair) {
  swapChecksRunning.add(onlyPair);
  try {
    const { refundExpiredSwaps, resolveConfiguredForeignEndpoints } = await import('./cross-chain-rpc.js');
    const { errors } = await refundExpiredSwaps({
      seed: props.seed,
      getWallet: async () => (onlyPair.split('|').includes('lotus') ? openWallet() : null),
      network: currentNetwork()?.id,
      endpoints: resolveConfiguredForeignEndpoints(),
      onlyPair,
    });
    if (!mounted) return;
    for (const entry of errors) {
      if (entry.action === 'save' || entry.action === 'open') continue; // already logged where it failed, or for the user
      const label = entry.action === 'claim' ? 'auto-claim' : 'auto-refund';
      console.error(`[vase] cross-chain ${label} failed for ${entry.swapId} (${entry.chain}, ${entry.role}): ${entry.message}`);
    }
    swapErrors.set(onlyPair, errors);
    showSwaps();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[vase] cross-chain auto-refund check failed:', err);
    if (mounted) {
      swapErrors.set(onlyPair, [{ action: 'check', message: `Auto-refund check failed: ${message}` }]);
      showSwaps();
    }
  } finally {
    swapChecksRunning.delete(onlyPair);
  }
}

function tick() {
  if (isOver(lastSwapCheckMs, SWAP_CHECK_MS)) void checkExpiredCrossChainSwaps();
  else showSwaps();
}
function onLedgerChanged(event) {
  if (event.key === SWAP_LEDGER_STORAGE_KEY) showSwaps();
}
onMounted(() => {
  tick();
  timer = setInterval(tick, 12_000);
  window.addEventListener('storage', onLedgerChanged);
  window.addEventListener(WALLET_STATE_DIRTY_EVENT, showSwaps);
});
onBeforeUnmount(() => {
  mounted = false;
  clearInterval(timer);
  window.removeEventListener('storage', onLedgerChanged);
  window.removeEventListener(WALLET_STATE_DIRTY_EVENT, showSwaps);
});
</script>

<template>
  <UiBanner v-if="crossChainRefundError || openSwaps" class="open-swaps-notice" tone="warning" dense>
    <p v-if="crossChainRefundError" role="alert" class="error" data-testid="cross-chain-refund-error">{{ crossChainRefundError }}</p>
    <p v-if="openSwaps" role="alert" class="small" data-testid="open-swap-notice">{{ openSwaps }}</p>
  </UiBanner>
</template>

<style scoped>
.open-swaps-notice p { margin: 0; }
</style>
