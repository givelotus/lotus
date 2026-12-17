<script setup>
import { UiDrawer } from '@givelotus/ui';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { defaultCouponDropStore } from './coupon-drops.js';

const props = defineProps({
  open: { type: Boolean, default: false },
  store: { type: Object, default: () => defaultCouponDropStore },
});

const emit = defineEmits(['close', 'change']);

const enabled = ref(false);
const passes = ref([]);
const revokedOrigins = ref([]);
const statusMessage = ref('');
let unsubscribe = null;

function refresh() {
  enabled.value = props.store.isEnabled();
  passes.value = props.store.listPasses();
  revokedOrigins.value = props.store.listRevokedOrigins();
}

function onToggleEnabled(event) {
  const next = Boolean(event?.target?.checked);
  props.store.setEnabled(next);
  refresh();
  statusMessage.value = next
    ? 'Per-origin coupon drop addresses enabled.'
    : 'Per-origin coupon drop addresses paused.';
  emit('change');
}

function onRotateOrigin(origin) {
  const nextIndex = props.store.rotateOriginAddress(origin);
  refresh();
  statusMessage.value = `Rotated drop address for ${origin} (index #${nextIndex}).`;
  emit('change');
}

function onRevokeOrigin(origin) {
  props.store.revokeOrigin(origin);
  refresh();
  statusMessage.value = `Revoked coupon drops from ${origin}.`;
  emit('change');
}

function onRestoreOrigin(origin) {
  props.store.restoreOrigin(origin);
  refresh();
  statusMessage.value = `Restored coupon drops for ${origin}.`;
  emit('change');
}

function safeIconUrl(uri) {
  return typeof uri === 'string' && uri.startsWith('https://') ? uri : '';
}

function monogram(name, symbol) {
  const source = (symbol || name || 'L').trim();
  return source.slice(0, 2).toUpperCase();
}

function formatExpiry(expiresAt) {
  if (!expiresAt) return 'No expiry';
  try {
    return `Expires ${new Date(expiresAt).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })}`;
  } catch {
    return '';
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      statusMessage.value = '';
      refresh();
    }
  },
  { immediate: true },
);

onMounted(() => {
  refresh();
  unsubscribe = props.store.subscribe(() => {
    refresh();
    emit('change');
  });
});

onBeforeUnmount(() => {
  unsubscribe?.();
  unsubscribe = null;
});
</script>

<template>
  <UiDrawer
    v-if="open"
    :open="open"
    side="right"
    flush
    teleport
    :width="420"
    title="Passes & Coupons"
    aria-label="Passes & Coupons"
    data-testid="passes-drawer"
    @close="emit('close')"
  >
    <div class="passes-drawer-body">
      <div class="passes-optin-card">
        <label class="passes-optin-toggle">
          <input
            type="checkbox"
            :checked="enabled"
            data-testid="coupon-drops-opt-in"
            @change="onToggleEnabled"
          >
          <span class="passes-optin-text">
            <strong>Share per-origin coupon address with sites</strong>
            <span class="small muted">
              Sites receive an unlinkable Lotus address unique to that origin. Unsolicited tokens from unknown sites never appear.
            </span>
          </span>
        </label>
      </div>

      <p v-if="statusMessage" role="status" class="small passes-status">
        {{ statusMessage }}
      </p>

      <div v-if="passes.length > 0" class="passes-stack" data-testid="passes-stack">
        <article
          v-for="pass in passes"
          :key="`${pass.origin}:${pass.tokenId}`"
          class="pass-card"
          data-testid="coupon-pass-card"
        >
          <header class="pass-card-top">
            <div class="pass-identity">
              <div class="pass-icon-shell" aria-hidden="true">
                <img
                  v-if="safeIconUrl(pass.metadata?.iconUri)"
                  :src="safeIconUrl(pass.metadata.iconUri)"
                  alt=""
                  class="pass-icon-img"
                  width="36"
                  height="36"
                  referrerpolicy="no-referrer"
                >
                <span v-else class="pass-icon-monogram">
                  {{ monogram(pass.metadata?.name, pass.metadata?.symbol) }}
                </span>
              </div>
              <div class="pass-title-group">
                <h3 class="pass-merchant-name">{{ pass.metadata?.name }}</h3>
                <p class="pass-origin-row">
                  <span class="pass-verified-pill" title="Origin-verified metadata hash">Verified</span>
                  <span class="pass-origin-domain">{{ pass.domain }}</span>
                </p>
              </div>
            </div>
            <span v-if="pass.discountLabel" class="pass-discount-badge">
              {{ pass.discountLabel }}
            </span>
          </header>

          <p v-if="pass.metadata?.description" class="pass-description">
            {{ pass.metadata.description }}
          </p>

          <div class="pass-meta-strip">
            <span class="pass-meta-item mono">{{ pass.metadata?.symbol }}</span>
            <span class="pass-meta-item">{{ formatExpiry(pass.expiresAt) }}</span>
          </div>

          <footer class="pass-card-actions">
            <button
              type="button"
              class="text-button pass-action-link"
              data-testid="rotate-origin-btn"
              @click="onRotateOrigin(pass.origin)"
            >
              Rotate address
            </button>
            <button
              type="button"
              class="text-button pass-action-revoke"
              data-testid="revoke-origin-btn"
              @click="onRevokeOrigin(pass.origin)"
            >
              Revoke drops from this site
            </button>
          </footer>
        </article>
      </div>

      <div v-else class="passes-empty" data-testid="passes-empty">
        <p class="passes-empty-title">No passes or coupons yet</p>
        <p class="small muted">
          {{
            enabled
              ? 'Verified merchant coupons you receive while browsing appear here and auto-surface at checkout.'
              : 'Turn on per-origin coupon addresses above to receive spam-free merchant coupons.'
          }}
        </p>
      </div>

      <section v-if="revokedOrigins.length > 0" class="passes-revoked" aria-label="Revoked sites">
        <p class="passes-revoked-heading">Revoked sites</p>
        <ul class="passes-revoked-list">
          <li v-for="origin in revokedOrigins" :key="origin" class="passes-revoked-item">
            <span class="small mono">{{ origin }}</span>
            <button
              type="button"
              class="text-button"
              data-testid="restore-origin-btn"
              @click="onRestoreOrigin(origin)"
            >
              Restore
            </button>
          </li>
        </ul>
      </section>
    </div>
  </UiDrawer>
