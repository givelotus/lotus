import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('workbench forwards exact payment amounts to the wallet', { timeout: 10_000 }, async (t) => {
  const requests = [];
  const rpc = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    res.end(JSON.stringify({ result: 'a'.repeat(64) }));
  });
  rpc.listen(0, '127.0.0.1');
  await once(rpc, 'listening');
  t.after(() => {
    rpc.closeAllConnections();
    return new Promise((resolve) => rpc.close(resolve));
  });

  const script = fileURLToPath(new URL('./workbench-server.mjs', import.meta.url));
  const nodes = [{ name: 'Test wallet', rpcPort: rpc.address().port, wallet: 'demo' }];
  const child = spawn(process.execPath, [script, '--port', '0', '--bind', '127.0.0.1', '--nodes-json', JSON.stringify(nodes)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exit;
  });
  const stdout = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(stdout, 'line'),
    exit.then(([code]) => { throw new Error(`Workbench exited with code ${code}`); }),
  ]);
  const baseUrl = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(baseUrl, line);

  const exactAmount = '4.5678910000000001';
  const post = (amountField) => fetch(new URL('api/send-tx', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: `{"address":"recipient"${amountField}}`,
  });
  for (const [amountField, expected] of [
    [`,"amount":${exactAmount}`, exactAmount],
    [',"amount":" 4.567891 "', '4.567891'],
    [',"amount":0', '0'],
    ['', '25'],
  ]) {
    const response = await post(amountField);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).amountXpi, expected);
    assert.equal(requests.at(-1).method, 'sendtoaddress');
    assert.deepEqual(requests.at(-1).params, ['recipient', expected]);
  }
  assert.equal((await post(',"amount":true')).status, 500);
  assert.equal(requests.length, 4);
});
