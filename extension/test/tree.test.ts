// The sidebar's two views, the Board they share with the panel, and what package.json declares for them.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { ActivityEvent, EventType, describe, short } from '../src/activity';
import { BUSY, Board, BranchRow, SECTIONS, VIEWS, ViewData, panelTitle } from '../src/board';
import { MAX_SHOWN, TreeNode, newCardMessage, nodeMessage, nodes, titleProblem, welcome } from '../src/tree';
import { addCard, commitOn, g, load, memStore, move, repo, stored, tmpDir } from './helpers';

const manifest = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as {
  activationEvents: string[];
  contributes: {
    commands: Array<{ command: string }>;
    views: { kanbanlight: Array<{ id: string }> };
    viewsWelcome: Array<{ view: string; contents: string; when: string }>;
    menus: Record<string, Array<{ command: string; when: string }>>;
  };
};
const read = async (b: Board, view: (typeof VIEWS)[number]): Promise<TreeNode[]> => nodes(view, await b.viewData(view));
const data = (more: Partial<ViewData>): ViewData => ({ access: 'ok', currentBranch: 'main', branches: null, events: [], now: 0, ...more });
const row = (name: string, more: Partial<BranchRow> = {}): BranchRow => ({ name, card: null, ahead: 2, behind: 1, subject: 's', when: '1 day ago', stale: false, current: false, ...more });
const branches = (currentBranch: string, rows: BranchRow[], base: string | null = 'main'): TreeNode[] => nodes('branches', data({ currentBranch, branches: { base, rows } }));

test('branches view: counts, card, last commit, current and stale marks; only read for that view', async () => {
  const dir = repo();
  commitOn(dir, 'kl/open', 'b.txt');
  g(dir, 'branch', 'kl/merged', 'main');
  const at = Number(g(dir, 'log', '-1', '--format=%ct', 'kl/open')) * 1000;
  const board = await load(dir, { now: () => at + 15 * 86_400_000 });
  (await addCard(board, 'Open\nit')).branch = 'kl/open';
  g(dir, 'switch', '-q', 'main');
  const [merged, open] = await read(board, 'branches');
  assert.deepEqual([merged.label, merged.description, merged.icon?.id, merged.contextValue], ['kl/merged', '', 'git-branch', 'branch.deletable']);
  assert.equal(merged.tooltip, 'kl/merged\nno card\n0 ahead, 0 behind main · merged\ninit · 15 days ago');
  assert.deepEqual([open.label, open.description, open.icon?.id, open.contextValue], ['Open it', 'kl/open', 'warning', 'branch.switchable']);
  assert.match(open.tooltip, /^kl\/open\nOpen\nit\n1 ahead, 0 behind main · not merged\nkl\/open · 15 days ago\nStale: /);
  const other = await board.viewData('activity');
  assert.deepEqual([other.branches, other.currentBranch], [null, null]);
  await board.handle(nodeMessage('switchBranch', merged)!);
  const now = (await read(board, 'branches'))[0];
  assert.deepEqual([now.label, now.icon?.id, now.contextValue], ['kl/merged', 'check', 'branch.current']);
  assert.match(now.tooltip, /0 ahead, 0 behind main · merged\n.*\nThis is the current branch$/);
});

test('branches view: Delete only for a merged branch, not the current one, with main or master checked out', () => {
  const done = row('kl/done', { ahead: 0 });
  const state = (list: TreeNode[]) => [list[0].contextValue, list[0].tooltip.split('\n').at(-1)];
  assert.deepEqual(state(branches('main', [done])), ['branch.deletable', 's · 1 day ago']);
  assert.equal(state(branches('master', [done], 'master'))[0], 'branch.deletable');
  assert.deepEqual(state(branches('kl/x', [done])), ['branch.switchable', 'Switch to main to delete']);
  assert.deepEqual(state(branches('main', [row('kl/open')])), ['branch.switchable', 'Not merged into main, so it cannot be deleted']);
  assert.deepEqual(state(branches('kl/done', [{ ...done, current: true }])), ['branch.current', 'This is the current branch']);
  const alone = branches('dev', [row('kl/a', { ahead: null, behind: null })], null);
  assert.deepEqual([alone[0].tooltip.split('\n')[2], ...state(alone)], ['No main or master branch', 'branch.switchable', 'No main or master branch to compare with']);
});

