"""Keep bounded failure details with the run's existing cleanup metadata."""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

PRIMARY_ERROR = re.compile(
    r"\b(?:fatal )?error:\s|\bld(?:64)?:\s+(?!warning:)|undefined (?:symbols|reference)"
    r"|no rule to make target|missing separator|^Traceback \(most recent call last\)",
    re.I | re.M,
)
ERROR = re.compile(
    r"\berror\b|fatal|exception|traceback|undefined (?:symbols|reference)|\bld(?:64)?:"
    r"|\bfailed\b|失败|错误|g?make(?:\[\d+\])?:.*\*\*\*|no rule to make target|missing separator"
    r"|cannot find|not found|\bdpkg(?:-deb)?:", re.I,
)
MAX_READ = 16 * 1024 * 1024
LOG_WINDOW = 350_000
READ_LIMIT_NOTE = "[原始日志超过 16 MiB，摘要仅覆盖前 16 MiB。]"


def clean(text: str, token: str = "") -> str:
    if token:
        text = text.replace(token, "[TOKEN 已隐藏]")
    text = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", text)
    text = re.sub(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)", "[私钥已隐藏]", text, flags=re.S)
    text = re.sub(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,})\b", "[TOKEN 已隐藏]", text)
    text = re.sub(r"(authorization\s*[:=]\s*(?:bearer|basic)\s+)\S+", r"\1[已隐藏]", text, flags=re.I)
    return re.sub(
        r"""((?:token|password|secret|api[_-]?key|sig)["']?[ \t]*[=:][ \t]*)(?:"(?:\\.|[^"\\\r\n])*"?|'(?:\\.|[^'\\\r\n])*'?|[^\s&"']+)""",
        r"\1[已隐藏]", text, flags=re.I,
    )


def focus_error(text: str, limit: int, tail: int) -> str:
    """Keep the first compiler diagnostic and the final failure within a fixed budget."""
    if len(text) <= limit:
        return text
    match = PRIMARY_ERROR.search(text) or ERROR.search(text)
    if not match:
        return text[-limit:]
    start = max(0, match.start() - 512)
    if start >= len(text) - limit:
        return text[-limit:]
    marker = "\n[…中间日志已省略…]\n"
    return text[start:start + limit - tail - len(marker)] + marker + text[-tail:]


def excerpt(text: str) -> str:
    lines = focus_error(text, LOG_WINDOW, LOG_WINDOW - 4000).splitlines()
    selected: set[int] = set()
    for i, line in enumerate(lines):
        if ERROR.search(line):
            selected.update(range(max(0, i - 3), min(len(lines), i + 6)))
    # Keep the first actual error and a final failure summary, not only exit 2.
    result = "\n".join(lines[i] for i in sorted(selected)) if selected else "\n".join(lines[-60:])
    return focus_error(result, 16000, 4000)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_job_log(api, job_id: int) -> str:
    request = Request(api.base + f"/actions/jobs/{job_id}/logs", headers={
        "Authorization": "Bearer " + api.token, "Accept": "application/vnd.github+json",
        "User-Agent": "iOSForge-diagnostics", "X-GitHub-Api-Version": "2022-11-28",
    })
    try:
        response = build_opener(NoRedirect()).open(request, timeout=30)
    except HTTPError as error:
        if error.code not in {301, 302, 303, 307, 308}:
            error.close()
            raise RuntimeError(f"原始日志读取失败（HTTP {error.code}）") from None
        location = urlsplit(error.headers.get("Location", ""))
        error.close()
        if (location.scheme != "https" or location.username or location.password
                or not (location.hostname or "").endswith((".blob.core.windows.net", ".githubusercontent.com"))):
            raise RuntimeError("日志下载地址不受支持，请打开 GitHub 原始记录。")
        # A signed download URL must never receive the repository token.
        response = urlopen(Request(location.geturl(), headers={"User-Agent": "iOSForge-diagnostics"}), timeout=30)
    with response:
        data = bytearray()
        while len(data) <= MAX_READ:
            block = response.read(min(65536, MAX_READ + 1 - len(data)))
            if not block:
                break
            data.extend(block)
    clipped = len(data) > MAX_READ
    if clipped:
        del data[MAX_READ:]
    # Redact before slicing so that cutting through a private key cannot expose its tail.
    text = focus_error(clean(data.decode("utf-8", "replace"), api.token), LOG_WINDOW, LOG_WINDOW - 4000)
    return text + ("\n" + READ_LIMIT_NOTE if clipped else "")


