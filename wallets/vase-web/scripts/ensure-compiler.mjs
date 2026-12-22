import { existsSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const compilerDir = resolve(here, '../../../tools/lotus-compiler')
const callRuntime = resolve(compilerDir, 'dist/call-runtime.js')
const browserBundle = resolve(compilerDir, 'dist/browser.js')
const stdSourcesBundle = resolve(compilerDir, 'dist/std-sources.js')
const htlcSource = resolve(compilerDir, 'std/custody/htlc.lotus')

const stdFresh =
  existsSync(stdSourcesBundle) &&
  (!existsSync(htlcSource) || statSync(stdSourcesBundle).mtimeMs >= statSync(htlcSource).mtimeMs)

if (existsSync(callRuntime) && existsSync(browserBundle) && stdFresh) {
  process.exit(0)
}

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
if (!existsSync(resolve(compilerDir, 'node_modules'))) {
  execFileSync(npmCmd, ['install', '--no-package-lock', '--silent'], {
    cwd: compilerDir,
    stdio: 'inherit',
  })
}
execFileSync(npmCmd, ['run', 'build'], {
  cwd: compilerDir,
  stdio: 'inherit',
})
