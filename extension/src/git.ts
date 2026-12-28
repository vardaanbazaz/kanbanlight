// Git access for the board. No `vscode` import, so the tests run this exact code against real repos.
// Every call goes through execFile with an argument array (never a shell), and only the exact argument
// forms in `allowed` can run. Nothing here rebases, resets, cleans, stashes, fetches or forces, and the only
// push is one card branch to `origin`. The only other call that reaches `origin` asks which branches it has.
// In an untrusted workspace `git` refuses every call, since repo configuration (hooks, fsmonitor,
// core.* programs) can make even a read-only command run arbitrary programs. In a trusted one, hooks
// run on commit, merge and push as they do in normal Git.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { BASE_BRANCHES, CARD_BRANCH } from './model';

const BASE_REF = /^refs\/heads\/(main|master)$/;
const STATUS_FILES = ['--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'];
const UNMERGED = ['--no-ext-diff', '--no-textconv', '--no-relative', '--name-only', '--diff-filter=U', '-z'];
const LAST_COMMIT = ['-1', '--no-show-signature', '--format=%ct%x00%s'];
/** The commits behind the Overview's charts. MAX_COMMITS in stats.ts is the same 20,000. */
const HISTORY = ['--no-show-signature', '--no-merges', '--since=6.months.ago', '--max-count=20000', '--format=%at%x00%aN%x00%aE'];

const same = (a: readonly string[], ...want: string[]): boolean => a.length === want.length && want.every((w, i) => a[i] === w);
const isCardRef = (r: string): boolean => r.startsWith('refs/heads/') && CARD_BRANCH.test(r.slice(11));

