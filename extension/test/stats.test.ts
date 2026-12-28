// The Overview's numbers: the pure functions with sample data, then the one `git log` they read and `Board:stats`.
// Times are made with local Date constructors, so these tests hold in any time zone.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { ActivityEvent } from '../src/activity';
import { StatsMessage } from '../src/board';
import { allowed, git, history } from '../src/git';
import { Column, GitAction } from '../src/model';
import { CommitStats, MAX_BARS, MAX_COMMITS, WEEKS, cardStats, commitStats, duration, median, parseLog } from '../src/stats';
import { GIT, addCard, commitOn, g, load, move, repo, tmpDir } from './helpers';

const NOW = new Date(2026, 11, 23, 15, 0).getTime(); // A Wednesday. The window starts on Monday 29 June.
const local = (month: number, day: number, hour = 12): number => new Date(2026, month - 1, day, hour).getTime();
const line = (at: number, name = 'Ann', email = 'ann@example.invalid'): string => `${Math.floor(at / 1000)}\0${name}\0${email}`;
const stats = (lines: string[], email: string | null = null, now = NOW): CommitStats => commitStats(parseLog(lines.join('\n') + '\n'), email, now);
const total = (rows: Array<{ count: number }>): number => rows.reduce((n, r) => n + r.count, 0);

test('log lines: three NUL-separated fields and a numeric time, anything else is ignored', () => {
  const good = line(local(12, 1));
  const { commits, capped } = parseLog([good, '', 'x', '1\0a', '1\0a\0b\0c', 'x\0a\0b', '-5\0a\0b', '1.5\0a\0b', '\0a\0b'].join('\n'));
  assert.deepEqual(commits, [{ at: local(12, 1), name: 'Ann', email: 'ann@example.invalid', bot: false }]);
  assert.equal(capped, false);
  assert.deepEqual(parseLog(''), { commits: [], capped: false });
  const name = (n: string): string => parseLog(line(0, n)).commits[0].name;
  assert.equal(name('é'.repeat(81)), 'é'.repeat(80));
  assert.equal(name('😀'.repeat(81)), '😀'.repeat(80)); // Never half a character.
  assert.equal(name(''), '(no name)');
  assert.equal(name('ann@example.invalid'), 'ann'); // A name that is an email must not carry it to the page.
  assert.equal(parseLog(line(0, 'x'.repeat(90) + '[bot]')).commits[0].bot, true); // Seen before the cut.
  assert.equal(parseLog(`${good}\n`.repeat(MAX_COMMITS)).capped, true);
  assert.equal(parseLog(`${good}\n`.repeat(MAX_COMMITS - 1)).capped, false);
});

test('commits per week: 26 Monday weeks with the current one, and nothing outside them or in the future', () => {
  const s = stats([
    line(local(6, 28, 23)), // The Sunday before the window.
    line(local(6, 29, 0)), line(local(7, 5, 23)), line(local(7, 6, 0)),
    line(local(12, 20, 23)), line(local(12, 21, 0)), line(NOW), line(NOW + 1000), line(local(12, 24)),
  ]);
  assert.equal(s.weeks.length, WEEKS);
  assert.deepEqual([s.weeks[0], s.weeks[1], s.weeks[24], s.weeks[25]], [
    { label: '29 Jun', count: 2 }, { label: '6 Jul', count: 1 }, { label: '14 Dec', count: 1 }, { label: '21 Dec', count: 2 },
  ]);
  assert.equal(s.total, 6);
  assert.equal(total(s.weeks), 6);
  // Every day of a week, clock changes included, lands in its own cell.
  for (const now of [new Date(2026, 2, 29, 12), new Date(2026, 10, 1, 12), new Date(2026, 3, 5, 12)]) {
    const day = (i: number): number => new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 0, 30).getTime();
    const all = stats(Array.from({ length: 170 }, (_, i) => line(day(i))), null, now.getTime());
    assert.ok(all.days.slice(-170).every((d) => d.count === 1), String(now));
  }
});

