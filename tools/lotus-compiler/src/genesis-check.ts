/**
 * Genesis verification for acyclic singleton-authority std contracts
 * (AMM pools, capped-supply tokens, NFT collections).
 *
 * `AuthorityToken<seed_txid, seed_vout, controller_root>` enforces these placement rules
 * directly on chain at genesis; indexers, wallets, and counterparties can also use this
 * helper to inspect a genesis transaction off chain:
 *  - the seed outpoint `(seed_txid, seed_vout)` is spent in the genesis transaction,
 *  - `authority_token` is minted once with total value 1,
 *  - output 0 carries exact `tokenId == authority_token`, `value == 1`,
 *    `branches == [controllerRoot]`, `paths == [[0]]`, no burn flag, and zero/absent state.
 */

const HEX32_RE = /^[0-9a-f]{64}$/i;
const ZERO32 = '00'.repeat(32);

export type AuthorityGenesisInput =
  | { readonly kind: 'spend'; readonly prevTxid: string; readonly prevIndex: number }
  | { readonly kind: 'mint'; readonly tokenId: string };

export type AuthorityGenesisOutput = {
  readonly flags: number;
  readonly value: bigint | number | string;
  readonly tokenId?: string;
  readonly branches: readonly string[];
  readonly paths: readonly (readonly number[])[];
  readonly stateRoot?: string;
};

export type AuthorityGenesisCheckParams = {
  readonly seedTxid: string;
  readonly seedVout: number;
  readonly authorityTokenId: string;
  readonly controllerRoot: string;
  readonly inputs: readonly AuthorityGenesisInput[];
  readonly outputs: readonly AuthorityGenesisOutput[];
};

export type AuthorityGenesisCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

function normalizeHex32(value: unknown): string | undefined {
  if (typeof value !== 'string' || !HEX32_RE.test(value)) return undefined;
  return value.toLowerCase();
}

function parseBigIntValue(value: bigint | number | string): bigint | undefined {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return undefined;
    return BigInt(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return BigInt(value);
  }
  return undefined;
}

export function verifyAuthorityGenesis(params: AuthorityGenesisCheckParams): AuthorityGenesisCheckResult {
  const seedTxid = normalizeHex32(params.seedTxid);
  if (!seedTxid) return { ok: false, reason: 'invalid seedTxid' };
  if (!Number.isSafeInteger(params.seedVout) || params.seedVout < 0 || params.seedVout > 0xffffffff) {
    return { ok: false, reason: 'invalid seedVout' };
  }
  const authorityTokenId = normalizeHex32(params.authorityTokenId);
  if (!authorityTokenId) return { ok: false, reason: 'invalid authorityTokenId' };
  const controllerRoot = normalizeHex32(params.controllerRoot);
  if (!controllerRoot) return { ok: false, reason: 'invalid controllerRoot' };

  if (!Array.isArray(params.inputs) || params.inputs.length === 0) {
    return { ok: false, reason: 'missing genesis inputs' };
  }
  if (!Array.isArray(params.outputs) || params.outputs.length === 0) {
    return { ok: false, reason: 'missing genesis outputs' };
  }

  let seedSpends = 0;
  let authorityMints = 0;
  for (const inp of params.inputs) {
    if (inp.kind === 'spend') {
      const txid = normalizeHex32(inp.prevTxid);
      if (txid === seedTxid && inp.prevIndex === params.seedVout) {
        seedSpends += 1;
      }
    } else if (inp.kind === 'mint') {
      const tokenId = normalizeHex32(inp.tokenId);
      if (tokenId === authorityTokenId) {
        authorityMints += 1;
      }
    }
  }
  if (seedSpends !== 1) {
    return { ok: false, reason: `seed outpoint must be spent exactly once (found ${seedSpends})` };
  }
  if (authorityMints !== 1) {
    return { ok: false, reason: `authority token must be minted exactly once (found ${authorityMints})` };
  }

  const out0 = params.outputs[0]!;
  if ((out0.flags & 1) === 0) {
    return { ok: false, reason: 'output 0 missing HAS_TOKEN flag' };
  }
  if ((out0.flags & 2) !== 0) {
    return { ok: false, reason: 'output 0 must not set IS_BURN flag' };
  }
  if ((out0.flags & 4) !== 0) {
    return { ok: false, reason: 'output 0 must not set HAS_STATE flag at genesis' };
  }
  if (out0.stateRoot !== undefined && out0.stateRoot !== '') {
    const sr = normalizeHex32(out0.stateRoot);
    if (!sr || sr !== ZERO32) {
      return { ok: false, reason: 'output 0 must have zero/absent stateRoot at genesis' };
    }
  }
  const out0Token = normalizeHex32(out0.tokenId);
  if (out0Token !== authorityTokenId) {
    return { ok: false, reason: 'output 0 tokenId does not match authorityTokenId' };
  }
  const out0Value = parseBigIntValue(out0.value);
  if (out0Value !== 1n) {
    return { ok: false, reason: `output 0 value must be 1 (got ${String(out0.value)})` };
  }
  if (!Array.isArray(out0.branches) || out0.branches.length !== 1) {
    return { ok: false, reason: `output 0 must have exactly 1 branch (got ${out0.branches?.length ?? 0})` };
  }
  if (normalizeHex32(out0.branches[0]) !== controllerRoot) {
    return { ok: false, reason: 'output 0 branch[0] does not match controllerRoot' };
  }
  if (
    !Array.isArray(out0.paths) ||
    out0.paths.length !== 1 ||
    !Array.isArray(out0.paths[0]) ||
    out0.paths[0].length !== 1 ||
    out0.paths[0][0] !== 0
  ) {
    return { ok: false, reason: 'output 0 paths must be exactly [[0]]' };
  }

  for (let i = 1; i < params.outputs.length; i++) {
    const o = params.outputs[i]!;
    if (normalizeHex32(o.tokenId) === authorityTokenId) {
      return { ok: false, reason: `authority token must appear only in output 0 (found at output ${i})` };
    }
  }

  return { ok: true };
}