/** A plain file path relative to the repo root, as `git status -z` prints it. Never a folder. */
function isRepoPath(p: string): boolean {
  return !p.includes('\0') && !path.isAbsolute(p) && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/** The whole allowlist: the exact argument forms that may run. Anything else, any extra flag included, is refused. */
export function allowed([command, ...a]: readonly string[]): boolean {
  switch (command) {
    case 'rev-parse':
      return (
        same(a, '--is-inside-work-tree') ||
        same(a, '--show-toplevel') ||
        same(a, '--git-path', 'MERGE_MSG') ||
        (a.length === 3 && same(a.slice(0, 2), '-q', '--verify') && (a[2] === 'MERGE_HEAD' || isCardRef(a[2])))
      );
    case 'symbolic-ref':
      return same(a, '--short', '-q', 'HEAD');
    case 'status':
      return same(a, '--porcelain=v1', '--untracked-files=no') || same(a, ...STATUS_FILES);
    case 'show-ref':
      return same(a, '--heads') || (a.length === 3 && same(a.slice(0, 2), '--verify', '--quiet') && /^refs\/(heads|tags)\//.test(a[2]));
    case 'check-ref-format':
      return a.length === 2 && a[0] === '--branch' && CARD_BRANCH.test(a[1]);
    case 'switch':
      if (a.length === 1) return CARD_BRANCH.test(a[0]) || (BASE_BRANCHES as readonly string[]).includes(a[0]);
      return a.length === 3 && a[0] === '-c' && CARD_BRANCH.test(a[1]) && BASE_REF.test(a[2]);
    case 'add':
      return a.length > 1 && a[0] === '--' && a.slice(1).every(isRepoPath);
    case 'commit':
      return a.length === 2 && a[0] === '-m' && a[1].trim() !== '';
    case 'merge':
      return same(a, '--abort') || (a.length === 4 && a[0] === '--no-ff' && a[1] === '-m' && a[2].trim() !== '' && CARD_BRANCH.test(a[3]));
    case 'branch':
      return a.length === 2 && a[0] === '-d' && CARD_BRANCH.test(a[1]);
    case 'diff':
      return same(a, ...UNMERGED);
    case 'log':
      if (a.length === 4) return same(a.slice(0, 3), ...LAST_COMMIT) && isCardRef(a[3]);
      return a.length === 6 && same(a.slice(0, 5), ...HISTORY) && ['refs/heads/main', 'refs/heads/master'].includes(a[5]);
    case 'push':
      return a.length === 3 && same(a.slice(0, 2), '-u', 'origin') && CARD_BRANCH.test(a[2]);
    case 'ls-remote':
      return a.length === 4 && same(a.slice(0, 2), '--heads', 'origin') && CARD_BRANCH.test(a[2]) && (BASE_BRANCHES as readonly string[]).includes(a[3]);
    case 'remote':
      return same(a, 'get-url', 'origin') || same(a, 'get-url', '--push', '--all', 'origin');
    case 'rev-list': {
      if (a.length === 2) {
        const branch = a[1].slice(a[1].lastIndexOf('..refs/heads/') + 13);
        return a[0] === '--count' && CARD_BRANCH.test(branch) && a[1] === `refs/remotes/origin/${branch}..refs/heads/${branch}`;
      }
      if (a.length !== 3 || !same(a.slice(0, 2), '--count', '--left-right')) return false;
      const [base, branch, ...rest] = a[2].split('...');
      return rest.length === 0 && BASE_REF.test(base) && !!branch && isCardRef(branch);
    }
    default:
      return false;
  }
}

const MAX_SLUG = 40;

export type Reason =
  | 'not-repo'
  | 'bad-name'
  | 'no-base'
  | 'no-branch'
  | 'dirty'
  | 'merging'
  | 'not-merging'
  | 'not-merged'
  | 'current-branch'
  | 'not-on-base'
  | 'no-files'
  | 'bad-path'
  | 'other-staged'
  | 'conflict'
  | 'markers'
  | 'timeout'
  | 'git-error'
  | 'no-remote'
  | 'remote-changed'
  | 'push-url'
  | 'not-ahead'
  | 'not-pushed'
  | 'unreachable'
  | 'no-remote-base'
  | 'gh-missing'
  | 'gh-signed-out'
  | 'gh-error'
  | 'pr-unknown';
/** `message` is for the user; `reason` is what the activity record may keep. */
export type Refusal = { ok: false; reason: Reason; message: string };
export type StartResult = { ok: true; branch: string; created: boolean } | Refusal;

export const no = (reason: Reason, message: string): Refusal => ({ ok: false, reason, message });
export const MERGING = no('merging', 'A merge is in progress. Finish or abort it first. Nothing was changed.');
const DIRTY = no('dirty', 'You have uncommitted changes. Commit them first, then try again. Nothing was changed.');
const NO_STATUS = no('git-error', 'Could not read git status. Nothing was changed.');

/** Builds `kl/<slug>` from an untrusted title. Only [a-z0-9-] survive; returns null if nothing does. */
export function branchNameFor(title: string): string | null {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, MAX_SLUG)
    .replace(/^-+|-+$/g, '');
  return slug ? `kl/${slug}` : null;
}

/** How to run git: the binary, and whether the workspace is trusted, asked fresh before every call. */
export interface GitRunner {
  path: string;
  trusted: () => boolean;
  /** Time limit for commit, merge and push (60 seconds: they may run hooks and signing) and for the history (30). Set only by tests. */
  slowMs?: number;
}

export type GitAccess = 'no-folder' | 'untrusted' | 'ok';

/** Whether KanbanLight may run Git at all for `dir`. Pure. Only 'ok' lets a Git command run. */
export function gitAccess(dir: string | null, trusted: boolean): GitAccess {
  if (!dir) return 'no-folder';
  return trusted ? 'ok' : 'untrusted';
}

export interface RunOut {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The program is not installed. */
  missing: boolean;
}

/** Runs one program without a shell. Only `git` below and `gh` in github.ts call it, after their allowlists. */
export function run(file: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number }): Promise<RunOut> {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { ...options, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
        const timedOut = !!err?.killed && err.signal === 'SIGTERM' && err.code === null;
        resolve({ code, stdout: String(stdout), stderr: String(stderr), timedOut, missing: (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' });
      });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e), timedOut: false, missing: false }); // Such as an argument list too long for the system.
    }
  });
}

