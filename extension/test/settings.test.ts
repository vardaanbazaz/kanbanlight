// Settings: the board schema and its migration, export, import, and deleting all data.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { ACTIVITY_KEY, Board, BoardDeps, MERGE_KEY, SECTION_KEY, STORE_KEY, UI_KEY, UNREADABLE_KEY } from '../src/board';
import { BoardData, LIMITS, MAX_IMPORT_BYTES, exportText, isDate, migrate, parseBoard, parseExport } from '../src/model';
import { addCard, colId, g, load, memStore, move, repo, snapshot } from './helpers';

/** A board exactly as Phase 1 stored it. Never change this: it stands for data users already have. */
const V1 = {
  version: 1,
  columns: [
    { id: 'c1', name: 'To Do', action: 'none' },
    { id: 'c2', name: 'In Progress', action: 'start' },
    { id: 'c3', name: 'Done', action: 'merge' },
  ],
  cards: [
    { id: 'a1', title: 'Fix login', description: 'Line one\nLine two', columnId: 'c2', branch: 'kl/fix-login' },
    { id: 'a2', title: 'Write docs', description: '', columnId: 'c1', branch: null },
  ],
};

/** A board using every version 2 field. */
const V2: BoardData = {
  version: 2,
  columns: [{ id: 'c1', name: 'To Do', action: 'none' }],
  labels: [
    { id: 'l1', name: 'Bug', color: 'red' },
    { id: 'l2', name: 'Docs', color: 'teal' },
  ],
  cards: [
    { id: 'a1', title: 'Fix login', description: 'd', columnId: 'c1', branch: 'kl/fix-login', labels: ['l2', 'l1'], due: '2028-02-29', pr: 'https://github.com/o/r/pull/7', sample: false },
    { id: 'a2', title: 'Try me', description: '', columnId: 'c1', branch: null, labels: [], due: null, pr: null, sample: true },
  ],
};

const clone = <T>(v: T): T => structuredClone(v);
const file = (board: unknown, schema: unknown = 2): string => JSON.stringify({ app: 'kanbanlight', schema, board });
/** V2 with one card field replaced. */
const withCard = (fields: Record<string, unknown>): unknown => ({ ...V2, cards: [{ ...V2.cards[0], ...fields }] });

/** Answers the open dialog with `text`; `size` is what the file system reports for it. */
const picks = (text: string, size = Buffer.byteLength(text)): Pick<BoardDeps, 'pickFile'> => ({ pickFile: async () => ({ size, read: async () => Buffer.from(text) }) });

test('migrate: a version 1 board keeps every column and card and gains empty new fields', async () => {
  const before = clone(V1);
  const { raw, newer } = migrate(V1);
  assert.equal(newer, false);
  assert.deepEqual(V1, before); // Pure.
  const added = { labels: [], due: null, pr: null, sample: false };
  assert.deepEqual(parseBoard(raw), { version: 2, columns: V1.columns, labels: [], cards: V1.cards.map((c) => ({ ...c, ...added })) });

  const store = memStore();
  await store.update(STORE_KEY, V1);
  const activity = { version: 1, events: [{ at: 1, type: 'cardDeleted', card: 'x' }] };
  await store.update(ACTIVITY_KEY, activity);
  const board = await load(null, { store });
  assert.equal(board.notice, null);
  assert.deepEqual(board.data.cards.map((c) => [c.id, c.title, c.description, c.columnId, c.branch]), V1.cards.map((c) => [c.id, c.title, c.description, c.columnId, c.branch]));
  assert.deepEqual(board.activity, activity); // The Phase 1 log is still there after the board's schema changed.
  await board.handle({ type: 'editCard', cardId: 'a2', title: 'Write docs', description: 'x', labels: [], due: null });
  assert.equal((store.get(STORE_KEY) as BoardData).version, 2);
  assert.deepEqual((await load(null, { store })).data, board.data);
});

test('migrate: leaves version 2 and unusable data as they are, and flags a newer schema', async () => {
  for (const raw of [V2, null, undefined, 'x', [], {}, { version: '1' }]) assert.deepEqual(migrate(raw), { raw, newer: false });
  assert.equal(migrate({ version: 3 }).newer, true);
  assert.equal(parseBoard(migrate({ version: 1, cards: 'x', columns: V1.columns }).raw), null);
  assert.equal(parseBoard(migrate({ ...V1, cards: [null] }).raw), null);
  const store = memStore();
  const future = { ...V2, version: 3, extra: 1 };
  await store.update(STORE_KEY, future);
  const board = await load(null, { store });
  assert.match(board.notice?.text ?? '', /made by a newer KanbanLight/);
  assert.deepEqual(store.get(UNREADABLE_KEY), future);
});

