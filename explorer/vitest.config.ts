import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// SPA unit and component tests. Node's built-in runner covers tests/*.test.mjs.
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: [
      { find: /^~~\//, replacement: here('./') },
      { find: /^~\//, replacement: here('./app/') },
      { find: /^@lotus-ui\//, replacement: here('../web/lotus-ui/') },
    ],
    // The shared layer has no node_modules of its own; resolve from Explorer's.
    dedupe: ['vue', 'reka-ui', 'vue-router'],
  },
  test: {
    environment: 'happy-dom',
    include: ['tests/spa/**/*.spec.ts'],
    setupFiles: ['tests/spa/setup.ts'],
    css: false,
  },
});
