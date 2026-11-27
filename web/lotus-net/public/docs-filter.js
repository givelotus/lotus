const form = document.querySelector('form[role="search"]')
const query = form.querySelector('input')
const chapters = Array.from(document.querySelectorAll('#chapters li'))
const status = document.querySelector('[role="status"]')
const normalize = text => text.toLowerCase().replace(/[-‐‑–]/g, '')
form.hidden = false
form.addEventListener('submit', event => event.preventDefault())
query.addEventListener('input', () => {
  const words = normalize(query.value.trim()).split(/\s+/)
  let count = 0
  for (const chapter of chapters) {
    const text = normalize(chapter.textContent + ' ' + chapter.dataset.terms)
    chapter.hidden = !words.every(word => text.includes(word))
    if (!chapter.hidden) count++
  }
  status.textContent = count === 1 ? '1 matching chapter' : count + ' matching chapters'
})
