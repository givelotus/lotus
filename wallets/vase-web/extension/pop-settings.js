// Grants, tokens and purchase records of the x402 / POP client, with revocation.
const $ = id => document.getElementById(id);
const port = chrome.runtime.connect({ name: 'vase-pop-settings' });
const when = unix => new Date(unix * 1000).toLocaleString();

function row(cells, action) {
  const tr = document.createElement('tr');
  for (const text of cells) {
    const td = document.createElement('td');
    td.textContent = text;
    tr.append(td);
  }
  if (action) {
    const td = document.createElement('td');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = action.label;
    button.setAttribute('aria-label', `${action.label} ${cells[0]} ${cells[1]}`);
    button.addEventListener('click', () => port.postMessage(action.message));
    td.append(button);
    tr.append(td);
  }
  return tr;
}

function fill(id, rows, empty) {
  const body = $(id);
  body.replaceChildren(...(rows.length ? rows : [row([empty])]));
}

port.onMessage.addListener(state => {
  if (state?.type !== 'state') return;
  fill('grants', state.grants.map(grant => row(
    [grant.site, grant.aud, grant.maxPerPurchase, `${grant.spent} / ${grant.maxSpend}`, when(grant.expiresAtUnix)],
    { label: 'Revoke', message: { type: 'revoke-grant', id: grant.id } },
  )), 'No grants.');
  fill('tokens', state.tokens.map(token => row(
    [token.site, token.aud, token.scope, `${token.remaining} of ${token.units}${token.live ? '' : ' (spent or expired)'}`, when(token.exp)],
    { label: 'Forget', message: { type: 'forget-token', id: token.id } },
  )), 'No tokens.');
  fill('purchases', state.purchases.map(record => row([
    record.site, record.aud, record.price, record.error ? `${record.state} (${record.error})` : record.state, record.txid || '—',
  ])), 'No purchases.');
  $('announce').checked = state.settings.announce;
  $('demo-payer').checked = state.settings.demoPayer;
});

$('announce').addEventListener('change', () => port.postMessage({ type: 'settings', announce: $('announce').checked }));
$('demo-payer').addEventListener('change', () => port.postMessage({ type: 'settings', demoPayer: $('demo-payer').checked }));

// ---- the extension's own wallet ----
const vault = chrome.runtime.connect({ name: 'vase-vault' });
let nextId = 1;
let shownPhrase = '';

function showVault({ vault: state, balance, balanceError, pending, defaultChronikUrl }) {
  const none = state.status === 'none';
  const unlocked = state.status === 'unlocked';
  $('vault-status').textContent = none ? 'No wallet yet.'
    : unlocked ? `Unlocked until ${new Date(state.lockAt).toLocaleTimeString()}.` : 'Locked.';
  $('vault-create').hidden = !none;
  if (none && !$('create-chronik').value) $('create-chronik').value = defaultChronikUrl;
  $('vault-unlock').hidden = state.status !== 'locked';
  $('vault-details').hidden = none;
  $('vault-lock').hidden = !unlocked;
  $('vault-reveal').hidden = none;
  $('vault-reset').hidden = none;
  $('backup-warning').hidden = none || state.backupConfirmed || Boolean(shownPhrase);
  if (none) return;
  $('vault-address').textContent = state.receiveAddress;
  $('vault-chronik').textContent = state.chronikUrl;
  $('vault-balance').textContent = balanceError ? `Unavailable: ${balanceError}`
    : `${balance}${pending ? ` (${pending} payment${pending === 1 ? '' : 's'} not yet mined)` : ''}`;
}

function showPhrase(phrase, confirm) {
  shownPhrase = phrase;
  $('backup-phrase').textContent = phrase;
  $('backup-confirm').hidden = !confirm;
  $('vault-backup').hidden = !phrase;
}

vault.onMessage.addListener(reply => {
  $('vault-error').hidden = reply.ok !== false;
  $('vault-error').textContent = reply.ok === false ? reply.error : '';
  if (reply.ok && reply.result?.recoveryCode) showPhrase(reply.result.recoveryCode, reply.type === 'create' || !reply.state?.vault.backupConfirmed);
  if (reply.ok && reply.type === 'confirm-backup') showPhrase('', false);
  if (reply.ok && (reply.type === 'lock' || reply.type === 'reset')) showPhrase('', false);
  if (reply.state) showVault(reply.state);
});

function send(type, fields = {}) {
  vault.postMessage({ id: nextId++, type, ...fields });
}

function onSubmit(id, handler) {
  $(id).addEventListener('submit', event => {
    event.preventDefault();
    handler();
  });
}
onSubmit('vault-create', () => {
  send('create', { password: $('create-password').value, chronikUrl: $('create-chronik').value.trim() });
  $('create-password').value = '';
});
onSubmit('vault-unlock', () => { send('unlock', { password: $('unlock-password').value }); $('unlock-password').value = ''; });
onSubmit('vault-reveal', () => { send('reveal', { password: $('reveal-password').value }); $('reveal-password').value = ''; });
onSubmit('backup-confirm', () => { send('confirm-backup', { suffix: $('backup-suffix').value }); $('backup-suffix').value = ''; });
onSubmit('vault-reset', () => { send('reset', { confirm: $('reset-confirm').value }); $('reset-confirm').value = ''; });
$('vault-lock').addEventListener('click', () => send('lock'));
send('state');
