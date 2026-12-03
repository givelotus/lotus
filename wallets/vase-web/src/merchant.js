import { caip2, chainId, intentKind, lifetimeMs, method, origin, protocol } from './protocol.js';
import { formatXpi, makeReceipt, preparePayment, profile, recipientAddress } from './profile.js';
import './style.css';

const connect = document.querySelector('#connect');
const receive = document.querySelector('#receive');
const request = document.querySelector('#request');
const balanceText = document.querySelector('#balance');
const status = document.querySelector('#status');
const receipt = document.querySelector('#receipt');
const credit = 5_000_000;
const payment = preparePayment(recipientAddress, '1');
let balance = 0;
let funded = false;
let session;

function renderBalance() {
  balanceText.textContent = formatXpi(balance);
}

function finish(connection, message) {
  if (session !== connection) return;
  connection.port.close();
  clearTimeout(connection.timer);
  session = undefined;
  connect.disabled = false;
  receive.disabled = true;
  request.disabled = true;
  status.textContent = message;
}

connect.addEventListener('click', () => {
  if (session || !navigator.userActivation.isActive || location.origin !== origin) return;
  const channel = new MessageChannel();
  const connection = { port: channel.port1 };
  session = connection;
  connect.disabled = true;
  receipt.hidden = true;
  status.textContent = 'Opening Vase…';
  connection.timer = setTimeout(() => finish(connection,
    'Install or enable the unpacked Vase extension and try again.'), 3_000);

  connection.port.onmessage = ({ data }) => {
    if (session !== connection || data?.protocol !== protocol) return;
    if (data.type === 'handshake-ack' && !connection.ready) {
      if (data.supportedChains?.[0] !== caip2 || data.chainId !== chainId
          || data.profile !== profile.profile || !data.fixtureOnly || data.methods?.[0] !== method) {
        finish(connection, 'Vase does not support this fixture profile.');
        return;
      }
      connection.ready = true;
      receive.disabled = funded;
      request.disabled = balance < payment.totalAtoms;
      status.textContent = funded ? 'Vase connected. Request a practice payment.' : 'Vase connected. Collect your practice funds.';
      clearTimeout(connection.timer);
      connection.timer = setTimeout(() => finish(connection, 'Request expired. Connect Vase again.'), lifetimeMs);
    } else if (connection.id && data.id === connection.id) {
      if (data.error) {
        finish(connection, data.error);
        return;
      }
      const result = data.result;
      const expected = makeReceipt(payment, 1);
      if (!result || Object.entries(expected).some(([key, value]) => result[key] !== value)) {
        finish(connection, 'Vase returned an invalid fixture receipt.');
        return;
      }
      balance -= payment.totalAtoms;
      renderBalance();
      receipt.textContent = `${result.id} · ${formatXpi(payment.totalAtoms)} total`;
      receipt.hidden = false;
      finish(connection, 'Fixture payment approved. Broadcast was disabled.');
    } else if (data.type === 'connection-closed') {
      finish(connection, 'The wallet closed the connection. Connect Vase again.');
    } else if (data.type === 'handshake-error') {
      finish(connection, data.error);
    }
  };
  window.postMessage({ protocol, type: 'handshake-init', requestedChains: [caip2] }, origin, [channel.port2]);
});

receive.addEventListener('click', () => {
  if (!session?.ready || funded) return;
  funded = true;
  balance += credit;
  renderBalance();
  receive.disabled = true;
  request.disabled = false;
  status.textContent = 'You received 5 practice XPI. Request a payment to review it in Vase.';
});

request.addEventListener('click', () => {
  if (!session?.ready || session.id || balance < payment.totalAtoms) return;
  session.id = crypto.randomUUID();
  request.disabled = true;
  status.textContent = 'Review the fixture payment in Vase.';
  session.port.postMessage({
    protocol, method, id: session.id, caip2, broadcast: false,
    intent: { kind: intentKind, chainId, profile: profile.profile, recipient: recipientAddress, amount: '1' },
  });
});
