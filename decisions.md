# Decisions

Newest first. Each entry records what was decided, the reason given at the time, the alternatives considered, and the tradeoff accepted.

Some entries were written after the fact. They say so in **Source**. Where nobody wrote a reason down, the entry says "Not recorded"; reasons are never reconstructed.

### 2026-12-28: The Overview is a page of six charts
- **Decision:** the Overview shows six charts and nothing else: commits per week, commits by author, activity, cards per column, time from In Progress to Done, and cards finished per week. The current branch, the branch lists, the pull request links and the recent activity are gone from it. The charts are hand-drawn SVG in theme colours, each with a summary and a table.
- **Why:** Not recorded.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: One new Git command, a six-month log of the default branch
- **Decision:** the allowlist gains `git log --no-show-signature --no-merges --since=6.months.ago --max-count=20000 --format=%at%x00%aN%x00%aE` on `refs/heads/main` or `refs/heads/master`, in that exact form. It has 30 seconds, runs only when the Overview asks, and its result is kept for 60 seconds. Refresh skips the kept result, but a read still running is shared.
- **Why:** Not recorded.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: Author emails stay in the extension host
- **Decision:** emails are used only to find the user's own commits ("You"). The page gets numbers and display names. A name that is itself an email loses its domain, and a Git failure shows a fixed sentence, because Git's output could hold emails.
- **Why:** Not recorded.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: The user's email is also read from the global Git settings
- **Decision:** `userEmail` asks the Git extension's `getConfig('user.email')` first, then its `getGlobalConfig('user.email')`.
- **Why:** in VS Code 1.149.1 `getConfig` reads only the repository's own settings, so a user with only a global email would have no "You" bar.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: A finished card is one move into a merge column
- **Decision:** both card charts count `cardMoved` into a merge column from any other column, not `merged`, `mergeFinished` or `prMerged`. A card finished twice counts twice.
- **Why:** every way of finishing logs exactly one such move, next to different other events, so each finish is counted once.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: Card times are matched by title and column name
- **Decision:** the log is not changed. A column name counts with the action that column has now; a move into a column that no longer exists, or whose name two columns with different actions share, is skipped. Deleting a card forgets its start, so a later card with the same title starts anew.
- **Why:** the log holds card titles and column names, not ids.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: At most 12 author bars, with You and Bots always shown
- **Decision:** past 12, the authors with the fewest commits become one "Other authors (N)" bar, which is the twelfth. "You" and "Bots" are never folded into it.
- **Why:** Not recorded.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: The sidebar has no Cards view
- **Decision:** the Cards view, its texts and its menus are gone. The sidebar has Branches first, then Activity.
- **Why:** after the 3a hand test the user saw that the sidebar Cards list repeated the board: the same cards in the same columns. Cards are more relevant in the editor, so the sidebar keeps Branches and Activity.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: Branches rows show the card title
- **Decision:** a row's label is the card's title and its description the branch name. A branch with no card shows its name only. Current, ahead and behind, merged and stale are in the tooltip.
- **Why:** without the Cards view, a branch row must say which card it belongs to, and the branch name alone is long and gets cut off in a narrow sidebar.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: Activity rows have short labels
- **Decision:** a row starts with the verb, or with "Blocked:" or "Failed:" and the reason. The description is the time only, and the tooltip has the full text.
- **Why:** in the narrow sidebar, rows started with the same words and were cut off before the useful part.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: "No branch yet" shows only where a card should have a branch
- **Decision:** a card without a branch says so only in a column that starts work, reviews or merges. A card with a branch always shows it.
- **Why:** it repeated on every card in Backlog and To Do, where no branch is expected.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: No status bar item
- **Decision:** KanbanLight adds nothing to the status bar.
- **Why:** it would need startup activation in every window. The Activity Bar icon is the entry point.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: Open PR is dropped from the sidebar
- **Decision:** the command `kanbanlight.openPr` and its inline button are gone.
- **Why:** the board keeps the PR chip and Open PR, and dropping it saves menu states.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: New card is removed from the sidebar title bar
- **Decision:** the Branches title bar has Open board and Settings. The palette command New Card stays; it adds the card to the first column and opens the board on the Board page.
- **Why:** Not recorded.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-28: Move to column is deferred
- **Decision:** this phase adds no way to move a card from its dialog.
- **Why:** it needs an optional column on `editCard`, because sending an edit and then a move is refused by the one-action-at-a-time rule, so it gets its own phase with its own tests.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** no keyboard way to move a card until then.
- **Source:** made-now.

### 2026-12-27: The board page has a toolbar, a Review drawer and toasts
- **Decision:** the left rail and the Branches and Activity pages are gone; the sidebar views replace them. A toolbar switches between Board, Overview and Settings. Filters and the steps are popovers. Review is a drawer on the right that stays closed for a card once closed. Notices are toasts: a plain ok one hides after 6 seconds, one with a button stays until dismissed.
- Error toasts also stay, until dismissed or the next action, because they say what to do next and nothing else repeats it.
- Choices made where the request left them open:
  - Closing the help counts as having seen it, so it does not open by itself again.
  - The page also remembers which notice was dismissed; otherwise every tab switch would show it again.
  - When the page kept by the tab and the one stored by the host differ, the host wins: Settings may have been opened from the sidebar while the tab was hidden.
  - The page is rebuilt after a tab switch (`retainContextWhenHidden` is not used), so a commit message not yet sent is lost with it. (Changed 2026-12-28: the page now keeps it; see `flow.md`.)
