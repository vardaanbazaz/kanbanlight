import * as crypto from 'node:crypto';
import { homedir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Board, InboundMessage, OpenDoc, Section, VIEWS, ViewName, panelTitle, parseMessage } from './board';
import { TreeNode, newCardMessage, nodeMessage, nodes, titleProblem, welcome } from './tree';

// The parts of the built-in Git extension's API (extensions/git/src/api/git.d.ts) used here.
interface GitApi {
  git: { path: string };
  repositories: GitRepo[];
  onDidOpenRepository: vscode.Event<GitRepo>;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
  getRepository(uri: vscode.Uri): GitRepo | null;
}
type GitRepo = { state: { onDidChange: vscode.Event<void> }; getConfig(key: string): Promise<string>; getGlobalConfig(key: string): Promise<string> };

let panel: vscode.WebviewPanel | undefined;
/** The window's one Board, made on first need. The panel and the two views share it. */
let shared: Promise<Board> | undefined;
let api: GitApi | undefined;
/** Refreshes the two views. */
let onBoard: () => void = () => undefined;

export function activate(context: vscode.ExtensionContext): void {
  const board = (): Promise<Board> => {
    shared ??= loadBoard(context).catch((e: unknown) => {
      shared = undefined; // So the next open tries again.
      throw e;
    });
    return shared;
  };
  const changed = VIEWS.map((view) => addView(context, view, board));
  onBoard = () => changed.forEach((c) => c.fire());
  const command = (name: string, run: (...args: unknown[]) => Promise<void>): void => void context.subscriptions.push(vscode.commands.registerCommand(`kanbanlight.${name}`, run));
  command('openBoard', async () => openBoard(context, await board()));
  command('openSettings', async () => openBoard(context, await board(), 'settings'));
  command('newCard', async () => newCard(context, await board()));
  for (const type of ['switchBranch', 'deleteBranch'] as const) command(type, async (item) => act(await board(), nodeMessage(type, item)));
}

async function gitApi(): Promise<GitApi | undefined> {
  const ext = vscode.extensions.getExtension<{ getAPI(v: 1): GitApi }>('vscode.git');
  if (!ext) return undefined;
  try {
    return (await ext.activate()).getAPI(1);
  } catch {
    return undefined;
  }
}

async function loadBoard(context: vscode.ExtensionContext): Promise<Board> {
  api = await gitApi();
  // Use the same git binary as VS Code's Git extension; fall back to `git` on PATH.
  const board = await Board.load({
    gitPath: api?.git.path ?? 'git',
    dir: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null,
    store: context.workspaceState, // Per workspace, outside the repo; never written to the working tree.
    trusted: () => vscode.workspace.isTrusted, // Asked before every Git command; no Git runs until trusted.
    openDocs,
    confirm,
    openFile,
    openUrl: async (url) => void (await vscode.env.openExternal(vscode.Uri.parse(url, true))),
    saveFile,
    pickFile,
    tell: (text) => void vscode.window.showInformationMessage(text),
    userEmail,
  });
  if (board.notice && !panel) {
    void vscode.window.showErrorMessage(board.notice.text); // The saved board could not be read. The next action clears the notice.
    board.notice = null;
  }
  board.onChange(onBoard);
  // Keep the branch current everywhere when it changes outside the board.
  const watch = (r: GitRepo): void => void context.subscriptions.push(r.state.onDidChange(() => board.refresh()));
  api?.repositories.forEach(watch);
  if (api) context.subscriptions.push(api.onDidOpenRepository(watch));
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => board.refresh()));
  return board;
}

/** Registers one native view. Returns the event that makes it read its data again. */
function addView(context: vscode.ExtensionContext, view: ViewName, board: () => Promise<Board>): vscode.EventEmitter<void> {
  const changed = new vscode.EventEmitter<void>();
  let hidden = false; // VS Code asks only visible views for data, but a view can be hidden while its answer is due.
  const tree = vscode.window.createTreeView<TreeNode>(`kanbanlight.${view}`, {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getTreeItem: treeItem,
      getChildren: async (node) => {
        if (node || hidden) return []; // No row has rows of its own.
        const data = await (await board()).viewData(view);
        await vscode.commands.executeCommand('setContext', `kanbanlight.${view}`, welcome(view, data));
        return nodes(view, data);
      },
    },
  });
  const seen = tree.onDidChangeVisibility((e) => {
    hidden = !e.visible;
    if (e.visible) changed.fire();
  });
  context.subscriptions.push(tree, changed, seen);
  return changed;
}

function treeItem(n: TreeNode): vscode.TreeItem {
  const item = new vscode.TreeItem(n.label);
  Object.assign(item, { id: n.id, description: n.description, tooltip: n.tooltip, contextValue: n.contextValue });
  if (n.icon) item.iconPath = new vscode.ThemeIcon(n.icon.id, n.icon.color ? new vscode.ThemeColor(n.icon.color) : undefined);
  return item;
}

