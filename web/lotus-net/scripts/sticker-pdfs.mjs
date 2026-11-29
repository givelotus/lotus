import { fileURLToPath } from 'node:url'
import { chromium } from '../../../wallets/vase-web/node_modules/playwright/index.mjs'

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:4178')
if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.href !== origin.origin + '/') {
  throw new Error('Supply a loopback Lotus site origin, such as http://127.0.0.1:4178.')
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  const response = await page.goto(new URL('/community/stickers/', origin).href)
  if (!response?.ok()) throw new Error('The printable sticker page is unavailable.')
  await page.emulateMedia({ media: 'print' })
  const stickers = page.getByRole('list', { name: 'Lotus wordmark stickers' }).getByRole('img')
  if (await stickers.count() !== 24) throw new Error('The print layout must contain 24 stickers.')
  await stickers.evaluateAll(images => Promise.all(images.map(image => image.decode())))

  for (const [format, filename] of [['Letter', 'letter'], ['A4', 'a4']]) {
    await page.pdf({
      path: fileURLToPath(new URL('../public/assets/lotus-stickers-' + filename + '.pdf', import.meta.url)),
      format,
      margin: { top: '0.5in', bottom: '0.5in', left: '0.5in', right: '0.5in' },
      scale: 1,
      displayHeaderFooter: false,
      printBackground: true,
      tagged: true,
    })
  }
} finally {
  await browser.close()
}
