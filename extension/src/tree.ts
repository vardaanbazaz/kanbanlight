// The three native views (Cards, Branches, Activity) as plain nodes. No `vscode` import: extension.ts maps
// the nodes to TreeItems, and the tests read them directly.
import { ActivityEvent, Result, ago, describe, result } from './activity';
import { BranchRow, InboundMessage, ViewData, ViewName, parseMessage } from './board';
import { Column, LIMITS, isName } from './model';

export interface TreeNode {
  /** `card:<id>`, `column:<id>`, `branch:<name>`, ... Unique within its view. */
  id: string;
  label: string;
  description: string;
  tooltip: string;
  /** A codicon, and the theme colour to draw it in. */
  icon?: { id: string; color?: string };
  /** What package.json's menus match. */
  contextValue?: string;
  collapsed: 'none' | 'expanded';
  children: TreeNode[];
  command?: { id: string; title: string; args: unknown[] };
}

/** Why a view is empty: the value of its context key `kanbanlight.<view>`, which picks its text in package.json. */
export type Welcome = 'no-folder' | 'untrusted' | 'not-repo' | 'empty';

export function welcome(view: ViewName, d: ViewData): Welcome | null {
  if (d.access !== 'ok') return d.access;
  if (view === 'branches' && !d.branches) return 'not-repo';
  const count = view === 'cards' ? d.cards.length : view === 'branches' ? d.branches?.rows.length : d.events.length;
  return count ? null : 'empty';
}

/** The nodes of one view; none when `welcome` has something to say instead. */
export function nodes(view: ViewName, d: ViewData): TreeNode[] {
  if (welcome(view, d)) return [];
  if (view === 'cards') return cardNodes(d);
  return view === 'branches' ? branchNodes(d) : activityNodes(d.events, d.now);
}

const leaf = { collapsed: 'none', children: [] as TreeNode[] } as const;
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const lines = (...parts: Array<string | false | null>): string => parts.filter(Boolean).join('\n');
const dots = (...parts: Array<string | false | null>): string => parts.filter(Boolean).join(' · ');

function cardNodes(d: ViewData): TreeNode[] {
  return d.columns.map((col) => {
    const cards = d.cards.filter((c) => c.columnId === col.id);
    const children = cards.map((c): TreeNode => {
      const current = c.branch !== null && c.branch === d.currentBranch;
      const labels = d.labels.filter((l) => c.labels.includes(l.id)).map((l) => l.name);
      return {
        ...leaf,
        id: `card:${c.id}`,
        label: oneLine(c.title),
        description: dots(c.branch ?? 'no branch', c.pr && 'PR'),
        tooltip: lines(c.title, current && 'Current branch', labels.length > 0 && `Labels: ${labels.join(', ')}`, c.due && (c.overdue ? `Overdue · due ${c.due}` : `Due ${c.due}`)),
        icon: current ? { id: 'circle-filled', color: 'charts.blue' } : { id: 'circle-outline' },
        contextValue: c.pr ? 'card.pr' : 'card',
        command: { id: 'kanbanlight.openBoard', title: 'Open Board', args: ['board'] },
      };
    });
    return { id: `column:${col.id}`, label: oneLine(col.name), description: String(cards.length), tooltip: col.name, collapsed: cards.length ? 'expanded' : 'none', children };
  });
}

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
      ...leaf,
      id: `branch:${b.name}`,
      label: b.name,
      description: dots(b.current && 'current', counts, b.stale && 'stale'),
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
    const text = describe(e);
    return { ...leaf, id: `event:${i}`, label: oneLine(text), description: dots(r, ago(e.at, now)), tooltip: text, icon: r ? RESULT_ICONS[r] : { id: 'circle-outline' } };
  });
  if (events.length > MAX_SHOWN) list.push({ ...leaf, id: 'more', label: `Showing latest ${MAX_SHOWN} of ${events.length}`, description: '', tooltip: '' });
  return list;
}

/** The message a tree item's command sends, checked like one from the page. Null for anything that is not such an item. */
export function nodeMessage(type: 'switchBranch' | 'deleteBranch' | 'openPr', item: unknown): InboundMessage | null {
  const id = (item as Partial<TreeNode> | null | undefined)?.id;
  const [, kind, value] = /^(branch|card):(.+)$/.exec(typeof id === 'string' ? id : '') ?? [];
  if (kind !== (type === 'openPr' ? 'card' : 'branch')) return null;
  return parseMessage(type === 'openPr' ? { type, cardId: value } : { type, branch: value });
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
