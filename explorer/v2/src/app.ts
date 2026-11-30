import { historyView } from './history.js';
import { miningCostCalculator } from './mining-cost.js';
import {Client,PinnedView,ApiError,object,searchRoute,hash,decimal,type Json,type ObjectValue,type Envelope,type SearchKind} from './client.js';
import { recentBlockActivity, blockSummary, blockTransactions, inputCard, link, node, outputCard, transactionSummary } from './records.js';
import { decodeMinerMessage, MAX_MINER_MESSAGE_BYTES, MIN_MINER_MESSAGE_BYTES } from './miner-message.js';
const $=<T extends HTMLElement>(s:string)=>document.querySelector<T>(s)!;
let client:Client,controller=new AbortController(),view:PinnedView,current='/blocks',body:ObjectValue|undefined;
const results=$('#results'),notice=$('#notice'),anchor=$('#anchor');
let lastObservation: {records: ChildNode[]; anchor: ChildNode[]} | undefined;
let completedNavigation: AbortController | undefined;

function paymentOverviewPath(route: string) {
 return /^(\/transactions\/by-(?:id|hash)\/[0-9a-f]{64})(?:\?|$)/.exec(route)?.[1];
}

function saveObservation() {
 if (paymentOverviewPath(current)) return;
 lastObservation = {records: Array.from(results.childNodes), anchor: Array.from(anchor.childNodes)};
}

function restoreObservation() {
 const previous = paymentOverviewPath(current) ? undefined : lastObservation;
 results.replaceChildren(...(previous?.records ?? []));
 anchor.replaceChildren(...(previous?.anchor ?? []));
}

function clearObservation() {
 lastObservation = undefined;
 results.replaceChildren();
 anchor.replaceChildren();
}

function focusHeading(heading: HTMLElement | null) {
 if (!heading) return;
 heading.tabIndex = -1;
 heading.focus({preventScroll: true});
 heading.scrollIntoView({block: 'start'});
}

