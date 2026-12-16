/**
 * Edition 2026.4 type inspection, packed layout computation, and Artifact v2
 * `types` table helpers for String(N), unit enum, struct, SmallMap, and MerkleMap.
 */
import {
  isTaggedHashType,
  type ArtifactStructFieldLayout,
  type ArtifactTypeDescriptor,
  type EnumDecl,
  type Program,
  type StructDecl,
  type ValueType,
} from './ast.js';

export const MAX_ELEMENT_BYTES_2026_4 = 8192;
export const MAX_SMALL_MAP_ENTRIES = 64;
export const MAX_ENUM_VARIANTS = 256;

export type ParsedSmallMapType = {
  kind: 'small_map';
  keyType: ValueType;
  valueType: ValueType;
  maxEntries: number;
};

export type ParsedMerkleMapType = {
  kind: 'merkle_map';
  keyType: ValueType;
  valueType: ValueType;
};

export type PackedTypeLayout =
  | { kind: 'fixed'; size: number }
  | { kind: 'var'; maxSize: number };

export type StructLayout = {
  name: string;
  fixedSize: number;
  maxSize: number;
  fixedFields: { index: number; name: string; type: ValueType; offset: number; size: number }[];
  varFields: { index: number; name: string; type: ValueType; maxSize: number }[];
  fields: ArtifactStructFieldLayout[];
};

export function isStringType(t: ValueType): boolean {
  return /^String\([1-9][0-9]*\)$/.test(t);
}

export function stringBound(t: ValueType): number | undefined {
  const m = /^String\(([1-9][0-9]*)\)$/.exec(t);
  return m ? Number(m[1]) : undefined;
}

export function bytesBound(t: ValueType): number | undefined {
  const m = /^Bytes\(([1-9][0-9]*)\)$/.exec(t);
  return m ? Number(m[1]) : undefined;
}

/** Split top-level comma-separated generic arguments, respecting nested `<...>` and `(...)`. */
function splitGenericArgs(inner: string): string[] {
  const parts: string[] = [];
  let angle = 0;
  let paren = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === '<') angle++;
    else if (ch === '>') angle--;
    else if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === ',' && angle === 0 && paren === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(inner.slice(start).trim());
  return parts;
}

export function parseSmallMapType(t: ValueType): ParsedSmallMapType | undefined {
  if (!t.startsWith('SmallMap<') || !t.endsWith('>')) return undefined;
  const parts = splitGenericArgs(t.slice(9, -1));
  if (parts.length !== 3) return undefined;
  const [keyType, valueType, maxRaw] = parts;
  if (!keyType || !valueType || !maxRaw || !/^[1-9][0-9]*$/.test(maxRaw)) return undefined;
  const maxEntries = Number(maxRaw);
  if (maxEntries < 1 || maxEntries > MAX_SMALL_MAP_ENTRIES) return undefined;
  return { kind: 'small_map', keyType, valueType, maxEntries };
}

export function parseMerkleMapType(t: ValueType): ParsedMerkleMapType | undefined {
  if (!t.startsWith('MerkleMap<') || !t.endsWith('>')) return undefined;
  const parts = splitGenericArgs(t.slice(10, -1));
  if (parts.length !== 2) return undefined;
  const [keyType, valueType] = parts;
  if (!keyType || !valueType) return undefined;
  return { kind: 'merkle_map', keyType, valueType };
}

export function isSmallMapType(t: ValueType): boolean {
  return parseSmallMapType(t) !== undefined;
}

export function isMerkleMapType(t: ValueType): boolean {
  return parseMerkleMapType(t) !== undefined;
}

export function isSmallMapKeyType(t: ValueType): boolean {
  return (
    t === 'Bytes8' ||
    t === 'Bytes32' ||
    t === 'PublicKey' ||
    t === 'TokenId' ||
    t === 'Amount' ||
    isStringType(t) ||
    bytesBound(t) !== undefined
  );
}

export function isEdition20264Type(t: ValueType, enums?: ReadonlyMap<string, EnumDecl>, structs?: ReadonlyMap<string, StructDecl>): boolean {
  if (isStringType(t) || isSmallMapType(t) || isMerkleMapType(t)) return true;
  if (enums?.has(t) || structs?.has(t)) return true;
  return false;
}

