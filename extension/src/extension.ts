import * as crypto from 'node:crypto';
import { homedir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Board, OpenDoc, parseMessage } from './board';

// The parts of the built-in Git extension's API (extensions/git/src/api/git.d.ts) used here.
interface GitApi {
  git: { path: string };
  repositories: GitRepo[];
  onDidOpenRepository: vscode.Event<GitRepo>;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}
type GitRepo = { state: { onDidChange: vscode.Event<void> } };

let panel: vscode.WebviewPanel | undefined;

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(vscode.commands.registerCommand('kanbanlight.openBoard', () => openBoard(context)));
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

async function openBoard(context: vscode.ExtensionContext): Promise<void> {
  if (panel) {
    panel.reveal();
    return;
  }
  const api = await gitApi();
  // Use the same git binary as VS Code's Git extension; fall back to `git` on PATH.
  const board = await Board.load({
    gitPath: api?.git.path ?? 'git',
    dir: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null,
    store: context.workspaceState, // Per workspace, outside the repo; never written to the working tree.
    trusted: () => vscode.workspace.isTrusted, // Asked before every Git command; no Git runs until trusted.
    openDocs,
    confirm,
    openFile: (fsPath, how) => openFile(api, fsPath, how),
    openUrl: async (url) => void (await vscode.env.openExternal(vscode.Uri.parse(url, true))),
    saveFile,
    pickFile,
  });
  // The command may have run again while the board loaded; TypeScript cannot see that across the await.
  const opened = panel as vscode.WebviewPanel | undefined;
  if (opened) return opened.reveal();
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  const p = vscode.window.createWebviewPanel('kanbanlight.board', 'KanbanLight', vscode.ViewColumn.One, {
    enableScripts: true,
    localResourceRoots: [media],
  });
  panel = p;
  const post = async (): Promise<void> => {
    await p.webview.postMessage(await board.view());
  };
  p.webview.html = html(p.webview, media);
  const subs: vscode.Disposable[] = [
    p.webview.onDidReceiveMessage(async (raw: unknown) => {
      const msg = parseMessage(raw);
      if (msg) await board.handle(msg); // Anything not well formed is dropped; the page still gets the state back.
      await post();
    }),
    p.onDidChangeViewState(() => void post()),
    vscode.workspace.onDidGrantWorkspaceTrust(() => void post()),
    // Keep the header's branch current when it changes outside the board.
    ...(api?.repositories ?? []).map((r) => r.state.onDidChange(() => void post())),
  ];
  if (api) subs.push(api.onDidOpenRepository((r) => subs.push(r.state.onDidChange(() => void post()))));
  p.onDidDispose(() => {
    subs.forEach((s) => s.dispose());
    panel = undefined;
  });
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
async function openFile(api: GitApi | undefined, fsPath: string, how: 'diff' | 'file' | 'deleted' | 'conflict'): Promise<void> {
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
<nav id="rail" aria-label="KanbanLight sections">
<button type="button" data-section="overview">Overview</button>
<button type="button" data-section="board">Board</button>
<button type="button" data-section="branches">Branches</button>
<button type="button" data-section="activity">Activity</button>
<button type="button" data-section="settings">Settings</button>
</nav>
<div id="content">
<div id="merge" role="status" hidden>
<span id="merge-text"></span>
<button id="merge-finish" type="button">Finish merge</button>
<button id="merge-abort" type="button">Abort merge</button>
</div>
<div id="notice" role="status" hidden></div>
<main id="overview" hidden>
<h1 class="lede">Move a card and KanbanLight handles its Git branch.</h1>
<div id="overview-body"></div>
</main>
<main id="board-view" hidden>
<header><h1>Board</h1><span id="branch"></span><button id="add-column" type="button">Add column</button><button id="steps-toggle" type="button" aria-controls="steps" aria-label="How the board works" title="How the board works">?</button></header>
<ol id="steps" aria-label="How the board works"></ol>
<div id="sample" hidden>
<span>These sample cards show how the board works. Cards that already have a branch are kept.</span>
<button id="sample-dismiss" type="button">Remove sample cards</button>
</div>
<div id="filters" role="search">
<input id="filter-text" type="search" maxlength="200" placeholder="Search cards" aria-label="Search cards">
<select id="filter-label" aria-label="Filter by label"><option value="">Any label</option></select>
<select id="filter-due" aria-label="Filter by due date">
<option value="">Any due date</option>
<option value="overdue">Overdue</option>
<option value="week">This week</option>
</select>
<select id="filter-branch" aria-label="Filter by branch state">
<option value="">Any branch state</option>
<option value="none">No branch</option>
<option value="progress">In progress</option>
<option value="merged">Merged</option>
</select>
<button id="filter-clear" type="button">Clear</button>
<span id="filter-count" role="status"></span>
</div>
<section id="review" aria-labelledby="review-title" hidden>
<h2 id="review-title"></h2>
<p id="review-info"></p>
<ul id="review-files"></ul>
<form id="review-form">
<label for="review-message">Commit message</label>
<input id="review-message" type="text" maxlength="200" autocomplete="off">
<button type="submit">Commit</button>
</form>
<div id="review-github">
<button id="review-push" type="button" aria-describedby="review-push-why">Push branch</button>
<span id="review-push-why"></span>
<button id="review-pr" type="button" aria-describedby="review-pr-why">Open PR…</button>
<span id="review-pr-why"></span>
</div>
</section>
<div id="board"></div>
</main>
<main id="branches" hidden>
<h1>Branches</h1>
<div id="branches-body"></div>
</main>
<main id="activity" hidden>
<h1>Activity</h1>
<div id="activity-body"></div>
</main>
<main id="settings" hidden>
<h1>Settings</h1>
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
</div>
<dialog id="dialog"></dialog>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
}
