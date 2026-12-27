// The sample board, the steps strip, the branch names behind the drop hints, and the Overview's numbers.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { Board, STORE_KEY, UI_KEY } from '../src/board';
import { SAMPLE_TITLES, parseExport, parseUi } from '../src/model';
import { addCard, columnOf, commitOn, g, load, memStore, move, repo } from './helpers';

const titles = (b: Board): string[] => b.data.cards.map((c) => c.title);

test('sample: seeded once in To Do on first open, and never again after it is dismissed', async () => {
  const store = memStore(true);
  const board = await load(null, { store });
  assert.deepEqual(titles(board), [...SAMPLE_TITLES]);
  assert.ok(board.data.cards.every((c) => c.sample && c.branch === null && columnOf(board, c) === 'To Do'));
  assert.equal(new Set(board.data.cards.map((c) => c.id)).size, 3);
  assert.deepEqual((await load(null, { store })).data, board.data);
  await board.handle({ type: 'dismissSample' });
  assert.deepEqual(titles(await load(null, { store })), []);
  await store.update(STORE_KEY, undefined);
  assert.deepEqual(titles(await load(null, { store })), []);

  const old = memStore(true); // A stored board that cannot be read is not a first open.
  await old.update(STORE_KEY, { version: 0 });
  assert.deepEqual(titles(await load(null, { store: old })), []);
});

test('sample: dismissing keeps cards with a branch and edited cards, and all other cards', async () => {
  const dir = repo();
  const store = memStore(true);
  const board = await load(dir, { store });
  const [first, second] = board.data.cards;
  const own = await addCard(board, 'Mine');
  await move(board, second, 'Review'); // Behaves like any card: no branch yet, so Git work is refused.
  assert.match(board.notice?.text ?? '', /no branch yet/);
  await move(board, first, 'In Progress');
  assert.equal(first.branch, 'kl/try-me-drag-to-in-progress');
  await board.handle({ type: 'editCard', cardId: second.id, title: 'My real task', description: '', labels: [], due: null });
  await board.handle({ type: 'dismissSample' });
  assert.deepEqual(titles(board).sort(), [first.title, 'My real task', own.title].sort());
  assert.ok(board.data.cards.every((c) => !c.sample));
  assert.deepEqual(store.get(UI_KEY), { dismissed: true, stepsCollapsed: false });
});

test('sample: restore adds only what is missing, to the first column, within the card limit', async () => {
  const board = await load(null);
  await addCard(board, SAMPLE_TITLES[1]);
  await board.handle({ type: 'restoreSample' });
  assert.deepEqual(titles(board), [SAMPLE_TITLES[1], SAMPLE_TITLES[0], SAMPLE_TITLES[2]]);
  assert.deepEqual(board.data.cards.map((c) => columnOf(board, c)), ['To Do', 'Backlog', 'Backlog']);
  assert.equal(board.notice?.text, 'Added 2 sample cards');
  await board.handle({ type: 'restoreSample' });
  assert.equal(board.data.cards.length, 3);
  assert.equal(board.notice?.text, 'All sample cards are already on the board');
  for (const [keep, text] of [[2, 'Added 1 sample card'], [0, 'Added 3 sample cards']] as const) {
    board.data.cards = board.data.cards.filter((c) => SAMPLE_TITLES.indexOf(c.title as (typeof SAMPLE_TITLES)[number]) < keep);
    await board.handle({ type: 'restoreSample' });
    assert.equal(board.notice?.text, text);
  }
  const [card] = board.data.cards;
  board.data.cards = Array.from({ length: 499 }, (_, i) => ({ ...card, id: `x${i}`, title: `Card ${i}` }));
  await board.handle({ type: 'restoreSample' });
  assert.equal(board.data.cards.length, 500);
  await board.handle({ type: 'restoreSample' });
  assert.match(board.notice?.text ?? '', /at most 500 cards/);
});

