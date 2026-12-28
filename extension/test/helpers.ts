// Shared by the tests. Every repo is a throwaway one in a fresh folder under the system temp folder.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import * as assert from 'node:assert/strict';
import { ActivityEvent } from '../src/activity';
import { ACTIVITY_KEY, Board, BoardDeps, UI_KEY } from '../src/board';
import { Card } from '../src/model';
import { GitRunner } from '../src/git';

export const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'kanbanlight-test-')));
process.on('exit', () => rmSync(ROOT, { recursive: true, force: true }));
export const GIT: GitRunner = { path: 'git', trusted: () => true };
// The extension's own commits need an identity, and the user's Git settings (signing, hooks) must not leak in.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
});
process.env.GIT_CEILING_DIRECTORIES = ROOT; // A non-repo folder can never resolve to a repo above it.
process.env.GIT_ALLOW_PROTOCOL = 'file'; // Git itself refuses every remote that is not a local path.

// `gh` is this stub unless a test puts its own first on PATH. The real one, and its sign-in, are out of reach.
export const GH_BIN = join(ROOT, 'bin');
mkdirSync(GH_BIN);
writeFileSync(join(GH_BIN, 'gh'), '#!/bin/sh\necho "stub gh: not signed in" >&2\nexit 1\n', { mode: 0o755 });
process.env.PATH = GH_BIN + delimiter + (process.env.PATH ?? '');
process.env.GH_CONFIG_DIR = join(ROOT, 'gh-config');
for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete process.env[k];

const URL_FORM = /^[a-z][a-z0-9+.-]*:(\/\/|:)|^[^\s/=]+@[^\s/]+:/i;

/** Throws unless every remote these Git arguments name or set is an absolute local path. */
export function localOnly(args: readonly string[]): void {
  const [command, ...a] = args;
  const remotes: string[] = [];
  if (command === 'remote' && ['add', 'set-url'].includes(a[0])) remotes.push(...a.slice(1).filter((v) => !v.startsWith('-')).slice(1));
  if (command === 'config' && !a.some((v) => v.startsWith('--unset'))) {
    const at = a.findIndex((v) => /^(remote\..+\.(push)?url|url\..*\.(push)?insteadof)$/i.test(v));
    if (at >= 0) remotes.push(/^url\./i.test(a[at]) ? a[at].slice(4, a[at].lastIndexOf('.')) : a[at + 1], a[at + 1]);
  }
  for (const r of remotes) assert.ok(isAbsolute(r ?? ''), `tests use only local remotes, not ${r}`);
  for (const v of args) assert.ok(!URL_FORM.test(v), `tests use only local remotes, not ${v}`);
}

export function tmpDir(): string {
  const dir = mkdtempSync(join(ROOT, 'case-'));
  assert.ok(dir.startsWith(ROOT + '/'));
  return dir;
}

export function g(dir: string, ...args: string[]): string {
  assert.ok(dir.startsWith(ROOT + '/'), 'tests run git only under ' + ROOT);
  localOnly(args);
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
}

export function repo(base = 'main'): string {
  const dir = tmpDir();
  g(dir, 'init', '-q', '-b', base);
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  g(dir, 'add', 'a.txt');
  g(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

/** Everything a blocked move must leave untouched. */
export function snapshot(dir: string): string {
  return [
    g(dir, 'branch', '--show-current'),
    g(dir, 'for-each-ref', 'refs/heads'),
    g(dir, 'status', '--porcelain=v1'),
    g(dir, 'rev-parse', 'HEAD'),
  ].join('|');
}

/** Commits a new file on a new branch, leaving that branch checked out. */
export function commitOn(dir: string, branch: string, file: string): void {
  g(dir, 'switch', '-q', '-c', branch);
  writeFileSync(join(dir, file), branch + '\n');
  g(dir, 'add', file);
  g(dir, 'commit', '-q', '-m', branch);
}

/**
 * Workspace storage that keeps only JSON, as VS Code's Memento does, so a reload sees copies. Unless `fresh`,
 * the sample cards count as dismissed, so a test starts from an empty board.
 */
export function memStore(fresh = false): BoardDeps['store'] & { raw: Map<string, string> } {
  const raw = new Map<string, string>(fresh ? [] : [[UI_KEY, JSON.stringify({ dismissed: true, stepsCollapsed: false })]]);
  return {
    raw,
    keys: () => [...raw.keys()],
    get: (k) => (raw.has(k) ? JSON.parse(raw.get(k) as string) : undefined),
    update: async (k, v) => void (v === undefined ? raw.delete(k) : raw.set(k, JSON.stringify(v))),
  };
}

export function load(dir: string | null, more: Partial<BoardDeps> = {}): Promise<Board> {
  return Board.load({ gitPath: 'git', dir, store: memStore(), trusted: () => true, confirm: async () => true, ...more });
}

export function colId(b: Board, name: string): string {
  const c = b.data.columns.find((x) => x.name === name);
  assert.ok(c, name);
  return c.id;
}

export async function addCard(b: Board, title: string, column = 'To Do'): Promise<Card> {
  await b.handle({ type: 'addCard', columnId: colId(b, column), title, description: '', labels: [], due: null });
  const card = b.data.cards.at(-1);
  assert.ok(card && card.title === title.trim());
  return card;
}

export async function move(b: Board, card: Card, column: string): Promise<void> {
  await b.handle({ type: 'move', cardId: card.id, columnId: colId(b, column) });
}

export function columnOf(b: Board, card: Card): string | undefined {
  return b.data.columns.find((c) => c.id === card.columnId)?.name;
}

/** The stored events, oldest first, without their times. */
export function stored(store: ReturnType<typeof memStore>): Array<Record<string, unknown>> {
  const a = store.get(ACTIVITY_KEY) as { events: ActivityEvent[] } | undefined;
  return (a?.events ?? []).map((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'at')));
}
