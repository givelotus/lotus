import { request } from 'node:http';

// Daemon credentials and request bodies must stay off environment proxies.
export async function fetchLoopbackNode(url, { method = 'GET', headers, body, signal, maxResponseBytes = 4_194_304 } = {}) {
  const target = new URL(url);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.username || target.password) {
    throw new Error('Use a direct loopback node endpoint.');
  }
  const outgoingHeaders = new Headers(headers);
  if (body !== undefined) outgoingHeaders.set('content-length', String(Buffer.byteLength(body)));
  const response = await new Promise((resolve, reject) => {
    const incoming = request(target, { method, headers: Object.fromEntries(outgoingHeaders), signal, agent: false }, resolve);
    incoming.once('error', reject);
    incoming.end(body);
  });
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > maxResponseBytes) {
      response.destroy();
      throw new Error('The node response exceeds the local read limit.');
    }
    chunks.push(chunk);
  }
  const contentType = response.headers['content-type'];
  return new Response(chunks.length ? Buffer.concat(chunks) : null, {
    status: response.statusCode,
    headers: contentType ? { 'content-type': contentType } : undefined,
  });
}
