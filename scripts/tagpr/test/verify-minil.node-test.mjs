// `verify-minil.pl` を、取り込み先と同じ形（repo のルートで `perl` に渡す）で走らせる。`minil` は、
// 渡した中身を書き出すだけのシェルスクリプトに差し替える（Minilla は入れない）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';

const script = join(import.meta.dirname, '..', 'verify-minil.pl');

const dirs = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const META = {
  name: 'Foo-Bar',
  version: 'v1.2.3',
  generated_by: 'Minilla/v3.3.2',
  prereqs: { runtime: { requires: { 'Try::Tiny': '0' } } },
  x_contributors: ['A <a@example.com>'],
  x_serialization_backend: 'JSON::PP version 4.16',
};
const FILES = { 'minil.toml': 'name = "Foo-Bar"\n', 'README.md': '# Foo\n', 'META.json': JSON.stringify(META), 'Build.PL': 'use 5.020;\n' };

/**
 * @param {Record<string, string>} made `minil build` が書き出すファイル
 * @param {{ files?: Record<string, string>, minil?: string | null, args?: string[] }} opts
 *   `minil` は `minil` の最後に足すシェルのコマンド。null なら `minil` を置かない
 */
function verify(made, { files = FILES, minil = '', args = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'verify-minil-test-'));
  dirs.push(dir);
  const repo = join(dir, 'repo');
  const bin = join(dir, 'bin');
  const out = join(dir, 'made');
  for (const d of [repo, bin, out]) mkdirSync(d);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  for (const [name, text] of Object.entries(made)) writeFileSync(join(out, name), text);
  if (minil !== null) {
    writeFileSync(join(bin, 'minil'), `#!/bin/sh\n[ "$*" = build ] || exit 9\ncp -R '${out}/.' .\n${minil}\n`);
    chmodSync(join(bin, 'minil'), 0o755);
  }
  // 手元に本物の minil があっても使わない
  const path = [bin, '/usr/local/bin', '/usr/bin', '/bin'].join(delimiter);
  const perl = spawnSync('perl', ['-e', 'print $^X'], { encoding: 'utf8' }).stdout;
  const r = spawnSync(perl, [script, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: path } });
  return { ...r, repo };
}

test('minil: passes when minil build changes nothing', () => {
  const r = verify({ 'README.md': FILES['README.md'], 'META.json': FILES['META.json'], 'Build.PL': FILES['Build.PL'] });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /up to date/);
});

test('minil: ignores the order of keys and the fields of META.json that change by themselves', () => {
  const { name, ...rest } = META;
  const meta = { ...rest, name, generated_by: 'Minilla/v9.0.0', x_serialization_backend: 'JSON::PP version 9', x_contributors: ['B <b@example.com>'] };
  const r = verify({ 'META.json': JSON.stringify(meta, null, 3) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

const newDep = { ...META, prereqs: { runtime: { requires: { 'Try::Tiny': '0', 'JSON::PP': '4' } } } };
for (const { name, made, files, message, diff } of [
  { name: 'META.json lacks a dependency', made: { 'META.json': JSON.stringify(newDep) }, message: /^META\.json is out of date.*commit it/m, diff: /^\+.*"JSON::PP" : "4"/m },
  { name: 'README.md is old', made: { 'README.md': '# Foo\n\nNew.\n' }, message: /^README\.md is out of date/m, diff: /^\+New\./m },
  { name: 'Build.PL is missing', files: { ...FILES, 'Build.PL': undefined }, made: { 'Build.PL': 'use 5.020;\n' }, message: /^Build\.PL is out of date/m, diff: /^\+use 5\.020;/m },
  { name: 'META.json is not JSON', files: { ...FILES, 'META.json': '{' }, made: { 'META.json': FILES['META.json'] }, message: /^META\.json is out of date/m, diff: /^-\{$/m },
  { name: 'two files are old', made: { 'README.md': 'x\n', 'Build.PL': 'x\n' }, message: /^README\.md, Build\.PL are out of date.*commit them/m, diff: /^\+x/m },
]) {
  test(`minil: fails when ${name}, and leaves the new file`, () => {
    const present = Object.fromEntries(Object.entries(files ?? FILES).filter(([, text]) => text !== undefined));
    const r = verify(made, { files: present });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, message);
    assert.match(r.stdout, diff);
    for (const [path, text] of Object.entries(made)) assert.equal(readFileSync(join(r.repo, path), 'utf8'), text);
  });
}

test('minil: fails when minil build fails', () => {
  const r = verify({}, { minil: 'exit 3' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /minil build failed/);
});

test('minil: fails when minil is not installed', () => {
  const r = verify({}, { minil: null });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Cannot run minil/);
});

test('minil: fails outside a Minilla repository, without running minil', () => {
  const r = verify({ 'README.md': 'x\n' }, { files: {} });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /minil\.toml is not here/);
  assert.equal(existsSync(join(r.repo, 'README.md')), false);
});

test('minil: fails on an argument', () => {
  const r = verify({}, { args: ['--fix'] });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /usage: verify-minil\.pl/);
});
