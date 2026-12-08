import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { compareJourneyEvidenceOrder, groupJourneyEpics, hasTestPlanLabel, journeyCurrentStage, journeyEvidenceStage, journeyItems, journeyLabelSummary, journeyMarkerVisual, lifecycleHover, testPlanLabelSummary, type JourneyAssessmentCount, type JourneyEpicRow, type JourneyEvidenceStage, type JourneyItem, type JourneyItemRow, type JourneyLinkRow, type JourneyObservationRow } from './rfeJourneyModel'
import { Portal } from '../Portal'
import { fetchDiagramData } from '../api'
import './rfeJourney.css'

interface JourneyData {
  items: JourneyItemRow[]
  observations: JourneyObservationRow[]
  assessmentCounts: JourneyAssessmentCount[]
  links: JourneyLinkRow[]
  epics: JourneyEpicRow[]
  rfeProjects: string[]
  strategyProjects: string[]
}

interface AssessmentRow {
  observation_id: string
  raw_verdict: string | null
  report_url: string | null
}

interface JiraIssue {
  key: string
  self: string | null
  status: string | null
  updated?: string | null
  labels?: string[] | null
  title?: string | null
}

function jiraMatchesInstance(issue: JiraIssue, instance: string): boolean {
  try {
    return !!issue.self && new URL(issue.self).protocol === 'https:' && new URL(issue.self).hostname.toLowerCase() === new URL(instance.includes('://') ? instance : `https://${instance}`).hostname.toLowerCase()
  } catch {
    return false
  }
}

function jiraBrowseURL(issue: JiraIssue): string | null {
  try {
    if (!issue.self || !/^[A-Z][A-Z0-9_]*-[0-9]+$/i.test(issue.key)) return null
    const url = new URL(issue.self)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return `${url.origin}/browse/${encodeURIComponent(issue.key)}`
  } catch {
    return null
  }
}

function itemBrowseURL(item: JourneyItem): string | null {
  try {
    if (!/^[A-Z][A-Z0-9_]*-[0-9]+$/i.test(item.key)) return null
    const url = new URL(item.sourceInstance.includes('://') ? item.sourceInstance : `https://${item.sourceInstance}`)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return `${url.origin}/browse/${encodeURIComponent(item.key)}`
  } catch { return null }
}

async function fetchJiraBatches(
  endpoint: string, keys: string[], body: Record<string, unknown>, signal: AbortSignal,
  expectedType: string, sourceInstance: string,
): Promise<{ issues: JiraIssue[]; failedKeys: string[] }> {
  const issues: JiraIssue[] = []
  const failedKeys: string[] = []
  for (let index = 0; index < keys.length && !signal.aborted; index += 50) {
    const batch = keys.slice(index, index + 50)
    try {
      const response = await fetchDiagramData(endpoint, { ...body, issue_keys: batch }, signal) as { type?: string; data?: { issues?: JiraIssue[]; complete?: boolean; unavailable?: boolean } }
      if (response.type !== expectedType || !Array.isArray(response.data?.issues)) throw new Error('Invalid response')
      issues.push(...response.data.issues.filter(issue => jiraMatchesInstance(issue, sourceInstance)))
      if (response.data.unavailable === true || response.data.complete !== true) failedKeys.push(...batch)
    } catch {
      // Other batches may still return accessible issues.
      failedKeys.push(...batch)
    }
  }
  return { issues, failedKeys }
}

function mergeJiraIssues(previous: JiraIssue[], next: JiraIssue[]): JiraIssue[] {
  const merged = new Map(previous.map(issue => [issue.key.toUpperCase(), issue] as const))
  for (const issue of next) merged.set(issue.key.toUpperCase(), issue)
  return [...merged.values()]
}

function JiraMark() {
  return <svg className="rfe-journey__item-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M22 2H11.4a4.5 4.5 0 0 0 4.5 4.5H18v2.1a4.5 4.5 0 0 0 4.5 4.5V2.5A.5.5 0 0 0 22 2ZM16.3 7.7H5.7a4.5 4.5 0 0 0 4.5 4.5h2.1v2.1a4.5 4.5 0 0 0 4.5 4.5V8.2a.5.5 0 0 0-.5-.5ZM10.6 13.4H0a4.5 4.5 0 0 0 4.5 4.5h2.1V20a4.5 4.5 0 0 0 4.5 4.5V13.9a.5.5 0 0 0-.5-.5Z" /></svg>
}

function ItemLink({ item }: { item: JourneyItem }) {
  const url = itemBrowseURL(item)
  return url ? <a href={url} target="_blank" rel="noopener noreferrer"><svg className="rfe-journey__item-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M22 2H11.4a4.5 4.5 0 0 0 4.5 4.5H18v2.1a4.5 4.5 0 0 0 4.5 4.5V2.5A.5.5 0 0 0 22 2ZM16.3 7.7H5.7a4.5 4.5 0 0 0 4.5 4.5h2.1v2.1a4.5 4.5 0 0 0 4.5 4.5V8.2a.5.5 0 0 0-.5-.5ZM10.6 13.4H0a4.5 4.5 0 0 0 4.5 4.5h2.1V20a4.5 4.5 0 0 0 4.5 4.5V13.9a.5.5 0 0 0-.5-.5Z" /></svg> {item.key}</a> : <span>{item.key}</span>
}

function StrategyReports({ rows }: { rows: JourneyObservationRow[] }) {
  const urls = [...new Set(rows.map(row => row.report_url).filter((url): url is string => !!url))]
  if (!urls.length) return null
  if (urls.length === 1) return <ReportLink url={urls[0]} />
  return <details className="rfe-journey__report-list"><summary>{urls.length} recorded reports</summary><ul>{urls.map((url, index) => <li key={url}><ReportLink url={url} label={`Run report ${index + 1}`} separator={false} /></li>)}</ul></details>
}

