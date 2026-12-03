const content = document.getElementById('content')
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  const openDetails = [...document.querySelectorAll('details[open]')]
  if (!openDetails.length) return
  for (const details of openDetails) {
    const hadFocus = details.contains(document.activeElement)
    details.open = false
    if (hadFocus) details.querySelector('summary')?.focus()
  }
})
window.renderMathInElement?.(content, {
  delimiters: [
    { left: '$$', right: '$$', display: true },
    { left: '$', right: '$', display: false },
  ],
})

const diagrams = [...content.querySelectorAll('.mermaid')]
if (diagrams.length) {
  try {
    const { default: mermaid } = await import('https://cdn.jsdelivr.net/npm/mermaid@10.9.5/dist/mermaid.esm.min.mjs')
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' })
    for (const [index, diagram] of diagrams.entries()) {
      const source = diagram.textContent
      const mount = document.createElement('div')
      diagram.replaceChildren(mount)
      try {
        const { svg, bindFunctions } = await mermaid.render('lotus-spec-diagram-' + index, source, mount)
        diagram.innerHTML = svg
        bindFunctions?.(diagram)
      } catch {
        diagram.textContent = source
      }
    }
  } catch {
    // Keep the authored diagram text when the renderer cannot be loaded.
  } finally {
    content.dataset.diagramsReady = 'true'
  }
}
