// Board data: columns, cards, limits, the stored schema and its validation. No `vscode` import.
import { randomBytes } from 'node:crypto';

/** Git actions a column can run when a card moves into it. */
export const GIT_ACTIONS = ['none', 'start', 'review', 'merge'] as const;
export type GitAction = (typeof GIT_ACTIONS)[number];

export const LIMITS = { title: 200, description: 20_000, columnName: 50, message: 200, columns: 20, cards: 500, labels: 20, labelName: 20, cardLabels: 5 } as const;
/** The board's schema. `migrate` brings older boards up to it. */
export const SCHEMA_VERSION = 2;
/** The activity log and the merge record have a version of their own, so a board change never discards them. */
export const RECORD_VERSION = 1;

/** Label colours by name; the webview turns a name into a CSS class. */
export const LABEL_COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'grey'] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];

export interface Label {
  id: string;
  name: string;
  color: LabelColor;
}

export interface Column {
  id: string;
  name: string;
  action: GitAction;
}

export interface Card {
  id: string;
  title: string;
  description: string;
  columnId: string;
  /** Assigned the first time the card starts work, then kept even if the title changes. */
  branch: string | null;
  /** Ids of labels on the board. */
  labels: string[];
  /** A calendar date, YYYY-MM-DD. */
  due: string | null;
  /** The card's pull request on GitHub. */
  pr: string | null;
  /** Made by KanbanLight to show how the board works. */
  sample: boolean;
}

export interface BoardData {
  version: typeof SCHEMA_VERSION;
  columns: Column[];
  labels: Label[];
  cards: Card[];
}

export const ID = /^[a-z0-9]{1,16}$/;
/** Every card branch: kl/ plus lowercase words joined by single hyphens. */
export const CARD_BRANCH = /^kl\/[a-z0-9]+(-[a-z0-9]+)*$/;
/** Branches a card branch may start from and merge into, in order of preference. */
export const BASE_BRANCHES = ['main', 'master'] as const;
export const PR_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}\/pull\/\d{1,10}$/;
/** What a card has before the user adds anything to it. */
export const newCardFields = (): Pick<Card, 'labels' | 'due' | 'pr' | 'sample'> => ({ labels: [], due: null, pr: null, sample: false });

export function newId(): string {
  return randomBytes(6).toString('hex');
}

export function defaultBoard(): BoardData {
  const cols: Array<[string, GitAction]> = [
    ['Backlog', 'none'],
    ['To Do', 'none'],
    ['In Progress', 'start'],
    ['Review', 'review'],
    ['Done', 'merge'],
  ];
  return { version: SCHEMA_VERSION, columns: cols.map(([name, action]) => ({ id: newId(), name, action })), labels: [], cards: [] };
}

/** The cards that show a new user how the board works. Each title says what to do with it. */
export const SAMPLE_TITLES = ['Try me: drag to In Progress', 'Then drag me to Review', 'Then drag me to Done'] as const;

export function sampleCard(id: string, title: string, columnId: string): Card {
  return { id, title, description: '', columnId, branch: null, ...newCardFields(), sample: true };
}

/** What the page remembers about its help. Kept apart from the board and never exported. */
export interface UiState {
  /** The sample cards were removed, so they are not made again. */
  dismissed: boolean;
  stepsCollapsed: boolean;
}

/** Validates the stored page state; anything off counts as a first visit. */
export function parseUi(raw: unknown): UiState {
  const ok = isObject(raw) && hasKeys(raw, 'dismissed,stepsCollapsed') && typeof raw.dismissed === 'boolean' && typeof raw.stepsCollapsed === 'boolean';
  return ok ? { dismissed: raw.dismissed as boolean, stepsCollapsed: raw.stepsCollapsed as boolean } : { dismissed: false, stepsCollapsed: false };
}

/** True for a string that, trimmed, is 1..max characters long. */
export function isName(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max;
}

