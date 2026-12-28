// The Git layer beyond starting a branch: commit, merge, conflicts, branch deletion. Throwaway repos only.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Board, BoardDeps, MERGE_KEY, OpenDoc, STORE_KEY } from '../src/board';
import { GitRunner, aheadBehind, allowed, cardBranches, changedFiles, commitPaths, deleteBranch, git, mergeBranch, startCard } from '../src/git';
import { Card, parseMerge } from '../src/model';
import { describe, result } from '../src/activity';
import { GIT, ROOT, addCard, colId, columnOf, commitOn, g, load, memStore, move, repo, snapshot, stored, tmpDir } from './helpers';

const BUSY = 'A merge is in progress. Finish or abort it first. Nothing was changed.';
const current = (dir: string): string => g(dir, 'branch', '--show-current').trim();

function commit(dir: string, file: string, text: string | null): void {
  if (text === null) g(dir, 'rm', '-q', file);
  else {
    writeFileSync(join(dir, file), text);
    g(dir, 'add', file);
  }
  g(dir, 'commit', '-q', '-m', `change ${file}`);
}

interface Case {
  dir: string;
  board: Board;
  card: Card;
  store: ReturnType<typeof memStore>;
}

/** The default board with one card in Review. `work` runs on its branch, then `onMain` on main. */
async function setup(work: (dir: string) => void, onMain?: (dir: string) => void, more: Partial<BoardDeps> = {}): Promise<Case> {
  const dir = repo();
  const store = memStore();
  const board = await load(dir, { store, ...more });
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  work(dir);
  if (onMain) {
    g(dir, 'switch', '-q', 'main');
    onMain(dir);
    g(dir, 'switch', '-q', 'kl/fix-login');
  }
  // Placed directly, so these tests do not depend on what the Review column does.
  card.columnId = colId(board, 'Review');
  await store.update(STORE_KEY, board.data);
  return { dir, board, card, store };
}

const conflicting = (more: Partial<BoardDeps> = {}): Promise<Case> =>
  setup((d) => commit(d, 'a.txt', 'branch\n'), (d) => commit(d, 'a.txt', 'main\n'), more);

test('allowlist: refuses every history-changing command and every extra flag, and runs nothing', async () => {
  const dir = repo();
  g(dir, 'branch', 'kl/x');
  const before = snapshot(dir);
  const ok = 'refs/heads/kl/x';
  const refused: string[][] = [
    ['stash'], ['stash', 'push'], ['reset'], ['reset', '--hard'], ['rebase', 'main'], ['push'], ['push', '--force'], ['clean', '-fd'],
    ['fetch'], ['pull'], ['checkout', 'main'], ['restore', 'a.txt'], ['-c', 'x=y', 'status'], [],
    ['add', 'a.txt'], ['add', '--'], ['add', '--', '.'], ['add', '.'], ['add', '-A'], ['add', '-u'], ['add', '-N', '--', 'a.txt'],
    ['add', '--intent-to-add', '--', 'a.txt'], ['add', '-f', '--', 'a.txt'], ['add', '--', '../a'], ['add', '--', '/etc/passwd'], ['add', '--', 'dir/'], ['add', '--', 'x/../y'],
    ['commit'], ['commit', '-a', '-m', 'x'], ['commit', '-am', 'x'], ['commit', '--amend', '-m', 'x'], ['commit', '-m', 'x', '--no-verify'], ['commit', '-m', ' '], ['commit', '--no-edit'],
    ['merge', 'kl/x'], ['merge', '--no-ff', '-m', 'x', 'main'], ['merge', '--squash', '-m', 'x', 'kl/x'], ['merge', '--no-ff', '-X', 'theirs', '-m', 'x', 'kl/x'],
    ['merge', '--no-ff', '-m', 'x', '-s', 'ours', 'kl/x'], ['merge', '--no-ff', '-m', 'x', 'kl/x', 'kl/y'], ['merge', '--no-ff', '-m', 'x', 'kl/../main'], ['merge', '--continue'], ['merge', '--quit'],
    ['branch'], ['branch', '-D', 'kl/x'], ['branch', '--delete', 'kl/x'], ['branch', '-d', '-f', 'kl/x'], ['branch', '-d', '--force', 'kl/x'], ['branch', '-f', 'kl/x'], ['branch', '-d', 'main'],
    ['branch', '-m', 'kl/x', 'kl/y'], ['branch', '-M', 'kl/x', 'kl/y'], ['branch', '-c', 'kl/x', 'kl/y'], ['branch', '-d', 'kl/x', 'main'],
    ['switch', '-f', 'main'], ['switch', '--discard-changes', 'main'], ['switch', '-C', 'kl/x', 'refs/heads/main'], ['switch', 'feature'], ['switch', '-'],
    ['diff'], ['diff', '--name-only', '--diff-filter=U'], ['diff', '--ext-diff'], ['diff', '--output=x'],
    ['log'], ['log', '-1', ok], ['log', '-1', '--show-signature', '--format=%ct%x00%s', ok], ['log', '-1', '--no-show-signature', '--format=%ct%x00%s', '--output=x'],
    ['rev-list', '--all'], ['rev-list', '--count', '--left-right', 'main...kl/x'], ['rev-parse', 'HEAD'], ['show-ref', '-d', ok], ['status'],
  ];
  for (const args of refused) {
    assert.equal(allowed(args), false, args.join(' '));
    await assert.rejects(git(GIT, dir, args), /not allowed/, args.join(' '));
  }
  assert.equal(snapshot(dir), before);
});

