import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { assessmentVerdictText, compareJourneyEvidenceOrder, formatBatchDuration, groupJourneyEpics, journeyActivity, journeyCurrentStage, journeyEvidenceStage, journeyRecordedEvidenceStage, journeyItems, journeyMarkerVisual, journeyRunHistory, lifecycleStatus, lifecycleText, replaceCompletedIssues, strategyJiraText } from '../../web/patternfly/src/charts/rfeJourneyModel.ts'

test('stage and marker states stay consistent for linked, absent and unavailable Jira evidence', () => {
  const signed = journeyCurrentStage(true, [['strat-creator-human-sign-off']])
  const notSigned = journeyCurrentStage(true, [[]])
  const unknown = journeyCurrentStage(true, [null])
  assert.equal(journeyMarkerVisual('rfe', 'Strategy', true, signed), 'linked-striped')
  assert.equal(journeyMarkerVisual('strategy', 'Strategy', true, signed), 'observed')
  assert.equal(journeyMarkerVisual('rfe', 'Sign-off', false, signed), 'linked')
  assert.equal(journeyMarkerVisual('strategy', 'Sign-off', false, signed), 'observed')
  assert.equal(journeyMarkerVisual('rfe', 'Sign-off', false, notSigned), 'gate-not-observed')
  assert.equal(journeyMarkerVisual('rfe', 'Sign-off', false, unknown), 'unavailable')
  assert.equal(journeyMarkerVisual('rfe', 'Test plan', true, signed), 'linked')
  assert.equal(journeyMarkerVisual('strategy', 'Test plan', true, signed), 'observed')
  assert.equal(journeyMarkerVisual('rfe', 'RFE', true, signed), 'no-verdict')
  assert.equal(journeyMarkerVisual('strategy', 'Epic', true, signed), 'no-verdict')
  assert.equal(journeyMarkerVisual('rfe', 'Epic', true, signed), 'linked')
})

const checked = labels => ({ labels, state: 'checked' })

test('Jira lifecycle status distinguishes observed, absent, mixed, failed and unsupported evidence', () => {
  assert.equal(lifecycleStatus('Sign-off', [checked(['strat-creator-human-sign-off'])]), 'recorded')
  assert.equal(lifecycleStatus('Test plan', [checked(['test-plan-rubric-pass'])]), 'recorded')
  assert.equal(lifecycleStatus('Sign-off', [checked([])]), 'absent')
  assert.equal(lifecycleStatus('Test plan', [checked(['test-plan-auto-created']), checked([])]), 'mixed')
  assert.equal(lifecycleStatus('Sign-off', []), 'no-link')
  assert.equal(lifecycleStatus('Test plan', [{ labels: null, state: 'checked' }]), 'unavailable')
  assert.equal(lifecycleStatus('Test plan', [{ labels: null, state: 'failed' }]), 'failed')
  assert.equal(lifecycleStatus('Test plan', [{ labels: null, state: 'unsupported' }]), 'unsupported')
  assert.equal(lifecycleStatus('Sign-off', [checked(['strat-creator-human-sign-off']), { labels: null, state: 'loading' }]), 'loading')
  assert.equal(lifecycleStatus('Sign-off', [{ labels: null, state: 'failed' }, { labels: null, state: 'unsupported' }]), 'failed')
})

test('lifecycle text never presents a failed or unsupported check as absent evidence', () => {
  for (const status of ['failed', 'unsupported', 'unavailable', 'loading', 'no-link']) {
    assert.doesNotMatch(lifecycleText(status, 'Sign-off'), /not found|No test-plan label/)
  }
  assert.match(lifecycleText('failed', 'Test plan'), /Status unavailable/)
  assert.equal(lifecycleText('absent', 'Sign-off'), 'Sign-off label not found in Jira')
  assert.equal(lifecycleText('absent', 'Test plan'), 'No test-plan label found in Jira')
  assert.doesNotMatch(strategyJiraText(false, 'checked'), /DevLake/)
  assert.match(strategyJiraText(false, 'failed'), /status unavailable/)
  assert.match(strategyJiraText(false, 'unsupported'), /not available/)
  assert.equal(strategyJiraText(true, 'failed'), 'Recorded in Jira')
})

test('test-plan Jira evidence follows the AI-First lifecycle labels', () => {
  for (const label of ['test-plan-auto-created', 'test-plan-auto-revised', 'test-plan-rubric-pass', 'test-plan-needs-attention']) {
    assert.equal(lifecycleStatus('Test plan', [checked([label])]), 'recorded')
  }
  assert.equal(lifecycleStatus('Test plan', [checked(['unrelated'])]), 'absent')
})