/** True for a real calendar date written YYYY-MM-DD. */
export function isDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === v; // 2026-02-30 may roll over to March.
}

/** The local calendar date of a time, YYYY-MM-DD. */
export function localDay(ms: number): string {
  const at = new Date(ms);
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

/** Whether a due date is past, or falls in the seven days starting today. A card in the last column is never overdue. */
export function dueState(due: string | null, today: string, done: boolean): { overdue: boolean; thisWeek: boolean } {
  if (!due) return { overdue: false, thisWeek: false };
  const last = new Date(`${today}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() + 6);
  return { overdue: !done && due < today, thisWeek: due >= today && due <= last.toISOString().slice(0, 10) };
}

function hasKeys(o: Record<string, unknown>, keys: string): boolean {
  return Object.keys(o).sort().join(',') === keys;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Brings an older board up to SCHEMA_VERSION without changing `raw`. Checks nothing else: the result still
 * goes through `parseBoard`. `newer` is true for a board this version cannot know how to read.
 */
export function migrate(raw: unknown): { raw: unknown; newer: boolean } {
  if (!isObject(raw)) return { raw, newer: false };
  if (typeof raw.version === 'number' && raw.version > SCHEMA_VERSION) return { raw, newer: true };
  if (raw.version !== 1) return { raw, newer: false };
  const cards = Array.isArray(raw.cards) ? raw.cards.map((c: unknown) => (isObject(c) ? { ...c, ...newCardFields() } : c)) : raw.cards;
  return { raw: { ...raw, version: SCHEMA_VERSION, labels: [], cards }, newer: false };
}

/**
 * Validates data read back from storage or a file with the same limits as webview messages. Null if
 * anything is off, except that a card's unknown label ids and a link that is not a GitHub pull request
 * are dropped.
 */
export function parseBoard(raw: unknown): BoardData | null {
  if (!isObject(raw) || !hasKeys(raw, 'cards,columns,labels,version') || raw.version !== SCHEMA_VERSION) return null;
  const { columns, labels, cards } = raw;
  if (!Array.isArray(columns) || !Array.isArray(labels) || !Array.isArray(cards)) return null;
  if (columns.length < 1 || columns.length > LIMITS.columns || cards.length > LIMITS.cards || labels.length > LIMITS.labels) return null;
  const ids = new Set<string>();
  const freshId = (id: unknown): boolean => typeof id === 'string' && ID.test(id) && !ids.has(id) && !!ids.add(id);
  for (const c of columns) {
    if (!isObject(c) || !hasKeys(c, 'action,id,name') || !freshId(c.id)) return null;
    if (!isName(c.name, LIMITS.columnName) || !(GIT_ACTIONS as readonly unknown[]).includes(c.action)) return null;
  }
  const names = new Set<string>();
  for (const l of labels) {
    if (!isObject(l) || !hasKeys(l, 'color,id,name') || !freshId(l.id)) return null;
    if (!isName(l.name, LIMITS.labelName) || !(LABEL_COLORS as readonly unknown[]).includes(l.color)) return null;
    const name = l.name.trim().toLowerCase();
    if (names.has(name)) return null;
    names.add(name);
  }
  const colIds = new Set(columns.map((c: Column) => c.id));
  const labelIds = new Set(labels.map((l: Label) => l.id));
  const branches = new Set<string>();
  for (const c of cards) {
    if (!isObject(c) || !hasKeys(c, 'branch,columnId,description,due,id,labels,pr,sample,title') || !freshId(c.id)) return null;
    if (!isName(c.title, LIMITS.title) || typeof c.description !== 'string' || c.description.length > LIMITS.description) return null;
    if (typeof c.columnId !== 'string' || !colIds.has(c.columnId)) return null;
    if (c.branch !== null && (typeof c.branch !== 'string' || !CARD_BRANCH.test(c.branch) || branches.has(c.branch))) return null;
    if (c.branch) branches.add(c.branch);
    if (!Array.isArray(c.labels) || c.labels.length > LIMITS.cardLabels || !c.labels.every((l) => typeof l === 'string')) return null;
    if ((c.due !== null && !isDate(c.due)) || (c.pr !== null && typeof c.pr !== 'string') || typeof c.sample !== 'boolean') return null;
  }
  return {
    version: SCHEMA_VERSION,
    columns,
    labels,
    cards: cards.map((c: Card) => ({ ...c, labels: [...new Set(c.labels)].filter((l) => labelIds.has(l)), pr: c.pr && PR_URL.test(c.pr) ? c.pr : null })),
  };
}

/** The largest file Import reads. */
export const MAX_IMPORT_BYTES = 1024 * 1024;

/** A board as the text of an export file: the board only, no activity and no merge record. */
export function exportText(board: BoardData): string {
  return JSON.stringify({ app: 'kanbanlight', schema: SCHEMA_VERSION, board }, null, 2) + '\n';
}

/** The board in an export file, or why it cannot be used, in plain words. */
export function parseExport(text: string): BoardData | string {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return 'This file is not valid JSON.';
  }
  const invalid = 'This file is not a KanbanLight board, or something in it is not valid.';
  if (!isObject(file) || file.app !== 'kanbanlight') return invalid;
  const { raw, newer } = migrate(file.board);
  if (newer || (typeof file.schema === 'number' && file.schema > SCHEMA_VERSION)) return 'This file was made by a newer KanbanLight.';
  if (!hasKeys(file, 'app,board,schema') || !isObject(file.board) || file.schema !== file.board.version) return invalid;
  return parseBoard(raw) ?? invalid;
}

/** Which card a merge in progress belongs to. It counts only while Git is still merging `head`. */
export interface MergeRecord {
  version: typeof RECORD_VERSION;
  cardId: string;
  /** The column the card moves to once the merge is finished. */
  columnId: string;
  branch: string;
  head: string;
  /** Files that conflicted when the merge stopped. */
  files: string[];
}

export const MAX_FILES = 1000;

/** Validates a stored merge record. Null if anything is off. */
export function parseMerge(raw: unknown): MergeRecord | null {
  if (!isObject(raw) || !hasKeys(raw, 'branch,cardId,columnId,files,head,version') || raw.version !== RECORD_VERSION) return null;
  if (![raw.cardId, raw.columnId].every((v) => typeof v === 'string' && ID.test(v))) return null;
  if (typeof raw.branch !== 'string' || !CARD_BRANCH.test(raw.branch)) return null;
  if (typeof raw.head !== 'string' || !/^[0-9a-f]{40,64}$/.test(raw.head)) return null;
  if (!Array.isArray(raw.files) || raw.files.length > MAX_FILES || !raw.files.every((f) => typeof f === 'string')) return null;
  return raw as unknown as MergeRecord;
}

/** `base`, or `base-2`, `base-3`, ... : the first name no card in `taken` owns. */
export function uniqueBranch(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** What the board knows about Git for the open folder. Only 'repo' means Git ran and found a repository. */
export type RepoState = 'no-folder' | 'untrusted' | 'not-repo' | 'repo';

/** Why there is no current branch, as the header and Overview say it. */
export const NO_BRANCH: Record<Exclude<RepoState, 'repo'>, string> = {
  'no-folder': 'No folder open',
  untrusted: 'Folder not trusted',
  'not-repo': 'Not a Git repository',
};

/** The plain line under a column's name saying what moving a card there does in Git. */
export function actionLine(action: GitAction, repo: RepoState, base: string | null): string {
  if (action === 'none') return 'No Git action';
  if (action === 'review') return 'Review changes, then commit';
  if (action === 'merge') return `Merges into ${base ?? 'main'}`;
  if (repo === 'untrusted') return 'Needs a trusted folder';
  if (repo !== 'repo') return 'Needs a Git repository';
  return base ? 'Starts work on a branch' : 'Starts work, needs main branch';
}
