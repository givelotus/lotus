import { readFile, writeFile } from 'node:fs/promises'
import MarkdownIt from 'markdown-it'
import index from '../guides/index.json' with { type: 'json' }

const md = new MarkdownIt({ html: false })
const guides = await Promise.all(index.map(async entry => {
  if (!/^[a-z0-9-]+$/.test(entry.slug)) throw new Error('Invalid guide slug: ' + entry.slug)
  const markdown = await readFile(new URL('../guides/' + entry.slug + '.md', import.meta.url), 'utf8')
  const updatedLabel = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' })
    .format(new Date(entry.updated))
  return { ...entry, updatedLabel, html: md.render(markdown) }
}))
await writeFile(new URL('../app/data/guides.generated.json', import.meta.url), JSON.stringify(guides) + '\n')
