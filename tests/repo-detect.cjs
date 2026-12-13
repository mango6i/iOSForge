const assert = require('node:assert/strict');
const { discover } = require('../web/host-context.js');
const user = { id: 5, login: 'owner' };
const repo = (id, name, privateRepo = true) => ({ id, full_name: `owner/${name}`, private: privateRepo, default_branch: 'main', owner: { ...user, type: 'User' }, permissions: { push: true } });
async function fixture(repositories, { deny = [], network = [], changedVisibility = [], preferred = '', scanAll = false } = {}) {
  const calls = [];
  const result = await discover({ token: 'fixture-only-token', preferred, scanAll, fetch: async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.headers.Authorization, 'Bearer fixture-only-token');
    assert.equal(new URL(url).origin, 'https://api.github.com');
    const path = new URL(url).pathname;
    const response = (data, status = 200) => ({ ok: status < 300, status, json: async () => data });
    if (path === '/user') return response(user);
    if (path === '/user/repos') return response(repositories);
    const target = repositories.find(r => path === '/repos/' + r.full_name || path.startsWith('/repos/' + r.full_name + '/'));
    assert(target);
    if (network.includes(target.id)) throw new TypeError('Failed to fetch');
    if (path.endsWith('/contents/.github/iosforge-release.json')) {
      assert.equal(options.headers.Accept, 'application/vnd.github.raw+json');
      return response({ version: 1, upstream: 'mango6i/iOSForge', files: { '.github/workflows/build.yml': 'fixture' } });
    }
    if (path.endsWith('/workflows/build.yml')) return response({ id: 20, state: 'active' });
    if (path.endsWith('/git/blobs')) {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { content: '', encoding: 'utf-8' }, 'Permission probe cannot contain source or change a branch');
      return deny.includes(target.id) ? response({}, 403) : response({ sha: 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391' }, 201);
    }
    return response({ ...target, ...(changedVisibility.includes(target.id) ? { private: !target.private } : {}) });
  } });
  assert(!JSON.stringify(result).includes('fixture-only-token'));
  return { result, calls };
}
async function versionCenter() {
  const { publicRelease, compareVersions, dispatchUpdate, localWebVersion } = require('../web/host-context.js');
  const hashes = {};
  const readLocal = async (url, options) => {
    const u = new URL(url);
    assert.equal(u.origin, 'http://localhost:8767');
    assert.equal(options.credentials, 'omit');
    assert(!u.search);
    const text = require('node:fs').readFileSync(require('node:path').join(__dirname, '../web', u.pathname), 'utf8');
    hashes['web' + u.pathname] = require('node:crypto').createHash('sha256').update(text.replace(/\r\n/g, '\n').replace(/\n+$/, '') + '\n').digest('hex');
    return { ok: true, text: async () => text };
  };
  const stamp = await localWebVersion('http://localhost:8767/index.html?repo=private', readLocal);
  const marker = require('../.github/iosforge-release.json');
  assert.deepEqual(Object.keys(hashes).sort(), Object.keys(marker.files).filter(name => name.startsWith('web/')).sort());
  assert.equal(stamp, (await compareVersions(null, { ...marker, files: { ...marker.files, ...hashes } })).web);
  assert.equal(await localWebVersion('https://external.example/index.html', readLocal), null);
  const flow = '.github/workflows/upstream-sync.yml';
  const full = { version: 1, upstream: 'mango6i/iOSForge', profile: 'full', commit: 'f'.repeat(40),
    published_at: '2026-12-13T00:00:00Z', files: { [flow]: 'a'.repeat(64), '.github/workflows/build.yml': 'b'.repeat(64),
      'web/app.js': 'c'.repeat(64), '.github/workflows/pages.yml': 'd'.repeat(64), 'iosforge/cli.py': 'e'.repeat(64) },
    documentation: { 'docs/private-build.md': '0'.repeat(64) } };
  const build = { ...full, profile: 'build-only', files: { [flow]: full.files[flow],
      'iosforge/cli.py': full.files['iosforge/cli.py'], '.github/workflows/build.yml': full.files['.github/workflows/build.yml'] } };
  const published = await publicRelease(async (url, options) => {
    assert.equal(url, 'https://mango6i.github.io/iOSForge/updates.json');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
    assert(!options.headers);
    return { ok: true, json: async () => full };
  });
  const view = await compareVersions(build, published);
  assert.equal(view.from, view.to);
  assert.equal(view.changed.length, 0);
  assert.match(view.web, /^[0-9a-f]{12}$/);
  const webChange = { ...full, files: { ...full.files, 'web/app.js': '9'.repeat(64) } };
  assert.deepEqual((await compareVersions(build, webChange)).changed, []);
  assert.deepEqual((await compareVersions(full, webChange)).changed, ['web/app.js']);
  assert.deepEqual((await compareVersions(build, { ...full, documentation: {} })).changed, ['docs/private-build.md']);
  await assert.rejects(compareVersions(build, { ...full, upstream: 'someone/other' }));
  await assert.rejects(compareVersions(build, { ...full, files: { ...full.files, 'sources/Private': '1'.repeat(64) } }));
  await assert.rejects(compareVersions(build, { ...full, documentation: { 'web/app.js': '1'.repeat(64) } }));
  await assert.rejects(publicRelease(async () => ({ ok: false })));
  const path = '/actions/workflows/upstream-sync.yml';
  for (const active of [false, true]) for (const dropped of [false, true]) {
    const calls = [];
    const result = dispatchUpdate(async (url, request) => {
      calls.push(url.slice(path.length));
      if (url.endsWith('/dispatches')) {
        assert.equal(request.method, 'POST');
        assert.deepEqual(JSON.parse(request.body), { ref: 'release/main' });
        if (dropped) throw Error('network');
        return { workflow_run_id: 101 };
      }
      assert.equal(request.method, 'PUT');
    }, path, 'release/main', active);
    if (dropped) await assert.rejects(result, /network/);
    else assert.equal(await result, 101);
    assert.deepEqual(calls, active ? ['/dispatches'] : ['/enable', '/dispatches', '/disable']);
  }
  await assert.rejects(dispatchUpdate(async url => {
    if (url.endsWith('/disable')) throw Error('denied');
  }, path, 'main', false), /恢复关闭/);
  const interrupted = [];
  await assert.rejects(dispatchUpdate(async url => {
    interrupted.push(url.slice(path.length));
    if (url.endsWith('/enable')) throw Object.assign(Error('interrupted'), { uncertain: true });
  }, path, 'main', false), /interrupted/);
  assert.deepEqual(interrupted, ['/enable', '/disable']);
  console.log('PASS public feed privacy, release profiles, file-level changes, manual sync, no repeated dispatch and restore on error');
}

