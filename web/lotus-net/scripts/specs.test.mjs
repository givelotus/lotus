import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { after, test } from 'node:test'
import { buildRevision, checkAppLinks, checkLinks, renderSpecs, specPages, structure } from './specs.mjs'
import { publishFullSpec } from './full-spec.mjs'
import { checkEscaping } from './check-escaping.mjs'

const scratch = mkdtempSync(path.join(tmpdir(), 'lotus-specs-test-'))
after(() => rmSync(scratch, { recursive: true, force: true }))
const route = page => '/developers/specs/' + (page.slug ? page.slug + '/' : '')

test('every published page appears in the sidebar exactly once, with itself current', () => {
  const out = path.join(scratch, 'site')
  const { chapters } = renderSpecs({ out, revision: 'main' })
  assert.equal(chapters.length, specPages.length)
  assert.equal(new Set(specPages.map(route)).size, specPages.length)
  for (const page of specPages) {
    const html = readFileSync(path.join(out, route(page), 'index.html'), 'utf8')
    const side = html.match(/<aside class="spec-sidebar">([\s\S]*?)<\/aside>/)?.[1]
    assert.ok(side, `${route(page)} has a sidebar`)
    for (const other of specPages) {
      const links = side.split(`href="${route(other)}"`).length - 1
      assert.equal(links, 1, `${route(page)} links ${route(other)} once in its sidebar`)
    }
    assert.equal(side.match(/aria-current="page"/g)?.length, 1)
    assert.match(side, new RegExp(`href="${route(page)}" aria-current="page"`))
  }
  // The vector directory is published by spec-vectors.mjs, which this test does not run.
  mkdirSync(path.join(out, 'developers/specs/vectors'), { recursive: true })
  writeFileSync(path.join(out, 'developers/specs/vectors/index.json'), '{}')
  assert.ok(checkLinks(out, ['/developers/specs/']) >= specPages.length)
})

test('a published page missing from the tree fails the build', () => {
  const root = path.join(scratch, 'empty-tree')
  mkdirSync(path.join(root, 'docs/lotus'), { recursive: true })
  assert.throws(() => renderSpecs({ root, out: path.join(scratch, 'none'), revision: 'main' }), /missing from the tree: docs\/lotus\/README\.md/)
})

