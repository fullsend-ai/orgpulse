import { useEffect, useMemo, useState } from 'react'
import DataTable from './charts/DataTable'
import { fetchJiraTableData, type Dashboard, type JiraTableData } from './api'

interface JiraTableTab {
  id: string
  name: string
  sort?: {
    column: string
    direction: 'asc' | 'desc'
  }
  sortableColumns: string[]
}

function jiraTableTabs(config: unknown): JiraTableTab[] {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return []
  const tabs = (config as { tabs?: unknown }).tabs
  if (!Array.isArray(tabs)) return []
  return tabs.flatMap(tab => {
    if (!tab || typeof tab !== 'object' || Array.isArray(tab)) return []
    const { id, name, fields, sort } = tab as {
      id?: unknown
      name?: unknown
      fields?: unknown
      sort?: { field?: unknown; direction?: unknown }
    }
    if (typeof id !== 'string' || !id || typeof name !== 'string' || !name || !Array.isArray(fields)) return []
    const configuredFields = fields.flatMap(field => {
      if (!field || typeof field !== 'object' || Array.isArray(field)) return []
      const { field: fieldName, label, sortable } = field as { field?: unknown; label?: unknown; sortable?: unknown }
      return typeof fieldName === 'string' && typeof label === 'string'
        ? [{ field: fieldName, label, sortable: sortable === true }]
        : []
    })
    const sortField = typeof sort?.field === 'string' ? configuredFields.find(field => field.field === sort.field && field.sortable) : undefined
    const direction = sort?.direction === 'asc' || sort?.direction === 'desc' ? sort.direction : undefined
    return [{
      id,
      name,
      sortableColumns: configuredFields.filter(field => field.sortable).map(field => field.label),
      ...(sortField && direction ? { sort: { column: sortField.label, direction } } : {}),
    }]
  })
}

export function JiraTableDashboard({ dashboard }: { dashboard: Dashboard }) {
  const tabs = useMemo(() => jiraTableTabs(dashboard.config), [dashboard.config])
  const [activeTab, setActiveTab] = useState('')
  const [data, setData] = useState<JiraTableData | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    setActiveTab(tabs[0]?.id || '')
  }, [dashboard.auto_id, tabs])

  useEffect(() => {
    if (!activeTab) return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setData(null)
    fetchJiraTableData(dashboard.auto_id, activeTab, controller.signal)
      .then(setData)
      .catch(err => {
        if ((err as Error).name !== 'AbortError') setError((err as Error).message || 'Unable to load Jira issues.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [activeTab, dashboard.auto_id, refresh])

  if (tabs.length === 0) {
    return <div className="dashboard-empty">This Jira table dashboard has no configured tabs.</div>
  }
  const selectedTab = tabs.find(tab => tab.id === activeTab)
  const sort = selectedTab
    ? { ...selectedTab.sort, columns: selectedTab.sortableColumns }
    : undefined
  const selectedTabIndex = Math.max(0, tabs.findIndex(tab => tab.id === activeTab))
  const panelID = `jira-table-panel-${dashboard.auto_id}`
  const tabID = (tab: JiraTableTab) => `jira-table-tab-${dashboard.auto_id}-${tab.id}`
  const selectTab = (index: number) => {
    const tab = tabs[index]
    if (!tab) return
    setActiveTab(tab.id)
    document.getElementById(tabID(tab))?.focus()
  }
  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tabs.length - 1
    else return
    event.preventDefault()
    selectTab(next)
  }

  return (
    <section className="jira-table-dashboard" aria-label={dashboard.title}>
      <div className="jira-table-dashboard__tabs" role="tablist" aria-label="Jira tables">
        {tabs.map(tab => (
          <button
            key={tab.id}
            id={tabID(tab)}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            aria-controls={panelID}
            tabIndex={activeTab === tab.id ? 0 : -1}
            className={`jira-table-dashboard__tab${activeTab === tab.id ? ' active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
            onKeyDown={event => onTabKeyDown(event, tabs.indexOf(tab))}
          >
            {tab.name}
          </button>
        ))}
      </div>
      <div id={panelID} className="jira-table-dashboard__content" role="tabpanel" aria-labelledby={tabID(tabs[selectedTabIndex]!)} aria-busy={loading}>
        {loading ? <div className="settings-loader" role="status"><div className="diagram-card__spinner" aria-hidden="true" />Loading Jira issues…</div>
          : error ? <div className="dashboard-empty" role="alert">{error} Check your Jira token and query, then <button type="button" className="adm-btn adm-btn--primary" onClick={() => setRefresh(value => value + 1)}>Retry</button>.</div>
            : data ? <>
              {data.truncated && <div className="jira-table-dashboard__notice" role="status">Showing the first 100 Jira issues. Refine this tab&apos;s JQL query to see fewer results.</div>}
              <DataTable data={data} sort={sort} />
            </>
              : null}
      </div>
    </section>
  )
}
