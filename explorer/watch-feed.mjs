import {decodeWatchEvent, encodeWatchSubscriptions} from './chronik-proto.mjs';
import {DEFAULT_NODE_HASH_ORDER} from './node-hash.mjs';

const subscribers = 32;
const maxFrameBytes = 65536;
const revisionInterval = 20000;
const maxAge = 240000;
let active = 0;

// Stream a bounded set of watches from the same configured and qualified
// source used for HTTP reads. The browser never supplies an upstream URL.
export async function serveWatchFeed(req, res, search, {api, mount, order = DEFAULT_NODE_HASH_ORDER, watchResetBranch, ready}) {
  if (req.method !== 'GET') { res.writeHead(405, {Allow: 'GET'}).end(); return; }
  if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
    res.writeHead(403).end(); return;
  }
  const txids = search.getAll('txid');
  const branches = search.getAll('branch');
  if ((!txids.length && !branches.length) || txids.length > 12 || branches.length > 4 ||
      [...search.keys()].some(name => name !== 'txid' && name !== 'branch') ||
      [...txids, ...branches].some(value => !/^[a-f0-9]{64}$/.test(value))) {
    res.writeHead(400).end(); return;
  }
  if (active >= subscribers) { res.writeHead(503).end(); return; }
  active++;

  const abort = new AbortController();
  let socket, timer, deadline;
  const close = () => {
    if (abort.signal.aborted) return;
    abort.abort();
    active--;
    clearTimeout(timer);
    clearTimeout(deadline);
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (!res.writableEnded && !res.destroyed) {
      if (!res.headersSent) res.writeHead(503);
      res.end();
    }
  };
  res.once('close', close);
  const write = payload => { if (!res.write(payload)) close(); };
  try {
    const verified = (await ready(abort.signal))?.state;
    if (!verified || abort.signal.aborted) { if (!res.headersSent) res.writeHead(503); close(); return; }
    const target = new URL(mount + '/ws', api);
    target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(target);
    socket.binaryType = 'arraybuffer';
    deadline = setTimeout(close, 4000);
    const exactIds = new Set(txids);
    const subscriptions = encodeWatchSubscriptions([...exactIds],
      [...new Set(branches)], watchResetBranch ? 'branch' : 'v2-branch', order);
    socket.addEventListener('close', close);
    socket.addEventListener('error', () => {
      if (!res.headersSent) res.writeHead(503);
      close();
    });
    socket.addEventListener('open', async () => {
      try {
        const fresh = (await ready(abort.signal))?.state;
        if (abort.signal.aborted) return;
        if (!fresh || fresh.service_epoch !== verified.service_epoch || socket.readyState !== WebSocket.OPEN) {
          res.writeHead(503);
          close();
          return;
        }
        for (const sub of subscriptions) socket.send(sub);
        clearTimeout(deadline);
        deadline = setTimeout(close, maxAge);
        res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no'});
        write('retry: 5000\n: connected\n\n');
        const check = async () => {
          try {
            const state = (await ready(abort.signal))?.state;
            if (abort.signal.aborted) return;
            if (!state || state.service_epoch !== verified.service_epoch) { close(); return; }
            write(': connected\n\n');
            if (!abort.signal.aborted) timer = setTimeout(check, revisionInterval);
          } catch { close(); }
        };
        timer = setTimeout(check, revisionInterval);
      } catch {
        if (!res.headersSent) res.writeHead(503);
        close();
      }
    });
    socket.addEventListener('message', ({data}) => {
      if (!res.headersSent || abort.signal.aborted) return;
      if (!(data instanceof ArrayBuffer) || data.byteLength > maxFrameBytes) { close(); return; }
      try {
        const event = decodeWatchEvent(data, order);
        if (event && (!event.txid || branches.length || exactIds.has(event.txid))) {
          write('data: ' + JSON.stringify(event) + '\n\n');
        }
      } catch { close(); }
    });
  } catch {
    if (!res.headersSent) res.writeHead(503);
    close();
  }
}