test('commits by author: You by email in any case, bots as one, the rest by name, at most 12 bars', () => {
  const at = local(12, 1);
  const lines = [line(at, 'Zed', 'ME@Example.invalid'), line(at, 'Ann'), line(at, 'Ann', 'other@example.invalid'), line(at, 'a[bot]', 'a@b.c'), line(at, 'b[bot]', 'b@b.c'), line(at, 'c[bot]', 'c@b.c'), line(at, 'You', 'you@b.c')];
  assert.deepEqual(stats(lines, 'me@example.INVALID').authors, [
    { label: 'You', count: 1, you: true }, { label: 'Bots', count: 3, you: false }, { label: 'Ann', count: 2, you: false }, { label: 'You', count: 1, you: false },
  ]);
  for (const unknown of [null, '', ' ']) assert.deepEqual(stats(lines, unknown).authors.map((a) => [a.label, a.you]), [['Bots', false], ['Ann', false], ['You', false], ['Zed', false]]);
  const many = Array.from({ length: 14 }, (_, i) => Array<string>(20 - i).fill(line(at, `P${String(i).padStart(2, '0')}`, `p${i}@b.c`))).flat();
  assert.deepEqual(stats(many.filter((l) => !/P1[23]/.test(l))).authors.map((a) => a.label).slice(-2), ['P10', 'P11']); // Twelve fit.
  const bars = stats([...many, line(at, 'x[bot]'), line(at, 'Me', 'me@b.c')], 'me@b.c').authors;
  assert.equal(bars.length, MAX_BARS);
  assert.deepEqual([bars[0].label, bars[1].label, bars[10].label, bars[11]], ['You', 'P00', 'Bots', { label: 'Other authors (5)', count: 11 + 10 + 9 + 8 + 7, you: false }]);
  assert.equal(total(bars), many.length + 2);
});

test('activity grid: a cell per day up to today, in four steps of the busiest day', () => {
  const s = stats([...Array<string>(8).fill(line(local(12, 21))), ...Array<string>(6).fill(line(local(12, 22))), ...Array<string>(4).fill(line(local(12, 20))), ...Array<string>(2).fill(line(local(12, 19))), line(local(6, 29))]);
  assert.equal(s.days.length, 25 * 7 + 3); // Monday to Wednesday of this week.
  assert.deepEqual(s.days.slice(-5), [
    { label: 'Sat 19 Dec', count: 2, level: 1 }, { label: 'Sun 20 Dec', count: 4, level: 2 }, { label: 'Mon 21 Dec', count: 8, level: 4 },
    { label: 'Tue 22 Dec', count: 6, level: 3 }, { label: 'Wed 23 Dec', count: 0, level: 0 },
  ]);
  assert.deepEqual(s.days[0], { label: 'Mon 29 Jun', count: 1, level: 1 });
  const none = stats([]);
  assert.deepEqual([none.total, none.authors, none.days.every((d) => d.level === 0)], [0, [], true]);
});

const column = (name: string, action: GitAction): Column => ({ id: name.toLowerCase(), name, action });
const COLUMNS = [column('To Do', 'none'), column('Doing', 'start'), column('Check', 'review'), column('Done', 'merge')];
const moved = (at: number, to: string, card = 'A', from = 'To Do'): ActivityEvent => ({ at, type: 'cardMoved', card, from, to });
const MIN = 60_000;

test('times: from the first start after the last finish, by title, following renames', () => {
  const t = local(12, 21);
  const events: ActivityEvent[] = [
    moved(t, 'Doing'), moved(t + 5 * MIN, 'Check'), moved(t + 10 * MIN, 'Doing'), // A second start does not count.
    { at: t, type: 'cardRenamed', from: 'A', to: 'B' },
    moved(t + 60 * MIN, 'Done', 'B'),
    moved(t + 70 * MIN, 'Doing', 'B', 'Done'), moved(t + 100 * MIN, 'Done', 'B', 'Doing'), // Reopened: a new time.
    moved(t, 'Done', 'No start'), moved(t, 'Gone', 'C'), moved(t + MIN, 'Done', 'C'), // A deleted column starts nothing.
    moved(t, 'Doing', 'D'), { at: t, type: 'cardDeleted', card: 'D' }, moved(t + MIN, 'Done', 'D'),
  ];
  const s = cardStats(events, COLUMNS, NOW);
  assert.deepEqual([s.median, s.timed, s.times], ['45 min', 2, [{ title: 'B', time: '30 min' }, { title: 'B', time: '1 h' }]]);
  assert.equal(total(s.weeks), 5);
  const renamed = COLUMNS.map((c) => (c.name === 'Done' ? { ...c, name: 'Shipped' } : c));
  assert.deepEqual([cardStats(events, renamed, NOW).median, total(cardStats(events, renamed, NOW).weeks)], [null, 0]);
  const twins = [...COLUMNS, column('Done', 'none')]; // Which "Done" a move meant cannot be known.
  assert.equal(total(cardStats(events, twins, NOW).weeks), 0);
  const many = Array.from({ length: 25 }, (_, i) => [moved(t, 'Doing', `C${i}`), moved(t + i * MIN, 'Done', `C${i}`)]).flat();
  const last = cardStats(many, COLUMNS, NOW);
  assert.deepEqual([last.timed, last.times.length, last.times[0].title, last.median], [25, 20, 'C24', '12 min']);
  assert.deepEqual(cardStats([], COLUMNS, NOW).times, []);
});