- **Why:** stranger test #2 said the board looked like a text file, and five rows of controls pushed the columns about 40% down the page. One slim toolbar gives the columns the room.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-27: One shared board per window, and one action at a time
- **Decision:** the panel and the sidebar views use one `Board`, created on first need. It tells listeners after every message and refresh. While an action runs, a second one from anywhere is refused with "Another KanbanLight action is running" and does not run later. Page and steps settings are not actions, so they are never refused.
- **Why:** two boards would overwrite each other in workspace storage, and two Git actions at once could leave the repository and the cards out of step.
- **Alternatives considered:** queueing the second action; rejected, because it would run later against a state the user has not seen.
- **Tradeoff accepted:** the user has to repeat a refused action.
- **Source:** made-now.

### 2026-12-27: Cards, branches and activity are native views in the Activity Bar
Cards view: superseded by "The sidebar has no Cards view".
- **Decision:** a KanbanLight container holds three native views. Their nodes are built in `tree.ts` without `vscode`; their commands send the same validated messages as the page. Branches are read from Git only while that view is visible. The activity view shows the latest 200 events.
- Choices made where the request left them open: in an untrusted folder the views show only a text, with a link to the board in Cards. A branch that is both current and stale shows the warning icon and says "current" in words. A notice from a sidebar action shows as a VS Code message when the panel cannot be seen.
- **Why:** stranger test #2 said the extension opened like any text file, not its own space. An Activity Bar icon with native lists gives it its own space.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-27: The page uses VS Code theme colours only
- **Decision:** `board.css` and `board.js` contain no hex, `rgb()` or `hsl()` colour, not even as a fallback, and a test fails on any. Labels were already stored by colour name, so only the CSS changed: `--vscode-charts-*`, `--vscode-terminal-ansiCyan` for teal and `--vscode-descriptionForeground` for grey.
- **Why:** the page then follows every theme, high contrast included.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** a label's exact shade depends on the theme.
- **Source:** made-now.

### 2026-12-27: A pull request merged on GitHub is an event of its own
- **Decision:** `prMerged` is logged when a card reaches a merge column because its pull request is merged. The first merge of any kind collapses the steps. "Remove PR link" on a card clears the link without a question, because Open PR finds the pull request again.
- **Why:** the Phase 2 hand test showed that a card with a PR link merged locally left the PR open on GitHub, so such a card now moves to a merge column (Done) only when GitHub says its PR is merged. That move is not a local merge, and a squash merge leaves the local branch looking unmerged, so the activity log needs its own event for it, and the steps count it as a first merge.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-27: A card with a pull request is merged on GitHub, never locally
- **Decision:** moving a card that has a PR link into a merge column runs no local merge. `gh pr view` must return the saved link: a merged pull request moves the card, an open or closed one does not. Cards without a PR link merge locally as before. Unsaved files in the repository block the move, as they block every other Git action.
- **Why:** `main` is protected, so a local merge into `main` could not be pushed. The pull request on GitHub is the merge.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-27: Open PR asks origin which branches it has
- **Decision:** the Git allowlist gains `ls-remote --heads origin <kl/ branch> <main or master>`. It runs before the Open PR question and again after it. A missing branch, a missing base or an unreachable origin stops before `gh pr create`.
- **Why:** the local remote-tracking refs can be out of date, and GitHub needs both branches to open a pull request.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-27: A fresh board opens on Board
- **Decision:** with no stored section the page is Board. A stored section is kept. This replaces "the Overview is the default page" in the 2026-12-24 entry.
- **Why:** the sample cards and steps that explain the board are on the Board page.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-27: The test-repo script pushes main itself
- **Decision:** with `--remote`, and only then, the script runs `git push -u origin main` to the remote it just set. It is never forced and never prompts for a password. A failed push keeps the repo and exits non-zero. This is the script's one network call.
- **Why:** a pull request needs `main` on GitHub, and pushing it was a step done by hand.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** made-now.

### 2026-12-24: The board explains itself with sample cards, a steps strip and drop hints
- **Decision:** a first open seeds three sample cards in To Do whose titles say what to do. The Board page has a three-step strip, an icon and colour per column action, and a hint on the column under a dragged card. The Overview lists branches, stale branches and cards with a PR link, with no charts.
- `kanbanlight.ui` holds whether the samples were dismissed and whether the steps are collapsed. It is validated and never exported. "Delete all data" resets it with the samples dismissed.
- Choices made where the request left them open:
  - Editing a sample card makes it a normal card, so removing the samples never loses what someone typed.
  - Only the first merge collapses the steps; opened again with "?", they stay open. A board that had merged before the strip existed starts collapsed.
  - While sample cards are on the board, the Overview points to the Board page, since a first open lands on the Overview.
  - The strip uses the names of the board's own columns, falling back to In Progress, Review and Done.
  - A card's own column shows no hint, because a drop there does nothing.
  - A start column shows its usual line instead of a branch name when Git cannot run or the title gives no name.
  - The Overview keeps the current branch, the counts and recent activity it already had. It reads commit dates through the `log` form already allowed, so the Git allowlist does not change.
