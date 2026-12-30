// Push and pull request. The remote is a local bare repository and `gh` is a stub first on PATH, so
// nothing here reaches a network or the real `gh`.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, parseActivity, result } from '../src/activity';
import { ACTIVITY_KEY, Board, BoardDeps, STORE_KEY, UI_KEY, parseMessage } from '../src/board';
import { allowed, git, pushBranch, stripCredentials } from '../src/git';
import { gh, ghAllowed, parseRemote, prUrlIn } from '../src/github';
import { Card, exportText, parseExport } from '../src/model';
import { GIT, ROOT, addCard, colId, columnOf, commitOn, g, load, memStore, move, repo, snapshot, stored, tmpDir } from './helpers';

const unix = { skip: process.platform === 'win32' && 'the stub programs are shell-style scripts' };
const SLUG = 'someone/throwaway';
const URL = `https://github.com/${SLUG}/pull/7`;
const NONE = { code: 1, stderr: 'no pull requests found for branch "kl/fix-login"\n' };
const B = 'kl/fix-login';

const bin = tmpDir();
const callsFile = join(bin, 'calls.jsonl');
const planFile = join(bin, 'plan.json');
writeFileSync(
  join(bin, 'gh'),
  `#!${process.execPath}
const fs = require('fs');
const argv = process.argv.slice(2);
const env = ['GH_PROMPT_DISABLED', 'NO_COLOR', 'GH_NO_UPDATE_NOTIFIER', 'GH_HOST'].map((k) => process.env[k]);
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ argv, env }) + '\\n');
const r = JSON.parse(fs.readFileSync(${JSON.stringify(planFile)}, 'utf8'))[argv[1]] || {};
process.stdout.write(r.stdout || '');
process.stderr.write(r.stderr || '');
process.exitCode = r.code || 0;
`,
);
chmodSync(join(bin, 'gh'), 0o755);
const realPath = process.env.PATH ?? '';
const gitPath = process.platform === 'win32' ? 'git' : execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
process.env.PATH = bin + delimiter + realPath;

type Reply = { code?: number; stdout?: string; stderr?: string };
/** What the stub answers to `gh auth status`, `gh pr view` and `gh pr create`. Forgets earlier calls. */
function script(plan: { status?: Reply; view?: Reply; create?: Reply }): void {
  writeFileSync(planFile, JSON.stringify(plan));
  writeFileSync(callsFile, '');
}
const calls = (): Array<{ argv: string[]; env: string[] }> =>
  readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { argv: string[]; env: string[] });
const commands = (): string[] => calls().map((c) => c.argv.slice(0, 2).join(' '));

interface Case {
  dir: string;
  bare: string;
  board: Board;
  card: Card;
  store: ReturnType<typeof memStore>;
  asked: string[];
  refs: () => string;
}

/** A card in Review on its own branch with one commit, and `origin` set to a local bare repository. */
async function setup(more: Partial<BoardDeps> = {}, title = 'Fix login'): Promise<Case> {
  const dir = repo();
  const bare = tmpDir();
  g(bare, 'init', '-q', '--bare');
  g(dir, 'remote', 'add', 'origin', bare);
  commitOn(dir, B, 'b.txt');
  g(dir, 'push', '-q', 'origin', 'main');
  const store = memStore();
  const asked: string[] = [];
  const board = await load(dir, { store, parseRemote: (u) => (u === bare ? SLUG : null), confirm: async (t) => !!asked.push(t), ...more });
  const card = await addCard(board, title);
  card.branch = B;
  card.columnId = colId(board, 'Review');
  script({ view: NONE, create: { stdout: URL + '\n' } });
  return { dir, bare, board, card, store, asked, refs: () => g(bare, 'for-each-ref', 'refs/heads/kl') };
}
const push = (c: Case): Promise<void> => c.board.handle({ type: 'push', cardId: c.card.id });
const createPr = (c: Case): Promise<void> => c.board.handle({ type: 'createPr', cardId: c.card.id });
const buttons = async (c: Case) => (await c.board.view()).review?.github;

test('remote URLs: only github.com in the accepted forms', () => {
  for (const u of ['https://github.com/o/r', 'https://github.com/o/r.git', 'git@github.com:o/r', 'git@github.com:o/r.git', 'ssh://git@github.com/o/r', 'ssh://git@github.com/o/r.git', 'https://user:token@github.com/o/r.git']) {
    assert.equal(parseRemote(u), 'o/r', u);
  }
  assert.equal(parseRemote('https://github.com/a_B.c-1/x.y.git'), 'a_B.c-1/x.y');
  for (const u of [
    '', '/srv/r.git', 'http://github.com/o/r', 'https://ghe.example.com/o/r', 'git@ghe.example.com:o/r', 'https://github.com.evil.com/o/r', 'https://github.com@evil.com/o/r',
    'https://evil.com#@github.com/o/r', 'https://evil.com?@github.com/o/r', 'https://evil.com\\@github.com/o/r', 'https://evil.com/@github.com/o/r', 'https://github.com/o', 'https://github.com/o/r/x',
    'https://github.com/o/r/', 'https://github.com/../r', 'https://github.com/o/..', 'https://github.com/o/r$(id)', 'https://github.com/o/r\n', 'git@github.com:o/r x', 'ext::sh -c id',
  ]) {
    assert.equal(parseRemote(u), null, JSON.stringify(u));
  }
});

