import { protocol } from './protocol.js';
import { checkConnectIdentity, liveConnectOrigin } from './connect-check.js';
import '@givelotus/ui/tokens.css';
import '@givelotus/ui/primitives.css';
import './style.css';

const button = document.querySelector('#connect');
const status = document.querySelector('#connect-status');
const code = document.querySelector('#connect-code');
const identities = document.querySelector('#connect-identities');

button.addEventListener('click', () => {
  if (!navigator.userActivation.isActive || location.origin !== liveConnectOrigin || location.pathname !== '/connect.html') return;

  const discoveryId = crypto.randomUUID();
  button.disabled = true;
  status.textContent = 'Checking the browser extension…';
  code.hidden = true;
  identities.hidden = true;

  function finish(message) {
    window.removeEventListener('message', onOffer);
    clearTimeout(timer);
    button.disabled = false;
    status.textContent = message;
  }

  const timer = setTimeout(() => finish('Load the unpacked Vase Chromium extension and try again.'), 7_000);
  async function onOffer(event) {
    const { data } = event;
    if (!event.isTrusted || event.origin !== liveConnectOrigin || event.source !== window ||
        data?.protocol !== protocol || data.type !== 'handshake-offer' ||
        data.discoveryId !== discoveryId || data.walletId !== 'vase-extension') return;
    window.removeEventListener('message', onOffer);
    clearTimeout(timer);
    let identity;
    try {
      const response = await fetch('/node-profile', { redirect: 'error', signal: AbortSignal.timeout(7_000) });
      if (response.ok) identity = await response.json();
    } catch {
      // An unavailable or malformed gateway response uses the same diagnostic.
    }
    const diagnostic = checkConnectIdentity(identity);
    code.hidden = false;
    code.textContent = `Local diagnostic · ${diagnostic.code}`;
    if (diagnostic.code === 'CHAIN_IDENTITY_MISMATCH') {
      document.querySelector('#connect-candidate').textContent = diagnostic.candidateGenesis;
      document.querySelector('#connect-observed').textContent = diagnostic.observedGenesisWire ?? 'Unavailable';
      identities.hidden = false;
    }
    finish(diagnostic.error);
  }
  window.addEventListener('message', onOffer);
  window.postMessage({
    protocol, type: 'handshake-discover', discoveryId,
  }, liveConnectOrigin);
});
