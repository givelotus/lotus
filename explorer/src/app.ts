import { historyView } from './history.js';
import { analyticsDetail, networkAnalytics } from './analytics.js';
import { miningCostCalculator, recentMiningDefaults } from './mining-cost.js';
import {Client,PinnedView,ApiError,object,searchRoute,hash,decimal,type Json,type ObjectValue,type Envelope,type SearchKind} from './client.js';
import { appendBlockActivity, appendTransactionRows, copyableWrap, assetList, blockSummary, blockTransactions, formatFieldLabel, hasNormalizedCoinbaseSelector, indexStatusView, inputCard, link, node, outputCard, recentBlockActivity, renderInlineTxAccordion, setStripMempool, transactionStatusLabel, transactionSummary } from './records.js';
import { nativeAddress } from './address-codec.js';
import { decodeMinerMessage, MAX_MINER_MESSAGE_BYTES, MIN_MINER_MESSAGE_BYTES } from './miner-message.js';
import { AddressWatches, addressWatchPanel } from './address-watches.js';
import { decodeAddressForView, loadAddressView } from './address-view.js';
import { TransactionWatches, observeTransaction, watchPanel, watchTransactionButton } from './watches.js';
import { WatchEvents } from './watch-events.js';
const $=<T extends HTMLElement>(s:string)=>document.querySelector<T>(s)!;
class ValidationError extends Error {}
let client:Client,controller=new AbortController(),view:PinnedView,current='/network',body:ObjectValue|undefined,suppressHash='';
const results=$('#results'),notice=$('#notice'),anchor=$('#anchor'),branchForm=$('#branch-form');
let watches: TransactionWatches | undefined;
let addressWatches: AddressWatches | undefined;
try {
 const scope = document.body.dataset.watchScope;
 if (scope) {
  watches = new TransactionWatches(scope, window.localStorage);
  const hrp = document.body.dataset.watchHrp;
  if (hrp) addressWatches = new AddressWatches(scope, hrp, window.localStorage, document.body.dataset.watchBranchDomain === 'reset');
 }
} catch { /* Local storage can be unavailable in private browsing. */ }
const pageSections = $('#page-sections');
const dailyStats = document.body.dataset.dailyStats === 'true';
let renderedRoute = '';
const areaLabels: Readonly<Record<string, string>> = {
 network: 'Network', stats: 'Network', history: 'Network', price: 'Price Oracle', blocks: 'Blocks', transactions: 'Transactions', outputs: 'Transaction outputs',
 assets: 'Assets', watches: 'Watches', status: 'Index status', 'mining-cost': 'Mining cost', branches: 'Branch inspector', address: 'Address',
};
const mobileMoreBtn = document.querySelector<HTMLButtonElement>('#mobile-nav-more');
const mobileMoreDrawer = document.querySelector<HTMLElement>('#mobile-nav-drawer');
function closeMobileMore() {
 if (!mobileMoreBtn || !mobileMoreDrawer) return;
 mobileMoreDrawer.classList.remove('is-open');
 mobileMoreBtn.setAttribute('aria-expanded', 'false');
}
if (mobileMoreBtn && mobileMoreDrawer) {
 mobileMoreBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  const next = !mobileMoreDrawer.classList.contains('is-open');
  mobileMoreDrawer.classList.toggle('is-open', next);
  mobileMoreBtn.setAttribute('aria-expanded', String(next));
 });
 mobileMoreDrawer.addEventListener('click', (event) => {
  if (event.target instanceof Element && event.target.closest('a')) closeMobileMore();
 });
 document.addEventListener('click', (event) => {
  if (!mobileMoreDrawer.classList.contains('is-open')) return;
  if (event.target instanceof Node && (mobileMoreDrawer.contains(event.target) || mobileMoreBtn.contains(event.target))) return;
  closeMobileMore();
 });
 document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeMobileMore();
 });
}
function syncPageShell(route: string, preserveSections = false) {
 const area = route.split('?')[0]?.split('/')[1] ?? '';
 const title = Object.hasOwn(areaLabels, area) ? areaLabels[area] : undefined;
 pageSections.classList.toggle('analytics-page-sections', ['network','stats','price'].includes(area));
 branchForm.hidden = area !== 'branches';
 $('#workspace-title').textContent = title ?? 'Explorer';
 closeMobileMore();
 let moreActive = false;
 for (const item of document.querySelectorAll<HTMLAnchorElement>('.primary-nav a[href^="#/"]')) {
  const isCurrent = item.hash === '#/' + (['stats', 'history'].includes(area) ? 'network' : area);
  if (isCurrent) {
   item.setAttribute('aria-current', 'page');
   if (mobileMoreDrawer?.contains(item)) moreActive = true;
  } else {
   item.removeAttribute('aria-current');
  }
 }
 if (mobileMoreBtn) {
  if (moreActive) mobileMoreBtn.dataset.hasActive = 'true';
  else delete mobileMoreBtn.dataset.hasActive;
 }
 if (preserveSections && !['network', 'stats', 'history'].includes(area)) return;
 const destinations: {label:string; target:HTMLElement; focus:HTMLElement}[] = [];
 for (const section of renderedRoute === route ? results.querySelectorAll<HTMLElement>(':scope > section, :scope > details, :scope > .tx-flow-grid > section') : []) {
  const heading = section.querySelector<HTMLElement>(':scope > h3, :scope > summary');
  if (!heading?.textContent) continue;
  section.id = 'record-section-' + (destinations.length + 1);
  destinations.push({label: heading.textContent, target: section, focus: heading});
 }
 const indexSummary = anchor.querySelector<HTMLElement>('summary');
 if (indexSummary && renderedRoute === route) destinations.push({label: 'Index details', target: anchor, focus: indexSummary});
 const focusedSection = pageSections.contains(document.activeElement) ? document.activeElement?.getAttribute('href') : null;
 const networkLinks = ['network', 'stats', 'history'].includes(area) ? [
  link('/network', 'Overview'), link('/stats', 'Statistics'),
  ...(dailyStats ? [link('/history', 'Daily history')] : []),
 ] : [];
 for (const item of networkLinks) {
  if (item.hash === '#/' + area) item.setAttribute('aria-current', 'page');
 }
 pageSections.replaceChildren(...networkLinks, ...destinations.map(({label, target, focus}) => {
  const jump = node('a', label) as HTMLAnchorElement;
  jump.href = '#' + target.id;
  jump.addEventListener('click', event => {
   event.preventDefault();
   // Preserve the hash link to the record when moving between its sections.
   const details = focus.closest('details');
   if (details) details.open = true;
   if (event.detail === 0) {
    if (focus.tabIndex < 0) focus.tabIndex = -1;
    focus.focus({preventScroll: true});
   }
   target.scrollIntoView({block: 'start'});
  });
  return jump;
 }));
 pageSections.hidden = networkLinks.length + destinations.length === 0;
 if (focusedSection) networkLinks.find(item => item.getAttribute('href') === focusedSection)?.focus({preventScroll:true});
}
function button(label:string,fn:()=>void){const b=node('button',label) as HTMLButtonElement;b.type='button';b.onclick=fn;return b;}
function render(value:Json,key='',parent?:ObjectValue):HTMLElement {
 if(value===null)return node('span','Unknown / not applicable');
 if(Array.isArray(value)){const list=node('ol');if(!value.length)list.append(node('li','No records on this page.'));for(const v of value){const li=node('li');li.append(render(v));list.append(li);}return list;}
 if(typeof value==='object'){const dl=node('dl');for(const [k,v] of Object.entries(value)){const dd=node('dd');dd.append(render(v,k,value));dl.append(node('dt',formatFieldLabel(k)),dd);}return dl;}
 if(key==='reward_basis'&&value==='native_coinbase_payout')return node('span','Gross native coinbase payout (testnet reference)');
 let prefix=key==='prev_txid'&&parent?.kind==='mint'?'/assets/':key==='txid'||key==='prev_txid'&&parent?.kind==='spend'?'/transactions/by-id/':key==='txhash'?'/transactions/by-hash/':key==='block_id'||key==='prev_id'?'/blocks/':key==='token_id'&&parent?.has_token!==false?'/assets/':null;
 if(prefix&&typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)&&!(prefix==='/blocks/'&&/^0{64}$/.test(value))){const a=node('a',value) as HTMLAnchorElement;a.href='#'+prefix+value;return a;}
 return node(key.includes('wire')||key.includes('hex')?'code':'span',String(value));
}
function observation(e:Envelope){
 if (current !== '/index' && !current.startsWith('/index?')) {
  anchor.replaceChildren();
  return;
 }
 const details=node('details');
 details.append(node('summary','Indexed through block '+e.coverage.through_height),render(e.snapshot));
 anchor.replaceChildren(details);
}
function showValidationError(message:string){
 notice.classList.add('error');
 notice.textContent=message;
}
function error(e:unknown){
 if(e instanceof ValidationError){showValidationError(e.message);return;}
 notice.classList.add('error');
 if(e instanceof ApiError){
  if(e.status===503){controller.abort();notice.textContent=renderedRoute===current && results.firstElementChild ? 'Showing the previous result. New results are temporarily unavailable.' : 'The explorer is temporarily unavailable.';results.classList.add('stale');for(const button of results.querySelectorAll('button'))button.disabled=true;}
  else if(e.status===409){controller.abort();notice.textContent='Snapshot changed. Paging cleared; reload for a fresh observation.';results.replaceChildren();anchor.replaceChildren();}
  else if(e.status===404)notice.textContent=current.startsWith('/transactions/')
   ? 'No confirmed transaction found. Check the network in your wallet or try again after confirmation.'
   : 'No matching record was found in the indexed blocks.';
  else notice.textContent=e.code+': '+e.message;
 }else notice.textContent='Invalid or unavailable response: '+(e instanceof Error?e.message:String(e));
 if (!(e instanceof ApiError && e.status === 404)) notice.append(button('Retry', () => void navigate(current, body)));
}
async function extra(fn:()=>Promise<unknown>){const own=controller;try{await fn();}catch(e){if(own.signal.aborted)return;if(e instanceof ApiError&&e.status===409){own.abort();results.replaceChildren();anchor.replaceChildren();await navigate(current,body,1);}else error(e);}}
async function section(
 title:string,
 route:string,
 payload?:ObjectValue,
 presentation?:(data:ObjectValue)=>HTMLElement[],
 target:ParentNode=results,
 onAppend?:(existing:HTMLElement,data:ObjectValue)=>void,
 existingSection?:HTMLElement,
){
 const pinned=view;const env=await pinned.get(route,payload);pinned.signal.throwIfAborted();
 if(target===results)observation(env);
 let s:HTMLElement;
 if(existingSection && onAppend){
  s=existingSection;
  onAppend(s,env.data);
 }else{
  s=node('section');
  s.append(node('h3',title),...(presentation ? presentation(env.data) : [render(env.data)]));
  target.append(s);
 }
 if(Array.isArray(env.data.items)){
  const cursor=env.data.next_cursor;
  if(typeof env.data.exhausted!=='boolean'||!(cursor===null||typeof cursor==='string')||(!env.data.exhausted&&cursor===null))throw new Error('Invalid page continuation');
  if(cursor!==null){
   const url=new URL(route,'http://local');
   if(url.searchParams.get('cursor')===cursor||payload?.cursor===cursor)throw new Error('Nonadvancing cursor');
   let loadingNext=false;
   let observer:IntersectionObserver|undefined;
   const triggerNext=()=>{
    if(loadingNext||pinned.signal.aborted)return;
    loadingNext=true;
    observer?.disconnect();
    nextPage.disabled=true;
    nextPage.textContent='Loading more…';
    const loadNext=async()=>{
     if(payload){
      await section(title,route,{...payload,cursor},presentation,results,onAppend,onAppend?s:undefined);
     }else{
      url.searchParams.set('cursor',cursor);
      await section(title,url.pathname+url.search,undefined,presentation,results,onAppend,onAppend?s:undefined);
     }
     nextPage.remove();
    };
    void extra(async()=>{
     try{await loadNext();}catch(err){
      if(!pinned.signal.aborted){
       loadingNext=false;
       nextPage.disabled=false;
       nextPage.textContent='Load next page';
      }
      throw err;
     }
    });
   };
   const nextPage=button('Load next page',triggerNext);
   nextPage.dataset.nextPage='';
   s.append(nextPage);
   if(onAppend && typeof IntersectionObserver==='function'){
    const scrollRoot=document.querySelector<HTMLElement>('.workspace-content');
    observer=new IntersectionObserver(entries=>{
     if(entries.some(entry=>entry.isIntersecting))triggerNext();
    },{root:scrollRoot,rootMargin:'280px 0px'});
    observer.observe(nextPage);
    pinned.signal.addEventListener('abort',()=>observer?.disconnect(),{once:true});
   }
  }
 }
 return env;
}
function branchOutputs(data:ObjectValue):HTMLElement[]{
 const present=(item:Json,pending:boolean)=>{
  const match=object(item),record=object(match.record);
  const id=hash(record.txid),index=decimal(record.out_idx,4294967295n);
  const destination=pending?'/transactions/by-id/'+id:'/outputs/'+id+'/'+index;
  return outputCard(record,render(match),link(destination,'Output '+index+' · '+id));
 };
 const confirmed=(data.items as Json[]).map(item=>present(item,false));
 const pending=(data.unconfirmed_items as Json[]|undefined)??[];
 const sections=[node('h4','Confirmed snapshot'),...confirmed];
 if(pending.length){
  sections.push(node('h4','Mempool observations'),
   node('p','These outputs and pending spends can change while the confirmed snapshot stays the same.'),
   ...pending.map(item=>present(item,true)));
 }
 return sections;
}
async function transactionOverview(route:string,target:ParentNode,signal:AbortSignal):Promise<Envelope|null>{
 try {
  return await section('Overview',route,undefined,data=>transactionSummary(data,render(data)),target);
 } catch(error) {
  const id=route.match(/^\/transactions\/by-id\/([0-9a-f]{64})$/)?.[1];
  if(!id||!(error instanceof ApiError)||error.status!==404)throw error;
  const pending=await client.pendingTransaction(id,signal);
  if(!pending)throw error;
  const summary=node('section');
  const status=node('h3',transactionStatusLabel(pending.tx_status));
  status.setAttribute('aria-live', 'polite');
  const idCode = node('code', id);
  idCode.className = 'id-pill';
  summary.append(status, node('p', 'Transaction ID'), copyableWrap(idCode, id, 'transaction ID'));
  if(watches){
   summary.append(watchTransactionButton(watches,id));
   const scope=watches.scope;
   let revision=0;
   const reload=async()=>{
    const current=++revision;
    const received=await observeTransaction(client,scope,id,signal);
    if(signal.aborted||current!==revision)return;
    status.textContent=received.kind==='unavailable'?'Status unavailable'
     :received.kind==='missing'?'Absent from the current indexed chain'
      :transactionStatusLabel(received.kind);
   };
   const track=new WatchEvents(signal).track(event=>{
    if(event.txid&&event.txid!==id)return;
    if(event.kind==='refresh'){void reload();return;}
    revision++;
    status.textContent=transactionStatusLabel(event.status);
   },()=>void reload());
   track({txids:[id]});
  }
  target.appendChild(summary);
  return null;
 }
}
function verifyWireDetails(transaction: ObjectValue, chunk: ObjectValue) {
 if (chunk.txid !== transaction.txid || chunk.txhash !== transaction.txhash || chunk.total_bytes !== transaction.wire_size) {
  throw new Error('The node returned conflicting wire details for this transaction.');
 }
}
async function wire(transaction: ObjectValue, offset: string, normalizedCoinbase: boolean) {
 const id = hash(transaction.txid);
 const title = normalizedCoinbase ? 'Indexed wire bytes at ' : 'Exact wire bytes at ';
 const env = await section(title + offset, '/transactions/by-id/' + id + '/wire?offset=' + offset + '&length=32768', undefined, data => {
  verifyWireDetails(transaction, data);
  return [render(data)];
 });
 if (env.data.next_offset !== null) {
  const next = decimal(env.data.next_offset);
  if (BigInt(next) <= BigInt(offset)) throw new Error('Nonadvancing wire offset');
  results.append(button('Next wire chunk', () => void extra(() => wire(transaction, next, normalizedCoinbase))));
 }
}
async function showMinerMessage(transactions: Envelope, pinned: PinnedView, target: ParentNode) {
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
 verifyWireDetails(coinbase, wire.data);
 const bytes = String(wire.data.bytes_hex);
 if (BigInt(bytes.length / 2) !== length) {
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
 target.append(card);
}
async function navigate(route:string,payload?:ObjectValue,retry=0):Promise<void>{
 clearSearchError();
 controller.abort();
 controller=new AbortController();
 const own=controller, pinned=new PinnedView(client,own.signal);
 view=pinned;
 current=route;
 body=payload;
 syncPageShell(route, true);
 const pending=document.createDocumentFragment();
 let startAnalytics: (() => Promise<void>) | undefined;
 const load=(title:string,path:string,body?:ObjectValue,presentation?:(data:ObjectValue)=>HTMLElement[])=>
  section(title,path,body,presentation,pending);
 notice.classList.remove('error');
 notice.textContent='';
 notice.classList.add('loading-previous');
 results.setAttribute('aria-busy','true');
 const showProgress=setTimeout(()=>{
  if(!own.signal.aborted)notice.textContent='Loading records…';
 },250);
 try{
  if(route==='/network'){
   const env = await pinned.get('/blocks?page_size=12');
   const blocks = (env.data.items as Json[]).map(object);
   const activityElements = recentBlockActivity(blocks);
   const stripEl = activityElements.find(el => el.classList.contains('block-strip'));
   const analytics = networkAnalytics(client, own.signal, env, blocks, mempool => {
    if (stripEl) setStripMempool(stripEl, mempool);
   });
   pending.append(node('h2','Network overview'), ...analytics.elements);
   startAnalytics = analytics.start;
   const activity = node('section');
   activity.append(node('h3', 'Latest blocks'), ...activityElements);
   pending.append(activity);
  }
  else if(route==='/transactions'){
   const expandTx = async (tx: ObjectValue, container: HTMLElement) => {
    const txid = hash(tx.txid);
    const [ins, outs] = await Promise.all([
     pinned.get('/transactions/by-id/' + txid + '/inputs?page_size=25'),
     pinned.get('/transactions/by-id/' + txid + '/outputs?page_size=25'),
    ]);
    pinned.signal.throwIfAborted();
    container.replaceChildren(...renderInlineTxAccordion(
     tx,
     (ins.data.items as Json[]).map(object),
     (outs.data.items as Json[]).map(object),
    ));
   };
   const txOptions = { showBlockColumn: true, onExpand: expandTx };
   const fetchBlocksTxs = async (blocks: ObjectValue[]) => {
    const pages = await Promise.all(blocks.map(async block => {
     const id = hash(block.block_id);
     const txs = await pinned.get('/blocks/' + id + '/transactions?page_size=25');
     return (txs.data.items as Json[]).map(object);
    }));
    return pages.flat();
   };
   const env = await pinned.get('/blocks?page_size=12');
   const blocks = (env.data.items as Json[]).map(object);
   pending.append(node('h2','Recent transactions'));
   if (!blocks.length) {
    pending.append(node('p', 'No indexed blocks are available.'));
   } else {
    const items = await fetchBlocksTxs(blocks);
    const gridSection = node('section');
    gridSection.className = 'tx-grid-section';
    const table = blockTransactions(items, txOptions);
    gridSection.append(table);
    let nextCursor = typeof env.data.next_cursor === 'string' ? env.data.next_cursor : null;
    if (nextCursor && table.tagName === 'TABLE') {
     let loadingMore = false;
     let observer: IntersectionObserver | undefined;
     const loadMoreBtn = button('Load more transactions', () => triggerMore());
     loadMoreBtn.dataset.nextPage = '';
     const triggerMore = () => {
      if (loadingMore || !nextCursor || pinned.signal.aborted) return;
      const cursorToFetch = nextCursor;
      loadingMore = true;
      observer?.disconnect();
      loadMoreBtn.disabled = true;
      loadMoreBtn.textContent = 'Loading more…';
      void extra(async () => {
       try {
        const nextEnv = await pinned.get('/blocks?page_size=12&cursor=' + encodeURIComponent(cursorToFetch));
        const nextBlocks = (nextEnv.data.items as Json[]).map(object);
        const nextItems = await fetchBlocksTxs(nextBlocks);
        pinned.signal.throwIfAborted();
        appendTransactionRows(table, nextItems, txOptions);
        nextCursor = typeof nextEnv.data.next_cursor === 'string' ? nextEnv.data.next_cursor : null;
        loadingMore = false;
        if (!nextCursor) {
         loadMoreBtn.remove();
        } else {
         loadMoreBtn.disabled = false;
         loadMoreBtn.textContent = 'Load more transactions';
         observer?.observe(loadMoreBtn);
        }
       } catch (err) {
        if (!pinned.signal.aborted) {
         loadingMore = false;
         loadMoreBtn.disabled = false;
         loadMoreBtn.textContent = 'Load more transactions';
        }
        throw err;
       }
      });
     };
     gridSection.append(loadMoreBtn);
     if (typeof IntersectionObserver === 'function') {
      const scrollRoot = document.querySelector<HTMLElement>('.workspace-content');
      observer = new IntersectionObserver(entries => {
       if (entries.some(entry => entry.isIntersecting)) triggerMore();
      }, { root: scrollRoot, rootMargin: '280px 0px' });
      observer.observe(loadMoreBtn);
      pinned.signal.addEventListener('abort', () => observer?.disconnect(), { once: true });
     }
    }
    pending.append(gridSection);
   }
  }
  else if(route==='/mining-cost'){
   let defaults;
   try {
    const env = await pinned.get('/blocks?page_size=12');
    const blocks = (env.data.items as Json[]).map(object);
    const latest = blocks[0], earliest = blocks.at(-1);
    if (latest && earliest && blocks.length > 1) {
     const tip = await pinned.get('/blocks/' + hash(latest.block_id));
     defaults = recentMiningDefaults(Number(object(tip.data.header).bits), blocks.length - 1,
      Number(latest.time) - Number(earliest.time));
    }
   } catch (failure) {
    own.signal.throwIfAborted();
    if (failure instanceof ApiError && failure.status === 409) throw failure;
   }
   pending.append(...miningCostCalculator(defaults));
  }
  else if(route==='/branches'){pending.append(node('p', 'Query the branch index to see matching outputs.'));}
  else if(route==='/watches' || route.startsWith('/watches?')){
   const draft = new URL(route, 'http://local').searchParams.get('address')?.slice(0, 80) ?? '';
   const feed = new WatchEvents(own.signal);
   pending.append(node('h2','Watch list'),watchPanel(client,watches,own.signal,feed),addressWatchPanel(client,addressWatches,own.signal,draft,feed));
  }
  else if(/^\/address\/[^/?]+$/.test(route)){
   let rawAddr = route.slice('/address/'.length);
   try { rawAddr = decodeURIComponent(rawAddr); } catch { /* keep raw */ }
   const resetBranch = document.body.dataset.watchBranchDomain === 'reset';
   let elements: HTMLElement[];
   try {
    elements = await loadAddressView(pinned, rawAddr, addressWatches, resetBranch);
   } catch (err) {
    if (err instanceof ApiError || own.signal.aborted) throw err;
    throw new ValidationError(err instanceof Error ? err.message : 'Enter a valid Lotus receiving address.');
   }
   pending.append(node('h2','Address'), ...elements);
  }
  else if(route==='/status'){
   const status=await client.status(own.signal);
   pending.append(node('h2','Index status'),...indexStatusView(status));
  }
  else if(route==='/history'){pending.append(...historyView(dailyStats,own.signal));}
  else if(route==='/stats'||route.startsWith('/stats?')||route==='/price'||route.startsWith('/price?')){
   const analytics = analyticsDetail(route, client, own.signal, data => render(data));
   pending.append(node('h2', route.startsWith('/price') ? 'Energy-spend XPI price oracle' : 'Network statistics'), ...analytics.elements);
   startAnalytics = analytics.start;
  }
  else if(route.startsWith('/branches')){
   pending.append(node('h2','Public branch / path inspector'),node('p','OR within root sets; AND across positions on the same output. Roots do not prove ownership. Hidden scripts, hidden leaves and unknown proof positions remain unknown.'));
   await load('Matching outputs',route,payload,branchOutputs);
  }
  else if(/^\/transactions\/by-(id|hash)\//.test(route)){
   pending.append(node('h2','Transaction'));
   const env=await transactionOverview(route,pending,own.signal);
   if(env){
    const id=hash(env.data.txid);
    if(watches){
     const overviewSec=pending.querySelector('section');
     if(overviewSec) overviewSec.append(watchTransactionButton(watches,id));
     else pending.append(watchTransactionButton(watches,id));
    }
    const txRoute='/transactions/by-id/'+id;
    const inputs=document.createDocumentFragment();
    const outputs=document.createDocumentFragment();
    const blockHeight=String(object(env.data.location).height);
    const [inputPage]=await Promise.all([
     section('Inputs',txRoute+'/inputs',undefined,data=>(data.items as Json[]).map(item=>{
      const input=object(item),index=decimal(input.input_index,4294967295n);
      const witness=button('Witnesses: input '+index,()=>void extra(()=>section('Public witnesses for input '+index,txRoute+'/witnesses?input_index='+index)));
      return inputCard(input,render(input),witness,blockHeight);
     }),inputs),
     section('Amounts in this transaction',txRoute+'/outputs',undefined,data=>(data.items as Json[]).map(item=>{
      const output=object(item),index=decimal(output.out_idx,4294967295n);
      return outputCard(output,render(output),link('/outputs/'+id+'/'+index,'Output '+index));
     }),outputs),
    ]);
    const flowGrid=node('div');
    flowGrid.className='tx-flow-grid';
    const flowArrow=node('div','→');
    flowArrow.className='tx-flow-arrow';
    flowArrow.setAttribute('aria-hidden','true');
    const outputsSec=outputs.firstElementChild;
    const inputsSec=inputs.firstElementChild;
    if(outputsSec) outputsSec.classList.add('tx-flow-col-outputs');
    if(inputsSec) inputsSec.classList.add('tx-flow-col-inputs');
    flowGrid.append(outputs,flowArrow,inputs);
    const normalizedCoinbase=(inputPage.data.items as Json[]).some(item=>hasNormalizedCoinbaseSelector(object(item)));
    const wireLabel=normalizedCoinbase ? 'Inspect indexed transaction wire' : 'Inspect exact transaction wire';
    pending.append(flowGrid,button(wireLabel,()=>void extra(()=>wire(env.data,'0',normalizedCoinbase))));
   }
  }else if(/^\/blocks\/(by-height\/)?[^/?]+$/.test(route)){
   pending.append(node('h2','Block'));
   const block=await load('Overview',route,undefined,blockSummary);
   const transactions=await load('Transactions','/blocks/'+hash(block.data.block_id)+'/transactions',
    undefined,data=>[blockTransactions((data.items as Json[]).map(object), {
     onExpand: async (tx, container) => {
      const txid = hash(tx.txid);
      const [ins, outs] = await Promise.all([
       pinned.get('/transactions/by-id/' + txid + '/inputs?page_size=25'),
       pinned.get('/transactions/by-id/' + txid + '/outputs?page_size=25'),
      ]);
      pinned.signal.throwIfAborted();
      container.replaceChildren(...renderInlineTxAccordion(
       tx,
       (ins.data.items as Json[]).map(object),
       (outs.data.items as Json[]).map(object),
      ));
     },
    })]);
   const header=node('details');
   header.append(node('summary','Block header and technical details'),render(block.data));
   pending.append(header);
   try {
    await showMinerMessage(transactions,pinned,pending);
   } catch (error) {
    // A superseded snapshot still invalidates the entire view.
    if (error instanceof ApiError && error.status === 409) throw error;
   }
  }
  else if(/^\/assets\/[^/?]+$/.test(route)){pending.append(node('h2','Native asset'),node('p','Integer units; decimals, issuer, mint cap and supply unknown. First observed occurrence is not a unique genesis or issuer proof.'));const env=await load('Registry detail',route),id=hash(env.data.token_id);await load('Events','/assets/'+id+'/events');await load('Output history including burns','/assets/'+id+'/outputs?view=history');await load('Unspent outputs','/assets/'+id+'/outputs?view=unspent');}
  else if(route==='/blocks'){pending.append(node('h2','Canonical blocks'));await section('Latest blocks',route+'?page_size=25',undefined,data=>recentBlockActivity((data.items as Json[]).map(object)),pending,(existing,data)=>appendBlockActivity(existing,(data.items as Json[]).map(object)));}
  else if(route.startsWith('/outputs/')){pending.append(node('h2','Historical output'));await load('Output',route,undefined,data=>[outputCard(data,render(data))]);}
  else if(route==='/assets'||route.startsWith('/assets?')){pending.append(node('h2','Native assets'));await load('Indexed assets',route,undefined,assetList);}
  else{pending.append(node('h2','Native assets'));await load('Records',route);}
  own.signal.throwIfAborted();
  if(startAnalytics){
   let timer: ReturnType<typeof setTimeout> | undefined;
   await Promise.race([
    startAnalytics(),
    new Promise<void>(resolve=>{ timer=setTimeout(resolve,1500); }),
   ]);
   if(timer)clearTimeout(timer);
   own.signal.throwIfAborted();
  }
  const moveFocus=results.contains(document.activeElement) && document.activeElement!==results;
  results.replaceChildren(pending);
  renderedRoute=route;
  results.classList.remove('stale');
  if(pinned.envelope)observation(pinned.envelope);else anchor.replaceChildren();
  notice.classList.remove('error');
  notice.textContent='';
  notice.classList.remove('loading-previous');
  syncPageShell(route);
  if(moveFocus)results.focus();
 }catch(e){
  if(own.signal.aborted)return;
  if(e instanceof ApiError&&e.status===409&&retry<1){
   clearTimeout(showProgress);
   await navigate(route,payload,retry+1);
   return;
  }
  if(e instanceof ApiError&&e.status===404&&autoHashFallback&&route==='/transactions/by-id/'+autoHashFallback){
   const fallbackHash=autoHashFallback;
   autoHashFallback='';
   try{
    await client.request('/blocks/'+fallbackHash,own.signal);
    own.signal.throwIfAborted();
    clearTimeout(showProgress);
    setHashSilently('/blocks/'+fallbackHash);
    await navigate('/blocks/'+fallbackHash);
    return;
   }catch{
    if(own.signal.aborted)return;
   }
  }
  autoHashFallback='';
  if(!(e instanceof ApiError&&e.status===503)){
   renderedRoute='';
   results.replaceChildren();
   anchor.replaceChildren();
   if(route==='/status')results.append(node('h2','Index status'));
   syncPageShell(route);
  }else if(renderedRoute!==route || !results.firstElementChild){
   results.replaceChildren();
   anchor.replaceChildren();
   results.append(node('h2',route.startsWith('/stats') ? 'Network statistics' : route.startsWith('/price') ? 'Price Oracle' : areaLabels[route.split('/')[1] ?? ''] ?? 'Explorer'));
   renderedRoute='';
   syncPageShell(route);
  }
  notice.classList.remove('loading-previous');
  error(e);
 }finally{
  clearTimeout(showProgress);
  if(controller===own)results.removeAttribute('aria-busy');
 }
}
results.addEventListener('click',event=>{
 if(results.getAttribute('aria-busy')==='true' && event.target instanceof Element && event.target.closest('button')){
  event.preventDefault();
  event.stopImmediatePropagation();
 }
},true);
$('#connect').addEventListener('submit',e=>{e.preventDefault();try{try{client=new Client($<HTMLInputElement>('#base').value.trim());}catch{throw new ValidationError('Enter a valid http:// or https:// Chronik API origin without credentials, query, or fragment.');}sessionStorage.setItem('lotus-explorer-base',client.base);setHashSilently('/blocks');void navigate('/blocks');}catch(err){error(err);}});
const searchKind = $<HTMLSelectElement>('#kind');
const query = $<HTMLInputElement>('#query');
const queryError = $('#query-error');
const searchDetect = document.querySelector<HTMLElement>('#search-detect');
const searchKbdHint = document.querySelector<HTMLElement>('#search-kbd-hint');
let autoHashFallback = '';
const searchOptions: Record<SearchKind, [string, string]> = {
 address: ['Lotus address', 'Paste a Lotus receiving address (xpi1…, txpi1…, or rxpi1…).'],
 txid: ['Find a payment', 'Paste the transaction ID from your wallet.'],
 height: ['Find a block by height', 'Enter a block number, such as 1.'],
 block: ['Find a block by ID', 'Enter the 64-character block ID.'],
 txhash: ['Find a transaction by wire hash', 'Enter the 64-character wire hash.'],
 asset: ['Find a token', 'Enter the 64-character token ID.'],
 branch: ['Find a branch', 'Enter the 64-character branch root.'],
 outpoint: ['Find a transaction output', 'Enter the transaction ID, a colon, and the output number.'],
};

function detectAutoSearchKind(entered: string): { kind: SearchKind; badge: string } | null {
 if (!entered) return null;
 if (entered.includes(':')) return { kind: 'outpoint', badge: 'Output' };
 if (/^[0-9]{1,20}$/.test(entered)) return { kind: 'height', badge: 'Block height' };
 if (/^(?:t|r)?xpi1/i.test(entered)) return { kind: 'address', badge: 'Address' };
 if (/^[0-9a-f]{64}$/i.test(entered)) return { kind: 'txid', badge: 'Tx / Block' };
 return null;
}

function syncSearchKbdHint() {
 if (!searchKbdHint) return;
 const hide = document.activeElement === query || query.value.length > 0 || Boolean(searchDetect && !searchDetect.hidden);
 searchKbdHint.hidden = hide;
}

function updateSearchDetect() {
 if (!searchDetect) {
  syncSearchKbdHint();
  return;
 }
 if (searchKind.value !== 'auto') {
  searchDetect.hidden = true;
  searchDetect.textContent = '';
  syncSearchKbdHint();
  return;
 }
 const detected = detectAutoSearchKind(query.value.trim());
 if (detected) {
  searchDetect.textContent = detected.badge;
  searchDetect.hidden = false;
 } else {
  searchDetect.hidden = true;
  searchDetect.textContent = '';
 }
 syncSearchKbdHint();
}

function clearSearchError() {
 queryError.hidden = true;
 queryError.textContent = '';
 query.removeAttribute('aria-invalid');
 query.setAttribute('aria-describedby', 'query-format');
}

function describeSearchValue() {
 const [label, hint] = searchOptions[searchKind.value as SearchKind] ?? ['Search Explorer', 'Enter a block height, 64-character transaction or block hash, xpi1/txpi1/rxpi1 address, or transaction output.'];
 $('#query-label').textContent = label;
 $('#query-format').textContent = hint;
 clearSearchError();
 updateSearchDetect();
}

$('#search').addEventListener('submit', event => {
 event.preventDefault();
 const entered = query.value.trim();
 const isAuto = searchKind.value === 'auto';
 let kind = searchKind.value as SearchKind | 'auto';
 let normalized = entered;
 autoHashFallback = '';
 if (kind === 'auto') {
  const detected = detectAutoSearchKind(entered);
  if (detected) {
   kind = detected.kind;
   if (kind === 'txid' && /^[0-9a-f]{64}$/i.test(entered)) {
    normalized = entered.toLowerCase();
    autoHashFallback = normalized;
   } else if (kind === 'outpoint') {
    const parts = entered.split(':');
    if (parts.length === 2 && /^[0-9a-f]{64}$/i.test(parts[0] ?? '')) {
     normalized = (parts[0] ?? '').toLowerCase() + ':' + (parts[1] ?? '');
    }
   }
  } else {
   kind = 'txid';
  }
 }
 let route: string;
 try {
  if (kind === 'address') {
   const resetBranch = document.body.dataset.watchBranchDomain === 'reset';
   const { address } = decodeAddressForView(normalized, addressWatches, resetBranch);
   route = '/address/' + address;
  } else route = searchRoute(kind, normalized);
 } catch (error) {
  autoHashFallback = '';
  queryError.hidden = false;
  queryError.textContent = kind === 'address' && error instanceof Error ? error.message
   : kind === 'txid' && isAuto ? 'Enter a transaction ID, block height, receiving address, or transaction output.'
   : kind === 'txid' ? 'Check the transaction ID. Copy it again from your wallet.' : searchOptions[kind][1];
  query.setAttribute('aria-invalid', 'true');
  query.setAttribute('aria-describedby', 'query-format query-error');
  query.focus();
  return;
 }
 clearSearchError();
 if (kind === 'branch') {
  const branchRoute = '/branches/outputs?' + new URLSearchParams({root: hash(normalized.toLowerCase())});
  if (location.hash === '#' + branchRoute) void navigateHash(branchRoute);
  else location.hash = branchRoute;
 } else if (location.hash === '#' + route) {
  void navigate(route);
 } else {
  location.hash = route;
 }
});
query.addEventListener('input', () => { clearSearchError(); updateSearchDetect(); });
query.addEventListener('focus', syncSearchKbdHint);
query.addEventListener('blur', syncSearchKbdHint);
searchKind.addEventListener('change', describeSearchValue);
window.addEventListener('pageshow', describeSearchValue);
describeSearchValue();

function isEditableElement(target: EventTarget | null): boolean {
 if (!target || typeof target !== 'object') return false;
 const el = target as { tagName?: unknown; isContentEditable?: unknown; closest?: (s: string) => unknown };
 const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
 if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
 if (el.isContentEditable === true) return true;
 if (typeof el.closest === 'function' && el.closest('[contenteditable=""], [contenteditable="true"]') !== null) return true;
 return false;
}
document.addEventListener('keydown', (event) => {
 if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
  if (isEditableElement(document.activeElement) || isEditableElement(event.target)) return;
  event.preventDefault();
  query.focus();
  query.select();
 } else if (event.key === 'Escape' && document.activeElement === query) {
  query.blur();
 }
});

