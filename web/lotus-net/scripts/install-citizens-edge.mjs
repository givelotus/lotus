import { realpathSync } from 'node:fs'
import { access, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

function toPath(value) {
  return value instanceof URL ? fileURLToPath(value) : String(value)
}

export function shouldInstallCitizensEdge({ force = false, env = process.env } = {}) {
  return (
    force ||
    env.LOTUS_PUBLIC_CITIZENS === '1' ||
    (env.LOTUS_PUBLIC_BUILD === '1' && env.LOTUS_PUBLIC_CITIZENS !== '0')
  )
}

export async function installCitizensEdge({
  force = false,
  env = process.env,
  edgeDir = new URL('../edge/', import.meta.url),
  outputDir = new URL('../.output/public/', import.meta.url),
} = {}) {
  if (!shouldInstallCitizensEdge({ force, env })) {
    return false
  }

  const edgePath = toPath(edgeDir)
  const outputPath = toPath(outputDir)

  try {
    await access(outputPath)
  } catch {
    throw new Error(
      `Cannot stage Citizens edge worker: ${outputPath} does not exist. Run "npm run generate" first.`,
    )
  }

  await copyFile(join(edgePath, 'member-edge.mjs'), join(outputPath, '_worker.js'))
  await copyFile(join(edgePath, '_routes.json'), join(outputPath, '_routes.json'))
  return true
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isEntrypoint) {
  await installCitizensEdge({ force: process.argv.includes('--force'), env: process.env })
}
