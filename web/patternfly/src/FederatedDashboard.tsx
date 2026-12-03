import { useEffect, useState } from 'react'
import type { Dashboard } from './api'

function federationTargetID(config: unknown): string | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null
  const targetID = (config as { target_id?: unknown }).target_id
  return typeof targetID === 'string' && targetID ? targetID : null
}

export function FederatedDashboard({ dashboard, gatewayURL }: { dashboard: Dashboard; gatewayURL: string | undefined }) {
  const [ready] = useState(() => new URLSearchParams(window.location.search).get('federation_ready') === '1')
  const targetID = federationTargetID(dashboard.config)

  useEffect(() => {
    if (!ready) return
    const params = new URLSearchParams(window.location.search)
    params.delete('federation_ready')
    const search = params.toString()
    window.history.replaceState(null, '', search ? `${window.location.pathname}?${search}` : window.location.pathname)
  }, [ready])

  useEffect(() => {
    if (ready || !gatewayURL || !targetID) return
    const returnPath = `${window.location.pathname}${window.location.search}`
    window.location.assign(`${gatewayURL}/f/bootstrap?return=${encodeURIComponent(returnPath)}`)
  }, [gatewayURL, ready, targetID])

  if (!targetID) {
    return <div className="dashboard-empty">This federated dashboard has no federation target configured.</div>
  }
  if (!gatewayURL) {
    return <div className="dashboard-empty">Dashboard federation is not configured.</div>
  }
  if (!ready) {
    return <div className="dashboard-empty">Preparing your federated dashboard session…</div>
  }
  return <iframe className="external-dashboard-frame" src={`${gatewayURL}/f/${dashboard.auto_id}/`} title={dashboard.title} referrerPolicy="no-referrer" />
}
