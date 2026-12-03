const search = document.querySelector('#search')
if (search) {
  const form = search.querySelector('form')
  const query = form.querySelector('input')
  const results = search.querySelector('#search-results')
  const browse = document.querySelector('#browse-docs')
  const status = search.querySelector('[role="status"]')
  const normalize = text => text.toLowerCase().replace(/[-‐‑–]/g, '')
  const entries = Array.from(results.children, row => ({
    row,
    text: normalize(row.firstElementChild.textContent + ' ' + row.dataset.terms),
  }))

  function updateResults() {
    const phrase = normalize(query.value.trim())
    const words = phrase.split(/\s+/)
    let count = 0
    browse.hidden = Boolean(phrase)
    results.hidden = !phrase
    for (const { row, text } of entries) {
      const match = phrase && (words.every(word => text.includes(word)) || text.includes(phrase.replace(/^op_/, '')))
      if (match) count++
      row.hidden = !match || count > 30
    }
    status.textContent = !phrase ? '' : count === 0 ? 'No matches. Try a different term.' :
      count > 30 ? `Showing 30 of ${count} matches. Narrow your search to see more.` :
        `${count} ${count === 1 ? 'match' : 'matches'}`
  }

  search.hidden = false
  form.addEventListener('submit', event => event.preventDefault())
  query.addEventListener('input', updateResults)
  updateResults()
  if (location.hash === '#search') query.focus()
}
