import { useCallback, useEffect, useState } from 'react'
import { adminApi, AuthError } from './api'
import { useAdmin } from './AdminContext'

interface FederatedDashboard {
  auto_id: number
  owner_type: string
  owner_id: string
  dashboard_id: string
  title: string
  upstream_url: string
  audience: string
  view?: string
  groupID?: string
  auth_groups?: string[]
  icon?: string
  has_bearer_token: boolean
  legacy_target_id?: string
}

function SettingsForm({ dashboard, onDone, onCancel }: { dashboard: FederatedDashboard; onDone: () => void; onCancel: () => void }) {
  const { toast } = useAdmin()
  const [upstreamURL, setUpstreamURL] = useState(dashboard.upstream_url)
  const [audience, setAudience] = useState(dashboard.audience)
  const [view, setView] = useState(dashboard.view || '')
  const [groupID, setGroupID] = useState(dashboard.groupID || '')
  const [authGroups, setAuthGroups] = useState((dashboard.auth_groups || []).join(', '))
  const [icon, setIcon] = useState(dashboard.icon || '')
  const [bearerToken, setBearerToken] = useState('')
  const [clearBearerToken, setClearBearerToken] = useState(false)
  const [saving, setSaving] = useState(false)

  const save = async () => {
    setSaving(true)
    try {
      await adminApi('PUT', `/api/v1/federated-dashboards/${dashboard.auto_id}`, {
        upstream_url: upstreamURL.trim(),
        audience: audience.trim(),
        view: view.trim(),
        groupID: groupID.trim(),
        auth_groups: authGroups.split(',').map(group => group.trim()).filter(Boolean),
        icon: icon.trim(),
        bearer_token: bearerToken,
        clear_bearer_token: clearBearerToken,
      })
      toast('Federated dashboard settings saved', 'success')
      onDone()
    } catch (error) {
      if (!(error instanceof AuthError)) toast(error instanceof Error ? error.message : 'Failed to save federated dashboard settings', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <h3 className="adm-modal-title">Federated Dashboard: {dashboard.title}</h3>
      <p className="adm-modal-text">The bearer token is stored server-side and never returned after saving.</p>
      <label htmlFor="federation-upstream-url">Target URL</label>
      <input id="federation-upstream-url" className="adm-input" type="url" value={upstreamURL} onChange={event => setUpstreamURL(event.target.value)} placeholder="https://target.example.com" autoFocus />
      <label htmlFor="federation-audience">Audience</label>
      <input id="federation-audience" className="adm-input" value={audience} onChange={event => setAudience(event.target.value)} placeholder="target-service" />
      <label htmlFor="federation-view">View (optional)</label>
      <input id="federation-view" className="adm-input" value={view} onChange={event => setView(event.target.value)} placeholder="team-tracker::org-dashboard" />
      <label htmlFor="federation-group-id">Sidebar Group ID (optional)</label>
      <input id="federation-group-id" className="adm-input" value={groupID} onChange={event => setGroupID(event.target.value)} placeholder="federation-demos" />
      <label htmlFor="federation-auth-groups">Authorized groups (optional)</label>
      <input id="federation-auth-groups" className="adm-input" value={authGroups} onChange={event => setAuthGroups(event.target.value)} placeholder="group-a, group-b" />
      <small>Comma-separated groups. When set, only members of these groups can see and open this dashboard.</small>
      <label htmlFor="federation-icon">Icon (optional)</label>
      <input id="federation-icon" className="adm-input" value={icon} onChange={event => setIcon(event.target.value)} placeholder="e.g. ChartLineIcon" />
      <label htmlFor="federation-bearer-token">Bearer token {dashboard.has_bearer_token ? '(leave blank to keep current token)' : '(required)'}</label>
      <input id="federation-bearer-token" className="adm-input" type="password" value={bearerToken} onChange={event => setBearerToken(event.target.value)} autoComplete="new-password" />
      {dashboard.has_bearer_token && <label className="adm-checkbox"><input type="checkbox" checked={clearBearerToken} onChange={event => setClearBearerToken(event.target.checked)} /> Clear stored bearer token</label>}
      <div className="adm-modal-actions">
        <button className="adm-btn adm-btn--ghost" disabled={saving} onClick={onCancel}>Cancel</button>
        <button className="adm-btn adm-btn--primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  )
}

export default function FederatedDashboardsPanel() {
  const { toast, openModal, closeModal } = useAdmin()
  const [dashboards, setDashboards] = useState<FederatedDashboard[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setDashboards(await adminApi<FederatedDashboard[]>('GET', '/api/v1/federated-dashboards'))
    } catch (error) {
      if (!(error instanceof AuthError)) toast(error instanceof Error ? error.message : 'Failed to load federated dashboards', 'error')
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => { void load() }, [load])

  const edit = (dashboard: FederatedDashboard) => {
    openModal(<SettingsForm dashboard={dashboard} onDone={() => { closeModal(); void load() }} onCancel={closeModal} />)
  }

  if (loading) return <div className="adm-loader"><div className="diagram-card__spinner" /></div>

  return (
    <div>
      <p className="adm-modal-text">Create federated dashboard records under Scoped or System Dashboards, then configure each target here.</p>
      {dashboards.length === 0 ? <div className="adm-empty">No federated dashboards configured.</div> : (
        <table className="adm-table">
          <thead><tr><th>Dashboard</th><th>Owner</th><th>Target URL</th><th>Audience</th><th>Authorized Groups</th><th>Bearer Token</th><th>Actions</th></tr></thead>
          <tbody>
            {dashboards.map(dashboard => (
              <tr key={dashboard.auto_id}>
                <td>{dashboard.title}<br /><small>{dashboard.dashboard_id}</small></td>
                <td>{dashboard.owner_type}/{dashboard.owner_id}</td>
                <td>{dashboard.upstream_url || dashboard.legacy_target_id || 'Not configured'}</td>
                <td>{dashboard.audience || '—'}</td>
                <td>{dashboard.auth_groups?.join(', ') || 'All users'}</td>
                <td>{dashboard.has_bearer_token ? 'Configured' : 'Missing'}</td>
                <td><button className="adm-icon-btn" title="Edit" aria-label={`Edit ${dashboard.title}`} onClick={() => edit(dashboard)}>&#9998;&#65039;</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
