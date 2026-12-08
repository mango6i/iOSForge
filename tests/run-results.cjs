const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const app = fs.readFileSync(require('node:path').join(__dirname, '../web/app.js'), 'utf8');
const code = app.slice(app.indexOf('function runsQuery()'), app.indexOf('submitButton.addEventListener'));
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