test('credentials never survive in shown text', () => {
  assert.equal(stripCredentials('fatal: https://me:s3cret@github.com/o/r.git and https://ghp_x@github.com/o'), 'fatal: https://github.com/o/r.git and https://github.com/o');
  assert.equal(stripCredentials('https://me:p@ss@github.com/o/r'), 'https://github.com/o/r');
  assert.equal(stripCredentials('git@github.com:o/r'), 'git@github.com:o/r');
});

test('allowlist: only the exact push, remote and rev-list forms', async () => {
  const dir = repo();
  const bare = tmpDir();
  g(bare, 'init', '-q', '--bare');
  g(dir, 'remote', 'add', 'origin', bare);
  g(dir, 'branch', 'kl/x');
  assert.ok(allowed(['push', '-u', 'origin', 'kl/x']) && allowed(['remote', 'get-url', 'origin']) && allowed(['remote', 'get-url', '--push', '--all', 'origin']));
  assert.ok(allowed(['rev-list', '--count', 'refs/remotes/origin/kl/x..refs/heads/kl/x']));
  const flags = ['--force', '-f', '--force-with-lease', '--force-with-lease=kl/x', '--force-if-includes', '--delete', '-d', '--mirror', '--all', '--tags', '--follow-tags', '--prune', '--no-verify', '--receive-pack=x', '-o'];
  const refused = [
    ...flags.flatMap((f) => [['push', f, 'origin', 'kl/x'], ['push', '-u', f, 'kl/x'], ['push', '-u', 'origin', f], ['push', '-u', 'origin', 'kl/x', f], ['push', '-u', f, 'origin', 'kl/x']]),
    ...['+kl/x', 'kl/x:kl/x', ':kl/x', 'kl/x:main', 'main', 'HEAD', 'refs/heads/kl/x', 'kl/*', ''].map((r) => ['push', '-u', 'origin', r]),
    ['push', '-u', 'upstream', 'kl/x'], ['push', '-u', bare, 'kl/x'], ['push', 'origin', 'kl/x'], ['push', '-u', 'origin'], ['push', '-u', 'origin', 'kl/x', 'kl/y'],
    ['remote'], ['remote', 'get-url', 'upstream'], ['remote', 'set-url', 'origin', 'x'], ['remote', 'add', 'x', 'y'], ['remote', 'get-url', '--all', 'origin'], ['remote', 'get-url', '--push', 'origin'],
    ['remote', 'get-url', '--all', '--push', 'origin'], ['remote', 'get-url', '--push', '--all', 'upstream'], ['remote', 'get-url', '--push', '--all', 'origin', 'x'], ['remote', 'set-url', '--push', 'origin', 'x'],
    ['rev-list', '--count', 'refs/remotes/origin/kl/x..refs/heads/kl/y'], ['rev-list', '--count', '--all'], ['rev-list', '--count', 'refs/heads/kl/x'],
  ];
  for (const args of refused) {
    assert.equal(allowed(args), false, args.join(' '));
    await assert.rejects(git(GIT, dir, args), /not allowed/, args.join(' '));
  }
  assert.equal((await pushBranch(GIT, dir, 'main')).ok, false);
  assert.equal((await pushBranch(GIT, dir, 'kl/missing')).ok, false);
  assert.equal(g(bare, 'for-each-ref'), '');
});

