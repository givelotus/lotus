/**
 * Runs in the fixed-size 400x600 outer popup document on Safari,
 * which owns the toolbar popup lifecycle.
 */
export function installPopupHost(scope) {
  const host = Object.freeze({
    close: () => {
      if (typeof scope?.close === 'function') scope.close();
    },
  });
  scope.vasePopupHost = host;
  return host;
}

if (typeof window !== 'undefined' && window.parent === window) {
  installPopupHost(window);
}
