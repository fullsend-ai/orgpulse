import { buildBody, buildDiagramBody, hasTypeParams, resolveTypeParams, type TypeParams } from './diagramRequest'
import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { OutlinedQuestionCircleIcon } from '@patternfly/react-icons'
import { fetchDataFreshness, fetchDiagramData, fetchTeamConfig, type Dashboard, type Diagram, type Repo, type WorkitemProject } from '../api'
import DiagramCard from './DiagramCard'
import LineChart from './LineChart'
import BarChart from './BarChart'
import DoughnutChart from './DoughnutChart'
import SankeyChart from './SankeyChart'
import StatsGrid from './StatsGrid'
import DataTable from './DataTable'
import KnotsDiagram from './KnotsDiagram'
import StageDoughnut from './StageDoughnut'
import ScatterChart from './ScatterChart'
import StagesDiagram from './StagesDiagram'
import TimelineDiagram from './TimelineDiagram'
import DashboardDivider from './DashboardDivider'
import TextBox, { type TextBoxData } from './TextBox'
import RFEJourney from './RFEJourney'
import { Portal } from '../Portal'
import { sanitizeHtml } from '../sanitizeHtml'
import { cleanDiagramLabel } from './diagramLabel'
import { parseDeepLink, type DeepLinkTarget } from './deepLink'

type DiagramType =
  | 'table' | 'barChart' | 'stats' | 'knots' | 'info'
  | 'stagedoughnut' | 'sankey' | 'doughnut' | 'line'
  | 'scatter' | 'stages' | 'bar'
  | 'timeline' | 'text' | 'rfe-journey'

const CACHE_TTL_MS = 30 * 60 * 1000
const NO_TYPE_PARAMS: TypeParams = { params: {}, missing: [] }

interface CacheEntry { data: unknown; timestamp: number }

export interface DataLink {
  label: string
  url: string
}

export interface ExtraSourceLabel {
  field: string
  label: string
  link?: string
}

export interface ExtraSource {
  template: string
  labels: ExtraSourceLabel[]
  rows: Array<Record<string, unknown>>
}

interface ExtraConfigEntry {
  field?: string
  labels?: ExtraSourceLabel[]
  location?: string
  template?: string
  type?: string
}

interface ExtraBlock {
  config?: ExtraConfigEntry[]
  data?: Record<string, Array<Record<string, unknown>>>
}

interface DeepLinkState {
  loading: boolean
  error: string | null
  noData: boolean
  data: Record<string, unknown> | null
  type: DiagramType | null
  label: string | null
  description: string | null
  documentationUrl: string | null
  warning: string | null
}

