import type { Dashboard } from './api'

export function externalDashboardURL(config: unknown): string | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null
  const url = (config as { url?: unknown }).url
  if (typeof url !== 'string') return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

export function ExternalDashboard({ dashboard }: { dashboard: Dashboard }) {
  const url = externalDashboardURL(dashboard.config)
  if (!url) {
    return <div className="dashboard-empty">This external dashboard has no valid URL configured.</div>
  }
  return (
    <iframe
      className="external-dashboard-frame"
      src={url}
      title={dashboard.title}
      referrerPolicy="strict-origin-when-cross-origin"
    />
  )
}