test('steps: collapse after the first merge only, and the page setting survives a reload', async () => {
  const dir = repo();
  const store = memStore();
  const board = await load(dir, { store });
  const collapsed = async (): Promise<boolean> => (await board.view()).stepsCollapsed;
  const merge = async (branch: string): Promise<void> => {
    const card = await addCard(board, branch);
    g(dir, 'switch', '-q', 'main');
    commitOn(dir, branch, `${branch.slice(3)}.txt`);
    card.branch = branch;
    await move(board, card, 'Done');
    assert.equal(board.notice?.text, `Merged ${branch} into main. The branch is kept.`);
  };
  assert.equal(await collapsed(), false);
  await merge('kl/one');
  assert.equal(await collapsed(), true);
  assert.equal((await (await load(dir, { store })).view()).stepsCollapsed, true);
  await board.handle({ type: 'steps', collapsed: false });
  await merge('kl/two');
  assert.equal(await collapsed(), false);
  await store.update(UI_KEY, undefined); // A board that merged before the steps existed.
  assert.equal((await (await load(dir, { store })).view()).stepsCollapsed, true);
  for (const bad of [null, {}, { dismissed: true }, { dismissed: 1, stepsCollapsed: true }, { dismissed: true, stepsCollapsed: true, x: 1 }]) {
    assert.deepEqual(parseUi(bad), { dismissed: false, stepsCollapsed: false });
  }
});

test('drop hints: the branch named on each card is the one starting work then uses', async () => {
  const dir = repo();
  g(dir, 'branch', 'kl/fix-login');
  let trusted = false;
  const board = await load(dir, { trusted: () => trusted });
  const card = await addCard(board, 'Fix login');
  await addCard(board, '!!!');
  const names = async () => (await board.view()).cards.map((c) => c.startBranch);
  assert.deepEqual(await names(), [null, null]);
  trusted = true;
  assert.deepEqual(await names(), ['kl/fix-login-2', null]);
  assert.equal((await board.view()).base, 'main');
  await move(board, card, 'In Progress');
  assert.equal(card.branch, 'kl/fix-login-2');
  assert.deepEqual((await names()).sort(), ['kl/fix-login-2', null].sort());
});

test('overview: branches are read only while it is shown; stale means unmerged and older than 14 days', async () => {
  const dir = repo();
  commitOn(dir, 'kl/open', 'b.txt');
  g(dir, 'branch', 'kl/merged', 'main');
  const at = Number(g(dir, 'log', '-1', '--format=%ct', 'kl/open')) * 1000;
  const days14 = 14 * 86_400_000;
  let now = at + days14;
  const board = await load(dir, { now: () => now });
  const rows = async () => (await board.view()).branches?.rows.map((r) => [r.name, r.ahead, r.behind, r.stale]);
  await board.handle({ type: 'section', section: 'overview' });
  assert.deepEqual(await rows(), [['kl/merged', 0, 0, false], ['kl/open', 1, 0, false]]);
  now += 1;
  assert.deepEqual(await rows(), [['kl/merged', 0, 0, false], ['kl/open', 1, 0, true]]);
  await board.handle({ type: 'section', section: 'board' });
  assert.equal(await rows(), undefined);
});

test('colours: board.css and board.js use theme variables only', () => {
  const hard = /#[0-9a-f]{3,8}(?![\w-])|\b(?:rgb|hsl)a?\(/gi;
  for (const bad of ['color: #fff;', 'var(--vscode-x, #3b7ddd)', '#3b7ddd80', 'rgb(1 2 3)', 'RGBA(1,2,3,0)', 'hsl(1 2% 3%)', "'#abc'"]) assert.ok(bad.match(hard), bad);
  for (const f of ['board.css', 'board.js']) assert.deepEqual(readFileSync(join(__dirname, '../../media', f), 'utf8').match(hard), null, f);
});

test('label colours are stored by name: a file from before the theme colours still imports, and each name has a style', () => {
  const css = readFileSync(join(__dirname, '../../media/board.css'), 'utf8');
  const names = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'grey'];
  const labels = names.map((color, i) => ({ id: `l${i}`, name: `Label ${i}`, color }));
  const board = parseExport(JSON.stringify({ app: 'kanbanlight', schema: 2, board: { version: 2, columns: [{ id: 'c1', name: 'To Do', action: 'none' }], labels, cards: [] } }));
  assert.ok(typeof board !== 'string');
  assert.deepEqual(board.labels, labels);
  for (const c of names) assert.match(css, new RegExp(`\\.chip\\.${c} \\{[^}]*var\\(--vscode-`), c);
});

test('page: every id the script looks up is in the markup, and the page is not kept alive while hidden', () => {
  const read = (f: string): string => readFileSync(join(__dirname, '../..', f), 'utf8');
  const host = read('src/extension.ts');
  for (const [, id] of read('media/board.js').matchAll(/getElementById\('([^']+)'\)/g)) assert.ok(host.includes(`id="${id}"`), id);
  assert.doesNotMatch(host, /retainContextWhenHidden/);
});
