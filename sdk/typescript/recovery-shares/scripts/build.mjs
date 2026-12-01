import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const compiler = new URL('../node_modules/typescript/bin/tsc', import.meta.url)
const root = new URL('..', import.meta.url)
for (const [format, moduleKind, resolution] of [
  ['esm', 'esnext', 'bundler'],
  ['cjs', 'commonjs', 'node'],
]) {
  execFileSync(process.execPath, [
    compiler.pathname, '--project', 'tsconfig.json', '--noEmit', 'false',
    '--module', moduleKind, '--moduleResolution', resolution,
    '--rootDir', 'src', '--outDir', 'dist/' + format,
    ...(format === 'esm' ? ['--declaration'] : []),
  ], { cwd: root, stdio: 'inherit' })
}
writeFileSync(new URL('dist/cjs/package.json', root), '{"type":"commonjs"}\n')
