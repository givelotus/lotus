import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const rawPlaywrightModule = process.env.PLAYWRIGHT_MODULE
  ?? new URL('../../../wallets/vase-web/node_modules/playwright/index.mjs', import.meta.url).href;
const playwrightModuleHref = rawPlaywrightModule.startsWith('/')
  ? pathToFileURL(rawPlaywrightModule).href
  : rawPlaywrightModule;
const { chromium } = await import(playwrightModuleHref);

const DEFAULT_LOTUS_URL = 'https://lotus.net';
const DEFAULT_EXPLORER_URL = 'https://explorer.lotus.net';

const VIEWPORTS = [
  { label: '1440x900', width: 1440, height: 900 },
  { label: '1280x720', width: 1280, height: 720 },
  { label: '390x844', width: 390, height: 844 },
];

const ROUTES = {
  marketing: [
    '/',
    '/tour/',
    '/get-started/',
    '/downloads/',
    '/developers/',
    '/faq/',
    '/updates/',
    '/es/',
    '/de/',
    '/vi/',
    '/ja/',
    '/hi/',
  ],
  citizens: [
    '/citizens/',
    '/citizens/?signin=1',
    '/citizens/start-lotus/',
    '/citizens/profile/',
  ],
  explorer: [
    '/',
    '/blocks',
    '/transactions',
    '/tokens',
    '/mining',
    '/economics',
    '/stats',
    '/status',
  ],
};

// Cloudflare adds its analytics script to the pages of lotus.net's hosts, and the
// Explorer's policy blocks it. The owner decided on 2026-12-31 to keep both, so
// this one refusal, as Chromium and as WebKit word it, is no error.
const CLOUDFLARE_SCRIPT_BLOCKED = /^(Loading the script 'https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/[^']+' violates the following Content Security Policy directive: "script-src |Refused to load https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/\S+ because it does not appear in the script-src directive of the Content Security Policy\.$)/;

const CLS_CEILING = 0.02;

function parseArgs(argv) {
  let lotusUrl = DEFAULT_LOTUS_URL;
  let explorerUrl = DEFAULT_EXPLORER_URL;
  let jsonOut = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--lotus-url') {
      const next = argv[i + 1];
      if (!next) throw new Error('Missing value for --lotus-url');
      lotusUrl = next;
      i += 1;
    } else if (arg.startsWith('--lotus-url=')) {
      lotusUrl = arg.slice('--lotus-url='.length);
    } else if (arg === '--explorer-url') {
      const next = argv[i + 1];
      if (!next) throw new Error('Missing value for --explorer-url');
      explorerUrl = next;
      i += 1;
    } else if (arg.startsWith('--explorer-url=')) {
      explorerUrl = arg.slice('--explorer-url='.length);
    } else if (arg === '--json-out') {
      const next = argv[i + 1];
      if (!next) throw new Error('Missing value for --json-out');
      jsonOut = next;
      i += 1;
    } else if (arg.startsWith('--json-out=')) {
      jsonOut = arg.slice('--json-out='.length);
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node web/lotus-net/scripts/qa-web-trio.mjs [--lotus-url <url>] [--explorer-url <url>] [--json-out <path>]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    lotusUrl: lotusUrl.replace(/\/+$/, ''),
    explorerUrl: explorerUrl.replace(/\/+$/, ''),
    jsonOut,
  };
}

function isExpectedHttpStatus(status, responseUrl, routePath) {
  let parsed;
  try {
    parsed = new URL(responseUrl);
  } catch {
    return false;
  }

  // Guest 401 on citizens.lotus.net/api/member is expected and allowed.
  if (
    status === 401
    && (parsed.hostname === 'citizens.lotus.net' || parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    && parsed.pathname === '/api/member'
  ) {
    return true;
  }

  // 404 on /citizens/profile/ without a handle is expected.
  if (
    status === 404
    && routePath === '/citizens/profile/'
    && (
      parsed.pathname === '/citizens/profile/'
      || parsed.pathname === '/citizens/profile'
      || parsed.pathname === '/api/citizens/profile'
    )
  ) {
    return true;
  }

  return false;
}

function isForbiddenLotusWorkerCitizensApi(requestUrl, lotusOrigin) {
  let parsed;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return false;
  }
  const sameLotusHost = parsed.origin === lotusOrigin || parsed.hostname === 'lotus.net';
  if (!sameLotusHost) return false;

  const p = parsed.pathname;
  return (
    p.startsWith('/api/member')
    || p.startsWith('/api/auth/')
    || p === '/api/auth'
    || p.startsWith('/api/v1/citizens/')
    || p === '/api/v1/citizens'
  );
}

