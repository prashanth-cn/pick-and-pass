import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AGENTS } from '../../bridge/agent-list.mjs';
import { BROWSERS } from '../../bridge/browsers.mjs';
import { MIN_CLAUDE } from '../../bridge/config.mjs';
import { TERMINALS } from '../../bridge/terminal-list.mjs';
import { EFFORTS, MODELS } from '../../bridge/validate.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('extension/manifest.json'));
const pkg = JSON.parse(read('package.json'));

test('docs-a: README requirements match the sources', () => {
  const readme = read('README.md');
  const node = pkg.engines.node.replace(/^>=/, '');
  assert.ok(readme.includes(`Chrome ${manifest.minimum_chrome_version}`));
  assert.ok(readme.includes(`Node.js ${node}`));
  assert.ok(readme.includes(`Claude Code ${MIN_CLAUDE}`));
  assert.match(
    readme.match(/^\| OS \|.*$/m)?.[0] ?? '',
    /macOS \(full support\); Linux \(beta\); Windows \(experimental\)/,
  );
});

test('docs-b: LICENSE is MIT and package.json says so', () => {
  const license = read('LICENSE');
  assert.match(license, /^MIT License/);
  assert.ok(license.includes('Copyright (c) 2026 prashanth-cn'));
  assert.equal(pkg.license, 'MIT');
});

test('docs-c: every recipe CONTRIBUTING names exists in the justfile', () => {
  const justfile = read('justfile');
  const names = [...read('CONTRIBUTING.md').matchAll(/`just ([a-z][a-z0-9-]*)[^`]*`/g)].map((m) => m[1]);
  assert.ok(names.length >= 10);
  for (const name of names) assert.match(justfile, new RegExp(`^${name}\\b.*:`, 'm'), `just ${name}`);
  const recipes = [...justfile.matchAll(/^([a-z][a-z0-9-]*)\b[^:=\n]*:(?!=)/gm)].map((m) => m[1]);
  assert.ok(recipes.length >= 10);
  const doc = read('CONTRIBUTING.md');
  for (const name of recipes)
    assert.match(doc, new RegExp(`^- \`just ${name}\`: `, 'm'), `CONTRIBUTING bullet for just ${name}`);
});

test('docs-br: README names every browser id and --browser', () => {
  const readme = read('README.md');
  for (const b of BROWSERS) assert.ok(readme.includes(b.name), b.name);
  assert.ok(readme.includes('--browser'));
});

// The items of a README line such as "Supported browsers: A, B, C." (backticks removed).
const listAfter = (readme, label) => {
  const line = readme.split('\n').find((l) => l.startsWith(label));
  assert.ok(line, label);
  return line
    .slice(label.length)
    .replace(/\.$/, '')
    .split(',')
    .map((x) => x.replaceAll('`', '').trim());
};

test('docs-d: every just recipe the README names exists', () => {
  const justfile = read('justfile');
  const names = [...read('README.md').matchAll(/`just ([a-z][a-z0-9-]*)[^`]*`/g)].map((m) => m[1]);
  assert.ok(names.length >= 3);
  for (const name of names) assert.match(justfile, new RegExp(`^${name}\\b.*:`, 'm'), `just ${name}`);
});

test('docs-e: the README browser list equals BROWSERS names', () => {
  assert.deepEqual(
    listAfter(read('README.md'), 'Supported browsers: '),
    BROWSERS.map((b) => b.name),
  );
});

test('docs-f: the README model and effort lists equal MODELS and EFFORTS', () => {
  const readme = read('README.md');
  assert.deepEqual(listAfter(readme, 'The model list is: '), MODELS);
  assert.deepEqual(listAfter(readme, 'The effort list is: '), EFFORTS);
});

test('docs-t: the README terminal list equals TERMINALS names', () => {
  assert.deepEqual(
    listAfter(read('README.md'), 'Terminals for new sessions: '),
    TERMINALS.map((t) => t.name),
  );
});

test('docs-ag: the README agent list equals AGENTS names', () => {
  assert.deepEqual(
    listAfter(read('README.md'), 'Agents for new sessions: '),
    AGENTS.map((a) => a.name),
  );
});

test('docs-u: every TERMINALS name except Rex appears in a "| New session in" table row', () => {
  const rows = read('README.md')
    .split('\n')
    .filter((l) => l.startsWith('| New session in '))
    .join('\n');
  for (const t of TERMINALS) {
    if (t.id === 'rex') continue;
    assert.ok(rows.includes(t.name), t.name);
  }
});
