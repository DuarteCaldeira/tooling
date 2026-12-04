import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  build,
  collect,
  createClient,
  designSystemAtRef,
  toolingAtRef,
  validateConfig,
} from '../dashboard/collect.mjs';

const sha = 'a'.repeat(40);
const toolingSha = 'b'.repeat(40);
const app = { name: 'App', repository: 'owner/app' };
const config = { toolingRepository: 'owner/tooling', apps: [app] };
const file = (value) => ({
  encoding: 'base64',
  content: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString(
    'base64',
  ),
});
function mockApi(routes) {
  return async (path, { optional } = {}) => {
    if (Object.hasOwn(routes, path)) return routes[path];
    if (optional) return null;
    throw new Error(`Unexpected request: ${path}`);
  };
}
const release = {
  id: 1,
  tag_name: 'v1.2.0',
  published_at: '2026-11-14T10:00:00Z',
  draft: false,
  prerelease: false,
};
const baseRoutes = {
  '/repos/owner/app': { id: 1, default_branch: 'trunk' },
  '/repos/owner/app/releases?per_page=100&page=1': [release],
  '/repos/owner/app/commits/v1.2.0': { sha },
};

test('dashboard records the published release and tooling locked on the default branch', async () => {
  const snapshot = await collect(
    config,
    mockApi({
      ...baseRoutes,
      [`/repos/owner/app/contents/package.json?ref=${sha}`]: file({
        devDependencies: { '@dcaldeira/tooling': '0.1.0' },
      }),
      '/repos/owner/app/contents/package.json?ref=trunk': file({
        version: '99.0.0',
        devDependencies: { '@dcaldeira/tooling': '^0.2.0' },
      }),
      '/repos/owner/app/contents/package-lock.json?ref=trunk': file({
        packages: { 'node_modules/@dcaldeira/tooling': { version: '0.2.4' } },
      }),
    }),
    new Date('2026-11-15T00:00:00Z'),
  );
  assert.equal(snapshot.apps[0].version, 'v1.2.0');
  assert.equal(snapshot.apps[0].commit, sha);
  assert.equal(snapshot.apps[0].tooling.version, '0.2.4');
  assert.equal(snapshot.apps[0].releasedAt, release.published_at);
  assert.equal(snapshot.generatedAt, '2026-11-15T00:00:00.000Z');
  assert.equal(snapshot.latestTooling, null);
});

test('dashboard records the latest tooling version from the tooling default branch', async () => {
  const snapshot = await collect(
    config,
    mockApi({
      ...baseRoutes,
      '/repos/owner/tooling': { id: 3, default_branch: 'main' },
      '/repos/owner/tooling/contents/packages/tooling/package.json?ref=main': file({
        version: '0.4.0',
      }),
    }),
  );
  assert.equal(snapshot.latestTooling, '0.4.0');
});

test('dashboard reads the installed design-system version, its own repository and absence', async () => {
  const ds = '@dcaldeira/design-system';
  const ref = 'main';
  const at = (repository, routes) =>
    designSystemAtRef(
      mockApi(
        Object.fromEntries(
          Object.entries(routes).map(([path, value]) => [
            `/repos/${repository}/contents/${path}?ref=${ref}`,
            file(value),
          ]),
        ),
      ),
      {
        repository,
        packagePath: repository === 'owner/mono' ? 'apps/web/package.json' : undefined,
      },
      ref,
    );
  // A workspace's own install wins over the hoisted one, even if only the workspace declares it.
  assert.deepEqual(
    await at('owner/mono', {
      'apps/web/package.json': { dependencies: { [ds]: '^2.0.0' } },
      'package-lock.json': {
        packages: {
          [`node_modules/${ds}`]: { version: '2.0.0' },
          [`apps/web/node_modules/${ds}`]: { version: '2.2.1' },
        },
      },
    }),
    { version: '2.2.1', status: 'tracked' },
  );
  assert.deepEqual(
    await at('owner/exact', { 'package.json': { dependencies: { [ds]: '2.1.0' } } }),
    {
      version: '2.1.0',
      status: 'tracked',
    },
  );
  assert.deepEqual(
    await at('owner/range', { 'package.json': { dependencies: { [ds]: '^2.1.0' } } }),
    {
      version: null,
      status: 'unresolved',
    },
  );
  assert.deepEqual(await at('owner/none', { 'package.json': {} }), {
    version: null,
    status: 'not-adopted',
  });
  assert.deepEqual(await at('owner/ds', { 'package.json': { name: ds, version: '2.2.1' } }), {
    version: '2.2.1',
    status: 'source',
  });
});

