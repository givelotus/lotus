/** Chain limits shared by modules that must stay free of the compiler's heavier imports. */

import type { CommitmentProfile } from './compiler.js';

/** C16a: MAX_MONEY = 2^62 atoms bounds every amount, native or token. */
export const MAX_MONEY = 1n << 62n;

export const MAX_TRANSACTION_BYTES = 33_554_432;

export const MAX_SCRIPT_BYTES = 10_000;
export const MAX_ARGUMENTS = 65_535;
export const MAX_VM_BYTES = 65_536;
export const MAX_STACK_ITEMS = 1000;

const OUTPUT_LIMITS = { branches: 4, paths: 6, bytes: 227 } as const;

export function outputPolicyLimits(profile: CommitmentProfile) {
  if (profile === 'reset') return OUTPUT_LIMITS;
  throw new Error('unsupported commitment profile');
}

export function checkTransactionWireSize(parts: readonly Uint8Array[]): void {
  if (parts.reduce((length, part) => length + part.length, 0) > MAX_TRANSACTION_BYTES) {
    throw new RangeError('transaction exceeds the maximum wire size');
  }
}
