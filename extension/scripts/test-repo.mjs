// Makes a throwaway repo to try the extension on. Git only ever runs inside repos this script made.
//   npm run test-repo                    a new repo, with main holding a 5-line a.txt
//   npm run test-repo -- --remote <o/r>  the same, with origin set to github.com/<o/r>, and main pushed there
//   npm run test-repo -- history         a new repo with about 20 weeks of commits by three authors, for the charts
//   npm run test-repo -- diverge <repo>  commits a change to line 1 of a.txt on main, to force a conflict
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PREFIX = 'kl-test-';
const AUTHOR = ['-c', 'user.name=KanbanLight test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false'];
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...AUTHOR, ...args], { encoding: 'utf8' });
const PEOPLE = [['Asha Rao', 'asha@example.invalid'], ['Ben Ito', 'ben@example.invalid'], ['ci-helper[bot]', 'bot@example.invalid']];
const fail = (text) => {
  console.error(text);
  process.exit(1);
};
const newDir = () => realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
const extension = join(dirname(fileURLToPath(import.meta.url)), '..');
const [mode, target] = process.argv.slice(2);

/** 42 empty commits on 14 days, 10 days apart and ending today, one to five a day. The first author is the repo's own user. */
function addHistory(dir) {
  git(dir, 'config', 'user.email', PEOPLE[0][1]);
  for (let day = 0; day < 14; day++) {
    for (let left = (day * 3) % 5; left >= 0; left--) {
      const [name, email] = PEOPLE[[0, 1, 0, 2, 1][(day + left) % 5]];
      const date = new Date(Date.now() - (13 - day) * 10 * 86_400_000 - left * 60_000).toISOString();
      const env = { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
      execFileSync('git', ['-C', dir, ...AUTHOR, 'commit', '-q', '--allow-empty', '-m', `work on day ${day + 1}`], { env });
    }
  }
}

const remote = mode === '--remote';
if (remote) {
  // Checked before anything is made. The real project must never be the target of a test.
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/.test(target ?? '') || /\/\.{1,2}$|\.git$/i.test(target)) fail('Give the remote as <owner>/<repo>.');
  if (/kanbanlight/i.test(target)) fail('Refused: use a throwaway repository, not one named after KanbanLight.');
}

if (mode === undefined || mode === 'history' || remote) {
  const dir = newDir();
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'line 1\nline 2\nline 3\nline 4\nline 5\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-q', '-m', 'init');
  if (mode === 'history') addHistory(dir);
  if (remote) {
    git(dir, 'remote', 'add', 'origin', `https://github.com/${target}.git`);
    try {
      // The script's one network call: a pull request needs main on GitHub. Never forced, and it never waits for a password.
      execFileSync('git', ['-C', dir, 'push', '-u', 'origin', 'main'], { stdio: 'inherit', timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
      console.log(`Pushed main to github.com/${target}.
`);
    } catch {
      process.exitCode = 1; // The repo is kept, so it can be used once the push works.
      console.error(`Could not push main to github.com/${target}. If that repository does not exist yet:
  gh repo create ${target} --private
Then: git -C "${dir}" push -u origin main
`);
    }
  }
  console.log(`Repo: ${dir}

code --extensionDevelopmentPath="${extension}" "${dir}"

1. Run "KanbanLight: Open Board", add a card, drag it to In Progress (makes its branch).
2. Clean merge: add or edit b.txt, drag to Review, tick it and Commit, then drag to Done.
3. Conflict: on a new card, edit line 1 of a.txt, drag to Review, tick it and Commit.
4. Then run: npm run test-repo -- diverge "${dir}"
5. Drag that card to Done: the banner offers Finish merge and Abort merge.
6. Branches view in the sidebar: switch to main to delete a merged branch.
7. Charts: open Overview. For a repo with months of commits by three authors: npm run test-repo -- history`);
} else if (mode === 'diverge' && target) {
  const dir = realpathSync(target);
  if (dirname(dir) !== realpathSync(tmpdir()) || !basename(dir).startsWith(PREFIX)) fail(`${dir} is not a repo made by this script.`);
  if (git(dir, 'branch', '--show-current').trim() === 'main') fail('Switch the test repo to a card branch first: main is checked out.');
  const tree = newDir(); // A second worktree, so the files in the open window do not change.
  git(dir, 'worktree', 'add', '-q', tree, 'main');
  try {
    const file = join(tree, 'a.txt');
    const lines = readFileSync(file, 'utf8').split('\n');
    lines[0] = `changed on main ${Date.now()}`;
    writeFileSync(file, lines.join('\n'));
    git(tree, 'commit', '-q', '-am', 'change line 1 on main');
  } finally {
    git(dir, 'worktree', 'remove', '--force', tree);
    rmSync(tree, { recursive: true, force: true });
  }
  console.log('main now changes line 1 of a.txt.');
} else {
  fail('Usage: npm run test-repo [-- history | -- diverge <repo> | -- --remote <owner/repo>]');
}
