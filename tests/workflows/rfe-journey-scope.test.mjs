import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildBody, buildDiagramBody, resolveTypeParams, usesRepoFilter, usesTimeRange } from '../../web/patternfly/src/charts/diagramRequest.ts'

test('RFE journey derives the same scope as AISDLC for each team', () => {
  const config = {
    rfe_jira_project: 'ALPHA, SHARED',
    strat_jira_project: 'STRAT',
    rfe_station_id: 'rfe-one, rfe-two',
    strategy_station_id: 'strategy',
  }
  assert.deepEqual(resolveTypeParams('rfe-journey', config), resolveTypeParams('aisdlc', config))
  assert.deepEqual(resolveTypeParams('rfe-journey', config).params.rfe_jira_projects, ['ALPHA', 'SHARED'])
  assert.deepEqual(resolveTypeParams('rfe-journey', { ...config, rfe_jira_project: 'BETA, SHARED' }).params.rfe_jira_projects, ['BETA', 'SHARED'])
  assert.deepEqual(resolveTypeParams('rfe-journey', { ...config, strategy_station_id: '' }).missing, ['strategy_station_id'])
})

test('journey sends its team identity without repository or date filters', () => {
  const body = buildBody({ type: 'rfe-journey', owner_id: 'team-one' }, [], [], [], [], 'days30', '', '')
  assert.equal(body.team_id, 'team-one')
  assert.equal(body.from, undefined)
  assert.equal(body.to, undefined)
  assert.equal(usesRepoFilter('rfe-journey'), false)
  assert.equal(usesTimeRange('rfe-journey'), false)
})

test('diagram parameters cannot replace the team identity set by the dashboard', () => {
  const body = buildBody({ type: 'rfe-journey', owner_id: 'team-one' }, [], [], [], [], 'days30', '', '')
  const result = buildDiagramBody(body, {}, { params: { team_id: 'team-two' } })
  assert.equal(result.team_id, 'team-one')
})