test('branches view: its commands send the same checked messages as the page, and nothing else gets through', async () => {
  const [node] = branches('main', [row('kl/done', { ahead: 0 })]);
  assert.deepEqual(nodeMessage('switchBranch', node), { type: 'switchBranch', branch: 'kl/done' });
  assert.deepEqual(nodeMessage('deleteBranch', node), { type: 'deleteBranch', branch: 'kl/done' });
  for (const bad of [undefined, null, 'kl/done', {}, { id: 1 }, { id: 'branch:main' }, { id: 'branch:-D' }, { id: 'branch:kl/a\n' }, { id: 'card:a1' }]) assert.equal(nodeMessage('deleteBranch', bad), null, JSON.stringify(bad));
  const dir = repo();
  g(dir, 'branch', 'kl/done');
  const asked: string[] = [];
  const board = await load(dir, { confirm: async (t) => !!asked.push(t) });
  await board.handle(nodeMessage('deleteBranch', node)!);
  assert.deepEqual([asked, g(dir, 'branch', '--list', 'kl/*')], [['Delete the branch kl/done?'], '']);
});

test('activity view: newest first, icons by result, at most 200 and a last line with the total', () => {
  const e = (at: number, more: object): ActivityEvent => ({ at, ...more }) as ActivityEvent;
  const now = 10 * 60_000;
  const list = nodes('activity', data({ now, events: [e(0, { type: 'cardDeleted', card: 'x' }), e(0, { type: 'gitBlocked', card: 'x', reason: 'git error' }), e(0, { type: 'gitBlocked', card: 'x', reason: 'unsaved files' }), e(now, { type: 'committed', card: 'x', branch: 'kl/x' })] }));
  assert.deepEqual(list.map((n) => [n.label, n.description, n.icon?.id]), [
    ['Committed "x"', 'just now', 'check'],
    ['Blocked: unsaved files', '10 min ago', 'circle-slash'],
    ['Failed: git error', '10 min ago', 'error'],
    ['Deleted "x"', '10 min ago', 'circle-outline'],
  ]);
  assert.equal(list[1].tooltip, 'Git action for "x" blocked: unsaved files');
  assert.equal(new Set(list.slice(0, 3).map((n) => n.icon?.color)).size, 3);
  const many = (n: number) => nodes('activity', data({ events: Array.from({ length: n }, (_, i) => e(0, { type: 'cardDeleted', card: `c${i}` })) }));
  assert.equal(many(MAX_SHOWN).length, 200);
  const more = many(201);
  assert.deepEqual([more.length, more[0].label, more[199].label, more[200].label], [201, 'Deleted "c200"', 'Deleted "c1"', 'Showing latest 200 of 201']);
  assert.equal(new Set(more.map((n) => n.id)).size, 201);
});