test('finished per week: window edges, and a move between two merge columns is no second finish', () => {
  const columns = [...COLUMNS, column('Released', 'merge')];
  const s = cardStats([moved(local(6, 28, 23), 'Done'), moved(local(6, 29, 0), 'Done'), moved(NOW, 'Done'), moved(NOW, 'Released', 'A', 'Done'), moved(NOW + MIN, 'Done')], columns, NOW);
  assert.deepEqual([s.weeks[0].count, s.weeks[25].count, total(s.weeks)], [1, 1, 2]);
});

test('median and times in words', () => {
  assert.deepEqual([median([3]), median([9, 1, 5]), median([4, 1, 2, 9])], [3, 5, 3]);
  const words: Array<[number, string]> = [[-5, 'under 1 min'], [MIN - 1, 'under 1 min'], [MIN, '1 min'], [60 * MIN, '1 h'], [200 * MIN, '3 h 20 min'], [1440 * MIN, '1 day'], [52 * 60 * MIN + 30 * MIN, '2 days 4 h']];
  for (const [ms, text] of words) assert.equal(duration(ms), text);
});

/** A card on a real board that finishes through Git; returns what it logged and how many finishes that counts as. */
async function finish(before: (dir: string) => void, resolve?: (dir: string) => void): Promise<[string[], number]> {
  const dir = repo();
  const board = await load(dir);
  const card = await addCard(board, 'Fix login');
  await move(board, card, 'In Progress');
  before(dir);
  const logged = board.activity.events.length;
  await move(board, card, 'Done');
  if (resolve) {
    resolve(dir);
    await board.handle({ type: 'finishMerge' });
  }
  const { cardStats: s } = await board.view();
  assert.equal(s.timed, total(s.weeks));
  return [board.activity.events.slice(logged).map((e) => e.type), total(s.weeks)];
}
function change(dir: string, text: string): void {
  writeFileSync(join(dir, 'a.txt'), text);
  g(dir, 'commit', '-q', '-am', text.trim());
}

test('one finish is counted once: a local merge', async () => {
  assert.deepEqual(await finish((d) => change(d, 'x\n')), [['merged', 'cardMoved'], 1]);
});

test('one finish is counted once: a merge finished after a conflict', async () => {
  const conflict = (d: string): void => {
    change(d, 'branch\n');
    g(d, 'switch', '-q', 'main');
    change(d, 'main\n');
    g(d, 'switch', '-q', 'kl/fix-login');
  };
  assert.deepEqual(await finish(conflict, (d) => writeFileSync(join(d, 'a.txt'), 'both\n')), [['mergeConflict', 'mergeFinished', 'cardMoved'], 1]);
});

test('one finish is counted once: a branch that is already merged', async () => {
  assert.deepEqual(await finish(() => undefined), [['cardMoved'], 1]);
});
// The fourth way, a pull request merged on GitHub, needs the gh stub: see 'Done with a PR link' in github.test.ts.

const LOG = ['log', '--no-show-signature', '--no-merges', '--since=6.months.ago', '--max-count=20000', '--format=%at%x00%aN%x00%aE'];

test('allowlist: the history log runs in exactly one form, on main or master', async () => {
  for (const base of ['main', 'master']) assert.ok(allowed([...LOG, `refs/heads/${base}`]));
  const main = 'refs/heads/main';
  const other = (i: number, v: string): string[] => [...LOG.map((a, at) => (at === i ? v : a)), main];
  const bad = [
    LOG, [...LOG, main, main], [...LOG, '--all', main], [...LOG, main, '--output=x'], [...LOG, '--', main], ['-c', 'x=y', ...LOG, main],
    ...['main', 'HEAD', 'refs/heads/kl/x', 'refs/heads/main2', 'refs/heads/main..refs/heads/kl/x', 'refs/remotes/origin/main', 'refs/tags/main', '--all'].map((ref) => [...LOG, ref]),
    ...LOG.slice(1).map((_, i) => [...LOG.filter((_a, at) => at !== i + 1), main]),
    other(1, '--show-signature'), other(2, '--merges'), other(3, '--since=7.months.ago'), other(4, '--max-count=20001'), other(4, '-20000'), other(5, '--format=%at%x00%aN%x00%aE%x00%s'), other(5, '--format=%B'),
    ['log', LOG[2], LOG[1], ...LOG.slice(3), main],
  ];
  const dir = repo();
  for (const args of bad) {
    assert.equal(allowed(args), false, args.join(' '));
    await assert.rejects(git(GIT, dir, args), /not allowed/);
  }
});

