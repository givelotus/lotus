import {Client,PinnedView,ApiError,object,searchRoute,hash,decimal,type Json,type ObjectValue,type Envelope,type SearchKind} from './client.js';
import { blockRows, inputCard, link, node, outputCard, transactionSummary } from './records.js';
import { decodeMinerMessage, MAX_MINER_MESSAGE_BYTES, MIN_MINER_MESSAGE_BYTES } from './miner-message.js';
const $=<T extends HTMLElement>(s:string)=>document.querySelector<T>(s)!;
let client:Client,controller=new AbortController(),view:PinnedView,current='/blocks',body:ObjectValue|undefined;
const results=$('#results'),notice=$('#notice'),anchor=$('#anchor');
function button(label:string,fn:()=>void){const b=node('button',label) as HTMLButtonElement;b.type='button';b.onclick=fn;return b;}
function render(value:Json,key='',parent?:ObjectValue):HTMLElement {
 if(value===null)return node('span','Unknown / not applicable');
 if(Array.isArray(value)){const list=node('ol');if(!value.length)list.append(node('li','No records on this page.'));for(const v of value){const li=node('li');li.append(render(v));list.append(li);}return list;}
 if(typeof value==='object'){const dl=node('dl');for(const [k,v] of Object.entries(value)){const dd=node('dd');dd.append(render(v,k,value));dl.append(node('dt',k.replaceAll('_',' ')),dd);}return dl;}
 let prefix=key==='prev_txid'&&parent?.kind==='mint'?'/assets/':key==='txid'||key==='prev_txid'&&parent?.kind==='spend'?'/transactions/by-id/':key==='txhash'?'/transactions/by-hash/':key==='block_id'||key==='prev_id'?'/blocks/':key==='token_id'&&parent?.has_token!==false?'/assets/':null;
 if(prefix&&typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)){const a=node('a',value) as HTMLAnchorElement;a.href='#'+prefix+value;return a;}
 return node(key.includes('wire')||key.includes('hex')?'code':'span',String(value));
}
function observation(e:Envelope){const details=node('details');details.append(node('summary','Indexed through block '+e.coverage.through_height),render(e.snapshot));anchor.replaceChildren(details);}
function error(e:unknown){
 if(e instanceof ApiError){
  if(e.status===503){controller.abort();notice.textContent='Index unavailable. Retained content is stale. '+e.message;results.classList.add('stale');for(const button of results.querySelectorAll('button'))button.disabled=true;}
  else if(e.status===409){controller.abort();notice.textContent='Snapshot changed. Paging cleared; reload for a fresh observation.';results.replaceChildren();anchor.replaceChildren();}
  else if(e.status===404)notice.textContent='Absent from covered canonical history. Pending membership, rejection and detached history are unknown.';
  else notice.textContent=e.code+': '+e.message;
 }else notice.textContent='Invalid or unavailable response: '+String(e);
 notice.append(button('Reload screen',()=>void navigate(current,body)));
}
async function extra(fn:()=>Promise<unknown>){const own=controller;try{await fn();}catch(e){if(own.signal.aborted)return;if(e instanceof ApiError&&e.status===409){own.abort();results.replaceChildren();anchor.replaceChildren();await navigate(current,body,1);}else error(e);}}
async function section(title:string,route:string,payload?:ObjectValue,presentation?:(data:ObjectValue)=>HTMLElement[]){
 const pinned=view,signal=controller.signal;const env=await pinned.get(route,payload);signal.throwIfAborted();observation(env);
 const s=node('section');s.append(node('h3',title),...(presentation ? presentation(env.data) : [render(env.data)]));results.append(s);
 if(Array.isArray(env.data.items)){
  const cursor=env.data.next_cursor;
  if(typeof env.data.exhausted!=='boolean'||!(cursor===null||typeof cursor==='string')||(!env.data.exhausted&&cursor===null))throw new Error('Invalid page continuation');
  if(cursor!==null){const url=new URL(route,'http://local');if(url.searchParams.get('cursor')===cursor||payload?.cursor===cursor)throw new Error('Nonadvancing cursor');
   const nextPage=button('Load next page',()=>{s.querySelector('[data-next-page]')?.remove();if(payload)void extra(()=>section(title,route,{...payload,cursor},presentation));else{url.searchParams.set('cursor',cursor);void extra(()=>section(title,url.pathname+url.search,undefined,presentation));}});nextPage.dataset.nextPage='';s.append(nextPage);}
 }
 return env;
}
async function wire(id:string,offset:string){const env=await section('Exact wire bytes at '+offset,'/transactions/by-id/'+id+'/wire?offset='+offset+'&length=32768');if(env.data.next_offset!==null){const next=decimal(env.data.next_offset);if(BigInt(next)<=BigInt(offset))throw new Error('Nonadvancing wire offset');results.append(button('Next wire chunk',()=>void extra(()=>wire(id,next))));}}
async function showMinerMessage(transactions: Envelope, pinned: PinnedView) {
 const coinbase = (transactions.data.items as Json[]).map(object).find(tx => object(tx.location).tx_index === '0');
 if (!coinbase) return;
 const route = '/transactions/by-id/' + hash(coinbase.txid);
 const inputPage = await pinned.get(route + '/inputs?page_size=1');
 const first = (inputPage.data.items as Json[])[0];
 if (!first) return;
 const input = object(first);
 if (input.kind !== 'coinbase' || input.input_index !== '0') return;
 const data = object(input.coinbase_data);
 if (data.present !== true) return;
 const range = object(data.wire_ref);
 const offset = BigInt(decimal(range.offset));
 const length = BigInt(decimal(range.length));
 const total = BigInt(decimal(coinbase.wire_size));
 if (length < MIN_MINER_MESSAGE_BYTES || length > MAX_MINER_MESSAGE_BYTES) return;
 if (offset + length > total) throw new Error('Miner message range outside coinbase wire');
 const wire = await pinned.get(route + '/wire?offset=' + offset + '&length=' + length);
 pinned.signal.throwIfAborted();
 const bytes = String(wire.data.bytes_hex);
 if (wire.data.txhash !== coinbase.txhash || wire.data.total_bytes !== coinbase.wire_size || BigInt(bytes.length / 2) !== length) {
  throw new Error('Inconsistent coinbase wire for miner message');
 }
 const message = decodeMinerMessage(bytes);
 if (message === null) return;
 const card = node('section');
 const body = node('p');
 const text = node('bdi', message);
 text.className = 'miner-message-text';
 body.append(text);
 card.append(node('h3', 'Miner message'), body, node('p', 'Public block data. The author is unverified.'));
 results.append(card);
}
async function navigate(route:string,payload?:ObjectValue,retry=0):Promise<void>{
 controller.abort();controller=new AbortController();const own=controller;view=new PinnedView(client,own.signal);current=route;body=payload;notice.textContent='Loading canonical observation…';results.classList.remove('stale');
 const previousAnchor=Array.from(anchor.childNodes);const previous=Array.from(results.childNodes);results.replaceChildren();
 try{
  if(route==='/status'){const status=await client.status(own.signal);own.signal.throwIfAborted();results.append(node('h2','Index status'),render(status));anchor.replaceChildren();}
  else if(route.startsWith('/branches')){results.append(node('h2','Public branch / path inspector'),node('p','OR within root sets; AND across positions on the same output. Roots do not prove ownership. Hidden scripts, hidden leaves and unknown proof positions remain unknown.'));await section('Matching outputs',route,payload);}
  else if(/^\/transactions\/by-(id|hash)\//.test(route)){
   results.append(node('h2','Transaction'),node('p','Confirmation shows block inclusion. Transaction fees and finality are unavailable from this index.'));
   const env=await section('Overview',route,undefined,data=>transactionSummary(data,render(data))),id=hash(env.data.txid);
   const txRoute='/transactions/by-id/'+id;
   await section('Inputs',txRoute+'/inputs',undefined,data=>(data.items as Json[]).map(item=>{
    const input=object(item),index=decimal(input.input_index,4294967295n);
    const witness=button('Witnesses: input '+index,()=>void extra(()=>section('Public witnesses for input '+index,txRoute+'/witnesses?input_index='+index)));
    return inputCard(input,render(input),witness);
   }));
   results.append(node('p','Each output lists its spending paths by zero-based branch position. A branch root commits to a spending rule.'));
   await section('Outputs',txRoute+'/outputs',undefined,data=>(data.items as Json[]).map(item=>{
    const output=object(item),index=decimal(output.out_idx,4294967295n);
    return outputCard(output,render(output),link('/outputs/'+id+'/'+index,'Output '+index));
   }));
   results.append(button('Inspect exact transaction wire',()=>void extra(()=>wire(id,'0'))));
  }else if(/^\/blocks\/(by-height\/)?[^/?]+$/.test(route)){
   results.append(node('h2','Block'));
   const pinned=view;
   const env=await section('Header and confirmation',route);
   const transactions=await section('Transactions','/blocks/'+hash(env.data.block_id)+'/transactions');
   await showMinerMessage(transactions,pinned);
  }
  else if(/^\/assets\/[^/?]+$/.test(route)){results.append(node('h2','Native asset'),node('p','Integer units; decimals, issuer, mint cap and supply unknown. First observed occurrence is not a unique genesis or issuer proof.'));const env=await section('Registry detail',route),id=hash(env.data.token_id);await section('Events','/assets/'+id+'/events');await section('Output history including burns','/assets/'+id+'/outputs?view=history');await section('Unspent outputs','/assets/'+id+'/outputs?view=unspent');}
  else if(route==='/blocks'){results.append(node('h2','Canonical blocks'));await section('Latest blocks',route+'?page_size=12',undefined,data=>[blockRows((data.items as Json[]).map(object))]);}
  else if(route.startsWith('/outputs/')){results.append(node('h2','Historical output'));await section('Output',route,undefined,data=>[outputCard(data,render(data))]);}
  else{results.append(node('h2','Native assets'));await section('Records',route);}
  own.signal.throwIfAborted();notice.textContent='Observation loaded. Pending membership unsupported; detached history unavailable; finality unknown.';
 }catch(e){if(own.signal.aborted)return;if(e instanceof ApiError&&e.status===409&&retry<1){results.replaceChildren();anchor.replaceChildren();await navigate(route,payload,retry+1);return;}if(e instanceof ApiError&&e.status===503&&previous.length){results.replaceChildren(...previous);anchor.replaceChildren(...previousAnchor);}error(e);}
}
$('#connect').addEventListener('submit',e=>{e.preventDefault();try{client=new Client($<HTMLInputElement>('#base').value);sessionStorage.setItem('lotus-explorer-base',client.base);void navigate('/blocks');}catch(e){error(e);}});
$('#search').addEventListener('submit',e=>{e.preventDefault();try{const kind=$<HTMLSelectElement>('#kind').value as SearchKind,value=$<HTMLInputElement>('#query').value;const route=searchRoute(kind,value);if(kind==='branch')void navigate('/branches/outputs',{any_branch:[hash(value.trim())],page_size:'25',include_burn:true});else location.hash=route;}catch(e){error(e);}});
const searchKind = $<HTMLSelectElement>('#kind');
function describeSearchValue() {
 const format = $('#query-format');
 const query = $('#query');
 format.hidden = searchKind.value !== 'outpoint';
 if (format.hidden) query.removeAttribute('aria-describedby');
 else query.setAttribute('aria-describedby', format.id);
}
searchKind.addEventListener('change', describeSearchValue);
window.addEventListener('pageshow', describeSearchValue);
describeSearchValue();

