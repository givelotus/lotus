/**
 * Semantic and consensus diffing for `lotus/contract-artifact/2` artifacts
 * (`lotus/contract-semantics/1` Edition "2026.3" aware).
 */
import { unhex } from './compiler.js';
import { staticInvocationCu } from './fees.js';
import type { ContractArtifact, MethodArtifact } from './ast.js';
import {
  canonicalJson,
  computeSemanticsHash,
  type ArtifactWithSemantics,
  type AssumptionView,
  type ClauseSemanticsView,
  type ContractSemanticsView,
} from './attestation.js';

export type DiffWarningSeverity = 'security' | 'warning' | 'info';

export interface DiffWarning {
  readonly severity: DiffWarningSeverity;
  readonly code: string;
  readonly scope: string;
  readonly message: string;
}

export interface FieldChange<T> {
  readonly old: T;
  readonly new: T;
  readonly changed: boolean;
}

export interface NumericDelta {
  readonly old: number | null;
  readonly new: number | null;
  readonly delta: number | null;
}

export interface AssumptionDiffModified {
  readonly key: string;
  readonly oldValue: string;
  readonly newValue: string;
  readonly oldNote?: string;
  readonly newNote?: string;
}

export interface AssumptionsDiff {
  readonly changed: boolean;
  readonly added: readonly AssumptionView[];
  readonly removed: readonly AssumptionView[];
  readonly modified: readonly AssumptionDiffModified[];
  readonly unchanged: readonly AssumptionView[];
}

export interface ClauseEntrySummary {
  readonly id: string;
  readonly enforcement: 'consensus' | 'wallet';
  readonly ir: unknown;
  readonly reads: readonly string[];
  readonly scriptHex?: string;
  readonly snippet?: string;
}

export interface ClauseDiffModified {
  readonly oldId: string;
  readonly newId: string;
  readonly oldEnforcement: 'consensus' | 'wallet';
  readonly newEnforcement: 'consensus' | 'wallet';
  readonly downgraded: boolean;
  readonly upgraded: boolean;
  readonly irChanged: boolean;
  readonly oldIr: unknown;
  readonly newIr: unknown;
  readonly readsAdded: readonly string[];
  readonly readsRemoved: readonly string[];
  readonly oldSnippet?: string;
  readonly newSnippet?: string;
}

export interface ClauseDowngrade {
  readonly scope: string;
  readonly oldId: string;
  readonly newId: string;
  readonly irChanged: boolean;
  readonly oldSnippet?: string;
  readonly newSnippet?: string;
}

export interface ClausesDiff {
  readonly changed: boolean;
  readonly added: readonly ClauseEntrySummary[];
  readonly removed: readonly ClauseEntrySummary[];
  readonly modified: readonly ClauseDiffModified[];
  readonly unchanged: readonly ClauseEntrySummary[];
  readonly enforcementDowngrades: readonly ClauseDowngrade[];
}

export interface ArgTypeChange {
  readonly name: string;
  readonly oldType: string;
  readonly newType: string;
  readonly oldIndex: number;
  readonly newIndex: number;
}

export interface ArgsDiff {
  readonly changed: boolean;
  readonly old: readonly { readonly name: string; readonly type: string }[];
  readonly new: readonly { readonly name: string; readonly type: string }[];
  readonly added: readonly { readonly name: string; readonly type: string }[];
  readonly removed: readonly { readonly name: string; readonly type: string }[];
  readonly typeChanged: readonly ArgTypeChange[];
  readonly reordered: boolean;
}

export interface MethodDiff {
  readonly name: string;
  readonly status: 'added' | 'removed' | 'modified' | 'unchanged';
  readonly leaf: FieldChange<string | null>;
  readonly notice: FieldChange<string | null>;
  readonly args: ArgsDiff;
  readonly scriptBytes: NumericDelta;
  readonly opcodes: NumericDelta;
  readonly maxStackItems: NumericDelta;
  readonly cu: NumericDelta;
  readonly inClauses: ClausesDiff;
  readonly outClauses: ClausesDiff;
}

