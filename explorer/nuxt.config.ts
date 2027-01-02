// Lotus Explorer: Nuxt 4 static SPA (no runtime Node server). `npm run generate`
// writes `webui/`, which the Go `explorer/stats` binary embeds and serves with
// `/api/*`, the watch-event SSE feed, and local health probes.
export default defineNuxtConfig({
  compatibilityDate: '2026-01-01',
  extends: ['../web/lotus-ui'],
  ssr: false,
  devtools: { enabled: false },
  telemetry: false,
  spaLoadingTemplate: false,
  css: ['~/assets/css/explorer.css', '~/assets/css/records.css'],
  app: {
    head: {
      htmlAttrs: { lang: 'en', 'data-ui-theme': 'lotus-dark' },
      title: 'Lotus · Explorer',
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width,initial-scale=1' },
        { name: 'theme-color', content: '#0b0e14' },
      ],
      link: [
        { rel: 'icon', type: 'image/png', sizes: '192x192', href: '/favicon.png' },
        { rel: 'apple-touch-icon', href: '/favicon.png' },
        { rel: 'manifest', href: '/manifest.webmanifest' },
      ],
    },
  },
  experimental: {
    appManifest: false,
    // Inline import maps would violate the Explorer CSP (script-src 'self').
    entryImportMap: false,
    // Fetch another page's code when its link is pointed at or focused, not when
    // the link is seen: the tabs of the first page named 30 files, and on a slow
    // line those held up its figures past the 5 seconds a request may take.
    defaults: { nuxtLink: { prefetchOn: { visibility: false, interaction: true } } },
  },
  nitro: {
    preset: 'static',
    // Only the SPA shell; client routes fall back to index.html in the servers.
    prerender: { crawlLinks: false, routes: ['/'] },
  },
  vite: {
    server: { fs: { allow: ['..', '../..'] } },
    build: { target: 'es2022' },
  },
});
