export type LotusAddressKind = "address" | "payment-code";

export type LotusRpnOperator = "+" | "−" | "×" | "÷";

export interface LotusRpnState {
  stack: readonly bigint[];
  entry: string;
  replaceOnDigit?: boolean;
  liftOnDigit?: boolean;
  tape?: readonly string[];
  error?: string;
}

/**
 * Default overlay z-index above Quasar's 6000 dialog/menu layer so @lotus/ui
 * overlays work cleanly side-by-side inside Quasar host applications.
 */
export const LOTUS_QUASAR_SAFE_Z_INDEX = 6200;

/**
 * Generate CSS custom property overrides to lift @lotus/ui overlays
 * (dropdowns, dialogs, toasts, tooltips) above a host framework's z-index stack.
 */
export function createLotusOverlayZIndexVars(
  base = LOTUS_QUASAR_SAFE_Z_INDEX,
): Record<string, string> {
  const safeBase = Number.isFinite(base) ? Math.max(60, Math.trunc(base)) : LOTUS_QUASAR_SAFE_Z_INDEX;
  return {
    "--lotus-z-dropdown": String(safeBase - 50),
    "--lotus-z-modal": String(safeBase),
    "--lotus-z-toast": String(safeBase + 50),
    "--lotus-z-tooltip": String(safeBase + 100),
  };
}

/**
 * Extract only ASCII digits and clamp to the requested PIN length.
 */
export function normalizePinDigits(raw: string, length = 6): string {
  const clamped = Math.max(1, Math.trunc(length));
  return String(raw ?? "").replace(/\D+/g, "").slice(0, clamped);
}

/**
 * Infer whether a Lotus destination string is a reusable payment code
 * (e.g. BIP-47 `PM8T...` or `paycode:` URI) or a standard Lotus address (`xpi1...`).
 */
export function detectLotusAddressKind(value: string): LotusAddressKind {
  const trimmed = String(value ?? "").trim();
  if (
    /^PM8T[1-9A-HJ-NP-Za-km-z]{60,}$/.test(trimmed) ||
    /^(?:lotus-)?paycode:/i.test(trimmed)
  ) {
    return "payment-code";
  }
  return "address";
}

/**
 * Format an RPN calculator state into a single-line expression tape.
 */
export function formatLotusRpnTape(
  state?: Pick<LotusRpnState, "tape" | "entry" | "replaceOnDigit" | "liftOnDigit"> | null,
): string {
  if (!state) return "";
  const tape = Array.isArray(state.tape) ? state.tape : [];
  if (tape.length === 0) return "";
  if (state.replaceOnDigit || state.liftOnDigit) {
    return tape.join(" ");
  }
  return state.entry ? `${tape.join(" ")} ${state.entry}` : tape.join(" ");
}