test('commit: only the ticked files, whatever their names', async () => {
  const dir = repo();
  mkdirSync(join(dir, 'sub'));
  commit(dir, 'gone.txt', 'x\n');
  commit(dir, 'staged-gone.txt', 'y\n');
  for (const f of ['*.txt', '-A', 'sub/ü n.txt', 'other.txt']) writeFileSync(join(dir, f), f);
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
  rmSync(join(dir, 'gone.txt'));
  g(dir, 'rm', '-q', 'staged-gone.txt');
  const ticked = ['*.txt', '-A', 'sub/ü n.txt', 'gone.txt', 'staged-gone.txt'];
  assert.deepEqual(await commitPaths(GIT, dir, ticked, '-m "x" $(id)'), { ok: true });
  assert.deepEqual(g(dir, 'show', '--format=', '--name-only', '-z', 'HEAD').split('\0').filter(Boolean).sort(), [...ticked].sort());
  assert.equal(g(dir, 'log', '-1', '--format=%s').trim(), '-m "x" $(id)');
  assert.deepEqual((await changedFiles(GIT, dir))?.map((f) => f.path), ['a.txt', 'other.txt']); // Neither was ticked.
});

test('commit: refused before add runs when it would take the wrong files', async () => {
  const dir = repo();
  writeFileSync(join(dir, 'b.txt'), 'b\n');
  writeFileSync(join(dir, 'c.txt'), 'c\n');
  g(dir, 'add', 'c.txt');
  const before = snapshot(dir);
  const reason = async (paths: string[]): Promise<string | false> => {
    const r = await commitPaths(GIT, dir, paths, 'x');
    return !r.ok && r.reason;
  };
  assert.equal(await reason(['b.txt']), 'other-staged');
  assert.equal(await reason([]), 'no-files');
  for (const p of ['a.txt', 'missing.txt', '../x', '/etc/passwd', '.', '', '.git/config', 'b.txt/']) assert.equal(await reason([p, 'c.txt']), 'bad-path', p);
  assert.equal(snapshot(dir), before);
  assert.deepEqual(await commitPaths(GIT, dir, ['b.txt', 'c.txt'], 'both'), { ok: true });
});

const NO_REMOTE = 'This repository has no GitHub remote named origin';

