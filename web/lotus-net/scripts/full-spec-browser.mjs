import assert from 'node:assert/strict'
import { chromium, webkit } from '../../../wallets/vase-web/node_modules/playwright/index.mjs'

const origin = process.env.LOTUS_SITE_URL ?? 'http://127.0.0.1:4179'
const spec = '/developers/docs/lotus-v2/'
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    for (const width of [320, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } })
      try {
        assert.equal((await page.goto(origin))?.status(), 200)
        const hero = await page.locator('.hero-stage').boundingBox()
        const quote = await page.locator('.founder').boundingBox()
        assert.ok(hero && quote && Math.abs(hero.x - quote.x) <= 1 && Math.abs(hero.width - quote.width) <= 1)
        await page.getByRole('button', { name: 'Next quote' }).click()
        assert.match(await page.locator('.founder blockquote').innerText(), /centralized platforms/)
        const menu = page.getByRole('button', { name: 'Menu', exact: true })
        if (await menu.isVisible()) await menu.click()
        await page.getByRole('navigation', { name: 'Main', exact: true })
          .getByRole('link', { name: 'Developers', exact: true }).click()
        await page.waitForURL(origin + '/developers/')
        const overview = page.getByRole('navigation', { name: 'Developers sections' })
        assert.equal(await overview.getByRole('link', { name: 'Overview' }).getAttribute('aria-current'), 'page')
        assert.equal(await page.getByRole('link', { name: 'Protocol specs', exact: true }).count(), 0)
        await overview.getByRole('link', { name: 'Protocol specification' }).click()
        await page.waitForURL(origin + spec)
        assert.equal(await page.getByRole('navigation', { name: 'Developers sections' })
          .getByRole('link', { name: 'Protocol specification' }).getAttribute('aria-current'), 'page')
        assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'Lotus V2 protocol specification')
        if (width === 320) {
          await page.locator('.spec-mobile-outline summary').click()
        }
        await page.getByRole('navigation', { name: 'Specification chapters', exact: true })
          .getByRole('link', { name: /consensus specification/i }).click()
        assert.equal(new URL(page.url()).hash, '#chapter-consensus')
        await page.waitForFunction(() => document.querySelector('main').dataset.diagramsReady === 'true')
        const checks = await page.evaluate(() => {
          const ids = Array.from(document.querySelectorAll('[id]'), node => node.id)
          const links = Array.from(document.querySelectorAll('a[href^="#"]'), node => node.hash.slice(1))
          return {
            unique: ids.length === new Set(ids).size,
            complete: links.every(id => document.getElementById(id)),
            overflow: document.documentElement.scrollWidth > window.innerWidth,
            width: [window.innerWidth, document.body.scrollWidth, document.documentElement.scrollWidth],
            boundary: [...document.body.querySelectorAll('*')]
              .filter(node => {
                const rect = node.getBoundingClientRect()
                return Math.abs(rect.right - document.documentElement.scrollWidth) < 2
              })
              .slice(0, 8).map(node => [node.tagName, node.id, node.getAttribute('class'), getComputedStyle(node).position]),
            offenders: [...document.body.querySelectorAll('*')]
              .map(node => ({ node, right: node.getBoundingClientRect().right }))
              .filter(({ right }) => right > window.innerWidth + 1)
              .sort((a, b) => b.right - a.right)
              .slice(0, 8).map(({ node, right }) => ({
                tag: node.tagName,
                id: node.id,
                class: node.getAttribute('class'),
                parent: node.parentElement?.tagName,
                right: Math.round(right),
              })),
            crushedCells: [...document.querySelectorAll('.spec-chapter th, .spec-chapter td')]
              .filter(cell => /^[A-Za-z]{4,}/.test(cell.innerText.trim()) && cell.getBoundingClientRect().width < 36)
              .slice(0, 8)
              .map(cell => ({ text: cell.innerText.trim().slice(0, 20), width: Math.round(cell.getBoundingClientRect().width) })),
          }
        })
        assert.ok(checks.unique && checks.complete)
        assert.equal(checks.overflow, false, JSON.stringify(checks))
        assert.deepEqual(checks.crushedCells, [], JSON.stringify(checks.crushedCells))
        if (width === 320) {
          await page.evaluate(() => document.documentElement.style.fontSize = '200%')
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        }
        const pinned = await page.locator('#chapter-consensus').getByRole('link', { name: 'Open chapter separately' }).getAttribute('href')
        assert.equal((await page.request.get(origin + pinned)).status(), 200)
        await page.goto(origin + '/shop/')
        const marks = page.getByRole('list', { name: 'Merchandise' }).locator('img.product-mark')
        assert.equal(await marks.count(), 4)
        assert.ok(await marks.evaluateAll(images => images.every(image => image.complete && image.naturalWidth)))
        assert.equal((await page.goto(origin + '/gameplan/'))?.status(), 200)
        const gameplan = page.getByRole('main')
        const join = await gameplan.getByRole('link', { name: 'Join Lotusia', exact: true }).boundingBox()
        assert.ok(join && join.y + join.height <= 568)
        const stages = await gameplan.locator('.stages h3').evaluateAll(headings => headings.map(heading => heading.id))
        assert.deepEqual(stages.slice(0, 4), ['email-and-messaging', 'ads', 'sheaslist', 'xpi-auctions'])
        assert.match(await gameplan.locator('#ads + p').innerText(), /posting fee in XPI/)
        assert.match(await gameplan.locator('#membership + p').innerText(), /monthly subscriptions in USD/)
        for (const [label, href] of [
          ['Read Lotus Updates', '/updates/'], ['Explore Rapture', '/rapture/'],
          ['See what a payment looks like', '/learn/payment/'], ['Get test XPI', '/get-started/#get-xpi'],
          ['Find Lotus discussion and feedback channels', '/community/'],
        ]) assert.equal(await gameplan.getByRole('link', { name: label, exact: true }).getAttribute('href'), href)
        if (width === 320) {
          await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
          const history = await (await page.request.get(origin + '/history/')).text()
          for (const id of ['us-free-banking', 'stearns-company-scrip', 'worgl-stamped-money'])
            assert.ok(history.includes('id="' + id + '"'), 'Timeline includes ' + id)
        }
        console.log(engine.name(), width, 'home, spec, Shop, Gameplan and history checks passed')
      } finally {
        await page.close()
      }
    }
  } finally {
    await browser.close()
  }
}
