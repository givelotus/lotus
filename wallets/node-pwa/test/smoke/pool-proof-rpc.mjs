import assert from 'node:assert/strict';

const priorPoolHashFields = new Map([
  ['getminingjob', 'prev_block_hash'],
  ['submitminingshare', 'block_hash'],
]);

export function presentPriorPoolHash(method, body) {
  const field = priorPoolHashFields.get(method);
  const nodeHash = field && JSON.parse(body).result?.[field];
  if (nodeHash == null) return null;
  assert.match(nodeHash, /^[0-9a-f]{64}$/);
  const digest = Buffer.from(nodeHash, 'hex').reverse().toString('hex');
  const token = new RegExp(`("${field}"\\s*:\\s*")${nodeHash}(")`);
  assert.match(body, token);
  return { body: body.replace(token, (_, prefix, suffix) => prefix + digest + suffix), nodeHash, digest };
}

export async function routePriorPoolHashes(route, observe) {
  const request = route.request();
  if (request.method() !== 'POST') return route.continue();
  const { method } = request.postDataJSON() ?? {};
  if (!priorPoolHashFields.has(method)) return route.continue();

  const response = await route.fetch({ maxRedirects: 0, timeout: 5000 });
  const adapted = presentPriorPoolHash(method, await response.text());
  if (!adapted) return route.fulfill({ response });
  const { body, nodeHash, digest } = adapted;
  observe({ method, nodeHash, digest });
  return route.fulfill({ response, body });
}