/** The Review column's move, panel and commit, through the board. */
test('review: only on the card\'s own branch; the panel lists changes and commits the ticked ones', async () => {
  const dir = repo();
  const store = memStore();
  const opened: string[] = [];
  let docs: OpenDoc[] = [];
  const board = await load(dir, { store, openDocs: () => docs, openFile: async (p, how) => void opened.push(`${p.slice(dir.length + 1)} ${how}`) });
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'Review');
  assert.match(board.notice?.text ?? '', /no branch yet\. Move it to In Progress first\. Nothing/);
  await move(board, card, 'In Progress');
  assert.equal((await board.view()).review, null);
  g(dir, 'switch', '-q', 'main');
  await move(board, card, 'Review');
  assert.equal(board.notice?.text, 'Switch to kl/fix-login first (move the card to In Progress). Nothing was changed.');
  assert.equal(columnOf(board, card), 'In Progress');
  g(dir, 'switch', '-q', 'kl/fix-login');
  await board.handle({ type: 'commit', cardId: card.id, paths: ['a.txt'], message: 'x' });
  assert.match(board.notice?.text ?? '', /review column first/);
  await move(board, card, 'Review');
  assert.equal(columnOf(board, card), 'Review');
  const base = { cardId: card.id, title: 'Fix login', branch: 'kl/fix-login', base: 'main', github: { push: NO_REMOTE, pr: NO_REMOTE, link: null } };
  assert.deepEqual((await board.view()).review, { ...base, files: [], total: 0, ahead: 0 });

  writeFileSync(join(dir, 'a.txt'), 'changed\n');
  writeFileSync(join(dir, 'new.txt'), 'new\n');
  const files = [{ path: 'a.txt', tracked: true }, { path: 'new.txt', tracked: false }];
  assert.deepEqual((await board.view()).review, { ...base, files, total: 2, ahead: null });
  const head = g(dir, 'rev-parse', 'HEAD');
  assert.equal(g(dir, 'log', '--format=%s', 'main..').trim(), ''); // Nothing is ever committed on its own.
  const send = (paths: string[]): Promise<void> => board.handle({ type: 'commit', cardId: card.id, paths, message: ' Fix it ' });
  await send([]);
  assert.match(board.notice?.text ?? '', /Tick at least one/);
  await send(['../a.txt']);
  assert.match(board.notice?.text ?? '', /no changes to commit/);
  docs = [{ fsPath: join(dir, 'a.txt'), isDirty: true }];
  await send(['a.txt']);
  assert.match(board.notice?.text ?? '', /^Save or close/);
  docs = [];
  assert.equal(g(dir, 'rev-parse', 'HEAD'), head);
  await send(['a.txt']);
  assert.deepEqual(board.notice, { kind: 'ok', text: 'Committed 1 file to kl/fix-login.' });
  assert.equal(g(dir, 'log', '--format=%s', 'main..').trim(), 'Fix it');
  assert.deepEqual((await board.view()).review?.files, [files[1]]);
  assert.deepEqual(stored(store).at(-1), { type: 'committed', branch: 'kl/fix-login', card: 'Fix login' });
  assert.doesNotMatch(JSON.stringify(stored(store)), /Fix it|a\.txt/); // No message text, no file names.

  await board.handle({ type: 'openFile', path: 'new.txt' });
  await board.handle({ type: 'openFile', path: 'a.txt' }); // Committed, so no longer in git status.
  assert.match(board.notice?.text ?? '', /a\.txt has no changes/);
  writeFileSync(join(dir, 'a.txt'), 'again\n');
  await board.handle({ type: 'openFile', path: 'a.txt' });
  rmSync(join(dir, 'a.txt'));
  await board.handle({ type: 'openFile', path: 'a.txt' });
  assert.deepEqual(opened, ['new.txt file', 'a.txt diff', 'a.txt deleted']);
  g(dir, 'restore', 'a.txt');
  rmSync(join(dir, 'new.txt'));
  assert.equal((await board.view()).review?.ahead, 1);
  g(dir, 'switch', '-q', 'main');
  await send(['a.txt']); // Switched away in a terminal: the panel is gone and a late commit is refused.
  assert.match(board.notice?.text ?? '', /^Switch to kl\/fix-login first/);
  assert.equal((await board.view()).review, null);
});

test('commit: a failing or slow hook is reported, never retried', async () => {
  const dir = repo();
  const hook = join(dir, '.git/hooks/pre-commit');
  const runs = join(tmpDir(), 'runs');
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
  writeFileSync(hook, `#!/bin/sh\necho run >> '${runs}'\necho 'hook says no' >&2\nexit 1\n`);
  chmodSync(hook, 0o755);
  const head = g(dir, 'rev-parse', 'HEAD');
  const r = await commitPaths(GIT, dir, ['a.txt'], 'x');
  assert.ok(!r.ok && r.reason === 'git-error' && /hook says no/.test(r.message));
  writeFileSync(hook, `#!/bin/sh\necho run >> '${runs}'\nexec sleep 5\n`);
  const slow = await commitPaths({ ...GIT, slowMs: 300 }, dir, ['a.txt'], 'x');
  assert.ok(!slow.ok && slow.reason === 'timeout' && /took too long/.test(slow.message));
  assert.equal(readFileSync(runs, 'utf8'), 'run\nrun\n');
  assert.equal(g(dir, 'rev-parse', 'HEAD'), head);
});

test('merge: a clean merge makes a merge commit on main, keeps the branch and moves the card', async () => {
  const asked: string[] = [];
  const { dir, board, card, store } = await setup((d) => commit(d, 'b.txt', 'new\n'), (d) => commit(d, 'c.txt', 'other\n'), {
    confirm: async (t, b) => (asked.push(`${t} [${b}]`), true),
  });
  await move(board, card, 'Done');
  assert.deepEqual(asked, ['Merge kl/fix-login into main? [Merge]']);
  assert.equal(columnOf(board, card), 'Done');
  assert.equal(current(dir), 'main');
  assert.equal(g(dir, 'log', '-1', '--format=%s').trim(), 'Merge kl/fix-login into main');
  assert.equal(g(dir, 'rev-parse', 'HEAD^2'), g(dir, 'rev-parse', 'kl/fix-login'));
  assert.equal(store.get(MERGE_KEY), undefined);
  assert.equal(board.notice?.kind, 'ok');
  assert.deepEqual(stored(store).slice(-2), [
    { type: 'merged', branch: 'kl/fix-login', card: 'Fix login' },
    { type: 'cardMoved', card: 'Fix login', from: 'Review', to: 'Done' },
  ]);
});

