import { caip2, chainId, intentKind, lifetimeMs, method, origin, protocol } from './protocol.js';
import { formatXpi, profile, recipientAddress } from './profile.js';
import './style.css';

const button = document.querySelector('#request');
const status = document.querySelector('#status');
const receipt = document.querySelector('#receipt');

button.addEventListener('click', () => {
  if (!navigator.userActivation.isActive || location.origin !== origin) {
    status.textContent = 'Open the loopback merchant and use its request button.';
    return;
  }
  const channel = new MessageChannel();
  const id = crypto.randomUUID();
  let acknowledged = false;
  button.disabled = true;
  receipt.hidden = true;
  status.textContent = 'Opening Vase…';

  function finish(message) {
    channel.port1.close();
    clearTimeout(timer);
    button.disabled = false;
    status.textContent = message;
  }

  let timer = setTimeout(() => finish('Install or enable the unpacked Vase extension and try again.'), 3_000);
  channel.port1.onmessage = ({ data }) => {
    if (data?.protocol !== protocol) return;
    if (data.type === 'handshake-ack' && !acknowledged) {
      if (data.supportedChains?.[0] !== caip2 || data.chainId !== chainId
          || data.profile !== profile.profile || !data.fixtureOnly || data.methods?.[0] !== method) {
        finish('Vase does not support this fixture profile.');
        return;
      }
      acknowledged = true;
      status.textContent = 'Review the fixture payment in Vase.';
      clearTimeout(timer);
      timer = setTimeout(() => finish('Request expired.'), lifetimeMs);
      channel.port1.postMessage({
        protocol, method, id, caip2, broadcast: false,
        intent: { kind: intentKind, chainId, profile: profile.profile, recipient: recipientAddress, amount: '1' },
      });
    } else if (data.id === id && acknowledged) {
      if (data.error) {
        finish(data.error);
      } else if (data.result?.status === 'simulated' && data.result.broadcast === false) {
        receipt.textContent = `${data.result.id} · ${formatXpi(data.result.totalAtoms)} total`;
        receipt.hidden = false;
        finish('Fixture payment approved. Broadcast was disabled.');
      } else {
        finish('Vase returned an invalid fixture receipt.');
      }
    } else if (data.type === 'connection-closed') {
      finish('The wallet closed the connection.');
    } else if (data.type === 'handshake-error') {
      finish(data.error);
    }
  };

  window.postMessage({ protocol, type: 'handshake-init', requestedChains: [caip2] }, origin, [channel.port2]);
});