export function isBuiltinTypeName(t: ValueType): boolean {
  if (
    t === 'PublicKey' || t === 'Signature' || t === 'Bytes8' || t === 'Bytes32' || t === 'Int' || t === 'Amount' ||
    t === 'TokenId' || t === 'TxId' || t === 'StateRoot' || t === 'ChainId' || t === 'SigHash' ||
    t === 'BranchRoot' || t === 'Bool' || t === 'MethodLeafHash' || t === 'ContractRootHash' ||
    t === 'InputIndex' || t === 'OutputIndex'
  ) {
    return true;
  }
  const b = bytesBound(t);
  if (b !== undefined && b >= 1 && b <= MAX_ELEMENT_BYTES_2026_4) return true;
  const s = stringBound(t);
  if (s !== undefined && s >= 1 && s <= MAX_ELEMENT_BYTES_2026_4) return true;
  return false;
}

export function packedTypeLayout(
  t: ValueType,
  enums?: ReadonlyMap<string, EnumDecl>,
  structs?: ReadonlyMap<string, StructDecl>,
  visiting: Set<string> = new Set(),
): PackedTypeLayout {
  if (t === 'Bool') return { kind: 'fixed', size: 1 };
  if (enums?.has(t)) return { kind: 'fixed', size: 1 };
  if (t === 'Int' || t === 'Amount') return { kind: 'fixed', size: 16 };
  if (t === 'Bytes8') return { kind: 'fixed', size: 8 };
  if (t === 'Bytes32' || t === 'PublicKey' || isTaggedHashType(t) || isMerkleMapType(t)) {
    return { kind: 'fixed', size: 32 };
  }
  if (t === 'Signature') return { kind: 'fixed', size: 64 };
  const sb = stringBound(t);
  if (sb !== undefined) return { kind: 'var', maxSize: sb };
  const bb = bytesBound(t);
  if (bb !== undefined) return { kind: 'var', maxSize: bb };
  const sm = parseSmallMapType(t);
  if (sm) {
    const kl = packedTypeLayout(sm.keyType, enums, structs, visiting);
    const vl = packedTypeLayout(sm.valueType, enums, structs, visiting);
    const kMax = kl.kind === 'fixed' ? kl.size : 2 + kl.maxSize;
    const vMax = vl.kind === 'fixed' ? vl.size : 2 + vl.maxSize;
    return { kind: 'var', maxSize: 1 + sm.maxEntries * (kMax + vMax) };
  }
  const st = structs?.get(t);
  if (st) {
    const sl = computeStructLayout(st, enums, structs, visiting);
    if (sl.varFields.length === 0) return { kind: 'fixed', size: sl.fixedSize };
    return { kind: 'var', maxSize: sl.maxSize };
  }
  throw new Error(`cannot compute packed layout for type ${t}`);
}

export function computeStructLayout(
  decl: StructDecl,
  enums?: ReadonlyMap<string, EnumDecl>,
  structs?: ReadonlyMap<string, StructDecl>,
  visiting: Set<string> = new Set(),
): StructLayout {
  if (visiting.has(decl.name)) {
    throw new Error(`recursive struct definition ${decl.name}`);
  }
  visiting.add(decl.name);
  try {
    const fixedFields: StructLayout['fixedFields'] = [];
    const varFields: StructLayout['varFields'] = [];
    const fields: ArtifactStructFieldLayout[] = [];
    let fixedOffset = 0;
    let varMaxTotal = 0;

    for (let i = 0; i < decl.fields.length; i++) {
      const f = decl.fields[i]!;
      const layout = packedTypeLayout(f.type, enums, structs, visiting);
      if (layout.kind === 'fixed') {
        fixedFields.push({ index: i, name: f.name, type: f.type, offset: fixedOffset, size: layout.size });
        fields.push({ name: f.name, type: f.type, section: 'fixed', offset: fixedOffset, size: layout.size });
        fixedOffset += layout.size;
      } else {
        varFields.push({ index: i, name: f.name, type: f.type, maxSize: layout.maxSize });
        fields.push({ name: f.name, type: f.type, section: 'var', maxSize: layout.maxSize });
        varMaxTotal += 2 + layout.maxSize;
      }
    }

    return {
      name: decl.name,
      fixedSize: fixedOffset,
      maxSize: fixedOffset + varMaxTotal,
      fixedFields,
      varFields,
      fields,
    };
  } finally {
    visiting.delete(decl.name);
  }
}

