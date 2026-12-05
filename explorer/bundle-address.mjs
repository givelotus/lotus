import { build } from 'esbuild';

await build({
  entryPoints: ['src/address-codec.ts'],
  outfile: 'dist/address-codec.js',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
});
