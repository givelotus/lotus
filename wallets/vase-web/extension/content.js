import { merchantUrl, origin, protocol, supportedHandshake } from '../src/protocol.js';
import { liveConnectOrigin, liveConnectUrl } from '../src/connect-check.js';

const liveCheck = location.href === liveConnectUrl;
const expectedOrigin = liveCheck ? liveConnectOrigin : origin;

async function readIdentity() {
  try {
    const options = { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5_000) };
    const [node, chronik] = await Promise.all([
      fetch(`${liveConnectOrigin}/node-profile`, options),
      fetch(`${liveConnectOrigin}/chronik/v2/status`, options),
    ]);
    if (!node.ok || !chronik.ok) return undefined;
    const [{ genesis, checkpoint }, { ready, snapshot }] = await Promise.all([node.json(), chronik.json()]);
    return ready ? { genesis, checkpoint, signingChainId: snapshot?.chain_id } : undefined;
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
      background.postMessage({ type: 'handshake', origin: location.origin, href: location.href, isTopFrame: true, identity });
    }
  });
}
