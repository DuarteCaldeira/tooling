import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemId, changelogSections, technicalNotes } from './release-items.mjs';

const repositoryPattern = /^[\w.-]+\/[\w.-]+$/;
const exactVersion = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;
const packageNames = ['@dcaldeira/tooling', '@dcaldeira/repo-tooling'];
const designSystemPackage = '@dcaldeira/design-system';
const idPattern = /^[\w.-]+(?:\/[\w.-]+)*$/;
const tagPrefixPattern = /^[\w.-]+$/;

// The app's key in snapshots, URLs and review storage: its repository unless `id` is set.
const appKey = (app) => app.id ?? app.repository;

// With a tagPrefix, only tags `<prefix><digit>…` belong to the app; versions show as `v<rest>`.
function appVersion(app, tag) {
  if (app.tagPrefix === undefined) return tag;
  const rest = tag.startsWith(app.tagPrefix) ? tag.slice(app.tagPrefix.length) : '';
  return /^\d/.test(rest) ? `v${rest}` : null;
}

export function validateConfig(config) {
  if (!repositoryPattern.test(config.toolingRepository) || !Array.isArray(config.apps))
    throw new Error('Expected toolingRepository and apps');
  const ids = new Set();
  const prefixes = new Map();
  for (const app of config.apps) {
    if (!repositoryPattern.test(app.repository) || !app.name?.trim())
      throw new Error('Each app needs a name and owner/repository');
    if (app.id !== undefined && !(typeof app.id === 'string' && idPattern.test(app.id)))
      throw new Error('Invalid id');
    if (
      app.tagPrefix !== undefined &&
      !(typeof app.tagPrefix === 'string' && tagPrefixPattern.test(app.tagPrefix))
    )
      throw new Error('Invalid tagPrefix');
    const id = appKey(app).toLowerCase();
    if (ids.has(id)) throw new Error(`Duplicate app: ${appKey(app)}`);
    ids.add(id);
    // Apps sharing a repository must each claim their own tags.
    const repository = app.repository.toLowerCase();
    const shared = prefixes.get(repository) ?? [];
    shared.push(app.tagPrefix);
    prefixes.set(repository, shared);
    if (shared.length > 1 && (shared.includes(undefined) || new Set(shared).size < shared.length))
      throw new Error(`Apps sharing ${app.repository} need distinct tagPrefix values`);
    for (const key of ['packagePath', 'lockPath', 'workflowPath', 'changelogPath']) {
      const path = app[key];
      if (
        path !== undefined &&
        (typeof path !== 'string' ||
          !path ||
          path.startsWith('/') ||
          path.includes('..') ||
          path.includes('\\'))
      )
        throw new Error(`Invalid ${key}`);
    }
  }
  return config;
}

export function createClient(token, fetchImpl = fetch, signal) {
  const cache = new Map();
  return async function api(path, { optional = false, raw = false } = {}) {
    const key = raw ? `raw:${path}` : path;
    if (!cache.has(key))
      cache.set(
        key,
        (async () => {
          for (let attempt = 0; attempt < 3; attempt++) {
            const response = await fetchImpl(`https://api.github.com${path}`, {
              headers: {
                // The raw type has no 1 MB limit, unlike the default base64 JSON for files.
                Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
                'X-GitHub-Api-Version': '2022-11-28',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
              },
              signal: signal
                ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
                : AbortSignal.timeout(30000),
            });
            if (response.status === 404) return null;
            if (response.ok) return raw ? response.text() : response.json();
            if (response.status >= 500 && attempt < 2) continue;
            throw new Error(`GitHub request failed (${response.status})`);
          }
        })(),
      );
    const result = await cache.get(key);
    if (result === null && !optional) throw new Error('Repository or ref unavailable (404)');
    return result;
  };
}

async function contents(api, repository, path, ref) {
  const data = await api(
    `/repos/${repository}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`,
    { optional: true, raw: true },
  );
  if (!data) return null;
  if (typeof data === 'string') return data;
  if (data.encoding !== 'base64' || typeof data.content !== 'string')
    throw new Error('Unsupported repository file');
  return Buffer.from(data.content, 'base64').toString('utf8');
}

