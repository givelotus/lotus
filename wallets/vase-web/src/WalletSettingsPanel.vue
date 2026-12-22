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
  canRequestWebNotifications,
  getWebNotificationPermission,
  isCoarseLocationEnabled,
  isFortunesEnabled,
  setCoarseLocationConsent,
  setFortunesEnabled,
  shouldPromptCoarseLocation,
  syncBrowserWebPushSubscription,
} from './push-client.js';
import { SETTINGS_COMMUNITY_LINKS } from './wallet-nav.js';

const props = defineProps({
  section: { type: String, required: true }, // 'server' | 'notifications' | 'help'
});

const emit = defineEmits(['server-change', 'coarse-location-change', 'fortunes-change', 'push-change']);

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

// Notifications, Lotus Fortunes & Coarse Location state
const notificationPermission = ref(getWebNotificationPermission());
const pushBusy = ref(false);
const pushStatus = ref('');
const fortunesEnabled = ref(isFortunesEnabled());
const coarseLocationEnabled = ref(isCoarseLocationEnabled());
const showConsentDialog = ref(false);
const locationStatus = ref('');

async function enableWebNotifications() {
  pushStatus.value = '';
  if (!canRequestWebNotifications()) {
    notificationPermission.value = 'unsupported';
    pushStatus.value = 'This browser does not support push notifications.';
    return;
  }
  pushBusy.value = true;
  try {
    const result = await globalThis.Notification.requestPermission();
    notificationPermission.value = result;
    if (result !== 'granted') {
      pushStatus.value =
        result === 'denied'
          ? 'Notifications are blocked in your browser settings.'
          : 'Notification permission was not granted.';
      emit('push-change', { permission: result, subscribed: false });
      return;
    }
    try {
      const synced = await syncBrowserWebPushSubscription({
        serverOrigin: getVaseServerOrigin(),
        fortunesEnabled: fortunesEnabled.value,
      });
      pushStatus.value = synced.subscribed
        ? 'Notifications enabled.'
        : 'Notification permission granted.';
      emit('push-change', synced);
    } catch {
      pushStatus.value = 'Notification permission granted; push sync will retry when online.';
      emit('push-change', { permission: result, subscribed: false });
    }
  } finally {
    pushBusy.value = false;
  }
}

async function onToggleFortunes(event) {
  const next = Boolean(event?.target?.checked);
  setFortunesEnabled(next);
  fortunesEnabled.value = next;
  pushStatus.value = next
    ? 'Weekly Lotus Fortunes enabled.'
    : 'Weekly Lotus Fortunes paused.';
  emit('fortunes-change', next);
  if (notificationPermission.value === 'granted') {
    try {
      await syncBrowserWebPushSubscription({
        serverOrigin: getVaseServerOrigin(),
        fortunesEnabled: next,
      });
    } catch {
      // Best-effort sync; local preference is saved and will re-sync on next open.
    }
  }
}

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
  <section v-if="section === 'server'" class="exact-balance-card settings-panel-card settings-panel-card--compact" aria-label="Unified Vase server">
    <div class="settings-server-header">
      <p class="small muted">Server</p>
      <p class="small muted">Active host: <strong>{{ serverDisplayHost }}</strong></p>
    </div>
    <p class="small settings-server-desc">
      Pairing, inbox, push alerts, AVU rates &amp; backups (<code>/api/v1/*</code>).
    </p>
    <form class="settings-server-form" @submit.prevent="saveServerOrigin">
      <label for="vase-unified-server-url" class="settings-server-label">Server URL</label>
      <input
        id="vase-unified-server-url"
        v-model="serverInput"
        type="url"
        autocomplete="off"
        spellcheck="false"
        class="settings-server-input"
        :placeholder="DEFAULT_VASE_SERVER_ORIGIN"
        data-testid="settings-server-input"
      >
      <p v-if="serverError" role="alert" class="error small">{{ serverError }}</p>
      <p v-if="serverStatus" role="status" class="small muted">{{ serverStatus }}</p>
      <div class="actions settings-server-actions">
        <button type="submit" class="secondary settings-server-btn" data-testid="settings-server-save">Save server</button>
        <button
          v-if="!isDefaultServer"
          type="button"
          class="text-button settings-server-btn"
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
        <strong>Push Notifications</strong>
        <p class="small muted">
          <template v-if="notificationPermission === 'granted'">
            Enabled for payment alerts and weekly Lotus Fortunes.
          </template>
          <template v-else-if="notificationPermission === 'denied'">
            Blocked by browser settings. Re-enable notifications for this site to receive alerts.
          </template>
          <template v-else-if="notificationPermission === 'unsupported'">
            Push notifications are not available in this browser context.
          </template>
          <template v-else>
            Receive incoming payment alerts and an occasional Lotus Fortune, even when Vase is closed.
          </template>
        </p>
      </div>
      <button
        v-if="notificationPermission === 'default'"
        type="button"
        class="secondary"
        :disabled="pushBusy"
        data-testid="settings-enable-notifications"
        @click="enableWebNotifications"
      >
        {{ pushBusy ? 'Enabling…' : 'Enable' }}
      </button>
      <span v-else-if="notificationPermission === 'granted'" class="small muted">On</span>
    </div>

    <div class="settings-toggle-row">
      <div class="settings-toggle-copy">
        <strong>Lotus Fortunes</strong>
        <p class="small muted">A gentle Lotus proverb or koan about once a week during daytime hours.</p>
      </div>
      <label class="settings-switch">
        <input
          type="checkbox"
          :checked="fortunesEnabled"
          data-testid="fortunes-toggle"
          @change="onToggleFortunes"
        >
        <span class="settings-switch-label">{{ fortunesEnabled ? 'On' : 'Off' }}</span>
      </label>
    </div>

    <p v-if="pushStatus" role="status" class="small muted">{{ pushStatus }}</p>

    <div class="settings-toggle-row">
      <div class="settings-toggle-copy">
        <strong>Coarse Location</strong>
        <p class="small muted">Local alerts &amp; teleportation protection (5–15 km client-side noise, ON by default on mobile).</p>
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
.settings-panel-card--compact {
  gap: 0.4rem;
  margin-bottom: 0;
  padding: 0.65rem 0.85rem;
}
.settings-server-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.35rem;
}
.settings-server-header p,
.settings-server-desc {
  margin: 0;
}
.settings-server-form {
  display: grid;
  gap: 0.35rem;
}
.settings-server-label {
  margin: 0;
  font-size: 0.78rem;
}
.settings-server-input {
  min-height: 38px;
  padding: 0.35rem 0.65rem;
  font-size: 0.88rem;
}
.settings-server-actions {
  margin-top: 0.1rem;
}
.settings-server-btn {
  min-height: 38px;
  padding: 0.35rem 0.9rem;
  font-size: 0.86rem;
}
.settings-toggle-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
}
.settings-toggle-copy {
  flex: 1 1 0;
  min-inline-size: 0;
}
.settings-toggle-copy p {
  margin: 0.2rem 0 0;
}
.settings-toggle-row > button {
  flex: 0 0 auto;
  inline-size: auto;
  min-inline-size: fit-content;
  white-space: nowrap;
  padding-inline: 1rem;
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