test('gh allowlist: only the three commands, in their exact forms', async () => {
  script({});
  const make = (over: Record<number, string> = {}): string[] => ['pr', 'create', '--repo=o/r', '--base=main', '--head=kl/x', '--title=t', '--body='].map((a, i) => over[i] ?? a);
  for (const ok of [['auth', 'status'], ['pr', 'view', 'kl/x', '--repo', 'o/r', '--json', 'url,state'], make(), make({ 5: '--title=' + 'x'.repeat(256) })]) assert.ok(ghAllowed(ok), ok.join(' '));
  for (const args of [
    [], ['auth'], ['auth', 'token'], ['auth', 'status', '--show-token'], ['auth', 'login'], ['api', 'user'], ['pr', 'merge', 'kl/x'], ['pr', 'close', 'kl/x'], ['repo', 'delete', 'o/r'],
    ['pr', 'view', 'main', '--repo', 'o/r', '--json', 'url,state'], ['pr', 'view', 'kl/x', '--repo', 'o/r', '--json', 'url'], ['pr', 'view', 'kl/x', '--repo', 'ghe.example.com/o/r', '--json', 'url,state'],
    ['pr', 'create'], make({ 2: '--repo=o/../r' }), make({ 2: '--repo=o/..' }), make({ 3: '--base=dev' }), make({ 4: '--head=me:kl/x' }), make({ 5: '--title= ' }), make({ 5: '--title' }), make({ 5: '--title=' + 'x'.repeat(257) }),
    make({ 6: '--body-file=/etc/passwd' }), [...make(), '--web'], [...make(), '--draft'],
  ]) {
    assert.equal(ghAllowed(args), false, args.join(' '));
    await assert.rejects(gh(GIT, ROOT, args), /not allowed/, args.join(' '));
  }
  assert.deepEqual(calls(), []);
});

test('pull request links: one exact line into the same repository', () => {
  assert.equal(prUrlIn(`Creating pull request\n${URL}\r\n`, SLUG), URL);
  assert.equal(prUrlIn('https://github.com/Someone/Throwaway/pull/7\n', SLUG), 'https://github.com/Someone/Throwaway/pull/7'); // GitHub's own spelling.
  for (const bad of ['', 'https://github.com/other/throwaway/pull/7', URL.replace('https', 'http'), `${URL} done`, `see ${URL}`, `${URL}/files`, `${URL}?x=1`, `${URL}\n${URL}1`, URL.replace('github.com', 'github.com.evil.com')]) {
    assert.equal(prUrlIn(bad, SLUG), null, bad);
  }
});

test('push: asks with the destination, pushes only the card branch, and records it', unix, async () => {
  const c = await setup();
  assert.deepEqual(await buttons(c), { push: null, pr: 'Push the branch first', link: null });
  assert.deepEqual(calls(), []); // gh is not asked while the branch still has to be pushed.
  await push(c);
  for (const part of [`Remote: ${c.bare}`, `Branch: ${B}`, 'Base: main', 'Force push is never used']) assert.ok(c.asked[0].includes(part), part);
  assert.deepEqual(c.board.notice, { kind: 'ok', text: `Pushed ${B} to ${c.bare}.` });
  assert.match(c.refs(), /^\w+ commit\trefs\/heads\/kl\/fix-login\n$/);
  assert.equal(g(c.bare, 'rev-parse', B), g(c.dir, 'rev-parse', B));
  assert.deepEqual(stored(c.store).at(-1), { type: 'pushed', branch: B, card: 'Fix login' });
  assert.equal(describe(c.board.activity.events.at(-1)!), `Branch ${B} of "Fix login" pushed`);
  assert.deepEqual(await buttons(c), { push: null, pr: null, link: null });
  writeFileSync(join(c.dir, 'b.txt'), 'more\n');
  g(c.dir, 'commit', '-qam', 'more');
  assert.equal((await buttons(c))?.pr, 'Push the branch first');
});

test('push: a declined question, no commits, no GitHub remote, and a moved remote all push nothing', unix, async () => {
  const no = await setup({ confirm: async () => false });
  const before = snapshot(no.dir);
  await push(no);
  await createPr(no);
  assert.equal(no.refs(), '');
  assert.equal(snapshot(no.dir), before);

  const flat = await setup();
  g(flat.dir, 'reset', '-q', '--hard', 'main');
  assert.deepEqual(await buttons(flat), { push: 'No commits ahead of main', pr: 'No commits ahead of main', link: null });
  await push(flat);
  assert.deepEqual(flat.board.notice, { kind: 'error', text: 'No commits ahead of main' });

  const other = await setup({ parseRemote: undefined });
  const none = 'This repository has no GitHub remote named origin';
  assert.deepEqual(await buttons(other), { push: none, pr: none, link: null });
  await push(other);
  g(other.dir, 'remote', 'rename', 'origin', 'upstream');
  assert.equal((await buttons(other))?.push, none);
  await push(other);

  const moved: Case = await setup({
    confirm: async () => {
      g(moved.dir, 'remote', 'set-url', 'origin', other.bare);
      return true;
    },
    parseRemote: () => SLUG,
  });
  await push(moved);
  assert.match(moved.board.notice?.text ?? '', /origin changed while the question was open/);
  for (const c of [flat, other, moved]) {
    assert.equal(c.refs(), '');
    assert.equal(c.board.activity.events.at(-1)?.type, 'gitBlocked');
  }
  assert.deepEqual([flat.asked, other.asked], [[], []]);
  assert.deepEqual(calls(), []);
});