async function waitForSurfaceReady(page, surface, routePath) {
  if (surface === 'explorer') {
    await page.locator('#explorer-main').waitFor({ state: 'visible', timeout: 20000 });
    await page
      .waitForFunction(
        () => {
          const main = document.getElementById('explorer-main');
          return Boolean(main && main.getAttribute('aria-busy') !== 'true');
        },
        null,
        { timeout: 20000 },
      )
      .catch(() => {});
  } else if (surface === 'citizens') {
    await page.locator('#site-masthead, header, main, h1').first().waitFor({ state: 'visible', timeout: 15000 });
    if (routePath.startsWith('/citizens/start-lotus')) {
      await page
        .waitForFunction(
          () => document.querySelectorAll('.gl-hero-badges > *').length >= 2,
          null,
          { timeout: 15000 },
        )
        .catch(() => {});
    } else if (routePath.startsWith('/citizens/profile')) {
      await page
        .waitForFunction(
          () => Boolean(document.querySelector('.cp-page h1, main h1')),
          null,
          { timeout: 15000 },
        )
        .catch(() => {});
    } else {
      await page
        .waitForFunction(
          () =>
            Boolean(document.querySelector('main, form, h1, [role="main"]'))
            && !document.querySelector('form.auth-pending'),
          null,
          { timeout: 15000 },
        )
        .catch(() => {});
    }
  } else {
    await page.locator('#site-masthead, header').first().waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('main, #content, h1').first().waitFor({ state: 'visible', timeout: 15000 });
  }

  await page.evaluate(async () => {
    if (document.fonts?.ready) {
      await document.fonts.ready;
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(300);
}

async function runSingleCheck(browser, { surface, baseUrl, lotusOrigin, routePath, viewport }) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
  });

  const consoleErrors = [];
  const pageErrors = [];
  const unexpectedHttpErrors = [];
  const expectedHttpStatuses = [];
  const forbiddenWorkerRequests = [];
  const citizensApiRequests = [];
  const blockedMutations = [];

  try {
    const page = await context.newPage();

    // Strictly read-only safety guard against live citizens.lotus.net.
    await page.route('**/*', async (route) => {
      const req = route.request();
      const method = req.method().toUpperCase();
      let host;
      try {
        host = new URL(req.url()).hostname;
      } catch {
        host = '';
      }
      if (host === 'citizens.lotus.net' && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        blockedMutations.push(`${method} ${req.url()}`);
        await route.abort('blockedbyclient');
        return;
      }
      await route.continue();
    });

    await page.addInitScript(() => {
      const state = {
        total: 0,
        sessionMax: 0,
        entries: [],
      };
      let sessionValue = 0;
      let sessionFirstTs = -1;
      let sessionLastTs = -1;

      function describeNode(node) {
        if (!node || node.nodeType !== 1) return 'unknown';
        const el = node;
        const tag = el.tagName ? el.tagName.toLowerCase() : 'el';
        const id = el.id ? `#${el.id}` : '';
        const cls = typeof el.className === 'string' && el.className.trim()
          ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
          : '';
        return `${tag}${id}${cls}`;
      }

      if (typeof PerformanceObserver !== 'undefined') {
        try {
          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (entry.hadRecentInput) continue;
              const val = Number(entry.value || 0);
              state.total += val;
              if (
                sessionValue > 0
                && entry.startTime - sessionLastTs < 1000
                && entry.startTime - sessionFirstTs < 5000
              ) {
                sessionValue += val;
              } else {
                sessionValue = val;
                sessionFirstTs = entry.startTime;
              }
              sessionLastTs = entry.startTime;
              if (sessionValue > state.sessionMax) {
                state.sessionMax = sessionValue;
              }
              const sources = Array.isArray(entry.sources)
                ? entry.sources.slice(0, 3).map((s) => describeNode(s.node))
                : [];
              state.entries.push({
                value: Number(val.toFixed(5)),
                startTime: Math.round(entry.startTime),
                sources,
              });
            }
          });
          observer.observe({ type: 'layout-shift', buffered: true });
        } catch {
          // LayoutShift observer unsupported
        }
      }
      window.__lotusQaCls = state;
    });

    page.on('pageerror', (err) => {
      pageErrors.push(err?.message || String(err));
    });

    page.on('request', (req) => {
      const reqUrl = req.url();
      if (isForbiddenLotusWorkerCitizensApi(reqUrl, lotusOrigin)) {
        forbiddenWorkerRequests.push(`${req.method()} ${reqUrl}`);
      }
      try {
        const parsed = new URL(reqUrl);
        if (parsed.hostname === 'citizens.lotus.net' && parsed.pathname.startsWith('/api/')) {
          citizensApiRequests.push(`${req.method()} ${reqUrl}`);
        }
      } catch {
        // ignore non-standard URLs
      }
    });

    page.on('response', (res) => {
      const status = res.status();
      if (status < 400) return;
      const resUrl = res.url();
      if (isExpectedHttpStatus(status, resUrl, routePath)) {
        expectedHttpStatuses.push({ status, url: resUrl });
      } else {
        unexpectedHttpErrors.push({
          status,
          method: res.request().method(),
          url: resUrl,
        });
      }
    });

    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (CLOUDFLARE_SCRIPT_BLOCKED.test(text)) return;
      const locUrl = msg.location()?.url || '';
      const statusMatch = text.match(/^Failed to load resource: the server responded with a status of (\d{3})\b/);
      if (statusMatch && locUrl) {
        const code = Number(statusMatch[1]);
        if (isExpectedHttpStatus(code, locUrl, routePath)) {
          return;
        }
      }
      consoleErrors.push(locUrl ? `${text} (${locUrl})` : text);
    });

    const targetUrl = `${baseUrl}${routePath}`;
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForSurfaceReady(page, surface, routePath);

    // 1. Capture CLS BEFORE any scripted scroll.
    const clsReport = await page.evaluate(() => {
      const raw = window.__lotusQaCls || { total: 0, sessionMax: 0, entries: [] };
      const score = Number(Math.max(raw.sessionMax, raw.total).toFixed(5));
      return {
        pageLoadCLS: score,
        entries: raw.entries.slice(0, 8),
      };
    });

    // 2. Check 1: Horizontal overflow.
    const overflowReport = await page.evaluate(() => {
      const scrollWidth = document.documentElement.scrollWidth;
      const clientWidth = document.documentElement.clientWidth;
      const offenders = [];
      if (scrollWidth > clientWidth + 1) {
        const all = document.body ? document.body.querySelectorAll('*') : [];
        for (const el of all) {
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const rect = el.getBoundingClientRect();
          if (rect.right > clientWidth + 1.5 && rect.width > 0) {
            const tag = el.tagName.toLowerCase();
            const id = el.id ? `#${el.id}` : '';
            const cls = typeof el.className === 'string' && el.className.trim()
              ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
              : '';
            offenders.push({
              selector: `${tag}${id}${cls}`,
              right: Math.round(rect.right),
              width: Math.round(rect.width),
            });
          }
        }
        offenders.sort((a, b) => b.right - a.right);
      }
      return {
        scrollWidth,
        clientWidth,
        pass: scrollWidth <= clientWidth + 1,
        offenders: offenders.slice(0, 5),
      };
    });

    // 3. Check 4: Word-boundary visible jargon check.
    const jargonReport = await page.evaluate(() => {
      const pathname = window.location.pathname || '/';
      if (pathname.startsWith('/legacy/') || /^\/[a-z]{2}\/legacy(\/|$)/.test(pathname)) {
        return { skippedLegacy: true, matches: [] };
      }

      const v2Regex = /(?<![a-z0-9/._-])v2(?![a-z0-9])/i;
      const forbiddenJargonRegex = /\b(Codex32|BIP-93|Shamir)\b/;
      const skipSelector = 'script, style, noscript, template, [aria-hidden="true"], [hidden], .hex-hash, code, pre';
      const matches = [];

      if (!document.body) return { skippedLegacy: false, matches };

      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const text = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
        if (text) {
          const parent = node.parentElement;
          if (parent && !parent.closest(skipSelector)) {
            let visible = true;
            let cur = parent;
            while (cur && cur !== document.documentElement) {
              const st = getComputedStyle(cur);
              if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) {
                visible = false;
                break;
              }
              cur = cur.parentElement;
            }
            if (visible) {
              const rect = parent.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) {
                const v2Hit = text.match(v2Regex);
                if (v2Hit) {
                  matches.push({
                    rule: 'v2',
                    token: v2Hit[0],
                    snippet: text.slice(0, 120),
                  });
                }
                const jargonHit = text.match(forbiddenJargonRegex);
                if (jargonHit) {
                  matches.push({
                    rule: 'recovery-jargon',
                    token: jargonHit[0],
                    snippet: text.slice(0, 120),
                  });
                }
              }
            }
          }
        }
        node = walker.nextNode();
      }

      return { skippedLegacy: false, matches };
    });

    // 4. Check 2: Ancestor overflow !== 'visible' clipping + elementsFromPoint(cx, cy) occlusion.
    const clippingAndOcclusionReport = await page.evaluate(async () => {
      const selector = [
        'header a[href]',
        'header button',
        'nav[aria-label] a[href]',
        'nav[aria-label] button',
        '.lotus-btn',
        '.q-btn',
        '.ui-btn',
        '.hero a[href]',
        '.actions a[href]',
        '[class*="cta"] a[href]',
        '[class*="cta"] button',
        'main button',
        'main a[role="button"]',
        'form button[type="submit"]',
      ].join(', ');

      function describe(el) {
        const tag = el.tagName.toLowerCase();
        const id = el.id ? `#${el.id}` : '';
        const cls = typeof el.className === 'string' && el.className.trim()
          ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
          : '';
        const label = (el.getAttribute('aria-label') || el.innerText || el.textContent || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 40);
        return `${tag}${id}${cls}${label ? `("${label}")` : ''}`;
      }

      function isInsideClosedDetails(el) {
        let cur = el;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          const parent = cur.parentElement;
          if (parent && parent.tagName === 'DETAILS' && !parent.hasAttribute('open')) {
            if (cur.tagName !== 'SUMMARY') return true;
          }
          cur = parent;
        }
        return false;
      }

      function isRendered(el) {
        if (el.closest('[hidden], [aria-hidden="true"], [inert], .skip, .explorer-skip')) return false;
        if (isInsideClosedDetails(el)) return false;
        if (typeof el.checkVisibility === 'function') {
          if (
            !el.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true,
              contentVisibilityAuto: true,
            })
          ) {
            return false;
          }
        }
        let cur = el;
        while (cur && cur !== document.documentElement) {
          const st = getComputedStyle(cur);
          if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.05) {
            return false;
          }
          cur = cur.parentElement;
        }
        const rect = el.getBoundingClientRect();
        return rect.width >= 4 && rect.height >= 4;
      }

      const candidates = Array.from(document.querySelectorAll(selector)).filter(isRendered);
      const uniqueControls = Array.from(new Set(candidates)).slice(0, 40);

      const clipped = [];
      const occluded = [];

      for (const el of uniqueControls) {
        const rect = el.getBoundingClientRect();
        const elStyle = getComputedStyle(el);

        // Internal label overflow check on buttons with hidden/clip overflow (ignoring intentional ellipsis pills if not a button)
        if (
          (elStyle.overflowX === 'hidden' || elStyle.overflowX === 'clip')
          && elStyle.textOverflow !== 'ellipsis'
          && el.scrollWidth > el.clientWidth + 2
        ) {
          clipped.push({
            control: describe(el),
            reason: `self overflow-x:${elStyle.overflowX} (scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth})`,
          });
        }

        // Ancestor overflow !== 'visible' clipping walk
        let outOfScrollportX = false;
        let outOfScrollportY = false;
        let anc = el.parentElement;
        while (anc && anc !== document.body && anc !== document.documentElement) {
          const st = getComputedStyle(anc);
          const ox = st.overflowX;
          const oy = st.overflowY;
          if (ox !== 'visible' || oy !== 'visible') {
            const ancRect = anc.getBoundingClientRect();
            const isScrollableX = ox === 'auto' || ox === 'scroll';
            const isScrollableY = oy === 'auto' || oy === 'scroll';

            if (isScrollableX && (rect.left < ancRect.left + 1 || rect.right > ancRect.right - 1)) {
              outOfScrollportX = true;
            }
            if (isScrollableY && (rect.top < ancRect.top + 1 || rect.bottom > ancRect.bottom - 1)) {
              outOfScrollportY = true;
            }

            if (
              !outOfScrollportX
              && (ox === 'hidden' || ox === 'clip')
              && (rect.left < ancRect.left - 1.5 || rect.right > ancRect.right + 1.5)
            ) {
              clipped.push({
                control: describe(el),
                ancestor: describe(anc),
                reason: `clipped horizontally by overflow-x:${ox} (${Math.round(rect.left)}..${Math.round(rect.right)} outside ${Math.round(ancRect.left)}..${Math.round(ancRect.right)})`,
              });
              break;
            }
            if (
              !outOfScrollportY
              && (oy === 'hidden' || oy === 'clip')
              && (rect.top < ancRect.top - 1.5 || rect.bottom > ancRect.bottom + 1.5)
            ) {
              clipped.push({
                control: describe(el),
                ancestor: describe(anc),
                reason: `clipped vertically by overflow-y:${oy} (${Math.round(rect.top)}..${Math.round(rect.bottom)} outside ${Math.round(ancRect.top)}..${Math.round(ancRect.bottom)})`,
              });
              break;
            }
          }
          anc = anc.parentElement;
        }

        if (outOfScrollportX || outOfScrollportY) continue;

        // Scroll control into viewport center if currently outside vertical viewport so elementsFromPoint can test it cleanly.
        let liveRect = el.getBoundingClientRect();
        if (liveRect.top < 0 || liveRect.bottom > window.innerHeight) {
          el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          await new Promise((r) => requestAnimationFrame(r));
          liveRect = el.getBoundingClientRect();
        }

        const cx = liveRect.left + liveRect.width / 2;
        const cy = liveRect.top + liveRect.height / 2;
        if (cx < 1 || cx > window.innerWidth - 1 || cy < 1 || cy > window.innerHeight - 1) {
          continue;
        }

        const stack = document.elementsFromPoint(cx, cy);
        const topHit = stack[0];
        if (!topHit) continue;

        const belongsToControl = el === topHit
          || el.contains(topHit)
          || topHit.closest('a, button, [role="button"]') === el;

        if (!belongsToControl) {
          occluded.push({
            control: describe(el),
            hit: describe(topHit),
            point: [Math.round(cx), Math.round(cy)],
          });
        }
      }

      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      return {
        checkedCount: uniqueControls.length,
        clipped,
        occluded,
      };
    });

    // 5. Check 6 (broken images): ensure any visible lazy images are triggered and verify naturalWidth > 0.
    const brokenImages = await page.evaluate(async () => {
      const imgs = Array.from(document.querySelectorAll('img'));
      const broken = [];
      for (const img of imgs) {
        if (img.closest('[hidden], [aria-hidden="true"]')) continue;
        const st = getComputedStyle(img);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        const src = img.currentSrc || img.getAttribute('src') || '';
        if (!src) continue;

        if (!img.complete) {
          img.scrollIntoView({ block: 'center', behavior: 'instant' });
          await new Promise((resolve) => {
            const done = () => resolve();
            img.addEventListener('load', done, { once: true });
            img.addEventListener('error', done, { once: true });
            setTimeout(done, 4000);
          });
        }

        if (!img.complete || img.naturalWidth === 0) {
          broken.push({
            src,
            alt: img.getAttribute('alt') || '',
          });
        }
      }
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      return broken;
    });

    const enforceZeroWorkerCheck = routePath === '/citizens/' || routePath === '/citizens/start-lotus/' || surface === 'citizens';
    const checks = {
      horizontalOverflow: overflowReport.pass,
      clippingAndOcclusion:
        clippingAndOcclusionReport.clipped.length === 0
        && clippingAndOcclusionReport.occluded.length === 0,
      cls: clsReport.pageLoadCLS <= CLS_CEILING,
      jargon: jargonReport.matches.length === 0,
      zeroWorkerCitizensApi: enforceZeroWorkerCheck ? forbiddenWorkerRequests.length === 0 : true,
      errorFloor:
        consoleErrors.length === 0
        && pageErrors.length === 0
        && brokenImages.length === 0
        && unexpectedHttpErrors.length === 0
        && blockedMutations.length === 0,
    };

    const passed = Object.values(checks).every(Boolean);

    return {
      surface,
      route: routePath,
      url: targetUrl,
      viewport: viewport.label,
      passed,
      checks,
      metrics: {
        scrollWidth: overflowReport.scrollWidth,
        clientWidth: overflowReport.clientWidth,
        overflowOffenders: overflowReport.offenders,
        controlsChecked: clippingAndOcclusionReport.checkedCount,
        clippedControls: clippingAndOcclusionReport.clipped,
        occludedControls: clippingAndOcclusionReport.occluded,
        pageLoadCLS: clsReport.pageLoadCLS,
        clsEntries: clsReport.entries,
        jargonMatches: jargonReport.matches,
        forbiddenWorkerRequests,
        citizensApiRequestCount: citizensApiRequests.length,
        consoleErrors,
        pageErrors,
        brokenImages,
        unexpectedHttpErrors,
        expectedHttpStatuses,
        blockedMutations,
      },
    };
  } catch (err) {
    return {
      surface,
      route: routePath,
      url: `${baseUrl}${routePath}`,
      viewport: viewport.label,
      passed: false,
      navigationError: err?.message || String(err),
      checks: {
        horizontalOverflow: false,
        clippingAndOcclusion: false,
        cls: false,
        jargon: false,
        zeroWorkerCitizensApi: false,
        errorFloor: false,
      },
      metrics: {
        consoleErrors,
        pageErrors,
        unexpectedHttpErrors,
        forbiddenWorkerRequests,
        blockedMutations,
      },
    };
  } finally {
    await context.close();
  }
}