test('a completed retry replaces results for retried keys and keeps other batches', () => {
  const previous = [{ key: 'PLAN-1', status: 'Old' }, { key: 'PLAN-2', status: 'Gone' }, { key: 'PLAN-9', status: 'Other batch' }]
  const merged = replaceCompletedIssues(previous, [{ key: 'plan-1', status: 'New' }], ['PLAN-1', 'plan-2'])
  assert.deepEqual(merged.map(issue => [issue.key, issue.status]), [['PLAN-9', 'Other batch'], ['plan-1', 'New']])
  assert.deepEqual(replaceCompletedIssues(previous, [], []), previous)
})

test('batch duration rounds whole seconds once and project keys match case-insensitively', () => {
  assert.equal(formatBatchDuration(119600), '2m 0s')
  assert.equal(formatBatchDuration(60000), '1m 0s')
  assert.equal(formatBatchDuration(59499), '0m 59s')
  assert.equal(assessmentVerdictText('FAIL '), 'FAIL')
  assert.equal(assessmentVerdictText(null), 'Verdict not recorded')
  const items = [
    { connection_id: 1, source_instance: 'jira.example', work_item_id: 'a', item_key: 'req-1' },
    { connection_id: 1, source_instance: 'jira.example', work_item_id: 'b', item_key: 'PLAN-2' },
  ]
  const entries = journeyItems(items, [], [], ['Req'], ['plan'])
  assert.deepEqual(entries.map(item => item.kind).sort(), ['rfe', 'strategy'])
})

test('activity uses comparable producer times and rejects timezone-free values', () => {
  const items = ['REQ-1', 'REQ-2', 'REQ-3'].map((key, index) => ({ connection_id: 1, source_instance: 'jira.example', work_item_id: String(index), item_key: key }))
  const observations = [
    { connection_id: 1, source_instance: 'jira.example', work_item_id: '0', observation_id: 'a', observation_kind: 'processing_result', producer_time: '2026-12-01T10:00:00', timezone_status: 'unspecified' },
    { connection_id: 1, source_instance: 'jira.example', work_item_id: '1', observation_id: 'b', observation_kind: 'processing_result', producer_time: '2026-12-01T10:00:00Z', timezone_status: 'utc' },
    { connection_id: 1, source_instance: 'jira.example', work_item_id: '2', observation_id: 'c', observation_kind: 'processing_result', producer_time: '2026-12-02T10:00:00+00:00', timezone_status: 'offset' },
  ]
  const result = journeyItems(items, observations, [], [], ['REQ'])
  assert.equal(journeyActivity(result.find(item => item.key === 'REQ-1')), null)
  assert.equal(journeyActivity(result.find(item => item.key === 'REQ-3')), Date.parse('2026-12-02T10:00:00Z'))
})

test('a linked Epic batch can provide activity while timezone-free times remain unknown', () => {
  const items = [
    { connection_id: 1, source_instance: 'jira.example', work_item_id: 'r', item_key: 'REQ-9' },
    { connection_id: 1, source_instance: 'jira.example', work_item_id: 's', item_key: 'PLAN-3' },
  ]
  const links = [{ connection_id: 1, source_instance: 'jira.example', rfe_id: 'r', strategy_id: 's', observation_id: 'link' }]
  const epic = { connection_id: 1, source_instance: 'jira.example', strategy_id: 's', generated_epic_id: 'E1', observation_id: 'epic', source_id: 'generator', station_id: 'epic', execution_id: 'run', batch_completed_at: '2026-12-06T21:45:21Z' }
  const entries = journeyItems(items, [], links, ['REQ'], ['PLAN'], [epic])
  assert.equal(journeyActivity(entries.find(item => item.key === 'REQ-9')), Date.parse(epic.batch_completed_at))
  const withoutZone = journeyItems(items, [], links, ['REQ'], ['PLAN'], [{ ...epic, batch_completed_at: '2026-12-06T21:45:21' }])
  assert.equal(journeyActivity(withoutZone.find(item => item.key === 'REQ-9')), null)
})

