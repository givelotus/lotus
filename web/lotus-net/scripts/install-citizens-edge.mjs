import { access, copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const force = process.argv.includes('--force')
const enabled = force || process.env.LOTUS_PUBLIC_CITIZENS === '1'

if (enabled) {
  const edgeDir = new URL('../edge/', import.meta.url)
  const outputDir = new URL('../.output/public/', import.meta.url)

  try {
    await access(outputDir)
  } catch {
    throw new Error(
      `Cannot stage Citizens edge worker: ${fileURLToPath(outputDir)} does not exist. Run "npm run generate" first.`,
    )
  }

  await copyFile(new URL('member-edge.mjs', edgeDir), new URL('_worker.js', outputDir))
  await copyFile(new URL('_routes.json', edgeDir), new URL('_routes.json', outputDir))
}
