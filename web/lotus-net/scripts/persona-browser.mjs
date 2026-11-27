import assert from 'node:assert/strict';
import { chromium, webkit } from '../../../wallets/vase-web/node_modules/playwright/index.mjs';

const site = process.env.LOTUS_SITE_URL ?? 'http://127.0.0.1:4179';
const browser = await (process.env.LOTUS_SITE_BROWSER === 'webkit' ? webkit : chromium).launch();

async function follow(page, name, path) {
  await page.getByRole('link', { name, exact: true }).first().click();
  await page.waitForURL(url => url.pathname + url.hash === path);
}

async function answer(page, question, region, evidence) {
  await region.waitFor({ state: 'visible' });
  const text = (await region.innerText()).replace(/\s+/g, ' ').trim();
  for (const clue of evidence) assert.match(text, clue, question);
  console.log(JSON.stringify({ question, evidence: text.slice(0, 500), page: new URL(page.url()).pathname }));
}

const personas = [
  {
    name: 'First-time payer on a phone', width: 320, height: 568,
    async visit(page) {
      await answer(page, 'Why would I use Lotus?', page.locator('.hero-text'), [
        /pay someone directly/i, /keep money in your own wallet/i, /no purchase needed/i,
      ]);
      const primary = await page.getByRole('link', { name: 'Open the Vase practice wallet', exact: true }).boundingBox();
      assert.ok(primary && primary.y + primary.height <= 568, 'Practice action should fit on the first phone screen');
      await follow(page, 'See how to send and receive', '/get-started/');
      await answer(page, 'What can I try now? Is this real money?', page.getByRole('main'), [
        /25 simulated XPI/i, /review payment/i, /check what the recipient gets/i,
      ]);
      await page.getByRole('link', { name: 'Open the Vase practice wallet', exact: true }).click();
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByRole('button', { name: 'Use example payment', exact: true }).click();
      await page.getByRole('button', { name: 'Review payment', exact: true }).click();
      await answer(page, 'Can I see the fee and total before deciding?', page.locator('.payment-details'), [/Fee.*0\.287 XPI/, /Total debit.*1\.287 XPI/]);
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('heading', { name: 'Your balance' }).waitFor();
      assert.match(await page.locator('.balance').innerText(), /25\.00 XPI/);
    },
  },
  {
    name: 'Keyboard visitor looking for a way to get XPI', width: 390,
    async visit(page) {
      const skip = page.getByRole('link', { name: 'Skip to content' });
      // WebKit follows the OS setting for whether Tab visits links.
      await skip.focus();
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Skip to content');
      await page.keyboard.press('Enter');
      await page.waitForURL(url => url.hash === '#content');
      await follow(page, 'How to get XPI', '/get-started/#get-xpi');
      await answer(page, 'Can I buy XPI, and what can I safely share?', page.getByRole('main'), [
        /share the receiving address or its QR code/i, /recovery words stay with you/i,
        /haven’t verified a service where you can buy XPI/i,
      ]);
    },
  },
  {
    name: 'Skeptical reader following the receipt', width: 390,
    async visit(page) {
      await follow(page, 'Follow this payment', '/learn/payment/');
      await answer(page, 'What actually happened, and where?', page.getByRole('main'), [
        /1\.234567 test XPI/, /0\.000287 test XPI/, /block 206/, /private test network/, /finality as unknown/,
      ]);
      const receipt = await page.getByRole('link', { name: /recorded wallet and explorer data/ }).getAttribute('href');
      const response = await page.request.get(new URL(receipt, page.url()).href);
      assert.ok(response.ok());
      const { wallet, explorer } = await response.json();
      assert.equal(wallet.txid, explorer.txid);
      assert.equal(wallet.blockHeight, Number(explorer.location.height));
    },
  },
  {
    name: 'Curious neighbor asking what makes Lotus worth using', width: 390,
    async visit(page) {
      await follow(page, 'See how Lotus could catch on', '/why-lotus/#how-lotus-grows');
      const section = page.getByRole('region', { name: 'Money works when people agree to take it' });
      await answer(page, 'How can people make Lotus useful by choosing it together?', section, [
        /giving Lotus to people with little money to spare/,
        /someone new to pay or be paid by/, /employers and shops have a reason to join them/,
        /can still rise or fall as supply and demand change/,
      ]);
      const deck = page.getByRole('link', { name: 'Download Why Lotus? (PDF, seven slides)' });
      const pdf = await page.request.get(new URL(await deck.getAttribute('href'), page.url()).href);
      assert.ok(pdf.ok());
      assert.match(pdf.headers()['content-type'], /application\/pdf/i);
      assert.equal((await pdf.body()).subarray(0, 5).toString(), '%PDF-');
      await page.addStyleTag({ content: 'html { font-size: 150%; }' });
      await answer(page, 'What grows in the chart?', section.getByRole('figure'), [
        /People you can pay or be paid by/, /One example of how adoption could spread/,
        /At first You and a friend/, /Later More people can earn it, spend it, and ask to be paid in it/,
      ]);
    },
  },
  {
    name: 'Friend looking for a way to try Lotus with someone', width: 390,
    async visit(page) {
      await follow(page, 'Try it with someone you know', '/get-started/#try-with-someone');
      await answer(page, 'What can we actually try together?', page.getByRole('main'), [
        /each of you can open Vase/i, /your own practice balance/, /when you’d use it again/,
      ]);
      await follow(page, 'Follow a payment that reached a test network', '/learn/payment/');
    },
  },
  {
    name: 'Freelancer who wants to talk and get paid', width: 390,
    async visit(page) {
      const paths = page.getByRole('region', { name: 'A wallet to pay. A place to talk.' });
      await answer(page, 'What are Vase and Rapture for?', paths, [
        /Vase.*practice balance/, /Rapture.*wallet with messaging/, /open it at Signet/,
      ]);
      await follow(page, 'Explore Rapture', '/rapture/');
      await answer(page, 'What can I actually try now?', page.getByRole('main'), [
        /Lotus payment path is in private testing/, /direct-message stamp goes to the person receiving the message/,
        /public network.*transaction record/,
      ]);
      const app = page.getByRole('link', { name: 'Open the app at Signet' });
      assert.equal(await app.getAttribute('href'), 'https://signet.mx/');
      await follow(page, 'Read Taking Back Our Identities', '/writing/taking-back-our-identities/');
      await page.getByRole('heading', { name: 'Taking Back Our Identities', exact: true }).waitFor();
      assert.equal(await page.locator('time').getAttribute('datetime'), '2020-02-09');
    },
  },
  {
    name: 'Wallet developer looking for implementation details', width: 1280,
    async visit(page) {
      await follow(page, 'Run the developer quickstart', '/developers/#quickstart');
      await answer(page, 'What can I run and where do I get the code?', page.getByRole('main'), [
        /Python 3/, /git checkout --detach/, /Nakamoto/,
      ]);
      await follow(page, 'Browse the full protocol documentation', '/developers/docs/');
      await page.getByRole('searchbox').fill('ERC-20');
      await page.getByRole('link', { name: /ERC20: balances/ }).click();
      await page.getByRole('heading', { name: /ERC20: balances/ }).waitFor();
    },
  },
  {
    name: 'Node operator looking for an actual release', width: 1280,
    async visit(page) {
      await follow(page, 'Find a release', '/downloads/');
      await answer(page, 'Can I install this edition yet?', page.getByRole('main'), [/verified.*installer is still pending/i]);
      await follow(page, 'Find versioned legacy releases and checksums', '/legacy/#releases');
      await answer(page, 'Can I identify a legacy release and its checksums?', page.getByRole('main'), [/v11\.6\.1/, /SHA-256|SHA256/i]);
    },
  },
];

const failures = [];
try {
  for (const { name, width, height = 800, visit } of personas) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    try {
      const response = await page.goto(site);
      assert.ok(response?.ok());
      await visit(page);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Horizontal overflow');
      assert.deepEqual(errors, []);
      console.log('PASS', name);
    } catch (error) {
      failures.push(name);
      console.error('FAIL', name, page.url(), error.message);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual(failures, [], 'Persona journeys with failed checks');
