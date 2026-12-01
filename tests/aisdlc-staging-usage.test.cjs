const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')
const { execFileSync } = require('node:child_process')
const load = name => JSON.parse(fs.readFileSync(path.join(__dirname, `../workflows/aisdlc/station-costs-${name}.json`), 'utf8')).workflow
const overview = load('overview'), model = load('by-model'), runs = load('runs'), trend = load('over-time')

test('shared staging workflows validate station and time filters', () => {
  for (const workflow of [overview, model, runs, trend]) {
    assert.equal(vm.runInNewContext(workflow.input_script, {input: {}}).station, 'all')
    assert.equal(vm.runInNewContext(workflow.input_script, {input: {station: 'epic'}}).station, 'epic')
    assert.equal(vm.runInNewContext(workflow.input_script, {input: {station: 'strategy'}}).station, 'strategy')
    assert.throws(() => vm.runInNewContext(workflow.input_script, {input: {station: 'other'}}), /Unsupported/)
    assert.equal(vm.runInNewContext(workflow.input_script, {input: {from: 100, to: 200}}).from, 100)
    assert.throws(() => vm.runInNewContext(workflow.input_script, {input: {from: 200, to: 100}}), /Invalid time range/)
  }
})

test('trend plots a single dated point and marks partial totals', () => {
  const output = vm.runInNewContext(trend.output_script, {results: {daily: [{station_id: 'epic-decomposer', usage_day: '2026-11-25', summaries: 1, runs_with_cost: 1, reported_cost: 7.232586}], coverage: [{summaries: 2, dated_summaries: 1}]}})
  assert.equal(output.type, 'line')
  assert.equal(output.data.labels[0], '2026-11-25')
  assert.equal(output.data.datasets[0].data[0].y, 7.232586)
  assert.match(output.description, /cost over time/)
  const partial = vm.runInNewContext(trend.output_script, {results: {daily: [{station_id: 'epic-decomposer', usage_day: '2026-11-25', summaries: 2, runs_with_cost: 1, reported_cost: 7.232586}], coverage: [{summaries: 2, dated_summaries: 2}]}})
  assert.equal(partial.data.datasets[0].data[0].incomplete, true)
  const empty = vm.runInNewContext(trend.output_script, {results: {daily: [], coverage: [{summaries: 1, dated_summaries: 0}]}})
  assert.equal(empty.type, 'info')
  assert.equal(empty.data.message, 'No data available')
  const missingCost = vm.runInNewContext(trend.output_script, {results: {daily: [{station_id: 'epic-decomposer', usage_day: '2026-11-25', summaries: 1, runs_with_cost: 0, reported_cost: null}]}})
  assert.equal(missingCost.data.message, 'No data available')
  const missingDate = vm.runInNewContext(trend.output_script, {results: {daily: [], undated: [{undated_with_cost: 1}]}})
  assert.equal(missingDate.data.message, 'No date recorded')
})