- **Why:** the first test with a new person took 4 minutes because everything had to be read, and the steps were in another tab.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** the Overview is the default page, so opening the board now runs two Git reads per card branch.
- **Source:** made-now.

### 2026-12-23: The board can push a card branch and open a pull request, on github.com only
- **Decision:** the Git allowlist gains `push -u origin <kl/ branch>`, `remote get-url origin`, `remote get-url --push --all origin` and `rev-list --count refs/remotes/origin/<branch>..refs/heads/<branch>`. A second allowlist in `extension/src/github.ts` covers `gh auth status`, `gh pr view` and `gh pr create`, each in one exact form. Force, delete, refspecs with `+` or `:`, every other flag and every other remote are refused.
- `--repo` is always the owner and repository parsed from `origin`, so the pull request goes where the question said. Only github.com remotes count; anything else, GitHub Enterprise included, is "no GitHub remote".
- Push and Open PR ask first. After the answer every check runs again, and a remote that changed meanwhile is refused.
- Push and Open PR are refused when any push URL of `origin` differs from the URL in the question (`pushurl`, `pushInsteadOf`, or several push URLs). Credentials are ignored in the comparison.
- Choices made where the request left them open:
  - `gh` runs in the home folder with `GH_HOST=github.com`, so neither the open folder nor another configured host can redirect it.
  - An https remote with credentials in it is accepted; the credentials are removed before anything is shown.
  - Only GitHub's "no pull requests found" answer leads to creating one. Any other `gh pr view` failure stops.
  - A pull request that is closed or merged also counts as existing. The notice says its state.
  - Unsaved files in the repository block push and Open PR, as they block every other Git action.
  - `gh` is asked only once the branch is pushed, so its reasons show after "Push the branch first".
- **Why:** pushing is the first action that leaves the computer. Exact argument forms and a question that names the destination keep it to one branch and one place. Using the user's own `gh` means the extension never handles a token.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** someone who fetches over https and pushes over ssh cannot push from the board, even when both URLs are the same repository.
- **Source:** made-now.

### 2026-12-23: Labels and due dates on cards; the page filters, the host works out each card's state
- **Decision:** labels are made in the card dialog, named uniquely ignoring case, and coloured by one of eight names. Cards carry label ids and an optional due date. On every refresh the host marks each card overdue, due this week and its branch state; the page only filters. Filters are not stored.
- Merged means the branch exists, has nothing the default branch lacks, and the card is in a column that merges. When Git cannot be asked, a card with a branch is "unknown" and matches only "Any branch state".
- A card in the last column is never overdue, but still counts as due this week.
- The page's jsdom test sits in the root `test/` folder, because jsdom is a dependency of the root package and the extension adds none. The root `npm test` runs it.
- **Why:** colour names keep hex values and styles out of stored and imported data. Working out dates and branch state in the host uses one injected clock and the Git allowlist, so tests are deterministic.
- **Alternatives considered:** adding jsdom to the extension, which is a new dependency.
- **Tradeoff accepted:** the extension's own `npm test` does not run the page test.
- **Source:** made-now.

### 2026-12-22: Board schema 2 holds every Phase 2 field, and boards can be exported, imported and deleted
- **Decision:** the board schema goes from 1 to 2 once, with every Phase 2 field added now and empty by default: labels on the board, and labels, due date, pull request link and sample flag on each card. `migrate` in `extension/src/model.ts` upgrades a version 1 board on load and on import. A board from a newer schema is refused.
- Card descriptions already existed with a limit of 20,000 characters, so that limit stays.
- The activity log and the merge record get a version of their own, still 1. They shared the board's number, so raising it would have discarded every saved activity log.
- Export holds the board only: no activity and no merge record. Import and "Delete all data" ask first, run no Git, and are refused during a merge. They know about a merge from the last refresh, or from the stored merge record when the folder is not trusted.
- The export dialog starts in the home folder, so a board does not land in the repository by default.
- **Why:** one schema change means the labels, pull request and sample board work needs no further migration. Export, import and delete put users in control of data that otherwise lives only in VS Code's storage.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** recorded at the time.

### 2026-12-22: Stranger test 1 took 4 minutes, so Phase 2 makes the board visual
- **Decision:** the first test of Phase 1 with a new person missed the target: they found it good but took 4 minutes, against a target of 2. Phase 2 makes the board visual and puts the steps on the Board page. The test is run again after Phase 2 with a new person, with the same 2-minute target.
- **Why:** the board was not visual enough, so the person had to read everything, and the steps and features were in another tab with no tutorial.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** recorded at the time.