test('a push URL other than the one shown blocks push and Open PR', unix, async () => {
  const c = await setup();
  const other = tmpDir();
  g(other, 'init', '-q', '--bare');
  const config = (...args: string[]) => g(c.dir, 'config', ...args);
  const reason = 'Git is set to push origin to a different URL (pushurl or pushInsteadOf)';
  const blocked = async (): Promise<void> => {
    assert.deepEqual(await buttons(c), { push: reason, pr: reason, link: null });
    for (const act of [push, createPr]) {
      await act(c);
      assert.deepEqual(c.board.notice, { kind: 'error', text: reason });
      assert.deepEqual(stored(c.store).at(-1), { type: 'gitBlocked', card: 'Fix login', reason: 'origin pushes to a different URL' });
    }
    assert.deepEqual([c.asked, calls(), g(other, 'for-each-ref')], [[], [], '']);
  };
  config('remote.origin.pushurl', other);
  await blocked();
  config('--unset', 'remote.origin.pushurl');
  config(`url.${other}.pushInsteadOf`, c.bare);
  await blocked();
  config('--unset', `url.${other}.pushInsteadOf`);
  config('--add', 'remote.origin.pushurl', c.bare); // The same URL first, then another one.
  config('--add', 'remote.origin.pushurl', other);
  await blocked();
  assert.equal(c.refs(), '');
  config('--unset-all', 'remote.origin.pushurl');
  config('remote.origin.pushurl', c.bare);
  await push(c);
  assert.equal(c.board.notice?.kind, 'ok');
  assert.match(c.refs(), /refs\/heads\/kl\/fix-login\n$/);
  assert.equal((await buttons(c))?.pr, null);

  // Set while the question is open.
  config('--unset-all', 'remote.origin.pushurl');
  const late: Case = await setup({
    confirm: async () => {
      g(late.dir, 'config', 'remote.origin.pushurl', other);
      return true;
    },
  });
  await push(late);
  assert.equal(late.board.notice?.text, reason);
  assert.deepEqual([late.refs(), g(other, 'for-each-ref')], ['', '']);
});

test('push: a remote with other commits refuses, is never forced, and the message is short and clean', unix, async () => {
  const c = await setup();
  await push(c);
  const theirs = c.refs();
  g(c.dir, 'commit', '-q', '--amend', '-m', 'rewritten');
  await push(c);
  assert.equal(c.refs(), theirs);
  assert.match(c.board.notice?.text ?? '', /^git push failed: .*rejected/s);
  assert.match(describe(c.board.activity.events.at(-1)!), /failed: git error/);
  g(c.dir, 'config', 'remote.origin.mirror', 'true'); // Would force every ref if Git accepted it with a branch.
  await push(c);
  assert.equal(c.refs(), theirs);
  g(c.dir, 'config', '--unset', 'remote.origin.mirror');
  const hook = join(c.bare, 'hooks/pre-receive');
  writeFileSync(hook, `#!/bin/sh\necho "https://me:s3cret@github.com/o/r ${'x'.repeat(500)}" >&2\nexit 1\n`);
  chmodSync(hook, 0o755);
  g(c.dir, 'reset', '-q', '--hard', `refs/remotes/origin/${B}`);
  writeFileSync(join(c.dir, 'b.txt'), 'more\n');
  g(c.dir, 'commit', '-qam', 'more');
  await push(c);
  const text = c.board.notice?.text ?? '';
  assert.match(text, /https:\/\/github\.com\/o\/r x/);
  assert.doesNotMatch(text, /s3cret/);
  assert.ok(text.length <= 'git push failed: '.length + 300);
});

test('gh missing, signed out and signed in; asked at most every 30 seconds, only for the Review panel', unix, async () => {
  let now = 1_000_000;
  const c = await setup({ gitPath, now: () => now });
  await push(c);
  script({ status: { code: 1, stderr: 'You are not logged in' }, view: NONE });
  assert.equal((await buttons(c))?.pr, 'Run gh auth login in a terminal');
  await createPr(c);
  assert.equal(c.board.notice?.text, 'Run gh auth login in a terminal');
  script({ view: NONE });
  now += 29_999;
  assert.equal((await buttons(c))?.pr, 'Run gh auth login in a terminal');
  assert.deepEqual(commands(), []);
  now += 1;
  assert.equal((await buttons(c))?.pr, null);
  await c.board.view();
  assert.deepEqual(calls(), [{ argv: ['auth', 'status'], env: ['1', '1', '1', 'github.com'] }]);
  now += 30_000;
  process.env.PATH = tmpDir();
  try {
    assert.equal((await buttons(c))?.pr, 'Install the GitHub CLI (gh)');
  } finally {
    process.env.PATH = bin + delimiter + realPath;
  }
  now += 30_000;
  script({});
  c.card.columnId = colId(c.board, 'To Do');
  assert.equal(await buttons(c), undefined);
  assert.deepEqual(calls(), []);
  await createPr(c);
  assert.match(c.board.notice?.text ?? '', /review column first/);
});

