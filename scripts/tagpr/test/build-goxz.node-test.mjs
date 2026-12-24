// `build-goxz.sh` を、取り込み先と同じ形（repo のルートで `bash` に渡す）で走らせる。`go` は、受け取った
// 引数を記録し、goxz の代わりにアーカイブと一覧を書くスクリプトに差し替える（Go も goxz も使わない）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const script = join(import.meta.dirname, '..', 'build-goxz.sh');

const dirs = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

// 1 回の実行で `<-n>_<-pv>_linux_<arch>.tar.gz` を arch の数だけ作る。中身は実行ごとに変える
const FAKE_GO = `#!/usr/bin/env bash
set -eu
echo "CGO_ENABLED=\${CGO_ENABLED-} $*" >> "$GO_LOG"
[ "$1" = tool ] || exit 0
[ "\${GOXZ_FAILS-}" != 1 ] || exit 3
shift 3
while [ $# -gt 0 ]; do
  case "$1" in
    -pv) version=$2; shift ;;
    -d) dest=$2; shift ;;
    -n) name=$2; shift ;;
    -checksum=*) list=\${1#*=} ;;
    -arch) arch=$2; shift ;;
  esac
  shift
done
cd "$dest"
for a in \${arch//,/ }; do
  file="\${name}_\${version}_linux_$a.tar.gz"
  echo "$name $a $(wc -l < "$GO_LOG")" > "$file"
  sha256sum "$file" >> "$list"
done
`;

/**
 * @param {string | null} conf `tools/release/goxz.args` の中身。null なら置かない
 * @param {{ version?: string, files?: Record<string, string>, env?: Record<string, string> }} opts
 */
function build(conf, { version = 'v1.2.3', files = {}, env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'build-goxz-test-'));
  dirs.push(dir);
  const repo = join(dir, 'repo');
  const bin = join(dir, 'bin');
  const log = join(dir, 'go.log');
  mkdirSync(bin);
  writeFileSync(join(bin, 'go'), FAKE_GO);
  chmodSync(join(bin, 'go'), 0o755);
  const all = { '.gitignore': '/dist/\n', 'dist/old.tar.gz': 'old\n', ...files };
  if (conf !== null) all['tools/release/goxz.args'] = conf;
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  const childEnv = { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir(), PATH: `${bin}:${process.env.PATH}`, GO_LOG: log, ...env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete childEnv[name];
  const init = spawnSync('git', ['init', '-q'], { cwd: repo, encoding: 'utf8', env: childEnv });
  assert.equal(init.status, 0, init.stderr);
  const r = spawnSync('bash', [script, version], { cwd: repo, encoding: 'utf8', env: childEnv });
  return { ...r, repo, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
}

/** 落ちて、`go` を呼ばず、前の dist/ を消していないこと */
function assertRefused(r, message) {
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, message);
  assert.deepEqual(r.calls, []);
  assert.deepEqual(readdirSync(join(r.repo, 'dist')), ['old.tar.gz']);
}

test('goxz: runs once per line and puts every archive in one sorted checksums.txt', () => {
  const r = build('# server\n-n foo -arch arm64,amd64 -include NOTICE,docs/*.md .\n\n  # client\n-n foo-client -arch amd64 ./cmd/foo-client', {
    files: { NOTICE: 'n\n', 'docs/a.md': 'a\n' },
  });
  assert.equal(r.status, 0, r.stderr);
  const goxz = 'CGO_ENABLED=0 tool -modfile=tools/release/go.mod goxz -pv 1.2.3 -d dist';
  assert.deepEqual(r.calls, [
    'CGO_ENABLED=0 mod download',
    'CGO_ENABLED=0 mod verify',
    `${goxz} -checksum=checksums-0.txt -build-ldflags -s -w -n foo -arch arm64,amd64 -include NOTICE,docs/*.md .`,
    `${goxz} -checksum=checksums-1.txt -build-ldflags -s -w -n foo-client -arch amd64 ./cmd/foo-client`,
  ]);
  const names = ['foo-client_1.2.3_linux_amd64.tar.gz', 'foo_1.2.3_linux_amd64.tar.gz', 'foo_1.2.3_linux_arm64.tar.gz'];
  // 前の dist/ と、行ごとの一覧は残らない
  assert.deepEqual(readdirSync(join(r.repo, 'dist')).sort(), ['checksums.txt', ...names].sort());
  const want = names.map((name) => `${createHash('sha256').update(readFileSync(join(r.repo, 'dist', name))).digest('hex')}  ${name}\n`);
  assert.equal(readFileSync(join(r.repo, 'dist/checksums.txt'), 'utf8'), want.join(''));
});