/** Runs a message from a view. The board's notice shows in the panel, or in VS Code when the panel cannot be seen. */
async function act(board: Board, msg: InboundMessage | null): Promise<void> {
  if (!msg) return;
  const refused = board.busy; // The notice then belongs to the action still running.
  await board.handle(msg);
  if (refused || !board.notice || panel?.visible) return;
  const show = board.notice.kind === 'error' ? vscode.window.showErrorMessage : vscode.window.showInformationMessage;
  void show(board.notice.text);
  board.notice = null; // Shown, so the panel does not show it again later.
}

/** Asks for a title, adds the card to the first column and shows it on the Board page. */
async function newCard(context: vscode.ExtensionContext, board: Board): Promise<void> {
  const title = await vscode.window.showInputBox({ title: 'New card', prompt: `Title of a new card in ${board.data.columns[0].name}`, validateInput: titleProblem });
  if (title === undefined) return;
  await act(board, newCardMessage(title, board.data.columns));
  await openBoard(context, board, 'board');
}

/** Shows the panel, on `page` when one is given and otherwise on the page it showed last. */
async function openBoard(context: vscode.ExtensionContext, board: Board, page?: Section): Promise<void> {
  if (page) await board.handle({ type: 'section', section: page }); // Saved first, for a page that has yet to load.
  if (panel) {
    panel.reveal();
    if (page) await panel.webview.postMessage({ type: 'show', section: page });
    return;
  }
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  const p = vscode.window.createWebviewPanel('kanbanlight.board', 'KanbanLight', vscode.ViewColumn.Active, {
    enableScripts: true,
    localResourceRoots: [media],
  });
  panel = p;
  p.iconPath = { light: vscode.Uri.joinPath(media, 'board-light.svg'), dark: vscode.Uri.joinPath(media, 'board-dark.svg') };
  let closed = false;
  let posting = false;
  let again = false;
  // One at a time, so an older state never lands after a newer one, and a burst of changes sends only the last.
  const post = async (): Promise<void> => {
    again = true;
    if (posting) return;
    posting = true;
    try {
      while (again && !closed) {
        again = false;
        const view = await board.view();
        if (closed) return;
        p.title = panelTitle(view.section);
        await p.webview.postMessage(view);
      }
    } finally {
      posting = false;
    }
  };
  p.webview.html = html(p.webview, media);
  const stop = board.onChange(() => void post());
  p.webview.onDidReceiveMessage(async (raw: unknown) => {
    const msg = parseMessage(raw);
    if (msg?.type === 'loadStats') {
      const stats = await board.stats(msg.refresh);
      if (!closed) await p.webview.postMessage(stats); // Its own message, so the board's state never waits for the history.
    } else if (msg) await board.handle(msg); // Tells `post` when it is done.
    else await post(); // Anything not well formed is dropped; the page still gets the state back.
  });
  p.onDidChangeViewState(() => void post());
  p.onDidDispose(() => {
    closed = true;
    stop();
    if (!board.busy) board.notice = null; // Seen already; a new panel starts without it.
    panel = undefined;
  });
}

/** Git's user.email for the open folder. `getConfig` reads only the repository's own settings, so the global ones come second. */
async function userEmail(): Promise<string | null> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  const repo = folder && api?.getRepository(folder.uri);
  if (!repo) return null;
  const unset = (): string => ''; // Git exits with an error for a setting that is not there.
  return (await repo.getConfig('user.email').catch(unset)) || (await repo.getGlobalConfig('user.email').catch(unset)) || null;
}

/** A modal the user answers with `button` or Cancel (Esc). */
async function confirm(text: string, button: string): Promise<boolean> {
  return (await vscode.window.showWarningMessage(text, { modal: true }, button)) === button;
}

/** Starts in the home folder, so an export does not land in the repository by default. */
async function saveFile(name: string, text: string): Promise<boolean> {
  const uri = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(homedir(), name)), filters: { JSON: ['json'] } });
  if (!uri) return false;
  await vscode.workspace.fs.writeFile(uri, Buffer.from(text, 'utf8'));
  return true;
}

async function pickFile(): Promise<{ size: number; read: () => Promise<Uint8Array> } | null> {
  const uri = (await vscode.window.showOpenDialog({ canSelectMany: false, filters: { JSON: ['json'] }, openLabel: 'Import' }))?.[0];
  if (!uri) return null;
  return { size: (await vscode.workspace.fs.stat(uri)).size, read: async () => vscode.workspace.fs.readFile(uri) };
}

/** Shows a changed file beside the board. Without the Git extension there is no HEAD copy, so the file just opens. */
async function openFile(fsPath: string, how: 'diff' | 'file' | 'deleted' | 'conflict'): Promise<void> {
  const uri = vscode.Uri.file(fsPath);
  // Several conflicted files open at once: keep a tab for each, and all of them in the one column beside the board.
  const options = { viewColumn: vscode.ViewColumn.Beside, preview: how !== 'conflict', preserveFocus: how === 'conflict' };
  if (how === 'file' || how === 'conflict' || !api) await vscode.commands.executeCommand('vscode.open', uri, options);
  else if (how === 'deleted') await vscode.commands.executeCommand('vscode.open', api.toGitUri(uri, 'HEAD'), options);
  else await vscode.commands.executeCommand('vscode.diff', api.toGitUri(uri, 'HEAD'), uri, `${path.basename(fsPath)} (HEAD ↔ Working Tree)`, options);
}

