/* Hosting identity is public configuration, never a token or upload permission. */
(() => {
  const validRepo = value => typeof value === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value);
  function defaults(href = globalThis.location?.href) {
    try {
      const url = new URL(href);
      const requested = url.searchParams.get("repo");
      if (validRepo(requested)) return { repository: requested, branch: url.searchParams.get("branch") || "main", explicit: true };
      if (/^[A-Za-z0-9-]+\.github\.io$/i.test(url.hostname)) {
        const owner = url.hostname.split(".")[0], path = url.pathname.split("/").filter(Boolean);
        const repository = `${owner}/${path[0] && !/^(index|guide)\.html$/i.test(path[0]) ? decodeURIComponent(path[0]) : `${owner}.github.io`}`;
        if (validRepo(repository)) return { repository, branch: "main", explicit: false };
      }
    } catch { /* localhost and incomplete deployment metadata remain editable */ }
    return null;
  }
  async function read(href = globalThis.location?.href) {
    const inferred = defaults(href);
    if (inferred?.explicit || !href) return inferred;
    try {
      const url = new URL("repository.json", href);
      const response = await fetch(url.href, { cache: "no-store", credentials: "omit", redirect: "error" });
      if (!response.ok) return inferred;
      const value = await response.json();
      if (value.version !== 1 || !validRepo(value.repository) || typeof value.branch !== "string" || !value.branch || value.branch.length > 255) return inferred;
      if (inferred && value.repository.toLowerCase() !== inferred.repository.toLowerCase()) return inferred;
      return { repository: value.repository, branch: value.branch, explicit: false };
    } catch { return inferred; }
  }
  globalThis.IOSForgeHosting = Object.freeze({ defaults, read });
})();

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.IOSForgeRepositories = api;
})(globalThis, function () {
  "use strict";
  const upstream = "mango6i/iOSForge";
  const emptyBlob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
  async function discover({ token, preferred = "", scanAll = false, fetch: send = globalThis.fetch, signal } = {}) {
    if (!token) throw new Error("请先填写 GitHub Token。");
    async function request(path, { probe = false, raw = false } = {}) {
      for (let attempt = 0; ; attempt++) {
        let response;
        try {
          const timeout = globalThis.AbortSignal?.timeout?.(6000);
          const requestSignal = signal && timeout && globalThis.AbortSignal?.any ? AbortSignal.any([signal, timeout]) : signal || timeout;
          response = await send(`https://api.github.com${path}`, {
            method: probe ? "POST" : "GET", cache: "no-store", signal: requestSignal,
            headers: { Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", ...(probe ? { "Content-Type": "application/json" } : {}) },
            // A fixed empty Git object tests Contents write access. No source,
            // branch, file, workflow or repository setting is changed by detection.
            ...(probe ? { body: '{"content":"","encoding":"utf-8"}' } : {}),
          });
        } catch (cause) {
          if (!probe && attempt < 1 && !signal?.aborted && !["TimeoutError", "AbortError"].includes(cause.name)) continue;
          const error = new Error("网络暂时无法完成仓库检测，请重试；不会自动改用另一个仓库。"); error.network = true; throw error;
        }
        if (response.status === 401) throw new Error("Token 未通过 GitHub 验证，请检查是否复制完整、失效或已撤销。");
        if ([403, 404].includes(response.status)) return null;
        if (!response.ok) throw new Error(`GitHub 仓库检测失败（${response.status}），请稍后重试。`);
        return response.json();
      }
    }
    const [user, firstPage] = await Promise.all([request("/user"), request("/user/repos?affiliation=owner&visibility=all&per_page=100&sort=updated&page=1")]);
    if (!Number.isSafeInteger(user?.id) || !user.login) throw new Error("无法确认 Token 所属账号，请检查授权。");
    const listed = [];
    for (let page = 1; page <= 10; page++) {
      const batch = page === 1 ? firstPage : await request(`/user/repos?affiliation=owner&visibility=all&per_page=100&sort=updated&page=${page}`);
      if (!Array.isArray(batch)) throw new Error("无法读取 Token 的仓库列表，请手动填写仓库并检查。");
      listed.push(...batch);
      if (batch.length < 100) break;
      if (page === 10) throw new Error("仓库过多，已停止自动选择，请手动填写目标仓库并检查。");
    }
    const owned = [...new Map(listed.filter(repo => Number.isSafeInteger(repo.id) && repo.owner?.id === user.id && repo.owner.type === "User"
      && repo.owner.login?.toLowerCase() === user.login.toLowerCase() && typeof repo.private === "boolean"
      && repo.permissions?.push === true && !repo.archived && !repo.disabled
      && /^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo.full_name || "")).map(repo => [repo.id, repo])).values()];
    const repositories = [], failures = [];
    const priority = repo => repo.full_name.toLowerCase() === preferred.toLowerCase() ? 0 : /iosforge/i.test(repo.full_name) ? 1 : 2;
    owned.sort((a, b) => priority(a) - priority(b));
    async function inspect(repo, fast = false) {
      const base = `/repos/${repo.full_name.split("/").map(encodeURIComponent).join("/")}`;
      const markerRequest = request(`${base}/contents/.github/iosforge-release.json?ref=${encodeURIComponent(repo.default_branch || "main")}`, { raw: true });
      let marker, current, workflow;
      if (fast) [marker, current, workflow] = await Promise.all([markerRequest, request(base), request(`${base}/actions/workflows/build.yml`)]);
      else {
        marker = await markerRequest;
        if (marker?.version !== 1 || marker.upstream !== upstream || !marker.files?.[".github/workflows/build.yml"]) return null;
        [current, workflow] = await Promise.all([request(base), request(`${base}/actions/workflows/build.yml`)]);
      }
      if (marker?.version !== 1 || marker.upstream !== upstream || !marker.files?.[".github/workflows/build.yml"]) return null;
      if (!current || current.id !== repo.id || current.private !== repo.private || current.full_name?.toLowerCase() !== repo.full_name.toLowerCase()
        || current.owner?.id !== user.id || current.owner.type !== "User" || current.archived || current.disabled || current.permissions?.push !== true) return null;
      if (!Number.isSafeInteger(workflow?.id) || workflow.state !== "active") return null;
      const probe = await request(`${base}/git/blobs`, { probe: true });
      if (probe?.sha !== emptyBlob) return null;
      return { id: repo.id, full_name: repo.full_name, private: repo.private, default_branch: current.default_branch || repo.default_branch || "main",
        verification: { repository: current, workflow, marker, user: { id: user.id, login: user.login }, checkedAt: Date.now() } };
    }
    const preferredRepo = !scanAll && owned.find(repo => priority(repo) === 0);
    if (preferredRepo) {
      try {
        const selected = await inspect(preferredRepo, true);
        if (selected) return { user: { id: user.id, login: user.login }, repositories: [selected], incomplete: false, failures: [], moreAvailable: owned.length > 1 };
      } catch (error) {
        return { user: { id: user.id, login: user.login }, repositories: [], incomplete: true, failures: [{ repository: preferredRepo.full_name, message: error.message }] };
      }
    }
    let next = 0;
    async function worker() {
      while (next < owned.length) {
        const repo = owned[next++];
        try { const result = await inspect(repo); if (result) repositories.push(result); }
        catch (error) { if (signal?.aborted) throw error; failures.push({ repository: repo.full_name, message: error.message }); }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, owned.length) }, worker));
    repositories.sort((a, b) => Number(b.private) - Number(a.private) || a.full_name.localeCompare(b.full_name));
    return { user: { id: user.id, login: user.login }, repositories, incomplete: failures.length > 0, failures };
  }

  // The public release feed never sees the selected repository or its credentials.
  const updatesURL = "https://mango6i.github.io/iOSForge/updates.json";
  const updateWorkflow = ".github/workflows/upstream-sync.yml";
  function versionFiles(index, profile = index?.profile || "full") {
    const digest = /^[a-f0-9]{64}$/;
    if (index?.version !== 1 || index.upstream !== upstream || !["full", "build-only"].includes(profile)
        || !["full", "build-only"].includes(index.profile || "full")
        || !digest.test(index.files?.[".github/workflows/build.yml"]) || !digest.test(index.files?.[updateWorkflow])
        || Object.keys(index.documentation || {}).some(p => p !== "docs/private-build.md")) {
      throw new Error("无法识别 iOSForge 版本清单，请按更新说明核对安装情况。");
    }
    const result = Object.create(null);
    for (const [name, hash] of Object.entries({ ...index.files, ...index.documentation })) {
      if (!digest.test(hash) || !/^(?:\.github\/(?:actions|scripts|workflows)\/|iosforge\/|scripts\/|web\/|docs\/private-build\.md$|pyproject\.toml$)/.test(name)
          || name.includes("..") || name.includes("\\")) throw new Error("版本清单格式异常，已停止检查。");
      if (profile === "build-only" && (name.startsWith("web/") || name === ".github/workflows/pages.yml")) continue;
      result[name] = hash;
    }
    return result;
  }
  async function versionId(files) {
    const listing = Object.keys(files).sort().map(p => p + ":" + files[p] + "\n").join("");
    const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(listing));
    return Array.from(new Uint8Array(hash).subarray(0, 6), n => n.toString(16).padStart(2, "0")).join("");
  }
  function webFiles(files) {
    return Object.fromEntries(Object.entries(files).filter(([p]) => p.startsWith("web/")));
  }
  async function compareVersions(installed, release) {
    if (release.profile !== "full") throw new Error("无法确认主仓库的发布版本。");
    const current = installed ? versionFiles(installed) : {};
    const latest = versionFiles(release, installed?.profile || "full");
    if (!Object.keys(webFiles(release.files)).length) throw new Error("网页版本信息不完整。");
    const paths = new Set([...Object.keys(current), ...Object.keys(latest)]);
    const changed = installed ? [...paths].filter(p => current[p] !== latest[p]).sort() : [];
    const [from, to, web] = await Promise.all([versionId(current), versionId(latest), versionId(webFiles(release.files))]);
    return { from, to, web, changed };
  }
  // A local clone served directly from web/ has no Pages version stamp. Read only
  // fixed first-party files, never paths supplied by a remote release feed.
  async function localWebVersion(href, send = globalThis.fetch) {
    const base = new URL(href);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) || !["http:", "https:"].includes(base.protocol)) return null;
    const names = ["app.js", "build-logs.js", "favicon.svg", "guide.html", "guide.js", "host-context.js",
      "index.html", "source-upload.js", "styles.css", "vendor/fflate-0.8.2.js", "vendor/fflate-LICENSE.txt"];
    const entries = await Promise.all(names.map(async name => {
      const response = await send(new URL(name, base).href, { cache: "no-store", credentials: "omit",
        redirect: "error", referrerPolicy: "no-referrer", signal: globalThis.AbortSignal?.timeout?.(6000) });
      if (!response.ok) throw new Error("本地网页文件读取失败。");
      const text = (await response.text()).replace(/\r\n/g, "\n").replace(/\n+$/, "") + "\n";
      const data = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return ["web/" + name, Array.from(new Uint8Array(data), n => n.toString(16).padStart(2, "0")).join("")];
    }));
    return versionId(Object.fromEntries(entries));
  }
  async function publicRelease(send = globalThis.fetch) {
    const reply = await send(updatesURL, {
      credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      signal: globalThis.AbortSignal?.timeout?.(10000),
    });
    if (!reply.ok) throw new Error("主仓库的版本信息暂时无法读取。");
    const info = await reply.json();
    if (!/^[a-f0-9]{40}$/.test(info?.commit) || !Number.isFinite(Date.parse(info?.published_at))) {
      throw new Error("版本信息不完整，请稍后重新检查。");
    }
    return info;
  }

  async function dispatchUpdate(request, path, branch, active) {
    // GitHub does not dispatch disabled workflows. Restore manual-only mode even on errors.
    let enabled = false;
    try {
      if (!active) {
        try {
          await request(path + "/enable", { method: "PUT" });
          enabled = true;
        } catch (error) {
          // A lost response can still leave an hourly workflow running.
          enabled = !!error.uncertain;
          throw error;
        }
      }
      const result = await request(path + "/dispatches", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-GitHub-Api-Version": "2026-03-10" },
        body: JSON.stringify({ ref: branch }),
      });
      return Number.isSafeInteger(result?.workflow_run_id) ? result.workflow_run_id : null;
    } finally {
      if (enabled) {
        try { await request(path + "/disable", { method: "PUT" }); }
        catch { throw new Error("未能确认已恢复关闭自动更新，请打开同步记录核对工作流状态及本次任务，避免重复提交。"); }
      }
    }
  }
  return { discover, compareVersions, publicRelease, dispatchUpdate, localWebVersion };
});
