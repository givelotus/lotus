import { merchantUrl, origin, protocol, supportedHandshake } from '../src/protocol.js';
import { liveConnectOrigin, liveConnectUrl } from '../src/connect-check.js';

const liveCheck = location.href === liveConnectUrl;
const expectedOrigin = liveCheck ? liveConnectOrigin : origin;

async function readIdentity() {
  try {
    const options = { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5_000) };
    const response = await fetch(`${liveConnectOrigin}/node-profile`, options);
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

if ((liveCheck || location.href === merchantUrl) && window.top === window) {
  window.addEventListener('message', async (event) => {
    const message = event.data;
    if (event.source !== window || event.origin !== expectedOrigin || event.ports.length !== 1
        || message?.protocol !== protocol || message.type !== 'handshake-init'
        || !navigator.userActivation.isActive) return;

    const pagePort = event.ports[0];
    if (!supportedHandshake(message)) {
      pagePort.postMessage({ protocol, type: 'handshake-error', error: 'Unsupported network.' });
      pagePort.close();
      return;
    }

    // The background also verifies the independent Chrome-supplied connection sender.
    const background = chrome.runtime.connect({ name: liveCheck ? 'vase-identity-check' : 'vase-merchant' });
    let disconnected = false;
    background.onMessage.addListener((response) => pagePort.postMessage(response));
    background.onDisconnect.addListener(() => {
      disconnected = true;
      pagePort.postMessage({ protocol, type: 'connection-closed' });
      pagePort.close();
    });

    if (!liveCheck) {
      pagePort.onmessage = ({ data }) => background.postMessage({ type: 'request', request: data });
      pagePort.onmessageerror = () => background.disconnect();
    }
    const identity = liveCheck ? await readIdentity() : undefined;
    if (!disconnected) {
      background.postMessage({ type: 'handshake', origin: location.origin, href: location.href, isTopFrame: true, requestedChains: message.requestedChains, identity });
    }
  });
}

// Optional x402 presence announcement (off by default). The background answers only for a
// top-level page whose own origin returned a 402 with a lotus-xpi offer in this tab.
if (window.top === window) {
  const announce = () => { document.documentElement.dataset.vaseX402 = 'lotus-xpi'; };
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id === chrome.runtime.id && message?.type === 'vase-pop-announce' && message.origin === location.origin) announce();
  });
  chrome.runtime.sendMessage({ type: 'vase-pop-announce-query' })
    .then(reply => { if (reply?.announce === true) announce(); }, () => {});
}