/** The only place Git is started. Exported so the tests can prove what it refuses. */
export function git(runner: GitRunner, cwd: string, args: string[]): Promise<RunOut> {
  if (gitAccess(cwd, runner.trusted()) !== 'ok') return Promise.reject(new Error('git does not run until this folder is trusted'));
  if (!allowed(args)) return Promise.reject(new Error(`git ${args[0]} with these arguments is not allowed`));
  const slow = ['commit', 'merge', 'push'].includes(args[0]);
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  // Hooks inherit this environment, so commit, merge and push get nothing that could change how a hook behaves.
  if (slow) Object.assign(env, { GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' });
  // Literal pathspecs: a file named `*.txt` or `:/` means that file only, never a pattern.
  else Object.assign(env, { LC_ALL: 'C', GIT_LITERAL_PATHSPECS: '1' });
  const history = args[0] === 'log' && args.includes('--no-merges');
  const timeout = slow ? (runner.slowMs ?? 60_000) : history ? (runner.slowMs ?? 30_000) : args[0] === 'ls-remote' ? 30_000 : 10_000;
  return run(runner.path, ['--no-optional-locks', ...args], { cwd, env, timeout });
}

/** Removes the user name, password or token from every URL in a text. */
export function stripCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/gi, '$1');
}

/** What a failed command said, short and without credentials. */
export function errorText(r: RunOut): string {
  return stripCredentials(r.stderr.trim() || r.stdout.trim()).slice(0, 300);
}

/** A Git command that ran and did not succeed, in plain words. Never retried. */
function failed(command: string, r: RunOut): Refusal {
  if (r.timedOut) return no('timeout', `git ${command} took too long and was stopped. Check the repository before you try again.`);
  return no('git-error', `git ${command} failed: ${errorText(r)}`);
}

export async function isRepo(runner: GitRunner, dir: string): Promise<boolean> {
  const r = await git(runner, dir, ['rev-parse', '--is-inside-work-tree']);
  return r.code === 0 && r.stdout.trim() === 'true';
}