function formatFailureReasons(result) {
  if (result.navigationError) return `nav-error: ${result.navigationError}`;
  const reasons = [];
  const m = result.metrics;
  if (!result.checks.horizontalOverflow) {
    reasons.push(`overflow(${m.scrollWidth}>${m.clientWidth})`);
  }
  if (!result.checks.clippingAndOcclusion) {
    if (m.clippedControls.length > 0) reasons.push(`clipped(${m.clippedControls.length})`);
    if (m.occludedControls.length > 0) reasons.push(`occluded(${m.occludedControls.length})`);
  }
  if (!result.checks.cls) {
    reasons.push(`CLS(${m.pageLoadCLS}>${CLS_CEILING})`);
  }
  if (!result.checks.jargon) {
    reasons.push(`jargon(${m.jargonMatches.map((x) => x.token).join(',')})`);
  }
  if (!result.checks.zeroWorkerCitizensApi) {
    reasons.push(`worker-api(${m.forbiddenWorkerRequests.length})`);
  }
  if (!result.checks.errorFloor) {
    if (m.consoleErrors.length > 0) reasons.push(`console(${m.consoleErrors.length})`);
    if (m.pageErrors.length > 0) reasons.push(`pageerror(${m.pageErrors.length})`);
    if (m.brokenImages.length > 0) reasons.push(`img(${m.brokenImages.length})`);
    if (m.unexpectedHttpErrors.length > 0) {
      reasons.push(`http(${m.unexpectedHttpErrors.map((e) => e.status).join(',')})`);
    }
    if (m.blockedMutations.length > 0) reasons.push(`mutation(${m.blockedMutations.length})`);
  }
  return reasons.join('; ');
}

