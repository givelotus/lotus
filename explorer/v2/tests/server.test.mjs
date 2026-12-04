import {test} from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {once} from 'node:events';
test('private static server binds explicit loopback ephemeral port and denies unknown files',async()=>{const child=spawn(process.execPath,['server.mjs','--port','0'],{stdio:['ignore','pipe','pipe']});try{const [output]=await once(child.stdout,'data');const url=String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];const index=await fetch(url);assert.equal(index.status,200);assert.match(await index.text(),/Lotus Explorer/);assert.equal(index.headers.get('cache-control'),'no-store');assert.match(index.headers.get('content-security-policy'),/frame-ancestors 'none'/);const minerMessage=await fetch(url+'/dist/miner-message.js');assert.equal(minerMessage.status,200);assert.match(minerMessage.headers.get('content-type'),/text\/javascript/);assert.equal((await fetch(url+'/package.json')).status,404);assert.equal((await fetch(url+'/v1/explorer/status')).status,404);}finally{child.kill();await once(child,'exit');}});
test('server refuses missing port and public proxy',async()=>{for(const args of [[],['--port','0','--api','http://example.com']]){const child=spawn(process.execPath,['server.mjs',...args],{stdio:'ignore'});const [code]=await once(child,'exit');assert.notEqual(code,0);}});

test('app manifest and icons are same-origin static assets', async () => {
  const child = spawn(process.execPath, ['server.mjs', '--port', '0'], {stdio: ['ignore', 'pipe', 'pipe']});
  try {
    const [output] = await once(child.stdout, 'data');
    const origin = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const html = await (await fetch(origin)).text();
    assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest">/);
    const response = await fetch(origin + '/manifest.webmanifest');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/manifest+json');
    const manifest = await response.json();
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    for (const [i, size] of [192, 512].entries()) {
      const icon = manifest.icons[i];
      const iconURL = new URL(icon.src, origin);
      assert.equal(iconURL.origin, origin);
      assert.equal(icon.sizes, size + 'x' + size);
      const asset = await fetch(iconURL);
      assert.equal(asset.headers.get('content-type'), 'image/png');
      const png = Buffer.from(await asset.arrayBuffer());
      assert.equal(png.readUInt32BE(16), size);
      assert.equal(png.readUInt32BE(20), size);
    }
  } finally {
    child.kill();
    await once(child, 'exit');
  }
});
test('private proxy closes an incomplete incoming body at its absolute 15 second deadline',{timeout:19000},async()=>{
 const {connect}=await import('node:net');const child=spawn(process.execPath,['server.mjs','--port','0','--api','http://127.0.0.1:1'],{stdio:['ignore','pipe','pipe']});let socket;
 try{const [output]=await once(child.stdout,'data');const port=Number(String(output).match(/127\.0\.0\.1:(\d+)/)[1]);socket=connect({host:'127.0.0.1',port});await once(socket,'connect');const started=Date.now();socket.write('POST /v1/explorer/branches/outputs HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 32000\r\n\r\n{');const [response]=await once(socket,'data');assert.match(String(response),/503/);assert.match(String(response),/incoming body deadline exceeded/);assert.ok(Date.now()-started<17000);}finally{socket?.destroy();child.kill();await once(child,'exit');}
});
test('private proxy forwards successful GET and complete POST to loopback API',{timeout:5000},async()=>{
 const {createServer}=await import('node:http');const calls=[];const upstream=createServer(async(req,res)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);calls.push({method:req.method,url:req.url,body:Buffer.concat(chunks).toString()});res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({api_version:'1',observed:req.method}));});
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening');const child=spawn(process.execPath,['server.mjs','--port','0','--api','http://127.0.0.1:'+upstream.address().port],{stdio:['ignore','pipe','pipe']});
 try{const [output]=await once(child.stdout,'data');const url=String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];const get=await fetch(url+'/v1/explorer/status',{signal:AbortSignal.timeout(2000)});assert.equal(get.status,200);assert.deepEqual(await get.json(),{api_version:'1',observed:'GET'});const payload={any_branch:[],positions:[],page_size:'25',include_burn:true};const post=await fetch(url+'/v1/explorer/branches/outputs?snapshot_token=opaque',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(2000)});assert.equal(post.status,200);assert.deepEqual(await post.json(),{api_version:'1',observed:'POST'});assert.deepEqual(calls,[{method:'GET',url:'/v1/explorer/status',body:''},{method:'POST',url:'/v1/explorer/branches/outputs?snapshot_token=opaque',body:JSON.stringify(payload)}]);}
 finally{child.kill();await once(child,'exit');await new Promise(resolve=>upstream.close(resolve));}
});

