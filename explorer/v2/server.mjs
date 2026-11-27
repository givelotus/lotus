import http from 'node:http';
import {readFile} from 'node:fs/promises';

const args = process.argv.slice(2);
const deployed = args.includes('--deployed');
const portIndex = args.indexOf('--port');
const apiIndex = args.indexOf('--api');
const port = deployed ? process.env.PORT ?? '8080' : args[portIndex + 1];
if ((!deployed && portIndex < 0) || !/^\d+$/.test(port ?? '') || Number(port) > 65535) {
  throw new Error('Supply --port 0 (ephemeral) or a local port.');
}
const endpoint = deployed ? process.env.CHRONIK_ORIGIN : args[apiIndex + 1];
const api = deployed || apiIndex >= 0 ? new URL(endpoint) : undefined;
const loopback = ['127.0.0.1', 'localhost', '[::1]'];
if (api && (!['http:', 'https:'].includes(api.protocol) || api.username || api.password ||
    api.search || api.hash || api.pathname !== '/')) {
  throw new Error('Chronik must use an HTTP(S) origin without credentials, a path, or a query.');
}
if (api && !deployed && (api.protocol !== 'http:' || !loopback.includes(api.hostname))) {
  throw new Error('Private proxy requires a loopback HTTP origin without credentials.');
}

const binding = {
  chain_id: process.env.CHRONIK_CHAIN_ID,
  genesis: process.env.CHRONIK_GENESIS,
  profile_id: process.env.CHRONIK_PROFILE_ID,
};
if (deployed && Object.values(binding).some(value => !/^[0-9a-f]{64}$/.test(value ?? ''))) {
  throw new Error('Set CHRONIK_CHAIN_ID, CHRONIK_GENESIS, and CHRONIK_PROFILE_ID to the expected Chronik binding.');
}

const apiPrefix = '/v2/explorer/v1';
const branchQueries = new Set([apiPrefix + '/branches/outputs', apiPrefix + '/branches/utxos']);
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/dist/app.js', ['dist/app.js', 'text/javascript']],
  ['/dist/client.js', ['dist/client.js', 'text/javascript']],
]);
const files = new Map(await Promise.all([...assets].map(async ([path, [file, type]]) => {
  const content = await readFile(new URL(file, import.meta.url), 'utf8');
  return [path, {
    type,
    content: deployed && file === 'index.html' ? content
      .replace('Private V2 explorer', 'V2 explorer')
      .replace('PRIVATE · NATIVE PROTOCOL V2', 'NATIVE PROTOCOL V2')
      .replace('<form id="connect">', '<form id="connect" hidden>') : content,
  }];
})));
const connectPolicy = deployed ? "'self'" : "'self' http://127.0.0.1:* http://localhost:*";

function unavailable(res, meaning) {
  if (!res.headersSent) res.writeHead(503, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({
    api_version: '1',
    error: {code: 'index_unavailable', meaning},
    snapshot: null,
    coverage: null,
  }));
}

async function readUpstream(path, options) {
  const remote = await fetch(new URL(path, api), {...options, redirect: 'error'});
  if (!remote.body) return {status: remote.status, bytes: Buffer.alloc(0)};
  const reader = remote.body.getReader();
  const parts = [];
  let total = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.length;
    if (total > 262144) {
      await reader.cancel();
      throw new Error('Upstream response limit');
    }
    parts.push(value);
  }
  return {status: remote.status, bytes: Buffer.concat(parts)};
}

async function ready() {
  const {status, bytes} = await readUpstream(apiPrefix + '/status', {signal: AbortSignal.timeout(1500)});
  if (status !== 200) return false;
  const state = JSON.parse(bytes);
  return state.api_version === '1' && state.ready === true &&
    Object.entries(binding).every(([key, value]) => state.binding?.[key] === value);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; connect-src " + connectPolicy +
    "; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");

  try {
    if (req.url.length > 32768) {
      res.writeHead(413).end();
      return;
    }
    const incoming = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && deployed) {
      if (incoming.pathname === '/healthz') {
        res.writeHead(200).end('ok');
        return;
      }
      if (incoming.pathname === '/readyz') {
        if (await ready()) res.writeHead(200).end('ready');
        else unavailable(res, 'Chronik is unready or its network binding differs from the configured binding');
        return;
      }
    }
    if (incoming.pathname.startsWith(apiPrefix + '/') && api) {
      if (req.method !== 'GET' && (req.method !== 'POST' || !branchQueries.has(incoming.pathname))) {
        res.writeHead(405).end();
        return;
      }
      const chunks = [];
      let bytes = 0;
      const deadline = setTimeout(() => {
        unavailable(res, 'Explorer proxy incoming body deadline exceeded');
        req.destroy();
      }, 15000);
      deadline.unref();
      try {
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 32768) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
      } finally {
        clearTimeout(deadline);
      }
      if (req.aborted || res.writableEnded) return;

      const abort = new AbortController();
      res.on('close', () => abort.abort());
      const remote = await readUpstream(incoming.pathname + incoming.search, {
        method: req.method,
        headers: {'Content-Type': 'application/json'},
        body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
      });
      res.writeHead(remote.status, {'Content-Type': 'application/json'}).end(remote.bytes);
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405).end();
      return;
    }
    const entry = files.get(incoming.pathname);
    if (!entry) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {'Content-Type': entry.type}).end(entry.content);
  } catch {
    if (!res.writableEnded && !res.destroyed) unavailable(res, 'Explorer proxy unavailable');
  }
});

server.listen(Number(port), deployed ? '0.0.0.0' : '127.0.0.1', () => {
  const address = server.address();
  console.log(`Lotus V2 explorer: http://${address.address}:${address.port}/`);
});
process.on('SIGTERM', () => server.close());
