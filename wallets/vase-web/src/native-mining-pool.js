import { RetryablePoolWorkError } from '../../node-pwa/src/lib/browser-pool-miner.js';
import { validateMiningDescriptor } from '../../node-pwa/src/lib/chainconfig.js';
import { parse } from '../../node-pwa/src/lib/json.js';
import { bytesToHex, hexToBytes, LOTUS_MINING_ALGORITHM, setHeaderNonce } from '../../node-pwa/src/lib/mining-hashes.js';
import { lotusRpcHashOrder } from '../../node-pwa/src/lib/lotus-rpc-hash.js';
import { assertPoolTerms, POOL_JOB_RETRY, poolTerms, poolWorkerId } from '../../node-pwa/src/lib/pool-mining.js';
import { retryAfterMs } from '../../node-pwa/src/lib/rpc.js';
import { decodeTyped } from '../../node-pwa/src/lib/xpiaddr.js';

const hash = /^[0-9a-f]{64}$/;
const SSE_MAX_RECONNECT_ERRORS = 3;
const SSE_LONGPOLL_TIMEOUT_MS = 15000;

function rpcHashToDigest(value, rpcHashOrder) {
  if (!hash.test(value)) return undefined;
  return rpcHashOrder === 'digest' ? value : bytesToHex(hexToBytes(value).reverse());
}