/** Current branch name, '(detached HEAD)', or null when `dir` is not a repo. */
export async function currentBranch(runner: GitRunner, dir: string): Promise<string | null> {
  if (!(await isRepo(runner, dir))) return null;
  const r = await git(runner, dir, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() : '(detached HEAD)';
}

/** Absolute path of the repo's top-level folder, or null when `dir` is not inside a repo. */
export async function repoRoot(runner: GitRunner, dir: string): Promise<string | null> {
  const r = await git(runner, dir, ['rev-parse', '--show-toplevel']);
  return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

export async function branchExists(runner: GitRunner, dir: string, name: string): Promise<boolean> {
  const r = await git(runner, dir, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`]);
  return r.code === 0;
}

/** The local `main` branch, else `master`, else null. Remote branches are not considered. */
export async function defaultBranch(runner: GitRunner, dir: string): Promise<string | null> {
  for (const name of BASE_BRANCHES) {
    if (await branchExists(runner, dir, name)) return name;
  }
  return null;
}

/** Up to six months of commits on `base` (main or master), without merges, for `stats.ts:parseLog`. */
export function history(runner: GitRunner, dir: string, base: string): Promise<RunOut> {
  return git(runner, dir, ['log', ...HISTORY, `refs/heads/${base}`]);
}

/** Refusal when tracked files have staged or unstaged changes, else null. Untracked files do not count. */
async function dirty(runner: GitRunner, dir: string): Promise<Refusal | null> {
  const r = await git(runner, dir, ['status', '--porcelain=v1', '--untracked-files=no']);
  if (r.code !== 0) return NO_STATUS;
  return r.stdout.trim() === '' ? null : DIRTY;
}

/** The commit being merged in, or null when no merge is in progress. */
export async function mergeHead(runner: GitRunner, dir: string): Promise<string | null> {
  const r = await git(runner, dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** Files Git still lists as conflicted, relative to the repo root. Null if they could not be read. */
export async function conflictedFiles(runner: GitRunner, dir: string): Promise<string[] | null> {
  const r = await git(runner, dir, ['diff', ...UNMERGED]);
  return r.code === 0 ? [...new Set(r.stdout.split('\0').filter(Boolean))] : null;
}

/**
 * Switches to the card's branch `branchNameFor(title)`, creating it from the default branch
 * (`defaultBranch`) when it does not exist yet. Otherwise changes nothing.
 * Blocked when: not a repo, no usable name, a merge is in progress, tracked files have staged or
 * unstaged changes, or the branch is new and neither `main` nor `master` exists. `git switch` itself would carry tracked
 * changes over silently, so that check is ours. Untracked files do not block: if switching would
 * overwrite one, git refuses on its own and changes nothing.
 */
export function startCard(runner: GitRunner, dir: string, title: string): Promise<StartResult> {
  return startBranch(runner, dir, branchNameFor(title));
}

/** `startCard` for a branch name chosen already (a card's stored branch, or `branchNameFor` plus a suffix). */
export async function startBranch(runner: GitRunner, dir: string, branch: string | null): Promise<StartResult> {
  if (!(await isRepo(runner, dir))) {
    return no('not-repo', 'This folder is not a Git repository. Nothing was changed.');
  }
  const fmt = branch && CARD_BRANCH.test(branch) ? await git(runner, dir, ['check-ref-format', '--branch', branch]) : null;
  if (!branch || !fmt || fmt.code !== 0) {
    return no('bad-name', 'This card title gives no valid branch name. Nothing was changed.');
  }
  if (await mergeHead(runner, dir)) return MERGING;
  const blocked = await dirty(runner, dir);
  if (blocked) return blocked;
  if (await branchExists(runner, dir, branch)) {
    const sw = await git(runner, dir, ['switch', branch]);
    if (sw.code !== 0) return failed('switch', sw);
    return { ok: true, branch, created: false };
  }
  const base = await defaultBranch(runner, dir);
  if (!base) return no('no-base', 'This repository has no main or master branch to start the card branch from. Nothing was changed.');
  // Full ref, so a tag named `main` can never be picked instead of the branch.
  const sw = await git(runner, dir, ['switch', '-c', branch, `refs/heads/${base}`]);
  if (sw.code !== 0) return failed('switch', sw);
  return { ok: true, branch, created: true };
}

/** One changed file. `index` and `tree` are the two status letters of `git status --porcelain`. */
export interface FileChange {
  path: string;
  index: string;
  tree: string;
}

/** Every changed or untracked file, from a fresh `git status`. Null if it could not be read. */
export async function changedFiles(runner: GitRunner, dir: string): Promise<FileChange[] | null> {
  const r = await git(runner, dir, ['status', ...STATUS_FILES]);
  if (r.code !== 0) return null;
  return r.stdout
    .split('\0')
    .filter(Boolean)
    .map((e) => ({ index: e[0], tree: e[1], path: e.slice(3) }))
    .filter((e) => isRepoPath(e.path)); // Drops nested repositories, which end in `/`.
}

const MAX_NAMED = 5;
/** Names at most MAX_NAMED files. */
export function nameFiles(files: readonly string[]): string {
  const more = files.length > MAX_NAMED ? ` and ${files.length - MAX_NAMED} more` : '';
  return files.slice(0, MAX_NAMED).join(', ') + more;
}

export type Done = { ok: true } | Refusal;

/**
 * Commits exactly `paths` (relative to `root`, the repo's top level). Every path must be in a fresh
 * `git status`, and nothing else may be staged already: both are checked before `git add` runs.
 */
export async function commitPaths(runner: GitRunner, root: string, paths: readonly string[], message: string): Promise<Done> {
  if (await mergeHead(runner, root)) return MERGING;
  if (paths.length === 0) return no('no-files', 'Tick at least one file to commit. Nothing was changed.');
  const files = await changedFiles(runner, root);
  if (!files) return NO_STATUS;
  const ticked = new Set(paths);
  const known = new Set(files.map((f) => f.path));
  const unknown = paths.filter((p) => !known.has(p));
  if (unknown.length > 0) return no('bad-path', `These files have no changes to commit: ${nameFiles(unknown)}. Nothing was changed.`);
  const conflicted = files.filter((f) => f.index === 'U' || f.tree === 'U' || ['AA', 'DD'].includes(f.index + f.tree)).map((f) => f.path);
  if (conflicted.length > 0) return no('conflict', `These files have conflicts: ${nameFiles(conflicted)}. Fix them first. Nothing was changed.`);
  const others = files.filter((f) => !ticked.has(f.path) && f.index !== ' ' && f.index !== '?').map((f) => f.path);
  if (others.length > 0) {
    return no('other-staged', `Other files are already staged: ${nameFiles(others)}. Tick them too, or unstage them. Nothing was changed.`);
  }
  // A file whose change is already fully staged needs no add; Git would not find a staged deletion.
  const add = [...new Set(files.filter((f) => ticked.has(f.path) && f.tree !== ' ').map((f) => f.path))];
  if (add.length > 0) {
    const r = await git(runner, root, ['add', '--', ...add]);
    if (r.code !== 0) return failed('add', r);
  }
  const r = await git(runner, root, ['commit', '-m', message]);
  return r.code === 0 ? { ok: true } : failed('commit', r);
}

/** How many commits `branch` has that `base` lacks (ahead), and the reverse (behind). Null if they could not be counted. */
export async function aheadBehind(runner: GitRunner, dir: string, base: string, branch: string): Promise<{ ahead: number; behind: number } | null> {
  const r = await git(runner, dir, ['rev-list', '--count', '--left-right', `refs/heads/${base}...refs/heads/${branch}`]);
  const m = /^(\d+)\t(\d+)$/.exec(r.stdout.trim());
  return r.code === 0 && m ? { behind: Number(m[1]), ahead: Number(m[2]) } : null;
}

export interface CardBranch {
  name: string;
  subject: string;
  /** Milliseconds since the epoch. */
  at: number;
}

async function cardRefs(runner: GitRunner, dir: string): Promise<string[]> {
  const refs = (await git(runner, dir, ['show-ref', '--heads'])).stdout.split('\n').map((l) => l.slice(l.indexOf(' ') + 1));
  return refs.filter(isCardRef);
}

/** The names of every local kl/ card branch. */
export async function cardBranchNames(runner: GitRunner, dir: string): Promise<Set<string>> {
  return new Set((await cardRefs(runner, dir)).map((r) => r.slice(11)));
}

/** Every local kl/ card branch with its last commit. */
export async function cardBranches(runner: GitRunner, dir: string): Promise<CardBranch[]> {
  const out: CardBranch[] = [];
  for (const ref of await cardRefs(runner, dir)) {
    const [time, subject = ''] = (await git(runner, dir, ['log', ...LAST_COMMIT, ref])).stdout.trim().split('\0');
    out.push({ name: ref.slice(11), subject, at: Number(time) * 1000 });
  }
  return out;
}

export type MergePlan = { ok: true; base: string; branch: string; head: string; merged: boolean } | Refusal;

/** Whether `branch` can be merged into the default branch right now. Reads only. */
export async function planMerge(runner: GitRunner, dir: string, branch: string | null): Promise<MergePlan> {
  if (await mergeHead(runner, dir)) return MERGING;
  if (!branch || !CARD_BRANCH.test(branch)) return no('no-branch', 'This card has no branch yet, so there is nothing to merge. Nothing was changed.');
  const base = await defaultBranch(runner, dir);
  if (!base) return no('no-base', 'This repository has no main or master branch to merge into. Nothing was changed.');
  const head = (await git(runner, dir, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`])).stdout.trim();
  if (!head) return no('no-branch', `The branch ${branch} no longer exists. Nothing was changed.`);
  // `git merge kl/x` would take a tag of that name over the branch.
  if ((await git(runner, dir, ['show-ref', '--verify', '--quiet', `refs/tags/${branch}`])).code === 0) {
    return no('bad-name', `A tag is also named ${branch}, so Git could merge the wrong one. Nothing was changed.`);
  }
  // Before the merged check: uncommitted work on a branch with no commits must not pass as merged.
  const blocked = await dirty(runner, dir);
  if (blocked) return blocked;
  const count = await aheadBehind(runner, dir, base, branch);
  if (!count) return no('git-error', `Could not compare ${branch} with ${base}. Nothing was changed.`);
  return { ok: true, base, branch, head, merged: count.ahead === 0 };
}