export async function releaseHistory(api, repository) {
  const releases = [];
  for (let page = 1; page <= 50; page++) {
    const batch = await api(`/repos/${repository}/releases?per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new Error('Invalid release response');
    releases.push(...batch.filter((release) => !release.draft && release.published_at));
    if (batch.length < 100)
      return releases.sort(
        (a, b) => Date.parse(b.published_at) - Date.parse(a.published_at) || b.id - a.id,
      );
  }
  throw new Error('Release history exceeds pagination limit');
}

export function productNotes(body = '') {
  if (typeof body !== 'string') return null;
  const lines = body.split(/\r?\n/);
  const heading = /^(#{2,6})\s+(Novidades|Product updates)\s*$/i;
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return null;
  const depth = lines[start].match(heading)[1].length;
  const next = lines
    .slice(start + 1)
    .findIndex((line) => (line.match(/^(#{1,6})\s/)?.[1].length ?? Infinity) <= depth);
  const section = lines.slice(start + 1, next < 0 ? undefined : start + 1 + next);
  const changes = section
    .filter((line) => /^\s*[-*]\s+/.test(line))
    .map((line) => line.replace(/^\s*[-*]\s+/, '').trim());
  return changes.length
    ? { changes, language: /Novidades/i.test(lines[start]) ? 'pt-PT' : 'en' }
    : null;
}

async function readJson(api, repository, path, ref) {
  const text = await contents(api, repository, path, ref);
  return text ? JSON.parse(text) : {};
}

const declaredDependencies = (manifest) => ({
  ...manifest.dependencies,
  ...manifest.devDependencies,
  ...manifest.optionalDependencies,
});

// The installed version nearest to the app's package: a workspace can differ from the hoisted one.
function lockedVersion(lock, dependency, packagePath) {
  let directory = posix.dirname(packagePath);
  while (true) {
    const prefix = directory === '.' ? '' : `${directory}/`;
    const locked = lock.packages?.[`${prefix}node_modules/${dependency}`]?.version;
    if (locked) return locked;
    if (directory === '.') return lock.dependencies?.[dependency]?.version;
    directory = posix.dirname(directory);
  }
}

/** The design-system version the app installs on `ref`, from its lockfile or an exact manifest version. */
export async function designSystemAtRef(api, app, ref) {
  const packagePath = app.packagePath ?? 'package.json';
  const manifest = await readJson(api, app.repository, packagePath, ref);
  if (manifest.name === designSystemPackage)
    return {
      version: exactVersion.test(manifest.version ?? '') ? manifest.version : null,
      status: 'source',
    };
  const lock = await readJson(api, app.repository, app.lockPath ?? 'package-lock.json', ref);
  const declared = declaredDependencies(manifest)[designSystemPackage];
  const locked = lockedVersion(lock, designSystemPackage, packagePath);
  if (exactVersion.test(locked ?? '')) return { version: locked, status: 'tracked' };
  if (exactVersion.test(declared ?? '')) return { version: declared, status: 'tracked' };
  return declared
    ? { version: null, status: 'unresolved' }
    : { version: null, status: 'not-adopted' };
}

export async function toolingAtRef(api, app, ref, toolingRepository) {
  const packagePath = app.packagePath ?? 'package.json';
  const manifest = await readJson(api, app.repository, packagePath, ref);
  const dependencies = declaredDependencies(manifest);
  const dependency = packageNames.find((name) => dependencies[name]);
  if (dependency) {
    const declared = dependencies[dependency];
    const lock = await readJson(api, app.repository, app.lockPath ?? 'package-lock.json', ref);
    const locked = lockedVersion(lock, dependency, packagePath);
    if (exactVersion.test(locked ?? ''))
      return { version: locked, declared, source: 'lockfile', status: 'tracked' };
    if (exactVersion.test(declared))
      return { version: declared, declared, source: 'package.json', status: 'tracked' };
    return { version: null, declared, source: 'package.json', status: 'unresolved' };
  }
  const workflow = await contents(
    api,
    app.repository,
    app.workflowPath ?? '.github/workflows/ci.yml',
    ref,
  );
  const escaped = toolingRepository.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [
    ...(workflow ?? '').matchAll(
      new RegExp(
        `^\\s*uses:\\s*["']?${escaped}/\\.github/workflows/[^@\\s]+@([\\w./-]+)["']?\\s*(?:#.*)?$`,
        'gm',
      ),
    ),
  ];
  const refs = [...new Set(matches.map((match) => match[1]))];
  if (refs.length > 1)
    return { version: null, status: 'unresolved', source: 'workflow', declared: refs.join(', ') };
  if (refs.length === 1) {
    const ref = refs[0];
    // A moving workflow ref cannot identify the version pinned by the app.
    if (!/^[a-f\d]{40}$/i.test(ref))
      return { version: null, status: 'unresolved', source: 'workflow', declared: ref };
    const tooling = await contents(api, toolingRepository, 'packages/tooling/package.json', ref);
    const version = tooling ? JSON.parse(tooling).version : null;
    return {
      version: exactVersion.test(version ?? '') ? version : null,
      revision: ref,
      source: 'workflow',
      status: version ? 'tracked' : 'unresolved',
    };
  }
  return { version: null, status: 'not-adopted' };
}

