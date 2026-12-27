// Runs against throwaway repos only; see helpers.ts.
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { ACTIVITY_KEY, ACTIVITY_UNREADABLE_KEY, Board, SECTION_KEY, STORE_KEY, UNREADABLE_KEY, parseMessage, unsavedInRepo, unsavedMessage } from '../src/board';
import { ActivityEvent, MAX_EVENTS, ago, append } from '../src/activity';
import { actionLine, uniqueBranch } from '../src/model';
import { GitRunner, branchNameFor, currentBranch, defaultBranch, gitAccess, startCard } from '../src/git';
import { GIT, addCard, colId, columnOf, commitOn, g, load, memStore, move, repo, snapshot, stored, tmpDir } from './helpers';

test('branch names keep only [a-z0-9-] under kl/', () => {
  assert.equal(branchNameFor('Fix login'), 'kl/fix-login');
  assert.equal(branchNameFor('  Fix   LOGIN!! '), 'kl/fix-login');
  assert.equal(branchNameFor('../x'), 'kl/x');
  assert.equal(branchNameFor('-rf --force'), 'kl/rf-force');
  assert.equal(branchNameFor('a..b'), 'kl/a-b');
  assert.equal(branchNameFor('x.lock'), 'kl/x-lock');
  assert.equal(branchNameFor('HEAD'), 'kl/head');
  assert.equal(branchNameFor('$(rm -rf ~); `id`'), 'kl/rm-rf-id');
  assert.equal(branchNameFor('Café ünïcode'), 'kl/caf-n-code');
  assert.equal(branchNameFor('🚀🔥'), null);
  assert.equal(branchNameFor('...'), null);
  const long = branchNameFor('word '.repeat(50));
  assert.ok(long !== null && long.length <= 43 && !long.endsWith('-'));
  for (const t of ['Fix login', '../x', 'a..b', 'x.lock', 'word '.repeat(50), '@{u}', 'a/b\\c']) {
    const name = branchNameFor(t);
    assert.ok(name && /^kl\/[a-z0-9]+(-[a-z0-9]+)*$/.test(name), `${t} -> ${name}`);
  }
});

test('success: creates kl/<slug> from main and switches to it', async () => {
  const dir = repo();
  const head = g(dir, 'rev-parse', 'HEAD');
  assert.deepEqual(await startCard(GIT, dir, 'Fix login'), { ok: true, branch: 'kl/fix-login', created: true });
  assert.equal(g(dir, 'branch', '--show-current').trim(), 'kl/fix-login');
  assert.equal(g(dir, 'rev-parse', 'HEAD'), head);
});

test('base: a new card branch starts from main, not from the current branch', async () => {
  const dir = repo();
  const main = g(dir, 'rev-parse', 'main');
  commitOn(dir, 'feature', 'f.txt');
  assert.notEqual(g(dir, 'rev-parse', 'HEAD'), main);
  const r = await startCard(GIT, dir, 'Fix login');
  assert.deepEqual(r, { ok: true, branch: 'kl/fix-login', created: true });
  assert.equal(g(dir, 'rev-parse', 'kl/fix-login'), main);
});

test('base: uses master when there is no main', async () => {
  const dir = repo('master');
  const master = g(dir, 'rev-parse', 'master');
  commitOn(dir, 'feature', 'f.txt');
  assert.equal(await defaultBranch(GIT, dir), 'master');
  const r = await startCard(GIT, dir, 'Fix login');
  assert.equal(r.ok, true);
  assert.equal(g(dir, 'rev-parse', 'kl/fix-login'), master);
});

test('base: prefers main when both main and master exist', async () => {
  const dir = repo();
  const main = g(dir, 'rev-parse', 'main');
  commitOn(dir, 'master', 'm.txt');
  assert.equal(await defaultBranch(GIT, dir), 'main');
  await startCard(GIT, dir, 'Fix login');
  assert.equal(g(dir, 'rev-parse', 'kl/fix-login'), main);
});

test('base: a tag named main does not replace the main branch', async () => {
  const dir = repo();
  const main = g(dir, 'rev-parse', 'main');
  commitOn(dir, 'feature', 'f.txt');
  g(dir, 'tag', 'main');
  await startCard(GIT, dir, 'Fix login');
  assert.equal(g(dir, 'rev-parse', 'kl/fix-login'), main);
});

test('blocked: neither main nor master exists', async () => {
  const dir = repo('trunk');
  const before = snapshot(dir);
  const r = await startCard(GIT, dir, 'Fix login');
  assert.equal(!r.ok && r.reason, 'no-base');
  assert.match(!r.ok ? r.message : '', /no main or master/);
  assert.equal(snapshot(dir), before);
});

test('blocked: not a Git repo', async () => {
  const dir = tmpDir();
  const r = await startCard(GIT, dir, 'Fix login');
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, 'not-repo');
});

