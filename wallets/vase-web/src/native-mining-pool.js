import { RetryablePoolWorkError } from '../../node-pwa/src/lib/browser-pool-miner.js';
import { validateMiningDescriptor } from '../../node-pwa/src/lib/chainconfig.js';
import { parse } from '../../node-pwa/src/lib/json.js';
import { bytesToHex, hexToBytes, LOTUS_MINING_ALGORITHM, setHeaderNonce } from '../../node-pwa/src/lib/mining-hashes.js';
import { assertPoolTerms, POOL_JOB_RETRY, poolTerms, poolWorkerId } from '../../node-pwa/src/lib/pool-mining.js';
import { decodeTyped } from '../../node-pwa/src/lib/xpiaddr.js';

const hash = /^[0-9a-f]{64}$/;

export function createNativeMiningPool({ address, label, profile, checkpoint, chronik, verifyCheckpoint, fetcher = fetch }) {
  if (profile?.rpc_genesis_byte_order !== 'native' || !hash.test(checkpoint) ||
      ![profile.genesis_chronik_hex, profile.signing_chain_id_hex, profile.chronik_index_profile_id].every(value => hash.test(value))) {
    throw new Error('Mining requires a verified Lotus network.');
  }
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

  let issuedJob;
  let reviewed;
  let reportedBlock;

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

  async function request(path, { method = 'GET', query, signal } = {}) {
    const url = '/pool/' + path + (query ? '?' + new URLSearchParams(query) : '');
    const submitting = method === 'POST';
    let response;
    let data;
    try {
      response = await fetcher(url, { method, signal, cache: 'no-store', credentials: 'same-origin' });
      data = parse(await response.text());
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!submitting && !response?.ok) throw new RetryablePoolWorkError('The mining pool could not supply fresh work.');
      throw new Error(submitting ? 'The pool did not confirm the share. Check History for rewards.'
        : 'The mining pool sent an invalid reply.');
    }
    if (response.ok) return data;
    if (!submitting && (data?.code === POOL_JOB_RETRY || [429, 502, 504].includes(response.status))) {
      throw new RetryablePoolWorkError('The mining pool could not supply fresh work.');
    }
    if (submitting && response.status >= 500) {
      throw new Error('The pool did not confirm the share. Check History for rewards.');
    }
    throw new Error(data?.error || 'The mining pool is unavailable.');
  }

  async function workerStats(signal) {
    const stats = await request('stats', { query: { worker: workerId }, signal });
    if (stats?.worker_id !== workerId) throw new Error('The pool returned statistics for a different mining worker.');
    return stats;
  }

  return {
    address, descriptor, workerId,
    async review(signal) {
      await checkedTip(signal);
      const [stats, worker] = await Promise.all([request('stats', { signal }), workerStats(signal)]);
      reviewed = poolTerms(stats);
      return { terms: reviewed, worker };
    },
    async call(method, params, { signal }) {
      if (method === 'getpoolinfo') return request('stats', { signal });
      if (method === 'getpoolworker' && params[0] === workerId) return workerStats(signal);
      if (method === 'getminingjob' && params[0] === workerId) {
        const tip = await checkedTip(signal);
        const job = await request('jobs', { query: { worker: workerId }, signal });
        if (job?.prev_block_hash !== tip.blockId || !Number.isSafeInteger(job.height) || BigInt(job.height) !== BigInt(tip.height) + 1n) {
          throw new RetryablePoolWorkError('The mining tip changed. Waiting for fresh work.');
        }
        issuedJob = job;
        return job;
      }
      if (method === 'submitminingshare' && params[1] === workerId && issuedJob?.job_id === params[0]) {
        const job = issuedJob;
        issuedJob = undefined;
        const [tip, info] = await Promise.all([checkedTip(signal), request('stats', { signal })]);
        if (tip.blockId !== job.prev_block_hash) throw new RetryablePoolWorkError('The mining tip changed. Waiting for fresh work.');
        poolTerms(info);
        assertPoolTerms(info, reviewed);
        const result = await request('submit', { method: 'POST', query: { worker: workerId, job_id: params[0], nonce: params[2] }, signal });
        reportedBlock = result?.block_found === true && hash.test(result.block_hash) ? {
          height: job.height,
          hash: result.block_hash,
          header: bytesToHex(setHeaderNonce(hexToBytes(job.header_hex), BigInt(params[2]))),
        } : undefined;
        return result;
      }
      throw new Error('The mining request does not match the current work.');
    },
    async confirmedBlock(signal) {
      const reported = reportedBlock;
      if (!reported) return false;
      const result = await chronik.explorerBlockByHeight(reported.height, { signal });
      checkBinding(result.snapshot);
      return result.block?.summary.blockId === reported.hash && result.block.summary.status === 'confirmed'
        && result.block.summary.confirmations > 0n && result.block.headerWire === reported.header;
    },
  };
}
