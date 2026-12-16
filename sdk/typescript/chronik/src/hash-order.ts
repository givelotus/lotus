import { reverseHex32 } from "./types.ts";

export type ChronikCoreHashOrder = "native" | "reverse-native";

// The upstream client's binary decoder always returns display-order hex.
export const UPSTREAM_CORE_HASH_ORDER = "reverse-native";
// Standalone hash text defaults to byte-reversed order (d77e93ddce+).
// Pass "native" for preview.7 nodes.
export const DEFAULT_CORE_HASH_ORDER: ChronikCoreHashOrder = "reverse-native";

export function convertCoreHashOrder(
  hash: string,
  from: ChronikCoreHashOrder,
  to: ChronikCoreHashOrder
): string {
  return from === to ? hash : reverseHex32(hash);
}
