const assert = require('node:assert/strict')
const { test } = require('node:test')
const vm = require('node:vm')
const workflow = require('../../workflows/aisdlc/rfe-journey.json').workflow
const assessments = require('../../workflows/aisdlc/rfe-journey-assessments.json').workflow
const jiraWorkflow = require('../../workflows/aisdlc/rfe-journey-jira.json').workflow
const epicJiraWorkflow = require('../../workflows/aisdlc/rfe-journey-epic-jira.json').workflow

test('workflow requires all four configured scope lists', () => {
  const input = JSON.parse(workflow.test_input)
  const result = vm.runInNewContext(workflow.input_script, { input })
  assert.deepEqual(JSON.parse(JSON.stringify(result)), input)
  for (const key of Object.keys(input)) {
    assert.throws(() => vm.runInNewContext(workflow.input_script, { input: { ...input, [key]: [] } }), /Missing or invalid/)
  }
})

test('workflow exposes empty evidence as empty collections', () => {
  const output = vm.runInNewContext(workflow.output_script, { results: {}, input: { rfe_jira_projects: ['REQ'], strat_jira_projects: ['PLAN'] } })
  assert.deepEqual(JSON.parse(JSON.stringify(output)), { type: 'rfe-journey', data: { items: [], observations: [], assessmentCounts: [], links: [], epics: [], rfeProjects: ['REQ'], strategyProjects: ['PLAN'] } })
})

test('assessment history requires an item identity and returns a bounded page', () => {
  const input = JSON.parse(assessments.test_input)
  vm.runInNewContext(assessments.input_script, { input })
  assert.throws(() => vm.runInNewContext(assessments.input_script, { input: { ...input, item_id: '' } }), /Missing or invalid/)
  const rows = Array.from({ length: 51 }, (_, index) => ({ observation_id: `o${index}` }))
  const result = vm.runInNewContext(assessments.output_script, { results: { assessments: rows } })
  assert.equal(result.data.assessments.length, 50)
  assert.equal(result.data.next, 'o49')
})

test('Jira lookup rejects out-of-scope keys and treats failed or incomplete searches as unknown', () => {
  const input = JSON.parse(jiraWorkflow.test_input)
  const scoped = vm.runInNewContext(jiraWorkflow.input_script, { input })
  assert.throws(() => vm.runInNewContext(jiraWorkflow.input_script, { input: { ...input, issue_keys: ['OTHER-1'] } }), /outside configured projects/)
  assert.throws(() => vm.runInNewContext(jiraWorkflow.input_script, { input: { ...input, issue_keys: ['EXAMPLE-1) OR project=OTHER'] } }), /outside configured projects/)
  const context = {}
  vm.runInNewContext(jiraWorkflow.pull_data_script, { input: scoped, context, jira: { searchComplete: () => ({ error: 'unavailable' }) } })
  const output = vm.runInNewContext(jiraWorkflow.output_script, { input: scoped, context })
  assert.equal(output.data.unavailable, true)
  assert.equal(output.data.complete, false)
  assert.equal(output.data.issues.length, 0)
})

test('Epic Jira lookup sends only keys linked to an in-scope Strategy', () => {
  const input = JSON.parse(epicJiraWorkflow.test_input)
  const scoped = vm.runInNewContext(epicJiraWorkflow.input_script, { input })
  let jql = ''
  const jira = { searchComplete: query => { jql = query; return { issues: [{ key: 'ENG-1', fields: { summary: 'Current title', status: { name: 'Ready' } } }], complete: true } } }
  const empty = vm.runInNewContext(epicJiraWorkflow.output_script, { input: scoped, results: { eligible: [] }, jira })
  assert.equal(jql, '')
  assert.equal(empty.data.issues.length, 0)
  const output = vm.runInNewContext(epicJiraWorkflow.output_script, { input: scoped, results: { eligible: [{ item_key: 'ENG-1' }, { item_key: 'OTHER-9' }] }, jira })
  assert.equal(jql, 'key in (ENG-1)')
  assert.equal(output.data.issues[0].title, 'Current title')
})