/**
 * Switches to the default branch and merges `branch` with --no-ff. `before` runs after every check and
 * before the first change, with the commit to be merged. On a conflict the merge is left in progress.
 */
export async function mergeBranch(
  runner: GitRunner,
  dir: string,
  branch: string | null,
  before: (head: string) => Promise<void>,
): Promise<{ ok: true; base: string } | (Refusal & { files?: string[] })> {
  const plan = await planMerge(runner, dir, branch);
  if (!plan.ok) return plan;
  const { base } = plan;
  await before(plan.head);
  const from = await currentBranch(runner, dir);
  if (from !== base) {
    const sw = await git(runner, dir, ['switch', base]);
    if (sw.code !== 0) return failed('switch', sw);
  }
  const r = await git(runner, dir, ['merge', '--no-ff', '-m', `Merge ${plan.branch} into ${base}`, plan.branch]);
  if (r.timedOut) return failed('merge', r);
  if (await mergeHead(runner, dir)) {
    const files = (await conflictedFiles(runner, dir)) ?? [];
    if (files.length > 0) return { ...no('conflict', `Merge conflict in ${files.length === 1 ? '1 file' : `${files.length} files`}: ${nameFiles(files)}.`), files };
    return no('git-error', `${failed('merge', r).message} The merge is not finished. Finish or abort it.`); // Such as a hook that refused.
  }
  if (r.code === 0) return { ok: true, base };
  // Git refused before starting, for example to protect an untracked file. Go back to where we were.
  const back = from !== null && CARD_BRANCH.test(from) && (await git(runner, dir, ['switch', from])).code === 0;
  return no('git-error', `${failed('merge', r).message} Nothing was merged. You are on ${back ? from : base}.`);
}

