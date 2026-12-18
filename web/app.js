const $ = (selector) => document.querySelector(selector);
const form = $("#build-form");
const repoInput = $("#repo");
const branchInput = $("#branch");
const buildTypeInput = $("#build-type");
const tokenInput = $("#token");
const ipaFields = $("#ipa-fields");
const projectInput = $("#xcode-project");
const schemeInput = $("#xcode-scheme");
const bundleIdInput = $("#bundle-id");
const exportOptionsInput = $("#export-options");
const ipaSigningInput = $("#ipa-signing");
const submitButton = $("#submit-button");
const repoLink = $("#repo-link");
const actionsLink = $("#actions-link");
const statusBadge = $("#status-badge");
const statusCard = $("#status-card");
const statusTitle = $("#status-title");
const statusCopy = $("#status-copy");
const runMeta = $("#run-meta");
const artifactList = $("#artifact-list");
const artifacts = $("#artifacts");
const downloadMessage = $("#download-message");
const uploadConsentInput = $("#upload-consent");
const buildNotifyInput = $("#build-notify");
const uploadConsentRow = uploadConsentInput.closest(".upload-consent");
const uploadConsentMemory = $("#upload-consent-memory");
const uploadConsentDialog = $("#upload-consent-dialog");
const uploadConsentDialogDescription = $("#upload-consent-dialog-description");
const buildLogs = globalThis.IOSForgeLogs?.create({ onCleanupStatus: showCleanupRuntime });
const cleanupConfigPath = ".github/iosforge-cleanup.json";
const cleanupDefaults = Object.freeze({ version: 1, enabled: true, delete_failed_runs: true, success_retention_minutes: 60, notify_via_github: true, notify_cleanup: true });
const preferencesKey = "iosforge.preferences.v1";

const state = { token: "", repo: null, branch: "main", runId: null, busy: false, cleanupBusy: false, phase: "idle", artifacts: [], history: [], projects: [], cleanupSha: "" };
const selectedRuns = new Set();
let historyPage = 0, historyHasMore = false;
let selectedSource = null;
let sourceIdentification = null, identificationSequence = 0;
let pageLoaded = false, cleanupPreviewTimer = 0, cleanupPreviewSequence = 0;
let tokenDetectionTimer = 0, tokenDetectionSequence = 0, detectedRepositories = [];
const uploadMode = () => !!$('input[name="source_mode"][value="upload"]').checked;
const hints = {
  dylib: "使用 Theos 编译，输出独立动态库文件。",
  deb: "使用 Theos 编译，并打包为可安装的 Debian 插件包。",
  ipa: "使用 Xcode 编译应用，默认输出无需 Apple 证书的未签名 IPA。",
};

function clearUploadConsentError() {
  uploadConsentRow.classList.remove("is-invalid");
  uploadConsentInput.removeAttribute("aria-invalid");
}

function readPreferences() {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(preferencesKey) || "null");
    return value?.version === 1 && value.uploadConsent && value.cleanup ? value : { version: 1, uploadConsent: {}, cleanup: {} };
  } catch { return { version: 1, uploadConsent: {}, cleanup: {} }; }
}

function writePreferences(value) {
  try {
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(preferencesKey, JSON.stringify(value));
    return true;
  } catch { return false; }
}

function currentRepoKey() {
  const repo = parseRepo(repoInput.value);
  return repo ? `${repo.owner}/${repo.name}`.toLowerCase() : "";
}

function currentCleanupKey() {
  const repo = currentRepoKey();
  return repo ? `${repo}@${(branchInput.value.trim() || "main").toLowerCase()}` : "";
}

function rememberedUploadConsent() {
  const key = currentRepoKey();
  const record = key ? readPreferences().uploadConsent[key] : null;
  return ["private", "public"].includes(record?.visibility) && Number.isSafeInteger(record.repositoryId)
    && (record.visibility === "private" || record.policy === "visibility-confirmed-v2") ? record : null;
}

function updateUploadConsentMemory() {
  const record = rememberedUploadConsent();
  uploadConsentInput.checked = !!record;
  uploadConsentMemory.hidden = !record;
  if (record) uploadConsentMemory.querySelector("span").textContent = `已为 ${currentRepoKey()} 记住，下次自动确认`;
  clearUploadConsentError();
}

function rememberUploadConsent(visibility, repositoryId) {
  const key = currentRepoKey();
  if (!key || !["private", "public"].includes(visibility) || !Number.isSafeInteger(repositoryId)) {
    uploadConsentInput.checked = true; uploadConsentMemory.hidden = true; clearUploadConsentError();
    return;
  }
  const preferences = readPreferences();
  preferences.uploadConsent[key] = { rememberedAt: Date.now(), visibility, repositoryId, policy: "visibility-confirmed-v2" };
  if (writePreferences(preferences)) updateUploadConsentMemory();
  else { uploadConsentInput.checked = true; uploadConsentMemory.hidden = true; clearUploadConsentError(); }
}

function forgetUploadConsent() {
  const key = currentRepoKey();
  if (key) {
    const preferences = readPreferences();
    delete preferences.uploadConsent[key];
    writePreferences(preferences);
  }
  uploadConsentInput.checked = false;
  uploadConsentMemory.hidden = true;
  clearUploadConsentError();
}

function resetUploadConsent() {
  updateUploadConsentMemory();
  clearUploadConsentError();
}

function privateTargetKey() {
  const location = globalThis.location;
  return location ? `${location.origin}${location.pathname.replace(/[^/]*$/, "")}` : "local-workspace";
}

function rememberPrivateTarget(repository) {
  const preferences = readPreferences();
  preferences.privateTargets ||= {};
  preferences.privateTargets[privateTargetKey()] = { repository: repository.full_name, repositoryId: repository.id, branch: state.branch };
  writePreferences(preferences);
}

function applyHostingIdentity(identity) {
  const saved = readPreferences().privateTargets?.[privateTargetKey()];
  const target = identity?.explicit ? identity : Number.isSafeInteger(saved?.repositoryId) ? saved : null;
  // Hosting identity describes the public website, never an upload destination.
  if (target && parseRepo(target.repository)) {
    repoInput.value = target.repository;
    branchInput.value = target.branch || "main";
  }
  $("#workspace-status").textContent = repoInput.value
    ? "请粘贴 Token 并检查当前构建仓库，确认显示的公开或私有范围。Token 仅用于当前页面。"
    : "粘贴 Token 后自动检测对应构建仓库；公开与私有（隐藏）会明确显示，所有操作使用当前目标。";
  updateDestination(); updateLinks(); resetCleanupSettings();
}

function showUploadConsentDialog(message) {
  uploadConsentDialogDescription.textContent = message;
  if (typeof uploadConsentDialog.showModal === "function") {
    if (!uploadConsentDialog.open) uploadConsentDialog.showModal();
    $("#close-upload-consent-dialog").focus();
  } else {
    window.alert?.(message);
  }
}

function requireUploadConsent(message = "请先勾选“确认提交”后再上传。未确认前不会上传任何源码。") {
  if (uploadConsentInput.checked) {
    clearUploadConsentError();
    return true;
  }
  uploadConsentRow.classList.add("is-invalid");
  uploadConsentInput.setAttribute("aria-invalid", "true");
  uploadConsentInput.focus?.();
  showUploadConsentDialog(message);
  return false;
}

$("#close-upload-consent-dialog").addEventListener("click", () => uploadConsentDialog.close());

function parseRepo(value) {
  const clean = value.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\/$/, "").replace(/\.git$/, "");
  const match = clean.match(/^([a-z0-9](?:[a-z0-9-]{0,38}))\/([a-z0-9_.-]+)$/i);
  return match && ![".", ".."].includes(match[2]) ? { owner: match[1], name: match[2] } : null;
}

function repoBase(repo = state.repo) {
  return `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
}

function encodePath(path) {
  return String(path).split("/").map(segment => encodeURIComponent(segment)).join("/");
}

async function githubOnce(path, options = {}) {
  if(state.closed || !state.token)throw new Error("当前页面会话已结束或 Token 已清空，操作已停止；请重新填写 Token 并检查仓库。若离开过工作台，请重新选择源码。这不代表令牌已到期。");
  if (options.method && options.method.toUpperCase() !== "GET") {
    const match = /^\/repos\/([^/]+)\/([^/?]+)\//.exec(path);
    const expected = state.repo && `${state.repo.owner}/${state.repo.name}`;
    const base = match && `/repos/${match[1]}/${match[2]}`;
    if (!base || !expected || `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`.toLowerCase() !== expected.toLowerCase()) throw new Error("写入目标与当前构建仓库不一致，已停止操作。");
    const token = state.token, branch = state.branch, repositoryId = state.workspace?.id;
    const expectedPrivate = state.workspace?.private;
    if (!Number.isSafeInteger(repositoryId) || typeof expectedPrivate !== "boolean") throw new Error("请先核验当前仓库及公开范围，再执行写入。");
    // Recheck immediately before each write, including blobs uploaded in parallel.
    // A visibility change or a failed read must never fall back to public upload.
    const repository = await githubOnce(base);
    if ((path.startsWith(base + "/actions/workflows/upstream-sync.yml/") || path === base + "/contents/.github/iosforge-updates.json")
        && (repository.default_branch !== branch || expected.toLowerCase() === "mango6i/iosforge")) {
      throw new Error("同步只能在副本的默认分支上操作，请重新检查仓库。");
    }
    if (repository.private !== expectedPrivate || repository.full_name?.toLowerCase() !== expected.toLowerCase() || !Number.isSafeInteger(repository.id)
      || repository.owner?.type !== "User" || repository.owner?.login?.toLowerCase() !== state.repo?.owner.toLowerCase()
      || repository.archived || repository.disabled || repository.permissions?.push === false
      || repositoryId !== repository.id) throw new Error("仓库、公开范围或写入权限已变化，已停止操作。请重新检查并确认当前目标，不会自动改用其他仓库。");
    if (state.closed || state.token !== token || state.branch !== branch || `${state.repo?.owner}/${state.repo?.name}` !== expected) throw new Error("页面会话或仓库发生变化，已停止写入，请重新检查。");
  }
  const readOnly = !options.method || options.method.toUpperCase() === "GET";
  const timeout = readOnly ? 10000 : path.endsWith("/dispatches") ? 30000 : 0;
  const signal = options.signal || (timeout ? globalThis.AbortSignal?.timeout?.(timeout) : undefined);
  let response;
  try {
    response = await fetch(`https://api.github.com${path}`, {
      ...options, signal, cache: "no-store",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${state.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options.headers || {}),
      },
    });
    if (response.ok) return response.status === 204 ? null : await response.json();
  } catch (cause) {
    const error = new Error(response
      ? "GitHub 的响应未能完整读取，请检查网络后核对结果。"
      : "与 GitHub 的网络连接中断或被拦截，请检查网络／代理后重试。");
    error.network = true;
    error.timeout = ["TimeoutError", "AbortError"].includes(cause.name);
    error.uncertain = !readOnly;
    throw error;
  }
  const messages = {
    401: "访问令牌无效或已过期，请检查 GitHub Token。",
    403: "GitHub 拒绝了请求。请检查令牌的 Actions 读写权限、上传所需的 Contents 读写权限，以及 API 额度。",
    404: "找不到仓库或编译流程，请检查仓库名称、build.yml 和令牌的仓库授权。",
    422: "GitHub 未接受请求，请检查分支、文件冲突、分支保护和工作流参数。",
    429: "请求过于频繁，请稍后再试。",
  };
  const status = response.status;
  const retryAfter = response.headers?.get("retry-after")?.trim();
  const delay = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  const limited = [403, 429].includes(status) && Number.isFinite(delay);
  const message = limited ? `GitHub 暂时限制请求，请在 ${Math.max(1, Math.ceil(delay / 1000))} 秒后重试。` : messages[status];
  const error = new Error(message || `GitHub 请求失败（${status}），请稍后重试。`);
  error.status = status;
  error.retryAfter = Number.isFinite(delay) ? Math.max(0, delay) : 0;
  error.transient = limited || [408, 500, 502, 503, 504].includes(status);
  error.uncertain = !readOnly && (status === 408 || status >= 500);
  throw error;
}
async function github(path, options = {}) {
  const readOnly = !options.method || options.method.toUpperCase() === "GET";
  const { token, branch, repo } = state;
  for (let attempt = 0; ; attempt++) {
    try { return await githubOnce(path, options); }
    catch (error) {
      // Never retry workflow dispatch, commits, deletes or branch updates here.
      // Their result may be uncertain and a repeated request could duplicate work.
      if (!readOnly || !(error.network || error.transient) || error.timeout || error.retryAfter > 8000 || attempt >= 2) throw error;
      const delay = Math.max(error.retryAfter || 0, 800 * (attempt + 1));
      await new Promise(resolve => setTimeout(resolve, delay));
      if (state.closed || state.token !== token || state.branch !== branch
          || state.repo?.owner !== repo?.owner || state.repo?.name !== repo?.name) throw error;
    }
  }
}

function utf8Base64(value) {
  const bytes = new TextEncoder().encode(value);
  let raw = "";
  for (let index = 0; index < bytes.length; index += 8192) raw += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return btoa(raw);
}

function decodeGitHubText(value) {
  const raw = atob(String(value || "").replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(raw, character => character.charCodeAt(0)));
}

function setCleanupState(kind, label, message) {
  const badge = $("#cleanup-state");
  badge.textContent = label;
  badge.dataset.kind = kind || "";
  const launch = $("#cleanup-launch-state");
  if (launch) { launch.textContent = label; launch.dataset.kind = kind || ""; }
  const feedback = $("#cleanup-feedback-label");
  if (feedback) { feedback.textContent = kind === "error" ? `${label}，点击查看原因` : "后台规则说明与保存结果"; feedback.dataset.kind = kind || ""; }
  if (message !== undefined) $("#cleanup-message").textContent = message;
}

function showCleanupRuntime(runtime) {
  const repo = parseRepo(repoInput.value);
  if (!repo || runtime.base !== repoBase(repo) || runtime.branch !== (branchInput.value.trim() || "main") || state.cleanupBusy) return;
  const label = $("#cleanup-runtime");
  if (runtime.error) { label.textContent = "后台：状态暂时无法读取"; return; }
  label.textContent = !runtime.enabled ? "后台：已停用"
    : runtime.pending ? "后台：正在检查"
    : runtime.retry ? "后台：上次检查失败，保存规则可重新检查"
    : runtime.cleaned && runtime.workflowState.startsWith("disabled") ? "后台：清理完成，等待新构建"
    : runtime.workflowState.startsWith("disabled") ? "后台：已停止，等待新构建"
    : "后台：定时检查已开启";
  if (runtime.entries?.length) reconcileCleanup(runtime.entries);
}

function cleanupMinutesFromControls() {
  const unit = cleanupUnitValue();
  if (unit === "immediate") return 0;
  const input = $("#cleanup-value").value.trim();
  const value = Number(input);
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error("成功任务保留时间必须是大于 0 的整数。");
  }
  const multiplier = { minute: 1, hour: 60, day: 1440 }[unit];
  const minutes = value * multiplier;
  if (!Number.isSafeInteger(minutes) || minutes > 525600) throw new Error("成功任务最长可保留 365 天。");
  return minutes;
}

function cleanupUnitValue() {
  return $('input[name="cleanup-unit"]:checked')?.value || "hour";
}

function setCleanupUnit(value) {
  const input = $(`input[name="cleanup-unit"][value="${value}"]`) || $('input[name="cleanup-unit"][value="hour"]');
  document.querySelectorAll('input[name="cleanup-unit"]').forEach(option => {
    const selected = option === input;
    option.checked = selected;
    option.toggleAttribute("checked", selected);
  });
}

