import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';

const privateAddress = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/;

export async function configuredNodeRelay(origin, secretFile) {
  if (!secretFile) throw new Error('Set the private wallet relay credential file.');
  const url = new URL(origin);
  if (url.protocol !== 'http:' || !isIPv4(url.hostname) || !privateAddress.test(url.hostname)
      || !url.port || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error('Set the wallet relay to a private IPv4 address and port.');
  }
  const secret = (await readFile(secretFile, 'utf8')).trim();
  if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error('Invalid wallet relay credential.');
  const key = Buffer.from(secret, 'hex');
  return (path, options = {}) => {
    const method = options.method ?? 'GET';
    const payload = options.body ?? Buffer.alloc(0);
    const route = '/vase/v1' + path;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const digest = createHash('sha256').update(payload).digest('hex');
    const mac = createHmac('sha256', key)
      .update(['lotus-vase-relay-v1', timestamp, method, route, digest].join('\n'))
      .digest('hex');
    const headers = new Headers(options.headers);
    headers.set('X-Vase-Relay-Time', timestamp);
    headers.set('X-Vase-Relay-Mac', mac);
    return fetch(url.origin + route, { ...options, headers, redirect: 'error' });
  };
}
