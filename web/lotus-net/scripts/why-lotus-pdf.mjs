import { fileURLToPath } from 'node:url'
import { chromium } from '../../../wallets/vase-web/node_modules/playwright/index.mjs'

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  await page.goto(new URL('../presentations/why-lotus.html', import.meta.url).href)
  await page.evaluate(() => document.fonts.ready)
  await page.pdf({
    path: fileURLToPath(new URL('../public/why-lotus/why-lotus.pdf', import.meta.url)),
    preferCSSPageSize: true,
    printBackground: true,
    tagged: true,
  })
} finally {
  await browser.close()
}
