import { readFile, writeFile } from 'node:fs/promises'
import MarkdownIt from 'markdown-it'
import index from '../writing/index.json' with { type: 'json' }

const md = new MarkdownIt({ html: false })
const essays = await Promise.all(index.map(async entry => {
  if (!/^[a-z0-9-]+$/.test(entry.slug)) throw new Error('Invalid writing slug: ' + entry.slug)
  const markdown = await readFile(new URL('../writing/' + entry.slug + '.md', import.meta.url), 'utf8')
  const publishedLabel = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' })
    .format(new Date(entry.published))
  return { ...entry, publishedLabel, html: md.render(markdown) }
}))
await writeFile(new URL('../app/data/writings.generated.json', import.meta.url), JSON.stringify(essays) + '\n')
