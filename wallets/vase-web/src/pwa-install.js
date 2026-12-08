import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref } from 'vue';

export function isStandaloneDisplay(win = globalThis.window, nav = globalThis.navigator) {
  const mediaStandalone = Boolean(win?.matchMedia?.('(display-mode: standalone)')?.matches);
  const navigatorStandalone = nav?.standalone === true;
  return mediaStandalone || navigatorStandalone;
}

export function detectInstallPlatform(nav = globalThis.navigator) {
  const ua = String(nav?.userAgent ?? '');
  const platform = String(nav?.platform ?? '');
  const maxTouchPoints = Number(nav?.maxTouchPoints ?? 0);
  const isIosDevice = /iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
  if (/Firefox|FxiOS/i.test(ua)) return 'firefox';
  const isSafariEngine = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|EdgiOS|OPR|OPiOS|Android/i.test(ua);
  if (isIosDevice && isSafariEngine) return 'safari-ios';
  if (isSafariEngine) return 'safari-macos';
  return 'chromium';
}

export function installInstructionsFor(platform) {
  if (platform === 'safari-ios') {
    return 'Tap Share → Add to Home Screen to install Vase.';
  }
  if (platform === 'safari-macos') {
    return 'In Safari, choose File → Add to Dock… to install Vase.';
  }
  if (platform === 'firefox') {
    return 'Open your browser menu to add Vase to your home screen or pin this tab.';
  }
  return 'Open your browser menu and choose Install Vase to add it to your apps.';
}

export function usePwaInstall({ win = globalThis.window, nav = globalThis.navigator } = {}) {
  const isInstalled = ref(isStandaloneDisplay(win, nav));
  const deferredPrompt = ref(null);
  const showInstructions = ref(false);
  const platform = detectInstallPlatform(nav);
  const instructions = installInstructionsFor(platform);
  const canNativePrompt = computed(() => Boolean(deferredPrompt.value) && !isInstalled.value);
  const canInstall = computed(() => !isInstalled.value);

  let attached = false;
  let mediaQuery = null;

  function onBeforeInstallPrompt(event) {
    event?.preventDefault?.();
    if (isInstalled.value) return;
    deferredPrompt.value = event;
    showInstructions.value = false;
  }

  function onAppInstalled() {
    isInstalled.value = true;
    deferredPrompt.value = null;
    showInstructions.value = false;
  }

  function onDisplayModeChange(event) {
    if (event?.matches || nav?.standalone === true) {
      isInstalled.value = true;
      deferredPrompt.value = null;
      showInstructions.value = false;
    } else {
      isInstalled.value = false;
    }
  }

  function attach() {
    if (attached || !win?.addEventListener) return;
    attached = true;
    isInstalled.value = isStandaloneDisplay(win, nav);
    win.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    win.addEventListener('appinstalled', onAppInstalled);
    mediaQuery = win.matchMedia?.('(display-mode: standalone)') ?? null;
    mediaQuery?.addEventListener?.('change', onDisplayModeChange);
  }

  function detach() {
    if (!attached) return;
    attached = false;
    win?.removeEventListener?.('beforeinstallprompt', onBeforeInstallPrompt);
    win?.removeEventListener?.('appinstalled', onAppInstalled);
    mediaQuery?.removeEventListener?.('change', onDisplayModeChange);
    mediaQuery = null;
  }

  async function promptInstall() {
    if (isInstalled.value) {
      return { outcome: 'installed', mode: 'none' };
    }
    const promptEvent = deferredPrompt.value;
    if (promptEvent && typeof promptEvent.prompt === 'function') {
      deferredPrompt.value = null;
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      const outcome = choice?.outcome === 'accepted' ? 'accepted' : 'dismissed';
      if (outcome === 'accepted') {
        isInstalled.value = true;
        showInstructions.value = false;
      }
      return { outcome, mode: 'native' };
    }
    showInstructions.value = !showInstructions.value;
    return { outcome: showInstructions.value ? 'shown' : 'hidden', mode: 'instructions' };
  }

  function dismissInstructions() {
    showInstructions.value = false;
  }

  if (getCurrentInstance()) {
    onMounted(attach);
    onBeforeUnmount(detach);
  } else {
    attach();
  }

  return {
    isInstalled,
    canInstall,
    canNativePrompt,
    showInstructions,
    platform,
    instructions,
    promptInstall,
    dismissInstructions,
    attach,
    detach,
  };
}
