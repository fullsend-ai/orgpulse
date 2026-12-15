/** Source-qualified identities prevent runs from different collectors being merged. */
export interface JourneyRunEvidence {
  connectionId: string
  sourceId: string
  stationId: string
  itemKey: string
  executionId: string | null
  observationId: string
  producerStatus: string | null
  recommendation: string | null
  reportUrl: string | null
  /** A producer timestamp; only offset-qualified instants can order different runs. */
  producerTime: string | null
}

export interface RecordedJourneyRun {
  executionId: string | null
  observations: JourneyRunEvidence[]
}

export interface JourneyRunHistory {
  latest: RecordedJourneyRun | null
  runs: RecordedJourneyRun[]
  ordering: 'single' | 'chronological' | 'unknown'
}

const testPlanLabels = new Set(['test-plan-auto-created', 'test-plan-auto-revised', 'test-plan-rubric-pass', 'test-plan-needs-attention'])
const signOffLabel = 'strat-creator-human-sign-off'

export function hasTestPlanLabel(labels: readonly string[]): boolean {
  return labels.some(label => testPlanLabels.has(label))
}

/** How the Jira check for one Strategy ended; only 'checked' means the issue can be trusted. */
export type JiraEvidenceState = 'loading' | 'failed' | 'unsupported' | 'checked'

export interface StrategyJiraEvidence {
  /** null when Jira returned no usable labels for this Strategy. */
  labels: readonly string[] | null
  state: JiraEvidenceState
}

export type LifecycleStage = 'Sign-off' | 'Test plan'
export type LifecycleStatus = 'no-link' | 'loading' | 'failed' | 'unsupported' | 'unavailable' | 'recorded' | 'mixed' | 'absent'

/** One state per stage, shared by the table marker, its popup and the details panel. */
export function lifecycleStatus(stage: LifecycleStage, evidence: readonly StrategyJiraEvidence[]): LifecycleStatus {
  if (evidence.length === 0) return 'no-link'
  const recorded = (labels: readonly string[]) => stage === 'Sign-off' ? labels.includes(signOffLabel) : hasTestPlanLabel(labels)
  const unknown = evidence.filter(entry => entry.labels === null)
  if (unknown.length > 0) {
    for (const state of ['loading', 'failed', 'unsupported'] as const) {
      if (unknown.some(entry => entry.state === state)) return state
    }
    return 'unavailable'
  }
  const count = evidence.filter(entry => recorded(entry.labels!)).length
  if (count === evidence.length) return 'recorded'
  return count > 0 ? 'mixed' : 'absent'
}

export function lifecycleText(status: LifecycleStatus, stage: LifecycleStage): string {
  switch (status) {
    case 'no-link': return 'Jira not checked: no linked Strategy'
    case 'loading': return 'Checking Jira…'
    case 'failed': return 'Status unavailable: Jira check failed'
    case 'unsupported': return 'Jira check not available for this ticket'
    case 'unavailable': return 'Jira did not return the linked Strategy'
    case 'recorded': return 'Recorded in Jira'
    case 'mixed': return 'Mixed across linked Strategies'
    default: return stage === 'Sign-off' ? 'Sign-off label not found in Jira' : 'No test-plan label found in Jira'
  }
}

/** Text for a Strategy's own Jira record, never presenting an unchecked Jira as absence. */
export function strategyJiraText(found: boolean, state: JiraEvidenceState): string {
  if (found) return 'Recorded in Jira'
  switch (state) {
    case 'loading': return 'Checking Jira…'
    case 'failed': return 'Strategy recorded. Jira status unavailable'
    case 'unsupported': return 'Strategy recorded. Jira check not available for this ticket'
    default: return 'Strategy recorded. Jira did not return it'
  }
}

/** Verdicts are shown exactly as recorded; no value is promoted to a latest outcome. */
export function assessmentVerdictText(verdict: string | null | undefined): string {
  return verdict && verdict.trim() ? verdict.trim() : 'Verdict not recorded'
}

