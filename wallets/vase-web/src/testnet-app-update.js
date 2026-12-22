import { onBeforeUnmount, onMounted, ref } from 'vue';

const updateMarker = 'vase:status-update-from';
function readRelease(worker) {
  if (!worker) return Promise.resolve(null);
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => finish(null), 1500);
    function finish(value) {
      clearTimeout(timer);
      port1.close();
      resolve(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null);
    }
    port1.onmessage = ({ data }) => finish(data);
    try { worker.postMessage('VASE_STATUS_RELEASE', [port2]); } catch { finish(null); }
  });
}

const CLAIM_PATH_RE = /^\/claim\/[A-Za-z0-9_-]{6,32}$/;
const UPDATE_POLL_INTERVAL_MS = 5 * 60 * 1000;

export function isUpdatableWalletPath(pathname) {
  return (
    pathname === '/' ||
    pathname === '/live.html' ||
    pathname === '/send' ||
    pathname === '/auth' ||
    pathname === '/pair' ||
    pathname === '/claim' ||
    CLAIM_PATH_RE.test(pathname)
  );
}

export function useTestnetAppUpdate(registrationReady, origin) {
  const updateReady = ref(false);
  const applying = ref(false);
  const online = ref(navigator.onLine);
  const updateError = ref('');
  const updated = ref(false);
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let registration;
  let checking = false;
  let applyTimer;
  let pollTimer;
  let controller;
  let observedWorker;
  let activation;

  function controllerWasReplaced() {
    const current = navigator.serviceWorker.controller;
    const active = registration.active;
    return controller && ((current && current !== controller) || (active?.state === 'activated' && active !== controller));
  }

  function showWaitingUpdate() {
    controller ??= navigator.serviceWorker.controller;
    updateReady.value = Boolean(controller && (registration.waiting || controllerWasReplaced()));
  }

  function watchInstallation() {
    const worker = registration.installing ?? registration.waiting;
    if (worker && worker !== observedWorker) {
      observedWorker = worker;
      worker.addEventListener('statechange', showWaitingUpdate, { signal });
    }
    showWaitingUpdate();
  }

  async function checkForUpdate() {
    online.value = navigator.onLine;
    if (!online.value || !registration || checking || applying.value || document.hidden) return;
    checking = true;
    try {
      await registration.update();
    } catch {
      // Keep serving the installed app when the server cannot be reached.
    } finally {
      checking = false;
      if (!signal.aborted) watchInstallation();
    }
  }

  function stopApplying() {
    clearTimeout(applyTimer);
    activation?.abort();
    applying.value = false;
  }

  async function retryUpdateCheck() {
    await checkForUpdate();
    updateError.value = updateReady.value ? '' : 'No app update is ready yet.';
  }

  function reloadForUpdate(release) {
    if (release) {
      try { sessionStorage.setItem(updateMarker, release); } catch { /* Updates can run without storage. */ }
    }
    location.reload();
  }

  async function confirmUpdate() {
    try {
      const expected = sessionStorage.getItem(updateMarker);
      if (expected && expected === await readRelease(navigator.serviceWorker.controller) && !signal.aborted) {
        sessionStorage.removeItem(updateMarker);
        updated.value = true;
      }
    } catch { /* The update action still works when storage is unavailable. */ }
  }

  async function applyUpdate() {
    if (applying.value || !navigator.onLine || !registration) return;
    const waiting = registration.waiting;
    const worker = waiting ?? (controllerWasReplaced() ? registration.active : null);
    if (!worker) return showWaitingUpdate();
    applying.value = true;
    updateError.value = '';
    const release = await readRelease(worker);
    if (signal.aborted) return;
    if (!waiting) return reloadForUpdate(release);
    activation = new AbortController();
    const current = activation.signal;

    function finish() {
      if (current.aborted) return;
      if (navigator.serviceWorker.controller === worker || worker.state === 'activated') {
        stopApplying();
        reloadForUpdate(release);
      } else if (worker.state === 'redundant') {
        stopApplying();
        showWaitingUpdate();
        updateError.value = 'Vase could not apply this update. Check again when you’re online.';
      }
    }

    navigator.serviceWorker.addEventListener('controllerchange', finish, { signal: current });
    worker.addEventListener('statechange', finish, { signal: current });
    applyTimer = setTimeout(() => {
      stopApplying();
      showWaitingUpdate();
      updateError.value = 'The update hasn’t finished. Try again when you’re online.';
    }, 8000);
    try {
      worker.postMessage('VASE_APPLY_STATUS_UPDATE');
      finish();
    } catch {
      stopApplying();
      showWaitingUpdate();
      updateError.value = 'Vase could not apply this update. Check again when you’re online.';
    }
  }

  onMounted(async () => {
    if (!registrationReady || location.origin !== origin || !isUpdatableWalletPath(location.pathname)) return;
    registration = await registrationReady;
    if (!registration || signal.aborted) return;
    registration.addEventListener('updatefound', watchInstallation, { signal });
    controller = navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      showWaitingUpdate();
      void confirmUpdate();
    }, { signal });
    void confirmUpdate();
    window.addEventListener('offline', () => { online.value = false; }, { signal });
    window.addEventListener('online', checkForUpdate, { signal });
    window.addEventListener('focus', checkForUpdate, { signal });
    document.addEventListener('visibilitychange', checkForUpdate, { signal });
    pollTimer = setInterval(checkForUpdate, UPDATE_POLL_INTERVAL_MS);
    watchInstallation();
    await checkForUpdate();
  });

  onBeforeUnmount(() => {
    clearInterval(pollTimer);
    lifetime.abort();
    stopApplying();
  });
  return { updateReady, applying, online, updateError, updated, applyUpdate, retryUpdateCheck };
}