function JiraUpdateTimes({ items, timeNote }: { items: Array<{ strategy: JourneyItem; issue?: JiraIssue }>; timeNote: string }) {
  return <>{items.map(({ strategy, issue }) => {
    const updated = issue?.updated ? Date.parse(issue.updated) : NaN
    if (!Number.isFinite(updated)) return null
    const parts = new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(updated)
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)?.value || ''
    return <div key={strategy.identity}>{items.length > 1 && <div>{strategy.key}</div>}<div><span className="rfe-journey__source">When</span> {part('year')}-{part('month')}-{part('day')} {part('hour')}:{part('minute')}</div><div className="rfe-journey__source rfe-journey__time-note">Jira issue update — {timeNote}</div></div>
  })}</>
}

const stages = ['RFE', 'Strategy', 'Sign-off', 'Epic', 'Test plan'] as const
type Stage = typeof stages[number]

function ReportLink({ url, label = 'Run report', separator = true }: { url?: string | null; label?: string; separator?: boolean }) {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
    return <>{separator && ' · '}<a href={parsed.href} target="_blank" rel="noopener noreferrer"><svg className="rfe-journey__gitlab-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#fc6d26" d="M12 22 2 14l2-7 3 4h10l3-4 2 7-10 8Z"/><path fill="#e24329" d="M2 14 4 7l3 4H4Zm20 0-2-7-3 4h3Z"/><path fill="#fca326" d="M12 22 4 11h16L12 22Z"/></svg> {label} ↗</a></>
  } catch {
    return null
  }
}

function uniqueReportUrls(rows: AssessmentRow[]): string[] {
  return [...new Set(rows.map(row => row.report_url).filter((url): url is string => !!url))]
}

