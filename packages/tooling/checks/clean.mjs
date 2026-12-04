#!/usr/bin/env node
// Tracked files that should never be committed, and paths that collide on case-insensitive disks.
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../runner/config.mjs';
import { git } from '../runner/git.mjs';
import { matches } from '../runner/graph.mjs';

export const FORBIDDEN = [
  '**/coverage/**',
  '**/dist/**',
  '**/test-results/**',
  '**/playwright-report/**',
  '**/.env',
  '**/.env.*',
];
export const ALLOWED = ['**/.env.example'];

export function cleanViolations(files, { forbidden = [], allow = [] } = {}) {
  const patterns = [...FORBIDDEN, ...forbidden];
  const exempt = [...ALLOWED, ...allow];
  const tracked = files.filter(
    (file) =>
      patterns.some((pattern) => matches(file, pattern)) &&
      !exempt.some((pattern) => matches(file, pattern)),
  );
  // Windows and macOS ignore case, so `./Foo` and `./foo.ts` resolve to the same module there.
  const key = (file) => file.replace(/\.[cm]?[jt]sx?$/, '').toLowerCase();
  const groups = new Map();
  for (const file of files) groups.set(key(file), [...(groups.get(key(file)) ?? []), file]);
  const clashes = [...groups.values()].filter((group) => group.length > 1);
  return { tracked, clashes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.env.TOOLING_ROOT ?? process.cwd();
  const { config } = loadConfig(root);
  const files = git(root, 'ls-files', '-z').split('\0').filter(Boolean);
  const { tracked, clashes } = cleanViolations(files, config.clean);
  if (tracked.length)
    console.error(`Generated or private files are tracked:\n${tracked.join('\n')}`);
  if (clashes.length)
    console.error(
      `Paths that differ only in case or extension collide on Windows and macOS:\n${clashes
        .map((group) => group.join('  <->  '))
        .join('\n')}`,
    );
  if (tracked.length || clashes.length) process.exit(1);
  console.log(`Clean check passed (${files.length} tracked files).`);
}