function cleanupRetentionLabel(minutes) {
  if (minutes === 0) return "立即";
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  return `${minutes} 分钟`;
}

function cleanupConfig(value) {
  const config = { ...cleanupDefaults };
  if (value && typeof value === "object") {
    config.enabled = value.enabled === true;
    config.delete_failed_runs = value.delete_failed_runs === true;
    config.notify_via_github = value.notify_via_github === true;
    config.notify_cleanup = value.notify_cleanup === undefined ? config.notify_via_github : value.notify_cleanup === true;
    const minutes = Number.isSafeInteger(value.success_retention_minutes) ? value.success_retention_minutes
      : Number.isSafeInteger(value.success_retention_days) ? value.success_retention_days * 1440 : 60;
    config.success_retention_minutes = Math.min(525600, Math.max(0, minutes));
  }
  return config;
}

function cleanupNotificationSummary(config) {
  const build = config.notify_via_github ? "构建结果通知已开启" : "构建结果通知已关闭";
  const cleanup = config.notify_cleanup ? "清理完成通知已开启" : "清理完成通知已关闭";
  return build + "，" + cleanup + "。仅实际删除构建记录、源码或产物时发送清理通知。邮件由 GitHub 按账户设置投递。";
}

function cachedCleanupConfig() {
  const key = currentCleanupKey();
  const record = key ? readPreferences().cleanup[key] : null;
  return record?.config ? cleanupConfig(record.config) : null;
}

function rememberCleanupConfig(config, sha = "") {
  const key = currentCleanupKey();
  if (!key) return;
  const preferences = readPreferences();
  preferences.cleanup[key] = { config: cleanupConfig(config), sha: sha || "", savedAt: Date.now() };
  writePreferences(preferences);
}

function forgetCleanupConfig() {
  const key = currentCleanupKey();
  if (!key) return;
  const preferences = readPreferences();
  delete preferences.cleanup[key];
  writePreferences(preferences);
}

function showCleanupConfig(value) {
  const config = cleanupConfig(value);
  $("#cleanup-enabled").checked = config.enabled;
  $("#cleanup-failed").checked = config.delete_failed_runs;
  $("#cleanup-notify").checked = config.notify_via_github;
  $("#cleanup-notify-done").checked = config.notify_cleanup;
  const minutes = config.success_retention_minutes;
  if (minutes === 0) { setCleanupUnit("immediate"); $("#cleanup-value").value = "1"; }
  else if (minutes % 1440 === 0) { setCleanupUnit("day"); $("#cleanup-value").value = String(minutes / 1440); }
  else if (minutes % 60 === 0) { setCleanupUnit("hour"); $("#cleanup-value").value = String(minutes / 60); }
  else { setCleanupUnit("minute"); $("#cleanup-value").value = String(minutes); }
  updateCleanupControls();
  return config;
}

function resetCleanupSettings(message = "独立于上传和编译，可随时设置。填写仓库与有效 Token 后保存一次即可后台运行。") {
  state.cleanupSha = "";
  $("#cleanup-runtime").textContent = "后台：状态待核对";
  const cached = cachedCleanupConfig();
  if (cached) {
    showCleanupConfig(cached);
    setCleanupState(cached.enabled ? "success" : "", cached.enabled ? "已启用" : "已停用", `已恢复此仓库上次成功保存的设置。后台规则保存在 GitHub 仓库中，刷新页面不会停用；检查仓库后可核对最新配置。成功任务保留 ${cleanupRetentionLabel(cached.success_retention_minutes)}。`);
    return;
  }
  showCleanupConfig(cleanupDefaults);
  setCleanupState("", "未读取", message);
}

function updateCleanupControls() {
  const locked = state.cleanupBusy;
  state.updates?.lock();
  $("#cleanup-settings").querySelectorAll("input, button").forEach(control => { control.disabled = locked; });
  if (!locked && cleanupUnitValue() === "immediate") $("#cleanup-value").disabled = true;
  try { $("#cleanup-retention-label").textContent = `成功任务保留：${cleanupRetentionLabel(cleanupMinutesFromControls())}`; }
  catch { $("#cleanup-retention-label").textContent = "成功任务保留"; }
}

async function loadCleanupSettings() {
  const sequence = ++cleanupPreviewSequence;
  const scope = currentCleanupKey(), token = state.token;
  const current = () => sequence === cleanupPreviewSequence && !state.cleanupBusy && !state.closed && state.token === token && currentCleanupKey() === scope;
  if (state.cleanupBusy) return;
  setCleanupState("", "读取中", "正在读取仓库中的后台清理设置…");
  try {
    const item = await github(`${repoBase()}/contents/${encodePath(cleanupConfigPath)}?ref=${encodeURIComponent(state.branch)}`);
    if (!current()) return;
    const config = showCleanupConfig(JSON.parse(decodeGitHubText(item.content)));
    state.cleanupSha = item.sha || "";
    rememberCleanupConfig(config, state.cleanupSha);
    setCleanupState(config.enabled ? "success" : "", config.enabled ? "已启用" : "已停用", `独立后台规则已读取。没有任务时保持空闲；检测到新构建后自动执行。失败任务${config.delete_failed_runs ? "完成后立即清理" : "保留"}；成功任务保留 ${cleanupRetentionLabel(config.success_retention_minutes)}。${cleanupNotificationSummary(config)}`);
  } catch (error) {
    if (!current()) return;
    if (error?.status !== 404) throw error;
    state.cleanupSha = "";
    forgetCleanupConfig();
    const config = showCleanupConfig(cleanupDefaults);
    setCleanupState("", "未保存", `仓库还没有清理设置；当前表单默认成功任务保留 ${cleanupRetentionLabel(config.success_retention_minutes)}。点击保存后启用。`);
  }
}

async function loadPublicCleanupSettings() {
  // A delayed host lookup or repository edit can finish after the authenticated
  // read. Anonymous previews must never supersede a private workspace.
  if (state.closed || state.cleanupBusy || tokenInput.value.trim()) return;
  const repo = parseRepo(repoInput.value), branch = branchInput.value.trim() || "main";
  if (!repo) return;
  buildLogs?.connect?.({ base: repoBase(repo), repoName: `${repo.owner}/${repo.name}`, branch, token: "" });
  const key = currentCleanupKey(), sequence = ++cleanupPreviewSequence;
  const current = () => sequence === cleanupPreviewSequence && !state.closed && !state.cleanupBusy
    && !tokenInput.value.trim() && key === currentCleanupKey();
  if (!cachedCleanupConfig()) setCleanupState("", "读取中", "正在自动读取公开仓库中的后台清理设置…");
  try {
    const url = `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/contents/${encodePath(cleanupConfigPath)}?ref=${encodeURIComponent(branch)}`;
    const response = await fetch(url, { cache: "no-store", headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } });
    if (!response.ok) {
      if (current() && !cachedCleanupConfig()) resetCleanupSettings("公开配置暂时无法自动读取。私有仓库请填写 Token 后点“检查我的仓库”核对。");
      return;
    }
    const item = await response.json();
    if (!current()) return;
    const config = showCleanupConfig(JSON.parse(decodeGitHubText(item.content)));
    state.cleanupSha = item.sha || "";
    rememberCleanupConfig(config, state.cleanupSha);
    setCleanupState(config.enabled ? "success" : "", config.enabled ? "规则已启用" : "已停用", `已自动读取仓库中的真实设置。没有待管理构建时定时器会停止；下一次构建会自动开启并检查。失败任务${config.delete_failed_runs ? "完成后立即清理" : "保留"}；成功任务保留 ${cleanupRetentionLabel(config.success_retention_minutes)}。${cleanupNotificationSummary(config)}`);
  } catch {
    if (current() && !cachedCleanupConfig()) resetCleanupSettings("网络暂时无法读取公开配置。可稍后刷新，或填写 Token 后点“检查我的仓库”核对。");
  }
}

function schedulePublicCleanupSettings() {
  if (!pageLoaded) return;
  clearTimeout(cleanupPreviewTimer);
  cleanupPreviewTimer = setTimeout(loadPublicCleanupSettings, 350);
}

function invalidateWorkspace() {
  clearTimeout(cleanupPreviewTimer);
  cleanupPreviewSequence++;
  state.workspace = null;
  state.updates?.reset();
  const hadBuildView = state.runId || state.artifacts.length;
  state.runId = null;
  state.artifacts = [];
  artifacts.replaceChildren();
  artifactList.hidden = true;
  runMeta.hidden = true;
  downloadMessage.hidden = true;
  if (hadBuildView && !state.closed) setStatus("idle", "待命", "请核对当前仓库与分支", "核对后可从任务记录重新打开构建。");
  const visibility = $("#repository-visibility");
  if (visibility) { visibility.textContent = "未检测"; visibility.dataset.visibility = "unknown"; }
  $("#workspace-status").textContent = "尚未核对账号和仓库。填写自己的仓库与 Token 后，点击“检查我的仓库”。";
  $("#workspace-status").dataset.visibility = "unknown";
  $("#public-upload-warning").hidden = true;
  resetProjects("仓库信息变化后，请重新读取项目。");
  resetCleanupSettings("仓库信息已变化；规则仍可独立调整，保存时只同步到当前仓库，不检查是否已上传源码。");
}

const workspaceCacheMs = 60 * 1000;

async function verifyWorkspace({ upload = false, fresh = false, requireBuild = true, detected = null } = {}) {
  if (state.closed || !state.token) throw new Error("页面会话已结束，请重新填写 Token。");
  const cached = state.workspace;
  if (!fresh && typeof cached?.private === "boolean" && (!requireBuild || cached.buildReady) && historyMatchesInputs() && Date.now() - cached.checkedAt < workspaceCacheMs) {
    if (upload && !requireUploadConsent()) throw new Error("请先阅读上传说明，并勾选唯一的“确认提交”选项。");
    return cached.repository;
  }
  const base = repoBase(), previous = state.workspace, { token, branch } = state;
  const proof = detected && Date.now() - detected.checkedAt >= 0 && Date.now() - detected.checkedAt < 10000 ? detected : null;
  const [user, repository, workflow] = await Promise.all([
    proof ? proof.user : github("/user"),
    proof ? proof.repository : github(base),
    !requireBuild ? null : proof ? proof.workflow : github(`${base}/actions/workflows/build.yml`),
  ]);
  if (state.closed || !historyMatchesInputs() || repoBase() !== base || state.token !== token || state.branch !== branch) {
    throw new Error("账号、仓库或分支输入已变化，请重新检查。");
  }
  if (!Number.isSafeInteger(user.id) || !user.login || repository.owner?.id !== user.id || repository.owner?.type !== "User" || repository.owner.login.toLowerCase() !== user.login.toLowerCase()) {
    invalidateWorkspace();
    throw new Error("只能使用当前 Token 所属用户自己名下的个人仓库，不能使用网站作者、其他用户或组织的仓库。请填写你自己的用户名/仓库名。");
  }
  if (!Number.isSafeInteger(repository.id) || repository.full_name?.toLowerCase() !== `${state.repo.owner}/${state.repo.name}`.toLowerCase() || typeof repository.private !== "boolean") {
    invalidateWorkspace(); throw new Error("无法确认目标仓库或可见性，已停止操作。");
  }
  if (repository.archived || repository.disabled || repository.permissions?.push === false) throw new Error("这个仓库已归档、停用或不可写，请选择可用的个人仓库。");
  if (requireBuild && (!Number.isSafeInteger(workflow?.id) || workflow.state !== "active")) throw new Error("编译工作流尚未安装或未启用。请按指南导入纯净初始化包，并在自己的仓库 Actions 中启用工作流。");
  if (state.closed || !historyMatchesInputs()) throw new Error("页面会话已变化，已停止操作。");
  const remembered = rememberedUploadConsent();
  const visibility = repository.private ? "private" : "public";
  const rememberedChanged = remembered && ((remembered.visibility !== "unknown" && remembered.visibility !== visibility) || (remembered.repositoryId && remembered.repositoryId !== repository.id));
  if (rememberedChanged || (previous && (previous.id !== repository.id || previous.private !== repository.private))) forgetUploadConsent();
  else if (uploadConsentInput.checked) rememberUploadConsent(visibility, repository.id);
  state.workspace = { id: repository.id, private: repository.private, login: user.login, repository, buildReady: !!workflow, checkedAt: Date.now() };
  state.updates?.attach(repository, proof?.marker);
  if (repository.private) rememberPrivateTarget(repository);
  $("#workspace-status").dataset.visibility = repository.private ? "private" : "public";
  $("#workspace-status").textContent = `已核对 ${user.login} · ${repository.full_name} · ${repository.private ? "Private 私有（隐藏）" : "Public 公开"} · ${workflow ? "编译工作流已启用" : "仓库身份已确认"}。源码、日志、清理与产物均使用这个仓库。`;
  $("#workspace-status").title = "Token 不会改变仓库可见性。操作始终使用当前目标，写入前重新核对公开范围，不会自动换库。";
  const visibilityBadge = $("#repository-visibility");
  if (visibilityBadge) { visibilityBadge.textContent = repository.private ? "私有（隐藏）" : "公开"; visibilityBadge.dataset.visibility = visibility; }
  const consentCopy = $("#upload-consent-copy");
  if (consentCopy) consentCopy.textContent = repository.private ? "确认提交到当前私有（隐藏）仓库，源码不含密码、Token 或证书密钥。" : "确认公开提交到当前仓库，源码和产物所有人可见；源码不含密码、Token 或证书密钥。";
  $("#public-upload-warning").hidden = repository.private;
  updateLinks();
  buildLogs?.connect?.({ base, repoName: repository.full_name, branch: state.branch, token: state.token });
  if (upload && !requireUploadConsent("仓库信息发生变化，请重新阅读风险说明并勾选“确认提交”后再上传。")) throw new Error("仓库信息发生变化，请重新阅读风险说明并勾选唯一的“确认提交”选项。");
  return repository;
}

function updatePipeline(phase) {
  const stages = {
    idle: ["等待", "等待", "等待"],
    dispatch: ["提交中", "等待", "等待"],
    confirming: ["待核对", "等待", "等待"],
    tracking: ["已提交", "待核对", "等待"],
    queued: ["已提交", "排队中", "等待"],
    build: ["已提交", "编译中", "等待"],
    artifacts: ["已提交", "已完成", "读取中"],
    success: ["已提交", "已完成", "已就绪"],
    empty: ["已提交", "已完成", "无产物"],
    stopped: ["已提交", "已停止", "—"],
  };
  let values = stages[phase];
  if (!values) {
    values = state.runId ? ["已提交", "未完成", "—"] : ["未完成", "等待", "等待"];
  }
  document.querySelectorAll(".pipeline li").forEach((step, index) => {
    const value = values[index];
    step.querySelector(".pipeline-state").textContent = value;
    step.className = ["已提交", "已完成", "已就绪"].includes(value) ? "done"
      : ["提交中", "排队中", "编译中", "读取中", "待核对"].includes(value) ? "active"
      : value === "未完成" ? "failed" : "";
  });
}

function setStatus(kind, badge, title, copy, phase = kind) {
  buildLogs?.event(title, copy, kind);
  state.phase = phase;
  statusBadge.className = `status-badge ${kind}`;
  statusBadge.textContent = badge;
  statusCard.className = `status-card ${kind}-card`;
  statusTitle.textContent = title;
  statusCopy.textContent = copy;
  $("#status-panel").dataset.phase = phase;
  const symbol = kind === "success" ? "check" : kind === "error" ? "info" : phase === "queued" ? "clock" : "layers";
  $("#status-symbol").setAttribute("href", `#i-${symbol}`);
  updatePipeline(phase);
}