test('items with a linked Strategy appear before unlinked RFEs', () => {
  const items = [
    { connection_id: 1, source_instance: 'jira.example', work_item_id: 'a', item_key: 'REQ-1' },
    { connection_id: 1, source_instance: 'jira.example', work_item_id: 'r', item_key: 'REQ-9' },
    { connection_id: 1, source_instance: 'jira.example', work_item_id: 's', item_key: 'PLAN-3' },
  ]
  const links = [{ connection_id: 1, source_instance: 'jira.example', rfe_id: 'r', strategy_id: 's', observation_id: 'link' }]
  const entries = journeyItems(items, [], links, ['REQ'], ['PLAN'])
  assert.deepEqual(entries.filter(item => item.kind === 'rfe').map(item => item.key), ['REQ-9', 'REQ-1'])
})

test('stage filter distinguishes recorded, missing and mixed sign-off evidence', () => {
  const signed = ['strat-creator-human-sign-off']
  assert.equal(journeyCurrentStage(true, []), 'rfe')
  assert.equal(journeyCurrentStage(false, []), 'unknown')
  assert.equal(journeyCurrentStage(true, [signed]), 'signed')
  assert.equal(journeyCurrentStage(true, [[]]), 'strategy')
  assert.equal(journeyCurrentStage(true, [null]), 'unknown')
  assert.equal(journeyCurrentStage(true, [signed, []]), 'unknown')
})

test('downstream stage summaries distinguish evidence and unavailable Jira', () => {
  const plan = ['test-plan-auto-created']
  assert.equal(journeyEvidenceStage(true, [[]], true), 'epic')
  assert.equal(journeyEvidenceStage(true, [plan], false), 'test_plan')
  assert.equal(journeyEvidenceStage(true, [plan], true), 'epic_and_test_plan')
  assert.equal(journeyEvidenceStage(true, [null], true), 'unknown')
  assert.equal(journeyEvidenceStage(true, [plan, null], true), 'epic_and_test_plan')
  assert.equal(journeyEvidenceStage(true, [['strat-creator-human-sign-off']], false), 'signed')
})

test('table orders evidence categories first and ticket keys within each category', () => {
  const stages = ['unknown', 'rfe', 'strategy', 'signed', 'test_plan', 'epic', 'epic_and_test_plan']
  const rows = stages.map((stage, index) => ({ stage, item: { key: `REQ-${index}`, identity: String(index), kind: 'rfe' } }))
  rows.push({ stage: 'epic_and_test_plan', item: { key: 'REQ-0', identity: 'other', kind: 'rfe' } })
  const ordered = rows.sort(compareJourneyEvidenceOrder)
  assert.deepEqual(ordered.map(row => row.stage), ['epic_and_test_plan', 'epic_and_test_plan', 'epic', 'test_plan', 'signed', 'strategy', 'rfe', 'unknown'])
  assert.deepEqual(ordered.slice(0, 2).map(row => row.item.key), ['REQ-0', 'REQ-6'])
})

test('recorded evidence controls ordering even when Jira status is unknown', () => {
  assert.equal(journeyEvidenceStage(true, [null], true), 'unknown')
  assert.equal(journeyRecordedEvidenceStage(true, [null], true), 'epic')
  assert.equal(journeyRecordedEvidenceStage(true, [null], false), 'strategy')
  assert.equal(journeyRecordedEvidenceStage(true, [], false), 'rfe')
  assert.equal(journeyRecordedEvidenceStage(false, [], false), 'unknown')
  const rows = ['REQ-100', 'REQ-2', 'REQ-10'].map(key => ({ stage: 'rfe', item: { key, identity: key, kind: 'rfe' } }))
  assert.deepEqual(rows.sort(compareJourneyEvidenceOrder).map(row => row.item.key), ['REQ-2', 'REQ-10', 'REQ-100'])
})

const record = (overrides = {}) => ({
  connectionId: 'connection-A', sourceId: 'source-A', stationId: 'strategy', itemKey: 'NEW-900',
  executionId: 'run-1', observationId: 'revision-1', producerStatus: 'Refined',
  recommendation: 'revise', reportUrl: 'https://example.test/report',
  producerTime: '2026-01-01T10:00:00Z', ...overrides,
})

