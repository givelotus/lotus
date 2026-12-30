import { fileURLToPath } from 'node:url';
import { createServer, mergeConfig } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * The one way a test starts Vite. `node --test` runs the files side by side, and
 * a server that prebundles packages deletes and rewrites the package's shared
 * node_modules/.vite/deps while another file's server is using it. Prebundling
 * only speeds up page loads, so it stays off here. ESLint keeps tests from
 * importing Vite's own createServer.
 */
export function startVite(overrides = {}) {
  return createServer(mergeConfig({
    root,
    configFile: `${root}vite.live.config.js`,
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  }, overrides));
}
