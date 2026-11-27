import {test} from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {once} from 'node:events';
test('private static server binds explicit loopback ephemeral port and denies unknown files',async()=>{const child=spawn(process.execPath,['server.mjs','--port','0'],{stdio:['ignore','pipe','pipe']});try{const [output]=await once(child.stdout,'data');const url=String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];const index=await fetch(url);assert.equal(index.status,200);assert.match(await index.text(),/Private V2 explorer/);assert.equal(index.headers.get('cache-control'),'no-store');assert.match(index.headers.get('content-security-policy'),/frame-ancestors 'none'/);assert.equal((await fetch(url+'/package.json')).status,404);assert.equal((await fetch(url+'/v2/explorer/v1/status')).status,404);}finally{child.kill();await once(child,'exit');}});
test('server refuses missing port and public proxy',async()=>{for(const args of [[],['--port','0','--api','http://example.com']]){const child=spawn(process.execPath,['server.mjs',...args],{stdio:'ignore'});const [code]=await once(child,'exit');assert.notEqual(code,0);}});
test('private proxy closes an incomplete incoming body at its absolute 15 second deadline',{timeout:19000},async()=>{
 const {connect}=await import('node:net');const child=spawn(process.execPath,['server.mjs','--port','0','--api','http://127.0.0.1:1'],{stdio:['ignore','pipe','pipe']});let socket;
 try{const [output]=await once(child.stdout,'data');const port=Number(String(output).match(/127\.0\.0\.1:(\d+)/)[1]);socket=connect({host:'127.0.0.1',port});await once(socket,'connect');const started=Date.now();socket.write('POST /v2/explorer/v1/branches/outputs HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 32000\r\n\r\n{');const [response]=await once(socket,'data');assert.match(String(response),/503/);assert.match(String(response),/incoming body deadline exceeded/);assert.ok(Date.now()-started<17000);}finally{socket?.destroy();child.kill();await once(child,'exit');}
});
test('private proxy forwards successful GET and complete POST to loopback API',{timeout:5000},async()=>{
 const {createServer}=await import('node:http');const calls=[];const upstream=createServer(async(req,res)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);calls.push({method:req.method,url:req.url,body:Buffer.concat(chunks).toString()});res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({api_version:'1',observed:req.method}));});
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening');const child=spawn(process.execPath,['server.mjs','--port','0','--api','http://127.0.0.1:'+upstream.address().port],{stdio:['ignore','pipe','pipe']});
 try{const [output]=await once(child.stdout,'data');const url=String(output).match(/http:\/\/127\.0\.0\.1:\d+/)[0];const get=await fetch(url+'/v2/explorer/v1/status',{signal:AbortSignal.timeout(2000)});assert.equal(get.status,200);assert.deepEqual(await get.json(),{api_version:'1',observed:'GET'});const payload={any_branch:[],positions:[],page_size:'25',include_burn:true};const post=await fetch(url+'/v2/explorer/v1/branches/outputs?snapshot_token=opaque',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(2000)});assert.equal(post.status,200);assert.deepEqual(await post.json(),{api_version:'1',observed:'POST'});assert.deepEqual(calls,[{method:'GET',url:'/v2/explorer/v1/status',body:''},{method:'POST',url:'/v2/explorer/v1/branches/outputs?snapshot_token=opaque',body:JSON.stringify(payload)}]);}
 finally{child.kill();await once(child,'exit');await new Promise(resolve=>upstream.close(resolve));}
});

test('deployed proxy pins Chronik readiness, keeps browser requests same-origin and limits writes', {timeout: 5000}, async () => {
  const {createServer} = await import('node:http');
  const binding = {chain_id: 'a'.repeat(64), genesis: 'b'.repeat(64), profile_id: 'c'.repeat(64)};
  let upstreamBinding = binding;
  let upstreamReady = true;
  const calls = [];
  const upstream = createServer((request, response) => {
    calls.push(request.url);
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({api_version: '1', ready: upstreamReady, binding: upstreamBinding}));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const child = spawn(process.execPath, ['server.mjs', '--deployed'], {
    env: {...process.env, PORT: '0', CHRONIK_ORIGIN: 'http://127.0.0.1:' + upstream.address().port,
      CHRONIK_CHAIN_ID: binding.chain_id, CHRONIK_GENESIS: binding.genesis, CHRONIK_PROFILE_ID: binding.profile_id},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const [output] = await once(child.stdout, 'data');
    const port = String(output).match(/0\.0\.0\.0:(\d+)/)[1];
    const url = 'http://127.0.0.1:' + port;
    const index = await fetch(url);
    assert.match(index.headers.get('content-security-policy'), /connect-src 'self';/);
    assert.match(await index.text(), /<form id="connect" hidden>/);
    assert.equal((await fetch(url + '/healthz')).status, 200);
    assert.equal((await fetch(url + '/readyz')).status, 200);
    assert.deepEqual(calls, ['/v2/explorer/v1/status']);
    upstreamReady = false;
    assert.equal((await fetch(url + '/readyz')).status, 503);
    upstreamReady = true;
    upstreamBinding = {...binding, genesis: 'd'.repeat(64)};
    assert.equal((await fetch(url + '/readyz')).status, 503);
    assert.equal((await fetch(url + '/healthz')).status, 200);
    assert.equal((await fetch(url + '/broadcast-tx', {method: 'POST'})).status, 405);
    assert.equal((await fetch(url + '/v2/explorer/v1/broadcast-tx', {method: 'POST'})).status, 405);
    assert.equal((await fetch(url + '/blockchain-info')).status, 404);
    assert.deepEqual(calls, Array(3).fill('/v2/explorer/v1/status'));
  } finally {
    child.kill();
    await once(child, 'exit');
    await new Promise(resolve => upstream.close(resolve));
  }
});