export interface ContractArtifactDiff {
  readonly schema: 'lotus/contract-diff/1';
  readonly contract: FieldChange<string>;
  readonly kind: FieldChange<'contract' | 'token'>;
  readonly entityId: FieldChange<string | null>;
  readonly notice: FieldChange<string | null>;
  readonly root: FieldChange<string>;
  readonly semanticsHash: FieldChange<string | null>;
  readonly lineage: {
    readonly supersedes: FieldChange<string | null> & { readonly matchesOldRoot: boolean | null };
    readonly intent: FieldChange<string | null>;
  };
  readonly assumptions: AssumptionsDiff;
  readonly invariants: ClausesDiff;
  readonly methods: readonly MethodDiff[];
  readonly totals: {
    readonly scriptBytes: { readonly old: number; readonly new: number; readonly delta: number };
    readonly cu: { readonly old: number; readonly new: number; readonly delta: number };
    readonly staticChecks: {
      readonly maxCu: NumericDelta;
      readonly maxScriptBytes: NumericDelta;
      readonly maxStackItems: NumericDelta;
    };
  };
  readonly warnings: readonly DiffWarning[];
  readonly hasChanges: boolean;
  readonly hasSecurityWarnings: boolean;
}

function assertArtifact(value: unknown, label: string): ArtifactWithSemantics {
  if (!value || typeof value !== 'object') {
    throw new Error(`${label} must be a JSON object`);
  }
  const art = value as Partial<ArtifactWithSemantics>;
  if (art.schema !== 'lotus/contract-artifact/2') {
    throw new Error(`${label} must have schema "lotus/contract-artifact/2"`);
  }
  if (typeof art.contract !== 'string' || !art.policy || typeof art.policy.root !== 'string' || !Array.isArray(art.methods)) {
    throw new Error(`${label} is missing required contract/policy/methods fields`);
  }
  return art as ArtifactWithSemantics;
}

