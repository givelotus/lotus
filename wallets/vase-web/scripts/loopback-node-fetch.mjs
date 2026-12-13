import { request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';

async function isNativeIndexUnavailable(response) {
  if (response.status !== 503) return false;
  const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mediaType === 'application/json') {
    const problem = await response.clone().json().catch(() => null);
    return (problem?.code ?? problem?.error?.code) === 'index_unavailable';
  }
  if (mediaType === 'application/x-protobuf') {
    // The raw loopback transport also ships without the Vase SDK in Citizens.
    const { LotusProto } = await import('@givelotus/chronik-client');
    try {
      const bytes = new Uint8Array(await response.clone().arrayBuffer());
      return LotusProto.LotusError.decode(bytes).code === 'index_unavailable';
    } catch {
      return false;
    }
  }
  return false;
}

export async function retryNativeIndexRead(read, signal) {
  let response = await read();
  // Chronik's native Explorer uses a try-lock even when the tip is stable.
  // Another reader or a block connection may briefly hold the index lock.
  for (const delay of [25, 75, 150, 250]) {
    if (!await isNativeIndexUnavailable(response)) break;
    await response.body?.cancel();
    await wait(delay, undefined, { signal });
    response = await read();
  }
  return response;
}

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
