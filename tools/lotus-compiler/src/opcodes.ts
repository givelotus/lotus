/**
 * Canonical P03 VM opcode registry for Lotus V2, aligned with
 * `docs/lotus/tools/opcodes.json` and `daemon/lotusd/src/lotus_v2/vm.cpp`.
 *
 * Single source of truth for bytecode values, static stack effects, and
 * symbolic-optimizer eligibility.
 */

export type OpcodeGroup =
  | 'control'
  | 'stack'
  | 'bytes'
  | 'arithmetic'
  | 'cryptography'
  | 'transaction'
  | 'input'
  | 'output'
  | 'invocation_and_locks';

export type OpcodeSpec = {
  readonly byte: number;
  readonly group: OpcodeGroup;
  /** Number of stack items popped, or null if dynamic/control-dependent. */
  readonly pops: number | null;
  /** Number of stack items pushed, or null if dynamic/control-dependent. */
  readonly pushes: number | null;
  /** Net stack delta (`pushes - pops`), or null if dynamic/control-dependent. */
  readonly delta: number | null;
};

const op = (
  byte: number,
  group: OpcodeGroup,
  pops: number | null,
  pushes: number | null,
): OpcodeSpec => ({
  byte,
  group,
  pops,
  pushes,
  delta: pops !== null && pushes !== null ? pushes - pops : null,
});

