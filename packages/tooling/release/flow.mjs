// Manual release from a developer machine: `tooling release local|tag|full`. Unlike the signed
// release workflow (docs/releases.md) it trusts the person running it; --admin skips the checks.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import semver from 'semver';
import { loadConfig } from '../runner/config.mjs';
import { invoke } from '../runner/execute.mjs';
import { git as gitIn } from '../runner/git.mjs';
import { detectPackageManager, lockfileName } from '../runner/package-manager.mjs';
import { gh } from './gh.mjs';

const LEVELS = ['major', 'minor', 'patch'];
const USAGE = `Usage:
  tooling release local <major|minor|patch> [--merge] [--admin] [--dry-run]
  tooling release tag [vX.Y.Z] [--release] [--dry-run]
  tooling release full [major|minor|patch] [--admin]`;
const FLAGS = {
  local: ['merge', 'admin', 'dry-run'],
  tag: ['release', 'dry-run'],
  full: ['admin'],
};

export function parseReleaseArgs(args) {
  const [command, ...rest] = args;
  if (!FLAGS[command]) throw new Error(USAGE);
  const options = { command };
  const positional = [];
  for (const arg of rest) {
    if (!arg.startsWith('--')) positional.push(arg);
    else if (FLAGS[command].includes(arg.slice(2))) options[arg.slice(2)] = true;
    else throw new Error(`Unknown argument: ${arg}\n${USAGE}`);
  }
  if (positional.length > 1) throw new Error(USAGE);
  const [value] = positional;
  if (command === 'tag') {
    if (value && !/^v\d+\.\d+\.\d+$/.test(value))
      throw new Error(`"${value}" is not a version like v1.2.0`);
    options.tag = value;
  } else {
    if (value && !LEVELS.includes(value)) throw new Error(USAGE);
    if (command === 'local' && !value) throw new Error(USAGE);
    options.level = value;
  }
  return options;
}