function sourceTextOf(artifact: ArtifactWithSemantics): string | undefined {
  const src = artifact.source;
  if (src && 'text' in src && typeof src.text === 'string') return src.text;
  return undefined;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

function sliceSpan(
  sourceText: string | undefined,
  span: { readonly start: number; readonly end: number; readonly module?: string } | undefined,
): string | undefined {
  if (!sourceText || !span || span.module !== undefined) return undefined;
  const buf = utf8Encoder.encode(sourceText);
  if (span.start < 0 || span.end < span.start || span.end > buf.length) return undefined;
  const text = utf8Decoder.decode(buf.subarray(span.start, span.end)).trim();
  return text.length > 0 ? text : undefined;
}

function methodCu(method: MethodArtifact | undefined): number | null {
  if (!method) return null;
  const cu = staticInvocationCu(unhex(method.scriptHex), method.args.map(() => 32), 1, 1);
  return Number(cu);
}

function delta(oldVal: number | null | undefined, newVal: number | null | undefined): NumericDelta {
  const o = oldVal ?? null;
  const n = newVal ?? null;
  return {
    old: o,
    new: n,
    delta: o !== null && n !== null ? n - o : null,
  };
}

function diffAssumptions(
  oldList: readonly AssumptionView[],
  newList: readonly AssumptionView[],
): AssumptionsDiff {
  const indexByKey = (list: readonly AssumptionView[]): Map<string, AssumptionView> => {
    const counts = new Map<string, number>();
    const map = new Map<string, AssumptionView>();
    for (const item of list) {
      const idx = counts.get(item.key) ?? 0;
      counts.set(item.key, idx + 1);
      map.set(`${item.key}\0${idx}`, item);
    }
    return map;
  };

  const oldMap = indexByKey(oldList);
  const newMap = indexByKey(newList);
  const added: AssumptionView[] = [];
  const removed: AssumptionView[] = [];
  const modified: AssumptionDiffModified[] = [];
  const unchanged: AssumptionView[] = [];

  for (const [slot, oldItem] of oldMap) {
    const newItem = newMap.get(slot);
    if (!newItem) {
      removed.push(oldItem);
    } else if (oldItem.value !== newItem.value || (oldItem.note ?? undefined) !== (newItem.note ?? undefined)) {
      modified.push({
        key: oldItem.key,
        oldValue: oldItem.value,
        newValue: newItem.value,
        ...(oldItem.note !== undefined ? { oldNote: oldItem.note } : {}),
        ...(newItem.note !== undefined ? { newNote: newItem.note } : {}),
      });
    } else {
      unchanged.push(newItem);
    }
  }

  for (const [slot, newItem] of newMap) {
    if (!oldMap.has(slot)) {
      added.push(newItem);
    }
  }

  const changed = added.length > 0 || removed.length > 0 || modified.length > 0;
  return { changed, added, removed, modified, unchanged };
}

function toClauseSummary(clause: ClauseSemanticsView, sourceText: string | undefined): ClauseEntrySummary {
  const snippet = sliceSpan(sourceText, clause.span);
  return {
    id: clause.id,
    enforcement: clause.enforcement,
    ir: clause.ir,
    reads: [...clause.reads],
    ...(clause.scriptHex !== undefined ? { scriptHex: clause.scriptHex } : {}),
    ...(snippet !== undefined ? { snippet } : {}),
  };
}

function diffClauses(
  scope: string,
  oldList: readonly ClauseSemanticsView[],
  newList: readonly ClauseSemanticsView[],
  oldSource: string | undefined,
  newSource: string | undefined,
  warnings: DiffWarning[],
): ClausesDiff {
  type TaggedClause = {
    clause: ClauseSemanticsView;
    irCanon: string;
    readsSorted: string[];
  };
  const prep = (c: ClauseSemanticsView): TaggedClause => ({
    clause: c,
    irCanon: canonicalJson(c.ir ?? null),
    readsSorted: [...new Set(c.reads)].sort(),
  });

  const olds = oldList.map(prep);
  const news = newList.map(prep);
  const oldMatched = new Array<boolean>(olds.length).fill(false);
  const newMatched = new Array<boolean>(news.length).fill(false);
  const pairs: [TaggedClause, TaggedClause][] = [];

  // Pass 1: exact id + exact IR
  for (let i = 0; i < olds.length; i++) {
    for (let j = 0; j < news.length; j++) {
      if (newMatched[j]) continue;
      if (olds[i]!.clause.id === news[j]!.clause.id && olds[i]!.irCanon === news[j]!.irCanon) {
        oldMatched[i] = true;
        newMatched[j] = true;
        pairs.push([olds[i]!, news[j]!]);
        break;
      }
    }
  }

  // Pass 2: exact IR (catches reordered clauses or consensus <-> wallet with changed id)
  for (let i = 0; i < olds.length; i++) {
    if (oldMatched[i]) continue;
    for (let j = 0; j < news.length; j++) {
      if (newMatched[j]) continue;
      if (olds[i]!.irCanon === news[j]!.irCanon) {
        oldMatched[i] = true;
        newMatched[j] = true;
        pairs.push([olds[i]!, news[j]!]);
        break;
      }
    }
  }

  // Pass 3: exact id (catches in-place IR edits or same-slot enforcement changes)
  for (let i = 0; i < olds.length; i++) {
    if (oldMatched[i]) continue;
    for (let j = 0; j < news.length; j++) {
      if (newMatched[j]) continue;
      if (olds[i]!.clause.id === news[j]!.clause.id) {
        oldMatched[i] = true;
        newMatched[j] = true;
        pairs.push([olds[i]!, news[j]!]);
        break;
      }
    }
  }

  const added: ClauseEntrySummary[] = [];
  const removed: ClauseEntrySummary[] = [];
  const modified: ClauseDiffModified[] = [];
  const unchanged: ClauseEntrySummary[] = [];
  const enforcementDowngrades: ClauseDowngrade[] = [];

  for (const [o, n] of pairs) {
    const irChanged = o.irCanon !== n.irCanon;
    const downgraded = o.clause.enforcement === 'consensus' && n.clause.enforcement === 'wallet';
    const upgraded = o.clause.enforcement === 'wallet' && n.clause.enforcement === 'consensus';
    const oldReadsSet = new Set(o.readsSorted);
    const newReadsSet = new Set(n.readsSorted);
    const readsAdded = n.readsSorted.filter(r => !oldReadsSet.has(r));
    const readsRemoved = o.readsSorted.filter(r => !newReadsSet.has(r));
    const readsChanged = readsAdded.length > 0 || readsRemoved.length > 0;

    if (!irChanged && !downgraded && !upgraded && !readsChanged && o.clause.enforcement === n.clause.enforcement) {
      unchanged.push(toClauseSummary(n.clause, newSource));
      continue;
    }

    const oldSnippet = sliceSpan(oldSource, o.clause.span);
    const newSnippet = sliceSpan(newSource, n.clause.span);

    modified.push({
      oldId: o.clause.id,
      newId: n.clause.id,
      oldEnforcement: o.clause.enforcement,
      newEnforcement: n.clause.enforcement,
      downgraded,
      upgraded,
      irChanged,
      oldIr: o.clause.ir,
      newIr: n.clause.ir,
      readsAdded,
      readsRemoved,
      ...(oldSnippet !== undefined ? { oldSnippet } : {}),
      ...(newSnippet !== undefined ? { newSnippet } : {}),
    });

    if (downgraded) {
      enforcementDowngrades.push({
        scope,
        oldId: o.clause.id,
        newId: n.clause.id,
        irChanged,
        ...(oldSnippet !== undefined ? { oldSnippet } : {}),
        ...(newSnippet !== undefined ? { newSnippet } : {}),
      });
      warnings.push({
        severity: 'security',
        code: 'SECURITY_ENFORCEMENT_DOWNGRADE',
        scope,
        message: `SECURITY WARNING: ${scope} clause ${o.clause.id}${o.clause.id !== n.clause.id ? ` -> ${n.clause.id}` : ''} downgraded from consensus to wallet enforcement (no longer verified on-chain).`,
      });
    }
  }

  for (let i = 0; i < olds.length; i++) {
    if (!oldMatched[i]) {
      const summary = toClauseSummary(olds[i]!.clause, oldSource);
      removed.push(summary);
      if (olds[i]!.clause.enforcement === 'consensus') {
        warnings.push({
          severity: 'warning',
          code: 'CONSENSUS_CLAUSE_REMOVED',
          scope,
          message: `Consensus ${scope} clause ${olds[i]!.clause.id} was removed.`,
        });
      }
    }
  }

  for (let j = 0; j < news.length; j++) {
    if (!newMatched[j]) {
      added.push(toClauseSummary(news[j]!.clause, newSource));
    }
  }

  const changed = added.length > 0 || removed.length > 0 || modified.length > 0;
  return { changed, added, removed, modified, unchanged, enforcementDowngrades };
}

function diffArgs(
  oldArgs: readonly { readonly name: string; readonly type: string }[],
  newArgs: readonly { readonly name: string; readonly type: string }[],
): ArgsDiff {
  const oldByName = new Map(oldArgs.map((a, idx) => [a.name, { ...a, idx }]));
  const newByName = new Map(newArgs.map((a, idx) => [a.name, { ...a, idx }]));
  const added = newArgs.filter(a => !oldByName.has(a.name)).map(a => ({ name: a.name, type: a.type }));
  const removed = oldArgs.filter(a => !newByName.has(a.name)).map(a => ({ name: a.name, type: a.type }));
  const typeChanged: ArgTypeChange[] = [];
  let reordered = false;

  for (const [name, oldA] of oldByName) {
    const newA = newByName.get(name);
    if (!newA) continue;
    if (oldA.type !== newA.type) {
      typeChanged.push({
        name,
        oldType: oldA.type,
        newType: newA.type,
        oldIndex: oldA.idx,
        newIndex: newA.idx,
      });
    } else if (oldA.idx !== newA.idx) {
      reordered = true;
    }
  }

  const changed =
    added.length > 0 ||
    removed.length > 0 ||
    typeChanged.length > 0 ||
    reordered ||
    oldArgs.length !== newArgs.length;

  return {
    changed,
    old: oldArgs.map(a => ({ name: a.name, type: a.type })),
    new: newArgs.map(a => ({ name: a.name, type: a.type })),
    added,
    removed,
    typeChanged,
    reordered,
  };
}

/**
 * Compare two `lotus/contract-artifact/2` artifacts semantically and at the
 * consensus script / resource level.
 */
export function diffContractArtifacts(oldRaw: unknown, newRaw: unknown): ContractArtifactDiff {
  const oldArt = assertArtifact(oldRaw, 'oldArtifact');
  const newArt = assertArtifact(newRaw, 'newArtifact');
  const oldSem: ContractSemanticsView | undefined = oldArt.semantics;
  const newSem: ContractSemanticsView | undefined = newArt.semantics;
  const oldSource = sourceTextOf(oldArt);
  const newSource = sourceTextOf(newArt);

  const warnings: DiffWarning[] = [];

  const contractChange: FieldChange<string> = {
    old: oldArt.contract,
    new: newArt.contract,
    changed: oldArt.contract !== newArt.contract,
  };
  const oldKind = oldArt.kind ?? 'contract';
  const newKind = newArt.kind ?? 'contract';
  const kindChange: FieldChange<'contract' | 'token'> = {
    old: oldKind,
    new: newKind,
    changed: oldKind !== newKind,
  };
  const oldEntity = oldSem?.entityId ?? null;
  const newEntity = newSem?.entityId ?? null;
  const entityIdChange: FieldChange<string | null> = {
    old: oldEntity,
    new: newEntity,
    changed: oldEntity !== newEntity,
  };
  const oldNotice = oldSem?.notice ?? null;
  const newNotice = newSem?.notice ?? null;
  const noticeChange: FieldChange<string | null> = {
    old: oldNotice,
    new: newNotice,
    changed: oldNotice !== newNotice,
  };
  const rootChange: FieldChange<string> = {
    old: oldArt.policy.root,
    new: newArt.policy.root,
    changed: oldArt.policy.root !== newArt.policy.root,
  };

  const oldSemHash = oldSem ? computeSemanticsHash(oldSem) : null;
  const newSemHash = newSem ? computeSemanticsHash(newSem) : null;
  const semanticsHashChange: FieldChange<string | null> = {
    old: oldSemHash,
    new: newSemHash,
    changed: oldSemHash !== newSemHash,
  };

  const oldSupersedes = oldSem?.lineage?.supersedes ?? null;
  const newSupersedes = newSem?.lineage?.supersedes ?? null;
  const matchesOldRoot = newSupersedes !== null ? newSupersedes === oldArt.policy.root : null;
  const oldIntent = oldSem?.lineage?.intent ?? null;
  const newIntent = newSem?.lineage?.intent ?? null;

  if (newSupersedes !== null && rootChange.changed && newSupersedes !== oldArt.policy.root) {
    warnings.push({
      severity: 'warning',
      code: 'LINEAGE_ROOT_MISMATCH',
      scope: 'lineage',
      message: `New artifact @supersedes (${newSupersedes}) does not match old artifact policy.root (${oldArt.policy.root}).`,
    });
  }

  const assumptions = diffAssumptions(oldSem?.assumptions ?? [], newSem?.assumptions ?? []);
  if (assumptions.changed && !rootChange.changed) {
    warnings.push({
      severity: 'warning',
      code: 'ASSUMPTIONS_CHANGED_SAME_ROOT',
      scope: 'assumptions',
      message:
        'Assumptions changed while policy.root remained identical — off-chain trust or deployment assumptions shifted without changing consensus script.',
    });
  } else if (semanticsHashChange.changed && !rootChange.changed) {
    warnings.push({
      severity: 'info',
      code: 'SEMANTICS_CHANGED_SAME_ROOT',
      scope: 'semantics',
      message: 'Contract semantics/provenance changed while policy.root remained byte-for-byte identical.',
    });
  }

  const invariants = diffClauses(
    'invariant',
    oldSem?.invariants ?? [],
    newSem?.invariants ?? [],
    oldSource,
    newSource,
    warnings,
  );

  const oldMethodMap = new Map(oldArt.methods.map(m => [m.name, m]));
  const newMethodMap = new Map(newArt.methods.map(m => [m.name, m]));
  const oldMethodSem = oldSem?.methods ?? {};
  const newMethodSem = newSem?.methods ?? {};

  const methodNames: string[] = [];
  const seenMethods = new Set<string>();
  for (const name of [
    ...newArt.methods.map(m => m.name),
    ...oldArt.methods.map(m => m.name),
    ...Object.keys(newMethodSem),
    ...Object.keys(oldMethodSem),
  ]) {
    if (!seenMethods.has(name)) {
      seenMethods.add(name);
      methodNames.push(name);
    }
  }

  const methods: MethodDiff[] = [];
  let oldTotalBytes = 0;
  let newTotalBytes = 0;
  let oldTotalCu = 0;
  let newTotalCu = 0;

  for (const name of methodNames) {
    const oldM = oldMethodMap.get(name);
    const newM = newMethodMap.get(name);
    const oldMSem = oldMethodSem[name];
    const newMSem = newMethodSem[name];

    const oldCu = methodCu(oldM);
    const newCu = methodCu(newM);
    if (oldM) oldTotalBytes += oldM.staticResources.scriptBytes;
    if (newM) newTotalBytes += newM.staticResources.scriptBytes;
    if (oldCu !== null) oldTotalCu += oldCu;
    if (newCu !== null) newTotalCu += newCu;

    const leaf: FieldChange<string | null> = {
      old: oldM?.leaf ?? null,
      new: newM?.leaf ?? null,
      changed: (oldM?.leaf ?? null) !== (newM?.leaf ?? null),
    };
    const mNotice: FieldChange<string | null> = {
      old: oldMSem?.notice ?? null,
      new: newMSem?.notice ?? null,
      changed: (oldMSem?.notice ?? null) !== (newMSem?.notice ?? null),
    };
    const args = diffArgs(oldM?.args ?? [], newM?.args ?? []);
    const scriptBytes = delta(oldM?.staticResources.scriptBytes, newM?.staticResources.scriptBytes);
    const opcodes = delta(oldM?.staticResources.opcodes, newM?.staticResources.opcodes);
    const maxStackItems = delta(oldM?.staticResources.maxStackItems, newM?.staticResources.maxStackItems);
    const cu = delta(oldCu, newCu);

    const inClauses = diffClauses(
      `method ${name} in`,
      oldMSem?.in ?? [],
      newMSem?.in ?? [],
      oldSource,
      newSource,
      warnings,
    );
    const outClauses = diffClauses(
      `method ${name} out`,
      oldMSem?.out ?? [],
      newMSem?.out ?? [],
      oldSource,
      newSource,
      warnings,
    );

    let status: MethodDiff['status'];
    if (!oldM && !oldMSem) status = 'added';
    else if (!newM && !newMSem) status = 'removed';
    else if (leaf.changed || mNotice.changed || args.changed || inClauses.changed || outClauses.changed) {
      status = 'modified';
    } else {
      status = 'unchanged';
    }

    methods.push({
      name,
      status,
      leaf,
      notice: mNotice,
      args,
      scriptBytes,
      opcodes,
      maxStackItems,
      cu,
      inClauses,
      outClauses,
    });
  }

  const hasChanges =
    contractChange.changed ||
    kindChange.changed ||
    entityIdChange.changed ||
    noticeChange.changed ||
    rootChange.changed ||
    semanticsHashChange.changed ||
    oldSupersedes !== newSupersedes ||
    oldIntent !== newIntent ||
    assumptions.changed ||
    invariants.changed ||
    methods.some(m => m.status !== 'unchanged');

  const hasSecurityWarnings = warnings.some(w => w.severity === 'security');

  return {
    schema: 'lotus/contract-diff/1',
    contract: contractChange,
    kind: kindChange,
    entityId: entityIdChange,
    notice: noticeChange,
    root: rootChange,
    semanticsHash: semanticsHashChange,
    lineage: {
      supersedes: {
        old: oldSupersedes,
        new: newSupersedes,
        changed: oldSupersedes !== newSupersedes,
        matchesOldRoot,
      },
      intent: {
        old: oldIntent,
        new: newIntent,
        changed: oldIntent !== newIntent,
      },
    },
    assumptions,
    invariants,
    methods,
    totals: {
      scriptBytes: { old: oldTotalBytes, new: newTotalBytes, delta: newTotalBytes - oldTotalBytes },
      cu: { old: oldTotalCu, new: newTotalCu, delta: newTotalCu - oldTotalCu },
      staticChecks: {
        maxCu: delta(oldSem?.staticChecks?.maxCu, newSem?.staticChecks?.maxCu),
        maxScriptBytes: delta(oldSem?.staticChecks?.maxScriptBytes, newSem?.staticChecks?.maxScriptBytes),
        maxStackItems: delta(oldSem?.staticChecks?.maxStackItems, newSem?.staticChecks?.maxStackItems),
      },
    },
    warnings,
    hasChanges,
    hasSecurityWarnings,
  };
}

function signedDelta(n: number | null, unit = ''): string {
  if (n === null) return 'n/a';
  const suffix = unit ? ` ${unit}` : '';
  return n > 0 ? `+${n}${suffix}` : `${n}${suffix}`;
}

function formatClauseList(lines: string[], label: string, cdiff: ClausesDiff, indent = '  '): void {
  if (!cdiff.changed && cdiff.unchanged.length === 0) return;
  lines.push(`${indent}${label}:`);
  for (const d of cdiff.enforcementDowngrades) {
    lines.push(
      `${indent}  [SECURITY WARNING] enforcement downgrade consensus -> wallet on ${d.oldId}${d.oldId !== d.newId ? ` -> ${d.newId}` : ''}`,
    );
  }
  for (const m of cdiff.modified) {
    const enf =
      m.oldEnforcement === m.newEnforcement
        ? m.newEnforcement
        : `${m.oldEnforcement} -> ${m.newEnforcement}`;
    const tag = m.downgraded ? '[SECURITY DOWNGRADE]' : '[modified]';
    lines.push(`${indent}  ${tag} ${m.oldId}${m.oldId !== m.newId ? ` -> ${m.newId}` : ''} (${enf})`);
    if (m.oldSnippet && m.newSnippet && m.oldSnippet !== m.newSnippet) {
      lines.push(`${indent}    - ${m.oldSnippet}`);
      lines.push(`${indent}    + ${m.newSnippet}`);
    } else if (m.irChanged) {
      lines.push(`${indent}    - ir: ${canonicalJson(m.oldIr)}`);
      lines.push(`${indent}    + ir: ${canonicalJson(m.newIr)}`);
    }
    if (m.readsAdded.length) lines.push(`${indent}    + reads: ${m.readsAdded.join(', ')}`);
    if (m.readsRemoved.length) lines.push(`${indent}    - reads: ${m.readsRemoved.join(', ')}`);
  }
  for (const a of cdiff.added) {
    lines.push(`${indent}  + ${a.id} (${a.enforcement}): ${a.snippet ?? canonicalJson(a.ir)}`);
  }
  for (const r of cdiff.removed) {
    const tag = r.enforcement === 'consensus' ? '- [WARNING consensus removed]' : '-';
    lines.push(`${indent}  ${tag} ${r.id} (${r.enforcement}): ${r.snippet ?? canonicalJson(r.ir)}`);
  }
  if (!cdiff.changed && cdiff.unchanged.length > 0) {
    lines.push(`${indent}  (${cdiff.unchanged.length} unchanged)`);
  }
}

/**
 * Render a `ContractArtifactDiff` as a human-readable report.
 */
export function formatContractDiff(diff: ContractArtifactDiff): string {
  const lines: string[] = [];

  const title = diff.contract.changed
    ? `${diff.contract.old} -> ${diff.contract.new}`
    : diff.contract.new;
  lines.push(`Contract Diff: ${title} (${diff.kind.new})`);
  lines.push(
    `  entityId:      ${diff.entityId.changed ? `${diff.entityId.old ?? '(none)'} -> ${diff.entityId.new ?? '(none)'}` : (diff.entityId.new ?? '(none)')}`,
  );
  lines.push(
    `  policy.root:   ${diff.root.changed ? `${diff.root.old} -> ${diff.root.new}` : `${diff.root.new} (unchanged)`}`,
  );
  if (diff.semanticsHash.old !== null || diff.semanticsHash.new !== null) {
    lines.push(
      `  semanticsHash: ${diff.semanticsHash.changed ? `${diff.semanticsHash.old ?? '(none)'} -> ${diff.semanticsHash.new ?? '(none)'}` : `${diff.semanticsHash.new} (unchanged)`}`,
    );
  }
  if (diff.lineage.supersedes.new !== null || diff.lineage.supersedes.old !== null) {
    const matchNote =
      diff.lineage.supersedes.matchesOldRoot === true
        ? ' [matches old root]'
        : diff.lineage.supersedes.matchesOldRoot === false
          ? ' [MISMATCH vs old root]'
          : '';
    lines.push(
      `  supersedes:    ${diff.lineage.supersedes.changed ? `${diff.lineage.supersedes.old ?? '(none)'} -> ${diff.lineage.supersedes.new ?? '(none)'}` : (diff.lineage.supersedes.new ?? '(none)')}${matchNote}`,
    );
  }
  if (diff.lineage.intent.new !== null || diff.lineage.intent.old !== null) {
    lines.push(
      `  intent:        ${diff.lineage.intent.changed ? `${diff.lineage.intent.old ?? '(none)'} -> ${diff.lineage.intent.new ?? '(none)'}` : (diff.lineage.intent.new ?? '(none)')}`,
    );
  }
  lines.push(
    `  totals:        scriptBytes ${diff.totals.scriptBytes.old} -> ${diff.totals.scriptBytes.new} (${signedDelta(diff.totals.scriptBytes.delta, 'B')}), cu ${diff.totals.cu.old} -> ${diff.totals.cu.new} (${signedDelta(diff.totals.cu.delta, 'cu')})`,
  );

  if (diff.warnings.length > 0) {
    lines.push('');
    lines.push('Warnings:');
    for (const w of diff.warnings) {
      const prefix = w.severity === 'security' ? '[SECURITY WARNING]' : w.severity === 'warning' ? '[WARNING]' : '[INFO]';
      lines.push(`  ${prefix} (${w.code}) ${w.message}`);
    }
  }

  if (diff.assumptions.changed || diff.assumptions.unchanged.length > 0) {
    lines.push('');
    lines.push(
      `Assumptions:${!diff.root.changed && diff.assumptions.changed ? ' [WARNING: changed with identical policy.root]' : ''}`,
    );
    for (const a of diff.assumptions.added) {
      lines.push(`  + ${a.key} = ${a.value}${a.note ? ` (${a.note})` : ''}`);
    }
    for (const r of diff.assumptions.removed) {
      lines.push(`  - ${r.key} = ${r.value}${r.note ? ` (${r.note})` : ''}`);
    }
    for (const m of diff.assumptions.modified) {
      lines.push(
        `  ~ ${m.key}: ${m.oldValue}${m.oldNote ? ` (${m.oldNote})` : ''} -> ${m.newValue}${m.newNote ? ` (${m.newNote})` : ''}`,
      );
    }
    if (!diff.assumptions.changed) {
      lines.push(`  (${diff.assumptions.unchanged.length} unchanged)`);
    }
  }

  if (diff.invariants.changed || diff.invariants.unchanged.length > 0) {
    lines.push('');
    lines.push('Invariants:');
    formatClauseList(lines, 'contract invariants', diff.invariants);
  }

  lines.push('');
  lines.push('Methods:');
  for (const m of diff.methods) {
    const bytesStr =
      m.scriptBytes.old !== null && m.scriptBytes.new !== null
        ? `${m.scriptBytes.old}B -> ${m.scriptBytes.new}B (${signedDelta(m.scriptBytes.delta, 'B')})`
        : m.scriptBytes.new !== null
          ? `${m.scriptBytes.new}B`
          : `${m.scriptBytes.old}B`;
    const cuStr =
      m.cu.old !== null && m.cu.new !== null
        ? `${m.cu.old}cu -> ${m.cu.new}cu (${signedDelta(m.cu.delta, 'cu')})`
        : m.cu.new !== null
          ? `${m.cu.new}cu`
          : `${m.cu.old}cu`;
    lines.push(`  ${m.name} [${m.status}] ${bytesStr}, ${cuStr}`);
    if (m.leaf.changed) {
      lines.push(`    leaf: ${m.leaf.old ?? '(none)'} -> ${m.leaf.new ?? '(none)'}`);
    }
    if (m.args.changed) {
      lines.push(
        `    args: (${m.args.old.map(a => `${a.name}: ${a.type}`).join(', ')}) -> (${m.args.new.map(a => `${a.name}: ${a.type}`).join(', ')})`,
      );
    }
    formatClauseList(lines, 'in', m.inClauses, '    ');
    formatClauseList(lines, 'out', m.outClauses, '    ');
  }

  return lines.join('\n') + '\n';
}

export interface DiffCliIo {
  readText: (path: string) => string;
  writeStdout: (text: string) => void;
  binName?: string;
}

export function runDiffCli(args: readonly string[], io: DiffCliIo): void {
  const bin = io.binName ?? 'lotus-contract-compile';
  const usage = `usage: ${bin} diff <old.json> <new.json> [--json]`;
  if (args.includes('--help') || args.includes('-h')) {
    io.writeStdout(`${usage}\n`);
    return;
  }
  let jsonMode = false;
  const positional: string[] = [];
  for (const arg of args) {
    if (arg === '--json') {
      jsonMode = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option ${arg}; ${usage}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 2) {
    throw new Error(usage);
  }
  const [oldPath, newPath] = positional as [string, string];
  const oldArt = JSON.parse(io.readText(oldPath)) as unknown;
  const newArt = JSON.parse(io.readText(newPath)) as unknown;
  const diff = diffContractArtifacts(oldArt, newArt);
  io.writeStdout(jsonMode ? `${JSON.stringify(diff, null, 2)}\n` : formatContractDiff(diff));
}

