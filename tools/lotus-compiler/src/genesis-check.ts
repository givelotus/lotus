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

import { hex } from './compiler.js';
import {
  UNIVERSAL_STANDARD_TRANSFER_RULES_ROOT,
  ammPoolTemplateBindings,
  compileStandardContract,
} from './std.js';
import { stateHash, vmNumber } from './vm.js';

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
  if (!Number.isInteger(out0.flags) || out0.flags !== 1) {
    return { ok: false, reason: `output 0 flags must be 1 at genesis (got ${String(out0.flags)})` };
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

export type AuthorityControllerCoinCheckParams = {
  readonly authorityTokenId: string;
  readonly controllerRoot: string;
  readonly expectedController?: CanonicalControllerSpec;
  readonly output: AuthorityGenesisOutput;
  /**
   * - `true`: require `HAS_STATE` (`flags === 5`) and a non-zero 32-byte `stateRoot` (active pool / transitioned controller).
   * - `false`: require uninitialized genesis shape (`flags === 1`, absent/zero `stateRoot`).
   * - `undefined`: accept either `flags === 1` or `flags === 5` when `stateRoot` matches the flag.
   */
  readonly requireState?: boolean;
  readonly expectedStateRoot?: string;
};

export type FindAuthorityControllerParams = {
  readonly authorityTokenId: string;
  readonly controllerRoot: string;
  readonly expectedController?: CanonicalControllerSpec;
  readonly outputs: readonly AuthorityGenesisOutput[];
  readonly requireState?: boolean;
  readonly expectedStateRoot?: string;
};

export type FindAuthorityControllerResult =
  | {
      readonly ok: true;
      readonly outputIndex: number;
      readonly output: AuthorityGenesisOutput;
      readonly stateRoot?: string;
      readonly skippedZeroValueCopies: number;
    }
  | { readonly ok: false; readonly reason: string };

export type ReadAmmPoolOutputsParams = {
  readonly authorityTokenId: string;
  readonly spec: Extract<CanonicalControllerSpec, { readonly kind: 'amm-pool-v2' }>;
  readonly outputs: readonly AuthorityGenesisOutput[];
  /**
   * Pass it whenever the outputs come from a server: only then are the reserve amounts compared
   * with the controller's state root.
   */
  readonly totalLp?: bigint | number | string;
};

export type ReadAmmPoolOutputsResult =
  | {
      readonly ok: true;
      readonly controllerIndex: number;
      readonly controller: AuthorityGenesisOutput;
      readonly controllerRoot: string;
      readonly reserveBranch: string;
      readonly stateRoot: string;
      readonly reserve0: bigint;
      readonly reserve1: bigint;
      readonly skippedZeroValueCopies: number;
    }
  | { readonly ok: false; readonly reason: string };

function hasExactSinglePath(paths: readonly (readonly number[])[], expected: readonly number[]): boolean {
  return (
    Array.isArray(paths) &&
    paths.length === 1 &&
    Array.isArray(paths[0]) &&
    paths[0].length === expected.length &&
    expected.every((v, idx) => paths[0]![idx] === v)
  );
}

/**
 * Verify that a single output/UTXO is a genuine live singleton authority controller coin.
 * Rejects 0-value copies (A9 / XC5), burn outputs, wrong token/controller roots, extra branches/paths,
 * and inconsistent `HAS_STATE` / `stateRoot` fields.
 */
export function verifyAuthorityControllerCoin(
  params: AuthorityControllerCoinCheckParams,
): AuthorityGenesisCheckResult {
  const authorityTokenId = normalizeHex32(params.authorityTokenId);
  if (!authorityTokenId) return { ok: false, reason: 'invalid authorityTokenId' };
  const controllerRoot = normalizeHex32(params.controllerRoot);
  if (!controllerRoot) return { ok: false, reason: 'invalid controllerRoot' };

  if (params.expectedController) {
    const ctrlCheck = verifyCanonicalControllerRoot(controllerRoot, params.expectedController);
    if (!ctrlCheck.ok) return ctrlCheck;
  }

  const out = params.output;
  if (!out || typeof out !== 'object') {
    return { ok: false, reason: 'missing authority controller output' };
  }
  if (!Number.isInteger(out.flags) || (out.flags & 1) === 0) {
    return { ok: false, reason: 'authority controller output missing HAS_TOKEN flag' };
  }
  if ((out.flags & 2) !== 0) {
    return { ok: false, reason: 'authority controller output must not set IS_BURN flag' };
  }
  if (out.flags !== 1 && out.flags !== 5) {
    return { ok: false, reason: `authority controller output has invalid flags (${String(out.flags)})` };
  }
  if (normalizeHex32(out.tokenId) !== authorityTokenId) {
    return { ok: false, reason: 'authority controller output tokenId does not match authorityTokenId' };
  }
  const value = parseBigIntValue(out.value);
  if (value !== 1n) {
    return { ok: false, reason: `authority controller output value must be 1 (got ${String(out.value)})` };
  }
  if (!Array.isArray(out.branches) || out.branches.length !== 1) {
    return { ok: false, reason: `authority controller output must have exactly 1 branch (got ${out.branches?.length ?? 0})` };
  }
  if (normalizeHex32(out.branches[0]) !== controllerRoot) {
    return { ok: false, reason: 'authority controller output branch[0] does not match controllerRoot' };
  }
  if (!hasExactSinglePath(out.paths, [0])) {
    return { ok: false, reason: 'authority controller output paths must be exactly [[0]]' };
  }

  const hasState = (out.flags & 4) !== 0;
  if (params.requireState === true && !hasState) {
    return { ok: false, reason: 'authority controller output missing HAS_STATE flag' };
  }
  if (params.requireState === false && hasState) {
    return { ok: false, reason: 'authority controller output must not set HAS_STATE flag' };
  }
  const sr = out.stateRoot !== undefined && out.stateRoot !== '' ? normalizeHex32(out.stateRoot) : undefined;
  if (hasState) {
    if (!sr || sr === ZERO32) {
      return { ok: false, reason: 'authority controller output with HAS_STATE must have non-zero stateRoot' };
    }
  } else if (out.stateRoot !== undefined && out.stateRoot !== '' && sr !== ZERO32) {
    return { ok: false, reason: 'stateless authority controller output must have zero/absent stateRoot' };
  }
  if (params.expectedStateRoot !== undefined) {
    const exp = normalizeHex32(params.expectedStateRoot);
    if (!exp || exp === ZERO32) {
      return { ok: false, reason: 'invalid expectedStateRoot' };
    }
    if (!hasState || sr !== exp) {
      return { ok: false, reason: `authority controller stateRoot mismatch (expected ${exp}, got ${sr ?? 'none'})` };
    }
  }
  return { ok: true };
}

/**
 * Scan a transaction's outputs or a UTXO list for the unique live `value == 1` singleton authority
 * controller coin. Zero-value copies carrying `authorityTokenId` (even at output 0 with a forged
 * `stateRoot`, as in A9 / XC5 or standalone decoy transactions) are rejected and skipped.
 */
export function findAuthorityControllerOutput(
  params: FindAuthorityControllerParams,
): FindAuthorityControllerResult {
  const authorityTokenId = normalizeHex32(params.authorityTokenId);
  if (!authorityTokenId) return { ok: false, reason: 'invalid authorityTokenId' };
  const controllerRoot = normalizeHex32(params.controllerRoot);
  if (!controllerRoot) return { ok: false, reason: 'invalid controllerRoot' };

  if (params.expectedController) {
    const ctrlCheck = verifyCanonicalControllerRoot(controllerRoot, params.expectedController);
    if (!ctrlCheck.ok) return ctrlCheck;
  }
  if (!Array.isArray(params.outputs) || params.outputs.length === 0) {
    return { ok: false, reason: 'missing outputs' };
  }

  let skippedZeroValueCopies = 0;
  const matches: Array<{ outputIndex: number; output: AuthorityGenesisOutput; stateRoot?: string }> = [];

  for (let i = 0; i < params.outputs.length; i++) {
    const o = params.outputs[i]!;
    if (!o || normalizeHex32(o.tokenId) !== authorityTokenId) continue;
    const val = parseBigIntValue(o.value);
    if (val === 0n) {
      skippedZeroValueCopies += 1;
      continue;
    }
    const check = verifyAuthorityControllerCoin({
      authorityTokenId,
      controllerRoot,
      output: o,
      requireState: params.requireState,
      expectedStateRoot: params.expectedStateRoot,
    });
    if (!check.ok) {
      return { ok: false, reason: `output ${i}: ${check.reason}` };
    }
    const stateRoot = (o.flags & 4) !== 0 ? normalizeHex32(o.stateRoot) : undefined;
    matches.push({ outputIndex: i, output: o, stateRoot });
  }

  if (matches.length === 0) {
    return {
      ok: false,
      reason:
        skippedZeroValueCopies > 0
          ? `no value-1 authority controller output found (rejected ${skippedZeroValueCopies} zero-value copy/copies)`
          : 'no value-1 authority controller output found',
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      reason: `multiple value-1 authority controller outputs found (indices ${matches.map(m => m.outputIndex).join(', ')})`,
    };
  }
  const hit = matches[0]!;
  return {
    ok: true,
    outputIndex: hit.outputIndex,
    output: hit.output,
    ...(hit.stateRoot !== undefined ? { stateRoot: hit.stateRoot } : {}),
    skippedZeroValueCopies,
  };
}

function verifyPoolReserveOutput(
  out: AuthorityGenesisOutput | undefined,
  label: string,
  token: string,
  rules: string,
  reserveBranch: string,
): { ok: true; value: bigint } | { ok: false; reason: string } {
  if (!out || typeof out !== 'object') {
    return { ok: false, reason: `${label}: missing output` };
  }
  if (!Number.isInteger(out.flags) || (out.flags & ~7) !== 0) {
    return { ok: false, reason: `${label}: invalid flags (${String(out.flags)})` };
  }
  if ((out.flags & 2) !== 0) {
    return { ok: false, reason: `${label}: must not set IS_BURN flag` };
  }
  if ((out.flags & 4) !== 0) {
    return { ok: false, reason: `${label}: must not set HAS_STATE flag` };
  }
  const isNative = token === ZERO32;
  if (isNative) {
    if ((out.flags & 1) !== 0) {
      return { ok: false, reason: `${label}: native XPI reserve must not set HAS_TOKEN flag` };
    }
    if (out.tokenId !== undefined && out.tokenId !== '' && normalizeHex32(out.tokenId) !== ZERO32) {
      return { ok: false, reason: `${label}: native XPI reserve must not carry a tokenId` };
    }
  } else {
    if ((out.flags & 1) === 0 || normalizeHex32(out.tokenId) !== token) {
      return { ok: false, reason: `${label}: tokenId does not match expected reserve token` };
    }
  }
  const value = parseBigIntValue(out.value);
  if (value === undefined || value <= 0n) {
    return { ok: false, reason: `${label}: reserve value must be positive (got ${String(out.value)})` };
  }
  if (rules === ZERO32) {
    if (
      !Array.isArray(out.branches) ||
      out.branches.length !== 1 ||
      normalizeHex32(out.branches[0]) !== reserveBranch ||
      !hasExactSinglePath(out.paths, [0])
    ) {
      return { ok: false, reason: `${label}: rule-less reserve must have exact branches [reserveBranch] and paths [[0]]` };
    }
  } else {
    if (
      !Array.isArray(out.branches) ||
      out.branches.length !== 2 ||
      normalizeHex32(out.branches[0]) !== rules ||
      normalizeHex32(out.branches[1]) !== reserveBranch ||
      !hasExactSinglePath(out.paths, [0, 1])
    ) {
      return { ok: false, reason: `${label}: ruled reserve must have exact branches [rules, reserveBranch] and paths [[0, 1]]` };
    }
  }
  return { ok: true, value };
}

/**
 * Read a live `AmmPoolV2` transition's outputs off chain: locates the unique `value == 1`
 * singleton controller output (rejecting any 0-value decoy at output 0 or elsewhere), verifies
 * `outputs[1]` and `outputs[2]` against the canonical `AmmReserve<authorityTokenId>` policy,
 * and optionally verifies the `(reserve0, reserve1, totalLp)` state root commitment.
 */
export function readAmmPoolOutputs(params: ReadAmmPoolOutputsParams): ReadAmmPoolOutputsResult {
  const authorityTokenId = normalizeHex32(params.authorityTokenId);
  if (!authorityTokenId) return { ok: false, reason: 'invalid authorityTokenId' };
  const token0 = normalizeHex32(params.spec.token0);
  const token0Rules = normalizeHex32(params.spec.token0Rules);
  const token1 = normalizeHex32(params.spec.token1);
  const token1Rules = normalizeHex32(params.spec.token1Rules);
  if (!token0 || !token0Rules || !token1 || !token1Rules) {
    return { ok: false, reason: 'invalid 32-byte hex parameter in amm-pool-v2 spec' };
  }
  let controllerRoot: string;
  try {
    controllerRoot = deriveCanonicalControllerRoot(params.spec);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  const reserveBranch = compileStandardContract('std/defi/amm-reserve', {
    authority_token: authorityTokenId,
  }).artifact.policy.root.toLowerCase();

  const ctrl = findAuthorityControllerOutput({
    authorityTokenId,
    controllerRoot,
    outputs: params.outputs,
    requireState: true,
  });
  if (!ctrl.ok) return ctrl;
  if (!Array.isArray(params.outputs) || params.outputs.length < 3) {
    return { ok: false, reason: 'pool transition requires at least 3 outputs (controller, reserve0, reserve1)' };
  }
  if (ctrl.outputIndex === 1 || ctrl.outputIndex === 2) {
    return { ok: false, reason: `authority controller cannot occupy reserve slot output ${ctrl.outputIndex}` };
  }
  const r0 = verifyPoolReserveOutput(params.outputs[1], 'output 1 (reserve0)', token0, token0Rules, reserveBranch);
  if (!r0.ok) return r0;
  const r1 = verifyPoolReserveOutput(params.outputs[2], 'output 2 (reserve1)', token1, token1Rules, reserveBranch);
  if (!r1.ok) return r1;

  if (params.totalLp !== undefined) {
    const lp = parseBigIntValue(params.totalLp);
    if (lp === undefined || lp <= 0n) {
      return { ok: false, reason: `invalid totalLp (${String(params.totalLp)})` };
    }
    const expectedStateRoot = hex(
      stateHash([vmNumber(r0.value, 16), vmNumber(r1.value, 16), vmNumber(lp, 16)]),
    );
    if (ctrl.stateRoot !== expectedStateRoot) {
      return {
        ok: false,
        reason: `controller stateRoot does not match (reserve0=${r0.value}, reserve1=${r1.value}, totalLp=${lp})`,
      };
    }
  }

  return {
    ok: true,
    controllerIndex: ctrl.outputIndex,
    controller: ctrl.output,
    controllerRoot,
    reserveBranch,
    stateRoot: ctrl.stateRoot!,
    reserve0: r0.value,
    reserve1: r1.value,
    skippedZeroValueCopies: ctrl.skippedZeroValueCopies,
  };
}
