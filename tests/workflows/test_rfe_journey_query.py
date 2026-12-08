import json
import pathlib
import sqlite3
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[2]
BUNDLE = json.loads((ROOT / 'workflows/aisdlc/rfe-journey.json').read_text())['workflow']
ASSESSMENTS = json.loads((ROOT / 'workflows/aisdlc/rfe-journey-assessments.json').read_text())['workflow']
EPIC_JIRA = json.loads((ROOT / 'workflows/aisdlc/rfe-journey-epic-jira.json').read_text())['workflow']


class JourneyQueryTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.db.create_function('SUBSTRING_INDEX', 3, lambda value, delimiter, count: value.split(delimiter)[0])
        self.db.create_function('JSON_UNQUOTE', 1, lambda value: value)
        self.db.executescript('''
            CREATE TABLE _tool_aisdlc_work_items (connection_id INTEGER,id TEXT,item_key TEXT,source_system TEXT,source_instance TEXT);
            CREATE TABLE _tool_aisdlc_observations (connection_id INTEGER,id TEXT,work_item_id TEXT,station_id TEXT,source_id TEXT,project_path TEXT,observation_kind TEXT,raw_verdict TEXT,raw_result TEXT,execution_id TEXT,file_path TEXT,collected_at TEXT);
            CREATE TABLE _tool_aisdlc_item_links (connection_id INTEGER,observation_id TEXT,work_item_id TEXT,role TEXT,relation TEXT,evidence_status TEXT);
            CREATE TABLE _tool_aisdlc_evidence (connection_id INTEGER, observation_id TEXT, uri TEXT);
            CREATE TABLE _tool_aisdlc_times (connection_id INTEGER, observation_id TEXT, time_type TEXT, raw_value TEXT, timezone_status TEXT);
            CREATE TABLE _tool_aisdlc_executions (connection_id INTEGER, id TEXT, source_run_id TEXT, duration_ms INTEGER, completed_at TEXT);
            CREATE TABLE issues (id TEXT, original_status TEXT, status TEXT);
            INSERT INTO _tool_aisdlc_work_items VALUES
              (1,'r','REQUEST-1','jira','jira.example'),
              (1,'s','PLAN-2','jira','jira.example'),
              (1,'independent','PLAN-3','jira','jira.example'),
              (1,'other','OTHER-4','jira','jira.example'),
              (1,'foreign','PLAN-5','jira','different.example'),
              (1,'generated','PLAN-2-E001','generator','pipeline'),
              (1,'jira-epic','ENG-8','jira','jira.example'),
              (2,'r','REQUEST-1','jira','jira.example');
            INSERT INTO _tool_aisdlc_observations VALUES
              (1,'a','r','assessment','source-a','repo-a','assessment','PASS',NULL,NULL,'a.md','2026-01-01'),
              (1,'b','s','strategy','source-b','repo-b','processing_result',NULL,'Refined','run','b.md','2026-01-02'),
              (1,'wrong-station','s','other','source-b','repo-b','processing_result',NULL,'Refined','run','c.md','2026-01-02'),
              (1,'cross-instance','foreign','strategy','source-b','repo-b','processing_result',NULL,'Refined','run','d.md','2026-01-02'),
              (1,'epic','generated','epic','epic-source','epic-repo','artifact',NULL,NULL,'epic-run','run/epic-tasks/PLAN-2-E001.md','2026-01-03'),
              (2,'a2','r','assessment','source-a','repo-a','assessment','FAIL',NULL,NULL,'a2.md','2026-01-03');
            INSERT INTO _tool_aisdlc_item_links VALUES
              (1,'b','r','input','source_work_item','recorded'),
              (1,'wrong-station','r','input','source_work_item','recorded'),
              (1,'cross-instance','r','input','source_work_item','recorded'),
              (1,'epic','s','input','source_work_item','recorded'),
              (1,'epic','jira-epic','output','jira_issue','recorded');
            INSERT INTO _tool_aisdlc_evidence VALUES (1,'epic','https://example.test/epic'),(1,'b','https://example.test/strategy');
            INSERT INTO _tool_aisdlc_times VALUES (1,'b','source_generated','2026-01-02T10:00:00','unspecified');
            INSERT INTO _tool_aisdlc_executions VALUES (1,'epic-run','batch-reference',60000,'2026-01-03T11:00:00Z');
            ALTER TABLE _tool_aisdlc_work_items ADD COLUMN domain_issue_id TEXT;
            INSERT INTO issues VALUES ('domain-strategy','Review','IN_PROGRESS'),('domain-epic','To Do','TODO');
            UPDATE _tool_aisdlc_work_items SET domain_issue_id = 'domain-strategy' WHERE id = 's';
            UPDATE _tool_aisdlc_work_items SET domain_issue_id = 'domain-epic' WHERE id = 'jira-epic';
            ALTER TABLE _tool_aisdlc_observations ADD COLUMN extensions TEXT;
            UPDATE _tool_aisdlc_observations SET extensions = '{"status":"Refined","recommendation":"approve"}' WHERE id = 'b';
        ''')

    def tearDown(self):
        self.db.close()

    def query(self, label):
        query = next(q['sql_text'] for q in BUNDLE['queries'] if q['label'] == label)
        params = {'rfe_jira_projects': 'REQUEST', 'strat_jira_projects': 'PLAN', 'rfe_station_ids': 'assessment', 'strategy_station_ids': 'strategy'}
        return [dict(row) for row in self.db.execute(query, params)]

    def test_inventory_includes_unlinked_and_preserves_connections(self):
        rows = self.query('items')
        self.assertIn('PLAN-3', [r['item_key'] for r in rows])
        self.assertNotIn('OTHER-4', [r['item_key'] for r in rows])
        self.assertEqual({r['connection_id'] for r in rows if r['item_key'] == 'REQUEST-1'}, {1, 2})

    def test_newly_collected_journey_evidence_appears_on_next_query(self):
        self.assertNotIn('REQUEST-99', [row['item_key'] for row in self.query('items')])
        self.db.executescript('''
            INSERT INTO _tool_aisdlc_work_items (connection_id,id,item_key,source_system,source_instance) VALUES
              (1,'new-rfe','REQUEST-99','jira','jira.example'),
              (1,'new-strategy','PLAN-99','jira','jira.example'),
              (1,'new-epic','PLAN-99-E001','generator','pipeline');
            INSERT INTO _tool_aisdlc_observations (connection_id,id,work_item_id,station_id,source_id,observation_kind,raw_verdict,execution_id,file_path) VALUES
              (1,'new-assessment','new-rfe','assessment','source-a','assessment','PASS',NULL,'new-assessment.md'),
              (1,'new-processing','new-strategy','strategy','source-b','processing_result',NULL,'new-run','new-strategy.md'),
              (1,'new-epic-observation','new-epic','epic','epic-source','artifact',NULL,'new-epic-run','run/epic-tasks/PLAN-99-E001.md');
            INSERT INTO _tool_aisdlc_item_links VALUES
              (1,'new-processing','new-rfe','input','source_work_item','recorded'),
              (1,'new-epic-observation','new-strategy','input','source_work_item','recorded');
        ''')
        self.assertTrue({'REQUEST-99', 'PLAN-99'} <= {row['item_key'] for row in self.query('items')})
        self.assertIn(('new-rfe', 1), {(row['work_item_id'], row['assessment_count']) for row in self.query('assessmentCounts')})
        self.assertIn(('REQUEST-99', 'PLAN-99'), {(row['rfe_key'], row['strategy_key']) for row in self.query('links')})
        self.assertIn(('new-strategy', 'PLAN-99-E001'), {(row['strategy_id'], row['generated_epic_id']) for row in self.query('epics')})

    def test_observations_and_links_are_scoped(self):
        self.assertEqual({r['observation_id'] for r in self.query('observations')}, {'b', 'cross-instance'})
        counts = self.query('assessmentCounts')
        self.assertEqual({(r['connection_id'], r['assessment_count']) for r in counts}, {(1, 1), (2, 1)})
        strategy = next(r for r in self.query('observations') if r['observation_id'] == 'b')
        self.assertEqual((strategy['producer_status'], strategy['producer_recommendation']), ('Refined', 'approve'))
        self.assertEqual((strategy['producer_time'], strategy['timezone_status']), ('2026-01-02T10:00:00', 'unspecified'))
        links = self.query('links')
        self.assertEqual([(r['rfe_key'], r['strategy_key'], r['observation_id']) for r in links], [('REQUEST-1', 'PLAN-2', 'b')])

    def test_epics_follow_recorded_strategy_and_jira_links(self):
        rows = self.query('epics')
        self.assertEqual([(r['strategy_id'], r['generated_epic_id'], r['recorded_jira_key']) for r in rows], [('s', 'PLAN-2-E001', 'ENG-8')])
        self.assertEqual(rows[0]['report_url'], 'https://example.test/epic')
        self.assertEqual(rows[0]['devlake_status'], 'To Do')
        self.assertEqual((rows[0]['source_run_id'], rows[0]['batch_duration_ms']), ('batch-reference', 60000))

    def test_epic_result_and_report_are_scoped_to_strategy_and_execution(self):
        self.db.execute("INSERT INTO _tool_aisdlc_observations (connection_id,id,work_item_id,station_id,source_id,raw_result,execution_id,file_path) VALUES (1,'run-result','s','epic','epic-source','passed','epic-run','run/decompose-runs/report.yaml')")
        self.db.execute("INSERT INTO _tool_aisdlc_evidence VALUES (1,'run-result','https://example.test/run')")
        row = self.query('epics')[0]
        self.assertEqual((row['strategy_result'], row['run_report_url'], row['batch_completed_at']), ('passed', 'https://example.test/run', '2026-01-03T11:00:00Z'))
        self.db.execute("INSERT INTO _tool_aisdlc_observations (connection_id,id,work_item_id,station_id,source_id,raw_result,execution_id,file_path) VALUES (1,'other-result','s','epic','epic-source','failed','other-run','other/decompose-runs/report.yaml')")
        self.assertEqual(self.query('epics')[0]['strategy_result'], 'passed')
        self.db.execute("INSERT INTO _tool_aisdlc_observations (connection_id,id,work_item_id,station_id,source_id,raw_result,execution_id,file_path) VALUES (1,'conflict','s','epic','epic-source','failed','epic-run','run/decompose-runs/other.yaml')")
        self.assertIsNone(self.query('epics')[0]['strategy_result'])
        self.db.execute("INSERT INTO _tool_aisdlc_evidence VALUES (1,'conflict','https://example.test/other-run')")
        self.assertIsNone(self.query('epics')[0]['run_report_url'])

    def test_conflicting_report_links_are_not_selected(self):
        self.db.execute('INSERT INTO _tool_aisdlc_evidence VALUES (?, ?, ?)', (1, 'epic', 'https://other.example/epic'))
        self.assertIsNone(self.query('epics')[0]['report_url'])

    def test_jira_issue_from_another_instance_is_not_linked(self):
        self.db.execute("UPDATE _tool_aisdlc_work_items SET source_instance = 'another.example' WHERE id = 'jira-epic'")
        row = self.query('epics')[0]
        self.assertEqual(row['generated_epic_id'], 'PLAN-2-E001')
        self.assertIsNone(row['recorded_jira_key'])

    def test_assessment_history_is_paged_and_scoped(self):
        for i in range(60):
            self.db.execute('INSERT INTO _tool_aisdlc_observations (connection_id,id,work_item_id,station_id,observation_kind) VALUES (?,?,?,?,?)', (1, f'x{i:03}', 'r', 'assessment', 'assessment'))
        sql = ASSESSMENTS['queries'][0]['sql_text']
        params = {'item_connection_id': 1, 'item_id': 'r', 'item_source_instance': 'jira.example', 'rfe_jira_projects': 'REQUEST', 'rfe_station_ids': 'assessment', 'after_observation': ''}
        first = [dict(row) for row in self.db.execute(sql, params)]
        self.assertEqual(len(first), 51)
        self.assertEqual(len(list(self.db.execute(sql, {**params, 'after_observation': first[49]['observation_id']}))), 11)
        self.assertEqual(list(self.db.execute(sql, {**params, 'rfe_jira_projects': 'OTHER'})), [])
        self.assertEqual(list(self.db.execute(sql, {**params, 'item_source_instance': 'different.example'})), [])

    def test_epic_jira_lookup_requires_a_recorded_link_in_scope(self):
        sql = EPIC_JIRA['queries'][0]['sql_text']
        params = {'strat_jira_projects': 'PLAN', 'issue_keys': 'ENG-8'}
        self.assertEqual([row['item_key'] for row in self.db.execute(sql, params)], ['ENG-8'])
        self.assertEqual(list(self.db.execute(sql, {**params, 'strat_jira_projects': 'OTHER'})), [])
        self.assertEqual(list(self.db.execute(sql, {**params, 'issue_keys': 'OTHER-4'})), [])

if __name__ == '__main__':
    unittest.main()