/** Every open text and notebook document. Board filters to unsaved files inside the repo. */
function openDocs(): OpenDoc[] {
  const docs = [...vscode.workspace.textDocuments, ...vscode.workspace.notebookDocuments];
  return docs.map((d) => ({ fsPath: d.uri.scheme === 'file' ? d.uri.fsPath : null, isDirty: d.isDirty }));
}

function html(webview: vscode.Webview, media: vscode.Uri): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'board.css'));
  const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'board.js'));
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
<title>KanbanLight</title>
</head>
<body>
<div id="merge" role="status" hidden>
<span id="merge-text"></span>
<button id="merge-finish" class="primary" type="button">Finish merge</button>
<button id="merge-abort" type="button">Abort merge</button>
</div>
<header id="toolbar">
<h1 id="title">Board</h1>
<span id="branch"></span>
<nav id="pages" aria-label="Pages">
<button type="button" data-section="board">Board</button>
<button type="button" data-section="overview">Overview</button>
<button type="button" data-section="settings">Settings</button>
</nav>
<div id="board-tools">
<button id="review-open" type="button" hidden>Review changes</button>
<button id="add-column" type="button">Add column</button>
<div class="tools">
<button id="filter-toggle" type="button" aria-expanded="false" aria-controls="filters">Filter</button>
<div id="filters" class="popover" role="search" hidden>
<label>Search <input id="filter-text" type="search" maxlength="200" placeholder="Title, description or branch"></label>
<label>Label <select id="filter-label"><option value="">Any label</option></select></label>
<label>Due date <select id="filter-due">
<option value="">Any due date</option>
<option value="overdue">Overdue</option>
<option value="week">This week</option>
</select></label>
<label>Branch state <select id="filter-branch">
<option value="">Any branch state</option>
<option value="none">No branch</option>
<option value="progress">In progress</option>
<option value="merged">Merged</option>
</select></label>
<div class="buttons"><span id="filter-count" role="status"></span><button id="filter-clear" type="button">Clear</button></div>
</div>
</div>
<div class="tools">
<button id="help-toggle" type="button" aria-expanded="false" aria-controls="help" title="How the board works">?</button>
<div id="help" class="popover" role="group" aria-label="How the board works" hidden><ol id="steps"></ol></div>
</div>
</div>
</header>
<main id="board-view" hidden>
<div id="sample" hidden>
<span>These are sample cards. Drag one to try the board.</span>
<button id="sample-dismiss" type="button">Remove sample cards</button>
</div>
<div id="work">
<div id="board"></div>
<aside id="review" aria-labelledby="review-title" hidden>
<div class="head"><h2 id="review-title"></h2><button id="review-close" type="button">Close</button></div>
<p id="review-info"></p>
<ul id="review-files"></ul>
<form id="review-form">
<label for="review-message">Commit message</label>
<input id="review-message" type="text" maxlength="200" autocomplete="off">
<button class="primary" type="submit">Commit</button>
</form>
<div id="review-github">
<button id="review-push" type="button" aria-describedby="review-push-why">Push branch</button>
<span id="review-push-why"></span>
<button id="review-pr" type="button" aria-describedby="review-pr-why">Open PR…</button>
<span id="review-pr-why"></span>
</div>
</aside>
</div>
</main>
<main id="overview" class="page" hidden>
<div class="head"><h2>Charts</h2><button id="stats-refresh" type="button" title="Read the Git history again">Refresh</button></div>
<p class="muted">Charts 4 to 6 use this board's data only, on this computer.</p>
<p id="stats-capped" class="muted" hidden>Showing the latest 20,000 commits.</p>
<div id="charts"></div>
</main>
<main id="settings" class="page" hidden>
<section>
<h2>Labels</h2>
<div id="labels-body"></div>
</section>
<section>
<h2>Sample board</h2>
<p>Adds any missing sample cards to the first column. Nothing is deleted.</p>
<button id="restore-sample" type="button">Restore sample board</button>
</section>
<section>
<h2>Export board</h2>
<p>Saves the columns, cards and labels to a JSON file. The activity log is not included.</p>
<button id="export-board" type="button">Export board…</button>
</section>
<section>
<h2>Import board</h2>
<p>Replaces this board with one from an export file, after a question. Git is not touched.</p>
<button id="import-board" type="button">Import board…</button>
</section>
<section>
<h2>Delete all data</h2>
<p>Deletes everything KanbanLight stored for this workspace, after a question. Git branches and files are not touched.</p>
<button id="delete-all" type="button">Delete all data…</button>
</section>
</main>
<div id="toast-ok" class="toast" role="status"></div>
<div id="toast-error" class="toast" role="alert"></div>
<dialog id="dialog"></dialog>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
}
