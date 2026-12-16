import { useCallback, useEffect, useRef, useState } from 'react'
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
      <label htmlFor="federation-auth-groups">Authorized LDAP Groups (cn) (optional)</label>
      <input id="federation-auth-groups" className="adm-input" value={authGroups} onChange={event => setAuthGroups(event.target.value)} placeholder="group-a, group-b" aria-describedby="federation-auth-groups-help" />
      <small id="federation-auth-groups-help">Enter comma-separated IPA LDAP common names, which may differ from the Rover display names.</small>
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

function CreateFederatedDashboardForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { toast } = useAdmin()
  const [ownerType, setOwnerType] = useState('system')
  const [ownerID, setOwnerID] = useState('system')
  const [dashboardID, setDashboardID] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [upstreamURL, setUpstreamURL] = useState('')
  const [audience, setAudience] = useState('')
  const [view, setView] = useState('')
  const [groupID, setGroupID] = useState('')
  const [authGroups, setAuthGroups] = useState('')
  const [icon, setIcon] = useState('')
  const [bearerToken, setBearerToken] = useState('')
  const [saving, setSaving] = useState(false)

  const create = async () => {
    if (!ownerID.trim() || !dashboardID.trim() || !title.trim() || !upstreamURL.trim() || !audience.trim() || !bearerToken) {
      toast('Owner, dashboard ID, title, target URL, audience, and bearer token are required', 'error')
      return
    }
    setSaving(true)
    let dashboardCreated = false
    try {
      const dashboard = await adminApi<{ auto_id: number }>('POST', '/api/v1/dashboards', {
        owner_type: ownerType,
        owner_id: ownerID.trim(),
        dashboard_id: dashboardID.trim(),
        type: 'federated',
        title: title.trim(),
        description: description.trim() || undefined,
        icon: icon.trim() || undefined,
      })
      dashboardCreated = true
      await adminApi('PUT', `/api/v1/federated-dashboards/${dashboard.auto_id}`, {
        upstream_url: upstreamURL.trim(),
        audience: audience.trim(),
        view: view.trim(),
        groupID: groupID.trim(),
        auth_groups: authGroups.split(',').map(group => group.trim()).filter(Boolean),
        icon: icon.trim(),
        bearer_token: bearerToken,
      })
      toast('Federated dashboard created', 'success')
      onDone()
    } catch (error) {
      if (!(error instanceof AuthError)) {
        const message = error instanceof Error ? error.message : 'Failed to create federated dashboard'
        toast(dashboardCreated ? `Dashboard created, but target settings failed: ${message}` : message, 'error')
        if (dashboardCreated) onDone()
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <h3 className="adm-modal-title">Add Federated Dashboard</h3>
      <label htmlFor="federation-owner-type">Owner Type</label>
      <select id="federation-owner-type" value={ownerType} onChange={event => {
        const nextOwnerType = event.target.value
        setOwnerType(nextOwnerType)
        setOwnerID(nextOwnerType === 'system' ? 'system' : '')
      }}>
        <option value="system">system</option>
        <option value="org">org</option>
        <option value="product">product</option>
        <option value="team">team</option>
      </select>
      <label htmlFor="federation-owner-id">Owner ID</label>
      <input id="federation-owner-id" className="adm-input" value={ownerID} onChange={event => setOwnerID(event.target.value)} disabled={ownerType === 'system'} />
      <label htmlFor="federation-dashboard-id">Dashboard ID</label>
      <input id="federation-dashboard-id" className="adm-input" value={dashboardID} onChange={event => setDashboardID(event.target.value)} autoFocus />
      <label htmlFor="federation-title">Title</label>
      <input id="federation-title" className="adm-input" value={title} onChange={event => setTitle(event.target.value)} />
      <label htmlFor="federation-description">Description (optional)</label>
      <input id="federation-description" className="adm-input" value={description} onChange={event => setDescription(event.target.value)} />
      <label htmlFor="federation-create-upstream-url">Target URL</label>
      <input id="federation-create-upstream-url" className="adm-input" type="url" value={upstreamURL} onChange={event => setUpstreamURL(event.target.value)} placeholder="https://target.example.com" />
      <label htmlFor="federation-create-audience">Audience</label>
      <input id="federation-create-audience" className="adm-input" value={audience} onChange={event => setAudience(event.target.value)} />
      <label htmlFor="federation-create-view">View (optional)</label>
      <input id="federation-create-view" className="adm-input" value={view} onChange={event => setView(event.target.value)} />
      <label htmlFor="federation-create-group-id">Sidebar Group ID (optional)</label>
      <input id="federation-create-group-id" className="adm-input" value={groupID} onChange={event => setGroupID(event.target.value)} />
      <label htmlFor="federation-create-auth-groups">Authorized LDAP Groups (cn) (optional)</label>
      <input id="federation-create-auth-groups" className="adm-input" value={authGroups} onChange={event => setAuthGroups(event.target.value)} placeholder="group-a, group-b" aria-describedby="federation-create-auth-groups-help" />
      <small id="federation-create-auth-groups-help">Enter comma-separated IPA LDAP common names, which may differ from the Rover display names.</small>
      <label htmlFor="federation-create-icon">Icon (optional)</label>
      <input id="federation-create-icon" className="adm-input" value={icon} onChange={event => setIcon(event.target.value)} placeholder="e.g. ChartLineIcon" />
      <label htmlFor="federation-create-bearer-token">Bearer token</label>
      <input id="federation-create-bearer-token" className="adm-input" type="password" value={bearerToken} onChange={event => setBearerToken(event.target.value)} autoComplete="new-password" />
      <div className="adm-modal-actions">
        <button className="adm-btn adm-btn--ghost" disabled={saving} onClick={onCancel}>Cancel</button>
        <button className="adm-btn adm-btn--primary" disabled={saving} onClick={() => void create()}>{saving ? 'Creating…' : 'Create'}</button>
      </div>
    </div>
  )
}

export default function FederatedDashboardsPanel() {
  const { toast, openModal, closeModal, confirm } = useAdmin()
  const [dashboards, setDashboards] = useState<FederatedDashboard[]>([])
  const [loading, setLoading] = useState(true)
  const [deletingID, setDeletingID] = useState<number | null>(null)
  const deleteInProgress = useRef(false)
  const loadRequest = useRef(0)

  const load = useCallback(async (background = false) => {
    const request = ++loadRequest.current
    if (!background) setLoading(true)
    try {
      const dashboards = await adminApi<FederatedDashboard[]>('GET', '/api/v1/federated-dashboards')
      if (request === loadRequest.current) setDashboards(dashboards)
    } catch (error) {
      toast(
        error instanceof AuthError
          ? 'Unable to load federated dashboards. Reauthenticate or check your permissions.'
          : error instanceof Error ? error.message : 'Failed to load federated dashboards',
        'error',
      )
    } finally {
      if (request === loadRequest.current) setLoading(false)
    }
  }, [toast])

  useEffect(() => { void load() }, [load])

  const edit = (dashboard: FederatedDashboard) => {
    openModal(<SettingsForm dashboard={dashboard} onDone={() => { closeModal(); void load() }} onCancel={closeModal} />)
  }

  const add = () => {
    openModal(<CreateFederatedDashboardForm onDone={() => { closeModal(); void load() }} onCancel={closeModal} />)
  }

  const remove = (dashboard: FederatedDashboard) => {
    confirm(`Delete federated dashboard "${dashboard.title}"?`, async () => {
      if (deleteInProgress.current) return
      deleteInProgress.current = true
      setDeletingID(dashboard.auto_id)
      try {
        await adminApi('DELETE', `/api/v1/dashboards/${dashboard.auto_id}`)
        setDashboards(dashboards => dashboards.filter(item => item.auto_id !== dashboard.auto_id))
        toast('Federated dashboard deleted', 'success')
        await load(true)
      } catch (error) {
        toast(
          error instanceof AuthError
            ? 'Unable to delete federated dashboard. Reauthenticate or check your permissions.'
            : error instanceof Error ? error.message : 'Failed to delete federated dashboard',
          'error',
        )
      } finally {
        deleteInProgress.current = false
        setDeletingID(null)
      }
    })
  }

  if (loading) return <div className="adm-loader"><div className="diagram-card__spinner" /></div>

  return (
    <div>
      <div className="adm-toolbar">
        <p className="adm-modal-text">Configure federation targets and access for each dashboard.</p>
        <button className="adm-btn adm-btn--primary" onClick={add}>+ Add Federated Dashboard</button>
      </div>
      {dashboards.length === 0 ? <div className="adm-empty">No federated dashboards configured.</div> : (
        <table className="adm-table adm-table--federated">
          <colgroup>
            <col />
            <col />
            <col className="adm-table--federated__target-url" />
            <col />
            <col />
            <col />
            <col className="adm-table--federated__actions" />
          </colgroup>
          <thead><tr><th>Dashboard</th><th>Owner</th><th>Target URL</th><th>Audience</th><th>Authorized LDAP Groups (cn)</th><th>Bearer Token</th><th>Actions</th></tr></thead>
          <tbody>
            {dashboards.map(dashboard => (
              <tr key={dashboard.auto_id}>
                <td>{dashboard.title}<br /><small>{dashboard.dashboard_id}</small></td>
                <td>{dashboard.owner_type}/{dashboard.owner_id}</td>
                <td>{dashboard.upstream_url || dashboard.legacy_target_id || 'Not configured'}</td>
                <td>{dashboard.audience || '—'}</td>
                <td>{dashboard.auth_groups?.join(', ') || 'All users'}</td>
                <td>{dashboard.has_bearer_token ? 'Configured' : 'Missing'}</td>
                <td>
                  <div className="adm-actions">
                    <button className="adm-icon-btn" title="Edit" aria-label={`Edit ${dashboard.title}`} onClick={() => edit(dashboard)}>&#9998;&#65039;</button>
                    <button className="adm-icon-btn danger" title="Delete" aria-label={`Delete ${dashboard.title}`} disabled={deletingID !== null} onClick={() => remove(dashboard)}>&#128465;&#65039;</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
