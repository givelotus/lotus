// Background wiring of the extension vault: chrome.storage areas, the loopback Chronik checked
// against the pinned regtest profile, the auto-lock alarm and the settings page's port.
import { regtestProfile } from '../../src/connect-check.js';
import { formatAtomsInput } from '../../src/live-amount.js';
import { checkChronikUrl, chronikClient, DEFAULT_CHRONIK_URL } from './chronik.js';
import { payWithVault, vaultBalance } from './pay.js';
import { extensionVault } from './vault.js';

const AUTO_LOCK_ALARM = 'vase-vault-autolock';
const SETTINGS_PAGE = 'pop-settings.html';

const chronik = url => chronikClient({ url: checkChronikUrl(url), profile: regtestProfile });

let wallet;
/** The one vault of this extension: `{ vault, chronik, pay }`, as the Vase payer takes it. */
export function extensionWallet() {
  wallet ??= {
    vault: extensionVault({
      local: chrome.storage.local,
      session: chrome.storage.session,
      async checkpointOf(url) {
        const client = chronik(url);
        await client.status();
        return client.checkpoint();
      },
    }),
    chronik,
    pay: payWithVault,
  };
  return wallet;
}

async function scheduleLock(lockAt) {
  if (lockAt) await chrome.alarms.create(AUTO_LOCK_ALARM, { when: lockAt });
}

async function view() {
  const { vault } = extensionWallet();
  const state = await vault.state();
  const result = { vault: state, defaultChronikUrl: DEFAULT_CHRONIK_URL };
  if (state.status !== 'none') {
    try {
      const { balance, pending } = await vaultBalance(vault, chronik(state.chronikUrl));
      result.balance = `${formatAtomsInput(balance)} XPI`;
      result.pending = pending;
    } catch (error) {
      result.balanceError = error.message;
    }
  }
  return result;
}

const actions = {
  state: () => ({}),
  async create({ password, chronikUrl }) {
    const url = checkChronikUrl(chronikUrl || DEFAULT_CHRONIK_URL);
    const { recoveryCode } = await extensionWallet().vault.create({ password, chronikUrl: url });
    await scheduleLock((await extensionWallet().vault.state()).lockAt);
    return { recoveryCode };
  },
  async 'confirm-backup'({ suffix }) {
    await extensionWallet().vault.confirmBackup({ suffix });
    return {};
  },
  async unlock({ password }) {
    const { lockAt } = await extensionWallet().vault.unlock({ password });
    await scheduleLock(lockAt);
    return {};
  },
  async lock() {
    await extensionWallet().vault.lock();
    await chrome.alarms.clear(AUTO_LOCK_ALARM);
    return {};
  },
  async reveal({ password }) {
    return extensionWallet().vault.revealBackup({ password });
  },
  async reset({ confirm }) {
    await extensionWallet().vault.reset({ confirm });
    await chrome.alarms.clear(AUTO_LOCK_ALARM);
    return {};
  },
};

/** The settings page's vault port. Returns false for ports it does not own. */
export function bindVaultPort(port) {
  if (port.name !== 'vase-vault') return false;
  const { sender } = port;
  if (sender.frameId !== 0 || sender.url !== chrome.runtime.getURL(SETTINGS_PAGE)) {
    port.disconnect();
    return true;
  }
  port.onMessage.addListener(async message => {
    const action = actions[message?.type];
    if (!action) return;
    let reply;
    try {
      reply = { id: message.id, type: message.type, ok: true, result: await action(message) };
    } catch (error) {
      reply = { id: message.id, type: message.type, ok: false, error: error.message };
    }
    try {
      port.postMessage({ ...reply, state: await view() });
    } catch { /* the page closed */ }
  });
  return true;
}

/** Register the auto-lock listener. Call once, synchronously, at the top level of the worker. */
export function installVault() {
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === AUTO_LOCK_ALARM) extensionWallet().vault.enforceLock().catch(() => {});
  });
}