test('staging example transforms match the two known run values', () => {
  const result = vm.runInNewContext(overview.output_script, {input: {from: 0, to: 0}, results: {usage: [{summaries: 2, runs_with_cost: 2, reported_cost: 13.028183}], median: [{median_cost: 6.5140915}]}})
  assert.equal(result.data.metrics[0].value, '$13.02')
  assert.equal(result.data.metrics[0].explain, '')
  assert.equal(result.data.metrics[1].value, '$6.51')
  const one = vm.runInNewContext(overview.output_script, {input: {from: 1, to: 2}, results: {usage: [{summaries: 1, runs_with_cost: 1, reported_cost: 7.232586}], median: [{median_cost: 7.232586}], date_coverage: [{undated_summaries: 1}]}})
  assert.equal(one.data.metrics[0].explain, '')
  assert.doesNotMatch(one.description, /1 collected run/)
  const includesMissingDate = vm.runInNewContext(overview.output_script, {input: {from: 1, to: 2}, results: {usage: [{summaries: 2, runs_with_cost: 2, runs_with_date: 1, reported_cost: 13.028183}], median: [{median_cost: 6.5140915}]}})
  assert.equal(includesMissingDate.data.metrics[0].value, '$13.02')
  assert.equal(includesMissingDate.data.metrics[0].explain, 'Includes 1 run with no recorded date.')
  const missing = vm.runInNewContext(overview.output_script, {input: {from: 0, to: 0}, results: {usage: [{summaries: 1, runs_with_cost: 0, reported_cost: null}], median: []}})
  assert.equal(missing.data.metrics[0].explain, 'No cost reported for these runs.')
  const partial = vm.runInNewContext(overview.output_script, {input: {from: 1, to: 2}, results: {usage: [{summaries: 3, runs_with_cost: 2, reported_cost: 7.232586}], median: [{median_cost: 3.616293}]}})
  assert.equal(partial.data.metrics[0].explain, '1 of 3 runs has no reported cost.')
  const chart = vm.runInNewContext(model.output_script, {input: {from: 0, to: 0}, results: {models: [{model: 'claude-opus-4-6', reported_cost: 13.028183}]}})
  assert.equal(chart.data.datasets[0].pointLabels[0], '$13.02')
  assert.equal(chart.data.datasets[0].backgroundColor[0], '#76c9d1')
  const table = vm.runInNewContext(runs.output_script, {input: {station: 'all'}, results: {runs: [{report_id: 'r', station_id: 'rfe-autofixer', source_run_id: 'run', cost_usd: 5.795597, output_tokens: 60724, models: ['claude-opus-4-6']}]}})
  assert.equal(table.data.rows[0]._group, 'RFE Autofixer')
  assert.equal(table.data.columns.includes('Station'), false)
  assert.equal(table.data.rows[0]['Date'], 'Not recorded')
  assert.equal(table.data.rows[0]['Reported cost (USD)'], '$5.79')
  for (const [workflow, results] of [[overview, {usage: [{summaries: 0}]}], [model, {models: []}], [runs, {runs: []}]]) {
    const empty = vm.runInNewContext(workflow.output_script, {input: {station: 'all'}, results})
    assert.equal(empty.type, 'info')
    assert.equal(empty.data.message, 'No data available')
  }
})

test('groups all stations once and omits headers for a single station', () => {
  const sample = [{report_id: 'e1', station_id: 'epic-decomposer', source_run_id: 'e1'}, {report_id: 'r1', station_id: 'rfe-autofixer', source_run_id: 'r1'}, {report_id: 'e2', station_id: 'epic-decomposer', source_run_id: 'e2'}]
  const all = vm.runInNewContext(runs.output_script, {input: {station: 'all'}, results: {runs: sample}})
  assert.equal(all.data.rows.map(row => row._group).join(','), 'RFE Autofixer,Epic Decomposer,Epic Decomposer')
  const single = vm.runInNewContext(runs.output_script, {input: {station: 'epic'}, results: {runs: [sample[0]]}})
  assert.equal('_group' in single.data.rows[0], false)
  assert.equal(single.data.columns.includes('Station'), false)
})

