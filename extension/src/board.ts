// Board state and every change to it. The extension host owns this state and saves it in workspace
// storage; the webview only renders it and asks for changes. No `vscode` import, so the tests drive it
// directly.
import { existsSync, realpathSync } from 'node:fs';
import * as path from 'node:path';
import { ActivityData, ActivityEvent, EventFields, EventType, MERGES, ago, append, parseActivity } from './activity';
import {
  GitAccess,
  GitRunner,
  MERGING,
  Reason,
  Refusal,
  abortMerge,
  aheadBehind,
  branchExists,
  branchNameFor,
  cardBranchNames,
  cardBranches,
  changedFiles,
  commitPaths,
  conflictedFiles,
  currentBranch,
  defaultBranch,
  deleteBranch,
  finishMerge,
  gitAccess,
  githubOrigin,
  history,
  mergeBranch,
  mergeHead,
  nameFiles,
  no,
  planMerge,
  planPush,
  pushBranch,
  PushPlan,
  remoteProblem,
  repoRoot,
  startBranch,
} from './git';
import { createPr, findPr, ghProblem, parseRemote } from './github';
import {
  BoardData,
  CARD_BRANCH,
  Card,
  Column,
  GIT_ACTIONS,
  GitAction,
  ID,
  LABEL_COLORS,
  Label,
  LabelColor,
  LIMITS,
  MAX_FILES,
  MAX_IMPORT_BYTES,
  MergeRecord,
  NO_BRANCH,
  PR_URL,
  RECORD_VERSION,
  RepoState,
  SAMPLE_TITLES,
  UiState,
  actionLine,
  defaultBoard,
  dueState,
  exportText,
  isDate,
  isName,
  localDay,
  migrate,
  newCardFields,
  newId,
  parseBoard,
  parseExport,
  parseMerge,
  parseUi,
  sampleCard,
  uniqueBranch,
} from './model';
import { CardStats, CommitStats, cardStats, commitStats, parseLog } from './stats';

export interface Notice {
  kind: 'ok' | 'error';
  text: string;
  /** The card whose pull request the notice offers to open. */
  openPr?: string;
}

export interface BoardView {
  type: 'state';
  columns: Array<Column & { actionText: string }>;
  cards: CardView[];
  labels: Label[];
  currentBranch: string | null;
  /** Why currentBranch is null ('No folder open', 'Folder not trusted', 'Not a Git repository'); null when it is not. */
  noBranch: string | null;
  /** The branch cards merge into; null without one, or when Git cannot be asked. */
  base: string | null;
  /** The merge in progress, whoever started it: its card's title (null if not from the board) and how many files conflict. */
  merge: { card: string | null; conflicts: number } | null;
  review: Review | null;
  notice: Notice | null;
  /** Which action the notice is about, so the page shows the same words again when a later action says them. */
  noticeId: number;
  busy: boolean;
  section: Section;
  stepsCollapsed: boolean;
  /** Charts 5 and 6 of the Overview. */
  cardStats: CardStats;
}

/** The answer to `loadStats`: the Overview's Git charts, or why there are none. Never holds an email. */
export interface StatsMessage {
  type: 'stats';
  git: CommitStats | { error: string };
}

/** `unknown` is a card with a branch while Git cannot be asked. */
export type BranchState = 'none' | 'progress' | 'merged' | 'unknown';
/** `startBranch` is the branch starting work would use; null when the title gives none or Git cannot be asked. */
export type CardView = Card & { overdue: boolean; thisWeek: boolean; branchState: BranchState; startBranch: string | null };

export interface BranchRow {
  name: string;
  card: string | null;
  /** Commits against the default branch; null when there is none. */
  ahead: number | null;
  behind: number | null;
  subject: string;
  when: string;
  /** Not merged, and the last commit is more than STALE_DAYS old. */
  stale: boolean;
  current: boolean;
}

/** The Review panel: shown while the current branch belongs to a card in a review column. */
export interface Review {
  cardId: string;
  title: string;
  branch: string;
  /** At most MAX_FILES of the `total` changed files. */
  files: Array<{ path: string; tracked: boolean }>;
  total: number;
  /** With no changed files: how many commits the branch has that `base` lacks. Null if unknown. */
  ahead: number | null;
  base: string | null;
  /** Why Push branch and Open PR are off, in plain words; null when the button works. `link` is the card's pull request. */
  github: { push: string | null; pr: string | null; link: string | null };
}

/** The page's own pages. A stored page that no longer exists counts as Board. */
export const SECTIONS = ['board', 'overview', 'settings'] as const;
export type Section = (typeof SECTIONS)[number];

/** The panel's tab title, following the page it shows. */
export function panelTitle(section: Section): string {
  return `KanbanLight: ${section[0].toUpperCase()}${section.slice(1)}`;
}

/** The views in the Activity Bar container. */
export const VIEWS = ['branches', 'activity'] as const;
export type ViewName = (typeof VIEWS)[number];

/** What a native view is built from. Only what that view needs is read from Git. */
export interface ViewData {
  access: GitAccess;
  /** Null outside a repository, and for the Activity view, which asks Git nothing. */
  currentBranch: string | null;
  /** For the Branches view only; null for Activity and outside a repository. */
  branches: { base: string | null; rows: BranchRow[] } | null;
  events: readonly ActivityEvent[];
  now: number;
}

const STALE_DAYS = 14;
/** Conflicted files opened for the user when a merge stops; the notice names them. */
const MAX_OPENED = 10;

/** The short reason a Git action was blocked, as the activity record keeps it. */
const BLOCKED: Record<Reason, string> = {
  'not-repo': 'not a Git repository',
  'bad-name': 'no valid branch name',
  'no-base': 'no main or master branch',
  'no-branch': 'no branch',
  dirty: 'uncommitted changes',
  merging: 'merge in progress',
  'not-merging': 'no merge in progress',
  'not-merged': 'branch not merged',
  'current-branch': 'current branch',
  'not-on-base': 'not on the default branch',
  'no-files': 'no file ticked',
  'bad-path': 'file not changed',
  'other-staged': 'other files staged',
  conflict: 'merge conflict',
  markers: 'conflict markers left',
  timeout: 'git took too long',
  'git-error': 'git error',
  'no-remote': 'no GitHub remote named origin',
  'remote-changed': 'remote changed',
  'push-url': 'origin pushes to a different URL',
  'not-ahead': 'no commits to push',
  'not-pushed': 'branch not pushed',
  unreachable: 'could not reach origin',
  'no-remote-base': 'default branch not on origin',
  'gh-missing': 'gh not installed',
  'gh-signed-out': 'gh not signed in',
  'gh-error': 'gh error',
  'pr-unknown': 'pull request not confirmed',
};