function documentationURL(response: Record<string, unknown>, label: string | null, description: string | null): string | null {
  const configured = response.documentation_url ?? response.documentationUrl
  const linked = typeof configured === 'string'
    ? configured
    : (label || '').match(/<a\b[^>]*href\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>/i)?.[1]
      || (description || '').match(/<a\b[^>]*href\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>/i)?.[1]
  if (typeof linked !== 'string') return null
  try {
    const url = new URL(linked)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

function extractExtraSources(diagramData: Record<string, unknown>): ExtraSource[] {
  const extra = diagramData.extra as ExtraBlock | undefined
  if (!extra?.config || !extra?.data) return []
  const sources: ExtraSource[] = []
  for (const cfg of extra.config) {
    if (cfg.type !== 'openList' || !cfg.field || !cfg.template) continue
    const rows = extra.data[cfg.field]
    if (!Array.isArray(rows) || rows.length === 0) continue
    sources.push({ template: cfg.template, labels: cfg.labels || [], rows })
  }
  return sources
}

function dashboardRequestParams(config: unknown): Record<string, unknown> {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return {}
  const params = (config as Record<string, unknown>).params
  if (!params || typeof params !== 'object' || Array.isArray(params)) return {}
  return params as Record<string, unknown>
}

interface DiagramState {
  loading: boolean
  dataUpdatedAt?: number
  error: string | null
  noData: boolean
  data: unknown | null
  type: DiagramType | null
  label: string | null
  description: string | null
  warning: string | null
  datalinks: DataLink[]
  extraSources: ExtraSource[]
}

interface DiagramGridProps {
  dashboard: Dashboard
  repos: Repo[]
  selectedRepos: string[]
  projects: WorkitemProject[]
  selectedProjects: string[]
  timeRange: string
  customFrom: string
  customTo: string
  scope?: Record<string, unknown>
}

function dataUpdatedAt(value: unknown): number | undefined {
  const responses = Array.isArray(value) ? value : [value]
  const timestamps = responses
    .map(item => item && typeof item === 'object' ? Number((item as Record<string, unknown>).lastupdate) : 0)
    .filter(timestamp => Number.isFinite(timestamp) && timestamp > 0)
  return timestamps.length > 0 ? Math.min(...timestamps) : undefined
}


type LineControlValue = string | number | boolean

export function renderDiagramContent(
  type: DiagramType,
  data: Record<string, unknown>,
  lineControlValues?: Record<string, LineControlValue>,
  onLineControlChange?: (param: string, value: LineControlValue) => void,
  onDeepLink?: (href: string) => void,
  requestBody?: Record<string, unknown>,
) {
  switch (type) {
    case 'line': return <LineChart data={data} controlValues={lineControlValues} onControlChange={onLineControlChange} />
    case 'bar': case 'barChart': return <BarChart data={data} />
    case 'doughnut': return <DoughnutChart data={data} />
    case 'sankey': return <SankeyChart data={data} />
    case 'stats': return <StatsGrid data={data} />
    case 'table': return <DataTable data={data} onDeepLink={onDeepLink} />
    case 'knots': return <KnotsDiagram data={data} />
    case 'stagedoughnut': return <StageDoughnut data={data} />
    case 'scatter': return <ScatterChart data={data} />
    case 'stages': return <StagesDiagram data={data} />
    case 'timeline': return <TimelineDiagram data={data} />
    case 'text': return <TextBox data={data as TextBoxData} onDeepLink={onDeepLink} />
    case 'rfe-journey': return <RFEJourney data={data} requestBody={requestBody} />
    case 'info':
      return <div className="diagram-info-message">{(data as { message?: string }).message || ''}</div>
    default:
      return <div style={{ color: '#EE0000' }}>Unknown diagram type: {type}</div>
  }
}

function DeepLinkDrawer({
  target,
  requestBody,
  standardRequestBody,
  onClose,
  onDeepLink,
}: {
  target: DeepLinkTarget
  requestBody: Record<string, unknown>
  standardRequestBody: Record<string, unknown>
  onClose: () => void
  onDeepLink: (href: string) => void
}) {
  const [state, setState] = useState<DeepLinkState>({
    loading: true,
    error: null,
    noData: false,
    data: null,
    type: null,
    label: null,
    description: null,
    documentationUrl: null,
    warning: null,
  })
  const [reload, setReload] = useState(0)
  const [lineControlValues, setLineControlValues] = useState<Record<string, LineControlValue>>({})
  const [helpVisible, setHelpVisible] = useState(false)
  const [helpPosition, setHelpPosition] = useState({ top: 0, left: 0 })
  const drawerRef = useRef<HTMLElement | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)

  const drawerRequest = useMemo(() => {
    const request = { ...requestBody }
    for (const [key, value] of Object.entries(lineControlValues)) {
      if (!(key in standardRequestBody)) request[key] = value
    }
    return request
  }, [lineControlValues, requestBody, standardRequestBody])

  const showHelp = useCallback((event: React.MouseEvent<HTMLElement> | React.FocusEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    setHelpPosition({ top: rect.bottom + 8, left: Math.max(8, rect.right - 280) })
    setHelpVisible(true)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setState({
      loading: true,
      error: null,
      noData: false,
      data: null,
      type: null,
      label: null,
      description: null,
      documentationUrl: null,
      warning: null,
    })
    fetchDiagramData(target.endpoint, drawerRequest, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        const jsonData = typeof result === 'string' ? JSON.parse(result) : result
        if (!jsonData || (jsonData as { error?: unknown }).error) {
          setState(prev => ({ ...prev, loading: false, noData: true }))
          return
        }
        if (Array.isArray(jsonData)) {
          setState(prev => ({ ...prev, loading: false, error: 'Workflow responses must contain exactly one diagram.' }))
          return
        }
        const resp = jsonData as Record<string, unknown>
        let data = (resp.data || {}) as Record<string, unknown>
        if (resp.options && !data.options) data = { ...data, options: resp.options }
        if (resp.subtype) data = { ...data, subtype: resp.subtype }
        const label = typeof resp.label === 'string' ? resp.label : null
        const description = typeof resp.description === 'string' ? resp.description : null
        setState({
          loading: false,
          error: null,
          noData: false,
          data,
          type: resp.type as DiagramType,
          label,
          description,
          documentationUrl: documentationURL(resp, label, description),
          warning: typeof resp.warning === 'string' ? resp.warning : null,
        })
      })
      .catch(error => {
        if ((error as Error).name !== 'AbortError') {
          setState(prev => ({ ...prev, loading: false, error: 'Unable to render this metric. Please try again.' }))
        }
      })
    return () => controller.abort()
  }, [drawerRequest, reload, target])

  useEffect(() => setHelpVisible(false), [target])

  useEffect(() => {
    closeButtonRef.current?.focus()
  }, [])

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      event.nativeEvent.stopImmediatePropagation()
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = drawerRef.current?.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    if (!focusable || focusable.length === 0) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }, [onClose])

  const cleanLabel = cleanDiagramLabel(state.label)

  return (
    <Portal>
      <div className="deep-link-overlay" onClick={onClose}>
        <aside ref={drawerRef} className="deep-link-drawer" role="dialog" aria-modal="true" aria-label="Metric details" onClick={event => event.stopPropagation()} onKeyDown={handleKeyDown}>
          <div className="deep-link-drawer__header">
            {cleanLabel ? <span dangerouslySetInnerHTML={{ __html: sanitizeHtml(cleanLabel) }} /> : <span>Metric details</span>}
            <div className="deep-link-drawer__actions">
              {(state.description || state.documentationUrl) && (
                state.documentationUrl ? (
                  <a
                  className="deep-link-drawer__help"
                  href={state.documentationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="More information"
                  aria-describedby={helpVisible ? 'deep-link-metric-help' : undefined}
                  onMouseEnter={showHelp}
                  onMouseLeave={() => setHelpVisible(false)}
                  onFocus={showHelp}
                  onBlur={() => setHelpVisible(false)}
                >
                  <OutlinedQuestionCircleIcon aria-hidden="true" />
                  </a>
                ) : (
                  <button
                    type="button"
                    className="deep-link-drawer__help"
                    aria-label="More information"
                    aria-describedby={helpVisible ? 'deep-link-metric-help' : undefined}
                    onMouseEnter={showHelp}
                    onMouseLeave={() => setHelpVisible(false)}
                    onFocus={showHelp}
                    onBlur={() => setHelpVisible(false)}
                  >
                    <OutlinedQuestionCircleIcon aria-hidden="true" />
                  </button>
                )
              )}
              <button type="button" className="deep-link-drawer__reload" title="Reload metric" aria-label="Reload metric" onClick={() => setReload(value => value + 1)}>&#x21bb;</button>
              <button ref={closeButtonRef} type="button" className="deep-link-drawer__close" aria-label="Close metric details" onClick={onClose}>&times;</button>
            </div>
          </div>
          {helpVisible && (state.description || state.documentationUrl) && (
            <div id="deep-link-metric-help" className="deep-link-drawer__tooltip" role="tooltip" style={helpPosition}>
              {state.description && <div>{state.description.replace(/<[^>]*>/g, '')}</div>}
              {state.documentationUrl && <a href={state.documentationUrl} target="_blank" rel="noopener noreferrer">Click for more information ↗</a>}
            </div>
          )}
          {state.warning && <div className="diagram-card__warning">{state.warning}</div>}
          {state.loading ? (
            <div className="deep-link-drawer__status" role="status" aria-live="polite">
              <div className="deep-link-drawer__spinner" aria-hidden="true" />
              <div>Loading metric...</div>
            </div>
          ) : state.error ? (
            <div className="deep-link-drawer__status deep-link-drawer__status--error" role="alert">
              <div>{state.error}</div>
              <button type="button" aria-label="Try again" onClick={() => setReload(value => value + 1)}>&#x21bb;</button>
            </div>
          ) : state.noData ? (
            <div className="deep-link-drawer__status">No data available for this time period</div>
          ) : state.data !== null && state.type && (
            <div className="deep-link-drawer__content">
              {renderDiagramContent(
                state.type,
                state.data,
                lineControlValues,
                (param, value) => setLineControlValues(values => ({ ...values, [param]: value })),
                onDeepLink,
                drawerRequest,
              )}
            </div>
          )}
        </aside>
      </div>
    </Portal>
  )
}

