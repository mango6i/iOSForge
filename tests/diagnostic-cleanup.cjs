const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const app = fs.readFileSync(require('node:path').join(__dirname, '../web/app.js'), 'utf8');
const source = app.slice(app.indexOf('async function removeRunDiagnostics('), app.indexOf('$("#delete-selected-runs").addEventListener'));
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
