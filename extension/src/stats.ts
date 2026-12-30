// The numbers behind the Overview's charts, from the text of one `git log` and from the activity record.
// Pure: no `vscode`, no Git, and the time comes in as `now`. Weeks start on Monday, in the local time zone.
// Author emails stop here: nothing returned by `commitStats` holds one.
import { ActivityEvent } from './activity';
import { Column, GitAction } from './model';

/** Weeks shown, the current one included. */
export const WEEKS = 26;
export const MAX_COMMITS = 20_000;
export const MAX_BARS = 12;
/** Finished cards listed with their time. */
export const MAX_TIMES = 20;
const MAX_NAME = 80;
const MINUTE = 60_000;
const DAY = 86_400_000;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface Commit {
  at: number;
  name: string;
  email: string;
  bot: boolean;
}

export interface Bar {
  label: string;
  count: number;
}
export type AuthorBar = Bar & { you: boolean };
/** `level` is 0 without commits, else 1 to 4, a quarter of the busiest day each. */
export type DayCell = Bar & { level: number };

export interface CommitStats {
  total: number;
  weeks: Bar[];
  authors: AuthorBar[];
  /** From the first Monday to today, so the last week may be short. */
  days: DayCell[];
  /** The log stopped at MAX_COMMITS, so older commits are missing. */
  capped: boolean;
}

export interface CardStats {
  weeks: Bar[];
  /** The median in words; null without a card whose start and finish are both known. */
  median: string | null;
  timed: number;
  /** The latest finishes, newest first. */
  times: Array<{ title: string; time: string }>;
}

/** Reads `%at%x00%aN%x00%aE` lines. Anything of another form is left out. */
export function parseLog(out: string): { commits: Commit[]; capped: boolean } {
  const lines = out.split('\n').filter(Boolean);
  const commits: Commit[] = [];
  for (const line of lines) {
    const [at, name, email, ...rest] = line.split('\0');
    if (email === undefined || rest.length > 0 || !/^\d+$/.test(at)) continue;
    // Some people use their email as their name. Its domain is dropped, so no address can reach the page.
    const shown = name.replace(/(?<=\S)@\S+/g, '').trim();
    commits.push({ at: Number(at) * 1000, name: Array.from(shown).slice(0, MAX_NAME).join('') || '(no name)', email, bot: shown.endsWith('[bot]') });
  }
  return { commits, capped: lines.length >= MAX_COMMITS };
}

const dayName = (d: Date): string => `${d.getDate()} ${MONTHS[d.getMonth()]}`;
const weekday = (d: Date): number => (d.getDay() + 6) % 7;

/** The window of WEEKS weeks ending with the one `now` is in. */
function calendar(now: number): { labels: string[]; day: (i: number) => Date; dayOf: (at: number) => number; today: number } {
  const t = new Date(now);
  const day = (i: number): Date => new Date(t.getFullYear(), t.getMonth(), t.getDate() - weekday(t) - 7 * (WEEKS - 1) + i);
  const first = day(0).getTime();
  /** Days since the first Monday. Rounded, since a day with a clock change is not 24 hours long. */
  const dayOf = (at: number): number => {
    const d = new Date(at);
    return Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - first) / DAY);
  };
  return { labels: Array.from({ length: WEEKS }, (_, i) => dayName(day(7 * i))), day, dayOf, today: dayOf(now) };
}

/** Charts 1 to 3. `email` is the user's own, or null when it is not known. */
export function commitStats(log: { commits: readonly Commit[]; capped: boolean }, email: string | null, now: number): CommitStats {
  const { labels, day, dayOf, today } = calendar(now);
  const weeks = labels.map((label) => ({ label, count: 0 }));
  const perDay = new Array<number>(today + 1).fill(0);
  const mine = email?.trim().toLowerCase();
  const authors = new Map<string, AuthorBar & { fixed: boolean }>();
  let total = 0;
  for (const c of log.commits) {
    const i = dayOf(c.at);
    if (i < 0 || c.at > now) continue;
    total++;
    perDay[i]++;
    weeks[Math.floor(i / 7)].count++;
    const you = !!mine && c.email.trim().toLowerCase() === mine;
    const fixed = you || c.bot; // These two bars never fold into "Other authors".
    const label = you ? 'You' : c.bot ? 'Bots' : c.name;
    const key = `${fixed}:${label}`; // So a person named "You" keeps a bar of their own.
    const bar = authors.get(key) ?? { label, count: 0, you, fixed };
    bar.count++;
    authors.set(key, bar);
  }
  const max = Math.max(...perDay);
  return {
    total,
    weeks,
    authors: topAuthors([...authors.values()]),
    days: perDay.map((count, i) => ({ label: `${DAYS[i % 7]} ${dayName(day(i))}`, count, level: count && Math.ceil((4 * count) / max) })),
    capped: log.capped,
  };
}