test('parseBoard: version 2 round trip, and the limits of the new fields', () => {
  assert.deepEqual(parseBoard(clone(V2)), V2);
  assert.deepEqual(parseBoard(withCard({ labels: ['l1', 'gone', 'l1'] }))?.cards[0].labels, ['l1']); // Unknown and repeated ids go.
  for (const pr of ['http://github.com/o/r/pull/7', 'https://github.com/o/r/pull/7\n', 'https://github.com/o/r/pull/7/files', 'https://evil.example/o/r/pull/7', 'javascript:alert(1)']) {
    assert.equal(parseBoard(withCard({ pr }))?.cards[0].pr, null, pr);
  }
  const label = (n: number, more = {}): unknown => ({ id: `x${n}`, name: `n${n}`, color: 'red', ...more });
  const labels = (list: unknown[]): unknown => ({ ...V2, labels: list });
  assert.ok(parseBoard(labels(Array.from({ length: LIMITS.labels }, (_, i) => label(i)))));
  for (const bad of [
    withCard({ due: '2026-02-30' }), withCard({ due: 'tomorrow' }), withCard({ due: 5 }), withCard({ pr: 5 }), withCard({ sample: 'yes' }), withCard({ labels: 'l1' }),
    withCard({ labels: [1] }), withCard({ labels: Array(LIMITS.cardLabels + 1).fill('l1') }), withCard({ extra: 1 }), withCard({ labels: undefined }),
    labels(Array.from({ length: LIMITS.labels + 1 }, (_, i) => label(i))), labels([label(1), label(1)]), labels([label(1), label(2, { name: ' N1' })]), labels([label(1, { id: 'c1' })]),
    labels([label(1, { color: '#ff0000' })]), labels([label(1, { color: 'constructor' })]), labels([label(1, { name: ' ' })]), labels([label(1, { name: 'n'.repeat(21) })]), labels([label(1, { extra: 1 })]),
  ]) {
    assert.equal(parseBoard(bad), null, JSON.stringify(bad).slice(0, 200));
  }
});

test('dates: only real calendar dates', () => {
  for (const d of ['2026-01-31', '2028-02-29', '2026-12-31']) assert.equal(isDate(d), true, d);
  for (const d of ['2026-02-30', '2026-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-1-1', '2026-01-01T00:00', '2026-01-01\n', '', null, 20260101]) assert.equal(isDate(d), false, String(d));
});

test('export: the board only, two-space JSON under a dated name, and it imports again unchanged', async () => {
  const saved: string[][] = [];
  const store = memStore();
  await store.update(STORE_KEY, V2);
  const now = (): number => new Date(2026, 0, 5, 12).getTime();
  const board = await load(null, { store, now, saveFile: async (...a) => !!saved.push(a) });
  await board.handle({ type: 'exportBoard' });
  const [[name, text]] = saved;
  assert.equal(name, 'kanbanlight-board-2026-01-05.json');
  assert.deepEqual(JSON.parse(text), { app: 'kanbanlight', schema: 2, board: V2 });
  assert.ok(text.startsWith('{\n  "app": "kanbanlight",\n  "schema": 2,\n  "board": {\n    "version": 2,'));
  assert.deepEqual(parseExport(text), V2);
  assert.equal(board.notice?.text, 'Exported the board (1 column, 2 cards, 2 labels).');
});

test('export: a cancelled dialog says nothing, a failed write says so, and a file too big to import is pointed out', async () => {
  const cancelled = await load(null, { saveFile: async () => false });
  await cancelled.handle({ type: 'exportBoard' });
  assert.equal(cancelled.notice, null);
  const failing = await load(null, { saveFile: async () => { throw new Error('disk full'); } });
  await failing.handle({ type: 'exportBoard' });
  assert.equal(failing.notice?.kind, 'error');
  const big = await load(null, { saveFile: async () => true });
  for (let i = 0; i < 53; i++) await big.handle({ type: 'addCard', columnId: colId(big, 'To Do'), title: 't', description: 'd'.repeat(20_000), labels: [], due: null });
  await big.handle({ type: 'exportBoard' });
  assert.match(big.notice?.text ?? '', /larger than 1 MB/);
});