test('return: an existing kl/ branch is switched to, not recreated or moved', async () => {
  const dir = repo();
  commitOn(dir, 'kl/fix-login', 'work.txt');
  const tip = g(dir, 'rev-parse', 'kl/fix-login');
  g(dir, 'switch', '-q', 'main');
  const r = await startCard(GIT, dir, 'Fix login');
  assert.deepEqual(r, { ok: true, branch: 'kl/fix-login', created: false });
  assert.equal(g(dir, 'branch', '--show-current').trim(), 'kl/fix-login');
  assert.equal(g(dir, 'rev-parse', 'kl/fix-login'), tip);
});

test('return: works without main or master', async () => {
  const dir = repo('trunk');
  g(dir, 'branch', 'kl/fix-login');
  const r = await startCard(GIT, dir, 'Fix login');
  assert.deepEqual(r, { ok: true, branch: 'kl/fix-login', created: false });
});

test('return: blocked by tracked changes', async () => {
  const dir = repo();
  g(dir, 'branch', 'kl/fix-login');
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
  const before = snapshot(dir);
  const r = await startCard(GIT, dir, 'Fix login');
  assert.equal(!r.ok && r.reason, 'dirty');
  assert.equal(snapshot(dir), before);
});

test('blocked: unstaged change to a tracked file', async () => {
  const dir = repo();
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
  const before = snapshot(dir);
  const r = await startCard(GIT, dir, 'Fix login');
  assert.equal(!r.ok && r.reason, 'dirty');
  assert.equal(snapshot(dir), before);
});

test('blocked: staged change', async () => {
  const dir = repo();
  writeFileSync(join(dir, 'b.txt'), 'new\n');
  g(dir, 'add', 'b.txt');
  const before = snapshot(dir);
  const r = await startCard(GIT, dir, 'Fix login');
  assert.equal(!r.ok && r.reason, 'dirty');
  assert.equal(snapshot(dir), before);
});

test('blocked: title with no valid branch name', async () => {
  const dir = repo();
  const before = snapshot(dir);
  const r = await startCard(GIT, dir, '🚀');
  assert.equal(!r.ok && r.reason, 'bad-name');
  assert.equal(snapshot(dir), before);
});

test('unsaved: only dirty files inside the repo are named', () => {
  const root = '/r/repo';
  const docs = [
    { fsPath: '/r/repo/src/b.ts', isDirty: true },
    { fsPath: '/r/repo/a.ts', isDirty: true },
    { fsPath: '/r/repo/a.ts', isDirty: true }, // Same file in two editors.
    { fsPath: '/r/repo/clean.ts', isDirty: false },
    { fsPath: '/r/repo2/x.ts', isDirty: true }, // Sibling folder sharing the prefix.
    { fsPath: '/r/other.ts', isDirty: true },
    { fsPath: '/r/repo/..hidden', isDirty: true },
    { fsPath: null, isDirty: true }, // Untitled.
  ];
  assert.deepEqual(unsavedInRepo(docs, root), ['..hidden', 'a.ts', 'src/b.ts']);
  assert.deepEqual(unsavedInRepo([], root), []);
});

test('unsaved: the message names files and caps the list', () => {
  assert.equal(unsavedMessage(['a.ts']), 'Save or close these files first: a.ts. Nothing was changed.');
  const many = ['1', '2', '3', '4', '5', '6', '7'];
  assert.equal(unsavedMessage(many), 'Save or close these files first: 1, 2, 3, 4, 5 and 2 more. Nothing was changed.');
});

test('board: a blocked move keeps the card in place, shows a message and assigns no branch', async () => {
  const dir = repo();
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
  const board = await load(dir);
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  const v = await board.view();
  assert.equal(columnOf(board, card), 'To Do');
  assert.equal(card.branch, null);
  assert.equal(v.notice?.kind, 'error');
  assert.equal(v.currentBranch, 'main');
});

test('board: a move into In Progress switches branch; other moves do no Git work', async () => {
  const dir = repo();
  const board = await load(dir);
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'Backlog');
  assert.equal(g(dir, 'branch', '--show-current').trim(), 'main');
  assert.equal(card.branch, null);
  await move(board, card, 'In Progress');
  assert.equal(columnOf(board, card), 'In Progress');
  assert.equal(card.branch, 'kl/fix-login');
  assert.equal((await board.view()).currentBranch, 'kl/fix-login');
});

test('board: moving a card back into In Progress returns to its branch', async () => {
  const dir = repo();
  const board = await load(dir);
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  await move(board, card, 'Review');
  g(dir, 'switch', '-q', 'main');
  await move(board, card, 'In Progress');
  const v = await board.view();
  assert.equal(columnOf(board, card), 'In Progress');
  assert.equal(v.currentBranch, 'kl/fix-login');
  assert.match(v.notice?.text ?? '', /existing branch kl\/fix-login/);
});