### 2026-12-22: The Git layer can commit and merge, and the board runs the card-to-merge loop
- **Decision:** the extension may also run `add`, `commit`, `merge`, `diff`, `log`, `rev-list`, `branch -d` and `merge --abort`. The allowlist checks the exact arguments of every command, not only the subcommand.
- Hooks: repository hooks run on commit and merge as they do in normal Git. That is acceptable only because the trust gate already blocks untrusted folders. Commit and merge get 60 seconds; a timeout is reported and never retried.
- Merge flow: a card is committed from a Review panel and merged with `--no-ff` from Done, after a question. A conflict is finished or aborted from the board. The branch is kept until the user deletes it.
- Choices made where the request left them open:
  - Abort asks first, because it discards edits made while fixing conflicts. It returns to the card's branch, and so does a merge Git refuses to start.
  - A merge is refused when a tag has the branch's name, or tracked files have changes, even if the branch has no commits of its own.
  - Commit is refused while a file is conflicted. Finish also checks conflicted files staged by hand, so a line of exactly `=======` is refused. Files with no markers, such as binary files, are committed as they are.
  - The Review panel shows whenever the current branch's card is in a review column; at most 1,000 files. Deleted files open their HEAD copy and new files open directly.
  - At most 10 conflicted files open by themselves.
  - Branches are deleted only while the default branch is checked out, after a question. A branch with no commits of its own counts as merged.
  - In the activity list, a Git command that errored or timed out, and a merge that stopped on a conflict, show as failed; every other refusal shows as blocked.
  - The test repo script refuses any folder it did not make, and `diverge` refuses while `main` is checked out.
- **Why:** the card-to-merge loop is the core of the product, and every new command is argument-checked so the extension still cannot rebase, reset, stash, push or force.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** recorded at the time.

### 2026-11-08: The extension records an activity log in workspace storage
- **Decision:** the extension records an activity log in workspace storage, capped at 1,000 events, with no file contents.
- **Why:** so the Overview and later charts have history, without storing anything from the repo.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** recorded at the time.

### 2026-11-07: Board data in workspace storage; columns carry a Git action; deleting a card keeps its branch
- **Decision:** board data lives in the workspace's VS Code storage (`context.workspaceState`). Columns carry an optional Git action from a fixed list. Deleting a card never deletes its Git branch.
- **Why:** board data stays out of the repo so switching branches never changes the board; deleting a card keeps its branch so no work is lost by accident.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** recorded at the time.

### 2026-11-06: The VS Code extension runs git through execFile
- **Decision:** the slice 1 extension calls the git binary directly through Node's `execFile`, with an argument array and no shell. Only an allowlist of subcommands can run (`rev-parse`, `symbolic-ref`, `status`, `show-ref`, `check-ref-format`, `switch`; extended by "2026-12-22: The Git layer can commit, merge and delete merged branches"). It uses the same git binary as VS Code's built-in Git extension, falling back to `git` on PATH.
- **Also:** card branches start from the repo's default branch (local `main`, else `master`; if neither exists the move is blocked), not from HEAD. Unsaved files inside the repo block every Git action, whatever the auto save setting.
- Untrusted workspaces: no Git command runs until the folder is trusted, because repo configuration can make Git run arbitrary programs.
- **Why:** card titles are untrusted text, so no title may reach a shell; an argument array plus a subcommand allowlist means the extension cannot rebase, reset, clean, stash, force or push. Git code with no `vscode` import can be tested against real repos.
- **Alternatives considered:** Not recorded.
- **Tradeoff accepted:** Not recorded.
- **Source:** the execFile choice was written after the fact, from the code and its comments; the default-branch and unsaved-files rules were recorded at the time.

### 2026-10-22: A website and a desktop app from one codebase
- **Decision:** KanbanLight ships as a website and as a desktop app, built from the same code.
  - The website stays zero-install and keeps boards in the browser (IndexedDB). It may later start offline through a service worker. It works without the CLI.
  - The desktop app exists for what a browser cannot do well: reading the user's git repository, and owning the connection to the CLI directly. It replaces the WebSocket bridge between the CLI and a browser tab.
  - The desktop shell comes after 0.1.0. Whether it is built with Tauri or Electron is decided then.
  - Versions: 0.2 becomes "desktop app, and the CLI talks to the desktop app" instead of a reworked browser bridge. Git linking (0.5) is desktop-only.
- **Why:** a browser cannot do two things well: read the user's git repository, and own the connection to the CLI. The bridge between a browser tab and the CLI needs pairing, origin checks and a relay process to be safe; a desktop app can do both directly, while the website stays the zero-install way to try KanbanLight.
- **Alternatives considered:** keeping the browser bridge and reworking it with pairing and request/reply messages; letting the CLI serve the web app itself; a website only, with git features done entirely in the CLI.
- **Tradeoff accepted:** two builds to test and release; the website and the desktop app keep separate boards, so moving a board between them needs export and import; git features never come to the website.
- **Source:** recorded at the time.

### 2026-10-22: Board storage behind one interface
- **Decision:** the new data layer talks to storage only through one interface. An IndexedDB implementation serves the website; a file-based implementation can be added for the desktop app without changing the rest of the code. An in-memory implementation is used in tests. Writes go through one call that applies a batch of changes all at once. Validation, ids, timestamps and history rules sit above the storage implementations, so every implementation gets them. The single-writer lock and the change notifications between tabs are separate interfaces with their own browser and desktop versions. The same test suite runs against every storage implementation.
- **Why:** the desktop app needs to keep boards somewhere other than IndexedDB, and the data layer is the riskiest code in the project; one interface with one shared test suite means a new storage implementation is checked by the same tests before anything depends on it.
- **Alternatives considered:** writing the data layer directly against IndexedDB and adding a file-based layer when the desktop app arrives.
- **Tradeoff accepted:** a second implementation (in memory) and a shared test suite to maintain; the interface cannot use IndexedDB-specific features such as cursors or indexes directly.
- **Source:** recorded at the time.