/** A stand-in git that notes every call; a `log` first runs `onLog`, a line of shell. */
function probe(onLog = ''): { gitPath: string; logs: () => string[] } {
  const gitPath = join(tmpDir(), 'git-probe');
  writeFileSync(gitPath, `#!/bin/sh\necho "$@" >> '${gitPath}.calls'\nif [ "$2" = log ]; then :; ${onLog}\nfi\nexec git "$@"\n`);
  chmodSync(gitPath, 0o755);
  return { gitPath, logs: () => (existsSync(`${gitPath}.calls`) ? readFileSync(`${gitPath}.calls`, 'utf8').split('\n').filter((l) => l.includes(' log ')) : []) };
}
const unix = { skip: process.platform === 'win32' && 'the stand-in git is a shell script' };
const read = (m: StatsMessage): CommitStats => {
  assert.ok(!('error' in m.git), JSON.stringify(m.git));
  return m.git;
};

test('stats: real commits, the exact command, no merges, and no email anywhere in the message', unix, async () => {
  const dir = repo();
  commitOn(dir, 'kl/x', 'b.txt');
  g(dir, 'switch', '-q', 'main');
  g(dir, 'merge', '-q', '--no-ff', '-m', 'merge', 'kl/x');
  for (const who of ['Eve <eve@example.invalid>', 'mal@example.invalid <mal@example.invalid>', 'ci[bot] <bot@example.invalid>']) g(dir, 'commit', '-q', '--allow-empty', '-m', 'x', `--author=${who}`);
  const { gitPath, logs } = probe();
  const board = await load(dir, { gitPath, userEmail: async () => 'TEST@example.invalid' });
  await board.handle({ type: 'section', section: 'overview' });
  await board.view();
  assert.deepEqual(logs(), []); // The board's state never waits for the history.
  const message = await board.stats(false);
  assert.deepEqual(logs(), [`--no-optional-locks ${LOG.join(' ')} refs/heads/main`]);
  assert.deepEqual(read(message).authors, [{ label: 'You', count: 2, you: true }, { label: 'Bots', count: 1, you: false }, { label: 'Eve', count: 1, you: false }, { label: 'mal', count: 1, you: false }]);
  const text = JSON.stringify(message).toLowerCase();
  for (const email of ['test', 'eve', 'mal', 'bot'].map((n) => `${n}@example.invalid`)) assert.ok(!text.includes(email), email);
  assert.ok(!text.includes('@'));
  // Without the email there is no "You", also when asking for it fails.
  for (const userEmail of [undefined, async () => null, () => Promise.reject(new Error('no'))]) {
    assert.ok(read(await (await load(dir, { userEmail })).stats(false)).authors.every((a) => !a.you && a.label !== 'You'));
  }
});

test('stats: kept for 60 seconds, shared while running, refreshed on request, and never refused as an action', unix, async () => {
  const { gitPath, logs } = probe();
  let now = Date.now();
  const told: string[] = [];
  const board = await load(repo(), { gitPath, now: () => now, tell: (t) => void told.push(t) });
  board.busy = true;
  await Promise.all([board.stats(false), board.stats(true)]);
  assert.equal(logs().length, 1);
  now += 59_999;
  await board.stats(false);
  assert.equal(logs().length, 1);
  await board.stats(true);
  assert.equal(logs().length, 2);
  now += 60_000;
  await board.stats(false);
  assert.equal(logs().length, 3);
  assert.deepEqual([told, board.busy, board.notice], [[], true, null]);
});

test('stats: why there are no Git charts, trust first, and nothing Git printed is shown', unix, async () => {
  const error = async (dir: string | null, more: Parameters<typeof load>[1] = {}): Promise<unknown> => ((await (await load(dir, more)).stats(false)).git as { error: string }).error;
  assert.equal(await error(null), 'Open a folder to see Git charts.');
  const { gitPath } = probe();
  const dir = repo();
  let trusted = false;
  const board = await load(dir, { gitPath, trusted: () => trusted });
  assert.deepEqual((await board.stats(true)).git, { error: 'Git charts need a trusted folder.' });
  assert.equal(existsSync(`${gitPath}.calls`), false);
  trusted = true; // Not kept from before.
  assert.equal(read(await board.stats(false)).total, 1);
  assert.equal(await error(tmpDir()), 'This folder is not a Git repository.');
  assert.equal(await error(repo('trunk')), 'No main or master branch to read');
  assert.equal(read(await (await load(repo('master'))).stats(false)).total, 1);
  assert.equal(await error(dir, { gitPath: probe("printf '1\\0Eve\\0eve@example.invalid\\n'; exit 1").gitPath }), 'Git could not read the history.');
  const slow = { path: probe('exec sleep 5').gitPath, trusted: () => true, slowMs: 300 };
  assert.equal((await history(slow, dir, 'main')).timedOut, true);
});
