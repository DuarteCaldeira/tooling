import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanViolations } from '../packages/tooling/checks/clean.mjs';
import { plan } from '../packages/tooling/runner/graph.mjs';
import { parseReleaseArgs, releaseCommits } from '../packages/tooling/release/flow.mjs';

const lintScss = fileURLToPath(
  new URL('../packages/tooling/checks/lint-scss.mjs', import.meta.url),
);
const temp = () => mkdtempSync(join(tmpdir(), 'tooling-shared-'));
const put = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const runLintScss = (root) =>
  spawnSync(process.execPath, [lintScss], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, TOOLING_ROOT: root, TOOLING_CONFIG_PATH: 'tooling.config.json' },
  });

test('clean reports tracked generated or private files and case collisions', () => {
  const files = [
    'src/App.tsx',
    'dist/index.js',
    'apps/web/coverage/lcov.info',
    '.env',
    '.env.local',
    '.env.example',
    'public/sitemap.xml',
    'src/components/Card.tsx',
    'src/components/card.ts',
    'src/components/Card.module.scss',
  ];
  const { tracked, clashes } = cleanViolations(files);
  assert.deepEqual(tracked, ['dist/index.js', 'apps/web/coverage/lcov.info', '.env', '.env.local']);
  assert.deepEqual(clashes, [['src/components/Card.tsx', 'src/components/card.ts']]);

  const custom = cleanViolations(files, { forbidden: ['public/sitemap.xml'], allow: ['dist/**'] });
  assert.ok(custom.tracked.includes('public/sitemap.xml'));
  assert.ok(!custom.tracked.includes('dist/index.js'));
});

test('clean is opt-in: the clean key or a checks entry enables it', () => {
  const ids = (config) => plan({ schemaVersion: 1, ...config }).checks.map((check) => check.id);
  assert.ok(!ids({}).includes('clean'));
  assert.ok(ids({ clean: {} }).includes('clean'));
  assert.ok(ids({ checks: { clean: {} } }).includes('clean'));
});

test('structure rules report modules, raw media, !important and inline styles outside global paths', () => {
  const root = temp();
  const config = (rules) => ({
    schemaVersion: 1,
    styles: { rules, globalPaths: ['src/styles/**'] },
  });
  put(
    root,
    'src/styles/global.scss',
    '@media (width >= 40rem) {\n  .a {\n    color: red !important;\n  }\n}\n',
  );
  put(root, 'src/components/_mixins.scss', '$gap: 1rem;\n');
  put(root, 'src/components/Card/Card.scss', '.card {\n  margin: 0;\n}\n');
  put(
    root,
    'src/components/Card/Card.module.scss',
    '.card {\n  margin: 0 !important;\n\n  @media (width >= 40rem) {\n    margin: 1rem;\n  }\n}\n',
  );
  put(
    root,
    'src/components/Card/Card.tsx',
    'export const Card = () => (\n  <div\n    style={{ top: 0 }}\n  />\n);\n',
  );
  put(
    root,
    'src/components/Map/Map.tsx',
    '// inline-style-exception: position comes from the map library\nexport const Map = () => <div style={{ top: 0 }} />;\n',
  );

  put(root, 'tooling.config.json', JSON.stringify(config({})));
  assert.equal(runLintScss(root).status, 0, runLintScss(root).stderr);

  put(
    root,
    'tooling.config.json',
    JSON.stringify(
      config({ modules: true, mediaQueries: true, important: true, inlineStyles: true }),
    ),
  );
  const { status, stderr } = runLintScss(root);
  assert.equal(status, 1);
  const problems = stderr.split('\n').filter((line) => line.includes('('));
  assert.deepEqual(problems.map((line) => line.replace(/\s+.*\(/, ' (')).sort(), [
    'src/components/Card/Card.module.scss:2 (important)',
    'src/components/Card/Card.module.scss:4 (media-queries)',
    'src/components/Card/Card.scss:1 (scss-modules)',
    'src/components/Card/Card.tsx:3 (inline-styles)',
  ]);
});

test('release arguments and release commits', () => {
  assert.deepEqual(parseReleaseArgs(['local', 'minor', '--merge']), {
    command: 'local',
    level: 'minor',
    merge: true,
  });
  assert.deepEqual(parseReleaseArgs(['tag', 'v1.2.0', '--release']), {
    command: 'tag',
    tag: 'v1.2.0',
    release: true,
  });
  assert.equal(parseReleaseArgs(['full']).level, undefined);
  assert.throws(() => parseReleaseArgs(['local']), /Usage/);
  assert.throws(() => parseReleaseArgs(['local', 'huge']), /Usage/);
  assert.throws(() => parseReleaseArgs(['tag', '1.2.0']), /not a version/);
  assert.throws(() => parseReleaseArgs(['full', '--merge']), /Unknown argument/);
  assert.throws(() => parseReleaseArgs(['publish']), /Usage/);

  const log = [
    'a1 Release v1.3.0 (#41)',
    'b2 Fix the menu (#40)',
    'c3 Release 1.2.0',
    'd4 Release v1.1.0 notes',
  ];
  assert.deepEqual(releaseCommits(log.join('\n')), [
    { sha: 'a1', tag: 'v1.3.0' },
    { sha: 'c3', tag: 'v1.2.0' },
  ]);
});