</template>

<style scoped>
.passes-drawer-body {
  display: grid;
  gap: 1rem;
  padding: 1rem 1.15rem 1.5rem;
}
.passes-optin-card {
  padding: 0.85rem 0.95rem;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.09));
}
.passes-optin-toggle {
  display: flex;
  align-items: flex-start;
  gap: 0.7rem;
  cursor: pointer;
}
.passes-optin-toggle input[type='checkbox'] {
  margin-top: 0.2rem;
}
.passes-optin-text {
  display: grid;
  gap: 0.25rem;
}
.passes-status {
  margin: 0;
  color: #f9a8d4;
}
.passes-stack {
  display: grid;
  gap: 0.85rem;
}
.pass-card {
  position: relative;
  display: grid;
  gap: 0.65rem;
  padding: 1rem 1.05rem;
  border-radius: 18px;
  background: linear-gradient(145deg, rgba(30, 36, 52, 0.96), rgba(16, 20, 30, 0.98));
  border: 1px solid rgba(244, 114, 182, 0.28);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.32);
}
.pass-card-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.65rem;
}
.pass-identity {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  min-width: 0;
}
.pass-icon-shell {
  flex-shrink: 0;
  width: 38px;
  height: 38px;
  border-radius: 11px;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: rgba(244, 114, 182, 0.16);
  border: 1px solid rgba(244, 114, 182, 0.3);
}
.pass-icon-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.pass-icon-monogram {
  font-size: 0.8rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #fce7f3;
}
.pass-title-group {
  min-width: 0;
  display: grid;
  gap: 0.15rem;
}
.pass-merchant-name {
  margin: 0;
  font-size: 0.96rem;
  font-weight: 650;
  color: var(--text-primary, #f8fafc);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pass-origin-row {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.75rem;
  color: var(--text-muted, #94a3b8);
}
.pass-verified-pill {
  padding: 0.06rem 0.38rem;
  border-radius: 999px;
  font-size: 0.68rem;
  font-weight: 600;
  color: #86efac;
  background: rgba(34, 197, 94, 0.16);
  border: 1px solid rgba(34, 197, 94, 0.32);
}
.pass-discount-badge {
  flex-shrink: 0;
  padding: 0.2rem 0.55rem;
  border-radius: 999px;
  font-size: 0.74rem;
  font-weight: 700;
  color: #fce7f3;
  background: rgba(244, 114, 182, 0.22);
  border: 1px solid rgba(244, 114, 182, 0.42);
}
.pass-description {
  margin: 0;
  font-size: 0.84rem;
  color: var(--text-secondary, #cbd5e1);
}
.pass-meta-strip {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding-top: 0.45rem;
  border-top: 1px dashed rgba(255, 255, 255, 0.12);
  font-size: 0.75rem;
  color: var(--text-muted, #94a3b8);
}
.pass-card-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding-top: 0.2rem;
}
.pass-action-link {
  font-size: 0.76rem;
  color: var(--text-secondary, #cbd5e1);
}
.pass-action-revoke {
  font-size: 0.76rem;
  color: #fca5a5;
}
.passes-empty {
  padding: 1.4rem 1rem;
  border-radius: 16px;
  text-align: center;
  background: rgba(255, 255, 255, 0.025);
  border: 1px dashed rgba(255, 255, 255, 0.12);
}
.passes-empty-title {
  margin: 0 0 0.35rem;
  font-weight: 600;
}
.passes-revoked {
  display: grid;
  gap: 0.45rem;
  padding-top: 0.5rem;
  border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08));
}
.passes-revoked-heading {
  margin: 0;
  font-size: 0.74rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted, #94a3b8);
}
.passes-revoked-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 0.35rem;
}
.passes-revoked-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}
</style>