export async function collect(config, api, now = new Date()) {
  validateConfig(config);
  // Apps are independent: collect them together (the client's request cache is shared).
  const [apps, latestTooling] = await Promise.all([
    Promise.all(config.apps.map((app) => collectApp(config, api, app))),
    latestToolingVersion(api, config.toolingRepository),
  ]);
  if (apps.length && apps.every((app) => app.status === 'unavailable'))
    throw new Error('All repositories are unavailable; previous deployment preserved');
  return {
    schemaVersion: 1,
    title: config.title ?? 'App overview',
    defaultApp: config.defaultApp ?? null,
    generatedAt: now.toISOString(),
    latestTooling,
    apps,
  };
}

// The tooling version on the tooling repository's default branch; null when unreadable.
async function latestToolingVersion(api, toolingRepository) {
  try {
    const { default_branch: branch } = await api(`/repos/${toolingRepository}`);
    const { version } = await readJson(
      api,
      toolingRepository,
      'packages/tooling/package.json',
      branch,
    );
    return exactVersion.test(version ?? '') ? version : null;
  } catch (error) {
    console.error('release-dashboard: latest tooling unreadable', error?.message);
    return null;
  }
}

async function collectApp(config, api, app) {
  const row = {
    name: app.name,
    emoji: app.emoji ?? '📦',
    repository: appKey(app),
    repositoryUrl: `https://github.com/${app.repository}`,
    version: null,
    releasedAt: null,
    tooling: { version: null, status: 'unknown' },
    designSystem: { version: null, status: 'unknown' },
    releases: [],
  };
  try {
    // A missing release and a missing/private repository are different states.
    const repository = await api(`/repos/${app.repository}`);
    // Tooling, design system and release history are independent reads: run them together.
    const [tooling, designSystem, releases] = await Promise.all([
      repository.default_branch
        ? toolingAtRef(api, app, repository.default_branch, config.toolingRepository).catch(
            // Keep release information available when tooling metadata cannot be read.
            (error) => {
              console.error(
                'release-dashboard: tooling unreadable',
                app.repository,
                error?.message,
              );
              return row.tooling;
            },
          )
        : row.tooling,
      repository.default_branch
        ? designSystemAtRef(api, app, repository.default_branch).catch((error) => {
            console.error(
              'release-dashboard: design system unreadable',
              app.repository,
              error?.message,
            );
            return row.designSystem;
          })
        : row.designSystem,
      releaseHistory(api, app.repository),
    ]);
    Object.assign(row, { tooling, designSystem });
    const history = releases
      .map((item) => ({ item, version: appVersion(app, item.tag_name) }))
      .filter(({ version }) => version);
    const release = history[0]?.item;
    if (!release) return { ...row, status: 'unreleased' };
    const commit = await api(
      `/repos/${app.repository}/commits/${encodeURIComponent(release.tag_name)}`,
      { optional: true },
    ).catch(() => null);
    const releaseSha = /^[a-f\d]{40}$/i.test(commit?.sha) ? commit.sha : null;
    const readChangelog = async (ref) => {
      try {
        return changelogSections(
          (await contents(api, app.repository, app.changelogPath ?? 'CHANGELOG.md', ref)) ?? '',
        );
      } catch {
        return {};
      }
    };
    const sections = await readChangelog(releaseSha ?? release.tag_name);
    row.releases = await Promise.all(
      history.map(async ({ item, version }) => {
        const versionKey = version.replace(/^v/, '');
        const body = typeof item.body === 'string' ? item.body.trim() : '';
        const section =
          sections[versionKey] ||
          (!body && item !== release ? (await readChangelog(item.tag_name))[versionKey] : '');
        const originalNotes = section || body;
        const override = app.releaseNotes?.[versionKey];
        const published = productNotes(body);
        const edited = override ?? published ?? productNotes(section);
        if (
          edited &&
          (!Array.isArray(edited.changes) ||
            edited.changes.some((change) => typeof change !== 'string'))
        )
          throw new Error('Invalid product release notes');
        const notes = edited?.changes ?? [];
        const maintenance = technicalNotes(originalNotes);
        return {
          version,
          releasedAt: item.published_at,
          url: `https://github.com/${app.repository}/releases/tag/${encodeURIComponent(item.tag_name)}`,
          prerelease: Boolean(item.prerelease),
          notes,
          summaryContext: edited?.context ?? null,
          language: edited?.language ?? null,
          source: override ? 'edited' : published ? 'published' : section ? 'changelog' : 'github',
          originalNotes,
          technicalNotes: maintenance,
          items: notes.map((text, index) => ({
            id: override?.itemIds?.[index] ?? itemId(text),
            text,
          })),
          technicalItems: maintenance.map((text) => ({ id: itemId(text, 'technical'), text })),
        };
      }),
    );
    Object.assign(row, {
      version: history[0].version,
      releasedAt: release.published_at,
      releaseUrl: `https://github.com/${app.repository}/releases/tag/${encodeURIComponent(release.tag_name)}`,
      prerelease: release.prerelease,
      commit: releaseSha,
    });
    row.status = !releaseSha || row.tooling.status === 'unknown' ? 'partial' : 'released';
    return row;
  } catch (error) {
    console.error('release-dashboard: app unavailable', app.repository, error?.message);
    return { ...row, status: 'unavailable' };
  }
}

