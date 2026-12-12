import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("scoped_cleanup", Path(__file__).parents[1] / ".github/scripts/cleanup.py")
cleanup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cleanup)


def tree(path, sha):
    return {"path": path, "sha": sha, "type": "tree"}


def blob(path, sha):
    return {"path": path, "sha": sha, "type": "blob"}


class CleanupScopeTests(unittest.TestCase):
    def test_branch_lookup_avoids_scanning_unrelated_project_contents(self):
        api = Mock()
        calls = []
        responses = {
            "/git/ref/heads/dev%2Fios": {"object": {"sha": "head"}},
            "/git/commits/head": {"tree": {"sha": "root"}},
            "/git/trees/root": {"tree": [tree("sources", "sources"), tree(".github", "github"), tree("web", "web")]},
            "/git/trees/github": {"tree": [tree("iosforge-runs", "runs"), tree("workflows", "workflows")]},
            "/git/trees/runs": {"tree": [blob("41.json", "manifest")]},
            "/git/trees/sources": {"tree": [tree("Over100kFiles", "big"), tree("Download", "download")]},
            "/git/trees/download": {"tree": [blob("app.ipa", "output")]},
        }

        def request(method, path):
            self.assertEqual(method, "GET")
            calls.append(path)
            return responses[path]

        api.request.side_effect = request
        head, sha, entries = cleanup.branch_tree(api, "dev/ios")
        self.assertEqual((head, sha), ("head", "root"))
        self.assertEqual(entries[".github/iosforge-runs/41.json"]["sha"], "manifest")
        self.assertEqual(entries["sources/Over100kFiles"]["sha"], "big")
        self.assertEqual(entries["sources/Download/app.ipa"]["sha"], "output")
        self.assertEqual(set(calls), responses.keys())
        self.assertEqual(len(calls), len(responses))

    def test_truncated_ownership_tree_stops_before_archive_write(self):
        api = Mock()
        api.request.side_effect = [
            {"object": {"sha": "head"}},
            {"tree": {"sha": "root"}},
            {"tree": [tree(".github", "github")]},
            {"tree": [tree("iosforge-runs", "runs")]},
            {"tree": [blob("41.json", "manifest")], "truncated": True},
        ]
        with self.assertRaisesRegex(RuntimeError, "complete cleanup ownership"):
            cleanup.cleanup_tree(api, "main", {41}, {})
        self.assertTrue(all(call.args[0] == "GET" for call in api.request.call_args_list))

    def test_checkpoint_conflict_does_not_overwrite_new_build_registration(self):
        api = Mock()
        api.request.side_effect = cleanup.ApiError(409, "manifest changed")
        with patch.object(cleanup, "load_json", side_effect=[({}, "old"), ({}, "new")]), patch.object(cleanup.time, "sleep"):
            with self.assertRaisesRegex(RuntimeError, "metadata changed before"):
                cleanup.save_json(api, "main", "run.json", {"cleanup_pending": {}}, "Checkpoint", expected_sha="old")
        api.request.assert_called_once()
        self.assertEqual(api.request.call_args.args[2]["sha"], "old")

    def test_cleanup_tree_deletes_only_checkpointed_nested_source_and_output(self):
        api = Mock()
        path = ".github/iosforge-runs/41.json"
        source = "sources/Big/Nested"
        output = "sources/Download/app.ipa"
        before = {"run_id": 41, "_path": path, "_sha": "before-checkpoint",
                  "source": {"path": source, "sha": "nested"}, "source_head_sha": "built",
                  "outputs": [{"path": output, "sha": "output"}], "cleanup_pending": {}}
        after = dict(before, _sha="checkpoint")
        responses = {
            "/git/ref/heads/main": {"object": {"sha": "head"}},
            "/git/commits/head": {"tree": {"sha": "root"}},
            "/git/trees/root": {"tree": [tree(".github", "github"), tree("sources", "sources")]},
            "/git/trees/github": {"tree": [tree("iosforge-runs", "runs")]},
            "/git/trees/runs": {"tree": [blob("41.json", "checkpoint")]},
            "/git/trees/sources": {"tree": [tree("Big", "big"), tree("Download", "download")]},
            "/git/trees/big": {"tree": [tree("Nested", "nested"), tree("Retained", "retained")]},
            "/git/trees/download": {"tree": [blob("app.ipa", "output"), blob("retain.ipa", "other")]},
        }
        writes = []

        def request(method, endpoint, payload=None):
            if method == "GET":
                return responses[endpoint]
            writes.append((method, endpoint, payload))
            return {"sha": "new"}

        api.request.side_effect = request
        with patch.object(cleanup, "list_manifests", return_value={41: after}):
            count, removed = cleanup.cleanup_tree(api, "main", {41}, {41: before})
        self.assertEqual(count, 2)
        self.assertEqual(set(removed), {source, output})
        self.assertEqual({item["path"] for item in writes[0][2]["tree"]}, {source, output, path})
        self.assertEqual(writes[-1], ("PATCH", "/git/refs/heads/main", {"sha": "new", "force": False}))

    def test_updated_manifest_is_not_deleted_after_actions_checkpoint(self):
        api = Mock()
        path = ".github/iosforge-runs/41.json"
        output = "sources/Download/app.ipa"
        old = {"_path": path, "_sha": "old-manifest", "run_id": 41, "cleanup_pending": {},
               "outputs": [{"path": output, "sha": "old-output"}]}
        new = {"_path": path, "_sha": "new-manifest", "run_id": 41,
               "outputs": [{"path": output, "sha": "new-output"}]}
        current = {path: blob(path, "new-manifest"), output: blob(output, "new-output")}
        with patch.object(cleanup, "branch_tree", return_value=("head", "tree", current)), \
             patch.object(cleanup, "list_manifests", return_value={41: new}) as read:
            with self.assertRaisesRegex(RuntimeError, "changed after checkpointing run 41"):
                cleanup.cleanup_tree(api, "main", {41}, {41: old})
        read.assert_called_once_with(api, "main", ref="head")
        api.request.assert_not_called()


if __name__ == "__main__":
    unittest.main()