function setBusy(busy, label = "构建处理中…") {
  state.busy = busy;
  state.updates?.lock();
  submitButton.disabled = busy;
  $("#submit-label").textContent = busy ? label : uploadMode() ? "上传并编译" : "开始构建";
  form.setAttribute("aria-busy", String(busy));
  form.querySelectorAll("input, button, select").forEach((input) => { input.disabled = busy; });
  document.querySelectorAll("#history-list button, #refresh-history, #artifacts button").forEach(button => { button.disabled = busy; });
  updateHistoryControls();
  updateProjectControls();
  updateCleanupControls();
}

function updateLinks() {
  const repo = parseRepo(repoInput.value);
  const base = repo ? `https://github.com${repoBase(repo)}`.replace("/repos/", "/") : "https://github.com";
  actionsLink.hidden = !repo;
  if (!state.busy) actionsLink.href = `${base}/actions?query=branch%3A${encodeURIComponent(branchInput.value.trim() || "main")}`;
}

function updateIpaFields() {
  const ipa = buildTypeInput.value === "ipa";
  ipaFields.hidden = !ipa;
  projectInput.required = false;
  schemeInput.required = false;
  const signed = ipa && ipaSigningInput.value === "signed";
  $("#export-options-field").hidden = !signed;
  exportOptionsInput.required = signed;
  $("#signing-hint").textContent = signed
    ? "需要自行配置 Apple 证书与描述文件导入，并提供对应的导出配置。"
    : "输出未签名 IPA，无需 Apple 证书。普通设备需后续自签；巨魔需设备与系统兼容。";
  $("#build-hint").textContent = hints[buildTypeInput.value];
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function runUrl(runId) {
  return `https://github.com/${encodeURIComponent(state.repo.owner)}/${encodeURIComponent(state.repo.name)}/actions/runs/${encodeURIComponent(runId)}`;
}

function renderRun(run) {
  runMeta.hidden = false;
  runMeta.replaceChildren();
  const fields = [["工作流", run.name || "GitHub Actions"], ["分支", run.head_branch || state.branch], ["运行编号", `#${run.run_number}`], ["提交", (run.head_sha || "").slice(0, 8)]];
  fields.forEach(([label, value], index) => {
    const item = element("div", "meta-item");
    item.append(element("span", "", label));
    const content = element(index === 2 ? "a" : "strong", "", value);
    if (index === 2) {
      content.href = runUrl(run.id);
      content.target = "_blank";
      content.rel = "noreferrer";
    }
    item.append(content);
    runMeta.append(item);
  });
  actionsLink.href = runUrl(run.id);
}

function formatSize(bytes) {
  if (!bytes) return "大小未知";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function loadCurrentOutputs(run) {
  const base = repoBase(), { branch, token } = state;
  const request = path => github(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const ref = await request(`/git/ref/heads/${encodeURIComponent(branch)}`);
  const head = ref.object?.sha;
  if (!/^[0-9a-f]{40}$/i.test(head || "")) throw new Error("无法读取分支最新版本，请稍后重试。");
  let owned = null;
  if (run?.event === "workflow_dispatch" && Number.isSafeInteger(run.id)) {
    try {
      const item = await request(`/contents/.github/iosforge-runs/${run.id}.json?ref=${head}`);
      const manifest = JSON.parse(decodeGitHubText(item.content));
      if (manifest.run_id !== run.id || manifest.branch !== branch ||
          (manifest.repository && `/repos/${manifest.repository}`.toLowerCase() !== base.toLowerCase()) ||
          !Array.isArray(manifest.outputs)) throw new Error("构建产物记录的仓库或分支不匹配。");
      owned = new Map(manifest.outputs.map(output => [output?.path, output?.sha]));
      if (!owned.size) return { items: [], shared: false };
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
  const result = items => ({ items, shared: owned === null });
  const commit = await request(`/git/commits/${head}`);
  const rootTree = commit.tree?.sha;
  if (!/^[0-9a-f]{40}$/i.test(rootTree || "")) throw new Error("无法读取仓库文件树，请稍后重试。");
  const root = await request(`/git/trees/${rootTree}`);
  if (root.truncated || !Array.isArray(root.tree)) throw new Error("仓库文件树不完整，请稍后重试。");
  const sourcesRoot = root.tree?.find(item => item.path === "sources" && item.type === "tree" && item.mode === "040000");
  if (!sourcesRoot) return result([]);
  if (!/^[0-9a-f]{40}$/i.test(sourcesRoot.sha || "")) throw new Error("sources 目录信息不完整，请稍后重试。");
  const sources = await request(`/git/trees/${sourcesRoot.sha}`);
  if (sources.truncated || !Array.isArray(sources.tree)) throw new Error("源码目录信息不完整，请稍后重试。");
  const downloadRoot = sources.tree?.find(item => item.path === "Download" && item.type === "tree" && item.mode === "040000");
  if (!downloadRoot) return result([]);
  if (!/^[0-9a-f]{40}$/i.test(downloadRoot.sha || "")) throw new Error("sources/Download 目录信息不完整，请稍后重试。");
  const tree = await request(`/git/trees/${downloadRoot.sha}`);
  if (tree.truncated || !Array.isArray(tree.tree)) throw new Error("产物目录信息不完整，请稍后重试。");
  return result(tree.tree
    .filter(item => {
      const name = String(item.path || "");
      return item.type === "blob" && /^[0-9a-f]{40}$/i.test(item.sha || "") && !name.includes("/") && /\.(?:ipa|deb|dylib)$/i.test(name)
        && (!owned || owned.get(`sources/Download/${name}`) === item.sha);
    })
    .map(item => {
      const name = item.path;
      return { id: `sources/Download/${name}`, name, path: `sources/Download/${name}`, sha: item.sha, head, size_in_bytes: item.size, kind: name.split(".").at(-1).toUpperCase() };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN")));
}

function renderArtifacts(items) {
  state.artifacts = items;
  artifactList.hidden = false;
  artifacts.replaceChildren();
  if (!items.length) {
    artifacts.append(element("p", "artifact-empty", "当前没有可下载产物：可能已删除或未生成。可以重新编译生成。"));
    return;
  }
  items.forEach((artifact) => {
    const row = element("div", "artifact-row");
    const info = element("div");
    info.append(element("div", "artifact-name", artifact.name), element("div", "artifact-size", `${formatSize(artifact.size_in_bytes)} · ${artifact.kind}`));
    const button = element("button", "download-button", `下载 ${artifact.kind}`);
    button.type = "button";
    button.dataset.artifactId = String(artifact.id);
    button.dataset.artifactName = artifact.name;
    const remove = element("button", "delete-button", "删除");
    remove.type = "button";
    remove.dataset.deleteArtifactId = String(artifact.id);
    remove.setAttribute("aria-label", `删除仓库构建产物 ${artifact.name}`);
    const controls = element("div", "artifact-controls");
    controls.append(button, remove);
    row.append(info, controls);
    artifacts.append(row);
  });
}

function downloadArtifact(id) {
  const artifact = state.artifacts.find(item => String(item.id) === String(id));
  if (!historyMatchesInputs() || !state.runId || !artifact?.path || !/^[0-9a-f]{40}$/i.test(artifact.head)) throw new Error("仓库、分支或产物信息已变化，请重新打开本次构建。");
  const anchor = element("a");
  anchor.href = `https://github.com/${encodeURIComponent(state.repo.owner)}/${encodeURIComponent(state.repo.name)}/raw/${artifact.head}/${encodePath(artifact.path)}`;
  anchor.download = artifact.name;
  anchor.target = "_blank";
  anchor.rel = "noreferrer";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

function runsQuery() {
  return `${repoBase()}/actions/workflows/build.yml/runs?branch=${encodeURIComponent(state.branch)}&event=workflow_dispatch&per_page=100`;
}

async function savedBuildResults() {
  const base = repoBase(), branch = state.branch, token = state.token;
  let item;
  try { item = await github(`${base}/contents/.github/iosforge-cleanup-log.json?ref=${encodeURIComponent(branch)}`); }
  catch (error) { if (error.status === 404) return []; throw error; }
  if (state.closed || repoBase() !== base || state.branch !== branch || state.token !== token) return [];
  const journal = JSON.parse(decodeGitHubText(item.content));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (journal.version !== 1 || journal.date !== today || !Array.isArray(journal.build_results)) return [];
  const repository = `${state.repo.owner}/${state.repo.name}`.toLowerCase();
  return journal.build_results.slice(-20).filter(run => Number.isSafeInteger(run.id) && run.id > 0
    && run.repository?.toLowerCase() === repository && run.head_branch === branch
    && run.path === ".github/workflows/build.yml" && run.event === "workflow_dispatch"
    && run.status === "completed" && run.archived === true);
}

async function dispatchBuild(inputs) {
  try {
    const result = await github(`${repoBase()}/actions/workflows/build.yml/dispatches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: state.branch, inputs }),
    });
    if (Number.isSafeInteger(result?.workflow_run_id) && result.workflow_run_id > 0) {
      state.runId = result.workflow_run_id;
    }
    return true;
  } catch (error) {
    // Only a failed dispatch response is ambiguous. A failed visibility check sent no POST.
    if (!error.uncertain) throw error;
    return false;
  }
}

async function waitForRun({ confirming = false, archived = null } = {}) {
  const base = repoBase(), { branch, token, requestId } = state;
  const current = () => !state.closed && state.token === token && state.branch === branch
    && repoBase() === base && state.requestId === requestId;
  let missing = 0, interruptions = 0;
  for (let attempt = 0; attempt < 480; attempt += 1) {
    if (!current()) return;
    let run;
    try {
      if (archived) {
        const results = await savedBuildResults();
        run = results.find(item => item.id === archived.id && item.head_sha === archived.head_sha
          && (item.run_attempt || 1) === (archived.run_attempt || 1));
        if (!current()) return;
        if (!run) {
          setStatus("idle", "结果已变化", "当天结果已移除或更新", "请刷新全部记录后重新选择任务。", "idle");
          return;
        }
      } else if (state.runId) {
        run = await github(`${base}/actions/runs/${state.runId}`);
        if (run.id !== state.runId || (run.head_branch && run.head_branch !== branch)) {
          throw new Error("GitHub 返回的构建或分支与当前选择不一致，请刷新任务记录。");
        }
      } else {
        const data = await github(runsQuery());
        // Match this dispatch even if the local clock differs from GitHub's.
        run = (data.workflow_runs || []).find(item => Number.isSafeInteger(item.id) && item.id > 0
          && (!item.head_branch || item.head_branch === branch)
          && item.display_title?.trim().endsWith(` · ${requestId}`));
      }
      interruptions = 0;
    } catch (error) {
      if (!current()) return;
      if (error.network || error.transient) {
        if (++interruptions >= 3 || error.retryAfter > 8000) throw error;
        setStatus("running", "重新连接", "正在恢复构建状态", "连接暂时中断，稍后继续核对同一次构建。", confirming ? "confirming" : "tracking");
        await new Promise(resolve => setTimeout(resolve, Math.max(7500, error.retryAfter || 0)));
        continue;
      }
      if (error.status !== 404 || !state.runId) throw error;
    }
    if (!current()) return;
    if (!run) {
      const results = await savedBuildResults().catch(() => []);
      run = results.find(item => state.runId ? item.id === state.runId : item.request_id === requestId);
    }
    if (!current()) return;
    if (run) {
      missing = 0;
      confirming = false;
      state.runId = run.id;
      if (run.archived) {
        buildLogs?.showSavedResult(run);
        const succeeded = run.conclusion === "success", stopped = ["cancelled", "skipped", "neutral"].includes(run.conclusion);
        const result = succeeded ? "成功" : stopped ? "已停止" : run.conclusion === "timed_out" ? "超时" : "失败";
        runMeta.hidden = true;
        actionsLink.href = `https://github.com/${state.repo.owner}/${state.repo.name}/actions/workflows/build.yml`;
        setStatus(succeeded ? "success" : stopped ? "idle" : "error", `${result} · 已清理`,
          `这次构建${result}，原始任务已按规则清理`,
          "当天结果与错误摘要已显示在运行日志中；原始任务链接清理后会失效，私有仓库的原始页面还需要登录。", succeeded ? "success" : stopped ? "stopped" : "error");
        return;
      }
      renderRun(run);
      buildLogs?.update(run);
      if (run.status === "completed") {
        if (run.conclusion === "success") {
          setStatus("running", "整理中", "编译完成，正在获取产物", "正在读取本次构建的可下载文件。", "artifacts");
          try {
            const { items, shared } = await loadCurrentOutputs(run);
            if (!current()) return;
            renderArtifacts(items);
            const detail = shared
              ? "这个任务没有可核对的产物登记。下方如有文件，属于分支的共享成品目录。"
              : items.length ? "已核对本次构建记录和实际文件，可以直接下载。"
              : "本次构建没有可下载的产物，文件可能已清理或被新版本替换。";
            setStatus("success", "已完成", items.length && !shared ? "构建完成，作品已就绪" : "任务已完成", detail, items.length ? "success" : "empty");
          } catch (error) {
            if (!current()) return;
            setStatus("success", "已完成", "编译已完成", "sources/Download 中的产物列表暂时无法读取，请稍后刷新。", "empty");
          }
        } else if (["cancelled", "skipped", "neutral"].includes(run.conclusion)) {
          setStatus("idle", "已停止", "本次构建已停止", "任务已被取消或跳过，详细原因可在 GitHub 日志中查看。", "stopped");
        } else {
          setStatus("error", run.conclusion === "timed_out" ? "构建超时" : "构建失败", "这次构建失败", "请查看下方运行日志，可复制报错和上下文交给 AI 排查；原文尚未开放时可稍后刷新。", "error");
        }
        return;
      }
      if (run.status === "in_progress") {
        setStatus("running", "编译中", "正在云端编译", "macOS 构建环境正在处理你的源码。", "build");
      } else {
        setStatus("running", "排队中", "等待构建环境", "任务已经提交，GitHub 正在安排运行。", "queued");
      }
    } else if (++missing >= (confirming ? 8 : 24)) {
      const detail = confirming ? "GitHub 可能已创建构建任务。" : "暂未找到匹配记录。";
      const reference = state.runId ? `任务 ID ${state.runId}` : `请求编号 ${requestId}`;
      setStatus("idle", "状态待核对", "尚未关联到本次构建任务", `${detail}请刷新任务记录核对${reference}，避免重复提交。`, confirming ? "confirming" : "tracking");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 7500));
  }
  if (current()) setStatus("idle", "查看日志", "自动刷新已暂停", "任务可能仍在运行，请在 GitHub 查看最新状态。", "tracking");
}

submitButton.addEventListener("click", (event) => {
  if (state.busy || !uploadMode() || uploadConsentInput.checked) return;
  event.preventDefault();
  requireUploadConsent();
  setStatus("error", "需要确认", "请确认源码提交位置", "请先勾选红色的上传确认项；确认前不会上传任何源码。");
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.busy) return;
  const repo = parseRepo(repoInput.value);
  const branch = branchInput.value.trim() || "main";
  const token = tokenInput.value.trim();
  if (!repo) return setStatus("error", "检查输入", "请填写你自己的仓库", "格式是你的用户名/仓库名。私密源码请先建立自己的 Private 私有仓库，参见使用指南。");
  if (uploadMode() && !requireUploadConsent()) return setStatus("error", "需要确认", "请确认源码提交位置", "公开仓库中的源码所有人可见。请先阅读并勾选上传确认。");
  if (!token) return setStatus("error", "需要令牌", "请填写 GitHub Token", "令牌需要拥有目标仓库的 Actions 写入权限。");
  let sourceDirectory = $("#source-directory").value.trim();
  if (uploadMode()) {
    if (!selectedSource) return setStatus("error", "选择源码", "请先选择 ZIP 或文件夹", "选择完整工程，检查文件清单后再上传。");
    try { sourceDirectory = IOSForgeUpload.destination($("#upload-project").value.trim()); } catch (error) { return setStatus("error", "检查名称", "项目名称不正确", error.message); }
  }
  if (buildTypeInput.value === "ipa" && ipaSigningInput.value === "signed" && !exportOptionsInput.value.trim()) {
    return setStatus("error", "检查输入", "请填写导出配置", "证书导出模式需要 ExportOptions.plist 的真实路径；无证书模式不需要。");
  }
  const bundleId = buildTypeInput.value === "ipa" ? bundleIdInput.value.trim() : "";
  if (bundleId && (bundleId.length > 255 || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/.test(bundleId))) {
    bundleIdInput.focus();
    return setStatus("error", "检查包名", "包名格式不正确", "请填写 com.example.myapp 这样的 Bundle ID，仅使用英文字母、数字、短横线和点；留空沿用工程默认包名。");
  }

  state.token = token;
  state.closed = false;
  state.repo = repo;
  state.branch = branch;
  state.runId = null;
  state.artifacts = [];
  artifacts.replaceChildren();
  artifactList.hidden = true;
  runMeta.hidden = true;
  downloadMessage.hidden = true;
  updateLinks();

  state.requestId = Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, "0")).join("");
  const inputs = { build_type: buildTypeInput.value, request_id: state.requestId, notify_email: buildNotifyInput.checked ? "true" : "false" };
  buildLogs?.start({ base: repoBase(), repoName: `${repo.owner}/${repo.name}`, branch, token, source: sourceDirectory, buildType: buildTypeInput.value, signing: buildTypeInput.value === "ipa" ? ipaSigningInput.value : "不适用" });
  if (sourceDirectory) inputs.source_directory = sourceDirectory;
  if (buildTypeInput.value === "ipa") {
    inputs.xcode_project = projectInput.value.trim();
    inputs.xcode_scheme = schemeInput.value.trim();
    if (bundleId) inputs.bundle_id = bundleId;
    inputs.ipa_signing = ipaSigningInput.value;
    if (inputs.ipa_signing === "signed") inputs.export_options = exportOptionsInput.value.trim();
  }
  setBusy(true);
  setStatus("running", "提交中", "正在连接 GitHub", "准备启动本次构建。", "dispatch");
  let dispatched;
  let uploaded = false;
  try {
    await verifyWorkspace({ upload: uploadMode(), fresh: true });
    if (uploadMode()) {
      if(selectedSource.files.length>=2000 || selectedSource.files.some(file=>(file.size??file.bytes.length)>100*1024*1024)){
        try{const support=await github(`${repoBase()}/contents/iosforge/source_parts.py?ref=${encodeURIComponent(branch)}`);if(support.type!=="file")throw new Error("构建环境缺少大工程还原模块。");}
        catch(error){if(error.status!==404)throw error;throw new Error("目标仓库构建环境尚未升级，暂不支持 10 万文件与大文件还原。请先同步最新版 iOSForge 工具或导入最新初始化包，再重新上传。");}
      }
      setStatus("running", "上传中", "正在保存源码到 GitHub", "文件会作为一次提交保存；上传完成后自动编译。请保持网页打开。", "dispatch");
      $("#upload-progress-wrap").hidden = false;
      $("#upload-result").hidden = true;
      $("#upload-selection-status").textContent = "源码检查通过，正在上传…";
      const result = await IOSForgeUpload.publish({
        api: github, base: repoBase(), branch, repositoryId: state.workspace.id,
        name: $("#upload-project").value.trim(), files: selectedSource.files, replace: $("#upload-replace").checked,
        progress: (value, copy) => { $("#upload-progress").value = value; $("#upload-progress-text").textContent = copy; },
      });
      uploaded = true;
      $("#source-directory").value = result.directory;
      const saved = $("#upload-result");
      saved.replaceChildren(element("strong", "", "源码已保存 · "));
      const link = element("a", "", `${result.directory} ↗`);
      link.href = `https://github.com/${repo.owner}/${repo.name}/commit/${result.sha}`;
      link.target = "_blank"; link.rel = "noreferrer";
      saved.append(link); saved.hidden = false;
      $('input[name="source_mode"][value="repository"]').checked = true;
      $('input[name="source_mode"][value="upload"]').checked = false;
      selectedSource = null;
      $("#upload-preview").hidden = true;
      $("#upload-selection-status").textContent = "上次源码已保存。上传新版本时，请重新选择文件。";
      updateSourceMode();
    }
    dispatched = await dispatchBuild(inputs);
    if (state.closed) return;
    if (dispatched) {
      setStatus("running", "已提交", "构建请求已发送", "正在等待 GitHub 返回本次任务。", "queued");
    } else {
      setStatus("running", "核对中", "正在核对构建请求", "提交响应中断，正在按请求编号查找任务。请保持页面打开。", "confirming");
    }
    await waitForRun({ confirming: !dispatched });
  } catch (error) {
    if (state.closed) return;
    if (uploadMode() && !uploaded) {
      $("#upload-selection-status").textContent = "上传已停止，所选文件仍保留。";
      $("#upload-progress-wrap").hidden = true;
    }
    if (dispatched !== undefined) {
      const known = dispatched || state.runId;
      setStatus("idle", "状态待核对", known ? "构建状态暂时无法刷新" : "构建提交结果待确认",
        `${error.message}请刷新任务记录核对请求编号 ${inputs.request_id}，避免重复提交。`, known ? "tracking" : "confirming");
    } else {
      setStatus("error", "提交失败", uploaded ? "源码已保存，编译未能启动" : "暂时无法提交构建",
        `${uploaded ? "无需重新上传。核对任务记录后可再次点击开始构建。" : ""}${error.message || "请检查网络连接后重试。"}`, "error");
    }
  } finally {
    setBusy(false);
  }
});

form.querySelectorAll('input[name="build_type"]').forEach((input) => {
  input.addEventListener("change", () => {
    if (!input.checked) return;
    buildTypeInput.value = input.value;
    updateIpaFields();
  });
});
form.querySelectorAll('input[name="ipa_signing"]').forEach((input) => {
  input.addEventListener("change", () => {
    if (!input.checked) return;
    ipaSigningInput.value = input.value;
    updateIpaFields();
  });
});
$("#token-toggle").addEventListener("click", () => {
  const show = tokenInput.type === "password";
  tokenInput.type = show ? "text" : "password";
  $("#token-toggle").setAttribute("aria-pressed", String(show));
  $("#token-toggle").setAttribute("aria-label", show ? "隐藏访问令牌" : "显示访问令牌");
});
repoInput.addEventListener("input", updateLinks);
branchInput.addEventListener("input", updateLinks);
artifacts.addEventListener("click", (event) => {
  const button = event.target.closest("[data-artifact-id]");
  if (!button || button.disabled || state.busy || !state.artifacts.some(item => String(item.id) === button.dataset.artifactId)) return;
  try {
    downloadArtifact(button.dataset.artifactId);
    downloadMessage.textContent = "已交给 GitHub 下载真实文件。若新标签页提示登录，请登录拥有该仓库权限的 GitHub 账号后再点一次。";
    downloadMessage.dataset.kind = "success";
    downloadMessage.hidden = false;
  } catch (error) {
    downloadMessage.textContent = error.message || "下载失败，请通过 GitHub 日志页面下载产物。";
    downloadMessage.dataset.kind = "error";
    downloadMessage.hidden = false;
  }
});

function updateSourceMode() {
  const upload = uploadMode();
  $("#upload-panel").hidden = !upload;
  $("#source-directory-field").hidden = upload;
  $("#form-footnote").textContent = upload ? "上传至所选 GitHub 仓库后自动编译；不会上传到第三方服务器。" : "使用仓库已有源码，可填写目录选择之前上传的项目。";
  if (!state.busy) $("#submit-label").textContent = upload ? "上传并编译" : "开始构建";
  updateDestination();
}
function updateDestination() {
  $("#upload-destination").textContent = `提交位置：${repoInput.value.trim()} · ${branchInput.value.trim() || "main"} → sources/${$("#upload-project").value.trim() || "项目名称"}`;
  resetUploadConsent();
  refreshXcodePreview();
}
function showXcodePreview(preview, directory = `sources/${$("#upload-project").value.trim() || "项目名称"}`) {
  const fields = [
    [projectInput, preview?.project ? `${directory}/${preview.project}` : preview?.projectHint || "选择源码后识别工程"],
    [schemeInput, preview?.scheme || preview?.schemeHint || "选择源码后识别 Scheme"],
    [bundleIdInput, preview?.bundleId || preview?.bundleIdHint || "选择源码后显示原包名"],
  ];
  for (const [input, hint] of fields) {
    input.placeholder = hint;
    input.title = preview ? `${hint}。本地识别预览；手动填写优先，未填写时由 Xcode 最终解析。` : hint;
  }
}
async function refreshXcodePreview() {
  const sequence = ++identificationSequence, source = selectedSource;
  if (!source || !uploadMode()) {
    const saved = sourceIdentification;
    const matches = saved && saved.directory === $("#source-directory").value.trim() && saved.repo === currentRepoKey() && saved.branch === (branchInput.value.trim() || "main") && saved.project === projectInput.value.trim() && saved.scheme === schemeInput.value.trim();
    showXcodePreview(matches ? saved.preview : null, matches ? saved.directory : undefined);
    return;
  }
  const directory = `sources/${$("#upload-project").value.trim()}`;
  const project = projectInput.value.trim(), scheme = schemeInput.value.trim();
  try {
    const preview = await IOSForgeUpload.identifyXcode(source.files, { project: project.startsWith(directory + "/") ? project.slice(directory.length + 1) : project, scheme });
    if (sequence !== identificationSequence || source !== selectedSource) return;
    sourceIdentification = { preview, directory, repo: currentRepoKey(), branch: branchInput.value.trim() || "main", project, scheme };
    showXcodePreview(preview);
  } catch { if (sequence === identificationSequence) showXcodePreview(null); }
}
[projectInput, schemeInput, $("#source-directory")].forEach(input => input.addEventListener("input", refreshXcodePreview));
async function selectSource(files, folder) {
  if (state.busy || !files.length) return;
  selectedSource = null;
  sourceIdentification = null; identificationSequence++; showXcodePreview(null);
  $("#upload-preview").hidden = true;
  resetUploadConsent();
  setBusy(true, "正在检查源码…");
  $("#upload-selection-status").textContent = "正在本地检查文件结构和常见敏感内容，尚未上传…";
  try {
    if (!folder && (files.length !== 1 || !/\.zip$/i.test(files[0].name))) throw new Error("请一次选择一个 ZIP；文件夹请点击“选择文件夹”。");
    const onInspect = (done, total, path) => { $("#upload-selection-status").textContent = `正在本地检查 ${done} / ${total}：${path}；尚未上传。大工程会逐文件读取，请保持网页打开。`; };
    selectedSource = await (folder ? IOSForgeUpload.readFolder(files, onInspect) : IOSForgeUpload.readZip(files[0], onInspect));
    $("#upload-project").value = selectedSource.suggestedName;
    $("#upload-file-count").textContent = `${selectedSource.files.length} 个文件 · ${formatSize(selectedSource.files.reduce((n, file) => n + (file.size ?? file.bytes.length), 0))}`;
    const list = $("#upload-file-list"); list.replaceChildren();
    selectedSource.files.slice(0, 100).forEach(file => list.append(element("li", "", file.path)));
    if (selectedSource.files.length > 100) list.append(element("li", "", `另有 ${selectedSource.files.length - 100} 个文件；清单仅预览前 100 个。`));
    $("#upload-preview").hidden = false;
    $("#upload-selection-status").textContent = "本地检查通过。安全检查不能识别所有秘密，请确认源码不含私密信息。";
    updateDestination();
  } catch (error) { $("#upload-selection-status").textContent = error.message || "无法读取源码，请重新选择。"; }
  finally { $("#zip-input").value = ""; $("#folder-input").value = ""; setBusy(false); }
}
form.querySelectorAll('input[name="source_mode"]').forEach(input => input.addEventListener("change", updateSourceMode));
$("#upload-project").addEventListener("input", updateDestination);
$("#pick-zip").addEventListener("click", () => $("#zip-input").click());
$("#pick-folder").addEventListener("click", () => $("#folder-input").click());
$("#zip-input").addEventListener("change", event => selectSource(event.target.files, false));
$("#folder-input").addEventListener("change", event => selectSource(event.target.files, true));
$("#clear-upload").addEventListener("click", () => { selectedSource = null; sourceIdentification = null; identificationSequence++; showXcodePreview(null); $("#upload-preview").hidden = true; resetUploadConsent(); $("#upload-selection-status").textContent = "选择已清除，未删除仓库中的任何文件。"; });
uploadConsentInput.addEventListener("change", () => {
  if (uploadConsentInput.checked) rememberUploadConsent(state.workspace?.private === true ? "private" : state.workspace?.private === false ? "public" : "unknown", state.workspace?.id);
  else forgetUploadConsent();
});
$("#forget-upload-consent").addEventListener("click", forgetUploadConsent);
const dropzone = $("#upload-dropzone");
dropzone.addEventListener("dragover", event => { event.preventDefault(); if (!state.busy) dropzone.classList.add("is-dragging"); });
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("is-dragging"));
dropzone.addEventListener("drop", event => { event.preventDefault(); dropzone.classList.remove("is-dragging"); selectSource(event.dataTransfer.files, false); });
[repoInput, branchInput].forEach(input => input.addEventListener("input", () => { buildLogs?.close(); invalidateWorkspace(); updateDestination(); state.history = []; selectedRuns.clear(); historyPage = 0; historyHasMore = false; renderHistory(); $("#history-message").textContent = "仓库或分支已修改，请刷新记录。"; schedulePublicCleanupSettings(); }));
async function useDetectedRepository(repository) {
  const same = currentRepoKey() === repository.full_name.toLowerCase();
  invalidateWorkspace();
  repoInput.value = repository.full_name;
  branchInput.value = same ? branchInput.value.trim() || repository.default_branch : repository.default_branch;
  state.repo = parseRepo(repository.full_name); state.token = tokenInput.value.trim(); state.branch = branchInput.value; state.closed = false;
  state.runId = null; state.artifacts = []; artifactList.hidden = true; runMeta.hidden = true;
  state.history = []; selectedRuns.clear(); historyPage = 0; historyHasMore = false; renderHistory();
  resetUploadConsent(); updateDestination(); updateLinks(); resetCleanupSettings();
  await verifyWorkspace({ fresh: true, detected: repository.verification });
  refreshCleanupInBackground();
}

function refreshCleanupInBackground() {
  const scope = currentCleanupKey(), token = state.token;
  loadCleanupSettings().catch(error => {
    if (!state.closed && state.token === token && currentCleanupKey() === scope) setCleanupState("error", "读取暂缓", `仓库已核验通过；后台规则暂未读到，请稍后重试。${error.message}`);
  });
}

async function detectTokenRepository({ scanAll = false } = {}) {
  if (state.busy || state.cleanupBusy || !globalThis.IOSForgeRepositories) return;
  const token = tokenInput.value.trim(), sequence = ++tokenDetectionSequence;
  if (!token) return;
  state.closed = false;
  const picker = $("#workspace-picker");
  setBusy(true, "正在检测 Token 对应仓库…");
  $("#workspace-status").textContent = "正在检测 Token 所属账号、可写的 iOSForge 仓库及公开范围…";
  try {
    const result = await globalThis.IOSForgeRepositories.discover({ token, preferred: currentRepoKey(), scanAll });
    if (sequence !== tokenDetectionSequence || tokenInput.value.trim() !== token || state.closed) return;
    detectedRepositories = result.repositories;
    picker?.replaceChildren(element("option", "", "选择当前 Token 对应的构建仓库"));
    if (picker) {
      picker.firstChild.value = "";
      result.repositories.forEach(repo => { const option = element("option", "", `${repo.full_name} · ${repo.private ? "私有（隐藏）" : "公开"}`); option.value = String(repo.id); picker.append(option); });
      if (result.moreAvailable) { const more = element("option", "", "查找其他构建仓库…"); more.value = "__scan_all__"; picker.append(more); }
      picker.hidden = result.repositories.length < 2 && !result.moreAvailable;
    }
    if (result.incomplete) throw new Error("部分仓库检测未完成，未自动切换目标。请重试，或核对后选择已检测的仓库。");
    if (!result.repositories.length) throw new Error("没有检测到本账号可写且已初始化的 iOSForge 仓库。请检查 Token 的仓库范围与 Contents 读写权限，或按指南初始化后手动填写仓库检查。");
    const current = result.repositories.find(repo => repo.full_name.toLowerCase() === currentRepoKey());
    const chosen = current || (result.repositories.length === 1 ? result.repositories[0] : null);
    if (!chosen) { $("#workspace-status").textContent = `已检测到 ${result.repositories.length} 个可写构建仓库，请从 Token 下方选择目标；每个选项都标有公开或私有。`; return; }
    if (picker) picker.value = String(chosen.id);
    await useDetectedRepository(chosen);
  } catch (error) { if (sequence === tokenDetectionSequence && !state.closed) $("#workspace-status").textContent = `检测提示：${error.message}`; }
  finally { setBusy(false); }
}

$("#workspace-picker")?.addEventListener("change", async event => {
  if (state.busy || state.cleanupBusy) return;
  if (event.target.value === "__scan_all__") { await detectTokenRepository({ scanAll: true }); return; }
  const repository = detectedRepositories.find(repo => String(repo.id) === event.target.value);
  if (!repository) return;
  setBusy(true, "正在核对选中仓库…");
  try { await useDetectedRepository(repository); }
  catch (error) { $("#workspace-status").textContent = `未通过检查：${error.message}`; }
  finally { setBusy(false); }
});

tokenInput.addEventListener("input", () => {
  tokenDetectionSequence++; globalThis.clearTimeout?.(tokenDetectionTimer);
  invalidateWorkspace(); buildLogs?.close();
  state.history = []; selectedRuns.clear(); historyPage = 0; historyHasMore = false; renderHistory();
  $("#history-message").textContent = "Token 已修改，请刷新记录。";
  detectedRepositories = []; if ($("#workspace-picker")) $("#workspace-picker").hidden = true;
  const token = tokenInput.value.trim();
  if (/^(github_pat_|gh[pousr]_)/.test(token) && token.length >= 20) tokenDetectionTimer = setTimeout(detectTokenRepository, 650);
});
$("#check-workspace").addEventListener("click", async () => {
  if (state.busy) return;
  globalThis.clearTimeout?.(tokenDetectionTimer);
  const repo = parseRepo(repoInput.value), token = tokenInput.value.trim();
  if (!token) { $("#workspace-status").textContent = "请先粘贴自己的 GitHub Token。"; return; }
  if (!repo && globalThis.IOSForgeRepositories) { await detectTokenRepository(); return; }
  if (!repo) { $("#workspace-status").textContent = "请填写你自己的用户名/仓库名后检查。"; return; }
  state.repo = repo; state.token = token; state.branch = branchInput.value.trim() || "main"; state.closed = false;
  setBusy(true, "正在核对仓库…");
  try { await verifyWorkspace({ fresh: true }); refreshCleanupInBackground(); }
  catch (error) { $("#workspace-status").textContent = `未通过检查：${error.message}`; }
  finally { setBusy(false); }
});

function editCleanupControls() {
  clearTimeout(cleanupPreviewTimer);
  cleanupPreviewSequence += 1;
  updateCleanupControls();
  setCleanupState("", "待保存", "设置已修改，点击“保存后台规则”后生效；尚未保存的调整不会改变仓库中的后台规则。");
}
document.querySelectorAll('input[name="cleanup-unit"], #cleanup-enabled, #cleanup-failed, #cleanup-notify, #cleanup-notify-done').forEach(input => input.addEventListener("change", editCleanupControls));
$("#cleanup-value").addEventListener("input", editCleanupControls);
async function enableCleanupWorkflow(request = github, base = repoBase()) {
  const path = `${base}/actions/workflows/cleanup.yml`;
  const matches = workflow => workflow?.state === "active";
  if (matches(await request(path))) return;
  try { await request(`${path}/enable`, { method: "PUT" }); }
  catch (error) {
    if (error?.status === 403 && matches(await request(path))) return;
    throw error;
  }
}
$("#save-cleanup").addEventListener("click", async () => {
  if (state.cleanupBusy) return;
  clearTimeout(cleanupPreviewTimer);
  cleanupPreviewSequence += 1;
  const repo = parseRepo(repoInput.value), token = tokenInput.value.trim();
  if (!repo || !token) { setCleanupState("error", "缺少授权", "自动清理不需要先上传源码，但必须填写目标仓库和有效 GitHub Token，才能把规则写入仓库并在网页关闭后继续运行。"); return; }
  let minutes;
  try { minutes = cleanupMinutesFromControls(); }
  catch (error) { setCleanupState("error", "检查时间", error.message); return; }
  const base = repoBase(repo), branch = branchInput.value.trim() || "main", key = currentCleanupKey();
  const sameScope = () => !state.closed && currentCleanupKey() === key && tokenInput.value.trim() === token;
  const request = (path, options = {}) => {
    if (!sameScope()) throw new Error("仓库、分支或授权已变化，已停止同步清理规则。");
    return github(path, { ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` } });
  };
  const config = {
    version: 1, enabled: $("#cleanup-enabled").checked,
    delete_failed_runs: $("#cleanup-failed").checked,
    success_retention_minutes: minutes, notify_via_github: $("#cleanup-notify").checked,
    notify_cleanup: $("#cleanup-notify-done").checked,
  };
  state.cleanupBusy = true; updateCleanupControls();
  $("#save-cleanup").textContent = "正在保存…";
  let configSaved = false;
  try {
    const changed = !state.repo || repoBase(repo) !== repoBase() || state.branch !== branch;
    if (changed || state.token !== token) { state.workspace = null; state.updates?.reset(); }
    if (changed) {
      buildLogs?.close(); state.history = []; selectedRuns.clear(); historyPage = 0; historyHasMore = false;
      state.runId = null; state.artifacts = []; artifactList.hidden = true; runMeta.hidden = true;
      resetProjects("已切换目标构建仓库，请重新读取项目。"); renderHistory();
    }
    state.repo = repo; state.token = token; state.branch = branch; state.closed = false;
    await verifyWorkspace({ fresh: true, requireBuild: false });
    let current = null;
    try { current = await request(`${base}/contents/${encodePath(cleanupConfigPath)}?ref=${encodeURIComponent(branch)}`); }
    catch (error) { if (error?.status !== 404) throw error; }
    const payload = {
      message: "Update iOSForge automatic cleanup settings [skip ci]",
      content: utf8Base64(`${JSON.stringify(config, null, 2)}\n`),
      branch,
    };
    if (current?.sha) payload.sha = current.sha;
    const saved = await request(`${base}/contents/${encodePath(cleanupConfigPath)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    configSaved = true;
    if (!sameScope()) return;
    state.cleanupSha = saved?.content?.sha || "";
    showCleanupConfig(config);
    rememberCleanupConfig(config, state.cleanupSha);
    let dispatched = false;
    if (config.enabled) {
      await enableCleanupWorkflow(request, base);
      try {
        await request(`${base}/actions/workflows/cleanup.yml/dispatches`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ref: branch }),
        });
        dispatched = true;
      } catch (error) {
        if (error?.status !== 404) throw error;
      }
    }
    if (!sameScope()) return;
    $("#cleanup-runtime").textContent = config.enabled ? "后台：已请求检查，等待结果" : "后台：已停用";
    buildLogs?.connect?.({ base, repoName: `${repo.owner}/${repo.name}`, branch, token });
    const notification = cleanupNotificationSummary(config);
    const schedule = config.enabled ? `构建结束触发检查，短保留时间等到期后复查；每 10 分钟巡检兜底${dispatched ? "，并已提交检查" : ""}。GitHub 排队可能延迟，并非精确到秒的定时器` : "当前分支已停用自动清理";
    const idle = config.enabled ? "仓库各分支都没有待管理构建时，定时器会停止。" : "";
    setCleanupState(config.enabled ? "success" : "", config.enabled ? "规则已启用" : "已停用", `${schedule}；${idle}失败任务${config.delete_failed_runs ? "完成后立即清理" : "保留"}；成功任务保留 ${cleanupRetentionLabel(minutes)}。${notification}`);
  } catch (error) {
    if (!sameScope()) return;
    if (configSaved) {
      setCleanupState("error", "规则已保存", `规则已经写入仓库，但未能同步后台定时器状态：${error.message || "GitHub 暂时拒绝请求"}。请重试保存；在同步成功前，不能保证后台按新规则运行。`);
    } else {
      const reason = error?.status === 401 ? "当前 GitHub Token 无效或已过期，请更新 Token 后重试" : (error.message || "无法写入仓库");
      setCleanupState("error", "同步失败", `自动清理与源码上传无关；这次失败仅因为${reason}。仓库中的原设置没有改变。`);
    }
  } finally {
    state.cleanupBusy = false; updateCleanupControls();
    $("#save-cleanup").textContent = "保存后台规则";
  }
});

function updateProjectControls() {
  const select = $("#project-list"), remove = $("#delete-project");
  if (!select || !remove) return;
  const project = state.projects.find(item => item.name === select.value);
  const locked = state.busy || !historyMatchesInputs();
  select.disabled = locked || !state.projects.length;
  remove.disabled = locked || !project;
}
function renderProjects(message) {
  const select = $("#project-list");
  const previous = select.value;
  select.replaceChildren();
  if (!state.projects.length) {
    const option = element("option", "", "没有找到可管理的项目");
    option.value = ""; select.append(option);
  } else {
    state.projects.forEach(project => {
      const option = element("option", "", project.path);
      option.value = project.name; select.append(option);
    });
    if (state.projects.some(project => project.name === previous)) select.value = previous;
  }
  if (message !== undefined) $("#project-message").textContent = message;
  updateProjectControls();
}
function resetProjects(message = "点击“读取项目”查看 sources/ 下已上传的工程。") {
  state.projects = [];
  if ($("#project-list")) renderProjects(message);
}

// A cleanup journal can be older than a new upload at the same path. Use it
// only to trigger a read. Never delete or hide a file based on its name alone.
const checkedCleanupViews = new WeakMap();
function reconcileCleanup(entries) {
  if (state.busy || state.closed || !state.workspace || !historyMatchesInputs()) return;
  const { branch, token, projects, artifacts, runId } = state, base = repoBase();
  if (!projects.length && !artifacts.length) return;
  const removed = new Map();
  for (const entry of entries) {
    if (!Array.isArray(entry?.removed_paths)) continue;
    for (const path of entry.removed_paths) removed.set(path, [entry.cleanup_run_id, entry.timestamp]);
  }
  const current = () => !state.closed && !state.busy && state.token === token && state.branch === branch
    && historyMatchesInputs() && repoBase() === base;
  async function check(key, list, read, apply, warn) {
    const matches = list.filter(item => removed.has(item.path));
    if (!matches.length) return;
    const stamp = JSON.stringify(matches.map(item => removed.get(item.path)));
    if (checkedCleanupViews.get(list) === stamp) return;
    checkedCleanupViews.set(list, stamp);
    const valid = () => current() && state[key] === list && checkedCleanupViews.get(list) === stamp
      && (key !== "artifacts" || state.runId === runId);
    try {
      const data = await read();
      if (valid()) {
        apply(data);
        checkedCleanupViews.set(state[key], stamp);
      } else if (checkedCleanupViews.get(list) === stamp) checkedCleanupViews.delete(list);
    } catch {
      if (valid()) warn();
      if (checkedCleanupViews.get(list) === stamp) checkedCleanupViews.delete(list);
    }
  }
  const readProject = path => {
    if (!current()) throw new Error("页面会话已变化");
    return github(path);
  };
  check("projects", projects, () => IOSForgeUpload.listProjects({ api: readProject, base, branch }), data => {
    const select = $("#project-list"), previous = projects.find(item => item.name === select.value);
    state.projects = data.projects;
    renderProjects(data.projects.length ? `清理后已核对，当前有 ${data.projects.length} 个项目。` : "清理后已核对，当前分支没有可管理的源码项目。");
    if (data.projects.length && (!previous || !data.projects.some(item => item.name === previous.name && item.sha === previous.sha))) {
      const prompt = element("option", "", "请选择要管理的项目");
      prompt.value = ""; select.prepend(prompt); select.value = ""; updateProjectControls();
    }
  }, () => { $("#project-message").textContent = "清理后暂时无法核对项目，保留上次列表，请重新读取项目。"; });
  check("artifacts", artifacts, () => loadCurrentOutputs(), ({ items }) => {
    const live = new Map(items.map(item => [item.path, item.sha]));
    const kept = artifacts.filter(item => live.get(item.path) === item.sha);
    if (downloadMessage.dataset.kind === "cleanup-read") downloadMessage.hidden = true;
    if (kept.length === artifacts.length) return;
    renderArtifacts(kept);
    downloadMessage.hidden = true;
    if (!kept.length && state.phase === "success") setStatus("success", "已完成", "本次产物已清理或被替换", "当前分支已不含原来的产物，已下载的文件不受影响。", "empty");
  }, () => {
    downloadMessage.hidden = false; downloadMessage.dataset.kind = "cleanup-read";
    downloadMessage.textContent = "清理后暂时无法核对产物，请重新打开构建确认。";
  });
}

function confirmProjectDeletion(project) {
  const target = `${project.path} · ${state.repo.owner}/${state.repo.name} · ${state.branch}`;
  const dialog = $("#delete-project-dialog");
  if (typeof dialog.showModal !== "function") return Promise.resolve(window.confirm(`删除整个项目：${target}？\n这会同时删除该项目的全部上传源码，以及共享目录 sources/Download 中的全部构建产物；构建记录与日志保留。文件仍可能存在于 Git 历史中。`));
  $("#delete-project-target").textContent = target;
  return new Promise(resolve => {
    let confirmed = false;
    const close = () => { cleanup(); resolve(confirmed); };
    const approve = () => { confirmed = true; dialog.close(); };
    const cancel = () => dialog.close();
    const cleanup = () => { dialog.removeEventListener("close", close); $("#confirm-delete-project").removeEventListener("click", approve); $("#cancel-delete-project").removeEventListener("click", cancel); };
    dialog.addEventListener("close", close); $("#confirm-delete-project").addEventListener("click", approve); $("#cancel-delete-project").addEventListener("click", cancel);
    dialog.showModal(); $("#cancel-delete-project").focus();
  });
}
$("#project-list").addEventListener("change", updateProjectControls);
$("#refresh-projects").addEventListener("click", async () => {
  if (state.busy) return;
  const repo = parseRepo(repoInput.value), token = tokenInput.value.trim();
  if (!repo || !token) { resetProjects("请先填写正确的仓库和 GitHub Token。"); return; }
  state.repo = repo; state.token = token; state.branch = branchInput.value.trim() || "main"; state.closed = false;
  setBusy(true, "正在读取项目…");
  $("#project-message").textContent = "正在读取 sources/ 下的项目…";
  try {
    const [, data] = await Promise.all([
      verifyWorkspace({ requireBuild: false }),
      IOSForgeUpload.listProjects({ api: github, base: repoBase(), branch: state.branch }),
    ]);
    if (state.closed || !historyMatchesInputs()) throw new Error("页面会话已变化，请重新读取项目。");
    state.projects = data.projects;
    renderProjects(state.projects.length ? `已找到 ${state.projects.length} 个项目。删除项目会清理该项目源码，并清空共享的 sources/Download 成品目录。` : "sources/ 下暂无源码项目；Download 成品目录不会列在这里。");
  } catch (error) { resetProjects(error.message || "读取项目失败，请稍后重试。"); }
  finally { setBusy(false); }
});
$("#delete-project").addEventListener("click", async () => {
  if (state.busy || !historyMatchesInputs()) return;
  const selected = state.projects.find(project => project.name === $("#project-list").value);
  if (!selected) return;
  setBusy(true, "正在确认删除…");
  try {
    await verifyWorkspace({ fresh: true, requireBuild: false });
    if (!await confirmProjectDeletion(selected)) return;
    $("#project-message").textContent = `正在删除 ${selected.path} 和 sources/Download 中的全部构建产物…`;
    const result = await IOSForgeUpload.removeProject({ api: github, base: repoBase(), branch: state.branch, project: selected.name, expectedSha: selected.sha });
    if (result.outputsRemoved && state.artifacts.length) {
      renderArtifacts([]);
      downloadMessage.hidden = true;
      if (state.phase === "success") setStatus("success", "已完成", "当前分支的成品已清除", "删除项目时已清空共享产物目录。", "empty");
    }
    state.projects = state.projects.filter(project => project.name !== selected.name);
    if ($("#source-directory").value.trim() === selected.path) $("#source-directory").value = "";
    renderProjects();
    const message = $("#project-message");
    message.replaceChildren(document.createTextNode(result.outputsRemoved
      ? `已删除 ${result.path} 的全部源码，并清空 ${result.outputPath} 的全部构建产物。构建记录与日志保留。`
      : `已删除 ${result.path} 的全部源码；sources/Download 原本不存在。构建记录与日志保留。`));
    const link = element("a", "", "查看删除提交 ↗");
    link.href = `https://github.com/${state.repo.owner}/${state.repo.name}/commit/${result.sha}`; link.target = "_blank"; link.rel = "noreferrer";
    message.append(" ", link);
  } catch (error) { $("#project-message").textContent = `项目删除未完成：${error.message || "请刷新项目列表后重试。"}`; }
  finally { setBusy(false); }
});

function historyMatchesInputs() {
  const repo = parseRepo(repoInput.value);
  return !!repo && !!state.repo && repoBase(repo) === repoBase() && (branchInput.value.trim() || "main") === state.branch && !!state.token && tokenInput.value.trim() === state.token;
}
function selectableRun(run) { return Number.isSafeInteger(run.id) && run.id > 0 && run.status === "completed"; }
function isBuildRun(run) { return run.path === ".github/workflows/build.yml"; }
function isPushBuildRun(run) { return isBuildRun(run) && /^iOSForge · auto ·/.test(run.display_title || run.name || ""); }
function historySummary() {
  const counts = { builds: 0, checks: 0, pages: 0, other: 0 };
  for (const run of state.history) {
    if (isBuildRun(run) && !isPushBuildRun(run)) counts.builds++;
    else if (run.path === ".github/workflows/cleanup.yml") counts.checks++;
    else if (run.path === ".github/workflows/pages.yml") counts.pages++;
    else counts.other++;
  }
  return `手动编译 ${counts.builds} 条 · 清理检查 ${counts.checks} 条 · 网页发布 ${counts.pages} 条 · 推送检查／其他 ${counts.other} 条`;
}
const historyPageSize = 100;
function updateHistoryControls() {
  const eligible = state.history.filter(selectableRun);
  const eligibleIds = new Set(eligible.map(run => run.id));
  for (const id of selectedRuns) if (!eligibleIds.has(id)) selectedRuns.delete(id);
  const locked = state.busy || !historyMatchesInputs();
  $("#history-toolbar").hidden = !state.history.length;
  $("#select-all-runs").disabled = locked || !eligible.length;
  $("#select-all-runs").checked = !!eligible.length && eligible.every(run => selectedRuns.has(run.id));
  $("#select-all-runs").indeterminate = !!selectedRuns.size && selectedRuns.size < eligible.length;
  $("#select-failed-runs").disabled = locked || !eligible.length;
  $("#delete-selected-runs").disabled = locked || !selectedRuns.size;
  $("#delete-selected-runs").textContent = `删除所选（${selectedRuns.size}）`;
  $("#load-more-runs").hidden = !historyHasMore;
  $("#load-more-runs").disabled = locked;
  document.querySelectorAll("[data-select-run-id]").forEach(input => {
    const id = Number(input.dataset.selectRunId);
    input.disabled = locked || !eligibleIds.has(id);
    input.checked = selectedRuns.has(id);
  });
}
function renderHistory() {
  $("#history-list").replaceChildren();
  state.history.forEach(run => {
    const row = element("div", "history-row");
    const checkbox = element("input", "history-run-check"); checkbox.type = "checkbox"; checkbox.dataset.selectRunId = String(run.id);
    const taskNumber = run.run_number ? `#${run.run_number}` : `ID ${run.id}`;
    checkbox.setAttribute("aria-label", `选择任务 ${run.name || "GitHub Actions"} ${taskNumber}，${run.status === "completed" ? "已结束" : "进行中，不能删除"}`);
    const info = element("div");
    const status = run.status === "completed" ? ({ success: "已完成", failure: "失败", cancelled: "已取消", skipped: "已跳过", timed_out: "超时" }[run.conclusion] || "已结束") : run.status === "in_progress" ? (isBuildRun(run) ? "编译中" : "执行中") : "排队中";
    info.append(element("strong", "", `${run.name || "GitHub Actions"} ${taskNumber}`), element("span", "", `${run.display_title || "无标题"} · ${status} · ${new Date(run.created_at).toLocaleString("zh-CN")}`));
    const category = run.archived ? "原始任务已清理。可查看或删除当天保存的结果和错误摘要"
      : isPushBuildRun(run) ? "推送触发的检查／构建，不是已登记的上传任务；没有源码时可能只检查环境，不生成成品"
      : isBuildRun(run) ? "编译任务记录"
      : run.path === ".github/workflows/cleanup.yml" ? "清理器自身的检查记录，不是上传任务。最后一条保留到下次新构建触发回收；空闲时不会为删除自身继续运行。"
      : run.path === ".github/workflows/pages.yml" ? "网页发布记录：不属于编译任务自动清理范围"
      : "其他工作流记录：可在这里手动删除";
    info.append(element("span", "history-category", category));
    let action;
    if (isBuildRun(run)) {
      const label = run.archived ? "查看结果" : run.status !== "completed" ? "查看进度"
        : run.conclusion === "success" ? "查看产物" : "查看日志";
      action = element("button", "download-button", label); action.type = "button"; action.dataset.runId = String(run.id); action.disabled = state.busy;
    } else {
      action = element("a", "download-button", "打开记录"); action.href = runUrl(run.id); action.target = "_blank"; action.rel = "noreferrer";
    }
    row.append(checkbox, info, action); $("#history-list").append(row);
  });
  updateHistoryControls();
}

async function loadHistoryPage(page) {
  const base = repoBase(), { branch, token } = state;
  const current = () => !state.closed && state.token === token && state.branch === branch
    && repoBase() === base && historyMatchesInputs();
  const [data, saved] = await Promise.all([
    github(`${base}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=${historyPageSize}&page=${page}`),
    page === 1 ? savedBuildResults().catch(() => null) : [],
  ]);
  if (!current()) return;
  const records = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
  const unique = new Map(page === 1 ? [] : state.history.map(run => [run.id, run]));
  records.filter(run => Number.isSafeInteger(run.id) && run.id > 0 && (!run.head_branch || run.head_branch === state.branch)).forEach(run => unique.set(run.id, run));
  saved?.forEach(run => { if (!unique.has(run.id)) unique.set(run.id, run); });
  state.history = [...unique.values()]; historyPage = page; historyHasMore = records.length === historyPageSize;
  renderHistory();
  $("#history-message").textContent = state.history.length ? `${state.repo.owner}/${state.repo.name} · ${state.branch} · ${historySummary()}${historyHasMore ? "，可继续加载更早记录" : ""}` : "这个分支暂无 Actions 记录。源码和配置仍然保留，可按需开始构建。";
  if (saved === null) $("#history-message").textContent += " 当天保存的结果暂时无法读取，请稍后刷新。";
}

$("#refresh-history").addEventListener("click", async () => {
  if (state.busy) return;
  const repo = parseRepo(repoInput.value), token = tokenInput.value.trim();
  if (!repo || !token) { $("#history-message").textContent = "请先填写正确的仓库地址和 GitHub Token。"; return; }
  const changed = !state.repo || repoBase(repo) !== repoBase() || state.branch !== (branchInput.value.trim() || "main") || state.token !== token;
  state.repo = repo; state.token = token; state.branch = branchInput.value.trim() || "main"; state.closed = false;
  if (changed) { state.runId = null; state.artifacts = []; artifactList.hidden = true; runMeta.hidden = true; setStatus("idle", "待命", "已切换仓库或分支", "选择一条构建记录查看产物。"); }
  if (changed) buildLogs?.close();
  setBusy(true, "正在读取记录…");
  $("#history-message").textContent = "正在读取 GitHub 上的全部 Actions 记录…";
  if (changed) { state.history = []; historyPage = 0; historyHasMore = false; }
  selectedRuns.clear();
  renderHistory();
  try {
    await verifyWorkspace({ requireBuild: false });
    await loadHistoryPage(1);
  } catch (error) {
    if (!state.closed && historyMatchesInputs()) {
      $("#history-message").textContent = error.message + (state.history.length ? " 已保留上次读取的记录，请稍后刷新。" : "");
    }
  }
  finally { setBusy(false); }
});
$("#load-more-runs").addEventListener("click", async () => {
  if (state.busy || !historyHasMore || !historyMatchesInputs()) return;
  setBusy(true, "正在读取记录…");
  try { await loadHistoryPage(historyPage + 1); }
  catch (error) { $("#history-message").textContent = `未能加载更早记录：${error.message}。当前列表仍可使用。`; }
  finally { setBusy(false); }
});
$("#history-list").addEventListener("change", event => {
  const input = event.target.closest("[data-select-run-id]");
  if (!input || state.busy || !historyMatchesInputs()) return;
  const run = state.history.find(run => String(run.id) === input.dataset.selectRunId);
  if (!run || !selectableRun(run)) return;
  if (input.checked) selectedRuns.add(run.id); else selectedRuns.delete(run.id);
  updateHistoryControls();
});
$("#select-all-runs").addEventListener("change", event => {
  if (state.busy || !historyMatchesInputs()) return;
  selectedRuns.clear();
  if (event.target.checked) state.history.filter(selectableRun).forEach(run => selectedRuns.add(run.id));
  updateHistoryControls();
});
$("#select-failed-runs").addEventListener("click", () => {
  if (state.busy || !historyMatchesInputs()) return;
  selectedRuns.clear();
  state.history.filter(run => selectableRun(run) && ["failure", "cancelled", "timed_out", "action_required", "startup_failure"].includes(run.conclusion)).forEach(run => selectedRuns.add(run.id));
  updateHistoryControls();
});

function confirmRunDeletion(runs) {
  const successful = runs.filter(run => run.conclusion === "success").length;
  const scope = `${state.repo.owner}/${state.repo.name} · ${state.branch} · ${runs.length} 条记录（其中 ${successful} 条成功记录）`;
  const targets = runs.map(run => `${run.run_number ? `#${run.run_number}` : `ID ${run.id}`} · ${run.display_title || run.name || "无标题"}${run.archived ? " · 当天保存的结果摘要" : ""}`);
  const dialog = $("#delete-runs-dialog");
  if (typeof dialog.showModal !== "function") return Promise.resolve(window.confirm(`删除 ${scope}？\n${targets.join("\n")}\n保存的结果会从当日日志移除。所选原始 Actions 记录和日志也会删除。`));
  $("#delete-runs-scope").textContent = scope;
  $("#delete-runs-targets").replaceChildren(...targets.map(target => element("li", "", target)));
  return new Promise(resolve => {
    let confirmed = false;
    const close = () => { dialog.removeEventListener("close", close); $("#confirm-delete-runs").removeEventListener("click", approve); $("#cancel-delete-runs").removeEventListener("click", cancel); resolve(confirmed); };
    const approve = () => { confirmed = true; dialog.close(); };
    const cancel = () => dialog.close();
    dialog.addEventListener("close", close); $("#confirm-delete-runs").addEventListener("click", approve); $("#cancel-delete-runs").addEventListener("click", cancel);
    dialog.showModal(); $("#cancel-delete-runs").focus();
  });
}
async function removeRunNotifications(runIds, base, branch) {
  const targets = new Set(runIds);
  if (!targets.size) return 0;
  const own = issue => issue && !issue.pull_request && issue.user?.login === "github-actions[bot]"
    && (/<!-- iosforge-notifications:v2 -->/.test(issue.body || "")
      || issue.title === "iOSForge 构建通知" && /此 Issue 接收 iOSForge 构建成功、失败和自动清理通知/.test(issue.body || ""));
  const marker = body => /^<!--\s*iosforge-run:(\d+)\s*-->/m.exec(body || "");
  const request = (path, options) => {
    if (state.closed || !historyMatchesInputs() || repoBase() !== base || state.branch !== branch) throw new Error("会话变化，已停止通知清理。");
    return github(path, options);
  };
  let removed = 0;
  for (let page = 1; page <= 100; page++) {
    const issues = await request(`${base}/issues?state=all&per_page=100&page=${page}`);
    if (!Array.isArray(issues)) break;
    for (const issue of issues.filter(own)) {
      const comments = [];
      for (let commentPage = 1; commentPage <= 100; commentPage++) {
        const batch = await request(`${base}/issues/${issue.number}/comments?per_page=100&page=${commentPage}`);
        if (!Array.isArray(batch)) break;
        comments.push(...batch);
        if (batch.length < 100) break;
      }
      for (const comment of comments) {
        const match = marker(comment.body);
        if (!match || !targets.has(Number(match[1])) || comment.user?.login !== "github-actions[bot]" || !Number.isSafeInteger(comment.id)) continue;
        const path = `${base}/issues/comments/${comment.id}`;
        let current;
        try { current = await request(path); } catch (error) { if (error.status === 404) continue; throw error; }
        if (current.id !== comment.id || current.body !== comment.body || current.user?.login !== "github-actions[bot]") continue;
        try { await request(path, { method: "DELETE" }); removed++; } catch (error) { if (error.status !== 404) throw error; }
      }
      const match = marker(issue.body);
      if (match && targets.has(Number(match[1]))) {
        const current = await request(`${base}/issues/${issue.number}`);
        if (own(current) && current.body === issue.body) {
          await request(`${base}/issues/${issue.number}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: "<!-- iosforge-notifications:v2 -->\n\n构建结果会直接写入此通知线程。对应任务清理后，其结果记录也会同步移除；已送达邮箱的邮件不会被撤回。" }) });
          removed++;
        }
      }
      const current = await request(`${base}/issues/${issue.number}`);
      const neutral = ["<!-- iosforge-notifications:v2 -->\n\n构建结果会直接写入此通知线程。对应任务清理后，其结果记录也会同步移除；已送达邮箱的邮件不会被撤回。", "<!-- iosforge-notifications:v2 -->\n\n该任务的构建通知已随记录清理。已送达邮箱的邮件不会被撤回。"];
      const empty = neutral.includes(String(current.body || "").trim()) || current.title === "iOSForge 构建通知" && /此 Issue 接收 iOSForge 构建成功、失败和自动清理通知/.test(current.body || "") && !marker(current.body);
      if (own(current) && current.state === "open" && empty) {
        const remaining = await request(`${base}/issues/${issue.number}/comments?per_page=1`);
        if (Array.isArray(remaining) && !remaining.length) {
          const fresh = await request(`${base}/issues/${issue.number}`);
          if (own(fresh) && fresh.state === "open" && fresh.body === current.body && !fresh.comments) {
            await request(`${base}/issues/${issue.number}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state: "closed", state_reason: "completed", title: "iOSForge 构建通知（结果已清理）" }) });
            removed++;
          }
        }
      }
    }
    if (issues.length < 100) break;
  }
  return removed;
}
async function removeRunDiagnostics(runIds, base, branch) {
  const token = state.token;
  let removed = 0;
  for (const id of runIds) {
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (state.closed || state.token !== token || repoBase() !== base || state.branch !== branch) throw new Error("会话发生变化，已停止清理错误摘要。");
      const path = `${base}/contents/.github/iosforge-runs/${id}.json`;
      let item;
      try { item = await github(`${path}?ref=${encodeURIComponent(branch)}`); }
      catch (error) { if (error.status === 404) break; throw error; }
      const manifest = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.content.replace(/\s/g, "")), character => character.charCodeAt(0))));
      if (manifest.run_id !== id || manifest.branch !== branch || manifest.repository?.toLowerCase() !== `${state.repo.owner}/${state.repo.name}`.toLowerCase()) throw new Error("错误摘要的仓库或任务归属不匹配。");
      if (!Object.hasOwn(manifest, "diagnostics")) break;
      if (state.closed || state.token !== token || repoBase() !== base || state.branch !== branch) throw new Error("会话发生变化，已停止清理错误摘要。");
      // Preserve source/output ownership so later automatic cleanup still works.
      delete manifest.diagnostics;
      const bytes = new TextEncoder().encode(JSON.stringify(manifest, null, 2) + "\n");
      const content = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""));
      try {
        await github(path, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ branch, sha: item.sha, content, message: `Remove iOSForge diagnostic summary for run ${id} [skip ci]` }) });
        removed++; break;
      } catch (error) { if (![409, 422].includes(error.status) || attempt === 2) throw error; }
    }
  }
  return removed;
}
async function removeSavedBuildResults(targets, base, branch, repository) {
  const selected = new Map(targets.map(run => [run.id, run]));
  const path = `${base}/contents/.github/iosforge-cleanup-log.json`;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (state.closed || !historyMatchesInputs() || repoBase() !== base || state.branch !== branch) throw new Error("会话已变化，已停止删除结果摘要。");
    let item;
    try { item = await github(`${path}?ref=${encodeURIComponent(branch)}`); }
    catch (error) { if (error.status === 404) return; throw error; }
    const journal = JSON.parse(decodeGitHubText(item.content));
    if (journal.version !== 1 || !Array.isArray(journal.entries)) throw new Error("无法识别清理记录格式。");
    if (!Array.isArray(journal.build_results)) return;
    const results = journal.build_results.filter(run => {
      const target = selected.get(run?.id);
      if (!target || run.repository?.toLowerCase() !== repository || run.head_branch !== branch || run.archived !== true) return true;
      if (run.head_sha !== target.head_sha || run.path !== target.path || run.event !== target.event
          || run.status !== "completed" || run.conclusion !== target.conclusion
          || (run.run_attempt || 1) !== (target.run_attempt || 1) || run.request_id !== target.request_id) {
        throw new Error("选中的构建结果已变化，请刷新后重新确认。");
      }
      return false;
    });
    if (results.length === journal.build_results.length) return;
    if (!item.sha) throw new Error("未能读取清理记录的版本，刷新后再试。");
    if (state.closed || !historyMatchesInputs() || repoBase() !== base || state.branch !== branch) throw new Error("会话已变化，已停止删除结果摘要。");
    try {
      await github(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch, sha: item.sha, message: "Remove selected iOSForge build result summaries [skip ci]",
          content: utf8Base64(`${JSON.stringify({ ...journal, build_results: results }, null, 2)}\n`) }),
      });
      return;
    } catch (error) {
      if (![409, 422].includes(error.status) || attempt === 2) throw error;
    }
  }
}
$("#delete-selected-runs").addEventListener("click", async () => {
  if (state.busy || !historyMatchesInputs()) return;
  const targets = state.history.filter(run => selectedRuns.has(run.id) && selectableRun(run)).map(run => ({ ...run }));
  if (!targets.length) return;
  const base = repoBase(), branch = state.branch;
  const repository = `${state.repo.owner}/${state.repo.name}`.toLowerCase();
  const archived = targets.filter(run => run.archived);
  let removed = 0, savedRemoved = 0, skipped = 0, confirmed = false;
  const removedBuildIds = [];
  const forgetRun = id => {
    selectedRuns.delete(id);
    state.history = state.history.filter(run => run.id !== id);
    if (state.runId !== id) return;
    state.runId = null; state.artifacts = []; artifacts.replaceChildren(); artifactList.hidden = true; runMeta.hidden = true; downloadMessage.hidden = true;
    buildLogs?.close(); updateLinks();
    setStatus("idle", "已删除", "所选任务记录已删除", "可在任务记录中查看其他任务。");
  };
  setBusy(true, "正在确认删除…");
  try {
    await verifyWorkspace({ fresh: true, requireBuild: false });
    if (!await confirmRunDeletion(targets)) return;
    confirmed = true;
    if (archived.length) {
      await removeSavedBuildResults(archived, base, branch, repository);
      savedRemoved = archived.length;
      archived.forEach(run => forgetRun(run.id));
      renderHistory();
    }
    for (const target of targets.filter(run => !run.archived)) {
      if (state.closed || !historyMatchesInputs() || repoBase() !== base || state.branch !== branch) throw new Error("会话发生变化，已停止后续删除。");
      $("#history-message").textContent = `正在核对并删除 ${removed + skipped + 1} / ${targets.length}：#${target.run_number}。请保持页面打开。`;
      const current = await github(`${base}/actions/runs/${target.id}`);
      if (state.closed) break;
      if (current.id !== target.id || current.workflow_id !== target.workflow_id || current.path !== target.path || current.head_branch !== branch || current.head_sha !== target.head_sha || current.status !== "completed" || current.conclusion !== target.conclusion || (current.run_attempt || 1) !== (target.run_attempt || 1)) { skipped += 1; continue; }
      if (state.runId === target.id) buildLogs?.close();
      await github(`${base}/actions/runs/${target.id}`, { method: "DELETE" });
      removed += 1; forgetRun(target.id);
      if (isBuildRun(target)) removedBuildIds.push(target.id);
      renderHistory();
    }
    let notification = "";
    if (removedBuildIds.length) {
      try { const count = await removeRunDiagnostics(removedBuildIds, base, branch); notification += `已移除 ${count} 份构建错误摘要。`; }
      catch (error) { notification += `错误摘要尚未全部移除：${error.message} 后台会随登记任务清理，Git 历史仍保留。`; }
      try { const count = await removeRunNotifications(removedBuildIds, base, branch); notification += `已同步清理 ${count} 条 GitHub 通知记录；空通知容器自动关闭。`; }
      catch (error) { notification += `通知记录尚未全部清理：${error.message} 手动同步需要 Token 的 Issues 读写权限，后台会在下次检查时重试。`; }
    }
    const counts = [removed ? `已永久删除 ${removed} 条 Actions 记录及日志。` : "", savedRemoved ? `已删除 ${savedRemoved} 条保存的结果与摘要。` : ""].join("");
    $("#history-message").textContent = `${counts}${notification}${skipped ? `另有 ${skipped} 条状态已变化，未删除。` : ""}`;
  } catch (error) {
    $("#history-message").textContent = `批量操作已停止，已确认删除 ${removed + savedRemoved} 条。${error.message || "网络中断，最后一条结果可能未确认"} 请先刷新记录核对，不要直接重复删除。`;
  } finally {
    if (confirmed) { selectedRuns.clear(); historyHasMore = false; }
    renderHistory(); setBusy(false);
  }
});
$("#history-list").addEventListener("click", async event => {
  const button = event.target.closest("[data-run-id]");
  if (!button || state.busy || !historyMatchesInputs()) return;
  const target = state.history.find(run => String(run.id) === button.dataset.runId);
  if (!target || !isBuildRun(target)) return;
  state.runId = Number(button.dataset.runId); state.artifacts = []; artifactList.hidden = true; downloadMessage.hidden = true;
  state.closed = false;
  buildLogs?.start({ base: repoBase(), repoName: `${state.repo.owner}/${state.repo.name}`, branch: state.branch, token: state.token });
  setBusy(true, "正在读取构建…");
  try { await waitForRun({ archived: target.archived ? target : null }); }
  catch (error) { if (!state.closed) setStatus("idle", "刷新中断", "无法读取本次构建", error.message, "tracking"); }
  finally { setBusy(false); }
});