function button(label:string,fn:()=>void){const b=node('button',label) as HTMLButtonElement;b.type='button';b.onclick=fn;return b;}
const checkAgain = button('Check again', () => {
 if (checkAgain.getAttribute('aria-disabled') === 'true') return;
 void navigate(current, undefined, 0, true);
});
checkAgain.hidden = true;
notice.after(checkAgain);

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
 if (!checkAgain.hidden) controller.abort();
 if(e instanceof ApiError){
  if(e.status===503){controller.abort();notice.textContent=results.firstElementChild ? 'Showing the previous result. New results are temporarily unavailable.' : 'The explorer is temporarily unavailable.';results.classList.add('stale');for(const button of results.querySelectorAll('button'))button.disabled=true;}
  else if(e.status===409){controller.abort();notice.textContent='Snapshot changed. Paging cleared; reload for a fresh observation.';clearObservation();}
  else if(e.status===404)notice.textContent='No matching record was found in the indexed blocks.';
  else notice.textContent=e.code+': '+e.message;
 }else notice.textContent='Invalid or unavailable response: '+String(e);
 if (!(e instanceof ApiError && e.status === 404)) notice.append(button('Retry', () => {
  if (paymentOverviewPath(current)) void navigateHash(current);
  else void navigate(current, body);
 }));
 if (document.activeElement === checkAgain) {
  const retry = notice.querySelector('button');
  if (retry) retry.focus();
  else focusHeading(results.querySelector('h2'));
 }
 checkAgain.hidden = true;
}
async function extra(fn: () => Promise<unknown>) {
 const own = controller;
 try {
  await fn();
  own.signal.throwIfAborted();
  if (completedNavigation === own) saveObservation();
 } catch (e) {
  if (own.signal.aborted) return;
  if (e instanceof ApiError && e.status === 409) {
   clearObservation();
   await navigate(current, body, 1);
  } else {
   if (e instanceof ApiError && e.status === 503) restoreObservation();
   error(e);
  }
 }
}
async function section(title: string, route: string, payload?: ObjectValue,
 presentation?: (data: ObjectValue) => HTMLElement[], focusPage = false) {
 const pinned = view;
 const signal = controller.signal;
 const envelope = await pinned.get(route, payload);
 signal.throwIfAborted();
 observation(envelope);

 const page = node('section');
 const heading = node('h3', title);
 page.append(heading, ...(presentation ? presentation(envelope.data) : [render(envelope.data)]));
 if (Array.isArray(envelope.data.items)) {
  const cursor = envelope.data.next_cursor;
  if (typeof envelope.data.exhausted !== 'boolean' || !(cursor === null || typeof cursor === 'string')
      || (!envelope.data.exhausted && cursor === null)) throw new Error('Invalid page continuation');

  if (cursor !== null) {
   const url = new URL(route, 'http://local');
   if (url.searchParams.get('cursor') === cursor || payload?.cursor === cursor) throw new Error('Nonadvancing cursor');
   const nextPage = button('Load next page', () => {
    if (nextPage.getAttribute('aria-disabled') === 'true') return;
    nextPage.setAttribute('aria-disabled', 'true');
    void extra(async () => {
     if (payload) {
      await section(title, route, {...payload, cursor}, presentation, true);
     } else {
      url.searchParams.set('cursor', cursor);
      await section(title, url.pathname + url.search, undefined, presentation, true);
     }
     nextPage.remove();
    }).finally(() => nextPage.removeAttribute('aria-disabled'));
   });
   nextPage.dataset.nextPage = '';
   page.append(nextPage);
  }
 }
 results.append(page);
 if (focusPage) focusHeading(heading);
 return envelope;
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
async function navigate(route:string,payload?:ObjectValue,retry=0,rechecking=false):Promise<void>{
 controller.abort();controller=new AbortController();const own=controller;view=new PinnedView(client,own.signal);current=route;body=payload;
 const paymentOverview = paymentOverviewPath(route);
 checkAgain.hidden = !rechecking;
 notice.textContent = rechecking ? 'Checking current confirmation status…' : 'Loading canonical observation…';
 if (rechecking) checkAgain.setAttribute('aria-disabled', 'true');
 results.classList.remove('stale');
 results.replaceChildren();
 anchor.replaceChildren();
 let readingTransactionOverview = false;
 try{
  if (route === '/mining-cost') { results.append(...miningCostCalculator()); anchor.replaceChildren(); }
  else if (route === '/history') { results.append(...historyView(!$('#open-history').hidden, own.signal)); }
  else if(route==='/status'){const status=await client.status(own.signal);own.signal.throwIfAborted();results.append(node('h2','Index status'),render(status));anchor.replaceChildren();}
  else if(route.startsWith('/branches')){results.append(node('h2','Public branch / path inspector'),node('p','OR within root sets; AND across positions on the same output. Roots do not prove ownership. Hidden scripts, hidden leaves and unknown proof positions remain unknown.'));await section('Matching outputs',route,payload);}
  else if(/^\/transactions\/by-(id|hash)\//.test(route)){
   results.append(node('h2','Transaction'));
   readingTransactionOverview = paymentOverview !== undefined;
   const env=await section('Overview',paymentOverview ?? route,undefined,data=>transactionSummary(data,render(data))),id=hash(env.data.txid);
   readingTransactionOverview = false;
   const txRoute='/transactions/by-id/'+id;
   await section('Amounts in this transaction', txRoute + '/outputs', undefined, data => (data.items as Json[]).map(item => {
    const output = object(item);
    const index = decimal(output.out_idx, 4294967295n);
    return outputCard(output, render(output), link('/outputs/' + id + '/' + index, 'Output ' + index));
   }));
   await section('Inputs',txRoute+'/inputs',undefined,data=>(data.items as Json[]).map(item=>{
    const input=object(item),index=decimal(input.input_index,4294967295n);
    const witness=button('Witnesses: input '+index,()=>void extra(()=>section('Public witnesses for input '+index,txRoute+'/witnesses?input_index='+index)));
    return inputCard(input,render(input),witness);
   }));
   results.append(button('Inspect exact transaction wire',()=>void extra(()=>wire(id,'0'))));
  }else if(/^\/blocks\/(by-height\/)?[^/?]+$/.test(route)){
   results.append(node('h2','Block'));
   const pinned=view;
   const block = await section('Overview', route, undefined, blockSummary);
   const transactions = await section('Transactions', '/blocks/' + hash(block.data.block_id) + '/transactions',
    undefined, data => [blockTransactions((data.items as Json[]).map(object))]);
   const header = node('details');
   header.append(node('summary', 'Block header and technical details'), render(block.data));
   results.append(header);
   await showMinerMessage(transactions, pinned);
  }
  else if(/^\/assets\/[^/?]+$/.test(route)){results.append(node('h2','Native asset'),node('p','Integer units; decimals, issuer, mint cap and supply unknown. First observed occurrence is not a unique genesis or issuer proof.'));const env=await section('Registry detail',route),id=hash(env.data.token_id);await section('Events','/assets/'+id+'/events');await section('Output history including burns','/assets/'+id+'/outputs?view=history');await section('Unspent outputs','/assets/'+id+'/outputs?view=unspent');}
  else if(route==='/blocks'){results.append(node('h2','Canonical blocks'));await section('Latest blocks',route+'?page_size=12',undefined,data => recentBlockActivity((data.items as Json[]).map(object)));}
  else if(route.startsWith('/outputs/')){results.append(node('h2','Historical output'));await section('Output',route,undefined,data=>[outputCard(data,render(data))]);}
  else{results.append(node('h2','Native assets'));await section('Records',route);}
  own.signal.throwIfAborted();
  if (route !== '/mining-cost' && route !== '/history') {
   completedNavigation = own;
   saveObservation();
  }
  if (document.activeElement === checkAgain) focusHeading(results.querySelector('h2'));
 checkAgain.removeAttribute('aria-disabled');
 checkAgain.hidden = !paymentOverview;
  notice.textContent = '';
 } catch (e) {
  if (own.signal.aborted) return;
  if (readingTransactionOverview && e instanceof ApiError && e.status === 404) {
   notice.textContent = 'No confirmed transaction found. This Explorer only checks payments recorded in blocks. The payment may still be waiting for confirmation, or it may be on a different network.';
   checkAgain.removeAttribute('aria-disabled');
   checkAgain.hidden = false;
   return;
  }
  if (e instanceof ApiError && e.status === 409 && retry < 1) {
   clearObservation();
   await navigate(route, payload, retry + 1, rechecking);
   return;
  }
  if (e instanceof ApiError && e.status === 503) restoreObservation();
  error(e);
 }
}
$('#connect').addEventListener('submit',e=>{e.preventDefault();try{client=new Client($<HTMLInputElement>('#base').value);clearObservation();sessionStorage.setItem('lotus-explorer-base',client.base);void navigate('/blocks');}catch(e){error(e);}});
const searchKind = $<HTMLSelectElement>('#kind');
const query = $<HTMLInputElement>('#query');
const queryError = $('#query-error');
const searchOptions: Record<SearchKind, [string, string]> = {
 txid: ['Find a payment', 'Paste the transaction ID from your wallet.'],
 height: ['Find a block by height', 'Enter a block number, such as 1.'],
 block: ['Find a block by ID', 'Enter the 64-character block ID.'],
 txhash: ['Find a transaction by wire hash', 'Enter the 64-character wire hash.'],
 asset: ['Find a token', 'Enter the 64-character token ID.'],
 branch: ['Find a branch', 'Enter the 64-character branch root.'],
 outpoint: ['Find a transaction output', 'Enter the transaction ID, a colon, and the output number.'],
};

function clearSearchError() {
 queryError.hidden = true;
 queryError.textContent = '';
 query.removeAttribute('aria-invalid');
 query.setAttribute('aria-describedby', 'query-format');
}

function describeSearchValue() {
 const [label, hint] = searchOptions[searchKind.value as SearchKind];
 $('#query-label').textContent = label;
 $('#query-format').textContent = hint;
 clearSearchError();
}

$('#search').addEventListener('submit', event => {
 event.preventDefault();
 const kind = searchKind.value as SearchKind;
 let route: string;
 try {
  route = searchRoute(kind, query.value);
 } catch {
  queryError.hidden = false;
  queryError.textContent = kind === 'txid' ? 'Check the transaction ID. Copy it again from your wallet.' : searchOptions[kind][1];
  query.setAttribute('aria-invalid', 'true');
  query.setAttribute('aria-describedby', 'query-format query-error');
  query.focus();
  return;
 }
 clearSearchError();
 if (kind === 'branch') {
  void navigate('/branches/outputs', {any_branch: [hash(query.value.trim())], page_size: '25', include_burn: true});
 } else if (location.hash === '#' + route) {
  void navigateHash(route);
 } else {
  location.hash = route;
 }
});
query.addEventListener('input', clearSearchError);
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
async function navigateHash(route: string) {
 await navigate(route);
 if ((location.hash.slice(1) || '/blocks') !== route) return;
 if (!notice.textContent) focusHeading(results.querySelector('h2'));
 else if (!checkAgain.hidden) checkAgain.focus();
}
window.addEventListener('hashchange', async () => {
 const route = location.hash.slice(1) || '/blocks';
 const jump = localJumps.get(route);
 if (jump) {
  jump();
  return;
 }
 if (route !== '/history' && !/^\/(blocks|transactions|assets|outputs|status|mining-cost)(\/|\?|$)/.test(route)) {
  controller.abort();
  checkAgain.hidden = true;
  notice.textContent = 'Unknown route';
  return;
 }
 await navigateHash(route);
});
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