export function createNativeMiningPool({
  address,
  label,
  profile,
  checkpoint,
  chronik,
  verifyCheckpoint,
  poolOrigin = '',
  fetcher = fetch,
  EventSource: EventSourceCtor = globalThis.EventSource,
}) {
  if (!['native', 'reverse-native'].includes(profile?.rpc_genesis_byte_order) || !hash.test(checkpoint) ||
      ![profile.genesis_chronik_hex, profile.signing_chain_id_hex, profile.chronik_index_profile_id].every(value => hash.test(value))) {
    throw new Error('Mining requires a verified Lotus network.');
  }
  const rpcHashOrder = lotusRpcHashOrder(profile);
  const prefix = profile.native_address_hrp;
  if (decodeTyped(address, prefix).type !== 1) throw new Error('Use a wallet receiving address for mining.');
  const workerId = poolWorkerId(address, label, {
    features: { nativeTransactions: true },
    address: { nativeHrp: prefix, acceptedFormats: ['xpiaddr'] },
  });
  const descriptor = validateMiningDescriptor({
    version: 1, algorithm: LOTUS_MINING_ALGORITHM, headerbytes: 134, nonceoffset: 42, noncebytes: 8,
    noncebyteorder: 'little', hashbyteorder: 'little', targetbyteorder: 'big',
    chainid: profile.signing_chain_id_hex,
    template_rpc: 'getrawunsolvedblock', submit_rpc: 'submitblock',
  });

  let issuedWork;
  let reviewed;
  const reportedBlocks = new WeakMap();

  function checkBinding(binding) {
    if (binding?.genesis !== profile.genesis_chronik_hex || binding.chainId !== descriptor.chainid ||
        binding.profileId !== profile.chronik_index_profile_id) {
      throw new Error('The mining node changed. Reopen Vase on the verified network.');
    }
  }

  async function checkedTip(signal) {
    if ((await verifyCheckpoint(signal)).hash !== checkpoint) {
      throw new Error('The mining node changed. Reopen Vase on the verified network.');
    }
    let status;
    try { status = await chronik.status({ signal }); }
    catch (error) {
      if (signal?.aborted) throw error;
      throw new RetryablePoolWorkError('The wallet could not check the mining tip.');
    }
    if (!status.ready || !status.indexedAnchor || !status.authoritativeAnchor ||
        status.indexedAnchor.height !== status.authoritativeAnchor.height ||
        status.indexedAnchor.blockId !== status.authoritativeAnchor.blockId) {
      throw new RetryablePoolWorkError('Waiting for the wallet and mining node to reach the same tip.');
    }
    checkBinding(status.binding);
    return status.indexedAnchor;
  }

  const base = String(poolOrigin ?? '').trim().replace(/\/+$/, '');

  async function request(path, { method = 'GET', query, body, signal } = {}) {
    const url = base + '/pool/' + path + (query ? '?' + new URLSearchParams(query) : '');
    const submitting = method === 'POST';
    const unavailable = submitting ? 'The pool did not confirm the share. Waiting for fresh work.'
      : 'The mining pool could not supply fresh work.';
    let response;
    try {
      response = await fetcher(url, {
        method,
        signal,
        cache: 'no-store',
        credentials: base ? 'omit' : 'same-origin',
        ...(body !== undefined && {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new RetryablePoolWorkError(unavailable);
    }
    if (response.status === 429) {
      throw new RetryablePoolWorkError('The pool asked the miner to wait.', retryAfterMs(response));
    }
    if ([502, 504].includes(response.status)) throw new RetryablePoolWorkError(unavailable);
    let data;
    try {
      data = parse(await response.text());
    } catch (error) {
      if (signal?.aborted) throw error;
      if (response.status === 404) throw new Error('Mining is not configured on this server.', { cause: error });
      if (response.status === 503) throw new RetryablePoolWorkError(unavailable);
      throw new Error('The mining pool sent an invalid reply.', { cause: error });
    }
    if (data?.code === POOL_JOB_RETRY) throw new RetryablePoolWorkError(unavailable, retryAfterMs(response));
    if (response.ok) return data;
    if (data?.code === 'disabled' || data?.error === 'Mining is not configured on this server.') {
      throw new Error(data.error || 'The mining pool is disabled.');
    }
    if (response.status === 503) throw new RetryablePoolWorkError(unavailable, retryAfterMs(response));
    throw new Error(data?.error || 'The mining pool is unavailable.');
  }

  async function workerStats(signal) {
    const stats = await request('stats', { query: { worker: workerId }, signal });
    if (stats?.worker_id !== workerId) throw new Error('The pool returned statistics for a different mining worker.');
    return stats;
  }

  function recordValidatedJob(job, tip) {
    if (rpcHashToDigest(job?.prev_block_hash, rpcHashOrder) !== tip.blockId || !Number.isSafeInteger(job.height) || BigInt(job.height) !== BigInt(tip.height) + 1n) {
      throw new RetryablePoolWorkError('The mining tip changed. Waiting for fresh work.');
    }
    if (!issuedWork || issuedWork.job.job_id !== job.job_id || issuedWork.job.header_hex !== job.header_hex) {
      issuedWork = { job, submittedNonces: new Set() };
    }
    return job;
  }

  return {
    address, descriptor, workerId, rpcHashOrder,
    async review(signal) {
      await checkedTip(signal);
      const [stats, worker] = await Promise.all([request('stats', { signal }), workerStats(signal)]);
      reviewed = poolTerms(stats);
      return { terms: reviewed, worker };
    },
    subscribeJobs({ signal, onJob, onTipChanged, onFallback, onError } = {}) {
      let closed = false;
      let fellBack = false;
      let hasOpened = false;
      let hasDeliveredJob = false;
      let consecutiveErrors = 0;
      let eventSeq = 0;
      let source = null;

      const close = () => {
        if (closed) return;
        closed = true;
        signal?.removeEventListener('abort', close);
        if (source) {
          source.removeEventListener('open', handleOpen);
          source.removeEventListener('job', handleJobEvent);
          source.removeEventListener('message', handleJobEvent);
          source.removeEventListener('error', handleError);
          try { source.close(); } catch { /* ignore */ }
          source = null;
        }
      };

      const triggerFallback = () => {
        if (fellBack) return;
        fellBack = true;
        close();
        onFallback?.();
      };

      const handleOpen = () => {
        if (closed) return;
        hasOpened = true;
        consecutiveErrors = 0;
      };

      const handleJobEvent = event => {
        if (closed) return;
        const seq = ++eventSeq;
        let job;
        try {
          job = parse(event?.data);
        } catch {
          if (!hasDeliveredJob) triggerFallback();
          return;
        }
        if (!job || typeof job !== 'object') {
          if (!hasDeliveredJob) triggerFallback();
          return;
        }
        if (job.code === 'disabled' || job.error === 'Mining is not configured on this server.') {
          close();
          onError?.(new Error(job.error || 'The mining pool is disabled.'));
          return;
        }
        if (job.code === POOL_JOB_RETRY || job.error) {
          return;
        }
        hasOpened = true;
        hasDeliveredJob = true;
        consecutiveErrors = 0;
        void checkedTip(signal).then(tip => {
          if (closed || seq !== eventSeq) return;
          const validated = recordValidatedJob(job, tip);
          onJob?.(validated);
        }).catch(error => {
          if (closed || signal?.aborted || seq !== eventSeq) return;
          if (error instanceof RetryablePoolWorkError) {
            onTipChanged?.();
            return;
          }
          close();
          onError?.(error);
        });
      };

      const handleError = () => {
        if (closed) return;
        const readyState = source?.readyState;
        const isClosed = readyState === 2 || (typeof EventSourceCtor?.CLOSED === 'number' && readyState === EventSourceCtor.CLOSED);
        consecutiveErrors++;
        if (isClosed || (!hasOpened && !hasDeliveredJob) || consecutiveErrors >= SSE_MAX_RECONNECT_ERRORS) {
          triggerFallback();
        }
      };

      if (signal?.aborted) {
        closed = true;
        return close;
      }
      if (typeof EventSourceCtor !== 'function') {
        triggerFallback();
        return close;
      }

      const url = base + '/pool/jobs?' + new URLSearchParams({
        worker: workerId,
        sse: '1',
        longpoll: '1',
        timeout_ms: String(SSE_LONGPOLL_TIMEOUT_MS),
      });
      try {
        source = new EventSourceCtor(url, { withCredentials: false });
      } catch {
        triggerFallback();
        return close;
      }

      source.addEventListener('open', handleOpen);
      source.addEventListener('job', handleJobEvent);
      source.addEventListener('message', handleJobEvent);
      source.addEventListener('error', handleError);
      signal?.addEventListener('abort', close, { once: true });
      return close;
    },
    async call(method, params, { signal }) {
      if (method === 'getpoolinfo') return request('stats', { signal });
      if (method === 'getpoolworker' && params[0] === workerId) return workerStats(signal);
      if (method === 'getminingjob' && params[0] === workerId) {
        const tip = await checkedTip(signal);
        const job = await request('jobs', { query: { worker: workerId }, signal });
        return recordValidatedJob(job, tip);
      }
      if (method === 'submitminingshare' && issuedWork && params[1] === workerId && issuedWork.job.job_id === params[0]) {
        const work = issuedWork;
        const { job, submittedNonces } = work;
        const nonce = params[2];
        const [tip, info] = await Promise.all([checkedTip(signal), request('stats', { signal })]);
        if (work !== issuedWork || tip.blockId !== rpcHashToDigest(job.prev_block_hash, rpcHashOrder)) {
          throw new RetryablePoolWorkError('The mining work changed. Waiting for fresh work.');
        }
        poolTerms(info);
        assertPoolTerms(info, reviewed);
        if (submittedNonces.has(nonce)) throw new Error('This share was already submitted for the current work.');
        submittedNonces.add(nonce);
        const result = await request('submit', { method: 'POST', body: { job_id: job.job_id, worker: workerId, nonce }, signal });
        if (result?.block_found === true && hash.test(result.block_hash)) {
          reportedBlocks.set(result, {
            height: job.height,
            hash: rpcHashToDigest(result.block_hash, rpcHashOrder),
            header: bytesToHex(setHeaderNonce(hexToBytes(job.header_hex), BigInt(nonce))),
          });
        }
        return result;
      }
      throw new Error('The mining request does not match the current work.');
    },
    async confirmedBlock(result, signal) {
      const reported = reportedBlocks.get(result);
      if (!reported) return false;
      const indexed = await chronik.explorerBlockByHeight(reported.height, { signal });
      checkBinding(indexed.snapshot);
      return indexed.block?.summary.blockId === reported.hash && indexed.block.summary.status === 'confirmed'
        && indexed.block.summary.confirmations > 0n && indexed.block.headerWire === reported.header;
    },
  };
}
