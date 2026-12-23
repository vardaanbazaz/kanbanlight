// GitHub access for the board, through the user's own `gh` command. No `vscode` import. The extension never
// reads, stores, logs or shows a token: `gh` keeps the sign-in to itself. Every call goes through execFile
// with an argument array, and only the exact forms in `ghAllowed` can run, in a trusted folder only.
import { homedir } from 'node:os';
import { GitRunner, Refusal, RunOut, errorText, gitAccess, no, run } from './git';
import { BASE_BRANCHES, CARD_BRANCH, PR_URL } from './model';

/** Owner and repository, as `owner/repo`. */
const SLUG = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const DOTS = /(^|\/)(\.|\.\.|\.git)(\/|$)/;
// `#`, `?` and `\` are kept out of the credentials: they would end the host early for some URL parsers.
const REMOTE = /^(?:https:\/\/(?:[^\s/@#?\\]*@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?$/;
const MAX_PR_TITLE = 256;

/** `owner/repo` of a github.com remote URL; null for anything else, GitHub Enterprise hosts included. Pure. */
export function parseRemote(url: string): string | null {
  const slug = REMOTE.exec(url)?.[1];
  return slug && isSlug(slug) ? slug : null;
}

const isSlug = (v: string): boolean => SLUG.test(v) && !DOTS.test(v);

/** The whole `gh` allowlist: the exact argument forms that may run. */
export function ghAllowed(args: readonly string[]): boolean {
  const [group, command, ...a] = args;
  if (group === 'auth') return command === 'status' && a.length === 0;
  if (group !== 'pr' || a.length !== 5) return false;
  if (command === 'view') return CARD_BRANCH.test(a[0]) && a[1] === '--repo' && isSlug(a[2]) && a[3] === '--json' && a[4] === 'url,state';
  if (command !== 'create') return false;
  const flags = ['--repo=', '--base=', '--head=', '--title=', '--body='];
  if (!flags.every((f, i) => a[i].startsWith(f))) return false;
  const [repo, base, head, title] = flags.map((f, i) => a[i].slice(f.length));
  return isSlug(repo) && (BASE_BRANCHES as readonly string[]).includes(base) && CARD_BRANCH.test(head) && title.trim() !== '' && title.length <= MAX_PR_TITLE;
}

/** The only place `gh` is started. `dir` is the open folder, checked for trust exactly as Git is. */
export function gh(runner: GitRunner, dir: string, args: string[]): Promise<RunOut> {
  if (gitAccess(dir, runner.trusted()) !== 'ok') return Promise.reject(new Error('gh does not run until this folder is trusted'));
  if (!ghAllowed(args)) return Promise.reject(new Error(`gh ${args[0]} with these arguments is not allowed`));
  // GH_HOST: `--repo owner/repo` would otherwise mean another host for someone who set one or uses only that one.
  const env = { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_HOST: 'github.com' };
  // Runs in the home folder: every call names its repository, so nothing in the open folder can influence it.
  return run('gh', args, { cwd: homedir(), env, timeout: args[0] === 'auth' ? 10_000 : 60_000 });
}

/** Why `gh` cannot be used, or null when it is installed and signed in. */
export async function ghProblem(runner: GitRunner, dir: string): Promise<Refusal | null> {
  const r = await gh(runner, dir, ['auth', 'status']);
  if (r.missing) return no('gh-missing', 'Install the GitHub CLI (gh)');
  if (r.timedOut) return no('gh-error', 'The GitHub CLI did not answer. Try again in 30 seconds');
  return r.code === 0 ? null : no('gh-signed-out', 'Run gh auth login in a terminal');
}

/** The pull request link in `gh` output: the one line that is exactly a link into `slug`, else null. Pure. */
export function prUrlIn(stdout: string, slug: string): string | null {
  const start = `https://github.com/${slug}/pull/`.toLowerCase(); // GitHub ignores case in names, and answers in its own.
  const links = new Set(stdout.split(/\r?\n/).filter((l) => PR_URL.test(l) && l.toLowerCase().startsWith(start)));
  return links.size === 1 ? [...links][0] : null;
}

const ghFailed = (r: RunOut): Refusal => no('gh-error', r.timedOut ? 'gh took too long and was stopped.' : `gh failed: ${errorText(r)}`);

/** The pull request that already exists for `branch`; `pr` is null only when GitHub said there is none. */
export async function findPr(runner: GitRunner, dir: string, slug: string, branch: string): Promise<{ ok: true; pr: { url: string; state: string } | null } | Refusal> {
  const r = await gh(runner, dir, ['pr', 'view', branch, '--repo', slug, '--json', 'url,state']);
  // Any other failure, such as no network, must not lead to a second pull request.
  if (r.code !== 0) return /^no pull requests found/m.test(r.stderr) ? { ok: true, pr: null } : ghFailed(r);
  try {
    const { url, state } = JSON.parse(r.stdout) as { url: unknown; state: unknown };
    const link = prUrlIn(String(url), slug);
    if (link) return { ok: true, pr: { url: link, state: String(state).toLowerCase() } };
  } catch {
    // Reported below.
  }
  return no('gh-error', 'gh gave an answer that could not be read. Nothing was changed.');
}

/** Creates a pull request and returns its link. */
export async function createPr(
  runner: GitRunner,
  dir: string,
  pr: { slug: string; base: string; branch: string; title: string; body: string },
): Promise<{ ok: true; url: string } | Refusal> {
  // Always --flag=value, so a title that starts with "-" cannot become a flag.
  const r = await gh(runner, dir, ['pr', 'create', `--repo=${pr.slug}`, `--base=${pr.base}`, `--head=${pr.branch}`, `--title=${pr.title}`, `--body=${pr.body}`]);
  if (r.code !== 0 && !r.timedOut) return ghFailed(r);
  const url = r.code === 0 ? prUrlIn(r.stdout, pr.slug) : null;
  return url ? { ok: true, url } : no('pr-unknown', 'The PR may have been created; check GitHub');
}
