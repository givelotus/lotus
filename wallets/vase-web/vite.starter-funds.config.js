import { defineConfig } from 'vite';

export default defineConfig({
    publicDir: false,
    ssr: { noExternal: true },
    build: {
        ssr: 'scripts/citizens-test-funds-worker.mjs',
        outDir: 'dist-starter-funds',
        emptyOutDir: true,
        rollupOptions: { output: { entryFileNames: 'worker.mjs' } },
    },
});