/** Whole seconds are rounded once, so 119.6 s reads 2m 0s rather than 1m 0s. */
export function formatBatchDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export function normalizeProjects(projects: readonly string[]): string[] {
  return projects.map(project => project.trim().toUpperCase())
}

export interface JiraIssueLike { key: string }

/** A completed batch replaces the earlier result for its keys, including issues Jira no longer returns. */
export function replaceCompletedIssues<T extends JiraIssueLike>(previous: readonly T[], next: readonly T[], completedKeys: readonly string[]): T[] {
  const replaced = new Set(completedKeys.map(key => key.toUpperCase()))
  const merged = new Map(previous.filter(issue => !replaced.has(issue.key.toUpperCase())).map(issue => [issue.key.toUpperCase(), issue] as const))
  for (const issue of next) merged.set(issue.key.toUpperCase(), issue)
  return [...merged.values()]
}

export function journeyCurrentStage(hasAssessment: boolean, labels: readonly (readonly string[] | null)[]): 'signed' | 'strategy' | 'rfe' | 'unknown' {
  if (!labels.length) return hasAssessment ? 'rfe' : 'unknown'
  if (labels.some(value => value === null)) return 'unknown'
  if (labels.every(value => value!.includes('strat-creator-human-sign-off'))) return 'signed'
  if (labels.every(value => !value!.includes('strat-creator-human-sign-off'))) return 'strategy'
  return 'unknown'
}

export type JourneyEvidenceStage = 'epic' | 'test_plan' | 'epic_and_test_plan' | 'signed' | 'strategy' | 'rfe' | 'unknown'

const evidenceStageRank: Record<JourneyEvidenceStage, number> = {
  epic_and_test_plan: 0, epic: 1, test_plan: 2, signed: 3, strategy: 4, rfe: 5, unknown: 6,
}
const ticketKeyCollator = new Intl.Collator(undefined, { numeric: true })

export function compareJourneyEvidenceOrder(a: { stage: JourneyEvidenceStage; item: JourneyItem }, b: { stage: JourneyEvidenceStage; item: JourneyItem }): number {
  return evidenceStageRank[a.stage] - evidenceStageRank[b.stage] || ticketKeyCollator.compare(a.item.key, b.item.key) || a.item.identity.localeCompare(b.item.identity) || a.item.kind.localeCompare(b.item.kind)
}

/** Recorded evidence determines ordering even when the current Jira status is unavailable. */
export function journeyRecordedEvidenceStage(hasAssessment: boolean, labels: readonly (readonly string[] | null)[], hasEpic: boolean): JourneyEvidenceStage {
  const hasTestPlan = labels.some(value => value !== null && hasTestPlanLabel(value))
  if (hasEpic && hasTestPlan) return 'epic_and_test_plan'
  if (hasEpic) return 'epic'
  if (hasTestPlan) return 'test_plan'
  if (journeyCurrentStage(hasAssessment, labels) === 'signed') return 'signed'
  if (labels.length) return 'strategy'
  return hasAssessment ? 'rfe' : 'unknown'
}

/** Downstream labels describe observed evidence, not a run outcome or a causal sequence. */
export function journeyEvidenceStage(hasAssessment: boolean, labels: readonly (readonly string[] | null)[], hasEpic: boolean): JourneyEvidenceStage {
  const hasTestPlan = labels.some(value => value !== null && hasTestPlanLabel(value))
  if (hasEpic && hasTestPlan) return 'epic_and_test_plan'
  if (hasTestPlan) return 'test_plan'
  if (hasEpic) return labels.some(value => value === null) ? 'unknown' : 'epic'
  return journeyCurrentStage(hasAssessment, labels)
}

