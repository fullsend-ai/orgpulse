export interface DeepLinkTarget {
  endpoint: string
  params: Record<string, string | string[]>
}

export function parseDeepLink(value: string): DeepLinkTarget | null {
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'metric:'
      || url.host !== ''
      || url.hash !== ''
      || !/^\/workflows\/(?:staging|production)\/[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(url.pathname)
    ) return null
    const params = Object.create(null) as Record<string, string | string[]>
    for (const [key, value] of url.searchParams) {
      const current = params[key]
      params[key] = current === undefined ? value : Array.isArray(current) ? [...current, value] : [current, value]
    }
    return { endpoint: url.pathname, params }
  } catch {
    return null
  }
}

export function isDeepLink(value: unknown): value is string {
  return typeof value === 'string' && parseDeepLink(value) !== null
}