test('trust: an untrusted folder starts no program and the remote is untouched', unix, async () => {
  const probe = join(tmpDir(), 'git-probe');
  writeFileSync(probe, `#!/bin/sh\necho x >> '${probe}.calls'\nexec git "$@"\n`);
  chmodSync(probe, 0o755);
  const c = await setup({ gitPath: probe, trusted: () => false });
  await push(c);
  await createPr(c);
  await c.board.view();
  await assert.rejects(gh({ path: 'git', trusted: () => false }, c.dir, ['auth', 'status']), /trusted/);
  assert.match(c.board.notice?.text ?? '', /^Trust this folder/);
  assert.equal(existsSync(probe + '.calls'), false);
  assert.deepEqual([calls(), c.asked, c.refs()], [[], [], '']);
});

test('merge in progress blocks both', unix, async () => {
  const c = await setup();
  await push(c);
  const before = c.refs();
  g(c.dir, 'switch', '-q', 'main');
  commitOn(c.dir, 'other', 'c.txt');
  g(c.dir, 'switch', '-q', B);
  g(c.dir, 'merge', '-q', '--no-ff', '--no-commit', 'other');
  c.asked.length = 0;
  await push(c);
  assert.match(c.board.notice?.text ?? '', /^A merge is in progress\. Finish or abort it first/);
  await createPr(c);
  assert.match(c.board.notice?.text ?? '', /^A merge is in progress\. Finish or abort it first/);
  assert.deepEqual([c.asked, commands(), c.refs()], [[], [], before]);
});

test('open PR: asks, creates, links the card, and passes any title as one argument', unix, async () => {
  const title = `--web "quoted" 'x' $(touch pwned) \`id\`\nsecond line ${'y'.repeat(100)}`;
  const c = await setup({}, title);
  await push(c);
  await c.board.handle({ type: 'editCard', cardId: c.card.id, title, description: '-b $(id)\n"two"', labels: [], due: null });
  c.asked.length = 0;
  await createPr(c);
  const body = '-b $(id)\n"two"';
  assert.deepEqual(calls().map((x) => x.argv), [
    ['auth', 'status'],
    ['pr', 'view', B, '--repo', SLUG, '--json', 'url,state'],
    ['pr', 'create', `--repo=${SLUG}`, '--base=main', `--head=${B}`, `--title=${title}`, `--body=${body}`],
  ]);
  for (const part of [`Remote: ${c.bare}`, `Title: ${title.replace('\n', ' ').slice(0, 100)}…\n`, `From: ${B}`, 'Into: main']) assert.ok(c.asked[0].includes(part), part);
  assert.equal(c.card.pr, URL);
  assert.equal(stored(c.store).at(-1)?.type, 'prOpened');
  assert.deepEqual(await buttons(c), { push: null, pr: null, link: URL });
  script({});
  await createPr(c);
  assert.match(c.board.notice?.text ?? '', /already has a pull request/);
  assert.deepEqual(calls(), []);
});

test('open PR: declined, already there, unclear answers and failures never create or store the wrong thing', unix, async () => {
  let yes = false;
  const c = await setup({ confirm: async () => yes });
  yes = true;
  await push(c);
  yes = false;
  await createPr(c);
  assert.deepEqual(commands(), ['auth status', 'pr view']);
  assert.equal(c.card.pr, null);

  yes = true;
  for (const view of [{ code: 1, stderr: 'error connecting to api.github.com' }, { stdout: 'not json' }, { stdout: 'null' }, { stdout: JSON.stringify({ url: 'https://github.com/other/x/pull/1', state: 'OPEN' }) }]) {
    script({ view, create: { stdout: URL } });
    await createPr(c);
    assert.equal(c.board.notice?.kind, 'error');
    assert.deepEqual(commands(), ['pr view'], JSON.stringify(view));
  }
  script({ view: NONE, create: { code: 1, stderr: 'pull request create failed' } });
  await createPr(c);
  assert.equal(c.board.notice?.text, 'gh failed: pull request create failed');
  script({ view: NONE, create: { stdout: 'https://github.com/other/x/pull/1\n' } });
  await createPr(c);
  assert.equal(c.board.notice?.text, 'The PR may have been created; check GitHub');
  assert.match(describe(c.board.activity.events.at(-1)!), /failed: pull request not confirmed/);
  assert.equal(c.card.pr, null);

  yes = false; // Linking an existing one asks nothing.
  script({ view: { stdout: JSON.stringify({ url: URL, state: 'OPEN' }) } });
  await createPr(c);
  assert.equal(c.card.pr, URL);
  assert.match(c.board.notice?.text ?? '', /already has a pull request \(open\)/);
  assert.deepEqual(commands(), ['pr view']);
});

