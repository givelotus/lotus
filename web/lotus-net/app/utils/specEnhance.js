// Client-side behaviour of a specification page: math, SDK code tabs and the sidebar's
// current-section mark. Each function returns a cleanup function.

const katex = {
  css: { href: 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css', integrity: 'sha384-n8MVd4RsNIU0tAv4ct0nTaAbDJwPJzDEaqSD1odI+WdtXRGWt2kTvGFasHpSy3SV' },
  scripts: [
    { src: 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js', integrity: 'sha384-XjKyOOlGwcjNTAIQHIpgOno0Hl1YQqzUOEleOLALmuqehneUG+vnGctmUb0ZY0l8' },
    { src: 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js', integrity: 'sha384-+VBxd3r6XgURycqtZ117nYw44OOcIax56Z4dCRWbxyPt0Koah1uHoK0o4+/RRE05' },
  ],
}
export const katexStylesheet = { rel: 'stylesheet', crossorigin: 'anonymous', ...katex.css }

let katexLoading = null
function loadKatex() {
  if (window.renderMathInElement) return Promise.resolve()
  katexLoading ??= katex.scripts.reduce((ready, { src, integrity }) => ready.then(() => new Promise((resolve, reject) => {
    const script = document.createElement('script')
    Object.assign(script, { src, integrity, crossOrigin: 'anonymous', onload: resolve, onerror: reject })
    document.head.append(script)
  })), Promise.resolve())
  return katexLoading
}

export function renderMath(root) {
  if (!/\$/.test(root.textContent)) return () => {}
  let live = true
  loadKatex().then(() => {
    if (live) window.renderMathInElement(root, { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }] })
  }).catch(() => {})
  return () => { live = false }
}

export function enhanceSdkTabs(root) {
  const cleanups = []
  for (const group of root.querySelectorAll('[data-sdk-tabs]')) {
    const tabs = [...group.querySelectorAll('[role="tab"]')]
    const panels = [...group.querySelectorAll('[role="tabpanel"]')]
    if (!tabs.length || tabs.length !== panels.length) continue
    const activate = index => tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', i === index ? 'true' : 'false')
      tab.setAttribute('tabindex', i === index ? '0' : '-1')
      panels[i].hidden = i !== index
    })
    group.setAttribute('data-enhanced', 'true')
    activate(0)
    tabs.forEach((tab, index) => {
      const click = () => activate(index)
      const key = event => {
        const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key]
        if (next === undefined) return
        event.preventDefault()
        activate(next)
        tabs[next].focus()
      }
      tab.addEventListener('click', click)
      tab.addEventListener('keydown', key)
      cleanups.push(() => { tab.removeEventListener('click', click); tab.removeEventListener('keydown', key) })
    })
  }
  return () => cleanups.forEach(cleanup => cleanup())
}

// Marks the sidebar links of the section being read with aria-current="location".
export function scrollSpy(nav, article) {
  const links = {}
  for (const a of nav.querySelectorAll('a[href*="#"]')) {
    if (a.pathname !== location.pathname) continue
    const id = decodeURIComponent(a.hash.slice(1))
    ;(links[id] ??= []).push(a)
  }
  const heads = [...article.querySelectorAll('h2[id], h3[id]')].filter(h => links[h.id])
  if (!heads.length) return () => {}
  let on = []
  let queued = false
  const mark = () => {
    queued = false
    const line = window.innerHeight * 0.25
    let current = null
    for (const head of heads) {
      if (head.getBoundingClientRect().top <= line) current = head
      else break
    }
    const next = current ? links[current.id] : []
    if (next === on) return
    on.forEach(a => a.removeAttribute('aria-current'))
    on = next
    on.forEach(a => a.setAttribute('aria-current', 'location'))
  }
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(mark) } }
  addEventListener('scroll', queue, { passive: true })
  addEventListener('resize', queue)
  mark()
  return () => { removeEventListener('scroll', queue); removeEventListener('resize', queue) }
}
