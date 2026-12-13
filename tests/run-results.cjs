const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const app = fs.readFileSync(require('node:path').join(__dirname, '../web/app.js'), 'utf8');
const code = app.slice(app.indexOf('function runsQuery()'), app.indexOf('submitButton.addEventListener'));
async function longPluginLog() {
  const context = vm.createContext({ TextDecoder, Uint8Array });
  const logs = fs.readFileSync(require('node:path').join(__dirname, '../web/build-logs.js'), 'utf8');
  vm.runInContext(logs, context);
  const { readTail, errorContext, clean } = context.IOSForgeLogs;
  const marker = 'Plugin.xm:88:13: fatal error: MissingHeader.h';
  const raw = 'Build: compiling\n'.repeat(8000) + marker + '\n{"secret":"masked example"}\n'
    + '-----BEGIN PRIVATE KEY-----\n' + 'confidential\n'.repeat(30000) + '-----END PRIVATE KEY-----\n'
    + 'more output\n'.repeat(40000) + 'make[2]: *** failed\n'.repeat(2500) + 'gmake: *** Error 2';
  for (const response of [new Response(raw), { text: async () => raw }]) {
    const window = await readTail(response);
    assert(window.clipped && window.text.length <= 350000);
    assert(!window.text.includes('masked example') && !window.text.includes('confidential'));
    const report = errorContext(window.text);
    assert(report.includes(marker));
    assert(report.endsWith('gmake: *** Error 2'));
    assert(report.length <= 35000);
  }
  assert.equal(errorContext('Build: unrelated step'), '');
  assert(!clean('password="not public"').includes('not public'));
}
async function interruptedDispatch(mode) {
  const requestId = 'c'.repeat(24);
  const state = { repo: { owner: 'owner', name: 'Private' }, branch: 'main', token: 'fixture', requestId,
    workspace: { id: 12, private: true } };
  const statuses = [], posted = [], displayed = [];
  const run = { id: 45, status: 'completed', conclusion: 'failure', head_branch: 'main',
    display_title: 'iOSForge · dylib · main · ' + requestId };
  let queries = 0;
  const respond = (data, status = 200) => ({ ok: status < 300, status, json: async () => data });
  const context = vm.createContext({
    state, Intl, Date, encodeURIComponent, setTimeout: callback => queueMicrotask(callback),
    repoBase: () => '/repos/owner/Private', setStatus: (...args) => statuses.push(args),
    renderRun: value => displayed.push(value), buildLogs: { update() {} },
    fetch: async (url, options) => {
      if (url.endsWith('/owner/Private')) {
        if (mode === 'preflight') throw new TypeError('network');
        return respond({ id: 12, full_name: 'owner/Private', private: true, owner: { type: 'User', login: 'owner' } });
      }
      if (url.endsWith('/dispatches')) {
        posted.push(JSON.parse(options.body));
        if (mode === 'gateway') return respond({}, 502);
        if (mode === 'denied') return respond({}, 403);
        if (mode === 'truncated') return { ok: true, status: 200, json: async () => { throw new SyntaxError('EOF'); } };
        throw new TypeError('network');
      }
      if (url.includes('/contents/')) return respond(null, 404);
      assert(url.includes('/workflows/build.yml/runs?'));
      queries++;
      if (mode === 'offline' && queries <= 3) return respond(null, 503);
      if (mode === 'switch') state.branch = 'other';
      return respond({ workflow_runs: [
        { ...run, id: 23, head_branch: 'other' },
        { ...run, id: 24, display_title: 'iOSForge · deb · main · unrelated' },
        ...(mode === 'missing' ? [] : [run]),
      ] });
    },
  });
  vm.runInContext(app.slice(app.indexOf('async function githubOnce('), app.indexOf('function utf8Base64(')) + code, context);
  const request = context.dispatchBuild({ request_id: requestId, build_type: 'dylib' });
  if (mode === 'preflight' || mode === 'denied') {
    await assert.rejects(request, error => !error.uncertain);
    assert.equal(posted.length, mode === 'preflight' ? 0 : 1);
    return;
  }
  assert.equal(await request, false);
  await context.waitForRun({ confirming: true });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].inputs.request_id, requestId);
  if (mode === 'missing') {
    assert.equal(queries, 8);
    assert.equal(statuses.at(-1)[4], 'confirming');
    assert(statuses.at(-1)[3].includes(requestId));
  } else if (mode === 'switch') {
    assert.equal(displayed.length, 0);
    assert.equal(statuses.length, 0);
  } else {
    assert.deepEqual(displayed.map(item => item.id), [45]);
    assert.equal(statuses.at(-1)[1], '构建失败');
    if (mode === 'offline') assert.equal(queries, 4);
  }
}
async function scenario({ conclusion = 'failure', archived = false, skew = 3600000, wrongRepository = false, mismatch = false } = {}) {
  const id = 'a'.repeat(24), statuses = [], displayed = [], state = { repo: { owner: 'owner', name: 'Private' }, branch: 'main', token: 'fixture', requestId: id, startedAt: Date.now() + skew, knownRuns: new Set([9]) };
  const receipt = { repository: wrongRepository ? 'other/Public' : 'owner/Private', id: 9, run_number: 1, path: '.github/workflows/build.yml', event: 'workflow_dispatch', archived: true, status: 'completed', conclusion, head_branch: 'main', request_id: id };
  const run = { ...receipt, archived: false, created_at: new Date(Date.now() - 60000).toISOString(), display_title: 'iOSForge · deb · main · ' + (mismatch ? 'b'.repeat(24) : id) };
  let queries = 0;
  const c = vm.createContext({ state, Intl, Date, encodeURIComponent, setTimeout: fn => queueMicrotask(fn), repoBase: () => '/repos/owner/Private',
    decodeGitHubText: value => Buffer.from(value, 'base64').toString('utf8'),
    github: async path => {
      if (path.includes('/contents/')) return { content: Buffer.from(JSON.stringify({ version: 1, date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), build_results: [receipt] })).toString('base64') };
      if (path.endsWith('/actions/runs/9')) { if (archived) throw Object.assign(Error('gone'), { status: 404 }); return run; }
      assert(path.includes('per_page=100')); queries++; return { workflow_runs: archived ? [] : [run] };
    }, renderRun: value => displayed.push(value), loadCurrentOutputs: async () => ({ items: [{ name: 'Actual.deb' }], shared: false }), renderArtifacts() {},
    runMeta: {}, actionsLink: {}, setStatus: (...args) => statuses.push(args), buildLogs: { update: value => displayed.push(value), showSavedResult: value => displayed.push(value) } });
  if (archived && !mismatch) state.runId = 9;
  vm.runInContext(code, c); await c.waitForRun(); return { statuses, displayed, queries };
}
async function outputScenario({ manifest = true, empty = false } = {}) {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'].map(char => char.repeat(40));
  const [head, root, sources, download, expected, replaced] = ids;
  const treeEntry = (path, sha) => ({ path, type: 'tree', mode: '040000', sha });
  const file = (path, sha) => ({ path, type: 'blob', sha });
  const c = vm.createContext({
    state: { branch: 'feature/test', token: 'fixture' }, repoBase: () => '/repos/owner/Private',
    decodeGitHubText: value => value,
    github: async url => {
      const path = url.replace('/repos/owner/Private', '');
      if (path === `/contents/.github/iosforge-runs/9.json?ref=${head}`) {
        if (!manifest) throw Object.assign(new Error('missing'), { status: 404 });
        return { content: JSON.stringify({ run_id: 9, repository: 'owner/Private', branch: 'feature/test', outputs: empty ? [] : [
          { path: 'sources/Download/Actual.deb', sha: expected }, { path: 'sources/Download/Older.ipa', sha: expected },
        ] }) };
      }
      return {
        '/git/ref/heads/feature%2Ftest': { object: { sha: head } },
        [`/git/commits/${head}`]: { tree: { sha: root } },
        [`/git/trees/${root}`]: { tree: [treeEntry('sources', sources)] },
        [`/git/trees/${sources}`]: { tree: [treeEntry('Download', download)] },
        [`/git/trees/${download}`]: { tree: [file('Actual.deb', expected), file('Older.ipa', replaced), file('Other.dylib', expected)] },
      }[path];
    }
  });
  vm.runInContext(app.slice(app.indexOf('async function loadCurrentOutputs('), app.indexOf('function renderArtifacts(')), c);
  const result = await c.loadCurrentOutputs({ event: 'workflow_dispatch', id: 9 });
  return { names: Array.from(result.items, item => item.name), shared: result.shared };
}
(async () => {
  await longPluginLog();
  console.log('PASS early compiler errors, final make status and secret masking in long logs');
  for (const mode of ['network', 'gateway', 'offline', 'truncated', 'switch', 'missing', 'preflight', 'denied']) {
    await interruptedDispatch(mode);
  }
  console.log('PASS interrupted dispatch reconciliation, matching request IDs and no duplicate POST');
  for (const conclusion of ['success', 'failure', 'timed_out', 'cancelled']) {
    for (const skew of [-86400000, 86400000]) {
      const result = await scenario({ conclusion, skew }); assert.equal(result.queries, 1, 'exact request id survives arbitrary clock skew and baseline list overlap');
      assert(result.displayed.some(run => run.id === 9));
      assert(result.statuses.at(-1)[0] === (conclusion === 'success' ? 'success' : conclusion === 'cancelled' ? 'idle' : 'error'));
    }
  }
  for (const conclusion of ['success', 'failure']) {
    const result = await scenario({ archived: true, conclusion }); assert(result.statuses.at(-1)[1].includes('已清理')); assert(result.displayed[0].archived);
  }
  const other = await scenario({ archived: true, wrongRepository: true }); assert(!other.displayed.length); assert(other.statuses.at(-1)[1].includes('待核对'));
  const mismatch = await scenario({ mismatch: true, wrongRepository: true }); assert.equal(mismatch.queries, 24); assert(!mismatch.displayed.length);
  assert.deepEqual(await outputScenario(), { names: ['Actual.deb'], shared: false });
  assert.deepEqual(await outputScenario({ empty: true }), { names: [], shared: false });
  assert.deepEqual(await outputScenario({ manifest: false }), { names: ['Actual.deb', 'Older.ipa', 'Other.dylib'], shared: true });
  console.log('PASS request identity without client clock assumptions, explicit terminal states, cleaned-result recovery and cross-repository isolation');
})().catch(error => { console.error(error); process.exitCode = 1; });
