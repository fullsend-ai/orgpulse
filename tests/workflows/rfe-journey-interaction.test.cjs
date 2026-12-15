const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createRequire } = require('node:module')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const frontendRequire = createRequire(path.join(root, 'web/patternfly/package.json'))
const { JSDOM } = frontendRequire('jsdom')
const esbuild = frontendRequire('esbuild')
const React = frontendRequire('react')
const { createRoot } = frontendRequire('react-dom/client')
const { act } = React

function loadJourney() {
  const built = esbuild.buildSync({
    entryPoints: [path.join(root, 'web/patternfly/src/charts/RFEJourney.tsx')],
    bundle: true, write: false, platform: 'node', format: 'cjs',
    external: ['react', 'react-dom', 'react-dom/client'], loader: { '.css': 'empty' },
  })
  const result = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(result, result.exports, frontendRequire)
  return result.exports.default
}

const issue = (key, labels = []) => ({ key, labels, status: 'Ready', self: `https://jira.example/rest/api/3/issue/${key}` })
const response = (issues, complete = true) => ({ ok: true, json: async () => ({ type: 'rfe-jira-evidence', data: { issues, complete, unavailable: false } }) })
const failure = () => ({ ok: false, text: async () => 'unavailable' })
const wait = () => new Promise(resolve => setTimeout(resolve, 0))
const click = element => element.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))

async function setup(fetchMock, data) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://pulse.example/' })
  global.window = dom.window
  global.document = dom.window.document
  global.navigator = dom.window.navigator
  global.IS_REACT_ACT_ENVIRONMENT = true
  global.fetch = fetchMock
  const rootNode = createRoot(document.getElementById('root'))
  const RFEJourney = loadJourney()
  await act(async () => { rootNode.render(React.createElement(RFEJourney, { data, requestBody: { team_id: 'team-one' } })); await wait() })
  return async () => { await act(async () => rootNode.unmount()); dom.window.close(); delete global.window; delete global.document; delete global.navigator; delete global.fetch; delete global.IS_REACT_ACT_ENVIRONMENT }
}

const fixture = keys => ({
  rfeProjects: ['REQ'], strategyProjects: ['PLAN'], links: [], epics: [], assessmentCounts: [], observations: [],
  items: keys.map((key, index) => ({ connection_id: 1, source_instance: 'jira.example', work_item_id: `s${index}`, item_key: key })),
})

test('table height is controlled by the layout and scrollable tables remain keyboard accessible', async () => {
  const cleanup = await setup(async () => response([]), fixture(['REQ-1']))
  try {
    const wrapper = document.querySelector('.rfe-journey__table-wrap')
    assert.equal(wrapper.style.maxHeight, '')
    Object.defineProperty(wrapper, 'scrollHeight', { configurable: true, value: 700 })
    Object.defineProperty(wrapper, 'clientHeight', { configurable: true, value: 400 })
    await act(async () => { window.dispatchEvent(new window.Event('resize')); await wait() })
    assert.equal(wrapper.getAttribute('role'), 'region')
    assert.equal(wrapper.getAttribute('tabindex'), '0')
    assert.equal(wrapper.style.maxHeight, '')
  } finally { await cleanup() }
})

test('table height fits complete rows within the current layout limit', async () => {
  const cleanup = await setup(async () => response([]), fixture(['REQ-1', 'REQ-2', 'REQ-3']))
  const originalGetComputedStyle = window.getComputedStyle
  try {
    const wrapper = document.querySelector('.rfe-journey__table-wrap')
    const table = wrapper.querySelector('table')
    table.getBoundingClientRect = () => ({ top: 0 })
    ;[...table.querySelectorAll('tbody tr')].forEach((row, index) => {
      row.getBoundingClientRect = () => ({ bottom: 40 + 48 * index })
    })
    window.getComputedStyle = element => element === wrapper ? { maxHeight: '100px' } : originalGetComputedStyle(element)
    await act(async () => { window.dispatchEvent(new window.Event('resize')); await wait() })
    assert.equal(wrapper.style.maxHeight, '90px')
    window.getComputedStyle = element => element === wrapper ? { maxHeight: '150px' } : originalGetComputedStyle(element)
    await act(async () => { window.dispatchEvent(new window.Event('resize')); await wait() })
    assert.equal(wrapper.style.maxHeight, '138px')
  } finally { window.getComputedStyle = originalGetComputedStyle; await cleanup() }
})

