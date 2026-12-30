// Wallets: create, open (load), close (unload), select, back up, encrypt, restore.
//
// A wallet created or opened here is also added to the node's load-on-startup
// list, so it is open again after the node restarts. Closing it here takes it
// off. Wallets this browser never opened keep whatever setting they have.

import { html, useState } from '../vendor/htm-preact-standalone.mjs';
import { load as loadSaved, save } from '../lib/storage.js';
import { nodeFiles, planBackup, planRestore, suggestBackup, writeBackup } from '../lib/backup-path.js';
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
      ${state.wallet !== null && loaded.includes(state.wallet) ? html`
        <${ProtectWallet} key=${state.wallet} app=${app} chain=${`${state.profile.network.kind}-${state.profile.chain}`} name=${state.wallet} busy=${busy} act=${act} />` : null}
      <${CreateWallet} app=${app} busy=${busy} act=${act} defaultExists=${defaultExists} defaultReady=${Boolean(dir.value)} createDefault=${createDefault} />
      <${RestoreWallet} app=${app} busy=${busy} act=${act} known=${[...loaded, ...onDisk]} />
    </div>`;
}

/** How the node's computer names files; asked from the node for every use. */
const askNodeFiles = async (rpc) => nodeFiles({ rpc, logpath: (await rpc.call('getrpcinfo')).logpath });

/** Back up and encrypt the selected wallet. */
function ProtectWallet({ app, chain, name, busy, act }) {
  const info = useAsync(() => app.rpc.call('getwalletinfo', [], { wallet: name }), [name]);
  const suggested = useAsync(async () => suggestBackup(await askNodeFiles(app.rpc), { chain, wallet: name }), [chain, name]);
  const [path, setPath] = useState(null);
  const [saved, setSaved] = useState('');
  const [problem, setProblem] = useState(null);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [passError, setPassError] = useState(null);
  const [encrypted, setEncrypted] = useState(false);
  const destination = path ?? suggested.value ?? '';
  const canEncrypt = info.value && info.value.unlocked_until === undefined && info.value.private_keys_enabled !== false;

  const backup = async (e) => {
    e.preventDefault();
    setSaved('');
    setProblem(null);
    await act(async () => {
      try {
        const files = await askNodeFiles(app.rpc);
        const target = await planBackup(files, { typed: destination.trim(), chain, wallet: name });
        setSaved(await writeBackup(files, app.rpc, target, { ...SLOW, wallet: name }));
        setEncrypted(false);
        setPath(null);
        suggested.reload();
      } catch (e) {
        setProblem(e);
      }
    });
  };
  const encrypt = async (e) => {
    e.preventDefault();
    if (pass !== pass2) { setPassError('The passphrases do not match.'); return; }
    setPassError(null);
    if (!confirm(`Encrypt ${walletLabel(name)}? Without the passphrase nobody can spend its coins, and it cannot be reset.`)) return;
    const secret = pass;
    setPass('');
    setPass2('');
    const ok = await act(() => app.rpc.call('encryptwallet', [secret], { ...SLOW, wallet: name }), `Encrypted ${walletLabel(name)}`);
    if (ok) { setSaved(''); setEncrypted(true); }
    info.reload();
  };
  return html`
    <section class="card" aria-labelledby="protect-title">
      <h2 id="protect-title">Back up and encrypt: ${walletLabel(name)}</h2>
      ${encrypted ? html`<p class="banner warn" role="alert" data-testid="backup-again">The wallet is encrypted and now makes new addresses from a new seed.
        Make a new backup now: older backups do not cover new addresses.</p>` : null}
      <form onSubmit=${backup}>
        <h3>Back up</h3>
        <p>The backup is a file on the computer that runs the node, not in this browser. Anyone who has it can spend the coins
          ${canEncrypt ? ', because this wallet is not encrypted' : ' if they also know the passphrase'}. Copy it to another device and keep it safe.</p>
        <${Field} label="Backup file on the node's computer" id="backup-path" hint="A folder or a new file. In a folder, the backup gets a name with the wallet, date and time.">
          <input id="backup-path" class="mono" value=${destination} onInput=${(e) => setPath(e.currentTarget.value)} autocomplete="off" spellcheck=${false} required />
        <//>
        <div class="actions"><button type="submit" disabled=${busy || !destination.trim()}>Back up wallet</button></div>
        <${ErrorText} error=${problem} />
        ${problem?.suggestion ? html`<p>This works: <span class="mono wrap">${problem.suggestion}</span>
          ${' '}<button type="button" class="secondary small" onClick=${() => { setPath(problem.suggestion); setProblem(null); }}>Use it</button></p>` : null}
        ${saved ? html`<p role="status">Backup saved: <span class="mono wrap">${saved}</span></p>` : null}
      </form>
      ${canEncrypt ? html`<form onSubmit=${encrypt}>
        <h3>Encrypt</h3>
        <p>A passphrase will be needed for every payment. Write it down: if you lose it, the coins are lost. Backups made before this stay unencrypted.</p>
        <div class="wallet-create-fields">
        <${Field} label="New passphrase" id="encrypt-pass">
          <input id="encrypt-pass" type="password" value=${pass} onInput=${(e) => setPass(e.currentTarget.value)} autocomplete="new-password" required />
        <//>
        <${Field} label="Repeat new passphrase" id="encrypt-pass2" error=${passError}>
          <input id="encrypt-pass2" type="password" value=${pass2} onInput=${(e) => setPass2(e.currentTarget.value)} autocomplete="new-password" required />
        <//>
        </div>
        <div class="actions"><button type="submit" disabled=${busy || !pass || !pass2}>Encrypt wallet</button></div>
      </form>` : null}
    </section>`;
}

function RestoreWallet({ app, busy, act, known }) {
  const [name, setName] = useState('');
  const [file, setFile] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    const n = name.trim();
    const ok = await act(async () => {
      const path = await planRestore(await askNodeFiles(app.rpc), { typed: file.trim(), name: n, known });
      const r = await app.rpc.call('restorewallet', [n, path, true], SLOW);
      rememberOpened(r.name);
      app.selectWallet(r.name);
      return r;
    }, `Restored ${walletLabel(n)}`);
    if (ok) { setName(''); setFile(''); }
  };
  return html`
    <form class="card" onSubmit=${submit} aria-labelledby="restore-title">
      <h2 id="restore-title">Restore a backup</h2>
      <p>The backup is opened as a new wallet; your other wallets do not change. The file must be on the computer that runs the node.
        If the backup is encrypted, you still need its passphrase to spend.</p>
      <div class="wallet-create-fields">
      <${Field} label="Name for the restored wallet" id="restore-name">
        <input id="restore-name" value=${name} onInput=${(e) => setName(e.currentTarget.value)} autocomplete="off" required />
      <//>
      <${Field} label="Backup file to restore" id="restore-file" hint="Full path on the node's computer">
        <input id="restore-file" class="mono" value=${file} onInput=${(e) => setFile(e.currentTarget.value)} autocomplete="off" spellcheck=${false} required />
      <//>
      </div>
      <div class="actions">
        <button type="submit" disabled=${busy || !name.trim() || !file.trim()}>Restore wallet</button>
        ${busy ? html`<span class="muted" aria-live="polite">Working… reading the chain for a restored wallet can take several minutes.</span>` : null}
      </div>
    </form>`;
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
