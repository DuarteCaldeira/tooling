import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { parseDocument } from 'yaml';

test('workflow YAML is valid and privileged merge never checks out PR code', () => {
  for (const directory of ['.github/workflows', 'packages/tooling/templates']) {
    for (const file of readdirSync(directory).filter((name) => name.endsWith('.yml'))) {
      const doc = parseDocument(readFileSync(`${directory}/${file}`, 'utf8'), { uniqueKeys: true });
      assert.deepEqual(doc.errors, [], `${directory}/${file}`);
      assert.equal(doc.toJS().on !== undefined || file === 'dependabot.yml', true);
      for (const job of Object.values(doc.toJS().jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (step.with?.script) {
            const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
            assert.doesNotThrow(
              () =>
                new AsyncFunction('github', 'context', 'core', 'exec', 'require', step.with.script),
              `${directory}/${file}`,
            );
          }
        }
      }
    }
  }
  const merge = readFileSync('.github/workflows/dependabot-merge.yml', 'utf8');
  assert.equal(merge.includes('actions/checkout'), false);
  assert.ok(merge.includes('--match-head-commit'));
  const ci = parseDocument(readFileSync('.github/workflows/ci.yml', 'utf8')).toJS();
  assert.equal(ci.jobs.result.if, 'always()');
  assert.equal(ci.permissions.contents, 'read');
  const steps = ci.jobs.checks.steps;
  const index = (name) => steps.findIndex((step) => step.name === name);
  assert.ok(index('Plan the entire PR diff') < index('Install application dependencies'));
  assert.equal(ci.on.workflow_call.inputs['lightweight-docs'].default, false);
  assert.equal(
    steps[index('Select formatter installation')].if,
    "inputs.lightweight-docs && steps.plan-info.outputs.active == 'true'",
  );
  assert.equal(
    steps[index('Install standalone formatter')].if,
    "steps.plan-info.outputs.active == 'true' && steps.install-plan.outputs.lightweight == 'true'",
  );
  assert.equal(
    steps[index('Install application dependencies')].if,
    "steps.plan-info.outputs.active == 'true' && steps.install-plan.outputs.lightweight != 'true'",
  );
  for (const name of ['Provision selected prerequisites', 'Run shared check graph'])
    assert.equal(steps[index(name)].if, "steps.plan-info.outputs.active == 'true'");
  assert.match(steps[index('Collect visual report')].if, /active == 'true'/);
  assert.ok(steps.find((step) => step.uses === 'actions/upload-artifact@v4').if.includes('active'));
  assert.equal(
    steps[index('Install matching browsers')].run,
    'node .tooling/source/packages/tooling/runner/browsers.mjs .tooling/plan.json',
  );
  const release = parseDocument(
    readFileSync('.github/workflows/release-validation.yml', 'utf8'),
  ).toJS();
  const browser = release.jobs.validate.steps.find((step) => step.name === 'Browsers');
  assert.equal(browser.if, "steps.plan-info.outputs.browsers == 'true'");
  assert.equal(browser.run, steps[index('Install matching browsers')].run);
  const summary = steps[index('Publish validation summary')];
  assert.equal(summary.if, 'always()');
  assert.match(summary.env.TOOLING_ARTIFACT_URL, /validation-artifacts/);
  assert.ok(
    steps.some(
      (step) =>
        step.uses === 'actions/cache/save@v4' && step.with.path === '.tooling/history/runs.json',
    ),
  );
  assert.ok(release.jobs.validate.steps.some((step) => step.name === 'Publish validation summary'));
});

test('database workflow passes inputs through env and checks types only when asked', () => {
  const database = parseDocument(readFileSync('.github/workflows/database.yml', 'utf8')).toJS();
  assert.deepEqual(database.permissions, { contents: 'read' });
  assert.equal(database.on.workflow_call.inputs['supabase-version'].required, true);
  const steps = database.jobs.pgtap.steps;
  assert.equal(steps[0].with['persist-credentials'], false);
  // Inputs reach shell commands as env variables, never interpolated into the script.
  for (const step of steps.filter((s) => s.run)) assert.doesNotMatch(step.run, /\$\{\{/);
  const types = steps.find((step) => step.name === 'Check generated types are current');
  assert.equal(types.if, "inputs.types-path != ''");
  const caller = readFileSync('packages/tooling/templates/database.yml', 'utf8');
  assert.match(caller, /workflows\/database\.yml@REPLACE_WITH_TOOLING_COMMIT_SHA/);
});

test('Dependabot auto-merge skips pull requests that contain a major update', () => {
  const merge = readFileSync('.github/workflows/dependabot-merge.yml', 'utf8');
  const source = merge.match(/const isMajor = .*;$/m)[0];
  const isMajor = new Function(`${source}\nreturn isMajor;`)();
  assert.equal(isMajor('Bump vite from 8.0.0 to 8.1.6'), false);
  assert.equal(isMajor('Bump react from 19.2.0 to 20.0.0'), true);
  assert.equal(isMajor('Updates `a` from 1.0.0 to 1.1.0\nUpdates `b` from v2.9.1 to v3.0.0'), true);
  assert.equal(isMajor('| [x](https://example.com) | `1.2.3` | `1.3.0` |'), false);
  assert.equal(isMajor('| [x](https://example.com) | `1.2.3` | `2.0.0` |'), true);
});