/** "You" first, then the most commits first. Past MAX_BARS, the smallest become one last bar. */
function topAuthors(all: Array<AuthorBar & { fixed: boolean }>): AuthorBar[] {
  all.sort((a, b) => Number(b.you) - Number(a.you) || b.count - a.count || (a.label < b.label ? -1 : 1));
  const people = all.filter((a) => !a.fixed);
  const rest = all.length > MAX_BARS ? people.slice(MAX_BARS - 1 - (all.length - people.length)) : [];
  const bars = all.filter((a) => !rest.includes(a)).map(({ label, count, you }) => ({ label, count, you }));
  if (rest.length > 0) bars.push({ label: `Other authors (${rest.length})`, count: rest.reduce((n, a) => n + a.count, 0), you: false });
  return bars;
}

/**
 * Charts 5 and 6, from the record as it is: it names cards by title and columns by name. A finish is a
 * `cardMoved` into a merge column from any other. Every way to finish logs exactly one of those, whatever
 * else it logs (`merged`, `mergeFinished`, `prMerged` or nothing), so only that one is counted.
 */
export function cardStats(events: readonly ActivityEvent[], columns: readonly Column[], now: number): CardStats {
  const actions = new Map<string, GitAction | null>();
  // Two columns with one name but different actions cannot be told apart, so moves into them are skipped.
  for (const { name, action } of columns) actions.set(name, actions.has(name) && actions.get(name) !== action ? null : action);
  const { labels, dayOf } = calendar(now);
  const weeks = labels.map((label) => ({ label, count: 0 }));
  const started = new Map<string, number>();
  const times: Array<{ title: string; ms: number }> = [];
  for (const e of events) {
    if (e.type === 'cardRenamed') {
      const at = started.get(e.from);
      if (at !== undefined) started.set(e.to, at);
      started.delete(e.from);
    } else if (e.type === 'cardDeleted') started.delete(e.card); // A later card with this title starts anew.
    if (e.type !== 'cardMoved') continue;
    const action = actions.get(e.to);
    const start = started.get(e.card);
    if (action === 'start' && start === undefined) started.set(e.card, e.at);
    if (action !== 'merge' || actions.get(e.from) === 'merge') continue;
    const i = dayOf(e.at);
    if (i >= 0 && e.at <= now) weeks[Math.floor(i / 7)].count++;
    if (start !== undefined) times.push({ title: e.card, ms: e.at - start });
    started.delete(e.card);
  }
  return {
    weeks,
    median: times.length > 0 ? duration(median(times.map((t) => t.ms))) : null,
    timed: times.length,
    times: times.slice(-MAX_TIMES).reverse().map((t) => ({ title: t.title, time: duration(t.ms) })),
  };
}

export function median(values: readonly number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const half = v.length >> 1;
  return v.length % 2 ? v[half] : (v[half - 1] + v[half]) / 2;
}

/** "under 1 min", "45 min", "3 h 20 min", "2 days 4 h". */
export function duration(ms: number): string {
  const min = Math.floor(ms / MINUTE);
  if (min < 1) return 'under 1 min';
  const h = Math.floor(min / 60);
  const d = Math.floor(h / 24);
  const parts = d > 0 ? [`${d} ${d === 1 ? 'day' : 'days'}`, h % 24 && `${h % 24} h`] : [h && `${h} h`, min % 60 && `${min % 60} min`];
  return parts.filter(Boolean).join(' ');
}