test('a link to a page or anchor that was not generated fails the check', () => {
  const out = path.join(scratch, 'links')
  mkdirSync(path.join(out, 'developers/specs/a'), { recursive: true })
  writeFileSync(path.join(out, 'developers/specs/a/index.html'), '<h2 id="here">x</h2><a href="#here">ok</a><a href="/developers/specs/a/#gone">bad</a><a href="/developers/specs/b/">bad</a>')
  assert.throws(() => checkLinks(out, ['/developers/specs/']), err =>
    /a\/#gone \(no such anchor\)/.test(err.message) && /specs\/b\/ \(no such page\)/.test(err.message) && !/#here/.test(err.message))
})

test('source links use the build commit, then git, then main', () => {
  const sha = 'a'.repeat(40)
  assert.equal(buildRevision({ BUILD_VCS_NUMBER: sha }), sha)
  assert.equal(buildRevision({ BUILD_VCS_NUMBER: 'not-a-sha' }, scratch), 'main')
  assert.match(buildRevision({}), /^(?:[0-9a-f]{40}|main)$/)
})

test('skipped heading levels and repeated anchors fail the build', () => {
  assert.throws(() => structure('<h1 id="t">T</h1><h3 id="a">A</h3>', 1, 'x.md'), /skips from h1 to h3/)
  assert.throws(() => structure('<h1 id="t">T</h1><h2 id="a">A</h2><h2 id="a">B</h2>', 1, 'x.md'), /duplicate anchor #a/)
  const { headings } = structure('<h1 id="t">T</h1><h2 id="a">A</h2><h3 id="b">B</h3><h2 id="c">C</h2>', 2, 'x.md')
  assert.deepEqual(headings.map(h => h.number), ['2.1', '2.1.1', '2.2'])
})

test('the stylesheet link carries the hash of the stylesheet it names', () => {
  const out = path.join(scratch, 'hashed')
  renderSpecs({ out, revision: 'main' })
  const html = readFileSync(path.join(out, 'developers/specs/index.html'), 'utf8')
  const css = readFileSync(new URL('../public/spec.css', import.meta.url))
  const hash = createHash('sha256').update(css).digest('hex').slice(0, 10)
  assert.match(html, new RegExp(`<link rel="stylesheet" href="/spec\\.css\\?v=${hash}">`))
})

test('a site page linking a specification page or anchor that was not generated fails the build', () => {
  const out = path.join(scratch, 'app-links')
  mkdirSync(path.join(out, 'developers/specs/a'), { recursive: true })
  writeFileSync(path.join(out, 'developers/specs/index.html'), '<h1 id="t">T</h1>')
  writeFileSync(path.join(out, 'developers/specs/a/index.html'), '<h2 id="here">x</h2>')
  const app = path.join(scratch, 'app')
  mkdirSync(path.join(app, 'pages'), { recursive: true })
  writeFileSync(path.join(app, 'pages/good.vue'), `<a href="/developers/specs/a/#here">ok</a>
<script setup>const specs = '/developers/specs/'</script><a :href="specs + 'a/'">ok</a><a :href="specs">ok</a>`)
  assert.equal(checkAppLinks(out, app), 3)
  writeFileSync(path.join(app, 'pages/bad.vue'), `<script setup>const specs = '/developers/specs/'</script>
<a :href="specs + 'gone/'">x</a><a href="/developers/specs/a/#missing">x</a>`)
  assert.throws(() => checkAppLinks(out, app), err =>
    /bad\.vue: \/developers\/specs\/gone\/ \(no such page\)/.test(err.message) && /a\/#missing \(no such anchor\)/.test(err.message) && !/good\.vue/.test(err.message))
})

test('a self-numbered page shows page and source numbers, in sentence case, with its citations linked', () => {
  const html = '<h1 id="t">T</h1>'
    + '<h2 id="v">§0 VERSION AND SCOPE</h2><p>Rounds are in §6.8; repairs in §7.3–7.5 and §5.4, §6.11. RFC 4648 §5 is not ours. <code>§9</code> stays.</p>'
    + '<h2 id="p">§6 POLLS AND FINAL VOTES</h2><h3 id="s">§6.8 Sizing</h3><h3 id="b">§6.11 Behind and apart</h3>'
    + '<h2 id="r">§7 RECOVERY OF <code>ssgetbody</code> BY ID</h2><h3 id="r3">§7.3 Body outcomes</h3><h3 id="r5">§7.5 FINAL-in waiting</h3>'
    + '<h2 id="e">§5 SETS</h2><h3 id="e4">§5.4 Epoch cut</h3><h2 id="refs">References</h2>'
  const { body, headings } = structure(html, 12, 'core.md')
  assert.deepEqual(headings.map(h => [h.number, h.title]), [
    ['12.0', 'Version and scope'], ['12.6', 'Polls and FINAL votes'], ['12.6.8', 'Sizing'], ['12.6.11', 'Behind and apart'],
    ['12.7', 'Recovery of ssgetbody by ID'], ['12.7.3', 'Body outcomes'], ['12.7.5', 'FINAL-in waiting'], ['12.5', 'Sets'], ['12.5.4', 'Epoch cut'], ['12.6', 'References']])
  assert.match(body, /<h2 id="v"><span class="secno">12\.0<\/span> Version and scope<\/h2>/)
  assert.ok(body.includes('Rounds are in §<a href="#s">12.6.8</a>;'))
  assert.ok(body.includes('repairs in §<a href="#r3">12.7.3</a>–<a href="#r5">12.7.5</a> and §<a href="#e4">12.5.4</a>, §<a href="#b">12.6.11</a>.'))
  assert.ok(body.includes('RFC 4648 §5 is not ours. <code>§9</code> stays.'))
  assert.throws(() => structure('<h1 id="t">T</h1><h2 id="a">1. A</h2><p>See §4.2.</p><h2 id="b">2. B</h2>', 3, 'x.md'), /§4\.2 names no section/)
})

test('an unnumbered page is numbered once, and a stray hand-written number is dropped', () => {
  const { body, headings } = structure('<h1 id="t">T</h1><h2 id="a">Alpha</h2><h3 id="b">1. Transport selection</h3><h2 id="c">A missing transaction</h2>', 4, 'y.md')
  assert.deepEqual(headings.map(h => [h.number, h.title]), [['4.1', 'Alpha'], ['4.1.1', 'Transport selection'], ['4.2', 'A missing transaction']])
  assert.match(body, /<h3 id="b"><span class="secno">4\.1\.1<\/span> Transport selection<\/h3>/)
})

test('no heading in the published specification shows two numbers', () => {
  const { chapters } = renderSpecs({ out: path.join(scratch, 'numbers'), revision: 'main' })
  for (const page of chapters) for (const heading of page.headings) assert.match(heading.number, new RegExp(`^${page.number}\\.\\d+(\\.\\d+)*$`), `${page.file}: ${heading.number}`)
  const twice = /^(?:§ ?)?(?:(?:\d+|[A-Z])(?:\.\d+)+\.?|\d+\.?)\s+/
  for (const page of chapters) {
    for (const heading of page.headings) assert.doesNotMatch(heading.title, twice, `${page.file}: ${heading.number} ${heading.title}`)
  }
})

test('heading text with &, <, a code span and a quote is escaped exactly once wherever it is shown', () => {
  const root = path.join(scratch, 'escape-tree')
  cpSync(new URL('../../../docs/lotus/', import.meta.url), path.join(root, 'docs/lotus'), { recursive: true })
  writeFileSync(path.join(root, 'docs/lotus/README.md'), '# Snowstorm™ fees & "limits" for x < y in `cu`\n\nIntro.\n\n## Snowstorm™ fees & "limits" for x < y in `cu`\n\nText.\n')
  const out = path.join(scratch, 'escape-site')
  const data = path.join(scratch, 'escape-data')
  const { chapters } = renderSpecs({ root, out, data, revision: 'main' })
  const plain = 'Snowstorm™ fees & "limits" for x < y in cu'
  const escaped = 'Snowstorm™ fees &amp; &quot;limits&quot; for x &lt; y in cu'
  const html = readFileSync(path.join(out, 'developers/specs/index.html'), 'utf8')
  assert.ok(html.includes(`<title>${escaped} · Lotus Developers</title>`), 'title')
  const side = html.match(/<aside class="spec-sidebar">([\s\S]*?)<\/aside>/)[1]
  const menu = html.match(/<details class="spec-menu">([\s\S]*?)<\/details>\n<div/)[1]
  for (const [where, nav] of [['sidebar', side], ['menu', menu]]) assert.ok(nav.includes(`<span class="secno">1.1</span> ${escaped}</a>`), where)
  assert.ok(html.includes('<code>cu</code></h2>'), 'the page body keeps the code span')
  assert.match(html, /<h2 id="snowstorm-fees--limits-for-x--y-in-cu-1">/, 'the anchor id stays ASCII')
  const navJson = JSON.parse(readFileSync(path.join(data, 'nav.json'), 'utf8'))
  assert.equal(navJson.groups[0].pages[0].headings[0].title, plain, 'nav.json holds plain text')
  assert.equal(JSON.parse(readFileSync(path.join(data, 'pages/index.json'), 'utf8')).title, plain, 'page data holds plain text')
  const escapeHtml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  publishFullSpec({ project: path.join(scratch, 'escape-reader'), revision: 'main', chapters, escape: escapeHtml })
  const reader = readFileSync(path.join(scratch, 'escape-reader/public/developers/docs/spec/index.html'), 'utf8')
  assert.ok(reader.includes(`>${escaped}</a></li>`), 'single-page reader contents')
  checkEscaping([out, data, path.join(scratch, 'escape-reader')], /\.(html|json)$/)
})

test('text escaped twice fails the build', () => {
  const dir = path.join(scratch, 'doubled')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'index.html'), '<a>Overview &amp;amp; Architecture</a>')
  assert.throws(() => checkEscaping(dir), /escaped twice/)
})