/** Shared by table and sidebar so a marker has one meaning everywhere. */
export function journeyMarkerVisual(kind: 'rfe' | 'strategy', stage: 'RFE' | 'Strategy' | 'Sign-off' | 'Epic' | 'Test plan', hasEvidence: boolean, current: 'signed' | 'strategy' | 'rfe' | 'unknown'): string {
  if (stage === 'RFE') return hasEvidence ? 'no-verdict' : 'unavailable'
  if (stage === 'Strategy') return kind === 'strategy' ? 'observed' : hasEvidence ? 'linked-striped' : 'unavailable'
  if (stage === 'Sign-off') return current === 'signed' ? kind === 'rfe' ? 'linked' : 'observed' : current === 'strategy' ? 'gate-not-observed' : 'unavailable'
  if (stage === 'Epic') return hasEvidence ? kind === 'rfe' ? 'linked' : 'no-verdict' : 'unavailable'
  return hasEvidence ? kind === 'rfe' ? 'linked' : 'observed' : 'unavailable'
}

export interface JourneyItemRow {
  connection_id: string | number
  work_item_id: string
  item_key: string
  source_instance: string
  devlake_status?: string | null
}

export interface JourneyObservationRow {
  connection_id: string | number
  work_item_id: string
  source_instance: string
  observation_id: string
  observation_kind: string
  source_id?: string | null
  station_id?: string | null
  item_key?: string | null
  execution_id?: string | null
  raw_verdict: string | null
  raw_result: string | null
  producer_status?: string | null
  producer_recommendation?: string | null
  producer_time?: string | null
  timezone_status?: string | null
  report_url?: string | null
}

export interface JourneyLinkRow {
  connection_id: string | number
  source_instance: string
  rfe_id: string
  strategy_id: string
  observation_id: string
}

export interface JourneyItem {
  identity: string
  key: string
  connectionId: string
  workItemId: string
  kind: 'rfe' | 'strategy'
  sourceInstance: string
  devlakeStatus: string | null
  observations: JourneyObservationRow[]
  assessmentCount: number
  assessmentPassCount: number
  assessmentReportCount: number | null
  strategies: JourneyItem[]
  epics: JourneyEpicRow[]
}

/** Only explicit, offset-qualified producer timestamps can be compared across sources. */
export function journeyActivity(item: JourneyItem): number | null {
  const strategies = item.kind === 'strategy' ? [item] : item.strategies
  const observations = [...item.observations, ...strategies.flatMap(strategy => strategy === item ? [] : strategy.observations)]
  const times = observations.flatMap(row => {
    const time = row.producer_time
    if (!time || !row.timezone_status || row.timezone_status === 'unspecified' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(time)) return []
    const value = Date.parse(time)
    return Number.isFinite(value) ? [value] : []
  })
  for (const epic of strategies.flatMap(strategy => strategy.epics)) {
    if (!epic.batch_completed_at || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(epic.batch_completed_at)) continue
    const time = Date.parse(epic.batch_completed_at)
    if (Number.isFinite(time)) times.push(time)
  }
  return times.length ? Math.max(...times) : null
}

export interface JourneyAssessmentCount {
  connection_id: string | number
  source_instance: string
  work_item_id: string
  assessment_count: number
  pass_count?: number
  report_count?: number
}

export interface JourneyEpicRow {
  connection_id: string | number
  source_instance: string
  strategy_id: string
  generated_epic_id: string
  recorded_jira_key: string | null
  devlake_status?: string | null
  observation_id: string
  source_id: string
  station_id: string
  execution_id: string | null
  source_run_id?: string | null
  batch_duration_ms?: number | null
  /** Source-verified batch completion, including an explicit UTC offset. */
  batch_completed_at?: string | null
  strategy_result?: string | null
  run_report_url?: string | null
  report_url?: string | null
}

export interface JourneyEpicGroup {
  identity: string
  sourceId: string
  sourceRunId: string | null
  batchDurationMs: number | null
  batchCompletedAt: string | null
  strategyResult: string | null
  runReportUrl: string | null
  tasks: Array<{ generatedId: string; jiraKeys: string[]; reportUrls: string[]; devlakeStatuses: string[] }>
}

