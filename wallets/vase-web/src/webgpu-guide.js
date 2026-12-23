export const DESKTOP_MINER_RELEASES_URL = 'https://lotus.net/downloads/#release-miner';

export function detectBrowserEnvironment(nav = globalThis.navigator) {
  const ua = String(nav?.userAgent ?? '');
  const platform = String(nav?.userAgentData?.platform ?? nav?.platform ?? '');

  let os = 'other';
  let osLabel = '';
  if (/Android/i.test(ua)) {
    os = 'android';
    osLabel = 'Android';
  } else if (/iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && Number(nav?.maxTouchPoints ?? 0) > 1)) {
    os = 'ios';
    osLabel = 'iOS';
  } else if (/Linux/i.test(platform) || /Linux/i.test(ua)) {
    os = 'linux';
    osLabel = 'Linux';
  } else if (/Win/i.test(platform) || /Windows/i.test(ua)) {
    os = 'windows';
    osLabel = 'Windows';
  } else if (/Mac/i.test(platform) || /Macintosh|Mac OS X/i.test(ua)) {
    os = 'macos';
    osLabel = 'macOS';
  }

  let browser = 'other';
  let browserLabel = 'your browser';
  let scheme = '';

  if (Boolean(nav?.brave) || /Brave/i.test(ua)) {
    browser = 'brave';
    browserLabel = 'Brave';
    scheme = 'brave';
  } else if (/Edg\//i.test(ua)) {
    browser = 'edge';
    browserLabel = 'Edge';
    scheme = 'edge';
  } else if (/Vivaldi/i.test(ua)) {
    browser = 'vivaldi';
    browserLabel = 'Vivaldi';
    scheme = 'vivaldi';
  } else if (/OPR\//i.test(ua)) {
    browser = 'opera';
    browserLabel = 'Opera';
    scheme = 'opera';
  } else if (/Firefox\//i.test(ua)) {
    browser = 'firefox';
    browserLabel = 'Firefox';
  } else if (/Chrome\/|Chromium\//i.test(ua)) {
    browser = 'chrome';
    browserLabel = /Chromium\//i.test(ua) ? 'Chromium' : 'Chrome';
    scheme = 'chrome';
  } else if (/Safari\//i.test(ua)) {
    browser = 'safari';
    browserLabel = 'Safari';
  }

  return { browser, browserLabel, scheme, os, osLabel };
}

export function isWebGpuAdapterError(message = '') {
  return /no webgpu adapter|webgpu is unavailable|webgpu.*not available/i.test(String(message));
}

