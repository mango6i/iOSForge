"""Exercise GitHub's real signed log redirect without publishing test outputs."""
import json
import os
from types import SimpleNamespace
from urllib.request import Request, urlopen
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from iosforge.diagnostics import read_job_log

api = SimpleNamespace(base="https://api.github.com/repos/" + os.environ["GITHUB_REPOSITORY"], token=os.environ["GITHUB_TOKEN"])
path = f"/actions/runs/{os.environ['GITHUB_RUN_ID']}/attempts/{os.environ['GITHUB_RUN_ATTEMPT']}/jobs?per_page=100"
request = Request(api.base + path, headers={"Authorization": "Bearer " + api.token, "User-Agent": "iOSForge-log-transport-check"})
with urlopen(request, timeout=30) as response:
    jobs = json.load(response)["jobs"]
job = next(job for job in jobs if job["name"] == "regressions" and job["conclusion"] == "success")
text = read_job_log(api, job["id"])
assert "test_actual_theos_errors_and_secret_redaction" in text, "Real test log was not returned"
assert "PASS" in text, "Completed regression output is missing"
assert api.token not in text, "A credential appeared in the returned log"
print("PASS real GitHub job-log download, authenticated API request and unsigned redirected download")
