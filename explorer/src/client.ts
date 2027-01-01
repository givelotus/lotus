export type Json = null | boolean | string | number | Json[] | {[key: string]: Json};
export type ObjectValue = {[key: string]: Json};
export type Snapshot = {chain_id:string; genesis:string; profile_id:string; tip:string; height:string; service_epoch:string; generation:string};
export interface BlockSummary {block_id:string;prev_id:string;height:string;time:string;size:string;tx_count:string;status:'confirmed';confirmations:string}
export interface TxSummary {txid:string;txhash:string;location:ObjectValue;status:'confirmed';confirmations:string;input_count:string;output_count:string;wire_size:string}
export interface ByteRef {offset:string;length:string}
export type Envelope = {api_version:'1'; snapshot_token:string; snapshot:Snapshot; coverage:ObjectValue; data:ObjectValue};
/** `data` is absent from a server that reports only the status. */
export type PendingTransaction = {txid:string; tx_status:'unconfirmed'|'frozen'; data?:ObjectValue};
/** Where a page reads one record's parts: a pinned snapshot, or a waiting transaction. */
export interface RecordView {readonly signal:AbortSignal; get(route:string,body?:ObjectValue):Promise<Pick<Envelope,'data'>>}
export class ApiError extends Error {
 attempts:RequestAttempt[]=[];
 constructor(public status:number, public code:string, message:string, readonly snapshot:Snapshot|null=null,
  readonly completeCoverage=false) { super(message); }
}
export type RequestAttempt={attempt:number;status:number|null;code:string|null;meaning:string|null;elapsed_ms:number;retry_in_ms:number|null};
export type RequestTrace={url:string;method:string;attempts:RequestAttempt[];outcome:'success'|'error'|'cancelled'|'deadline'};
export type RetryPolicy={deadlineMs?:number;backoffMs?:readonly number[]};
export const decimal = (value:unknown, max:bigint=340282366920938463463374607431768211455n):string => {
  if(typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value) || value.length>max.toString().length || BigInt(value)>max) throw new Error('Invalid canonical unsigned integer');
  return value;
};
export const hash = (value:unknown):string => { if(typeof value!=='string'|| !/^[0-9a-f]{64}$/.test(value)) throw new Error('Invalid 64-character hex identity'); return value; };
export const object = (value:unknown):ObjectValue => { if(!value || typeof value!=='object'||Array.isArray(value)) throw new Error('Invalid object'); return value as ObjectValue; };
/** One signal that ends as soon as one of `signals` does. `AbortSignal.any` needs Safari 17.4, Chrome 116 or Firefox 124; `wallets/vase-web/src/any-signal.js` is the same for Vase. */
export function anySignal(signals:readonly AbortSignal[]):AbortSignal {
 const controller=new AbortController(),listening={once:true,signal:controller.signal};
 for(const signal of signals){
  if(signal.aborted)controller.abort(signal.reason);
  if(controller.signal.aborted)break;
  signal.addEventListener('abort',()=>controller.abort(signal.reason),listening);
 }
 return controller.signal;
}
const u64=(v:unknown)=>decimal(v,18446744073709551615n);
const strings = new Set(['height','time','size','tx_count','confirmations','tx_index','input_count','output_count','wire_size','lock','input_index','flags','prev_index','sequence','path_index','witness_count','witness_index','count','offset','length','total_bytes','next_offset','out_idx','value','creation_height','spent_units','output_units','explicit_burn_units','minted_units','implicit_burn_units','event_count','posting_reads','work','position','generation','from_height','through_height','bits','nonce','version','atoms_per_kcu','floor_atoms_per_kcu','time_first_seen']);
const hashes=new Set(['block_id','prev_id','txid','txhash','prev_txid','token_id','tx_root','state_root','chain_id','genesis','profile_id','tip']);
// All wire integers must stay strings; arbitrary metadata text is never interpreted as markup.
export function validateTree(value:unknown,key='',depth=0): asserts value is Json {
  if(depth>40) throw new Error('Response nesting limit');
  if(strings.has(key) && value!==null) decimal(value);
  if(hashes.has(key) && value!==null) hash(value);
  if(typeof value==='number') throw new Error('Unexpected JSON number in explorer schema');
  if(key==='header_wire' && (typeof value!=='string'|| !/^[0-9a-f]{268}$/.test(value))) throw new Error('Invalid 134-byte header');
  if(key==='bytes_hex' && (typeof value!=='string'||value.length>65536|| !/^(?:[0-9a-f]{2})*$/.test(value))) throw new Error('Invalid wire chunk');
  if(Array.isArray(value)) { if(key==='branches'||key==='roots')value.forEach(hash); if(key==='matching_positions')value.forEach(v=>decimal(v,255n)); if(key==='paths')for(const path of value){if(!Array.isArray(path))throw new Error('Invalid ordered path');path.forEach(v=>decimal(v,255n));} if(value.length>4096) throw new Error('Array limit'); value.forEach(v=>validateTree(v,'',depth+1)); }
  else if(value && typeof value==='object') { if(Object.keys(value).length>128) throw new Error('Object limit'); for(const [k,v] of Object.entries(value)) { const record=value as Record<string,unknown>; if(k==='value' && (record.series==='electricity'||record.series==='efficiency') && (record.unit==='USD/kWh'||record.unit==='J/GH')) decimalString(v); else validateTree(v,k,depth+1); } }
  else if(!['string','boolean'].includes(typeof value)&&value!==null) throw new Error('Invalid JSON value');
  if(typeof value==='string' && value.length>262144) throw new Error('String limit');
}
export function validateEnvelope(value:unknown):Envelope {
 validateTree(value); const o=object(value),s=object(o.snapshot),c=object(o.coverage); object(o.data);
 if(o.api_version!=='1'||typeof o.snapshot_token!=='string'|| !o.snapshot_token || o.snapshot_token.length>2048) throw new Error('Invalid response envelope');
 for(const k of ['chain_id','genesis','profile_id','tip']) hash(s[k]); u64(s.height);u64(s.generation);
 if(typeof s.service_epoch!=='string'||!s.service_epoch||s.service_epoch.length>2048) throw new Error('Invalid service epoch');
 if(c.complete!==true||c.scope!=='canonical_confirmed'||c.from_height!=='0'||c.through_height!==s.height) throw new Error('Incomplete canonical coverage');
 return value as unknown as Envelope;
}
export function sameSnapshot(a:Envelope,b:Envelope):boolean { return a.snapshot_token===b.snapshot_token && (Object.keys(a.snapshot) as (keyof Snapshot)[]).every(k=>a.snapshot[k]===b.snapshot[k]); }
export type SearchKind='height'|'block'|'txid'|'txhash'|'asset'|'branch'|'outpoint'|'address';
export function searchRoute(kind:SearchKind,value:string):string {
 if(kind==='address')throw new Error('Address lookup requires the pinned wallet network.');
 value=value.trim(); if(kind==='height') return '/blocks/by-height/'+u64(value);
 if(kind==='outpoint') { const parts=value.split(':'); if(parts.length!==2) throw new Error('Use TxID:output_index'); return '/outputs/'+hash(parts[0])+'/'+decimal(parts[1],4294967295n); }
 const id=hash(value); return ({block:'/blocks/',txid:'/transactions/by-id/',txhash:'/transactions/by-hash/',asset:'/assets/',branch:'/branches/outputs?root='} as const)[kind]+id;
}
export class Client {
 readonly requestTraces:RequestTrace[]=[];
 private deadlineMs:number;
 private backoffMs:readonly number[];
 constructor(public base:string, private fetcher:typeof fetch=(...args)=>globalThis.fetch(...args),policy:RetryPolicy={}) {
   const url=new URL(base);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new Error('Use an HTTP API base without credentials/query/fragment');this.base=base.replace(/\/$/,'');
   this.deadlineMs=policy.deadlineMs??5000;this.backoffMs=Object.freeze([...(policy.backoffMs??[137,293,617])]);
   if(!Number.isInteger(this.deadlineMs)||this.deadlineMs<1||this.deadlineMs>15000||this.backoffMs.length>3||this.backoffMs.some(ms=>!Number.isInteger(ms)||ms<1||ms>1000))throw new Error('Invalid bounded request retry policy');
 }
 private async read<T>(url:URL,signal:AbortSignal,init:RequestInit,retryable:boolean,parse:(response:Response,signal:AbortSignal)=>Promise<T>):Promise<T>{
   const started=performance.now(),control=new AbortController(),attempts:RequestAttempt[]=[];let outcome:RequestTrace['outcome']='error';
   const cancel=()=>control.abort(signal.reason);signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();
   const timer=setTimeout(()=>control.abort(new DOMException('Request deadline exceeded','TimeoutError')),this.deadlineMs);
   try {
     for(let attempt=1;;attempt++){
       let response:Response|undefined;
       try {
         control.signal.throwIfAborted();
         const fetcher=this.fetcher;
         response=await abortable(fetcher===globalThis.fetch?globalThis.fetch(url,{...init,signal:control.signal,cache:'no-store'}):fetcher(url,{...init,signal:control.signal,cache:'no-store'}),control.signal);
         const value=await parse(response,control.signal);control.signal.throwIfAborted();
         attempts.push({attempt,status:response.status,code:null,meaning:null,elapsed_ms:performance.now()-started,retry_in_ms:null});outcome='success';return value;
       } catch(error) {
         const pause=retryable&&error instanceof ApiError&&error.status===503&&!control.signal.aborted?this.backoffMs[attempt-1]:undefined;
         attempts.push({attempt,status:response?.status??null,code:error instanceof ApiError?error.code:null,meaning:error instanceof Error?error.message:String(error),elapsed_ms:performance.now()-started,retry_in_ms:pause??null});
         if(control.signal.aborted)throw control.signal.reason;
         if(pause===undefined)throw error;
         await delay(pause,control.signal);
       }
     }
   } catch(error) {
     if(signal.aborted){outcome='cancelled';throw signal.reason;}
     if(control.signal.aborted){outcome='deadline';const unavailable=new ApiError(503,'index_unavailable','Request deadline exceeded before a coherent response');unavailable.attempts=attempts.slice();throw unavailable;}
     if(error instanceof ApiError)error.attempts=attempts.slice();throw error;
   } finally {
     clearTimeout(timer);signal.removeEventListener('abort',cancel);
     this.requestTraces.push({url:String(url),method:init.method??'GET',attempts:attempts.slice(),outcome});if(this.requestTraces.length>32)this.requestTraces.shift();
   }
 }
 async request(route:string,signal:AbortSignal,token?:string,body?:ObjectValue):Promise<Envelope>{
   if(token&&token.length>2048)throw new Error('Snapshot token limit');const encoded=body?JSON.stringify(body):undefined;if(encoded&&new TextEncoder().encode(encoded).length>32768)throw new Error('Request body limit');
   const url=new URL(this.base+'/api/v1/explorer'+route);if(token)url.searchParams.set('snapshot_token',token);if(new TextEncoder().encode(url.search).length>32768)throw new Error('Query limit');
   // These POST endpoints are explicitly read-only query wrappers. Every other
   // POST is sent once; only GET and these exact routes may retry a 503.
   const readonlyBranch=body!==undefined&&['/api/v1/explorer/branches/outputs','/api/v1/explorer/branches/utxos'].includes(url.pathname);
   return this.read(url,signal,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:encoded},body===undefined||readonlyBranch,async(response,attemptSignal)=>{
     const parsed=await responseJson(response,attemptSignal);const envelope=validateEnvelope(parsed);validateRoute(route,envelope.data,body);return envelope;
   });
 }
 /** A transaction that waits for a block, or null when none does; `part` is one page of its inputs, outputs or wire. */
 async pendingTransaction(txid:string,signal:AbortSignal,part=''):Promise<PendingTransaction|null>{
   const url=new URL(this.base+'/api/v1/explorer/transactions/by-id/'+hash(txid)+'/pending'+part);
   return this.read(url,signal,{method:'GET'},true,async(response,attemptSignal)=>{
     if(response.status===404){void response.body?.cancel().catch(()=>{});return null;}
     const value=await responseJson(response,attemptSignal);
     validateTree(value);
     const data=object(value);
     literal(data.api_version,'1');
     if(data.txid!==txid)throw new Error('Wrong pending transaction identity');
     const pending:PendingTransaction={txid,tx_status:pendingStatus(data.tx_status)};
     if(part||'data' in data){pending.data=object(data.data);validatePending(txid,part,pending.data);}
     return pending;
   });
 }
 async status(signal:AbortSignal):Promise<ObjectValue>{
   return this.read(new URL(this.base+'/api/v1/explorer/status'),signal,{method:'GET'},true,async(response,attemptSignal)=>validateStatus(await responseJson(response,attemptSignal)));
 }
}
function abortable<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{
 return new Promise((resolve,reject)=>{const abort=()=>{signal.removeEventListener('abort',abort);reject(signal.reason);};signal.addEventListener('abort',abort,{once:true});promise.then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});if(signal.aborted){signal.removeEventListener('abort',abort);reject(signal.reason);}});
}
function delay(ms:number,signal:AbortSignal):Promise<void>{
 return new Promise((resolve,reject)=>{if(signal.aborted){reject(signal.reason);return;}const abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason);};const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);signal.addEventListener('abort',abort,{once:true});});
}
async function responseJson(response:Response,signal:AbortSignal):Promise<unknown>{
 const parsed=await readJson(response,signal).catch(error=>{
  signal.throwIfAborted();
  if(response.status===503)throw new ApiError(503,'index_unavailable','Unavailable service sent an invalid response: '+String(error));
  if(response.status>=500)throw new ApiError(response.status,'index_unavailable','Upstream server error (HTTP '+response.status+'): invalid response body');
  throw error;
 });
 if(response.ok)return parsed;
 try{validateError(parsed,response.status);}catch(error){
  if(response.status===503)throw new ApiError(503,'index_unavailable','Unavailable service sent an invalid error envelope');
  if(response.status>=500){
   const rawErr=parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?(parsed as ObjectValue).error:null;
   const detail=typeof rawErr==='string'?rawErr.slice(0,512):null;
   throw new ApiError(response.status,'index_unavailable',detail?'Upstream server error (HTTP '+response.status+'): '+detail:'Upstream server error (HTTP '+response.status+')');
  }
  throw error;
 }
 const envelope=object(parsed),error=object(envelope.error);
 const snapshot=envelope.snapshot as unknown as Snapshot|null;
 const covered=envelope.coverage===null?null:object(envelope.coverage);
 throw new ApiError(response.status,String(error.code),String(error.meaning),snapshot,
  covered?.complete===true && covered.through_height===snapshot?.height);
}

