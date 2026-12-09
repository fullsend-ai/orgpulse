const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createRequire } = require('node:module')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const frontendRequire = createRequire(path.join(root, 'web/patternfly/package.json'))
const esbuild = frontendRequire('esbuild')
const React = frontendRequire('react')
const { renderToStaticMarkup } = frontendRequire('react-dom/server')

test('journey displays scoped records and keeps missing stages unknown', () => {
  const built = esbuild.buildSync({
    entryPoints: [path.join(root, 'web/patternfly/src/charts/RFEJourney.tsx')],
    bundle: true, write: false, platform: 'node', format: 'cjs',
    external: ['react', 'react-dom'], loader: { '.css': 'empty' },
  })
  const result = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(result, result.exports, frontendRequire)
  const data = {
    rfeProjects: ['REQ'], strategyProjects: ['PLAN'], links: [], epics: [],
    items: [{ connection_id: 1, source_instance: 'jira.example', work_item_id: 'r', item_key: 'REQ-42', devlake_status: 'In Review' }],
    assessmentCounts: [{ connection_id: 1, source_instance: 'jira.example', work_item_id: 'r', assessment_count: 1 }],
    observations: [{ connection_id: 1, source_instance: 'jira.example', work_item_id: 'r', observation_id: 'a', observation_kind: 'assessment', raw_verdict: 'PASS', raw_result: null }],
  }
  const html = renderToStaticMarkup(React.createElement(result.exports.default, { data }))
  assert.match(html, /REQ-42/)
  assert.match(html, /RFEs <small>1<\/small>/)
  assert.match(html, /RFE: 1 assessment recorded/)
  assert.match(html, /aria-label="About Now" aria-expanded="false"/)
  assert.doesNotMatch(html, /Latest verdict|Jira status|Last activity|<th>Runs<\/th>/)
  assert.match(html, /Sign-off: Jira not checked: no linked Strategy/)
  assert.match(html, /aria-label="Open details for REQ-42"/)
  assert.doesNotMatch(html, /DevLake/)
  assert.doesNotMatch(html, /snapshot/i)

  const linkedData = {
    ...data,
    items: [...data.items, { connection_id: 1, source_instance: 'jira.example', work_item_id: 's', item_key: 'PLAN-7' }],
    links: [{ connection_id: 1, source_instance: 'jira.example', rfe_id: 'r', strategy_id: 's', observation_id: 'link' }],
    epics: [{ connection_id: 1, source_instance: 'jira.example', strategy_id: 's', generated_epic_id: 'PLAN-7-E001', recorded_jira_key: null, observation_id: 'epic', source_id: 'producer', station_id: 'epic', execution_id: 'run' }],
  }
  const linkedHtml = renderToStaticMarkup(React.createElement(result.exports.default, { data: linkedData }))
  assert.match(linkedHtml, /from REQ-42/)
  assert.match(linkedHtml, /RFE: Linked to REQ-42/)
  assert.match(linkedHtml, /Epic: 1 recorded Epic task/)
  assert.doesNotMatch(linkedHtml, /Latest run succeeded/)
})

test('Epic task evidence links render without a matching Jira issue', () => {
  const built = esbuild.buildSync({
    entryPoints: [path.join(root, 'web/patternfly/src/charts/RFEJourney.tsx')],
    bundle: true, write: false, platform: 'node', format: 'cjs',
    external: ['react', 'react-dom'], loader: { '.css': 'empty' },
  })
  const result = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(result, result.exports, frontendRequire)
  const row = { connection_id: 1, source_instance: 'jira.example', strategy_id: 's', generated_epic_id: 'PLAN-7-E001', recorded_jira_key: null, observation_id: 'epic', source_id: 'producer', station_id: 'epic', execution_id: 'run', report_url: 'https://gitlab.example/reports/epic-1' }
  const html = renderToStaticMarkup(React.createElement(result.exports.EpicDetails, { rows: [row], issues: [], expanded: false }))
  assert.match(html, /PLAN-7-E001/)
  assert.match(html, /href="https:\/\/gitlab\.example\/reports\/epic-1"[^>]*>.*Evidence ↗/)
  assert.doesNotMatch(html, /Run report/)
  const unsafe = renderToStaticMarkup(React.createElement(result.exports.EpicDetails, { rows: [{ ...row, report_url: 'http://gitlab.example/reports/epic-1' }], issues: [], expanded: false }))
  assert.doesNotMatch(unsafe, /Evidence/)
})

test('empty states distinguish no data from filters and use live regions', () => {
  const built = esbuild.buildSync({
    entryPoints: [path.join(root, 'web/patternfly/src/charts/RFEJourney.tsx')],
    bundle: true, write: false, platform: 'node', format: 'cjs',
    external: ['react', 'react-dom'], loader: { '.css': 'empty' },
  })
  const result = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(result, result.exports, frontendRequire)
  const data = { rfeProjects: ['REQ'], strategyProjects: ['PLAN'], links: [], epics: [], items: [], assessmentCounts: [], observations: [] }
  const html = renderToStaticMarkup(React.createElement(result.exports.default, { data }))
  assert.match(html, /<div role="status" aria-live="polite" aria-atomic="true" class="rfe-journey__empty">No tickets recorded yet\.<\/div>/)
  assert.match(html, /<span role="status" aria-live="polite" aria-atomic="true">0 of 0 matching tickets loaded<\/span>/)
  assert.doesNotMatch(html, /No matching tickets/)
})

function loadJourney() {
  const built = esbuild.buildSync({
    entryPoints: [path.join(root, 'web/patternfly/src/charts/RFEJourney.tsx')],
    bundle: true, write: false, platform: 'node', format: 'cjs',
    external: ['react', 'react-dom'], loader: { '.css': 'empty' },
  })
  const result = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(result, result.exports, frontendRequire)
  return result.exports
}

test('recorded assessment verdicts show without report links and are not ranked', () => {
  const { AssessmentItems } = loadJourney()
  const rows = [
    { observation_id: 'a', raw_verdict: 'FAIL', report_url: null },
    { observation_id: 'b', raw_verdict: 'UNKNOWN', report_url: 'https://gitlab.example/report/b' },
    { observation_id: 'c', raw_verdict: null, report_url: 'http://insecure.example/report' },
  ]
  const html = renderToStaticMarkup(React.createElement(AssessmentItems, { rows }))
  assert.match(html, /Assessment 1: FAIL<\/li>/)
  assert.match(html, /Assessment 2: UNKNOWN.*href="https:\/\/gitlab\.example\/report\/b"/)
  assert.match(html, /Assessment 3: Verdict not recorded<\/li>/)
  assert.doesNotMatch(html, /insecure\.example|[Ll]atest/)
  assert.equal((html.match(/tabindex="-1"/g) || []).length, 3)
})

test('a Strategy without a linked RFE says so and failed Jira checks are never shown as absent', () => {
  const { default: RFEJourney } = loadJourney()
  const data = {
    rfeProjects: ['REQ'], strategyProjects: ['plan'], links: [], epics: [], assessmentCounts: [], observations: [],
    items: [{ connection_id: 1, source_instance: 'jira.example', work_item_id: 's', item_key: 'PLAN-7' }],
  }
  const html = renderToStaticMarkup(React.createElement(RFEJourney, { data }))
  assert.match(html, /RFE: No linked RFE recorded/)
  assert.match(html, /Strategy: Strategy recorded\. Jira check not available for this ticket/)
  assert.match(html, /Sign-off: Jira check not available for this ticket/)
  assert.doesNotMatch(html, /label not found|No test-plan label|DevLake/)
})
