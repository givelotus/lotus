/**
 * Runs a contract's `view` functions in the wallet (`@givelotus/compiler/views`).
 *
 * A view is a pure script published in the artifact's `views` array. It guards
 * nothing: no transaction is checked by it, and the coin's policy does not
 * contain it. What it computes (a quote, a claimable amount, the successor
 * state) is what the wallet then offers to the real spending method, which the
 * node checks.
 */
import { unhex } from './compiler.js';
import { assertContractArtifact, encodeCallValue, type CallValue, type ContractArtifact } from './call-runtime.js';
import { evaluateViewScript, viewBoolean, viewNumeric, ViewError } from './view-vm.js';
import type { ViewArtifact } from './ast.js';

export { evaluateViewScript, ViewError } from './view-vm.js';
export type { ViewArtifact } from './ast.js';

export type ViewResult = bigint | boolean | Uint8Array;

const FIXED_32 = ['PublicKey', 'Bytes32', 'TokenId', 'TxId', 'StateRoot', 'ChainId', 'SigHash', 'BranchRoot', 'MethodLeafHash', 'ContractRootHash'];

/** Decodes a view's raw result by its declared type. */
export function decodeViewResult(type: string, raw: Uint8Array): ViewResult {
  if (type === 'Int' || type === 'Amount') return viewNumeric(raw);
  if (type === 'Bool') return viewBoolean(raw);
  if (type === 'Signature' && raw.length !== 64) throw new ViewError(`Signature result is ${raw.length} bytes`);
  if (type === 'Bytes8' && raw.length !== 8) throw new ViewError(`Bytes8 result is ${raw.length} bytes`);
  if (FIXED_32.includes(type) && raw.length !== 32) throw new ViewError(`${type} result is ${raw.length} bytes`);
  const bounded = /^Bytes\(([0-9]+)\)$/.exec(type)?.[1];
  if (bounded !== undefined && raw.length > Number(bounded)) throw new ViewError(`${type} result is ${raw.length} bytes`);
  return raw;
}

/**
 * Runs view `name` of `artifact` with named `args` and returns its result:
 * `bigint` for Int/Amount, `boolean` for Bool, bytes otherwise.
 *
 * The artifact is first checked the way the call runtimes check it: its
 * source is recompiled and every field, the view scripts included, must match.
 * Pass `{ verified: true }` only for an artifact this process compiled or
 * already checked.
 */
export function runView(
  artifact: ContractArtifact & { views?: ViewArtifact[] },
  name: string,
  args: Record<string, CallValue>,
  options: { verified?: boolean } = {},
): ViewResult {
  if (!options.verified) assertContractArtifact(artifact);
  const view = artifact.views?.find(v => v.name === name);
  if (!view) throw new Error(`artifact ${artifact.contract} has no view ${name}`);
  const given = Object.keys(args ?? {});
  const extra = given.find(key => !view.params.some(p => p.name === key));
  if (extra !== undefined) throw new Error(`view ${name} has no parameter ${extra}`);
  const stack = view.params.map(p => {
    if (!Object.hasOwn(args, p.name)) throw new Error(`view ${name} needs ${p.name} (${p.type})`);
    return encodeCallValue(p.type, args[p.name]!);
  });
  return decodeViewResult(view.returns, evaluateViewScript(unhex(view.scriptHex), stack));
}