async function main() {
  const { lotusUrl, explorerUrl, jsonOut } = parseArgs(process.argv.slice(2));
  const lotusOrigin = new URL(lotusUrl).origin;

  const tasks = [];
  for (const routePath of ROUTES.marketing) {
    tasks.push({ surface: 'marketing', baseUrl: lotusUrl, routePath });
  }
  for (const routePath of ROUTES.citizens) {
    tasks.push({ surface: 'citizens', baseUrl: lotusUrl, routePath });
  }
  for (const routePath of ROUTES.explorer) {
    tasks.push({ surface: 'explorer', baseUrl: explorerUrl, routePath });
  }

  const startedAt = new Date().toISOString();
  const browser = await chromium.launch({ headless: true });
  const results = [];

  try {
    for (const task of tasks) {
      // Run the 3 viewports concurrently per route to keep load gentle (<=3 concurrent requests) and deterministic.
      const routeResults = await Promise.all(
        VIEWPORTS.map((viewport) =>
          runSingleCheck(browser, {
            ...task,
            lotusOrigin,
            viewport,
          }),
        ),
      );
      for (const res of routeResults) {
        results.push(res);
        const statusTag = res.passed ? 'PASS' : 'FAIL';
        const detail = res.passed
          ? `CLS=${res.metrics.pageLoadCLS} w=${res.metrics.scrollWidth}/${res.metrics.clientWidth}`
          : formatFailureReasons(res);
        console.log(
          `[${statusTag}] ${res.surface.padEnd(9)} ${res.viewport.padEnd(9)} ${res.route.padEnd(24)} ${detail}`,
        );
      }
    }
  } finally {
    await browser.close();
  }

  const finishedAt = new Date().toISOString();
  const passedCount = results.filter((r) => r.passed).length;
  const failedResults = results.filter((r) => !r.passed);

  console.log('\n=== Lotus Web Trio Frustration-Metric Summary ===');
  console.log(`Lotus URL:    ${lotusUrl}`);
  console.log(`Explorer URL: ${explorerUrl}`);
  console.log(`Total checks: ${results.length} (${passedCount} passed, ${failedResults.length} failed)`);

  if (failedResults.length > 0) {
    console.log('\n--- Detailed Failures ---');
    for (const fail of failedResults) {
      console.log(`* [${fail.surface}] ${fail.route} @ ${fail.viewport}: ${formatFailureReasons(fail)}`);
      const m = fail.metrics;
      if (m.overflowOffenders?.length) {
        console.log(`    overflow offenders: ${JSON.stringify(m.overflowOffenders)}`);
      }
      if (m.clippedControls?.length) {
        console.log(`    clipped controls:   ${JSON.stringify(m.clippedControls)}`);
      }
      if (m.occludedControls?.length) {
        console.log(`    occluded controls:  ${JSON.stringify(m.occludedControls)}`);
      }
      if (!fail.checks.cls && m.clsEntries?.length) {
        console.log(`    CLS entries:        ${JSON.stringify(m.clsEntries)}`);
      }
      if (m.jargonMatches?.length) {
        console.log(`    jargon matches:     ${JSON.stringify(m.jargonMatches)}`);
      }
      if (m.forbiddenWorkerRequests?.length) {
        console.log(`    forbidden worker:   ${JSON.stringify(m.forbiddenWorkerRequests)}`);
      }
      if (m.consoleErrors?.length) {
        console.log(`    console errors:     ${JSON.stringify(m.consoleErrors)}`);
      }
      if (m.pageErrors?.length) {
        console.log(`    page errors:        ${JSON.stringify(m.pageErrors)}`);
      }
      if (m.brokenImages?.length) {
        console.log(`    broken images:      ${JSON.stringify(m.brokenImages)}`);
      }
      if (m.unexpectedHttpErrors?.length) {
        console.log(`    HTTP >= 400:        ${JSON.stringify(m.unexpectedHttpErrors)}`);
      }
    }
  }

  const report = {
    startedAt,
    finishedAt,
    lotusUrl,
    explorerUrl,
    summary: {
      total: results.length,
      passed: passedCount,
      failed: failedResults.length,
    },
    results,
  };

  if (jsonOut) {
    const outPath = resolve(jsonOut);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`\nWrote JSON report to ${outPath}`);
  }

  if (failedResults.length > 0) {
    process.exitCode = 1;
  }
}

await main();
