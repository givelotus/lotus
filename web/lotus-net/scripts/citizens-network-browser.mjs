// Regression test for the Citizens network switch: mainnet by default, the
// testnet kept, and a separate receiving address on each.
// Serves the output (.output/public) of
//   LOTUS_PUBLIC_BUILD=1 LOTUS_PUBLIC_CITIZENS=1 LOTUS_PUBLIC_WALLET=1 LOTUS_CITIZENS_API_ORIGIN= npm run generate
// and mocks the account API. The empty LOTUS_CITIZENS_API_ORIGIN makes the
// page call the origin it is served from, which is where the mocks are. Usage:
//   node scripts/citizens-network-browser.mjs [path-to-public-dir]
// Set PLAYWRIGHT_MODULE to override the playwright import path.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = process.argv[2] ?? join(here, '..', '.output', 'public')
const playwrightPath = process.env.PLAYWRIGHT_MODULE
  ?? join(here, '..', '..', '..', 'wallets', 'vase-web', 'node_modules', 'playwright', 'index.mjs')
const { chromium, webkit } = await import(pathToFileURL(playwrightPath).href)
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' }

const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '')
  let file = join(root, path)
  try { if ((await stat(file)).isDirectory()) file = join(file, 'index.html') } catch { /* fall through to 404 */ }
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body)
  } catch {
    res.writeHead(404).end('not found')
  }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

const email = 'network-fixture@example.test'
// The key hash of docs/lotus/addresses.md on each network.
const addresses = {
  mainnet: 'xpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsxn7e05rp',
  testnet: 'txpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlms9cnlnqw2',
}
const profiles = {
  mainnet: { id: 'lotus-mainnet', checkpoint: 'a'.repeat(64), addressHrp: 'xpi', network: 'main' },
  testnet: { id: 'lotus-testnet', checkpoint: 'b'.repeat(64), addressHrp: 'txpi', network: 'test' },
}

try {
  for (const [engine, type] of Object.entries({ chromium, webkit })) {
    const browser = await type.launch()
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
      const page = await context.newPage()
      // What the account service holds, and what it serves. `served` lets the
      // fixture stand in for a service that has no mainnet node yet.
      const saved = { mainnet: null, testnet: addresses.testnet }
      let served = ['mainnet', 'testnet']
      let answerForTestnetOnly = false
      const asked = []
      await page.route('**/api/member', route => route.fulfill({ json: { email, subscribed: false, canLinkWallet: true } }))
      await page.route('**/api/member/wallet-address**', async route => {
        const request = route.request()
        const network = new URL(request.url()).searchParams.get('network')
        asked.push(`${request.method()} ${network}`)
        // A service from before this change ignores the name and answers for the testnet.
        const answering = answerForTestnetOnly ? 'testnet' : network
        if (!served.includes(answering)) return route.fulfill({ status: 404, json: { error: 'This account service does not serve that Lotus network.' } })
        if (request.method() === 'PUT') {
          const body = request.postDataJSON()
          if (body.address !== null && !String(body.address).trim().toLowerCase().startsWith(profiles[answering].addressHrp + '1')) {
            return route.fulfill({ status: 400, json: { error: 'wrong network' } })
          }
          saved[answering] = body.address === null ? null : String(body.address).trim().toLowerCase()
        }
        return route.fulfill({ json: { email, profile: profiles[answering], address: saved[answering], scope: `${answering}-${saved[answering] ? 'set' : 'empty'}` } })
      })

      await page.goto(`${base}/citizens/#vase-address`)
      const panel = page.locator('section.wallet-link')
      const tab = name => panel.getByRole('tab', { name, exact: true })
      const explorer = page.locator('a[href^="https://explorer.lotus.net"]').first()

      // Mainnet first: nothing saved there, and the form asks for a mainnet address.
      await panel.getByLabel('Mainnet receiving address', { exact: true }).waitFor()
      assert.equal(await tab('Mainnet').getAttribute('aria-selected'), 'true', 'mainnet is the default network')
      assert.deepEqual(asked, ['GET mainnet'])
      assert.equal(await panel.getByText(addresses.testnet).count(), 0, 'the testnet address is not shown under mainnet')
      assert.equal(await explorer.getAttribute('href'), 'https://explorer.lotus.net/')
      assert.equal(await panel.getByRole('button', { name: 'Copy test payment request' }).count(), 0)

      // A testnet address is refused on mainnet, in words that name the network.
      await panel.getByLabel('Mainnet receiving address', { exact: true }).fill(addresses.testnet)
      await panel.getByRole('button', { name: 'Save receiving address' }).click()
      await panel.getByText('Paste the Mainnet receiving address shown in Vase. It starts with xpi1.').waitFor()
      assert.equal(saved.mainnet, null)
      await panel.getByLabel('Mainnet receiving address', { exact: true }).fill(addresses.mainnet)
      await panel.getByRole('button', { name: 'Save receiving address' }).click()
      await panel.getByText(addresses.mainnet).waitFor()
      assert.equal(saved.mainnet, addresses.mainnet)
      assert.equal(saved.testnet, addresses.testnet, 'saving on mainnet leaves the testnet address alone')
      assert.equal(await panel.getByRole('button', { name: 'Copy test payment request' }).count(), 0, 'no test-coin request on mainnet')

      // The testnet is one click away and still has the address saved before.
      await tab('Testnet').click()
      await panel.getByText(addresses.testnet).waitFor()
      assert.equal(await panel.getByText(addresses.mainnet).count(), 0)
      assert.equal(asked.at(-1), 'GET testnet')
      assert.equal(await explorer.getAttribute('href'), 'https://explorer.lotus.net/testnet/')
      assert.equal(await panel.getByRole('button', { name: 'Copy test payment request' }).count(), 1)

      // The choice is kept for the next visit, and going back is one click.
      await page.reload()
      await panel.getByText(addresses.testnet).waitFor()
      assert.equal(await tab('Testnet').getAttribute('aria-selected'), 'true', 'the chosen network is remembered')
      await tab('Mainnet').click()
      await panel.getByText(addresses.mainnet).waitFor()

      // A service that answers for another network than the one asked for
      // never has its address shown under the wrong name.
      answerForTestnetOnly = true
      await page.reload()
      await panel.getByText('Citizens cannot reach Mainnet right now. Try again later.').waitFor()
      assert.equal(await panel.getByText(addresses.testnet).count(), 0, 'a testnet address is never shown as the mainnet one')
      await tab('Testnet').click()
      await panel.getByText(addresses.testnet).waitFor()

      // A service with no mainnet node says so, and the testnet keeps working.
      answerForTestnetOnly = false
      served = ['testnet']
      await tab('Mainnet').click()
      await panel.getByText('Citizens cannot reach Mainnet right now. Try again later.').waitFor()
      await tab('Testnet').click()
      await panel.getByText(addresses.testnet).waitFor()

      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll on a phone')
      await context.close()
      console.log(`${engine} passed the Citizens network switch checks`)
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
