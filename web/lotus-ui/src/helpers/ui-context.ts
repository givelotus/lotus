import { getCurrentInstance, inject, provide } from 'vue'
import type { Component, InjectionKey } from 'vue'

/**
 * Router-agnostic route target matching string URLs and structured route
 * location objects (compatible with `vue-router` `RouteLocationRaw` without
 * importing `vue-router`).
 */
export type UiRouteLocation = string | Record<string, unknown>

export const UI_LINK_COMPONENT_KEY = Symbol.for(
  'givelotus:ui-link-component',
) as InjectionKey<Component | string>

/** Provide a custom router-link component (e.g. `RouterLink` or `NuxtLink`) to descendant UI primitives. */
export function provideUiLinkComponent(component: Component | string): void {
  provide(UI_LINK_COMPONENT_KEY, component)
}

/**
 * Resolve the link component to render when `to` is passed on `UiButton` or
 * `UiListItem`:
 * 1. Explicit `override` prop (`linkComponent`)
 * 2. Injected `UI_LINK_COMPONENT_KEY` provider
 * 3. Globally registered `RouterLink` / `router-link` / `NuxtLink` component
 * 4. `null` (caller falls back to native `<a>`)
 */
export function useUiLinkComponent(
  override?: () => Component | string | undefined,
): () => Component | string | null {
  const injected = inject(UI_LINK_COMPONENT_KEY, null)
  const instance = getCurrentInstance()
  return () => {
    const explicit = override?.()
    if (explicit) return explicit
    if (injected) return injected
    const globalComponents = instance?.appContext.components
    if (globalComponents) {
      const candidate =
        globalComponents.RouterLink ??
        globalComponents['router-link'] ??
        globalComponents.NuxtLink ??
        globalComponents['nuxt-link']
      if (candidate) return candidate
    }
    return null
  }
}

export type UiTranslator = (key: string) => string

export const DEFAULT_UI_LABELS: Readonly<Record<string, string>> = Object.freeze({
  close: 'Close',
  clear: 'Clear',
  remove: 'Remove',
  toggleOptions: 'Toggle options',
  noResults: 'No results',
})

export const UI_TRANSLATE_KEY = Symbol.for(
  'givelotus:ui-translate',
) as InjectionKey<UiTranslator>

/** Provide an optional host translator for built-in accessible UI control labels. */
export function provideUiTranslate(translate: UiTranslator): void {
  provide(UI_TRANSLATE_KEY, translate)
}

/**
 * Resolve a built-in accessible label using:
 * 1. Explicit prop value (e.g. `closeLabel`, `clearLabel`, `removeLabel`)
 * 2. Optional injected `UI_TRANSLATE_KEY` translator
 * 3. Built-in English fallback (`DEFAULT_UI_LABELS`)
 */
export function useUiTranslate(): (
  key: string,
  explicitLabel?: string,
  fallback?: string,
) => string {
  const injected = inject(UI_TRANSLATE_KEY, null)
  return (key: string, explicitLabel?: string, fallback?: string): string => {
    if (explicitLabel !== undefined && explicitLabel.length > 0) {
      return explicitLabel
    }
    if (typeof injected === 'function') {
      const translated = injected(key)
      if (typeof translated === 'string' && translated.length > 0) {
        return translated
      }
    }
    return fallback ?? DEFAULT_UI_LABELS[key] ?? key
  }
}