test('openPr opens only a checked link; import drops a bad one', async () => {
  const opened: string[] = [];
  const board = await load(null, { openUrl: async (u) => void opened.push(u) });
  const card = await addCard(board, 'Fix login');
  const open = (): Promise<void> => board.handle({ type: 'openPr', cardId: card.id });
  const bad = ['file:///etc/passwd', URL.replace('https', 'http'), `${URL}\nx`, 'command:workbench.action.quit', 'https://github.com.evil.com/o/r/pull/1'];
  await open();
  for (const pr of [...bad, URL]) {
    card.pr = pr;
    await open();
    const back = parseExport(exportText(board.data));
    assert.ok(typeof back !== 'string');
    assert.equal(back.cards[0].pr, pr === URL ? URL : null, pr);
  }
  assert.deepEqual(opened, [URL]);
  for (const type of ['push', 'createPr', 'openPr', 'removePr']) {
    assert.ok(parseMessage({ type, cardId: 'a1' }));
    for (const extra of [{}, { cardId: '../x' }, { cardId: 'a1', url: URL }, { cardId: 'a1', force: true }]) assert.equal(parseMessage({ type, ...extra }), null);
  }
});

test('test-repo --remote pushes main to the new origin, and refuses the real project and bad names', unix, () => {
  const tmp = tmpDir();
  const bare = tmpDir();
  g(bare, 'init', '-q', '--bare');
  const config = join(tmpDir(), 'gitconfig');
  // The script's GitHub URL leads to a local folder, so nothing here reaches a network.
  const route = (to: string): void => writeFileSync(config, `[url "${to}"]\n\tinsteadOf = https://github.com/${SLUG}.git\n`);
  route(bare);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(__dirname, '../../scripts/test-repo.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, TMPDIR: tmp, GIT_CONFIG_GLOBAL: config } });
  for (const name of ['me/kanbanlight', 'KanbanLight/x', 'me/my-KANBANLIGHT-test', 'me', 'me/', 'a/b/c', '-x/y', 'me/..', 'me/x.git', 'me/x y', 'me/$(id)', '']) {
    assert.equal(run('--remote', name).status, 1, name);
  }
  assert.equal(run('--remote').status, 1);
  assert.deepEqual(readdirSync(tmp), []);
  const r = run('--remote', SLUG);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`Pushed main to github.com/${SLUG}.`));
  const [made] = readdirSync(tmp);
  assert.equal(g(join(tmp, made), 'remote', 'get-url', 'origin').trim(), `https://github.com/${SLUG}.git`);
  assert.equal(g(bare, 'rev-parse', 'main'), g(join(tmp, made), 'rev-parse', 'main'));

  route(join(tmp, 'missing'));
  const failed = run('--remote', SLUG);
  assert.equal(failed.status, 1);
  assert.ok(failed.stderr.includes(`gh repo create ${SLUG} --private`));
  assert.equal(readdirSync(tmp).length, 2); // The test repo is kept.
});

test('allowlist: ls-remote only as --heads origin <card branch> <main or master>', async () => {
  const dir = repo();
  assert.ok(allowed(['ls-remote', '--heads', 'origin', 'kl/x', 'main']) && allowed(['ls-remote', '--heads', 'origin', 'kl/x', 'master']));
  const bad = [
    [], ['origin'], ['--heads', 'origin'], ['--heads', 'origin', 'kl/x'], ['--heads', 'origin', 'kl/x', 'dev'], ['--heads', 'origin', 'main', 'main'], ['--heads', 'origin', 'kl/*', 'main'],
    ['--heads', 'upstream', 'kl/x', 'main'], ['--heads', 'https://example.invalid/r', 'kl/x', 'main'], ['--tags', 'origin', 'kl/x', 'main'], ['--heads', 'origin', 'kl/x', 'main', 'kl/y'],
    ['--heads', '--upload-pack=x', 'kl/x', 'main'], ['--upload-pack=x', '--heads', 'origin', 'kl/x', 'main'], ['--heads', 'origin', 'refs/heads/kl/x', 'main'],
  ];
  for (const a of bad) {
    assert.equal(allowed(['ls-remote', ...a]), false, a.join(' '));
    await assert.rejects(git(GIT, dir, ['ls-remote', ...a]), /not allowed/, a.join(' '));
  }
});