### 2026-10-20: Test tooling moves to Vitest 5, Vite 6 and tsx 4
- **Decision:** both packages move from Vitest 3 to Vitest 5. The web app moves from Vite 5 to Vite 6.4, because Vitest 4 and 5 need Vite 6.4 or later. The CLI moves from tsx 3 to tsx 4, and `@types/node` from 20 to 22 because Vitest 5 accepts only `@types/node` 22 or 24 and later. Lockfiles are written with npm 10 so that Node 22's npm can read them.
- **Why:** to clear the dev-dependency audit findings (tinypool critical, `@vitest/mocker`, esbuild through tsx 3 and Vite 5) with deliberate major upgrades instead of `npm audit fix --force`. None of these findings affected the production audit that CI runs (`--omit=dev --audit-level=high`).
- **Alternatives considered:** Vitest 4.1.12, which fixes the same findings and accepts `@types/node` 20 but is not the current major; Vite 7.3, one major further than Vitest needs; keeping the web app on Vitest 3 to avoid changing the production build.
- **Tradeoff accepted:** the production build now comes from Vite 6. The main JS bundle grew by about 1%. The Vercel preview must be checked before merge. No config or test changes were needed.
- **Source:** recorded at the time.

### 2026-10-17: The CLI rejects extra words instead of joining them
- **Decision:** every `kb` command refuses positional arguments it does not expect. `kb add Fix login bug` is an error that names the extra words, exits with code 1 and sends nothing; a title with spaces must be quoted.
- **Why:** the CLI used to ignore extra words, so an unquoted title was cut to its first word (`kb add Fix login bug` made a card titled "Fix") and the command still reported success. Joining the words instead would hide typos, such as a missing quote.
- **Alternatives considered:** joining the extra words into the title.
- **Tradeoff accepted:** titles with spaces must be quoted.
- **Source:** recorded at the time.

### 2026-10-17: The bridge refuses web pages except the local web app
- **Status:** in force until the browser bridge is removed in 0.2.
- **Decision:** the bridge refuses every web page except the web app served on `http://localhost` or `http://127.0.0.1` at port 5173 (`npm run dev`) or port 4173 (`npm run preview`). The hosted site is refused. Connections without an `Origin` header, such as the CLI's, are accepted, so any program on this computer can still connect. There is no option to allow another origin in 0.0.2.
- **Why:** part of locking down the bridge in the 0.0.2 patch; "2026-10-17: Rebuild plan" records that "the open bridge is the biggest security risk". A fixed list is the smallest safe change for a patch; configurable access comes with pairing in 0.2.
- **Alternatives considered:** an `--allow-origin` flag, deferred to 0.2.
- **Tradeoff accepted:** if Vite falls back to another port (for example 5174 because 5173 is busy), the bridge refuses the page. The CLI README says to use the default dev port.
- **Source:** recorded at the time.

### 2026-10-17: Remote images are blocked on the hosted site
- **Decision:** the hosted site's content security policy allows images only from the site itself and `data:` URLs (`img-src 'self' data:`). Images from other sites in card descriptions do not load there.
- **Why:** a remote image can be used as a tracking pixel and reveals the viewer's IP address to the image's host.
- **Alternatives considered:** allowing remote images (they loaded before 0.0.2).
- **Tradeoff accepted:** cards that showed remote images show them no longer on the hosted site.
- **Source:** recorded at the time.

### 2026-10-17: Recovery screen offers a download, not a reset
- **Decision:** when the board cannot be displayed, the app shows a recovery screen with a download of what it has stored in this browser and an instruction to clear the site's data to start over. There is no Reset button.
- **Why:** a reset needs a destructive confirmation dialog and more code. "Delete all data" in Settings comes later.
- **Alternatives considered:** a Reset button on the recovery screen.
- **Tradeoff accepted:** starting over means clearing site data in the browser's settings.
- **Source:** recorded at the time.

### 2026-10-17: A current-branch pointer to a missing branch is kept as `recovered`
- **Decision:** if the stored current branch is not in the branch list, the app lists it as a branch named `recovered` (or `recovered-2` and so on if that name is taken) instead of falling back to `main`.
- **Why:** an earlier CLI bug could leave such a pointer. Without a listed branch, the next switch would overwrite `main` with that branch's cards.
- **Alternatives considered:** falling back to `main`, the old behaviour, which let the next switch overwrite `main`.
- **Tradeoff accepted:** boards where `main` was already overwritten cannot be repaired; the README says so under Known issues.
- **Source:** recorded at the time.

### 2026-10-17: `kb branch -b` stays as a no-op until 0.2; usage errors exit with code 1
- **Decision:** `-b` is still accepted and makes no difference, because the board always switches to a new branch. Usage errors (unknown option values, extra words, blank names, invalid ports) exit with code 1, commander's default.
- **Why:** existing scripts that pass `-b` do not start failing. Code 1 is commander's default and matches the documented behaviour; separate exit codes come with replies from the board in 0.2.
- **Alternatives considered:** removing `-b` now (it goes with `switch -c` in 0.2); exit code 2 for usage errors.
- **Tradeoff accepted:** a flag that does nothing stays until 0.2.
- **Source:** recorded at the time.

