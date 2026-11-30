import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from '../../../wallets/vase-web/node_modules/playwright/index.mjs';
import { chapters as historyChapters, historyStops, moneyHistory } from '../app/data/history.js';

const site = process.env.LOTUS_SITE_URL ?? 'http://127.0.0.1:4179';
const firstFundsPilot = process.env.LOTUS_PERSONA_FIRST_FUNDS === '1';
const hostedReview = process.env.LOTUS_PERSONA_HOSTED_REVIEW === '1';
const browser = await (process.env.LOTUS_SITE_BROWSER === 'webkit' ? webkit : chromium).launch();

async function follow(page, name, path) {
  const link = page.getByRole('link', { name, exact: true }).first();
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  if (!await link.count() && await menu.isVisible() && await menu.getAttribute('aria-expanded') === 'false') {
    await menu.click();
  }
  await link.click();
  await page.waitForURL(url => url.pathname + url.hash === path);
}

async function answer(page, question, region, evidence) {
  await region.waitFor({ state: 'visible' });
  const text = (await region.innerText()).replace(/\s+/g, ' ').trim();
  for (const clue of evidence) assert.match(text, clue, question);
  console.log(JSON.stringify({ question, evidence: text.slice(0, 500), page: new URL(page.url()).pathname }));
}

async function enlargeText(page) {
  const ratio = await page.evaluate(() => {
    const root = document.documentElement;
    const normal = parseFloat(getComputedStyle(root).fontSize);
    root.style.setProperty('font-size', '200%', 'important');
    return parseFloat(getComputedStyle(root).fontSize) / normal;
  });
  assert.equal(ratio, 2);
}

async function transferGeometry(transfer) {
  return transfer.evaluate(el => {
    const track = el.querySelector('.transfer-track').getBoundingClientRect();
    const amount = el.querySelector('strong').getBoundingClientRect();
    const names = [...el.querySelectorAll(':scope > span')].map(name => name.getBoundingClientRect());
    return {
      progress: (amount.left + amount.width / 2 - track.left) / track.width,
      clearsLabels: amount.bottom <= Math.min(...names.map(name => name.top))
        && amount.left >= track.left && amount.right <= track.right,
    };
  });
}