export type InboundMessage =
  | { type: 'ready' }
  | { type: 'move'; cardId: string; columnId: string }
  | { type: 'addCard'; columnId: string; title: string; description: string; labels: string[]; due: string | null }
  | { type: 'editCard'; cardId: string; title: string; description: string; labels: string[]; due: string | null }
  | { type: 'addLabel'; name: string; color: LabelColor }
  | { type: 'deleteLabel'; labelId: string }
  | { type: 'deleteCard'; cardId: string }
  | { type: 'addColumn'; name: string; action: GitAction }
  | { type: 'editColumn'; columnId: string; name: string; action: GitAction }
  | { type: 'moveColumn'; columnId: string; delta: -1 | 1 }
  | { type: 'deleteColumn'; columnId: string }
  | { type: 'commit'; cardId: string; paths: string[]; message: string }
  | { type: 'openFile'; path: string }
  | { type: 'push'; cardId: string }
  | { type: 'createPr'; cardId: string }
  | { type: 'openPr'; cardId: string }
  | { type: 'removePr'; cardId: string }
  | { type: 'switchBranch'; branch: string }
  | { type: 'deleteBranch'; branch: string }
  | { type: 'finishMerge' }
  | { type: 'abortMerge' }
  | { type: 'dismissSample' }
  | { type: 'restoreSample' }
  | { type: 'steps'; collapsed: boolean }
  | { type: 'exportBoard' }
  | { type: 'importBoard' }
  | { type: 'deleteAll' }
  | { type: 'section'; section: Section }
  | { type: 'loadStats'; refresh: boolean };

type Check = (v: unknown) => boolean;
const id: Check = (v) => typeof v === 'string' && ID.test(v);
const title: Check = (v) => isName(v, LIMITS.title);
const description: Check = (v) => typeof v === 'string' && v.length <= LIMITS.description;
const name: Check = (v) => isName(v, LIMITS.columnName);
const action: Check = (v) => (GIT_ACTIONS as readonly unknown[]).includes(v);

const labelIds: Check = (v) => Array.isArray(v) && v.length <= LIMITS.cardLabels && v.every(id);
const due: Check = (v) => v === null || isDate(v);
const labelName: Check = (v) => isName(v, LIMITS.labelName) && !/\p{Cc}/u.test(v);
const color: Check = (v) => (LABEL_COLORS as readonly unknown[]).includes(v);

/** Only the shape: Board accepts a path only when a fresh `git status` lists it. */
const filePath: Check = (v) => typeof v === 'string' && v.length > 0 && v.length <= 4096 && !v.includes('\0');
const filePaths: Check = (v) => Array.isArray(v) && v.length <= MAX_FILES && v.every(filePath);
const message: Check = (v) => isName(v, LIMITS.message) && !/\p{Cc}/u.test(v); // One line, no control characters.

const cardBranch: Check = (v) => typeof v === 'string' && v.length <= 250 && CARD_BRANCH.test(v);

/** The fields each message type must have, exactly; any other field rejects the message. */
const SHAPES: Record<InboundMessage['type'], Record<string, Check>> = {
  ready: {},
  move: { cardId: id, columnId: id },
  addCard: { columnId: id, title, description, labels: labelIds, due },
  editCard: { cardId: id, title, description, labels: labelIds, due },
  addLabel: { name: labelName, color },
  deleteLabel: { labelId: id },
  deleteCard: { cardId: id },
  addColumn: { name, action },
  editColumn: { columnId: id, name, action },
  moveColumn: { columnId: id, delta: (v) => v === -1 || v === 1 },
  deleteColumn: { columnId: id },
  commit: { cardId: id, paths: filePaths, message },
  openFile: { path: filePath },
  push: { cardId: id },
  createPr: { cardId: id },
  openPr: { cardId: id },
  removePr: { cardId: id },
  switchBranch: { branch: cardBranch },
  deleteBranch: { branch: cardBranch },
  finishMerge: {},
  abortMerge: {},
  dismissSample: {},
  restoreSample: {},
  steps: { collapsed: (v) => typeof v === 'boolean' },
  exportBoard: {},
  importBoard: {},
  deleteAll: {},
  section: { section: (v) => (SECTIONS as readonly unknown[]).includes(v) },
  loadStats: { refresh: (v) => typeof v === 'boolean' },
};

/** Accepts only the message shapes above, within LIMITS. Anything else returns null. */
export function parseMessage(raw: unknown): InboundMessage | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.type !== 'string' || !Object.hasOwn(SHAPES, m.type)) return null;
  const shape = SHAPES[m.type as InboundMessage['type']];
  if (Object.keys(m).length !== Object.keys(shape).length + 1) return null;
  for (const [k, check] of Object.entries(shape)) {
    if (!Object.hasOwn(m, k) || !check(m[k])) return null;
  }
  return { ...m } as InboundMessage;
}

/** An open editor document, as the extension host reports it. */
export interface OpenDoc {
  /** File-system path; null for documents that are not files (untitled, settings, output). */
  fsPath: string | null;
  isDirty: boolean;
}

/**
 * Paths, relative to `root`, of open documents inside `root` with unsaved changes. Pure: paths are
 * compared as given, so callers resolve symlinks first. Reads only `isDirty`, which VS Code sets
 * whatever the auto save setting is, so the result never assumes auto save has already run.
 */
export function unsavedInRepo(docs: readonly OpenDoc[], root: string): string[] {
  const out = new Set<string>();
  for (const d of docs) {
    if (!d.isDirty || !d.fsPath) continue;
    const rel = path.relative(root, d.fsPath);
    if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
    out.add(rel.split(path.sep).join('/'));
  }
  return [...out].sort();
}

/** The notice text naming unsaved files. */
export function unsavedMessage(files: readonly string[]): string {
  return `Save or close these files first: ${nameFiles(files)}. Nothing was changed.`;
}

function real(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return p; // A file not yet on disk keeps its path as given.
  }
}

/** Workspace storage, as `vscode.ExtensionContext.workspaceState` provides it. */
export interface Store {
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
  keys(): readonly string[];
}

/** Every key KanbanLight stores starts with this. */
const KEY_PREFIX = 'kanbanlight.';

export const STORE_KEY = 'kanbanlight.board';
export const UNREADABLE_KEY = 'kanbanlight.board.unreadable';
export const ACTIVITY_KEY = 'kanbanlight.activity';
export const ACTIVITY_UNREADABLE_KEY = 'kanbanlight.activity.unreadable';
/** The card a merge in progress belongs to, so the banner survives a window reload. */
export const MERGE_KEY = 'kanbanlight.merge';
export const SECTION_KEY = 'kanbanlight.section';
export const UI_KEY = 'kanbanlight.ui';

export interface BoardDeps {
  gitPath: string;
  dir: string | null;
  store: Store;
  /** Whether the workspace is trusted, asked fresh before every Git command. Absent means not trusted. */
  trusted?: () => boolean;
  /** Open documents; asked fresh before every Git action. */
  openDocs?: () => readonly OpenDoc[];
  /** Asks the user to confirm with a button named `button`; resolves true to go ahead. */
  confirm?: (text: string, button: string) => Promise<boolean>;
  /**
   * Shows a changed file: a diff against HEAD, the file itself when HEAD has none, HEAD's copy when it
   * was deleted, or a conflicted file to edit.
   */
  openFile?: (fsPath: string, how: 'diff' | 'file' | 'deleted' | 'conflict') => Promise<void>;
  /** Opens a pull request in the browser. Called only with a link that matches PR_URL. */
  openUrl?: (url: string) => Promise<void>;
  /** `owner/repo` of a remote URL, or null. `parseRemote` unless a test uses a local folder as the remote. */
  parseRemote?: (url: string) => string | null;
  /** Asks where to save `text`, suggesting `name`, and writes it there. False when the user cancelled. */
  saveFile?: (name: string, text: string) => Promise<boolean>;
  /** Asks for a file to import. Null when the user cancelled. `read` runs only once `size` is known to be fine. */
  pickFile?: () => Promise<{ size: number; read: () => Promise<Uint8Array> } | null>;
  /** Tells the user something at once, outside the board's own notice, which belongs to the action still running. */
  tell?: (text: string) => void;
  /** Git's `user.email`, to tell the user's own commits apart. Used here only; never sent to the page. */
  userEmail?: () => Promise<string | null>;
  /** Milliseconds since the epoch; Date.now unless a test sets it. */
  now?: () => number;
}