const MARKER = /^(?:[<|>]{7}(?: |$)|={7}$)/m;

/** True when the file still has a conflict marker line. A deleted file has none. */
async function hasMarkers(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isFile() && MARKER.test(await fs.readFile(file, 'latin1'));
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT' && (e as NodeJS.ErrnoException).code !== 'ENOTDIR'; // Unreadable: assume the worst.
  }
}

/**
 * Stages the conflicted files and commits the merge with the message Git prepared for it. `earlier` are
 * the files that conflicted at first: they are checked too, since staging one by hand hides it from Git.
 */
export async function finishMerge(runner: GitRunner, root: string, earlier: readonly string[]): Promise<Done> {
  if (!(await mergeHead(runner, root))) return no('not-merging', 'No merge is in progress. Nothing was changed.');
  const conflicted = await conflictedFiles(runner, root);
  const changed = await changedFiles(runner, root);
  if (!conflicted || !changed) return NO_STATUS;
  const marked: string[] = [];
  for (const f of new Set([...conflicted, ...earlier])) if (await hasMarkers(path.join(root, f))) marked.push(f);
  if (marked.length > 0) {
    return no('markers', `Conflict markers (<<<<<<<, =======, >>>>>>>) are still in: ${nameFiles(marked)}. Fix and save them first. Nothing was changed.`);
  }
  const edited = changed.filter((f) => earlier.includes(f.path) && f.tree !== ' ').map((f) => f.path);
  const add = [...new Set([...conflicted, ...edited])];
  if (add.length > 0) {
    const r = await git(runner, root, ['add', '--', ...add]);
    if (r.code !== 0) return failed('add', r);
  }
  const file = (await git(runner, root, ['rev-parse', '--git-path', 'MERGE_MSG'])).stdout.trim();
  const text = await fs.readFile(path.resolve(root, file), 'utf8').catch(() => '');
  const message = text.split(/^.*\bConflicts:$/m)[0].trim() || 'Merge'; // Drops the commented list of conflicted files.
  const r = await git(runner, root, ['commit', '-m', message]);
  return r.code === 0 ? { ok: true } : failed('commit', r);
}

/** Aborts the merge, then switches to `backTo` when given. */
export async function abortMerge(runner: GitRunner, dir: string, backTo: string | null): Promise<Done> {
  if (!(await mergeHead(runner, dir))) return no('not-merging', 'No merge is in progress. Nothing was changed.');
  const r = await git(runner, dir, ['merge', '--abort']);
  if (r.code !== 0) return failed('merge --abort', r);
  if (!backTo) return { ok: true };
  const sw = await git(runner, dir, ['switch', backTo]);
  return sw.code === 0 ? { ok: true } : no('git-error', `The merge was aborted, but ${failed('switch', sw).message}`);
}

/** Deletes a card branch that is fully merged into the default branch and not checked out. */
export async function deleteBranch(runner: GitRunner, dir: string, branch: string): Promise<Done> {
  if (await mergeHead(runner, dir)) return MERGING;
  if (!CARD_BRANCH.test(branch) || !(await branchExists(runner, dir, branch))) {
    return no('no-branch', `The branch ${branch} does not exist. Nothing was changed.`);
  }
  if ((await currentBranch(runner, dir)) === branch) return no('current-branch', `${branch} is the current branch. Switch away first. Nothing was changed.`);
  const base = await defaultBranch(runner, dir);
  if (!base) return no('no-base', 'This repository has no main or master branch to compare with. Nothing was changed.');
  // `branch -d` judges "merged" from the checked-out commit, so it runs only on the default branch.
  if ((await currentBranch(runner, dir)) !== base) return no('not-on-base', `Switch to ${base} to delete ${branch}. Nothing was changed.`);
  // Our own check first: `branch -d` alone would accept a branch merged only into its upstream.
  const count = await aheadBehind(runner, dir, base, branch);
  if (!count || count.ahead > 0) return no('not-merged', `${branch} is not merged into ${base}. Nothing was changed.`);
  const r = await git(runner, dir, ['branch', '-d', branch]);
  return r.code === 0 ? { ok: true } : failed('branch -d', r);
}

