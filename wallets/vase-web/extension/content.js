(() => {
  const PROTOCOL = 'browser-connect/1';
  const PORT_NAME = 'vase-browser-connect';

  if (typeof window === 'undefined' || window.top !== window) return;

  const api =
    typeof globalThis.browser !== 'undefined' && globalThis.browser?.runtime?.connect
      ? globalThis.browser
      : typeof globalThis.chrome !== 'undefined' && globalThis.chrome?.runtime?.connect
        ? globalThis.chrome
        : null;

  if (!api) return;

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
