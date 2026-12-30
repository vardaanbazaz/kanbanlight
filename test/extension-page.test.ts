// The VS Code extension's page script, run in jsdom against the markup the extension writes. It lives here
// because jsdom is a dependency of this package and the extension adds none.
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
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
/** 26 weeks, with counts for the last ones. */
const weeks = (...last: number[]) => Array.from({ length: 26 }, (_, i) => ({ label: `W${i + 1}`, count: last[i - 26 + last.length] ?? 0 }));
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
  noticeId: 0,
  cardStats: { weeks: weeks(), median: null as string | null, timed: 0, times: [] as object[] },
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
});

let saved: unknown; // What the page last gave setState.
const added: Array<() => void> = [];
/** A new page, as VS Code makes one each time its tab is shown again. */
function boot(kept: unknown = undefined, first: object = {}): void {
  for (const remove of added.splice(0)) remove();
  document.body.innerHTML = /<body>([\s\S]*?)<script/.exec(host)![1];
  const spies = [window, document].map((target) => {
    const real = target.addEventListener.bind(target);
    return vi.spyOn(target, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject) => {
      real(type, fn);
      added.push(() => target.removeEventListener(type, fn));
    });
  });
  new Function('acquireVsCodeApi', script)(() => ({
    postMessage: (m: Record<string, unknown>) => sent.push(m),
    getState: () => kept,
    setState: (v: unknown) => (saved = structuredClone(v)),
  }));
  spies.forEach((x) => x.mockRestore());
  update(first);
}
const update = (more: object) => window.dispatchEvent(new MessageEvent('message', { data: { ...state, ...more } }));
const latest = () => sent[sent.length - 1];
const esc = (on: Element = document.activeElement!) => on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
beforeEach(() => boot());
afterEach(() => vi.useRealTimers());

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

test('the help opens by itself only for new steps with sample cards, and its button follows the host', () => {
  const samples = [card('s1', 'Try me', { sample: true })];
  const help = () => [!$('#help').hidden, $('#help-toggle').getAttribute('aria-expanded'), $('#help-toggle').textContent];
  for (const [first, want] of [
    [{ cards: samples }, [true, 'true', 'How it works']],
    [{}, [false, 'false', 'How it works']],
    [{ cards: samples, stepsCollapsed: true }, [false, 'false', '?']],
  ] as const) {
    boot(undefined, first);
    expect(help()).toEqual(want);
  }
  boot(undefined, { cards: samples });
  expect([...document.querySelectorAll('#help li')].map((l) => l.textContent)).toEqual(['1 In Progress = branch', '2 Review = commit', '3 Done = merge']);
  expect(document.querySelectorAll('#help svg[aria-hidden="true"]').length).toBe(3);
  esc(document.body); // Closed by the user, so it is not shown unasked again.
  expect(latest()).toEqual({ type: 'steps', collapsed: true });
  expect(document.activeElement).toBe($('#help-toggle'));
  update({ cards: samples });
  expect($('#help').hidden).toBe(true);
  update({ cards: samples, stepsCollapsed: true });
  const before = sent.length;
  $('#help-toggle').click();
  expect(help()).toEqual([true, 'true', '?']);
  $('#help-toggle').click();
  expect([help()[0], sent.length]).toEqual([false, before]);
  boot(undefined, { cards: samples });
  update({ cards: samples, stepsCollapsed: true }); // The first merge.
  expect($('#help').hidden).toBe(true);
});

test('the sample line shows only with sample cards', () => {
  expect($('#sample').hidden).toBe(true);
  update({ stepsCollapsed: true, cards: [card('s1', 'Try me', { sample: true })] });
  expect($('#sample').hidden).toBe(false);
  $('#sample-dismiss').click();
  expect(latest()).toEqual({ type: 'dismissSample' });
  update({});
  $('#restore-sample').click();
  expect(latest()).toEqual({ type: 'restoreSample' });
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
      const hint = col.querySelector<HTMLElement>('.hint')!;
      const text = hint.hidden ? null : hint.textContent;
      const on = col.classList.contains('drop');
      col.dispatchEvent(new MouseEvent('dragleave', { relatedTarget: document.body }));
      expect(hint.hidden).toBe(true);
      return [text, on, col.querySelector<HTMLElement>('.action')!.title];
    });
  };
  expect(drag('kl/fix-login')).toEqual([
    [null, false, 'No Git action'], // The card's own column: a drop does nothing.
    ['Drop to start kl/fix-login', true, 'Starts work on a branch'],
    ['Drop to review changes', true, 'Review changes, then commit'],
    ['Drop to merge into main', true, 'Merges into main'],
    ['No Git action', true, 'No Git action'],
  ]);
  expect(drag(null)[1][0]).toBe('Starts work on a branch');
  expect([...document.querySelectorAll('.column .action svg')].map((i) => i.getAttribute('class'))).toEqual(['icon none', 'icon start', 'icon review', 'icon merge', 'icon none']);
});

