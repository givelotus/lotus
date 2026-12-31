/** Lexer and recursive-descent parser for Lotus V2 contract modules. */
import type { Span } from './compiler.js';
import type { DiagnosticBag } from './diagnostics.js';
import { assertPortableName } from './names.js';
import {
  SUPPORTED_COMPILER_EDITIONS,
  SUPPORTED_OPTIMIZER_VERSIONS,
  editionAtLeast,
  isSupportedCompilerEdition,
  isSupportedOptimizerVersion,
  type CompilerEdition,
  type OptimizerVersion,
} from './optimizer.js';
import {
  MAX_METHODS,
  MAX_SOURCE,
  type ClauseDecl,
  type Contract,
  type DocMetadata,
  type EnumDecl,
  type Expr,
  type Helper,
  type HelperStmt,
  type ImportDecl,
  type InterfaceDecl,
  type InterfaceMethodSig,
  type InterfaceRef,
  type ViewDecl,
  type LanguageVersion,
  type Method,
  type Param,
  type Program,
  type StateDecl,
  type StateMode,
  type Stmt,
  type StructDecl,
  type StructFieldInit,
  type Token,
  type ValueType,
  type Visibility,
} from './ast.js';

function bindName(name: string, span: Span, bag: DiagnosticBag): void {
  try { assertPortableName(name); }
  catch (error) { bag.raise('E0115', (error as Error).message, span); }
}

const utf8 = new TextEncoder();

function utf8Length(text: string): number {
  return utf8.encode(text).length;
}

function spanAt(file: string, start: number, end: number): Span {
  return { start, end, file };
}

function cover(start: Span, end: Span): Span {
  return {
    start: start.start,
    end: end.end,
    ...(start.file !== undefined ? { file: start.file } : {}),
    ...(start.module !== undefined ? { module: start.module } : {}),
  };
}

export function lex(source: string, file: string, bag: DiagnosticBag): Token[] {
  const total = utf8Length(source);
  if (total > MAX_SOURCE) bag.raise('E0002', 'source exceeds 65536 UTF-8 bytes', spanAt(file, 0, total));
  const re = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|==|!=|>=|<=|\+=|-=|&&|\|\||::|\.\.|"(?:[^"\\\n]|\\["\\nrt])*"|[A-Za-z_][A-Za-z_0-9]*|[0-9]+|[<>{}()[\]:;,.!+*\-=/%&|^~@]/gy;
  const out: Token[] = [];
  // `start` is the UTF-8 offset of `pos`. It advances token by token: encoding the
  // whole prefix for every token would make lexing quadratic in the source length.
  let pos = 0, start = 0;
  while (pos < source.length) {
    re.lastIndex = pos;
    const m = re.exec(source);
    if (!m) {
      const cp = source.codePointAt(pos) ?? 0, width = cp > 0xffff ? 2 : 1;
      if (source.startsWith('/*', pos)) bag.raise('E0003', 'unterminated block comment', spanAt(file, start, total));
      if (source.startsWith('"', pos) || source.startsWith("'", pos)) bag.raise('E0004', 'unterminated string literal', spanAt(file, start, total));
      bag.raise('E0001', 'unsupported character', spanAt(file, start, start + utf8Length(source.slice(pos, pos + width))));
    }
    const end = start + utf8Length(m[0]);
    if (/^\/\/\/(?![/])/.test(m[0])) {
      out.push({ text: m[0].slice(3).replace(/\r$/, ''), span: spanAt(file, start, end), kind: 'doc' });
    } else if (!/^\s|^\/\/|^\/\*/.test(m[0])) {
      out.push({ text: m[0], span: spanAt(file, start, end) });
    }
    pos = re.lastIndex;
    start = end;
  }
  out.push({ text: '<eof>', span: spanAt(file, start, start) });
  return out;
}

export class Parser {
  private i = 0;
  private lastSpan: Span = { start: 0, end: 0 };
  private parsedEdition?: CompilerEdition;
  private readonly declaredEnums = new Set<string>();
  private readonly declaredStructs = new Set<string>();
  constructor(
    private readonly tokens: Token[],
    private readonly bag: DiagnosticBag,
    private readonly languageVersion: LanguageVersion = 0,
  ) {}