test('merge: a repo that would fast-forward still gets a merge commit; cancelling changes nothing', async () => {
  let answer = false;
  const { dir, board, card } = await setup((d) => commit(d, 'b.txt', 'new\n'), undefined, { confirm: async () => answer });
  const before = snapshot(dir);
  await move(board, card, 'Done');
  assert.equal(columnOf(board, card), 'Review');
  assert.equal(snapshot(dir), before);
  answer = true;
  await move(board, card, 'Done');
  assert.equal(g(dir, 'rev-list', '--count', '--min-parents=2', 'main').trim(), '1');
});

test('merge: an already merged branch moves the card and changes nothing in Git', async () => {
  const { dir, board, card } = await setup((d) => commit(d, 'b.txt', 'new\n'), (d) => g(d, 'merge', '-q', 'kl/fix-login'), {
    confirm: async () => assert.fail('nothing to confirm'),
  });
  const before = snapshot(dir);
  await move(board, card, 'Done');
  assert.equal(columnOf(board, card), 'Done');
  assert.equal(snapshot(dir), before);
});

test('merge: blocked with no branch, a deleted branch, no main, a tag of the same name, or a dirty tree', async () => {
  const { dir, board, card } = await setup((d) => commit(d, 'b.txt', 'new\n'));
  const blocked = async (c: Card, text: RegExp): Promise<void> => {
    const before = snapshot(dir);
    const from = columnOf(board, c);
    await move(board, c, 'Done');
    assert.match(board.notice?.text ?? '', text);
    assert.equal(columnOf(board, c), from);
    assert.equal(snapshot(dir), before);
  };
  await blocked(await addCard(board, 'No branch'), /has no branch yet/);
  writeFileSync(join(dir, 'a.txt'), 'dirty\n');
  await blocked(card, /uncommitted changes/);
  g(dir, 'commit', '-q', '-am', 'clean again');
  g(dir, 'tag', 'kl/fix-login', 'main');
  await blocked(card, /tag is also named/);
  g(dir, 'tag', '-d', 'kl/fix-login');
  g(dir, 'branch', '-m', 'main', 'trunk');
  await blocked(card, /no main or master/);
  g(dir, 'branch', '-m', 'trunk', 'main');
  g(dir, 'switch', '-q', 'main');
  g(dir, 'branch', '-D', 'kl/fix-login');
  await blocked(card, /no longer exists/);
});

test('merge: uncommitted work on a branch with no commits is not mistaken for merged', async () => {
  const { dir, board, card } = await setup((d) => writeFileSync(join(d, 'a.txt'), 'work\n'));
  await move(board, card, 'Done');
  assert.equal(columnOf(board, card), 'Review');
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'work\n');
});

test('merge: when Git refuses to start, the card stays and the earlier branch is checked out again', async () => {
  const { dir, board, card, store } = await setup((d) => commit(d, 'b.txt', 'new\n'));
  g(dir, 'switch', '-q', '-c', 'kl/other', 'main');
  writeFileSync(join(dir, 'b.txt'), 'untracked\n'); // The merge would overwrite this, so Git refuses it.
  const before = snapshot(dir);
  await move(board, card, 'Done');
  assert.match(board.notice?.text ?? '', /Nothing was merged\. You are on kl\/other\./);
  assert.equal(columnOf(board, card), 'Review');
  assert.equal(snapshot(dir), before);
  assert.equal(readFileSync(join(dir, 'b.txt'), 'utf8'), 'untracked\n');
  assert.equal(store.get(MERGE_KEY), undefined);
});

test('merge: a hook that refuses the merge commit leaves a merge that can be aborted', async () => {
  const { dir, board, card } = await setup((d) => commit(d, 'b.txt', 'new\n'));
  const before = snapshot(dir);
  const hook = join(dir, '.git/hooks/pre-merge-commit');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n');
  chmodSync(hook, 0o755);
  await move(board, card, 'Done');
  assert.match(board.notice?.text ?? '', /The merge is not finished/);
  assert.deepEqual((await board.view()).merge, { card: 'Fix login', conflicts: 0 });
  await board.handle({ type: 'abortMerge' });
  assert.equal(snapshot(dir), before);
});

test('commit: conflicts left by something other than a merge are never committed', async () => {
  const dir = repo();
  writeFileSync(join(dir, 'a.txt'), 'stashed\n');
  g(dir, 'stash', '-q');
  commit(dir, 'a.txt', 'other\n');
  assert.throws(() => g(dir, 'stash', 'pop'));
  const r = await commitPaths(GIT, dir, ['a.txt'], 'x');
  assert.equal(!r.ok && r.reason, 'conflict');
});

