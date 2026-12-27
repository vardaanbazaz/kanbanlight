// Proves the tests cannot reach a network or the real `gh`; see helpers.ts.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { gh, ghProblem } from '../src/github';
import { GH_BIN, GIT, ROOT, g, localOnly, repo, tmpDir } from './helpers';

test('guard: a test remote must be an absolute local path', () => {
  const dir = repo();
  const bad = ['https://github.com/o/r', 'http://x/r', 'ssh://git@github.com/o/r', 'git://x/r', 'git@github.com:o/r', 'file:///tmp/r', 'HTTPS://x/r', 'ext::sh -c id', '../r', 'r', ''];
  for (const url of bad) {
    for (const args of [
      ['remote', 'add', 'origin', url], ['remote', 'add', '-f', 'origin', url], ['remote', 'set-url', 'origin', url], ['remote', 'set-url', '--push', 'origin', url],
      ['config', 'remote.origin.url', url], ['config', '--add', 'remote.origin.pushurl', url], ['config', `url.${url}.insteadOf`, '/tmp/r'], ['config', `url.${url}.pushInsteadOf`, '/tmp/r'],
    ]) assert.throws(() => g(dir, ...args), /only local remotes/, args.join(' '));
  }
  for (const url of bad.slice(0, 8)) for (const command of ['push', 'fetch', 'clone', 'ls-remote']) assert.throws(() => g(dir, command, url), /only local remotes/, `${command} ${url}`);
  assert.equal(g(dir, 'remote'), '');
  const bare = tmpDir();
  localOnly(['remote', 'add', 'origin', bare]);
  localOnly(['config', `url.${bare}.pushInsteadOf`, bare]);
  localOnly(['commit', '-q', '-m', 'see a@b.c: x']);
});

test('guard: Git itself refuses a remote that is not local, before any connection', () => {
  for (const url of ['https://127.0.0.1:1/r', 'ssh://git@127.0.0.1:1/r', 'git://127.0.0.1:1/r']) {
    const r = spawnSync('git', ['ls-remote', url], { cwd: ROOT, encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /transport '\w+' not allowed/, url);
  }
});

test('guard: gh in tests is the stub, never the real one', { skip: process.platform === 'win32' }, async () => {
  assert.equal(execFileSync('sh', ['-c', 'command -v gh'], { encoding: 'utf8' }).trim(), join(GH_BIN, 'gh'));
  assert.match((await gh(GIT, ROOT, ['auth', 'status'])).stderr, /^stub gh/);
  assert.equal((await ghProblem(GIT, ROOT))?.reason, 'gh-signed-out');
  assert.ok(process.env.GH_CONFIG_DIR?.startsWith(ROOT));
  // The guards work only in a test file that loads them.
  const dir = join(__dirname, '../../test');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.test.ts'))) assert.match(readFileSync(join(dir, f), 'utf8'), /from '\.\/helpers'/, f);
});
