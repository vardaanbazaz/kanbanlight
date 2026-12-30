// The two native views (Branches, Activity) as plain nodes. No `vscode` import: extension.ts maps
// the nodes to TreeItems, and the tests read them directly.
import { ActivityEvent, Result, ago, describe, result, short } from './activity';
import { BranchRow, InboundMessage, ViewData, ViewName, parseMessage } from './board';
import { Column, LIMITS, isName } from './model';

export interface TreeNode {
  /** `branch:<name>`, `event:<n>`, ... Unique within its view. */
  id: string;
  label: string;
  description: string;
  tooltip: string;
  /** A codicon, and the theme colour to draw it in. */
  icon?: { id: string; color?: string };
  /** What package.json's menus match. */
  contextValue?: string;
}

/** Why a view is empty: the value of its context key `kanbanlight.<view>`, which picks its text in package.json. */
export type Welcome = 'no-folder' | 'untrusted' | 'not-repo' | 'empty';

export function welcome(view: ViewName, d: ViewData): Welcome | null {
  if (d.access !== 'ok') return d.access;
  if (view === 'branches' && !d.branches) return 'not-repo';
  const count = view === 'branches' ? d.branches?.rows.length : d.events.length;
  return count ? null : 'empty';
}

/** The nodes of one view; none when `welcome` has something to say instead. */
export function nodes(view: ViewName, d: ViewData): TreeNode[] {
  if (welcome(view, d)) return [];
  return view === 'branches' ? branchNodes(d) : activityNodes(d.events, d.now);
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const lines = (...parts: Array<string | false | null>): string => parts.filter(Boolean).join('\n');
const dots = (...parts: Array<string | false | null>): string => parts.filter(Boolean).join(' · ');

/** Why a branch cannot be deleted right now, or null when it can. Board checks all of this again. */
function keep(b: BranchRow, base: string | null, current: string | null): string | null {
  if (b.current) return 'This is the current branch';
  if (base === null || b.ahead === null) return 'No main or master branch to compare with';
  if (b.ahead > 0) return `Not merged into ${base}, so it cannot be deleted`;
  return current === base ? null : `Switch to ${base} to delete`;
}

function branchNodes(d: ViewData): TreeNode[] {
  const { base, rows } = d.branches ?? { base: null, rows: [] };
  return rows.map((b) => {
    const why = keep(b, base, d.currentBranch);
    const counts = b.ahead === null ? 'No main or master branch' : `${b.ahead} ahead, ${b.behind} behind`;
    const merged = b.ahead === null ? null : b.ahead === 0 ? 'merged' : 'not merged';
    return {
      id: `branch:${b.name}`,
      label: b.card === null ? b.name : oneLine(b.card),
      description: b.card === null ? '' : b.name,
      tooltip: lines(b.name, b.card ?? 'no card', dots(merged ? `${counts} ${base}` : counts, merged), dots(b.subject, b.when), b.stale && 'Stale: not merged, and the last commit is older than 14 days', why),
      icon: b.stale ? { id: 'warning', color: 'list.warningForeground' } : b.current ? { id: 'check', color: 'charts.green' } : { id: 'git-branch' },
      contextValue: b.current ? 'branch.current' : why ? 'branch.switchable' : 'branch.deletable',
    };
  });
}

export const MAX_SHOWN = 200;
const RESULT_ICONS: Record<Result, { id: string; color: string }> = {
  done: { id: 'check', color: 'charts.green' },
  blocked: { id: 'circle-slash', color: 'list.warningForeground' },
  failed: { id: 'error', color: 'list.errorForeground' },
};

function activityNodes(events: readonly ActivityEvent[], now: number): TreeNode[] {
  const shown = events.slice(-MAX_SHOWN).reverse();
  const list = shown.map((e, i): TreeNode => {
    const r = result(e);
    return { id: `event:${i}`, label: oneLine(short(e)), description: ago(e.at, now), tooltip: describe(e), icon: r ? RESULT_ICONS[r] : { id: 'circle-outline' } };
  });
  if (events.length > MAX_SHOWN) list.push({ id: 'more', label: `Showing latest ${MAX_SHOWN} of ${events.length}`, description: '', tooltip: '' });
  return list;
}

/** The message a tree item's command sends, checked like one from the page. Null for anything that is not such an item. */
export function nodeMessage(type: 'switchBranch' | 'deleteBranch', item: unknown): InboundMessage | null {
  const id = (item as Partial<TreeNode> | null | undefined)?.id;
  return typeof id === 'string' && id.startsWith('branch:') ? parseMessage({ type, branch: id.slice(7) }) : null;
}

/** Why a new card's title is refused, or null. The same rule as the board's own. */
export function titleProblem(title: string): string | null {
  if (title.trim() === '') return 'Type a title';
  return isName(title, LIMITS.title) ? null : `A title has at most ${LIMITS.title} characters`;
}

/** Adds a card with only a title to the first column, checked like a message from the page. */
export function newCardMessage(title: string, columns: readonly Column[]): InboundMessage | null {
  return parseMessage({ type: 'addCard', columnId: columns[0]?.id, title, description: '', labels: [], due: null });
}
