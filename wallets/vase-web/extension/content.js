import { merchantUrl, origin, protocol, supportedHandshake } from '../src/protocol.js';

if (location.href === merchantUrl && window.top === window) {
  window.addEventListener('message', (event) => {
    const message = event.data;
    if (event.source !== window || event.origin !== origin || event.ports.length !== 1
        || message?.protocol !== protocol || message.type !== 'handshake-init'
        || !navigator.userActivation.isActive) return;

    const pagePort = event.ports[0];
    if (!supportedHandshake(message)) {
      pagePort.postMessage({ protocol, type: 'handshake-error', error: 'Unsupported network.' });
      pagePort.close();
      return;
    }

    // The background verifies the independent Chrome-supplied connection sender.
    const background = chrome.runtime.connect({ name: 'vase-merchant' });
    background.onMessage.addListener((response) => pagePort.postMessage(response));
    background.onDisconnect.addListener(() => {
      pagePort.postMessage({ protocol, type: 'connection-closed' });
      pagePort.close();
    });

    pagePort.onmessage = ({ data }) => background.postMessage({ type: 'request', request: data });
    pagePort.onmessageerror = () => background.disconnect();
    background.postMessage({ type: 'handshake', origin: location.origin, href: location.href, isTopFrame: true });
  });
}
