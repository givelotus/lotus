<script setup>
import { computed, onMounted, ref } from 'vue';
import {
  DEFAULT_VASE_SERVER_ORIGIN,
  formatVaseServerDisplayHost,
  getVaseServerOrigin,
  resetVaseServerOrigin,
  setVaseServerOrigin,
} from './server-config.js';
import {
  COARSE_LOCATION_CONSENT_COPY,
  isCoarseLocationEnabled,
  setCoarseLocationConsent,
  shouldPromptCoarseLocation,
} from './push-client.js';
import { SETTINGS_COMMUNITY_LINKS } from './wallet-nav.js';

const props = defineProps({
  section: { type: String, required: true }, // 'server' | 'notifications' | 'help'
});

const emit = defineEmits(['server-change', 'coarse-location-change']);

// Unified Server setting state
const serverInput = ref(getVaseServerOrigin());
const serverError = ref('');
const serverStatus = ref('');
const serverDisplayHost = computed(() => formatVaseServerDisplayHost(serverInput.value));
const isDefaultServer = computed(() => serverInput.value === DEFAULT_VASE_SERVER_ORIGIN);

function saveServerOrigin() {
  serverError.value = '';
  serverStatus.value = '';
  try {
    const clean = setVaseServerOrigin(serverInput.value);
    serverInput.value = clean;
    serverStatus.value = `Server updated to ${formatVaseServerDisplayHost(clean)}.`;
    emit('server-change', clean);
  } catch (failure) {
    serverError.value =
      failure instanceof Error
        ? failure.message
        : 'Enter a valid HTTPS server URL (or http://localhost for development).';
  }
}

function resetServer() {
  serverError.value = '';
  const clean = resetVaseServerOrigin();
  serverInput.value = clean;
  serverStatus.value = `Reset to default (${formatVaseServerDisplayHost(clean)}).`;
  emit('server-change', clean);
}

// Notifications & Coarse Location state (OFF by default)
const coarseLocationEnabled = ref(isCoarseLocationEnabled());
const showConsentDialog = ref(false);
const locationStatus = ref('');

function onToggleCoarseLocation(event) {
  const next = Boolean(event?.target?.checked);
  locationStatus.value = '';
  if (next) {
    // Require explicit consent modal before enabling coarse location
    coarseLocationEnabled.value = false;
    showConsentDialog.value = true;
    return;
  }
  setCoarseLocationConsent(false);
  coarseLocationEnabled.value = false;
  locationStatus.value = 'Coarse location disabled.';
  emit('coarse-location-change', false);
}

function approveCoarseLocation() {
  setCoarseLocationConsent(true);
  coarseLocationEnabled.value = true;
  showConsentDialog.value = false;
  locationStatus.value =
    'Coarse location enabled (5–15 km client-side noise is applied before leaving this device).';
  emit('coarse-location-change', true);
}

function denyCoarseLocation() {
  setCoarseLocationConsent(false);
  coarseLocationEnabled.value = false;
  showConsentDialog.value = false;
  locationStatus.value = 'Coarse location remains off.';
  emit('coarse-location-change', false);
}

onMounted(() => {
  if (props.section === 'notifications' && shouldPromptCoarseLocation()) {
    showConsentDialog.value = true;
  }
});
</script>

