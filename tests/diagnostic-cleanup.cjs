const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const app = fs.readFileSync(require('node:path').join(__dirname, '../web/app.js'), 'utf8');
const source = app.slice(app.indexOf('async function removeRunDiagnostics('), app.indexOf('$("#delete-selected-runs").addEventListener'));
function checkCleanupNotifications() {
  const context = vm.createContext({});
  vm.runInContext(app.match(/^const cleanupDefaults = .*;$/m)[0] + '\n' +
    app.slice(app.indexOf('function cleanupConfig('), app.indexOf('function cachedCleanupConfig(')), context);
  assert.equal(context.cleanupConfig(null).notify_cleanup, true);
  for (const value of [false, true]) {
    assert.equal(context.cleanupConfig({ notify_via_github: value }).notify_cleanup, value);
    const config = context.cleanupConfig({ notify_via_github: value, notify_cleanup: !value });
    assert.equal(config.notify_cleanup, !value);
    assert.equal(config.notify_via_github, value);
    assert(context.cleanupNotificationSummary(config).includes(value ? '清理完成通知已关闭' : '清理完成通知已开启'));
  }
  const logs = fs.readFileSync(require('node:path').join(__dirname, '../web/build-logs.js'), 'utf8');
  const entries = ['posted', 'disabled', 'muted', 'unconfirmed', undefined].map((cleanup_notice, i) => ({
    cleanup_run_id: 1, cleanup_notice, timestamp: String(i), deleted_run_ids: [i],
  }));
  const viewer = vm.createContext({ cleanupRecord: { entries }, cleanupChecks: () => [], exactTime: s => s, cleanupError: '' });
  vm.runInContext(logs.slice(logs.indexOf('function cleanupSections('), logs.indexOf('function sections(')), viewer);
  const all = viewer.cleanupSections(false)[0][1];
  for (const msg of ['GitHub 已发布清理完成通知', '清理完成通知已关闭', '均未开启通知', '未能确认 GitHub']) assert(all.includes(msg));
  const errors = viewer.cleanupSections(true)[0][1];
  assert(errors.includes('未能确认 GitHub') && !errors.includes('已发布清理完成通知'));
  viewer.cleanupRecord.checks = [{ cleanup_run_id: 1, result: 'retry_pending', detail: 'The branch changed during cleanup; no cleanup commit was applied.' }];
  viewer.cleanupChecks = () => [{ id: 1, status: 'completed', conclusion: 'failure' }];
  viewer.clean = value => value || '';
  viewer.context = {};
  assert(viewer.cleanupSections(true).at(-1)[1].includes('本次没有提交文件删除'));
  viewer.cleanupChecks = () => [{ id: 1, status: 'completed', conclusion: 'success' }];
  entries.forEach(item => { item.actions_runs_deleted = 1; });
  assert(viewer.cleanupSections(false).at(-1)[1].includes('任务记录 5 条'));
  viewer.cleanupChecks = () => [{ id: 1, run_number: 93, status: 'completed', conclusion: 'failure' },
    { id: 2, run_number: 94, status: 'completed', conclusion: 'success' }];
  viewer.cleanupRecord.entries = [{cleanup_run_id: 2, cleanup_notice: 'posted', repository_items_deleted: 2}];
  const checks = viewer.cleanupSections(false).at(-1)[1];
  assert(checks.includes('历史记录') && !checks.includes('将在下次检查重试'));
  assert(checks.slice(checks.indexOf('#94')).includes('GitHub 已发布清理完成通知'));
  assert(!viewer.cleanupSections(true).at(-1)[1].includes('#94'));
}
async function checkCleanupPreview() {
  let resolvePublic, resolvePrivate, previews = 0, rendered = [];
  const c = vm.createContext({
    state: {branch:'main', token:''}, tokenInput: {value:''}, repoInput: {value:'owner/Build'}, branchInput: {value:'main'},
    cleanupPreviewSequence: 0, cleanupConfigPath: '.github/iosforge-cleanup.json', buildLogs: null,
    repoBase: () => '/repos/owner/Build', parseRepo: () => ({owner:'owner',name:'Build'}), currentCleanupKey: () => 'owner/build@main',
    setCleanupState() {}, rememberCleanupConfig() {}, cachedCleanupConfig: () => null,
    resetCleanupSettings: () => rendered.push('reset'), showCleanupConfig: value => { rendered.push(value.success_retention_minutes); return value; },
    cleanupRetentionLabel: String, cleanupNotificationSummary: () => '', encodePath: s => s, decodeGitHubText: s => s,
    fetch: () => { previews++; return new Promise(resolve => { resolvePublic = resolve; }); },
    github: () => new Promise(resolve => { resolvePrivate = resolve; }),
  });
  vm.runInContext(app.slice(app.indexOf('async function loadCleanupSettings('), app.indexOf('function schedulePublicCleanupSettings(')), c);
  const publicRead = c.loadPublicCleanupSettings();
  c.state.token = c.tokenInput.value = 'fixture';
  const privateRead = c.loadCleanupSettings();
  await c.loadPublicCleanupSettings();
  assert.equal(previews, 1, 'a scheduled preview cannot displace the verified settings');
  resolvePublic({ ok: false }); await publicRead;
  resolvePrivate({ content: JSON.stringify({ enabled: true, success_retention_minutes: 2 }) }); await privateRead;
  assert.deepEqual(rendered, [2]);
  c.state.token = c.tokenInput.value = '';
  const late = c.loadPublicCleanupSettings();
  c.tokenInput.value = 'another fixture';
  resolvePublic({ok:true, json:async () => ({content: JSON.stringify({success_retention_minutes: 60})})});
  await late; assert.deepEqual(rendered, [2], 'late anonymous response is ignored even before token detection');
}
async function checkCleanupView() {
  const project = { path: 'sources/Demo', name: 'Demo', sha: 'old' };
  const output = { path: 'sources/Download/Demo.ipa', sha: 'old' };
  const other = { path: 'sources/Download/Other.ipa', sha: 'live' };
  const state = { token: 'fixture', branch: 'main', workspace: {}, runId: 88, projects: [project], artifacts: [output, other] };
  const select = { value: 'Demo', prepend() {} }, message = {}, downloadMessage = { dataset: {} };
  const entry = { cleanup_run_id: 94, timestamp: 't1', removed_paths: [project.path, output.path] };
  let reads = 0, data = [{...project, sha: 'new'}], hold;
  const c = vm.createContext({ state, historyMatchesInputs: () => true, repoBase: () => '/repos/owner/Private',
    $: id => id === '#project-list' ? select : message, github() {}, updateProjectControls() {}, element: () => ({}),
    IOSForgeUpload: { listProjects: async () => {
      reads++;
      if (data instanceof Error) throw data;
      if (!data) return new Promise(resolve => { hold = resolve; });
      return { projects: data };
    } },
    loadCurrentOutputs: async () => ({ items: [{...output, sha: 'new'}, other, {path: 'unrelated'}] }),
    renderProjects: text => { message.textContent = text; },
    renderArtifacts: items => { state.artifacts = items; }, downloadMessage,
  });
  vm.runInContext(app.slice(app.indexOf('const checkedCleanupViews'), app.indexOf('function confirmProjectDeletion(')), c);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  c.reconcileCleanup([{ removed_paths: ['sources/Other'] }]);
  assert.equal(reads, 0);
  c.reconcileCleanup([entry]); c.reconcileCleanup([entry]); await tick();
  assert.equal(state.projects[0].sha, 'new', 'same path re-upload must survive');
  assert.equal(select.value, '', 'do not arm deletion of a different project version');
  assert.deepEqual(state.artifacts, [other], 'discard stale download without adding unrelated files');
  c.reconcileCleanup([entry]); await tick(); assert.equal(reads, 1);
  data = Error('offline');
  entry.timestamp = 't2'; c.reconcileCleanup([entry]); await tick();
  assert.equal(state.projects[0].sha, 'new'); assert(message.textContent.includes('保留上次列表'));
  data = null; c.reconcileCleanup([entry]);
  state.branch = 'other'; hold({ projects: [] }); await tick();
  assert.equal(state.projects.length, 1, 'late response from a previous branch');
  state.branch = 'main'; data = [];
  c.reconcileCleanup([entry]); await tick(); assert.equal(state.projects.length, 0);
  assert.equal(reads, 4);
}
async function checkSavedAttempt() {
  const base = '/repos/owner/Private', branch = 'main';
  const target = { id: 9, repository: 'owner/Private', head_branch: branch, archived: true, path: '.github/workflows/build.yml',
    status: 'completed', event: 'workflow_dispatch', run_attempt: 1, head_sha: 'a'.repeat(40), conclusion: 'failure' };
  let writes = 0, reads = 0;
  const c = vm.createContext({ state: { branch }, historyMatchesInputs: () => true, repoBase: () => base,
    decodeGitHubText: text => text, utf8Base64: text => text,
    github: async (url, options) => {
      if (!options) {
        const record = { ...target, run_attempt: ++reads };
        return { sha: String(reads), content: JSON.stringify({ version: 1, entries: [], build_results: [record] }) };
      }
      writes++;
      throw Object.assign(Error('new attempt'), { status: 409 });
    },
  });
  vm.runInContext(source, c);
  await assert.rejects(c.removeSavedBuildResults([target], base, branch, 'owner/private'), /已变化/);
  assert.equal(reads, 2);
  assert.equal(writes, 1, 'A rerun that arrived after confirmation must survive the retry');
}
async function check(options = {}) {
  const state = { token: 'test-token', closed: false, branch: 'main', repo: { owner: 'owner', name: 'Private' } };
  let manifest = { run_id: 9, branch: 'main', repository: 'owner/Private', source: { path: 'sources/工程', sha: 'a'.repeat(40) }, outputs: [{ path: 'keep.deb' }], diagnostics: { jobs: [{ text: 'make: *** Stop' }] }, ...options.manifest };
  const writes = []; let reads = 0;
  const c = vm.createContext({ state, TextEncoder, TextDecoder, Uint8Array, atob, btoa, repoBase: () => '/repos/owner/Private', github: async (path, request) => {
    assert(path.startsWith('/repos/owner/Private/contents/.github/iosforge-runs/9.json'));
    if (!request) {
      reads++;
      if (options.missing) throw Object.assign(Error('missing'), { status: 404 });
      if (options.switchContext) state.branch = 'other';
      return { sha: String(reads), content: Buffer.from(JSON.stringify(manifest)).toString('base64') };
    }
    assert.equal(request.method, 'PUT');
    if (options.conflict && reads === 1) { manifest.outputs.push({ path: 'newer.ipa' }); throw Object.assign(Error('conflict'), { status: 409 }); }
    const payload = JSON.parse(request.body); assert.equal(payload.branch, 'main');
    manifest = JSON.parse(Buffer.from(payload.content, 'base64').toString('utf8')); writes.push(manifest);
  } });
  vm.runInContext(source, c);
  let error;
  try { await c.removeRunDiagnostics([9], '/repos/owner/Private', 'main'); } catch (value) { error = value; }
  return { writes, reads, error };
}
(async () => {
  checkCleanupNotifications();
  await checkCleanupPreview();
  await checkCleanupView();
  await checkSavedAttempt();
  const normal = await check(); assert.equal(normal.writes.length, 1); assert(!normal.error);
  assert.equal(normal.writes[0].source.path, 'sources/工程'); assert.equal(normal.writes[0].outputs[0].path, 'keep.deb'); assert(!('diagnostics' in normal.writes[0]));
  const retry = await check({ conflict: true }); assert.equal(retry.writes[0].outputs.length, 2);
  const missing = await check({ missing: true }); assert.equal(missing.writes.length, 0); assert(!missing.error);
  for (const options of [{ switchContext: true }, { manifest: { repository: 'other/Public' } }, { manifest: { run_id: 10 } }, { manifest: { branch: 'other' } }]) {
    const result = await check(options); assert(result.error); assert.equal(result.writes.length, 0);
  }
  console.log('PASS scoped diagnostic deletion, retained source/output ownership, concurrent merge, missing metadata and session isolation');
})().catch(error => { console.error(error); process.exitCode = 1; });