test('conflict: the card stays, every other Git action is blocked, and the banner survives a reload', async () => {
  const { dir, board, card, store } = await conflicting();
  await move(board, card, 'Done');
  assert.equal(columnOf(board, card), 'Review');
  assert.equal(current(dir), 'main');
  assert.deepEqual((await board.view()).merge, { card: 'Fix login', conflicts: 1 });
  assert.match(board.notice?.text ?? '', /Merge conflict in 1 file: a\.txt/);
  assert.equal(stored(store).at(-1)?.type, 'mergeConflict');

  const again = await load(dir, { store }); // A window reload: a new Board on the same repo and storage.
  assert.deepEqual((await again.view()).merge, { card: 'Fix login', conflicts: 1 });
  const same = again.data.cards[0];
  const before = snapshot(dir);
  for (const column of ['Done', 'In Progress']) {
    await move(again, same, column);
    assert.equal(again.notice?.text, BUSY);
    assert.equal(columnOf(again, same), 'Review');
  }
  for (const r of [await startCard(GIT, dir, 'x'), await commitPaths(GIT, dir, ['a.txt'], 'x'), await deleteBranch(GIT, dir, 'kl/fix-login'), await mergeBranch(GIT, dir, 'kl/fix-login', async () => assert.fail())]) {
    assert.equal(!r.ok && r.message, BUSY);
  }
  assert.equal(snapshot(dir), before);
  await again.handle({ type: 'abortMerge' }); // The reloaded board can still abort it, back on the card's branch.
  assert.equal(current(dir), 'kl/fix-login');
  assert.equal((await again.view()).merge, null);
});

test('finish: refused while markers remain, even in a file staged by hand; then commits and moves the card', async () => {
  const { dir, board, card, store } = await conflicting();
  await move(board, card, 'Done');
  const head = g(dir, 'rev-parse', 'HEAD');
  for (const text of [null, 'x\n=======\ny\n', 'x\r\n>>>>>>> kl/fix-login\r\n']) {
    if (text !== null) writeFileSync(join(dir, 'a.txt'), text);
    if (text !== null) g(dir, 'add', 'a.txt');
    await board.handle({ type: 'finishMerge' });
    assert.match(board.notice?.text ?? '', /still in: a\.txt/);
    assert.equal(g(dir, 'rev-parse', 'HEAD'), head);
  }
  writeFileSync(join(dir, 'a.txt'), 'both\n'); // The staged copy still has markers; the saved file must win.
  await board.handle({ type: 'finishMerge' });
  assert.equal(columnOf(board, card), 'Done');
  assert.equal(g(dir, 'show', 'HEAD:a.txt'), 'both\n');
  assert.equal(g(dir, 'log', '-1', '--format=%B').trim(), 'Merge kl/fix-login into main');
  assert.equal(g(dir, 'rev-parse', 'HEAD^2'), g(dir, 'rev-parse', 'kl/fix-login'));
  assert.equal(g(dir, 'status', '--porcelain'), '');
  assert.equal(store.get(MERGE_KEY), undefined);
  assert.equal((await board.view()).merge, null);
  assert.equal(stored(store).at(-2)?.type, 'mergeFinished');
});

const KINDS: Array<[string, (d: string) => void, (d: string) => void]> = [
  ['both changed', (d) => commit(d, 'a.txt', 'branch\n'), (d) => commit(d, 'a.txt', 'main\n')],
  ['deleted on the branch', (d) => commit(d, 'a.txt', null), (d) => commit(d, 'a.txt', 'main\n')],
  ['deleted on main', (d) => commit(d, 'a.txt', 'branch\n'), (d) => commit(d, 'a.txt', null)],
  ['added on both', (d) => commit(d, 'n.txt', 'branch\n'), (d) => commit(d, 'n.txt', 'main\n')],
  ['binary', (d) => commit(d, 'a.bin', '\0branch'), (d) => commit(d, 'a.bin', '\0main')],
];
for (const [kind, work, onMain] of KINDS) {
  test(`abort: ${kind}: back on the card's branch with a clean tree`, async () => {
    const { dir, board, card, store } = await setup(work, onMain);
    const before = snapshot(dir);
    await move(board, card, 'Done');
    assert.equal((await board.view()).merge?.conflicts, 1);
    const file = g(dir, 'diff', '--name-only', '--diff-filter=U').trim().split('\n')[0];
    writeFileSync(join(dir, file), 'half resolved\n');
    g(dir, 'add', file); // Resolved and staged by hand, then abandoned.
    await board.handle({ type: 'abortMerge' });
    assert.equal(snapshot(dir), before);
    assert.equal(current(dir), 'kl/fix-login');
    assert.equal(columnOf(board, card), 'Review');
    assert.equal(store.get(MERGE_KEY), undefined);
    assert.equal(stored(store).at(-1)?.type, 'mergeAborted');
  });
}

test('finish: a conflicted file deleted as the fix is committed as deleted', async () => {
  const { dir, board, card } = await conflicting();
  await move(board, card, 'Done');
  rmSync(join(dir, 'a.txt'));
  await board.handle({ type: 'finishMerge' });
  assert.equal(columnOf(board, card), 'Done');
  assert.equal(g(dir, 'ls-files'), '');
});

