#!/usr/bin/env node
/**
 * Generate TypeScript protobuf codecs from chronik.proto and lotus_index.proto
 * using protoc + ts-proto (targeting @bufbuild/protobuf/wire with native bigint).
 *
 * Usage:
 *   node scripts/gen-proto.mjs [--proto-dir <dir>] [--check]
 *
 * Default --proto-dir lookup order:
 *   1. $LOTUS_CHRONIK_PROTO_DIR
 *   2. ../../../daemon/lotusd/chronik/chronik-proto/proto (in-repo submodule)
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgRoot = resolve(__dirname, '..')
const outDir = resolve(pkgRoot, 'src', 'proto')
const manifestPath = resolve(outDir, 'proto-manifest.json')
const defaultProtoDir = resolve(
  pkgRoot,
  '..',
  '..',
  '..',
  'daemon',
  'lotusd',
  'chronik',
  'chronik-proto',
  'proto',
)

const args = process.argv.slice(2)
let checkMode = false
let protoDir = process.env.LOTUS_CHRONIK_PROTO_DIR || defaultProtoDir
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--check') {
    checkMode = true
  } else if (args[i] === '--proto-dir' && args[i + 1]) {
    protoDir = resolve(args[i + 1])
    i += 1
  }
}

const pluginPath = resolve(
  pkgRoot,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'protoc-gen-ts_proto.cmd' : 'protoc-gen-ts_proto',
)
if (!existsSync(pluginPath)) {
  console.error(`protoc-gen-ts_proto not found at ${pluginPath}. Run npm install first.`)
  process.exit(1)
}

const protoFiles = ['chronik.proto', 'lotus_index.proto'].filter(f =>
  existsSync(join(protoDir, f)),
)
if (protoFiles.length === 0) {
  console.error(`No proto files found in ${protoDir}`)
  process.exit(1)
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function generateInto(targetDir) {
  mkdirSync(targetDir, { recursive: true })
  const tsProtoOpts = [
    'forceLong=bigint',
    'esModuleInterop=true',
    'importSuffix=.js',
    'outputJsonMethods=false',
    'outputPartialMethods=false',
    'outputClientImpl=false',
    'useExactTypes=false',
  ].join(',')

  execFileSync(
    'protoc',
    [
      `--plugin=protoc-gen-ts_proto=${pluginPath}`,
      `--ts_proto_out=${targetDir}`,
      `--ts_proto_opt=${tsProtoOpts}`,
      `-I${protoDir}`,
      ...protoFiles.map(f => join(protoDir, f)),
    ],
    { stdio: 'inherit' },
  )

  const manifest = {
    files: Object.fromEntries(
      protoFiles.map(f => [f, sha256File(join(protoDir, f))]),
    ),
  }
  writeFileSync(
    join(targetDir, 'proto-manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  )
}

if (checkMode) {
  const tempDir = mkdtempSync(join(tmpdir(), 'chronik-proto-check-'))
  try {
    generateInto(tempDir)
    const generatedFiles = readdirSync(tempDir).sort()
    const existingFiles = existsSync(outDir)
      ? readdirSync(outDir)
          .filter(f => f.endsWith('.ts') || f === 'proto-manifest.json')
          .sort()
      : []

    if (JSON.stringify(generatedFiles) !== JSON.stringify(existingFiles)) {
      console.error(
        `Proto drift detected: file list mismatch.\nExpected: ${generatedFiles.join(', ')}\nActual:   ${existingFiles.join(', ')}`,
      )
      process.exit(1)
    }

    for (const file of generatedFiles) {
      const expected = readFileSync(join(tempDir, file), 'utf8')
      const actual = readFileSync(join(outDir, file), 'utf8')
      if (expected !== actual) {
        console.error(`Proto drift detected in src/proto/${file}. Run npm run proto:gen.`)
        process.exit(1)
      }
    }
    console.log(
      `Proto check passed (${protoFiles.join(', ')}): zero drift against ${protoDir}`,
    )
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
} else {
  generateInto(outDir)
  console.log(`Generated TypeScript codecs for ${protoFiles.join(', ')} into ${outDir}`)
}