function freeBranch(title: string, taken: ReadonlySet<string>): string | null {
  const base = branchNameFor(title);
  return base && uniqueBranch(base, taken);
}

const GH_CACHE_MS = 30_000;
const STATS_CACHE_MS = 60_000;
export const BUSY = 'Another KanbanLight action is running';

/** "1 card", "2 cards". */
function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

const contents = (d: BoardData): string => [count(d.columns.length, 'column'), count(d.cards.length, 'card'), count(d.labels.length, 'label')].join(', ');

export class Board {
  notice: Notice | null = null;
  busy = false;
  /** How many actions have started. */
  private actions = 0;
  /** Set when an event was recorded during the current change, so it is saved even if the board was not. */
  private logged = false;
  /** Whether Git was merging at the last refresh; null when Git has not been asked or may not run. */
  private merging: boolean | null = null;
  /** The last answer about `gh`, or the question still running, so refreshes share one. */
  private ghAsked: { at: number; problem: Promise<Refusal | null> } | null = null;
  /** The last answer for the Git charts, or the read still running (`at` is null), which later requests share. */
  private statsAsked: { at: number | null; git: Promise<StatsMessage['git']> } | null = null;

  private constructor(
    private readonly deps: BoardDeps,
    public data: BoardData,
    public activity: ActivityData,
  ) {
    this.git = { path: deps.gitPath, trusted: () => deps.trusted?.() ?? false };
    this.ui = parseUi(deps.store.get(UI_KEY));
    if (deps.store.get(UI_KEY) === undefined) this.ui.stepsCollapsed = this.hasMerged(); // A board from before the steps existed.
  }

  private readonly git: GitRunner;
  private ui: UiState;
  private readonly listeners = new Set<() => void>();

  /** Calls `listener` after every message and refresh. Returns what stops it. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Tells every listener to read the board again, such as after Git changed outside it. */
  refresh(): void {
    for (const l of [...this.listeners]) l();
  }

  /**
   * Reads the saved board, or seeds the default one on first run, with the sample cards in To Do. Saved data that fails validation is
   * copied to UNREADABLE_KEY, never silently dropped, and a new board is started. Activity that fails
   * validation is copied to ACTIVITY_UNREADABLE_KEY in the same way, without touching the board.
   */
  static async load(deps: BoardDeps): Promise<Board> {
    const rawActivity: unknown = deps.store.get(ACTIVITY_KEY);
    const activity = parseActivity(structuredClone(rawActivity));
    if (!activity && rawActivity !== undefined) await deps.store.update(ACTIVITY_UNREADABLE_KEY, rawActivity);
    const raw: unknown = deps.store.get(STORE_KEY);
    const { raw: current, newer } = migrate(structuredClone(raw));
    const saved = parseBoard(current);
    const board = new Board(deps, saved ?? defaultBoard(), activity ?? { version: RECORD_VERSION, events: [] });
    if (!saved) {
      if (raw === undefined && !board.ui.dismissed) board.addSamples(board.data.columns[1]);
      if (raw !== undefined) {
        await deps.store.update(UNREADABLE_KEY, raw);
        board.notice = { kind: 'error', text: `${newer ? 'The saved board was made by a newer KanbanLight' : 'The saved board could not be read'}, so a new one was started. The old data is kept in workspace storage under ${UNREADABLE_KEY}.` };
      }
      await deps.store.update(STORE_KEY, board.data);
    }
    return board;
  }

  async view(): Promise<BoardView> {
    const { dir } = this.deps;
    const access = gitAccess(dir, this.git.trusted());
    // No Git command of any kind, not even reading the branch, unless access is 'ok'.
    const branch = dir && access === 'ok' ? await currentBranch(this.git, dir) : null;
    const repo: RepoState = access !== 'ok' ? access : branch === null ? 'not-repo' : 'repo';
    const base = dir && repo === 'repo' ? await defaultBranch(this.git, dir) : null;
    // Read from Git every time, so a merge survives a reload and one started in a terminal shows too.
    const head = dir && repo === 'repo' ? await mergeHead(this.git, dir) : null;
    this.merging = repo === 'untrusted' ? null : head !== null;
    const merge = dir && head ? { card: this.mergeCard(head)?.title ?? null, conflicts: (await conflictedFiles(this.git, dir))?.length ?? 0 } : null;
    const review = dir && branch && !head ? await this.review(dir, branch, base) : null;
    const now = this.now();
    const existing = dir && repo === 'repo' ? await cardBranchNames(this.git, dir) : null;
    const states = await this.branchStates(dir, existing, base);
    const taken = existing && this.takenBranches(existing);
    const startBranch = (c: Card): string | null => c.branch ?? (taken && freeBranch(c.title, taken));
    const today = localDay(now);
    const last = this.data.columns.at(-1)?.id;
    return {
      type: 'state',
      columns: this.data.columns.map((c) => ({ ...c, actionText: actionLine(c.action, repo, base) })),
      cards: this.data.cards.map((c) => ({ ...c, labels: [...c.labels], branchState: states.get(c.id) ?? 'none', startBranch: existing && startBranch(c), ...dueState(c.due, today, c.columnId === last) })),
      labels: this.data.labels.map((l) => ({ ...l })),
      currentBranch: branch,
      noBranch: repo === 'repo' ? null : NO_BRANCH[repo],
      base,
      merge,
      review,
      notice: this.notice,
      noticeId: this.actions,
      busy: this.busy,
      section: this.section(),
      stepsCollapsed: this.ui.stepsCollapsed,
      cardStats: cardStats(this.activity.events, this.data.columns, now),
    };
  }

  private section(): Section {
    const stored = this.deps.store.get(SECTION_KEY);
    return (SECTIONS as readonly unknown[]).includes(stored) ? (stored as Section) : 'board';
  }

  /** The Overview's Git charts. Not an action: it changes nothing and runs beside one. `refresh` skips the kept answer. */
  async stats(refresh: boolean): Promise<StatsMessage> {
    const { dir } = this.deps;
    const access = gitAccess(dir, this.git.trusted());
    if (!dir || access === 'no-folder') return { type: 'stats', git: { error: 'Open a folder to see Git charts.' } };
    if (access === 'untrusted') return { type: 'stats', git: { error: 'Git charts need a trusted folder.' } };
    const kept = this.statsAsked;
    if (!kept || (kept.at !== null && (refresh || this.now() - kept.at >= STATS_CACHE_MS))) {
      const asked: NonNullable<typeof kept> = { at: null, git: this.readStats(dir) };
      this.statsAsked = asked;
      void asked.git.then(() => (asked.at = this.now()));
    }
    return { type: 'stats', git: await this.statsAsked!.git };
  }

