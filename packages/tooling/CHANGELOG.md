# Changelog

## Unreleased

- `--github-output` (read-only, like `--plan`) prints `checks=[…]` and `groups=[…]` as JSON arrays for `$GITHUB_OUTPUT`: the checks the selection would run (excluded ones left out) and the changed groups. A hosted workflow gates its own steps with `contains(fromJSON(steps.scope.outputs.checks), 'types')` instead of a project `change-scope.mjs`.

- `lint-scss --fix` keeps `//` and `///` comments as they are. It wrote them as `/* */`, which Sass copies into the compiled CSS of every module that loads the file. When it reorders declarations, a comment on a declaration's own line now moves with that declaration instead of staying in place on another one.

- `translations.code` (folders, off by default): the translations check also scans `.js`/`.jsx`/`.ts`/`.tsx` files there, skipping tests, `*.gen.ts`, `node_modules` and the locale directory. It fails on a `t('key')` with no entry in the authoritative catalogue (a `_one`/`_other` plural counts) and, in `.jsx`/`.tsx`, on text written between tags. `translations.allowedText` exempts exact strings such as units or language names. This replaces the scan projects kept in their own `check-translations.mjs`.

- `tooling init` writes `.githooks/pre-commit` (`templates/pre-commit`): it runs Prettier on the staged files, in batches of 100 for Windows' command-line limit, and stages the result, so the CI format check never fails on a commit. Re-adding stages the whole file, including unstaged edits to a partly staged one. A project's existing `.githooks/pre-commit` is kept.

- Reusable `database.yml` workflow and its caller template (`templates/database.yml`): starts a local Supabase without the services pgTAP does not need, resets the database, runs `supabase test db` and, with `types-path`, fails when the generated types are stale. Inputs: `supabase-version` (required), `working-directory`, `types-path`, `exclude`. It replaces the `database.yml` copies projects kept themselves.

- `configs/eslint.mjs` carries the rules the React apps kept in their own configs: `type` over `interface`, unused arguments allowed with a `_` prefix, `no-console` except `warn`/`error`, `no-duplicate-imports`, `no-nested-ternary`, a ban on `dangerouslySetInnerHTML` and `role="list"` allowed on `ul`/`ol`. React Hooks and jsx-a11y rules now cover `.ts` as well as `.tsx` files, TypeScript files get Node globals besides browser ones, and `.claude/worktrees/` is ignored. A project that sets `no-restricted-syntax` itself replaces the `dangerouslySetInnerHTML` ban, so it must repeat that selector.

## 0.5.0

- A package below the git root (`sleekorg-ui/` in a .NET repository) gets its own changed files: `--changed` asks `git diff --relative`, so paths are relative to the package like `git ls-files`. Before, the root-relative paths matched no check and changed-mode validation passed without checking. Projects can drop a `diff.relative=true` git config workaround.
- The default base is the remote default branch (`origin/HEAD`, for example `origin/master`) instead of a hardcoded `origin/main`, for changed mode and for the push-validation base check. Top-level `baseBranch` (for example `"origin/master"`) sets it where `origin/HEAD` is missing, as in an `actions/checkout` clone. Without either, `origin/main` stays the default.

## 0.4.0

- Opt-in `clean` check (`"clean": {}`): fails when git tracks generated or private files (`coverage/`, `dist/`, `test-results/`, `playwright-report/`, `.env*` except `.env.example`) or two paths that differ only in case or script extension. `clean.forbidden` adds globs, `clean.allow` exempts some. `tooling init` enables it. A consumer's own `checks.clean` command keeps running instead.
- `styles.rules.modules`, `mediaQueries`, `important` and `inlineStyles` with `styles.globalPaths`: the SCSS structure rules projects kept in their own `check-styles.mjs`. All are off by default. In the dev profile the styles check also runs for changed `.jsx`/`.tsx` files.
- `tooling init` adds a `prepare` script (`git config core.hooksPath .githooks || exit 0`) unless the project already has one, so an install enables the pre-push hook.
- `tooling release local|tag|full`: the manual release from a developer machine (release branch and pull request, merge, tag, GitHub release) that projects kept in `scripts/release-*.mjs`. It runs `release.prepare` with the level and commits `release.files`; with no `release` config it runs `npm version` and commits `package.json` and the lockfile. Merging waits for the pull request checks; `--admin` merges without them.
- Opt-in `csp` check (`"csp": {}`, after `build`): the `Content-Security-Policy` in `vercel.json` or `netlify.toml` must hash every inline script of the built HTML (`csp.html`) in `script-src` and allow in `connect-src` the origin of each set variable in `csp.connect`.
- `tooling run <script> [arguments]` runs the package's scripts (`bundle`, `audit`, `sass`, `package`, `visual-compare`, `serve-static`, `release-prepare` …) without a `node_modules/@dcaldeira/tooling/...` path or a wrapper script.
- A tool whose first `--version` run is slow (a freshly installed binary such as `gitleaks`) no longer fails a validation with `Inputs changed during validation`: the version probe waits 60 s instead of 5 s.