test('activity view: every event type has its short label, and the tooltip keeps the full text', () => {
  const b = 'kl/x';
  const cases: Record<EventType, Array<[object, string]>> = {
    cardCreated: [[{ card: 'X', column: 'To Do' }, 'Added "X"']],
    cardRenamed: [[{ from: 'W', to: 'X' }, 'Renamed "X"']],
    cardMoved: [[{ card: 'X', from: 'To Do', to: 'Review' }, 'Moved "X" to Review']],
    cardDeleted: [[{ card: 'X' }, 'Deleted "X"']],
    columnAdded: [[{ column: 'Later' }, 'Added column Later']],
    columnRenamed: [[{ from: 'Later', to: 'Soon' }, 'Renamed column Soon']],
    columnDeleted: [[{ column: 'Later' }, 'Deleted column Later']],
    branchCreated: [[{ branch: b, card: 'X' }, 'Created kl/x']],
    branchSwitched: [[{ branch: b, card: '' }, 'Switched to kl/x']],
    branchDeleted: [[{ branch: b, card: 'X' }, 'Deleted kl/x']],
    committed: [[{ branch: b, card: 'X' }, 'Committed "X"']],
    merged: [[{ branch: b, card: 'X' }, 'Merged "X"']],
    mergeConflict: [[{ branch: b, card: 'X' }, 'Failed: merge conflict']],
    mergeFinished: [[{ branch: b, card: 'X' }, 'Finished merge of "X"'], [{ branch: b, card: '' }, 'Finished merge of kl/x'], [{ branch: '', card: '' }, 'Finished merge']],
    mergeAborted: [[{ branch: b, card: 'X' }, 'Aborted merge of "X"'], [{ branch: '', card: '' }, 'Aborted merge']],
    pushed: [[{ branch: b, card: 'X' }, 'Pushed kl/x']],
    prOpened: [[{ branch: b, card: 'X' }, 'Opened PR for "X"']],
    prMerged: [[{ branch: b, card: 'X' }, 'PR merged for "X"']],
    gitBlocked: [[{ card: 'X', reason: 'unsaved files' }, 'Blocked: unsaved files'], [{ card: 'X', reason: 'gh error' }, 'Failed: gh error']],
  };
  for (const [type, list] of Object.entries(cases)) {
    for (const [fields, want] of list) {
      const e = { at: 0, type, ...fields } as ActivityEvent;
      const [node] = nodes('activity', data({ events: [e], now: 0 }));
      assert.deepEqual([short(e), node.label, node.description, node.tooltip], [want, want, 'just now', describe(e)]);
    }
  }
});

test('welcome: each empty state has its text in package.json, and an untrusted folder runs no Git', async () => {
  const plain = tmpDir();
  const missing = { gitPath: '/nonexistent/git' };
  const seen: string[] = [];
  for (const [dir, more, want] of [
    [null, {}, ['no-folder', 'no-folder']],
    [plain, { ...missing, trusted: () => false }, ['untrusted', 'untrusted']],
    [plain, {}, ['not-repo', 'empty']],
    [repo(), {}, ['empty', 'empty']],
  ] as const) {
    const board = await load(dir, more);
    for (const [i, view] of VIEWS.entries()) {
      const d = await board.viewData(view);
      assert.equal(welcome(view, d), want[i], `${view} ${dir}`);
      assert.deepEqual(nodes(view, d), []);
      seen.push(`kanbanlight.${view} == '${want[i]}'`);
    }
  }
  const texts = manifest.contributes.viewsWelcome;
  assert.deepEqual([...new Set(seen)].sort(), texts.map((w) => w.when).sort());
  assert.ok(texts.every((w) => w.when.startsWith(w.view + ' ')));
  assert.ok(texts.filter((w) => w.when.includes('untrusted')).every((w) => /runs no Git commands/.test(w.contents)));
  for (const why of ['untrusted', 'empty']) assert.match(texts.find((w) => w.when === `kanbanlight.branches == '${why}'`)!.contents, /\n\[Open board\]\(command:kanbanlight\.openBoard\)$/);
});