function AssessmentReports({ rfe, requestBody }: { rfe: JourneyItem; requestBody?: Record<string, unknown> }) {
  const [assessments, setAssessments] = useState<AssessmentRow[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const controllerRef = useRef<AbortController | null>(null)
  const summaryRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const focusIndexRef = useRef<number | null>(null)
  useEffect(() => () => controllerRef.current?.abort(), [])
  useEffect(() => {
    if (loading || focusIndexRef.current === null) return
    const index = focusIndexRef.current
    focusIndexRef.current = null
    if (error) return
    const links = listRef.current?.querySelectorAll<HTMLElement>('a')
    ;(links?.[index] ?? summaryRef.current)?.focus()
  }, [loading, error, assessments])

  async function load(after = '') {
    if (!requestBody) { setError(true); return }
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setLoading(true)
    setError(false)
    setAnnouncement('')
    try {
      const response = await fetchDiagramData('/workflows/production/aisdlcrfejourneyassessments', {
        ...requestBody, item_connection_id: rfe.connectionId, item_id: rfe.workItemId,
        item_source_instance: rfe.sourceInstance, after_observation: after,
      }, controller.signal) as { type?: string; data?: { assessments?: AssessmentRow[]; next?: string | null } }
      if (response.type !== 'rfe-assessment-page' || !Array.isArray(response.data?.assessments)) throw new Error('Invalid response')
      if (!controller.signal.aborted) {
        const merged = after ? [...assessments, ...response.data.assessments] : response.data.assessments
        setAssessments(merged)
        setNext(response.data.next || null)
        const count = uniqueReportUrls(merged).length
        setAnnouncement(`${count} assessment ${count === 1 ? 'report' : 'reports'} loaded`)
      }
    } catch {
      if (!controller.signal.aborted) setError(true)
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  function activate() {
    if (loading) return
    focusIndexRef.current = uniqueReportUrls(assessments).length
    void load(next || '')
  }

  if (!rfe.assessmentCount) return null
  const showButton = error || (next !== null)
  return <details className="rfe-journey__report-list" onToggle={event => { if (event.currentTarget.open && assessments.length === 0 && !loading) void load() }}>
    <summary ref={summaryRef}>{rfe.assessmentReportCount === null ? 'Assessment reports' : `${rfe.assessmentReportCount} recorded ${rfe.assessmentReportCount === 1 ? 'report' : 'reports'}`}</summary>
    <ul ref={listRef} aria-busy={loading}>{uniqueReportUrls(assessments).map((url, index) => <li key={url}><ReportLink url={url} label={`Assessment report ${index + 1}`} separator={false} /></li>)}</ul>
    <div role="status" aria-live="polite" aria-atomic="true">{loading ? 'Loading assessments…' : announcement}</div>
    <div role="alert" aria-atomic="true">{error ? 'Unable to load assessment details.' : ''}</div>
    {showButton && <button type="button" aria-disabled={loading} onClick={activate}>{error ? 'Retry' : 'Show more assessments'}</button>}
  </details>
}

export function EpicDetails({ rows, issues, expanded }: { rows: JourneyEpicRow[]; issues: JiraIssue[]; expanded: boolean }) {
  return <>{groupJourneyEpics(rows).map(group => <div key={group.identity}>
    <div className="rfe-journey__epic-links"><details>
    <summary>
      {group.tasks.length} recorded {group.tasks.length === 1 ? 'Epic task' : 'Epic tasks'}
    </summary>
    <ul className="rfe-journey__epic-list">{group.tasks.map(task => {
      const issue = task.jiraKeys.length === 1 ? issues.find(value => value.key.toUpperCase() === task.jiraKeys[0].toUpperCase()) : undefined
      const link = issue ? jiraBrowseURL(issue) : null
      const key = task.jiraKeys.length === 1 ? task.jiraKeys[0] : task.generatedId
      return <li className="rfe-journey__epic-task" key={task.generatedId}>
        {link ? <a href={link} target="_blank" rel="noopener noreferrer"><JiraMark /> {key}</a> : <span>{key}</span>}
        {task.reportUrls.map((url, index) => <span key={url}><ReportLink url={url} label={task.reportUrls.length > 1 ? `Evidence ${index + 1}` : 'Evidence'} /></span>)}
        {task.jiraKeys.length > 1 && <div>Multiple Jira keys recorded</div>}
      </li>
    })}</ul>
    </details><ReportLink url={group.runReportUrl} separator={false} /></div>
    {expanded && <div className="rfe-journey__epic-meta"><div><span className="rfe-journey__source">Pipeline</span> Epic Decomposer {group.strategyResult && <><span className="rfe-journey__source rfe-journey__meta-label">Strategy result:</span> {group.strategyResult}</>}</div>
      {group.batchCompletedAt && <div><span className="rfe-journey__source">Batch completed</span> {group.batchCompletedAt}</div>}
    </div>}
  </div>)}</>
}

function evidenceForStage(item: JourneyItem, stage: Stage): string {
  if (stage === 'RFE') {
    return item.kind === 'strategy' ? 'No linked RFE in available data' : item.assessmentCount ? `${item.assessmentCount} assessments recorded${item.assessmentPassCount > 0 ? ' · PASS observed' : ''}` : 'No assessment evidence available'
  }
  if (stage === 'Strategy') {
    if (item.kind === 'strategy') return `${item.observations.length} recorded observations`
    return item.strategies.length ? `${item.strategies.length} linked ${item.strategies.length === 1 ? 'Strategy' : 'Strategies'}` : 'No linked Strategy evidence available'
  }
  if (stage === 'Epic') {
    const epics = item.kind === 'strategy' ? item.epics : item.strategies.flatMap(strategy => strategy.epics)
    const count = groupJourneyEpics(epics).reduce((total, group) => total + group.tasks.length, 0)
    return count ? `${count} recorded Epic ${count === 1 ? 'task' : 'tasks'}` : 'No Epic evidence in available data'
  }
  return 'Check Jira in details'
}

function hasStageEvidence(item: JourneyItem, stage: Stage): boolean {
  if (stage === 'RFE') return item.kind === 'rfe' && item.assessmentCount > 0
  if (stage === 'Strategy') return item.kind === 'strategy' || item.strategies.length > 0
  if (stage === 'Epic') return item.kind === 'strategy' ? item.epics.length > 0 : item.strategies.some(strategy => strategy.epics.length > 0)
  return false
}

export default function RFEJourney({ data, requestBody }: { data: Record<string, unknown>; requestBody?: Record<string, unknown> }) {
  const nowHelpId = useId()
  const source = data as unknown as JourneyData
  const requestKey = JSON.stringify(requestBody)
  const entries = useMemo(() => journeyItems(source.items || [], source.observations || [], source.links || [], source.rfeProjects || [], source.strategyProjects || [], source.epics || [], source.assessmentCounts || []), [source])
  const rfesByStrategy = useMemo(() => {
    const linked = new Map<string, JourneyItem[]>()
    for (const item of entries) {
      if (item.kind !== 'rfe') continue
      for (const strategy of item.strategies) {
        const keys = linked.get(strategy.identity) || []
        if (!keys.some(rfe => rfe.identity === item.identity)) keys.push(item)
        linked.set(strategy.identity, keys)
      }
    }
    return linked
  }, [entries])
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState<'all' | 'rfe' | 'strategy'>('all')
  const [stageFilter, setStageFilter] = useState<'all' | JourneyEvidenceStage>('all')
  const [limit, setLimit] = useState(50)
  const [tableCanScroll, setTableCanScroll] = useState(false)
  const [selected, setSelected] = useState<JourneyItem | null>(null)
  const [markerTooltip, setMarkerTooltip] = useState<{ stage: Stage; detail: string; x: number; y: number } | null>(null)
  const [nowHelp, setNowHelp] = useState<{ x: number; y: number } | null>(null)
  const [expanded, setExpanded] = useState<Stage | null>(null)
  const [jiraIssues, setJiraIssues] = useState<JiraIssue[]>([])
  const [epicJiraIssues, setEpicJiraIssues] = useState<JiraIssue[]>([])
  const [jiraLoading, setJiraLoading] = useState(false)
  const [tableJira, setTableJira] = useState<Record<string, JiraIssue>>({})
  const [tableJiraLoading, setTableJiraLoading] = useState(false)
  const [tableJiraFailed, setTableJiraFailed] = useState<Array<{ instance: string; keys: string[] }>>([])
  const [jiraFailedKeys, setJiraFailedKeys] = useState<string[]>([])
  const [epicJiraFailedKeys, setEpicJiraFailedKeys] = useState<string[]>([])
  const [epicJiraLoading, setEpicJiraLoading] = useState(false)
  const [tableRetried, setTableRetried] = useState(false)
  const [detailRetried, setDetailRetried] = useState(false)
  const tableNoticeRef = useRef<HTMLDivElement>(null)
  const detailNoticeRef = useRef<HTMLDivElement>(null)
  const tableRetryFocusRef = useRef(false)
  const detailRetryFocusRef = useRef(false)
  const tableJiraAbortRef = useRef<AbortController | null>(null)
  const detailJiraAbortRef = useRef<AbortController | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const drawerRef = useRef<HTMLElement>(null)
  const tableRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const legendRef = useRef<HTMLDetailsElement>(null)
  const nowHelpButtonRef = useRef<HTMLButtonElement>(null)
  const nowHelpRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!nowHelp) return
    const dismiss = (event: PointerEvent) => {
      if (!nowHelpRef.current?.contains(event.target as Node) && !nowHelpButtonRef.current?.contains(event.target as Node)) setNowHelp(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setNowHelp(null); nowHelpButtonRef.current?.focus() }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape) }
  }, [nowHelp])
  useEffect(() => {
    function dismissOnOutsideClick(event: PointerEvent) {
      const legend = legendRef.current
      if (legend?.open && !legend.contains(event.target as Node)) legend.open = false
    }
    function dismissOnEscape(event: KeyboardEvent) {
      const legend = legendRef.current
      if (event.key === 'Escape' && legend?.open) {
        legend.open = false
        legend.querySelector('summary')?.focus()
      }
    }
    document.addEventListener('pointerdown', dismissOnOutsideClick)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOnOutsideClick)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [])
  useEffect(() => {
    if (selected) closeRef.current?.focus()
    else triggerRef.current?.focus()
  }, [selected])
  function loadTableJira(groups: Array<[string, string[]]>, previous: Record<string, JiraIssue>) {
    if (!requestBody) return
    tableJiraAbortRef.current?.abort()
    const controller = new AbortController()
    tableJiraAbortRef.current = controller
    setTableJiraLoading(true)
    Promise.all(groups.map(async ([instance, keys]) => {
      const result = await fetchJiraBatches('/workflows/production/aisdlcrfejourneyjira', keys, requestBody, controller.signal, 'rfe-jira-evidence', instance)
      return { instance, ...result }
    })).then(results => {
      if (controller.signal.aborted) return
      setTableJira({ ...previous, ...Object.fromEntries(results.flatMap(({ instance, issues }) => issues.map(issue => [JSON.stringify([instance, issue.key.toUpperCase()]), issue] as const))) })
      setTableJiraFailed(results.filter(result => result.failedKeys.length > 0).map(({ instance, failedKeys }) => ({ instance, keys: failedKeys })))
      setTableJiraLoading(false)
    })
  }
  useEffect(() => {
    setTableJira({})
    setTableJiraFailed([])
    setTableRetried(false)
    if (!requestBody) { setTableJiraLoading(false); return }
    const groups = new Map<string, Set<string>>()
    for (const entry of entries) {
      const strategies = entry.kind === 'strategy' ? [entry] : entry.strategies
      for (const strategy of strategies) {
        if (!groups.has(strategy.sourceInstance)) groups.set(strategy.sourceInstance, new Set())
        groups.get(strategy.sourceInstance)!.add(strategy.key)
      }
    }
    loadTableJira([...groups].map(([instance, keys]) => [instance, [...keys]]), {})
    return () => tableJiraAbortRef.current?.abort()
  }, [entries, requestKey])
  function loadDetailJira(item: JourneyItem, keys: { jira: string[]; epic: string[] }, previous: { jira: JiraIssue[]; epic: JiraIssue[] }) {
    if (!requestBody) return
    detailJiraAbortRef.current?.abort()
    const controller = new AbortController()
    detailJiraAbortRef.current = controller
    setJiraLoading(true)
    setEpicJiraLoading(keys.epic.length > 0)
    fetchJiraBatches('/workflows/production/aisdlcrfejourneyjira', keys.jira, requestBody, controller.signal, 'rfe-jira-evidence', item.sourceInstance)
      .then(({ issues, failedKeys }) => {
        if (controller.signal.aborted) return
        setJiraIssues(mergeJiraIssues(previous.jira, issues))
        setJiraFailedKeys(failedKeys)
        setJiraLoading(false)
      })
    fetchJiraBatches('/workflows/production/aisdlcrfejourneyepicjira', keys.epic, requestBody, controller.signal, 'rfe-epic-jira-evidence', item.sourceInstance)
      .then(({ issues, failedKeys }) => {
        if (controller.signal.aborted) return
        setEpicJiraIssues(mergeJiraIssues(previous.epic, issues))
        setEpicJiraFailedKeys(failedKeys)
        setEpicJiraLoading(false)
      })
  }
  useEffect(() => {
    setJiraIssues([])
    setEpicJiraIssues([])
    setJiraFailedKeys([])
    setEpicJiraFailedKeys([])
    setEpicJiraLoading(false)
    setDetailRetried(false)
    if (!selected || !requestBody) { setJiraLoading(false); return }
    const epics = selected.kind === 'strategy' ? selected.epics : selected.strategies.flatMap(strategy => strategy.epics)
    loadDetailJira(selected, {
      jira: [...new Set([selected.key, ...selected.strategies.map(strategy => strategy.key)])],
      epic: [...new Set(epics.map(row => row.recorded_jira_key).filter((key): key is string => !!key))],
    }, { jira: [], epic: [] })
    return () => detailJiraAbortRef.current?.abort()
  }, [selected, requestKey])
  const tableJiraFailedKeys = new Set(tableJiraFailed.flatMap(({ instance, keys }) => keys.map(key => JSON.stringify([instance, key.toUpperCase()]))))
  function jiraCheckFailed(item: JourneyItem): boolean {
    const linked = item.kind === 'strategy' ? [item] : item.strategies
    return linked.some(strategy => tableJiraFailedKeys.has(JSON.stringify([strategy.sourceInstance, strategy.key.toUpperCase()])))
  }
  function retryTableJira() {
    if (tableJiraLoading) return
    tableRetryFocusRef.current = true
    setTableRetried(true)
    loadTableJira(tableJiraFailed.map(({ instance, keys }) => [instance, keys]), tableJira)
  }
  function retryDetailJira() {
    if (!selected || jiraLoading || epicJiraLoading) return
    detailRetryFocusRef.current = true
    setDetailRetried(true)
    loadDetailJira(selected, { jira: jiraFailedKeys, epic: epicJiraFailedKeys }, { jira: jiraIssues, epic: epicJiraIssues })
  }
  useEffect(() => {
    if (tableJiraLoading || !tableRetryFocusRef.current) return
    tableRetryFocusRef.current = false
    if (tableJiraFailed.length === 0) tableNoticeRef.current?.focus()
  }, [tableJiraLoading, tableJiraFailed])
  useEffect(() => {
    if (jiraLoading || epicJiraLoading || !detailRetryFocusRef.current) return
    detailRetryFocusRef.current = false
    if (jiraFailedKeys.length === 0 && epicJiraFailedKeys.length === 0) detailNoticeRef.current?.focus()
  }, [jiraLoading, epicJiraLoading, jiraFailedKeys, epicJiraFailedKeys])
  useEffect(() => {
    if (!markerTooltip) return
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMarkerTooltip(null) }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [markerTooltip])
  function labelsFor(item: JourneyItem): Array<string[] | null> {
    const linked = item.kind === 'strategy' ? [item] : item.strategies
    return linked.map(strategy => tableJira[JSON.stringify([strategy.sourceInstance, strategy.key.toUpperCase()])]?.labels || null)
  }
  function currentStage(item: JourneyItem): JourneyEvidenceStage {
    return journeyEvidenceStage(item.assessmentCount > 0, labelsFor(item), hasStageEvidence(item, 'Epic'))
  }
  function markerDescription(item: JourneyItem, stage: Stage): string {
    const linked = item.kind === 'strategy' ? [item] : item.strategies
    if (stage === 'RFE') return item.kind === 'strategy' && rfesByStrategy.has(item.identity) ? `Linked to ${rfesByStrategy.get(item.identity)!.map(rfe => rfe.key).join(', ')}` : item.kind === 'rfe' && item.assessmentCount ? `${item.assessmentCount} ${item.assessmentCount === 1 ? 'assessment' : 'assessments'} recorded` : 'No assessment evidence'
    if (stage === 'Strategy') return item.kind === 'strategy' ? (tableJira[JSON.stringify([item.sourceInstance, item.key.toUpperCase()])] ? 'Recorded in Jira' : tableJiraLoading ? 'Checking Jira…' : jiraCheckFailed(item) ? 'Jira check failed; Strategy recorded in DevLake' : 'Strategy recorded in DevLake') : linked.length ? `Linked to ${linked.map(strategy => strategy.key).join(', ')}` : 'No link recorded'
    if (stage === 'Epic') {
      const count = groupJourneyEpics(linked.flatMap(strategy => strategy.epics)).reduce((total, group) => total + group.tasks.length, 0)
      return count ? `${count} recorded Epic ${count === 1 ? 'task' : 'tasks'}` : 'No evidence in available data'
    }
    if (!linked.length) return 'Not checked: no linked Strategy'
    if (tableJiraLoading) return 'Checking Jira…'
    const labels = linked.map(strategy => tableJira[JSON.stringify([strategy.sourceInstance, strategy.key.toUpperCase()])]?.labels || null)
    if (jiraCheckFailed(item) && labels.some(value => value === null)) return 'Jira check failed'
    return lifecycleHover(labels, stage)
  }
  function markerVisual(item: JourneyItem, stage: Stage, description: string): string {
    if (stage === 'RFE' && item.kind === 'strategy' && rfesByStrategy.has(item.identity)) return 'linked-striped'
    const recorded = stage === 'Test plan' ? description === 'Recorded in Jira' : hasStageEvidence(item, stage)
    return journeyMarkerVisual(item.kind, stage, recorded, journeyCurrentStage(item.assessmentCount > 0, labelsFor(item)))
  }
  const matchingTypeAndSearch = entries.filter(row => (kind === 'all' || row.kind === kind) && row.key.toLowerCase().includes(search.trim().toLowerCase()))
  const filtered = matchingTypeAndSearch.map(item => ({ item, stage: currentStage(item) }))
    .filter(row => stageFilter === 'all' || row.stage === stageFilter)
    .sort(compareJourneyEvidenceOrder).map(row => row.item)
  useEffect(() => {
    function fitRows() {
      const wrapper = tableRef.current
      const table = wrapper?.querySelector('table')
      if (!wrapper || !table) return
      const top = table.getBoundingClientRect().top
      const rows = [...table.querySelectorAll('tbody tr')]
      const visible = rows.filter(row => row.getBoundingClientRect().bottom - top <= 400)
      const bottom = visible[visible.length - 1]?.getBoundingClientRect().bottom
      wrapper.style.maxHeight = bottom === undefined ? '402px' : `${bottom - top + 2}px`
      setTableCanScroll(wrapper.scrollHeight > wrapper.clientHeight + 1)
    }
    fitRows()
    window.addEventListener('resize', fitRows)
    return () => window.removeEventListener('resize', fitRows)
  }, [kind, search, stageFilter, limit, tableJiraLoading, filtered.length])
  const stageCounts: Record<JourneyEvidenceStage, number> = { epic: 0, test_plan: 0, epic_and_test_plan: 0, signed: 0, strategy: 0, rfe: 0, unknown: 0 }
  matchingTypeAndSearch.forEach(item => { stageCounts[currentStage(item)]++ })
  const jiraFor = (key: string) => jiraIssues.find(issue => issue.key.toUpperCase() === key.toUpperCase())
  const strategies = selected ? selected.kind === 'strategy' ? [selected] : selected.strategies : []
  const signoffs = strategies.map(strategy => ({ strategy, issue: jiraFor(strategy.key) }))
  const epicGroups = selected ? groupJourneyEpics(selected.kind === 'strategy' ? selected.epics : selected.strategies.flatMap(strategy => strategy.epics)) : []
  const labels = signoffs.map(value => value.issue?.labels || null)
  const detailJiraFailed = (key: string) => jiraFailedKeys.some(failed => failed.toUpperCase() === key.toUpperCase())
  const strategiesCheckFailed = strategies.some(strategy => detailJiraFailed(strategy.key))
  const unavailableSummary = 'Jira evidence unavailable for some Strategies'
  const lifecycleSummary = (summary: string) => summary === unavailableSummary && strategiesCheckFailed ? 'Jira check failed' : summary
  const signoffSummary = jiraLoading ? 'Checking Jira' : lifecycleSummary(journeyLabelSummary(labels, 'strat-creator-human-sign-off', 'Sign-off'))
  const testPlanSummary = jiraLoading ? 'Checking Jira' : lifecycleSummary(testPlanLabelSummary(labels))
  const detailJiraBusy = jiraLoading || epicJiraLoading
  const detailJiraFailedAny = jiraFailedKeys.length > 0 || epicJiraFailedKeys.length > 0
  const detailJiraMessage = detailJiraBusy ? (detailRetried ? 'Retrying Jira check…' : '')
    : jiraFailedKeys.length > 0 ? 'Jira information unavailable: the Jira check failed or was incomplete. Showing recorded evidence only.'
    : epicJiraFailedKeys.length > 0 ? 'Epic Jira details unavailable: the Jira check failed or was incomplete. Recorded Epic evidence is still shown.'
    : detailRetried ? 'Jira information loaded.' : ''
  const tableJiraMessage = tableJiraLoading ? (tableRetried ? 'Retrying Jira check…' : '')
    : tableJiraFailed.length > 0 ? 'Jira information unavailable for some tickets. Showing recorded evidence only; stages marked “Jira check failed” are unknown, not missing.'
    : tableRetried ? 'Jira information loaded.' : ''
  const noLinkedStrategy = strategies.length === 0
  const counts = { all: entries.length, rfe: entries.filter(row => row.kind === 'rfe').length, strategy: entries.filter(row => row.kind === 'strategy').length }

  return <div className="rfe-journey">
    <div className="rfe-journey__filters">
      <label className="rfe-journey__search"><span className="rfe-journey__sr-only">Find a ticket</span><span aria-hidden="true">⌕</span><input value={search} onChange={event => { setSearch(event.target.value); setLimit(50) }} placeholder="Find a ticket, e.g. ABC-123" /></label>
      <div className="rfe-journey__tabs" role="group" aria-label="Work item type">{(['all', 'rfe', 'strategy'] as const).map(value => <button key={value} type="button" aria-pressed={kind === value} onClick={() => { setKind(value); setLimit(50) }}>{value === 'all' ? 'All' : value === 'rfe' ? 'RFEs' : 'Strategies'} <small>{counts[value].toLocaleString()}</small></button>)}</div>
      <label className="rfe-journey__stage-filter">Stage <select value={stageFilter} onChange={event => { setStageFilter(event.target.value as typeof stageFilter); setLimit(50) }}><option value="all">Any stage ({matchingTypeAndSearch.length.toLocaleString()})</option><option value="epic">Epic evidence only ({stageCounts.epic.toLocaleString()})</option><option value="test_plan">Test-plan evidence only ({stageCounts.test_plan.toLocaleString()})</option><option value="epic_and_test_plan">Epic + test-plan evidence ({stageCounts.epic_and_test_plan.toLocaleString()})</option><option value="signed">Signed off ({stageCounts.signed.toLocaleString()})</option><option value="strategy">In Strategy ({stageCounts.strategy.toLocaleString()})</option><option value="rfe">At RFE ({stageCounts.rfe.toLocaleString()})</option>{(stageCounts.unknown > 0 || stageFilter === 'unknown') && <option value="unknown">Stage unknown ({stageCounts.unknown.toLocaleString()})</option>}</select></label>
      <button type="button" onClick={() => { setSearch(''); setKind('all'); setStageFilter('all'); setLimit(50) }}>Clear filters</button>
      <details ref={legendRef} className="rfe-journey__legend"><summary><span className="rfe-journey__legend-indicators" aria-hidden="true"><i /><i /><i /></span> Marker key ⓘ</summary><div className="rfe-journey__legend-panel"><strong>Marker key</strong><div className="rfe-journey__legend-grid"><div><span className="rfe-journey__marker" data-stage="key" data-visual="observed" /> Evidence recorded</div><div><span className="rfe-journey__marker" data-stage="key" data-visual="failed" /> Run failed</div><div><span className="rfe-journey__marker" data-stage="key" data-visual="partial" /> Run partial</div><div><span className="rfe-journey__marker" data-stage="key" data-visual="no-verdict" /> Assessment or Epic recorded</div><div><span className="rfe-journey__marker" data-stage="key" data-visual="gate-not-observed" /> Human gate, not observed</div><div><span className="rfe-journey__marker" data-stage="key" data-visual="linked" /> Evidence on linked Strategy</div><div><span className="rfe-journey__marker" data-stage="key" data-visual="unavailable" /> No evidence shown</div><div><span className="rfe-journey__marker" data-stage="key" data-visual="linked-striped" /> Linked ticket</div></div></div></details>
    </div>
    <div className="rfe-journey__notice"><div ref={tableNoticeRef} tabIndex={-1} role="status" aria-live="polite" aria-atomic="true">{tableJiraMessage}</div>{tableJiraFailed.length > 0 && <button type="button" aria-disabled={tableJiraLoading} onClick={retryTableJira}>Retry Jira check</button>}</div>
    <div ref={tableRef} className="rfe-journey__table-wrap" role={tableCanScroll ? "region" : undefined} tabIndex={tableCanScroll ? 0 : undefined} aria-label={tableCanScroll ? 'Ticket table: scroll to see loaded tickets' : undefined} onScroll={() => { setMarkerTooltip(null); setNowHelp(null) }}><table><colgroup><col className="rfe-journey__ticket-col" />{stages.map(stage => <col key={stage} className="rfe-journey__stage-col" />)}<col className="rfe-journey__now-col" /></colgroup><thead><tr><th>Ticket</th>{stages.map(stage => <th key={stage}>{stage}</th>)}<th>Now <button ref={nowHelpButtonRef} type="button" className="rfe-journey__now-help-button" aria-label="About Now" aria-expanded={!!nowHelp} aria-controls={nowHelp ? nowHelpId : undefined} aria-describedby={nowHelp ? nowHelpId : undefined} onFocus={event => { if (!event.currentTarget.matches(':focus-visible')) return; const rect = event.currentTarget.getBoundingClientRect(); setNowHelp({ x: Math.max(12, Math.min(window.innerWidth - 332, rect.left)), y: rect.bottom + 8 }) }} onBlur={() => setNowHelp(null)} onClick={event => { if (nowHelp) { setNowHelp(null); return } const rect = event.currentTarget.getBoundingClientRect(); setNowHelp({ x: Math.max(12, Math.min(window.innerWidth - 332, rect.left)), y: rect.bottom + 8 }) }}>ⓘ</button></th></tr></thead><tbody>
      {filtered.slice(0, limit).map(item => <tr key={`${item.identity}:${item.kind}`} className={selected?.identity === item.identity && selected.kind === item.kind ? 'rfe-journey__selected-row' : undefined}><td><button type="button" className="rfe-journey__link" onClick={event => { triggerRef.current = event.currentTarget; setSelected(item); setExpanded(null) }}>{item.key}</button>{itemBrowseURL(item) && <a className="rfe-journey__jira-icon" href={itemBrowseURL(item)!} target="_blank" rel="noopener noreferrer" aria-label={`Open ${item.key} in Jira`} title="Open in Jira"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M22 2H11.4a4.5 4.5 0 0 0 4.5 4.5H18v2.1a4.5 4.5 0 0 0 4.5 4.5V2.5A.5.5 0 0 0 22 2ZM16.3 7.7H5.7a4.5 4.5 0 0 0 4.5 4.5h2.1v2.1a4.5 4.5 0 0 0 4.5 4.5V8.2a.5.5 0 0 0-.5-.5ZM10.6 13.4H0a4.5 4.5 0 0 0 4.5 4.5h2.1V20a4.5 4.5 0 0 0 4.5 4.5V13.9a.5.5 0 0 0-.5-.5Z" /></svg></a>}<div className="rfe-journey__source">{item.kind === 'rfe' && item.strategies.length > 0 ? `${item.strategies.length} ${item.strategies.length === 1 ? 'Strategy' : 'Strategies'}` : item.kind === 'strategy' && rfesByStrategy.has(item.identity) ? `from ${rfesByStrategy.get(item.identity)!.map(rfe => rfe.key).join(', ')}` : ''}</div></td>
        {stages.map(stage => { const description = markerDescription(item, stage); const displayDescription = (stage === 'Sign-off' || stage === 'Test plan') && description === 'Recorded in Jira' && item.kind === 'rfe' ? 'Recorded in Jira on linked Strategy' : description; const visual = markerVisual(item, stage, description); const showTooltip = (target: HTMLElement) => { const rect = target.getBoundingClientRect(); setMarkerTooltip({ stage, detail: displayDescription, x: Math.max(150, Math.min(window.innerWidth - 150, rect.left + rect.width / 2)), y: Math.min(window.innerHeight - 80, rect.bottom + 8) }) }; return <td key={stage}><span role="img" tabIndex={0} className="rfe-journey__marker rfe-journey__marker--tooltip" data-stage={stage} data-visual={visual} aria-label={`${stage}: ${displayDescription}`} onMouseEnter={event => showTooltip(event.currentTarget)} onMouseLeave={() => setMarkerTooltip(null)} onFocus={event => showTooltip(event.currentTarget)} onBlur={() => setMarkerTooltip(null)} /></td> })}
        <td><span className="rfe-journey__now"><i className="rfe-journey__now-marker" data-state={currentStage(item)} aria-hidden="true" />{currentStage(item) === 'epic' ? 'Epic evidence only' : currentStage(item) === 'test_plan' ? 'Test-plan evidence only' : currentStage(item) === 'epic_and_test_plan' ? 'Epic + test-plan evidence' : currentStage(item) === 'signed' ? 'Signed off' : currentStage(item) === 'strategy' ? 'In Strategy' : currentStage(item) === 'rfe' ? 'At RFE' : tableJiraLoading ? 'Checking Jira…' : jiraCheckFailed(item) ? 'Stage unknown: Jira check failed' : 'Stage unknown'}</span></td>
      </tr>)}
    </tbody></table></div>
    <div role="status" aria-live="polite" aria-atomic="true" className="rfe-journey__empty">{filtered.length === 0 ? (entries.length === 0 ? 'No tickets recorded yet.' : 'No tickets match the current filters. Use Clear filters to show all tickets.') : ''}</div>
    <div className="rfe-journey__footer"><button type="button" onClick={() => tableRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}>Back to top</button><button type="button" aria-disabled={filtered.length <= limit} onClick={() => { if (filtered.length > limit) setLimit(limit + 50) }}>Load more</button><span role="status" aria-live="polite" aria-atomic="true">{Math.min(limit, filtered.length).toLocaleString()} of {filtered.length.toLocaleString()} matching tickets loaded</span></div>
    {nowHelp && <Portal><div ref={nowHelpRef} id={nowHelpId} role="tooltip" className="rfe-journey__now-help" style={{ left: nowHelp.x, top: nowHelp.y }}><p>Now summarizes the furthest recorded evidence. Epic and Test plan are separate branches. “Only” means the other branch has no evidence in the available data. Evidence does not necessarily mean a run succeeded.</p></div></Portal>}
    {markerTooltip && <Portal><div className="rfe-journey__marker-popup" aria-hidden="true" style={{ left: markerTooltip.x, top: markerTooltip.y }}><strong>{markerTooltip.stage}</strong><div>{markerTooltip.detail}</div></div></Portal>}
    {selected && <Portal><div className="rfe-journey__overlay" onClick={() => setSelected(null)}><aside ref={drawerRef} role="dialog" aria-modal="true" aria-label={`RFE journey: ${selected.key}`} className="rfe-journey__drawer" onClick={event => event.stopPropagation()} onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); setSelected(null); return }
      if (event.key !== 'Tab') return
      const focusable = drawerRef.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')
      if (!focusable?.length) return
      if (event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable[focusable.length - 1].focus() }
      else if (!event.shiftKey && document.activeElement === focusable[focusable.length - 1]) { event.preventDefault(); focusable[0].focus() }
    }}>
      <header><strong>RFE journey: {selected.key}</strong><button ref={closeRef} type="button" aria-label="Close" onClick={() => setSelected(null)}>×</button></header>
      <div className="rfe-journey__notice"><div ref={detailNoticeRef} tabIndex={-1} role="status" aria-live="polite" aria-atomic="true">{detailJiraMessage}</div>{detailJiraFailedAny && <button type="button" aria-disabled={detailJiraBusy} onClick={retryDetailJira}>Retry Jira check</button>}</div>
      <section className="rfe-journey__path"><strong>Linked evidence path</strong><p>{selected.kind === 'strategy' && (rfesByStrategy.get(selected.identity) || []).map((rfe, index, list) => <span key={rfe.identity}><ItemLink item={rfe} />{index < list.length - 1 ? ', ' : <span className="rfe-journey__path-arrow" aria-hidden="true"> ↗ </span>}</span>)}<ItemLink item={selected} />{selected.strategies.map((strategy, index) => <span key={strategy.identity}>{index === 0 ? <span className="rfe-journey__path-arrow" aria-hidden="true"> ↗ </span> : ", "}<ItemLink item={strategy} /></span>)}{epicGroups.length > 0 && <span className="rfe-journey__path-epics"><span className="rfe-journey__path-connector" aria-hidden="true">⑂</span> {epicGroups.length === 1 ? `${epicGroups[0].tasks.length} recorded Epic ${epicGroups[0].tasks.length === 1 ? 'task' : 'tasks'}` : `${epicGroups.length} Epic evidence groups`}</span>}</p></section>
      {stages.map(stage => <section key={stage} className="rfe-journey__stage">{stage === 'RFE' || (noLinkedStrategy && (stage === 'Strategy' || stage === 'Sign-off' || stage === 'Test plan')) || (stage === 'Epic' && epicGroups.length === 0) || (stage === 'Sign-off' && signoffSummary === 'Sign-off label not present') || (stage === 'Test plan' && testPlanSummary === 'Test-plan label not present') ? <div className="rfe-journey__stage-heading"><i className="rfe-journey__stage-marker" data-stage={stage} data-visual={markerVisual(selected, stage, markerDescription(selected, stage))} aria-hidden="true" /><strong>{stage}</strong><span className="rfe-journey__stage-summary">{noLinkedStrategy && (stage === 'Sign-off' || stage === 'Test plan') ? 'No linked Strategy in available data' : stage === 'Sign-off' ? `Not observed${strategies.length === 1 ? ` on ${strategies[0].key}` : ''}` : stage === 'Test plan' ? testPlanSummary : stage === 'RFE' && selected.kind === 'strategy' && rfesByStrategy.has(selected.identity) ? `Linked to ${rfesByStrategy.get(selected.identity)!.map(rfe => rfe.key).join(', ')}` : evidenceForStage(selected, stage)}</span></div> : <button type="button" aria-expanded={expanded === stage} onClick={() => setExpanded(expanded === stage ? null : stage)}><i className="rfe-journey__stage-marker" data-stage={stage} data-visual={markerVisual(selected, stage, markerDescription(selected, stage))} aria-hidden="true" /><strong>{stage}</strong><span className="rfe-journey__stage-summary">{stage === 'Sign-off' ? `${signoffSummary === 'Sign-off label not present' ? 'Not observed' : signoffSummary}${(signoffSummary === 'Recorded in Jira' || signoffSummary === 'Sign-off label not present') && strategies.length === 1 ? ` on ${strategies[0].key}` : ''}` : stage === 'Test plan' ? (testPlanSummary === 'Recorded in Jira' ? `Recorded in Jira${strategies.length === 1 ? ` on ${strategies[0].key}` : ''}` : testPlanSummary) : stage === 'Strategy' && selected.kind === 'strategy' ? (jiraLoading ? 'Checking Jira' : jiraFor(selected.key) ? 'Recorded in Jira' : detailJiraFailed(selected.key) ? 'Jira check failed; Strategy recorded in DevLake' : 'Strategy recorded in DevLake') : stage === 'Strategy' && strategies.length === 1 ? `Linked to ${strategies[0].key}` : evidenceForStage(selected, stage)}</span>{stage === 'Epic' && epicGroups.length === 1 && epicGroups[0].batchDurationMs !== null && <span className="rfe-journey__stage-duration">{Math.floor(epicGroups[0].batchDurationMs / 60000)}m {Math.round(epicGroups[0].batchDurationMs / 1000) % 60}s batch</span>}<span>{expanded === stage ? '⌄' : '›'}</span></button>}
        {stage === 'RFE' && selected.kind === 'rfe' && <div className="rfe-journey__stage-outbound"><ItemLink item={selected} /><AssessmentReports key={selected.identity} rfe={selected} requestBody={requestBody} /></div>}
        {stage === 'RFE' && selected.kind === 'strategy' && (rfesByStrategy.get(selected.identity) || []).map(rfe => <div className="rfe-journey__stage-outbound" key={rfe.identity}><ItemLink item={rfe} /><span className="rfe-journey__source">{rfe.assessmentCount ? ` · ${rfe.assessmentCount} ${rfe.assessmentCount === 1 ? 'assessment' : 'assessments'} recorded${rfe.assessmentPassCount > 0 ? ' · PASS observed' : ''}` : ' · No assessment evidence available'}</span><AssessmentReports rfe={rfe} requestBody={requestBody} /></div>)}
        {stage === 'Strategy' && strategies.map(strategy => <div className="rfe-journey__stage-outbound" key={strategy.identity}><ItemLink item={strategy} /><span className="rfe-journey__source">{jiraFor(strategy.key)?.status || (strategy.devlakeStatus ? `${strategy.devlakeStatus} (DevLake)` : '')}</span><StrategyReports rows={strategy.observations} /></div>)}
        {stage === 'Sign-off' && signoffs.map(({ strategy, issue }) => { const link = issue && jiraBrowseURL(issue); return link && issue?.labels?.includes('strat-creator-human-sign-off') ? <div className="rfe-journey__stage-outbound" key={strategy.identity}><a href={link} target="_blank" rel="noopener noreferrer"><JiraMark /> Jira evidence ↗</a></div> : null })}
        {stage === 'Test plan' && signoffs.map(({ strategy, issue }) => { const link = issue && jiraBrowseURL(issue); return link && (issue?.labels && hasTestPlanLabel(issue.labels)) ? <div className="rfe-journey__stage-outbound" key={strategy.identity}><a href={link} target="_blank" rel="noopener noreferrer"><JiraMark /> Jira evidence ↗</a></div> : null })}
        {stage === 'Epic' && epicGroups.length > 0 && <div className="rfe-journey__stage-outbound"><EpicDetails rows={selected.kind === 'strategy' ? selected.epics : selected.strategies.flatMap(strategy => strategy.epics)} issues={epicJiraIssues} expanded={expanded === 'Epic'} /></div>}
        {expanded === stage && stage !== 'Epic' && !(noLinkedStrategy && (stage === 'Strategy' || stage === 'Sign-off' || stage === 'Test plan')) && !(stage === 'Sign-off' && signoffSummary === 'Sign-off label not present') && !(stage === 'Test plan' && testPlanSummary === 'Test-plan label not present') && <div className="rfe-journey__stage-detail">
          
        {stage === 'Strategy' && strategies.map(strategy => {
            const recommendations = [...new Set(strategy.observations.map(row => row.producer_recommendation || row.raw_result).filter((value): value is string => !!value))]
            return <div key={strategy.identity}><span className="rfe-journey__source">Pipeline</span> Strategy Pipeline <span className="rfe-journey__source rfe-journey__meta-label">Recorded {recommendations.length === 1 ? 'recommendation' : 'recommendations'}</span> {recommendations.length ? recommendations.map(value => value.charAt(0).toUpperCase() + value.slice(1)).join(', ') : 'Unavailable'}</div>
          })}
          {stage === 'Sign-off' && <JiraUpdateTimes items={signoffs} timeNote="not a sign-off time" />}
          {stage === 'Test plan' && <>
            <JiraUpdateTimes items={signoffs} timeNote="not a test-plan completion time" />
          </>}
        </div>}
      </section>)}
    </aside></div></Portal>}
  </div>
}
