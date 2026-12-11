import { useEffect, useState } from 'react'
import type { Dashboard } from './api'

function federationTargetID(config: unknown): string | null {
 if (!config || typeof config !== 'object' || Array.isArray(config)) return null
 const targetID = (config as { target_id?: unknown }).target_id
 return typeof targetID === 'string' && targetID ? targetID : null
}

function federationTargetConfigured(config: unknown): boolean {
  if (federationTargetID(config)) return true
  if (!config || typeof config !== 'object' || Array.isArray(config)) return false
  const { upstream_url: upstreamURL, audience } = config as { upstream_url?: unknown; audience?: unknown }
  return typeof upstreamURL === 'string' && upstreamURL.trim() !== '' && typeof audience === 'string' && audience.trim() !== ''
}

function federationView(config: unknown): string | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null
  const view = (config as { view?: unknown }).view
  return typeof view === 'string' && view.trim() ? view.trim() : null
}

function frameTokenError(status: number): string {
  if (status === 401) return 'Your session has expired. Reload the page and sign in again.'
  if (status === 403) return 'You do not have access to this federated dashboard.'
  if (status === 404) return 'This federated dashboard is no longer available.'
  if (status === 503) return 'The federated dashboard target is unavailable.'
  return 'Unable to prepare the federated dashboard.'
}

export function FederatedDashboard({ dashboard, gatewayURL, ready }: { dashboard: Dashboard; gatewayURL: string | undefined; ready: boolean }) {
  const targetConfigured = federationTargetConfigured(dashboard.config)
  const view = federationView(dashboard.config)
  const [frameToken, setFrameToken] = useState('')
  const [loadError, setLoadError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!ready && gatewayURL && targetConfigured) {
      const returnURL = new URL(window.location.href)
      returnURL.searchParams.set('dashboard', dashboard.dashboard_id)
      const returnPath = `${returnURL.pathname}${returnURL.search}`
      window.location.assign(`${gatewayURL}/f/bootstrap?return=${encodeURIComponent(returnPath)}`)
      return
    }
    if (!ready || !targetConfigured) return
    const controller = new AbortController()
    setFrameToken('')
    setLoadError('')
    setLoaded(false)
    fetch(`/api/v1/federation/iframe-token/${dashboard.auto_id}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(frameTokenError(response.status))
        return response.json() as Promise<{ token?: unknown }>
      })
      .then(body => {
        if (typeof body.token !== 'string' || !body.token) throw new Error('Federation frame token is missing.')
        setFrameToken(body.token)
      })
      .catch(error => {
        if ((error as Error).name !== 'AbortError') setLoadError((error as Error).message || 'Unable to prepare the federated dashboard.')
      })
    return () => controller.abort()
  }, [dashboard.auto_id, gatewayURL, ready, retry, targetConfigured])

  useEffect(() => {
    if (!ready) return
    const interval = window.setInterval(() => setRetry(value => value + 1), 10 * 60 * 1000)
    return () => window.clearInterval(interval)
  }, [ready])

  useEffect(() => {
    if (!frameToken || loaded || loadError) return
    const timeout = window.setTimeout(() => setLoadError('The federated dashboard did not respond. Please try again.'), 30 * 1000)
    return () => window.clearTimeout(timeout)
  }, [frameToken, loaded, loadError])

  if (!targetConfigured) {
    return <div className="dashboard-empty">This federated dashboard has no federation target configured.</div>
  }
  if (!gatewayURL) {
    return <div className="dashboard-empty">Dashboard federation is not configured.</div>
  }
  if (!ready) {
    return <div className="dashboard-empty" role="status">Preparing your federated dashboard session…</div>
  }
  if (loadError) {
    return <div className="dashboard-empty" role="alert">{loadError} <button type="button" className="adm-btn adm-btn--primary" onClick={() => setRetry(value => value + 1)}>Retry</button></div>
  }
  if (!frameToken) {
    return <div className="dashboard-empty" role="status">Loading federated dashboard…</div>
  }
  return (
    <>
      {!loaded && <div className="dashboard-empty" role="status">Loading federated dashboard…</div>}
      <iframe className="external-dashboard-frame" style={{ visibility: loaded ? 'visible' : 'hidden' }} src={`${gatewayURL}/f/${dashboard.auto_id}/${frameToken}/${view ? `?federation_view=${encodeURIComponent(view)}` : ''}`} title={dashboard.title} referrerPolicy="no-referrer" onLoad={() => setLoaded(true)} />
    </>
  )
}