export function smallMapWorstCaseBytes(
  sm: ParsedSmallMapType,
  enums?: ReadonlyMap<string, EnumDecl>,
  structs?: ReadonlyMap<string, StructDecl>,
): number {
  const kl = packedTypeLayout(sm.keyType, enums, structs);
  const vl = packedTypeLayout(sm.valueType, enums, structs);
  const kMax = kl.kind === 'fixed' ? kl.size : 2 + kl.maxSize;
  const vMax = vl.kind === 'fixed' ? vl.size : 2 + vl.maxSize;
  return 1 + sm.maxEntries * (kMax + vMax);
}

/** Collect all Edition 2026.4 types referenced in a program (enums, structs, SmallMap, MerkleMap) for Artifact v2 `types`. */
export function buildArtifactTypesTable(program: Program): Record<string, ArtifactTypeDescriptor> | undefined {
  const entries = new Map<string, ArtifactTypeDescriptor>();

  const registerType = (t: ValueType): void => {
    const sm = parseSmallMapType(t);
    if (sm) {
      if (!entries.has(t)) {
        const maxSize = smallMapWorstCaseBytes(sm, program.enums, program.structs);
        entries.set(t, {
          kind: 'small_map',
          keyType: sm.keyType,
          valueType: sm.valueType,
          maxEntries: sm.maxEntries,
          maxSize,
        });
      }
      registerType(sm.keyType);
      registerType(sm.valueType);
      return;
    }
    const mm = parseMerkleMapType(t);
    if (mm) {
      if (!entries.has(t)) {
        entries.set(t, {
          kind: 'merkle_map',
          keyType: mm.keyType,
          valueType: mm.valueType,
        });
      }
      registerType(mm.keyType);
      registerType(mm.valueType);
      return;
    }
  };

  if (program.enums) {
    for (const [name, decl] of program.enums) {
      entries.set(name, { kind: 'enum', variants: decl.variants.map(v => v.name) });
    }
  }
  if (program.structs) {
    for (const [name, decl] of program.structs) {
      const layout = computeStructLayout(decl, program.enums, program.structs);
      entries.set(name, {
        kind: 'struct',
        fixedSize: layout.fixedSize,
        maxSize: layout.maxSize,
        fields: layout.fields,
      });
      for (const f of decl.fields) registerType(f.type);
    }
  }
  if (program.states) {
    for (const st of program.states.values()) {
      for (const f of st.fields) registerType(f.type);
    }
  }
  for (const h of program.helpers.values()) {
    for (const p of h.params) registerType(p.type);
    registerType(h.result);
    const scanHelperStmts = (stmts: readonly import('./ast.js').HelperStmt[]): void => {
      for (const s of stmts) {
        if (s.kind === 'let') registerType(s.type);
        else if (s.kind === 'if') { scanHelperStmts(s.then); scanHelperStmts(s.otherwise); }
      }
    };
    scanHelperStmts(h.body);
  }
  for (const c of program.contracts.values()) {
    for (const p of c.params) registerType(p.type);
    for (const m of c.methods) {
      for (const p of m.params) registerType(p.type);
      const scanStmts = (stmts: readonly import('./ast.js').Stmt[]): void => {
        for (const s of stmts) {
          if (s.kind === 'let' && s.type) registerType(s.type);
          else if (s.kind === 'if') { scanStmts(s.then ?? []); scanStmts(s.otherwise ?? []); }
          else if (s.kind === 'for') scanStmts(s.then ?? []);
        }
      };
      scanStmts(m.body);
      for (const cl of m.inClauses ?? []) scanStmts(cl.body);
      for (const cl of m.outClauses ?? []) scanStmts(cl.body);
    }
    for (const v of c.views ?? []) {
      for (const p of v.params) registerType(p.type);
      registerType(v.result);
    }
  }

  if (entries.size === 0) return undefined;
  const sorted: Record<string, ArtifactTypeDescriptor> = {};
  for (const key of [...entries.keys()].sort()) {
    sorted[key] = entries.get(key)!;
  }
  return sorted;
}
