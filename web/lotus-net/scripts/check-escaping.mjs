import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Text escaped twice shows its entities to the reader ("&amp;" for "&"). No generated page may
// hold an escaped entity: `&amp;amp;`, `&amp;lt;`, `&amp;gt;`, `&amp;quot;` or `&amp;#`.
const doubled = /&amp;(?:amp|lt|gt|quot|apos|#)/

export function checkEscaping(dirs, extensions = /\.html$/) {
  const found = []
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(abs)
      else if (extensions.test(entry.name)) {
        const text = readFileSync(abs, 'utf8')
        const at = text.search(doubled)
        if (at >= 0) found.push(`${abs}: …${text.slice(Math.max(0, at - 40), at + 40)}…`)
      }
    }
  }
  for (const dir of [dirs].flat()) if (existsSync(dir)) walk(dir)
  if (found.length) throw new Error('Text escaped twice in generated pages:\n' + found.join('\n'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = fileURLToPath(new URL('../.output/public/', import.meta.url))
  checkEscaping(output)
  console.log('escaping: no text escaped twice in .output/public')
}