export class PinnedView {
 envelope?:Envelope;
 constructor(public client:Client,public signal:AbortSignal){}
 async get(route:string,body?:ObjectValue):Promise<Envelope>{
  const result=await this.client.request(route,this.signal,this.envelope?.snapshot_token,body);
  if(this.envelope&&!sameSnapshot(this.envelope,result)) throw new ApiError(409,'stale_snapshot','Server mixed snapshot observations');
  this.envelope??=result; return result;
 }
}
/** Reads a waiting transaction's parts by the routes of a confirmed one. */
export class PendingView implements RecordView {
 constructor(private client:Client,readonly signal:AbortSignal,private txid:string){}
 async get(route:string):Promise<{data:ObjectValue}>{
  const base='/transactions/by-id/'+this.txid;
  if(!route.startsWith(base+'/'))throw new Error('Not part of this transaction');
  const pending=await this.client.pendingTransaction(this.txid,this.signal,route.slice(base.length));
  if(!pending?.data)throw new ApiError(409,'stale_snapshot','This transaction is no longer waiting for a block.');
  return {data:pending.data};
 }
}
/** Whether an answer was refused because the chain moved on since the view's first. */
export const movedOn=(error:unknown):boolean=>error instanceof ApiError&&error.status===409;
/** Reads what a reader asked for on a page that is already there; if a new block has come, once more from the new tip. */
export async function readAtTip<T>(view:RecordView,read:(view:RecordView)=>Promise<T>):Promise<T>{
 try{return await read(view);}
 catch(error){
  if(!movedOn(error)||!(view instanceof PinnedView)||view.signal.aborted)throw error;
  return read(new PinnedView(view.client,view.signal));
 }
}
/** An output of a block's transaction or of a waiting one. */
export async function findOutput(pinned:PinnedView,client:Client,txid:string,index:string):Promise<ObjectValue>{
 try{return (await pinned.get('/outputs/'+txid+'/'+index)).data;}
 catch(error){
  if(!(error instanceof ApiError&&error.status===404))throw error;
  const waiting=await client.pendingTransaction(txid,pinned.signal);
  if(!waiting?.data||BigInt(index)>=BigInt(String(waiting.data.output_count)))throw error;
  const page=await new PendingView(client,pinned.signal,txid).get('/transactions/by-id/'+txid+'/outputs?cursor='+index);
  return object((page.data.items as Json[])[0]);
 }
}