test('shared staging SQL enforces source pairs and station selection', {skip: !process.env.AISDLC_PREVIEW_MYSQL_CONTAINER}, () => {
  const query = (q, station, from = 0, to = 0) => q.sql_text.replace(/:station/g, `'${station}'`).replace(/:from/g, String(from)).replace(/:to/g, String(to))
  const sql = `
CREATE TEMPORARY TABLE _tool_aisdlc_usage_runs (connection_id BIGINT, report_id VARCHAR(64), conflicted BOOLEAN);
CREATE TEMPORARY TABLE _tool_aisdlc_usage_reports (connection_id BIGINT,id VARCHAR(64),tenant_id VARCHAR(64),source_id VARCHAR(64),project_path VARCHAR(255),station_id VARCHAR(64),cost_usd DECIMAL(24,6),output_tokens BIGINT,source_run_id VARCHAR(64),collected_at DATETIME,usage_source VARCHAR(64),ci_job_url VARCHAR(255),input_tokens BIGINT,cache_read_tokens BIGINT,cache_creation_tokens BIGINT);
CREATE TEMPORARY TABLE _tool_aisdlc_usage_models (connection_id BIGINT, report_id VARCHAR(64), model VARCHAR(128), cost_usd DECIMAL(24,6), input_tokens BIGINT, output_tokens BIGINT, cache_read_tokens BIGINT, cache_creation_tokens BIGINT);
INSERT INTO _tool_aisdlc_usage_reports VALUES
(1,'r','redhat','rfe-autofixer-results','redhat/rhel-ai/agentic-ci/rfe-autofixer-results','rfe-autofixer',5.795597,60724,'rfe','2026-11-27',NULL,NULL,NULL,NULL,NULL),
(1,'e','redhat','epic-decomposer-results','redhat/rhel-ai/agentic-ci/epic-decomposer-results','epic-decomposer',7.232586,102850,'epic','2026-11-27',NULL,NULL,NULL,NULL,NULL),
(1,'wrong','redhat','rfe-autofixer-results','redhat/rhel-ai/agentic-ci/epic-decomposer-results','rfe-autofixer',900,1,'wrong','2026-11-27',NULL,NULL,NULL,NULL,NULL),
(1,'conflict','redhat','rfe-autofixer-results','redhat/rhel-ai/agentic-ci/rfe-autofixer-results','rfe-autofixer',500,1,'conflict','2026-11-27',NULL,NULL,NULL,NULL,NULL);
INSERT INTO _tool_aisdlc_usage_runs VALUES (1,'r',FALSE),(1,'e',FALSE),(1,'wrong',FALSE),(1,'conflict',TRUE);
INSERT INTO _tool_aisdlc_usage_models VALUES (1,'r','claude-opus-4-6',5.795597,NULL,60724,NULL,NULL),(1,'e','claude-opus-4-6',7.232586,NULL,102850,NULL,NULL),(1,'wrong','other',900,NULL,1,NULL,NULL);
ALTER TABLE _tool_aisdlc_usage_reports ADD COLUMN started_at DATETIME;
UPDATE _tool_aisdlc_usage_reports SET started_at='2026-11-25 21:08:02.113' WHERE id='e';
${query(overview.queries[0], 'all')};
${query(overview.queries[1], 'all')};
${query(overview.queries[0], 'rfe')};
${query(overview.queries[0], 'epic')};
${query(model.queries[0], 'all')};
${query(runs.queries[0], 'all')};
${query(overview.queries[0], 'strategy')};
INSERT INTO _tool_aisdlc_usage_reports (connection_id,id,tenant_id,source_id,project_path,station_id,cost_usd,output_tokens,source_run_id) VALUES (1,'s','redhat','strat-pipeline-data','redhat/rhel-ai/agentic-ci/strat-pipeline-data','strategy-creator',NULL,NULL,'strategy');
INSERT INTO _tool_aisdlc_usage_runs VALUES (1,'s',FALSE);
${query(overview.queries[0], 'strategy')};
UPDATE _tool_aisdlc_usage_reports SET cost_usd=2.345678,output_tokens=123 WHERE id='s';
${query(overview.queries[0], 'strategy')};
${query(overview.queries[0], 'all')};
${query(trend.queries[0], 'all')};
${query(overview.queries[0], 'all', 1795564800, 1795564800)};
${query(runs.queries[0], 'all', 1795564800, 1795564800)};
${query(trend.queries[1], 'rfe', 1795564800, 1795651200)};
UPDATE _tool_aisdlc_usage_reports SET started_at='2026-11-26 04:15:35' WHERE id='r';
${query(trend.queries[1], 'rfe', 1795564800, 1795651200)};
${query(trend.queries[0], 'all', 1795564800, 1795651200)};`
  const output = execFileSync('podman', ['exec', '-i', process.env.AISDLC_PREVIEW_MYSQL_CONTAINER, 'mysql', '-u', 'root', '-proot', '--batch', '--skip-column-names', 'dashboard'], {input: sql, encoding: 'utf8'})
  const lines = output.trim().split('\n')
  assert.equal(lines[0], '2\t2\t13.028183\t1\t2\t163574')
  assert.equal(lines[1], '6.5140915000')
  assert.equal(lines[2], '1\t1\t5.795597\t0\t1\t60724')
  assert.equal(lines[3], '1\t1\t7.232586\t1\t1\t102850')
  assert.match(lines[4], /^claude-opus-4-6\t2\t2\t13\.028183\t/)
  assert.equal(lines.length, 20)
  assert.ok(lines[5].startsWith('e\tepic-decomposer\t2026-11-25\tepic\t'))
  assert.ok(lines[6].startsWith('r\trfe-autofixer\tNULL\trfe\t'))
  assert.ok(lines.slice(5, 7).some(line => line.startsWith('r\trfe-autofixer\tNULL\trfe\t')))
  assert.ok(lines.slice(5, 7).some(line => line.startsWith('e\tepic-decomposer\t2026-11-25\tepic\t')))
  assert.ok(lines[5].includes('claude-opus-4-6'))
  assert.ok(lines[6].includes('claude-opus-4-6'))
  assert.equal(lines[7], '0\t0\tNULL\t0\t0\tNULL')
  assert.equal(lines[8], '1\t0\tNULL\t0\t0\tNULL')
  assert.equal(lines[9], '1\t1\t2.345678\t0\t1\t123')
  assert.equal(lines[10], '3\t3\t15.373861\t1\t3\t163697')
  assert.equal(lines[11], 'epic-decomposer\t2026-11-25\t1\t1\t7.232586')
  assert.equal(lines[12], '3\t3\t15.373861\t1\t3\t163697')
  assert.ok(lines.slice(13, 16).some(line => line.startsWith('r\trfe-autofixer\tNULL\trfe\t')))
  assert.ok(lines.slice(13, 16).some(line => line.startsWith('e\tepic-decomposer\t2026-11-25\tepic\t')))
  assert.equal(lines[16], '1')
  assert.equal(lines[17], '0')
  assert.equal(lines[18], 'epic-decomposer\t2026-11-25\t1\t1\t7.232586')
  assert.equal(lines[19], 'rfe-autofixer\t2026-11-26\t1\t1\t5.795597')
})

