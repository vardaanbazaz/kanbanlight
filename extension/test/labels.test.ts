// Labels, due dates and each card's branch state. Git only in throwaway repos; see helpers.ts.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Board, BoardDeps, STORE_KEY } from '../src/board';
import { LIMITS, dueState } from '../src/model';
import { addCard, colId, g, load, memStore, move, repo } from './helpers';

const label = (b: Board, name: string): Promise<void> => b.handle({ type: 'addLabel', name, color: 'red' });
const edit = (b: Board, cardId: string, more: { labels?: string[]; due?: string | null }): Promise<void> =>
  b.handle({ type: 'editCard', cardId, title: 'Fix login', description: '', labels: [], due: null, ...more });

test('labels: at most 20, unique ignoring case, and each card keeps only known ones', async () => {
  const store = memStore();
  const board = await load(null, { store });
  await label(board, '  Bug ');
  await label(board, 'bUG');
  assert.match(board.notice?.text ?? '', /already exists/);
  assert.deepEqual(board.data.labels.map((l) => [l.name, l.color]), [['Bug', 'red']]);
  for (let i = 1; i < LIMITS.labels; i++) await label(board, `n${i}`);
  await label(board, 'one too many');
  assert.match(board.notice?.text ?? '', /at most 20 labels/);
  assert.equal(board.data.labels.length, 20);
  const card = await addCard(board, 'Fix login');
  const [a, b] = board.data.labels;
  await edit(board, card.id, { labels: [b.id, 'nothere', a.id, b.id], due: '2028-02-29' });
  assert.deepEqual([card.labels, card.due], [[b.id, a.id], '2028-02-29']);
  assert.deepEqual((await load(null, { store })).data, board.data);
});

test('labels: deleting one asks, then removes it from every card; declining keeps it', async () => {
  let answer = false;
  const asked: string[] = [];
  const board = await load(null, { confirm: async (t) => (asked.push(t), answer) });
  await label(board, 'Bug');
  await label(board, 'Docs');
  const [bug, docs] = board.data.labels;
  const one = await addCard(board, 'Fix login');
  await edit(board, one.id, { labels: [bug.id, docs.id] });
  await board.handle({ type: 'deleteLabel', labelId: bug.id });
  assert.equal(board.data.labels.length, 2);
  assert.match(asked[0], /"Bug"\? It is removed from 1 card\./);
  answer = true;
  await board.handle({ type: 'deleteLabel', labelId: bug.id });
  assert.deepEqual([board.data.labels, one.labels], [[docs], [docs.id]]);
});

test('due: overdue is before today and not in the last column; this week is today and 6 days more', async () => {
  const states = ['2026-12-27', '2026-12-28', '2027-01-03', '2027-01-04'].map((d) => dueState(d, '2026-12-28', false));
  assert.deepEqual(states, [
    { overdue: true, thisWeek: false },
    { overdue: false, thisWeek: true },
    { overdue: false, thisWeek: true },
    { overdue: false, thisWeek: false },
  ]);
  assert.deepEqual(dueState('2026-01-01', '2026-12-28', true), { overdue: false, thisWeek: false });
  assert.deepEqual(dueState(null, '2026-12-28', false), { overdue: false, thisWeek: false });

  const board = await load(null, { now: () => new Date(2026, 11, 28, 0, 5).getTime() });
  const late = await addCard(board, 'Fix login');
  await edit(board, late.id, { due: '2026-12-27' });
  const view = async () => (await board.view()).cards[0];
  assert.equal((await view()).overdue, true);
  await move(board, late, 'Done'); // Merging needs a repository, so place it directly.
  late.columnId = colId(board, 'Done');
  assert.equal((await view()).overdue, false);
});

test('branch state: none, in progress, then merged only in a merge column; unknown without Git', async () => {
  const dir = repo();
  const store = memStore();
  const deps: Partial<BoardDeps> = { store };
  const board = await load(dir, deps);
  const card = await addCard(board, 'Fix login');
  const state = async (b = board) => (await b.view()).cards[0].branchState;
  assert.equal(await state(), 'none');
  await move(board, card, 'In Progress');
  assert.equal(await state(), 'progress'); // Nothing ahead yet, but not in a merge column.
  card.columnId = colId(board, 'Done');
  assert.equal(await state(), 'merged');
  writeFileSync(join(dir, 'a.txt'), 'two\n');
  g(dir, 'commit', '-q', '-am', 'work');
  assert.equal(await state(), 'progress'); // Ahead of main.
  await store.update(STORE_KEY, board.data);
  assert.equal(await state(await load(dir, { ...deps, trusted: () => false })), 'unknown');
  g(dir, 'switch', '-q', 'main');
  g(dir, 'branch', '-q', '-D', 'kl/fix-login');
  assert.equal(await state(), 'none');
});

test('drop: a moved card goes to the end and the others keep their order', async () => {
  const board = await load(null);
  const moved = await addCard(board, 'a', 'Backlog');
  for (const t of ['b', 'c']) await addCard(board, t, 'To Do');
  await addCard(board, 'd', 'Backlog');
  await move(board, moved, 'To Do');
  assert.deepEqual(board.data.cards.map((c) => c.title), ['b', 'c', 'd', 'a']);
});
