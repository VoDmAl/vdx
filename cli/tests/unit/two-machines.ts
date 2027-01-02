import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { projectDirName } from '../../src/conversations.ts';
import { runMove } from '../../src/move.ts';
import type { MoveDeps } from '../../src/move-steps.ts';

// `vdx move`: two machines are two homes here — "m3" is reached by a fake ssh that runs
// the same script with its own HOME (claude-memory-in-project DL #17, #18).
export let base: string;
export let here: string;
export let m3: string;
export let logs: string[];
export let restarts: { host: string | null; path: string; conversation: string; focused: boolean; hq: boolean }[];
let sleepers: number[];
const saved = { global: process.env['GIT_CONFIG_GLOBAL'], nosystem: process.env['GIT_CONFIG_NOSYSTEM'] };
export const CONVERSATION = '11111111-2222-4333-8444-555555555555';

export const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
export const json = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
export const config = (home: string) => path.join(home, '.claude');
export const projDir = (home: string) => path.join(home, 'AI Projects', 'proj');
export const ga = (home: string) => path.join(home, 'AI Projects', 'GA', 'proj');
export const bin = (home: string) => path.join(home, '.local', 'bin');
const ID = (home: string) => (home === here ? 'HERE-ID' : 'M3-ID');
const NAS = { device: 'NAS-ID', name: 'vodmal-nas-nyc' };

/** What a machine's fake syncthing-caught-up answers: its Syncthing folders, and the codes. */
interface SyncConfig {
  folders: Record<string, { path: string; peers: { device: string; name: string }[] }>;
  /** For the old path (odd arguments) and the new one (even). */
  code: number;
  toCode?: number;
  /** Its words for a verdict that is not `caught-up` (`detail` of the real one). */
  why?: string;
  /** A verdict of its own for a path that ends so: `{ "repos/x": "outgoing" }`. */
  verdicts?: Record<string, string>;
}
const syncConfig = (home: string): SyncConfig =>
  JSON.parse(fs.readFileSync(path.join(bin(home), 'sync.json'), 'utf8')) as SyncConfig;
export const setSync = (home: string, change: (c: SyncConfig) => void) => {
  const c = syncConfig(home);
  change(c);
  fs.writeFileSync(path.join(bin(home), 'sync.json'), JSON.stringify(c));
  // The fake syncthing reads its folders from a plain list: a shell starts faster than node.
  fs.writeFileSync(
    path.join(bin(home), 'folders.txt'),
    Object.entries(c.folders)
      .map(([id, f]) => `${id}\t${f.path}\n`)
      .join(''),
  );
};
export const caughtUp = (home: string, code: number) => setSync(home, (c) => (c.code = code));
/** The machine's "AI Projects" folder in Syncthing — or another one, or none. */
export const syncedFolder = (
  home: string,
  folder: string | null,
  peers = [{ device: ID(home === here ? m3 : here), name: 'peer' }, NAS],
) =>
  setSync(home, (c) => {
    c.folders = folder ? { [path.basename(folder)]: { path: folder, peers } } : {};
  });
export const pausedLog = (home: string) =>
  fs.existsSync(path.join(bin(home), 'paused.log')) ? fs.readFileSync(path.join(bin(home), 'paused.log'), 'utf8') : '';
/** `<folder>|<path in it>` of each scan the machine's Syncthing was asked for. */
export const scansLog = (home: string) =>
  fs.existsSync(path.join(bin(home), 'scans.log')) ? fs.readFileSync(path.join(bin(home), 'scans.log'), 'utf8') : '';

/** A fake tool in the machine's ~/.local/bin, ahead of the real one. */
export function tool(home: string, name: string, script: string): void {
  write(path.join(bin(home), name), script);
  fs.chmodSync(path.join(bin(home), name), 0o755);
}

/**
 * A machine's home: the project, Claude Code's config, and fakes of what the stations run:
 * syncthing-caught-up --json (the project in Syncthing's "AI Projects", caught up), the
 * syncthing command (its device id, pausing folders), docker and lsof with nothing to say.
 */