const U8=255n,U32=4294967295n,U64=18446744073709551615n,U256=(1n<<256n)-1n;
const MAX_OUTPUT_VALUE = 1n << 62n;
const MAX_BLOCK_TRANSACTIONS = 1n << 25n;
function requireFields(o:ObjectValue,fields:string[]){for(const f of fields)if(!(f in o))throw new Error('Missing response field: '+f);}
function bool(v:unknown){if(typeof v!=='boolean')throw new Error('Expected boolean');}
function literal(v:unknown,want:string|boolean|null){if(v!==want)throw new Error('Expected '+String(want));}
function text(v:unknown,max=2048){if(typeof v!=='string'||!v||v.length>max)throw new Error('Expected bounded nonempty string');}
function hex(v:unknown,bytes?:number){if(typeof v!=='string'|| !/^(?:[0-9a-f]{2})*$/.test(v)||(bytes!==undefined&&v.length!==bytes*2))throw new Error('Invalid exact hex bytes');}
function array(v:unknown,max=4096):Json[]{if(!Array.isArray(v)||v.length>max)throw new Error('Expected bounded array');return v as Json[];}
function fields(o:ObjectValue,hashes:string[]=[],integers:Record<string,bigint>={}){for(const k of hashes)hash(o[k]);for(const [k,max] of Object.entries(integers))decimal(o[k],max);}
function location(v:unknown,full=false){const o=object(v);fields(o,['block_id'],{height:U64,tx_index:U32});if(full)fields(o,['txid','txhash']);return o;}
function binding(v:unknown){const o=object(v);fields(o,['chain_id','genesis','profile_id']);return o;}
function snapshot(v:unknown){const o=binding(v);hash(o.tip);u64(o.height);u64(o.generation);text(o.service_epoch);return o;}
function coverage(v:unknown,complete?:boolean){const o=object(v);literal(o.from_height,'0');u64(o.through_height);bool(o.complete);if(complete!==undefined)literal(o.complete,complete);literal(o.scope,'canonical_confirmed');return o;}
function anchorValue(v:unknown){if(v===null)return null;const o=object(v);hash(o.block_id);u64(o.height);return o;}
function publishedFinality(value: unknown) {
  if (value !== 'unknown' && value !== 'finalized') {
    throw new Error('Unknown published finality');
  }
}
function block(o:ObjectValue,detail=false){fields(o,['block_id','prev_id'],{height:U64,time:281474976710655n,size:U64,tx_count:MAX_BLOCK_TRANSACTIONS,confirmations:U64});literal(o.status,'confirmed');if(o.confirmations==='0')throw new Error('Confirmed block without confirmations');if(detail){hex(o.header_wire,134);literal(o.body_availability,'complete');publishedFinality(o.finality);const h=object(o.header);fields(h,['prev_id','tx_root','state_root'],{bits:U32,time:281474976710655n,nonce:U64,version:U32,size:U64,height:U64});for(const k of ['prev_id','height','time','size'])if(h[k]!==o[k])throw new Error('Contradictory block header');if('totals' in o){const totals=object(o.totals);for(const key of ['spent_atoms','sent_atoms','burned_atoms'])decimal(totals[key]);if(o.height==='0'&&totals.reward_atoms===null)decimal(totals.genesis_output_atoms);else decimal(totals.reward_atoms);}}}
function totals(o:ObjectValue){const t=object(o.totals);u64(t.output_atoms);requireFields(t,['fee_atoms']);if(t.fee_atoms!==null)u64(t.fee_atoms);if('tokens' in o)for(const item of o.tokens as Json[]){const token=object(item);hash(token.token_id);decimal(token.units);}}
function validatePending(txid:string,part:string,data:ObjectValue){
 const url=new URL(part,'http://local');
 if(url.pathname==='/'){
  fields(data,[],{input_count:U32,output_count:U32,wire_size:U64,lock:U64});bool(data.wire_available);
  requireFields(data,['time_first_seen']);if(data.time_first_seen!==null)u64(data.time_first_seen);totals(data);
 }else if(url.pathname==='/wire'){wire(data,url.searchParams,true);if(data.txid!==txid)throw new Error('Wrong wire identity');}
 else for(const o of list(data)){
  if(url.pathname==='/inputs')input(o,true);
  else{output(o,false,true);if(o.txid!==txid)throw new Error('Wrong output transaction');}
 }
}
function transaction(o:ObjectValue,detail=false){fields(o,['txid','txhash'],{confirmations:U64,input_count:U32,output_count:U32,wire_size:U64});location(o.location);literal(o.status,'confirmed');if(o.confirmations==='0')throw new Error('Confirmed transaction without confirmations');if(detail){u64(o.lock);for(const k of ['core_available','witness_available','wire_available'])literal(o[k],true);publishedFinality(o.finality);literal(object(o.accounting).availability,'unknown');if('totals' in o)totals(o);}}
export function pendingStatus(value:unknown):PendingTransaction['tx_status']{
 if(value!=='unconfirmed'&&value!=='frozen')throw new Error('Invalid pending transaction status');
 return value;
}
function output(v:unknown,creationOnly=false,pending=false){const o=object(v);fields(o,['txid','token_id'],{out_idx:U32,flags:U8});decimal(o.value,MAX_OUTPUT_VALUE);bool(o.has_token);bool(o.is_burn);const branches=array(o.branches);branches.forEach(hash);for(const path of array(o.paths)){for(const position of array(path)){decimal(position,U8);if(BigInt(String(position))>=BigInt(branches.length))throw new Error('Path references absent branch');}}
 if(pending){literal(o.creation,null);if(!creationOnly){pendingStatus(o.tx_status);literal(o.spend,null);}}
 else {location(o.creation,true);if('tx_status' in o)literal(o.tx_status,'confirmed');}
 if('expiry_height' in o){u64(o.expiry_height);if(pending||creationOnly||o.spend!==null||o.is_burn===true)throw new Error('Unexpected expiry on this output');}
 if(creationOnly){if('spend' in o||'unconfirmed_spend' in o)throw new Error('Historical creation cannot contain spend state');}
 else {requireFields(o,['spend']);if(o.spend!==null){const s=object(o.spend);location(s.transaction,true);decimal(s.input_index,U32);if('expired' in s)bool(s.expired);}}
 if('unconfirmed_spend' in o){
  if(o.spend!==null||o.is_burn===true)throw new Error('Unexpected pending spend on this output');
  const spend=object(o.unconfirmed_spend);
  fields(spend,['txid'],{input_index:U32});
  if(!pending||'tx_status' in spend)pendingStatus(spend.tx_status);
 }
 return o;
}
function byteRef(v:unknown){const o=object(v);u64(o.offset);u64(o.length);if(BigInt(String(o.offset))+BigInt(String(o.length))>U64)throw new Error('Byte range overflow');}
/** A waiting input does not say where its coin was created, nor, for a coin with several spending paths, which one it takes. */
function input(o:ObjectValue,pending=false){
 fields(o,['prev_txid'],{input_index:U32,flags:U8,prev_index:U32,sequence:U32});
 const untold=pending&&o.kind==='spend'&&o.path_index===null&&o.witness_count===null;
 if(!untold)decimal(o.witness_count,U32);
 const kind=o.kind;
 if(typeof kind!=='string'||!['spend','expired_spend','legacy_spend','coinbase','legacy_coinbase','mint','read'].includes(kind))throw new Error('Unknown input kind');
 if(kind==='spend'&&!untold)decimal(o.path_index,U8);else literal(o.path_index,null);
 if(kind==='expired_spend'||kind==='read'){literal(o.sequence,'4294967295');literal(o.witness_count,'0');}
 const resolved=object(o.resolved_coin);
 if(kind==='spend'||kind==='legacy_spend'||kind==='expired_spend'){
  literal(resolved.availability,'complete');
  const prior=output(resolved.output,true,pending);
  if(prior.txid!==o.prev_txid||prior.out_idx!==o.prev_index)throw new Error('Resolved creation does not match spend');
 }else{
  literal(resolved.availability,'not_applicable');
  if('output' in resolved)throw new Error('Non-spend has resolved coin');
 }
 const data=object(o.coinbase_data);bool(data.present);if(data.present===true)byteRef(data.wire_ref);else literal(data.wire_ref,null);
}
function witness(o:ObjectValue){decimal(o.witness_index,U32);byteRef(o.script);for(const k of ['siblings','arguments']){const table=object(o[k]);decimal(table.count,U32);byteRef(table.table_ref);requireFields(table,['inline']);if(table.inline!==null){const entries=array(table.inline);if(BigInt(entries.length)!==BigInt(String(table.count)))throw new Error('Incomplete inline witness table');for(const entry of entries){if(k==='siblings')hash(entry);else byteRef(entry);}}}}
function asset(o:ObjectValue){hash(o.token_id);location(o.first_seen,true);fields(o,[],{event_count:U64,output_count:U64});const metadata=object(o.metadata);literal(metadata.availability,'unknown');for(const k of ['name','symbol','decimals','issuer','mint_cap'])literal(metadata[k],null);literal(object(o.supply).availability,'unknown');}
function event(o:ObjectValue){hash(o.token_id);location(o.location,true);for(const k of ['spent_units','output_units','explicit_burn_units','minted_units','implicit_burn_units'])decimal(o[k]);bool(o.has_mint_input);}
function wire(o: ObjectValue, query: URLSearchParams, pending = false) {
  fields(o, ['txid'], {total_bytes: U64, offset: U64});
  if (pending) literal(o.txhash, null); else hash(o.txhash);
  hex(o.bytes_hex);
  const length = BigInt(String(o.bytes_hex).length / 2);
  const offset = BigInt(String(o.offset));
  const total = BigInt(String(o.total_bytes));
  const requestedOffset = BigInt(decimal(query.get('offset') ?? '0', U64));
  const requestedLength = BigInt(decimal(query.get('length') ?? '32768', 32768n));
  const requestedEnd = requestedOffset + requestedLength;
  const end = requestedEnd < total ? requestedEnd : total;
  if (total === 0n || requestedLength === 0n || requestedEnd > U64 ||
      offset !== requestedOffset || offset > total || length !== end - offset) {
    throw new Error('Invalid wire range');
  }
  if (end === total) literal(o.next_offset, null);
  else if (BigInt(u64(o.next_offset)) !== end) throw new Error('Invalid wire continuation');
}
function list(data:ObjectValue,max=100){const entries=array(data.items,max).map(object);bool(data.exhausted);requireFields(data,['next_cursor']);if(data.next_cursor!==null)text(data.next_cursor);if((data.exhausted===true)!==(data.next_cursor===null))throw new Error('Contradictory list exhaustion');return entries;}
const decimalString = (v:unknown) => { if(typeof v!=='string'||!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(v)||v.length>128) throw new Error('Invalid canonical decimal string'); return v; };
function statsData(o:ObjectValue){
 text(o.observed_at,64); decimal(o.window_blocks,720n); requireFields(o,['difficulty']); if(o.difficulty!==null)decimalString(o.difficulty); if(o.hashrate_hs!==null)decimal(o.hashrate_hs,U256); if(o.avg_block_interval_secs!==null)decimalString(o.avg_block_interval_secs);
 const s=object(o.supply);
 for(const k of ['circulating_atoms','cumulative_burned_atoms','gross_issuance_atoms'])if(s[k]!==null)decimal(s[k]);
 if('through_height' in s)u64(s.through_height);
 if(s.annualized_inflation_pct!==null)decimalString(s.annualized_inflation_pct);
 const r=object(o.rewards);
 for(const k of ['total_subsidy_atoms','miner_atoms','staker_atoms','treasury_atoms','burned_fees_atoms'])if(r[k]!==null)decimal(r[k]);
 if('height' in r)u64(r.height);
 if('net_issuance_atoms' in r&&r.net_issuance_atoms!==null){if(typeof r.net_issuance_atoms!=='string'||!/^-?(0|[1-9][0-9]*)$/.test(r.net_issuance_atoms))throw new Error('Invalid signed atom count');}
 if('coinbase_payout_atoms' in r && r.coinbase_payout_atoms!==null)decimal(r.coinbase_payout_atoms);
 const act=object(o.activity); requireFields(act,['non_coinbase_tx_count']); if(act.non_coinbase_tx_count!==null)decimal(act.non_coinbase_tx_count);
 requireFields(o,['mempool','mining_pool']);
 if(o.mempool!==null){const m=object(o.mempool);for(const k of ['tx_count','bytes'])decimal(m[k]);if(m.min_fee_per_kb_atoms!==null)decimal(m.min_fee_per_kb_atoms);}
 if(o.mining_pool!==null){const p=object(o.mining_pool);for(const k of ['fee_bps','active_workers','share_window_secs','blocks_found','payout_count'])decimal(p[k]);text(p.observed_at,64);}
}
function statsHistoryItem(o:ObjectValue){
 text(o.bucket_start,64); u64(o.from_height); u64(o.through_height); decimal(o.block_count); if(o.avg_difficulty!==null)decimalString(o.avg_difficulty); if(o.hashrate_hs!==null)decimal(o.hashrate_hs,U256);
 decimal(o.non_coinbase_tx_count);
 for(const k of ['issuance_atoms','burned_atoms','cumulative_issuance_atoms','cumulative_burned_atoms'])if(o[k]!==null)decimal(o[k]);
 for(const k of ['circulating_atoms','miner_atoms','treasury_atoms'])if(k in o&&o[k]!==null)decimal(o[k]);
 if('net_issuance_atoms' in o&&o.net_issuance_atoms!==null){if(typeof o.net_issuance_atoms!=='string'||!/^-?(0|[1-9][0-9]*)$/.test(o.net_issuance_atoms))throw new Error('Invalid signed atom count');}
}
function blockPoint(o:ObjectValue){
 fields(o,[],{time:281474976710655n,from_height:U64,through_height:U64}); decimal(o.block_count);
 requireFields(o,['avg_difficulty','hashrate_hs','avg_block_interval_secs']);
 if(o.avg_difficulty!==null)decimalString(o.avg_difficulty); if(o.hashrate_hs!==null)decimal(o.hashrate_hs,U256); if(o.avg_block_interval_secs!==null)decimalString(o.avg_block_interval_secs);
 for(const k of ['avg_issuance_atoms','avg_miner_atoms','avg_treasury_atoms'])if(k in o&&o[k]!==null)decimal(o[k]);
}
function priceData(o:ObjectValue){
 literal(o.asset,'XPI'); literal(o.kind,'energy_spend_reference'); text(o.methodology_version,64); text(o.observed_at,64); decimal(o.window_blocks,720n);
 requireFields(o,['avu_per_xpi','usd_per_xpi','expected_hashes_per_block']);
 if(o.avu_per_xpi!==null)decimalString(o.avu_per_xpi);
 if(o.usd_per_xpi!==null)decimalString(o.usd_per_xpi);
 if(o.kwh_per_block!==null)decimalString(o.kwh_per_block); if(o.expected_hashes_per_block!==null)decimal(o.expected_hashes_per_block,U256); if(o.hashrate_hs!==null)decimal(o.hashrate_hs,U256); if(o.avg_miner_reward_atoms!==null)decimal(o.avg_miner_reward_atoms); if('avg_coinbase_payout_atoms' in o&&o.avg_coinbase_payout_atoms!==null)decimal(o.avg_coinbase_payout_atoms);
 const a=object(o.assumptions); text(a.algorithm,64); text(a.hardware_profile,200); if(a.efficiency_j_per_gh!==null)decimalString(a.efficiency_j_per_gh);
 requireFields(a,['usd_per_kwh','rate_source','rate_effective_date']);
 if(a.usd_per_kwh!==null)decimalString(a.usd_per_kwh);
 if(a.rate_source!==null)text(a.rate_source,256);
 if(a.rate_effective_date!==null)text(a.rate_effective_date,32);
}
function priceHistoryItem(o:ObjectValue){
 text(o.bucket_start,64); u64(o.from_height); u64(o.through_height);
 requireFields(o,['avu_per_xpi','usd_per_xpi','usd_per_kwh']);
 if(o.avu_per_xpi!==null)decimalString(o.avu_per_xpi);
 if(o.usd_per_xpi!==null)decimalString(o.usd_per_xpi);
 if(o.avg_difficulty!==null)decimalString(o.avg_difficulty); if(o.hashrate_hs!==null)decimal(o.hashrate_hs,U256); if(o.avg_miner_reward_atoms!==null)decimal(o.avg_miner_reward_atoms); if('avg_coinbase_payout_atoms' in o&&o.avg_coinbase_payout_atoms!==null)decimal(o.avg_coinbase_payout_atoms); if(o.efficiency_j_per_gh!==null)decimalString(o.efficiency_j_per_gh);
 if(o.usd_per_kwh!==null)decimalString(o.usd_per_kwh);
}
function branchMatches(items:ObjectValue[],pending:boolean,unspent:boolean,seen:Set<string>){
 for(const match of items){
  const record=output(match.record,false,pending);
  const outpoint=record.txid+':'+record.out_idx;
  if(seen.has(outpoint))throw new Error('Duplicate branch output');
  seen.add(outpoint);
  for(const position of array(match.matching_positions)){
   decimal(position,U8);
   if(BigInt(String(position))>=BigInt(array(record.branches).length))throw new Error('Invalid matching branch position');
  }
  if(unspent){literal(record.spend,null);literal(record.is_burn,false);}
 }
}
export function validateRoute(route:string,data:ObjectValue,body?:ObjectValue){
 const url=new URL(route,'http://local'),path=url.pathname;let match:RegExpMatchArray|null;
 if(path==='/blocks'){for(const o of list(data))block(o);}
 else if(path==='/stats'){statsData(data);}
 else if(path==='/stats/history'&&url.searchParams.get('interval')==='block'){for(const o of list(data,720))blockPoint(o);}
 else if(path==='/stats/history'){for(const o of list(data))statsHistoryItem(o);}
 else if(path==='/price'){priceData(data);}
 else if(path==='/price/history'){for(const o of list(data))priceHistoryItem(o);}
 else if(path==='/electricity/history'||path==='/mining/efficiency/history'){
  const kind=path==='/electricity/history'?'electricity':'efficiency';
  for(const o of list(data)){literal(o.series,kind);text(o.id,128);text(o.effective_from,10);decimalString(o.value);literal(o.unit,kind==='electricity'?'USD/kWh':'J/GH');text(o.first_verified_at,64);text(o.source_url,2048);}
 }
 else if(path==='/oracle/methodology'){text(data.methodology_version,64);literal(data.market_price,false);}

 else if((match=path.match(/^\/blocks\/(by-height\/)?([^/]+)$/))){block(data,true);if(match[1]){if(data.height!==match[2])throw new Error('Wrong block height');}else if(data.block_id!==match[2])throw new Error('Wrong block identity');}
 else if((match=path.match(/^\/blocks\/([^/]+)\/transactions$/))){for(const o of list(data)){transaction(o);if(object(o.location).block_id!==match[1])throw new Error('Wrong transaction block');}}
 else if((match=path.match(/^\/transactions\/by-(id|hash)\/([^/]+)$/))){transaction(data,true);if(data[match[1]==='id'?'txid':'txhash']!==match[2])throw new Error('Wrong transaction identity');}
 else if((match=path.match(/^\/transactions\/by-id\/([^/]+)\/(inputs|outputs|witnesses|wire)$/))){const id=match[1],kind=match[2];if(kind==='wire'){wire(data,url.searchParams);if(data.txid!==id)throw new Error('Wrong wire identity');}else for(const o of list(data)){if(kind==='inputs')input(o);else if(kind==='witnesses')witness(o);else {output(o);if(o.txid!==id)throw new Error('Wrong output transaction');}}}
 else if((match=path.match(/^\/outputs\/([^/]+)\/([^/]+)$/))){output(data);if(data.txid!==match[1]||data.out_idx!==match[2])throw new Error('Wrong outpoint');}
 else if(path==='/assets'){for(const o of list(data))asset(o);}
 else if((match=path.match(/^\/assets\/([^/]+)(?:\/(events|outputs))?$/))){if(!match[2]){asset(data);if(data.token_id!==match[1])throw new Error('Wrong asset identity');}else for(const o of list(data)){if(match[2]==='events')event(o);else{output(o);literal(o.has_token,true);if(url.searchParams.get('view')==='unspent'&&(o.spend!==null||o.is_burn!==false))throw new Error('Nonspendable output in unspent view');}if(o.token_id!==match[1])throw new Error('Wrong asset occurrence');}}
 else if(path==='/branches/outputs'||path==='/branches/utxos'){
  const unspent=path.endsWith('/utxos'),seen=new Set<string>();
  branchMatches(list(data),false,unspent,seen);
  const pending=data.unconfirmed_items===undefined?[]:array(data.unconfirmed_items).map(object);
  if(pending.length&&(url.searchParams.has('cursor')||body?.cursor))throw new Error('Pending outputs are only returned on the first page');
  branchMatches(pending,true,unspent,seen);
  u64(data.posting_reads);
  u64(data.work);
 }
 else throw new Error('Unknown explorer route');
}
export function validateStatus(value:unknown):ObjectValue{
 validateTree(value);const o=object(value);literal(o.api_version,'1');bool(o.ready);if(typeof o.reason!=='string'||!['ready','initializing','catching_up','authority_unknown','recovery','busy','schema_incomplete','index_error'].includes(o.reason))throw new Error('Unknown readiness reason');
 const indexed=anchorValue(o.indexed_anchor),authority=anchorValue(o.authoritative_anchor);text(o.service_epoch);if(o.generation!==null)u64(o.generation);binding(o.binding);const c=o.coverage===null?null:coverage(o.coverage);const caps=object(o.capabilities);
 for(const k of ['blocks','transactions','transaction_wire','outputs','assets','asset_events','branches','accepted_pool','detached_history','finality'])bool(caps[k]);for(const k of ['accepted_pool','detached_history'])literal(caps[k],false);
 for(const k of ['stats','pool_telemetry','price_oracle'])if(k in caps)bool(caps[k]);
 const limits=object(o.limits);for(const [k,max] of Object.entries({request_bytes:32768n,response_bytes:262144n,page_size:100n,cursor_bytes:2048n,wire_chunk_bytes:32768n,examined_records:1024n,key_reads:4096n})){decimal(limits[k],max);if(limits[k]==='0')throw new Error('Invalid zero service limit');}
 if('fee_rate' in o&&o.fee_rate!==null){const f=object(o.fee_rate);fields(f,[],{atoms_per_kcu:U64,height:U64,floor_atoms_per_kcu:U64});if('block_id' in f)hash(f.block_id);}
 if('coin_lifespan' in o)fields(object(o.coin_lifespan),[],{height:U64,target_block_interval_seconds:U32,min_blocks:U64,max_blocks:U64});
 if('block_size_limit' in o)fields(object(o.block_size_limit),[],{limit:U64,median:U64,window:U32,height:U64});
 if('dust_limit_atoms' in o)u64(o.dust_limit_atoms);
 if('rent_atoms_per_block_q32' in o)decimal(o.rent_atoms_per_block_q32);
 if(o.ready){literal(o.reason,'ready');if(!indexed||!authority||!c||o.generation===null||indexed.block_id!==authority.block_id||indexed.height!==authority.height||c.through_height!==indexed.height||c.complete!==true)throw new Error('Contradictory ready observation');for(const k of ['blocks','transactions','transaction_wire','outputs','assets','asset_events','branches'])literal(caps[k],true);}
 else if(o.reason==='ready'||c?.complete===true)throw new Error('Contradictory unavailable observation');return o;
}
function validateError(value:unknown,status:number){validateTree(value);const o=object(value);literal(o.api_version,'1');const e=object(o.error);text(e.code,64);text(e.meaning,4096);const codes:Record<string,number>={invalid_request:400,invalid_limits:400,invalid_cursor:400,stale_cursor:409,stale_snapshot:409,request_limit:413,record_limit:413,invalid_range:416,index_unavailable:503,not_in_covered_chain:404};if(typeof e.code!=='string'||codes[e.code]!==status)throw new Error('Invalid API error code/status');if(o.snapshot!==null)snapshot(o.snapshot);if(o.coverage!==null)coverage(o.coverage);if([404,409].includes(status)&&(o.snapshot===null||o.coverage===null))throw new Error('Missing fenced error observation');}
async function readJson(response:Response,signal:AbortSignal):Promise<unknown>{
 const reader=response.body?.getReader();if(!reader)throw new Error('Missing response body');let size=0;const chunks:Uint8Array[]=[];
 try{while(true){const {done,value}=await abortable(reader.read(),signal);if(done)break;size+=value.byteLength;if(size>262144)throw new Error('Response exceeds 256 KiB');chunks.push(value);}}catch(e){void reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