<template>
  <section v-if="section === 'server'" class="exact-balance-card settings-panel-card" aria-label="Unified Vase server">
    <p class="small muted">Server</p>
    <p class="small">
      Used for device pairing, encrypted inbox, push notifications, AVU rates, and backups (<code>/api/v1/*</code>).
    </p>
    <form class="settings-server-form" @submit.prevent="saveServerOrigin">
      <label for="vase-unified-server-url">Server URL</label>
      <input
        id="vase-unified-server-url"
        v-model="serverInput"
        type="url"
        autocomplete="off"
        spellcheck="false"
        :placeholder="DEFAULT_VASE_SERVER_ORIGIN"
        data-testid="settings-server-input"
      >
      <p class="small muted">Active host: <strong>{{ serverDisplayHost }}</strong></p>
      <p v-if="serverError" role="alert" class="error small">{{ serverError }}</p>
      <p v-if="serverStatus" role="status" class="small muted">{{ serverStatus }}</p>
      <div class="actions">
        <button type="submit" class="secondary" data-testid="settings-server-save">Save server</button>
        <button
          v-if="!isDefaultServer"
          type="button"
          class="text-button"
          data-testid="settings-server-reset"
          @click="resetServer"
        >
          Reset to default
        </button>
      </div>
    </form>
  </section>

  <section v-else-if="section === 'notifications'" class="exact-balance-card settings-panel-card" aria-label="Notifications and coarse location">
    <p class="small muted">Notifications</p>
    <div class="settings-toggle-row">
      <div class="settings-toggle-copy">
        <strong>Coarse Location</strong>
        <p class="small muted">Local alerts &amp; teleportation protection (5–15 km client-side noise, OFF by default).</p>
      </div>
      <label class="settings-switch">
        <input
          type="checkbox"
          :checked="coarseLocationEnabled"
          data-testid="coarse-location-toggle"
          @change="onToggleCoarseLocation"
        >
        <span class="settings-switch-label">{{ coarseLocationEnabled ? 'On' : 'Off' }}</span>
      </label>
    </div>

    <div
      v-if="showConsentDialog"
      class="coarse-consent-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="Coarse Location & Notifications"
      data-testid="coarse-location-consent-modal"
    >
      <strong>Coarse Location &amp; Notifications</strong>
      <p class="small" data-testid="coarse-location-consent-copy">{{ COARSE_LOCATION_CONSENT_COPY }}</p>
      <div class="actions">
        <button type="button" class="secondary" data-testid="coarse-location-deny" @click="denyCoarseLocation">
          Deny
        </button>
        <button type="button" data-testid="coarse-location-approve" @click="approveCoarseLocation">
          Approve
        </button>
      </div>
    </div>

    <p v-if="locationStatus" role="status" class="small muted">{{ locationStatus }}</p>
  </section>

  <section v-else-if="section === 'help'" class="exact-balance-card settings-panel-card" aria-label="Help and community resources">
    <p class="small muted">Resources</p>
    <div class="settings-links-list">
      <a
        v-for="link in SETTINGS_COMMUNITY_LINKS"
        :key="link.id"
        class="settings-link-row"
        :href="link.url"
        target="_blank"
        rel="noopener noreferrer"
        :data-testid="`settings-link-${link.id}`"
      >
        <span class="settings-link-copy">
          <strong>{{ link.label }}</strong>
          <span class="small muted">{{ link.subtitle }}</span>
        </span>
        <span aria-hidden="true">↗</span>
      </a>
    </div>
  </section>
</template>

<style scoped>
.settings-panel-card {
  display: grid;
  gap: 0.75rem;
}
.settings-server-form {
  display: grid;
  gap: 0.5rem;
}
.settings-toggle-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
}
.settings-toggle-copy p {
  margin: 0.2rem 0 0;
}
.settings-switch {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  cursor: pointer;
  white-space: nowrap;
}
.settings-switch input {
  width: auto;
}
.coarse-consent-dialog {
  display: grid;
  gap: 0.65rem;
  padding: 0.9rem 1rem;
  border-radius: 0.85rem;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.14));
  background: var(--bg-surface-elevated, rgba(255, 255, 255, 0.05));
}
.coarse-consent-dialog p {
  margin: 0;
}
.settings-links-list {
  display: grid;
  gap: 0.5rem;
}
.settings-link-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0.65rem 0.85rem;
  border-radius: 0.75rem;
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
  text-decoration: none;
  color: inherit;
}
.settings-link-copy {
  display: grid;
  gap: 0.1rem;
}
</style>