const localJumps = new Map<string, () => void>([
 ['results', () => results.focus()],
 ['branch-form', () => { location.replace('#/branches'); }],
]);
$('a[href="#results"]').addEventListener('click', (event) => {
 if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
 event.preventDefault();
 results.focus();
});
let keyboardRoute = '';
document.addEventListener('click', event => {
 const target = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#/"]') : null;
 if (!target || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
 clearSearchError();
 keyboardRoute = event.detail === 0 && target.hash !== location.hash ? target.hash.slice(1) : '';
});
function setHashSilently(route: string) {
 const target = '#' + route;
 if (location.hash !== target) {
  suppressHash = target;
  location.hash = target;
 }
}
function showUnknownRoute(route: string) {
 controller.abort();
 results.classList.remove('stale');
 results.replaceChildren();
 anchor.replaceChildren();
 branchForm.hidden = true;
 pageSections.hidden = true;
 $('#workspace-title').textContent = 'Explorer';
 for (const item of document.querySelectorAll<HTMLAnchorElement>('.primary-nav a[href^="#/"]')) {
  item.removeAttribute('aria-current');
 }
 notice.classList.remove('loading-previous');
 notice.classList.add('error');
 notice.textContent = 'Unknown route: ' + route + '.';
 notice.append(button('Go to Blocks', () => { location.hash = '#/blocks'; }));
}
function resolveBranchToken(raw: string): string {
 const trimmed = raw.trim();
 if (/^(?:t|r)?xpi1/i.test(trimmed)) {
  const lower = trimmed.toLowerCase();
  const hrp = lower.startsWith('txpi1') ? 'txpi' : lower.startsWith('rxpi1') ? 'rxpi' : 'xpi';
  try {
   if (addressWatches && addressWatches.hrp === hrp) return addressWatches.decode(trimmed).root;
   return nativeAddress(trimmed, hrp, document.body.dataset.watchBranchDomain === 'reset').root;
  } catch (err) {
   throw new ValidationError(err instanceof Error ? err.message : 'Enter a valid Lotus receiving address or 64-character hex branch root.');
  }
 }
 try {
  return hash(trimmed.toLowerCase());
 } catch {
  throw new ValidationError('Enter a 64-character lowercase hex ID for each branch root, or paste a Lotus receiving address.');
 }
}
function parseBranchForm(): {route: string; payload: ObjectValue} {
 const rawRoots = $<HTMLTextAreaElement>('#roots').value.split(/\s+/).filter(Boolean);
 const any_branch: string[] = [];
 for (const r of rawRoots) {
  any_branch.push(resolveBranchToken(r));
 }
 const rawPositions = $<HTMLTextAreaElement>('#positions').value.trim();
 let parsed: unknown = [];
 if (rawPositions) {
  try { parsed = JSON.parse(rawPositions); }
  catch { throw new ValidationError('Position predicates must be valid JSON, e.g. [{"position":"0","roots":["<64-hex>"]}].'); }
 }
 if (!Array.isArray(parsed)) {
  throw new ValidationError('Position predicates must be a JSON array, e.g. [{"position":"0","roots":["<64-hex>"]}].');
 }
 const positions: ObjectValue[] = [];
 for (const item of parsed) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
   throw new ValidationError('Each position predicate must be an object with "position" and "roots".');
  }
  const p = item as Record<string, unknown>;
  let posStr: string;
  if (typeof p.position === 'number') {
   if (!Number.isInteger(p.position) || p.position < 0 || p.position > 255) {
    throw new ValidationError('Position must be an integer from 0 to 255.');
   }
   posStr = String(p.position);
  } else {
   try { posStr = decimal(p.position, 255n); }
   catch { throw new ValidationError('Position must be an integer from 0 to 255.'); }
  }
  if (!Array.isArray(p.roots) || p.roots.length === 0) {
   throw new ValidationError('Each position predicate must include a non-empty array of 64-character lowercase hex roots.');
  }
  const roots: string[] = [];
  for (const r of p.roots) {
   try { roots.push(hash(r)); }
   catch { throw new ValidationError('Each position predicate root must be a 64-character lowercase hex ID.'); }
  }
  positions.push({position: posStr, roots});
 }
 if (any_branch.length === 0 && positions.length === 0) {
  throw new ValidationError('Enter at least one branch root or position predicate.');
 }
 const unspent = $<HTMLInputElement>('#unspent').checked;
 const payload: ObjectValue = {any_branch, positions, page_size: '25'};
 if (!unspent) payload.include_burn = $<HTMLInputElement>('#burn').checked;
 return {route: unspent ? '/branches/utxos' : '/branches/outputs', payload};
}
let routeGeneration = 0;
async function navigateHash(route: string) {
 if (route.startsWith('/branches?') || route.startsWith('/branches/outputs') || route.startsWith('/branches/utxos')) {
  const url = new URL(route, 'http://local');
  const root = url.searchParams.get('root');
  if (root !== null) {
   if (/^[0-9a-f]{64}$/.test(root)) {
    $<HTMLTextAreaElement>('#roots').value = root;
    const apiPath = url.pathname === '/branches/utxos' ? '/branches/utxos' : '/branches/outputs';
    const apiPayload: ObjectValue = apiPath === '/branches/utxos'
     ? {any_branch: [hash(root)], page_size: '25'}
     : {any_branch: [hash(root)], page_size: '25', include_burn: true};
    return navigate(apiPath, apiPayload);
   }
   showValidationError('Enter a 64-character lowercase hex ID.');
   return;
  }
  return navigate('/branches');
 }
 return navigate(route);
}
$('#branches').addEventListener('submit', e => {
 e.preventDefault();
 try {
  const {route, payload} = parseBranchForm();
  setHashSilently(route);
  void navigate(route, payload);
 } catch (err) {
  error(err);
 }
});
const branchTrySample = document.querySelector<HTMLButtonElement>('#branch-try-sample');
if (branchTrySample) {
 branchTrySample.addEventListener('click', () => {
  void (async () => {
   branchTrySample.disabled = true;
   notice.classList.remove('error');
   notice.textContent = 'Finding latest block coinbase branch…';
   try {
    const sampleView = new PinnedView(client, controller.signal);
    const blocksEnv = await sampleView.get('/blocks?page_size=1');
    const latest = (blocksEnv.data.items as Json[])[0];
    if (!latest) throw new ValidationError('No indexed blocks are available yet.');
    const txsEnv = await sampleView.get('/blocks/' + hash(object(latest).block_id) + '/transactions?page_size=1');
    const firstTx = (txsEnv.data.items as Json[])[0];
    if (!firstTx) throw new ValidationError('No transactions found in the latest block.');
    const outsEnv = await sampleView.get('/transactions/by-id/' + hash(object(firstTx).txid) + '/outputs?page_size=1');
    const firstOut = (outsEnv.data.items as Json[])[0];
    const branches = firstOut ? (object(firstOut).branches as Json[]) : [];
    const sampleRoot = typeof branches[0] === 'string' ? hash(branches[0]) : '';
    if (!sampleRoot) throw new ValidationError('Latest block coinbase output has no indexed branch root.');
    $<HTMLTextAreaElement>('#roots').value = sampleRoot;
    $<HTMLTextAreaElement>('#positions').value = '[]';
    const {route, payload} = parseBranchForm();
    setHashSilently(route);
    await navigate(route, payload);
   } catch (err) {
    if (!controller.signal.aborted) error(err);
   } finally {
    branchTrySample.disabled = false;
   }
  })();
 });
}
const knownRoutePattern = /^\/(network|stats|history|price|blocks|transactions|assets|outputs|watches|status|mining-cost|branches|address)(\/|\?|$)/;
window.addEventListener('hashchange', async () => {
 if (suppressHash && location.hash === suppressHash) {
  suppressHash = '';
  return;
 }
 clearSearchError();
 const route = location.hash.slice(1) || '/network';
 const generation = ++routeGeneration;
 const moveHeadingFocus = route === keyboardRoute;
 keyboardRoute = '';
 const jump = localJumps.get(route);
 if (jump) {
  jump();
  return;
 }
 if (!knownRoutePattern.test(route)) {
  showUnknownRoute(route);
  return;
 }
 $('.workspace-content').scrollTop = 0;
 window.scrollTo(0, 0);
 await navigateHash(route);
 if (moveHeadingFocus && generation === routeGeneration && (location.hash.slice(1) || '/network') === route && !notice.textContent) {
  const heading = results.querySelector('h2') ?? branchForm.querySelector('h2');
  if (heading) {
   heading.tabIndex = -1;
   heading.focus({preventScroll: true});
  }
 }
});
const configured = $('#connect').hidden ? location.origin :
 new URL(location.href).searchParams.get('api') ?? sessionStorage.getItem('lotus-explorer-base') ?? location.origin;
$<HTMLInputElement>('#base').value = configured;
try{
 client=new Client(configured);
 const route = location.hash.slice(1);
 const jump = localJumps.get(route);
 jump?.();
 if (route !== 'branch-form') {
  const target = jump || !route ? '/network' : route;
  if (!knownRoutePattern.test(target)) showUnknownRoute(target);
  else void navigateHash(target);
 }
}catch(e){error(e);}
