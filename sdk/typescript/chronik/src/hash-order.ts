import { reverseHex32 } from "./types.ts";

export type ChronikCoreHashOrder = "native" | "reverse-native";

// The upstream client's binary decoder always returns display-order hex.
export const UPSTREAM_CORE_HASH_ORDER = "reverse-native";
// The node writes and reads every hash in digest order.
export const DEFAULT_CORE_HASH_ORDER: ChronikCoreHashOrder = "native";

export function convertCoreHashOrder(
  hash: string,
  from: ChronikCoreHashOrder,
  to: ChronikCoreHashOrder
): string {
  return from === to ? hash : reverseHex32(hash);
}
