import { caip2, chainId, lifetimeMs, merchantUrl, method, origin, protocol, supportedHandshake, validateRequest } from '../src/protocol.js';
import { makeReceipt, profile } from '../src/profile.js';
import { checkConnectIdentity, liveConnectOrigin, liveConnectUrl } from '../src/connect-check.js';
import { bindPopPort, installPopClient } from './pop/client.js';
import { bindVaultPort, installVault } from './wallet/service.js';

installPopClient();
installVault();

const approvalUrl = chrome.runtime.getURL('index.html#approval');
const active = new Map();
const approvals = new Map();

function finish(session, error, result) {
  if (session.finished) return;
  session.finished = true;
  active.delete(session.tabId);
  clearTimeout(session.timer);

  if (session.popup) {
    approvals.delete(session.popup.tabId);
    chrome.windows.remove(session.popup.windowId).catch(() => {});
  }
  if (!session.disconnected && session.id) {
    session.port.postMessage({ protocol, id: session.id, error, result });
  }
  if (!session.disconnected) session.port.disconnect();
}

async function openApproval(session) {
  const popup = await chrome.windows.create({ url: 'about:blank', type: 'popup', width: 435, height: 730 });
  if (session.finished) {
    await chrome.windows.remove(popup.id);
    return;
  }
  const [tab] = popup.tabs;
  session.popup = { windowId: popup.id, tabId: tab.id };
  approvals.set(tab.id, session);
  await chrome.tabs.update(tab.id, { url: approvalUrl });
}

function bindMerchant(port) {
  const { sender } = port;
  if (sender.origin !== origin || sender.url !== merchantUrl || sender.frameId !== 0
      || !sender.tab || active.has(sender.tab.id)) {
    port.disconnect();
    return;
  }
  const session = { port, tabId: sender.tab.id, created: Date.now() };
  session.timer = setTimeout(() => finish(session, 'Request expired.'), lifetimeMs);
  active.set(session.tabId, session);

  port.onDisconnect.addListener(() => {
    session.disconnected = true;
    finish(session);
  });
  port.onMessage.addListener((message) => {
    if (!session.ready) {
      if (message?.type !== 'handshake' || message.origin !== sender.origin
          || message.href !== sender.url || message.isTopFrame !== true || !supportedHandshake(message)) {
        finish(session);
        return;
      }
      session.ready = true;
      port.postMessage({
        protocol, type: 'handshake-ack', supportedChains: [caip2],
        chainId, profile: profile.profile, methods: [method], fixtureOnly: true,
      });
      return;
    }
    if (message.type !== 'request' || session.id || session.finished) return;
    session.id = typeof message.request?.id === 'string' ? message.request.id.slice(0, 80) : '';
    try {
      if (Date.now() - session.created >= lifetimeMs) throw new Error('Request expired.');
      session.payment = validateRequest(message.request);
    } catch (failure) {
      finish(session, failure.message);
      return;
    }
    openApproval(session).catch(() => finish(session, 'Could not open the approval window.'));
  });
}

function bindApproval(port) {
  const { sender } = port;
  const session = approvals.get(sender.tab?.id);
  if (!session || session.approval || sender.url !== approvalUrl || sender.frameId !== 0) {
    port.disconnect();
    return;
  }
  session.approval = port;
  port.postMessage({ type: 'review', origin, payment: session.payment });
  port.onDisconnect.addListener(() => finish(session, 'Request cancelled.'));
  port.onMessage.addListener((decision) => {
    if (session.finished) return;
    if (Date.now() - session.created >= lifetimeMs) {
      finish(session, 'Request expired.');
      return;
    }
    if (decision.approved !== true) {
      finish(session, 'Request declined.');
      return;
    }
    finish(session, undefined, makeReceipt(session.payment, 1));
  });
}

function bindIdentityCheck(port) {
  const { sender } = port;
  if (sender.origin !== liveConnectOrigin || sender.url !== liveConnectUrl
      || sender.frameId !== 0 || !sender.tab || active.has(sender.tab.id)) {
    port.disconnect();
    return;
  }

  const tabId = sender.tab.id;
  const session = { port, tabId };
  session.timer = setTimeout(() => finish(session), lifetimeMs);
  active.set(tabId, session);
  port.onDisconnect.addListener(() => {
    session.disconnected = true;
    finish(session);
  });
  port.onMessage.addListener((message) => {
    if (session.finished) return;
    if (message?.type === 'handshake' && message.origin === sender.origin
        && message.href === sender.url && message.isTopFrame === true && supportedHandshake(message)) {
      // A rejected local connection check exposes neither a chain grant nor wallet capabilities.
      port.postMessage({
        protocol, type: 'handshake-error', localDiagnostic: true, ...checkConnectIdentity(message.identity),
      });
    }
    finish(session);
  });
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'vase-merchant') bindMerchant(port);
  else if (port.name === 'vase-identity-check') bindIdentityCheck(port);
  else if (port.name === 'vase-approval') bindApproval(port);
  else if (!bindPopPort(port) && !bindVaultPort(port)) port.disconnect();
});