test('board: unsaved files in the repo block the move before any Git action', async () => {
  const dir = repo();
  const before = snapshot(dir);
  const board = await load(dir, {
    openDocs: () => [
      { fsPath: join(dir, 'a.txt'), isDirty: true },
      { fsPath: '/elsewhere/x.ts', isDirty: true },
    ],
  });
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  const v = await board.view();
  assert.equal(columnOf(board, card), 'To Do');
  assert.equal(v.notice?.text, 'Save or close these files first: a.txt. Nothing was changed.');
  assert.equal(snapshot(dir), before);
});

test('board: unsaved files outside the repo do not block', async () => {
  const dir = repo();
  const board = await load(dir, { openDocs: () => [{ fsPath: '/elsewhere/x.ts', isDirty: true }] });
  await move(board, await addCard(board, 'Fix login'), 'In Progress');
  assert.equal((await board.view()).currentBranch, 'kl/fix-login');
});

test('branch: a name another card owns gets -2, -3 and so on', async () => {
  assert.equal(uniqueBranch('kl/a', new Set()), 'kl/a');
  assert.equal(uniqueBranch('kl/a', new Set(['kl/a', 'kl/a-2'])), 'kl/a-3');
  const dir = repo();
  const board = await load(dir);
  const first = await addCard(board, 'Fix login');
  const other = await addCard(board, 'Fix login 2'); // Owns kl/fix-login-2 before the second "Fix login" starts.
  const second = await addCard(board, 'Fix login!');
  for (const c of [first, other, second]) {
    await move(board, c, 'In Progress');
    g(dir, 'switch', '-q', 'main');
  }
  assert.deepEqual([first.branch, other.branch, second.branch], ['kl/fix-login', 'kl/fix-login-2', 'kl/fix-login-3']);
  assert.equal(g(dir, 'rev-parse', 'kl/fix-login-3'), g(dir, 'rev-parse', 'main'));
  assert.equal(await board.branchFor(first), 'kl/fix-login'); // Its own branch is never counted as taken.
});

test('branch: a new card skips names that already exist as branches in the repo', async () => {
  const dir = repo();
  commitOn(dir, 'kl/fix-login', 'work.txt'); // Someone else's work, owned by no card.
  const tip = g(dir, 'rev-parse', 'kl/fix-login');
  g(dir, 'switch', '-q', 'main');
  const board = await load(dir);
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  assert.equal(card.branch, 'kl/fix-login-2');
  assert.equal(g(dir, 'branch', '--show-current').trim(), 'kl/fix-login-2');
  assert.equal(g(dir, 'rev-parse', 'kl/fix-login-2'), g(dir, 'rev-parse', 'main'));
  assert.equal(g(dir, 'rev-parse', 'kl/fix-login'), tip);
  assert.match(board.notice?.text ?? '', /Created and switched to kl\/fix-login-2/);
});

