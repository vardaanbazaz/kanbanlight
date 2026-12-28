// The activity record: what happened on the board, as names and times only, never file contents.
// Kept in workspace storage beside the board, under a version of its own. No `vscode` import.
import { LIMITS, RECORD_VERSION } from './model';

export const MAX_EVENTS = 1000;

/** Each event type and the names it carries, in sorted key order. */
const FIELDS = {
  cardCreated: ['card', 'column'],
  cardRenamed: ['from', 'to'],
  cardMoved: ['card', 'from', 'to'],
  cardDeleted: ['card'],
  columnAdded: ['column'],
  columnRenamed: ['from', 'to'],
  columnDeleted: ['column'],
  branchCreated: ['branch', 'card'],
  branchSwitched: ['branch', 'card'],
  committed: ['branch', 'card'],
  merged: ['branch', 'card'],
  mergeConflict: ['branch', 'card'],
  mergeFinished: ['branch', 'card'],
  mergeAborted: ['branch', 'card'],
  branchDeleted: ['branch', 'card'],
  pushed: ['branch', 'card'],
  prOpened: ['branch', 'card'],
  prMerged: ['branch', 'card'],
  gitBlocked: ['card', 'reason'],
} as const;

export type EventType = keyof typeof FIELDS;
export type EventFields<T extends EventType> = { [K in (typeof FIELDS)[T][number]]: string };
export type ActivityEvent = { [T in EventType]: { at: number; type: T } & EventFields<T> }[EventType];

export interface ActivityData {
  version: typeof RECORD_VERSION;
  events: ActivityEvent[];
}

/** Appends an event, dropping the oldest once there are more than MAX_EVENTS. */
export function append(events: ActivityEvent[], e: ActivityEvent): void {
  events.push(e);
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
}

function isEvent(e: unknown): e is ActivityEvent {
  if (typeof e !== 'object' || e === null || Array.isArray(e)) return false;
  const o = e as Record<string, unknown>;
  if (typeof o.type !== 'string' || !Object.hasOwn(FIELDS, o.type)) return false;
  const names: readonly string[] = FIELDS[o.type as EventType];
  if (Object.keys(o).sort().join(',') !== ['at', 'type', ...names].sort().join(',')) return false;
  if (typeof o.at !== 'number' || !Number.isFinite(o.at) || o.at < 0) return false;
  return names.every((k) => typeof o[k] === 'string' && (o[k] as string).length <= LIMITS.title);
}

/** Validates stored activity. Null if anything is off. */
export function parseActivity(raw: unknown): ActivityData | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== 'events,version' || o.version !== RECORD_VERSION) return null;
  if (!Array.isArray(o.events) || o.events.length > MAX_EVENTS || !o.events.every(isEvent)) return null;
  return raw as ActivityData;
}

/** Block reasons that mean Git or gh itself ran and did not succeed. */
const FAILED = ['git error', 'git took too long', 'gh error', 'pull request not confirmed'];
const GIT_EVENTS: readonly EventType[] = ['branchCreated', 'branchSwitched', 'committed', 'merged', 'mergeFinished', 'mergeAborted', 'branchDeleted', 'pushed', 'prOpened', 'prMerged'];
/** Events that mean a card's work reached the default branch. */
export const MERGES: readonly EventType[] = ['merged', 'mergeFinished', 'prMerged'];
export type Result = 'done' | 'blocked' | 'failed';

/** How a Git event ended; null for events that ran no Git. A merge that stopped on a conflict did not succeed. */
export function result(e: ActivityEvent): Result | null {
  if (e.type === 'gitBlocked') return FAILED.includes(e.reason) ? 'failed' : 'blocked';
  if (e.type === 'mergeConflict') return 'failed';
  return GIT_EVENTS.includes(e.type) ? 'done' : null;
}