### 2026-10-17: Rebuild plan
- **Status:** amended by "2026-10-22: A website and a desktop app from one codebase": the 0.2 bridge rework (pairing, one connected web app, reconsidering the CLI serving the web app) is replaced by the desktop app; npm workspaces with a shared protocol package arrive with the desktop app; the versions line changes as described there. Import moves to 0.2 and "Delete all data" to the redesign. `kb branch <name> [<from>]` and CLI support for the new branch commands come with the desktop app in 0.2, not through the browser bridge; the "From" choice in the web app is unchanged. The service worker comes in a 0.1.x release.
- **Decision:** how KanbanLight is rebuilt after 0.0.1, and in what order.
  - **Data**
    - Commits are full board states (cards and columns) linked to their parent commits. A branch is a pointer to a commit. Each branch has a working copy and a short log of recent changes with their previous values, used only for undo and cleared at every commit.
    - Every branch has one internal id, and branch names are unique per board. Every entry point (web app, CLI, dialogs) turns a name into that id.
    - The current-branch pointer is stored in IndexedDB, in the same transaction as the board data. Every record carries a board id and a branch id.
    - All changes, from the web app, the CLI and dialogs, go through one command queue.
    - Only one tab can write. A second tab shows "This board is open in another tab", is read-only, and has a "Use here" button that takes over.
    - Board data moves to a new IndexedDB database instead of upgrading the old one. On first run, each real branch's latest snapshot becomes a root commit, with its parent taken from the branch list and `main` as the root. The old database stays untouched for one release. If migration fails, the app starts fresh, keeps the old data, and offers a download of it. Broken branches created through the CLI are not migrated.
    - App state lives in Zustand v5 as a view of the data, written only by the command layer.
    - Commits are automatic, with no commit message in 0.1. A commit is written when a branch is created, before and after a merge, when switching away from a branch with changes, and before taking a card from another branch or discarding a branch. The working copy saves continuously.
    - Deleting a card removes it from the branch's working copy; history keeps it until the branch is deleted and its unreachable commits are cleaned up. Settings get a "Delete all data" control. Export saves the current state by default, with history as an option. The delete confirmation says that history keeps the card.
    - Multiple boards come last. The data model is scoped by board from the start, so adding them is not a migration.
  - **Compare and merge**
    - A comparison is chosen explicitly ("Compare idea with main"), defaulting to the branch's parent. It reads live state, updates on every change, and ends when you switch.
    - Labels say which side made a change: "Added on idea", "Changed on idea", "Removed on idea", the same set for the other branch, and "Changed on both" for conflicts. A list of changes sits next to the board. When there are no differences, the app says so in a sentence. "Done" ends the comparison.
    - Merge is three-way at card level, and merges automatically when the two sides changed different fields of the same card. A conflict is the same field changed on both sides, or one side deleting a card the other edited. Merge starts from the comparison ("Merge idea into main"), with a preview of how many cards will change. Conflicts are resolved per card ("Keep main's" / "Keep idea's"). The result is a merge commit with two parents; the branch is kept, with an offer to delete it.
    - Discard deletes a branch from the same view and states how many changes will be lost.
    - Not in 0.1: merging into a branch other than the one being compared, and partial merges.
    - The new-branch form gets a "From" choice for which branch to branch from, defaulting to the current branch. The CLI gets `kb branch <name> [<from>]`.
    - No collaboration in this plan. Exchanging a branch as a file may be considered after import exists.
  - **Interface**
    - No permanent sidebar: "New card" and the branch switcher move into the header, where the current branch name is the most prominent element. All five columns fit on a laptop screen without horizontal scrolling. Columns size to their content; the board scrolls as a whole, with sticky column headers.
    - A click, or Enter or Space on a focused card, opens it. The editor has Write and Preview tabs, closes with Esc or a click outside, and asks before discarding unsaved edits.
    - On phones: one column at a time with a column switcher, readable cards, full-screen dialogs, and a "Move to" menu instead of drag-and-drop.
    - Dialogs, menus, popovers, tooltips, tabs, toasts and radio groups come from Radix UI Primitives, and drag-and-drop from dnd-kit. Their focus and keyboard behaviour is checked before they are adopted.
    - Product direction rule 9 is amended: tooltips show on hover and on keyboard focus only, the accessible name matches the tooltip text, Esc dismisses a tooltip, it hides on activation and when a dialog opens, and native `title` attributes are not used.
    - First visit opens a seeded sample board, including a ready-made branch `try-idea` that differs from `main` in a few cards, with the two lines from rule 7 above it (the second only once tooltips follow the amended rule 9). Settings get "Restore sample board". The guided tour is removed.
    - Words: branch, switch, compare / comparison, current branch, "Stop comparing", You. In the CLI, `switch` is primary with `checkout` as an alias, `compare` is primary with `diff` as an alias, and `compare --stop` is primary with `exit-diff` as an alias.
    - A privacy line in the app footer, from the redesign on.
  - **Bridge and CLI**
    - First, in the 0.0.2 patch: the bridge listens on `127.0.0.1` only, accepts only local web-app origins, limits message size and stops logging message contents; the web app validates every message. The hosted site never connects to the bridge; only a page served from `localhost` or `127.0.0.1` does. The content security policy does not allow `ws:`.
    - Then, in 0.2: a command router with JSON-RPC 2.0 messages, pairing between the CLI and the web app, one connected web app (the tab that holds the write lock), and replies only after a command is saved. Having the CLI serve the web app itself is reconsidered at that point.
    - The CLI is bundled into one file and published as `@vardaanbazaz/kanbanlight-cli`, marked private until then, with `engines` set and the `kb` command name kept.
  - **Process**
    - Tests use Vitest, jsdom, fake-indexeddb and fast-check, including a randomized property test written against a driver interface so it survives the rewrite. Regression tests for the known data bugs go in first, marked as expected failures. Playwright covers a few end-to-end journeys, plus one WebKit run per release.
    - `build` runs the type check and `vite build`. CI runs on every push. All rebuild work happens on branches with Vercel preview deployments, and merging to `main` is the release. Production stays on 0.0.1 / 0.0.2 until 0.1.0. Prettier is applied in one separate commit listed in `.git-blame-ignore-revs`. npm workspaces with a shared protocol package arrive with the bridge rework.
    - `vercel.json` adds security headers, long-term caching for built assets and an explicit build command, with no catch-all rewrite. The page gets a description and link-preview text now, and a preview image after the redesign. The app asks the browser for persistent storage on the first real write.
    - The app may later start offline through a service worker, after 0.1.0, with a "new version available" prompt.
    - The new data layer is built as tested modules alongside the old code, then the app switches over in one change on a branch. There is no long-lived parallel interface.
    - Undo: card delete gets "Undo" in its notice with the redesign, replacing the browser's confirm dialog; full single-step undo per branch comes in 0.4.
    - Versions: 0.0.2 is a safety patch; 0.1.0 is the core loop including merge; then 0.2 bridge, 0.3 export/import, 0.4 cherry-pick and undo, 0.5 git linking, 0.6 multiple boards.