test('conflict: the conflicted files open, at most 10, and a failure to open one loses nothing', async () => {
  const names = Array.from({ length: 12 }, (_, i) => `f${String(i).padStart(2, '0')}.txt`);
  const write = (text: string) => (d: string): void => {
    for (const f of names) writeFileSync(join(d, f), text);
    commit(d, 'z.txt', text);
    g(d, 'add', '.');
    g(d, 'commit', '-q', '-m', 'many');
  };
  const opened: string[] = [];
  const openFile = async (p: string, how: string): Promise<void> => {
    opened.push(`${how} ${p}`);
    throw new Error('editor closed'); // A file that will not open must not lose the merge.
  };
  const { dir, board, card } = await setup(write('branch\n'), write('main\n'), { openFile });
  await move(board, card, 'Done');
  assert.deepEqual(opened, names.slice(0, 10).map((f) => `conflict ${join(dir, f)}`));
  assert.equal((await board.view()).merge?.conflicts, 13);
  assert.match(board.notice?.text ?? '', /in 13 files: f00\.txt, .* and 8 more\. Fix them and finish the merge, or abort it\./);

  opened.length = 0;
  const gone = await setup((d) => (commit(d, 'a.txt', null), commit(d, 'n.txt', 'branch\n')), (d) => (commit(d, 'a.txt', 'main\n'), commit(d, 'n.txt', 'main\n')), { openFile });
  g(gone.dir, 'switch', '-q', 'main');
  await move(gone.board, gone.card, 'Done');
  assert.deepEqual(opened, ['a.txt', 'n.txt'].map((f) => `conflict ${join(gone.dir, f)}`)); // Git keeps main's edited a.txt on disk.
});

test('conflict: after an abort the same card can be merged again and finished', async () => {
  const { dir, board, card, store } = await conflicting();
  await move(board, card, 'Done');
  await board.handle({ type: 'abortMerge' });
  await move(board, card, 'Done');
  writeFileSync(join(dir, 'a.txt'), 'both\n');
  await board.handle({ type: 'finishMerge' });
  assert.equal(columnOf(board, card), 'Done');
  assert.equal(current(dir), 'main');
  assert.equal(g(dir, 'rev-parse', '--verify', 'kl/fix-login').trim().length, 40); // The branch is kept.
  assert.deepEqual(stored(store).slice(-5).map((e) => e.type), ['mergeConflict', 'mergeAborted', 'mergeConflict', 'mergeFinished', 'cardMoved']);
});

test('abort: declining the question keeps the merge', async () => {
  let answer = true;
  const { board, card } = await conflicting({ confirm: async () => answer });
  await move(board, card, 'Done');
  answer = false;
  await board.handle({ type: 'abortMerge' });
  assert.equal((await board.view()).merge?.conflicts, 1);
});

test('a merge started in a terminal shows with no card, and can be finished or aborted', async () => {
  for (const end of ['finishMerge', 'abortMerge'] as const) {
    const { dir, board, card, store } = await conflicting();
    // A record left over from an older merge must not be matched to this one.
    await store.update(MERGE_KEY, { version: 1, cardId: card.id, columnId: colId(board, 'Done'), branch: 'kl/fix-login', head: 'a'.repeat(40), files: [] });
    g(dir, 'switch', '-q', 'main');
    assert.throws(() => g(dir, 'merge', 'kl/fix-login'));
    assert.deepEqual((await board.view()).merge, { card: null, conflicts: 1 });
    writeFileSync(join(dir, 'a.txt'), 'both\n');
    await board.handle({ type: end });
    assert.equal(board.notice?.kind, 'ok', board.notice?.text);
    assert.equal((await board.view()).merge, null);
    assert.equal(current(dir), 'main');
    assert.equal(columnOf(board, card), 'Review');
    if (end === 'finishMerge') assert.equal(g(dir, 'log', '-1', '--format=%B').trim(), "Merge branch 'kl/fix-login'");
    await board.handle({ type: end });
    assert.match(board.notice?.text ?? '', /No merge is in progress/);
  }
});

test('unsaved files block every Git action', async () => {
  let docs: OpenDoc[] = [];
  const { dir, board, card } = await conflicting({ openDocs: () => docs });
  const unsaved = [{ fsPath: join(dir, 'a.txt'), isDirty: true }];
  const blocked = async (act: () => Promise<void>): Promise<void> => {
    docs = unsaved;
    const before = snapshot(dir);
    await act();
    assert.match(board.notice?.text ?? '', /^Save or close these files first: a\.txt\./);
    assert.equal(snapshot(dir), before);
    docs = [];
  };
  await blocked(() => move(board, card, 'In Progress'));
  await blocked(() => move(board, card, 'Done'));
  await move(board, card, 'Done');
  await blocked(() => board.handle({ type: 'finishMerge' }));
  await blocked(() => board.handle({ type: 'abortMerge' }));
});

