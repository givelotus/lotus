// Straight-line code generator for the stack machine. A program is a list of
// operations on value ids; values live on the main stack, are copied with
// PICK while still needed and moved with ROLL at their last use, so no
// cleanup is needed. Used to generate Keccak-f[1600], SHA-512 rounds, WOTS.
import { OP, num } from './asm.mjs';

export class Gen {
  constructor(initial) {
    this.stack = [...initial]; // value ids, bottom..top
    this.prog = [];
    this.next = 1_000_000;
  }
  fresh() { return this.next++; }
  // op: list of raw bytes emitted after operands; arity operands; one result
  op(bytes, inputs, resultCount = 1) {
    const outs = Array.from({ length: resultCount }, () => this.fresh());
    this.prog.push({ bytes, inputs, outs });
    return resultCount === 1 ? outs[0] : outs;
  }
  // Emit code. `keep` lists ids that must survive (in order, bottom..top).
  emit(keep) {
    const lastUse = new Map();
    this.prog.forEach((p, i) => p.inputs.forEach((v) => lastUse.set(v, i)));
    const keepSet = new Set(keep);
    const out = [];
    const st = [...this.stack];
    const bring = (v, consume) => {
      const idx = st.lastIndexOf(v);
      if (idx < 0) throw new Error(`value ${v} not on stack`);
      const d = st.length - 1 - idx;
      if (consume) {
        if (d === 0) { /* already on top */ }
        else if (d === 1) out.push(OP.SWAP);
        else if (d === 2) out.push(OP.ROT);
        else out.push(...num(d), OP.ROLL);
        st.splice(idx, 1);
      } else {
        if (d === 0) out.push(OP.DUP);
        else if (d === 1) out.push(OP.OVER);
        else out.push(...num(d), OP.PICK);
      }
      st.push(v);
    };
    this.prog.forEach((p, i) => {
      // operands in order; consume at last use unless kept
      const seen = new Map();
      p.inputs.forEach((v, k) => {
        const laterSame = p.inputs.slice(k + 1).includes(v);
        const consume = lastUse.get(v) === i && !keepSet.has(v) && !laterSame;
        bring(v, consume);
      });
      out.push(...p.bytes);
      st.splice(st.length - p.inputs.length, p.inputs.length);
      st.push(...p.outs);
    });
    // drop values that are neither kept nor used (initial values never used)
    for (let idx = st.length - 1; idx >= 0; idx--) {
      if (!keepSet.has(st[idx])) {
        const d = st.length - 1 - idx;
        if (d === 0) out.push(OP.DROP);
        else if (d === 1) out.push(OP.NIP);
        else out.push(...num(d), OP.ROLL, OP.DROP);
        st.splice(idx, 1);
      }
    }
    // reorder kept values to the requested order
    for (const v of keep) bring(v, true);
    if (st.join() !== keep.join()) throw new Error('reorder failed');
    return out;
  }
}
