import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const publicDir = fileURLToPath(new URL('../public/', import.meta.url))

// The URL of a stylesheet or script in public/, with the first 10 hex digits of the
// file's sha256 as its version. Browsers and the CDN cache these files for hours, so the
// version changes exactly when the file does and a new page never pairs with an old file.
export function assetHref(href, dir = publicDir) {
  const bytes = readFileSync(path.join(dir, href.replace(/^\//, '')))
  return `${href}?v=${createHash('sha256').update(bytes).digest('hex').slice(0, 10)}`
}