test('run details select the newest dated runs before undated runs', {skip: !process.env.AISDLC_PREVIEW_MYSQL_CONTAINER}, () => {
  const query = q => q.sql_text.replace(/:station/g, "'all'").replace(/:from/g, '0').replace(/:to/g, '0')
  const dated = Array.from({length: 51}, (_, i) => `(1,'d${i}','redhat','rfe-autofixer-results','redhat/rhel-ai/agentic-ci/rfe-autofixer-results','rfe-autofixer','dated-${i}', DATE_ADD('2026-01-01', INTERVAL ${i} DAY), '2026-03-01')`).join(',\n')
  const refs = Array.from({length: 51}, (_, i) => `(1,'d${i}',FALSE)`).join(',')
  const models = Array.from({length: 51}, (_, i) => `(1,'d${i}','model-${i}')`).join(',')
  const sql = `
CREATE TEMPORARY TABLE _tool_aisdlc_usage_runs (connection_id BIGINT, report_id VARCHAR(64), conflicted BOOLEAN);
CREATE TEMPORARY TABLE _tool_aisdlc_usage_reports (connection_id BIGINT,id VARCHAR(64),tenant_id VARCHAR(64),source_id VARCHAR(64),project_path VARCHAR(255),station_id VARCHAR(64),source_run_id VARCHAR(64),started_at DATETIME,collected_at DATETIME,usage_source VARCHAR(64),ci_job_url VARCHAR(255),cost_usd DECIMAL(24,6),input_tokens BIGINT,output_tokens BIGINT,cache_read_tokens BIGINT,cache_creation_tokens BIGINT);
CREATE TEMPORARY TABLE _tool_aisdlc_usage_models (connection_id BIGINT, report_id VARCHAR(64), model VARCHAR(128));
INSERT INTO _tool_aisdlc_usage_reports (connection_id,id,tenant_id,source_id,project_path,station_id,source_run_id,started_at,collected_at) VALUES ${dated},(1,'undated','redhat','rfe-autofixer-results','redhat/rhel-ai/agentic-ci/rfe-autofixer-results','rfe-autofixer','undated',NULL,'2026-04-01');
INSERT INTO _tool_aisdlc_usage_runs VALUES ${refs},(1,'undated',FALSE);
INSERT INTO _tool_aisdlc_usage_models VALUES ${models},(1,'undated','undated-model');
${query(runs.queries[0])};`
  const output = execFileSync('podman', ['exec', '-i', process.env.AISDLC_PREVIEW_MYSQL_CONTAINER, 'mysql', '-u', 'root', '-proot', '--batch', '--skip-column-names', 'dashboard'], {input: sql, encoding: 'utf8'})
  const lines = output.trim().split('\n')
  const details = lines
  assert.equal(details.length, 50)
  assert.match(details[0], /^d50\t/)
  assert.match(details[49], /^d1\t/)
  assert.ok(details.every(line => !line.startsWith('undated\t') && !line.startsWith('d0\t')))
})