/** Release commits on main, newest first: "Release v1.2.3 (#12)" as squash-merged. */
export function releaseCommits(log) {
  return log
    .split('\n')
    .map((line) => {
      const [sha, ...subject] = line.split(' ');
      const match = /^Release v?(\d+\.\d+\.\d+)(?: \(#\d+\))?$/.exec(subject.join(' '));
      return match ? { sha, tag: `v${match[1]}` } : null;
    })
    .filter(Boolean);
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const step = (message) => console.log(`\n> ${message}`);
const reason = (error) => error.stderr?.toString().trim() || error.message;

function releaseConfig(root) {
  const config = existsSync(join(root, process.env.TOOLING_CONFIG_PATH ?? 'tooling.config.json'))
    ? loadConfig(root).config.release
    : undefined;
  if (config) return config;
  const lockfile = lockfileName(detectPackageManager(root));
  return {
    prepare: ['npm', 'version', '--no-git-tag-version', '--ignore-scripts'],
    files: ['package.json', ...(existsSync(join(root, lockfile)) ? [lockfile] : [])],
  };
}

const openReleasePulls = () =>
  JSON.parse(gh('pr', 'list', '--state', 'open', '--json', 'number,headRefName,url')).filter((pr) =>
    pr.headRefName.startsWith('release/'),
  );

function mergePull(url, admin) {
  if (admin) {
    step('Merging without waiting for checks (--admin)');
    gh('pr', 'merge', url, '--squash', '--admin', '--delete-branch');
    return;
  }
  step('Waiting for the pull request checks');
  try {
    gh('pr', 'checks', url, '--watch', '--fail-fast');
  } catch (error) {
    // Checks can take a moment to register on a new pull request; none at all is not a failure.
    if (!/no checks reported/i.test(reason(error))) throw error;
  }
  const head = gh('pr', 'view', url, '--json', 'headRefOid', '--jq', '.headRefOid');
  gh('pr', 'merge', url, '--squash', '--delete-branch', '--match-head-commit', head);
}

function publishRelease(tag) {
  try {
    gh('release', 'view', tag);
    console.log(`The GitHub release for ${tag} already exists.`);
    return;
  } catch {}
  // GitHub can take a moment to see a tag that was just pushed.
  for (let attempt = 1; ; attempt += 1) {
    try {
      gh('release', 'create', tag, '--verify-tag', '--generate-notes', '--title', tag);
      console.log(`Published the GitHub release for ${tag}.`);
      return;
    } catch (error) {
      if (attempt === 5) throw error;
      sleep(3000);
    }
  }
}

export function tagRelease(root, { tag: wanted, release, dryRun }) {
  const git = (...args) => gitIn(root, ...args);
  git('fetch', '--tags', 'origin', 'main');
  const commits = releaseCommits(git('log', 'origin/main', '--format=%H %s', '-n', '200'));
  const target = wanted ? commits.find((c) => c.tag === wanted) : commits[0];
  if (!target)
    throw new Error(
      wanted
        ? `No release commit for ${wanted} on origin/main.`
        : 'No release commit on origin/main.',
    );
  const { sha, tag } = target;
  const tagged = git('tag', '--list', tag) === tag;
  if (dryRun) {
    console.log(
      `${tagged ? `${tag} is already tagged` : `Would tag ${tag} on ${sha.slice(0, 7)}`}${release ? '; the GitHub release is published if missing' : ''}.`,
    );
    return tag;
  }
  if (tagged) console.log(`${tag} already exists.`);
  else {
    git('tag', '-a', tag, '-m', tag, sha);
    git('push', 'origin', tag);
    console.log(`Tagged ${tag} on ${sha.slice(0, 7)}.`);
  }
  if (release) publishRelease(tag);
  return tag;
}

export async function localRelease(root, { level, merge, admin, dryRun }) {
  const git = (...args) => gitIn(root, ...args);
  const config = releaseConfig(root);
  const current = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const next = semver.inc(current, level);
  if (!next) throw new Error(`package.json version ${current} is not semver`);
  try {
    gh('auth', 'status');
  } catch {
    throw new Error('The GitHub CLI is not logged in. Run: gh auth login');
  }
  const [open] = openReleasePulls();
  if (open)
    throw new Error(
      `A release pull request is already open (${open.headRefName}). Merge or close it first, or run tooling release full.`,
    );
  if (dryRun) {
    console.log(
      `Would release ${current} -> ${next}: run ${config.prepare.join(' ')} ${level}, commit ${config.files.join(', ')} on release/v${next} and open its pull request${merge ? ', then merge, tag and publish it' : ''}.`,
    );
    return;
  }
  if (git('status', '--porcelain'))
    throw new Error('The working tree has changes. Commit or stash them first.');
  if (git('branch', '--show-current') !== 'main') {
    step('Switching to main');
    git('switch', 'main');
  }
  step('Pulling main');
  git('pull', '--ff-only', 'origin', 'main');

  let tag, branch;
  let created = false;
  try {
    step(`Preparing the ${level} release`);
    const result = await invoke(config.prepare, root, { extra: [level] });
    if (result.status !== 'passed') throw new Error(`${config.prepare.join(' ')} failed`);
    const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
    tag = `v${version}`;
    branch = `release/${tag}`;
    if (git('ls-remote', '--heads', 'origin', branch))
      throw new Error(
        `${branch} still exists on origin. Delete it: git push origin --delete ${branch}`,
      );
    if (git('branch', '--list', branch)) git('branch', '-D', branch);
    step(`Committing ${branch}`);
    git('switch', '-c', branch);
    created = true;
    git('add', '--', ...config.files);
    git('commit', '-m', `Release ${tag}`);
    if (git('status', '--porcelain'))
      throw new Error('Release preparation changed files outside release.files');
    git('push', '-u', 'origin', branch);
  } catch (error) {
    try {
      if (created) {
        git('switch', '--discard-changes', 'main');
        git('branch', '-D', branch);
      } else git('restore', '--staged', '--worktree', '--', '.');
    } catch {}
    throw new Error(
      `Release stopped: ${reason(error)}\nThe version bump was undone; run it again.`,
    );
  }

  try {
    step('Opening the pull request');
    const notes = gh(
      ...['api', 'repos/{owner}/{repo}/releases/generate-notes'],
      ...['-f', `tag_name=${tag}`, '-f', 'target_commitish=main', '--jq', '.body'],
    );
    const bodyFile = join(tmpdir(), `release-${tag}.md`);
    writeFileSync(
      bodyFile,
      [
        `Merging this pull request tags \`${tag}\` and publishes the GitHub release.`,
        '',
        notes,
      ].join('\n'),
    );
    let url;
    try {
      url = gh(
        ...['pr', 'create', '--base', 'main', '--head', branch],
        ...['--title', `Release ${tag}`, '--body-file', bodyFile],
      );
    } finally {
      rmSync(bodyFile, { force: true });
    }
    console.log(url);
    if (!merge) {
      git('switch', 'main');
      console.log(
        '\nMerge it, then run tooling release tag --release; or run tooling release full.',
      );
      return;
    }
    mergePull(url, admin);
    git('switch', 'main');
    git('pull', '--ff-only', 'origin', 'main');
    tagRelease(root, { tag, release: true });
    console.log(`\nReleased ${tag}.`);
  } catch (error) {
    try {
      git('switch', 'main');
    } catch {}
    throw new Error(
      `Release stopped after ${branch} was pushed: ${reason(error)}\nRun tooling release full to merge the open pull request, tag it and publish; nothing was undone.`,
    );
  }
}

export async function fullRelease(root, { level, admin }) {
  const [open] = openReleasePulls();
  if (open) {
    step(`Merging the open release pull request #${open.number} (${open.headRefName})`);
    mergePull(open.url, admin);
    gitIn(root, 'switch', 'main');
    gitIn(root, 'pull', '--ff-only', 'origin', 'main');
  } else {
    if (!level)
      throw new Error(
        'No release pull request is open: give the level, tooling release full <major|minor|patch>.',
      );
    await localRelease(root, { level, merge: true, admin });
  }
  // Also covers a run that stopped after the merge; it never repeats a tag or a release.
  step('Making sure the release is tagged and published');
  tagRelease(root, { release: true });
}

export async function releaseCommand(root, args) {
  const options = parseReleaseArgs(args);
  const dryRun = options['dry-run'];
  if (options.command === 'tag') tagRelease(root, { ...options, dryRun });
  else if (options.command === 'local') await localRelease(root, { ...options, dryRun });
  else await fullRelease(root, options);
  return 0;
}