const git = {
  total: 7,
  weeks: weeks(4, 0, 3),
  authors: [{ label: 'You', count: 4, you: true }, { label: '<b>Ann</b> with a name too long to draw', count: 3, you: false }],
  days: Array.from({ length: 178 }, (_, i) => ({ label: `Day ${i + 1}`, count: i % 5 === 4 ? 0 : 1, level: i % 5 === 4 ? 0 : (i % 5) + 1 })),
  capped: false,
};
const stats = (answer: object) => window.dispatchEvent(new MessageEvent('message', { data: { type: 'stats', git: answer } }));
const figures = () => [...document.querySelectorAll('#charts figure')];
const texts = () => figures().map((f) => (f.querySelector('svg') ? f.querySelector('figcaption')!.textContent : f.textContent));
const asked = () => sent.filter((m) => m.type === 'loadStats').map((m) => m.refresh);
const finished = { weeks: weeks(2, 1), median: '2 days 4 h', timed: 3, times: [{ title: 'Fix <i>login</i>', time: '2 days 4 h' }, { title: 'Tidy', time: 'under 1 min' }] };

test('Overview: six charts in order, each with a summary, a drawing named by it and a table', () => {
  update({ cardStats: finished });
  stats(git);
  expect([...document.querySelectorAll('#charts h3')].map((h) => h.textContent)).toEqual([
    '1. Commits per week', '2. Commits by author', '3. Activity', '4. Cards per column', '5. Time from In Progress to Done', '6. Cards finished per week',
  ]);
  expect($('#overview').textContent).toContain("Charts 4 to 6 use this board's data only, on this computer.");
  expect(texts()).toEqual([
    '7 commits in 26 weeks, 3 this week. Most: 4 in the week of W24.',
    'You made 4 of 7 commits in 26 weeks.',
    'Commits on 143 days in 26 weeks. Busiest: Day 1 with 1 commit.',
    '4 cards in 2 columns. Most: To Do with 3.',
    'Median time 2 days 4 h, from 3 finished cards.',
    '3 cards finished in 26 weeks, 1 this week.',
  ]);
  for (const [i, f] of figures().entries()) {
    const svg = f.querySelector('svg')!;
    expect([svg.getAttribute('role'), svg.getAttribute('aria-label')]).toEqual(['img', texts()[i]]);
    expect([f.querySelector('summary')!.textContent, f.querySelectorAll('table thead th[scope="col"]').length]).toEqual(['Show as table', 2]);
  }
  const rows = (i: number) => [...figures()[i].querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent));
  expect([rows(0).length, rows(2).length, rows(5).length]).toEqual([26, 143, 26]);
  expect(rows(1)).toEqual([['You', '4'], ['<b>Ann</b> with a name too long to draw', '3']]); // The whole name, as text.
  expect(rows(3)).toEqual([['To Do', '3'], ['Done', '1']]);
  expect(rows(4)).toEqual([['Fix <i>login</i>', '2 days 4 h'], ['Tidy', 'under 1 min']]);
  expect(figures()[1].querySelector('.name:not(.you)')!.textContent).toBe('<b>Ann</b> with a name…');
  expect([...figures()[1].querySelectorAll('title')].map((t) => t.textContent)).toEqual(['You: 4 commits', '<b>Ann</b> with a name too long to draw: 3 commits']);
  expect(document.querySelector('#charts b, #charts i, #charts [style]')).toBeNull(); // No markup from names; the CSP blocks inline styles.
  expect(figures()[2].querySelectorAll('.cell').length).toBe(178 + 5); // The legend has the other five.
  expect([...figures()[4].querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Based on the last 1,000 events.', 'Columns are matched by their current name.', 'Matched by card title.']);
  expect(figures()[5].querySelector('p')!.textContent).toBe('Based on the last 1,000 events.');
  expect(figures()[0].innerHTML + figures()[5].innerHTML).not.toMatch(/NaN|undefined|Infinity/);
});

test('Overview: loading, errors and empty states; the board charts show in every case', () => {
  expect(texts()).toEqual([...Array(3).fill('Loading Git history…'), '4 cards in 2 columns. Most: To Do with 3.', 'No finished cards yet', 'No finished cards in the last 26 weeks']);
  stats({ error: 'Git charts need a trusted folder.' });
  expect(texts().slice(0, 4)).toEqual([...Array(3).fill('Git charts need a trusted folder.'), '4 cards in 2 columns. Most: To Do with 3.']);
  update({ cards: [], cardStats: { ...finished, median: null, timed: 0, times: [] } });
  stats({ ...git, total: 0, weeks: weeks(), authors: [], days: git.days.map((d) => ({ ...d, count: 0, level: 0 })) });
  expect(texts().slice(0, 5)).toEqual([...Array(3).fill('No commits in the last 6 months'), 'No cards on the board yet', 'No finished card with a known start']);
  expect($('#stats-capped').hidden).toBe(true);
  stats({ ...git, capped: true });
  expect([$('#stats-capped').hidden, $('#stats-capped').textContent]).toEqual([false, 'Showing the latest 20,000 commits.']);
});

test('Overview: asks for the Git charts when shown, on Refresh, and when the repository state changes', () => {
  sent.length = 0;
  update({});
  expect(asked()).toEqual([]); // Not while the Board page is shown.
  $('[data-section="overview"]').click();
  $('#stats-refresh').click(); // One is on its way.
  expect(asked()).toEqual([false]);
  stats(git);
  update({ currentBranch: 'kl/x' });
  expect([asked(), texts()[0]]).toEqual([[false], '7 commits in 26 weeks, 3 this week. Most: 4 in the week of W24.']);
  $('#stats-refresh').click();
  expect([asked(), texts()[0]]).toEqual([[false, true], 'Loading Git history…']);
  stats({ error: 'Git charts need a trusted folder.' });
  update({ noBranch: 'Folder not trusted', currentBranch: null, base: null });
  update({}); // Trusted now.
  expect(asked()).toEqual([false, true, true, true]);
  sent.length = 0;
  boot(saved, { section: 'overview' }); // Another tab and back: the page is kept, and it asks once.
  expect([$('#overview').hidden, asked()]).toEqual([false, [false]]);
});

test('Overview: an unrelated refresh leaves an open table and the focus alone; new data keeps it open', () => {
  stats(git);
  const details = () => figures()[3].querySelector('details')!;
  details().open = true;
  details().querySelector('summary')!.focus();
  const before = details();
  update({ currentBranch: 'kl/x' });
  expect([details() === before, document.activeElement]).toEqual([true, before.querySelector('summary')]);
  update({ cards: [card('a1', 'One')] });
  expect([details() === before, details().open, document.activeElement]).toEqual([false, true, details().querySelector('summary')]);
});

const toast = () => [...document.querySelectorAll('.toast-box')].map((t) => [t.parentElement!.getAttribute('role'), t.querySelector('.toast-text')!.textContent]);
const press = (label: string) => [...document.querySelectorAll<HTMLElement>('.toast button')].find((b) => b.textContent === label)!.click();
const ok = { kind: 'ok', text: 'Done it' };

test('toast: a plain ok one hides after 6 seconds, but not while hovered or focused', () => {
  vi.useFakeTimers();
  update({ notice: ok, noticeId: 1 });
  expect(toast()).toEqual([['status', 'Done it']]);
  vi.advanceTimersByTime(5999);
  update({ notice: ok, noticeId: 1 }); // An unrelated refresh neither redraws it nor restarts the time.
  expect(toast().length).toBe(1);
  vi.advanceTimersByTime(1);
  expect(toast()).toEqual([]);
  update({ notice: ok, noticeId: 1 });
  expect(toast()).toEqual([]);
  update({ notice: ok, noticeId: 2 }); // The same words from a later action show again.
  const box = $('.toast-box');
  box.dispatchEvent(new Event('mouseenter'));
  box.querySelector('button')!.focus();
  vi.advanceTimersByTime(20_000);
  box.dispatchEvent(new Event('mouseleave'));
  vi.advanceTimersByTime(20_000);
  expect(toast().length).toBe(1);
  box.querySelector('button')!.blur();
  vi.advanceTimersByTime(6000);
  expect(toast()).toEqual([]);
});

test('toast: errors and toasts with a button stay until dismissed or the next action', () => {
  vi.useFakeTimers();
  const open = { kind: 'error', text: 'The pull request is still open on GitHub', openPr: 'a1' };
  for (const [i, notice, role] of [[1, { kind: 'error', text: 'No' }, 'alert'], [2, open, 'alert'], [3, { ...ok, openPr: 'a1' }, 'status']] as const) {
    update({ notice, noticeId: i });
    vi.advanceTimersByTime(60_000);
    expect(toast()).toEqual([[role, notice.text]]);
  }
  press('Open PR page');
  expect(latest()).toEqual({ type: 'openPr', cardId: 'a1' });
  update({ noticeId: 4 });
  expect(toast()).toEqual([]);
  update({ notice: open, noticeId: 5 });
  $('.toast button:last-child').focus();
  press('Dismiss');
  expect(toast()).toEqual([]);
  expect(document.activeElement!.textContent).toBe('Board'); // The focus does not get lost.
  boot(saved, { notice: open, noticeId: 5 }); // Another tab and back.
  expect(toast()).toEqual([]);
  boot(undefined, { notice: open, noticeId: 5 });
  expect(toast().length).toBe(1);
});

test('toolbar: three pages in text, the current one marked, and no rail or removed page left', () => {
  const pages = () => [...document.querySelectorAll('#pages button')].map((b) => [b.tagName, b.textContent, b.getAttribute('aria-current')]);
  expect(pages()).toEqual([['BUTTON', 'Board', 'page'], ['BUTTON', 'Overview', 'false'], ['BUTTON', 'Settings', 'false']]);
  expect(document.querySelector('#rail, #branches, #activity, [data-section="branches"], [data-section="activity"]')).toBeNull();
  expect($('#branch').textContent).toBe('On branch: main');
  $('[data-section="overview"]').click();
  expect(sent.slice(-2)).toEqual([{ type: 'loadStats', refresh: false }, { type: 'section', section: 'overview' }]);
  expect([$('#overview').hidden, $('#board-view').hidden, $('#board-tools').hidden, $('#title').textContent]).toEqual([false, true, true, 'Overview']);
  expect(pages().map((p) => p[2])).toEqual(['false', 'page', 'false']);
  update({ merge: { card: null, conflicts: 1 } });
  expect($('#merge').hidden).toBe(false);
  expect($('#merge').compareDocumentPosition($('#toolbar')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('filter panel: opens on its button, shows how many filters are on, and Esc gives the focus back', () => {
  const button = $('#filter-toggle');
  expect([$('#filters').hidden, button.textContent]).toEqual([true, 'Filter']);
  button.click();
  expect([$('#filters').hidden, button.getAttribute('aria-expanded'), document.activeElement]).toEqual([false, 'true', $('#filter-text')]);
  set('#filter-text', 'login');
  set('#filter-label', 'l1');
  expect([button.textContent, $('.column .count').textContent]).toEqual(['Filter (2)', '1 of 3']);
  expect(esc()).toBe(false); // Prevented, so the search text is not emptied by the browser.
  expect([$('#filters').hidden, button.getAttribute('aria-expanded'), document.activeElement, button.textContent]).toEqual([true, 'false', button, 'Filter (2)']);
  $('#filter-clear').click();
  expect([button.textContent, $('.column .count').textContent]).toEqual(['Filter', '3']);
});

const review = { cardId: 'a3', title: 'Tidy', branch: 'kl/tidy', files: [{ path: 'a.txt', tracked: true }], total: 1, ahead: null, base: 'main', github: { push: null, pr: null, link: null } };
const columns = [...state.columns, { id: 'c3', name: 'Review', action: 'review', actionText: 'Review changes, then commit' }];
const drawer = () => [!$('#review').hidden, !$('#review-open').hidden];

test('review drawer: opens for the card in review, stays closed for it once closed, and comes back on request', () => {
  expect(drawer()).toEqual([false, false]);
  update({ review });
  expect([...drawer(), document.activeElement]).toEqual([true, false, document.body]); // Opened by itself: no focus taken.
  $('#review-close').click();
  expect([...drawer(), document.activeElement]).toEqual([false, true, $('#review-open')]);
  update({ review });
  update({});
  update({ review });
  expect(drawer()).toEqual([false, true]);
  boot(saved, { review });
  expect(drawer()).toEqual([false, true]);
  $('#review-open').click();
  expect([...drawer(), document.activeElement]).toEqual([true, false, $('#review-message')]);
  $<HTMLInputElement>('#review-message').value = 'half a message';
  esc();
  expect([...drawer(), document.activeElement]).toEqual([false, true, $('#review-open')]);
  $('#review-open').click();
  expect($<HTMLInputElement>('#review-message').value).toBe('half a message');
  $('#review-close').click();
  update({ review: { ...review, cardId: 'a4' } }); // Closed for the other card only.
  expect(drawer()).toEqual([true, false]);
});

test('review drawer: dropping a card on Review moves the focus to the message, and closing returns it to the card', () => {
  const drop = (files: object[]) => {
    update({ columns });
    const e = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(e, { dataTransfer: { getData: () => 'a3' } });
    document.querySelectorAll('.column')[2].dispatchEvent(e);
    expect(latest()).toEqual({ type: 'move', cardId: 'a3', columnId: 'c3' });
    update({ columns, busy: true });
    update({ columns, review: { ...review, files }, noticeId: 1 });
  };
  drop(review.files);
  expect(document.activeElement).toBe($('#review-message'));
  esc();
  expect(document.activeElement).toBe($('[data-key="card-a3"]'));
  boot();
  drop([]);
  expect(document.activeElement).toBe($('#review-close')); // Nothing to commit, so there is no message field.
});

test('a refresh keeps the focus and the scroll positions of the board', () => {
  $('[data-key="card-a2"]').focus();
  $('.cards').scrollTop = 40;
  $('#board').scrollLeft = 30;
  update({});
  expect([document.activeElement, $('.cards').scrollTop, $('#board').scrollLeft]).toEqual([$('[data-key="card-a2"]'), 40, 30]);
  $('[data-key="card-a2"]').click();
  update({}); // Redrawn while the dialog is open.
  $('dialog').dispatchEvent(new Event('close'));
  expect(document.activeElement).toBe($('[data-key="card-a2"]'));
});

test('filters and the page come back after a tab switch; anything invalid in the kept state is ignored', () => {
  set('#filter-text', 'login');
  set('#filter-label', 'l1');
  $('[data-section="settings"]').click();
  boot(saved, { section: 'settings' });
  expect([$('#settings').hidden, $('#filter-toggle').textContent, shown()]).toEqual([false, 'Filter (2)', ['Fix login']]);
  boot(saved, { section: 'settings', labels: [] }); // The label was deleted meanwhile.
  expect([$('#filter-toggle').textContent, $<HTMLSelectElement>('#filter-label').value]).toEqual(['Filter (1)', '']);
  boot(saved, { section: 'overview' }); // The host was asked for another page while this one was hidden.
  expect([$('#overview').hidden, $('#settings').hidden]).toEqual([false, true]);
  const bad = [null, 'x', 7, [], { filters: 'x', page: 'branches', closedReview: '../x', seen: 'x' }, { filters: { text: 5, label: ['l1'], due: 'never', branch: 1 }, page: 'toString', closedReview: 1 }];
  for (const kept of bad) {
    boot(kept, { review });
    expect([$('#board-view').hidden, $('#filter-toggle').textContent, shown().length, $('#review').hidden], JSON.stringify(kept)).toEqual([false, 'Filter', 4, false]);
  }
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

test('"No branch yet" shows only where a branch is expected; a branch always shows, as plain text', () => {
  const at = (['none', 'start', 'review', 'merge'] as const).map((action) => ({ id: action, name: action, action, actionText: '' }));
  const cards = at.flatMap(({ id }) => [card(`${id}1`, 'With', { columnId: id, branch: `kl/${id}` }), card(`${id}2`, 'Without', { columnId: id })]);
  update({ columns: at, cards });
  const text = [...document.querySelectorAll('#board .card')].map((c) => [...c.querySelectorAll('.branch')].map((e) => [e.tagName, e.textContent]).flat());
  const missing = ['SPAN', 'No branch yet'];
  expect(text).toEqual([['SPAN', 'kl/none'], [], ['SPAN', 'kl/start'], missing, ['SPAN', 'kl/review'], missing, ['SPAN', 'kl/merge'], missing]);
  expect(document.querySelector('code')).toBeNull();
});

const files = [{ path: 'a.txt', tracked: true }, { path: 'b.txt', tracked: false }, { path: 'c.txt', tracked: true }];
const inReview = { columns, cards: state.cards.map((c) => (c.id === 'a3' ? { ...c, columnId: 'c3' } : c)), review: { ...review, files, total: 3 } };
const message = () => $<HTMLInputElement>('#review-message').value;
const boxes = () => [...document.querySelectorAll<HTMLInputElement>('#review-files input')].map((b) => [b.dataset.path, b.checked]);
/** Types a message, unticks a.txt and ticks b.txt. */
function typeDraft(): void {
  update(inReview);
  set('#review-message', 'half a mess');
  for (const i of [0, 1]) document.querySelectorAll<HTMLInputElement>('#review-files input')[i].click();
}

test('a half-typed commit message and the ticks survive a tab switch', () => {
  typeDraft();
  boot(saved, inReview);
  expect([message(), boxes()]).toEqual(['half a mess', [['a.txt', false], ['b.txt', true], ['c.txt', true]]]);
  // a.txt is gone, and d.txt and e.txt are new: they take the default.
  const now = [files[1], files[2], { path: 'd.txt', tracked: true }, { path: 'e.txt', tracked: false }];
  boot(saved, { ...inReview, review: { ...inReview.review, files: now } });
  expect(boxes()).toEqual([['b.txt', true], ['c.txt', true], ['d.txt', true], ['e.txt', false]]);
  boot(saved, { ...inReview, review: null }); // Another branch checked out for a while; the card is still in review.
  update(inReview);
  expect(message()).toBe('half a mess');
});

test('the kept message is dropped once committed, once its card leaves review, and when it is not valid', () => {
  const fresh = ['', [['a.txt', true], ['b.txt', false], ['c.txt', true]]];
  const submit = () => $('#review-form').dispatchEvent(new Event('submit', { cancelable: true }));
  typeDraft();
  submit();
  expect(latest()).toEqual({ type: 'commit', cardId: 'a3', paths: ['b.txt', 'c.txt'], message: 'half a mess' });
  update({ ...inReview, noticeId: 1, notice: { kind: 'error', text: 'No' } });
  expect(message()).toBe('half a mess'); // Refused, so it is kept.
  submit();
  const sentState = saved;
  update({ ...inReview, noticeId: 2, notice: ok });
  expect([message(), boxes()]).toEqual(fresh);
  boot(saved, inReview);
  expect([message(), boxes()]).toEqual(fresh);
  boot(sentState, { ...inReview, noticeId: 2, notice: ok }); // The commit ended while another tab was shown.
  expect(message()).toBe('');

  boot(undefined);
  typeDraft();
  const typed = saved as { draft: { card: string; message: string; ticks: unknown[] } };
  update({ columns }); // Moved out of review, then back.
  update(inReview);
  expect([message(), boxes()]).toEqual(fresh);
  boot(typed, { ...inReview, review: { ...inReview.review, cardId: 'a4' } });
  expect(message()).toBe('');
  const bad = [null, 'x', 7, { ...typed.draft, card: '../x' }, { ...typed.draft, message: 5 }, { ...typed.draft, message: 'x'.repeat(201) }, { ...typed.draft, ticks: 'x' }];
  for (const draft of bad) {
    boot({ ...typed, draft }, inReview);
    expect([message(), boxes()], JSON.stringify(draft)).toEqual(fresh);
  }
  boot({ ...typed, draft: { ...typed.draft, ticks: [['a.txt', 'no'], 'b.txt', null, ['b.txt', true]] } }, inReview);
  expect(boxes()).toEqual([['a.txt', true], ['b.txt', true], ['c.txt', true]]);
});

test('Filter and the help close on a click outside, but not on their own button; the Review drawer stays', () => {
  const click = (sel: string) => {
    $(sel).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    $(sel).click();
  };
  const open = () => ['#filters', '#help', '#review'].map((s) => !$(s).hidden);
  update({ review });
  click('#filter-toggle');
  click('#filter-text');
  expect(open()).toEqual([true, false, true]);
  click('.column h2');
  expect([...open(), $('#filter-toggle').getAttribute('aria-expanded')]).toEqual([false, false, true, 'false']);
  click('#filter-toggle');
  click('#filter-toggle');
  expect(open()).toEqual([false, false, true]); // Closed once, not reopened.
  click('#help-toggle');
  click('#steps');
  expect(open()).toEqual([false, true, true]);
  const before = sent.length;
  click('#title');
  expect([open(), sent.slice(before)]).toEqual([[false, false, true], [{ type: 'steps', collapsed: true }]]);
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