test('files left unsaved while the merge question is open still block the merge', async () => {
  const docs: OpenDoc[] = [];
  const { dir, board, card } = await setup((d) => commit(d, 'b.txt', 'new\n'), undefined, {
    openDocs: () => docs,
    confirm: async () => (docs.push({ fsPath: join(dir, 'a.txt'), isDirty: true }), true),
  });
  const before = snapshot(dir);
  await move(board, card, 'Done');
  assert.match(board.notice?.text ?? '', /^Save or close/);
  assert.equal(snapshot(dir), before);
});

test('an untrusted folder runs no Git at all, not even mid-merge', async () => {
  const { dir, board, card, store } = await conflicting();
  await move(board, card, 'Done');
  const calls = join(tmpDir(), 'calls');
  const bin = join(tmpDir(), 'git-probe');
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> '${calls}'\nexec git "$@"\n`);
  chmodSync(bin, 0o755);
  const again = await load(dir, { store, gitPath: bin, trusted: () => false });
  const same = again.data.cards[0];
  for (const act of [() => move(again, same, 'Done'), () => move(again, same, 'In Progress'), () => again.handle({ type: 'finishMerge' }), () => again.handle({ type: 'abortMerge' })]) {
    await act();
    assert.match(again.notice?.text ?? '', /Trust this folder/);
  }
  assert.equal((await again.view()).merge, null);
  assert.equal(existsSync(calls), false);
  const untrusted: GitRunner = { path: bin, trusted: () => false };
  await assert.rejects(commitPaths(untrusted, dir, ['a.txt'], 'x'), /until this folder is trusted/);
  await assert.rejects(deleteBranch(untrusted, dir, 'kl/fix-login'), /until this folder is trusted/);
  assert.equal(existsSync(calls), false);
});

test('branches: listed with their last commit; only a merged, not current one is deleted', async () => {
  const dir = repo();
  commitOn(dir, 'kl/open', 'o.txt');
  g(dir, 'switch', '-q', 'main');
  commitOn(dir, 'kl/merged', 'm.txt');
  g(dir, 'switch', '-q', 'main');
  g(dir, 'merge', '-q', '--no-ff', '-m', 'm', 'kl/merged');
  g(dir, 'branch', 'feature');
  const list = await cardBranches(GIT, dir);
  assert.deepEqual(list.map((b) => [b.name, b.subject]), [['kl/merged', 'kl/merged'], ['kl/open', 'kl/open']]);
  assert.ok(Math.abs(list[0].at - Date.now()) < 60_000);
  assert.deepEqual(await aheadBehind(GIT, dir, 'main', 'kl/open'), { ahead: 1, behind: 2 });
  const reason = async (b: string): Promise<string | false> => {
    const r = await deleteBranch(GIT, dir, b);
    return !r.ok && r.reason;
  };
  const before = snapshot(dir);
  assert.equal(await reason('kl/open'), 'not-merged');
  assert.equal(await reason('main'), 'no-branch');
  assert.equal(await reason('kl/none'), 'no-branch');
  assert.equal(snapshot(dir), before);
  g(dir, 'switch', '-q', 'kl/merged');
  assert.equal(await reason('kl/merged'), 'current-branch');
  g(dir, 'switch', '-q', 'kl/open');
  assert.equal(await reason('kl/merged'), 'not-on-base');
  g(dir, 'switch', '-q', 'main');
  assert.equal(await reason('kl/merged'), false);
  assert.deepEqual((await cardBranches(GIT, dir)).map((b) => b.name), ['kl/open']);
});

test('branches: rows, switch, and delete only from main; the card loses just its branch', async () => {
  const asked: string[] = [];
  let answer = false;
  const { dir, board, card, store } = await setup((d) => commit(d, 'b.txt', 'new\n'), undefined, { confirm: async (t) => (asked.push(t), answer) });
  g(dir, 'branch', 'kl/loose', 'main');
  const rows = async () => (await board.viewData('branches')).branches?.rows.map((r) => [r.name, r.card, r.ahead, r.behind, r.current, r.subject]);
  assert.deepEqual(await rows(), [
    ['kl/fix-login', 'Fix login', 1, 0, true, 'change b.txt'],
    ['kl/loose', null, 0, 0, false, 'init'],
  ]);
  const before = snapshot(dir);
  await board.handle({ type: 'deleteBranch', branch: 'kl/loose' }); // Not on main: no question, no delete.
  assert.equal(board.notice?.text, 'Switch to main to delete kl/loose. Nothing was changed.');
  await board.handle({ type: 'switchBranch', branch: 'kl/gone' });
  assert.match(board.notice?.text ?? '', /no longer exists/);
  writeFileSync(join(dir, 'a.txt'), 'dirty\n');
  await board.handle({ type: 'switchBranch', branch: 'kl/loose' });
  assert.match(board.notice?.text ?? '', /uncommitted changes/);
  g(dir, 'restore', 'a.txt');
  assert.equal(snapshot(dir), before);
  assert.deepEqual(asked, []);

  await board.handle({ type: 'switchBranch', branch: 'kl/loose' });
  assert.equal(current(dir), 'kl/loose');
  g(dir, 'switch', '-q', 'main');
  g(dir, 'merge', '-q', '--no-ff', '-m', 'm', 'kl/fix-login');
  await board.handle({ type: 'deleteBranch', branch: 'kl/fix-login' }); // Cancelled.
  assert.equal(card.branch, 'kl/fix-login');
  answer = true;
  await board.handle({ type: 'deleteBranch', branch: 'kl/fix-login' });
  assert.equal(asked.at(-1), 'Delete the branch kl/fix-login? The card "Fix login" is kept.');
  assert.equal(card.branch, null);
  assert.equal(board.data.cards.length, 1);
  assert.equal((JSON.parse(store.raw.get(STORE_KEY) as string) as { cards: Card[] }).cards[0].branch, null);
  assert.deepEqual(stored(store).at(-1), { type: 'branchDeleted', branch: 'kl/fix-login', card: 'Fix login' });

  const log = board.activity.events.map((e) => ({ text: describe(e), result: result(e) })).reverse();
  assert.deepEqual([log[0].text, log[0].result], ['Branch kl/fix-login of "Fix login" deleted', 'done']);
  assert.equal(log.at(-1)?.result, null); // Creating the card ran no Git.
  assert.ok(log.some((e) => e.result === 'blocked' && /blocked: uncommitted changes/.test(e.text)));
  assert.equal(result({ at: 0, type: 'gitBlocked', card: '', reason: 'git error' }), 'failed');
  assert.equal(result({ at: 0, type: 'mergeConflict', card: '', branch: 'kl/x' }), 'failed');
});

test('test-repo script: a new repo each time; diverge makes a conflict without touching the open folder', async () => {
  const script = join(__dirname, '../../scripts/test-repo.mjs');
  const run = (...args: string[]): string => execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, TMPDIR: ROOT }, stdio: 'pipe' });
  const path = (out: string): string => /^Repo: (.+)$/m.exec(out)?.[1] ?? '';
  const dir = path(run());
  assert.ok(dir.startsWith(ROOT + '/kl-test-'));
  assert.notEqual(path(run()), dir);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8').split('\n').length, 6);
  assert.throws(() => run('diverge', dir), /Switch the test repo to a card branch first/); // main is checked out.
  assert.throws(() => run('diverge', repo()), /not a repo made by this script/);
  g(dir, 'switch', '-q', '-c', 'kl/x');
  writeFileSync(join(dir, 'a.txt'), 'on the card\n');
  g(dir, 'commit', '-q', '-am', 'card');
  const before = snapshot(dir).split('|').filter((_, i) => i !== 1); // All but the refs.
  run('diverge', dir);
  assert.deepEqual(snapshot(dir).split('|').filter((_, i) => i !== 1), before);
  assert.equal(g(dir, 'worktree', 'list').trim().split('\n').length, 1);
  const r = await mergeBranch(GIT, dir, 'kl/x', async () => {});
  assert.equal(!r.ok && r.reason, 'conflict');
});

test('test-repo script: history makes commits by three authors over months, one of them the repo user', async () => {
  const script = join(__dirname, '../../scripts/test-repo.mjs');
  const out = execFileSync(process.execPath, [script, 'history'], { encoding: 'utf8', env: { ...process.env, TMPDIR: ROOT }, stdio: 'pipe' });
  const dir = /^Repo: (.+)$/m.exec(out)?.[1] ?? '';
  assert.ok(dir.startsWith(ROOT + '/kl-test-'));
  assert.match(out, /^7\. Charts: /m);
  const userEmail = async (): Promise<string> => g(dir, 'config', '--local', 'user.email').trim();
  const { git: s } = await (await load(dir, { userEmail })).stats(false);
  assert.ok(!('error' in s));
  assert.equal(s.total, 43); // The usual first commit, and 42 more.
  assert.deepEqual(s.authors.map((a) => a.label).sort(), ['Ben Ito', 'Bots', 'Test', 'You']);
  assert.ok(s.weeks.filter((w) => w.count > 0).length >= 13);
  assert.equal(new Set(s.days.map((d) => d.level)).size, 5); // Every step of the grid shows.
});

test('merge record: storage is validated like the board', () => {
  const good = { version: 1, cardId: 'a1', columnId: 'b2', branch: 'kl/x', head: 'a'.repeat(40), files: ['a.txt'] };
  assert.deepEqual(parseMerge(good), good);
  for (const bad of [null, undefined, [], {}, { ...good, version: 2 }, { ...good, cardId: '../x' }, { ...good, branch: 'main' }, { ...good, head: 'HEAD' }, { ...good, files: [1] }, { ...good, files: Array(1001).fill('a') }, { ...good, extra: 1 }]) {
    assert.equal(parseMerge(bad), null, JSON.stringify(bad)?.slice(0, 80));
  }
});