function confirmDelete(artifact) {
  const visibility = state.workspace?.private ? "私有（隐藏）" : "公开";
  const target = `${artifact.name} · ${visibility} · ${state.repo.owner}/${state.repo.name} · 运行 ID ${state.runId}`;
  const dialog = $("#delete-dialog");
  if (typeof dialog.showModal !== "function") return Promise.resolve(window.confirm(`从当前${visibility}仓库分支的 sources/Download 删除：${target}？\n不会删除源码、构建记录、Git 历史或已经下载到本地的文件。`));
  $("#delete-target").textContent = target;
  return new Promise(resolve => {
    let confirmed = false;
    const close = () => { cleanup(); resolve(confirmed); };
    const approve = () => { confirmed = true; dialog.close(); };
    const cancel = () => dialog.close();
    const cleanup = () => { dialog.removeEventListener("close", close); $("#confirm-delete").removeEventListener("click", approve); $("#cancel-delete").removeEventListener("click", cancel); };
    dialog.addEventListener("close", close); $("#confirm-delete").addEventListener("click", approve); $("#cancel-delete").addEventListener("click", cancel);
    dialog.showModal(); $("#cancel-delete").focus();
  });
}
artifacts.addEventListener("click", async event => {
  const button = event.target.closest("[data-delete-artifact-id]");
  if (!button || state.busy || !historyMatchesInputs()) return;
  const artifact = state.artifacts.find(item => String(item.id) === button.dataset.deleteArtifactId);
  if (!artifact) return;
  const base = repoBase(), { branch, token } = state;
  setBusy(true, "正在管理产物…");
  try {
    await verifyWorkspace({ fresh: true, requireBuild: false });
    if (!await confirmDelete(artifact)) return;
    if (state.closed || !historyMatchesInputs() || repoBase() !== base || state.branch !== branch || state.token !== token || !state.artifacts.includes(artifact)) {
      throw new Error("仓库、分支或产物信息已变化，请重新打开本次构建。");
    }
    downloadMessage.hidden = false; downloadMessage.dataset.kind = "pending"; downloadMessage.textContent = `正在删除 ${artifact.name}…`;
    await github(`${base}/contents/${encodePath(artifact.path)}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: `Delete ${artifact.path} from iOSForge [skip ci]`, sha: artifact.sha, branch }),
    });
    renderArtifacts(state.artifacts.filter(item => item.id !== artifact.id));
    downloadMessage.dataset.kind = "success";
    downloadMessage.textContent = `已从当前分支的 sources/Download 移除 ${artifact.name}。Git 历史仍可保留副本。源码、构建记录和已下载文件未受影响。`;
    if (!state.artifacts.length && state.phase === "success") setStatus("success", "已完成", "当前列表已无可下载产物", "可在仓库的 sources/Download 查看其他文件。", "empty");
  } catch (error) {
    downloadMessage.hidden = false;
    downloadMessage.dataset.kind = "error";
    downloadMessage.textContent = `未能确认删除结果：${error.message || "网络中断"}。请刷新记录并重新查看本次产物；不要重复点击删除。`;
  } finally { setBusy(false); }
});

// Desktop help opens in a bounded native dialog, not in the form's layout.
// Move the existing nodes (rather than copy them) so live status and handlers survive.
function setupDesktopHelp() {
  if (typeof document.createElement("dialog").showModal !== "function") return;
  const dialog = document.createElement("dialog");
  dialog.className = "help-dialog";
  dialog.setAttribute("aria-labelledby", "help-dialog-title");
  const heading = document.createElement("div"); heading.className = "help-dialog-heading";
  const title = document.createElement("h2"); title.id = "help-dialog-title";
  const close = document.createElement("button"); close.type = "button"; close.className = "secondary-button"; close.textContent = "关闭";
  heading.append(title, close); dialog.append(heading); document.body.append(dialog);
  let origin = null, content = null;
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (origin && content) { origin.append(content); origin.querySelector("summary")?.focus(); }
    origin = content = null;
  });
  document.querySelectorAll("[data-desktop-dialog], #token-help, #upload-preview details").forEach(details => {
    details.addEventListener("toggle", () => {
      if (!details.open || dialog.open) return;
      const body = details.querySelector(":scope > div, :scope > ul");
      if (!body) return;
      origin = details; content = body; title.textContent = details.querySelector("summary").textContent;
      details.open = false; dialog.append(content); dialog.showModal(); close.focus();
    });
  });
}
// Check signed-in build targets separately from the workbench's own deployment.
function createUpdateCenter(tools) {
  const dialog = $("#update-center"), launch = $("#open-updates");
  if (!tools?.compareVersions || !dialog || !launch || !globalThis.location) return;
  const q = name => $("#update-" + name);
  const upstream = "mango6i/iosforge", workflow = "/actions/workflows/upstream-sync.yml";
  const indexPath = "/contents/.github/iosforge-release.json", configPath = "/contents/.github/iosforge-updates.json";
  let webStamp = $('meta[name="iosforge-web"]')?.content;
  const local = webStamp === "local";
  const localCheck = local ? tools.localWebVersion(globalThis.location.href).catch(() => null) : null;
  const enableHint = " 单次更新会临时启用工作流，提交后恢复关闭。请保持页面打开。";
  let generation = 0, target = null, view = null, controls = null, releaseRequest = null;
  let checking = false, saving = false, lastCheck = 0, timer = null, pending = null;
  function preference(key, value) {
    try {
      const name = "iosforge.updates." + key;
      if (value !== undefined) globalThis.localStorage?.setItem(name, value);
      return globalThis.localStorage?.getItem(name);
    } catch { return null; }
  }
  function dot(show) {
    launch.querySelector("i").hidden = !show;
    launch.setAttribute("aria-label", show ? "版本更新，有新版本" : "版本更新");
    launch.title = show ? "有新的 iOSForge 版本，点击查看" : "查看版本与更新设置";
  }
  function status(message, kind = "") {
    q("status").textContent = message;
    q("status").dataset.kind = kind;
  }
  function feedback(message = "", error = false) {
    q("feedback").textContent = message;
    q("feedback").hidden = !message;
    q("feedback").dataset.kind = error ? "error" : "";
  }
  function active(scope) {
    return !state.closed && target === scope && (!scope || (historyMatchesInputs() && state.workspace?.id === scope.id
      && state.workspace.private === scope.private && state.workspace.repository.default_branch === scope.branch
      && repoBase() === scope.base && state.token === scope.token));
  }
  function request(scope, path, options) {
    if (!scope || !active(scope)) throw new Error("仓库或授权已变化，请重新核对。");
    return github(scope.base + path, options);
  }
  function readIndex(scope) {
    return request(scope, indexPath + "?ref=" + encodeURIComponent(scope.branch), {
      headers: { Accept: "application/vnd.github.raw+json" },
    });
  }
  function readWorkflow(scope) {
    return request(scope, workflow).then(item => {
      if (item.path !== ".github/workflows/upstream-sync.yml" || !Number.isSafeInteger(item.id)
          || !["active", "disabled_manually", "disabled_inactivity", "disabled_fork"].includes(item.state)) {
        throw new Error("同步工作流状态异常，请到 Actions 核对。");
      }
      return item;
    });
  }
  async function readConfig(scope) {
    let file;
    try { file = await request(scope, configPath + "?ref=" + encodeURIComponent(scope.branch)); }
    catch (e) { if (e.status === 404) return { mail: true }; throw e; }
    const config = JSON.parse(decodeGitHubText(file.content));
    if (config.version !== 1 || !file.sha || typeof config.notify_via_github !== "boolean") throw new Error("无法识别原有通知设置。");
    return { mail: String(config.repository_id) === String(scope.id) && config.notify_via_github, sha: file.sha, config };
  }
  function lock() {
    const blocked = checking || saving || !!pending || state.busy || state.cleanupBusy || !active(target);
    q("auto").disabled = blocked || !controls?.flow;
    q("mail").disabled = blocked || !controls?.config;
    q("check").disabled = checking || saving || !!pending;
    q("now").disabled = blocked || (view?.differs && !controls?.flow);
    q("later").disabled = checking || saving || !!pending;
  }
  function showVersions(scope, versions, info) {
    const workspace = scope && scope.name.toLowerCase() !== upstream;
    const isSite = /^[a-f0-9]{12}$/.test(webStamp);
    const webOld = isSite && webStamp !== versions.web;
    const differs = !!workspace && versions.changed.length > 0;
    const refresh = !differs && webOld && !(workspace && scope.branch !== state.branch);
    const key = workspace && !refresh ? scope.id : "web";
    const revision = workspace && !refresh ? versions.to : versions.web;
    const previous = preference(key + ".seen");
    const updated = previous && previous !== revision;
    const badge = differs || refresh;
    view = { ...versions, key, revision, refresh, differs };
    const available = preference(key + ".later") !== revision;
    dot(!dialog.open && (badge ? available : !!updated));
    if ((!badge && !previous) || dialog.open) preference(key + ".seen", revision);
    q("installed").textContent = workspace && !refresh ? "v" + versions.from : isSite ? "v" + webStamp : "未识别";
    q("latest").textContent = "v" + revision;
    status(differs ? "发现新版本" : refresh ? "工作台有更新" : !workspace && !isSite ? "主仓库最新版本" :
      updated ? "已更新到最新版本" : "已是最新版本", badge ? "" : "current");
    q("date").textContent = "发布时间 " + new Date(info.published_at).toLocaleString("zh-CN", { hour12: false });
    q("details").href = "https://github.com/mango6i/iOSForge/commit/" + info.commit;
    const notes = (Array.isArray(info.notes) ? info.notes : []).filter(line => typeof line === "string").slice(0, 6);
    q("changes").replaceChildren(...notes.map(line => element("li", "", line.slice(0, 160))));
    if (differs) {
      const categories = new Map();
      for (const path of versions.changed) {
        const label = path.startsWith("web/") ? "网页" : path.startsWith("docs/") ? "指南" :
          path.startsWith(".github/workflows/") ? "工作流" : "构建和维护工具";
        categories.set(label, (categories.get(label) || 0) + 1);
      }
      const details = element("details", "");
      details.append(element("summary", "", "本仓库待同步 · " + [...categories].map(([name, count]) => name + " " + count + " 项").join("，")));
      details.append(element("p", "", versions.changed.join(" · ")));
      const row = element("li", ""); row.append(details); q("changes").append(row);
    } else if (!notes.length) q("changes").append(element("li", "", "本次发布的文件改动可在主仓库详情中查看。"));
    q("now").hidden = !badge;
    q("now").textContent = refresh ? "打开新版工作台" : "立即更新";
    q("later").hidden = !badge;
    q("options").hidden = !workspace || scope.branch !== state.branch;
    if (workspace) {
      const workflowChange = versions.changed.some(path => path.startsWith(".github/workflows/"));
      q("note").textContent = (refresh ? "仓库工具已是最新版本。可在新标签页打开主站，当前页面和文件选择会保留。" :
        scope.branch !== state.branch ? "更新只作用于默认分支。请切换到 " + scope.branch + " 并重新核验。" :
        "仅同步工具和指南。遇到本地修改会停止，保留源码、成品及清理规则。")
        + (workflowChange ? " 工作流文件有变化，需要配置 IOSFORGE_SYNC_TOKEN。" : "")
        + (differs && controls?.flow && controls.flow.state !== "active" ? enableHint : "");
    } else {
      q("note").textContent = local ? "本地副本需自行拉取。请先保存本地改动，再到 Git 仓库运行 git pull --ff-only。打开主站会保留当前页面。" :
        scope ? "这是发布主仓库。主站会随 Pages 发布更新，无需启动副本同步。" :
        "当前显示网页版。填写 Token 并检查自己的仓库后，可查看构建工具版本和自动更新设置。电脑上的 Git 副本仍需手动拉取。";
    }
  }
  function reset() {
    generation++;
    clearTimeout(timer);
    view = controls = target = pending = null;
    lastCheck = 0;
    checking = false;
    dot(false);
    feedback();
    q("target").textContent = "当前工作台";
    q("installed").textContent = q("latest").textContent = "—";
    q("changes").replaceChildren(); q("date").textContent = "";
    q("options").hidden = q("now").hidden = q("later").hidden = true;
    q("auto").checked = q("mail").checked = false;
    q("task").removeAttribute("href");
    q("note").textContent = "";
    status("待检查");
    lock();
  }
  function newest(force) {
    if (force || !releaseRequest || Date.now() - releaseRequest.at > 300000) {
      releaseRequest = { at: Date.now(), value: tools.publicRelease() };
    }
    return releaseRequest.value;
  }
  async function loadOptions(scope, seq) {
    const [flow, config] = await Promise.allSettled([readWorkflow(scope), readConfig(scope)]);
    if (!active(scope) || seq !== generation) return;
    controls = { flow: flow.value, config: config.value };
    q("auto").checked = controls.flow?.state === "active";
    q("mail").checked = !!controls.config?.mail;
    q("task").href = scope.url + workflow;
    if (!controls.flow || !controls.config) feedback([
      !controls.flow && "无法读取同步工作流，请检查 Actions 权限及工作流是否已安装。",
      !controls.config && "通知设置读取失败，已禁止覆盖。"
    ].filter(Boolean).join(" "), true);
  }
  async function check(force = false, marker = null) {
    const scope = target;
    if (!active(scope) || saving || (checking && !force)) return;
    const seq = ++generation;
    checking = true;
    lock();
    if (!pending) feedback();
    status("正在检查版本…");
    const workspace = scope && scope.name.toLowerCase() !== upstream;
    if (scope) {
      q("target").textContent = scope.name + " · " + scope.branch + (scope.private ? " · 私有" : " · 公开");
    }
    const showSettings = workspace && scope.branch === state.branch && dialog.open && !pending;
    if (showSettings) controls = null;
    try {
      const [info, installed, stamp] = await Promise.all([newest(force), workspace ? marker || readIndex(scope) : null, localCheck]);
      if (stamp) webStamp = stamp;
      const versions = await tools.compareVersions(installed, info);
      if (!active(scope) || seq !== generation) return;
      if (showSettings || (dialog.open && workspace && !controls && scope.branch === state.branch && !pending)) await loadOptions(scope, seq);
      if (!active(scope) || seq !== generation) return;
      showVersions(scope, versions, info);
      lastCheck = Date.now();
    } catch (e) {
      if (!active(scope) || seq !== generation) return;
      releaseRequest = null;
      status("暂时无法检查版本", "error");
      feedback(e.status === 404 ? "当前仓库缺少更新清单，请按说明安装新版更新器。" :
        "检查失败，未改动仓库。请检查网络及访问权限后重试。", true);
      view = controls = null;
      q("now").hidden = q("later").hidden = q("options").hidden = true;
      q("note").textContent = "没有取得可核验的最新版本，已停止本次检查。";
    } finally {
      if (seq === generation) { checking = false; lock(); }
    }
  }
  function attach(repository, marker) {
    if (!repository.default_branch || state.closed) { reset(); return; }
    if (target && active(target) && target.branch === repository.default_branch) return;
    reset();
    target = { name: repository.full_name, branch: repository.default_branch, base: repoBase(), id: repository.id,
      url: "https://github.com/" + repository.full_name, private: repository.private, token: state.token };
    check(false, marker);
  }
  function stopped(scope) {
    return !active(scope) || scope?.branch !== state.branch || state.busy || state.cleanupBusy;
  }
  async function follow(scope, id, count = 0) {
    if (!active(scope) || !pending) return;
    try {
      if (id) {
        const run = await request(scope, "/actions/runs/" + id);
        if (!active(scope) || !pending) return;
        if (run.id !== id || run.head_branch !== scope.branch || run.path !== ".github/workflows/upstream-sync.yml") throw new Error();
        if (run.status === "completed" && run.conclusion !== "success") {
          pending = null;
          status("同步未成功", "error");
          feedback("本次同步未成功，请打开同步记录查看冲突、权限或网络错误。", true);
          lock();
          return;
        }
      }
      const mark = await readIndex(scope);
      const info = await newest(false);
      const versions = await tools.compareVersions(mark, info);
      if (!active(scope) || !pending) return;
      if (!versions.changed.length) {
        pending = null;
        showVersions(scope, versions, info);
        feedback("已重新核对默认分支，工具已更新。" + (mark.profile === "build-only" ? "" : "独立网页还需等待 Pages 发布完成。"));
        lock();
        return;
      }
    } catch { /* A transient read error must not start a second update. */ }
    if (!active(scope) || !pending) return;
    if (count >= 18) {
      pending = null;
      status("更新结果待核对");
      feedback("仍未确认更新结果，请打开同步记录核对，再点“检查更新”。", true);
      lock();
    } else timer = setTimeout(() => follow(scope, id, count + 1), 5000);
  }
  async function perform(action, desired) {
    const scope = target;
    if (saving || checking || pending || !scope || !controls || stopped(scope) || !view) { lock(); return; }
    const expected = controls;
    const send = (path, options) => request(scope, path, options);
    saving = true;
    lock();
    setBusy(true, "正在更新仓库设置…");
    feedback(action === "sync" ? "正在提交更新请求，请保持页面打开…" : "正在保存设置…");
    try {
      const repo = await send("");
      if (repo.id !== scope.id || repo.default_branch !== scope.branch || repo.private !== scope.private ||
          repo.full_name?.toLowerCase() !== scope.name.toLowerCase()) throw new Error("仓库或默认分支已变化，请重新检查。");
      if (action === "mail") {
        const cfg = await readConfig(scope);
        if (cfg.sha !== expected.config.sha) throw new Error("通知设置已变化，请重新检查后再操作。");
        const value = { ...cfg.config, version: 1, repository_id: scope.id, notify_via_github: desired };
        await send(configPath, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          branch: scope.branch, message: "Update iOSForge notification preference [skip ci]",
          content: utf8Base64(JSON.stringify(value, null, 2) + "\n"), sha: cfg.sha,
        }) });
        const saved = await readConfig(scope);
        if (saved.mail !== desired || !saved.sha || saved.config?.repository_id !== scope.id) throw new Error("通知设置暂未核实，请重新检查。");
        expected.config = saved;
        feedback(desired ? "更新成功提醒已开启。首次安装新版更新器后，从下一次工具更新开始通知。" : "更新成功提醒已关闭。");
      } else {
        const flow = await readWorkflow(scope);
        if (flow.id !== expected.flow.id || flow.state !== expected.flow.state) throw new Error("同步工作流状态已变化，请重新检查。");
        if (action === "auto") {
          if (desired !== (flow.state === "active")) await send(workflow + (desired ? "/enable" : "/disable"), { method: "PUT" });
          const saved = await readWorkflow(scope);
          if ((saved.state === "active") !== desired) throw new Error("自动更新设置暂未核实，请重新检查。");
          expected.flow = saved;
          if (view?.differs) {
            q("note").textContent = q("note").textContent.replace(enableHint, "") + (desired ? "" : enableHint);
          }
          feedback(desired ? "自动更新已开启，GitHub 定时检查可能延迟。" : "自动更新已关闭，已启动的任务会继续运行。");
        } else {
          const [mark, info] = await Promise.all([readIndex(scope), newest(true)]);
          const versions = await tools.compareVersions(mark, info);
          if (view?.from !== versions.from || view?.to !== versions.to || !versions.changed.length) {
            throw new Error("版本已变化，请重新检查后再决定是否更新。");
          }
          const id = await tools.dispatchUpdate(send, workflow, scope.branch, flow.state === "active");
          if (!active(scope)) return;
          pending = { id };
          if (id) q("task").href = scope.url + "/actions/runs/" + id;
          feedback("已提交同步请求，正在核对实际版本。可以关闭弹窗。");
          status("正在同步工具…");
          timer = setTimeout(() => follow(scope, id), 4000);
        }
      }
    } catch (e) {
      if (active(scope)) {
        controls = null;
        status("请重新核对更新状态", "error");
        q("now").hidden = true;
        feedback(e.uncertain ? "提交响应中断，请检查同步记录和当前设置，避免重复提交。" :
          e.status === 403 ? "GitHub 拒绝操作。请检查 Actions、Contents 的读写权限及仓库设置。" :
          e.message + " 请点“检查更新”核对。", true);
      }
    } finally {
      saving = false;
      if (active(scope)) {
        q("auto").checked = expected.flow?.state === "active";
        q("mail").checked = !!expected.config?.mail;
      }
      setBusy(false);
      lock();
    }
  }
  launch.addEventListener("click", () => {
    if (!dialog.open) dialog.showModal();
    dot(false);
    if (!pending && !saving) check();
  });
  dialog.addEventListener("close", () => {
    if (view?.differs || view?.refresh) dot(preference(view.key + ".later") !== view.revision);
  });
  q("close").addEventListener("click", () => dialog.close());
  q("check").addEventListener("click", () => check(true));
  q("later").addEventListener("click", () => {
    if (!view) return;
    preference(view.key + ".later", view.revision);
    dialog.close();
  });
  q("now").addEventListener("click", () => {
    if (view?.differs) perform("sync");
    else if (view?.refresh) globalThis.open("https://mango6i.github.io/iOSForge/", "_blank", "noopener,noreferrer");
  });
  q("auto").addEventListener("change", () => perform("auto", q("auto").checked));
  q("mail").addEventListener("change", () => perform("mail", q("mail").checked));
  const background = () => {
    if (!document.hidden && !dialog.open && !pending && !state.closed && !state.busy && Date.now() - lastCheck > 900000) check();
  };
  document.addEventListener("visibilitychange", background);
  globalThis.window?.setInterval?.(background, 15 * 60 * 1000);
  return { attach, reset, check, lock };
}

state.updates = createUpdateCenter(globalThis.IOSForgeRepositories);
setupDesktopHelp();
applyHostingIdentity(globalThis.IOSForgeHosting?.defaults());
updateIpaFields();
updateLinks();
updateSourceMode();
resetCleanupSettings();
globalThis.window?.addEventListener?.("load", async () => {
  pageLoaded = true;
  state.updates?.check();
  const repo = repoInput.value, branch = branchInput.value, preview = cleanupPreviewSequence;
  const identity = await globalThis.IOSForgeHosting?.read();
  if (state.closed || tokenInput.value.trim() || preview !== cleanupPreviewSequence || repoInput.value !== repo || branchInput.value !== branch) return;
  if (identity && !state.busy) applyHostingIdentity(identity);
  loadPublicCleanupSettings();
});
globalThis.window?.addEventListener?.("pagehide", () => { state.closed = true; state.token = ""; tokenInput.value = ""; selectedSource = null; selectedRuns.clear(); invalidateWorkspace(); });