test('dashboard distinguishes no release, inaccessible repository and absent tooling', async () => {
  const snapshot = await collect(
    {
      ...config,
      apps: [
        app,
        { name: 'New', repository: 'owner/new' },
        { name: 'Denied', repository: 'owner/denied' },
      ],
    },
    mockApi({
      ...baseRoutes,
      '/repos/owner/new': { id: 2, default_branch: 'main' },
      '/repos/owner/new/contents/package.json?ref=main': file({
        devDependencies: { '@dcaldeira/tooling': '0.2.0' },
      }),
      '/repos/owner/new/releases?per_page=100&page=1': [],
    }),
  );
  assert.equal(snapshot.apps[0].tooling.status, 'not-adopted');
  assert.equal(snapshot.apps[1].status, 'unreleased');
  assert.equal(snapshot.apps[1].tooling.version, '0.2.0');
  assert.equal(snapshot.apps[2].status, 'unavailable');
});

test('dashboard preserves release information if only tooling collection fails', async () => {
  const snapshot = await collect(
    config,
    mockApi({
      ...baseRoutes,
      '/repos/owner/app/contents/package.json?ref=trunk': file('{broken'),
    }),
  );
  assert.equal(snapshot.apps[0].status, 'partial');
  assert.equal(snapshot.apps[0].version, 'v1.2.0');
  assert.equal(snapshot.apps[0].tooling.status, 'unknown');
});

test('dashboard fails instead of replacing every app with unavailable data', async () => {
  await assert.rejects(collect(config, mockApi({})), /previous deployment preserved/);
});

test('dashboard does not present dependency ranges as resolved versions', async () => {
  const result = await toolingAtRef(
    mockApi({
      [`/repos/owner/app/contents/package.json?ref=${sha}`]: file({
        devDependencies: { '@dcaldeira/tooling': '^1.0.0' },
      }),
    }),
    app,
    sha,
    config.toolingRepository,
  );
  assert.equal(result.status, 'unresolved');
  assert.equal(result.version, null);
  assert.equal(result.declared, '^1.0.0');
});

test('dashboard resolves the nearest workspace installation and legacy lockfiles', async () => {
  const routes = {
    [`/repos/owner/app/contents/frontend/package.json?ref=${sha}`]: file({
      devDependencies: { '@dcaldeira/tooling': '^2.0.0' },
    }),
    [`/repos/owner/app/contents/package-lock.json?ref=${sha}`]: file({
      packages: {
        'frontend/node_modules/@dcaldeira/tooling': { version: '2.1.0' },
        'node_modules/@dcaldeira/tooling': { version: '2.0.0' },
      },
    }),
  };
  assert.equal(
    (
      await toolingAtRef(
        mockApi(routes),
        { ...app, packagePath: 'frontend/package.json' },
        sha,
        config.toolingRepository,
      )
    ).version,
    '2.1.0',
  );
  routes[`/repos/owner/app/contents/package-lock.json?ref=${sha}`] = file({
    dependencies: { '@dcaldeira/tooling': { version: '2.2.0' } },
  });
  assert.equal(
    (
      await toolingAtRef(
        mockApi(routes),
        { ...app, packagePath: 'frontend/package.json' },
        sha,
        config.toolingRepository,
      )
    ).version,
    '2.2.0',
  );
});

test('dashboard resolves SHA-pinned workflows and declines moving refs', async () => {
  const workflowPath = `/repos/owner/app/contents/.github/workflows/ci.yml?ref=${sha}`;
  const routes = {
    [workflowPath]: file(
      `jobs:\n  ci:\n    uses: owner/tooling/.github/workflows/ci.yml@${toolingSha}\n`,
    ),
    [`/repos/owner/tooling/contents/packages/tooling/package.json?ref=${toolingSha}`]: file({
      version: '1.0.0',
    }),
  };
  const pinned = await toolingAtRef(mockApi(routes), app, sha, config.toolingRepository);
  assert.equal(pinned.version, '1.0.0');
  assert.equal(pinned.revision, toolingSha);
  routes[workflowPath] = file(
    'jobs:\n  ci:\n    uses: owner/tooling/.github/workflows/ci.yml@main\n',
  );
  assert.equal(
    (await toolingAtRef(mockApi(routes), app, sha, config.toolingRepository)).status,
    'unresolved',
  );
});