export const P03_OPCODES = {
  // Control
  NOP: op(0x60, 'control', 0, 0),
  IF: op(0x61, 'control', 1, 0),
  NOTIF: op(0x62, 'control', 1, 0),
  ELSE: op(0x63, 'control', 0, 0),
  ENDIF: op(0x64, 'control', 0, 0),
  VERIFY: op(0x65, 'control', 1, 0),
  RETURN: op(0x66, 'control', 0, 0),
  ENUMERATE: op(0x69, 'control', 1, 1),
  ENDENUMERATE: op(0x6a, 'control', 0, 0),
  BREAK: op(0x6b, 'control', 1, 0),
  EMITLOG: op(0x6c, 'control', null, 0),
  COND_BREAK: op(0x6d, 'control', 2, 0),

  // Stack
  TOALTSTACK: op(0x70, 'stack', 1, 0),
  FROMALTSTACK: op(0x71, 'stack', 0, 1),
  '2DROP': op(0x72, 'stack', 2, 0),
  '2DUP': op(0x73, 'stack', 2, 4),
  '3DUP': op(0x74, 'stack', 3, 6),
  '2OVER': op(0x75, 'stack', 4, 6),
  '2ROT': op(0x76, 'stack', 6, 6),
  '2SWAP': op(0x77, 'stack', 4, 4),
  DEPTH: op(0x78, 'stack', 0, 1),
  DROP: op(0x79, 'stack', 1, 0),
  DUP: op(0x7a, 'stack', 1, 2),
  NIP: op(0x7b, 'stack', 2, 1),
  OVER: op(0x7c, 'stack', 2, 3),
  PICK: op(0x7d, 'stack', 1, 1),
  ROLL: op(0x7e, 'stack', 1, 0),
  ROT: op(0x7f, 'stack', 3, 3),
  SWAP: op(0x80, 'stack', 2, 2),
  TUCK: op(0x81, 'stack', 2, 3),

  // Read inputs (input kind 05)
  TXREADCOUNT: op(0x85, 'input', 0, 1),
  READCOIN: op(0x86, 'input', 2, 1),

  // Bytes & bitwise
  CAT: op(0x88, 'bytes', 2, 1),
  SPLIT: op(0x89, 'bytes', 2, 2),
  NUM2BIN: op(0x8a, 'bytes', 2, 1),
  BIN2NUM: op(0x8b, 'bytes', 1, 1),
  SIZE: op(0x8c, 'bytes', 1, 2),
  INVERT: op(0x8d, 'bytes', 1, 1),
  AND: op(0x8e, 'bytes', 2, 1),
  OR: op(0x8f, 'bytes', 2, 1),
  XOR: op(0x90, 'bytes', 2, 1),
  EQUAL: op(0x91, 'bytes', 2, 1),
  EQUALVERIFY: op(0x92, 'bytes', 2, 0),
  LESSSWAP: op(0x93, 'bytes', 2, 2),
  RAWLEFTBITSHIFT: op(0x94, 'bytes', 2, 1),
  SLICE: op(0x95, 'bytes', 3, 1),
  SPLICE: op(0x96, 'bytes', 4, 1),
  POPCOUNT: op(0x97, 'bytes', 1, 1),

  // Arithmetic
  '1ADD': op(0x98, 'arithmetic', 1, 1),
  '1SUB': op(0x99, 'arithmetic', 1, 1),
  NEGATE: op(0x9a, 'arithmetic', 1, 1),
  ABS: op(0x9b, 'arithmetic', 1, 1),
  NOT: op(0x9c, 'arithmetic', 1, 1),
  '0NOTEQUAL': op(0x9d, 'arithmetic', 1, 1),
  ADD: op(0x9e, 'arithmetic', 2, 1),
  SUB: op(0x9f, 'arithmetic', 2, 1),
  MUL: op(0xa0, 'arithmetic', 2, 1),
  DIV: op(0xa1, 'arithmetic', 2, 1),
  MOD: op(0xa2, 'arithmetic', 2, 1),
  MULPOW2: op(0xa3, 'arithmetic', 2, 1),
  BOOLAND: op(0xa4, 'arithmetic', 2, 1),
  BOOLOR: op(0xa5, 'arithmetic', 2, 1),
  NUMEQUAL: op(0xa6, 'arithmetic', 2, 1),
  NUMEQUALVERIFY: op(0xa7, 'arithmetic', 2, 0),
  NUMNOTEQUAL: op(0xa8, 'arithmetic', 2, 1),
  LESSTHAN: op(0xa9, 'arithmetic', 2, 1),
  GREATERTHAN: op(0xaa, 'arithmetic', 2, 1),
  LESSTHANOREQUAL: op(0xab, 'arithmetic', 2, 1),
  GREATERTHANOREQUAL: op(0xac, 'arithmetic', 2, 1),
  MIN: op(0xad, 'arithmetic', 2, 1),
  MAX: op(0xae, 'arithmetic', 2, 1),
  WITHIN: op(0xaf, 'arithmetic', 3, 1),
  ADDCARRY: op(0xb0, 'arithmetic', 3, 2),
  SUBCARRY: op(0xb1, 'arithmetic', 3, 2),
  MUL128_WIDE: op(0xb2, 'arithmetic', 2, 2),
  LOG: op(0xb3, 'arithmetic', 1, 1),
  SQRT: op(0xb4, 'arithmetic', 1, 1),
  MULMOD: op(0x83, 'arithmetic', 3, 1),
  MODEXP: op(0xf9, 'arithmetic', 3, 1),
  MODINV: op(0xfa, 'arithmetic', 2, 1),

  // Cryptography & state hashing
  WOTS_PK: op(0xb5, 'cryptography', 5, 1),
  TWEAK_MERKLE: op(0xb6, 'cryptography', 5, 1),
  KECCAK256: op(0xb7, 'cryptography', 1, 1),
  SHA256: op(0xb8, 'cryptography', 1, 1),
  HASH256: op(0xb9, 'cryptography', 1, 1),
  BLAKE3: op(0xba, 'cryptography', 1, 1),
  CHECKSIG: op(0xbb, 'cryptography', 2, 1),
  CHECKSIGVERIFY: op(0xbc, 'cryptography', 2, 0),
  CHECKDATASIG: op(0xbd, 'cryptography', 4, 1),
  LEAFHASH: op(0xbe, 'cryptography', 1, 1),
  NODEHASH: op(0xbf, 'cryptography', 2, 1),
  MERKLEROOT_SORTED: op(0xc0, 'cryptography', 3, 1),
  MERKLEROOT_INDEXED: op(0xc1, 'cryptography', 4, 1),
  SIGHASH: op(0xc2, 'cryptography', 1, 1),
  STATEHASH: op(0xc3, 'cryptography', null, 1),
  CHECKMULTISIG: op(0xc4, 'cryptography', null, 1),
  CHECKMULTISIGVERIFY: op(0xc5, 'cryptography', null, 0),
  CHECKDATASIGVERIFY: op(0xc6, 'cryptography', 4, 0),
  CHECKDATAMULTISIG: op(0xfd, 'cryptography', null, 1),
  CHECKDATAMULTISIGVERIFY: op(0xfe, 'cryptography', null, 0),
  SMT_ROOT: op(0xc7, 'cryptography', 4, 1),

  // Transaction introspection
  TXVERSION: op(0xc8, 'transaction', 0, 1),
  TXINPUTCOUNT: op(0xc9, 'transaction', 0, 1),
  TXOUTPUTCOUNT: op(0xca, 'transaction', 0, 1),
  TXMINTCOUNT: op(0xcb, 'transaction', 0, 1),
  TXLOCKTIME: op(0xcc, 'transaction', 0, 1),
  TXLOCKKIND: op(0xcd, 'transaction', 0, 1),
  TXID: op(0xce, 'transaction', 0, 1),
  CHAINID: op(0xcf, 'transaction', 0, 1),

  // Input introspection
  INPUTINDEX: op(0xd0, 'input', 0, 1),
  INPUTFLAGS: op(0xd1, 'input', 1, 1),
  OUTPOINTTXID: op(0xd2, 'input', 1, 1),
  OUTPOINTINDEX: op(0xd3, 'input', 1, 1),
  INPUTSEQUENCENUMBER: op(0xd4, 'input', 1, 1),
  INPUTPATHINDEX: op(0xd5, 'input', 1, 1),
  UTXOVALUE: op(0xd6, 'input', 1, 1),
  UTXOTOKENID: op(0xd7, 'input', 1, 1),
  UTXOBRANCHCOUNT: op(0xd8, 'input', 1, 1),
  UTXOBRANCH: op(0xd9, 'input', 2, 1),
  UTXOPATHCOUNT: op(0xda, 'input', 1, 1),
  UTXOPATH: op(0xdb, 'input', 2, 1),
  UTXOOUTPUT: op(0xdc, 'input', 1, 1),
  UTXOREQUIRESBRANCH: op(0xdd, 'input', 2, 1),
  UTXOFLAGS: op(0xde, 'input', 1, 1),
  INPUTWITNESSARG: op(0xdf, 'input', 3, 1),

  // Output introspection & enforcement
  OUTPUTFLAGS: op(0xe0, 'output', 1, 1),
  OUTPUTVALUE: op(0xe1, 'output', 1, 1),
  OUTPUTTOKENID: op(0xe2, 'output', 1, 1),
  OUTPUTBRANCHCOUNT: op(0xe3, 'output', 1, 1),
  OUTPUTBRANCH: op(0xe4, 'output', 2, 1),
  OUTPUTPATHCOUNT: op(0xe5, 'output', 1, 1),
  OUTPUTPATH: op(0xe6, 'output', 2, 1),
  OUTPUTRECORD: op(0xe7, 'output', 1, 1),
  OUTPUTREQUIRESBRANCH: op(0xe8, 'output', 2, 1),
  OUTPUTEXCLUSIVEBRANCH: op(0xe9, 'output', 2, 1),
  OUTPUTCONTINUESBRANCH: op(0xea, 'output', 2, 1),
  ENFORCEOUTPUT: op(0xeb, 'output', null, 0),
  TXTOKENBALANCE: op(0xec, 'output', 1, 2),
  STATEVERIFY: op(0xed, 'output', 1, 0),
  UTXOSTATEROOT: op(0xee, 'output', 1, 1),
  OUTPUTSTATEROOT: op(0xef, 'output', 1, 1),

  // Invocation & locks
  ACTIVEBYTECODE: op(0xf0, 'invocation_and_locks', 0, 1),
  INVOCATIONKIND: op(0xf1, 'invocation_and_locks', 0, 1),
  BRANCHROOT: op(0xf2, 'invocation_and_locks', 0, 1),
  CHECKLOCKTIMEVERIFY: op(0xf3, 'invocation_and_locks', 2, 0),
  CHECKSEQUENCEVERIFY: op(0xf4, 'invocation_and_locks', 2, 0),
  ACTIVEBRANCHINDEX: op(0xf5, 'invocation_and_locks', 0, 1),
  ACTIVEWITNESSINDEX: op(0xf6, 'invocation_and_locks', 0, 1),

  // BLS12-381: the count on top fixes how many operands are taken
  BLS_G1_MSM: op(0xf7, 'cryptography', null, 1),
  BLS_PAIRING_CHECK: op(0xf8, 'cryptography', null, 1),

  // BIP 363 (SHRINCS): sig msg ctx key N(mode)
  CHECKSHRINCS: op(0xfb, 'cryptography', 5, 1),
  CHECKSHRINCSVERIFY: op(0xfc, 'cryptography', 5, 0),
} as const satisfies Record<string, OpcodeSpec>;

export type P03OpcodeName = keyof typeof P03_OPCODES;

export function opcodeByte(name: P03OpcodeName): number {
  return P03_OPCODES[name].byte;
}

export function opcodeSpec(name: string): OpcodeSpec | undefined {
  return Object.hasOwn(P03_OPCODES, name) ? P03_OPCODES[name as P03OpcodeName] : undefined;
}
