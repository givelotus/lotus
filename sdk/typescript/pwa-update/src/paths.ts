export interface UpdatablePathOptions {
  /**
   * Scope base pathname. Defaults to `'/'`.
   */
  basePath?: string;
  /**
   * Relative or root-relative alias paths that map to the same wallet shell
   * (for example `['live.html']` or `['/live.html']`).
   * Defaults to `['/live.html']`.
   */
  aliases?: readonly string[];
  /**
   * Whether the scope root (`basePath`) itself is updatable. Defaults to `true`.
   */
  includeRoot?: boolean;
}

const DEFAULT_BASE_PATH = '/';
const DEFAULT_ALIASES: readonly string[] = ['/live.html'];

function normalizeBasePath(basePath: string): string {
  if (!basePath || basePath === '/') return '/';
  const withLeading = basePath.startsWith('/') ? basePath : `/${basePath}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

function resolvePathname(basePath: string, entry: string): string {
  const normalizedBase = normalizeBasePath(basePath);
  const url = new URL(entry, `https://lotus.invalid${normalizedBase}`);
  return url.pathname;
}

/**
 * Returns the deduplicated list of pathnames eligible for PWA shell updates.
 */
export function updatableWalletPathnames(options: UpdatablePathOptions = {}): string[] {
  const basePath = normalizeBasePath(options.basePath ?? DEFAULT_BASE_PATH);
  const includeRoot = options.includeRoot ?? true;
  const aliases = options.aliases ?? DEFAULT_ALIASES;

  const paths: string[] = [];
  if (includeRoot) {
    paths.push(basePath);
  }
  for (const alias of aliases) {
    if (!alias) continue;
    const resolved = resolvePathname(basePath, alias);
    if (!paths.includes(resolved)) {
      paths.push(resolved);
    }
  }
  return paths;
}

/**
 * Checks whether a document pathname is eligible for root/alias PWA updates.
 * Exact pathname matching is enforced: query strings, hashes, and unexpected
 * trailing slashes are rejected.
 */
export function isUpdatableWalletPath(
  pathname: string,
  options: UpdatablePathOptions = {},
): boolean {
  if (!pathname || pathname.includes('?') || pathname.includes('#')) {
    return false;
  }
  return updatableWalletPathnames(options).includes(pathname);
}

/**
 * Resolves the deduplicated list of full URLs handled as wallet shell entrypoints
 * under a Service Worker registration scope (scope root, start URL, and aliases).
 */
export function walletPaths(
  scope: string,
  startUrl: string = './',
  aliases: readonly string[] = [],
): string[] {
  const resolvedScope = new URL(scope).href;
  const resolvedStart = new URL(startUrl, resolvedScope).href;
  const urls = [
    resolvedScope,
    resolvedStart,
    ...aliases.map((alias) => new URL(alias, resolvedScope).href),
  ];
  return [...new Set(urls)];
}

/**
 * Checks whether a window client URL (ignoring any `#fragment`) matches one of
 * the allowed wallet entry URLs. URLs with query strings are rejected unless
 * explicitly listed in `allowedUrls`.
 */
export function isAllowedWalletClientUrl(
  clientUrl: string,
  allowedUrls: readonly string[],
): boolean {
  if (!clientUrl) return false;
  const withoutHash = clientUrl.split('#', 1)[0] ?? '';
  return allowedUrls.includes(withoutHash);
}
