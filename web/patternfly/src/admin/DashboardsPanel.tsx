import { useState, useCallback, useEffect, useRef } from 'react'
import { adminApi, AuthError } from './api'
import { useAdmin } from './AdminContext'

interface DiagramConfig {
  position: number
  type: string
  endpoint?: string
  span?: number
  title?: string
  text?: string
  description?: string
  ai_analytics: boolean
}

interface Dashboard {
  auto_id: number
  dashboard_id: string
  owner_type: string
  owner_id: string
  type: string
  title: string
  description?: string
  chat_url?: string
  ai_analytics_url?: string
  default_source?: string
  connection_id?: string
  jira_project?: string
  icon?: string
  category?: string
  config?: unknown
  diagrams?: DiagramConfig[]
}

function parseDiagrams(raw: string): DiagramConfig[] {
  const diagrams: unknown = JSON.parse(raw)
  if (!Array.isArray(diagrams)) throw new Error('Diagrams must be a JSON array')
  const positions = new Set<number>()
  for (const diagram of diagrams) {
    if (!diagram || typeof diagram !== 'object' || Array.isArray(diagram)) {
      throw new Error('Each diagram must be a JSON object')
    }
    const position = (diagram as { position?: unknown }).position
    if (!Number.isInteger(position) || (position as number) < 0) {
      throw new Error('Each diagram requires a non-negative integer position')
    }
    if (positions.has(position as number)) {
      throw new Error(`Duplicate diagram position: ${position}`)
    }
    positions.add(position as number)
  }
  return diagrams as DiagramConfig[]
}

function authGroupsFromConfig(config: unknown): string {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return ''
  const groups = (config as { auth_groups?: unknown }).auth_groups
  return Array.isArray(groups) && groups.every(group => typeof group === 'string') ? groups.join('\n') : ''
}

function configWithoutAuthGroups(config: unknown): unknown {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config
  const { auth_groups: _, ...rest } = config as Record<string, unknown>
  return Object.keys(rest).length > 0 ? rest : undefined
}

function withAuthGroups(config: unknown, authGroups: string): unknown {
  const groups = authGroups.split('\n').map(group => group.trim()).filter(Boolean)
  if (config && typeof config === 'object' && !Array.isArray(config) && Object.prototype.hasOwnProperty.call(config, 'auth_groups')) {
    throw new Error('Use the Authorized LDAP Groups (cn) field instead of config.auth_groups')
  }
  if (groups.length === 0) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) return config
    const { auth_groups: _, ...rest } = config as Record<string, unknown>
    return Object.keys(rest).length > 0 ? rest : undefined
  }
  if (config !== undefined && (!config || typeof config !== 'object' || Array.isArray(config))) {
    throw new Error('Dashboard config must be a JSON object when authorized groups are set')
  }
  return { ...(config as Record<string, unknown> | undefined), auth_groups: groups }
}