test('dashboard validates app allowlist and file paths before API access', () => {
  assert.throws(() => validateConfig({ ...config, apps: [app, app] }), /Duplicate/);
  assert.throws(
    () => validateConfig({ ...config, apps: [{ ...app, repository: 'https://evil.test' }] }),
    /owner\/repository/,
  );
  assert.throws(
    () => validateConfig({ ...config, apps: [{ ...app, packagePath: '../secrets' }] }),
    /Invalid/,
  );
});

test('dashboard splits apps sharing a repository by tag prefix', async () => {
  const health = { ...app, tagPrefix: 'v' };
  const meals = { ...app, name: 'Meals', id: 'owner/app/meals', tagPrefix: 'meals-v' };
  const mealsRelease = { ...release, id: 2, tag_name: 'meals-v0.1.0' };
  const snapshot = await collect(
    { ...config, apps: [health, meals] },
    mockApi({
      ...baseRoutes,
      '/repos/owner/app/releases?per_page=100&page=1': [
        release,
        mealsRelease,
        { ...release, id: 3, tag_name: 'meals-latest' },
      ],
      '/repos/owner/app/commits/meals-v0.1.0': { sha },
    }),
  );
  const [first, second] = snapshot.apps;
  assert.equal(first.repository, 'owner/app');
  assert.deepEqual(
    first.releases.map((entry) => entry.version),
    ['v1.2.0'],
  );
  assert.equal(second.repository, 'owner/app/meals');
  assert.equal(second.repositoryUrl, 'https://github.com/owner/app');
  assert.equal(second.version, 'v0.1.0');
  assert.deepEqual(
    second.releases.map((entry) => [entry.version, entry.url]),
    [['v0.1.0', 'https://github.com/owner/app/releases/tag/meals-v0.1.0']],
  );
  assert.throws(() => validateConfig({ ...config, apps: [app, meals] }), /distinct tagPrefix/);
  assert.throws(
    () => validateConfig({ ...config, apps: [health, { ...meals, tagPrefix: 'v' }] }),
    /distinct tagPrefix/,
  );
  assert.throws(
    () => validateConfig({ ...config, apps: [{ ...meals, id: 'bad id' }] }),
    /Invalid id/,
  );
});

test('dashboard API client keeps credentials in headers, handles 404 and retries server errors', async () => {
  let calls = 0;
  const api = createClient('secret-token', async (url, options) => {
    assert.equal(url, 'https://api.github.com/repos/owner/app');
    assert.equal(options.headers.Authorization, 'Bearer secret-token');
    calls++;
    return calls === 1
      ? { status: 503, ok: false }
      : { status: 200, ok: true, json: async () => ({ id: 1 }) };
  });
  assert.deepEqual(await api('/repos/owner/app'), { id: 1 });
  await api('/repos/owner/app');
  assert.equal(calls, 2);
  const missing = createClient('', async () => ({ status: 404 }));
  assert.equal(await missing('/missing', { optional: true }), null);
  await assert.rejects(missing('/missing'), /404/);
});

test('dashboard data build emits safe normalized data', async () => {
  const output = await mkdtemp(join(tmpdir(), 'tooling-dashboard-'));
  try {
    await build({
      configPath: new URL('../dashboard/apps.json', import.meta.url),
      output,
      api: async (path) =>
        path.includes('/releases?') ? [] : { id: 1, token: 'must-not-be-published' },
    });
    const data = await readFile(join(output, 'data.json'), 'utf8');
    assert.ok(!data.includes('must-not-be-published'));
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});

test('file contents use the raw media type, so files over 1 MB still resolve', async () => {
  const lock = JSON.stringify({
    packages: { 'node_modules/@dcaldeira/tooling': { version: '0.2.4' } },
  });
  const accepts = [];
  const api = createClient('token', async (url, { headers }) => {
    accepts.push(headers.Accept);
    if (url.includes('/contents/package-lock.json'))
      return { ok: true, status: 200, text: async () => lock };
    if (url.includes('/contents/package.json'))
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ devDependencies: { '@dcaldeira/tooling': '^0.2.0' } }),
      };
    return { ok: false, status: 404 };
  });
  const tooling = await toolingAtRef(api, app, 'trunk', 'owner/tooling');
  assert.equal(tooling.version, '0.2.4');
  assert.ok(accepts.every((value) => value === 'application/vnd.github.raw+json'));
});