export async function loadConfig(configPath = new URL('./apps.json', import.meta.url)) {
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  const notesPath = new URL('./release-notes.json', import.meta.url);
  const notes = JSON.parse(await readFile(notesPath, 'utf8'));
  for (const releases of Object.values(notes))
    for (const note of Object.values(releases)) {
      if (
        !Array.isArray(note.changes) ||
        note.changes.some((text) => typeof text !== 'string') ||
        (note.itemIds &&
          (!Array.isArray(note.itemIds) ||
            note.itemIds.length !== note.changes.length ||
            note.itemIds.some((id) => !/^product-[a-f\d]{20}$/.test(id)) ||
            new Set(note.itemIds).size !== note.itemIds.length))
      )
        throw new Error('Invalid edited release notes or item IDs');
    }
  for (const app of config.apps) app.releaseNotes = notes[appKey(app)] ?? {};
  return validateConfig(config);
}

export async function build({ configPath, output, api }) {
  const config = await loadConfig(configPath);
  const snapshot = await collect(config, api);
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'data.json'), `${JSON.stringify(snapshot, null, 2)}\n`);
  return snapshot;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const snapshot = await build({
    configPath: join(here, 'apps.json'),
    output: resolve(process.env.DASHBOARD_OUTPUT ?? '.tooling/dashboard-site'),
    api: createClient(process.env.APPS_READ_TOKEN ?? process.env.GITHUB_TOKEN),
  });
  console.log(
    `Built dashboard for ${snapshot.apps.length} apps (${snapshot.apps.filter((app) => ['unavailable', 'partial'].includes(app.status)).length} need attention)`,
  );
}