/** Where a card branch would be pushed. `url` has no credentials in it and is safe to show. */
export interface PushPlan {
  ok: true;
  url: string;
  /** `owner/repo` on GitHub. */
  slug: string;
  base: string;
  /** Commits `origin` does not have yet, as far as this repository knows. Null when the branch was never pushed. */
  unpushed: number | null;
}

/** `origin` when it is a GitHub repository. Reads only this repository's settings. */
export async function githubOrigin(runner: GitRunner, dir: string, parse: (url: string) => string | null): Promise<{ ok: true; url: string; slug: string } | Refusal> {
  const origin = await git(runner, dir, ['remote', 'get-url', 'origin']);
  const url = origin.stdout.trim();
  const slug = origin.code === 0 ? parse(url) : null;
  return slug ? { ok: true, url, slug } : no('no-remote', 'This repository has no GitHub remote named origin');
}

/** Whether `branch` can be pushed to GitHub, and where to. Reads only, and only from this repository. */
export async function planPush(runner: GitRunner, dir: string, branch: string, parse: (url: string) => string | null): Promise<PushPlan | Refusal> {
  const origin = await githubOrigin(runner, dir, parse);
  if (!origin.ok) return origin;
  const { slug } = origin;
  const shown = stripCredentials(origin.url);
  // `pushurl` and `pushInsteadOf` can send a push to other places than the URL the user is asked about.
  const targets = await git(runner, dir, ['remote', 'get-url', '--push', '--all', 'origin']);
  if (targets.code !== 0 || !targets.stdout.trim().split(/\r?\n/).every((t) => stripCredentials(t.trim()) === shown)) {
    return no('push-url', 'Git is set to push origin to a different URL (pushurl or pushInsteadOf)');
  }
  const base = await defaultBranch(runner, dir);
  if (!base) return no('no-base', 'This repository has no main or master branch');
  if (!((await aheadBehind(runner, dir, base, branch))?.ahead ?? 0)) return no('not-ahead', `No commits ahead of ${base}`);
  const r = await git(runner, dir, ['rev-list', '--count', `refs/remotes/origin/${branch}..refs/heads/${branch}`]);
  return { ok: true, url: shown, slug, base, unpushed: r.code === 0 ? Number(r.stdout) : null };
}

/** Why `origin` is not ready for a pull request from `branch` into `base`, or null. Asks the remote; changes nothing. */
export async function remoteProblem(runner: GitRunner, dir: string, branch: string, base: string): Promise<Refusal | null> {
  const r = await git(runner, dir, ['ls-remote', '--heads', 'origin', branch, base]);
  if (r.code !== 0) {
    const said = errorText(r);
    return no('unreachable', said ? `Could not reach origin: ${said}` : 'Could not reach origin');
  }
  // Exact names only: ls-remote patterns also match tails, such as refs/heads/foo/main.
  const refs = new Set(r.stdout.split('\n').map((l) => l.split('\t')[1]));
  if (!refs.has(`refs/heads/${branch}`)) return no('not-pushed', 'Push the branch first');
  return refs.has(`refs/heads/${base}`) ? null : no('no-remote-base', `${base} isn't on GitHub yet: push it first`);
}

/** Pushes one local card branch to `origin`. Never forced: Git refuses when the remote branch has other commits. */
export async function pushBranch(runner: GitRunner, dir: string, branch: string): Promise<Done> {
  if (!CARD_BRANCH.test(branch) || !(await branchExists(runner, dir, branch))) return no('no-branch', `The branch ${branch} does not exist. Nothing was pushed.`);
  const r = await git(runner, dir, ['push', '-u', 'origin', branch]);
  return r.code === 0 ? { ok: true } : failed('push', r);
}
