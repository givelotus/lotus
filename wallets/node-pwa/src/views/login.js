// Login: one-time link (handled at boot) or RPC credentials.

import { html, useState } from '../vendor/htm-preact-standalone.mjs';
import { rememberedBrand } from '../lib/brand.js';

export function LoginView({ app, state }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const brand = rememberedBrand();
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    await app.loginPassword(user.trim(), password);
    setBusy(false);
  };
  return html`
    <main class="center-page">
      <form class="card login" onSubmit=${submit} aria-labelledby="login-title">
        ${brand ? html`<div class="brand"><img src=${`icons/${brand.id}.svg`} alt="" width="28" height="28" />${brand.name}</div>` : null}
        <h1 id="login-title">Log in to your node</h1>
        <p class="muted">
          Open the link printed by <code>${brand?.daemon ?? 'lotusd'} -gui</code>${brand ? null : html` (<code>ecashd -gui</code> on eCash)`}${' '}
          or by ${brand ? html`<code>${brand.cli} getwalletpwaurl</code>` : html`the <code>getwalletpwaurl</code> command`}, or log in with an
          RPC user and password. To use the node's cookie file, leave the user empty and paste the whole${' '}
          <code>__cookie__:…</code> line as the password.
        </p>
        ${state.loginError ? html`<p class="error" role="alert">${state.loginError}</p>` : null}
        <label for="login-user">RPC user</label>
        <input id="login-user" autocomplete="username" value=${user} onInput=${(e) => setUser(e.currentTarget.value)} />
        <label for="login-password">Password or cookie line</label>
        <input id="login-password" type="password" autocomplete="current-password" value=${password}
               onInput=${(e) => setPassword(e.currentTarget.value)} />
        <button type="submit" disabled=${busy || !password}>${busy ? 'Logging in…' : 'Log in'}</button>
      </form>
    </main>`;
}
