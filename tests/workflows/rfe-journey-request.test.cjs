const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createRequire } = require('node:module')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const frontendRequire = createRequire(path.join(root, 'web/patternfly/package.json'))
const ts = frontendRequire('typescript')
const esbuild = frontendRequire('esbuild')
const file = path.join(root, 'web/patternfly/src/charts/DiagramGrid.tsx')

test('renderDiagramContent hands the request body to the RFE Journey', () => {
  const built = esbuild.buildSync({
    entryPoints: [file],
    bundle: true, write: false, platform: 'node', format: 'cjs',
    packages: 'external', loader: { '.css': 'empty' },
  })
  const result = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(result, result.exports, frontendRequire)
  const requestBody = { team_id: '7', rfe_jira_projects: ['REQ'], strat_jira_projects: ['PLAN'] }
  const element = result.exports.renderDiagramContent('rfe-journey', {}, undefined, undefined, undefined, requestBody)
  assert.deepEqual(element.props.requestBody, requestBody)
})

test('every renderDiagramContent call site passes the request body', () => {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const calls = []
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'renderDiagramContent') calls.push(node)
    ts.forEachChild(node, visit)
  }
  visit(source)
  // dashboard grid card, deep-link drawer and expanded lightbox
  assert.equal(calls.length, 3)
  for (const call of calls) assert.equal(call.arguments.length, 6, call.getText(source).slice(0, 80))
})

test('unrelated repository updates do not restart an in-flight Journey request', async () => {
  const { JSDOM } = frontendRequire('jsdom')
  const React = frontendRequire('react')
  const { createRoot } = frontendRequire('react-dom/client')
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://pulse.example/' })
  global.window = dom.window
  global.document = dom.window.document
  global.navigator = dom.window.navigator
  global.IS_REACT_ACT_ENVIRONMENT = true
  const requests = []
  global.fetch = async (url, options = {}) => {
    if (url === '/journey') {
      requests.push(options)
      return new Promise(() => {})
    }
    const data = String(url).includes('/config/team/')
      ? { rfe_jira_project: 'REQ', strat_jira_project: 'PLAN', rfe_station_id: 'rfe', strategy_station_id: 'strategy' }
      : {}
    return { ok: true, json: async () => data }
  }
  const built = esbuild.buildSync({ entryPoints: [file], bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', loader: { '.css': 'empty' } })
  const result = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(result, result.exports, frontendRequire)
  const dashboard = { type: 'rfe-journey', owner_type: 'team', owner_id: 'team-one', diagrams: [{ position: 0, endpoint: '/journey', type: 'workflow' }] }
  const props = { dashboard, repos: [], selectedRepos: [], projects: [], selectedProjects: [], timeRange: 'days30', customFrom: '', customTo: '' }
  const rootNode = createRoot(document.getElementById('root'))
  try {
    await React.act(async () => { rootNode.render(React.createElement(result.exports.default, props)); await new Promise(resolve => setTimeout(resolve, 0)) })
    assert.equal(requests.length, 1)
    await React.act(async () => { rootNode.render(React.createElement(result.exports.default, { ...props, repos: [{ owner: 'new', name: 'repo' }], projects: [{ id: 'new' }] })); await new Promise(resolve => setTimeout(resolve, 0)) })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].signal.aborted, false)
    await React.act(async () => { rootNode.render(React.createElement(result.exports.default, { ...props, dashboard: { ...dashboard, jira_project: 'OTHER' } })); await new Promise(resolve => setTimeout(resolve, 0)) })
    assert.equal(requests.length, 2)
    assert.equal(requests[0].signal.aborted, true)
    assert.equal(JSON.parse(requests[1].body).jiraproject, 'OTHER')
  } finally {
    await React.act(async () => rootNode.unmount())
    dom.window.close()
    delete global.window
    delete global.document
    delete global.navigator
    delete global.fetch
    delete global.IS_REACT_ACT_ENVIRONMENT
  }
})
