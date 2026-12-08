export const VASE_BRIDGE_CHANNEL = 'vase-browser-connect-v1';
export const VASE_POPUP_FRAME_ID = 'vase-popup-app';

function getPopupHost(scope) {
  const view = scope?.window ?? scope;
  try {
    if (view?.frameElement?.id === VASE_POPUP_FRAME_ID) {
      return view.parent?.vasePopupHost;
    }
  } catch {
    // Cross-origin frames cannot access the outer extension popup host.
  }
  return undefined;
}

export function getRawExtensionApi(globalScope = typeof globalThis !== 'undefined' ? globalThis : {}) {
  const browserApi = globalScope?.browser;
  if (browserApi?.runtime?.id) return browserApi;
  const chromeApi = globalScope?.chrome;
  if (chromeApi?.runtime?.id) return chromeApi;
  return null;
}

export function getExtensionRuntime(globalScope = typeof globalThis !== 'undefined' ? globalThis : {}) {
  const api = getRawExtensionApi(globalScope);
  if (!api) {
    return {
      isExtension: false,
      kind: 'pwa',
      hasSidePanel: false,
      hasSidebarAction: false,
    };
  }

  const hasSidePanel = Boolean(api.sidePanel && typeof api.sidePanel.open === 'function');
  const hasSidebarAction = Boolean(api.sidebarAction && typeof api.sidebarAction.open === 'function');
  const runtimeUrl = typeof api.runtime?.getURL === 'function' ? String(api.runtime.getURL('')) : '';
  const userAgent = typeof globalScope?.navigator?.userAgent === 'string' ? globalScope.navigator.userAgent : '';

  let kind = 'chrome-extension';
  if (
    runtimeUrl.startsWith('safari-web-extension://') ||
    (/Safari/i.test(userAgent) && !/Chrome|Chromium|Firefox/i.test(userAgent))
  ) {
    kind = 'safari-extension';
  } else if (
    hasSidebarAction ||
    runtimeUrl.startsWith('moz-extension://') ||
    /Firefox/i.test(userAgent)
  ) {
    kind = 'firefox-extension';
  }

  return {
    isExtension: true,
    kind,
    id: api.runtime.id,
    hasSidePanel,
    hasSidebarAction,
  };
}

export function closeExtensionView(scope = typeof globalThis !== 'undefined' ? globalThis : {}) {
  const host = getPopupHost(scope);
  if (host && typeof host.close === 'function') {
    host.close();
    return true;
  }
  const view = scope?.window ?? scope;
  if (typeof view?.close !== 'function') return false;
  view.close();
  return true;
}

export async function sendRuntimeMessage(message, scope = typeof globalThis !== 'undefined' ? globalThis : {}) {
  const api = getRawExtensionApi(scope);
  if (!api?.runtime?.sendMessage) return undefined;
  return api.runtime.sendMessage(message);
}