test('sidebar retry updates the table without a page-wide notice and retains keyboard focus', async () => {
  let calls = 0
  const cleanup = await setup(async () => ++calls < 3 ? failure() : response([issue('PLAN-1', ['strat-creator-human-sign-off'])]), fixture(['PLAN-1']))
  try {
    assert.match(document.body.textContent, /Status unavailable/)
    assert.doesNotMatch(document.body.textContent, /Jira details couldn’t be loaded/)
    await act(async () => { click(document.querySelector('[aria-label="Open details for PLAN-1"]')); await wait() })
    assert.match(document.querySelector('[role="dialog"]').textContent, /Jira details couldn’t be loaded/)
    assert.match(document.querySelector('[role="dialog"]').textContent, /Strategy recorded/)
    const retry = [...document.querySelectorAll('button')].find(button => button.textContent === 'Retry')
    retry.focus()
    await act(async () => { click(retry); await wait() })
    assert.match(document.querySelector('tbody').textContent, /Signed off/)
    assert.match(document.querySelector('[role="dialog"]').textContent, /Jira information loaded/)
    assert.equal(document.activeElement.getAttribute('role'), 'status')
    await act(async () => { document.querySelector('[role="dialog"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait() })
    assert.equal(document.querySelector('[role="dialog"]'), null)
    assert.equal(document.activeElement.getAttribute('aria-label'), 'Open details for PLAN-1')
  } finally { await cleanup() }
})

test('completed table results are reused and incomplete batches stay unavailable', async () => {
  const calls = []
  const keys = Array.from({ length: 51 }, (_, index) => `PLAN-${index + 1}`)
  const cleanup = await setup(async (_url, options) => {
    const requested = JSON.parse(options.body).issue_keys
    calls.push(requested)
    if (calls.length === 2) return response(requested.map(key => issue(key, ['strat-creator-human-sign-off'])), false)
    return response(requested.map(key => issue(key)))
  }, fixture(keys))
  try {
    assert.equal(calls.length, 2)
    const failedKey = calls[1][0]
    await act(async () => { click(document.querySelector('[aria-label="Open details for PLAN-1"]')); await wait() })
    assert.equal(calls.length, 2, 'opening a checked Strategy should reuse the table result')
    await act(async () => { click(document.querySelector('[aria-label="Close"]')); await wait() })
    await act(async () => { click([...document.querySelectorAll('button')].find(button => button.textContent === 'Load more')); await wait() })
    assert.match(document.querySelector(`[aria-label="Open details for ${failedKey}"]`).closest('tr').textContent, /Status unavailable/)
    await act(async () => { click(document.querySelector(`[aria-label="Open details for ${failedKey}"]`)); await wait() })
    assert.equal(calls.length, 3)
    assert.match(document.querySelector(`[aria-label="Open details for ${failedKey}"]`).closest('tr').textContent, /In Strategy/)
  } finally { await cleanup() }
})

test('a later table failure cannot overwrite a successful sidebar check', async () => {
  let resolveTable
  let calls = 0
  const cleanup = await setup(async () => {
    calls++
    if (calls === 1) return new Promise(resolve => { resolveTable = resolve })
    return response([issue('PLAN-1', ['strat-creator-human-sign-off'])])
  }, fixture(['PLAN-1']))
  try {
    await act(async () => { click(document.querySelector('[aria-label="Open details for PLAN-1"]')); await wait() })
    await act(async () => { resolveTable(failure()); await wait() })
    assert.match(document.querySelector('tbody').textContent, /Signed off/)
    assert.doesNotMatch(document.querySelector('tbody').textContent, /Status unavailable/)
  } finally { await cleanup() }
})

test('switching tickets ignores the previous ticket’s pending Jira result', async () => {
  let resolveFirstDetail
  let calls = 0
  const cleanup = await setup(async (_url, options) => {
    calls++
    if (calls === 1) return failure()
    if (calls === 2) return new Promise(resolve => { resolveFirstDetail = resolve })
    return response(JSON.parse(options.body).issue_keys.map(key => issue(key)))
  }, fixture(['PLAN-1', 'PLAN-2']))
  try {
    await act(async () => { click(document.querySelector('[aria-label="Open details for PLAN-1"]')); await wait() })
    await act(async () => { click(document.querySelector('[aria-label="Close"]')); await wait() })
    await act(async () => { click(document.querySelector('[aria-label="Open details for PLAN-2"]')); await wait() })
    await act(async () => { resolveFirstDetail(response([issue('PLAN-1', ['strat-creator-human-sign-off'])])); await wait() })
    assert.match(document.querySelector('[role="dialog"]').textContent, /PLAN-2/)
    assert.match(document.querySelector('[aria-label="Open details for PLAN-1"]').closest('tr').textContent, /Status unavailable/)
    assert.match(document.querySelector('[aria-label="Open details for PLAN-2"]').closest('tr').textContent, /In Strategy/)
  } finally { await cleanup() }
})

test('Jira results for the same key are not reused across instances', async () => {
  let calls = 0
  const data = fixture(['PLAN-1', 'PLAN-1'])
  data.items[1].source_instance = 'other.example'
  const cleanup = await setup(async () => { calls++; return response([issue('PLAN-1')]) }, data)
  try {
    assert.equal(calls, 2)
    const buttons = [...document.querySelectorAll('[aria-label="Open details for PLAN-1"]')]
    const otherRow = buttons.find(button => button.closest('tr').textContent.includes('Stage unknown'))
    assert.ok(otherRow)
    await act(async () => { click(otherRow); await wait() })
    assert.equal(calls, 3, 'a result from another Jira instance must not be reused')
  } finally { await cleanup() }
})

test('sidebar continues to use the scoped Epic Jira workflow', async () => {
  const calls = []
  const data = fixture(['PLAN-1'])
  data.epics = [{ connection_id: 1, source_instance: 'jira.example', strategy_id: 's0', generated_epic_id: 'PLAN-1-E001', recorded_jira_key: 'ENG-1', observation_id: 'e1', source_id: 'producer', station_id: 'epic', execution_id: 'run' }]
  const cleanup = await setup(async (url, options) => {
    calls.push({ url, keys: JSON.parse(options.body).issue_keys })
    if (url.endsWith('epicjira')) return { ok: true, json: async () => ({ type: 'rfe-epic-jira-evidence', data: { issues: [], complete: true, unavailable: false } }) }
    return response([issue('PLAN-1')])
  }, data)
  try {
    await act(async () => { click(document.querySelector('[aria-label="Open details for PLAN-1"]')); await wait() })
    assert.equal(calls.filter(call => call.url.endsWith('journeyjira')).length, 1)
    assert.deepEqual(calls.find(call => call.url.endsWith('epicjira')).keys, ['ENG-1'])
    assert.match(document.querySelector('[role="dialog"]').textContent, /1 recorded Epic task/)
  } finally { await cleanup() }
})

test('retrying failed Epic details preserves the successful Strategy result', async () => {
  const calls = []
  const data = fixture(['PLAN-1'])
  data.epics = [{ connection_id: 1, source_instance: 'jira.example', strategy_id: 's0', generated_epic_id: 'PLAN-1-E001', recorded_jira_key: 'ENG-1', observation_id: 'e1', source_id: 'producer', station_id: 'epic', execution_id: 'run' }]
  const cleanup = await setup(async (url, options) => {
    calls.push({ url, keys: JSON.parse(options.body).issue_keys })
    if (url.endsWith('epicjira')) {
      if (calls.filter(call => call.url.endsWith('epicjira')).length === 1) return failure()
      return { ok: true, json: async () => ({ type: 'rfe-epic-jira-evidence', data: { issues: [issue('ENG-1')], complete: true, unavailable: false } }) }
    }
    return response([issue('PLAN-1')])
  }, data)
  try {
    await act(async () => { click(document.querySelector('[aria-label="Open details for PLAN-1"]')); await wait() })
    assert.match(document.querySelector('[role="dialog"]').textContent, /Jira details couldn’t be loaded/)
    await act(async () => { click([...document.querySelectorAll('button')].find(button => button.textContent === 'Retry')); await wait() })
    assert.equal(calls.filter(call => call.url.endsWith('journeyjira')).length, 1)
    assert.equal(calls.filter(call => call.url.endsWith('epicjira')).length, 2)
    assert.match(document.querySelector('[role="dialog"]').textContent, /Jira information loaded/)
    assert.match(document.querySelector('[role="dialog"]').textContent, /1 recorded Epic task/)
  } finally { await cleanup() }
})