test('joins links and evidence only within the same connection and Jira instance', () => {
  const items = [
    { connection_id: 1, source_instance: 'jira-one', work_item_id: 'r', item_key: 'REQ-1' },
    { connection_id: 1, source_instance: 'jira-one', work_item_id: 's', item_key: 'PLAN-2' },
    { connection_id: 2, source_instance: 'jira-one', work_item_id: 'r', item_key: 'REQ-1' },
    { connection_id: 1, source_instance: 'jira-two', work_item_id: 'r', item_key: 'REQ-1' },
    { connection_id: 1, source_instance: 'jira-one', work_item_id: 'independent', item_key: 'PLAN-3' },
  ]
  const observations = [{ connection_id: 1, source_instance: 'jira-one', work_item_id: 'r', observation_id: 'obs', observation_kind: 'assessment', raw_verdict: 'PASS', raw_result: null }]
  const links = [{ connection_id: 1, source_instance: 'jira-one', rfe_id: 'r', strategy_id: 's', observation_id: 'link' }]
  const epic = { connection_id: 1, source_instance: 'jira-one', strategy_id: 's', generated_epic_id: 'PLAN-2-E001', recorded_jira_key: null, observation_id: 'e1', source_id: 'generator', station_id: 'epic', execution_id: 'run' }
  const entries = journeyItems(items, observations, links, ['REQ'], ['PLAN'], [epic, epic, { ...epic, connection_id: 2 }])
  assert.equal(entries.length, 5)
  const rfes = entries.filter(row => row.kind === 'rfe')
  assert.equal(rfes.filter(row => row.observations.length === 1).length, 1)
  assert.equal(rfes.filter(row => row.strategies.length === 1)[0].strategies[0].key, 'PLAN-2')
  assert.equal(entries.find(row => row.key === 'PLAN-2').epics.length, 1)
  assert.equal(entries.find(row => row.key === 'PLAN-2').epics[0].recorded_jira_key, null)
  assert.equal(entries.find(row => row.key === 'PLAN-3').kind, 'strategy')
})

test('groups Epic revisions by scoped run and preserves conflicting Jira keys', () => {
  const epic = { connection_id: 1, source_instance: 'jira-one', strategy_id: 's', generated_epic_id: 'PLAN-2-E001', recorded_jira_key: 'ENG-1', devlake_status: 'To Do', observation_id: 'e1', source_id: 'generator', station_id: 'epic', execution_id: 'run', source_run_id: 'batch', batch_duration_ms: 60000 }
  const groups = groupJourneyEpics([epic, { ...epic, observation_id: 'e2', recorded_jira_key: 'ENG-2' }, { ...epic, execution_id: 'another-run' }])
  assert.equal(groups.length, 2)
  assert.equal(groups[0].tasks.length, 1)
  assert.deepEqual(groups[0].tasks[0].jiraKeys, ['ENG-1', 'ENG-2'])
  assert.deepEqual(groups[0].tasks[0].devlakeStatuses, ['To Do'])
  assert.equal(groups[0].batchDurationMs, 60000)
  assert.equal(groupJourneyEpics([{ ...epic, execution_id: null }, { ...epic, execution_id: null, observation_id: 'e2' }]).length, 2)
})

test('groups revisions of the same scoped execution without losing their evidence', () => {
  const history = journeyRunHistory([record(), record({ observationId: 'revision-2', recommendation: 'approve' })])
  assert.equal(history.runs.length, 1)
  assert.equal(history.latest.observations.length, 2)
  assert.deepEqual(history.latest.observations.map(row => row.recommendation), ['revise', 'approve'])
})

test('never merges identical execution IDs from different sources or items', () => {
  const history = journeyRunHistory([record(), record({ sourceId: 'source-B' }), record({ itemKey: 'NEW-901' })])
  assert.equal(history.runs.length, 3)
  assert.equal(history.latest, null)
  assert.equal(history.ordering, 'unknown')
})

test('orders distinct offset-qualified runs but not timezone-free or tied times', () => {
  const newer = record({ executionId: 'run-2', observationId: 'o2', producerTime: '2026-01-02T10:00:00+00:00' })
  assert.equal(journeyRunHistory([record(), newer]).latest, null)
  assert.equal(journeyRunHistory([record(), newer], true).latest.executionId, 'run-2')
  assert.equal(journeyRunHistory([record(), { ...newer, producerTime: '2026-01-02T10:00:00' }], true).latest, null)
  assert.equal(journeyRunHistory([record(), { ...newer, producerTime: '2026-01-01T10:00:00Z' }], true).latest, null)
})

test('keeps observations with missing execution identities separate and does not infer a latest run', () => {
  const history = journeyRunHistory([record({ executionId: null }), record({ executionId: null, observationId: 'o2' })])
  assert.equal(history.runs.length, 2)
  assert.equal(history.latest, null)
  assert.equal(journeyRunHistory([record({ executionId: null })]).latest, null)
})