## 0.3.2

- `checks/duplication.mjs` supports jscpd 5: it no longer passes `--gitignore` (jscpd 5 rejects it and respects `.gitignore` by default) and reads jscpd 5's canonical absolute file names. jscpd 3 runs as before.

## 0.3.1

- A history file that cannot be written (full or read-only disk) prints a warning instead of failing a validation that passed.
- The validation fingerprint reads only files git reports as changed or untracked; unchanged tracked files are identified by their stored blob, so large repositories fingerprint faster.

## 0.3.0

- pnpm support. The package manager is the `packageManager` field of the root `package.json`, else `pnpm-lock.yaml`, else npm; npm repositories behave exactly as before.
- In a pnpm repository the runner rewrites `npm run …` and `npm audit` commands (built-in `build`, `size`, `security` and adapters written by `tooling init`) to pnpm, `--install` runs `pnpm install --frozen-lockfile --ignore-scripts`, `checks/package.mjs` runs `pnpm pack`, and the validation-pass fingerprint reads `node_modules/.pnpm/lock.yaml`.
- `checks/audit.mjs` runs `pnpm audit --json` (`--prod` for the production pass) and reads its advisory report; the allowlist behaves as with npm.
- `tooling init` writes pnpm commands into the config and `pre-push` hook, and `tooling doctor` checks for `pnpm-lock.yaml` and pnpm scripts.
- `ci.yml` and `release-validation.yml` set up pnpm (`pnpm/action-setup`, version from `packageManager`) and install with `pnpm install --frozen-lockfile --ignore-scripts` when `pnpm-lock.yaml` exists. Playwright versions for the browser cache and duplicate-version detection are read from `pnpm-lock.yaml`.
- The standalone formatter install (`lightweight-docs`) stays npm-only; pnpm repositories use the full install. `pnpm-lock.yaml` and `pnpm-workspace.yaml` count as dependency files for change detection.

## 0.2.2

- No changes to the package's code, configs or templates since 0.2.1. This release tags the current `main`, which adds release dashboard and plugin updates outside the package.

## 0.2.1

- `budgets.bundle.files`: `[path part, label, KB]` allowances for files with no source map, such as a pre-built map worker, which otherwise count against `chunkKB`.

## 0.2.0

- `repoStandard` option and `tooling doctor --repo-standard`: AGENTS.md sections, CLAUDE.md, `.claude/settings.json` plugins (UI plugins only for frontend repos), no `.ai` kit or `ai-memory`. The reusable `ci.yml` runs it when enabled.
- Opt-in `duplication` check (jscpd): in every profile only clones touching changed files fail; `--all` runs report existing clones without failing; `duplication.scope: "all"` makes every clone fail. It fails when none of `duplication.paths` exist (for example the default `src` in a monorepo) instead of passing without scanning.
- Releases run only through `package-release.yml`; the tag-triggered `publish-npm.yml` is removed, so every published version passes the semver and lockfile checks.
- `styles.rules.layoutCss` and `styles.layoutPaths`: report flex layout in component modules so layouts use the shared `Stack`.

## 0.1.0

Initial release of `@dcaldeira/tooling`.

- Shared validation graph for development, push checks and GitHub Actions, with bounded concurrency and prerequisite/resource handling.
- Changed-file and workspace-aware check selection, diagnostic caching, watch mode and validation reports.
- Project setup, diagnostics and typed React component/hook generators.
- Shared checks for SCSS/Sass, accessibility, architecture, dependency consistency, translations, bundle size, secrets and npm advisories.
- Reusable CI and release validation workflows, release evidence verification and finalization helpers.
- Correct failure handling for npm audit responses and SCSS autofixes, decoded service-role JWT detection, and reusable module-resolution caches.