test('keeps models associated with their connection when report IDs match', () => {
  const result = vm.runInNewContext(runs.output_script, {input: {station: 'rfe'}, results: {
    runs: [
      {report_id: 'same', report_connection_id: 1, station_id: 'rfe-autofixer', source_run_id: 'first', models: ['model-one', 'model-extra', 'model-one']},
      {report_id: 'same', report_connection_id: 2, station_id: 'rfe-autofixer', source_run_id: 'second', models: '[\"model-two\"]'},
    ],
  }})
  assert.equal(result.data.rows[0].Model, 'model-extra, model-one')
  assert.equal(result.data.rows[1].Model, 'model-two')
})

test('queries matching sources on different connections without mixing records', {skip: !process.env.AISDLC_PREVIEW_MYSQL_CONTAINER}, () => {
  const query = q => q.sql_text.replace(/:station/g, "'all'").replace(/:from/g, '0').replace(/:to/g, '0')
  const sql = `
CREATE TEMPORARY TABLE _tool_aisdlc_usage_runs (connection_id BIGINT, report_id VARCHAR(64), conflicted BOOLEAN);
CREATE TEMPORARY TABLE _tool_aisdlc_usage_reports (connection_id BIGINT,id VARCHAR(64),tenant_id VARCHAR(64),source_id VARCHAR(64),project_path VARCHAR(255),station_id VARCHAR(64),source_run_id VARCHAR(64),started_at DATETIME,collected_at DATETIME,usage_source VARCHAR(64),ci_job_url VARCHAR(255),cost_usd DECIMAL(24,6),input_tokens BIGINT,output_tokens BIGINT,cache_read_tokens BIGINT,cache_creation_tokens BIGINT);
CREATE TEMPORARY TABLE _tool_aisdlc_usage_models (connection_id BIGINT, report_id VARCHAR(64), model VARCHAR(128));
INSERT INTO _tool_aisdlc_usage_reports (connection_id,id,tenant_id,source_id,project_path,station_id,source_run_id,cost_usd) VALUES (1,'same','redhat','rfe-autofixer-results','redhat/rhel-ai/agentic-ci/rfe-autofixer-results','rfe-autofixer','first',1),(2,'same','redhat','rfe-autofixer-results','redhat/rhel-ai/agentic-ci/rfe-autofixer-results','rfe-autofixer','second',2);
INSERT INTO _tool_aisdlc_usage_runs VALUES (1,'same',FALSE),(2,'same',FALSE);
INSERT INTO _tool_aisdlc_usage_models VALUES (1,'same','model-one'),(2,'same','model-two');
${query(overview.queries[0])};
${query(runs.queries[0])};`
  const output = execFileSync('podman', ['exec', '-i', process.env.AISDLC_PREVIEW_MYSQL_CONTAINER, 'mysql', '-u', 'root', '-proot', '--batch', '--skip-column-names', 'dashboard'], {input: sql, encoding: 'utf8'})
  const lines = output.trim().split('\n')
  assert.equal(lines[0], '2\t2\t3.000000\t0\t0\tNULL')
  assert.ok(lines[1].includes('model-one'))
  assert.ok(lines[2].includes('model-two'))
  assert.equal(lines.length, 3)
})
