import assert from 'node:assert/strict'
import { chromium, webkit } from '../../../wallets/vase-web/node_modules/playwright/index.mjs'
import { chapters, moneyHistory } from '../app/data/history.js'

const site = process.env.LOTUS_SITE_URL ?? 'http://127.0.0.1:4179'
const index = 6
const id = chapters[index].id
const later = chapters[index + 1].id
const departing = chapters[index - 1].id
const incoming = chapters[index + 2].id
const near = (a, b, tolerance = 1) => Math.abs(a - b) < tolerance

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(new URL('/history/', site).href)
    const stage = page.getByRole('complementary', { name: 'Scrolling chapter timeline' })
    const seek = fraction => page.evaluate(([id, later, fraction]) => {
      const from = document.getElementById(id).getBoundingClientRect().top
      const to = document.getElementById(later).getBoundingClientRect().top
      window.scrollBy({ top: from + (to - from) * fraction - innerHeight * .25, behavior: 'instant' })
    }, [id, later, fraction])
    const waitForDate = (target, y) => page.waitForFunction(([id, y]) => {
      const line = document.querySelector('[data-connector="' + id + '"]')
      return line && Math.abs(Number(line.getAttribute('y1')) - y) < .12
    }, [target, y])
    const scene = () => stage.evaluate(el => {
      const frame = el.querySelector('.stage-frame').getBoundingClientRect()
      return Object.fromEntries([...el.querySelectorAll('.stage-card')].map(card => {
        const id = card.dataset.stageChapter
        const line = el.querySelector('[data-connector="' + id + '"]')
        const tick = el.querySelector('[data-tick="' + id + '"]')
        const { left, top, width, height } = card.getBoundingClientRect()
        const isLeft = left < frame.left + frame.width / 2
        const tickBox = tick.getBoundingClientRect()
        const [lineStart, lineX, lineY] = ['y1', 'x2', 'y2'].map(key => Number(line.getAttribute(key)))
        return [id, { left, top, isLeft, opacity: Number(card.style.opacity), lineStart, lineX, lineY,
          edge: (left + (isLeft ? width : 0) - frame.left) * 100 / frame.width,
          middle: (top + height / 2 - frame.top) * 100 / frame.height,
          date: (tickBox.top + tickBox.height / 2 - frame.top) * 100 / frame.height,
          dateText: tick.textContent.trim() }]
      }))
    })

    const early = moneyHistory[0]
    await page.locator('#' + early.id).evaluate(el => {
      window.scrollBy({ top: el.getBoundingClientRect().top - innerHeight * .25, behavior: 'instant' })
    })
    await waitForDate(early.id, 50)
    assert.equal((await scene())[early.id].dateText, early.date)
    await page.waitForFunction(slug => {
      const selector = '.history-stage img[data-stage-art="artifact"][src$="/' + slug + '.webp"]'
      return [...document.querySelectorAll(selector)].some(img => img.complete && img.naturalWidth > 0)
    }, early.art.image)
    await seek(0)
    await waitForDate(id, 50)
    const present = await scene()
    const cards = Object.values(present)
    assert.equal(cards.length, 3)
    assert.deepEqual(new Set(cards.map(card => card.isLeft)), new Set([true, false]))
    for (const card of cards) {
      assert.equal(card.opacity, 1)
      assert.ok(near(card.lineStart, card.date, .3), 'Connector starts at its own date')
      assert.ok(near(card.lineX, card.edge, .3) && near(card.lineY, card.middle, .3), 'Connector ends at its own card')
    }
    assert.equal(present[id].dateText, chapters[index].date)
    assert.ok(cards.some(card => Math.abs(card.lineStart - card.lineY) > 6), 'Connectors can be diagonal')
    const card = target => stage.locator('[data-stage-chapter="' + target + '"]')
    const wire = target => stage.locator('[data-connector="' + target + '"]')
    const date = target => stage.locator('[data-tick="' + target + '"]')
    await card(departing).hover()
    assert.equal(await wire(departing).getAttribute('data-traced'), 'true')
    assert.equal(await date(departing).getAttribute('data-traced'), 'true')
    await card(id).hover()
    await card(departing).focus()
    assert.equal(await wire(departing).getAttribute('data-traced'), 'true')
    assert.equal(await card(departing).evaluate(link => document.getElementById(link.getAttribute('aria-describedby')).textContent.trim()),
      chapters[index - 1].date)
    // Keep the pointer over the departing card while focus moves to the current card.
    await card(departing).hover()
    await seek(.38)
    await waitForDate(id, 50 - .38 * 27)
    await page.waitForFunction(id => document.activeElement?.dataset.stageChapter === id, id)
    assert.equal(await wire(id).getAttribute('data-traced'), 'true')
    assert.equal(await date(id).getAttribute('data-traced'), 'true')
    const forward = await scene()
    assert.ok(near(forward[id].left, present[id].left) && near(forward[id].top, present[id].top), 'Reading position stays put')
    const departureDirection = present[departing].isLeft ? -1 : 1
    assert.ok((forward[departing].left - present[departing].left) * departureDirection > 10 && forward[departing].opacity < .5)
    await seek(.62)
    await waitForDate(id, 50 - .62 * 27)
    const arrived = await scene()
    assert.ok((arrived[incoming].left - present[departing].left) * departureDirection > 10 && arrived[incoming].opacity < .5)
    await seek(0)
    await waitForDate(id, 50)
    const reversed = await scene()
    assert.ok(near(reversed[departing].left, present[departing].left))
    assert.equal(await card(id).evaluate(link => link === document.activeElement), true)

    await card(id).evaluate(link => link.blur())
    await card(departing).hover()
    await seek(.62)
    await waitForDate(id, 50 - .62 * 27)
    await page.mouse.move(0, 0)
    await seek(0)
    await waitForDate(id, 50)
    assert.equal(await wire(departing).getAttribute('data-traced'), 'false', 'A returning card does not revive stale hover')

    const player = page.getByRole('group', { name: 'History playback' })
    const play = player.getByRole('button', { name: 'Play timeline' })
    await play.evaluate(el => el.click())
    await player.getByRole('button', { name: 'Pause', exact: true }).waitFor()
    await page.waitForFunction(id => Number(document.querySelector('[data-connector="' + id + '"]').getAttribute('y1')) < 47, id)
    await page.keyboard.press('Escape')
    await player.getByRole('button', { name: 'Resume' }).waitFor()

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await seek(.38)
    await waitForDate(id, 50 - .38 * 27)
    const reduced = await scene()
    assert.equal(reduced[departing].opacity, 1)
    assert.ok(near(reduced[departing].left, present[departing].left))
    const link = stage.getByRole('link', { name: chapters[index].title, exact: true })
    await link.focus()
    await page.keyboard.press('Enter')
    await page.waitForURL(url => url.hash === '#' + id)
    if (process.env.LOTUS_STAGE_SCREENSHOTS) {
      await page.evaluate(() => document.activeElement.blur())
      await seek(0)
      await stage.locator('[data-stage-chapter="' + id + '"][aria-current]').waitFor()
      await page.screenshot({ path: process.env.LOTUS_STAGE_SCREENSHOTS + '/' + engine.name() + '-desktop.png' })
    }
    await page.setViewportSize({ width: 375, height: 667 })
    await stage.waitFor({ state: 'hidden' })
    await page.locator('#' + id).evaluate(el => el.scrollIntoView())
    await page.evaluate(() => { document.documentElement.style.fontSize = '125%' })
    await page.getByRole('heading', { name: chapters[index].title, exact: true }).waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.deepEqual(errors, [])
    console.log('PASS', engine.name(), 'stationary cards, traceable dates, sourced artwork, keyboard focus during flight, autoplay, reverse and reduced motion')
  } finally {
    await browser.close()
  }
}
