import importlib.util
import json
import os
from pathlib import Path
import unittest
from unittest.mock import MagicMock, patch

spec = importlib.util.spec_from_file_location('updater_docs', Path(__file__).resolve().parents[1] / '.github/scripts/sync_upstream.py')
updater = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updater)


class DocumentationUpdates(unittest.TestCase):
    def manifest(self, tool=b'tool', guide=None):
        value = dict(version=1, upstream=updater.UPSTREAM, profile='build-only', files={'iosforge/cli.py': updater.digest(tool)})
        if guide is not None:
            value['documentation'] = {updater.DOCUMENTATION: updater.digest(guide)}
        return value

    def test_existing_updater_can_validate_tool_list_before_documentation_upgrade(self):
        latest = self.manifest(b'new tool', b'new guide')
        self.assertNotIn(updater.DOCUMENTATION, latest['files'])
        self.assertEqual(updater.validate(latest), latest['files'])
        changes, updated = updater.plan(self.manifest(), latest, {'iosforge/cli.py': b'tool'}, {'iosforge/cli.py': b'new tool', updater.DOCUMENTATION: b'new guide'}, False)
        self.assertEqual(changes[updater.DOCUMENTATION], b'new guide')
        self.assertNotIn(updater.DOCUMENTATION, updated['files'])
        self.assertEqual(updated['documentation'], latest['documentation'])
        self.assertEqual(updater.validate(updated), updated['files'])

    def test_new_updater_adds_documentation_after_older_updater_dropped_extra_metadata(self):
        latest = self.manifest(b'new tool', b'guide')
        older_filtered = self.manifest(b'new tool')
        changes, _ = updater.plan(older_filtered, latest, {'iosforge/cli.py': b'new tool'}, {'iosforge/cli.py': b'new tool', updater.DOCUMENTATION: b'guide'}, False)
        self.assertEqual(changes, {updater.DOCUMENTATION: b'guide'})

    def test_notification_defaults_on_without_writing_settings(self):
        target = MagicMock(repository="owner/build")
        sha = "b" * 40
        with patch.dict(os.environ, {"GITHUB_TOKEN": "fake-bot", "GITHUB_REPOSITORY_ID": "81"}), patch.object(updater, "Api") as bot:
            updater.update_notice(target, {}, sha, "new")
            target.blob.assert_not_called()
            target.call.assert_not_called()
            bot.assert_called_once_with("owner/build", "fake-bot")
            bot.return_value.call.assert_called_once()
            method, path, data = bot.return_value.call.call_args.args
            self.assertEqual((method, path), ("POST", f"/commits/{sha}/comments"))
            self.assertIn("@owner ", data["body"])
            bot.reset_mock()
            os.environ["GITHUB_REPOSITORY_ID"] = ""
            updater.update_notice(target, {}, sha, "new")
            bot.assert_not_called()

    def test_notification_preference_is_scoped_and_uses_the_actions_bot(self):
        target = MagicMock(repository="owner/build")
        local = {updater.UPDATE_SETTINGS: {"sha": "settings"}}
        sha = "a" * 40
        with patch.dict(os.environ, {"GITHUB_TOKEN": "fake-bot", "GITHUB_REPOSITORY_ID": "81"}), patch.object(updater, "Api") as bot:
            for setting in ({}, {"version": 1, "repository_id": 81, "notify_via_github": False},
                            {"version": 1, "repository_id": 81, "notify_via_github": "false"},
                            {"version": 1, "repository_id": 33, "notify_via_github": True}):
                target.blob.return_value = json.dumps(setting).encode()
                updater.update_notice(target, local, sha, "abc")
            target.blob.return_value = b"invalid"
            updater.update_notice(target, local, sha, "abc")
            bot.assert_not_called()
            target.blob.return_value = b'{"version":1,"repository_id":81,"notify_via_github":true}'
            updater.update_notice(target, local, sha, "abc")
            bot.assert_called_once_with("owner/build", "fake-bot")
            bot.return_value.call.assert_called_once()
            method, path, data = bot.return_value.call.call_args.args
            self.assertEqual((method, path), ("POST", f"/commits/{sha}/comments"))
            self.assertIn("@owner ", data["body"])
            self.assertIn("vabc", data["body"])
            self.assertNotIn("fake-bot", data["body"])
            bot.return_value.call.side_effect = RuntimeError("notification refused")
            updater.update_notice(target, local, sha, "abc")
            self.assertFalse(updater.allowed(updater.UPDATE_SETTINGS))

    def test_update_notifies_only_for_new_content_after_atomic_success(self):
        key = "iosforge/cli.py"
        for installed, reject, expected in [(b"old", False, True), (b"old", True, False), (b"tool", False, False)]:
            target, source = MagicMock(), MagicMock()
            target.tree.return_value = ("local-tree", {updater.MANIFEST: {"path": "manifest"}, key: {"path": key}})
            source.tree.return_value = ("remote-tree", {updater.MANIFEST: {"path": "manifest"}, key: {"path": key}})
            target.blob.side_effect = lambda entry: installed if entry["path"] == key else json.dumps(self.manifest(installed)).encode()
            source.blob.side_effect = lambda entry: b"tool" if entry["path"] == key else json.dumps(self.manifest()).encode()
            source.call.side_effect = [{"default_branch": "main"}, {"object": {"sha": "b" * 40}}]
            calls = []
            def request(method, path, payload=None):
                calls.append(method)
                if method == "GET":
                    return {"object": {"sha": "c" * 40}}
                if reject and method == "PATCH":
                    raise RuntimeError("branch changed")
                return {"sha": "d" * 40}
            target.call.side_effect = request
            with patch.object(updater, "update_notice") as notice:
                if reject:
                    with self.assertRaisesRegex(RuntimeError, "branch changed"):
                        updater.synchronize(target, source, "main", False)
                else:
                    self.assertEqual(updater.synchronize(target, source, "main", False), expected)
                self.assertEqual(notice.call_count, int(expected))
                if expected:
                    self.assertEqual(calls[-1], "PATCH")
                    self.assertEqual(notice.call_args.args[2], "d" * 40)
                    self.assertEqual(notice.call_args.args[3], updater.version_id(self.manifest()["files"]))

    def test_local_documentation_edits_are_preserved(self):
        with self.assertRaisesRegex(RuntimeError, 'Local tool edits'):
            updater.plan(self.manifest(guide=b'old'), self.manifest(guide=b'new'), {'iosforge/cli.py': b'tool', updater.DOCUMENTATION: b'custom'}, {updater.DOCUMENTATION: b'new'}, False)

    def test_documentation_cannot_extend_to_user_source(self):
        bad = self.manifest()
        bad['documentation'] = {'sources/UserProject/secret.md': 'a' * 64}
        with self.assertRaisesRegex(RuntimeError, 'unsafe'):
            updater.managed_files(bad)


if __name__ == '__main__':
    unittest.main()
