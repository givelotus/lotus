import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
    publicDir: false,
    ssr: { noExternal: true },
    resolve: {
        alias: {
            '@givelotus/nakamoto/lotus-v2': resolve('../../sdk/typescript/nakamoto/src/lotus-v2.ts'),
            '@givelotus/nakamoto': resolve('../../sdk/typescript/nakamoto/src/index.ts'),
            '@givelotus/chronik': resolve('../../sdk/typescript/chronik/src/index.ts'),
            '@givelotus/lotus-wallet': resolve('../../sdk/typescript/lotus-wallet/src/index.ts'),
            '@givelotus/wallet-core': resolve('../../sdk/typescript/wallet-core/src/index.ts'),
            '@noble/hashes': resolve('node_modules/@noble/hashes/esm'),
            '@noble/curves': resolve('node_modules/@noble/curves/esm'),
        },
    },
    build: {
        ssr: 'scripts/citizens-test-funds-worker.mjs',
        outDir: 'dist-starter-funds',
        emptyOutDir: true,
        rollupOptions: { output: { entryFileNames: 'worker.mjs' } },
    },
});
