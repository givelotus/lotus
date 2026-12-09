import { writeFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const cjsDir = resolve(__dirname, '..', 'dist', 'cjs')
mkdirSync(cjsDir, { recursive: true })
writeFileSync(resolve(cjsDir, 'package.json'), '{"type":"commonjs"}\n', 'utf8')
