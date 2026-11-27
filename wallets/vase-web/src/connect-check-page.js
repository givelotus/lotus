import { caip2, protocol } from './protocol.js';
import { liveConnectOrigin } from './connect-check.js';
import './style.css';

const button = document.querySelector('#connect');
const status = document.querySelector('#connect-status');
const code = document.querySelector('#connect-code');
const identities = document.querySelector('#connect-identities');

button.addEventListener('click', () => {
  if (!navigator.userActivation.isActive || location.origin !== liveConnectOrigin) return;

  const channel = new MessageChannel();
  button.disabled = true;
  status.textContent = 'Checking the browser extension…';
  code.hidden = true;
  identities.hidden = true;

  function finish(message) {
    channel.port1.close();
    clearTimeout(timer);
    button.disabled = false;
    status.textContent = message;
  }

  const timer = setTimeout(() => finish('Load the unpacked Vase Chromium extension and try again.'), 7_000);
  channel.port1.onmessage = ({ data }) => {
    if (data?.protocol !== protocol || data.type !== 'handshake-error') return;
    if (data.localDiagnostic && typeof data.code === 'string') {
      code.hidden = false;
      code.textContent = `Local diagnostic · ${data.code}`;
    }
    if (data.code === 'CHAIN_IDENTITY_MISMATCH') {
      document.querySelector('#connect-candidate').textContent = data.candidateGenesis;
      document.querySelector('#connect-observed').textContent = data.observedGenesisWire ?? 'Unavailable';
      identities.hidden = false;
    }
    finish(data.error);
  };
  window.postMessage({
    protocol, type: 'handshake-init', requestedChains: [caip2],
  }, liveConnectOrigin, [channel.port2]);
});