export function webGpuSetupGuide(env = detectBrowserEnvironment()) {
  const { browser, browserLabel, scheme, os, osLabel } = env;
  const where = osLabel ? `${browserLabel} on ${osLabel}` : browserLabel;

  if (scheme) {
    if (os === 'linux') {
      return {
        title: `WebGPU is disabled in ${where}`,
        summary: 'On Linux, the native desktop GPU miner is recommended — it uses your GPU directly without experimental browser flags.',
        preferDesktopMiner: true,
        stepsHeading: `Or try enabling WebGPU in ${browserLabel} (experimental on Linux)`,
        steps: [
          {
            prefix: 'Open',
            code: `${scheme}://settings/system`,
            suffix: 'and turn on Use graphics acceleration when available.',
          },
          {
            prefix: 'Open',
            code: `${scheme}://flags/#enable-unsafe-webgpu`,
            suffix: 'and set it to Enabled.',
          },
          {
            prefix: 'Open',
            code: `${scheme}://flags/#enable-vulkan`,
            suffix: 'and set it to Enabled.',
          },
          {
            prefix: 'Click Relaunch, then check',
            code: `${scheme}://gpu`,
            suffix: 'to confirm WebGPU says Hardware accelerated.',
          },
        ],
        warning: `Warning: #enable-vulkan switches ${browserLabel}’s compositor to Vulkan and can cause blank pages on some Linux GPU drivers. If pages stop rendering, set #enable-vulkan back to Default (or launch ${browserLabel} with --disable-features=Vulkan).`,
        tip: 'Click any address above to copy it into your address bar.',
        desktopMinerUrl: DESKTOP_MINER_RELEASES_URL,
      };
    }

    if (os === 'android') {
      return {
        title: `Enable WebGPU in ${where}`,
        summary: `Update ${browserLabel} to the latest version and enable WebGPU in flags.`,
        steps: [
          {
            prefix: 'Open',
            code: `${scheme}://flags/#enable-unsafe-webgpu`,
            suffix: 'and set it to Enabled.',
          },
          {
            prefix: 'Tap Relaunch and reload this page.',
          },
        ],
        tip: 'Click the address above to copy it into your address bar.',
        desktopMinerUrl: DESKTOP_MINER_RELEASES_URL,
      };
    }

    return {
      title: `Enable WebGPU in ${where}`,
      summary: `Turn on graphics acceleration and WebGPU in ${browserLabel}.`,
      steps: [
        {
          prefix: 'Open',
          code: `${scheme}://settings/system`,
          suffix: 'and turn on Use graphics acceleration when available.',
        },
        {
          prefix: 'Open',
          code: `${scheme}://flags/#enable-unsafe-webgpu`,
          suffix: 'and set it to Enabled.',
        },
        {
          prefix: 'Click Relaunch, then check',
          code: `${scheme}://gpu`,
          suffix: 'to confirm WebGPU is Hardware accelerated.',
        },
      ],
      tip: os === 'windows'
        ? 'Click any address above to copy it. On dual-GPU PCs, set your browser to High performance in Windows Settings → System → Display → Graphics.'
        : 'Click any address above to copy it into your address bar.',
      desktopMinerUrl: DESKTOP_MINER_RELEASES_URL,
    };
  }

  if (browser === 'firefox') {
    const steps = [
      {
        prefix: 'Open',
        code: 'about:config',
        suffix: 'in the address bar and accept the risk prompt.',
      },
      {
        prefix: 'Search for',
        code: 'dom.webgpu.enabled',
        suffix: 'and toggle it to true.',
      },
    ];
    if (os === 'linux') {
      steps.push({
        prefix: 'If WebGPU still shows unavailable on Linux, also set',
        code: 'gfx.webgpu.ignore-blocklist',
        suffix: 'to true.',
      });
    }
    steps.push({
      prefix: 'Restart Firefox and reload this page (or try Chrome / Brave with WebGPU enabled).',
    });
    return {
      title: `Enable WebGPU in ${where}`,
      summary: 'Firefox disables WebGPU on some systems by default.',
      steps,
      tip: 'Click any setting name above to copy it.',
      desktopMinerUrl: DESKTOP_MINER_RELEASES_URL,
    };
  }

  if (browser === 'safari') {
    const steps = os === 'ios'
      ? [
          { prefix: 'Open iOS Settings → Apps → Safari → Advanced → Feature Flags.' },
          { prefix: 'Turn on WebGPU, then reload this page.' },
        ]
      : [
          { prefix: 'Open Safari → Settings → Advanced and enable Show features for web developers.' },
          { prefix: 'Open Safari → Settings → Feature Flags, enable WebGPU, and reload this page.' },
        ];
    return {
      title: `Enable WebGPU in ${where}`,
      summary: 'Make sure Safari is up to date and WebGPU is enabled in Feature Flags.',
      steps,
      tip: '',
      desktopMinerUrl: DESKTOP_MINER_RELEASES_URL,
    };
  }

  return {
    title: 'Enable WebGPU to mine in your browser',
    summary: 'Browser mining requires WebGPU with hardware acceleration enabled.',
    steps: [
      { prefix: 'Turn on hardware / graphics acceleration in your browser settings.' },
      { prefix: 'Use a current version of Chrome, Brave, Edge, Firefox, or Safari with WebGPU enabled.' },
    ],
    tip: '',
    desktopMinerUrl: DESKTOP_MINER_RELEASES_URL,
  };
}
