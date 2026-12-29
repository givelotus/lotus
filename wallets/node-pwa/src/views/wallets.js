// Wallets: create, open (load), close (unload), select.
//
// A wallet created or opened here is also added to the node's load-on-startup
// list, so it is open again after the node restarts. Closing it here takes it
// off. Wallets this browser never opened keep whatever setting they have.

import { html, useState } from '../vendor/htm-preact-standalone.mjs';
import { load as loadSaved, save } from '../lib/storage.js';
import { useAsync, ErrorText, Field, walletLabel } from '../ui/components.js';

// Creating an encrypted wallet tops up and encrypts the whole keypool, and
// loading a wallet may rescan; both can take minutes on a real node.
const SLOW = { timeoutMs: 30 * 60 * 1000 };

const openedHere = () => {
  const names = loadSaved('openedWallets', []);
  return Array.isArray(names) ? names : [];
};

function rememberOpened(name) {
  save('openedWallets', [...new Set([...openedHere(), name])]);
}

/** Close a wallet; only one that was opened here also stops loading at startup. */
async function closeWallet(rpc, name) {
  const opened = openedHere();
  const r = await rpc.call('unloadwallet', opened.includes(name) ? [name, false] : [name], SLOW);
  save('openedWallets', opened.filter((n) => n !== name));
  return r;
}

export function WalletsView({ app, state }) {
  const loaded = state.wallets ?? [];
  const dir = useAsync(() => app.rpc.call('listwalletdir'), [loaded.join('\u0000')]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const onDisk = (dir.value?.wallets ?? []).map((w) => w.name).filter((n) => !loaded.includes(n));

  const act = async (fn, ok) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r?.warning) app.toast(r.warning, 'warn', 8000);
      if (ok) app.toast(ok);
      app.refresh();
      dir.reload();
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const load = (name) => act(async () => {
    const r = await app.rpc.call('loadwallet', [name, true], SLOW);
    rememberOpened(name);
    app.selectWallet(name);
    return r;
  }, `Opened ${walletLabel(name)}`);
  const defaultExists = loaded.includes('') || (dir.value?.wallets ?? []).some((w) => w.name === '');
  const createDefault = () => act(async () => {
    // Recheck before creating: another tab may have opened or created it.
    const current = await app.rpc.call('listwallets');
    if (current.includes('')) {
      app.selectWallet('');
      return;
    }
    const disk = await app.rpc.call('listwalletdir');
    const r = disk.wallets.some((w) => w.name === '')
      ? await app.rpc.call('loadwallet', ['', true], SLOW)
      : await app.rpc.call('createwallet', ['', false, false, '', false, false, true], SLOW);
    rememberOpened('');
    app.selectWallet('');
    return r;
  }, 'Opened default wallet');
  const unload = (name) => {
    if (!confirm(`Close wallet ${walletLabel(name)}? It stays on disk and can be opened again.`)) return;
    act(async () => {
      const r = await closeWallet(app.rpc, name);
      if (state.wallet === name) app.selectWallet(null);
      return r;
    }, `Closed ${walletLabel(name)}`);
  };

  return html`
    <div class="wallets">
      <h1>Wallets</h1>
      <${ErrorText} error=${error} />
      <section class="card wallet-lists" aria-label="Wallets on this node">
        <div><h2>Open wallets</h2>
        ${loaded.length === 0 ? html`<p class="muted" data-testid="no-wallets">No wallet is loaded.</p>` : html`
          <ul class="plain">
            ${loaded.map((w) => html`
              <li key=${w}>
                <span class=${w === state.wallet ? 'selected' : ''}>${walletLabel(w)}</span>
                ${w !== state.wallet ? html`<button class="secondary small" onClick=${() => app.selectWallet(w)}>Select</button>` : html`<span class="badge ok">selected</span>`}
                <button class="secondary small" disabled=${busy} onClick=${() => unload(w)}>Close</button>
              </li>`)}
          </ul>`}
        </div>
        <div><h2>Wallets on the node's disk</h2>
        ${onDisk.length === 0 ? html`<p class="muted">No other wallets found in the node's wallet directory.</p>` : html`
          <ul class="plain">
            ${onDisk.map((w) => html`<li key=${w}>${walletLabel(w)} <button class="secondary small" disabled=${busy} onClick=${() => load(w)}>Open</button></li>`)}
          </ul>`}
        </div>
      </section>
      <${CreateWallet} app=${app} busy=${busy} act=${act} defaultExists=${defaultExists} defaultReady=${Boolean(dir.value)} createDefault=${createDefault} />
    </div>`;
}

function CreateWallet({ app, busy, act, defaultExists, defaultReady, createDefault }) {
  const [name, setName] = useState('');
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [noKeys, setNoKeys] = useState(false);
  const [blank, setBlank] = useState(false);
  const [descriptors, setDescriptors] = useState(false);
  const [localError, setLocalError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    if (pass !== pass2) { setLocalError('The passphrases do not match.'); return; }
    setLocalError(null);
    const n = name.trim();
    const ok = await act(async () => {
      const r = await app.rpc.call('createwallet', [n, noKeys, blank, pass, false, descriptors, true], SLOW);
      rememberOpened(r.name);
      app.selectWallet(r.name);
      return r;
    }, `Created wallet ${walletLabel(n)}`);
    if (ok) { setName(''); setPass(''); setPass2(''); }
  };
  return html`
    <form class="card" onSubmit=${submit} aria-labelledby="create-title">
      <h2 id="create-title">Create a wallet</h2>
      ${!defaultExists ? html`<div class="wallet-default">
        <p>Use the unnamed default wallet, or create a named wallet below.</p>
        <button type="button" disabled=${busy || !defaultReady} onClick=${createDefault}>Create default wallet</button>
      </div>` : null}
      <h3>Named wallet</h3>
      <div class="wallet-create-fields">
      <${Field} label="Wallet name" id="cw-name" hint="Created in the node's wallet directory">
        <input id="cw-name" value=${name} onInput=${(e) => setName(e.currentTarget.value)} autocomplete="off" required />
      <//>
      <${Field} label="Passphrase (optional, encrypts the wallet)" id="cw-pass">
        <input id="cw-pass" type="password" value=${pass} onInput=${(e) => setPass(e.currentTarget.value)} autocomplete="new-password" />
      <//>
      ${pass ? html`<${Field} label="Repeat passphrase" id="cw-pass2" error=${localError}>
        <input id="cw-pass2" type="password" value=${pass2} onInput=${(e) => setPass2(e.currentTarget.value)} autocomplete="new-password" />
      <//>` : null}
      </div>
      <div class="wallet-options">
      <label class="check"><input type="checkbox" checked=${noKeys} onChange=${(e) => setNoKeys(e.currentTarget.checked)} /> Disable private keys (watch-only)</label>
      <label class="check"><input type="checkbox" checked=${blank} onChange=${(e) => setBlank(e.currentTarget.checked)} /> Blank wallet (no keys or HD seed)</label>
      <label class="check"><input type="checkbox" checked=${descriptors} onChange=${(e) => setDescriptors(e.currentTarget.checked)} /> Descriptor wallet</label>
      </div>
      <div class="actions">
        <button type="submit" disabled=${busy || !name.trim()}>Create wallet</button>
        ${busy ? html`<span class="muted" aria-live="polite">Working… encrypting a new wallet can take several minutes.</span>` : null}
      </div>
    </form>`;
}