  /** Never rejects. What Git printed is never shown: on a failure it could hold author emails. */
  private async readStats(dir: string): Promise<StatsMessage['git']> {
    const unread = { error: 'Git could not read the history.' };
    try {
      if ((await currentBranch(this.git, dir)) === null) return { error: 'This folder is not a Git repository.' };
      const base = await defaultBranch(this.git, dir);
      if (!base) return { error: 'No main or master branch to read' };
      const [log, email] = await Promise.all([history(this.git, dir, base), this.deps.userEmail?.().catch(() => null)]);
      if (log.timedOut) return { error: 'Git took too long to read the history.' };
      return log.code === 0 ? commitStats(parseLog(log.stdout), email ?? null, this.now()) : unread;
    } catch {
      return unread; // Such as trust taken back meanwhile.
    }
  }

  /** What one native view shows. Only Branches runs Git. */
  async viewData(view: ViewName): Promise<ViewData> {
    const { dir } = this.deps;
    const access = gitAccess(dir, this.git.trusted());
    const current = dir && access === 'ok' && view === 'branches' ? await currentBranch(this.git, dir) : null;
    const base = dir && current !== null ? await defaultBranch(this.git, dir) : null;
    const now = this.now();
    const branches = dir && current !== null ? { base, rows: await this.branchRows(dir, current, base, now) } : null;
    return { access, currentBranch: current, branches, events: this.activity.events, now };
  }

  /**
   * Each card's branch state. Merged needs all of: the branch exists, the card is in a column that merges,
   * and the branch has nothing the default branch lacks. `existing` is null when Git cannot be asked.
   */
  private async branchStates(dir: string | null, existing: ReadonlySet<string> | null, base: string | null): Promise<Map<string, BranchState>> {
    const states = new Map<string, BranchState>();
    for (const c of this.data.cards) {
      if (!c.branch || (existing && !existing.has(c.branch))) continue;
      let state: BranchState = existing ? 'progress' : 'unknown';
      if (dir && existing && base && this.data.columns.find((x) => x.id === c.columnId)?.action === 'merge') {
        if ((await aheadBehind(this.git, dir, base, c.branch))?.ahead === 0) state = 'merged';
      }
      states.set(c.id, state);
    }
    return states;
  }