test('import: replaces the board after a question that shows both boards, and runs no Git', async () => {
  const store = memStore();
  const asked: string[] = [];
  // A git path that does not exist: any Git call would show up as a failure.
  const board = await load(null, { gitPath: '/nonexistent/git', store, confirm: async (t) => !!asked.push(t), ...picks(file(V2)) });
  await addCard(board, 'Old card');
  await board.handle({ type: 'importBoard' });
  assert.deepEqual(asked, [
    'Replace the current board (1 card) with the imported one (2 cards)? This cannot be undone.\n\nCurrent board: 5 columns, 1 card, 0 labels.\nImported board: 1 column, 2 cards, 2 labels.',
  ]);
  assert.deepEqual(board.data, V2);
  assert.deepEqual(store.get(STORE_KEY), V2);
  assert.equal(board.notice?.kind, 'ok');
  const old = await load(null, picks(file(V1, 1)));
  await old.handle({ type: 'importBoard' });
  assert.deepEqual(old.data.cards.map((c) => c.title), ['Fix login', 'Write docs']);
});

test('import: a file that cannot be used changes nothing and asks nothing', async () => {
  const card = JSON.stringify(V2.cards[1]);
  const cases: Array<[string, RegExp]> = [
    ['not json', /not valid JSON/],
    ['', /not valid JSON/],
    ['[]', /not a KanbanLight board/],
    ['null', /not a KanbanLight board/],
    [JSON.stringify(V2), /not a KanbanLight board/], // The board without its wrapper.
    [JSON.stringify({ app: 'other', schema: 2, board: V2 }), /not a KanbanLight board/],
    [JSON.stringify({ app: 'kanbanlight', schema: 2, board: V2, activity: [] }), /not a KanbanLight board/],
    [file(V2, 1), /not a KanbanLight board/],
    [file({ ...V2, version: 3 }, 3), /made by a newer KanbanLight/],
    [file(V2, 3), /made by a newer KanbanLight/],
    [file({ ...V2, cards: Array.from({ length: LIMITS.cards + 1 }, (_, i) => ({ ...V2.cards[1], id: `x${i}` })) }), /not valid/],
    [file({ ...V2, labels: Array.from({ length: LIMITS.labels + 1 }, (_, i) => ({ id: `x${i}`, name: `n${i}`, color: 'red' })) }), /not valid/],
    [file({ ...V2, labels: [{ id: 'l1', name: 'Bug', color: '#f00' }] }), /not valid/],
    [file(withCard({ branch: 'main' })), /not valid/],
    [file(V2).replace('"board":{', '"board":{"__proto__":{"polluted":1},'), /not valid/],
    [file(V2).replace(card, card.replace('{', '{"__proto__":{"polluted":1},')), /not valid/],
    [file(V2).replace(card, card.replace('{', '{"constructor":{"prototype":{"polluted":1}},')), /not valid/],
    [file(V1, 1).replace('"id":"a1"', '"id":"a1","__proto__":{"polluted":1}'), /not valid/],
    [file(V2).replace('{', '{"constructor":1,'), /not a KanbanLight board/],
  ];
  const asked: string[] = [];
  let next = '';
  const store = memStore();
  const board = await load(null, { store, confirm: async (t) => !!asked.push(t), pickFile: async () => ({ size: next.length, read: async () => Buffer.from(next) }) });
  await addCard(board, 'Mine');
  const before = JSON.stringify([...store.raw]);
  for (const [text, says] of cases) {
    next = text;
    await board.handle({ type: 'importBoard' });
    assert.match(board.notice?.text ?? '', says, text.slice(0, 120));
    assert.match(board.notice?.text ?? '', /Nothing was changed\.$/);
    assert.equal(JSON.stringify([...store.raw]), before, text.slice(0, 120));
  }
  assert.deepEqual(asked, []);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('import: a file over 1 MB is refused before it is read', async () => {
  let reads = 0;
  const board = await load(null, { pickFile: async () => ({ size: MAX_IMPORT_BYTES + 1, read: async () => (reads++, Buffer.from(file(V2))) }) });
  await board.handle({ type: 'importBoard' });
  assert.match(board.notice?.text ?? '', /larger than 1 MB/);
  assert.equal(reads, 0);
  const grown = await load(null, picks(file(V2) + ' '.repeat(MAX_IMPORT_BYTES), 10)); // Bigger than its reported size.
  await grown.handle({ type: 'importBoard' });
  assert.match(grown.notice?.text ?? '', /larger than 1 MB/);
});

test('import: cancelling the dialog, declining the question or an unreadable file changes nothing', async () => {
  const unreadable = async (): Promise<Uint8Array> => { throw new Error('gone'); };
  for (const [more, notice] of [
    [{ pickFile: async () => null }, null],
    [{ ...picks(file(V2)), confirm: async () => false }, null],
    [{ pickFile: async () => ({ size: 1, read: unreadable }) }, 'error'],
  ] as Array<[Partial<BoardDeps>, string | null]>) {
    const store = memStore();
    const board = await load(null, { store, ...more });
    const before = JSON.stringify([...store.raw]);
    await board.handle({ type: 'importBoard' });
    assert.equal(board.notice?.kind ?? null, notice);
    assert.equal(JSON.stringify([...store.raw]), before);
  }
});

/** A board whose card's merge has stopped on a conflict. */
async function conflicted(more: Partial<BoardDeps>): Promise<{ dir: string; board: Board; store: ReturnType<typeof memStore> }> {
  const dir = repo();
  const store = memStore();
  const board = await load(dir, { store, ...more });
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  writeFileSync(join(dir, 'a.txt'), 'branch\n');
  g(dir, 'commit', '-q', '-am', 'branch');
  g(dir, 'switch', '-q', 'main');
  writeFileSync(join(dir, 'a.txt'), 'main\n');
  g(dir, 'commit', '-q', '-am', 'main');
  g(dir, 'switch', '-q', 'kl/fix-login');
  await move(board, card, 'Done');
  assert.ok(store.raw.has(MERGE_KEY));
  return { dir, board, store };
}

test('import and delete are refused during a merge, also one known only from storage', async () => {
  const { dir, board, store } = await conflicted(picks(file(V2)));
  const before = JSON.stringify([...store.raw]);
  const refused = async (b: Board): Promise<void> => {
    for (const type of ['importBoard', 'deleteAll'] as const) {
      await b.handle({ type });
      assert.equal(b.notice?.text, 'Finish or abort the merge first. Nothing was changed.');
      assert.equal(JSON.stringify([...store.raw]), before);
    }
  };
  await refused(board); // Not refreshed since the merge stopped: goes by the record.
  await board.view();
  await refused(board);
  const untrusted = await load(dir, { store, trusted: () => false, ...picks(file(V2)) });
  await untrusted.view();
  await refused(untrusted);
  g(dir, 'merge', '--abort'); // In a terminal, so the record stays behind.
  await board.view();
  await board.handle({ type: 'importBoard' });
  assert.deepEqual(board.data, V2);
});

test('delete all data: every kanbanlight key goes, an empty default board is left, and Git is not touched', async () => {
  const dir = repo();
  const store = memStore();
  const asked: string[] = [];
  const board = await load(dir, { store, confirm: async (t) => !!asked.push(t) });
  await move(board, await addCard(board, 'Fix login'), 'In Progress');
  await board.handle({ type: 'section', section: 'settings' });
  await store.update(MERGE_KEY, { stale: true });
  await store.update(UNREADABLE_KEY, { old: true });
  await store.update('kanbanlight.later', 1);
  await store.update('other.key', 'kept');
  assert.ok(store.raw.has(ACTIVITY_KEY) && store.raw.has(SECTION_KEY));
  await board.view();
  const before = snapshot(dir);
  let gitAsked = 0;
  // Trust is asked before every Git call, so counting the questions counts the calls.
  Object.assign((board as unknown as { git: { trusted: () => boolean } }).git, { trusted: () => (gitAsked++, true) });
  await board.handle({ type: 'deleteAll' });
  assert.equal(gitAsked, 0);
  assert.equal(snapshot(dir), before);
  assert.match(asked[0], /the board \(5 columns, 1 card, 0 labels\), the activity log, the merge record/);
  assert.deepEqual([...store.raw.keys()].sort(), [STORE_KEY, UI_KEY, 'other.key']);
  assert.deepEqual(store.get(UI_KEY), { dismissed: true, stepsCollapsed: false });
  assert.deepEqual(board.data.columns.map((c) => c.name), ['Backlog', 'To Do', 'In Progress', 'Review', 'Done']);
  assert.deepEqual([board.data.cards, board.data.labels, board.activity.events], [[], [], []]);
  assert.deepEqual((await load(dir, { store })).data, board.data);
});

test('delete all data: declining changes nothing', async () => {
  const store = memStore();
  const board = await load(null, { store, confirm: async () => false });
  await addCard(board, 'Mine');
  const before = JSON.stringify([...store.raw]);
  await board.handle({ type: 'deleteAll' });
  assert.equal(JSON.stringify([...store.raw]), before);
  assert.equal(board.data.cards.length, 1);
  assert.equal(exportText(board.data), exportText((await load(null, { store })).data));
});
