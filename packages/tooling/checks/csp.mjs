#!/usr/bin/env node
// The deployed Content-Security-Policy must allow the app's own inline scripts and endpoints.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { inside, loadConfig } from '../runner/config.mjs';

const SOURCES = ['vercel.json', 'netlify.toml'];

/** Every Content-Security-Policy value in vercel.json (headers[].headers[]) or netlify.toml. */
export function policies(path, text) {
  if (path.endsWith('.json'))
    return (JSON.parse(text).headers ?? [])
      .flatMap((rule) => rule.headers ?? [])
      .filter((header) => header.key?.toLowerCase() === 'content-security-policy')
      .map((header) => header.value);
  return [...text.matchAll(/^\s*Content-Security-Policy\s*=\s*"([^"]*)"/gim)].map((m) => m[1]);
}

/** A directive's sources, falling back to default-src as browsers do. */
export function directive(policy, name) {
  const parsed = new Map(
    policy
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter(([key]) => key)
      .map(([key, ...values]) => [key.toLowerCase(), values]),
  );
  return parsed.get(name) ?? parsed.get('default-src') ?? [];
}

export function allowsOrigin(sources, url) {
  const { protocol, host, origin } = new URL(url);
  return sources.some(
    (source) =>
      source === origin ||
      source === protocol ||
      (source.startsWith(`${protocol}//*.`) && host.endsWith(source.slice(protocol.length + 3))),
  );
}

/** sha256 sources for the inline scripts a browser would run. */
export function inlineScriptHashes(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(
      ([, attributes, body]) =>
        body.trim() &&
        !/\bsrc\s*=/i.test(attributes) &&
        !/type\s*=\s*["']?application\/(ld\+)?json/i.test(attributes),
    )
    .map(([, , body]) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`);
}

export function cspFailures(root, options = {}, env = process.env) {
  const source = options.source ?? SOURCES.find((name) => existsSync(inside(root, name)));
  if (!source) return [`No ${SOURCES.join(' or ')}: set csp.source`];
  const found = policies(source, readFileSync(inside(root, source), 'utf8'));
  if (!found.length) return [`No Content-Security-Policy header in ${source}`];
  const failures = [];
  for (const file of options.html ?? ['dist/index.html']) {
    const path = inside(root, file);
    if (!existsSync(path)) {
      failures.push(`${file} does not exist: build first, or change csp.html`);
      continue;
    }
    for (const hash of inlineScriptHashes(readFileSync(path, 'utf8')))
      if (found.some((policy) => !directive(policy, 'script-src').includes(hash)))
        failures.push(`${file}: inline script not allowed; add ${hash} to script-src in ${source}`);
  }
  for (const name of options.connect ?? []) {
    if (!env[name]) continue;
    const origin = new URL(env[name]).origin;
    if (found.some((policy) => !allowsOrigin(directive(policy, 'connect-src'), env[name])))
      failures.push(`connect-src in ${source} must allow ${origin} (${name})`);
  }
  return failures;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.env.TOOLING_ROOT ?? process.cwd();
  const failures = cspFailures(root, loadConfig(root).config.csp);
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log('CSP allows every inline script and configured endpoint.');
}