export function groupJourneyEpics(rows: readonly JourneyEpicRow[]): JourneyEpicGroup[] {
  const groups = new Map<string, JourneyEpicGroup>()
  for (const row of rows) {
    const identity = JSON.stringify([String(row.connection_id), row.source_instance, row.strategy_id, row.source_id, row.station_id, row.execution_id === null ? ['observation', row.observation_id] : ['execution', row.execution_id]])
    let group = groups.get(identity)
    if (!group) {
      group = { identity, sourceId: row.source_id, sourceRunId: row.source_run_id || null, batchDurationMs: row.batch_duration_ms ?? null, batchCompletedAt: row.batch_completed_at || null, strategyResult: row.strategy_result || null, runReportUrl: row.run_report_url || null, tasks: [] }
      groups.set(identity, group)
    } else {
      if (group.sourceRunId !== (row.source_run_id || null)) group.sourceRunId = null
      if (group.batchDurationMs !== (row.batch_duration_ms ?? null)) group.batchDurationMs = null
      if (group.batchCompletedAt !== (row.batch_completed_at || null)) group.batchCompletedAt = null
      if (group.strategyResult !== (row.strategy_result || null)) group.strategyResult = null
      if (group.runReportUrl !== (row.run_report_url || null)) group.runReportUrl = null
    }
    let task = group.tasks.find(entry => entry.generatedId === row.generated_epic_id)
    if (!task) {
      task = { generatedId: row.generated_epic_id, jiraKeys: [], reportUrls: [], devlakeStatuses: [] }
      group.tasks.push(task)
    }
    if (row.recorded_jira_key && !task.jiraKeys.includes(row.recorded_jira_key)) task.jiraKeys.push(row.recorded_jira_key)
    if (row.report_url && !task.reportUrls.includes(row.report_url)) task.reportUrls.push(row.report_url)
    if (row.devlake_status && !task.devlakeStatuses.includes(row.devlake_status)) task.devlakeStatuses.push(row.devlake_status)
  }
  return [...groups.values()]
}

function itemIdentity(connectionId: string | number, instance: string, id: string): string {
  return JSON.stringify([String(connectionId), instance, id])
}

/** Preserve collector and Jira identities; never join records by ticket key alone. */
export function journeyItems(
  items: readonly JourneyItemRow[], observations: readonly JourneyObservationRow[],
  links: readonly JourneyLinkRow[], rfeProjects: readonly string[], strategyProjects: readonly string[], epics: readonly JourneyEpicRow[] = [], assessmentCounts: readonly JourneyAssessmentCount[] = [],
): JourneyItem[] {
  const entries = new Map<string, JourneyItem>()
  const rfeKeys = normalizeProjects(rfeProjects)
  const strategyKeys = normalizeProjects(strategyProjects)
  for (const row of items) {
    const project = row.item_key.split('-', 1)[0].toUpperCase()
    const kinds: Array<'rfe' | 'strategy'> = []
    if (rfeKeys.includes(project)) kinds.push('rfe')
    if (strategyKeys.includes(project)) kinds.push('strategy')
    for (const kind of kinds) {
      const identity = itemIdentity(row.connection_id, row.source_instance, row.work_item_id)
      entries.set(JSON.stringify([identity, kind]), { identity, key: row.item_key, connectionId: String(row.connection_id), workItemId: row.work_item_id, kind, sourceInstance: row.source_instance, devlakeStatus: row.devlake_status || null, observations: [], assessmentCount: 0, assessmentPassCount: 0, assessmentReportCount: null, strategies: [], epics: [] })
    }
  }
  const byWorkItem = new Map<string, JourneyItem[]>()
  for (const entry of entries.values()) {
    const key = entry.identity
    byWorkItem.set(key, [...(byWorkItem.get(key) || []), entry])
  }
  for (const observation of observations) {
    const key = itemIdentity(observation.connection_id, observation.source_instance, observation.work_item_id)
    for (const entry of byWorkItem.get(key) || []) {
      if (!entry.observations.some(row => row.observation_id === observation.observation_id)) entry.observations.push(observation)
    }
  }
  for (const count of assessmentCounts) {
    const rfe = entries.get(JSON.stringify([itemIdentity(count.connection_id, count.source_instance, count.work_item_id), 'rfe']))
    if (rfe) { rfe.assessmentCount = Number(count.assessment_count) || 0; rfe.assessmentPassCount = Number(count.pass_count) || 0; rfe.assessmentReportCount = count.report_count == null ? null : Number(count.report_count) || 0 }
  }
  for (const link of links) {
    const rfe = entries.get(JSON.stringify([itemIdentity(link.connection_id, link.source_instance, link.rfe_id), 'rfe']))
    const strategy = entries.get(JSON.stringify([itemIdentity(link.connection_id, link.source_instance, link.strategy_id), 'strategy']))
    if (rfe && strategy && !rfe.strategies.some(item => item.identity === strategy.identity)) rfe.strategies.push(strategy)
  }
  for (const epic of epics) {
    const strategy = entries.get(JSON.stringify([itemIdentity(epic.connection_id, epic.source_instance, epic.strategy_id), 'strategy']))
    if (strategy && !strategy.epics.some(row => row.observation_id === epic.observation_id && row.recorded_jira_key === epic.recorded_jira_key)) strategy.epics.push(epic)
  }
  return [...entries.values()].sort((a, b) => {
    const aHasStrategy = a.kind === 'strategy' || a.strategies.length > 0
    const bHasStrategy = b.kind === 'strategy' || b.strategies.length > 0
    return Number(bHasStrategy) - Number(aHasStrategy) || a.key.localeCompare(b.key) || a.identity.localeCompare(b.identity)
  })
}

