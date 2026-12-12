import base64
import importlib.util
import io
import json
import os
import sys
from pathlib import Path
import unittest
from tempfile import TemporaryDirectory
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('private_publisher', Path(__file__).resolve().parents[1] / '.github/scripts/publish_outputs.py')
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)
cleanup_spec = importlib.util.spec_from_file_location('private_cleanup', Path(__file__).resolve().parents[1] / '.github/scripts/cleanup.py')
cleanup = importlib.util.module_from_spec(cleanup_spec)
cleanup_spec.loader.exec_module(cleanup)


class PrivatePublisherTests(unittest.TestCase):
    def test_publisher_merges_parallel_jobs_after_branch_update(self):
        manifest = {"run_id": 11, "branch": "main", "repository": "owner/build", "outputs": []}
        written = []
        binary_uploads = []

        class Api:
            repository = "owner/build"
            head = "before"

            def request(self, method, path, payload=None):
                if path == "/git/ref/heads/main":
                    return {"object": {"sha": self.head}}
                if path == f"/git/commits/{self.head}":
                    return {"tree": {"sha": f"{self.head}-tree"}}
                if path == f"/contents/.github/iosforge-runs/11.json?ref={self.head}":
                    return {"content": base64.b64encode(json.dumps(manifest).encode()).decode()}
                if path == "/git/blobs":
                    if payload["encoding"] == "utf-8":
                        written.append(json.loads(payload["content"]))
                    else:
                        binary_uploads.append(base64.b64decode(payload["content"]))
                if method == "PATCH" and self.head == "before":
                    self.head = "after"
                    manifest["outputs"] = [{"path": "sources/Download/Plugin.deb", "sha": "plugin"}]
                    manifest["diagnostics"] = {"version": 1}
                    raise publisher.ApiError(422, "branch advanced")
                return {"sha": "created"}

        with TemporaryDirectory() as directory, patch.object(publisher.time, "sleep"):
            path = Path(directory) / "App.ipa"
            path.write_bytes(b"fixture")
            self.assertEqual(publisher.publish(Api(), "main", "11", [path]), ["sources/Download/App.ipa"])
        self.assertEqual([item["path"] for item in written[-1]["outputs"]],
                         ["sources/Download/App.ipa", "sources/Download/Plugin.deb"])
        self.assertEqual(written[-1]["diagnostics"], {"version": 1})
        self.assertEqual(binary_uploads, [b"fixture"], "Fast-forward retries reuse binary blobs")

    def test_dispatched_build_validates_metadata_before_reading_or_uploading_binary(self):
        good = {"run_id": 11, "branch": "topic/build", "repository": "owner/build", "outputs": []}
        calls = []

        class Api:
            repository = "owner/build"

            def request(self, method, path, payload=None):
                calls.append((method, path))
                if method == "GET" and path == "/git/ref/heads/topic%2Fbuild":
                    return {"object": {"sha": "immutable-head"}}
                if method == "GET" and path == "/contents/.github/iosforge-runs/11.json?ref=immutable-head":
                    if manifest is None:
                        raise publisher.ApiError(404, "missing")
                    return {"content": base64.b64encode(json.dumps(manifest).encode()).decode()}
                raise AssertionError(f"Unexpected {method} {path}")

        env = {"IOSFORGE_REPOSITORY": "owner/build", "IOSFORGE_BRANCH": "topic/build",
               "IOSFORGE_RUN_ID": "11", "GITHUB_TOKEN": "fixture-only-token",
               "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_RUN_ATTEMPT": "1"}
        with TemporaryDirectory() as directory:
            (Path(directory) / "App.ipa").write_bytes(b"fixture")
            for manifest, error in (
                (None, "Missing cleanup metadata"),
                (dict(good, repository="owner/other"), "different repository"),
                (dict(good, cleanup_pending={"result": {"run_attempt": 1}}), "Cleanup has already started"),
            ):
                with self.subTest(error=error), patch.dict(os.environ, env), \
                     patch.object(sys, "argv", ["publish_outputs.py", "--output-dir", directory]), \
                     patch.object(publisher, "GitHubApi", return_value=Api()), \
                     patch.object(publisher.Path, "read_bytes") as read:
                    calls.clear()
                    with self.assertRaisesRegex(RuntimeError, error):
                        publisher.main()
                    read.assert_not_called()
                    self.assertEqual(calls, [
                        ("GET", "/git/ref/heads/topic%2Fbuild"),
                        ("GET", "/contents/.github/iosforge-runs/11.json?ref=immutable-head"),
                    ])

    def test_dispatched_build_does_not_publish_after_cleanup_wins_branch_race(self):
        manifest = {"run_id": 11, "branch": "main", "repository": "owner/build", "outputs": []}
        calls = []

        class Api:
            repository = "owner/build"
            head = "before"

            def request(self, method, path, payload=None):
                calls.append((method, path))
                if path == "/git/ref/heads/main":
                    return {"object": {"sha": self.head}}
                if path == "/git/commits/before":
                    return {"tree": {"sha": "before-tree"}}
                if path == "/contents/.github/iosforge-runs/11.json?ref=before":
                    return {"content": base64.b64encode(json.dumps(manifest).encode()).decode()}
                if path == "/contents/.github/iosforge-runs/11.json?ref=after":
                    raise publisher.ApiError(404, "cleanup removed metadata")
                if method == "PATCH":
                    self.head = "after"
                    raise publisher.ApiError(422, "branch advanced")
                if method == "POST" and self.head == "before":
                    return {"sha": "created"}
                raise AssertionError(f"Unexpected {method} {path}")

        with TemporaryDirectory() as directory, patch.object(publisher.time, "sleep"), \
             patch.dict(os.environ, {"GITHUB_EVENT_NAME": "workflow_dispatch"}):
            path = Path(directory) / "App.ipa"
            path.write_bytes(b"fixture")
            with self.assertRaisesRegex(RuntimeError, "Missing cleanup metadata"):
                publisher.publish(Api(), "main", "11", [path])

        self.assertEqual(calls.count(("PATCH", "/git/refs/heads/main")), 1)
        self.assertEqual(calls[-2:], [
            ("GET", "/git/ref/heads/main"),
            ("GET", "/contents/.github/iosforge-runs/11.json?ref=after"),
        ])

    def test_cleanup_never_deletes_or_modifies_public_repository(self):
        requests = []
        def respond(request, **kwargs):
            requests.append(request)
            return io.BytesIO(json.dumps(dict(private=False, full_name='owner/build')).encode())
        with patch.object(cleanup, 'urlopen', respond):
            api = cleanup.GitHubApi('owner/build', 'fixture-only-token')
            for method, path in [('DELETE', '/actions/runs/1'), ('DELETE', '/issues/comments/1'), ('PATCH', '/git/refs/heads/main'), ('POST', '/git/commits')]:
                with self.assertRaisesRegex(RuntimeError, 'visibility'):
                    api.request(method, path)
        self.assertEqual([r.method for r in requests], ['GET'] * 4)

    def test_no_binary_written_to_public_unknown_or_different_repository(self):
        for repository in [dict(private=False, full_name='owner/build'), dict(full_name='owner/build'), dict(private=True, full_name='owner/other')]:
            requests = []
            def respond(request, **kwargs):
                requests.append(request)
                return io.BytesIO(json.dumps(repository).encode())
            with self.subTest(repository=repository), patch.object(publisher, 'urlopen', respond):
                with self.assertRaisesRegex(RuntimeError, 'visibility'):
                    publisher.GitHubApi('owner/build', 'fixture-only-token').request('POST', '/git/blobs', {'content': 'fixture'})
            self.assertEqual([r.method for r in requests], ['GET'])
            self.assertIsNone(requests[0].data)

    def test_private_write_is_rechecked(self):
        requests = []
        def respond(request, **kwargs):
            requests.append(request)
            body = dict(private=True, full_name='owner/build') if request.method == 'GET' else dict(sha='fixture')
            return io.BytesIO(json.dumps(body).encode())
        with patch.object(publisher, 'urlopen', respond):
            api = publisher.GitHubApi('owner/build', 'fixture-only-token')
            self.assertEqual(api.request('POST', '/git/blobs', {'content': 'fixture'})['sha'], 'fixture')
        self.assertEqual([r.method for r in requests], ['GET', 'POST'])

    def test_public_workflow_stays_in_its_public_repository(self):
        for module in [publisher, cleanup]:
            requests = []
            def respond(request, **kwargs):
                requests.append(request)
                data = dict(private=False, full_name='owner/build') if request.method == 'GET' else dict(sha='fixture')
                return io.BytesIO(json.dumps(data).encode())
            with self.subTest(module=module.__name__), patch.dict(os.environ, {'IOSFORGE_EXPECTED_VISIBILITY': 'public'}), patch.object(module, 'urlopen', respond):
                api = module.GitHubApi('owner/build', 'fixture-only-token')
                self.assertEqual(api.request('POST', '/git/blobs', {'content': 'fixture'})['sha'], 'fixture')
            self.assertEqual([r.method for r in requests], ['GET', 'POST'])


if __name__ == '__main__':
    unittest.main()