- **Why:**
  - Data: merging, taking a card from another branch and history all become functions of plain board states, and the merge base comes from parent links. A new database means a code rollback can never leave the page blank, and the old data survives a failed migration.
  - Compare and merge: labels must say which side made a change, because the old labels were easy to misread. Without merge, the loop stops at compare; collaboration needs accounts and a server, which is a different product.
  - Interface: someone seeing the board for the first time must understand it within minutes on a laptop, and it must not break on a phone. Hand-built dialogs and overlays have repeatedly failed on focus and keyboard use, so tested libraries supply them.
  - Bridge and CLI: nobody running the CLI needs the hosted page, and the open bridge is the biggest security risk. The CLI must be safe and reliable before git features are built on it.
  - Process: the riskiest part, the data, gets tests before anything depends on it, and a merge to `main` becomes the release gate. 0.1.0 waits for merge so the first redesigned release does not end at a comparison with nothing to do next.
- **Alternatives considered:**
  - Event-sourced storage: rejected, because it needs replay and schema changes forever, and conflicts between individual operations are harder to explain.
  - Upgrading the old database in place: rejected, because rolling back the code could then leave the page blank, and old open tabs could block the upgrade.
  - A fresh start without migration: rejected, because existing boards would be lost.
  - React Aria: stronger accessibility defaults, but a heavier API.
  - Hand-built dialogs: rejected, because the earlier hand-built overlays were not accessible.
- **Tradeoff accepted:**
  - a second tab is read-only;
  - the CLI cannot be used from the hosted site;
  - 0.1.0 waits for merge, which leaves a long gap without a visible release.
- **Source:** recorded at the time.

### 2026-10-16: Remove the `feature/*` preservation branches; the tag keeps the parked code
- **Decision:** delete `feature/ai-assist`, `feature/cli-sqlite`, `feature/wasm-plugins` and `feature/yjs-collab`, locally and on GitHub. The parked code stays available under the tag `pre-audit-2026-09`.
- **Why:** all four branches pointed at the same commit as the tag, so they held nothing extra. Each one also showed the old README, which described features that never worked, one click from the repository page.
- **Alternatives considered:** keeping the branches and mentioning them in the CHANGELOG.
- **Tradeoff accepted:** the parked work is found through a tag rather than a branch list.
- **Source:** recorded at the time.

