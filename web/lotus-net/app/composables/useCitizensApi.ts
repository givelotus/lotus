export function useCitizensApi() {
  const raw = useRuntimeConfig().public.citizensApiOrigin
  const origin = typeof raw === 'string' ? raw.replace(/\/+$/, '') : ''

  const url = (path: string): string => {
    if (!origin || !path.startsWith('/')) return path
    return `${origin}${path}`
  }

  const fetch = <T = unknown>(
    path: string,
    options: Parameters<typeof $fetch<T>>[1] = {},
  ): Promise<T> =>
    $fetch<T>(url(path), {
      ...(origin ? { credentials: 'include' as const } : {}),
      ...options,
    })

  return { origin, url, fetch }
}