test('goxz: keeps the pre-release part of the version', () => {
  const r = build('-n foo -arch amd64 .\n', { version: 'v1.2.3-rc.1' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(r.repo, 'dist/checksums.txt'), 'utf8'), /  foo_1\.2\.3-rc\.1_linux_amd64\.tar\.gz\n$/);
});

for (const { name, conf = '-n foo -arch amd64 .\n', opts, message } of [
  { name: 'the version is not X.Y.Z', opts: { version: 'main' }, message: /not a version: main/ },
  { name: 'there is no goxz.args', conf: null, message: /goxz\.args is not here/ },
  { name: '.goreleaser.yaml is here too', opts: { files: { '.goreleaser.yaml': 'version: 2\n' } }, message: /both .*goxz\.args and \.goreleaser\.yaml/ },
  { name: 'dist/ is not ignored', opts: { files: { '.gitignore': '/foo\n' } }, message: /dist\/ is not in \.gitignore/ },
]) {
  test(`goxz: refuses when ${name}`, () => assertRefused(build(conf, opts), message));
}

for (const { name, conf, message } of [
  { name: 'the lines are all comments', conf: '# nothing\n\n', message: /has no arguments/ },
  { name: 'a line sets -pv', conf: '-pv 9.9.9 -n foo .\n', message: /-pv is set by build-goxz\.sh/ },
  { name: 'a line sets --d=', conf: '--d=out -n foo .\n', message: /--d=out is set by build-goxz\.sh/ },
  { name: 'a line sets -o', conf: '-o foo -n foo .\n', message: /-o is not supported/ },
  { name: 'a flag is after a package', conf: '-n foo ./cmd/foo -trimpath\n', message: /-trimpath is after a package/ },
  { name: 'a package is a pattern', conf: '-n foo ./cmd/...\n', message: /\.\/cmd\/\.\.\. is a pattern/ },
  { name: 'there is no package', conf: '-n foo -include ./.gitignore\n', message: /no package in: -n foo/ },
  { name: 'a package is not a relative path', conf: '-n foo cmd/foo\n', message: /no package in: -n foo cmd\/foo/ },
  { name: '-include matches no file', conf: '-n foo -include README.md,NOTICE .\n', message: /-include README\.md matches no file/ },
  { name: '-include= matches no file', conf: '-n foo -include=NOTICE .\n', message: /-include NOTICE matches no file/ },
]) {
  test(`goxz: fails when ${name}, and makes no archive`, () => {
    const r = build(conf);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, message);
    assert.deepEqual(readdirSync(join(r.repo, 'dist')), []);
  });
}

test('goxz: fails when two lines make the same archive', () => {
  const r = build('-n foo -arch amd64 .\n-n foo -arch amd64 ./cmd/foo\n');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /two lines make the same archive: foo_1\.2\.3_linux_amd64\.tar\.gz/);
});

test('goxz: fails when goxz fails, without checksums.txt', () => {
  const r = build('-n foo -arch amd64 .\n', { env: { GOXZ_FAILS: '1' } });
  assert.notEqual(r.status, 0);
  assert.equal(existsSync(join(r.repo, 'dist/checksums.txt')), false);
});
