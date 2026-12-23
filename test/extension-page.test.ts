// The VS Code extension's page script, run in jsdom against the markup the extension writes. It lives here
// because jsdom is a dependency of this package and the extension adds none.
import { beforeAll, expect, test } from 'vitest';
import script from '../extension/media/board.js?raw';
import host from '../extension/src/extension.ts?raw';

const sent: Array<Record<string, unknown>> = [];
const card = (id: string, title: string, more: object = {}) => ({
  id,
  title,
  description: '',
  columnId: 'c1',
  branch: null,
  labels: [],
  due: null,
  pr: null,
  sample: false,
  overdue: false,
  thisWeek: false,
  branchState: 'none',
  ...more,
});
const state = {
  type: 'state',
  columns: [
    { id: 'c1', name: 'To Do', action: 'none', actionText: 'No Git action' },
    { id: 'c2', name: 'Done', action: 'merge', actionText: 'Merges into main' },
  ],
  labels: [{ id: 'l1', name: 'Bug', color: 'red' }],
  cards: [
    card('a1', 'Fix login', { labels: ['l1'], due: '2026-01-01', overdue: true }),
    card('a2', 'Write docs', { description: 'about LOGIN', due: '2026-01-09', thisWeek: true }),
    card('a3', 'Tidy', { branch: 'kl/tidy', branchState: 'progress' }),
    card('a4', 'Ship', { branch: 'kl/ship', branchState: 'merged', columnId: 'c2' }),
  ],
  currentBranch: 'main',
  noBranch: null,
  merge: null,
  review: null,
  notice: null,
  busy: false,
  section: 'board',
  overview: { currentCard: null, counts: [], recent: [] },
  activity: [],
  branches: null,
};

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => document.querySelector(sel) as T;
const shown = () => [...document.querySelectorAll('#board .card .title')].map((e) => e.textContent);
function set(id: string, value: string): void {
  $<HTMLInputElement>(id).value = value;
  $(id).dispatchEvent(new Event('input'));
}

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  document.body.innerHTML = /<body>([\s\S]*?)<script/.exec(host)![1];
  new Function('acquireVsCodeApi', script)(() => ({ postMessage: (m: Record<string, unknown>) => sent.push(m) }));
  window.dispatchEvent(new MessageEvent('message', { data: state }));
});

test('each filter, filters combined, Clear and the count', () => {
  const count = () => $('#filter-count').textContent;
  const cases: Array<[string, string, string[]]> = [
    ['#filter-text', 'login', ['Fix login', 'Write docs']],
    ['#filter-text', 'kl/TI', ['Tidy']],
    ['#filter-label', 'l1', ['Fix login']],
    ['#filter-due', 'overdue', ['Fix login']],
    ['#filter-due', 'week', ['Write docs']],
    ['#filter-branch', 'none', ['Fix login', 'Write docs']],
    ['#filter-branch', 'progress', ['Tidy']],
    ['#filter-branch', 'merged', ['Ship']],
  ];
  for (const [id, value, titles] of cases) {
    set(id, value);
    expect(shown(), `${id} ${value}`).toEqual(titles);
    expect(count()).toBe(`Showing ${titles.length} of 4`);
    $('#filter-clear').click();
  }
  set('#filter-text', 'login');
  set('#filter-due', 'week');
  expect(shown()).toEqual(['Write docs']);
  $('#filter-clear').click();
  expect(count()).toBe('Showing 4 of 4');
});

test('a card shows its labels and says Overdue in words', () => {
  const first = $('#board .card');
  expect(first.querySelector('.chip.red')?.textContent).toBe('Bug');
  expect(first.querySelector('.due.overdue')?.textContent).toBe('Overdue · due 2026-01-01');
});

test('the card dialog sends labels and due date, and ticks a label it has just made', () => {
  $('#board .card').click();
  const tick = () => [...document.querySelectorAll<HTMLInputElement>('.label-list input:checked')].map((b) => b.value);
  expect(tick()).toEqual(['l1']);
  $<HTMLInputElement>('.new-label input').value = 'Docs';
  $('.new-label button').click();
  expect(sent[sent.length - 1]).toEqual({ type: 'addLabel', name: 'Docs', color: 'red' });
  const labels = [...state.labels, { id: 'l2', name: 'Docs', color: 'red' }];
  window.dispatchEvent(new MessageEvent('message', { data: { ...state, labels } }));
  expect(tick()).toEqual(['l1', 'l2']);
  [...document.querySelectorAll('dialog button')].find((b) => b.textContent === 'Save')!.dispatchEvent(new Event('click'));
  expect(sent[sent.length - 1]).toEqual({ type: 'editCard', cardId: 'a1', title: 'Fix login', description: '', labels: ['l1', 'l2'], due: '2026-01-01' });
});

test('the GitHub buttons follow the host: a plain reason when off, a message when on, a button for the link', () => {
  const url = 'https://github.com/o/r/pull/12';
  const send = (github: object, pr: string | null = null) => {
    const review = { cardId: 'a3', title: 'Tidy', branch: 'kl/tidy', files: [], total: 0, ahead: 1, base: 'main', github };
    const cards = state.cards.map((c) => (c.id === 'a3' ? { ...c, pr } : c));
    window.dispatchEvent(new MessageEvent('message', { data: { ...state, cards, review } }));
  };
  const press = (sel: string) => {
    const before = sent.length;
    $(sel).click();
    return sent.slice(before);
  };
  send({ push: 'No commits ahead of main', pr: 'Push the branch first', link: null });
  expect(document.querySelector('#review-push-why')!.textContent).toBe('No commits ahead of main');
  expect(document.querySelector('#review-pr-why')!.textContent).toBe('Push the branch first');
  expect([...press('#review-push'), ...press('#review-pr')]).toEqual([]);
  const ready = { push: null, pr: null, link: null };
  send(ready);
  expect(press('#review-push')).toEqual([{ type: 'push', cardId: 'a3' }]);
  send(ready);
  expect(press('#review-pr')).toEqual([{ type: 'createPr', cardId: 'a3' }]);
  send({ ...ready, link: url }, url);
  expect($('#review-pr').textContent).toBe('PR #12');
  expect(press('#review-pr')).toEqual([{ type: 'openPr', cardId: 'a3' }]);
  send({ ...ready, link: url }, url);
  const dialog = $<HTMLDialogElement>('dialog');
  dialog.open = false;
  $('.card .pr').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(press('.card .pr')).toEqual([{ type: 'openPr', cardId: 'a3' }]);
  expect(dialog.open).toBe(false); // The card itself did not open.
  expect(document.querySelector('a')).toBeNull();
});