test('open PR asks origin first: a missing branch or base, or no answer, never reaches gh', unix, async () => {
  const blocked = async (c: Case, text: RegExp): Promise<void> => {
    script({ view: NONE, create: { stdout: URL } });
    c.asked.length = 0;
    await createPr(c);
    assert.match(c.board.notice?.text ?? '', text);
    assert.deepEqual([calls(), c.asked, c.card.pr], [[], [], null]);
  };
  const c = await setup();
  await push(c);
  g(c.bare, 'update-ref', '-d', `refs/heads/${B}`); // The local tracking ref still says it was pushed.
  await blocked(c, /^Push the branch first$/);
  await push(c);
  const main = g(c.bare, 'rev-parse', 'main').trim();
  g(c.bare, 'update-ref', '-d', 'refs/heads/main');
  await blocked(c, /^main isn't on GitHub yet: push it first$/);
  g(c.bare, 'update-ref', 'refs/heads/foo/main', main); // A tail match is not main.
  await blocked(c, /^main isn't on GitHub yet/);
  rmSync(c.bare, { recursive: true });
  await blocked(c, /^Could not reach origin: /);
  // Git's answer for an unreachable https remote, which a test may not set: it repeats the URL, credentials included.
  const fake = join(tmpDir(), 'git');
  writeFileSync(fake, `#!/bin/sh\n[ "$2" = ls-remote ] || exec git "$@"\necho "fatal: unable to access 'https://me:s3cret@127.0.0.1:1/r.git/': ${'x'.repeat(400)}" >&2\nexit 128\n`);
  chmodSync(fake, 0o755);
  await c.store.update(STORE_KEY, c.board.data);
  const gone = await load(c.dir, { gitPath: fake, parseRemote: () => SLUG, store: c.store });
  await gone.handle({ type: 'createPr', cardId: c.card.id });
  assert.match(gone.notice?.text ?? '', /^Could not reach origin: /);
  assert.match(gone.notice?.text ?? '', /https:\/\/127\.0\.0\.1/); // Named, without its credentials.
  assert.doesNotMatch(gone.notice?.text ?? '', /s3cret/);
  assert.ok((gone.notice?.text.length ?? 0) <= 'Could not reach origin: '.length + 300);
  assert.deepEqual(calls(), []);

  // The branch disappears while the question is open.
  const late: Case = await setup({
    confirm: async (t) => {
      if (t.startsWith('Open a pull request')) g(late.bare, 'update-ref', '-d', `refs/heads/${B}`);
      return true;
    },
  });
  await push(late);
  script({ view: NONE, create: { stdout: URL } });
  await createPr(late);
  assert.equal(late.board.notice?.text, 'Push the branch first');
  assert.ok(!commands().includes('pr create'));
  assert.equal(late.card.pr, null);
});

/** A card in Review that already has a pull request link. */
async function linked(more: Partial<BoardDeps> = {}): Promise<Case & { toDone: () => Promise<void>; unchanged: () => void }> {
  const c = await setup(more);
  c.card.pr = URL;
  script({});
  const before = snapshot(c.dir);
  return {
    ...c,
    toDone: () => move(c.board, c.card, 'Done'),
    unchanged: () => {
      assert.equal(snapshot(c.dir), before);
      assert.deepEqual(c.asked, []);
      assert.notEqual(c.board.activity.events.at(-1)?.type, 'merged');
    },
  };
}
const answer = (state: string, url = URL): { view: Reply } => ({ view: { stdout: JSON.stringify({ url, state }) } });

test('Done with a PR link: only a merged pull request moves the card, and Git is never changed', unix, async () => {
  for (const [state, column, text, openPr] of [
    ['MERGED', 'Done', 'PR merged on GitHub. Run git pull on main to update.', false],
    ['OPEN', 'Review', 'The pull request is still open on GitHub', true],
    ['CLOSED', 'Review', 'The pull request was closed without being merged.', false],
    ['DRAFT', 'Review', 'gh gave an answer that could not be read. Nothing was changed.', false],
  ] as const) {
    const c = await linked();
    script(answer(state));
    await c.toDone();
    assert.equal(columnOf(c.board, c.card), column, state);
    const merged = stored(c.store).filter((e) => e.type === 'prMerged');
    assert.deepEqual(merged, state === 'MERGED' ? [{ type: 'prMerged', branch: B, card: 'Fix login' }] : []);
    const finished = (await c.board.view()).cardStats.weeks.reduce((n, w) => n + w.count, 0);
    assert.equal(finished, state === 'MERGED' ? 1 : 0); // `prMerged` and `cardMoved` are one finish.
    if (state === 'MERGED') assert.deepEqual(stored(c.store).slice(-2).map((e) => e.type), ['prMerged', 'cardMoved']);
    assert.equal(c.board.notice?.text, text);
    assert.equal(c.board.notice?.openPr, openPr ? c.card.id : undefined);
    assert.deepEqual(calls().map((x) => x.argv), [['auth', 'status'], ['pr', 'view', B, '--repo', SLUG, '--json', 'url,state']]);
    c.unchanged();
  }
});

test('a merged pull request collapses the steps like any first merge, and later ones leave them', unix, async () => {
  const c = await linked();
  script(answer('MERGED'));
  const collapsed = async (): Promise<boolean> => (await c.board.view()).stepsCollapsed;
  assert.equal(await collapsed(), false);
  await c.toDone();
  assert.equal(await collapsed(), true);
  await c.board.handle({ type: 'steps', collapsed: false });
  c.card.columnId = colId(c.board, 'Review');
  await c.toDone();
  assert.equal(await collapsed(), false);
  const event = c.board.activity.events.find((e) => e.type === 'prMerged');
  assert.ok(event);
  assert.deepEqual([describe(event), result(event)], [`Pull request from ${B} for "Fix login" merged on GitHub`, 'done']);
  assert.ok(parseActivity(c.store.get(ACTIVITY_KEY))); // Loads again.
  assert.ok(parseActivity({ version: 1, events: [{ at: 1, type: 'prOpened', branch: B, card: 'x' }] })); // A log from before the event.
  await c.store.update(UI_KEY, undefined);
  assert.equal((await (await load(c.dir, { store: c.store })).view()).stepsCollapsed, true); // It counts as a merge on load too.
});

test('removePr: drops only the link, runs no Git and asks nothing; Open PR finds it again', unix, async () => {
  const c = await linked();
  const events = c.board.activity.events.length;
  await c.board.handle({ type: 'removePr', cardId: c.card.id });
  assert.equal(c.card.pr, null);
  assert.equal((c.store.get(STORE_KEY) as { cards: Card[] }).cards[0].pr, null);
  assert.deepEqual([calls(), c.board.activity.events.length], [[], events]);
  c.unchanged();
  await c.board.handle({ type: 'removePr', cardId: c.card.id }); // Nothing to remove.
  assert.equal(c.board.notice, null);
  await push(c);
  script(answer('OPEN'));
  await createPr(c);
  assert.equal(c.card.pr, URL);
});

test('Done with a PR link: every failure keeps the card and says why', unix, async () => {
  const mismatch = "The saved pull request link does not match this branch's pull request";
  for (const [plan, text] of [
    [{ status: { code: 1 } }, /^Run gh auth login/],
    [{ view: { code: 1, stderr: 'error connecting' } }, /^gh failed: error connecting$/],
    [{ view: { stdout: 'not json' } }, /could not be read/],
    [answer('MERGED', URL + '1'), new RegExp(`^${mismatch}$`)],
    [{ view: NONE }, new RegExp(`^${mismatch}$`)],
  ] as const) {
    const c = await linked();
    script(plan);
    await c.toDone();
    assert.match(c.board.notice?.text ?? '', text);
    assert.equal(columnOf(c.board, c.card), 'Review');
    c.unchanged();
  }
  const missing = await linked({ gitPath });
  process.env.PATH = tmpDir();
  try {
    await missing.toDone();
  } finally {
    process.env.PATH = bin + delimiter + realPath;
  }
  assert.equal(missing.board.notice?.text, 'Install the GitHub CLI (gh)');
  missing.unchanged();
});

test('Done with a PR link: untrusted, no GitHub remote and a merge in progress stop before gh', unix, async () => {
  for (const [more, text] of [
    [{ trusted: () => false }, /^Trust this folder/],
    [{ parseRemote: () => null }, /no GitHub remote named origin/],
  ] as const) {
    const c = await linked(more);
    await c.toDone();
    assert.match(c.board.notice?.text ?? '', text);
    assert.deepEqual(calls(), []);
    c.unchanged();
  }
  const c = await linked();
  g(c.dir, 'switch', '-q', 'main');
  commitOn(c.dir, 'other', 'c.txt');
  g(c.dir, 'switch', '-q', B);
  g(c.dir, 'merge', '-q', '--no-ff', '--no-commit', 'other');
  const during = snapshot(c.dir);
  await c.toDone();
  assert.match(c.board.notice?.text ?? '', /^A merge is in progress/);
  assert.equal(snapshot(c.dir), during);
  assert.equal(columnOf(c.board, c.card), 'Review');
  assert.deepEqual(calls(), []);
});

test('Done without a PR link still merges locally', unix, async () => {
  const c = await setup();
  await move(c.board, c.card, 'Done');
  assert.equal(columnOf(c.board, c.card), 'Done');
  assert.equal(c.board.notice?.text, `Merged ${B} into main. The branch is kept.`);
  assert.deepEqual(calls(), []);
});