export default function DashboardsPanel({ systemOnly = false }: { systemOnly?: boolean }) {
  const { toast, openModal, closeModal, confirm, consumeNavParams } = useAdmin()
  const [items, setItems] = useState<Dashboard[]>([])
  const [loading, setLoading] = useState(false)
  const [ownerType, setOwnerType] = useState<'org' | 'product' | 'team' | 'system'>(systemOnly ? 'system' : 'org')
  const [ownerId, setOwnerId] = useState(systemOnly ? 'system' : '')
  const didInit = useRef(false)

  const load = useCallback(async (ot?: string, oi?: string) => {
    const t = ot || ownerType
    const i = oi || ownerId
    if (!i.trim()) { toast('Enter an Owner ID', 'error'); return }
    setLoading(true)
    try {
      const data = await adminApi<Dashboard[]>(
        'GET',
        `/api/v1/admin/dashboards?owner_type=${t}&owner_id=${encodeURIComponent(i.trim())}`,
      )
      setItems(data)
    } catch (e) {
      if (e instanceof AuthError) return
      toast(e instanceof Error ? e.message : 'Failed', 'error')
    } finally {
      setLoading(false)
    }
  }, [ownerType, ownerId, toast])

  useEffect(() => {
    if (didInit.current) return
    didInit.current = true
    const p = consumeNavParams()
    if (systemOnly) {
      void load('system', 'system')
    } else if (p.ownerType && p.ownerId) {
      const ot = p.ownerType as 'org' | 'product' | 'team'
      setOwnerType(ot)
      setOwnerId(p.ownerId)
      void load(ot, p.ownerId)
    }
  }, [consumeNavParams, load, systemOnly])

  const openAdd = () => {
    let dashOwnerType = ownerType
    let dashOwnerId = ownerId
    let dashboardId = ''
    let type = ''
    let title = ''
    let description = ''
    let icon = ''
    let category = ''
    let externalURL = ''
    let authGroups = ''
    let configJson = ''
    let diagramsJson = '[]'
    const Form = () => {
      const [fOwnerType, setFOwnerType] = useState(dashOwnerType)
      const [fOwnerId, setFOwnerId] = useState(dashOwnerId)
      const [fDashId, setFDashId] = useState(dashboardId)
      const [fType, setFType] = useState(type)
      const [fTitle, setFTitle] = useState(title)
      const [fDesc, setFDesc] = useState(description)
      const [fIcon, setFIcon] = useState(icon)
      const [fCategory, setFCategory] = useState(category)
      const [fExternalURL, setFExternalURL] = useState(externalURL)
      const [fAuthGroups, setFAuthGroups] = useState(authGroups)
      const [fConfig, setFConfig] = useState(configJson)
      const [fDiagrams, setFDiagrams] = useState(diagramsJson)
      const [diagramError, setDiagramError] = useState('')
      dashOwnerType = fOwnerType; dashOwnerId = fOwnerId; dashboardId = fDashId
      type = fType; title = fTitle; description = fDesc; icon = fIcon; category = fCategory
      externalURL = fExternalURL; authGroups = fAuthGroups; configJson = fConfig; diagramsJson = fDiagrams
      return (
        <div>
          <h3 className="adm-modal-title">Add Dashboard</h3>
          {!systemOnly && <label>Owner Type
            <select value={fOwnerType} onChange={e => setFOwnerType(e.target.value as 'org' | 'product' | 'team')}>
              <option value="org">org</option><option value="product">product</option><option value="team">team</option>
            </select>
          </label>}
          {!systemOnly && <label>Owner ID<input value={fOwnerId} onChange={e => setFOwnerId(e.target.value)} /></label>}
          <label>Dashboard ID<input value={fDashId} onChange={e => setFDashId(e.target.value)} autoFocus /></label>
          <label>Type<input value={fType} onChange={e => setFType(e.target.value)} /></label>
          <label>Title<input value={fTitle} onChange={e => setFTitle(e.target.value)} /></label>
          <label>Description<input value={fDesc} onChange={e => setFDesc(e.target.value)} /></label>
          <label>Icon<input value={fIcon} onChange={e => setFIcon(e.target.value)} placeholder="e.g. ChartLineIcon" /></label>
          <label>Category<input value={fCategory} onChange={e => setFCategory(e.target.value)} placeholder="Folder name for sidebar grouping" /></label>
           {fType === 'external' && <label>External URL<input type="url" value={fExternalURL} onChange={e => setFExternalURL(e.target.value)} placeholder="https://dashboard.example.com" required /></label>}
           {fType === 'federated' && <p className="adm-modal-text">Configure the target URL, audience, bearer token, and view under <strong>Admin → Federated Dashboards</strong> after creating this dashboard.</p>}
           {fType !== 'federated' && <>
             <label>Authorized LDAP Groups (cn) (optional)
               <textarea className="adm-input" value={fAuthGroups} onChange={e => setFAuthGroups(e.target.value)} placeholder={'group-a\ngroup-b'} rows={3} aria-describedby="add-dashboard-auth-groups-help" />
             </label>
             <small id="add-dashboard-auth-groups-help">Enter one IPA LDAP common name per line. These names may differ from the Rover display names. Commas are part of a group name.</small>
           </>}
           {fType !== 'external' && fType !== 'federated' && <><label>Config (JSON, optional)</label><textarea className="adm-code-textarea" value={fConfig} onChange={e => setFConfig(e.target.value)} rows={8} placeholder={fType === 'jira-table' ? '{"variables":{"assignee":"currentUser()"},"tabs":[...]}' : undefined} /></>}
          {fType !== 'external' && fType !== 'federated' && fType !== 'jira-table' && <>
            <label htmlFor="add-dashboard-diagrams">Diagrams (JSON)</label>
            <textarea
              id="add-dashboard-diagrams"
              className="adm-code-textarea"
              value={fDiagrams}
              onChange={e => { setFDiagrams(e.target.value); setDiagramError('') }}
              rows={10}
              aria-invalid={!!diagramError}
              aria-describedby="add-dashboard-diagrams-help"
            />
            <small id="add-dashboard-diagrams-help">Enter a JSON array of diagrams. Each diagram needs a unique, non-negative integer position.</small>
            {diagramError && <p className="adm-form-error" role="alert">{diagramError}</p>}
          </>}
          <div className="adm-modal-actions">
            <button className="adm-btn adm-btn--ghost" onClick={closeModal}>Cancel</button>
            <button className="adm-btn adm-btn--primary" onClick={async () => {
              try {
                let diagrams: DiagramConfig[] = []
                if (type !== 'external' && type !== 'federated' && type !== 'jira-table') {
                  try { diagrams = parseDiagrams(diagramsJson) } catch (e) {
                    const message = e instanceof Error ? e.message : 'Invalid diagrams JSON'
                    setDiagramError(message)
                    toast(message, 'error')
                    return
                  }
                }
                let config: unknown
                if (type === 'external') {
                  config = { url: externalURL.trim() }
                } else if (type === 'federated') {
                  config = undefined
                } else {
                  try { config = configJson.trim() ? JSON.parse(configJson) : undefined } catch { toast('Invalid config JSON', 'error'); return }
                }
                if (type !== 'federated') config = withAuthGroups(config, authGroups)
                await adminApi('POST', '/api/v1/dashboards', {
                  owner_type: dashOwnerType, owner_id: dashOwnerId,
                  dashboard_id: dashboardId, type, title,
                  description: description || undefined,
                  icon: icon || undefined,
                  category: category || undefined,
                  config,
                  diagrams,
                })
                toast('Dashboard created', 'success'); closeModal(); void load()
              } catch (e) {
                if (!(e instanceof AuthError)) toast(e instanceof Error ? e.message : 'Failed', 'error')
              }
            }}>Create</button>
          </div>
        </div>
      )
    }
    openModal(<Form />)
  }

  const openEdit = async (d: Dashboard) => {
    let full: Dashboard
    try {
      full = await adminApi<Dashboard>('GET', `/api/v1/admin/dashboards/${d.auto_id}`)
    } catch (e) {
      if (!(e instanceof AuthError)) toast(e instanceof Error ? e.message : 'Failed', 'error')
      return
    }

    let dashboardId = full.dashboard_id
    let type = full.type
    let title = full.title
    let description = full.description || ''
    let chatUrl = full.chat_url || ''
    let aiAnalyticsUrl = full.ai_analytics_url || ''
    let defaultSource = full.default_source || ''
    let jiraProject = full.jira_project || ''
    let icon = full.icon || ''
    let category = full.category || ''
    let configJson = full.config === undefined ? '' : JSON.stringify(configWithoutAuthGroups(full.config), null, 2) ?? ''
    let externalURL = full.type === 'external' && full.config && typeof full.config === 'object' && !Array.isArray(full.config)
      ? String((full.config as { url?: unknown }).url || '')
      : ''
    let authGroups = authGroupsFromConfig(full.config)
    let diagramsJson = JSON.stringify(full.diagrams || [], null, 2)

    const Form = () => {
      const [fDashId, setFDashId] = useState(dashboardId)
      const [fType, setFType] = useState(type)
      const [fTitle, setFTitle] = useState(title)
      const [fDesc, setFDesc] = useState(description)
      const [fChatUrl, setFChatUrl] = useState(chatUrl)
      const [fAiUrl, setFAiUrl] = useState(aiAnalyticsUrl)
      const [fDefaultSrc, setFDefaultSrc] = useState(defaultSource)
      const [fJira, setFJira] = useState(jiraProject)
      const [fIcon, setFIcon] = useState(icon)
      const [fCategory, setFCategory] = useState(category)
      const [fConfig, setFConfig] = useState(configJson)
      const [fExternalURL, setFExternalURL] = useState(externalURL)
      const [fAuthGroups, setFAuthGroups] = useState(authGroups)
      const [fDiagrams, setFDiagrams] = useState(diagramsJson)
      const [diagramError, setDiagramError] = useState('')
      dashboardId = fDashId; type = fType; title = fTitle; description = fDesc
      chatUrl = fChatUrl; aiAnalyticsUrl = fAiUrl; defaultSource = fDefaultSrc
      jiraProject = fJira; icon = fIcon; category = fCategory
      configJson = fConfig; externalURL = fExternalURL; authGroups = fAuthGroups; diagramsJson = fDiagrams
      return (
        <div>
          <h3 className="adm-modal-title">Edit Dashboard #{d.auto_id}</h3>
          <label>Dashboard ID<input value={fDashId} onChange={e => setFDashId(e.target.value)} autoFocus /></label>
          <label>Type<input value={fType} onChange={e => setFType(e.target.value)} /></label>
          <label>Title<input value={fTitle} onChange={e => setFTitle(e.target.value)} /></label>
          <label>Description<input value={fDesc} onChange={e => setFDesc(e.target.value)} /></label>
          <label>Icon<input value={fIcon} onChange={e => setFIcon(e.target.value)} placeholder="e.g. ChartLineIcon" /></label>
          <label>Category<input value={fCategory} onChange={e => setFCategory(e.target.value)} placeholder="Folder name for sidebar grouping" /></label>
          {fType === 'external' ? (
            <label>External URL<input type="url" value={fExternalURL} onChange={e => setFExternalURL(e.target.value)} placeholder="https://dashboard.example.com" required /></label>
          ) : fType === 'federated' ? (
            <p className="adm-modal-text">Manage federation target settings under <strong>Admin → Federated Dashboards</strong>.</p>
          ) : (
            <>
              <label>Config (JSON, optional)</label>
              <textarea
                className="adm-code-textarea"
                value={fConfig}
                onChange={e => setFConfig(e.target.value)}
                rows={8}
              />
            </>
          )}
          {fType !== 'federated' && <>
            <label>Authorized LDAP Groups (cn) (optional)
              <textarea className="adm-input" value={fAuthGroups} onChange={e => setFAuthGroups(e.target.value)} placeholder={'group-a\ngroup-b'} rows={3} aria-describedby="edit-dashboard-auth-groups-help" />
            </label>
            <small id="edit-dashboard-auth-groups-help">Enter one IPA LDAP common name per line. These names may differ from the Rover display names. Commas are part of a group name.</small>
          </>}
          {!systemOnly && <label>Chat URL<input value={fChatUrl} onChange={e => setFChatUrl(e.target.value)} /></label>}
          <label>AI Analytics URL<input value={fAiUrl} onChange={e => setFAiUrl(e.target.value)} /></label>
          {!systemOnly && <label>Default Source<input value={fDefaultSrc} onChange={e => setFDefaultSrc(e.target.value)} /></label>}
          {!systemOnly && <label>Jira Project<input value={fJira} onChange={e => setFJira(e.target.value)} /></label>}
          {fType !== 'external' && fType !== 'federated' && fType !== 'jira-table' && <>
            <label htmlFor="edit-dashboard-diagrams">Diagrams (JSON)</label>
            <textarea
              id="edit-dashboard-diagrams"
              className="adm-code-textarea"
              value={fDiagrams}
              onChange={e => { setFDiagrams(e.target.value); setDiagramError('') }}
              rows={10}
              aria-invalid={!!diagramError}
              aria-describedby="edit-dashboard-diagrams-help"
            />
            <small id="edit-dashboard-diagrams-help">Enter a JSON array of diagrams. Each diagram needs a unique, non-negative integer position.</small>
            {diagramError && <p className="adm-form-error" role="alert">{diagramError}</p>}
          </>}
          <div className="adm-modal-actions">
            <button className="adm-btn adm-btn--ghost" onClick={closeModal}>Cancel</button>
            <button className="adm-btn adm-btn--primary" onClick={async () => {
              let diagrams: DiagramConfig[] = []
              if (type !== 'external' && type !== 'federated' && type !== 'jira-table') {
                try { diagrams = parseDiagrams(diagramsJson) } catch (e) {
                  const message = e instanceof Error ? e.message : 'Invalid diagrams JSON'
                  setDiagramError(message)
                  toast(message, 'error')
                  return
                }
              }
              let config: unknown
              if (type === 'external') {
                config = { url: externalURL.trim() }
              } else if (type === 'federated') {
                config = full.config
              } else {
                try { config = configJson.trim() ? JSON.parse(configJson) : undefined } catch { toast('Invalid config JSON', 'error'); return }
              }
              try {
                if (type !== 'federated') config = withAuthGroups(config, authGroups)
              } catch (error) {
                toast(error instanceof Error ? error.message : 'Invalid authorized groups', 'error')
                return
              }
              try {
                await adminApi('PUT', `/api/v1/dashboards/${d.auto_id}`, {
                  dashboard_id: dashboardId, type, title,
                  description: description || undefined,
                  chat_url: chatUrl || undefined,
                  ai_analytics_url: aiAnalyticsUrl || undefined,
                  default_source: defaultSource || undefined,
                  connection_id: full.connection_id || undefined,
                  jira_project: jiraProject || undefined,
                  icon: icon || undefined,
                  category: category || undefined,
                  config,
                  diagrams,
                })
                toast('Dashboard updated', 'success'); closeModal(); void load()
              } catch (e) {
                if (!(e instanceof AuthError)) toast(e instanceof Error ? e.message : 'Failed', 'error')
              }
            }}>Save</button>
          </div>
        </div>
      )
    }
    openModal(<Form />)
  }

  const handleDelete = (d: Dashboard) => {
    confirm(`Delete dashboard "${d.title}"?`, async () => {
      try {
        await adminApi('DELETE', `/api/v1/dashboards/${d.auto_id}`)
        toast('Dashboard deleted', 'success'); void load()
      } catch (e) {
        if (!(e instanceof AuthError)) toast(e instanceof Error ? e.message : 'Failed', 'error')
      }
    })
  }

  return (
    <div>
      <div className="adm-toolbar">
        {systemOnly ? <span>System-level dashboards are shown to every user.</span> : <>
        <select value={ownerType} onChange={e => setOwnerType(e.target.value as 'org' | 'product' | 'team')}>
          <option value="org">org</option><option value="product">product</option><option value="team">team</option>
        </select>
        <input placeholder="Owner ID" value={ownerId} onChange={e => setOwnerId(e.target.value)} onKeyDown={e => e.key === 'Enter' && load()} />
        <button className="adm-btn adm-btn--primary" onClick={() => load()}>Load</button>
        </>}
        <button className="adm-btn adm-btn--primary" onClick={openAdd}>+ Add Dashboard</button>
      </div>
      {loading ? (
        <div className="adm-loader"><div className="diagram-card__spinner" /></div>
      ) : items.length === 0 ? (
        <div className="adm-empty">No dashboards loaded. Enter an owner and click Load.</div>
      ) : (
        <table className="adm-table">
          <thead>
            <tr><th>#</th><th>Dashboard ID</th><th>Type</th><th>Title</th><th>Diagrams</th><th>Actions</th></tr>
          </thead>
          <tbody>
            {items.map((d, i) => (
              <tr key={d.auto_id}>
                <td>{i + 1}</td>
                <td>{d.dashboard_id}</td>
                <td>{d.type}</td>
                <td>{d.title}</td>
                <td>{d.diagrams?.length ?? 0}</td>
                <td>
                  <div className="adm-actions">
                    <button className="adm-icon-btn" title="Edit" onClick={() => void openEdit(d)}>&#9998;&#65039;</button>
                    <button className="adm-icon-btn" title="Delete" onClick={() => handleDelete(d)}>&#128465;&#65039;</button>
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
