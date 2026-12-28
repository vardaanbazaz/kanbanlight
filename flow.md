# Execution flow

How execution moves through KanbanLight 0.0.2. This describes the current code; it will be replaced at the Stage 3 cutover, when the app starts using the new data layer (last section). There are two programs. One is the browser app in `src/`. The other is the optional `kb` CLI in `cli/`, which talks to the app over a local WebSocket bridge.

## Entry points

| Entry | Started by | File |
|---|---|---|
| Browser app | `npm run dev` / `npm run build` (Vite), loads `index.html` | `index.html`, then `src/main.tsx` |
| CLI | `npx tsx src/index.ts <command>` from `cli/` (written `kb <command>` below; `kb` is not installed by any step) | `cli/src/index.ts` |
| CLI bridge server | `kb serve` (alias `kb start`), default port 8080 | `cli/src/server.ts:startCliServer` |
| VS Code extension (slice 2b) | the KanbanLight views in the Activity Bar, or the commands "KanbanLight: Open Board", "New Card" and "Open Settings", in an Extension Development Host | `extension/src/extension.ts:activate` |
| Test repo (development) | `npm run test-repo [-- history \| -- diverge <repo> \| -- --remote <owner/repo>]` from `extension/` | `extension/scripts/test-repo.mjs` (with `--remote` it also runs `git push -u origin main`, its only network call) |

The app has no routes. It is a single page. There are no background jobs except the bridge reconnect timer (below), which runs only on a page served from `localhost` or `127.0.0.1`.

## Browser app: startup order

1. `index.html` loads `/src/main.tsx`.
2. Module evaluation creates singletons before React renders:
   - `src/services/BranchingService.ts:branchingService`. The constructor runs `loadBranches()`, which reads `localStorage['kanban-branches']`:
     - missing: creates and saves the `main` branch;
     - not JSON, or not `[id, {id, name}]` pairs with a text pointer (`readSavedBranches` returns `null`): sets `loadError`, keeps the list empty and never saves, so the stored value is kept;
     - pointer to a branch that is not listed: `keepUnknownPointer` adds it as a branch named `recovered` (or `recovered-2`, …) with parent `main`, and saves. A pointer to a missing `main` recreates `main` instead (`createMainBranch`).
   - `src/services/DatabaseService.ts:databaseService` (no I/O yet).
   - `src/services/CliSyncService.ts:cliSyncService` (port 8080, not connected yet).
   - `src/store/useKanbanStore.ts:useKanbanStore`, a hand-rolled Zustand-style store on `useSyncExternalStore`.
3. `src/main.tsx` renders `<App/>` inside `StrictMode` and `src/components/RecoveryScreen.tsx:RecoveryBoundary`. In dev mode, StrictMode runs effects twice. If any render below throws, the boundary replaces the page with `RecoveryScreen:RecoveryView`, which uses no store or provider. Its "Download data" button runs `RecoveryScreen:downloadData`: it reads every IndexedDB `kanban-light` object store read-only (opening with no version, and aborting the upgrade if no database exists so none is created) plus every `localStorage` key starting with `kanban`, and saves them as `kanbanlight-data-<date>.json`. Nothing is written or deleted.
4. `src/App.tsx:App` renders `RecoveryScreen:RecoveryView` instead of the board when `branchingService.loadError` is set, so the store never initialises over an unreadable branch list. Otherwise it renders `ThemeProvider`, then `KanbanBoard` and `CommandPalette`.
5. `src/components/KanbanBoard.tsx:KanbanBoard` runs `useEffect` → `useKanbanStore:initializeStore`:
   - `DatabaseService:initialize` opens IndexedDB `kanban-light` v2 and creates stores in `upgrade`.
   - `DatabaseService:getAllBoards`. If there is none, it creates `default-board` (`saveBoard`).
   - `DatabaseService:getCardsByBoard` and `getEventsByBoard`.
   - It builds the local user (`name: 'You'`).
   - `CliSyncService:connect` returns at once unless the page's hostname is `localhost` or `127.0.0.1`, so the hosted site never opens a socket. Otherwise it opens `ws://127.0.0.1:8080` and, on close, reconnects every 3 s (`scheduleReconnect`). `isCliConnected` is written only when it changes (`setConnected`).
   - `activeBranchId` comes from `BranchingService:getCurrentBranch`.
   - If the branch has no snapshot (`DatabaseService:getLatestSnapshotByBranch`), it calls `useKanbanStore:createSnapshot`.
