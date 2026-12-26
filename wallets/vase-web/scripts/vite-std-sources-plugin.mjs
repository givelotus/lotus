import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const VIRTUAL_ID = '@givelotus/compiler/std-sources';
const RESOLVED_ID = '\0lotus-compiler-std-sources';
const HTLC_SOURCE_PATH = fileURLToPath(
  new URL('../../../tools/lotus-compiler/std/custody/htlc.lotus', import.meta.url),
);

/**
 * Shared Vite virtual-module plugin exposing `@givelotus/compiler/std-sources`
 * directly from `tools/lotus-compiler/std/custody/htlc.lotus` (single source of truth).
 */
export function lotusStdSourcesPlugin() {
  return {
    name: 'lotus-compiler-std-sources',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID;
      return null;
    },
    load(id) {
      if (id !== RESOLVED_ID) return null;
      const htlcSource = readFileSync(HTLC_SOURCE_PATH, 'utf8');
      return `export const HTLC_CONTRACT_SOURCE = ${JSON.stringify(htlcSource)};\nexport const STD_CONTRACT_SOURCES = Object.freeze({ 'std/custody/htlc': HTLC_CONTRACT_SOURCE });\n`;
    },
  };
}