test('package.json: the item commands stay out of the palette, and Delete shows only where it is allowed', () => {
  const { commands, menus, views } = manifest.contributes;
  assert.deepEqual(manifest.activationEvents, []);
  assert.deepEqual(views.kanbanlight.map((v) => v.id), VIEWS.map((v) => `kanbanlight.${v}`));
  assert.deepEqual(menus.commandPalette.map((m) => [m.command, m.when]), ['switchBranch', 'deleteBranch'].map((c) => [`kanbanlight.${c}`, 'false']));
  assert.deepEqual(menus['view/title'].map((m) => [m.command, m.when]), ['openBoard', 'openSettings'].map((c) => [`kanbanlight.${c}`, 'view == kanbanlight.branches']));
  const when = (c: string) => menus['view/item/context'].find((m) => m.command === `kanbanlight.${c}`)!.when;
  assert.match(when('deleteBranch'), /viewItem == branch\.deletable$/);
  const pattern = new RegExp(/=~ \/(.*)\/$/.exec(when('switchBranch'))![1]);
  assert.deepEqual(['branch.current', 'branch.switchable', 'branch.deletable'].map((v) => pattern.test(v)), [false, true, true]);
  const known = commands.map((c) => c.command);
  assert.deepEqual(known, ['openBoard', 'newCard', 'openSettings', 'switchBranch', 'deleteBranch'].map((c) => `kanbanlight.${c}`));
  for (const m of Object.values(menus).flat()) assert.ok(known.includes(m.command), m.command);
});

test('new card from the palette: the board\'s own title rule, into the first column', async () => {
  const board = await load(null);
  assert.deepEqual(['', '  ', 'x'.repeat(201), 'x'.repeat(200), 'Fix'].map(titleProblem), ['Type a title', 'Type a title', 'A title has at most 200 characters', null, null]);
  for (const bad of ['', '  ', 'x'.repeat(201)]) assert.equal(newCardMessage(bad, board.data.columns), null);
  assert.equal(newCardMessage('Fix', []), null);
  await board.handle(newCardMessage(' Fix login ', board.data.columns)!);
  assert.deepEqual(board.data.cards.map((c) => [c.title, c.columnId]), [['Fix login', board.data.columns[0].id]]);
});

test('listeners hear about every message and refresh until they stop', async () => {
  const board = await load(null);
  let heard = 0;
  const stop = board.onChange(() => heard++);
  await addCard(board, 'One');
  board.refresh();
  await board.handle({ type: 'section', section: 'settings' });
  assert.equal(heard, 3);
  stop();
  await addCard(board, 'Two');
  assert.equal(heard, 3);
});

test('one action at a time: a second caller is refused, not queued, and the first completes', async () => {
  const dir = repo();
  g(dir, 'branch', 'kl/done');
  g(dir, 'branch', 'kl/other');
  const told: string[] = [];
  let answer: (yes: boolean) => void = () => undefined;
  let asking: () => void = () => undefined;
  const open = new Promise<void>((r) => (asking = r));
  const store = memStore();
  const board = await load(dir, { store, tell: (t) => void told.push(t), confirm: () => (asking(), new Promise((r) => (answer = r))) });
  const card = await addCard(board, 'Fix login');
  let heard = 0;
  board.onChange(() => heard++);
  const first = board.handle({ type: 'deleteBranch', branch: 'kl/done' }); // The sidebar, waiting for its question.
  await open;
  await move(board, card, 'In Progress'); // The panel.
  await board.handle({ type: 'switchBranch', branch: 'kl/other' });
  assert.deepEqual([told, heard, board.busy, card.branch], [[BUSY, BUSY], 2, true, null]);
  await board.handle({ type: 'steps', collapsed: true }); // Not actions, so never refused.
  await board.handle({ type: 'section', section: 'overview' });
  assert.equal((await board.view()).stepsCollapsed, true);
  assert.equal(told.length, 2);
  answer(true);
  await first;
  assert.deepEqual([board.busy, board.notice?.text], [false, 'Deleted kl/done.']);
  assert.deepEqual([g(dir, 'branch', '--show-current').trim(), g(dir, 'branch', '--list', 'kl/*').trim()], ['main', 'kl/other']);
  assert.deepEqual(stored(store).map((e) => e.type), ['cardCreated', 'branchDeleted']); // The refused ones left nothing and do not run later.
  await move(board, card, 'In Progress');
  assert.equal(card.branch, 'kl/fix-login');
});

test('panel title follows the page', () => {
  assert.deepEqual(SECTIONS.map(panelTitle), ['KanbanLight: Board', 'KanbanLight: Overview', 'KanbanLight: Settings']);
});