6. `KanbanBoard` opens `GuidedTour` on first visit, when `localStorage['kanbanlight-tour-completed']` is not `'true'`.

## Browser app: main user actions

| Action | UI entry | Call chain |
|---|---|---|
| Add card (column) | `Column.tsx` add button | `useKanbanStore:createCard` → `DatabaseService:saveCard` → `useKanbanStore:dispatchBoardEvent` → `DatabaseService:saveEvent` |
| Add card (modal) | sidebar Quick Actions "New card" (or palette) → `SmartCardCreator.tsx` | `KanbanBoard:handleCreateCard` → `useKanbanStore:createCard` |
| Open / expand card | `Card.tsx:handleCardClick` (double-click opens, single click expands) | opens `CardDetailModal.tsx` |
| Edit / move / delete | `CardDetailModal.tsx` | `useKanbanStore:updateCard` / `deleteCard` → `DatabaseService:saveCard` / `deleteCard` → `dispatchBoardEvent` |
| Open Branch Manager | header button, sidebar "Manage Branches", or palette | `useKanbanStore:setShowBranchManager(true)` → `KanbanBoard` renders `BranchManager.tsx` |
| Create branch | `BranchManager.tsx:handleCreateBranch` | `BranchingService:createBranch` → `useKanbanStore:createSnapshot` → `useKanbanStore:switchBranch` |
| Switch branch | `BranchManager.tsx` switch button | `BranchingService:switchBranch` → `useKanbanStore:switchBranch` → `createSnapshot` (current) → `DatabaseService:getLatestSnapshotByBranch` (target) → `DatabaseService:syncActiveBoardCardsAndEvents` → `BranchingService:setActiveBranchId` |
| Compare | `BranchManager.tsx` compare button | `useKanbanStore:startBranchDiff`, which diffs the in-memory cards against the target's latest snapshot. `Column.tsx` reads `branchDiff` and renders `Card` with `diffStatus` |
| Exit compare | banner button in `KanbanBoard.tsx` | `useKanbanStore:exitDiffMode` |
| Export | header Database button in `KanbanBoard.tsx` | inline handler serializes the store's `events` array only (not cards, branches or snapshots) → Blob download `kanban-export-<ts>.json`. `DatabaseService:exportData` exists but nothing calls it |
| Command palette | Ctrl/Cmd+K (`CommandPalette.tsx`) | `setShowSmartCardCreator` / `setShowBranchManager` / other actions |
| Theme | header toggle | `ThemeProvider.tsx:toggleTheme` → `localStorage` |
| Branch names in the header badge and compare banner | `KanbanBoard.tsx:branchName` | `BranchingService:getBranches`, falling back to the id |

Storage split: branches and the active branch id live in `localStorage` (`BranchingService`). Cards, events, boards and per-branch snapshots live in IndexedDB (`DatabaseService`).

## CLI flow

