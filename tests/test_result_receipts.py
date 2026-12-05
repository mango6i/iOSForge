import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("receipt_cleanup", Path(__file__).parents[1] / ".github/scripts/cleanup.py")
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)


class ResultReceipts(unittest.TestCase):
    def fixture(self):
        run = {"id": 8, "head_sha": "a" * 40, "run_attempt": 1, "conclusion": "failure", "status": "completed", "run_number": 3}
        manifest = {"branch": "main", "run_id": 8, "request_id": "b" * 24, "build_type": "deb", "diagnostics": {"version": 1, "head_sha": "a" * 40, "attempt": 1, "jobs": [{"id": 12, "name": "Build plugin", "text": "ld: framework 'Preferences' not found\nclang: error: linker command failed", "conclusion": "failure"}]}}
        return run, manifest

    def test_deleted_result_keeps_actual_failure_and_request_identity(self):
        run, manifest = self.fixture()
        value = c.build_result_receipt("owner/Private", run, manifest)
        self.assertEqual(value["repository"], "owner/Private")
        self.assertEqual(value["request_id"], "b" * 24)
        self.assertTrue(value["archived"])
        self.assertIn("Preferences", value["diagnostic_jobs"][0]["text"])

    def test_wrong_attempt_or_commit_does_not_mix_failure(self):
        for key, value in [("attempt", 2), ("head_sha", "c" * 40)]:
            run, manifest = self.fixture()
            manifest["diagnostics"][key] = value
            self.assertEqual(c.diagnostic_jobs(manifest, run), [])

    def test_failure_notification_contains_actual_error(self):
        run, manifest = self.fixture()
        config = {"delete_failed_runs": True, "success_retention_minutes": 120}
        text = c.build_notification_body("owner", config, run, manifest)
        self.assertIn("实际报错", text)
        self.assertIn("Preferences", text)
        self.assertIn("clang: error", text)

    def test_receipt_is_saved_atomically_with_manifest_deletion(self):
        run, manifest = self.fixture()
        path = '.github/iosforge-runs/8.json'
        manifest['_path'] = path
        calls = []
        class Api:
            repository = 'owner/Private'
            def request(self, method, path, payload=None):
                calls.append((method, path, payload))
                return {'object': {'sha': 'head'}} if method == 'GET' else {'sha': 'new'}
        with patch.object(c, 'branch_tree', return_value=('head','tree',{path:{'type':'blob'}})), patch.object(c, 'list_manifests', return_value={8:manifest}), patch.object(c, 'daily_cleanup_log', return_value=({'version':1,'entries':[]},False)):
            c.cleanup_tree(Api(), 'main', {8}, {8:manifest}, cleanup_log={}, deleted_run_ids=[8], completed_runs={8:run})
        tree = next(payload['tree'] for _, path, payload in calls if path == '/git/trees')
        self.assertTrue(any(item['path'] == '.github/iosforge-runs/8.json' and item['sha'] is None for item in tree))
        self.assertIn('build_results', next(item['content'] for item in tree if item['path'] == c.LOG_PATH))
