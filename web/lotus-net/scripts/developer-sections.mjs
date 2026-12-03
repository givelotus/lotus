import sections from '../app/data/developer-sections.json' with { type: 'json' }

export function developerSections(current) {
  const links = sections.map(({ href, label }) =>
    `<a href="${href}"${href === current ? ' aria-current="page"' : ''}>${label}</a>`).join('')
  return `<nav class="developer-sections" aria-label="Developers sections">${links}</nav>`
}