async function main() {
  await versionCenter();
  const publicRepo = repo(1, 'iOSForge', false), privateRepo = repo(2, 'iOSForge-PrivateBuild');
  assert.equal((await fixture([publicRepo])).result.repositories[0].private, false, 'Public-scoped token stays in its public project');
  assert.equal((await fixture([privateRepo])).result.repositories[0].private, true, 'Private-scoped token stays private');
  const both = await fixture([publicRepo, privateRepo]);
  assert.deepEqual(both.result.repositories.map(r => r.private), [true, false]);
  const fast = await fixture([publicRepo, privateRepo], { preferred: privateRepo.full_name });
  assert.equal(fast.result.repositories.length, 1);
  assert.equal(fast.result.repositories[0].private, true);
  assert.equal(fast.result.moreAvailable, true);
  assert(!fast.calls.some(c => new URL(c.url).pathname.startsWith('/repos/owner/iOSForge/')), 'Current target succeeds without scanning other repositories');
  const expanded = await fixture([publicRepo, privateRepo], { preferred: privateRepo.full_name, scanAll: true });
  assert.equal(expanded.result.repositories.length, 2, 'Other targets remain discoverable on request');
  const uncertainPreferred = await fixture([publicRepo, privateRepo], { preferred: privateRepo.full_name, network: [2] });
  assert.equal(uncertainPreferred.result.incomplete, true);
  assert.equal(uncertainPreferred.result.repositories.length, 0, 'Failed preferred private check never switches to public');
  assert.equal((await fixture([publicRepo, privateRepo], { deny: [1] })).result.repositories.length, 1, 'User ownership alone cannot prove Token write authorization');
  const unknown = await fixture([publicRepo, privateRepo], { network: [2] });
  assert.equal(unknown.result.incomplete, true, 'Partial discovery cannot silently fall back from hidden to public');
  const changed = await fixture([privateRepo], { changedVisibility: [2] });
  assert.equal(changed.result.repositories.length, 0);
  assert.equal(changed.calls.filter(c => c.options.method === 'POST').length, 0);
  const foreign = { ...privateRepo, owner: { id: 99, login: 'someone', type: 'User' } };
  assert.equal((await fixture([foreign])).result.repositories.length, 0);
  assert.equal((await fixture([{ ...privateRepo, permissions: { push: false } }])).result.repositories.length, 0);
  console.log('PASS Token detection: public/private/scoped/multiple/read-only/foreign targets, safe empty write probe, visibility changes and partial network failures');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
