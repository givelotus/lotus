// Extension-owned approval window for x402 / POP purchases (POP v2 P-64).
// Controls stay inert for at least 500 ms after the window appears or regains focus.
const INERT_MS = 500;
const $ = id => document.getElementById(id);
const port = chrome.runtime.connect({ name: 'vase-pop-approval' });
let review;
let inertTimer;
let decided = false;

function makeInert() {
  $('controls').disabled = true;
  clearTimeout(inertTimer);
  inertTimer = setTimeout(() => {
    if (!decided && review?.payerReady !== undefined) {
      $('controls').disabled = false;
      $('approve').disabled = !review.payerReady;
    }
  }, INERT_MS);
}

window.addEventListener('focus', makeInert);
window.addEventListener('blur', () => { $('controls').disabled = true; clearTimeout(inertTimer); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') makeInert(); });

function show(message) {
  review = message;
  const purchase = message.kind === 'purchase';
  $('title').textContent = purchase ? 'Buy prepaid access' : 'Pay for this page';
  $('site').textContent = message.site;
  $('aud').textContent = message.aud;
  $('price').textContent = message.price;
  $('network').textContent = message.network === 'lotus:regtest' ? 'Lotus regtest (lab)' : message.network;
  $('units').textContent = purchase
    ? `${message.units} units (this request uses ${message.cost}), valid ${Math.round(message.ttlSeconds / 3600 * 10) / 10} h`
    : `1 request: ${message.resource}`;
  $('payer').textContent = message.payerLabel;
  $('payer-reason').hidden = message.payerReady;
  $('payer-reason').textContent = message.payerReason;
  $('grant-section').hidden = !purchase || !message.payerReady;
  if (purchase) {
    $('per-purchase').value = message.grantDefaults.maxPerPurchaseXpi;
    $('total').value = message.grantDefaults.maxSpendXpi;
    $('ttl').value = String(message.grantDefaults.ttlSeconds);
  }
  $('status').textContent = purchase
    ? `${message.site} asks to buy prepaid access to ${message.aud}.`
    : `${message.site} asks for a single payment.`;
  $('review').hidden = false;
  makeInert();
}

$('grant').addEventListener('change', () => { $('grant-fields').hidden = !$('grant').checked; });

function decide(approved) {
  if (decided || $('controls').disabled) return;
  const decision = { type: 'decision', approved };
  if (approved && $('grant').checked && !$('grant-section').hidden) {
    decision.grant = {
      maxPerPurchaseXpi: $('per-purchase').value.trim(),
      maxSpendXpi: $('total').value.trim(),
      ttlSeconds: Number($('ttl').value),
    };
  }
  $('error').textContent = '';
  port.postMessage(decision);
}

$('form').addEventListener('submit', event => {
  event.preventDefault();
  decide(true);
});
$('decline').addEventListener('click', () => decide(false));

port.onMessage.addListener(message => {
  if (message?.type === 'review' && !review) show(message);
  else if (message?.type === 'error') $('error').textContent = message.message;
});
port.onDisconnect.addListener(() => {
  decided = true;
  $('controls').disabled = true;
  $('status').textContent = 'This request has ended.';
  window.close();
});
makeInert();