1. `cli/src/index.ts` parses argv with `commander`. Usage errors exit 1 before anything is sent: extra arguments (`allowExcessArguments(false)`), a priority or column outside `.choices()`, an empty or blank title or branch name (`required`), and a `serve -p` value that is not a port from 1 to 65535 (`parsePort`).
2. `kb serve` → `cli/src/server.ts:startCliServer` → `CliBridgeServer:start`. This is a `ws` `WebSocketServer` bound to `127.0.0.1` with a 64 KiB `maxPayload`. Its `verifyClient` accepts a connection with no `Origin` (the CLI) or from `http://localhost` / `http://127.0.0.1` on ports 5173 and 4173, and refuses the rest. The banner is printed from the `listening` event; an `error` event (for example `EADDRINUSE`) prints "Couldn't start the bridge: …" and exits 1 (`failToStart`). Every message that is a JSON object is broadcast to all open clients and logged as `Relayed <type> to <n> clients`; anything else is dropped.
3. Every other command (`switch`/`checkout`, `add`, `branch [-b]`, `compare`/`diff`, `exit-diff`) → `cli/src/commands/index.ts:<command>` → `cli/src/services/BridgeClient.ts:sendToBridge`. That opens a socket to `ws://127.0.0.1:8080`, sends one JSON message and closes. If the bridge is down it returns `false` after a 1.2 s timeout, and the command sets `process.exitCode = 1` (so does an unexpected error). A success line only says the command was sent. `branch -b` sends one `CREATE_BRANCH` and nothing else.
4. The bridge broadcasts to the browser → `src/services/CliSyncService.ts:onmessage` → `src/services/bridgeProtocol.ts:parseBridgeFrame`, which checks the frame (size, JSON object, known type, no extra keys, field types and lengths, known column and priority). A rejected frame logs one `console.warn` with the reason (never the frame) and changes nothing. An accepted frame goes to `CliSyncService:handleCommand`:
   - `SWITCH_BRANCH` → `bridgeProtocol:resolveBranch` → `BranchingService:switchBranch`
   - `CREATE_BRANCH` → `BranchingService:createBranch` (then `switchBranch` if `checkout`)
   - `COMPARE_BRANCH` → `bridgeProtocol:resolveBranch` → `useKanbanStore:startBranchDiff`
   - `EXIT_DIFF` → `useKanbanStore:exitDiffMode`
   - `CREATE_CARD` → `useKanbanStore:createCard`
   - `HANDSHAKE_ACK` (the bridge's greeting) → ignored

`resolveBranch` takes the CLI's branch name or id: an exact id wins, otherwise the name must belong to exactly one branch. An unknown or shared name logs one `console.warn` and changes nothing.

```mermaid
flowchart TD
  html[index.html] --> main[src/main.tsx]
  main --> RB[RecoveryBoundary] --> App[App.tsx] --> KB[KanbanBoard.tsx]
  RB -->|render error| RV[RecoveryView: download only]
  App -->|branch list unreadable| RV
  App --> CP[CommandPalette.tsx]
  KB -->|useEffect| init[useKanbanStore:initializeStore]
  init --> DB[(IndexedDB via DatabaseService)]
  init --> WS[CliSyncService:connect]
  KB --> Col[Column.tsx] --> Card[Card.tsx] --> Modal[CardDetailModal.tsx]
  Modal --> store[useKanbanStore actions] --> DB
  KB --> BM[BranchManager.tsx] --> BS[BranchingService] --> LS[(localStorage)]
  KB -->|branch names| BS
  BS --> store
  BM -->|compare| diff[useKanbanStore:startBranchDiff]
  kb[kb CLI cli/src/index.ts] --> cmds[cli/src/commands] --> BC[BridgeClient:sendToBridge]
  BC --> srv[kb serve: CliBridgeServer] --> WS
  WS --> parse[bridgeProtocol:parseBridgeFrame] --> handle[CliSyncService:handleCommand] --> store
```

## Data layer (built, not yet used by the app)

Stage 2 of the rebuild added a new data layer in `src/domain`, `src/storage`, `src/commands` and `src/platform`. Nothing above imports it, so it is on no execution path and the built app does not contain it. Its tests are its only callers until the Stage 3 cutover, which rewrites the rest of this file.

**Opening a board.** Whoever opens a board (the app at the cutover, a test today) calls `src/commands/service.ts:createBoardService` with a `Platform`: a storage adapter, a writer lock, a change feed, a clock, an id source and, on the web only, a 0.0.2 data source. The web versions are `src/platform/web/indexeddb.ts:indexedDbStorage` (database `kanbanlight`), `locks.ts:webLock` (Web Locks), `feed.ts:broadcastFeed` (BroadcastChannel) and `legacySource.ts:legacyWebSource`. Tests use `src/storage/memory.ts:memoryStorage` and `src/commands/ports.ts:memoryLockHub` / `memoryFeedHub`.

1. `createBoardService` wraps the adapter in `src/storage/checked.ts:checked`, which checks every record read and every change written, then calls the adapter's `open`.
2. It asks for the writer lock. The first instance (tab) gets it; any other is read-only and follows the writer through the change feed.
3. `load` reads the oldest board. On an empty store the writer calls `src/commands/bootstrap.ts:createFirstBoard`:
   - with no 0.0.2 data source, or a `migration` meta marker already stored: `src/domain/history.ts:createBoard` (board, `main`, root commit, empty working copy);
   - otherwise `legacyWebSource().read` reads IndexedDB `kanban-light` and the `kanban*` localStorage keys without writing (no data: a new board);
   - `src/domain/legacy.ts:convertLegacy` turns the 0.0.2 data into new records and a list of what it changed. An unreadable branch list gives a new board and a `failed` marker. Otherwise every converted change is checked (`checked.ts:checkChange`) and stored in one batch with the `migration` marker. A read or store that fails writes nothing and fails the open, so the next open tries again.
4. If opening fails, the lock is given back.
5. `src/commands/view.ts:toView` builds the first view.

**Running a command.** `BoardService:run(command)` → `src/commands/commands.ts:checkCommand` → one FIFO queue (`enqueue`). Queries (`board.view`, `branch.list`, `branch.compare`) go to `answer`, which reads the in-memory state. Compare also reads the other branch's working copy and any commits not yet loaded from storage, then calls `src/domain/history.ts:mergeBase` and `src/domain/diff.ts:compareBranches`. Commands go to `execute`, refused when read-only:

| Command | Domain call |
|---|---|
| `card.create`, `card.update`, `card.move`, `card.delete` | `history.ts:applyCardChange` |
| `branch.switch` | `names.ts:resolveBranch` → `history.ts:switchBranch` (commits a changed working copy first) |
| `branch.create` | `names.ts:resolveBranch` (for `from`) → `history.ts:createBranch` → `switchBranch`, in one batch |

Each domain call returns a batch of changes. `store` writes it with `checked(adapter).apply` (all or nothing). Only after the write succeeds does it update the in-memory state, rebuild the view (`toView`, which keeps every unchanged object), call subscribers if the view changed, and publish to the change feed. A failed command sets the view's `lastError`.

**Other tabs and "Use here".** A read-only instance's feed listener re-runs `load` through the queue. `BoardService:takeOver` steals the lock in one queued task and re-reads the board before acting as the writer. The old writer's `onLost` callback makes it read-only.

**Export.** `src/storage/exportFormat.ts:writeExport` reads through the adapter into the export file (format `kanbanlight`, version 1). `readExport` checks a file and returns its records and warnings. No UI calls either yet.

```mermaid
flowchart TD
  caller[caller: tests today, the app at the cutover] --> svc[commands/service.ts:createBoardService]
  svc --> chk[storage/checked.ts:checked] --> adapter[(adapter: indexedDbStorage or memoryStorage)]
  svc --> lock[writer lock: webLock or memoryLockHub]
  svc -->|empty store, writer only| boot[commands/bootstrap.ts:createFirstBoard]
  boot --> legacy[platform/web/legacySource.ts: read kanban-light, read-only] --> conv[domain/legacy.ts:convertLegacy]
  boot --> fresh[domain/history.ts:createBoard]
  conv --> chk
  fresh --> chk
  run[BoardService:run] --> parse[commands/commands.ts:checkCommand] --> queue[FIFO queue]
  queue --> exec[execute: domain/history.ts] --> store[store] --> chk
  queue --> answer[answer: domain/diff.ts, mergeBase]
  store --> view[commands/view.ts:toView] --> subs[subscribers]
  store --> feed[change feed] --> other[read-only tabs: load]
```

## VS Code extension (slice 2b)

A separate package in `extension/`. It shares no code with `src/` or `cli/`. The user owns the cards and columns; a card gets a real Git branch in the first workspace folder when it first starts work.

1. `extension/src/extension.ts:activate` registers the two native views (`extension.ts:addView`) and the commands `openBoard`, `openSettings`, `newCard`, `switchBranch` and `deleteBranch` (all `kanbanlight.*`; the last two take a view item and are hidden from the command palette). VS Code activates the extension when a view is shown or a command runs. `package.json` declares limited support for untrusted workspaces: the board and Overview work, Git does not run.
2. The window has one `Board`. `extension.ts:loadBoard` makes it on first need (a view asks for data, or a command runs), and the panel and the views share it. `Board:onChange` keeps a list of listeners; `Board:refresh` calls them after every message, when a Git extension repository reports a state change, and on `vscode.workspace.onDidGrantWorkspaceTrust`. `extension.ts:openBoard` reveals the existing panel, or creates it in the active editor group. Its tab title follows the page (`board.ts:panelTitle`). Given a page (Settings, or Board after New Card), it saves the section first, then sends `{type:'show'}` to a page that is already open. Along the way:
   - `extension.ts:gitApi` activates the built-in `vscode.git` extension and takes its git binary path (falls back to `git` on PATH) and its repositories;
   - `extension/src/board.ts:Board.load` reads `kanbanlight.board` from `context.workspaceState` (VS Code's per-workspace storage, never the repo; `BoardDeps.trusted` reads `vscode.workspace.isTrusted` fresh each time) and checks it with `extension/src/model.ts:parseBoard` (schema version 2, the same limits as messages, `kl/` branch pattern; unknown label ids and links that are not GitHub pull requests are dropped). `model.ts:migrate` runs first and turns a version 1 board into version 2; it is saved with the next change. A board from a newer schema is treated as unreadable, with a notice that says why. Nothing saved: seeds `model.ts:defaultBoard` (Backlog, To Do, In Progress with Start work, Review with review, Done with merge), adds the three sample cards to To Do (`Board:addSamples`, `model.ts:SAMPLE_TITLES`) unless `kanbanlight.ui` (`model.ts:parseUi`) says they were dismissed, and saves it. Saved data that fails the check is copied to `kanbanlight.board.unreadable`, a new board is seeded, and a notice says so. The same call reads `kanbanlight.activity` and checks it with `extension/src/activity.ts:parseActivity` (its own version, `model.ts:RECORD_VERSION`, at most 1,000 events, a fixed name list per event type); bad activity is copied to `kanbanlight.activity.unreadable` and a new empty log starts, leaving the board alone;
   - creates the webview with a strict CSP (`extension.ts:html`); `extension/media/board.js` renders the state and sends `{type:'ready'}`. The page has a toolbar with three pages: Board, Overview and Settings (`board.ts:SECTIONS`; a stored page that no longer exists counts as Board). The first state picks the page (`kanbanlight.section` in `workspaceState`, default Board); after that `board.js:show` switches locally and posts `{type:'section'}`, which `Board:handle` saves before its busy check, since it is not a board change.
   - VS Code drops the page when its tab is hidden and builds it again later. `board.js` keeps the filters, the page, the card whose Review was closed and the last dismissed notice with `setState`; `board.js:readKept` checks what `getState` returns. The kept page shows at once; the host's stored page wins if they differ. For the card in review it also keeps the commit message being typed and the boxes the user changed (`board.js:keepDraft`). `board.js:readDraft` checks their shape on load; `board.js:renderReview` puts back only ticks for files still listed. `board.js:checkDraft` drops them once that commit succeeded (also when it ended while the page was hidden), another card is in review, or the card is no longer in a review column.
3. Every webview message goes through `board.ts:parseMessage`: an exact field list per type (`move`, `addCard`, `editCard`, `deleteCard`, `addLabel`, `deleteLabel`, `addColumn`, `editColumn`, `moveColumn`, `deleteColumn`, `commit`, `openFile`, `push`, `createPr`, `openPr`, `removePr`, `switchBranch`, `deleteBranch`, `finishMerge`, `abortMerge`, `dismissSample`, `restoreSample`, `steps`, `exportBoard`, `importBoard`, `deleteAll`, `section`, `loadStats`, `ready`), length limits from `model.ts:LIMITS`, no unknown fields. Anything else is dropped. Then `Board:handle`, which runs one action at a time whoever sent it: a second one is refused with `BoardDeps.tell` ("Another KanbanLight action is running") and never runs later; `section` and `steps` are not actions, and `loadStats` never reaches it (see Overview). It applies the change, saves the whole board to `workspaceState` and calls `Board:refresh`; the panel's listener then runs `Board:view` → `postMessage`, one state at a time (columns with their action line from `model.ts:actionLine`, cards, current branch or the reason there is none (`noBranch`, from `model.ts:NO_BRANCH`: No folder open, Folder not trusted, Not a Git repository), notice, section, and `cardStats`, the numbers of the Overview's charts 5 and 6). The page renders text through `textContent` only and highlights the card whose branch is the current branch. A card without a branch says "No branch yet" only in a column with a Git action. Each column's move, edit and delete actions sit in one ⋯ menu. `board.js:renderBoard` rebuilds the columns and puts the focus and the scroll positions back.
   - Notices: `board.js:renderToast` shows each once (`noticeId` counts the host's actions). A plain ok toast hides after 6 seconds, not while hovered or focused. Errors, and toasts with a button, stay until dismissed or the next action.
   - Activity: `Board:log` appends through `activity.ts:append` (drops the oldest past 1,000) for card created, renamed, moved, deleted; column added, renamed, deleted; branch created, switched or deleted; commit; push; pull request opened or merged on GitHub; merge done, conflict, finished or aborted; and a blocked or failed Git action with a short reason (no folder, unsaved files, or `StartResult.reason` in words; never file names). A rename is logged only when the name changes. `Board:handle` saves the log to `kanbanlight.activity` after the board whenever an event was logged, so a blocked move saves the log but not the board. A cancelled delete logs and saves nothing.
4. Card and column changes (`Board:apply`):
   - `addCard` / `editCard` also carry label ids and a due date (`model.ts:isDate`); unknown ids are dropped. `addLabel` (from the card dialog's `board.js:labelPicker`) refuses past 20 labels or a name already used. `deleteLabel` (Settings, `board.js:renderLabels`) asks, then removes the label from the board and every card.
   - Each `Board:view` marks every card with `model.ts:dueState` (today from the injected clock, `model.ts:localDay`) and with its branch state from `Board:branchStates`: `git.ts:cardBranchNames` once, then `aheadBehind` only for cards in merge columns. `board.js:matches` filters on search text, label, due and branch state, and `board.js:renderBoard` redraws with "Showing X of Y" without asking the host. The filters sit in a panel behind the Filter button, which shows how many are on.
   - `Board:view` also sends each card's `startBranch` (its branch, or the name `Board:branchFor` would give it; one `show-ref` for all cards). While a card is dragged, `board.js:dropHint` fills a hint line in the column under it with what the drop does. Otherwise the action line is the tooltip of the column's icon. `board.js:icon` draws the action icons with `createElementNS`.
   - Help popover (`board.js:renderSteps`): opens by itself on the first state if the steps are not collapsed and there are sample cards, else from its button ("How it works", later "?"). A press outside it closes it too, as it does the Filter panel; the Review drawer stays open. Closing it (`board.js:closePopover`) sends the `steps` message → `Board:handle` saves `kanbanlight.ui` before its busy check. `Board:log` collapses the steps at the first merge of any kind (`activity.ts:MERGES`: `merged`, `mergeFinished`, `prMerged`).
   - `dismissSample` (the line above the board): `Board:dismissSample` removes sample cards without a branch and clears the flag on the rest. `restoreSample` (Settings): `Board:restoreSample` adds only the missing sample cards to the first column and the notice says how many. `editCard` clears the flag too.
   - Overview: six charts. `board.js:renderOverview` redraws only those whose data changed (`CHARTS`, `chartParts`; SVG from `svgEl`), so an open table and the focus stay.
     - Charts 1 to 3: `board.js:loadStats` sends `{type:'loadStats', refresh}` when the Overview is shown, on Refresh, and when the repository state changes while it is shown. `extension.ts:openBoard` answers with `Board:stats` as a message of its own, so `Board:view` never waits for it and a running action does not block it. `Board:stats` checks the trust gate, then reuses the last answer for 60 seconds or the read still running, else runs `Board:readStats`: `git.ts:currentBranch` → `git.ts:defaultBranch` → `git.ts:history` and `BoardDeps.userEmail` (`extension.ts:userEmail`) → `extension/src/stats.ts:parseLog` → `stats.ts:commitStats`. Emails end there: the page gets display names and numbers.
     - Chart 4 counts the cards already in the state. Charts 5 and 6 are `stats.ts:cardStats`, from the activity events and the current columns.
   - `addCard` / `addColumn` refuse past 500 cards / 20 columns. `editCard` changes title and description only; a stored branch stays.
   - `deleteCard` asks first through `extension.ts:confirm` (a modal naming the branch that is kept). No Git command runs; the branch stays.
   - `deleteColumn` refuses a column that still has cards, and the last column. `moveColumn` swaps with the neighbour.
5. `move` (`Board:move`) into a column with action `none` just moves the card. Every other Git action starts with `Board:ready`:
   - `git.ts:gitAccess(dir, trusted)`: no folder blocks with "Open a folder first"; an untrusted folder blocks with "Trust this folder to let KanbanLight run Git" before any Git command.
   - `git.ts:repoRoot` (`rev-parse --show-toplevel`), then `git.ts:mergeHead` (a merge in progress blocks everything except finishing or aborting it), then `board.ts:unsavedInRepo` over the open documents that `extension.ts:openDocs` reports (text and notebook, `isDirty`, symlinks resolved). Any unsaved file inside the repo blocks here, before any Git action, with a notice naming the files (`board.ts:unsavedMessage`).

   Action `start` (`Board:start`):
   - `Board:branchFor`: the card's stored branch, or on first start `git.ts:branchNameFor(title)` passed through `model.ts:uniqueBranch` (adds `-2`, `-3`… when another card owns the name or `git.ts:cardBranchNames` finds it in the repo).
   - `extension/src/git.ts:startBranch`: `isRepo` → `kl/` pattern + `check-ref-format` → `status --porcelain --untracked-files=no` (tracked changes?) → `show-ref` (branch exists?). If it exists: `switch <branch>`. If not: `git.ts:defaultBranch` (local `main`, else `master`, else block) → `switch -c <branch> refs/heads/<default>`. `git.ts:startCard(title)` is the same with `branchNameFor(title)`.
   - Only on success is the branch stored on the card and the card moved. Any block leaves the repo, the card and storage unchanged and sets an error notice.

   Action `review` (`Board:onOwnBranch`): the card moves only when its own branch is checked out. The Review drawer (`Board:review`, in every `Board:view`; `board.js:showReview`) shows on the right while the current branch's card is in a review column and no merge is in progress: files from `git.ts:changedFiles` (tracked ones start ticked in `board.js:renderReview`), or how many commits the branch is ahead when there are none. Closed (Close or Esc), it stays closed for that card until "Review changes" in the toolbar. Opened by dropping a card on a review column, or by that button, it focuses the commit message; closing returns the focus to the card or the button.
   - `commit` message: `Board:commit` → `Board:onOwnBranch` → `git.ts:commitPaths` (every path in a fresh `git status`, nothing else staged, then `add -- <files>` and `commit -m`).
   - `openFile` message: `Board:openFile` (path in a fresh `git status`) → `extension.ts:openFile` (diff against HEAD, the file itself when HEAD has none, HEAD's copy when it was deleted).
   - The panel's GitHub buttons come from `Board:github`: `git.ts:planPush` (`remote get-url origin` → `extension/src/github.ts:parseRemote`, `remote get-url --push --all origin` (refused unless every push URL is the one shown), the default branch, commits ahead, commits not on `origin` yet), then, once the branch is pushed and the card has no link, `github.ts:ghProblem` (`gh auth status`, kept for 30 seconds). Each button is on, or off with a plain reason.
   - `push` message: `Board:push` → `Board:inReview` (review column, `Board:onOwnBranch`) → `planPush` → confirm → `Board:stillAt` (all checks again, same remote) → `git.ts:pushBranch` (`push -u origin <branch>`).
   - `createPr` message: `Board:createPr` → the same checks → `git.ts:remoteProblem` (`ls-remote --heads origin <branch> <base>`, 30 seconds: both refs must be on `origin` by exact name, else stop before any `gh` call) → `ghProblem` → `github.ts:findPr` (`gh pr view`). One exists: its link is stored on the card, with no question. None: confirm → `Board:stillAt` → `remoteProblem` again → `github.ts:createPr` (`gh pr create`); `github.ts:prUrlIn` accepts only a link into the same repository, which is stored as `card.pr`.
   - `openPr` message (Review panel or card): `Board:openPr` checks the stored link against `model.ts:PR_URL` → `BoardDeps.openUrl` (`vscode.env.openExternal`).

   - `removePr` message (card dialog, only with a link): clears `card.pr`. No Git, no question; Open PR finds the pull request again.

   Action `merge`, card with a PR link (`Board:followPr`; no local merge, no question, nothing in Git changes):
   - `Board:ready` → `git.ts:githubOrigin` → `github.ts:ghProblem` (`Board:ghState`) → `github.ts:findPr`. The returned link must equal `card.pr`. `MERGED` logs `prMerged` and moves the card; `OPEN` keeps it, with a notice whose "Open PR page" button sends `openPr`; `CLOSED` and every error keep it with the reason.

   Action `merge`, card without a PR link (`Board:merge`):
   - `git.ts:planMerge` (reads only: no merge in progress, the card has a branch that exists, `main` or `master` exists, no tag shares the branch's name, no tracked changes, `rev-list` ahead count). A branch with nothing to merge moves the card and changes nothing in Git.
   - `BoardDeps.confirm` ("Merge kl/... into main?"), then `Board:ready` again, then `git.ts:mergeBranch`: `planMerge` again, `kanbanlight.merge` saved (card, target column, branch, commit), `switch <default>`, `merge --no-ff -m`. Success clears the record and moves the card.
   - Conflict: the merge stays in progress, the conflicted files are added to the record, the first 10 open beside the board (`Board:openConflicts` → `extension.ts:openFile`) and the card stays. If Git refuses before starting, the earlier card branch is checked out again.
   - `finishMerge` message: `Board:finish` → `git.ts:finishMerge` (refuses while a conflicted file has marker lines; then `add -- <files>` and `commit -m` with the text of `MERGE_MSG`), then the card moves.
   - `abortMerge` message: `Board:abort` → confirm → `git.ts:abortMerge` (`merge --abort`, then `switch` to the card's branch).
   - `Board:view` reads `MERGE_HEAD` and the conflicted files every time. The record names the card only while its commit equals `MERGE_HEAD`, so a merge started in a terminal shows without a card. `board.js:renderMerge` shows it as a banner on every page, with "Finish merge" and "Abort merge".

   Branches view (item 6):
   - `switchBranch` message: `Board:switchTo` → `Board:ready` → `git.ts:branchExists` → `git.ts:startBranch`.
   - `deleteBranch` message: `Board:remove` → `Board:ready` → confirm → `git.ts:deleteBranch` (only with the default branch checked out, only a merged branch, `branch -d`). The card that used the branch stays, with no branch.
   Settings page (static buttons in `extension.ts:html`; none of these run Git):
   - `exportBoard` message: `Board:exportBoard` → `model.ts:exportText` (`{app, schema, board}`, no activity or merge record) → `extension.ts:saveFile` (save dialog, then `workspace.fs`).
   - `importBoard` message: `Board:importBoard` → `Board:midMerge` (refused during a merge) → `extension.ts:pickFile` (open dialog; the size is checked before reading, at most 1 MB) → `model.ts:parseExport` (`JSON.parse`, `migrate`, `parseBoard`) → confirm with the counts of both boards → the board is replaced and saved.
   - `deleteAll` message: `Board:deleteAll` → `Board:midMerge` → confirm → every `kanbanlight.*` key is removed from `workspaceState` and a new default board without sample cards is saved.
   - `Board:midMerge` goes by what the last `Board:view` read from Git, or by the stored merge record when Git was not asked or the folder is not trusted.
6. The sidebar (Activity Bar container `kanbanlight`; views Branches and Activity). `extension.ts:addView` → `Board:viewData` → `extension/src/tree.ts:nodes` (plain nodes, no `vscode`) → `extension.ts:treeItem`. VS Code asks only visible views; each asks again when it becomes visible and after every `Board:refresh`.
   - `Board:viewData` runs no Git for Activity, and reads the current branch and the branches (`Board:branchRows`, from `git.ts:cardBranches` and `aheadBehind`) for Branches. Stale means not merged, with the last commit older than 14 days.
   - A branch row shows the card's title, then the branch name; a branch without a card shows only its name. Current, ahead and behind, merged and stale are in the tooltip. An activity row shows `activity.ts:short` (the verb first, or "Blocked:" or "Failed:" and the reason) and the time; its tooltip is the full `activity.ts:describe` text.
   - `tree.ts:welcome` says why a view is empty (`no-folder`, `untrusted`, `not-repo`, `empty`). It goes into the context key `kanbanlight.<view>`, which picks the `viewsWelcome` text in `package.json`.
   - Branch items carry `branch.current`, `branch.switchable` or `branch.deletable` (merged, not current, default branch checked out); the menus in `package.json` match these. Otherwise the tooltip says why Delete is missing.
   - Item commands: `tree.ts:nodeMessage` turns the item into the same message the page sends, through `parseMessage`; The palette command New Card (`extension.ts:newCard`) asks for a title (`tree.ts:titleProblem`, `tree.ts:newCardMessage`), adds the card to the first column and opens the board on the Board page. Both go through `extension.ts:act` → `Board:handle`, with the same checks and questions. The notice shows in the panel, or as a VS Code message when the panel cannot be seen.
7. The header branch, the active card and each column's base branch (`git.ts:currentBranch`, `git.ts:defaultBranch`) are re-read on every `Board:refresh` and when the panel's view state changes. `Board:view` reads them only when `git.ts:gitAccess` says `ok`.

All git calls go through `git.ts:git` (execFile, argument array, 10 second limit, 30 for `ls-remote` and the history `log`, 60 for commit, merge and push), which refuses anything `git.ts:allowed` does not list as an exact argument form, and first refuses every call unless `git.ts:gitAccess(cwd, GitRunner.trusted())` is `ok`. All gh calls go through `github.ts:gh`, with the same trust check and its own list, `github.ts:ghAllowed`. Both start programs only through `git.ts:run`.