const personas = [
  {
    name: 'First-time payer on a phone', width: 320, height: 568,
    async visit(page) {
      const testPayment = page.getByRole('link', { name: 'Try a test payment', exact: true });
      if (firstFundsPilot || hostedReview) await testPayment.waitFor();
      await answer(page, 'Why would I use Lotus?', page.locator('.hero-text'), [
        /digital money/i, /send directly/i, /your own wallet/i, /see a test payment/i,
      ]);
      assert.equal(await testPayment.count(), (firstFundsPilot || hostedReview) ? 1 : 0);
      const primaryLabel = (firstFundsPilot || hostedReview) ? 'Try a test payment' : 'See a test payment';
      const primary = await page.getByRole('link', { name: primaryLabel, exact: true }).boundingBox();
      assert.ok(primary && primary.y + primary.height <= 568, 'Payment link should fit on the first phone screen');
      await enlargeText(page);
      await page.evaluate(() => document.fonts.ready);
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 568 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Homepage fits at ${width}px at double text size`);
        assert.ok(await page.locator('.hero .receipt').evaluate(receipt => {
          const frame = receipt.closest('figure').getBoundingClientRect();
          const bounds = receipt.getBoundingClientRect();
          return bounds.left >= frame.left && bounds.right <= frame.right
            && bounds.top >= frame.top && bounds.bottom <= frame.bottom
            && receipt.scrollWidth <= receipt.clientWidth;
        }), `Featured payment receipt fits inside its artwork at ${width}px at double text size`);
      }
      await page.setViewportSize({ width: 320, height: 568 });
      if (firstFundsPilot) {
        await testPayment.press('Enter');
        await page.waitForURL('**/get-started/#get-xpi');
        await page.waitForFunction(() => document.activeElement?.id === 'get-xpi');
        await page.getByRole('link', { name: 'Request test XPI', exact: true }).waitFor();
        await answer(page, 'What do I need to try a test payment?', page.locator('#get-xpi + p'), [
          /request test XPI/i, /open Vase from your account/i, /test XPI has no cash value/i,
        ]);
        const request = page.getByRole('link', { name: 'Request test XPI', exact: true });
        assert.equal(await request.getAttribute('href'), '/review/account/#distribution-heading');
        await page.goBack();
      }
      if (hostedReview && !firstFundsPilot) {
        await testPayment.press('Enter');
        await page.waitForURL('**/get-started/#get-xpi');
        const request = page.getByRole('link', { name: 'Join Citizens to make a test payment request', exact: true });
        assert.equal(await request.getAttribute('href'), '/citizens/#vase-address');
        await page.goBack();
      }
      await page.getByRole('link', { name: 'See a test payment', exact: true }).press('Enter');
      await page.waitForURL('**/learn/payment/');
      await answer(page, 'What was sent and where was it confirmed?', page.getByRole('main'), [
        /1\.234567 test XPI/, /0\.000287 test XPI/, /private regtest/,
      ]);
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
      await page.getByRole('link', { name: 'Can I get paid in Lotus today?', exact: true }).focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(url => url.pathname + url.hash === '/get-started/#get-xpi');
      await page.waitForFunction(() => document.activeElement?.id === 'get-xpi');
      await enlargeText(page);
      const requestFunds = page.getByRole('link', { name: 'Request test XPI', exact: true });
      if (firstFundsPilot) await requestFunds.waitFor();
      await answer(page, 'Who can help me receive a test payment?', page.locator('#get-xpi + p'), firstFundsPilot ? [
        ...(!hostedReview ? [/private wallet test/i] : []),
        /request test XPI/i, /save its receiving address/i, /test XPI has no cash value/i,
      ] : hostedReview ? [
        /join citizens/i, /link your Vase receiving address/i,
        /ask someone with test XPI to send you some/i, /test XPI has no cash value/i,
      ] : [
        /in private testing/i, /someone with test XPI can send you some/i,
        /test XPI has no cash value.*we’re also testing.*mining in a browser/i,
        /can show up in Vase before it’s ready to spend/i,
      ]);
      if (firstFundsPilot) assert.equal(await requestFunds.getAttribute('href'), '/review/account/#distribution-heading');
      else assert.equal(await requestFunds.count(), 0);
      await answer(page, 'Can I use an existing Lotus balance in this test wallet?', page.locator('#get-xpi + p + p'), [
        /use test XPI for these payments/i, /XPI you already hold.*original Lotus network stays on that network/i,
      ]);
      await answer(page, 'What can I safely share?', page.getByRole('list').filter({ hasText: 'Share the receiving address' }), [
        /open Receive.*same test network/i, /share the receiving address or its QR code/i,
        /recovery code stays with you/i, /check your own wallet for the payment/i,
      ]);
      await answer(page, 'Can I count on cash from a sale to pay a bill?', page.locator('#cash-out + p'), [
        /test XPI has no cash value/i, /haven’t verified a way to sell Lotus for cash/i,
        /need cash for parts.*cash payment for the parts before you start/i,
      ]);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Getting XPI fits at enlarged text size');
      const community = page.getByRole('link', { name: 'Visit the Lotus community', exact: true });
      const updates = page.getByRole('link', { name: 'Read Lotus Updates', exact: true });
      const nextLink = process.env.LOTUS_SITE_BROWSER === 'webkit' ? 'Alt+Tab' : 'Tab';
      const wallet = page.getByRole('link', { name: /^Open Vase Web on (?:the GCP regtest preview|private regtest)$/ });
      const trade = page.getByRole('link', { name: 'Try trading with a private group', exact: true });
      if (process.env.LOTUS_PERSONA_MEMBER_PILOT === '1') {
        await wallet.waitFor();
        await trade.waitFor();
      }
      const peerRequest = page.getByRole('link', { name: 'Join Citizens to make a test payment request', exact: true });
      for (const link of [requestFunds, peerRequest, wallet, trade, community]) {
        if (!await link.count()) continue;
        await page.keyboard.press(nextLink);
        assert.ok(await link.evaluate(el => document.activeElement === el), 'First-funds actions follow reading order');
      }
      assert.equal(await community.getAttribute('href'), '/community/');
      await page.keyboard.press(nextLink);
      await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'Read Lotus Updates');
      assert.equal(await updates.getAttribute('href'), '/updates/');
      await Promise.all([
        page.waitForURL(url => url.pathname === '/updates/', { waitUntil: 'commit' }),
        page.keyboard.press('Enter'),
      ]);
      await page.getByRole('heading', { name: 'Lotus Updates', exact: true }).waitFor();
    },
  },
  {
    name: 'Skeptical reader following the receipt', width: 390,
    async visit(page) {
      await follow(page, 'See a test payment', '/learn/payment/');
      await answer(page, 'What actually happened, and where?', page.getByRole('main'), [
        /1\.234567 test XPI/, /0\.000287 test XPI/, /block 206/, /private regtest/, /finality as unknown/,
      ]);
      const receipt = await page.getByRole('link', { name: /recorded wallet and explorer data/ }).getAttribute('href');
      const response = await page.request.get(new URL(receipt, page.url()).href);
      assert.ok(response.ok());
      assert.match(response.headers()['content-type'], /application\/json/i);
    },
  },
  {
    name: 'Small merchant looking for the practical Gameplan', width: 320, height: 568,
    timezoneId: 'America/Argentina/Buenos_Aires',
    async visit(page) {
      await follow(page, 'Read the Gameplan', '/gameplan/');
      const canJoin = hostedReview || process.env.LOTUS_PERSONA_MEMBER_PILOT === '1';
      const join = page.getByRole('link', { name: canJoin ? 'Join Lotusia' : 'Meet the Lotus community', exact: true });
      const joinBounds = await join.boundingBox();
      assert.ok(joinBounds && joinBounds.y + joinBounds.height <= 568, 'Membership action fits on the first Gameplan screen');
      const gameplanZoom = await page.addStyleTag({ content: 'html { font-size: 150%; }' });
      await answer(page, 'How do we start and what counts as progress?', page.getByRole('main'), [
        /find three people and one job/i, /without buying in/i, /buying power can rise or fall/i,
        /kingdom of heaven/i, /same say in the community/i, /sponsorships are in development/i,
      ]);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Gameplan fits at enlarged text size');
      await gameplanZoom.evaluate(style => style.remove());
      await join.click();
      if (canJoin) {
        await page.waitForURL('**/citizens/');
        await page.getByRole('heading', { name: 'Create an account', exact: true }).waitFor();
        await page.getByRole('textbox', { name: 'Email address', exact: true }).waitFor();
        await page.goto(new URL('/community/', site).href);
      } else {
        await page.waitForURL('**/community/');
      }
      await page.getByRole('heading', { name: /^(Join Lotusia|The Lotus community)$/ }).waitFor();
      await enlargeText(page);
      await page.evaluate(() => document.fonts.ready);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Community fits the short phone at double text size');
      await page.goto(new URL('/gameplan/', site).href);
      await follow(page, 'Read Money, Allegiance, and the Kingdom of Heaven', '/writing/money-allegiance-and-the-kingdom/');
      assert.equal(await page.locator('time').getAttribute('datetime'), '2026-02-01');
      assert.equal(await page.locator('main a[href*="substack.com"]').count(), 0);
      await follow(page, 'The Quiet Engine of Social Breakdown', '/writing/the-quiet-engine-of-social-breakdown/');
      await page.getByRole('heading', { name: 'The Quiet Engine of Social Breakdown (1 of 3)', exact: true }).waitFor();
    },
  },
  {
    name: 'First-time reader following the Bitcoin reading trail', width: 390,
    async visit(page) {
      await follow(page, 'Learn', '/learn/');
      await follow(page, 'Read Shammah Chancellor’s essay on Bitcoin and everyday payments', '/writing/bitcoins-real-breakthrough/');
      await page.getByRole('heading', { name: /Bitcoin.s Real Breakthrough/ }).waitFor();
      assert.equal(await page.locator('time').getAttribute('datetime'), '2026-01-17');
      assert.equal(await page.locator('main a[href*="substack.com"]').count(), 0);
      const images = await page.locator('.essay-body img').all();
      assert.equal(images.length, 2);
      await page.getByRole('img', { name: /Chart of the dollar price of Bitcoin/ }).waitFor();
      for (const img of images) assert.ok(await img.evaluate(el => el.decode().then(() => el.naturalWidth > 0)));
      await follow(page, 'Part 1', '/writing/the-quiet-engine-of-social-breakdown/');
    },
  },
  {
    name: 'Phone reader tracing the roots of Lotus', width: 320, height: 568,
    async visit(page) {
      await follow(page, 'History', '/history/');
      await page.addStyleTag({ content: 'html { font-size: 150%; }' });
      await follow(page, 'Before Bitcoin', '/history/#before-bitcoin');
      const influences = page.locator('.origin-threads li');
      const prehistory = page.getByRole('list', { name: 'A short history of money' });
      assert.equal(await prehistory.locator(':scope > li').count(), moneyHistory.length);
      assert.equal(await prehistory.locator('figure').count(), moneyHistory.length);
      for (const photo of await prehistory.locator('img').all()) {
        await photo.scrollIntoViewIfNeeded();
        assert.ok(await photo.evaluate(el => el.decode().then(() => el.naturalWidth > 0)));
      }
      const compactRail = await prehistory.locator(':scope > li').evaluateAll(items => items.every((item, index) => {
        const art = item.querySelector('figure').getBoundingClientRect();
        const date = item.querySelector('.chapter-marker').getBoundingClientRect();
        const card = item.querySelector('.money-copy');
        const text = card.querySelector('h3').getBoundingClientRect();
        return card.contains(item.querySelector('figure')) && text.bottom <= art.top
          && date.right <= innerWidth && art.right <= innerWidth
          && (!index || items[index - 1].getBoundingClientRect().bottom <= item.getBoundingClientRect().top);
      }));
      assert.ok(compactRail, 'All illustrations clear the text and dates on the phone timeline');
      await answer(page, 'What did release mean in Lagash?', prehistory.locator('#return-to-mother'), [
        /Enmetena of Lagash/, /return to mother/, /debt could bind a person/,
      ]);
      await answer(page, 'How did biblical language connect debt and sin?', prehistory.locator('#debts-and-sins'), [
        /Leviticus/, /Luke asks for forgiveness of sins/, /Matthew/,
      ]);
      await prehistory.getByText('3100–2900 BC', { exact: true }).waitFor();
      await prehistory.getByText('AD 1023–1024', { exact: true }).waitFor();
      await answer(page, 'What happened when Song China printed too many notes?', prehistory.locator('#song-unbacked-notes'), [
        /without taking in a matching amount of coin/, /people who had already accepted them carried the loss/,
      ]);
      await answer(page, 'How did the Medici pay someone in another city?', prehistory.locator('#medici-bills-of-exchange'), [
        /bill of exchange/, /local money at an agreed rate/,
      ]);
      await answer(page, 'What did a customer in Naples hand over?', prehistory.locator('#naples-deposit-receipts'), [
        /fede di credito/, /sign it over/, /coins could stay at the bank/,
      ]);
      await answer(page, 'Why would someone accept salt as money?', prehistory.locator('#ethiopian-salt-money'), [
        /rock salt called amole/, /other people would take it too/,
      ]);
      await answer(page, 'Where was the English treasury to repay the Templars?', prehistory.locator('#templars-pay-in-paris'), [
        /500 marks of silver in Paris/, /reimburse the order in London/,
      ]);
      await follow(page, 'How hawala brokers settle across borders', '/history/#hawala-across-borders');
      await answer(page, 'What moves in a hawala payment?', prehistory.locator('#hawala-across-borders'), [
        /sends a code home/, /local cash/, /brokers settle what they owe each other later/,
      ]);
      await follow(page, 'The Templars paid in Paris and were owed in London', '/history/#templars-pay-in-paris');
      await follow(page, 'How much fiat did Tether hold against its tokens?', '/history/#cftc-tether-order');
      assert.match(await page.locator('#cftc-tether-order').innerText(), /27\.6%/);
      await page.goBack();
      await page.getByRole('heading', { name: 'What makes something money?', exact: true }).waitFor();
      assert.equal(await page.getByRole('link', { name: 'Start in 2008', exact: true }).count(), 0);
      await answer(page, 'What could Bitcoin invent, and what remained a choice?', page.locator('#money-before-bitcoin'), [
        /scarce digital money/, /Who gets the new money/, /reason to earn it and spend it/,
      ]);
      await page.getByText('Read more about money and incentives').click();
      await page.getByRole('link', { name: 'David Graeber' }).waitFor();
      await page.getByRole('link', { name: 'Ludwig von Mises argued' }).waitFor();
      assert.equal(await influences.count(), 7);
      await influences.filter({ hasText: 'Phil Zimmermann' }).getByText(/closed the case without bringing charges/).waitFor();
      await influences.filter({ hasText: 'Hashcash' }).getByText('Used as a model').waitFor();
      await page.evaluate(() => { location.hash = '#the-paper'; });
      await page.waitForURL(url => url.hash === '#the-paper');
      await page.getByText('Bitcoin whitepaper, abstract', { exact: true }).waitFor();
      await page.getByRole('link', { name: 'Find a chapter', exact: true }).focus();
      await page.keyboard.press('Enter');
      const chapterFilter = page.getByRole('searchbox', { name: 'Filter by title or date' });
      await chapterFilter.waitFor();
      assert.ok(await chapterFilter.evaluate(element => document.activeElement === element));
      const chapters = page.getByRole('navigation', { name: 'History chapters' });
      assert.equal(await chapters.getByRole('link').count(), historyStops.length);
      await chapterFilter.fill('no chapter would use this phrase');
      await page.getByRole('status').filter({ hasText: 'No matching chapters' }).waitFor();
      await chapterFilter.fill('aug 5 2021');
      const londonMatch = chapters.getByRole('link', { name: 'Ethereum starts burning its base fee', exact: true });
      await londonMatch.waitFor();
      assert.equal(await chapters.getByRole('link').count(), 1);
      await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
      assert.ok(await londonMatch.evaluate(link => link.clientWidth >= link.parentElement.clientWidth - 1));
      await chapterFilter.press('Enter');
      await page.waitForURL(url => url.hash === '#ethereum-london');
      const london = page.locator('#ethereum-london');
      assert.ok(await london.evaluate(element => document.activeElement === element));
      assert.equal(await page.locator('#chapter-menu').evaluate(menu => menu.open), false);
      await answer(page, 'Who gets the Ethereum fee, and when did the rule change?', london, [
        /August 5, 2021/, /base fee from circulation/, /miner kept any tip/, /Lotus V1.*burned half/,
      ]);
      const feeFigure = london.locator('figure.scene-fee-split');
      assert.deepEqual(await feeFigure.locator('dl > div').evaluateAll(items =>
        items.map(item => [item.querySelector('dt').textContent, item.querySelector('dd').textContent])), [
        ['Base fee', 'Removed from circulation'], ['Optional tip', 'Paid to the miner'],
      ]);
      assert.deepEqual(await london.evaluate(el => [el.previousElementSibling.id, el.nextElementSibling.id]), [
        'ecash', 'el-salvador-bitcoin-law',
      ]);
      await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
      await feeFigure.scrollIntoViewIfNeeded();
      assert.ok(await feeFigure.evaluate(figure => {
        const art = figure.querySelector('.scene-art');
        const branches = [...art.querySelectorAll('dl > div')];
        const fits = element => {
          const bounds = element.getBoundingClientRect();
          return bounds.left >= 0 && bounds.right <= innerWidth && element.scrollWidth <= element.clientWidth;
        };
        const stacked = branches[0].getBoundingClientRect().bottom <= branches[1].getBoundingClientRect().top;
        return stacked && fits(art) && branches.every(branch =>
          [...branch.querySelectorAll('dt, dd')].every(fits));
      }), 'Both fee destinations fit on an enlarged phone');
      const proposalLink = london.getByRole('link', { name: 'See Ethereum’s 2019 base-fee proposal' });
      await proposalLink.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(url => url.hash === '#lotus-lineage-fee-burn');
      const proposal = page.locator('#lotus-lineage-fee-burn');
      await proposal.getByText('April 13, 2019', { exact: true }).waitFor();
      await page.waitForFunction(() => document.activeElement?.id === 'lotus-lineage-fee-burn');
      const activationLink = page.getByRole('link', { name: 'See when Ethereum started burning the base fee' });
      await activationLink.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(url => url.hash === '#ethereum-london');
      await page.waitForFunction(() => document.activeElement?.id === 'ethereum-london');
      await page.goto(new URL('/history/#el-salvador-bitcoin-law', site).href);
      await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const surveyLink = page.getByRole('link', { name: 'See what happened after the $30 bonus', exact: true });
      await surveyLink.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(url => url.hash === '#chivo-after-the-bonus');
      await page.waitForFunction(() => document.activeElement?.id === 'chivo-after-the-bonus');
      const chivo = page.locator('#chivo-after-the-bonus');
      await answer(page, 'What did people use after the bonus?', chivo, [
        /April 2022/, /1,800 households/, /one in five Salvadoran adults/, /dollars more often than bitcoin/,
      ]);
      const adoption = chivo.locator('figure.scene-adoption');
      await adoption.scrollIntoViewIfNeeded();
      assert.ok(await adoption.evaluate(figure => {
        const phones = [...figure.querySelectorAll('.adoption-phones i')];
        return phones.length === 5 && phones.every(phone => {
          const bounds = phone.getBoundingClientRect();
          return bounds.width > 0 && bounds.left >= 0 && bounds.right <= innerWidth;
        }) && getComputedStyle(phones[0]).borderColor !== getComputedStyle(phones[1]).borderColor;
      }), 'The one-in-five graphic fits and distinguishes one phone');
      assert.match(await adoption.locator('figcaption').innerText(), /one in five Salvadoran adults.*dollar payments/);
      await page.getByRole('link', { name: 'Find a chapter', exact: true }).click();
      await chapterFilter.fill('terrausd may 7 2022');
      await chapters.getByRole('link', { name: 'TerraUSD and Luna', exact: true }).waitFor();
      await chapterFilter.press('Enter');
      await page.waitForURL(url => url.hash === '#terrausd-run');
      const terra = page.locator('#terrausd-run');
      assert.ok(await terra.evaluate(element => document.activeElement === element));
      assert.deepEqual(await terra.evaluate(el => [el.previousElementSibling.id, el.nextElementSibling.id]), [
        'chivo-after-the-bonus', 'tornado-cash-sanctions',
      ]);
      await answer(page, 'What could a TerraUSD holder get for a token?', terra, [
        /May 7, 2022/, /newly created Luna/, /needed a buyer for the Luna/, /more Luna with each swap/,
      ]);
      const sequence = terra.getByRole('list').filter({ hasText: 'Swap TerraUSD' });
      assert.deepEqual(await sequence.getByRole('listitem').allTextContents(), [
        'Swap TerraUSD', 'Terra issues Luna', 'Luna sells for less',
      ]);
      assert.ok(await sequence.evaluate(list => [...list.children].every(step => {
        const { left, right } = step.getBoundingClientRect();
        return left >= 0 && right <= innerWidth && step.scrollWidth <= step.clientWidth;
      })), 'All TerraUSD steps fit on an enlarged phone');
      const reserveLink = terra.getByRole('link', { name: 'What did Tether hold in reserve?' });
      await reserveLink.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(url => url.hash === '#cftc-tether-order');
      await page.waitForFunction(() => document.activeElement?.id === 'cftc-tether-order');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
      await page.getByRole('link', { name: 'Find a chapter', exact: true }).click();
      await chapterFilter.fill('tornado cash');
      await follow(page, 'Tornado Cash opens a privacy pool', '/history/#tornado-cash-launch');
      const pool = page.locator('#tornado-cash-launch .pool-diagram');
      assert.ok(await pool.evaluate(el => {
        const { left, right } = el.getBoundingClientRect();
        return left >= 0 && right <= innerWidth && el.scrollWidth <= el.clientWidth;
      }), 'The Tornado Cash diagram fits on a phone at enlarged text size');
      await page.getByRole('link', { name: 'Find a chapter', exact: true }).click();
      await chapterFilter.fill('lotus v1');
      const lotus = chapters.getByRole('link', { name: 'Lotus V1 begins', exact: true });
      await lotus.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(url => url.hash === '#lotus');
      const origin = page.getByRole('region', { name: 'Start it by giving it away' });
      await answer(page, 'Who built it and what began in 2021?', origin, [
        /new chain from the Bitcoin ABC codebase/, /first block carried a line from John 1:1/,
        /Tobias Ruck/, /Maff built the explorer/, /Nghia Cao/, /Sean Ballard/,
      ]);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Timeline fits at enlarged text size');
      assert.equal(await origin.locator('.chapter-marker').innerText(), 'June 21, 2021');
      const caseMarker = page.locator('#tulip-trading .chapter-marker span');
      assert.equal(await caseMarker.innerText(), 'February 24, 2021 – April 16, 2024');
      const dateFits = await caseMarker.evaluate(el => {
        const date = el.getBoundingClientRect();
        return date.left >= 0 && date.right <= innerWidth && el.scrollWidth <= el.clientWidth;
      });
      assert.ok(dateFits, 'A long date range fits at enlarged text size');
      const mobileRail = await page.locator('.history-timeline').evaluate(el => Number.parseFloat(getComputedStyle(el, '::before').left));
      assert.ok(mobileRail > 0 && mobileRail <= 12, 'The phone rail stays in the left margin');
      const abc = page.getByRole('region', { name: 'The argument becomes two chains' });
      await answer(page, 'Which client launched the fork and which added support?', abc.locator('.parallel-events'), [
        /Bitcoin ABC launches the fork/, /Freetrader/, /Tom Zander/, /Tom Harding/, /Andrew Stone/,
      ]);
      const tracksFit = await abc.locator('.parallel-events li').evaluateAll(items => items.every(el => {
        const item = el.getBoundingClientRect();
        return item.left >= 0 && item.right <= innerWidth;
      }));
      assert.ok(tracksFit, 'All client tracks fit on the phone');
      await answer(page, 'Why did people move to r/btc?', page.locator('#the-forums-split'), [
        /restrictions censorship/, /r\/btc/, /less likely to hear that XT existed, find the download/,
      ]);
      await answer(page, 'Who joined the development effort?', page.locator('#inside-abc'), [
        /around October 2017/, /an anonymous miner funded his work through a private fellowship/,
        /free to decide what to work on/,
      ]);
      assert.doesNotMatch(await page.locator('#inside-abc').innerText(), /Bitmain|Jihan Wu|Jason/i);
      await answer(page, 'When did Jason take on the script work?', page.locator('#jason-cox-joins-abc'), [
        /November 2017/, /around February 2018/, /March 16–17/, /reviewing and requesting changes/,
      ]);
      await page.locator('#may-2018-opcodes').waitFor();
      const restored = await page.locator('#may-2018-opcodes').innerText();
      for (const opcode of ['OP_CAT', 'OP_SPLIT', 'OP_AND', 'OP_OR', 'OP_XOR', 'OP_DIV', 'OP_MOD', 'OP_NUM2BIN', 'OP_BIN2NUM']) {
        assert.ok(restored.includes(opcode), opcode + ' appears in the May 2018 chapter');
      }
      await answer(page, 'Who funded the scaling work?', page.locator('#bitcoin-development-grant'), [
        /Bitmain, Bitcoin.com/, /the grant had sponsored his scaling research/,
      ]);
      await abc.getByText('Sources and recordings', { exact: true }).click();
      assert.equal(await abc.getByRole('link', { name: /present Bitcoin ABC in Arnhem/ }).getAttribute('href'), 'https://www.youtube.com/watch?v=By0w43NQdiY');
      await page.evaluate(() => { location.hash = '#melchizedek'; });
      await page.waitForFunction(() => document.querySelector('.chapter-nav a[aria-current]')?.getAttribute('href') === '#money-that-serves-people');
      await answer(page, 'Who creates Lotus and what determines its buying power?', page.locator('#money-that-serves-people'), [
        /Nobody has to borrow those coins into existence/, /Every computer running Lotus can check/, /Steadier buying power is the goal/,
      ]);
      await page.getByRole('link', { name: 'Find a chapter', exact: true }).click();
      assert.equal(await chapters.getByRole('link', { name: 'Money that serves people' }).getAttribute('href'), '#money-that-serves-people');
      await chapters.getByRole('link', { name: 'Money that serves people' }).click();
      await page.goto(new URL('/history/#chapter-menu', site).href);
      await page.reload();
      await chapterFilter.waitFor();
      await page.waitForFunction(() => document.activeElement?.id === 'chapter-filter');
      await chapterFilter.fill('2400 bc');
      await chapterFilter.press('Enter');
      await page.waitForURL(url => url.hash === '#return-to-mother');
      await page.waitForFunction(() => document.activeElement?.id === 'return-to-mother');
      await follow(page, 'Read the Lotus Gameplan', '/gameplan/');
    },
  },
  {
    name: 'Viewer plays and scrubs the same history page', width: 1030, height: 850,
    async visit(page) {
      await follow(page, 'History', '/history/');
      const player = page.getByRole('group', { name: 'History playback' });
      const start = player.getByRole('button', { name: 'Play timeline' });
      await page.waitForFunction(() => scrollY === 0);
      await start.click({ trial: true });
      await start.focus();
      await page.keyboard.press('Enter');
      const pause = player.getByRole('button', { name: 'Pause', exact: true });
      await pause.waitFor();
      assert.ok(await pause.evaluate(el => document.activeElement === el));
      assert.equal(await page.getByRole('dialog').count(), 0);
      await player.getByRole('combobox', { name: 'Playback speed' }).selectOption({ label: 'Fast' });
      if (!(await pause.isVisible())) await player.getByRole('button', { name: 'Resume' }).click();
      await page.waitForFunction(() => scrollY > 80);
      await page.mouse.move(460, 480);
      await page.mouse.wheel(0, -190);
      const resume = player.getByRole('button', { name: 'Resume' });
      await resume.waitFor();
      await page.waitForFunction(() => document.querySelector('.history-player progress').value === 0);
      const next = player.getByRole('button', { name: 'Next chapter' });
      await next.click();
      await player.getByText('Before Bitcoin', { exact: true }).waitFor();
      await next.click();
      await player.getByText(moneyHistory[0].title, { exact: true }).waitFor();
      await player.getByText(moneyHistory[0].date, { exact: true }).waitFor();
      await next.click();
      await player.getByText(moneyHistory[1].title, { exact: true }).waitFor();
      await player.getByText(moneyHistory[1].date, { exact: true }).waitFor();
      await player.getByRole('button', { name: 'Previous chapter' }).click();
      await player.getByText(moneyHistory[0].title, { exact: true }).waitFor();
      await player.getByText(moneyHistory[0].date, { exact: true }).waitFor();
      const speed = player.getByRole('combobox', { name: 'Playback speed' });
      const fastRate = await speed.locator('option').filter({ hasText: /^Fast$/ }).getAttribute('value');
      await speed.selectOption({ label: 'Scan' });
      assert.equal(Number(await speed.inputValue()), Number(fastRate) * 2);
      const priorScroll = await page.evaluate(() => scrollY);
      await resume.click();
      await page.waitForFunction(y => scrollY > y + 80, priorScroll);
      await speed.selectOption({ label: 'Fast' });
      await resume.waitFor();
      await resume.click();
      await page.keyboard.press('Escape');
      await resume.waitFor();
      const pizza = page.locator('#bitcoin-pizza .scene-art');
      const cue = () => pizza.evaluate(el => Number(el.style.getPropertyValue('--prop-progress')));
      await pizza.evaluate(el => scrollBy(0, el.getBoundingClientRect().top - innerHeight * .40));
      await page.waitForFunction(() => Number(document.querySelector('#bitcoin-pizza .scene-art').style.getPropertyValue('--prop-progress')) > .75);
      const forward = await cue();
      const movingArrow = page.locator('#bitcoin-pizza .chapter-marker');
      const arrow = () => movingArrow.evaluate(el => getComputedStyle(el, '::before').backgroundPosition);
      await page.mouse.wheel(0, -357);
      await page.waitForFunction(before => Number(document.querySelector('#bitcoin-pizza .scene-art').style.getPropertyValue('--prop-progress')) < before - .30, forward);
      await movingArrow.evaluate(el => scrollBy({ top: el.getBoundingClientRect().top - innerHeight * .40, behavior: 'instant' }));
      const waitForConnector = () => page.waitForFunction(() => {
        const marker = document.querySelector('#bitcoin-pizza .chapter-marker');
        return marker.style.getPropertyValue('--rail-cursor') === scrollY % 16 + 'px';
      });
      await waitForConnector();
      const initial = await arrow();
      // Use a visible connector and a scroll offset that cannot span a whole dash cycle.
      await page.evaluate(() => scrollBy({ top: 7, behavior: 'instant' }));
      await waitForConnector();
      assert.notEqual(await arrow(), initial, 'The visible connector moves with the page');
      const transfer = page.locator('#first-bitcoin-payment .transfer-path');
      for (const [viewportTop, min, max] of [[.83, .25, .42], [.31, .70, .75]]) {
        await transfer.evaluate((el, target) => {
          const figure = el.closest('figure');
          scrollBy(0, figure.getBoundingClientRect().top - innerHeight * target);
        }, viewportTop);
        await page.waitForFunction(([lower, upper]) => {
          const art = document.querySelector('#first-bitcoin-payment .scene-art');
          const progress = art.style.getPropertyValue('--prop-progress');
          const position = .25 + .5 * Number(progress);
          return progress !== '' && position >= lower && position <= upper;
        }, [min, max]);
        const geometry = await transferGeometry(transfer);
        assert.ok(geometry.clearsLabels && geometry.progress >= min - .01 && geometry.progress <= max + .01, JSON.stringify({ geometry, min, max }));
      }
      const city = page.locator('#hong-kong-roundtable .chapter-scenery');
      await city.evaluate(el => el.closest('section').scrollIntoView());
      const cityHeading = page.locator('#hong-kong-roundtable h2');
      const flowPosition = () => cityHeading.evaluate(el => el.getBoundingClientRect().top + scrollY);
      const beforeDecode = await flowPosition();
      await city.locator('img').evaluate(el => el.decode());
      assert.match(await city.innerText(), /Victoria Harbour.*skyline illustration/);
      await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#hong-kong-roundtable .chapter-scenery')).opacity) > .85);
      await city.evaluate(el => scrollBy({
        top: el.parentElement.getBoundingClientRect().top - innerHeight * .91, behavior: 'instant',
      }));
      await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#hong-kong-roundtable .chapter-scenery')).opacity) < .6);
      assert.ok(Math.abs(await flowPosition() - beforeDecode) <= 1, 'Hong Kong headline stays in document flow during motion and image loading');
      await player.getByRole('button', { name: 'Close timeline controls' }).click();
      assert.ok(await start.evaluate(el => document.activeElement === el));
    },
  },
  {
    name: 'Phone viewer using reduced motion and larger type', width: 320, height: 568,
    async visit(page) {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await follow(page, 'History', '/history/');
      await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
      const player = page.getByRole('group', { name: 'History playback' });
      const start = player.getByRole('button', { name: 'Play timeline' });
      const opening = page.locator('.history-opening');
      const introHeight = () => opening.evaluate(el => el.offsetHeight);
      const closedHeight = await introHeight();
      assert.equal(await player.evaluate(el => getComputedStyle(el).position), 'static');
      await start.click();
      await player.getByRole('button', { name: 'Pause', exact: true }).waitFor();
      assert.equal(await player.evaluate(el => getComputedStyle(el).position), 'fixed');
      assert.equal(await introHeight(), closedHeight, 'Opening the player keeps chapter positions');
      const initial = await page.evaluate(() => scrollY);
      await player.getByRole('combobox', { name: 'Playback speed' }).selectOption({ label: 'Fast' });
      const resume = player.getByRole('button', { name: 'Resume' });
      if (await resume.isVisible()) await resume.click();
      await page.waitForTimeout(350);
      assert.equal(await page.evaluate(() => scrollY), initial, 'Reduced motion waits before stepping');
      await page.waitForFunction(y => scrollY - y >= 240, initial);
      await player.getByRole('button', { name: 'Pause', exact: true }).click();
      const chapter = page.locator('#new-york-agreement');
      const image = chapter.locator('img[src$="new-york.webp"]');
      await image.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.querySelector('#new-york-agreement img[src$="new-york.webp"]').naturalWidth > 0);
      assert.match(await chapter.locator('figcaption').innerText(), /Brooklyn Bridge/);
      assert.equal(await chapter.locator('.chapter-scenery').evaluate(el => getComputedStyle(el).opacity), '1');
      const bounds = await player.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.y + bounds.height <= 568);
      const rows = await player.locator('.player-buttons').evaluate(controls =>
        new Set([...controls.children].map(control => Math.round(control.getBoundingClientRect().top))).size);
      assert.equal(rows, 2, 'Playback controls fit in two rows with enlarged text');
      await page.evaluate(() => { location.hash = '#ethereum-london'; });
      const feeFigure = page.locator('#ethereum-london .scene-fee-split');
      await feeFigure.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.querySelector('#ethereum-london').getAttribute('aria-current') === 'step');
      const date = player.getByText(historyChapters.find(chapter => chapter.id === 'ethereum-london').date, { exact: true });
      await date.waitFor();
      assert.ok(await date.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        return el.scrollWidth <= el.clientWidth && bounds.left >= 0 && bounds.right <= innerWidth;
      }), 'The full chapter date fits in the play controls at enlarged type');
      const beforeClose = await page.evaluate(() => scrollY);
      await player.getByRole('button', { name: 'Close timeline controls' }).focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.activeElement?.id === 'ethereum-london');
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - beforeClose) <= 1, 'Closing keeps the current reading position');
      assert.equal(await introHeight(), closedHeight, 'Closing the player keeps chapter positions');
      assert.ok(await player.evaluate(el => el.getBoundingClientRect().bottom <= 0), 'The idle control does not cover the fee diagram');
      await start.click();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.waitForFunction(() => scrollY === 0 && document.querySelector('.history-player progress').value === 0);
      await player.getByRole('button', { name: 'Close timeline controls' }).focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => {
        const opening = document.getElementById('history-opening').getBoundingClientRect();
        const target = opening.top < innerHeight ? '#history-opening' : '#site-masthead';
        return document.activeElement?.matches(target);
      });
      assert.equal(await page.evaluate(() => scrollY), 0, 'Closing before the first chapter preserves scroll');
      assert.ok(await page.evaluate(() => {
        const bounds = document.activeElement.getBoundingClientRect();
        return bounds.top < innerHeight && bounds.bottom > 0;
      }), 'Focus stays within the viewport');
      for (const [id, focusSelector] of [
        ['money-before-bitcoin', '#money-prelude-title'],
        ['history-end', '#history-end > a'],
      ]) {
        await start.click();
        await page.evaluate(id => { location.hash = id; }, id);
        await page.waitForURL(url => url.hash === '#' + id);
        await page.waitForFunction(selector => {
          const bounds = document.querySelector(selector).getBoundingClientRect();
          return bounds.top < innerHeight && bounds.bottom > 0;
        }, focusSelector);
        await player.getByRole('button', { name: 'Close timeline controls' }).focus();
        const readingPosition = await page.evaluate(() => scrollY);
        await page.keyboard.press('Enter');
        await page.waitForFunction(selector => document.activeElement.matches(selector), focusSelector);
        assert.ok(Math.abs(await page.evaluate(() => scrollY) - readingPosition) <= 1,
          'Closing preserves the reading position within one pixel of scroll rounding');
      }
      await page.evaluate(() => { location.hash = '#bitcoin-overflow'; });
      const split = page.locator('#bitcoin-overflow .scene-overflow-fork');
      await split.scrollIntoViewIfNeeded();
      await answer(page, 'Where did the 184 billion bitcoin go?', split, [
        /Shared block 74,637/, /Two blocks at height 74,638/, /Before the fix/, /184 billion BTC created/, /Left behind/,
        /After the fix/, /Inflated transaction gone/, /Bitcoin continues/,
      ]);
      assert.equal(await split.getByRole('listitem').count(), 2);
      assert.match(await split.getByRole('listitem').first().innerText(), /184 billion BTC created[\s\S]*Left behind/);
      assert.doesNotMatch(await split.getByRole('listitem').last().innerText(), /184 billion/);
      assert.ok(await split.evaluate(figure => {
        const art = figure.querySelector('.scene-art');
        return art.scrollWidth <= art.clientWidth && [...figure.querySelectorAll('.overflow-track')]
          .every(track => getComputedStyle(track).transform === 'none');
      }), 'Both fork outcomes fit and stay still in reduced motion');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    },
  },
  {
    name: 'Reader returns to a saved chapter', width: 320, height: 568,
    async visit(page) {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.setProperty('font-size', '200%', 'important');
      }));
      const history = new URL('/history/', site).href;
      const saved = page.getByRole('link', { name: /^Continue reading/ });
      await page.goto(history + '#grain-account');
      await page.locator('#grain-account .bookmark:enabled').waitFor();
      await page.locator('#grain-account').getByRole('button', { name: /^Save my place at / }).press('Enter');
      await page.getByRole('status').filter({ hasText: 'Place saved in this browser.' }).waitFor();
      await page.goto(history + '#ethereum-london');
      await page.waitForFunction(() => document.querySelector('#ethereum-london').getAttribute('aria-current') === 'step');
      await saved.waitFor({ state: 'hidden' });
      await page.goto(history);
      await saved.waitFor();
      assert.equal(await saved.getAttribute('href'), '#grain-account');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await saved.press('Enter');
      await page.waitForURL(history + '#grain-account');
      await page.waitForFunction(() => document.activeElement?.id === 'grain-account');
      await page.locator('#grain-account').getByRole('button', { name: /^Clear saved place at / }).press('Enter');
      await page.getByRole('status').filter({ hasText: 'Saved place cleared.' }).waitFor();
    },
  },
  {
    name: 'Reader following one history timeline on a wide screen', width: 1440, height: 900,
    async visit(page) {
      await follow(page, 'History', '/history/');
      const timeline = page.locator('.history-timeline');
      const stage = timeline.getByRole('region', { name: 'Scrolling chapter timeline' });
      const current = id => stage.locator(`[data-stage-chapter="${id}"][aria-current="location"]`);
      await stage.waitFor();
      await page.evaluate(() => { location.hash = '#return-to-mother'; });
      const ancient = current('return-to-mother');
      await ancient.getByRole('heading', { name: 'Cancel the debt. Let the family go home.' }).waitFor();
      assert.equal(await timeline.locator('#return-to-mother .money-copy').count(), 0, 'The reading card lives on the stage');
      assert.match(await ancient.innerText(), /Enmetena of Lagash/);
      const heading = ancient.getByRole('heading');
      const beforeOpening = await heading.boundingBox();
      await ancient.locator('summary').click();
      await ancient.locator('details a').first().waitFor();
      assert.ok(Math.abs((await heading.boundingBox()).y - beforeOpening.y) < 2, 'Opening sources keeps the headline in place');
      assert.equal(await ancient.locator('figure').count(), 1);
      assert.equal(await stage.locator('.stage-axis').count(), 1);
      assert.ok(await stage.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        return bounds.width >= innerWidth * .96 && bounds.height >= innerHeight * .96
          && Math.abs(bounds.top) < 16;
      }), 'The single stage fills the viewport');

      for (const [fromId, incomingId, direction] of [
        ['return-to-mother', 'lydian-coins', 1],
        ['lydian-coins', 'debts-and-sins', -1],
      ]) {
        const setScroll = fraction => page.evaluate(({ fromId, incomingId, fraction }) => {
          const from = document.getElementById(fromId).getBoundingClientRect();
          const next = document.getElementById(incomingId).getBoundingClientRect();
          scrollTo(0, scrollY + from.top - innerHeight * .25 + (next.top - from.top) * fraction);
        }, { fromId, incomingId, fraction });
        const incoming = stage.locator(`[data-stage-chapter="${incomingId}"]`);
        const placement = () => incoming.evaluate(el => parseFloat(el.style.left));
        const partlyVisible = id => {
          const card = document.querySelector(`[data-stage-chapter="${id}"]`);
          return Number(card.style.opacity) > .25 && Number(card.style.opacity) < .8;
        };
        await setScroll(.15);
        await page.waitForFunction(partlyVisible, incomingId);
        const edge = await placement();
        await setScroll(.45);
        await page.waitForFunction(id => Number(document.querySelector(`[data-stage-chapter="${id}"]`).style.opacity) > .9, incomingId);
        assert.ok(((await placement()) - edge) * direction > 5, 'The card enters from the outer edge of its own side');
        await setScroll(.15);
        await page.waitForFunction(partlyVisible, incomingId);
        assert.ok(Math.abs((await placement()) - edge) < 1, 'Reverse scrolling sends the card back outward');
      }

      const player = page.getByRole('group', { name: 'History playback' });
      const start = player.getByRole('button', { name: 'Play timeline' });
      const entering = stage.locator('[data-stage-chapter="lydian-coins"]');
      const measureHandoff = async offset => {
        await page.evaluate(offset => {
          const event = document.getElementById('lydian-coins');
          scrollBy(0, event.getBoundingClientRect().top - innerHeight * .25 + offset);
        }, offset);
        await page.waitForFunction(offset => {
          const node = document.querySelector('[data-stage-chapter="lydian-coins"]');
          return (node.getAttribute('aria-current') === 'location') === (offset > 0);
        }, offset);
        return entering.evaluate(el => parseFloat(el.style.maxBlockSize));
      };
      const enteringHeight = await measureHandoff(-8);
      const currentHeight = await measureHandoff(3);
      assert.ok(Math.abs(currentHeight - enteringHeight) < 3, 'Card height changes smoothly across the current chapter threshold');

      await start.click();
      const speed = player.getByRole('combobox', { name: 'Playback speed' });
      assert.equal(await speed.inputValue(), '78');
      const actualRate = await page.evaluate(async () => {
        const before = scrollY;
        const start = performance.now();
        await new Promise(resolve => setTimeout(resolve, 800));
        return (scrollY - before) / (performance.now() - start) * 1000;
      });
      assert.ok(actualRate >= 65 && actualRate <= 91, `Default autoplay advances near 78 px/s, observed ${actualRate}`);
      await player.getByRole('button', { name: 'Pause', exact: true }).click();
      await player.getByRole('button', { name: 'Close timeline controls' }).click();

      for (const [id, content] of [
        ['satoshi-napster', /Napster/],
        ['satoshi-investment-pitch', /delete a bullet point/],
        ['satoshi-on-anonymity', /linked to a person/],
        ['satoshi-on-mining-energy', /digging for gold/],
        ['satoshi-grey-metal', /scarce as gold/],
        ['the-handoff', /give its developers more credit/],
        ['steam-drops-bitcoin', /fees close to \$20/],
        ['hearn-leaves-bitcoin', /sold his coins/],
        ['satoshis-vision-tokyo', /Antony Zegers/],
        ['bch-funding-hong-kong', /1 to 5 percent/],
        ['bch-bangkok-meeting', /No shared November rule set emerged/],
        ['blockstream-core-maintainers', /two of five, or 40 percent/],
        ['bitcoin-abc-early-work', /Adjustable Blocksize Cap/],
        ['bitconnect-shutdown', /about 98 percent/],
        ['onecoin-charges', /no public, verifiable ledger/],
        ['asicboost-debate', /Gregory Maxwell/],
        ['dragons-den', /Bram Cohen/],
        ['genesis-block-bch', /Peter Ng/],
        ['genesis-block-opens', /Wincent Hung/],
        ['nostr-first-description', /Stamp and CashWeb/],
        ['dorsey-funds-nostr', /14 bitcoin/],
        ['bytemaster-vs-satoshi', /BitShares, Steem and EOS/],
        ['ripple-labs-name', /100 billion XRP/],
        ['coinbase-adds-litecoin', /Ankur Nandwani/],
      ]) {
        await page.evaluate(id => { location.hash = id; }, id);
        const card = current(id);
        await card.waitFor();
        assert.match(await card.innerText(), content);
        assert.ok(await card.locator('figure').count());
        await card.getByText('Sources and recordings').click();
        await card.locator('details a').first().waitFor();
      }
      await page.evaluate(() => { location.hash = '#money-before-bitcoin'; });
      const notes = current('money-before-bitcoin');
      await notes.getByRole('heading', { name: 'What makes something money?' }).waitFor();
      assert.ok(await notes.getByText(/Bitcoin made it possible to send scarce digital money directly/).isVisible());
      assert.ok(await notes.evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'The opening reads in one view by default');
      await notes.getByText('Read more about money and incentives').click();
      await notes.getByRole('link', { name: 'David Graeber' }).waitFor();
      await page.evaluate(() => { location.hash = '#coinbase-lists-bitcoin-cash'; });
      const longCard = current('coinbase-lists-bitcoin-cash');
      await longCard.getByText('Sources and recordings').click();
      assert.ok(await longCard.evaluate(card =>
        card.scrollHeight > card.clientHeight && card.offsetWidth - card.clientWidth > 8
      ), 'An overflowing card has a visible scrollbar track');
      await longCard.focus();
      await page.keyboard.press('End');
      await page.waitForFunction(() =>
        document.querySelector('[data-stage-chapter="coinbase-lists-bitcoin-cash"]').scrollTop > 0);
      assert.equal(await notes.getByRole('link', { name: 'Start in 2008', exact: true }).count(), 0);
      await page.evaluate(() => { location.hash = '#bch-bangkok-meeting'; });
      await current('bch-bangkok-meeting').waitFor();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await stage.waitFor({ state: 'hidden' });
      await timeline.locator('#bch-bangkok-meeting .chapter-panel').waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      assert.equal(await stage.isVisible(), false);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    },
  },
  {
    name: 'Desktop reader scrolling through the Bitcoin handoff', width: 1030, height: 850,
    async visit(page) {
      await follow(page, 'History', '/history/');
      const story = page.locator('.history-story');
      const chapters = story.locator('.history-chapter');
      assert.equal(await chapters.locator(':scope > .chapter-panel > :is(.history-illustration, .chapter-scenery, .history-genesis, .chapter-art)').count(), historyChapters.length + 1);
      assert.deepEqual(await chapters.evaluateAll(sections => sections.filter(section =>
        !section.querySelector(':scope > .chapter-panel > :is(.history-illustration, .chapter-scenery, .history-genesis, .chapter-art)')
      ).map(section => section.id)), [], 'Every chapter has an illustration or a genesis diagram');
      const fork = page.locator('#bitcoin-overflow .scene-overflow-fork');
      const moveFork = (position) => fork.evaluate((element, offset) => {
        scrollBy({ top: element.getBoundingClientRect().top - innerHeight * offset, behavior: 'instant' });
      }, position);
      const waitForForkCue = (min, max) => page.waitForFunction(([lower, upper]) => {
        const track = document.querySelector('#bitcoin-overflow .overflow-fork li:last-child .overflow-track');
        const scale = new DOMMatrixReadOnly(getComputedStyle(track).transform).a;
        return scale >= lower && scale <= upper;
      }, [min, max]);
      await moveFork(.8);
      await waitForForkCue(.35, .49);
      await moveFork(.34);
      await waitForForkCue(.91, 1);
      await moveFork(.8);
      await waitForForkCue(.35, .49);
      await answer(page, 'What happened to the Bitcoin Fog judgment?', page.locator('#bitcoin-fog-appeal'), [
        /upheld Roman Sterlingov’s convictions and prison sentence/, /records from exchanges/,
      ]);
      assert.equal(await page.locator('#samourai-arrests .chapter-marker').innerText(), 'April 24, 2024');
      assert.equal(await page.locator('#pertsev-arrest .chapter-marker').innerText(), 'August 10, 2022');
      await answer(page, 'What did Vitalik want people to be able to do?', page.locator('#vitalik-proposes-ethereum'), [
        /Vitalik Buterin/, /put a program on a shared ledger/, /three members have to approve a withdrawal/,
      ]);
      const portrait = page.locator('#vitalik-proposes-ethereum .paper-actor img');
      await portrait.scrollIntoViewIfNeeded();
      assert.ok(await portrait.evaluate(el => el.decode().then(() => el.naturalWidth > 0)));
      assert.match(await page.locator('#ethereum-dao-fork .history-junction').innerText(), /Ethereum \(ETH\)[\s\S]*Ethereum Classic \(ETC\)/);
      assert.equal(await page.locator('#ethereum-dao-drain .chapter-marker').innerText(), 'June 17, 2016');
      assert.equal(await page.locator('#ethereum-dao-fork .chapter-marker').innerText(), 'July 20, 2016');
      await answer(page, 'What did the Tornado Cash court cases decide?', page.locator('#tornado-cash-appeal'), [
        /Fifth Circuit/, /unchangeable smart contracts/, /authority to sanction property/,
      ]);
      await answer(page, 'What did the jury decide about Roman Storm?', page.locator('#tornado-cash-verdict'), [
        /unlicensed money-transmitting business/, /could not agree on the money laundering or sanctions conspiracy counts/,
      ]);
      await answer(page, 'Who built the Foundation and what could it do?', page.locator('#bitcoin-foundation'), [
        /Gavin Andresen/, /Peter Vessenes/, /first reply asked/, /hire people/,
      ]);
      await answer(page, 'Who joined the Foundation board in 2014?', page.locator('#foundation-board-election'), [
        /Bobby Lee ran BTC China/, /Brock Pierce had acted in The Mighty Ducks/,
      ]);
      const misplacedCaptions = await chapters.locator(':scope > .chapter-panel > .history-illustration').evaluateAll(figures =>
        figures.filter(figure => {
          const caption = figure.querySelector('figcaption');
          return caption && caption.getBoundingClientRect().top < figure.querySelector('.scene-art').getBoundingClientRect().bottom;
        }).map(figure => figure.closest('section').id));
      assert.deepEqual(misplacedCaptions, [], 'Illustration captions sit below their graphics');
      await answer(page, 'Why did some members leave after the vote?', page.locator('#foundation-member-resignations'), [
        /at least ten members had resigned/, /civil lawsuits/, /Pierce denied the allegations and did not face criminal charges in the matter/,
      ]);
      assert.equal(await page.locator('#rise-of-bitcoin-premiere .chapter-marker').innerText(), 'April 23, 2014');
      assert.equal(await page.locator('#voorhees-sec-settlement .chapter-marker').innerText(), 'June 3, 2014');
      assert.equal(await page.locator('#ellithorpe-visits-chancellor .chapter-marker').innerText(), 'Late July 2017');
      await answer(page, 'Where did Coinbase BCH–USD trading reopen?', page.locator('#coinbase-lists-bitcoin-cash'), [
        /\$4,329\.51/, /\$3,699\.99/,
      ]);
      const rail = await page.waitForFunction(() => {
        const story = document.querySelector('.history-timeline');
        if (!story) return false;
        const bounds = story.getBoundingClientRect();
        const line = getComputedStyle(story, '::before');
        const spansStory = Math.abs(Number.parseFloat(line.height) - bounds.height) < 2;
        return spansStory ? { center: bounds.x + bounds.width / 2 } : false;
      }, undefined, { timeout: 5000 });
      const spine = await rail.jsonValue();
      for (const id of ['first-bitcoin-payment', 'bitcoin-pizza']) {
        const section = story.locator('#' + id);
        const direction = await section.evaluate(el => [...el.parentElement.children].indexOf(el) % 2 ? 1 : -1);
        const marker = await section.locator('.chapter-marker span').boundingBox();
        assert.ok(marker && Math.abs(marker.x + marker.width / 2 - spine.center) < 2, 'Date stays on the rail');

        await section.evaluate(el => scrollBy(0, el.getBoundingClientRect().top - innerHeight * .84));
        const panel = section.locator('.chapter-panel');
        const initial = await panel.evaluate(el => ({
          top: el.getBoundingClientRect().top + window.scrollY,
          opacity: getComputedStyle(el).opacity,
        }));
        assert.equal(initial.opacity, '1', 'Text approaching the viewport stays readable');
        await section.evaluate(el => scrollBy(0, el.getBoundingClientRect().top - innerHeight * .2));
        await page.waitForFunction(id => {
          const section = document.getElementById(id);
          const style = getComputedStyle(section.querySelector('.chapter-panel'));
          return style.transform === 'none' && Number(style.opacity) === 1
            && section.classList.contains('chapter-reached');
        }, await section.getAttribute('id'));
        assert.ok(Math.abs(await panel.evaluate(el => el.getBoundingClientRect().top + window.scrollY) - initial.top) < 2,
          'Scroll does not shift text in the document');
        const landed = await panel.boundingBox();
        assert.ok(direction < 0 ? landed.x + landed.width < spine.center : landed.x > spine.center);
        const illustration = section.locator('.history-illustration');
        await illustration.evaluate(el => scrollBy(0, el.getBoundingClientRect().bottom - innerHeight * .15));
        await page.waitForFunction(({ id, side }) => {
          const art = document.querySelector(`#${id} .scene-art`);
          const x = new DOMMatrix(getComputedStyle(art).transform).m41;
          return x * side > 4 && Number(getComputedStyle(art).opacity) < .9;
        }, { id: await section.getAttribute('id'), side: direction });
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.waitForFunction(() => {
        const style = getComputedStyle(document.querySelector('#the-handoff .chapter-panel'));
        return style.transform === 'none' && Number(style.opacity) === 1;
      });
      await page.getByText('Jump to a chapter', { exact: true }).click();
      await answer(page, 'Which rules split the network in November?', page.locator('#bitcoin-sv'), [
        /OP_CHECKDATASIG and OP_CHECKDATASIGVERIFY/, /history that a node’s own rules allowed/, /payments from replaced blocks/i, /rolling checkpoints/,
      ]);
      await answer(page, 'What problem was Stamp trying to solve?', page.locator('#stamp'), [
        /encrypted messages/, /spammer sending thousands of messages would have to pay for every one/,
        /work-backed value transferable/, /payment belongs to a specific message/,
      ]);
      await answer(page, 'What happened during the May 2019 upgrade?', page.locator('#may-2019-schnorr'), [
        /OP_CHECKSIGVERIFY/, /someone exploited a bug/, /could not carry normal payments/,
      ]);
      await answer(page, 'Did development funding activate in May 2020?', page.locator('#may-2020-funding-vote'), [
        /OP_REVERSEBYTES/, /released Bitcoin Cash Node/, /proposal never activated/,
      ]);
      const tracks = await page.locator('#bitcoin-cash .parallel-events li').evaluateAll(items => items.map(el => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        return { left, right, top, bottom };
      }));
      assert.equal(tracks.length, 4);
      assert.ok(tracks.every((a, i) => tracks.slice(i + 1).every(b =>
        a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top
      )), 'Parallel client entries do not overlap');
      await follow(page, 'SegWit2x called off', '/history/#segwit2x');
      assert.equal(await page.locator('#segwit2x .chapter-marker').innerText(), 'November 8, 2017');
      assert.equal(await page.locator('#ver-backs-bitcoin-cash .chapter-marker').innerText(), 'November 9, 2017');
      await answer(page, 'Did the wager settle?', page.locator('#segwit2x'), [
        /1,000 BTC/, /Charlie Lee/, /each took the other side for 250/, /trade fell through/,
      ]);
      assert.equal(await page.locator('#segwit2x .history-junction figcaption').innerText(), 'Planned split suspended');
      await answer(page, 'What did Lotus inherit and where does its ledger begin?', page.locator('#lotus .history-genesis'), [
        /Code inheritance Bitcoin ABC source Lotus V1 source/, /Independent ledger Lotus V1 starts at its own block zero/,
      ]);
      await answer(page, 'What changes in the V2 ledger?', page.locator('#lotus-v2 .history-genesis'), [
        /Code inheritance Lotus V1 and Bitcoin ABC source Lotus V2 source/, /Independent ledger Lotus V2 is designed to start at its own block zero/,
      ]);
      assert.equal(await page.locator('.history-chapter.chapter-reset').count(), 2);
      await answer(page, 'Why did Lotus start over?', page.locator('#lotus-v2'), [
        /larger block reward early on/, /core rules for payments, fees and spending conditions can work together from the first block/,
        /own starting block/, /launch settings are still in development/,
      ]);
      const lineage = page.locator('#lotus-v2 .parallel-events');
      assert.equal(await lineage.getByRole('link').count(), 17);
      for (const id of ['stealth', 'merklix', 'turbine', 'jellyfish', 'firedancer', 'codex32', 'mdbx', 'native-transactions', 'native-vm']) {
        assert.equal(await lineage.locator('#lotus-lineage-' + id + ' a').count(), 1);
      }
      await answer(page, 'Which earlier proposals shaped Lotus?', lineage, [
        /SegWit/, /Johnson Lau/, /Andrew Stone/, /Team Rocket/, /split up validation work/, /EIP-1559/, /Taproot/, /ASERT/,
      ]);
      assert.equal(await page.locator('#bitcoin-cash .junction-fork li').count(), 2);
      await page.locator('#the-avalanche-paper').getByRole('link', { name: 'Share chapter', exact: true }).click();
      await page.waitForURL(url => url.hash === '#the-avalanche-paper');
      await page.getByRole('link', { name: 'Find a chapter', exact: true }).click();
      await follow(page, 'Tulip Trading', '/history/#tulip-trading');
      await answer(page, 'Where did the two-part agreement come from?', page.locator('#hong-kong-roundtable'), [
        /SegWit/, /two megabytes/, /broad support/,
      ]);
      await answer(page, 'What flipped during the BCH listing?', page.locator('#coinbase-lists-bitcoin-cash'), [
        /two minutes and 40 seconds/, /BCH briefly led that exchange by dollars traded/, /at most \$11\.5 million/,
      ]);
      await answer(page, 'What did the regulator verify about Tether?', page.locator('#cftc-tether-order'), [
        /27\.6% of days/, /26-month sample/, /2016 through 2018/,
      ]);
      await answer(page, 'What did The Future of Bitcoin convene?', page.locator('#future-of-bitcoin-meeting'), [
        /David R\. Allen hosted/, /Jason B\. Cox/, /test network/,
      ]);
      await answer(page, 'Who was named and how did the case end?', page.locator('#tulip-trading'), [
        /Amaury Séchet and Jason B\. Cox/, /discontinued it in April 2024/,
      ]);
    },
  },
  {
    name: 'Reader looking for the Christian case in Writing', width: 375, height: 667,
    async visit(page) {
      await follow(page, 'Writing', '/writing/');
      await page.addStyleTag({ content: 'html { font-size: 150%; }' });
      const start = page.getByRole('region', { name: 'Start here' });
      await start.getByRole('link', { name: 'The need for ethical money' }).waitFor();
      const faith = page.getByRole('region', { name: 'Faith, money and power' });
      await faith.getByRole('link', { name: 'Money, Allegiance, and the Kingdom of Heaven' }).click();
      await page.waitForURL(url => url.pathname === '/writing/money-allegiance-and-the-kingdom/');
      await answer(page, 'What is the essay about and what does Lotus guarantee?', page.locator('.archive-note'), [
        /Christian ideas behind Lotus/, /no price peg/, /cannot guarantee/,
      ]);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await follow(page, 'read Lotus updates', '/updates/');
    },
  },
  {
    name: 'Returning reader following project updates', width: 320, height: 568,
    async visit(page) {
      await follow(page, 'Updates', '/updates/');
      await page.addStyleTag({ content: 'html { font-size: 150%; }' });
      await page.getByRole('heading', { name: 'A gameplan for the first meetup' }).waitFor();
      const feedLink = page.getByRole('link', { name: 'Follow updates by RSS' });
      const response = await page.request.get(new URL(await feedLink.getAttribute('href'), page.url()).href);
      assert.ok(response.ok());
      const feed = await page.evaluate(xml => {
        const doc = new DOMParser().parseFromString(xml, 'application/xml');
        return {
          error: Boolean(doc.querySelector('parsererror')),
          title: doc.querySelector('item title')?.textContent,
          id: doc.querySelector('item guid')?.textContent,
        };
      }, await response.text());
      assert.deepEqual(feed, {
        error: false,
        title: 'A gameplan for the first meetup',
        id: 'https://lotus.net/updates/#a-gameplan-for-the-first-meetup',
      });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Updates fits at enlarged text size');
      await follow(page, 'Read the Gameplan', '/gameplan/');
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
        /At first You and a friend/, /Then It spreads faster/,
        /Later As more people nearby already use it, fewer are left to join/,
      ]);
    },
  },
  {
    name: 'Friend looking for a way to try Lotus with someone', width: 390,
    async visit(page) {
      await page.getByRole('heading', { name: 'Money is what we make it.' }).waitFor();
      await follow(page, 'Talk it over with someone you know', '/get-started/#try-with-someone');
      await answer(page, 'What can we actually try together?', page.getByRole('main'), [
        /payment you already make together/, /would they take Lotus for the repair/i,
        /ask what they could spend it on next/i,
      ]);
      await follow(page, 'See how a local group could start', '/gameplan/');
    },
  },
  {
    name: 'Phone visitor looking for people to meet', width: 320, height: 568,
    async visit(page) {
      await page.waitForLoadState('networkidle');
      const menu = page.getByRole('button', { name: 'Menu', exact: true });
      const navigation = page.getByRole('navigation', { name: 'Main', includeHidden: true });
      await menu.and(page.locator(':enabled')).waitFor();
      assert.equal(await menu.getAttribute('aria-expanded'), 'false');
      await menu.focus();
      await page.keyboard.press('Enter');
      await navigation.waitFor({ state: 'visible' });
      await navigation.getByRole('link', { name: /^(Community|Join)$/ }).focus();
      await page.keyboard.press('Escape');
      await navigation.waitFor({ state: 'hidden' });
      assert.equal(await menu.getAttribute('aria-expanded'), 'false');
      assert.ok(await menu.evaluate(button => document.activeElement === button));
      await follow(page, 'Meet the Lotus community', '/community/');
      const main = page.getByRole('main');
      await main.getByRole('heading', { name: /^(Join Lotusia|The Lotus community)$/ }).waitFor();
      assert.equal(await main.locator('form').count(), 0);
      const join = main.getByRole('link', { name: 'Create a Citizens account' });
      const signIn = main.getByRole('link', { name: 'Sign in', exact: true });
      if (hostedReview || process.env.LOTUS_PERSONA_MEMBER_PILOT === '1') {
        assert.equal(await join.getAttribute('href'), '/citizens/');
        assert.equal(await signIn.getAttribute('href'), '/citizens/?signin=1');
      } else {
        assert.equal(await join.count(), 0);
        assert.equal(await signIn.count(), 0);
        assert.equal(await main.getByRole('link', { name: 'Follow updates by RSS' }).getAttribute('href'), '/updates/feed.xml');
        const updates = main.getByRole('link', { name: 'Read Lotus Updates' });
        const bounds = await updates.boundingBox();
        assert.ok(bounds && bounds.y + bounds.height <= 568, 'Updates fits on the first short phone screen');
        await updates.press('Enter');
        await page.waitForURL('**/updates/');
        await page.goBack();
      }
      await page.addStyleTag({ content: 'html { font-size: 150%; }' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Community page fits at enlarged text size');
      await follow(page, 'Follow a recorded payment', '/learn/payment/');
      await page.getByRole('heading', { name: 'Follow a Vase payment' }).waitFor();
    },
  },
  {
    name: 'Visitor looking for something to share', width: 320,
    async visit(page) {
      await follow(page, 'Meet the Lotus community', '/community/');
      await follow(page, 'Print a sheet of Lotus stickers', '/community/stickers/');
      for (const [name, filename] of [['US Letter PDF', 'lotus-stickers-letter.pdf'], ['A4 PDF', 'lotus-stickers-a4.pdf']]) {
        const link = page.getByRole('link', { name, exact: true });
        assert.equal(await link.getAttribute('href'), '/assets/' + filename);
        const response = await page.request.get(new URL('/assets/' + filename, page.url()).href);
        assert.ok(response.ok());
        assert.match(response.headers()['content-type'], /^application\/pdf\b/i);
        assert.equal((await response.body()).subarray(0, 5).toString(), '%PDF-');
      }
      await page.emulateMedia({ media: 'print' });
      assert.equal(await page.getByRole('list', { name: 'Lotus wordmark stickers' }).getByRole('img').count(), 24);
      assert.equal(await page.getByRole('button', { name: 'Print sticker sheet' }).isVisible(), false);
      await page.emulateMedia({ media: 'screen' });
    },
  },
  {
    name: 'Freelancer who wants to talk and get paid', width: 390,
    async visit(page) {
      const paths = page.getByRole('region', { name: 'A wallet to pay. A place to talk.' });
      await answer(page, 'What are Vase and Rapture for?', paths, [
        hostedReview ? /Vase.*Use test XPI to try it with a friend/ : /Vase.*private testing/,
        /Rapture.*wallet with messaging/, /open it at Signet/,
      ]);
      await follow(page, 'Explore Rapture', '/rapture/');
      await answer(page, 'What can I actually try now?', page.getByRole('main'), [
        /Lotus payment path is in private testing/, /direct-message stamp goes to the person receiving the message/,
        /public network.*transaction record/, /Hal Finney proposed|Hal Finney built/, /payment belongs to a specific message/,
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
    name: 'Wallet developer checking an opcode on a phone', width: 320, height: 568,
    async visit(page) {
      await follow(page, 'Run the developer quickstart', '/developers/#quickstart');
      await follow(page, 'Browse the full protocol documentation', '/developers/docs/');
      const search = page.getByRole('searchbox', { name: 'Search documentation' });
      await search.fill('not-a-lotus-instruction');
      await page.getByText('No matches. Try a different term.').waitFor();
      await search.fill('OP_EMITLOG');
      await page.getByRole('link', { name: 'EMITLOG · 0x6c', exact: true }).focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(url => url.hash === '#opcode-6c');
      const instruction = page.locator('#opcode-6c');
      assert.match(await instruction.innerText(), /EMITLOG\s+0x6c/);
      await page.addStyleTag({ content: 'html { font-size: 200%; }' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await instruction.getByRole('link', { name: 'EMITLOG' }).click();
      await page.waitForURL(url => url.hash === '#instruction-6c');
      assert.match(await page.locator('#instruction-6c').innerText(), /off-chain simulation.*invalid on-chain/is);
      await page.locator('.docs-outline summary').click();
      await page.getByRole('link', { name: 'Values and parsing', exact: true }).click();
      await page.waitForURL(url => url.hash === '#values-and-parsing');
      assert.match(await page.locator('#values-and-parsing + p').innerText(), /signed two's-complement little-endian/);
      await page.addStyleTag({ content: 'html { font-size: 200%; }' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'VM chapter fits at enlarged text size');
    },
  },
  {
    name: 'Node operator looking for an actual release', width: 1280,
    async visit(page) {
      await follow(page, 'Find a release', '/downloads/');
      await answer(page, 'Can I join the Lotus testnet?', page.getByRole('main'), [
        /Linux x86-64 prerelease/i, /joined the public seed over WebSocket and synced block 1/i,
        /Vase Web payments are still in private testing/i, /use fresh test keys/i,
      ]);
      const archive = page.getByRole('link', { name: 'Download Linux x86-64 (.tar.gz)' });
      const checksum = page.getByRole('link', { name: 'Download SHA-256 checksums' });
      assert.match(await archive.getAttribute('href'), /^https:\/\/github\.com\/givelotus\/lotusd\/releases\/download\/lotus-v2-0\.34\.1-testnet\.1\/lotus-v2-0\.34\.1-testnet\.1-linux-amd64\.tar\.gz$/);
      assert.ok((await checksum.getAttribute('href')).endsWith('/lotus-v2-0.34.1-testnet.1/SHA256SUMS'));
      await follow(page, 'Find versioned legacy releases and checksums', '/legacy/#releases');
      await answer(page, 'Can I identify a legacy release and its checksums?', page.getByRole('main'), [/v11\.6\.1/, /SHA-256|SHA256/i]);
    },
  },
];

const peerTestnetReview = process.env.LOTUS_PERSONA_PEER_TESTNET === '1';
if (peerTestnetReview) {
  personas.push({
    name: 'First-time testnet reviewer following a real block', width: 320, height: 568,
    async visit(page) {
      const vase = `http://127.0.0.1:${process.env.LOTUS_PEER_WALLET_PORT ?? 5091}/live.html`;
      const explorer = `http://127.0.0.1:${process.env.LOTUS_PEER_EXPLORER_PORT ?? 5092}/`;
      const checkpoint = process.env.VITE_VASE_TESTNET_REVIEW_CHECKPOINT;
      assert.match(checkpoint ?? '', /^[a-f0-9]{64}$/);

      for (const [link, path] of [['Wallets', '/wallets/'], ['Get started', '/get-started/'], ['Explorer', '/developers/explorer/']]) {
        await follow(page, link, path);
        const preview = page.getByRole('region', { name: 'Private testnet', exact: true });
        await answer(page, 'Can I pay here or look up a block?', preview, [/look up a block/, /read-only/]);
        assert.equal(await preview.getByRole('link', { name: 'Check Vase on private testnet' }).getAttribute('href'), vase);
        assert.equal(await preview.getByRole('link', { name: 'Browse the private testnet explorer' }).getAttribute('href'), explorer);
      }
      await page.addStyleTag({ content: 'html { font-size: 200%; }' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const explorerLink = page.getByRole('link', { name: 'Browse the private testnet explorer' });
      await explorerLink.click();
      await page.waitForURL(url => url.origin === new URL(explorer).origin);
      await page.getByText('PRIVATE TESTNET · LOTUS V2 · TEST FUNDS ONLY').waitFor();

      await page.goBack();
      await page.waitForURL(url => url.pathname === '/developers/explorer/');
      const statusLink = page.getByRole('link', { name: 'Check Vase on private testnet' });
      await statusLink.focus();
      const [response] = await Promise.all([
        page.waitForResponse(new URL('/node-profile', vase).href),
        page.keyboard.press('Enter'),
      ]);
      await page.waitForURL(vase);
      await page.getByText('Connected to the private Lotus V2 testnet.').waitFor();
      assert.ok(response.ok());
      const status = await response.json();
      assert.equal(status.profileId, process.env.VITE_VASE_TESTNET_REVIEW_PROFILE);
      assert.equal(status.checkpoint.hash, checkpoint);
      assert.ok(status.peerCount > 0);
      const blockId = Buffer.from(status.rpcAfter.bestblockhash, 'hex').reverse().toString('hex');
      const block = page.getByRole('link', { name: 'View this block in the explorer' });
      assert.equal(await block.getAttribute('href'), explorer + '#/blocks/' + blockId);
      await block.click();
      await page.getByRole('heading', { name: 'Block', exact: true }).waitFor();
      await page.locator('#results').getByText(blockId, { exact: true }).first().waitFor();
    },
  });
}

if (process.env.LOTUS_MERCH_REVIEW === '1') {
  personas.push({
    name: 'Member comparing free membership and monthly sponsorship', width: 320, height: 568,
    async visit(page) {
      await follow(page, 'Gameplan', '/gameplan/');
      await follow(page, 'Preview a Lotusia membership card', '/review/membership/');
      const card = page.getByRole('region', { name: 'Lotusia Citizen' });
      await answer(page, 'What is on a free membership card?', card, [/Community membership card · Sample/]);
      if (process.env.LOTUS_PERSONA_MEMBER_PILOT === '1') {
        assert.equal(await page.getByRole('link', { name: 'Open your member account' }).getAttribute('href'), '/citizens/');
      }
      await page.getByLabel('Recognition').selectOption('Patron');
      await answer(page, 'What changes if I choose recognition?', card, [/Recognition · Patron/]);
      await page.getByLabel('Recognition').selectOption('');
      assert.equal(await card.getByText('Recognition · Patron').count(), 0);
      await page.addStyleTag({ content: 'html { font-size: 150%; }' });
      const checkIn = page.getByText('Preview event check-in', { exact: true });
      await checkIn.focus();
      await page.keyboard.press('Enter');
      await answer(page, 'What would the host scan?', page.locator('.event-pass'), [
        /short-lived code/, /check your admission/, /no scannable code/,
      ]);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Member card and check-in both fit at enlarged text size');
      await follow(page, 'Back to the Gameplan', '/gameplan/#membership');
    },
  });

  personas.push({
    name: 'Meetup organizer looking for Lotus merchandise', width: 320, height: 568,
    async visit(page) {
      await follow(page, 'Community', '/community/');
      await follow(page, 'Preview Lotus merchandise', '/review/merch/');
      await page.addStyleTag({ content: 'html { font-size: 150%; }' });
      const catalog = page.getByRole('main');
      await answer(page, 'What can I get today?', catalog, [
        /Private design preview/i, /Lotus orders are closed/, /Stickers you can print today/,
      ]);
      const shipping = catalog.locator('.delivery');
      await shipping.getByText('Check sample shipping', { exact: true }).focus();
      await page.keyboard.press('Enter');
      const destination = shipping.getByLabel('Delivery region');
      await destination.waitFor();
      const shippingRates = () => shipping.locator('dd').allTextContents();
      assert.deepEqual(await shippingRates(), ['$5.09', '$7.09', '$4.89']);
      await shipping.getByText(/temporary US surcharge of \$0\.40/).waitFor();
      await destination.selectOption('canada');
      assert.deepEqual(await shippingRates(), ['$7.89', '$8.09', '$5.19']);
      assert.equal(await shipping.getByText(/temporary US surcharge/).count(), 0);
      await destination.selectOption('europe');
      await shipping.getByText(/Choose EFTA states for Iceland, Liechtenstein, Norway, and Switzerland/).waitFor();
      await destination.selectOption('efta');
      assert.deepEqual(await shippingRates(), ['$10.39', '$10.79', '$10.39']);
      await destination.selectOption('anz');
      assert.deepEqual(await shippingRates(), ['$8.09', '$8.69', '$5.89']);
      await answer(page, 'Does this cover the whole order?', shipping, [/for one item/, /Product cost, tax and any import charges are extra/, /continental US/]);
      assert.equal(await shipping.getByRole('link', { name: 'See Printful rates and more regions' }).getAttribute('href'), 'https://www.printful.com/shipping');
      assert.equal(await shipping.getByRole('link', { name: 'See UberPrints shipping' }).getAttribute('href'), 'https://www.uberprints.com/help/shipping-and-delivery');
      await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const croppedRegions = await destination.evaluate(select => {
        const style = getComputedStyle(select);
        const text = document.createElement('canvas').getContext('2d');
        text.font = style.fontSize + ' ' + style.fontFamily;
        const available = select.clientWidth - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd);
        return [...select.options].filter(option => text.measureText(option.textContent).width + 20 > available)
          .map(option => option.textContent);
      });
      assert.deepEqual(croppedRegions, [], 'Every delivery region fits alongside the dropdown arrow');
      await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
      const products = [
        ['Lotus tee', /Money is what we make it/, /UberPrints screen printing · 12 tee minimum/, 'See the tee at UberPrints', 'https://www.uberprints.com/products/gildan-ultra-cotton-tee'],
        ['Lotus cap', /We decide what counts/, /One cap minimum/, 'See the cap at Printful', 'https://www.printful.com/custom/hats/dad-hats/classic-dad-cap-yupoong-6245cm'],
        ['Lotus mug', /Money is what we make it/, /One mug minimum/, 'See the mug at Printful', 'https://www.printful.com/custom/products/all/white-glossy-mug'],
        ['Lotus sticker', /We decide what counts/, /One sticker minimum/, 'See the sticker at Printful', 'https://www.printful.com/custom/stickers/die-cut/kiss-cut-stickers'],
      ];
      assert.equal(await catalog.getByRole('article').count(), products.length);
      for (const [name, line, minimum, action, supplier] of products) {
        const product = catalog.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
        await answer(page, `What is the ${name} available as?`, product, [line, minimum]);
        const image = product.getByRole('img');
        await image.scrollIntoViewIfNeeded();
        await image.evaluate(element => element.decode());
        assert.equal(await product.getByRole('link', { name: action }).getAttribute('href'), supplier);
        const file = product.getByRole('link', { name: `Download ${name} sample art (PNG)`, exact: true });
        const [download] = await Promise.all([page.waitForEvent('download'), file.click()]);
        const filename = await file.getAttribute('href');
        assert.equal(download.suggestedFilename(), filename.split('/').at(-1));
        const data = await readFile(await download.path());
        assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        assert.ok(data.includes(Buffer.from('sRGB')));
      }
      const separation = page.getByRole('link', { name: 'Download tee screen-print art (PDF)', exact: true });
      const [download] = await Promise.all([page.waitForEvent('download'), separation.click()]);
      assert.equal(download.suggestedFilename(), 'lotus-tee-one-ink.pdf');
      const pdf = await readFile(await download.path());
      assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
      await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
      for (const [name, evidence] of [
        ['cap', [/standard flat embroidery/i, /Cranberry/, /check the spacing between letters/i]],
        ['mug', [/11 oz/, /keep it away from the handle/i, /dishwasher/i]],
        ['sticker', [/3-inch square backing/, /round cut line/i, /peels cleanly/i]],
      ]) {
        const summary = page.getByText(`Set up a ${name} sample`, { exact: true });
        const panel = catalog.locator('details').filter({ has: summary });
        const setup = panel.getByRole('list');
        await summary.waitFor();
        assert.ok(!await setup.isVisible());
        assert.ok(await summary.evaluate(element => element.getBoundingClientRect().height >= 44));
        await summary.focus();
        await page.keyboard.press('Enter');
        await answer(page, `How would I set up the ${name} sample?`, setup, evidence);
        if (name === 'cap') {
          const artwork = panel.getByRole('img', { name: 'We decide what counts in three widely spaced lines' });
          await artwork.evaluate(element => element.decode());
          const download = catalog.getByRole('link', { name: 'Download Lotus cap sample art (PNG)' });
          assert.equal(await artwork.getAttribute('src'), await download.getAttribute('href'));
          assert.equal(await artwork.evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(84, 36, 78)');
        }
        assert.equal(await summary.evaluate(element => document.activeElement === element), true);
        await page.keyboard.press('Enter');
        assert.ok(!await setup.isVisible());
      }
      const summary = page.getByText('Get a quote for one tee', { exact: true });
      const quote = catalog.locator('details').filter({ has: summary });
      await summary.focus();
      await page.keyboard.press('Enter');
      await answer(page, 'Can I ask for one screen-printed tee?', quote, [/Under 24/, /Screen printing/, /one location, and one color/]);
      assert.equal(await quote.getByRole('link', { name: 'Open the Battle Born quote form' }).getAttribute('href'),
        'https://battlebornclothing.com/pages/request-a-quote');
      const brief = quote.getByRole('link', { name: 'Download the quote brief' });
      await brief.focus();
      const [quoteDownload] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
      assert.equal(quoteDownload.suggestedFilename(), 'lotus-tee-sample-brief.txt');
      const instructions = await readFile(await quoteDownload.path(), 'utf8');
      assert.match(instructions, /quote one adult Gildan Ultra Cotton 2000 tee in Natural/);
      assert.match(instructions, /exclude heat-applied and DTF transfers/);
      assert.match(instructions, /wash test before any larger order/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Merch preview fits at enlarged text size');
      await follow(page, 'Print Lotus stickers', '/community/stickers/');
      await page.getByRole('button', { name: 'Print sticker sheet' }).waitFor();
      const gcpPreview = process.env.LOTUS_PERSONA_GCP_PREVIEW === '1';
      const walletLink = page.getByRole('link', { name: gcpPreview
        ? 'Open Vase Web on the GCP regtest preview' : 'Open Vase Web on private regtest' });
      await follow(page, 'Wallets', '/wallets/');
      const fromWallets = await walletLink.getAttribute('href');
      assert.equal(fromWallets, gcpPreview ? 'http://127.0.0.1:42759/live.html' : `http://127.0.0.1:${Number(process.env.LOTUS_REVIEW_WALLET_PORT ?? 4191)}/live.html`);
      await follow(page, 'Get started', '/get-started/');
      assert.equal(await walletLink.getAttribute('href'), fromWallets);
      assert.equal(await page.getByRole('link', { name: peerTestnetReview ? 'Explorer status' : 'Explorer', exact: true }).getAttribute('href'),
        peerTestnetReview ? '/developers/explorer/' : gcpPreview ? 'http://127.0.0.1:42761/' : `http://127.0.0.1:${Number(process.env.LOTUS_REVIEW_EXPLORER_PORT ?? 4192)}/`);
    },
  });
}

const failures = [];
try {
  const selected = process.env.LOTUS_PERSONA_FILTER
    ? personas.filter(({ name }) => name.includes(process.env.LOTUS_PERSONA_FILTER)) : personas;
  assert.ok(selected.length, 'Expected at least one matching persona');
  for (const { name, width, height = 800, timezoneId, visit } of selected) {
    const page = await browser.newPage({ viewport: { width, height }, timezoneId });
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
