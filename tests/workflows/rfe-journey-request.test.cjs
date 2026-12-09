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