/** `kl/x for "Card"`, or plain words for a merge started outside the board, which has neither. */
function subject(e: { branch: string; card: string }): string {
  if (!e.branch) return 'started outside the board';
  return e.card ? `of ${e.branch} for "${e.card}"` : `of ${e.branch}`;
}

/** One event in plain words. */
export function describe(e: ActivityEvent): string {
  switch (e.type) {
    case 'cardCreated':
      return `Card "${e.card}" added to ${e.column}`;
    case 'cardRenamed':
      return `Card "${e.from}" renamed to "${e.to}"`;
    case 'cardMoved':
      return `Card "${e.card}" moved from ${e.from} to ${e.to}`;
    case 'cardDeleted':
      return `Card "${e.card}" deleted`;
    case 'columnAdded':
      return `Column ${e.column} added`;
    case 'columnRenamed':
      return `Column ${e.from} renamed to ${e.to}`;
    case 'columnDeleted':
      return `Column ${e.column} deleted`;
    case 'branchCreated':
      return `Branch ${e.branch} created for "${e.card}"`;
    case 'branchSwitched':
      return e.card ? `Switched to ${e.branch} for "${e.card}"` : `Switched to ${e.branch}`;
    case 'branchDeleted':
      return e.card ? `Branch ${e.branch} of "${e.card}" deleted` : `Branch ${e.branch} deleted`;
    case 'committed':
      return `Commit on ${e.branch} for "${e.card}"`;
    case 'merged':
      return `Merge ${subject(e)} done`;
    case 'mergeConflict':
      return `Merge ${subject(e)} stopped: conflict`;
    case 'mergeFinished':
      return `Merge ${subject(e)} finished`;
    case 'mergeAborted':
      return `Merge ${subject(e)} aborted`;
    case 'pushed':
      return `Branch ${e.branch} of "${e.card}" pushed`;
    case 'prOpened':
      return `Pull request opened from ${e.branch} for "${e.card}"`;
    case 'prMerged':
      return `Pull request from ${e.branch} for "${e.card}" merged on GitHub`;
    case 'gitBlocked':
      return `Git action${e.card ? ` for "${e.card}"` : ''} ${result(e)}: ${e.reason}`;
  }
}

/** One event as a sidebar row has room for: the verb first, or how it ended when it did not succeed. */
export function short(e: ActivityEvent): string {
  switch (e.type) {
    case 'cardCreated':
      return `Added "${e.card}"`;
    case 'cardRenamed':
      return `Renamed "${e.to}"`;
    case 'cardMoved':
      return `Moved "${e.card}" to ${e.to}`;
    case 'cardDeleted':
      return `Deleted "${e.card}"`;
    case 'columnAdded':
      return `Added column ${e.column}`;
    case 'columnRenamed':
      return `Renamed column ${e.to}`;
    case 'columnDeleted':
      return `Deleted column ${e.column}`;
    case 'branchCreated':
      return `Created ${e.branch}`;
    case 'branchSwitched':
      return `Switched to ${e.branch}`;
    case 'branchDeleted':
      return `Deleted ${e.branch}`;
    case 'committed':
      return `Committed "${e.card}"`;
    case 'merged':
      return `Merged "${e.card}"`;
    case 'mergeConflict':
      return 'Failed: merge conflict';
    case 'mergeFinished':
      return `Finished merge${ofWhat(e)}`;
    case 'mergeAborted':
      return `Aborted merge${ofWhat(e)}`;
    case 'pushed':
      return `Pushed ${e.branch}`;
    case 'prOpened':
      return `Opened PR for "${e.card}"`;
    case 'prMerged':
      return `PR merged for "${e.card}"`;
    case 'gitBlocked':
      return `${result(e) === 'failed' ? 'Failed' : 'Blocked'}: ${e.reason}`;
  }
}

/** ` of "Card"`, or the branch, or nothing: a merge started outside the board has neither. */
function ofWhat(e: { branch: string; card: string }): string {
  const what = e.card ? `"${e.card}"` : e.branch;
  return what && ` of ${what}`;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86_400);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}