test('pinned proxy enforces generated binding and operator checkpoint on data reads', async (t) => {
  const {createServer} = await import('node:http');
  const {mkdtemp, readFile, rm, writeFile} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  let registryPath;
  let registry;
  try {
    registry = JSON.parse(await readFile('../../docs/lotus-v2/network-profiles/v1.json', 'utf8'));
  } catch {
    registry = {
      schema: 'lotus-v2/network-profiles/1',
      active_profiles: {regtest: 'lotus-v2-regtest-0464de78'},
      profiles: {
        'lotus-v2-regtest-0464de78': {
          status: 'implemented-regtest',
          source_commit: '0464de78596d78db30c769b09f7241ad15a99eb5',
          rpc_network: 'regtest',
          signing_chain_id_hex: '0000000000000000000000000000000000000000000000000000000000000000',
          native_address_hrp: 'rxpi',
          genesis_chronik_hex: 'fe7a9139937396ffbc37b1fdf51b58a37460d23c1dce73dc6f0a1fd031af7419',
          rpc_genesis_byte_order: 'reverse-native',
          chronik_index_profile_id: '79cfff930f7bf113d3f301ea962e090aa4da1c2ed04c54ecb91096a33fae3d96',
        },
      },
    };
    const dir = await mkdtemp(join(tmpdir(), 'explorer-pinned-registry-'));
    t.after(() => rm(dir, {recursive: true, force: true}));
    registryPath = join(dir, 'v1.json');
    await writeFile(registryPath, JSON.stringify(registry));
  }
  const name = registry.active_profiles.regtest;
  const profile = registry.profiles[name];
  const binding = {chain_id: profile.signing_chain_id_hex, genesis: profile.genesis_chronik_hex,
    profile_id: profile.chronik_index_profile_id};
  const checkpoint = '12' + 'ab'.repeat(31);
  const wire = Buffer.from(checkpoint, 'hex').reverse().toString('hex');
  let reported = wire;
  let reportedBinding = binding;
  let dataEpoch = 'epoch';
  const upstream = createServer((request, response) => {
    const snapshot = {...reportedBinding, generation: '1', service_epoch: 'epoch'};
    const result = request.url.endsWith('/status') ? {
      ready: true, binding: reportedBinding, generation: '1', service_epoch: 'epoch',
    } : request.url.endsWith('/by-height/1') ? {
      data: {height: '1', block_id: reported}, snapshot,
    } : {data: [], snapshot: {...snapshot, service_epoch: dataEpoch}};
    response.end(JSON.stringify({api_version: '1', ...result}));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const child = spawn(process.execPath, ['server.mjs', '--pinned', '--port', '0', '--api',
    'http://127.0.0.1:' + upstream.address().port], {
    env: {...process.env, LOTUS_PROFILE: name, LOTUS_BLOCK_ONE_RPC: checkpoint,
      ...(registryPath ? {LOTUS_PROFILE_REGISTRY: registryPath} : {})},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const [output] = await once(child.stdout, 'data');
    const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const status = async path => (await fetch(url + path)).status;
    const index = await fetch(url);
    assert.match(index.headers.get('content-security-policy'), /connect-src 'self';/);
    const html = await index.text();
    assert.match(html, /<form id="connect" hidden>/);
    assert.match(html, /PRIVATE REGTEST · LOTUS · TEST FUNDS ONLY/);
    assert.doesNotMatch(html, /lotus v2/i);
    assert.equal(await status('/readyz'), 200);
    assert.equal(await status('/v1/explorer/blocks'), 200);
    reported = checkpoint;
    assert.equal(await status('/readyz'), 503);
    assert.equal(await status('/v1/explorer/blocks'), 503);
    reported = wire;
    reportedBinding = {...binding, genesis: 'f'.repeat(64)};
    assert.equal(await status('/readyz'), 503);
    assert.equal(await status('/v1/explorer/blocks'), 503);
    reportedBinding = binding;
    dataEpoch = 'other-instance';
    assert.equal(await status('/v1/explorer/blocks'), 503);
    assert.equal(await status('/healthz'), 200);
    assert.equal((await fetch(url + '/v1/explorer/broadcast-tx', {method: 'POST'})).status, 405);
  } finally {
    child.kill();
    await once(child, 'exit');
    await new Promise(resolve => upstream.close(resolve));
  }
});

test('pinned proxy falls back to /v2/explorer/v1 upstream and accepts both incoming API prefixes', async (t) => {
  const {createServer} = await import('node:http');
  const {mkdtemp, readFile, rm, writeFile} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  let registryPath;
  let registry;
  try {
    registry = JSON.parse(await readFile('../../docs/lotus-v2/network-profiles/v1.json', 'utf8'));
  } catch {
    registry = {
      schema: 'lotus-v2/network-profiles/1',
      active_profiles: {regtest: 'lotus-v2-regtest-0464de78'},
      profiles: {
        'lotus-v2-regtest-0464de78': {
          status: 'implemented-regtest',
          source_commit: '0464de78596d78db30c769b09f7241ad15a99eb5',
          rpc_network: 'regtest',
          signing_chain_id_hex: '0000000000000000000000000000000000000000000000000000000000000000',
          native_address_hrp: 'rxpi',
          genesis_chronik_hex: 'fe7a9139937396ffbc37b1fdf51b58a37460d23c1dce73dc6f0a1fd031af7419',
          rpc_genesis_byte_order: 'reverse-native',
          chronik_index_profile_id: '79cfff930f7bf113d3f301ea962e090aa4da1c2ed04c54ecb91096a33fae3d96',
        },
      },
    };
    const dir = await mkdtemp(join(tmpdir(), 'explorer-dual-prefix-registry-'));
    t.after(() => rm(dir, {recursive: true, force: true}));
    registryPath = join(dir, 'v1.json');
    await writeFile(registryPath, JSON.stringify(registry));
  }
  const name = registry.active_profiles.regtest;
  const profile = registry.profiles[name];
  const binding = {chain_id: profile.signing_chain_id_hex, genesis: profile.genesis_chronik_hex,
    profile_id: profile.chronik_index_profile_id};
  const checkpoint = '12' + 'ab'.repeat(31);
  const wire = Buffer.from(checkpoint, 'hex').reverse().toString('hex');
  const upstreamCalls = [];
  const upstream = createServer((request, response) => {
    upstreamCalls.push(request.url);
    if (!request.url.startsWith('/v2/explorer/v1/')) {
      response.writeHead(404, {'Content-Type': 'application/json'}).end(JSON.stringify({error: 'not_found'}));
      return;
    }
    const snapshot = {...binding, generation: '1', service_epoch: 'epoch'};
    const route = request.url.slice('/v2/explorer/v1'.length);
    const result = route === '/status'
      ? {ready: true, binding, generation: '1', service_epoch: 'epoch'}
      : route === '/blocks/by-height/1'
        ? {data: {height: '1', block_id: wire}, snapshot}
        : {data: [], snapshot};
    response.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({api_version: '1', ...result}));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const invalidPrefix = spawn(process.execPath, ['server.mjs', '--port', '0'], {
    env: {...process.env, CHRONIK_API_PREFIX: '/invalid/prefix'},
    stdio: 'ignore',
  });
  const [invalidCode] = await once(invalidPrefix, 'exit');
  assert.notEqual(invalidCode, 0);

  const child = spawn(process.execPath, ['server.mjs', '--pinned', '--port', '0', '--api',
    'http://127.0.0.1:' + upstream.address().port], {
    env: {...process.env, LOTUS_PROFILE: name, LOTUS_BLOCK_ONE_RPC: checkpoint,
      ...(registryPath ? {LOTUS_PROFILE_REGISTRY: registryPath} : {})},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const [output] = await once(child.stdout, 'data');
    const url = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    assert.equal((await fetch(url + '/readyz')).status, 200);
    const v1Resp = await fetch(url + '/v1/explorer/blocks/by-height/1');
    assert.equal(v1Resp.status, 200);
    assert.equal((await v1Resp.json()).data.block_id, wire);
    const v2Resp = await fetch(url + '/v2/explorer/v1/blocks/by-height/1');
    assert.equal(v2Resp.status, 200);
    assert.equal((await v2Resp.json()).data.block_id, wire);
    assert.equal((await fetch(url + '/v2/explorer/v1/broadcast-tx', {method: 'POST'})).status, 405);
    assert.equal(upstreamCalls[0], '/v1/explorer/status');
    assert.ok(upstreamCalls.includes('/v2/explorer/v1/status'));
    assert.ok(upstreamCalls.includes('/v2/explorer/v1/blocks/by-height/1'));
  } finally {
    child.kill();
    await once(child, 'exit');
    await new Promise(resolve => upstream.close(resolve));
  }
});
