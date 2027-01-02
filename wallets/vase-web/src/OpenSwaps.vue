<script setup>
// Watches open cross-chain swaps (v2 parcels) while Vase is open and unlocked,
// runs the reveal gate and swap-sender automatically, and shows plain-English
// status, server-agreement, or pre-update manual-recovery notices.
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
let lotusWallet;
let lastOpeningMs = 0;
const openings = new Set();
const swapChecksRunning = new Set();
const swapErrors = new Map();

const isOver = (then, ms) => Math.abs(Date.now() - then) >= ms;

function fetchInTime(input, init = {}) {
  if (!lotusWallet) return fetch(input, init);
  const signals = [AbortSignal.timeout(SWAP_CHECK_MS), init.signal].filter(Boolean);
  return fetch(input, { ...init, signal: anySignal(signals) });
}

async function openWallet() {
  if (lotusWallet) return lotusWallet;
  if (openings.size === 0 || isOver(lastOpeningMs, SWAP_CHECK_MS * 2 ** (openings.size - 1))) {
    lastOpeningMs = Date.now();
    const opening = import('./live-wallet.js')
      .then(({ openVaseWallet }) =>
        openVaseWallet(
          props.seed,
          ({ checkpoint }) => {
            if (!mounted || checkpoint !== props.checkpoint) {
              throw new Error('Reopen Vase on the verified network.');
            }
          },
          { fetch: fetchInTime },
        ),
      )
      .then((opened) => (lotusWallet ??= opened))
      .finally(() => openings.delete(opening));
    openings.add(opening);
  }
  let giveUp;
  const noAnswer = new Promise((_, reject) => {
    giveUp = setTimeout(() => reject(new Error('The Lotus network does not answer. Vase tries again.')), SWAP_CHECK_MS);
  });
  return Promise.race([...openings, noAnswer]).finally(() => clearTimeout(giveUp));
}

async function checkExpiredCrossChainSwaps() {
  if (!mounted || !(props.seed instanceof Uint8Array)) return;
  lastSwapCheckMs = Date.now();
  const pairs = new Set(listAllSwaps().map(swapPair).filter(Boolean));
  for (const pair of swapErrors.keys()) if (!pairs.has(pair)) swapErrors.delete(pair);
  showSwaps();
  await Promise.all([...pairs].filter((pair) => !swapChecksRunning.has(pair)).map(checkSwapsOfPair));
}

function showSwaps() {
  const errors = [...swapErrors.values()].flat();
  const notes = new Set(errors.filter((entry) => entry.action === 'open' || entry.isQuorumWait).map((entry) => entry.message));
  const rest = errors.filter((entry) => entry.action !== 'open' && !entry.isQuorumWait);
  const first = rest.find((entry) => entry.action !== 'save') ?? rest[0];
  if (first) {
    const prefix = first.action === 'claim' ? 'Auto-claim' : 'Auto-refund';
    notes.add(
      first.action === 'save' || first.action === 'check'
        ? first.message
        : `${prefix} waiting for ${first.chain} swap (${first.message}). Vase will try again automatically.`,
    );
  }
  crossChainRefundError.value = [...notes].filter(Boolean).join(' ');
  const elsewhere = new Set(errors.filter((entry) => entry.action === 'open').map((entry) => entry.hashLockHex || entry.swapId));
  openSwaps.value = openSwapNotice(
    listAllSwaps().filter((swap) => !(swap?.v === 2 ? elsewhere.has(swap.hashLockHex) || elsewhere.has(swap.swapId) : false)),
    props,
  );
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
    swapErrors.set(onlyPair, errors);
    showSwaps();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[vase] cross-chain swap check failed:', err);
    if (mounted) {
      swapErrors.set(onlyPair, [{ action: 'check', message: `Swap check waiting: ${message}. Vase will try again automatically.` }]);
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
