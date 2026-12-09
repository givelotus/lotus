(() => {
  const PROTOCOL = 'browser-connect/1';
  const PORT_NAME = 'vase-browser-connect';
  const PAIR_NAV_CHANNEL = 'vase-extension-pair/1';

  if (typeof window === 'undefined' || window.top !== window) return;

  const api =
    typeof globalThis.browser !== 'undefined' && globalThis.browser?.runtime?.connect
      ? globalThis.browser
      : typeof globalThis.chrome !== 'undefined' && globalThis.chrome?.runtime?.connect
        ? globalThis.chrome
        : null;

  if (!api) return;

  // Navigation-only hint from the Vase extension popup asking wallet.lotus.net
  // to open its Pair / Add Device screen. Never carries or requests secrets.
  if (api.runtime?.onMessage?.addListener) {
    api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (
        message?.channel !== PAIR_NAV_CHANNEL ||
        message.type !== 'open-pairing-ui'
      ) {
        return undefined;
      }
      const origin = window.location.origin;
      const isVaseOrigin =
        origin === 'https://wallet.lotus.net' ||
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      if (!isVaseOrigin) {
        sendResponse?.({ ok: false });
        return false;
      }
      window.postMessage(
        {
          channel: PAIR_NAV_CHANNEL,
          direction: 'to-pwa',
          type: 'open-pairing-ui',
        },
        origin,
      );
      sendResponse?.({ ok: true });
      return false;
    });
  }

  window.addEventListener('message', (event) => {
    const message = event?.data;
    if (
      event.source !== window ||
      event.origin !== window.location.origin ||
      !Array.isArray(event.ports) ||
      event.ports.length !== 1 ||
      message?.protocol !== PROTOCOL ||
      message.type !== 'handshake-init' ||
      !navigator.userActivation?.isActive
    ) {
      return;
    }

    const pagePort = event.ports[0];
    let background;
    try {
      background = api.runtime.connect({ name: PORT_NAME });
    } catch {
      pagePort.postMessage({
        protocol: PROTOCOL,
        type: 'handshake-error',
        error: 'Vase extension background is unavailable.',
      });
      pagePort.close();
      return;
    }

    let disconnected = false;
    background.onMessage.addListener((response) => {
      if (!disconnected) {
        pagePort.postMessage(response);
      }
    });
    background.onDisconnect.addListener(() => {
      if (disconnected) return;
      disconnected = true;
      try {
        pagePort.postMessage({ protocol: PROTOCOL, type: 'connection-closed' });
      } catch {
        // Port already closed by page.
      }
      pagePort.close();
    });

    pagePort.onmessage = ({ data }) => {
      if (disconnected) return;
      background.postMessage({ type: 'request', request: data });
    };
    pagePort.onmessageerror = () => {
      if (!disconnected) background.disconnect();
    };

    background.postMessage({
      type: 'handshake-init',
      protocol: PROTOCOL,
      origin: window.location.origin,
      href: window.location.href,
      isTopFrame: window.top === window,
      requestedChains: Array.isArray(message.requestedChains) ? message.requestedChains : [],
    });
  });
})();