const branchInspector = $<HTMLDetailsElement>('#branch-form');
function openBranchInspector() {
 branchInspector.open = true;
 branchInspector.querySelector('summary')?.focus();
}
const localJumps = new Map([
 ['results', () => results.focus()],
 ['branch-form', openBranchInspector],
]);
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href="#results"], #open-branches')) {
 link.addEventListener('click', (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  localJumps.get(link.hash.slice(1))?.();
 });
}
$('#branches').addEventListener('submit',e=>{e.preventDefault();try{
 const any_branch=$<HTMLTextAreaElement>('#roots').value.split(/\s+/).filter(Boolean).map(hash);const positions=JSON.parse($<HTMLTextAreaElement>('#positions').value);
 if(!Array.isArray(positions))throw new Error('Positions must be an array');for(const p of positions){decimal(p.position,255n);if(!Array.isArray(p.roots))throw new Error('Position requires roots');p.roots.forEach(hash);}
 const unspent=$<HTMLInputElement>('#unspent').checked;const payload:ObjectValue={any_branch,positions,page_size:'25'};if(!unspent)payload.include_burn=$<HTMLInputElement>('#burn').checked;void navigate(unspent?'/branches/utxos':'/branches/outputs',payload);
 }catch(e){error(e);}});
window.addEventListener('hashchange',()=>{const route=location.hash.slice(1);const jump=localJumps.get(route);if(jump){jump();return;}if(!/^\/(blocks|transactions|assets|outputs|status)(\/|\?|$)/.test(route)){notice.textContent='Unknown route';return;}void navigate(route);});
const configured = $('#connect').hidden ? location.origin :
 new URL(location.href).searchParams.get('api') ?? sessionStorage.getItem('lotus-explorer-base') ?? location.origin;
$<HTMLInputElement>('#base').value = configured;
try{
 client=new Client(configured);
 const route = location.hash.slice(1);
 const jump = localJumps.get(route);
 jump?.();
 void navigate(jump || !route ? '/blocks' : route);
}catch(e){error(e);}