  private decodeString(raw: string): string {
    const inner = raw.slice(1, -1);
    return inner.replace(/\\(["\\nrt])/g, (_m, ch: string) => {
      switch (ch) {
        case '"': return '"';
        case '\\': return '\\';
        case 'n': return '\n';
        case 'r': return '\r';
        case 't': return '\t';
        default: return ch;
      }
    });
  }

  private collectDoc(): Token[] {
    const docs: Token[] = [];
    while (this.tokens[this.i]?.kind === 'doc') {
      docs.push(this.tokens[this.i++]!);
    }
    return docs;
  }
  private parseDoc(docs: Token[], declaredParams?: Param[], itemName?: string): DocMetadata | undefined {
    if (!docs.length) return undefined;
    const meta: DocMetadata = {};
    let hasAny = false;
    for (const tok of docs) {
      const line = tok.text.trim();
      if (!line.startsWith('@')) continue;
      const spaceIdx = line.search(/\s/);
      const tag = spaceIdx < 0 ? line : line.slice(0, spaceIdx);
      const rest = spaceIdx < 0 ? '' : line.slice(spaceIdx + 1).trim();
      if (tag === '@entity') {
        if (!rest) this.fatal('E0141', '@entity requires an identifier', tok.span);
        if (meta.entityId !== undefined) this.fatal('E0141', 'duplicate @entity annotation', tok.span);
        meta.entityId = rest;
        meta.entitySpan = tok.span;
        hasAny = true;
      } else if (tag === '@interface' || tag === '@id') {
        if (!rest) this.fatal('E0146', `${tag} requires a canonical interface identifier`, tok.span);
        if (meta.interfaceId !== undefined) this.fatal('E0146', `duplicate ${tag} annotation`, tok.span);
        meta.interfaceId = rest;
        meta.interfaceIdSpan = tok.span;
        hasAny = true;
      } else if (tag === '@supersedes') {
        if (!/^[0-9a-f]{64}$/.test(rest)) {
          this.fatal('E0142', '@supersedes must be a 64-character lowercase hex BranchRoot', tok.span);
        }
        meta.supersedes = rest;
        meta.supersedesSpan = tok.span;
        hasAny = true;
      } else if (tag === '@intent') {
        if (rest) {
          meta.intent = meta.intent ? `${meta.intent} ${rest}` : rest;
          hasAny = true;
        }
      } else if (tag === '@assumption') {
        const eqIdx = rest.indexOf('=');
        if (eqIdx < 0) {
          this.fatal('E0143', 'malformed @assumption; expected "@assumption key = value" or "@assumption key = value (note)"', tok.span);
        }
        const key = rest.slice(0, eqIdx).trim();
        const rhs = rest.slice(eqIdx + 1).trim();
        if (!key || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) || !rhs) {
          this.fatal('E0143', 'malformed @assumption; expected "@assumption key = value" or "@assumption key = value (note)"', tok.span);
        }
        const noteMatch = /^(.*?)\s*\(([^()]+)\)$/.exec(rhs);
        const value = noteMatch && noteMatch[1]!.trim() ? noteMatch[1]!.trim() : rhs;
        const note = noteMatch && noteMatch[1]!.trim() ? noteMatch[2]!.trim() : undefined;
        if (!meta.assumptions) meta.assumptions = [];
        if (meta.assumptions.length >= 32) {
          this.fatal('E0143', 'too many @assumption annotations (maximum 32)', tok.span);
        }
        meta.assumptions.push({ key, value, ...(note !== undefined ? { note } : {}), span: tok.span });
        hasAny = true;
      } else if (tag === '@notice') {
        if (rest) {
          meta.notice = meta.notice ? `${meta.notice} ${rest}` : rest;
          hasAny = true;
        }
      } else if (tag === '@param') {
        const m = /^([A-Za-z_][A-Za-z_0-9]*)\s+(.+)$/.exec(rest);
        if (!m) this.fatal('E0144', 'malformed @param; expected "@param <name> <description>"', tok.span);
        const pname = m[1]!;
        const pdesc = m[2]!.trim();
        if (declaredParams && !declaredParams.some(p => p.name === pname)) {
          this.fatal('E0144', `@param "${pname}" does not match any parameter${itemName ? ` of ${itemName}` : ''}`, tok.span);
        }
        if (!meta.params) meta.params = {};
        if (!meta.paramSpans) meta.paramSpans = {};
        meta.params[pname] = pdesc;
        meta.paramSpans[pname] = tok.span;
        hasAny = true;
      }
    }
    return hasAny ? meta : undefined;
  }
  private peek(ahead = 0): Token {
    let idx = this.i;
    let seen = 0;
    while (idx < this.tokens.length) {
      const t = this.tokens[idx]!;
      if (t.kind !== 'doc') {
        if (seen === ahead) return t;
        seen++;
      }
      idx++;
    }
    return this.tokens[this.tokens.length - 1]!;
  }
  private fatal(code: string, message: string, span?: Span): never { this.bag.raise(code, message, span); }
  private take(expected?: string): Token {
    while (this.tokens[this.i]?.kind === 'doc') this.i++;
    const t = this.tokens[this.i]!;
    if (expected && t.text !== expected) this.fatal('E0101', `expected ${expected}`, t.span);
    this.i++;
    this.lastSpan = t.span;
    return t;
  }
  private ident(): Token {
    const t = this.take();
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(t.text)) this.fatal('E0102', 'expected identifier', t.span);
    return t;
  }
  private type(): ValueType {
    const t = this.ident();
    if (t.text === 'Bytes') {
      this.take('('); const n = this.take(); this.take(')');
      if (!/^[0-9]+$/.test(n.text) || Number(n.text) < 1 || Number(n.text) > 8192) this.fatal('E0104', 'Bytes bound 1..8192', n.span);
      return `Bytes(${Number(n.text)})`;
    }
    if (t.text === 'String') {
      this.take('('); const n = this.take(); this.take(')');
      if (!/^[0-9]+$/.test(n.text) || Number(n.text) < 1 || Number(n.text) > 8192) this.fatal('E0104', 'String bound 1..8192', n.span);
      return `String(${Number(n.text)})`;
    }
    if (t.text === 'SmallMap') {
      this.take('<');
      const k = this.type();
      this.take(',');
      const v = this.type();
      this.take(',');
      const n = this.take();
      if (!/^[0-9]+$/.test(n.text) || Number(n.text) < 1 || Number(n.text) > 64) {
        this.fatal('E0104', 'SmallMap MAX_N bound must be 1..64', n.span);
      }
      this.take('>');
      return `SmallMap<${k}, ${v}, ${Number(n.text)}>`;
    }
    if (t.text === 'MerkleMap') {
      this.take('<');
      const k = this.type();
      this.take(',');
      const v = this.type();
      this.take('>');
      return `MerkleMap<${k}, ${v}>`;
    }
    if (['PublicKey', 'Signature', 'Bytes8', 'Bytes32', 'Int', 'Amount', 'TokenId', 'TxId', 'StateRoot', 'ChainId', 'SigHash', 'BranchRoot', 'Bool', 'MethodLeafHash', 'ContractRootHash'].includes(t.text)) {
      return t.text as ValueType;
    }
    if (this.declaredEnums.has(t.text) || this.declaredStructs.has(t.text)) {
      return t.text;
    }
    if (editionAtLeast(this.parsedEdition, '2026.4')) {
      return t.text;
    }
    this.fatal('E0103', `unsupported type ${t.text}`, t.span);
  }
  private params(close: string): Param[] {
    const out: Param[] = [];
    if (this.peek().text !== close) while (true) {
      const name = this.ident(); this.take(':'); const type = this.type();
      bindName(name.text, name.span, this.bag);
      if (out.some(x => x.name === name.text)) this.fatal('E0201', `duplicate parameter ${name.text}`, name.span);
      out.push({ name: name.text, type, span: name.span });
      if (this.peek().text !== ',') break;
      this.take(',');
    }
    this.take(close);
    return out;
  }
  /** Pratt `nud` (null denotation): prefix operators, grouping, literals, and primary names/calls. */
  private nud(depth: number, allowStructLit = true): Expr {
    const start = this.peek();
    if (start.text === '!' || start.text === '-' || start.text === '~') {
      this.take();
      const inner = this.expression(70, depth + 1, allowStructLit);
      return { kind: 'unary', value: start.text, right: inner, span: cover(start.span, inner.span) };
    }
    if (start.text === '(') {
      this.take();
      const inner = this.expression(0, depth + 1, true);
      const end = this.take(')');
      return { ...inner, span: cover(start.span, end.span) };
    }
    if (/^[0-9]+$/.test(start.text)) {
      this.take();
      return { kind: 'number', value: start.text, span: start.span };
    }
    if (start.text === 'true' || start.text === 'false') {
      this.take();
      return { kind: 'bool', value: start.text, span: start.span };
    }
    if (start.text.startsWith('"') && start.text.length >= 2 && start.text.endsWith('"')) {
      this.take();
      return { kind: 'string', value: this.decodeString(start.text), span: start.span };
    }
    const name = this.ident();
    let value = name.text;
    // Explicit generic static call: `SmallMap<K, V, MAX_N>.empty()` or `MerkleMap<K, V>.empty()`.
    if ((value === 'SmallMap' || value === 'MerkleMap') && this.peek().text === '<') {
      this.take('<');
      const k = this.type();
      this.take(',');
      const v = this.type();
      let typeName: ValueType;
      if (value === 'SmallMap') {
        this.take(',');
        const n = this.take();
        if (!/^[0-9]+$/.test(n.text) || Number(n.text) < 1 || Number(n.text) > 64) {
          this.fatal('E0104', 'SmallMap MAX_N bound must be 1..64', n.span);
        }
        this.take('>');
        typeName = `SmallMap<${k}, ${v}, ${Number(n.text)}>`;
      } else {
        this.take('>');
        typeName = `MerkleMap<${k}, ${v}>`;
      }
      this.take('.');
      const method = this.ident();
      this.take('(');
      const args: Expr[] = [];
      if (this.peek().text !== ')') while (true) {
        args.push(this.expression(0, depth + 1, true));
        if (this.peek().text !== ',') break;
        this.take(',');
      }
      const end = this.take(')');
      return { kind: 'call', value: `${value}.${method.text}`, typeName, args, span: cover(name.span, end.span) };
    }
    if (this.peek().text === '::') {
      // `alias::helper(...)`, `alias::Enum.Variant`, or a contract reference `alias::Contract` / `alias::Contract.method`.
      this.take('::');
      value += '::' + this.ident().text;
    }
    while (this.peek().text === '.') {
      this.take('.');
      value += '.' + this.ident().text;
    }
    if (
      allowStructLit &&
      !value.includes('.') &&
      this.peek().text === '{' &&
      (this.peek(1).text === '..' ||
        this.peek(2).text === ':' ||
        (this.declaredStructs.has(value) && this.peek(1).text === '}'))
    ) {
      this.take('{');
      let base: Expr | undefined;
      const fields: StructFieldInit[] = [];
      if (this.peek().text === '..') {
        this.take('..');
        base = this.expression(0, depth + 1, true);
        if (this.peek().text === ',') this.take(',');
      }
      while (this.peek().text !== '}') {
        const fname = this.ident();
        this.take(':');
        const fexpr = this.expression(0, depth + 1, true);
        fields.push({ name: fname.text, expr: fexpr, span: cover(fname.span, fexpr.span) });
        if (this.peek().text !== ',') break;
        this.take(',');
      }
      const end = this.take('}');
      return { kind: 'struct_lit', value, ...(base ? { base } : {}), fields, span: cover(name.span, end.span) };
    }
    if (this.peek().text === '(') {
      this.take('(');
      const args: Expr[] = [];
      if (this.peek().text !== ')') while (true) {
        args.push(this.expression(0, depth + 1, true));
        if (this.peek().text !== ',') break;
        this.take(',');
      }
      const end = this.take(')');
      return { kind: 'call', value, args, span: cover(name.span, end.span) };
    }
    return { kind: 'name', value, span: cover(name.span, this.lastSpan) };
  }

  /** Left binding power for Pratt `led` (infix and postfix tokens). */
  private ledBindingPower(token: string): number {
    switch (token) {
      case '||': return 10;
      case '&&': return 20;
      case '==': case '!=': return 30;
      case '<': case '>': case '<=': case '>=': return 40;
      case '|': return 44;
      case '^': return 46;
      case '&': return 48;
      case '+': case '-': return 50;
      case '*': case '/': case '%': return 60;
      case '[': case '.': return 80;
      default: return 0;
    }
  }

  /** Pratt `led` (left denotation): postfix indexing/member access and infix binary operators. */
  private led(left: Expr, bp: number, depth: number, allowStructLit = true): Expr {
    const op = this.take();
    if (op.text === '[') {
      const index = this.expression(0, depth + 1, true);
      const end = this.take(']');
      return { kind: 'index', left, right: index, span: cover(left.span, end.span) };
    }
    if (op.text === '.') {
      const field = this.ident();
      if (this.peek().text === '(') {
        this.take('(');
        const args: Expr[] = [];
        if (this.peek().text !== ')') while (true) {
          args.push(this.expression(0, depth + 1, true));
          if (this.peek().text !== ',') break;
          this.take(',');
        }
        const end = this.take(')');
        return { kind: 'member_call', left, value: field.text, args, span: cover(left.span, end.span) };
      }
      return { kind: 'member', left, value: field.text, span: cover(left.span, field.span) };
    }
    const right = this.expression(bp + 1, depth + 1, allowStructLit);
    return { kind: 'binary', value: op.text, left, right, span: cover(left.span, right.span) };
  }

  private expression(minBp = 0, depth = 0, allowStructLit = true): Expr {
    if (depth > 64) this.fatal('E0105', 'expression depth exceeded', this.peek().span);
    let left = this.nud(depth, allowStructLit);
    let steps = 0;
    while (true) {
      const bp = this.ledBindingPower(this.peek().text);
      if (bp === 0 || bp < minBp) break;
      if (++steps > 1024) this.fatal('E0105', 'expression depth exceeded', this.peek().span);
      left = this.led(left, bp, depth, allowStructLit);
    }
    return left;
  }
  private statements(depth = 0, vmLoops = 0, allLoops = 0): Stmt[] {
    if (depth > 16) this.fatal('E0106', 'control nesting depth exceeded', this.peek().span);
    this.take('{'); const out: Stmt[] = [];
    while (this.peek().text !== '}') {
      const start = this.take();
      if (start.text === 'require') {
        this.take('('); const expr = this.expression(); this.take(')'); const end = this.take(';');
        out.push({ kind: 'require', expr, span: cover(start.span, end.span) });
      } else if (start.text === 'if') {
        const expr = this.expression(0, 0, false); const then = this.statements(depth + 1, vmLoops, allLoops);
        const otherwise = this.peek().text === 'else' ? (this.take('else'), this.statements(depth + 1, vmLoops, allLoops)) : [];
        out.push({ kind: 'if', expr, then, otherwise, span: cover(start.span, this.lastSpan) });
      } else if (start.text === 'for' || start.text === '@') {
        let unroll = false;
        if (start.text === '@') {
          const attr = this.ident();
          if (attr.text !== 'unroll') this.fatal('E0111', `unsupported attribute @${attr.text}`, cover(start.span, attr.span));
          unroll = true;
          this.take('for');
        }
        if (!unroll && vmLoops >= 2) this.fatal('E0108', 'loop nesting exceeds two', start.span);
        if (this.peek().text === '(') {
          if (unroll) this.fatal('E0109', '@unroll is only supported on constant integer range for loops', start.span);
          this.take('(');
          const kVar = this.ident(); bindName(kVar.text, kVar.span, this.bag);
          this.take(',');
          const vVar = this.ident(); bindName(vVar.text, vVar.span, this.bag);
          if (kVar.text === vVar.text) this.fatal('E0201', `duplicate loop variable ${vVar.text}`, vVar.span);
          this.take(')');
          this.take('in');
          const mapExpr = this.expression(0, 0, false);
          const then = this.statements(depth + 1, vmLoops + 1, allLoops + 1);
          out.push({
            kind: 'for',
            variables: [{ name: kVar.text, span: kVar.span }, { name: vVar.text, span: vVar.span }],
            collection: 'map.entries',
            mapExpr,
            then,
            span: cover(start.span, this.lastSpan),
          });
        } else {
          const variable = this.ident();
          this.take('in');
          const colExpr = this.expression(0, 0, false);
          if (this.peek().text === '..') {
            this.take('..');
            const rangeEnd = this.expression(0, 0, false);
            let rangeMax: Expr | undefined;
            if (this.peek().text === 'max') {
              this.take('max');
              rangeMax = this.expression(0, 0, false);
            }
            bindName(variable.text, variable.span, this.bag);
            const then = this.statements(depth + 1, unroll ? vmLoops : vmLoops + 1, allLoops + 1);
            out.push({
              kind: 'for',
              variable: variable.text,
              nameSpan: variable.span,
              collection: 'range',
              rangeStart: colExpr,
              rangeEnd,
              ...(rangeMax ? { rangeMax } : {}),
              ...(unroll ? { unroll: true } : {}),
              then,
              span: cover(start.span, this.lastSpan),
            });
          } else if (colExpr.kind === 'name' && (colExpr.value === 'tx.inputs' || colExpr.value === 'tx.outputs')) {
            if (unroll) this.fatal('E0109', '@unroll is only supported on constant integer range for loops', start.span);
            const then = this.statements(depth + 1, vmLoops + 1, allLoops + 1);
            out.push({ kind: 'for', variable: variable.text, collection: colExpr.value, then, span: cover(start.span, this.lastSpan) });
          } else if (
            colExpr.kind === 'call' &&
            colExpr.value?.endsWith('.keys') &&
            (colExpr.args?.length ?? 0) === 0
          ) {
            if (unroll) this.fatal('E0109', '@unroll is only supported on constant integer range for loops', start.span);
            const recvName = colExpr.value.slice(0, -5);
            const mapExpr: Expr = { kind: 'name', value: recvName, span: colExpr.span };
            const then = this.statements(depth + 1, vmLoops + 1, allLoops + 1);
            out.push({ kind: 'for', variable: variable.text, collection: 'map.keys', mapExpr, then, span: cover(start.span, this.lastSpan) });
          } else if (
            colExpr.kind === 'member_call' &&
            colExpr.value === 'keys' &&
            colExpr.left &&
            (colExpr.args?.length ?? 0) === 0
          ) {
            if (unroll) this.fatal('E0109', '@unroll is only supported on constant integer range for loops', start.span);
            const then = this.statements(depth + 1, vmLoops + 1, allLoops + 1);
            out.push({ kind: 'for', variable: variable.text, collection: 'map.keys', mapExpr: colExpr.left, then, span: cover(start.span, this.lastSpan) });
          } else {
            this.fatal('E0109', `unsupported collection`, start.span);
          }
        }
      } else if (start.text === 'break') {
        if (allLoops === 0) this.fatal('E0124', 'break is only allowed inside a for loop', start.span);
        const end = this.take(';');
        out.push({ kind: 'break', span: cover(start.span, end.span) });
      } else if (start.text === 'continue') {
        if (allLoops === 0) this.fatal('E0124', 'continue is only allowed inside a for loop', start.span);
        const end = this.take(';');
        out.push({ kind: 'continue', span: cover(start.span, end.span) });
      } else if (start.text === 'let') {
        if (this.peek().text === '(') {
          this.take('(');
          const a = this.ident(); bindName(a.text, a.span, this.bag);
          this.take(',');
          const b = this.ident(); bindName(b.text, b.span, this.bag);
          if (a.text === b.text) this.fatal('E0201', `duplicate tuple binding ${b.text}`, b.span);
          this.take(')');
          this.take('=');
          const expr = this.expression();
          const end = this.take(';');
          out.push({ kind: 'let_tuple', variables: [{ name: a.text, span: a.span }, { name: b.text, span: b.span }], expr, span: cover(start.span, end.span) });
        } else {
          const name = this.ident(); bindName(name.text, name.span, this.bag);
          let type: ValueType | undefined;
          if (this.peek().text === ':') {
            this.take(':');
            type = this.type();
          }
          this.take('=');
          const expr = this.expression();
          const end = this.take(';');
          out.push({ kind: 'let', variable: name.text, nameSpan: name.span, ...(type ? { type } : {}), expr, span: cover(start.span, end.span) });
        }
      } else if (/^[A-Za-z_][A-Za-z_0-9]*$/.test(start.text)) {
        const op = this.take(); if (!['=', '+=', '-='].includes(op.text)) this.fatal('E0110', `unsupported assignment ${op.text}`, op.span);
        const expr = this.expression(); const end = this.take(';');
        out.push({ kind: 'assign', variable: start.text, assignOp: op.text as '=' | '+=' | '-=', expr, span: cover(start.span, end.span) });
      } else this.fatal('E0111', `unsupported statement ${start.text}`, start.span);
      if (out.length > 256) this.fatal('E0107', 'statement budget exceeded', start.span);
    }
    this.take('}'); return out;
  }
  /**
   * Helper statements. `for` is rejected: inlining it into a method loop would
   * nest past the consensus cap of two without a second loop implementation.
   * `return` is only the last statement of the function body, not of an `if`.
   */
  private helperBody(depth = 0, nested = false): HelperStmt[] {
    if (depth > 16) this.fatal('E0106', 'control nesting depth exceeded', this.peek().span);
    this.take('{'); const out: HelperStmt[] = [];
    while (this.peek().text !== '}') {
      if (out.at(-1)?.kind === 'return') this.fatal('E0123', 'statement after return', this.peek().span);
      const start = this.peek();
      if (start.text === 'let') {
        this.take();
        if (this.peek().text === '(') {
          this.take('(');
          const a = this.ident(); bindName(a.text, a.span, this.bag);
          this.take(',');
          const b = this.ident(); bindName(b.text, b.span, this.bag);
          if (a.text === b.text) this.fatal('E0201', `duplicate tuple binding ${b.text}`, b.span);
          this.take(')');
          this.take('=');
          const expr = this.expression(); const end = this.take(';');
          out.push({ kind: 'let_tuple', variables: [{ name: a.text, span: a.span }, { name: b.text, span: b.span }], expr, span: cover(start.span, end.span) });
        } else {
          const name = this.ident(); bindName(name.text, name.span, this.bag); this.take(':'); const type = this.type(); this.take('=');
          const expr = this.expression(); const end = this.take(';');
          out.push({ kind: 'let', name: name.text, type, expr, nameSpan: name.span, span: cover(start.span, end.span) });
        }
      } else if (start.text === 'require') {
        this.take(); this.take('('); const expr = this.expression(); this.take(')'); const end = this.take(';');
        out.push({ kind: 'require', expr, span: cover(start.span, end.span) });
      } else if (start.text === 'if') {
        this.take(); const expr = this.expression(0, 0, false); const then = this.helperBody(depth + 1, true);
        const otherwise = this.peek().text === 'else' ? (this.take('else'), this.helperBody(depth + 1, true)) : [];
        out.push({ kind: 'if', expr, then, otherwise, span: cover(start.span, this.lastSpan) });
      } else if (start.text === 'for' || start.text === '@') this.fatal('E0122', 'for is not allowed inside a helper', start.span);
      else if (start.text === 'break' || start.text === 'continue') this.fatal('E0124', `${start.text} is only allowed inside a for loop`, start.span);
      else if (start.text === 'return') {
        if (nested) this.fatal('E0123', 'return must be the final statement of the helper', start.span);
        this.take(); const expr = this.expression(); const end = this.take(';');
        out.push({ kind: 'return', expr, span: cover(start.span, end.span) });
      } else this.fatal('E0111', `unsupported statement ${this.take().text}`, start.span);
      if (out.length > 256) this.fatal('E0107', 'statement budget exceeded', start.span);
    }
    const end = this.take('}');
    if (!nested && out.at(-1)?.kind !== 'return') this.fatal('E0123', 'helper must end with return', end.span);
    return out;
  }
  private importDecl(start: Token): ImportDecl {
    const target = this.take();
    let targetText = target.text;
    if (targetText.startsWith('"')) {
      if (targetText.length < 2 || !targetText.endsWith('"')) this.fatal('E0004', 'unterminated string literal', target.span);
      targetText = targetText.slice(1, -1);
      if (!targetText) this.fatal('E0112', 'empty import path', target.span);
    } else if (targetText !== 'package' && !/^[A-Za-z_][A-Za-z_0-9]*$/.test(targetText)) {
      this.fatal('E0112', 'expected dependency alias, package, or quoted module path', target.span);
    }
    if (targetText !== 'package' && !targetText.includes('/')) bindName(targetText, target.span, this.bag);
    const path: string[] = []; let items: ImportDecl['items']; let pathEnd = target.span;
    while (this.peek().text === '::') {
      this.take('::');
      if (this.peek().text === '{') {
        this.take('{'); items = [];
        while (this.peek().text !== '}') {
          const name = this.ident(); bindName(name.text, name.span, this.bag); let local = name;
          if (this.peek().text === 'as') { this.take('as'); local = this.ident(); bindName(local.text, local.span, this.bag); }
          items.push({ name: name.text, local: local.text, span: cover(name.span, local.span) });
          if (this.peek().text !== ',') break; this.take(',');
        }
        this.take('}');
        if (!items.length) this.fatal('E0112', 'empty import list', start.span);
        break;
      }
      const segment = this.ident(); path.push(segment.text); pathEnd = segment.span;
    }
    if (!path.length) this.fatal('E0112', 'import requires a module path', start.span);
    let moduleAlias: ImportDecl['moduleAlias'];
    if (!items) {
      if (this.peek().text !== 'as') this.fatal('E0112', "import requires ::{names} or 'as alias'", this.peek().span);
      this.take('as'); const alias = this.ident(); bindName(alias.text, alias.span, this.bag); moduleAlias = { name: alias.text, span: alias.span };
    }
    const end = this.take(';');
    return {
      target: targetText, targetSpan: target.span, path, pathSpan: cover(target.span, pathEnd),
      span: cover(start.span, end.span), ...(items ? { items } : {}), ...(moduleAlias ? { moduleAlias } : {}),
    };
  }
  parse(requireContract = true): Program {
    const enums = new Map<string, EnumDecl>();
    const structs = new Map<string, StructDecl>();
    const states = new Map<string, StateDecl>();
    const interfaces = new Map<string, InterfaceDecl>();
    const helpers = new Map<string, Helper>(); const contracts = new Map<string, Contract>(); const imports: ImportDecl[] = [];
    let edition: CompilerEdition | undefined;
    let optimizerVersion: OptimizerVersion | undefined;
    while (this.peek().text !== '<eof>') {
      const topDocs = this.collectDoc();
      if (this.peek().text === '<eof>') break;
      let start = this.take();
      if (start.text === 'pragma') {
        if (imports.length || enums.size || structs.size || states.size || interfaces.size || helpers.size || contracts.size) this.fatal('E0135', 'pragma must precede imports and declarations', start.span);
        const key = this.ident();
        const raw = this.take();
        if (!raw.text.startsWith('"') || raw.text.length < 2 || !raw.text.endsWith('"')) {
          this.fatal('E0135', `pragma ${key.text} requires a quoted string value`, raw.span);
        }
        const value = raw.text.slice(1, -1);
        this.take(';');
        if (key.text === 'edition') {
          if (edition !== undefined) this.fatal('E0136', 'duplicate pragma edition', key.span);
          if (!isSupportedCompilerEdition(value)) {
            this.fatal('E0133', `unsupported compiler edition "${value}"; expected one of: ${SUPPORTED_COMPILER_EDITIONS.join(', ')}`, raw.span);
          }
          edition = value;
          this.parsedEdition = value;
        } else if (key.text === 'optimizer') {
          if (optimizerVersion !== undefined) this.fatal('E0136', 'duplicate pragma optimizer', key.span);
          if (!isSupportedOptimizerVersion(value)) {
            this.fatal('E0134', `unsupported optimizerVersion "${value}"; expected one of: ${SUPPORTED_OPTIMIZER_VERSIONS.join(', ')}`, raw.span);
          }
          optimizerVersion = value;
        } else {
          this.fatal('E0135', `unsupported pragma ${key.text}; expected edition or optimizer`, key.span);
        }
        continue;
      }
      if (start.text === 'import') {
        if (enums.size || structs.size || states.size || interfaces.size || helpers.size || contracts.size) this.fatal('E0113', 'import must precede declarations', start.span);
        imports.push(this.importDecl(start)); continue;
      }
      let visibility: Visibility = 'private';
      if (start.text === 'export' || start.text === 'package' || (this.languageVersion === 1 && start.text === 'private')) {
        visibility = start.text;
        if (!['enum', 'struct', 'state', 'interface', 'function', 'contract', 'token'].includes(this.peek().text)) this.fatal('E0114', `${start.text} applies only to an enum, struct, state, interface, function, contract or token`, start.span);
        const modifier = start; start = this.take(); start = { text: start.text, span: cover(modifier.span, start.span) };
      }
      if (start.text === 'enum') {
        const name = this.ident();
        bindName(name.text, name.span, this.bag);
        if (enums.has(name.text) || structs.has(name.text)) this.fatal('E0212', `duplicate enum ${name.text}`, name.span);
        this.take('{');
        const variants: { name: string; span: Span }[] = [];
        while (this.peek().text !== '}') {
          const v = this.ident();
          bindName(v.text, v.span, this.bag);
          if (variants.some(x => x.name === v.text)) this.fatal('E0201', `duplicate enum variant ${v.text}`, v.span);
          variants.push({ name: v.text, span: v.span });
          if (this.peek().text === ',') this.take(',');
          else break;
        }
        const end = this.take('}');
        if (!variants.length || variants.length > 256) this.fatal('E0107', 'enum declaration must have 1..256 variants', name.span);
        const doc = this.parseDoc(topDocs);
        enums.set(name.text, { name: name.text, variants, ...(doc ? { doc } : {}), span: cover(start.span, end.span), visibility });
        this.declaredEnums.add(name.text);
      } else if (start.text === 'struct') {
        const name = this.ident();
        bindName(name.text, name.span, this.bag);
        if (structs.has(name.text) || enums.has(name.text)) this.fatal('E0213', `duplicate struct ${name.text}`, name.span);
        this.take('{');
        const fields: Param[] = [];
        while (this.peek().text !== '}') {
          const fname = this.ident();
          bindName(fname.text, fname.span, this.bag);
          this.take(':');
          const ftype = this.type();
          if (fields.some(f => f.name === fname.text)) this.fatal('E0201', `duplicate struct field ${fname.text}`, fname.span);
          fields.push({ name: fname.text, type: ftype, span: fname.span });
          if (this.peek().text === ',') this.take(',');
          else break;
        }
        const end = this.take('}');
        if (!fields.length || fields.length > 64) this.fatal('E0107', 'struct declaration must have 1..64 fields', name.span);
        const doc = this.parseDoc(topDocs);
        structs.set(name.text, { name: name.text, fields, ...(doc ? { doc } : {}), span: cover(start.span, end.span), visibility });
        this.declaredStructs.add(name.text);
      } else if (start.text === 'state') {
        let mode: StateMode = 'separate';
        if ((this.peek().text === 'separate' || this.peek().text === 'inline') && this.peek(1).text !== '{') {
          mode = this.take().text as StateMode;
        }
        const name = this.ident();
        bindName(name.text, name.span, this.bag);
        if (states.has(name.text)) this.fatal('E0209', `duplicate state ${name.text}`, name.span);
        this.take('{');
        const fields: Param[] = [];
        while (this.peek().text !== '}') {
          const fname = this.ident(); bindName(fname.text, fname.span, this.bag);
          this.take(':');
          const ftype = this.type();
          if (fields.some(f => f.name === fname.text)) this.fatal('E0201', `duplicate state field ${fname.text}`, fname.span);
          fields.push({ name: fname.text, type: ftype, span: fname.span });
          if (this.peek().text === ',') this.take(',');
          else break;
        }
        const end = this.take('}');
        if (!fields.length || fields.length > 64) this.fatal('E0107', 'state declaration must have 1..64 fields', name.span);
        const doc = this.parseDoc(topDocs);
        states.set(name.text, { name: name.text, mode, fields, ...(doc ? { doc } : {}), span: cover(start.span, end.span), visibility });
      } else if (start.text === 'interface') {
        const ifaceDoc = this.parseDoc(topDocs);
        const name = this.ident();
        bindName(name.text, name.span, this.bag);
        if (interfaces.has(name.text)) this.fatal('E0210', `duplicate interface ${name.text}`, name.span);
        this.take('{');
        const methods: InterfaceMethodSig[] = [];
        while (this.peek().text !== '}') {
          const mStart = this.take();
          if (mStart.text !== 'function') this.fatal('E0101', 'expected function in interface declaration', mStart.span);
          const mName = this.ident();
          bindName(mName.text, mName.span, this.bag);
          this.take('(');
          let args: Param[] = [];
          let stateInlineParams = false;
          if (this.peek().text === 'state' && this.peek(1).text === 'inline' && this.peek(2).text === ')') {
            this.take('state');
            this.take('inline');
            this.take(')');
            stateInlineParams = true;
          } else {
            args = this.params(')');
          }
          const mEnd = this.take(';');
          if (methods.some(m => m.name.toLowerCase() === mName.text.toLowerCase())) {
            this.fatal('E0203', `duplicate interface method ${mName.text}`, mName.span);
          }
          methods.push({
            name: mName.text,
            params: args,
            ...(stateInlineParams ? { stateInlineParams: true as const } : {}),
            span: cover(mStart.span, mEnd.span),
          });
          if (methods.length > MAX_METHODS) this.fatal('E0117', 'more than 16 methods', mName.span);
        }
        const end = this.take('}');
        if (!methods.length) this.fatal('E0119', `empty interface ${name.text}`, name.span);
        interfaces.set(name.text, {
          name: name.text,
          ...(ifaceDoc?.interfaceId !== undefined ? { id: ifaceDoc.interfaceId } : {}),
          methods,
          ...(ifaceDoc ? { doc: ifaceDoc } : {}),
          span: cover(start.span, end.span),
          visibility,
        });
      } else if (start.text === 'function') {
        const name = this.ident(); this.take('('); const params = this.params(')'); this.take(':'); const result = this.type(); const body = this.helperBody();
        bindName(name.text, name.span, this.bag);
        if (helpers.has(name.text)) this.fatal('E0202', `duplicate helper ${name.text}`, name.span);
        const doc = this.parseDoc(topDocs, params, name.text);
        helpers.set(name.text, { name: name.text, params, result, body, ...(doc ? { doc } : {}), span: cover(start.span, this.lastSpan), visibility });
      } else if (start.text === 'contract' || start.text === 'token') {
        const contractDoc = this.parseDoc(topDocs);
        const name = this.ident(); bindName(name.text, name.span, this.bag); const params = this.peek().text === '<' ? (this.take('<'), this.params('>')) : [];
        const implementsList: InterfaceRef[] = [];
        if (this.peek().text === 'implements') {
          this.take('implements');
          while (true) {
            const first = this.ident();
            let refName = first.text;
            let refEnd = first.span;
            if (this.peek().text === '::') {
              this.take('::');
              const member = this.ident();
              refName += '::' + member.text;
              refEnd = member.span;
            }
            implementsList.push({ name: refName, span: cover(first.span, refEnd) });
            if (this.peek().text !== ',') break;
            this.take(',');
          }
        }
        this.take('{');
        const invariants: ClauseDecl[] = [];
        const methods: Method[] = [];
        const views: ViewDecl[] = [];
        while (this.peek().text !== '}') {
          const memberDocs = this.collectDoc();
          if (this.peek().text === '}') break;
          if (this.peek().text === 'invariant' && this.peek(1).text === '{') {
            const kw = this.take('invariant');
            const invBody = this.statements();
            if (!invBody.length) this.fatal('E0119', 'empty invariant block', kw.span);
            invariants.push({ enforcement: 'consensus', body: invBody, span: cover(kw.span, this.lastSpan) });
            continue;
          }
          if (this.peek().text === 'wallet' && this.peek(1).text === 'invariant' && this.peek(2).text === '{') {
            const kw = this.take('wallet');
            this.take('invariant');
            const invBody = this.statements();
            if (!invBody.length) this.fatal('E0119', 'empty wallet invariant block', kw.span);
            invariants.push({ enforcement: 'wallet', body: invBody, span: cover(kw.span, this.lastSpan) });
            continue;
          }
          // `view` is contextual: only `view NAME (` at member position, where
          // nothing else was accepted before, so no existing source changes meaning.
          if (this.peek().text === 'view' && this.peek(2).text === '(') {
            const kw = this.take('view');
            const vname = this.ident(); bindName(vname.text, vname.span, this.bag);
            this.take('('); const vparams = this.params(')'); this.take(':'); const vresult = this.type(); const vbody = this.helperBody();
            if (views.some(v => v.name.toLowerCase() === vname.text.toLowerCase())) this.fatal('E0203', `duplicate view ${vname.text}`, vname.span);
            views.push({ name: vname.text, params: vparams, result: vresult, body: vbody, span: cover(kw.span, this.lastSpan) });
            if (views.length > MAX_METHODS) this.fatal('E0117', 'more than 16 views', vname.span);
            continue;
          }
          const marker = this.take();
          const invocation = start.text === 'token' ? 'mint' as const : 'spend' as const;
          if (this.languageVersion === 1) {
            const expected = invocation === 'mint' ? 'mint' : 'entry';
            if (marker.text !== expected) this.fatal('E0130', `LC-1 ${start.text} methods require ${expected}; move utilities to a free helper`, marker.span);
          } else if (marker.text !== 'function') this.fatal('E0101', 'expected function (entry/mint requires languageVersion 1)', marker.span);
          const method = this.ident(); bindName(method.text, method.span, this.bag); this.take('('); const args = this.params(')');
          const inClauses: ClauseDecl[] = [];
          const outClauses: ClauseDecl[] = [];
          while (this.peek().text !== '{') {
            if (this.peek().text === 'in' && this.peek(1).text === '{') {
              const kw = this.take('in');
              const clauseBody = this.statements();
              if (!clauseBody.length) this.fatal('E0119', 'empty in clause', kw.span);
              inClauses.push({ enforcement: 'consensus', body: clauseBody, span: cover(kw.span, this.lastSpan) });
            } else if (this.peek().text === 'wallet' && this.peek(1).text === 'in' && this.peek(2).text === '{') {
              const kw = this.take('wallet');
              this.take('in');
              const clauseBody = this.statements();
              if (!clauseBody.length) this.fatal('E0119', 'empty wallet in clause', kw.span);
              inClauses.push({ enforcement: 'wallet', body: clauseBody, span: cover(kw.span, this.lastSpan) });
            } else if (this.peek().text === 'out' && this.peek(1).text === '{') {
              const kw = this.take('out');
              const clauseBody = this.statements();
              if (!clauseBody.length) this.fatal('E0119', 'empty out clause', kw.span);
              outClauses.push({ enforcement: 'consensus', body: clauseBody, span: cover(kw.span, this.lastSpan) });
            } else if (this.peek().text === 'wallet' && this.peek(1).text === 'out' && this.peek(2).text === '{') {
              const kw = this.take('wallet');
              this.take('out');
              const clauseBody = this.statements();
              if (!clauseBody.length) this.fatal('E0119', 'empty wallet out clause', kw.span);
              outClauses.push({ enforcement: 'wallet', body: clauseBody, span: cover(kw.span, this.lastSpan) });
            } else {
              break;
            }
          }
          const body = this.statements();
          while (
            (this.peek().text === 'out' && this.peek(1).text === '{') ||
            (this.peek().text === 'wallet' && this.peek(1).text === 'out' && this.peek(2).text === '{')
          ) {
            if (this.peek().text === 'out') {
              const kw = this.take('out');
              const clauseBody = this.statements();
              if (!clauseBody.length) this.fatal('E0119', 'empty out clause', kw.span);
              outClauses.push({ enforcement: 'consensus', body: clauseBody, span: cover(kw.span, this.lastSpan) });
            } else {
              const kw = this.take('wallet');
              this.take('out');
              const clauseBody = this.statements();
              if (!clauseBody.length) this.fatal('E0119', 'empty wallet out clause', kw.span);
              outClauses.push({ enforcement: 'wallet', body: clauseBody, span: cover(kw.span, this.lastSpan) });
            }
          }
          if (!body.length || methods.some(x => x.name.toLowerCase() === method.text.toLowerCase())) this.fatal('E0203', `empty or duplicate method ${method.text}`, method.span);
          if (start.text === 'token' && (args[0]?.type !== 'Amount')) this.fatal('E0118', `token method ${method.text} first parameter must be Amount`, args[0]?.span ?? method.span);
          const methodDoc = this.parseDoc(memberDocs, args, method.text);
          methods.push({
            ...(this.languageVersion === 1 ? { invocation } : {}),
            name: method.text,
            params: args,
            ...(inClauses.length ? { inClauses } : {}),
            ...(outClauses.length ? { outClauses } : {}),
            body,
            ...(methodDoc ? { doc: methodDoc } : {}),
            span: cover(method.span, this.lastSpan),
          });
          if (methods.length > MAX_METHODS) this.fatal('E0117', 'more than 16 methods', method.span);
        }
        const end = this.take('}'); if (!methods.length || contracts.has(name.text)) this.fatal('E0204', `empty or duplicate contract ${name.text}`, name.span);
        for (const v of views) {
          if (methods.some(m => m.name.toLowerCase() === v.name.toLowerCase())) this.fatal('E0203', `view ${v.name} has the name of a method`, v.span);
        }
        contracts.set(name.text, {
          name: name.text,
          kind: start.text as 'contract' | 'token',
          params,
          ...(implementsList.length ? { implements: implementsList } : {}),
          ...(invariants.length ? { invariants } : {}),
          methods,
          ...(views.length ? { views } : {}),
          ...(contractDoc ? { doc: contractDoc } : {}),
          span: cover(start.span, end.span),
          visibility,
        });
      } else this.fatal('E0101', 'expected contract or helper', start.span);
    }
    if (requireContract && !contracts.size) this.fatal('E0116', 'source has no contract', this.peek().span);
    return {
      ...(this.languageVersion === 1 ? { languageVersion: 1 as const } : {}),
      ...(edition !== undefined ? { edition } : {}),
      ...(optimizerVersion !== undefined ? { optimizerVersion } : {}),
      ...(enums.size > 0 ? { enums } : {}),
      ...(structs.size > 0 ? { structs } : {}),
      ...(states.size > 0 ? { states } : {}),
      ...(interfaces.size > 0 ? { interfaces } : {}),
      helpers,
      contracts,
      imports,
    };
  }
}