function machine(home: string): void {
  write(path.join(projDir(home), 'README.md'), 'proj\n');
  write(path.join(projDir(home), 'node_modules', 'x.js'), 'ignored by Syncthing\n');
  fs.mkdirSync(path.join(config(home), 'sessions'), { recursive: true });
  tool(
    home,
    'syncthing-caught-up',
    `#!${process.execPath}
const fs = require('fs'), path = require('path');
const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'sync.json'), 'utf8'));
const verdict = ['caught-up', 'incoming', 'outside', 'unknown'];
// As the real one: a link is followed, a path that is not there is resolved as far as it is.
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.join(real(path.dirname(p)), path.basename(p)); } };
const paths = process.argv.slice(2).filter((a) => a !== '--json').map((p, k) => {
  const r = real(p);
  const f = Object.entries(c.folders).find(([, v]) => r === v.path || r.startsWith(v.path + '/'));
  if (!f) return { path: p, verdict: 'outside' };
  const own = Object.entries(c.verdicts ?? {}).find(([end]) => r.endsWith('/' + end));
  const v = own ? own[1] : verdict[k % 2 === 0 ? c.code : (c.toCode ?? 0)];
  return { path: p, verdict: v, folder: f[0], detail: v === 'caught-up' ? '' : (c.why ?? '') };
});
const folders = {};
for (const p of paths) if (p.folder) folders[p.folder] = { label: p.folder, peers: c.folders[p.folder].peers };
process.stdout.write(JSON.stringify({ paths, folders }));
`,
  );
  write(path.join(bin(home), 'myid'), `${ID(home)}\n`);
  // syncthing: its device id, its folders (folders.txt, from sync.json), pausing them, its REST API's address and key.
  tool(
    home,
    'syncthing',
    [
      '#!/bin/sh',
      'd=$(dirname "$0"); t=$(printf "\\t")',
      '[ -f "$d/syncthing-fails" ] && exit 1',
      'case "$1 $2 $3" in',
      `  "cli show system") printf '{\\n  "myID": "%s"\\n}\\n' "$(cat "$d/myid")";;`,
      '  "cli config gui") [ "$4" = dump-json ] && [ ! -f "$d/no-api" ] || exit 1',
      `    printf '{\\n  "address": "127.0.0.1:8384",\\n  "useTLS": false,\\n  "apiKey": "test-key"\\n}\\n';;`,
      '  "cli config folders")',
      '    [ "$4" = list ] && { cut -f1 "$d/folders.txt"; exit 0; }',
      '    case "$5 $6" in',
      '      "path get") while IFS="$t" read -r id p; do [ "$id" = "$4" ] && { echo "$p"; exit 0; }; done < "$d/folders.txt"; exit 1;;',
      '      "paused set") [ -f "$d/pause-fails" ] && exit 1; echo "$4 $7" >> "$d/paused.log"; echo "$7" > "$d/paused-$4";;',
      '      "paused get") cat "$d/paused-$4" 2>/dev/null || echo false;;',
      '    esac;;',
      // ignored.txt: paths this machine's Syncthing ignores, one to a line, as the folder's index names them.
      `  "cli debug file") grep -qxF "$5" "$d/ignored.txt" 2>/dev/null && echo '{"ignored": true}' || echo "{}";;`,
      'esac',
      '',
    ].join('\n'),
  );
  // curl to that API: scans are logged, status and need come from settle.json — how many polls the other machine's
  // index lags behind, what is on its way and for how many polls.
  tool(
    home,
    'curl',
    `#!${process.execPath}
const fs = require('fs'), path = require('path');
const d = __dirname, a = process.argv.slice(2), at = (f) => path.join(d, f);
let method = 'GET', url = '', w = null;
const q = {};
for (let i = 0; i < a.length; i++) {
  const x = a[i];
  if (x === '-X') method = a[++i];
  else if (x === '-w') w = a[++i];
  else if (['-o', '-m', '-K', '--unix-socket'].includes(x)) i++;
  else if (x === '--data-urlencode') { const kv = a[++i], j = kv.indexOf('='); q[kv.slice(0, j)] = kv.slice(j + 1); }
  else if (!x.startsWith('-')) url = x;
}
fs.appendFileSync(at('curl-stdin.log'), fs.readFileSync(0, 'utf8'));
const s = JSON.parse(fs.readFileSync(at('settle.json'), 'utf8'));
const me = fs.readFileSync(at('myid'), 'utf8').trim();
const p = new URL(url).pathname;
if (p === '/rest/db/scan' && method === 'POST') {
  fs.appendFileSync(at('scans.log'), q.folder + '|' + q.sub + '\\n');
  process.stdout.write(w ? (s.scanFails ? '500' : '200') : '');
} else if (p === '/rest/db/status') {
  s.polls = (s.polls || 0) + 1;
  fs.writeFileSync(at('settle.json'), JSON.stringify(s));
  const remoteSequence = {};
  // lagAfterPause: once a folder was paused here, the other machine's index never catches up.
  const paused = fs.existsSync(at('paused.log')) && fs.readFileSync(at('paused.log'), 'utf8').includes(' true');
  // lagFrom: the other machine's index falls behind from this poll on (after the first settle of a command).
  const behind = s.polls <= (s.lag || 0) || (s.lagAfterPause && paused) || (s.lagFrom && s.polls >= s.lagFrom);
  for (const id of ['HERE-ID', 'M3-ID']) if (id !== me) remoteSequence[id] = behind ? 3 : 10;
  const need = s.polls <= (s.needPolls || 0) ? s.need || [] : [];
  process.stdout.write(JSON.stringify({ state: s.state || 'idle', sequence: 10, remoteSequence, needTotalItems: need.length }, null, 2));
} else if (p === '/rest/db/need') {
  const need = s.polls <= (s.needPolls || 0) ? s.need || [] : [];
  process.stdout.write(JSON.stringify({ progress: [], queued: [], rest: need.map((name) => ({ name })) }, null, 2));
} else process.exit(22);
`,
  );
  fs.writeFileSync(path.join(bin(home), 'settle.json'), '{}');
  tool(
    home,
    'docker',
    '#!/bin/sh\n[ "$1" = ps ] && cat "$(dirname "$0")/containers" 2>/dev/null | cut -f1\n[ "$1" = inspect ] && grep "^$4" "$(dirname "$0")/containers" | cut -f2-\nexit 0\n',
  );
  tool(home, 'lsof', '#!/bin/sh\ncat "$(dirname "$0")/lsof.txt" 2>/dev/null\nexit 0\n');
  fs.writeFileSync(path.join(bin(home), 'sync.json'), JSON.stringify({ folders: {}, code: 0 } satisfies SyncConfig));
  fs.writeFileSync(path.join(bin(home), 'folders.txt'), '');
}