test('branch: a card with a stored branch keeps switching to it', async () => {
  const dir = repo();
  const board = await load(dir);
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  await move(board, card, 'Review');
  g(dir, 'switch', '-q', 'main');
  await move(board, card, 'In Progress'); // kl/fix-login exists now, but it is this card's own branch.
  assert.equal(card.branch, 'kl/fix-login');
  assert.equal(g(dir, 'branch', '--show-current').trim(), 'kl/fix-login');
  assert.match(board.notice?.text ?? '', /Switched to existing branch kl\/fix-login\./);
  assert.equal(g(dir, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/kl').trim(), 'kl/fix-login');
});

test('branch: renaming a card keeps the branch it was given', async () => {
  const dir = repo();
  const board = await load(dir);
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  await board.handle({ type: 'editCard', cardId: card.id, title: 'Repair sign in', description: 'details', labels: [], due: null });
  assert.equal(card.title, 'Repair sign in');
  assert.equal(card.branch, 'kl/fix-login');
  await move(board, card, 'Review');
  g(dir, 'switch', '-q', 'main');
  await move(board, card, 'In Progress');
  assert.equal((await board.view()).currentBranch, 'kl/fix-login');
  assert.equal(g(dir, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/kl').trim(), 'kl/fix-login');
});

test('column action decides whether Git runs', async () => {
  const dir = repo();
  const board = await load(dir);
  const ip = colId(board, 'In Progress');
  await board.handle({ type: 'editColumn', columnId: ip, name: 'In Progress', action: 'none' });
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  assert.equal(columnOf(board, card), 'In Progress');
  assert.equal(g(dir, 'branch', '--show-current').trim(), 'main');
  assert.equal(card.branch, null);
  await board.handle({ type: 'addColumn', name: 'Doing', action: 'start' });
  await move(board, card, 'Doing');
  assert.equal(g(dir, 'branch', '--show-current').trim(), 'kl/fix-login');
  const v = await board.view();
  assert.equal(v.columns.find((c) => c.name === 'Doing')?.actionText, 'Starts work on a branch');
  assert.equal(v.columns.find((c) => c.name === 'In Progress')?.actionText, 'No Git action');
  assert.match(actionLine('start', 'repo', null), /needs main branch/);
});

test('columns: add, rename, reorder, and the delete rules', async () => {
  const board = await load(null);
  const names = (): string[] => board.data.columns.map((c) => c.name);
  assert.deepEqual(names(), ['Backlog', 'To Do', 'In Progress', 'Review', 'Done']);
  assert.deepEqual(board.data.columns.map((c) => c.action), ['none', 'none', 'start', 'review', 'merge']);
  await board.handle({ type: 'moveColumn', columnId: colId(board, 'Backlog'), delta: -1 }); // Already first.
  await board.handle({ type: 'moveColumn', columnId: colId(board, 'Done'), delta: -1 });
  await board.handle({ type: 'editColumn', columnId: colId(board, 'To Do'), name: ' Next ', action: 'none' });
  assert.deepEqual(names(), ['Backlog', 'Next', 'In Progress', 'Done', 'Review']);
  const card = await addCard(board, 'x', 'Review');
  await board.handle({ type: 'deleteColumn', columnId: colId(board, 'Review') });
  assert.ok(names().includes('Review'));
  assert.match(board.notice?.text ?? '', /Move or delete the cards in "Review" first/);
  await move(board, card, 'Next');
  await board.handle({ type: 'deleteColumn', columnId: colId(board, 'Review') });
  assert.equal(board.notice?.text, undefined);
  assert.deepEqual(names(), ['Backlog', 'Next', 'In Progress', 'Done']);
  await board.handle({ type: 'deleteCard', cardId: card.id });
  for (const n of ['Backlog', 'Next', 'In Progress']) await board.handle({ type: 'deleteColumn', columnId: colId(board, n) });
  await board.handle({ type: 'deleteColumn', columnId: colId(board, 'Done') });
  assert.deepEqual(names(), ['Done']);
  assert.match(board.notice?.text ?? '', /at least one column/);
  for (let i = 0; i < 25; i++) await board.handle({ type: 'addColumn', name: `c${i}`, action: 'none' });
  assert.equal(board.data.columns.length, 20);
  assert.match(board.notice?.text ?? '', /at most 20 columns/);
});

test('cards: deleting a card keeps its branch, and the confirmation says so', async () => {
  const dir = repo();
  const asked: string[] = [];
  let answer = false;
  const board = await load(dir, { confirm: async (t) => (asked.push(t), answer) });
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  await board.handle({ type: 'deleteCard', cardId: card.id });
  assert.equal(board.data.cards.length, 1); // Cancelled.
  answer = true;
  await board.handle({ type: 'deleteCard', cardId: card.id });
  assert.equal(board.data.cards.length, 0);
  assert.equal(asked[1], 'Delete the card "Fix login"? Its Git branch kl/fix-login is kept; only the card is deleted.');
  assert.equal(g(dir, 'branch', '--show-current').trim(), 'kl/fix-login');
  assert.equal(g(dir, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/kl/fix-login').trim(), 'kl/fix-login');
});

test('storage: the board survives a reload; first run seeds the default board', async () => {
  const dir = repo();
  const store = memStore();
  const a = await Board.load({ gitPath: 'git', dir, store, trusted: () => true });
  assert.equal(a.data.cards.length, 0);
  assert.ok(store.raw.has(STORE_KEY));
  const card = await addCard(a, 'Fix login');
  await a.handle({ type: 'editCard', cardId: card.id, title: 'Fix login', description: 'Line one\nLine two', labels: [], due: null });
  await move(a, card, 'In Progress');
  await a.handle({ type: 'addColumn', name: 'Blocked', action: 'none' });
  const b = await Board.load({ gitPath: 'git', dir, store, trusted: () => true });
  assert.deepEqual(b.data, a.data);
  assert.notEqual(b.data, a.data);
  assert.equal(JSON.parse(store.raw.get(STORE_KEY) as string).version, 2);
  const v = await b.view();
  assert.equal(v.cards[0].branch, 'kl/fix-login');
  assert.equal(v.cards[0].branch, v.currentBranch); // The page highlights this card as active.
});

test('storage: unreadable saved data is kept aside, never silently dropped', async () => {
  const store = memStore();
  const bad = { version: 1, columns: [], cards: [] };
  await store.update(STORE_KEY, bad);
  const board = await Board.load({ gitPath: 'git', dir: null, store });
  assert.equal(board.data.columns.length, 5);
  assert.deepEqual(store.get(UNREADABLE_KEY), bad);
  assert.equal(board.notice?.kind, 'error');
  const tampered = JSON.parse(JSON.stringify(board.data));
  tampered.cards.push({ id: 'abc', title: 't', description: '', columnId: tampered.columns[0].id, branch: 'main' });
  await store.update(STORE_KEY, tampered);
  assert.equal((await Board.load({ gitPath: 'git', dir: null, store })).data.cards.length, 0); // A non-kl/ branch is refused.
});

test('messages from the webview are validated', () => {
  const ok = [
    { type: 'ready' },
    { type: 'move', cardId: 'c1', columnId: 'done' },
    { type: 'addCard', columnId: 'a1', title: 'x'.repeat(200), description: 'd'.repeat(20_000), labels: [], due: null },
    { type: 'editCard', cardId: 'a1', title: 't', description: '', labels: [], due: null },
    { type: 'deleteCard', cardId: 'a1' },
    { type: 'addColumn', name: 'n'.repeat(50), action: 'start' },
    { type: 'editColumn', columnId: 'a1', name: 'n', action: 'none' },
    { type: 'moveColumn', columnId: 'a1', delta: -1 },
    { type: 'deleteColumn', columnId: 'a1' },
    { type: 'commit', cardId: 'a1', paths: ['a.txt', '-x', 'ü n/b'], message: 'm'.repeat(200) },
    { type: 'commit', cardId: 'a1', paths: [], message: 'm' },
    { type: 'openFile', path: 'a.txt' },
    { type: 'switchBranch', branch: 'kl/a-2' },
    { type: 'deleteBranch', branch: 'kl/a' },
    { type: 'finishMerge' },
    { type: 'abortMerge' },
    { type: 'section', section: 'overview' },
    { type: 'section', section: 'board' },
    { type: 'section', section: 'settings' },
    { type: 'dismissSample' },
    { type: 'restoreSample' },
    { type: 'steps', collapsed: false },
    { type: 'exportBoard' },
    { type: 'addLabel', name: 'Bug', color: 'red' },
    { type: 'deleteLabel', labelId: 'a1' },
    { type: 'importBoard' },
    { type: 'deleteAll' },
  ];
  for (const m of ok) assert.deepEqual(parseMessage(m), m, JSON.stringify(m));
  for (const bad of [
    null,
    'move',
    [],
    { type: 'move', cardId: '../c1', columnId: 'done' },
    { type: 'move', cardId: 'c1', columnId: 'done', title: 'x' },
    { type: 'move', cardId: 1, columnId: 'done' },
    { type: 'move', cardId: 'c1', column: 'done' },
    { type: 'ready', extra: true },
    { type: 'run', cmd: 'git reset --hard' },
    { type: 'toString' },
    { type: 'addCard', columnId: 'a1', title: 'x'.repeat(201), description: '', labels: [], due: null },
    { type: 'addCard', columnId: 'a1', title: '   ', description: '', labels: [], due: null },
    { type: 'addCard', columnId: 'a1', title: 't', description: 'd'.repeat(20_001), labels: [], due: null },
    { type: 'addCard', columnId: 'a1', title: 't' },
    { type: 'editCard', cardId: 'a1', title: 't', description: '', branch: 'kl/x' },
    { type: 'addColumn', name: 'n'.repeat(51), action: 'none' },
    { type: 'addColumn', name: 'n', action: 'rebase' },
    { type: 'moveColumn', columnId: 'a1', delta: 2 },
    { type: 'abortMerge', cardId: 'a1' },
    { type: 'switchBranch', branch: 'main' },
    { type: 'deleteBranch', branch: 'kl/../x' },
    { type: 'deleteBranch', branch: '-D' },
    { type: 'switchBranch', branch: 'kl/' + 'a'.repeat(250) },
    { type: 'commit', cardId: 'a1', paths: ['a.txt'], message: '  ' },
    { type: 'commit', cardId: 'a1', paths: ['a.txt'], message: 'm'.repeat(201) },
    { type: 'commit', cardId: 'a1', paths: ['a.txt'], message: 'one\ntwo' },
    { type: 'commit', cardId: 'a1', paths: 'a.txt', message: 'm' },
    { type: 'commit', cardId: 'a1', paths: [1], message: 'm' },
    { type: 'commit', cardId: 'a1', paths: Array(1001).fill('a'), message: 'm' },
    { type: 'openFile', path: '' },
    { type: 'openFile', path: 'a\0b' },
    { type: 'openFile', path: 'a'.repeat(4097) },
    { type: 'section' },
    { type: 'steps' },
    { type: 'steps', collapsed: 1 },
    { type: 'dismissSample', dismissed: true },
    { type: 'importBoard', path: '/etc/passwd' },
    { type: 'addLabel', name: '  ', color: 'red' },
    { type: 'addLabel', name: 'n'.repeat(21), color: 'red' },
    { type: 'addLabel', name: 'a\nb', color: 'red' },
    { type: 'addLabel', name: 'Bug', color: '#ff0000' },
    { type: 'deleteLabel', labelId: '../x' },
    { type: 'editCard', cardId: 'a1', title: 't', description: '', labels: [], due: '2026-02-30' },
    { type: 'editCard', cardId: 'a1', title: 't', description: '', labels: [], due: '' },
    { type: 'editCard', cardId: 'a1', title: 't', description: '', labels: Array(6).fill('a1'), due: null },
    { type: 'editCard', cardId: 'a1', title: 't', description: '', labels: 'a1', due: null },
    { type: 'deleteAll', confirmed: true },
    { type: 'section', section: 'Overview' },
    { type: 'section', section: 1 },
    { type: 'section', section: 'branches' },
    { type: 'section', section: 'activity' },
    { type: 'section', section: 'board', extra: true },
  ]) {
    assert.equal(parseMessage(bad), null, JSON.stringify(bad));
  }
});

test('cards: at most 500', async () => {
  const board = await load(null);
  for (let i = 0; i < 501; i++) await board.handle({ type: 'addCard', columnId: colId(board, 'Backlog'), title: `t${i}`, description: '', labels: [], due: null });
  assert.equal(board.data.cards.length, 500);
  assert.match(board.notice?.text ?? '', /at most 500 cards/);
});

test('activity: every card, column and branch event is recorded with names only', async () => {
  const dir = repo();
  const store = memStore();
  const board = await Board.load({ gitPath: 'git', dir, store, trusted: () => true, confirm: async () => true });
  const card = await addCard(board, 'Fix login');
  await board.handle({ type: 'editCard', cardId: card.id, title: 'Fix login', description: 'only the description', labels: [], due: null });
  await board.handle({ type: 'editCard', cardId: card.id, title: 'Fix sign in', description: '', labels: [], due: null });
  await move(board, card, 'Backlog');
  await move(board, card, 'In Progress');
  await move(board, card, 'Review');
  g(dir, 'switch', '-q', 'main');
  await move(board, card, 'In Progress');
  await board.handle({ type: 'addColumn', name: 'Blocked', action: 'none' });
  await board.handle({ type: 'editColumn', columnId: colId(board, 'Blocked'), name: 'Blocked', action: 'start' }); // Action only.
  await board.handle({ type: 'editColumn', columnId: colId(board, 'Blocked'), name: 'Waiting', action: 'start' });
  await board.handle({ type: 'deleteColumn', columnId: colId(board, 'Waiting') });
  await board.handle({ type: 'deleteCard', cardId: card.id });
  assert.deepEqual(stored(store), [
    { type: 'cardCreated', card: 'Fix login', column: 'To Do' },
    { type: 'cardRenamed', from: 'Fix login', to: 'Fix sign in' },
    { type: 'cardMoved', card: 'Fix sign in', from: 'To Do', to: 'Backlog' },
    { type: 'branchCreated', branch: 'kl/fix-sign-in', card: 'Fix sign in' },
    { type: 'cardMoved', card: 'Fix sign in', from: 'Backlog', to: 'In Progress' },
    { type: 'cardMoved', card: 'Fix sign in', from: 'In Progress', to: 'Review' },
    { type: 'branchSwitched', branch: 'kl/fix-sign-in', card: 'Fix sign in' },
    { type: 'cardMoved', card: 'Fix sign in', from: 'Review', to: 'In Progress' },
    { type: 'columnAdded', column: 'Blocked' },
    { type: 'columnRenamed', from: 'Blocked', to: 'Waiting' },
    { type: 'columnDeleted', column: 'Waiting' },
    { type: 'cardDeleted', card: 'Fix sign in' },
  ]);
});

test('activity: blocked Git actions are recorded with a short reason and nothing else changes', async () => {
  const dir = repo();
  const store = memStore();
  let docs = [{ fsPath: join(dir, 'a.txt'), isDirty: true }];
  const board = await Board.load({ gitPath: 'git', dir, store, trusted: () => true, openDocs: () => docs });
  const card = await addCard(board, 'Fix login');
  const savedBoard = store.raw.get(STORE_KEY);
  await move(board, card, 'In Progress');
  docs = [];
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
  await move(board, card, 'In Progress');
  assert.equal(store.raw.get(STORE_KEY), savedBoard);
  const none = await load(null);
  await move(none, await addCard(none, 'x'), 'In Progress');
  assert.deepEqual(stored(store).slice(1), [
    { type: 'gitBlocked', card: 'Fix login', reason: 'unsaved files' },
    { type: 'gitBlocked', card: 'Fix login', reason: 'uncommitted changes' },
  ]);
  assert.deepEqual((await none.view()).overview.recent[0].text, 'Git action for "x" blocked: no folder open');
  assert.doesNotMatch(JSON.stringify(store.get(ACTIVITY_KEY)), /a\.txt/);
  await board.handle({ type: 'addColumn', name: 'n', action: 'none' }); // Not a Git action; refusals below are not recorded.
  await board.handle({ type: 'deleteColumn', columnId: colId(board, 'To Do') });
  assert.equal(stored(store).filter((e) => e.type === 'gitBlocked').length, 2);
});

test('activity: a cancelled delete records nothing and saves nothing', async () => {
  const store = memStore();
  const board = await Board.load({ gitPath: 'git', dir: null, store, confirm: async () => false });
  const card = await addCard(board, 'Keep me');
  const before = [store.raw.get(STORE_KEY), store.raw.get(ACTIVITY_KEY)];
  await board.handle({ type: 'deleteCard', cardId: card.id });
  assert.deepEqual([store.raw.get(STORE_KEY), store.raw.get(ACTIVITY_KEY)], before);
  assert.equal(stored(store).length, 1);
});

test('activity: capped at 1,000 events, oldest dropped first', async () => {
  const events: ActivityEvent[] = [];
  for (let i = 0; i < MAX_EVENTS + 5; i++) append(events, { at: i, type: 'cardDeleted', card: `c${i}` });
  assert.equal(events.length, MAX_EVENTS);
  assert.equal(events[0].at, 5);
  assert.equal(events.at(-1)?.at, MAX_EVENTS + 4);
  const store = memStore();
  const board = await Board.load({ gitPath: 'git', dir: null, store });
  const id = colId(board, 'Backlog');
  for (let i = 0; i <= MAX_EVENTS; i++) await board.handle({ type: 'editColumn', columnId: id, name: `n${i}`, action: 'none' });
  const kept = stored(store);
  assert.equal(kept.length, MAX_EVENTS);
  assert.deepEqual(kept[0], { type: 'columnRenamed', from: 'n0', to: 'n1' }); // Backlog -> n0 was dropped.
  assert.deepEqual(kept.at(-1), { type: 'columnRenamed', from: `n${MAX_EVENTS - 1}`, to: `n${MAX_EVENTS}` });
});

test('storage: activity survives a reload under its own version; bad activity is kept aside', async () => {
  const store = memStore();
  let t = 1_000;
  const a = await Board.load({ gitPath: 'git', dir: null, store, now: () => t++ });
  await addCard(a, 'Fix login');
  await a.handle({ type: 'addColumn', name: 'Blocked', action: 'none' });
  const b = await Board.load({ gitPath: 'git', dir: null, store });
  assert.deepEqual(b.activity, a.activity);
  assert.notEqual(b.activity, a.activity);
  assert.deepEqual(JSON.parse(store.raw.get(ACTIVITY_KEY) as string).version, 1);
  assert.deepEqual(b.activity.events.map((e) => e.at), [1_000, 1_001]);
  const bad = { version: 1, events: [{ at: 1, type: 'cardDeleted', card: 'x', contents: 'secret' }] };
  await store.update(ACTIVITY_KEY, bad);
  const c = await Board.load({ gitPath: 'git', dir: null, store });
  assert.deepEqual(c.data, a.data); // The board itself is untouched.
  assert.equal(c.activity.events.length, 0);
  assert.deepEqual(store.get(ACTIVITY_UNREADABLE_KEY), bad);
  for (const v of [{ version: 2, events: [] }, { version: 1, events: [{ at: -1, type: 'cardDeleted', card: 'x' }] }, { version: 1, events: [{ at: 1, type: 'run', card: 'x' }] }]) {
    await store.update(ACTIVITY_KEY, v);
    assert.equal((await Board.load({ gitPath: 'git', dir: null, store })).activity.events.length, 0, JSON.stringify(v));
  }
});

test('storage: a board saved before activity existed loads unchanged', async () => {
  const store = memStore();
  const old = await Board.load({ gitPath: 'git', dir: null, store });
  await addCard(old, 'Old card');
  store.raw.delete(ACTIVITY_KEY);
  const saved = store.raw.get(STORE_KEY);
  const b = await Board.load({ gitPath: 'git', dir: null, store });
  assert.equal(store.raw.get(STORE_KEY), saved);
  assert.equal(b.data.cards[0].title, 'Old card');
  assert.equal(b.activity.events.length, 0);
  assert.equal(b.notice, null);
});

test('overview: current card, counts per column and the last 10 events newest first', async () => {
  const dir = repo();
  let t = 0;
  const board = await load(dir, { now: () => t });
  let v = await board.view();
  assert.equal(v.section, 'board');
  assert.equal(v.overview.currentCard, null);
  assert.deepEqual(v.overview.recent, []);
  const card = await addCard(board, 'Fix login');
  for (let i = 0; i < 11; i++) await addCard(board, `Other ${i}`, 'Backlog');
  t = 5 * 60_000;
  await move(board, card, 'In Progress');
  t = 5 * 60_000 + 3 * 3_600_000;
  v = await board.view();
  assert.equal(v.overview.currentCard, 'Fix login');
  assert.deepEqual(v.overview.counts, [
    { column: 'Backlog', count: 11 },
    { column: 'To Do', count: 0 },
    { column: 'In Progress', count: 1 },
    { column: 'Review', count: 0 },
    { column: 'Done', count: 0 },
  ]);
  assert.equal(v.overview.recent.length, 10);
  assert.ok(!('activity' in v)); // The whole log goes to the sidebar only.
  assert.deepEqual(v.overview.recent.slice(0, 3), [
    { text: 'Card "Fix login" moved from To Do to In Progress', when: '3 h ago' },
    { text: 'Branch kl/fix-login created for "Fix login"', when: '3 h ago' },
    { text: 'Card "Other 10" added to Backlog', when: '3 h ago' },
  ]);
  assert.equal(v.overview.recent[9].text, 'Card "Other 3" added to Backlog');
  g(dir, 'switch', '-q', 'main');
  assert.equal((await board.view()).overview.currentCard, null);
  assert.deepEqual([ago(0, 59_000), ago(0, 60_000), ago(0, 86_400_000), ago(0, 3 * 86_400_000), ago(5, 0)], ['just now', '1 min ago', '1 day ago', '3 days ago', 'just now']);
});

test('section: remembered per workspace, even while a change runs, and a fresh board opens on Board', async () => {
  const store = memStore();
  const board = await Board.load({ gitPath: 'git', dir: null, store });
  board.busy = true;
  await board.handle({ type: 'section', section: 'board' });
  board.busy = false;
  assert.equal(store.get(SECTION_KEY), 'board');
  assert.equal((await (await Board.load({ gitPath: 'git', dir: null, store })).view()).section, 'board');
  for (const gone of ['branches', 'activity', 'nowhere', 7]) { // The first two were pages once.
    await store.update(SECTION_KEY, gone);
    assert.equal((await (await Board.load({ gitPath: 'git', dir: null, store })).view()).section, 'board');
  }
  await store.update(SECTION_KEY, 'overview');
  assert.equal((await board.view()).section, 'overview'); // A stored section is kept.
  assert.equal(stored(store).length, 0); // Not an activity event.
});

test('trust: Git may run only with a folder open and trusted', () => {
  assert.equal(gitAccess(null, true), 'no-folder');
  assert.equal(gitAccess(null, false), 'no-folder');
  assert.equal(gitAccess('/x', false), 'untrusted');
  assert.equal(gitAccess('/x', true), 'ok');
});

test('trust: every git call refuses in an untrusted folder and changes nothing', async () => {
  const dir = repo();
  const before = snapshot(dir);
  const untrusted: GitRunner = { path: 'git', trusted: () => false };
  await assert.rejects(startCard(untrusted, dir, 'Fix login'), /until this folder is trusted/);
  await assert.rejects(currentBranch(untrusted, dir), /until this folder is trusted/);
  await assert.rejects(defaultBranch(untrusted, dir), /until this folder is trusted/);
  assert.equal(snapshot(dir), before);
});

test('trust: an untrusted board runs no Git command, blocks Start work, and refreshes once trusted', async () => {
  const dir = repo();
  const before = snapshot(dir);
  // A stand-in git binary that records every call, then runs the real git.
  const bin = join(tmpDir(), 'git-probe');
  const calls = bin + '.calls';
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> '${calls}'\nexec git "$@"\n`);
  chmodSync(bin, 0o755);
  let trusted = false;
  const board = await load(dir, { gitPath: bin, trusted: () => trusted });
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  let v = await board.view();
  assert.equal(columnOf(board, card), 'To Do');
  assert.equal(card.branch, null);
  assert.deepEqual(v.notice, { kind: 'error', text: 'Trust this folder to let KanbanLight run Git. Nothing was changed.' });
  assert.equal(v.currentBranch, null);
  assert.equal(v.noBranch, 'Folder not trusted');
  assert.equal(v.columns.find((c) => c.name === 'In Progress')?.actionText, 'Needs a trusted folder');
  assert.equal(v.overview.counts.find((c) => c.column === 'To Do')?.count, 1); // The Overview still works.
  assert.match(v.overview.recent[0].text, /blocked: folder not trusted/);
  assert.equal(existsSync(calls), false, 'no git command ran');
  assert.equal(snapshot(dir), before);
  trusted = true; // What onDidGrantWorkspaceTrust reports; the next view reads Git again.
  v = await board.view();
  assert.equal(v.currentBranch, 'main');
  assert.equal(v.noBranch, null);
  assert.ok(existsSync(calls));
  await move(board, card, 'In Progress');
  assert.equal(card.branch, 'kl/fix-login');
});

test('wording: no folder open, and a folder that is not a Git repository', async () => {
  let v = await (await load(null)).view();
  assert.equal(v.noBranch, 'No folder open');
  assert.equal(v.columns.find((c) => c.name === 'In Progress')?.actionText, 'Needs a Git repository');
  v = await (await load(tmpDir())).view();
  assert.equal(v.currentBranch, null);
  assert.equal(v.noBranch, 'Not a Git repository');
  assert.equal(v.columns.find((c) => c.name === 'In Progress')?.actionText, 'Needs a Git repository');
});