export default function DiagramGrid({
  dashboard, repos, selectedRepos, projects, selectedProjects, timeRange, customFrom, customTo, scope,
}: DiagramGridProps) {
  const [states, setStates] = useState<Record<string, DiagramState>>({})
  const [lineControlValues, setLineControlValues] = useState<Record<string, Record<string, LineControlValue>>>({})
  const lineControlValuesRef = useRef<Record<string, Record<string, LineControlValue>>>({})
  const abortRef = useRef<AbortController | null>(null)
  const cacheRef = useRef<Map<string, CacheEntry>>(new Map())
  const computedBody = useMemo(
    () => buildBody(dashboard, repos, selectedRepos, projects, selectedProjects, timeRange, customFrom, customTo, scope),
    [dashboard, repos, selectedRepos, projects, selectedProjects, timeRange, customFrom, customTo, scope],
  )
  const journeyBodyKey = dashboard.type === 'rfe-journey' ? JSON.stringify(computedBody) : null
  const journeyBody = useMemo<Record<string, unknown> | null>(
    () => journeyBodyKey === null ? null : JSON.parse(journeyBodyKey),
    [journeyBodyKey],
  )
  const body = journeyBody ?? computedBody
  const needsTypeParams = hasTypeParams(dashboard.type)
  const requestParams = useMemo(() => dashboardRequestParams(dashboard.config), [dashboard.config])
  const [typeParams, setTypeParams] = useState<TypeParams | null>(needsTypeParams ? null : NO_TYPE_PARAMS)
  const [lastCollectedAt, setLastCollectedAt] = useState<string | null | undefined>(undefined)
  const [deepLink, setDeepLink] = useState<DeepLinkTarget | null>(null)
  const deepLinkTriggerRef = useRef<HTMLElement | null>(null)

  const handleDeepLink = useCallback((href: string) => {
    const target = parseDeepLink(href)
    if (!target) return
    if (deepLink === null && document.activeElement instanceof HTMLElement) {
      deepLinkTriggerRef.current = document.activeElement
    }
    setDeepLink(target)
  }, [deepLink])

  const closeDeepLink = useCallback(() => {
    setDeepLink(null)
    requestAnimationFrame(() => deepLinkTriggerRef.current?.focus())
  }, [])

  const deepLinkRequest = useMemo(
    () => {
      if (!deepLink) return null
      const request = buildDiagramBody(body, typeParams?.params ?? {}, { params: {} }, requestParams)
      for (const [key, value] of Object.entries(deepLink.params)) {
        if (!(key in request)) request[key] = value
      }
      return request
    },
    [body, deepLink, requestParams, typeParams],
  )

  useEffect(() => {
    if (dashboard.owner_type === 'system') {
      setLastCollectedAt(null)
      return
    }
    let cancelled = false
    setLastCollectedAt(undefined)
    fetchDataFreshness(dashboard.owner_type, dashboard.owner_id)
      .then(result => { if (!cancelled) setLastCollectedAt(result.last_collected_at || null) })
      .catch(() => { if (!cancelled) setLastCollectedAt(null) })
    return () => { cancelled = true }
  }, [dashboard.owner_type, dashboard.owner_id])

  useEffect(() => {
    if (!needsTypeParams) {
      setTypeParams(NO_TYPE_PARAMS)
      return
    }
    let cancelled = false
    setTypeParams(null)
    const config = dashboard.owner_type === 'team'
      ? fetchTeamConfig(dashboard.owner_id).catch(() => ({}))
      : Promise.resolve({})
    config.then(cfg => { if (!cancelled) setTypeParams(resolveTypeParams(dashboard.type, cfg)) })
    return () => { cancelled = true }
  }, [needsTypeParams, dashboard.type, dashboard.owner_type, dashboard.owner_id])

  const loadDiagram = useCallback(
    async (diagram: Diagram, body: Record<string, unknown>, signal: AbortSignal) => {
      const cacheKey = diagram.endpoint + '|' + JSON.stringify(body)
      const cached = cacheRef.current.get(cacheKey)
      if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) return cached
      const result = await fetchDiagramData(diagram.endpoint, body, signal)
      const entry = { data: result, timestamp: Date.now() }
      cacheRef.current.set(cacheKey, entry)
      return entry
    }, [],
  )

  const buildDiagramRequest = useCallback(
    (diagram: Diagram, id: string) => {
      const requestBody = { ...body }
      for (const [key, value] of Object.entries(lineControlValuesRef.current[id] || {})) {
        if (!(key in requestBody)) requestBody[key] = value
      }
      return buildDiagramBody(requestBody, typeParams?.params ?? {}, diagram, requestParams)
    },
    [body, typeParams, requestParams],
  )

  const loadAllDiagrams = useCallback(async () => {
    if (!dashboard.diagrams?.length || !typeParams) return
    if (abortRef.current) abortRef.current.abort()
    if (dashboard.type === 'rfe-journey' && typeParams.missing.length > 0) {
      setStates({})
      return
    }
    const controller = new AbortController()
    abortRef.current = controller

    setStates(() => {
      const next: Record<string, DiagramState> = {}
      dashboard.diagrams!.forEach(d => {
        if (d.type === 'divider') return
        const id = `diagram${d.position}`
        next[id] = { loading: true, error: null, noData: false, data: null, type: null, label: d.title || null, description: d.description || null, warning: null, datalinks: [], extraSources: [] }
      })
      return next
    })

    await Promise.all(
      dashboard.diagrams.filter(diagram => diagram.type !== 'divider').map(async diagram => {
        if (controller.signal.aborted) return
        const id = `diagram${diagram.position}`
        try {
          const { data: result } = await loadDiagram(diagram, buildDiagramRequest(diagram, id), controller.signal)
          if (controller.signal.aborted) return

          if (!result || (typeof result === 'string' && result.trim() === '')) {
            setStates(prev => ({ ...prev, [id]: { ...prev[id]!, loading: false, noData: true, data: null, type: null, datalinks: [], extraSources: [] } }))
            return
          }

          const jsonData = typeof result === 'string' ? JSON.parse(result) : result

          if (jsonData.error) {
            setStates(prev => ({ ...prev, [id]: { ...prev[id]!, loading: false, noData: true, data: null, type: null, datalinks: [], extraSources: [], label: jsonData.label || prev[id]!.label } }))
            return
          }

          if (Array.isArray(jsonData)) {
            setStates(prev => ({ ...prev, [id]: { ...prev[id]!, loading: false, error: 'Workflow responses must contain exactly one diagram.', data: null, type: null, datalinks: [], extraSources: [] } }))
          } else {
            const resp = jsonData as Record<string, unknown>
            let diagramData = (resp.data || {}) as Record<string, unknown>
            if (resp.options && !diagramData.options) diagramData = { ...diagramData, options: resp.options }
            if (resp.subtype) diagramData.subtype = resp.subtype
            const links = Array.isArray(resp.datalinks) ? resp.datalinks as DataLink[] : []
            const extras = extractExtraSources(diagramData)
            setStates(prev => ({
              ...prev,
              [id]: { ...prev[id]!, loading: false, dataUpdatedAt: dataUpdatedAt(resp), data: diagramData, type: resp.type as DiagramType, label: (resp.label as string) || prev[id]!.label, description: (resp.description as string) || prev[id]!.description, warning: (resp.warning as string) || null, datalinks: links, extraSources: extras },
            }))
          }
        } catch (err) {
          if ((err as Error).name === 'AbortError') return
          setStates(prev => ({ ...prev, [id]: { ...prev[id]!, loading: false, error: 'Unable to render this diagram. Please try adjusting the date range and reload.' } }))
        }
      }),
    )
  }, [dashboard, typeParams, loadDiagram, buildDiagramRequest])

  useEffect(() => {
    loadAllDiagrams()
    return () => { abortRef.current?.abort() }
  }, [loadAllDiagrams])

  const handleReload = useCallback(
    (dId: string, diagram: Diagram, keepContent = false) => {
      const diagramBody = buildDiagramRequest(diagram, dId)
      cacheRef.current.delete(diagram.endpoint + '|' + JSON.stringify(diagramBody))
      setStates(prev => ({ ...prev, [dId]: { ...prev[dId]!, loading: !keepContent, dataUpdatedAt: undefined, error: null, noData: false } }))

      const controller = abortRef.current || new AbortController()
      abortRef.current = controller
      loadDiagram(diagram, diagramBody, controller.signal)
        .then(({ data: result }) => {
          if (controller.signal.aborted) return
          const jsonData = typeof result === 'string' ? JSON.parse(result as string) : result
          if (!jsonData || jsonData.error) {
            setStates(prev => ({ ...prev, [dId]: { ...prev[dId]!, loading: false, noData: true, data: null, type: null, datalinks: [], extraSources: [] } }))
            return
          }
          if (Array.isArray(jsonData)) {
            setStates(prev => ({ ...prev, [dId]: { ...prev[dId]!, loading: false, error: 'Workflow responses must contain exactly one diagram.', data: null, type: null, datalinks: [], extraSources: [] } }))
          } else {
            const resp = jsonData as Record<string, unknown>
            let diagramData = (resp.data || {}) as Record<string, unknown>
            if (resp.options && !diagramData.options) diagramData = { ...diagramData, options: resp.options }
            if (resp.subtype) diagramData.subtype = resp.subtype
            const links = Array.isArray(resp.datalinks) ? resp.datalinks as DataLink[] : []
            const extras = extractExtraSources(diagramData)
            setStates(prev => ({ ...prev, [dId]: { ...prev[dId]!, loading: false, dataUpdatedAt: dataUpdatedAt(resp), data: diagramData, type: resp.type as DiagramType, label: (resp.label as string) || prev[dId]!.label, warning: (resp.warning as string) || null, datalinks: links, extraSources: extras } }))
          }
        })
        .catch(err => {
          if ((err as Error).name === 'AbortError') return
          setStates(prev => ({ ...prev, [dId]: { ...prev[dId]!, loading: false, error: 'Failed to reload diagram.' } }))
        })
    },
    [buildDiagramRequest, loadDiagram],
  )

  const handleLineControlChange = useCallback(
    (dId: string, diagram: Diagram, param: string, value: LineControlValue) => {
      const next = { ...lineControlValuesRef.current, [dId]: { ...lineControlValuesRef.current[dId], [param]: value } }
      lineControlValuesRef.current = next
      setLineControlValues(next)
      handleReload(dId, diagram, true)
    },
    [handleReload],
  )

  const [expandedId, setExpandedId] = useState<string | null>(null)

  const expandedState = useMemo(() => {
    if (!expandedId) return null
    const state = states[expandedId]
    if (!state?.data || !state.type) return null
    return state
  }, [expandedId, states])

  const expandedDiagram = useMemo(
    () => dashboard.diagrams?.find(diagram => `diagram${diagram.position}` === expandedId),
    [dashboard.diagrams, expandedId],
  )

  useEffect(() => {
    if (!expandedId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && deepLink === null) setExpandedId(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [deepLink, expandedId])

  if (!dashboard.diagrams?.length) {
    return <div className="dashboard-empty">No diagrams configured for this dashboard.</div>
  }

  const formatDate = (date: Date, includeYear = true) => {
    const month = date.toLocaleString('en-US', { timeZone: 'UTC', month: 'short' })
    const day = date.toLocaleString('en-US', { timeZone: 'UTC', day: 'numeric' })
    const year = includeYear ? ` ${date.toLocaleString('en-US', { timeZone: 'UTC', year: 'numeric' })}` : ''
    return `${month} ${day}${year}`
  }
  const fromDate = typeof body.from === 'number' ? new Date(body.from * 1000) : null
  const toDate = typeof body.to === 'number' ? new Date(body.to * 1000) : null
  const sameYear = fromDate !== null && toDate !== null
    && fromDate.getUTCFullYear() === toDate.getUTCFullYear()
  const from = fromDate ? formatDate(fromDate, !sameYear) : null
  const to = toDate ? formatDate(toDate) : null
  const refreshedAt = lastCollectedAt ? new Date(lastCollectedAt) : null
  const refreshedDate = refreshedAt === null ? null : formatDate(refreshedAt)
  const refreshedTime = refreshedAt === null ? null : refreshedAt
    .toLocaleTimeString('en-US', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hour12: true })
    .replace(/\s/g, '')

  return (
    <>
      {dashboard.owner_type !== 'system' && <div className="dashboard-metadata">
        <span className="dashboard-metadata__range">
          Showing: <strong>{from && to ? `${from} – ${to}` : from ? `From ${from}` : to ? `Through ${to}` : 'All dates'}</strong>
        </span>
        <span>
          Last data collection (UTC): {lastCollectedAt === undefined ? 'Loading…' : lastCollectedAt === null ? 'Unavailable' : `${refreshedDate} ${refreshedTime}`}
        </span>
      </div>}
      {typeParams && typeParams.missing.length > 0 && (
        <div className="dashboard-config-warning" role="alert">
          This dashboard requires the config {typeParams.missing.length === 1 ? 'entry' : 'entries'}{' '}
          {typeParams.missing.map((key, i) => (
            <span key={key}>{i > 0 && ', '}<code>{key}</code></span>
          ))}
          {' '}on the team it is attached to. Until {typeParams.missing.length === 1 ? 'it is' : 'they are'} set,
          {dashboard.type === 'rfe-journey' ? ' the journey cannot load.' : ' the metrics use the workflow defaults.'} A team manager or admin can set {typeParams.missing.length === 1 ? 'it' : 'them'} in the team config.
        </div>
      )}
      <div className={`diagrams-grid${dashboard.type === 'aicommitscanner' ? ' diagrams-grid--ai-commits' : ''}${dashboard.type === 'station-usage' ? ' diagrams-grid--station-usage' : ''}`}>
        {dashboard.diagrams.map(diagram => {
          if (diagram.type === 'divider') {
            return <DashboardDivider key={`divider${diagram.position}`} text={diagram.text || diagram.title || ''} description={diagram.description} />
          }
          const id = `diagram${diagram.position}`
          const state = states[id]
          if (!state) return null
          const s = diagram.span === 2 || diagram.span === 3 ? diagram.span : undefined
          const compact = (state.type === 'doughnut' && (state.data as { layout?: unknown } | null)?.layout === 'flat')
            || state.type === 'text'

          return (
            <DiagramCard
              key={id}
              id={id}
              documentationUrl={diagram.documentation_url}
              span={s}
              label={state.label || diagram.title}
              description={state.description || diagram.description}
              warning={state.warning || undefined}
              loading={state.loading}
              error={state.error}
              noData={state.noData}
              datalinks={state.datalinks}
              extraSources={state.extraSources}
              aiEnabled={diagram.ai_analytics}
              diagramData={state.data}
              compact={compact}
              onReload={() => handleReload(id, diagram)}
              onExpand={() => setExpandedId(id)}
            >
              {state.data !== null && state.type && renderDiagramContent(
                state.type,
                state.data as Record<string, unknown>,
                lineControlValues[id],
                (param, value) => handleLineControlChange(id, diagram, param, value),
                handleDeepLink,
                buildDiagramRequest(diagram, id),
              )}
            </DiagramCard>
          )
        })}
      </div>

      {deepLink && deepLinkRequest && (
        <DeepLinkDrawer
          key={JSON.stringify(deepLink)}
          target={deepLink}
          requestBody={deepLinkRequest}
          standardRequestBody={body}
          onClose={closeDeepLink}
          onDeepLink={handleDeepLink}
        />
      )}

      {expandedState && (
        <Portal>
        <div className="lightbox-overlay" onClick={() => setExpandedId(null)}>
          <div className="lightbox-content" onClick={e => e.stopPropagation()}>
            <button className="lightbox-close" onClick={() => setExpandedId(null)}>&times;</button>
            <div className="lightbox-body">
              {expandedState.label && (
                <div className="diagram-card__header">{expandedState.label.replace(/<[^>]*>/g, '')}</div>
              )}
              {renderDiagramContent(
                expandedState.type!,
                expandedState.data as Record<string, unknown>,
                lineControlValues[expandedId!],
                expandedDiagram ? (param, value) => handleLineControlChange(expandedId!, expandedDiagram, param, value) : undefined,
                handleDeepLink,
                expandedDiagram ? buildDiagramRequest(expandedDiagram, expandedId!) : undefined,
              )}
            </div>
          </div>
        </div>
        </Portal>
      )}
    </>
  )
}
