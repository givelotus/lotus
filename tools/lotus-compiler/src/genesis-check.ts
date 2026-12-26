/**
 * Genesis and controller verification for acyclic singleton-authority std contracts
 * (AMM pools, capped-supply tokens, NFT collections).
 *
 * What is enforced on chain vs. off chain:
 *  - For a genuine `AuthorityToken<seed_txid, seed_vout, controller_root>`, genesis placement
 *    (value == 1, `branches == [controller_root]`, `paths == [[0]]`, `flags == 1`, zero state)
 *    is enforced on chain by `AuthorityToken.genesis`, and `AmmReserve`/`AmmLpToken` require
 *    the spent authority coin to have `value == 1`.
 *  - However, `AmmPoolV2` derives `reserve_branch` and `lp_token` from `this.coin.token_id`
 *    without proving on chain that `this.coin.token_id` is a genuine one-shot `AuthorityToken`
 *    (rather than a re-mintable custom token placed under `controller_root`), nor that a pool's
 *    `controller_root` was compiled with canonical `AmmReserve`/`AmmLpToken` template slices.
 *  - Therefore, indexers, wallets, and counterparties MUST verify off chain using
 *    `verifyAuthorityGenesis` (recomputing `AuthorityToken<seedTxid, seedVout, controllerRoot>`)
 *    and `verifyCanonicalControllerRoot` / `deriveCanonicalControllerRoot` before trusting a pool,
 *    capped-supply token, or NFT collection.
 */

import {
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  ammPoolTemplateBindings,
  compileStandardContract,
} from './std.js';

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

export type CanonicalControllerSpec =
  | {
      readonly kind: 'amm-pool-v2';
      readonly token0: string;
      readonly token0Rules: string;
      readonly token1: string;
      readonly token1Rules: string;
      readonly feeBps: bigint | number;
      readonly minLiquidity: bigint | number;
      readonly lpTransferRules?: string;
    }
  | {
      readonly kind: 'supply-controller';
      readonly issuer: string;
      readonly maxSupply: bigint | number;
    }
  | {
      readonly kind: 'nft-collection-authority';
      readonly creator: string;
      readonly maxItems: bigint | number;
    };

export type AuthorityGenesisCheckParams = {
  readonly seedTxid: string;
  readonly seedVout: number;
  readonly authorityTokenId: string;
  readonly controllerRoot: string;
  readonly expectedController?: CanonicalControllerSpec;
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

/**
 * Recompute the canonical controller `BranchRoot` for an acyclic std controller.
 * For `amm-pool-v2`, binds the canonical `AmmReserve` and `AmmLpToken` template slices via
 * `ammPoolTemplateBindings(lpTransferRules)`, rejecting tampered-slice pools (V17).
 */
export function deriveCanonicalControllerRoot(spec: CanonicalControllerSpec): string {
  switch (spec.kind) {
    case 'amm-pool-v2': {
      const token0 = normalizeHex32(spec.token0);
      const token0Rules = normalizeHex32(spec.token0Rules);
      const token1 = normalizeHex32(spec.token1);
      const token1Rules = normalizeHex32(spec.token1Rules);
      const lpTransferRules = normalizeHex32(spec.lpTransferRules ?? UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT);
      if (!token0 || !token0Rules || !token1 || !token1Rules || !lpTransferRules) {
        throw new Error('invalid 32-byte hex parameter in amm-pool-v2 controller spec');
      }
      const feeBps = parseBigIntValue(spec.feeBps);
      const minLiquidity = parseBigIntValue(spec.minLiquidity);
      if (feeBps === undefined || minLiquidity === undefined) {
        throw new Error('invalid integer parameter in amm-pool-v2 controller spec');
      }
      return compileStandardContract('std/defi/amm-pool-v2', {
        token0,
        token0_rules: token0Rules,
        token1,
        token1_rules: token1Rules,
        fee_bps: feeBps,
        min_liquidity: minLiquidity,
        ...ammPoolTemplateBindings(lpTransferRules),
      }).artifact.policy.root.toLowerCase();
    }
    case 'supply-controller': {
      const issuer = normalizeHex32(spec.issuer);
      const maxSupply = parseBigIntValue(spec.maxSupply);
      if (!issuer || maxSupply === undefined) {
        throw new Error('invalid parameter in supply-controller spec');
      }
      return compileStandardContract('std/tokens/supply-controller', {
        issuer,
        max_supply: maxSupply,
      }).artifact.policy.root.toLowerCase();
    }
    case 'nft-collection-authority': {
      const creator = normalizeHex32(spec.creator);
      const maxItems = parseBigIntValue(spec.maxItems);
      if (!creator || maxItems === undefined) {
        throw new Error('invalid parameter in nft-collection-authority spec');
      }
      return compileStandardContract('std/nft/collection-authority', {
        creator,
        max_items: maxItems,
      }).artifact.policy.root.toLowerCase();
    }
  }
}

/**
 * Verify that `controllerRoot` matches the canonical std controller root for `spec` (closing V17).
 */
export function verifyCanonicalControllerRoot(
  controllerRoot: string,
  spec: CanonicalControllerSpec,
): AuthorityGenesisCheckResult {
  const normalized = normalizeHex32(controllerRoot);
  if (!normalized) return { ok: false, reason: 'invalid controllerRoot' };
  let expected: string;
  try {
    expected = deriveCanonicalControllerRoot(spec);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  if (expected !== normalized) {
    return {
      ok: false,
      reason: `controllerRoot does not match canonical ${spec.kind} root (expected ${expected}, got ${normalized})`,
    };
  }
  return { ok: true };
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

  if (params.expectedController) {
    const ctrlCheck = verifyCanonicalControllerRoot(controllerRoot, params.expectedController);
    if (!ctrlCheck.ok) return ctrlCheck;
  }

  const derived = compileStandardContract('std/tokens/authority-token', {
    seed_txid: seedTxid,
    seed_vout: BigInt(params.seedVout),
    controller_root: controllerRoot,
  }).artifact.policy.root.toLowerCase();
  if (derived !== authorityTokenId) {
    return { ok: false, reason: 'authorityTokenId is not AuthorityToken<seedTxid, seedVout, controllerRoot>' };
  }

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