  private async branchRows(dir: string, current: string | null, base: string | null, now: number): Promise<BranchRow[]> {
    const rows: BranchRow[] = [];
    for (const b of await cardBranches(this.git, dir)) {
      const count = base ? await aheadBehind(this.git, dir, base, b.name) : null;
      rows.push({
        name: b.name,
        card: this.data.cards.find((c) => c.branch === b.name)?.title ?? null,
        ahead: count?.ahead ?? null,
        behind: count?.behind ?? null,
        subject: b.subject,
        when: ago(b.at, now),
        stale: !!count && count.ahead > 0 && now - b.at > STALE_DAYS * 86_400_000,
        current: b.name === current,
      });
    }
    return rows;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** Records one event; it is saved with the change that made it. */
  private log<T extends EventType>(type: T, fields: EventFields<T>): void {
    // The first merge means the steps are understood. Later ones leave them as the user set them.
    if (MERGES.includes(type) && !this.hasMerged()) this.ui.stepsCollapsed = true;
    append(this.activity.events, { at: this.now(), type, ...fields } as ActivityEvent);
    this.logged = true;
  }

  private colName(id: string): string {
    return this.data.columns.find((c) => c.id === id)?.name ?? '';
  }

  /** Applies one validated message, whoever sent it, then tells the listeners. One action runs at a time. */
  async handle(msg: InboundMessage): Promise<void> {
    try {
      await this.run(msg);
    } finally {
      this.refresh();
    }
  }

  /** Applies a message and saves. While another action runs, a second one is refused, never queued. */
  private async run(msg: InboundMessage): Promise<void> {
    // The section is a page setting, not a board change, so it is saved even while a change runs.
    if (msg.type === 'section') return void (await this.deps.store.update(SECTION_KEY, msg.section));
    if (msg.type === 'steps') {
      this.ui.stepsCollapsed = msg.collapsed;
      return this.saveUi();
    }
    if (msg.type === 'ready' || msg.type === 'loadStats') return; // The panel answers loadStats itself, through `stats`.
    if (this.busy) return this.deps.tell?.(BUSY);
    this.busy = true;
    this.actions++;
    this.logged = false;
    try {
      this.notice = null;
      if (await this.apply(msg)) await this.deps.store.update(STORE_KEY, this.data);
      if (this.logged) {
        await this.deps.store.update(ACTIVITY_KEY, this.activity);
        await this.saveUi();
      }
    } finally {
      this.busy = false;
    }
  }

  private hasMerged(): boolean {
    return this.activity.events.some((e) => MERGES.includes(e.type));
  }

  private async saveUi(): Promise<void> {
    await this.deps.store.update(UI_KEY, this.ui);
  }

  /** Returns true when the board changed and needs saving. */
  private async apply(m: Exclude<InboundMessage, { type: 'ready' | 'section' | 'steps' | 'loadStats' }>): Promise<boolean> {
    const d = this.data;
    const card = 'cardId' in m ? d.cards.find((c) => c.id === m.cardId) : undefined;
    const col = 'columnId' in m ? d.columns.find((c) => c.id === m.columnId) : undefined;
    switch (m.type) {
      case 'move':
        return !!card && !!col && this.move(card, col);
      case 'addCard':
        if (!col) return false;
        if (d.cards.length >= LIMITS.cards) return this.fail(`A board holds at most ${LIMITS.cards} cards. Nothing was changed.`);
        d.cards.push({ id: this.freshId(), title: m.title.trim(), description: m.description, columnId: col.id, branch: null, ...newCardFields(), labels: this.knownLabels(m.labels), due: m.due });
        this.log('cardCreated', { card: m.title.trim(), column: col.name });
        return true;
      case 'editCard':
        if (!card) return false;
        if (card.title !== m.title.trim()) this.log('cardRenamed', { from: card.title, to: m.title.trim() });
        card.title = m.title.trim(); // The branch, once assigned, stays.
        card.description = m.description;
        card.labels = this.knownLabels(m.labels);
        card.due = m.due;
        card.sample = false; // Edited, so it is the user's own now and dismissing the samples keeps it.
        return true;
      case 'addLabel': {
        const name = m.name.trim();
        if (d.labels.length >= LIMITS.labels) return this.fail(`A board holds at most ${LIMITS.labels} labels. Nothing was changed.`);
        if (d.labels.some((l) => l.name.trim().toLowerCase() === name.toLowerCase())) return this.fail(`A label named "${name}" already exists. Nothing was changed.`);
        d.labels.push({ id: this.freshId(), name, color: m.color });
        return true;
      }
      case 'deleteLabel': {
        const label = d.labels.find((l) => l.id === m.labelId);
        if (!label) return false;
        const used = d.cards.filter((c) => c.labels.includes(label.id)).length;
        if (!(await this.confirm(`Delete the label "${label.name}"? It is removed from ${count(used, 'card')}. The cards are kept.`, 'Delete label'))) return false;
        d.labels.splice(d.labels.indexOf(label), 1);
        for (const c of d.cards) c.labels = c.labels.filter((l) => l !== label.id);
        return true;
      }
      case 'deleteCard': {
        if (!card) return false;
        const kept = card.branch ? `Its Git branch ${card.branch} is kept; only the card is deleted.` : 'It has no Git branch.';
        if (!(await this.confirm(`Delete the card "${card.title}"? ${kept}`, 'Delete'))) return false;
        d.cards.splice(d.cards.indexOf(card), 1);
        this.log('cardDeleted', { card: card.title });
        return true;
      }
      case 'addColumn':
        if (d.columns.length >= LIMITS.columns) return this.fail(`A board holds at most ${LIMITS.columns} columns. Nothing was changed.`);
        d.columns.push({ id: this.freshId(), name: m.name.trim(), action: m.action });
        this.log('columnAdded', { column: m.name.trim() });
        return true;
      case 'editColumn':
        if (!col) return false;
        if (col.name !== m.name.trim()) this.log('columnRenamed', { from: col.name, to: m.name.trim() });
        col.name = m.name.trim();
        col.action = m.action;
        return true;
      case 'moveColumn': {
        const i = col ? d.columns.indexOf(col) : -1;
        const j = i + m.delta;
        if (i < 0 || j < 0 || j >= d.columns.length) return false;
        [d.columns[i], d.columns[j]] = [d.columns[j], d.columns[i]];
        return true;
      }
      case 'deleteColumn':
        if (!col) return false;
        if (d.columns.length === 1) return this.fail('A board needs at least one column. Nothing was changed.');
        if (d.cards.some((c) => c.columnId === col.id)) {
          return this.fail(`Move or delete the cards in "${col.name}" first. Nothing was changed.`);
        }
        d.columns.splice(d.columns.indexOf(col), 1);
        this.log('columnDeleted', { column: col.name });
        return true;
      case 'commit':
        return !!card && this.commit(card, m.paths, m.message.trim());
      case 'openFile':
        return this.openFile(m.path);
      case 'push':
        return !!card && this.push(card);
      case 'createPr':
        return !!card && this.createPr(card);
      case 'openPr':
        return !!card && this.openPr(card);
      case 'removePr':
        if (!card?.pr) return false;
        card.pr = null; // Open PR finds it again.
        return true;
      case 'switchBranch':
        return this.switchTo(m.branch);
      case 'deleteBranch':
        return this.remove(m.branch);
      case 'finishMerge':
        return this.finish();
      case 'abortMerge':
        return this.abort();
      case 'dismissSample':
        return this.dismissSample();
      case 'restoreSample':
        return this.restoreSample();
      case 'exportBoard':
        return this.exportBoard();
      case 'importBoard':
        return this.importBoard();
      case 'deleteAll':
        return this.deleteAll();
    }
  }

  /** Adds the sample cards whose titles are not on the board yet, as far as the card limit allows. Returns how many. */
  private addSamples(col: Column): number {
    const { cards } = this.data;
    const titles = SAMPLE_TITLES.filter((t) => !cards.some((c) => c.title === t)).slice(0, LIMITS.cards - cards.length);
    for (const t of titles) cards.push(sampleCard(this.freshId(), t, col.id));
    return titles.length;
  }

  private restoreSample(): boolean {
    const col = this.data.columns[0];
    const added = this.addSamples(col);
    if (added > 0) this.notice = { kind: 'ok', text: `Added ${count(added, 'sample card')}` };
    else if (this.data.cards.length >= LIMITS.cards) this.fail(`A board holds at most ${LIMITS.cards} cards. Nothing was changed.`);
    else this.notice = { kind: 'ok', text: 'All sample cards are already on the board' };
    return added > 0;
  }

  /** Removes the sample cards that have no branch. The others stay as normal cards. Runs no Git. */
  private async dismissSample(): Promise<boolean> {
    for (const c of this.data.cards.filter((x) => x.sample && !x.branch)) this.log('cardDeleted', { card: c.title });
    this.data.cards = this.data.cards.filter((c) => !c.sample || c.branch);
    for (const c of this.data.cards) c.sample = false;
    this.ui.dismissed = true;
    await this.saveUi();
    return true;
  }

  private async exportBoard(): Promise<false> {
    const day = localDay(this.now());
    const text = exportText(this.data);
    try {
      if (!(await this.deps.saveFile?.(`kanbanlight-board-${day}.json`, text))) return false;
    } catch {
      return this.fail('The board could not be saved to that file.');
    }
    const large = Buffer.byteLength(text) > MAX_IMPORT_BYTES ? ' The file is larger than 1 MB, so Import board will not accept it.' : '';
    this.notice = { kind: 'ok', text: `Exported the board (${contents(this.data)}).${large}` };
    return false;
  }

  /**
   * Refuses to replace or delete the board during a merge, whose card would be lost. Runs no Git: it goes
   * by the last refresh, or by the stored record when Git could not be asked.
   */
  private midMerge(): boolean {
    if (!(this.merging ?? parseMerge(this.deps.store.get(MERGE_KEY)) !== null)) return false;
    this.fail('Finish or abort the merge first. Nothing was changed.');
    return true;
  }

  private async importBoard(): Promise<boolean> {
    if (this.midMerge()) return false;
    const tooLarge = 'This file is larger than 1 MB. Nothing was changed.';
    let text: string;
    try {
      const file = await this.deps.pickFile?.();
      if (!file) return false;
      if (file.size > MAX_IMPORT_BYTES) return this.fail(tooLarge);
      const bytes = await file.read();
      if (bytes.byteLength > MAX_IMPORT_BYTES) return this.fail(tooLarge); // It grew since its size was read.
      text = new TextDecoder().decode(bytes);
    } catch {
      return this.fail('This file could not be read. Nothing was changed.');
    }
    const next = parseExport(text);
    if (typeof next === 'string') return this.fail(`${next} Nothing was changed.`);
    const question = `Replace the current board (${count(this.data.cards.length, 'card')}) with the imported one (${count(next.cards.length, 'card')})? This cannot be undone.`;
    if (!(await this.confirm(`${question}\n\nCurrent board: ${contents(this.data)}.\nImported board: ${contents(next)}.`, 'Replace'))) return false;
    if (this.midMerge()) return false; // One may have started while the question was open.
    this.data = next;
    this.notice = { kind: 'ok', text: `Imported a board with ${contents(next)}.` };
    return true;
  }

  /** Forgets everything KanbanLight stored for this workspace and starts an empty board. Runs no Git. */
  private async deleteAll(): Promise<boolean> {
    if (this.midMerge()) return false;
    const what = `the board (${contents(this.data)}), the activity log, the merge record and every other KanbanLight setting for this workspace`;
    if (!(await this.confirm(`Delete all KanbanLight data? This deletes ${what}. Your Git branches and files are not touched. This cannot be undone.`, 'Delete all data'))) return false;
    if (this.midMerge()) return false;
    for (const key of this.deps.store.keys().filter((k) => k.startsWith(KEY_PREFIX))) await this.deps.store.update(key, undefined);
    this.data = defaultBoard();
    this.activity = { version: RECORD_VERSION, events: [] };
    this.ui = { dismissed: true, stepsCollapsed: false }; // Asked for an empty board, so no sample cards.
    await this.saveUi();
    this.notice = { kind: 'ok', text: 'All KanbanLight data for this workspace was deleted.' };
    return true; // Saves the new board.
  }

  private fail(text: string): false {
    this.notice = { kind: 'error', text };
    return false;
  }

  private confirm(text: string, button: string): Promise<boolean> {
    return (this.deps.confirm ?? (async () => false))(text, button);
  }

  private knownLabels(ids: readonly string[]): string[] {
    return [...new Set(ids)].filter((id) => this.data.labels.some((l) => l.id === id));
  }

  private freshId(): string {
    const taken = new Set([...this.data.columns, ...this.data.cards, ...this.data.labels].map((x) => x.id));
    let id = newId();
    while (taken.has(id)) id = newId();
    return id;
  }

  /**
   * The card's stored branch, or (first start) `branchNameFor(title)` with -2, -3... if another card owns
   * that name or it already exists as a branch in the repo, so a card never takes over a branch it did not make.
   */
  async branchFor(card: Card): Promise<string | null> {
    if (card.branch) return card.branch;
    const { dir } = this.deps;
    return freeBranch(card.title, this.takenBranches(dir ? await cardBranchNames(this.git, dir) : new Set()));
  }

  /** Branch names a card without a branch cannot get: those in the repo and those other cards own. */
  private takenBranches(existing: ReadonlySet<string>): Set<string> {
    return new Set([...existing, ...this.data.cards.flatMap((c) => (c.branch ? [c.branch] : []))]);
  }

  private place(card: Card, col: Column): void {
    this.log('cardMoved', { card: card.title, from: this.colName(card.columnId), to: col.name });
    this.data.cards.splice(this.data.cards.indexOf(card), 1);
    this.data.cards.push(card);
    card.columnId = col.id;
  }

  /** Reports and records a Git action that did not run or did not succeed. `card` is '' for a merge with no card. */
  private blocked(card: string, reason: string, text: string): false {
    this.log('gitBlocked', { card, reason });
    return this.fail(text);
  }

  private refused(card: string, r: Refusal): false {
    return this.blocked(card, BLOCKED[r.reason], r.message);
  }

  /**
   * The checks every Git action starts with: folder open, trusted, a repository, no merge in progress
   * (unless the action is about that merge) and no unsaved files inside the repo. Returns the repo's top
   * level, or null after reporting the block.
   */
  private async ready(card: string, duringMerge = false): Promise<string | null> {
    const { dir } = this.deps;
    const block = (reason: string, text: string): null => (this.blocked(card, reason, text), null);
    const access = gitAccess(dir, this.git.trusted());
    if (!dir || access === 'no-folder') return block('no folder open', 'Open a folder first. Nothing was changed.');
    if (access === 'untrusted') return block('folder not trusted', 'Trust this folder to let KanbanLight run Git. Nothing was changed.');
    const root = await repoRoot(this.git, dir);
    if (!root) return block(BLOCKED['not-repo'], 'This folder is not a Git repository. Nothing was changed.');
    if (!duringMerge && (await mergeHead(this.git, root))) return block(BLOCKED.merging, MERGING.message);
    const docs = (this.deps.openDocs?.() ?? []).map((d) => ({ ...d, fsPath: d.fsPath && real(d.fsPath) }));
    const unsaved = unsavedInRepo(docs, real(root));
    if (unsaved.length > 0) return block('unsaved files', unsavedMessage(unsaved));
    return root;
  }

  /** Moves a card, running the column's Git action first. The card moves only if that succeeded. */
  private async move(card: Card, col: Column): Promise<boolean> {
    if (card.columnId === col.id) return false;
    if (col.action === 'start') return this.start(card, col);
    if (col.action === 'review' && !(await this.onOwnBranch(card))) return false;
    // A card with a pull request is merged on GitHub, never here.
    if (col.action === 'merge') return card.pr ? this.followPr(card, col, card.pr) : this.merge(card, col);
    this.place(card, col);
    return true;
  }

  /** Checks out the card's branch (new from the default branch, or its existing one), then stores it on the card. */
  private async start(card: Card, col: Column): Promise<boolean> {
    const root = await this.ready(card.title);
    if (!root) return false;
    const r = await startBranch(this.git, root, await this.branchFor(card));
    if (!r.ok) return this.refused(card.title, r);
    card.branch = r.branch;
    this.log(r.created ? 'branchCreated' : 'branchSwitched', { branch: r.branch, card: card.title });
    this.place(card, col);
    this.notice = { kind: 'ok', text: `${r.created ? 'Created and switched to' : 'Switched to existing branch'} ${r.branch}.` };
    return true;
  }

  private cardOf(branch: string): Card | undefined {
    return this.data.cards.find((c) => c.branch === branch);
  }

  /** The Branches view's Switch: the same checks as starting work, and only to a branch that exists. */
  private async switchTo(branch: string): Promise<boolean> {
    const card = this.cardOf(branch)?.title ?? '';
    const root = await this.ready(card);
    if (!root) return false;
    // startBranch would create a missing branch.
    if (!(await branchExists(this.git, root, branch))) return this.blocked(card, BLOCKED['no-branch'], `The branch ${branch} no longer exists. Nothing was changed.`);
    const r = await startBranch(this.git, root, branch);
    if (!r.ok) return this.refused(card, r);
    this.log('branchSwitched', { branch, card });
    this.notice = { kind: 'ok', text: `Switched to existing branch ${branch}.` };
    return false;
  }

  /** The Branches view's Delete. A card that used the branch stays, without it. */
  private async remove(branch: string): Promise<boolean> {
    const card = this.cardOf(branch);
    const title = card?.title ?? '';
    const root = await this.ready(title);
    if (!root) return false;
    const base = await defaultBranch(this.git, root);
    // Ask only when the delete can go ahead; deleteBranch checks all of this again afterwards.
    if (base && (await currentBranch(this.git, root)) === base) {
      const kept = card ? ` The card "${title}" is kept.` : '';
      if (!(await this.confirm(`Delete the branch ${branch}?${kept}`, 'Delete'))) return false;
      if (!(await this.ready(title))) return false;
    }
    const r = await deleteBranch(this.git, root, branch);
    if (!r.ok) return this.refused(title, r);
    this.log('branchDeleted', { branch, card: title });
    this.notice = { kind: 'ok', text: `Deleted ${branch}.` };
    if (!card) return false;
    card.branch = null;
    return true;
  }

  /** Whether the card's own branch is checked out; reports the block when it is not. Returns the repo's top level. */
  private async onOwnBranch(card: Card): Promise<string | null> {
    const root = await this.ready(card.title);
    if (!root || (card.branch && (await currentBranch(this.git, root)) === card.branch)) return root;
    const start = this.data.columns.find((c) => c.action === 'start')?.name ?? 'a column that starts work';
    const text = card.branch ? `Switch to ${card.branch} first (move the card to ${start}).` : `This card has no branch yet. Move it to ${start} first.`;
    this.blocked(card.title, "card's branch not checked out", `${text} Nothing was changed.`);
    return null;
  }

  /** What the Review panel shows, or null when the current branch's card is not in a review column. */
  private async review(dir: string, branch: string, base: string | null): Promise<Review | null> {
    const card = this.data.cards.find((c) => c.branch === branch);
    if (!card || this.data.columns.find((c) => c.id === card.columnId)?.action !== 'review') return null;
    const files = new Map<string, boolean>();
    // A file can be listed twice (deletion staged, then created again); tracked wins.
    for (const f of (await changedFiles(this.git, dir)) ?? []) files.set(f.path, files.get(f.path) || f.index !== '?');
    const ahead = files.size === 0 && base ? ((await aheadBehind(this.git, dir, base, branch))?.ahead ?? null) : null;
    const shown = [...files].slice(0, MAX_FILES).map(([path, tracked]) => ({ path, tracked }));
    return { cardId: card.id, title: card.title, branch, files: shown, total: files.size, ahead, base, github: await this.github(dir, card, branch) };
  }

  private plan(dir: string, branch: string): Promise<PushPlan | Refusal> {
    return planPush(this.git, dir, branch, this.deps.parseRemote ?? parseRemote);
  }

  /** What the Review panel's GitHub buttons can do. */
  private async github(dir: string, card: Card, branch: string): Promise<Review['github']> {
    const plan = await this.plan(dir, branch);
    const pr = card.pr ? null : await this.prProblem(dir, plan);
    return { push: plan.ok ? null : plan.message, pr: pr?.message ?? null, link: card.pr };
  }

  /** Why no pull request can be opened, or null. Asks `gh` last, since that can be slow, and at most every 30 seconds. */
  private async prProblem(dir: string, plan: PushPlan | Refusal): Promise<Refusal | null> {
    if (!plan.ok) return plan;
    if (plan.unpushed !== 0) return no('not-pushed', 'Push the branch first');
    return this.ghState(dir);
  }

  private ghState(dir: string): Promise<Refusal | null> {
    const now = this.now();
    if (!this.ghAsked || now - this.ghAsked.at >= GH_CACHE_MS) this.ghAsked = { at: now, problem: ghProblem(this.git, dir) };
    return this.ghAsked.problem;
  }

  /** The checks Commit, Push and Open PR start with: a review column, and the card's own branch checked out. */
  private async inReview(card: Card): Promise<{ root: string; branch: string } | null> {
    if (this.data.columns.find((c) => c.id === card.columnId)?.action !== 'review') {
      this.fail('Move the card to a review column first. Nothing was changed.');
      return null;
    }
    const root = await this.onOwnBranch(card);
    return root && card.branch ? { root, branch: card.branch } : null;
  }

  /** Runs the checks again after a question: the repository, or where `origin` points, may have changed meanwhile. */
  private async stillAt(card: Card, before: PushPlan): Promise<PushPlan | null> {
    const at = await this.inReview(card);
    if (!at) return null;
    const plan = await this.plan(at.root, at.branch);
    if (plan.ok && plan.url === before.url && plan.slug === before.slug) return plan;
    this.refused(card.title, plan.ok ? no('remote-changed', 'The remote origin changed while the question was open. Nothing was changed.') : plan);
    return null;
  }

  /** Pushes the card's branch to GitHub after the user confirms where it goes. */
  private async push(card: Card): Promise<boolean> {
    const at = await this.inReview(card);
    if (!at) return false;
    const plan = await this.plan(at.root, at.branch);
    if (!plan.ok) return this.refused(card.title, plan);
    const question = `Push ${at.branch} to GitHub?\n\nRemote: ${plan.url}\nBranch: ${at.branch}\nBase: ${plan.base}\n\nForce push is never used.`;
    if (!(await this.confirm(question, 'Push'))) return false;
    if (!(await this.stillAt(card, plan))) return false;
    const r = await pushBranch(this.git, at.root, at.branch);
    if (!r.ok) return this.refused(card.title, r);
    this.log('pushed', { branch: at.branch, card: card.title });
    this.notice = { kind: 'ok', text: `Pushed ${at.branch} to ${plan.url}.` };
    return false;
  }

  /** Links the pull request the branch already has, or creates one after the user confirms. */
  private async createPr(card: Card): Promise<boolean> {
    if (card.pr) return this.fail('This card already has a pull request. Nothing was changed.');
    const at = await this.inReview(card);
    if (!at) return false;
    const { root, branch } = at;
    const plan = await this.plan(root, branch);
    if (!plan.ok) return this.refused(card.title, plan);
    // Origin is asked before gh. A branch already known to be unpushed needs no network to say so.
    const away = plan.unpushed === 0 ? await remoteProblem(this.git, root, branch, plan.base) : null;
    const problem = away ?? (await this.prProblem(root, plan));
    if (problem) return this.refused(card.title, problem);
    const found = await findPr(this.git, root, plan.slug, branch);
    if (!found.ok) return this.refused(card.title, found);
    if (found.pr) {
      card.pr = found.pr.url;
      this.notice = { kind: 'ok', text: `${branch} already has a pull request (${found.pr.state.toLowerCase()}). It is now linked to the card.` };
      return true;
    }
    const line = card.title.replace(/\s+/g, ' '); // A line break in the title must not add a line to the question.
    const shown = line.length > 100 ? `${line.slice(0, 100)}…` : line;
    const question = `Open a pull request on GitHub?\n\nRemote: ${plan.url}\nTitle: ${shown}\nFrom: ${branch}\nInto: ${plan.base}`;
    if (!(await this.confirm(question, 'Open PR'))) return false;
    const again = await this.stillAt(card, plan);
    if (!again) return false;
    const changed = (await this.prProblem(root, again)) ?? (await remoteProblem(this.git, root, branch, again.base));
    if (changed) return this.refused(card.title, changed);
    const r = await createPr(this.git, root, { slug: again.slug, base: again.base, branch, title: card.title, body: card.description });
    if (!r.ok) return this.refused(card.title, r);
    card.pr = r.url;
    this.log('prOpened', { branch, card: card.title });
    this.notice = { kind: 'ok', text: `Opened a pull request for ${branch}.` };
    return true;
  }

  /** A card with a pull request reaches a merge column only once GitHub says it is merged. Changes nothing in Git. */
  private async followPr(card: Card, col: Column, link: string): Promise<boolean> {
    const root = await this.ready(card.title);
    if (!root) return false;
    const origin = await githubOrigin(this.git, root, this.deps.parseRemote ?? parseRemote);
    if (!origin.ok) return this.refused(card.title, origin);
    const problem = await this.ghState(root);
    if (problem) return this.refused(card.title, problem);
    if (!card.branch) return this.blocked(card.title, BLOCKED['no-branch'], 'This card has no branch, so its pull request cannot be checked. Nothing was changed.');
    const found = await findPr(this.git, root, origin.slug, card.branch);
    if (!found.ok) return this.refused(card.title, found);
    if (found.pr?.url !== link) return this.blocked(card.title, 'pull request link does not match', "The saved pull request link does not match this branch's pull request");
    switch (found.pr.state) {
      case 'MERGED':
        this.log('prMerged', { branch: card.branch, card: card.title });
        this.place(card, col);
        this.notice = { kind: 'ok', text: `PR merged on GitHub. Run git pull on ${(await defaultBranch(this.git, root)) ?? 'main'} to update.` };
        return true;
      case 'OPEN':
        this.blocked(card.title, 'pull request still open', 'The pull request is still open on GitHub');
        this.notice = { kind: 'error', text: 'The pull request is still open on GitHub', openPr: card.id };
        return false;
      case 'CLOSED':
        return this.blocked(card.title, 'pull request closed', 'The pull request was closed without being merged.');
      default:
        return this.blocked(card.title, BLOCKED['gh-error'], 'gh gave an answer that could not be read. Nothing was changed.');
    }
  }

  /** Opens the card's pull request in the browser. Runs no Git. */
  private async openPr(card: Card): Promise<boolean> {
    if (!card.pr || !PR_URL.test(card.pr)) return this.fail('This card has no pull request.');
    try {
      await this.deps.openUrl?.(card.pr);
    } catch {
      this.fail('The pull request could not be opened.');
    }
    return false;
  }

  /** Commits the ticked files to the card's branch. The board itself does not change. */
  private async commit(card: Card, paths: string[], text: string): Promise<boolean> {
    const at = await this.inReview(card);
    if (!at) return false;
    const r = await commitPaths(this.git, at.root, paths, text);
    if (!r.ok) return this.refused(card.title, r);
    this.log('committed', { branch: at.branch, card: card.title });
    const count = new Set(paths).size;
    this.notice = { kind: 'ok', text: `Committed ${count === 1 ? '1 file' : `${count} files`} to ${card.branch}.` };
    return false;
  }

  /** Opens one changed file. Reads only, so unsaved files or a merge do not block it. */
  private async openFile(file: string): Promise<boolean> {
    const { dir } = this.deps;
    const root = dir && gitAccess(dir, this.git.trusted()) === 'ok' ? await repoRoot(this.git, dir) : null;
    const entry = root ? (await changedFiles(this.git, root))?.find((f) => f.path === file) : undefined;
    if (!root || !entry) return this.fail(`${file} has no changes to show.`);
    const full = path.join(root, file);
    const how = entry.index === '?' || entry.index === 'A' ? 'file' : existsSync(full) ? 'diff' : 'deleted';
    try {
      await this.deps.openFile?.(full, how);
    } catch {
      this.fail(`Could not open ${file}.`);
    }
    return false;
  }

  /** The stored record of the merge in progress, only if it is about `head`, the commit Git is merging. */
  private mergeRecord(head: string): MergeRecord | null {
    const r = parseMerge(this.deps.store.get(MERGE_KEY));
    return r?.head === head ? r : null;
  }

  private mergeCard(head: string): Card | undefined {
    const r = this.mergeRecord(head);
    return r ? this.data.cards.find((c) => c.id === r.cardId) : undefined;
  }

  private async clearMerge(): Promise<void> {
    await this.deps.store.update(MERGE_KEY, undefined);
  }

  /** Merges the card's branch into the default branch after the user confirms. On a conflict the card stays put. */
  private async merge(card: Card, col: Column): Promise<boolean> {
    const root = await this.ready(card.title);
    if (!root) return false;
    const plan = await planMerge(this.git, root, card.branch);
    if (!plan.ok) return this.refused(card.title, plan);
    const { base, branch } = plan;
    if (plan.merged) {
      this.place(card, col);
      this.notice = { kind: 'ok', text: `${branch} has no commits that are missing from ${base}, so there was nothing to merge.` };
      return true;
    }
    if (!(await this.confirm(`Merge ${branch} into ${base}?`, 'Merge'))) return false;
    if (!(await this.ready(card.title))) return false; // Files may have changed while the question was open.
    // Saved before Git starts, so a window closed mid-merge still knows the card.
    let record: MergeRecord | null = null;
    const r = await mergeBranch(this.git, root, branch, async (head) => {
      record = { version: RECORD_VERSION, cardId: card.id, columnId: col.id, branch, head, files: [] };
      await this.deps.store.update(MERGE_KEY, record);
    });
    if (r.ok) {
      await this.clearMerge();
      this.log('merged', { branch, card: card.title });
      this.place(card, col);
      this.notice = { kind: 'ok', text: `Merged ${branch} into ${r.base}. The branch is kept.` };
      return true;
    }
    if (r.reason === 'conflict' && record) {
      await this.deps.store.update(MERGE_KEY, { ...(record as MergeRecord), files: (r.files ?? []).slice(0, MAX_FILES) });
      this.log('mergeConflict', { branch, card: card.title });
      await this.openConflicts(root, r.files ?? []);
      return this.fail(`${r.message} Fix them and finish the merge, or abort it.`);
    }
    if (record && !(await mergeHead(this.git, root))) await this.clearMerge();
    return this.refused(card.title, r);
  }

  /** Opens the conflicted files that exist on disk, at most MAX_OPENED. The banner is there even if one does not open. */
  private async openConflicts(root: string, files: readonly string[]): Promise<void> {
    const present = files.map((f) => path.join(root, f)).filter((f) => existsSync(f));
    for (const f of present.slice(0, MAX_OPENED)) await this.deps.openFile?.(f, 'conflict').catch(() => undefined);
  }

  /** Commits the merge in progress once its conflicts are fixed, then moves its card, if it has one. */
  private async finish(): Promise<boolean> {
    const { root, record, card } = await this.current();
    if (!root) return false;
    const r = await finishMerge(this.git, root, record?.files ?? []);
    if (!r.ok) return this.refused(card?.title ?? '', r);
    await this.clearMerge();
    this.log('mergeFinished', { branch: record?.branch ?? '', card: card?.title ?? '' });
    this.notice = { kind: 'ok', text: 'The merge is finished.' };
    // The target column may have been deleted since; then any merge column will do, else the card stays.
    const col = record && (this.data.columns.find((c) => c.id === record.columnId) ?? this.data.columns.find((c) => c.action === 'merge'));
    if (!card || !col || card.columnId === col.id) return false;
    this.place(card, col);
    return true;
  }

  /** Aborts the merge in progress and goes back to its card's branch, if it has one. */
  private async abort(): Promise<boolean> {
    const { root, record, card } = await this.current();
    if (!root) return false;
    if (!(await this.confirm('Abort the merge? Changes made to files since it started are lost.', 'Abort merge'))) return false;
    const r = await abortMerge(this.git, root, record?.branch ?? null);
    if (!(await mergeHead(this.git, root))) {
      await this.clearMerge();
      if (r.ok || r.reason !== 'not-merging') this.log('mergeAborted', { branch: record?.branch ?? '', card: card?.title ?? '' });
    }
    if (!r.ok) return this.refused(card?.title ?? '', r);
    this.notice = { kind: 'ok', text: record ? `The merge was aborted. You are on ${record.branch}.` : 'The merge was aborted.' };
    return false;
  }

  /** The merge in progress for finish and abort: the repo's top level, the stored record and the card. */
  private async current(): Promise<{ root: string | null; record: MergeRecord | null; card: Card | undefined }> {
    const access = gitAccess(this.deps.dir, this.git.trusted());
    const head = this.deps.dir && access === 'ok' ? await mergeHead(this.git, this.deps.dir) : null;
    const card = head ? this.mergeCard(head) : undefined;
    return { root: await this.ready(card?.title ?? '', true), record: head ? this.mergeRecord(head) : null, card };
  }
}
