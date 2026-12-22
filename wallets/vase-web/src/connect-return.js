function isLoopbackHost(hostname) {
  const lower = String(hostname ?? '').toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1';
}

/**
 * Validate a requesting site's origin before offering a return link or fallback
 * navigation from `/connect`.
 */
export function safeReturnOrigin(rawOrigin, { allowLoopback = false } = {}) {
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) return '';
  const trimmed = rawOrigin.trim();
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return '';
  }
  if (url.username || url.password || trimmed !== url.origin) return '';
  if (url.protocol === 'https:') return url.origin;
  if (allowLoopback && url.protocol === 'http:' && isLoopbackHost(url.hostname)) {
    return url.origin;
  }
  return '';
}

/**
 * Attempt to return focus to the requesting site after a `/connect` approval
 * completes. Mobile browsers frequently block `window.close()` on tabs; when
 * `navigateFallback` is true (e.g. user tapped the "Return to <site>" button),
 * fall back to navigating to the verified requesting origin.
 */
export function attemptReturnToOpener(
  win,
  { origin = '', navigateFallback = false, allowLoopback = false } = {},
) {
  const target = safeReturnOrigin(origin, { allowLoopback });
  let focusedOpener = false;
  try {
    if (win?.opener && !win.opener.closed && typeof win.opener.focus === 'function') {
      win.opener.focus();
      focusedOpener = true;
    }
  } catch {
    // Cross-origin opener focus may throw in some browsers.
  }

  try {
    if (typeof win?.close === 'function') {
      win.close();
    }
  } catch {
    // Ignore close errors; mobile browsers often ignore or block window.close().
  }

  const closed = Boolean(win?.closed);
  let navigated = false;
  if (!closed && navigateFallback && target && win?.location) {
    try {
      if (typeof win.location.assign === 'function') {
        win.location.assign(target);
        navigated = true;
      } else if ('href' in win.location) {
        win.location.href = target;
        navigated = true;
      }
    } catch {
      // Ignore navigation errors in restricted environments.
    }
  }

  return {
    closed,
    focusedOpener,
    navigated,
    target,
  };
}
