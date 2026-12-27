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
  startBranch: null,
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
  base: 'main',
  stepsCollapsed: false,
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

const update = (more: object) => window.dispatchEvent(new MessageEvent('message', { data: { ...state, ...more } }));

test('the steps strip, its ? button and the sample banner follow the host', () => {
  update({});
  expect([...document.querySelectorAll('#steps li')].map((l) => l.textContent)).toEqual(['1 In Progress = branch', '2 Review = commit', '3 Done = merge']);
  expect(document.querySelectorAll('#steps svg[aria-hidden="true"]').length).toBe(3);
  expect($('#sample').hidden).toBe(true);
  $('#steps-toggle').click();
  expect(sent[sent.length - 1]).toEqual({ type: 'steps', collapsed: true });
  update({ stepsCollapsed: true, cards: [card('s1', 'Try me', { sample: true })] });
  expect($('#steps').hidden).toBe(true);
  expect($('#steps-toggle').getAttribute('aria-expanded')).toBe('false');
  $('#steps-toggle').click();
  expect(sent[sent.length - 1]).toEqual({ type: 'steps', collapsed: false });
  expect($('#sample').hidden).toBe(false);
  expect($('#overview-body .empty').textContent).toBe('Sample cards are waiting in Board. Each title says what to do.Open Board');
  $('#sample-dismiss').click();
  expect(sent[sent.length - 1]).toEqual({ type: 'dismissSample' });
  update({});
  $('#restore-sample').click();
  expect(sent[sent.length - 1]).toEqual({ type: 'restoreSample' });
});

test('while a card is dragged, the column under it says what the drop does', () => {
  const columns = [
    { id: 'c1', name: 'To Do', action: 'none', actionText: 'No Git action' },
    { id: 'c2', name: 'Doing', action: 'start', actionText: 'Starts work on a branch' },
    { id: 'c3', name: 'Check', action: 'review', actionText: 'Review changes, then commit' },
    { id: 'c4', name: 'Done', action: 'merge', actionText: 'Merges into main' },
    { id: 'c5', name: 'Later', action: 'none', actionText: 'No Git action' },
  ];
  const drag = (startBranch: string | null) => {
    update({ columns, cards: [card('a1', 'Fix login', { startBranch })] });
    const start = new Event('dragstart', { bubbles: true });
    Object.assign(start, { dataTransfer: { setData: () => undefined } });
    $('#board .card').dispatchEvent(start);
    return [...document.querySelectorAll('.column')].map((col) => {
      col.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
      const text = col.querySelector('.action')!.textContent;
      const on = col.classList.contains('drop');
      col.dispatchEvent(new MouseEvent('dragleave', { relatedTarget: document.body }));
      return [text, on, col.querySelector('.action')!.textContent];
    });
  };
  expect(drag('kl/fix-login')).toEqual([
    ['No Git action', false, 'No Git action'], // The card's own column: a drop does nothing.
    ['Drop to start kl/fix-login', true, 'Starts work on a branch'],
    ['Drop to review changes', true, 'Review changes, then commit'],
    ['Drop to merge into main', true, 'Merges into main'],
    ['No Git action', true, 'No Git action'],
  ]);
  expect(drag(null)[1][0]).toBe('Starts work on a branch');
  expect([...document.querySelectorAll('.column .action svg')].map((i) => i.getAttribute('class'))).toEqual(['icon none', 'icon start', 'icon review', 'icon merge', 'icon none']);
});

test('the Overview lists branches, stale ones and PR links', () => {
  const row = (name: string, more: object) => ({ name, card: null, ahead: 2, behind: 1, subject: 's', when: '15 days ago', stale: false, current: false, ...more });
  const pr = 'https://github.com/o/r/pull/12';
  update({ cards: [card('a1', 'Fix login', { pr })], branches: { base: 'main', rows: [row('kl/old', { stale: true }), row('kl/done', { ahead: 0 })] } });
  const after = (heading: string) => [...document.querySelectorAll('#overview-body h2')].find((h) => h.textContent === heading)!.nextElementSibling!;
  const items = (heading: string) => [...after(heading).children].map((li) => [...li.children].map((c) => c.textContent));
  expect(items('Branches')).toEqual([['kl/old', '2 ahead, 1 behind main · not merged'], ['kl/done', '0 ahead, 1 behind main · merged']]);
  expect(items('Stale branches')).toEqual([['kl/old', 'last commit 15 days ago']]);
  expect(items('Cards with a PR link')).toEqual([['Fix login', 'PR link #12']]);
  after('Cards with a PR link').querySelector('button')!.click();
  expect(sent[sent.length - 1]).toEqual({ type: 'openPr', cardId: 'a1' });
  update({ noBranch: 'Folder not trusted', currentBranch: null });
  expect(after('Branches').textContent).toBe('Folder not trusted');
});

test('a notice about an open pull request has a button that asks the host to open it', () => {
  const notice = { kind: 'error', text: 'The pull request is still open on GitHub', openPr: 'a1' };
  window.dispatchEvent(new MessageEvent('message', { data: { ...state, notice } }));
  expect($('#notice').textContent).toBe('The pull request is still open on GitHubOpen PR page');
  $('#notice button').click();
  expect(sent[sent.length - 1]).toEqual({ type: 'openPr', cardId: 'a1' });
});

test('Remove PR link shows only on a card with a link, and keeps the dialog and what was typed in it', () => {
  const pr = 'https://github.com/o/r/pull/12';
  update({ cards: [card('a1', 'Fix login', { pr }), card('a2', 'Write docs')] });
  const cards = () => [...document.querySelectorAll<HTMLElement>('#board .card')];
  const dialog = $<HTMLDialogElement>('dialog');
  const remove = () => [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Remove PR link');
  cards()[1].click();
  expect(remove()).toBeUndefined();
  cards()[0].click();
  const title = dialog.querySelector('input')!;
  title.value = 'Fix the login';
  remove()!.click();
  expect(sent[sent.length - 1]).toEqual({ type: 'removePr', cardId: 'a1' });
  expect([dialog.open, title.value, remove()]).toEqual([true, 'Fix the login', undefined]);
  dialog.close();
});

test('branch names and "No branch yet" are plain muted text, not code', () => {
  update({});
  expect([...document.querySelectorAll('#board .card .branch')].map((e) => [e.tagName, e.textContent])).toEqual([['SPAN', 'No branch yet'], ['SPAN', 'No branch yet'], ['SPAN', 'kl/tidy'], ['SPAN', 'kl/ship']]);
  expect(document.querySelector('code')).toBeNull();
});

test('the host can choose the page, but only one that exists', () => {
  const show = (section: string) => window.dispatchEvent(new MessageEvent('message', { data: { type: 'show', section } }));
  const before = sent.length;
  show('settings');
  expect([$('#settings').hidden, $('#board-view').hidden]).toEqual([false, true]);
  show('toString');
  expect($('#settings').hidden).toBe(false);
  show('board');
  expect($('#board-view').hidden).toBe(false);
  expect(sent.length).toBe(before);
});