function runIdentity(row: JourneyRunEvidence): string {
  return JSON.stringify([
    row.connectionId,
    row.sourceId,
    row.stationId,
    row.itemKey,
    row.executionId === null ? ['observation', row.observationId] : ['execution', row.executionId],
  ])
}

function runInstant(run: RecordedJourneyRun): number | null {
  const times = run.observations.map(row => row.producerTime)
  if (times.some(value => value === null || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value))) return null
  const instants = times.map(value => Date.parse(value!))
  if (instants.some(value => !Number.isFinite(value)) || new Set(instants).size !== 1) return null
  return instants[0]
}

/** A report revision is evidence about its execution, not another attempt. */
export function journeyRunHistory(rows: readonly JourneyRunEvidence[], allowTimeOrdering = false): JourneyRunHistory {
  const groups = new Map<string, RecordedJourneyRun>()
  for (const row of rows) {
    const id = runIdentity(row)
    let run = groups.get(id)
    if (!run) {
      run = { executionId: row.executionId, observations: [] }
      groups.set(id, run)
    }
    if (!run.observations.some(observation => observation.observationId === row.observationId)) {
      run.observations.push(row)
    }
  }
  const runs = [...groups.values()]
  if (runs.length === 0) return { latest: null, runs, ordering: 'unknown' }
  if (runs.length === 1 && runs[0].executionId !== null) return { latest: runs[0], runs, ordering: 'single' }
  // Without execution identity or distinct comparable timestamps, no run is called latest.
  const scopes = new Set(rows.map(row => JSON.stringify([row.connectionId, row.sourceId, row.stationId, row.itemKey])))
  if (!allowTimeOrdering || scopes.size !== 1) return { latest: null, runs, ordering: 'unknown' }
  const times = runs.map(run => run.executionId === null ? null : runInstant(run))
  if (times.some(time => time === null) || new Set(times).size !== times.length) {
    return { latest: null, runs, ordering: 'unknown' }
  }
  const ordered = runs.map((run, index) => ({ run, time: times[index]! }))
    .sort((a, b) => b.time - a.time).map(entry => entry.run)
  return { latest: ordered[0], runs: ordered, ordering: 'chronological' }
}
