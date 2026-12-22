/**
 * Shared deep-link URL builder & parser for all 3 Lotus ABM interactive labs.
 * Supports sharing specific presets, custom slider configurations, active tab,
 * Compare vs. Lotus state, and exact month snapshot (?m=360).
 */

export interface AbmShareQuery {
  preset?: string;
  tab?: string;
  month?: number;
  compareLotus?: boolean;
  overrides?: Record<string, number | boolean>;
}

export function buildAbmShareUrl(state: AbmShareQuery): string {
  if (typeof window === "undefined") return "";
  const url = new URL(window.location.href);
  const sp = new URLSearchParams();

  if (state.preset && state.preset !== "custom") {
    sp.set("preset", state.preset);
  }
  if (state.overrides) {
    for (const [k, v] of Object.entries(state.overrides)) {
      if (typeof v === "boolean") {
        sp.set(k, v ? "1" : "0");
      } else if (typeof v === "number" && Number.isFinite(v)) {
        sp.set(k, String(Math.round(v * 100) / 100));
      }
    }
  }
  if (state.tab) {
    sp.set("tab", state.tab);
  }
  if (state.compareLotus === false) {
    sp.set("compare", "0");
  }
  if (typeof state.month === "number" && state.month > 0) {
    sp.set("m", String(Math.round(state.month)));
  }

  const qs = sp.toString();
  url.search = qs ? `?${qs}` : "";
  return url.toString();
}

export function syncAbmUrlBar(state: AbmShareQuery): void {
  if (typeof window === "undefined") return;
  const next = buildAbmShareUrl(state);
  if (next && next !== window.location.href) {
    window.history.replaceState(window.history.state, "", next);
  }
}

export async function copyAbmShareUrl(state: AbmShareQuery): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const url = buildAbmShareUrl(state);
  syncAbmUrlBar(state);
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }
  try {
    const input = document.createElement("textarea");
    input.value = url;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(input);
    return ok;
  } catch {
    return false;
  }
}

export function readAbmQueryParams(): URLSearchParams | null {
  if (typeof window === "undefined") return null;
  const sp = new URLSearchParams(window.location.search);
  return sp.toString() ? sp : null;
}

export function parseQueryNumber(
  sp: URLSearchParams,
  key: string,
  min: number,
  max: number,
): number | null {
  const raw = sp.get(key);
  if (raw === null || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}