def collect(api, branch: str, run_id: int, attempt: int, read_log=read_job_log) -> dict:
    run = api.request("GET", f"/actions/runs/{run_id}")
    if (run.get("id") != run_id or run.get("head_branch") != branch
            or run.get("path") != ".github/workflows/build.yml"
            or run.get("event") != "workflow_dispatch" or run.get("run_attempt", 1) != attempt
            or run.get("repository", {}).get("full_name", "").casefold() != api.repository.casefold()):
        raise RuntimeError("构建诊断与仓库、分支或运行次数不匹配，已停止。")
    jobs = api.request("GET", f"/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100").get("jobs", [])
    details = []
    for job in jobs:
        if job.get("conclusion") not in {"failure", "timed_out", "startup_failure", "action_required"} or type(job.get("id")) is not int:
            continue
        text, notice = "", ""
        for retry in range(3):
            try:
                text = read_log(api, job["id"])
                if not text.strip():
                    raise RuntimeError("Empty job log")
                notice = READ_LIMIT_NOTE if text.endswith(READ_LIMIT_NOTE) else ""
                break
            except Exception:
                text = ""
                notice = "GitHub 暂未提供原始报错正文；以下仅为失败步骤，请打开该任务原始记录。"
                if retry < 2:
                    time.sleep(retry + 1)
        steps = [{"number": step.get("number"), "name": clean(str(step.get("name", "")), api.token), "conclusion": step.get("conclusion")}
                 for step in job.get("steps", []) if step.get("conclusion") in {"failure", "timed_out"}]
        details.append({"id": job["id"], "name": clean(str(job.get("name", "")), api.token),
                        "conclusion": job["conclusion"], "steps": steps,
                        "text": excerpt(clean(text, api.token)), "notice": notice})
        if len(details) == 6:
            break
    return {"version": 1, "attempt": attempt, "head_sha": run.get("head_sha"), "jobs": details}


def save(api, branch: str, run_id: int, value: dict) -> None:
    path = f"/.github/iosforge-runs/{run_id}.json"
    for retry in range(3):
        item = api.request("GET", "/contents" + path + "?ref=" + quote(branch, safe=""), allow_404=True)
        if not item:
            print("No registered build metadata remains; no diagnostic file was created.")
            return
        manifest = json.loads(base64.b64decode(item["content"]).decode("utf-8"))
        if (manifest.get("run_id") != run_id or manifest.get("branch") != branch
                or manifest.get("repository", "").casefold() != api.repository.casefold()
                or manifest.get("cleanup_pending")):
            raise RuntimeError("构建登记已改变或正在清理，已停止写入诊断。")
        previous = manifest.get("diagnostics") or {}
        if (manifest.get("source_head_sha", value.get("head_sha")) != value.get("head_sha")
                or previous.get("attempt", 0) > value.get("attempt", 0)):
            raise RuntimeError("构建提交或运行次数已变化，已停止写入旧诊断。")
        manifest["diagnostics"] = value
        try:
            api.request("PUT", "/contents" + path, {
                "sha": item["sha"], "branch": branch,
                "message": f"Save iOSForge failure details for run {run_id} [skip ci]",
                "content": base64.b64encode((json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()).decode(),
            })
            return
        except Exception as error:
            if getattr(error, "status", 0) not in {409, 422} or retry == 2:
                raise
    raise RuntimeError("无法保存构建诊断。")


def main() -> None:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent / ".github/scripts"))
    from cleanup import GitHubApi, required_env
    api = GitHubApi(required_env("IOSFORGE_REPOSITORY"), required_env("GITHUB_TOKEN"))
    branch = required_env("IOSFORGE_BRANCH")
    run_id = int(required_env("IOSFORGE_RUN_ID"))
    attempt = int(required_env("GITHUB_RUN_ATTEMPT"))
    value = collect(api, branch, run_id, attempt)
    save(api, branch, run_id, value)
    print(f"Saved failure details for {len(value['jobs'])} job(s) in this build's repository.")


if __name__ == "__main__":
    main()