### 2026-10-04: Product direction
- **Status:** rule 9 amended by "2026-10-17: Rebuild plan" (not built yet); rule 6 amended by "2026-10-22: A website and a desktop app from one codebase" (the desktop app, not the CLI, reads the user's repository; git integration is desktop-only).
- **Decision:** ten rules for what KanbanLight is and in what order it is built:
  1. Drag-and-drop and card ordering within a column are table stakes, ranked alongside merge.
  2. One board with five fixed columns for now. Every record carries a board id, so multiple boards later is an addition, not a migration. Multiple boards come after merge.
  3. Local-first: no accounts and no backend. A full export and import of the whole board (cards, branches, history) is required.
  4. Desktop-first. On phones the page must not break and cards must be viewable.
  5. The CLI's role grows. It must be safe and reliable before git features are built on it.
  6. Git integration means local integration: the CLI reads the user's repository and links commits and branches to cards. No GitHub API, no OAuth, no server.
  7. A seeded sample board replaces the guided tour, with two lines: "Create a branch, change something, compare." and "Hover or focus any icon to see what it does."
  8. The UI uses the words branch, switch and compare. The CLI keeps `checkout` and `diff` as aliases. There is one identity name, "You".
  9. Every icon-only control has a tooltip and an accessible name. Text buttons get no tooltip. No control exists without an action.
  10. History and time travel come after merge. The data model must not rule them out.

  Loop features to add besides merge: delete a branch, rename a branch, bring one card over from another branch, undo the last change.

  Out of scope for now: accounts, a backend, the GitHub API, custom columns, real-time collaboration, plugins, AI features.
- **Why:** the product is for developers who think in git, and it must be understandable within minutes by someone seeing it for the first time.
  - Decision 1: drag-and-drop is expected of any Kanban board.
  - Decision 3: local-first is not credible without a full export.
  - Decision 5: git integration runs through the CLI.
  - Decision 9: the owner wants every button explained on hover, as the old tour did.
  - Other reasons: not recorded.
- **Alternatives considered:**
  - Decision 6: a GitHub API integration (rejected in favour of local integration).
  - Decision 2: multiple boards now (deferred).
  - Others: not recorded.
- **Tradeoff accepted:** most of these are not built in 0.0.1. The guided tour still ships until the redesign.
- **Source:** recorded at the time.

### 2026-10-04: Keep the IndexedDB database at version 2 and keep the `plugins` store after parking plugins
- **Status:** superseded by "2026-10-17: Rebuild plan" (not built yet; 0.0.1 still works as described here).
- **Decision:** `openDB('kanban-light', 2)` is unchanged, and the `plugins` object store is still created, although the plugin system is parked.
- **Why:** bumping to version 3 would make the parked code's `openDB(…, 2)` fail with `VersionError` for every existing user. Dropping only the store-creation line would leave users who arrive after parking without the store, so un-parking would break for them.
- **Alternatives considered:** bump to version 3 and delete the store; delete only the store-creation line.
- **Tradeoff accepted:** existing users keep inert plugin records and their storage cost.
- **Source:** written during the parking work.

### 2026-10-04: Park unfinished subsystems instead of shipping them (released as 0.0.1)
- **Decision:** remove from `main`:
  - Yjs collaboration;
  - WASM plugins;
  - AI-assisted card creation;
  - the CLI's SQLite side;
  - the branch merge UI;
  - the unused event-sourcing layer.

  Their code is preserved under the tag `pre-audit-2026-09`.
- **Why:** the shipped app should contain only working features. None of these worked end to end.
- **Alternatives considered:** finishing them in place; shipping them labelled "experimental" (considered for merge only).
- **Tradeoff accepted:** fewer advertised features; merge has to be rebuilt from scratch.
- **Source:** recorded at the time.

### Date not recorded: CLI talks to the app through a local WebSocket broadcast bridge
- **Status:** superseded by "2026-10-17: Rebuild plan" and "2026-10-22: A website and a desktop app from one codebase" (not built yet; 0.0.2 still works as described here).
- **Decision:** `kb serve` runs a `ws` server on port 8080 that rebroadcasts every message. Other `kb` commands are one-shot clients. The browser tab connects to the bridge.
- **Why:** not recorded.
- **Alternatives considered:** a CLI with its own SQLite store. It was built, then parked, because it never synced with the browser.
- **Tradeoff accepted:** commands do nothing unless `kb serve` and a browser tab are both running. Bridge security limits are listed under Known issues in the README.
- **Source:** written after the fact from the code.

### Date not recorded: Branches stored as full per-branch snapshots
- **Status:** superseded by "2026-10-17: Rebuild plan" (not built yet; 0.0.1 still works as described here).
- **Decision:**
  - A switch saves a snapshot of the current board and loads the target branch's latest snapshot.
  - Compare is a two-way diff of the current cards against the target's latest snapshot.
  - Branch metadata lives in `localStorage`; board data lives in IndexedDB.
- **Why:** not recorded.
- **Alternatives considered:** not recorded.
- **Tradeoff accepted (as it turned out):**
  - there is no merge base in use;
  - a diff cannot say which side made a change;
  - branch metadata and data are split across two storage systems.
- **Source:** written after the fact from the code.

### Date not recorded: Hand-rolled Zustand-style store instead of the `zustand` package
- **Status:** superseded by "2026-10-17: Rebuild plan" (not built yet; 0.0.1 still works as described here).
- **Decision:** `src/store/useKanbanStore.ts` implements a small Zustand-like API on React's `useSyncExternalStore`.
- **Why:** not recorded. The first commit message names Zustand, so the package was replaced at some point.
- **Alternatives considered:** the `zustand` package.
- **Tradeoff accepted:** no middleware or devtools; custom code to maintain.
- **Source:** written after the fact from the code.

### 2026-08: React 18, Vite, TypeScript, Tailwind CSS, IndexedDB through `idb`
- **Decision:**
  - a single-page React 18 app built with Vite;
  - styled with Tailwind CSS and its typography plugin;
  - icons from `lucide-react`;
  - markdown through `react-markdown` and `remark-gfm`;
  - data in IndexedDB through `idb`.
- **Why:** not recorded.
- **Alternatives considered:** not recorded.
- **Tradeoff accepted:** data lives in one browser profile unless exported.
- **Source:** written after the fact from the code and the earliest commits.
