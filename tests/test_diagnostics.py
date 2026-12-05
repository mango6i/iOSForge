import base64
import io
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from iosforge import diagnostics as d


class Api:
    repository = "owner/PrivateBuild"
    token = "github_pat_" + "test_secret" * 5
    base = "https://api.github.com/repos/owner/PrivateBuild"

    def __init__(self):
        self.calls = []
        self.run = {"id": 90, "repository": {"full_name": self.repository}, "path": ".github/workflows/build.yml",
                    "head_branch": "main", "head_sha": "a" * 40, "event": "workflow_dispatch", "run_attempt": 2}
        self.manifest = {"version": 1, "run_id": 90, "repository": self.repository, "branch": "main",
                         "source": {"path": "sources/MyPlugin", "sha": "b" * 40}, "outputs": [{"path": "keep.deb"}]}
        self.conflict = False

    def request(self, method, path, payload=None, **kwargs):
        self.calls.append((method, path, payload))
        if path == "/actions/runs/90":
            return self.run
        if "/attempts/2/jobs?" in path:
            return {"jobs": [{"id": 10, "name": "Build iOS 15+ plugin", "conclusion": "failure",
                              "steps": [{"number": 3, "name": "Compile and package", "conclusion": "failure"}]},
                             {"id": 11, "name": "Build IPA", "conclusion": "skipped"}]}
        if method == "GET" and path.startswith("/contents/"):
            return None if self.manifest is None else {"sha": "c" * 40, "content": base64.b64encode(json.dumps(self.manifest).encode()).decode()}
        if method == "PUT":
            if self.conflict:
                self.conflict = False
                self.manifest["outputs"].append({"path": "newer.ipa"})
                error = RuntimeError("conflict")
                error.status = 409
                raise error
            self.manifest = json.loads(base64.b64decode(payload["content"]))
            return {}
        raise AssertionError((method, path))


class DiagnosticsTests(unittest.TestCase):
    def test_actual_theos_errors_and_secret_redaction(self):
        api = Api()
        raw = "\x1b[31mTweak.xm:12: error: unknown type\n  BadType value;\nmake[2]: *** [obj/Tweak.o] Error 1\n" + api.token + "\npassword=hidden"
        value = d.collect(api, "main", 90, 2, lambda *_: raw)
        self.assertEqual(value["jobs"][0]["id"], 10)
        self.assertIn("BadType value", value["jobs"][0]["text"])
        self.assertNotIn(api.token, str(value))
        self.assertNotIn("password=hidden", str(value))
        d.save(api, "main", 90, value)
        self.assertEqual(api.manifest["source"]["path"], "sources/MyPlugin")
        self.assertEqual(api.manifest["outputs"], [{"path": "keep.deb"}])
        self.assertTrue(all("PrivateBuild" not in path or path.startswith(api.base) for _, path, _ in api.calls))

    def test_unrecognized_error_still_keeps_failed_tail(self):
        self.assertIn("custom packager quit", d.excerpt("custom packager quit"))
        for line in ["make[3]: *** [install] Stop.", "No rule to make target xx", "dpkg-deb: cannot open input", "ld: library not found"]:
            self.assertIn(line, d.excerpt(line + "\n" + "noise\n" * 100))

    def test_context_mismatch_stops(self):
        for field, value in [("head_branch", "other"), ("run_attempt", 1), ("event", "push"), ("path", ".github/workflows/other.yml")]:
            api = Api()
            api.run[field] = value
            with self.assertRaises(RuntimeError):
                d.collect(api, "main", 90, 2)
            self.assertEqual(len(api.calls), 1)

    def test_merge_retry_preserves_newer_outputs(self):
        api = Api()
        api.conflict = True
        d.save(api, "main", 90, {"jobs": []})
        self.assertEqual(len(api.manifest["outputs"]), 2)

    def test_cleanup_does_not_resurrect_metadata(self):
        api = Api()
        api.manifest = None
        d.save(api, "main", 90, {})
        self.assertFalse(any(method == "PUT" for method, _, _ in api.calls))
        for changed in [{"cleanup_pending": {"actions_record": True}}, {"repository": "other/Public"}, {"run_id": 91}]:
            api = Api()
            api.manifest.update(changed)
            with self.assertRaises(RuntimeError):
                d.save(api, "main", 90, {})
            self.assertFalse(any(method == "PUT" for method, _, _ in api.calls))

    @patch.object(d.time, "sleep")
    def test_unavailable_log_explains_missing_body(self, _sleep):
        def missing(*_):
            raise RuntimeError("network")
        value = d.collect(Api(), "main", 90, 2, missing)
        self.assertIn("暂未提供", value["jobs"][0]["notice"])
        self.assertEqual(value["jobs"][0]["text"], "")
        self.assertEqual(_sleep.call_count, 2)

    def test_download_never_forwards_authorization(self):
        api = Api()
        redirect = HTTPError(api.base, 302, "redirect", {"Location": "https://test.blob.core.windows.net/log?sig=secret"}, None)
        with patch.object(d, "build_opener") as opener, patch.object(d, "urlopen", return_value=io.BytesIO(b"make: *** failed")) as download:
            opener.return_value.open.side_effect = redirect
            self.assertIn("make:", d.read_job_log(api, 10))
            request = download.call_args.args[0]
            self.assertIsNone(request.get_header("Authorization"))
        redirect.headers["Location"] = "https://untrusted.example/log"
        with patch.object(d, "build_opener") as opener, patch.object(d, "urlopen") as download:
            opener.return_value.open.side_effect = redirect
            with self.assertRaises(RuntimeError):
                d.read_job_log(api, 10)
            download.assert_not_called()


if __name__ == "__main__":
    unittest.main()
