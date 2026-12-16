import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSource, validateCatalogues } from '../packages/tooling/checks/translations.mjs';

test('source scan reports unknown keys and hard-coded JSX text', () => {
  const keys = new Set(['home.title', 'items_one', 'items_other']);
  const source = [
    "t('home.title'); t(\"items\"); t('home.missing'); t(`dynamic.${x}`);",
    '<h1>{t("home.title")}</h1><p>Welcome back</p><span>kg</span><i>a=b</i>',
  ].join('\n');
  assert.deepEqual(scanSource('src/Home.tsx', source, keys, ['kg']), [
    'src/Home.tsx: unknown key home.missing',
    'src/Home.tsx: hard-coded text "Welcome back"',
  ]);
  // Only JSX files are checked for text; keys are checked everywhere.
  assert.deepEqual(scanSource('src/x.ts', source, keys), ['src/x.ts: unknown key home.missing']);
});

test('translations check scans configured code folders', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tooling-i18n-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put('src/i18n/locales/pt.json', '{"ok":"Olá"}');
  put('src/i18n/locales/en.json', '{"ok":"Hi"}');
  put('src/App.tsx', "export const App = () => <p>{t('ok')}</p>;");
  put('src/App.test.tsx', '<p>Test only</p>');
  const config = (extra) =>
    put(
      'tooling.config.json',
      JSON.stringify({
        schemaVersion: 1,
        translations: { directory: 'src/i18n/locales', source: 'pt', ...extra },
      }),
    );
  const run = () =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../packages/tooling/checks/translations.mjs', import.meta.url))],
      { env: { ...process.env, TOOLING_ROOT: root }, encoding: 'utf8' },
    );
  config({ code: ['src'] });
  assert.equal(run().status, 0);
  put('src/Nav.tsx', "export const Nav = () => <a>Home</a>;\nt('nav.missing');");
  const failed = run();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /src\/Nav\.tsx: hard-coded text "Home"/);
  assert.match(failed.stderr, /src\/Nav\.tsx: unknown key nav\.missing/);
  config({});
  assert.equal(run().status, 0, 'without code the scan is off');
});

test('translation parity checks nested keys, interpolation and plural siblings', () => {
  const base = {
    x: { title: 'Hello {{name}}', count_one: 'One {{value}}', count_other: '{{value}} items' },
  };
  base.names = ['First', 'Second'];
  assert.deepEqual(validateCatalogues({ pt: base, en: base }, 'pt'), []);
  const errors = validateCatalogues(
    { pt: base, en: { x: { title: 'Hello {{person}}', count_one: '', extra: 'x' } } },
    'pt',
  );
  assert.ok(errors.some((e) => e.includes('interpolation')));
  assert.ok(errors.some((e) => e.includes('count_other')));
  assert.ok(errors.some((e) => e.includes('extra')));
  assert.ok(errors.some((e) => e.includes('non-empty')));
  assert.deepEqual(
    validateCatalogues({ pt: { long_one: 'A long session' } }, 'pt', {
      pluralExceptions: ['long'],
    }),
    [],
  );
});