/**
 * A live session of the project on a machine: a real process, as Claude Code's session file
 * names it. Not a child of this one — a child that ended stays a zombie until Node reaps it,
 * and `kill -0` would still find it.
 */
export function session(home: string, status: string): number {
  const pid = Number(execFileSync('sh', ['-c', 'sleep 60 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).trim());
  sleepers.push(pid);
  write(
    path.join(config(home), 'sessions', `${pid}.json`),
    JSON.stringify({ pid, sessionId: CONVERSATION, status, cwd: projDir(home) }),
  );
  return pid;
}

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export function deps(over: Partial<MoveDeps> = {}): MoveDeps {
  const run = (home: string, script: string) => {
    const res = spawnSync('sh', ['-c', script], {
      // The fake syncthing-caught-up comes first, as ~/.local/bin does on the stations.
      env: {
        PATH: `${path.join(home, '.local', 'bin')}:${process.env['PATH']}`,
        HOME: home,
        CLAUDE_CONFIG_DIR: config(home),
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { status: res.status ?? 1, stdout: res.stdout ?? '' };
  };
  return {
    env: {
      VDX_ENVIRONMENT: path.join(base, 'env.yaml'),
      VDX_HOST: 'here',
      CLAUDE_CONFIG_DIR: config(here),
      PATH: process.env['PATH'],
    },
    home: here,
    interactive: true,
    log: (l) => logs.push(l),
    ask: () => '',
    sh: (script) => run(here, script),
    // ssh -o … -o … <host> "sh -c '<script>'"
    ssh: (args) => (args.at(-2) === 'm3' ? run(m3, args.at(-1)!) : { status: 255, stdout: '' }),
    hook: (command, env) =>
      spawnSync('sh', ['-c', command], { env: { ...process.env, ...env }, stdio: 'ignore' }).status ?? 1,
    restart: (input) => {
      restarts.push(input);
      return 0;
    },
    sleep: () => {},
    today: '2026-10-27',
    ...over,
  };
}

export const move = (over: Partial<MoveDeps> = {}, dryRun = false) =>
  runMove({ sources: [projDir(here)], folder: path.join(here, 'AI Projects', 'GA'), dryRun }, deps(over));

export function setUp(): void {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-move-')));
  // git's own upkeep after a commit runs in the background: its maintenance.lock came into a tree compared later.
  fs.writeFileSync(path.join(base, 'gitconfig'), '[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n');
  process.env['GIT_CONFIG_GLOBAL'] = path.join(base, 'gitconfig');
  process.env['GIT_CONFIG_NOSYSTEM'] = '1';
  here = path.join(base, 'here');
  m3 = path.join(base, 'm3');
  logs = [];
  restarts = [];
  sleepers = [];
  machine(here);
  machine(m3);
  syncedFolder(here, path.join(here, 'AI Projects'));
  syncedFolder(m3, path.join(m3, 'AI Projects'));
  // Here the project is a personal git repo with its memory path in the tracked settings.json.
  const root = projDir(here);
  write(path.join(root, '.claude', 'settings.json'), JSON.stringify({ autoMemoryDirectory: `${root}/.claude/memory` }));
  write(path.join(root, '.claude', 'memory', 'MEMORY.md'), '- a note\n');
  git(root, 'init', '-q');
  git(root, 'add', '.claude/settings.json', 'README.md');
  git(root, 'commit', '-q', '-m', 'init');
  write(path.join(config(here), 'projects', projectDirName(root), `${CONVERSATION}.jsonl`), '{}\n');
  write(
    path.join(config(here), '.claude.json'),
    JSON.stringify({ projects: { [root]: { hasTrustDialogAccepted: true, allowedTools: ['Bash(ls)'] } } }),
  );
  write(
    path.join(base, 'env.yaml'),
    [
      'agent:',
      '  command: sleep',
      'session:',
      '  machines: [here, m3]',
      'move:',
      '  after:',
      '    - name: recorder',
      `      command: 'echo "$VDX_MOVE_FROM|$VDX_MOVE_TO" > ${path.join(base, 'hook.txt')}'`,
      '',
    ].join('\n'),
  );
}

export function tearDown(): void {
  for (const pid of sleepers) if (alive(pid)) process.kill(pid, 'SIGKILL');
  for (const [k, v] of [
    ['GIT_CONFIG_GLOBAL', saved.global],
    ['GIT_CONFIG_NOSYSTEM', saved.nosystem],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(base, { recursive: true, force: true });
}

/**
 * The machine's `<folder>` is another volume to the scripts — their `stat` says so — so `mv` into it copies and then
 * deletes, as onto the stations' /Volumes/Working.
 */
export function otherVolume(home: string, folder: string): void {
  fs.mkdirSync(path.join(home, 'AI Projects', folder), { recursive: true });
  tool(home, 'stat', `#!/bin/sh\nfor p; do :; done\ncase "$p/" in (*/${folder}/*) echo 2;; (*) echo 1;; esac\n`);
}

/** Every file, link and folder under a machine's home but its tools and its state: the path, and what it holds. */
export function tree(home: string, under = 'AI Projects'): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      const rel = path.relative(home, p);
      if (e.isSymbolicLink()) out[rel] = `→ ${fs.readlinkSync(p)}`;
      else if (e.isDirectory()) {
        out[rel] = `folder ${(fs.statSync(p).mode & 0o777).toString(8)}`;
        walk(p);
      } else out[rel] = fs.readFileSync(p, 'utf8').replaceAll(base, '');
    }
  };
  if (fs.existsSync(path.join(home, under))) walk(path.join(home, under));
  return out;
}

export const movesDir = (home: string) => path.join(home, '.local', 'state', 'vdx', 'moves');
/** Moves the machine has a state or a note of. */
export const notes = (home: string) =>
  fs.existsSync(movesDir(home)) ? fs.readdirSync(movesDir(home)).filter((n) => n.endsWith('.json')) : [];
/** The process that carried the move out is gone: here it is this one, which goes on. */
export const processGone = () => {
  for (const home of [here, m3])
    for (const n of notes(home)) {
      const file = path.join(movesDir(home), n);
      fs.writeFileSync(file, JSON.stringify({ ...json(file), pid: 99_999_999 }));
    }
};

/**
 * The steps to kill a move at: `few` that differ in kind, or, with VDX_EVERY_STEP=<first>-<last>, every one of them,
 * before it and with it made — ten to twenty seconds each (all of them on 2026-12-20).
 */
export function killSteps(few: [number, boolean][]): [number, boolean][] {
  const [first, last] = (process.env['VDX_EVERY_STEP'] ?? '').split('-').map(Number);
  if (!first || !last) return few;
  return Array.from({ length: last - first + 1 }, (_, k) => first + k).flatMap((n): [number, boolean][] => [
    [n, false],
    [n, true],
  ]);
}

/**
 * The process is gone at its `n`-th step, counted from the first one `from` takes: before the step, or with it made and
 * not noted.
 */
export function killedAt(
  n: number,
  made: boolean,
  from: (script: string) => boolean,
): { over: Partial<MoveDeps>; steps: () => number } {
  const whole = deps();
  let k = 0;
  const step =
    <A, R>(run: (a: A) => R, textOf: (a: A) => string) =>
    (a: A) => {
      if (!k && !from(textOf(a))) return run(a);
      k++;
      if (k !== n) return run(a);
      if (made) run(a);
      throw new Error('killed');
    };
  return { over: { sh: step(whole.sh, (s) => s), ssh: step(whole.ssh, (a) => a.at(-1)!) }, steps: () => k };
}

export const desk = (home: string) => path.join(home, 'Working', 'desk');
export const shelf = (home: string) => path.join(home, 'Working', 'repos');
export const onShelf = (home: string) => path.join(shelf(home), 'example.com', 'grp', 'proj');
export const ORIGIN = 'git@example.com:grp/proj.git';
export const sh = (cwd: string, script: string) => execFileSync('sh', ['-c', script], { cwd, encoding: 'utf8' }).trim();

/** Each machine's desk and shelf under its own ~/Working, three Syncthing folders on each; the origin on example.com. */
export function setUpShelf(): void {
  for (const home of [here, m3]) {
    fs.mkdirSync(shelf(home), { recursive: true });
    fs.mkdirSync(desk(home), { recursive: true });
    setSync(home, (c) => {
      const peer = [{ device: ID(home === here ? m3 : here), name: 'peer' }];
      c.folders = {
        'AI Projects': { path: path.join(home, 'AI Projects'), peers: peer },
        desk: { path: desk(home), peers: peer },
        repos: { path: shelf(home), peers: peer },
      };
    });
  }
  git(projDir(here), 'remote', 'add', 'origin', ORIGIN);
  const env = path.join(base, 'env.yaml');
  fs.writeFileSync(
    env,
    fs.readFileSync(env, 'utf8').replace('move:\n', 'move:\n  desk: ~/Working/desk\n  shelf: ~/Working/repos\n'),
  );
}

/** A clone of the project's server on both shelves, its origin the project's. */
export function secondClone(): void {
  const server = path.join(base, 'server.git');
  execFileSync('git', ['clone', '-q', '--bare', projDir(here), server]);
  execFileSync('git', ['clone', '-q', server, onShelf(here)]);
  git(onShelf(here), 'remote', 'set-url', 'origin', ORIGIN);
  fs.cpSync(onShelf(here), onShelf(m3), { recursive: true });
}

/** The project's origin a real server: its branches are on origin, the upstream set; the URL stays example.com. */
export function withServer(): string {
  const root = projDir(here);
  const server = path.join(base, 'server.git');
  execFileSync('git', ['clone', '-q', '--bare', root, server]);
  git(root, 'remote', 'set-url', 'origin', server);
  git(root, 'fetch', '-q', 'origin');
  const branch = git(root, 'symbolic-ref', '--short', 'HEAD').toString().trim();
  git(root, 'branch', '-q', `--set-upstream-to=origin/${branch}`);
  git(root, 'remote', 'set-url', 'origin', ORIGIN);
  return branch;
}

/** The project, all of it committed and on its server: nothing of its own. */
export function allOnServer(): string {
  withServer();
  const root = projDir(here);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'all of it');
  git(root, 'push', '-q', path.join(base, 'server.git'), 'HEAD');
  git(root, 'fetch', '-q', path.join(base, 'server.git'), '+refs/heads/*:refs/remotes/origin/*');
  return root;
}
