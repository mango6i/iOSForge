import importlib.util
import copy
import base64
import json
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("receipt_cleanup", Path(__file__).parents[1] / ".github/scripts/cleanup.py")
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)


class ResultReceipts(unittest.TestCase):
    def test_routine_journal_write_keeps_concurrent_manual_removal(self):
        writes = []
        snapshot = {"date": "2026-12-06", "build_results": [{"id": 8}, {"id": 9}], "checks": [{"cleanup_run_id": 30}]}

        class Api:
            def request(self, method, path, payload):
                assert method == "PUT"
                writes.append(json.loads(base64.b64decode(payload["content"])))
                if len(writes) == 1:
                    raise c.ApiError(409, "journal changed")

        with patch.object(c, "load_json", side_effect=[(snapshot, "old"), (dict(snapshot, build_results=[{"id": 9}]), "latest")]), patch.object(c.time, "sleep"):
            c.save_cleanup_log(Api(), "main", snapshot)
        self.assertEqual(writes[-1]["build_results"], [{"id": 9}])
        self.assertEqual(writes[-1]["checks"], snapshot["checks"])

    def fixture(self):
        run = {"id": 8, "path": ".github/workflows/build.yml", "head_sha": "a" * 40,
               "run_attempt": 1, "conclusion": "failure", "status": "completed", "run_number": 3}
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

    def test_long_receipt_and_notification_keep_compiler_error_and_final_status(self):
        run, manifest = self.fixture()
        detail = manifest["diagnostics"]["jobs"][0]
        detail["text"] = ("warning: previous output\n" * 300 + "File.m:9: fatal error: header missing\n"
                          + "make: *** packaging failed\n" * 300 + "gmake[1]: *** Error 2")
        detail["notice"] = "Only part of the log was available"
        receipt = c.build_result_receipt("owner/Private", run, manifest)["diagnostic_jobs"][0]
        self.assertLessEqual(len(receipt["text"]), 6000)
        body = c.build_notification_body("owner", {"delete_failed_runs": True}, run, manifest)
        for text in (receipt["text"], body):
            self.assertIn("File.m:9: fatal error: header missing", text)
            self.assertIn("gmake[1]: *** Error 2", text)
        self.assertIn(detail["notice"], body)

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

    def test_retry_preserves_receipt_after_actions_delete_and_failed_git_write(self):
        run, manifest = self.fixture()
        path = ".github/iosforge-runs/8.json"
        manifests = {8: dict(manifest, _path=path)}
        runs = [run]
        journal = {"version": 1, "entries": []}
        config = dict(c.DEFAULT_CONFIG, notify_via_github=False, notify_cleanup=False)
        writes = []

        class Api:
            repository = "owner/Private"
            fail_tree = True

            def request(self, method, path, payload=None, *, allow_404=False):
                if method == "GET" and path == "/actions/runs/8":
                    return runs[0] if runs else None
                if method == "DELETE":
                    self.assert_checkpoint()
                    runs.clear()
                elif method == "POST" and path == "/git/trees":
                    if self.fail_tree:
                        self.fail_tree = False
                        raise RuntimeError("tree write interrupted")
                    writes.extend(payload["tree"])
                elif method == "GET":
                    return {"object": {"sha": "head"}}
                return {"sha": "new"}

            @staticmethod
            def assert_checkpoint():
                assert manifests[8]["cleanup_pending"]["result"]["conclusion"] == "failure"

        def checkpoint(_api, _branch, _path, value, _message, **_options):
            manifests[8] = dict(value, _path=path)

        api = Api()
        with patch.object(c, "daily_cleanup_log", side_effect=lambda *_: (copy.deepcopy(journal), False)), \
             patch.object(c, "load_json", return_value=(config, "")), \
             patch.object(c, "list_manifests", side_effect=lambda *a, **kw: copy.deepcopy(manifests)), \
             patch.object(c, "list_runs", side_effect=lambda *_: list(runs)), \
             patch.object(c, "prune_cleanup_history", return_value=[]), \
             patch.object(c, "prune_build_notifications", return_value=0), \
             patch.object(c, "save_json", side_effect=checkpoint), \
             patch.object(c, "record_cleanup_check"), patch.object(c, "stop_cleanup_if_idle"), \
             patch.object(c, "branch_tree", return_value=("head", "tree", {path: {"type": "blob"}})):
            with self.assertRaisesRegex(RuntimeError, "tree write interrupted"):
                c.clean_registered(api, api.repository, "main", "99")
            self.assertFalse(runs)
            c.clean_registered(api, api.repository, "main", "99")

        saved = json.loads(next(item["content"] for item in writes if item["path"] == c.LOG_PATH))
        self.assertEqual(saved["entries"][0]["deleted_run_numbers"], {"8": 3})
        self.assertIn("Preferences", saved["build_results"][0]["diagnostic_jobs"][0]["text"])
        self.assertEqual(saved["build_results"][0]["request_id"], "b" * 24)

    def test_cleanup_revalidates_attempt_before_deleting(self):
        run, manifest = self.fixture()
        api = unittest.mock.Mock()
        api.repository = "owner/Private"
        api.request.side_effect = [run, dict(run, run_attempt=2, status="in_progress")]
        with patch.object(c, "daily_cleanup_log", return_value=({"entries": []}, False)), \
             patch.object(c, "load_json", return_value=(dict(c.DEFAULT_CONFIG, notify_via_github=False, notify_cleanup=False), "")), \
             patch.object(c, "list_manifests", return_value={8: dict(manifest, _path="meta")}), \
             patch.object(c, "list_runs", return_value=[run]), \
             patch.object(c, "prune_cleanup_history", return_value=[]), \
             patch.object(c, "prune_build_notifications", return_value=0), \
             patch.object(c, "save_json"), patch.object(c, "record_cleanup_check"), \
             patch.object(c, "cleanup_tree") as cleanup_tree, patch.object(c, "stop_cleanup_if_idle"):
            c.clean_registered(api, api.repository, "main", "99")
        self.assertEqual([item.args[0] for item in api.request.call_args_list], ["GET", "GET"])
        cleanup_tree.assert_not_called()

    def test_old_source_manifest_and_overlapping_source_are_preserved(self):
        _, manifest = self.fixture()
        project, nested = "sources/P", "sources/P/Inner"
        api = unittest.mock.Mock()
        api.request.side_effect = [
            {"sha": "deleted-tree"}, {"sha": "created"}, {"object": {"sha": "head"}}, {},
        ]
        for extra, historical_sha in [({}, "different-source"), ({"source_head_sha": "commit"}, "current-source")]:
            with self.subTest(extra=extra):
                api.reset_mock()
                api.request.side_effect = [{"sha": "deleted-tree"}, {"sha": "created"}, {"object": {"sha": "head"}}, {}]
                stale = dict(manifest, source={"path": project, "sha": "current-source"}, _path="meta", **extra)
                active = {9: {"source": {"path": nested}}} if extra else {}
                manifests = {8: stale, **active}
                entries = {project: {"type": "tree", "sha": "current-source"}, "meta": {"type": "blob"}}
                with patch.object(c, "branch_tree", return_value=("head", "tree", entries)), \
                     patch.object(c, "list_manifests", return_value=manifests), \
                     patch.object(c, "source_snapshot", return_value={"path": project, "sha": historical_sha}):
                    result = c.cleanup_tree(api, "main", {8}, manifests, completed_runs={8: {"head_sha": "commit"}})
                self.assertEqual(result.removed_paths, [])
                self.assertFalse(result.notify_paths)
                tree = api.request.call_args_list[0].args[2]["tree"]
                self.assertEqual([entry["path"] for entry in tree], ["meta"])

    def test_branch_with_pending_work_keeps_shared_timer_active(self):
        with patch.object(c, "cleanup_branches", return_value=iter(["main", "feature/test"])), \
             patch.object(c, "branch_has_cleanup_work", side_effect=lambda _, branch: branch != "main"), \
             patch.object(c, "set_cleanup_workflow_enabled") as toggle:
            self.assertFalse(c.stop_cleanup_if_idle(object(), "main"))
        toggle.assert_not_called()

    def test_scheduled_cleanup_sweeps_active_nondefault_branches(self):
        with patch.object(c, "cleanup_branches", return_value=iter(["main", "feature/test", "unused"])), \
             patch.object(c, "branch_has_cleanup_work", side_effect=lambda _, branch: branch == "feature/test"), \
             patch.object(c, "clean") as clean:
            c.scheduled_cleanup(object(), "owner/build", "main", "42")
        self.assertEqual([call.args[2] for call in clean.call_args_list], ["main", "feature/test"])

    def test_reregister_preserves_existing_outputs_and_discards_old_checkpoint(self):
        api = unittest.mock.Mock()
        api.repository = "owner/Private"
        path = ".github/iosforge-runs/8.json"
        outputs = [{"path": "sources/Download/app.ipa", "sha": "existing"}]
        checkpoint = {"result": {"run_attempt": 1}}
        previous = {"run_id": 8, "repository": api.repository, "branch": "main",
                    "source_head_sha": "a" * 40, "outputs": outputs, "cleanup_pending": checkpoint}
        with patch.dict("os.environ", {"GITHUB_SHA": "a" * 40, "GITHUB_RUN_ATTEMPT": "2",
                                      "IOSFORGE_SOURCE_DIRECTORY": "", "IOSFORGE_REQUEST_ID": ""}), \
             patch.object(c, "load_json", return_value=(previous, "sha")), patch.object(c, "save_json") as save:
            c.record_build(api, "main", "8")
        self.assertEqual(save.call_args.args[2], path)
        fresh = save.call_args.args[3]
        self.assertEqual(fresh["outputs"], outputs)
        self.assertNotIn("cleanup_pending", fresh)
