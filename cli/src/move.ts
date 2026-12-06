import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  type Environment,
  hostLabel,
  loadEnvironment,
  type MoveHook,
  remotePathWord,
  resolveEnvironmentPath,
  resolveProjectRoot,
  shellQuote,
} from './ai.ts';
import {
  claudeConfigDir,
  claudeTrusts,
  LIVE_SESSIONS_SCRIPT,
  type LiveSession,
  describeAge,
  parseMachineReport,
  projectDirName,
  runsInProject,
} from './conversations.ts';
import {
  describeMemory,
  fixProjectMemory,
  memoryApplies,
  memoryState,
  moveConversations,
  personalHosts,
} from './memory.ts';
import { at, dict, errorMessage, list, str } from './narrow.ts';
import { settle, type SettleDeps, type Spot } from './settle.ts';

/**
 * `vdx move <project>… <folder>` — moves projects into a folder on every machine of
 * the profile (`session.machines`) and takes along what Claude Code files by the
 * folder's path: the memory path, the conversations, the trust in the folder
 * (claude-memory-in-project DL #17, #18).
 *
 * Any move works (DL #20): within a Syncthing folder, from one into another, out of
 * Syncthing, into it, or beside it. Each machine says where the old and the new path lie
 * in Syncthing (syncthing-caught-up --json), and the plan names the case and what the
 * folder's peers outside the profile will see.
 *
 * Nothing changes until every check passed on every machine: the new place is free,
 * each machine answers, Syncthing has caught up with the folder, no session of the
 * project is in a turn, no container mounts it. An idle session is closed only after a
 * yes and is started again in the new place, in the same conversation. The Syncthing
 * folders of both paths are paused on every machine while the `mv` runs on each — else
 * one machine gets the other's deletion of the old path before its own `mv` — and
 * resumed whatever happens (DL #19). A machine whose `mv` fails puts the others back.
 *
 * Copies: the machines of a synced folder hold one copy, each moves it, so what
 * Syncthing does not carry (`node_modules`, builds, a container's database) moves along;
 * a folder on a network disk or in a cloud folder is one copy everywhere, moved once;
 * any other folder is a machine's own copy. Copies whose new places Syncthing would merge
 * cannot all go: the person picks one, the others stay where they are (DL #22).
 */

export const EXIT_MOVED = 0;
export const EXIT_USAGE = 2;
export const EXIT_REFUSED = 3;
export const EXIT_FAILED = 4;

/** What a shell script printed and how it ended; null — the machine did not answer. */
type Ran = { status: number; stdout: string } | null;

export interface MoveDeps {
  env: NodeJS.ProcessEnv;
  home: string;
  /** A person at a terminal can answer. */
  interactive: boolean;
  log: (line: string) => void;
  ask: (prompt: string) => string | null;
  /** A shell script on this machine, with HOME set to `home`. */
  sh: (script: string) => Ran;
  /** ssh with this argv; null when ssh is not on PATH. */
  ssh: (args: string[]) => Ran;
  /** A `move.after` command on this machine; its output goes to the person. Returns the exit status. */
  hook: (command: string, env: Record<string, string>) => number;
  /** Start the agent again in its conversation, in the new place: here (host null) or on `host`. */
  restart: (input: {
    host: string | null;
    path: string;
    conversation: string;
    focused: boolean;
    hq: boolean;
  }) => number;
  sleep: (ms: number) => void;
  today: string;
  /** How long to wait for Syncthing to catch up with a folder; default a minute. */
  syncWaitMs?: number;
  /** How long to wait for Syncthing to settle on a path two machines wrote (settle.ts); default 15 minutes. */
  settleWaitMs?: number;
}

export interface Machine {
  label: string;
  /** null — this machine. */
  host: string | null;
}

/** One project that moves: `vdx move`, or `vdx take`/`vdx shelve` with their steps on the shelf. */
export interface Planned {
  name: string;
  from: string;
  to: string;
  /** `vdx take` of a project already in its place: only its link on the shelf is made. */
  stay?: boolean;
  /**
   * `vdx shelve` of a second checkout whose place a clone of it holds (DL #33): after `prepare` kept its own in that
   * clone (`to`) and beside it, the folder goes — `rm -rf` on every machine that has it, in the pause.
   */
  drop?: boolean;
  shelf?: ShelfSteps;
  /** Lines for the plan: what `vdx take`/`vdx shelve` found on the shelf. */
  notes?: string[];
  /**
   * After the move, on this machine, once Syncthing settled on the new place (DL #31): what the project keeps beside
   * it on the shelf; false — failed, said.
   */
  finish?: () => boolean;
  /** What `finish` leaves undone when Syncthing does not settle, and the command that does it later. */
  finishLater?: string;
  /**
   * What `finish` writes on this machine besides the new place (`<place>.own/`): Syncthing here scans it with the new
   * place, and the other machines have it, before the command ends (Sidetrack #18).
   */
  finishWrites?: string[];
  /** false: the memory path stays as it is (`vdx shelve`: the shelf is an archive; the next take sets it). */
  fixMemory?: boolean;
  /** After the questions, before the pause, on this machine: its undo, or null — failed and said, nothing moves. */
  prepare?: () => (() => void) | null;
  /**
   * What `prepare` writes on this machine besides the old place (`<clone>.own/`, the clone a second checkout leaves its
   * refs in): settled with the old places before the pause (Sidetrack #18).
   */
  prepareWrites?: string[];
}

/**
 * What `vdx take` and `vdx shelve` do on the shelf, on every machine that has it, while the
 * folders are paused: one machine's step alone Syncthing carries wrongly — a link made on one
 * machine is lost to the others' deletion, a folder deleted on one keeps the others' ignored
 * files (claude-memory-in-project DL #28).
 */
export interface ShelfSteps {
  /** The shelf's folder: a machine without it gets no step here. */
  root: string;
  /** `vdx take`: a link at `path`, relative, to the project's new place. */
  link?: { path: string; target: string };
  /** `vdx take`: what stands at the link's place goes first — a second clone of the project, without its own. */
  dropClone?: boolean;
  /** `vdx take`: a link at the place to another target goes, if it leads into this folder (the desk). */
  replaceLinksInto?: string;
  /** `vdx shelve`: the link at the new place goes first, if it still has this target. */
  unlink?: { path: string; target: string };
}

/** syncthing-caught-up's answer for one path on one machine. */
interface SyncAt {
  /** The Syncthing folder (its id) the path lies in; null — none. */
  folder: string | null;
  /** 0 caught up, 1 changes on the way, 2 not in a Syncthing folder, 3 cannot tell. */
  code: number;
}

interface Peer {
  device: string;
  name: string;
}

interface Probe {
  home: string | null;
  sessions: LiveSession[];
  /** Projects whose folder this machine has. */
  old: Set<number>;
  /** Projects whose new place is taken on this machine. */
  dest: Set<number>;
  /** Projects whose new place is a link on this machine, with its target. */
  destLink: Map<number, string>;
  /** Projects whose shelf this machine has. */
  shelf: Set<number>;
  /** At the place of a project's shelf link: a link (its target), or something else (taken). */
  link: Map<number, string>;
  linkTaken: Set<number>;
  /** syncthing-caught-up answered: per project, where its old and new path (and its shelf link) lie in Syncthing. */
  caughtUp: boolean;
  sync: Map<number, { from: SyncAt; to: SyncAt; link?: SyncAt }>;
  /** Folder id → its peers, as syncthing-caught-up names them. */
  peers: Map<string, Peer[]>;
  /** This machine's Syncthing device id (`syncthing cli`); null — no syncthing command here. */
  myId: string | null;
  /** Projects whose folder is on a network disk: the same folder on every machine that sees it. */
  shared: Set<number>;
  /** Projects whose new place is on another volume: `mv` copies, then deletes. */
  otherVolume: Set<number>;
  /** The git state of this machine's copy, for choosing between copies. */
  git: Map<number, { head: string | null; dirty: number; committed: number | null }>;
  /** Running containers and the host paths they mount; null — no docker here. */
  containers: { name: string; sources: string[] }[] | null;
  /** Processes whose working directory lies in a project's folder (lsof), with their parent. */
  cwds: { project: number; pid: number; ppid: number; command: string }[];
}

/** A session of a project to close before the move and start again after it. */
interface Found {
  machine: Machine;
  project: number;
  live: LiveSession;
  /** Read when it is closed: from its process's environment. */
  mode?: 'focused' | 'hq' | 'mail' | 'plain';
}

/** One copy of a project's folder, and where its `mv` runs. */
interface Copy {
  kind: 'synced' | 'shared' | 'own';
  /** The machines whose old folder this copy is: their sessions close, their folder goes. */
  machines: Machine[];
  /** Every machine of a synced copy; one of a shared one. */
  mvOn: Machine[];
}

/** What happens to one project: which copies move, which folders pause, who sees what. */
interface ProjectPlan {
  copies: Copy[];
  /** The copies' new places would be merged by Syncthing: one goes, the person picks. */
  pick: boolean;
  chosen: Copy[];
  /** Folders that pause, per machine. */
  pause: Map<Machine, Set<string>>;
  /** Machines whose copy of the new place Syncthing fills. */
  receivers: Machine[];
  /** Peers of the folders outside the profile, and what they get. */
  outside: { name: string; gets: 'deletion' | 'download' | 'own blocks' }[];
}

const SYNC_POLL_MS = 5_000;
/** A project that stays where it is (`vdx take` of one in its place): no copy moves, nothing of its own pauses. */
const stays = (): ProjectPlan => ({
  copies: [],
  pick: false,
  chosen: [],
  pause: new Map(),
  receivers: [],
  outside: [],
});
/** Paths under the home directory whose content a cloud service keeps the same on every machine. */
const CLOUD_DIRS = ['Dropbox', 'Library/CloudStorage', 'Library/Mobile Documents'];
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'tcsh']);
const VERDICT_CODE: Record<string, number> = { 'caught-up': 0, ignored: 0, incoming: 1, outside: 2, unknown: 3 };

/** This machine, then the profile's other machines (`session.machines`). */
export function profileMachines(environment: Environment, env: NodeJS.ProcessEnv): Machine[] {
  const hereLabel = hostLabel(env);
  return [
    { label: hereLabel, host: null },
    ...(environment.session?.machines ?? [])
      .filter((m) => m.toLowerCase() !== hereLabel.toLowerCase())
      .map((m) => ({ label: m, host: m })),
  ];
}

/** settle.ts on the machines of a move. */
export function settleDepsOf(deps: MoveDeps): SettleDeps {
  return {
    home: deps.home,
    run: (m, script) => runOn(m, script, deps),
    log: deps.log,
    sleep: deps.sleep,
    ...(deps.settleWaitMs !== undefined ? { waitMs: deps.settleWaitMs } : {}),
    known: new Map(),
  };
}

/**
 * After this machine's own steps — its own beside a clone or back from beside it, a clone onto the server branch, the
 * memory path: Syncthing scans where they wrote, here and on each machine with the path, and the others have it
 * (Sidetrack #18). false — not settled, said.
 */
export function carried(spots: Spot[], settling: SettleDeps, deps: MoveDeps): boolean {
  if (!spots.length) return true;
  const what = [...new Set(spots.map((s) => tilde(s.path, deps.home)))].join(', ');
  const done = settle(spots, what, settling);
  if (done.ok) return true;
  deps.log(`⚠ Syncthing has not carried what this machine wrote in ${what} to the others: ${done.why}`);
  return false;
}

function runOn(m: Machine, script: string, deps: MoveDeps): Ran {
  if (m.host === null) return deps.sh(script);
  // A dead link is noticed in 30 s; the whole call has no limit: an `mv` onto another volume copies, for minutes
  // (restore-after-any-crash Sidetrack #4).
  return deps.ssh([
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=5',
    '-o',
    'ServerAliveInterval=10',
    '-o',
    'ServerAliveCountMax=3',
    m.host,
    `sh -c ${shellQuote(script)}`,
  ]);
}

/**
 * zoxide's paths under the old place, moved to the new one with their scores — on a machine whose copy moved
 * (nas-info `vdx-move-zoxide-paths`, the owner 2026-11-19: «vdx move не помешает научить ещё и в "z" находить и
 * менять пути»). zoxide 0.10 hides paths that are gone (`--all` shows them) and adds none that is not there, so
 * it runs after the machine's own `mv`. Prints `<moved> <dropped>` (a subfolder gone with the move is dropped), or
 * `skip <why>`: no zoxide, the new place not on this machine, the old one still there (a copy that stays).
 */
export function zoxideScript(from: string, to: string, home: string): string {
  return [
    'command -v zoxide >/dev/null 2>&1 || { echo "skip no zoxide"; exit 0; }',
    `from=${remotePathWord(from, home)}; to=${remotePathWord(to, home)}`,
    '[ -d "$to" ] || { echo "skip not here"; exit 0; }',
    '[ -e "$from" ] && { echo "skip the old place stays"; exit 0; }',
    'list=$(zoxide query --list --score --all 2>/dev/null)',
    'moved=0; dropped=0',
    'while IFS= read -r line; do',
    '  s=${line#"${line%%[! ]*}"}; score=${s%% *}; p=${s#* }',
    '  case "$p" in "$from"|"$from"/*)',
    '    new="$to${p#"$from"}"',
    '    if [ -d "$new" ] && zoxide add --score "$score" -- "$new"; then moved=$((moved + 1)); else dropped=$((dropped + 1)); fi',
    '    zoxide remove -- "$p";;',
    '  esac',
    'done <<EOF',
    '$list',
    'EOF',
    'echo "$moved $dropped"',
  ].join('\n');
}

/** `p` with its existing part resolved through links: the new folder may not be there yet. */
export function realish(p: string): string {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    const up = path.dirname(abs);
    return up === abs ? abs : path.join(realish(up), path.basename(abs));
  }
}

export function expandHome(p: string, home: string): string {
  return p.replace(/^~(?=$|\/)/, home);
}

export function tilde(p: string, home: string): string {
  return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}

export function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent + path.sep);
}

/** A path under this home as it is on a machine with home `there`; any other path as is. */
function onMachine(p: string, home: string, there: string | null): string {
  const rel = path.relative(home, p);
  return there && !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join(there, rel) : p;
}

/** The tmux pane of a session, from its session file (`name:@window.%pane`). */
function paneOf(live: LiveSession): string | null {
  return live.tmux?.match(/\.(%\d+)$/)?.[1] ?? null;
}

const FIND_CAUGHT_UP = 'c=$(command -v syncthing-caught-up 2>/dev/null) || c="$HOME/.local/bin/syncthing-caught-up"';

/**
 * One script for every machine: its live Claude Code sessions (LIVE_SESSIONS_SCRIPT), its
 * Syncthing device id, and per project whether the folder is there and the new place taken;
 * syncthing-caught-up --json on both paths of every project (folder, verdict, peers); whether
 * the folder is on a network disk (df: `//host/…`, `host:/…`) and the new place on another
 * volume; the copy's git state; running containers' mounts; processes working in the folder.
 * Paths go as words under that machine's home.
 */
function probeScript(moves: Planned[], home: string): string {
  const lines = [
    `(${LIVE_SESSIONS_SCRIPT})`,
    FIND_CAUGHT_UP,
    'dev() { if [ "$(uname)" = Darwin ]; then stat -f %d "$1"; else stat -c %d "$1"; fi 2>/dev/null; }',
    'if command -v syncthing >/dev/null 2>&1; then',
    `  id=$(syncthing cli show system 2>/dev/null | sed -n 's/.*"myID": *"\\([^"]*\\)".*/\\1/p' | head -n 1)`,
    '  echo "myid ${id:-none}"',
    'else echo "myid none"; fi',
  ];
  moves.forEach((m, i) => {
    lines.push(
      `o${i}=${remotePathWord(m.from, home)}; d${i}=${remotePathWord(m.to, home)}`,
      `if [ -d "$o${i}" ]; then`,
      `  echo "old ${i}"`,
      `  f=$(df -P "$o${i}" 2>/dev/null | awk 'NR==2{print $1}'); case "$f" in //*|*:*) echo "shared ${i}";; esac`,
      `  q=$d${i}; q=\${q%/*}; while [ -n "$q" ] && [ ! -e "$q" ]; do q=\${q%/*}; done`,
      `  [ "$(dev "$o${i}")" = "$(dev "\${q:-/}")" ] || echo "volume ${i}"`,
      `  if [ -e "$o${i}/.git" ]; then`,
      `    echo "git ${i} $(git -C "$o${i}" rev-parse --short HEAD 2>/dev/null || echo -) $(git -C "$o${i}" status --porcelain 2>/dev/null | wc -l | tr -d ' ') $(git -C "$o${i}" log -1 --format=%ct 2>/dev/null || echo -)"`,
      '  fi',
      'fi',
      `if [ -L "$d${i}" ]; then printf 'destlink ${i} %s\\n' "$(readlink "$d${i}")"; elif [ -e "$d${i}" ]; then echo "dest ${i}"; fi`,
    );
    const s = m.shelf;
    if (s) lines.push(`[ -d ${remotePathWord(s.root, home)} ] && echo "shelf ${i}"`);
    if (s?.link)
      lines.push(
        `l${i}=${remotePathWord(s.link.path, home)}`,
        `if [ -L "$l${i}" ]; then printf 'link ${i} %s\\n' "$(readlink "$l${i}")"; elif [ -e "$l${i}" ]; then echo "linktaken ${i}"; fi`,
      );
  });
  // Not --fast: with files needed anywhere in the Syncthing folder it cannot tell whether
  // they lie in this one, and a busy folder always needs some (exit 3, 2026-10-27).
  const words = moves.map((m, i) => `"$o${i}" "$d${i}"${m.shelf?.link ? ` "$l${i}"` : ''}`).join(' ');
  lines.push(
    `if [ -x "$c" ]; then printf 'caught '; "$c" --json ${words} 2>/dev/null | tr -d '\\n'; echo; else echo "caught none"; fi`,
    'if command -v docker >/dev/null 2>&1; then',
    '  echo docker',
    `  docker ps -q 2>/dev/null | while read -r k; do printf 'mounts '; docker inspect --format '{{.Name}}{{range .Mounts}}{{"\\t"}}{{.Source}}{{end}}' "$k" 2>/dev/null || echo; done`,
    'fi',
    // The probe's parent — vdx itself here, sshd there — is no process of the project.
    'if command -v lsof >/dev/null 2>&1; then',
    '  self=$PPID',
    '  lsof -R -d cwd -FpRcn 2>/dev/null | while IFS= read -r l; do case "$l" in',
    '    p*) p=${l#p};; R*) r=${l#R};; c*) cm=${l#c};;',
    '    n*) n=${l#n}; [ "$p" = "$self" ] && continue',
    ...moves.map((_, i) => `      case "$n" in "$o${i}"|"$o${i}"/*) echo "cwd ${i} $p $r $cm";; esac`),
    '      ;;',
    '  esac; done',
    'fi',
    'exit 0',
  );
  return lines.join('\n');
}

function parseCaught(text: string, probe: Probe, moves: Planned[]): void {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return;
  }
  const paths = list(at(data, 'paths'));
  const syncAt = (p: unknown): SyncAt => ({
    folder: str(at(p, 'folder')) ?? null,
    code: VERDICT_CODE[str(at(p, 'verdict')) ?? ''] ?? 3,
  });
  // The paths as probeScript gave them: old and new place, then the shelf link's place, if any.
  let k = 0;
  moves.forEach((m, i) => {
    const from = syncAt(paths[k++]);
    const to = syncAt(paths[k++]);
    probe.sync.set(i, m.shelf?.link ? { from, to, link: syncAt(paths[k++]) } : { from, to });
  });
  for (const [id, f] of Object.entries(dict(at(data, 'folders')) ?? {})) {
    const peers = list(at(f, 'peers')).flatMap((p) => {
      const device = str(at(p, 'device'));
      return device ? [{ device, name: str(at(p, 'name')) ?? device.slice(0, 7) }] : [];
    });
    probe.peers.set(id, peers);
  }
  probe.caughtUp = true;
}

function parseProbe(text: string, moves: Planned[]): Probe {
  const report = parseMachineReport(text);
  const probe: Probe = {
    ...report,
    old: new Set(),
    dest: new Set(),
    destLink: new Map(),
    shelf: new Set(),
    link: new Map(),
    linkTaken: new Set(),
    caughtUp: false,
    sync: new Map(),
    peers: new Map(),
    myId: null,
    shared: new Set(),
    otherVolume: new Set(),
    git: new Map(),
    containers: null,
    cwds: [],
  };
  for (const line of text.split('\n')) {
    if (line.startsWith('caught ')) {
      if (line !== 'caught none') parseCaught(line.slice('caught '.length), probe, moves);
      continue;
    }
    const lk = line.match(/^(link|destlink) (\d+) (.*)$/);
    if (lk) {
      (lk[1] === 'link' ? probe.link : probe.destLink).set(Number(lk[2]), lk[3]!);
      continue;
    }
    if (line === 'docker') {
      probe.containers = [];
      continue;
    }
    if (line.startsWith('mounts ')) {
      const [name, ...sources] = line.slice('mounts '.length).split('\t');
      if (name) probe.containers?.push({ name: name.replace(/^\//, ''), sources: sources.filter(Boolean) });
      continue;
    }
    const id = line.match(/^myid (\S+)$/);
    if (id) {
      probe.myId = id[1] === 'none' ? null : id[1]!;
      continue;
    }
    const cwd = line.match(/^cwd (\d+) (\d+) (\d+) (.*)$/);
    if (cwd) {
      probe.cwds.push({ project: Number(cwd[1]), pid: Number(cwd[2]), ppid: Number(cwd[3]), command: cwd[4]! });
      continue;
    }
    const g = line.match(/^git (\d+) (\S+) (\d+) (\S+)$/);
    if (g) {
      probe.git.set(Number(g[1]), {
        head: g[2] === '-' ? null : g[2]!,
        dirty: Number(g[3]),
        committed: g[4] === '-' ? null : Number(g[4]),
      });
      continue;
    }
    const m = line.match(/^(old|dest|shared|volume|shelf|linktaken) (\d+)$/);
    if (!m) continue;
    const i = Number(m[2]);
    (
      ({
        old: probe.old,
        dest: probe.dest,
        shared: probe.shared,
        volume: probe.otherVolume,
        shelf: probe.shelf,
        linktaken: probe.linkTaken,
      }) as const
    )[m[1] as 'old' | 'dest' | 'shared' | 'volume' | 'shelf' | 'linktaken'].add(i);
  }
  return probe;
}

function caughtUpProblem(code: number | undefined): string | null {
  if (code === undefined || code === 0 || code === 2) return null;
  if (code === 1) return 'Syncthing still has changes of the folder on the way';
  if (code === 3) return 'Syncthing cannot tell whether it has caught up with the folder';
  return `syncthing-caught-up answered ${code}`;
}

/**
 * Ends a session: checks the pid is still the agent, prints its mode (from the
 * process's environment, as `vdx ai` reads it), sends SIGTERM, waits up to 10 s, closes
 * its tmux pane. Exit 3 — the pid is not the agent any more; 1 — it did not end.
 */
function endScript(live: LiveSession, agent: string): string {
  const pane = paneOf(live);
  return [
    `p=${live.pid}`,
    `ps -o args= -p $p 2>/dev/null | grep -q -- ${shellQuote(agent)} || exit 3`,
    `if [ -r /proc/$p/environ ]; then e=$(tr '\\0' ' ' < /proc/$p/environ); else e=$(ps -E -ww -o command= -p $p 2>/dev/null); fi`,
    'case " $e " in *" VDX_FOCUSED=1 "*) echo focused;; *" VDX_HQ=1 "*) echo hq;; *" VDX_INTERCOM=1 "*) echo mail;; *) echo plain;; esac',
    'kill -TERM $p',
    'i=0; while kill -0 $p 2>/dev/null && [ $i -lt 40 ]; do sleep 0.25; i=$((i+1)); done',
    'kill -0 $p 2>/dev/null && exit 1',
    ...(pane ? [`tmux kill-pane -t ${shellQuote(pane)} 2>/dev/null`] : []),
    'exit 0',
  ].join('; ');
}

/**
 * A link at `link.path`, made on this machine: a link already there goes first; something else only when it is
 * the second clone that goes (`drop`, a clone: `.git` in it) — else exit 3, nothing touched.
 */
function linkScript(link: { path: string; target: string }, drop: boolean, home: string): string {
  return [
    `l=${remotePathWord(link.path, home)}`,
    'if [ -L "$l" ]; then rm "$l" || exit 1',
    `elif [ -e "$l" ]; then ${drop ? '[ -e "$l/.git" ] || exit 3; rm -rf "$l" || exit 1' : 'exit 3'}; fi`,
    `mkdir -p "\${l%/*}" && ln -s ${shellQuote(link.target)} "$l"`,
  ].join('\n');
}

/** The link at the new place goes, if it is still a link with this target; else exit 3. */
function unlinkScript(link: { path: string; target: string }, home: string): string {
  return `l=${remotePathWord(link.path, home)}; [ -L "$l" ] && [ "$(readlink "$l")" = ${shellQuote(link.target)} ] || exit 3; rm "$l"`;
}

/** A second checkout's folder goes: only a git repository (`.git` a folder in it), else exit 3; `check` — only that. */
function dropScript(from: string, home: string, check = false): string {
  return `p=${remotePathWord(from, home)}; [ -d "$p/.git" ] || exit 3${check ? '' : '; rm -rf "$p"'}`;
}

function mvScript(from: string, to: string, home: string): string {
  return `mkdir -p ${remotePathWord(path.dirname(to), home)} && mv ${remotePathWord(from, home)} ${remotePathWord(to, home)}`;
}

/** `.claude.json` of Claude Code: in CLAUDE_CONFIG_DIR, else the home directory. */
function claudeJson(env: NodeJS.ProcessEnv, home: string): string {
  const dir = env['CLAUDE_CONFIG_DIR']?.trim();
  return path.join(dir ? path.resolve(dir.replace(/^~(?=$|\/)/, home)) : home, '.claude.json');
}

/**
 * The old folder's record in Claude Code's `.claude.json`, trust and all, under the new
 * path: the person's own earlier answer, not one given for them (DL #18). Written through
 * a link (the file may live in a synced folder), by a rename next to it.
 */
function carryTrust(from: string, to: string, env: NodeJS.ProcessEnv, home: string): void {
  const file = fs.realpathSync(claudeJson(env, home));
  const data = dict(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (!data) throw new Error(`${file} holds no JSON object`);
  const projects = dict(data['projects']) ?? {};
  projects[to.normalize('NFC')] = { ...(dict(projects[from.normalize('NFC')]) ?? {}), hasTrustDialogAccepted: true };
  data['projects'] = projects;
  const tmp = `${file}.vdx-move-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: fs.statSync(file).mode });
  fs.renameSync(tmp, file);
}

function settingsChanged(root: string): boolean {
  const run = (args: string[]) => spawnSync('git', ['-C', root, ...args], { stdio: 'ignore' }).status;
  return (
    run(['ls-files', '--error-unmatch', '.claude/settings.json']) === 0 &&
    run(['diff', '--quiet', '--', '.claude/settings.json']) === 1
  );
}

/**
 * The repositories whose `git worktree` links a move cuts, read on this machine: by the main
 * repository's path, its linked worktrees. git keeps both ends as absolute paths — a worktree's
 * `.git` file names `<main>/.git/worktrees/<name>`, whose `gitdir` names the worktree — so a
 * moved main, or a moved worktree, loses the other end (limeflow and its seven, 2026-11-14).
 */
function worktreeGroups(moves: Planned[]): Map<string, Set<string>> {
  const groups = new Map<string, Set<string>>();
  const add = (main: string, wt: string) => groups.set(main, new Set([...(groups.get(main) ?? []), wt]));
  const read = (file: string) => {
    try {
      return fs.readFileSync(file, 'utf8').trim();
    } catch {
      return null;
    }
  };
  for (const mv of moves) {
    const dotGit = path.join(mv.from, '.git');
    let st: fs.Stats;
    try {
      st = fs.statSync(dotGit);
    } catch {
      continue;
    }
    if (st.isFile()) {
      const main = worktreeMain(mv.from);
      if (main) add(main, mv.from);
    } else if (st.isDirectory()) {
      let names: string[];
      try {
        names = fs.readdirSync(path.join(dotGit, 'worktrees'));
      } catch {
        continue;
      }
      for (const n of names) {
        const admin = path.join(dotGit, 'worktrees', n);
        const gd = read(path.join(admin, 'gitdir'));
        if (gd) add(mv.from, realish(path.dirname(path.resolve(admin, gd))));
      }
    }
  }
  return groups;
}

/**
 * The main repository of a linked worktree — its `.git` is a file naming `<main>/.git/worktrees/<name>`; null — the
 * folder is no worktree (a main repository, a submodule, no git).
 */
export function worktreeMain(dir: string): string | null {
  const dotGit = path.join(dir, '.git');
  let text: string;
  try {
    if (!fs.statSync(dotGit).isFile()) return null;
    text = fs.readFileSync(dotGit, 'utf8');
  } catch {
    return null;
  }
  const m = /^gitdir:\s*(.+)$/m.exec(text);
  const admin = m ? path.resolve(dir, m[1]!.trim()) : null;
  if (!admin || path.basename(path.dirname(admin)) !== 'worktrees') return null;
  const gitDir = path.dirname(path.dirname(admin));
  return realish(path.basename(gitDir) === '.git' ? path.dirname(gitDir) : gitDir);
}

/** Where `p` is once the moves are done: under a moved folder, its new place; else where it was. */
function afterMoves(p: string, moves: Planned[]): string {
  const mv = moves.find((m) => within(p, m.from));
  return mv ? mv.to + p.slice(mv.from.length) : p;
}

/** Run in the main repository's place: the links of every worktree there, both ends; a missing one is passed by. */
function repairScript(main: string, worktrees: string[], home: string): string {
  const words = worktrees.map((w) => remotePathWord(w, home)).join(' ');
  return `cd ${remotePathWord(main, home)} 2>/dev/null || exit 0; set --; for w in ${words}; do [ -e "$w" ] && set -- "$@" "$w"; done; git worktree repair "$@" >/dev/null`;
}

function describeSession(f: Found): string {
  const where = f.live.tmux ? f.live.tmux.replace(/:.*$/, '') : `pid ${f.live.pid}`;
  return `${where} on ${f.machine.label} (${f.live.status ?? 'no status'}, conversation ${f.live.conversation.slice(0, 8)})`;
}

/** The profile, or null after its error is said (exit 2). */
export function loadProfile(verb: string, deps: MoveDeps): Environment | null {
  const profilePath = resolveEnvironmentPath(deps.env, deps.home);
  if (!profilePath) return {};
  try {
    return loadEnvironment(profilePath);
  } catch (e) {
    deps.log(`vdx ${verb}: ${errorMessage(e)}`);
    return null;
  }
}

/** A named project folder: its root, or why it is none. */
export function projectRootOf(src: string, deps: MoveDeps): { root: string } | { refusal: string } {
  const { home } = deps;
  const abs = realish(expandHome(src, home));
  const root = resolveProjectRoot(abs);
  if (!root) return { refusal: `${src}: no such folder` };
  if (root !== abs)
    return { refusal: `${src} lies inside the project ${tilde(root, home)} — name the project's own folder` };
  if (within(realish(home), root) || within(root, realish(claudeConfigDir(deps.env, home))))
    return { refusal: `${tilde(root, home)} is no project folder` };
  return { root };
}

export function runMove(
  input: {
    sources: string[];
    folder: string;
    dryRun: boolean;
    /** Lines for a project's plan (`vdx move` of a desk project: its link on the shelf). */
    notesFor?: (root: string, environment: Environment) => string[];
  },
  deps: MoveDeps,
): number {
  const { log, home } = deps;
  const environment = loadProfile('move', deps);
  if (!environment) return EXIT_USAGE;

  const folder = realish(expandHome(input.folder, home));
  const moves: Planned[] = [];
  const refusals: string[] = [];
  for (const src of input.sources) {
    const found = projectRootOf(src, deps);
    if ('refusal' in found) {
      refusals.push(found.refusal);
      continue;
    }
    const { root } = found;
    const to = path.join(folder, path.basename(root));
    if (to === root) refusals.push(`${tilde(root, home)} is in ${tilde(folder, home)} already`);
    else if (within(folder, root)) refusals.push(`${tilde(folder, home)} lies inside ${tilde(root, home)}`);
    else if (moves.some((m) => m.from === root || m.to === to))
      refusals.push(`${tilde(root, home)}: named twice, or another project has its name`);
    else moves.push({ name: path.basename(root), from: root, to, notes: input.notesFor?.(root, environment) ?? [] });
  }
  if (refusals.length) {
    for (const r of refusals) log(`vdx move: ${r}`);
    log('nothing moved');
    return EXIT_USAGE;
  }
  return carryOut({ verb: 'move', moves, environment, dryRun: input.dryRun, into: `${tilde(folder, home)}/` }, deps);
}

/**
 * The checks on every machine, the plan, the questions, then the move: sessions closed, folders paused,
 * `mv` (and the shelf's steps) on every machine, resumed; conversations, trust, memory path, zoxide,
 * `move.after`; sessions started again. Shared by `vdx move`, `vdx take` and `vdx shelve`.
 */
export function carryOut(
  input: { verb: string; moves: Planned[]; environment: Environment; dryRun: boolean; into: string },
  deps: MoveDeps,
): number {
  const { log, home } = deps;
  const { moves, environment } = input;
  const expand = (p: string) => expandHome(p, home);
  const agent = path.basename(environment.agent?.command ?? 'claude');
  const refusals: string[] = [];

  const machines = profileMachines(environment, deps.env);
  const here = machines[0]!;

  // The checks, on every machine, before anything changes.
  const probes = new Map<Machine, Probe>();
  const probe = (m: Machine): Probe | null => {
    const ran = runOn(m, probeScript(moves, home), deps);
    return ran && ran.status === 0 ? parseProbe(ran.stdout, moves) : null;
  };
  for (const m of machines) {
    const p = probe(m);
    if (!p) {
      log(
        `vdx ${input.verb}: ${m.label} does not answer over ssh — its sessions and its copy of the folder cannot be checked; nothing moved`,
      );
      return EXIT_REFUSED;
    }
    probes.set(m, p);
  }
  const sync = (m: Machine, i: number) => probes.get(m)!.sync.get(i);
  // Changes on the way are waited for, a minute at most.
  const waitUntil = Date.now() + (deps.syncWaitMs ?? 60_000);
  for (const m of machines) {
    for (;;) {
      const pending = moves.some((_, i) => {
        const s = sync(m, i);
        return (probes.get(m)!.old.has(i) && s?.from.code === 1) || s?.to.code === 1 || s?.link?.code === 1;
      });
      if (!pending || Date.now() >= waitUntil) break;
      log(`… Syncthing on ${m.label} has changes on the way — waiting`);
      deps.sleep(SYNC_POLL_MS);
      const again = probe(m);
      if (again) probes.set(m, again);
    }
  }

  const plans = moves.map((mv, i) => (mv.stay ? stays() : planProject(mv, i, machines, here, probes, home)));
  // Which copy goes is asked first: the checks below are about the machines it touches.
  for (const [i, plan] of plans.entries()) {
    if (!plan.pick || input.dryRun) continue;
    log(`${moves[i]!.name}: Syncthing would merge the new places of its copies, so one goes and the others stay:`);
    plan.copies.forEach((c, k) => log(`  ${k + 1}) ${describeCopy(c, i, probes, here)}`));
    if (!deps.interactive) {
      log('✗ which copy goes is asked in a terminal');
      log('nothing moved');
      return EXIT_REFUSED;
    }
    let picked: Copy | undefined;
    for (let tries = 0; tries < 2 && !picked; tries++) {
      const a = deps.ask(`Which copy of ${moves[i]!.name} goes? [1]: `);
      if (a === null) break;
      picked = a.trim() === '' ? plan.copies[0] : /^\d+$/.test(a.trim()) ? plan.copies[Number(a) - 1] : undefined;
    }
    if (!picked) {
      log('nothing moved');
      return EXIT_REFUSED;
    }
    Object.assign(plan, planChosen(i, [picked], machines, probes, moves[i]!.drop === true));
  }
  const affected = (i: number) => new Set(plans[i]!.chosen.flatMap((c) => c.machines));
  const mvOn = (i: number) => plans[i]!.chosen.flatMap((c) => c.mvOn);

  const sessions: Found[] = [];
  const lines: string[][] = moves.map(() => []);
  moves.forEach((mv, i) => {
    const plan = plans[i]!;
    const at = affected(i);
    const movers = mvOn(i);
    for (const m of mv.drop ? [] : [...new Set([...movers, ...plan.receivers])]) {
      if (probes.get(m)!.dest.has(i)) refusals.push(`${tilde(mv.to, home)} is taken on ${m.label}`);
      const dl = probes.get(m)!.destLink.get(i);
      if (dl !== undefined && dl !== mv.shelf?.unlink?.target)
        refusals.push(`${tilde(mv.to, home)} is taken on ${m.label} — a link to ${dl}`);
    }
    shelfChecks(mv, i, plan, machines, probes, home, refusals);
    for (const m of movers) {
      const p = caughtUpProblem(sync(m, i)?.from.code);
      if (p) refusals.push(`${mv.name} on ${m.label}: ${p}`);
    }
    for (const m of [...new Set([...movers, ...plan.receivers])]) {
      const code = sync(m, i)?.to.code;
      if (code === 1) refusals.push(`${mv.name} on ${m.label}: Syncthing has something on the way to the new place`);
      if (code === 3) refusals.push(`${mv.name} on ${m.label}: Syncthing cannot tell about the new place`);
    }
    for (const [m, folders] of plan.pause)
      if (!probes.get(m)!.myId)
        refusals.push(
          `${mv.name} on ${m.label}: no syncthing command there — ${[...folders].join(', ')} cannot be paused while it moves`,
        );
    for (const m of at) {
      const p = probes.get(m)!;
      const ours = p.sessions.filter((live) => runsInProject(live, p.home, mv.from, home));
      for (const live of ours) sessions.push({ machine: m, project: i, live });
      const old = onMachine(mv.from, home, p.home);
      for (const c of p.containers ?? [])
        for (const src of c.sources)
          if (within(src, old)) refusals.push(`container ${c.name} on ${m.label} mounts ${src} — stop it first`);
      if (p.containers === null && (p.old.has(i) || at.has(m)))
        lines[i]!.push(`note: no docker on ${m.label} — containers not checked there`);
      // The agent's own processes go with it: its pane's shell, its MCP servers below it.
      const agentPids = new Set(ours.map((l) => l.pid));
      const parentOf = new Map(p.cwds.map((c) => [c.pid, c.ppid]));
      const ofAgent = (pid: number): boolean => {
        for (let x: number | undefined = pid, hops = 0; x !== undefined && hops < 32; hops++) {
          if (agentPids.has(x)) return true;
          x = parentOf.get(x);
        }
        return false;
      };
      const agentParents = new Set(p.cwds.filter((c) => agentPids.has(c.pid)).map((c) => c.ppid));
      const named: string[] = [];
      const shells = new Map<string, number>();
      for (const c of p.cwds.filter((x) => x.project === i && !ofAgent(x.pid) && !agentParents.has(x.pid))) {
        const shell = c.command.replace(/^-/, '');
        if (SHELLS.has(shell)) shells.set(shell, (shells.get(shell) ?? 0) + 1);
        else if (p.otherVolume.has(i) && movers.includes(m) && !mv.drop)
          refusals.push(
            `${c.command} (pid ${c.pid}) on ${m.label} works in ${mv.name}, and mv to another volume takes the files from under it — stop it first`,
          );
        else named.push(`${c.command} ${c.pid}`);
      }
      named.push(...[...shells].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)));
      if (named.length)
        lines[i]!.push(`working in it on ${m.label}: ${named.join(', ')} — they go on in the new place`);
    }
    for (const m of mv.drop ? [] : movers)
      if (probes.get(m)!.otherVolume.has(i))
        lines[i]!.push(`another volume on ${m.label}: mv copies, then deletes — slow, and not undone halfway`);
  });
  // git worktree links, by absolute paths: repaired after the mv (worktreeGroups).
  const worktrees = worktreeGroups(moves.filter((mv) => !mv.stay && !mv.drop));
  const nameOf = (p: string) => path.basename(p);
  for (const [main, wts] of worktrees) {
    const mi = moves.findIndex((mv) => mv.from === main);
    if (mi >= 0)
      lines[mi]!.push(
        `worktrees: ${[...wts].map(nameOf).join(', ')} — git keeps them by absolute paths; after the mv: git worktree repair`,
      );
    for (const w of wts) {
      const wi = moves.findIndex((mv) => mv.from === w);
      if (wi >= 0 && wi !== mi)
        lines[wi]!.push(`a worktree of ${tilde(main, home)} — its link is repaired after the mv`);
    }
  }
  const busy = sessions.filter((s) => s.live.status !== 'idle');
  for (const s of busy) refusals.push(`a session of ${moves[s.project]!.name} is not idle: ${describeSession(s)}`);
  const noSync = machines.filter((m) => !probes.get(m)!.caughtUp);

  log(`vdx ${input.verb} — ${moves.length} project(s) → ${input.into}`);
  moves.forEach((mv, i) => {
    const plan = plans[i]!;
    log(
      `  ${mv.name}: ${tilde(mv.from, home)} ${
        mv.stay
          ? '— stays where it is'
          : mv.drop
            ? `— goes; the clone ${tilde(mv.to, home)} keeps what is its own`
            : `→ ${tilde(mv.to, home)}`
      }`,
    );
    const on = machines.filter((m) => probes.get(m)!.old.has(i)).map((m) => m.label);
    log(`    folder on: ${on.length ? on.join(', ') : '—'}`);
    if (!mv.stay) log(`    Syncthing: ${describeSyncthing(plan, i, probes, mv.drop === true)}`);
    for (const l of describeShelf(mv, i, machines, probes, home)) log(`    ${l}`);
    for (const n of mv.notes ?? []) log(`    ${n}`);
    if (plan.pause.size)
      log(
        `    paused while it moves: ${[...plan.pause].map(([m, f]) => `${[...f].join(', ')} on ${m.label}`).join('; ')}`,
      );
    for (const o of plan.outside)
      log(
        `    ${o.name} (outside the profile) — ${
          o.gets === 'deletion' && mv.drop
            ? 'Syncthing deletes it there too'
            : o.gets === 'deletion'
              ? 'Syncthing deletes the project there'
              : o.gets === 'download'
                ? 'downloads it'
                : 'rebuilds it from the blocks it has'
        }`,
      );
    if (plan.pick) {
      log('    copies — Syncthing would merge their new places, so one goes and the others stay:');
      plan.copies.forEach((c, k) =>
        log(`      ${k + 1}) ${describeCopy(c, i, probes, here)}${plan.chosen.includes(c) ? '   ← goes' : ''}`),
      );
    }
    for (const r of plan.receivers.filter((m) => !plan.chosen.some((c) => c.machines.includes(m))))
      log(`    ${r.label} gets it through Syncthing — without what Syncthing ignores (node_modules and the like)`);
    for (const l of lines[i]!) log(`    ${l}`);
    for (const s of sessions.filter((x) => x.project === i)) log(`    session: ${describeSession(s)}`);
  });
  for (const m of noSync) log(`  note: no syncthing-caught-up on ${m.label} — Syncthing not checked there`);
  const hooks = (environment.move?.after ?? []).filter((h) => !h.when_exists || fs.existsSync(expand(h.when_exists)));
  log("  then: zoxide's paths under each moved folder, on every machine with zoxide whose copy moved");
  if (hooks.length) log(`  then: ${hooks.map((h) => h.name).join(', ')} (move.after)`);

  if (refusals.length) {
    for (const r of refusals) log(`✗ ${r}`);
    log('nothing moved');
    return EXIT_REFUSED;
  }
  // vdx take of projects in their place, each with its link on every machine already and nothing of its own to bring
  // back: nothing to pause or make.
  const work = moves.some(
    (mv, i) =>
      !mv.stay ||
      !!mv.finish ||
      (!!mv.shelf?.link &&
        machines.some((m) => probes.get(m)!.shelf.has(i) && probes.get(m)!.link.get(i) !== mv.shelf!.link!.target)),
  );
  if (!work) {
    log('nothing to do: every project is in its place');
    return EXIT_MOVED;
  }
  if (input.dryRun) {
    if (plans.some((p) => p.pick)) log('dry run: which copy goes is asked at the move; Enter takes 1');
    log('dry run: nothing moved');
    return EXIT_MOVED;
  }

  // Syncthing has settled the folders to move on the machines that move them, before anything is asked or closed: a
  // busy Syncthing (a rescan after the last pause) is waited for here, while the sessions still run (DL #31).
  const settling = settleDepsOf(deps);
  const toMove = moves.flatMap((mv, i): Spot[] => (mv.stay || mv.drop ? [] : [{ path: mv.from, machines: mvOn(i) }]));
  const what = toMove.map((s) => tilde(s.path, home)).join(', ');
  const ready = settle(toMove, what, settling);
  if (!ready.ok) {
    log(`✗ Syncthing has not settled the folder(s) to move: ${ready.why} — their copies may differ`);
    log('nothing moved');
    return EXIT_REFUSED;
  }

  // Questions, before anything changes: a deletion on a peer, the sessions.
  // A second checkout that goes is meant to go everywhere: its own is in the clone on the shelf and beside it.
  const deletions = [
    ...new Set(
      plans.flatMap((p, i) =>
        moves[i]!.drop ? [] : p.outside.filter((o) => o.gets === 'deletion').map((o) => o.name),
      ),
    ),
  ];
  if (deletions.length) {
    if (!deps.interactive) {
      log(`✗ Syncthing would delete the project(s) on ${deletions.join(', ')} — asked in a terminal`);
      log('nothing moved');
      return EXIT_REFUSED;
    }
    const a = deps.ask(
      `Syncthing deletes the project(s) on ${deletions.join(', ')} (outside the profile). Go on? [y/N] `,
    );
    if (!/^y(es)?$/i.test(a?.trim() ?? '')) {
      log('nothing moved');
      return EXIT_REFUSED;
    }
  }
  if (sessions.length) {
    if (!deps.interactive) {
      log(`✗ ${sessions.length} idle session(s) of the project(s) run — close them, or run vdx move in a terminal`);
      log('nothing moved');
      return EXIT_REFUSED;
    }
    const answer = deps.ask(
      `Close ${sessions.length} idle session(s) and start them again in the new place, same conversation? [Y/n] `,
    );
    if (answer === null || /^n(o)?$/i.test(answer.trim())) {
      log('nothing moved');
      return EXIT_REFUSED;
    }
  }

  // Trust is read before the folder goes: Claude Code finds it by the path.
  const trusted = moves.map((mv) => claudeTrusts(mv.from, deps.env, home) === true);

  const closed: Found[] = [];
  const startAgain = (place: (f: Found) => string) => {
    for (const f of closed) {
      if (f.mode === 'mail') {
        log(`  ${describeSession(f)}: the intercom session — the next letter starts it`);
        continue;
      }
      const status = deps.restart({
        host: f.machine.host,
        path: place(f),
        conversation: f.live.conversation,
        focused: f.mode === 'focused',
        hq: f.mode === 'hq',
      });
      log(`${status === 0 ? '✓' : '✗'} started again: ${describeSession(f)}${status === 0 ? '' : ` — exit ${status}`}`);
    }
  };
  for (const f of sessions) {
    const ran = runOn(f.machine, endScript(f.live, agent), deps);
    if (!ran || ran.status !== 0) {
      log(`✗ could not close ${describeSession(f)}${ran ? ` (exit ${ran.status})` : ' — no answer'}`);
      startAgain((x) => moves[x.project]!.from);
      log('nothing moved');
      return EXIT_FAILED;
    }
    const mode = ran.stdout.trim().split('\n').pop();
    f.mode = mode === 'focused' || mode === 'hq' || mode === 'mail' ? mode : 'plain';
    closed.push(f);
    log(`✓ closed ${describeSession(f)}`);
  }

  let shelfFailed = false;
  // What goes beside the shelf's clones before the pause (a second clone's ignored files); undone if nothing moves.
  // Per project; gone once its steps on the shelf begin — from then on the set is all that is left of those files.
  const undos = new Map<number, () => void>();
  const undoPrepared = () => {
    for (const u of undos.values()) u();
    undos.clear();
  };
  for (const [i, mv] of moves.entries()) {
    if (!mv.prepare) continue;
    const undo = mv.prepare();
    if (!undo) {
      undoPrepared();
      startAgain((x) => moves[x.project]!.from);
      log('nothing moved');
      return EXIT_FAILED;
    }
    undos.set(i, undo);
  }
  // Again once the sessions are closed and the prepared steps made: the copies are one version on every machine that
  // moves them when the pause starts, so each mv makes the same thing everywhere. A folder that goes is deleted on
  // each machine: its copies need not be one version. What the prepared steps wrote beside the old places — scanned
  // here and on every machine with it: Syncthing may not watch that folder here (Sidetrack #18).
  const prepared = [...new Set(moves.flatMap((mv, i) => (undos.has(i) ? (mv.prepareWrites ?? []) : [])))].map(
    (p): Spot => ({ path: p, machines }),
  );
  const before = settle(
    [...toMove, ...prepared],
    [what, ...prepared.map((s) => tilde(s.path, home))].filter(Boolean).join(', '),
    settling,
  );
  if (!before.ok) {
    log(`✗ Syncthing has not settled the folder(s) to move: ${before.why} — their copies may differ`);
    undoPrepared();
    startAgain((x) => moves[x.project]!.from);
    log('nothing moved');
    return EXIT_FAILED;
  }
  // Pause every folder involved on every machine that has it; resume whatever happens.
  const toPause = new Map<Machine, Set<string>>();
  for (const plan of plans) for (const [m, f] of plan.pause) toPause.set(m, new Set([...(toPause.get(m) ?? []), ...f]));
  const paused: [Machine, string][] = [];
  const resume = () => {
    for (const [m, f] of paused.splice(0)) {
      const ran = runOn(m, `syncthing cli config folders ${shellQuote(f)} paused set false`, deps);
      log(
        ran && ran.status === 0
          ? `▶ ${f} resumed on ${m.label}`
          : `✗ ${f} stays paused on ${m.label} — resume it: syncthing cli config folders ${shellQuote(f)} paused set false`,
      );
    }
  };
  const interrupted = () => {
    resume();
    process.exit(130);
  };
  process.on('SIGINT', interrupted);
  try {
    for (const [m, folders] of toPause)
      for (const f of folders) {
        const q = shellQuote(f);
        const ran = runOn(
          m,
          `syncthing cli config folders ${q} paused set true && [ "$(syncthing cli config folders ${q} paused get)" = true ]`,
          deps,
        );
        if (!ran || ran.status !== 0) {
          log(`✗ could not pause ${f} on ${m.label}${ran ? ` (exit ${ran.status})` : ' — no answer'}`);
          resume();
          undoPrepared();
          startAgain((x) => moves[x.project]!.from);
          log('nothing moved');
          return EXIT_FAILED;
        }
        paused.push([m, f]);
        log(`⏸ ${f} paused on ${m.label}`);
      }

    const done = new Set<number>();
    const failedBack = () => {
      resume();
      undoPrepared();
      startAgain((x) => (done.has(x.project) ? moves[x.project]!.to : moves[x.project]!.from));
      return EXIT_FAILED;
    };
    for (const [i, mv] of moves.entries()) {
      // vdx shelve: the link at the new place goes first, on every machine that has it; put back if the mv fails.
      const unlink = mv.shelf?.unlink;
      const unlinked: Machine[] = [];
      const relink = () => {
        for (const m of unlinked) {
          const ran = runOn(m, linkScript(unlink!, false, home), deps);
          log(
            ran && ran.status === 0
              ? `  the link ${tilde(unlink!.path, home)} is back on ${m.label}`
              : `  ✗ the link ${tilde(unlink!.path, home)} is not back on ${m.label}: ln -s ${shellQuote(unlink!.target)} ${shellQuote(unlink!.path)}`,
          );
        }
      };
      if (unlink)
        for (const m of machines.filter((x) => probes.get(x)!.destLink.get(i) === unlink.target)) {
          const ran = runOn(m, unlinkScript(unlink, home), deps);
          if (ran && ran.status === 0) {
            unlinked.push(m);
            continue;
          }
          log(
            `✗ ${mv.name}: the link ${tilde(unlink.path, home)} on ${m.label} did not go${ran ? ` (exit ${ran.status})` : ' — no answer'}`,
          );
          relink();
          return failedBack();
        }
      if (mv.drop) {
        // Every machine's copy is the repository it should be before any goes; else nothing goes, the kept is undone.
        for (const m of mvOn(i)) {
          const ran = runOn(m, dropScript(mv.from, home, true), deps);
          if (ran && ran.status === 0) continue;
          log(
            `✗ ${mv.name}: on ${m.label} ${tilde(onMachine(mv.from, home, probes.get(m)!.home), probes.get(m)!.home ?? home)} is no git repository${ran ? '' : ' — no answer'}; nothing goes`,
          );
          return failedBack();
        }
        // What it kept is in the clone and beside it; from the first rm on it is all that is left of the folder.
        undos.delete(i);
        const gone: string[] = [];
        for (const m of mvOn(i)) {
          const ran = runOn(m, dropScript(mv.from, home), deps);
          if (ran && ran.status === 0) gone.push(m.label);
          else {
            shelfFailed = true;
            log(
              `✗ ${mv.name}: not removed on ${m.label}${ran ? ` (exit ${ran.status})` : ' — no answer'} — there: rm -rf ${shellQuote(onMachine(mv.from, home, probes.get(m)!.home))}`,
            );
          }
        }
        done.add(i);
        if (gone.length) log(`✓ ${mv.name}: ${tilde(mv.from, home)} gone on ${gone.join(', ')}`);
      } else if (!mv.stay) {
        const movedOn: Machine[] = [];
        for (const m of mvOn(i)) {
          const ran = runOn(m, mvScript(mv.from, mv.to, home), deps);
          if (ran && ran.status === 0) {
            movedOn.push(m);
            continue;
          }
          log(`✗ ${mv.name}: mv on ${m.label} failed${ran ? ` (exit ${ran.status})` : ' — no answer'}`);
          for (const back of movedOn) {
            const undo = runOn(back, `mv ${remotePathWord(mv.to, home)} ${remotePathWord(mv.from, home)}`, deps);
            log(
              undo && undo.status === 0
                ? `  put back on ${back.label}`
                : `  ✗ could not put it back on ${back.label}: ${tilde(mv.to, home)} → ${tilde(mv.from, home)} by hand`,
            );
          }
          relink();
          return failedBack();
        }
        done.add(i);
        log(
          `✓ ${mv.name}: ${tilde(mv.from, home)} → ${tilde(mv.to, home)} on ${movedOn.map((m) => m.label).join(', ')}`,
        );
      }
      // vdx take: the link on the shelf, on every machine that has the shelf — the project is in place either way.
      const link = mv.shelf?.link;
      if (link) {
        undos.delete(i);
        const ok: string[] = [];
        for (const m of machines.filter((x) => probes.get(x)!.shelf.has(i))) {
          if (probes.get(m)!.link.get(i) === link.target) {
            ok.push(m.label);
            continue;
          }
          const ran = runOn(m, linkScript(link, mv.shelf?.dropClone === true, home), deps);
          if (ran && ran.status === 0) ok.push(m.label);
          else {
            shelfFailed = true;
            log(
              `✗ ${mv.name}: no link ${tilde(link.path, home)} on ${m.label}${ran ? ` (exit ${ran.status})` : ' — no answer'} — vdx take ${shellQuote(mv.to)} makes it`,
            );
          }
        }
        if (ok.length) log(`✓ ${mv.name}: link ${tilde(link.path, home)} → ${link.target} on ${ok.join(', ')}`);
      }
    }
    // While the folders are paused, on every machine that moved one end: each fixes its own copy.
    for (const [main, wts] of worktrees) {
      const ends = moves.flatMap((mv, i) => (mv.from === main || wts.has(mv.from) ? [i] : []));
      const newMain = afterMoves(main, moves);
      const newWts = [...wts].map((w) => afterMoves(w, moves));
      const ok: string[] = [];
      for (const m of [...new Set(ends.flatMap((i) => mvOn(i)))]) {
        const ran = runOn(m, repairScript(newMain, newWts, home), deps);
        if (ran && ran.status === 0) ok.push(m.label);
        else
          log(
            `✗ worktrees of ${nameOf(main)} on ${m.label}: git worktree repair failed${ran ? ` (exit ${ran.status})` : ' — no answer'} — ` +
              `there: git -C ${shellQuote(newMain)} worktree repair ${newWts.map((w) => shellQuote(w)).join(' ')}`,
          );
      }
      if (ok.length) log(`✓ worktrees of ${nameOf(main)}: links repaired on ${ok.join(', ')}`);
    }
  } finally {
    resume();
    process.off('SIGINT', interrupted);
  }

  // This machine's own steps in the new places — its own beside the clone, back from beside it, the memory path —
  // wait until Syncthing on the machines that moved a place has seen every mv: else they make a second version of
  // what the other machines moved (DL #31). A project in its place: every machine with it.
  const ctx = { env: deps.env, home };
  const fixesMemory = (mv: Planned) =>
    !mv.stay &&
    mv.fixMemory !== false &&
    fs.existsSync(mv.to) &&
    memoryApplies(mv.to, ctx) &&
    memoryState(mv.to, ctx).kind === 'moved';
  const ownSteps = moves.flatMap((mv, i) => (mv.finish || fixesMemory(mv) ? [i] : []));
  const after = settle(
    ownSteps.map((i): Spot => ({ path: moves[i]!.to, machines: moves[i]!.stay ? machines : mvOn(i) })),
    ownSteps.map((i) => tilde(moves[i]!.to, home)).join(', '),
    settling,
  );
  const later = new Set(after.ok ? [] : ownSteps);
  if (!after.ok) {
    shelfFailed = true;
    log(`⚠ Syncthing has not settled the moved folder(s): ${after.why}`);
  }
  // Where this machine wrote alone after the pause: scanned and carried before the command ends.
  const wrote: Spot[] = [];
  const wroteIn = (i: number, extra: string[] = []) => {
    const mv = moves[i]!;
    wrote.push({ path: mv.to, machines: mv.stay ? machines : mvOn(i) }, ...extra.map((p) => ({ path: p, machines })));
  };
  for (const [i, mv] of moves.entries()) {
    const plan = plans[i]!;
    // What the project keeps beside it on the shelf, before the memory path is read: vdx take brings back
    // settings.local.json and an ignored .claude/memory/ first.
    if (later.has(i) && mv.finish) log(`⚠ ${mv.name}: ${mv.finishLater ?? 'its own steps are not done'}`);
    else if (mv.finish) {
      if (!mv.finish()) shelfFailed = true;
      wroteIn(i, mv.finishWrites);
    }
    if (mv.stay) continue;
    // What Claude Code files by the path. The conversations first: without a memory path
    // set, `vdx doctor --fix` would not take them along.
    const projects = path.join(claudeConfigDir(deps.env, home), 'projects');
    const oldDir = path.join(projects, projectDirName(mv.from));
    try {
      if (fs.existsSync(oldDir))
        log(`  ${moveConversations(oldDir, path.join(projects, projectDirName(mv.to)), deps.today)}`);
      if (trusted[i] && claudeTrusts(mv.to, deps.env, home) === false) {
        carryTrust(mv.from, mv.to, deps.env, home);
        log(
          claudeTrusts(mv.to, deps.env, home)
            ? '  Claude Code trusts the new folder, as it did the old one'
            : '  ✗ the trust record did not stay in .claude.json — a running Claude Code wrote over it; the first start here asks',
        );
      }
      // A second checkout that went: the clone it left its own in is not where its memory goes.
      if (!mv.drop && fs.existsSync(mv.to) && memoryApplies(mv.to, ctx)) {
        const state = memoryState(mv.to, ctx);
        if (state.kind === 'moved' && mv.fixMemory !== false && later.has(i))
          log(
            `  ⚠ the memory path still leads to the old place — once Syncthing has settled: vdx doctor --fix ${shellQuote(tilde(mv.to, home))}`,
          );
        else if (state.kind === 'moved' && mv.fixMemory !== false) {
          const fixed = fixProjectMemory(mv.to, state, ctx, {
            ask: () => null,
            log,
            today: deps.today,
            personalHosts: personalHosts(environment.git?.personal_hosts),
          });
          for (const line of fixed) if (!line.startsWith('sessions of this project')) log(`  ${line}`);
          wroteIn(i);
        }
        log(`  memory: ${describeMemory(memoryState(mv.to, ctx), ctx)}`);
        if (settingsChanged(mv.to)) log('  commit .claude/settings.json with the project: the memory path in it moved');
      }
    } catch (e) {
      log(`  ✗ ${errorMessage(e)} — vdx doctor --fix ${shellQuote(mv.to)}`);
    }
    // A copy Syncthing does not keep together with this machine's has a memory path of its own.
    const hereFolder = sync(here, i)?.to.folder ?? null;
    for (const m of mvOn(i).filter((x) => x !== here)) {
      const f = sync(m, i)?.to.folder ?? null;
      if (!f || f !== hereFolder)
        log(
          `  on ${m.label}: its copy's memory path — vdx doctor --fix ${shellQuote(onMachine(mv.to, home, probes.get(m)!.home))}`,
        );
    }
    for (const c of plan.copies.filter((x) => !plan.chosen.includes(x)))
      for (const m of c.machines) {
        const old = onMachine(mv.from, home, probes.get(m)!.home);
        log(
          plan.receivers.includes(m)
            ? `  ${m.label} keeps its own copy in ${old}; once the project has come there through Syncthing, remove it: rm -rf ${shellQuote(old)}`
            : `  ${m.label} keeps its own copy in ${old}`,
        );
      }
    zoxideOn([...probes.keys()], mv, probes, deps);
    for (const h of hooks) runHook(h, mv, deps);
  }
  // Before the sessions start again — one on another machine reads the memory path there — and before the command
  // says it is done: a folder Syncthing does not watch here (the shelf on m3) shows this machine's writes to the
  // others only at its next full rescan, a day later (infra-hq `settle-after-own-unscanned`, Sidetrack #18).
  if (!carried(wrote, settling, deps)) shelfFailed = true;

  startAgain((x) => moves[x.project]!.to);
  return shelfFailed ? EXIT_FAILED : EXIT_MOVED;
}

/** The shelf's steps in the plan: the link to make (or already there), what goes first. */
function describeShelf(
  mv: Planned,
  i: number,
  machines: Machine[],
  probes: Map<Machine, Probe>,
  home: string,
): string[] {
  const s = mv.shelf;
  if (!s) return [];
  const on = machines.filter((m) => probes.get(m)!.shelf.has(i));
  const where = on.length ? `on ${on.map((m) => m.label).join(', ')}` : 'on no machine — the shelf is missing';
  const out: string[] = [];
  if (s.unlink)
    out.push(`shelf: the link ${tilde(s.unlink.path, home)} → ${s.unlink.target} goes, the project takes its place`);
  if (s.link) {
    const ready = on.length > 0 && on.every((m) => probes.get(m)!.link.get(i) === s.link!.target);
    if (ready) out.push(`shelf: the link ${tilde(s.link.path, home)} → ${s.link.target} is there already`);
    else
      out.push(
        `shelf: link ${tilde(s.link.path, home)} → ${s.link.target}, ${where}${s.dropClone ? ', in place of the second clone' : ''}`,
      );
  }
  return out;
}

/**
 * The shelf link's place on every machine that has the shelf: free, the same link already, a link of
 * ours into the desk (replaced), or the second clone that goes; Syncthing caught up there. Its folder
 * pauses with the others.
 */
function shelfChecks(
  mv: Planned,
  i: number,
  plan: ProjectPlan,
  machines: Machine[],
  probes: Map<Machine, Probe>,
  home: string,
  refusals: string[],
): void {
  const s = mv.shelf;
  if (!s?.link) return;
  const place = tilde(s.link.path, home);
  for (const m of machines.filter((x) => probes.get(x)!.shelf.has(i))) {
    const p = probes.get(m)!;
    const cur = p.link.get(i);
    if (cur !== undefined && cur !== s.link.target) {
      const into = s.replaceLinksInto;
      const there = path.resolve(path.dirname(onMachine(s.link.path, home, p.home)), cur);
      if (!into || !within(there, onMachine(into, home, p.home)))
        refusals.push(`${place} on ${m.label} is a link to ${cur} — not one into the desk`);
    }
    // Taken by the project itself — taken from the shelf, it leaves before the link is made.
    if (p.linkTaken.has(i) && !s.dropClone && s.link.path !== mv.from) refusals.push(`${place} is taken on ${m.label}`);
    const at = p.sync.get(i)?.link;
    if (at?.code === 1) refusals.push(`${mv.name} on ${m.label}: Syncthing has something on the way to ${place}`);
    if (at?.code === 3) refusals.push(`${mv.name} on ${m.label}: Syncthing cannot tell about ${place}`);
    // Paused where the link is made: a link already there needs no pause (a project in its place, its own back).
    if (at?.folder && cur !== s.link.target) plan.pause.set(m, new Set([...(plan.pause.get(m) ?? []), at.folder]));
  }
}

/**
 * The copies of a project's folder: one per Syncthing folder its machines share it in, one
 * for a folder on a network disk or in a cloud folder, one per machine for any other.
 */
function copiesOf(
  mv: Planned,
  i: number,
  machines: Machine[],
  here: Machine,
  probes: Map<Machine, Probe>,
  home: string,
): Copy[] {
  const has = machines.filter((m) => probes.get(m)!.old.has(i));
  const folderOf = (m: Machine) => probes.get(m)!.sync.get(i)?.from.folder ?? null;
  const copies: Copy[] = [];
  const byFolder = new Map<string, Machine[]>();
  for (const m of has) {
    const f = folderOf(m);
    if (f) byFolder.set(f, [...(byFolder.get(f) ?? []), m]);
  }
  for (const ms of byFolder.values()) copies.push({ kind: 'synced', machines: ms, mvOn: ms });
  const rel = path.relative(home, mv.from);
  const cloud = CLOUD_DIRS.some((d) => within(rel, d));
  const rest = has.filter((m) => !folderOf(m));
  const shared = rest.filter((m) => cloud || probes.get(m)!.shared.has(i));
  if (shared.length)
    copies.push({ kind: 'shared', machines: shared, mvOn: [shared.includes(here) ? here : shared[0]!] });
  for (const m of rest.filter((x) => !shared.includes(x))) copies.push({ kind: 'own', machines: [m], mvOn: [m] });
  // The copy of the machine the person sits at comes first: Enter takes it.
  return copies.sort((a, b) => Number(b.machines.includes(here)) - Number(a.machines.includes(here)));
}

function planProject(
  mv: Planned,
  i: number,
  machines: Machine[],
  here: Machine,
  probes: Map<Machine, Probe>,
  home: string,
): ProjectPlan {
  const copies = copiesOf(mv, i, machines, here, probes, home);
  const newFolder = (m: Machine) => probes.get(m)!.sync.get(i)?.to.folder ?? null;
  // Two copies clash when Syncthing would carry one's new place onto the other's; a folder that goes lands nowhere.
  const clash =
    !mv.drop &&
    copies.some((a, k) =>
      copies
        .slice(k + 1)
        .some((b) => a.mvOn.some((x) => b.mvOn.some((y) => !!newFolder(x) && newFolder(x) === newFolder(y)))),
    );
  return {
    copies,
    pick: clash,
    ...planChosen(i, clash ? copies.slice(0, 1) : copies, machines, probes, mv.drop === true),
  };
}

/** Pauses, receivers and peers outside the profile for the copies that move. */
function planChosen(
  i: number,
  chosen: Copy[],
  machines: Machine[],
  probes: Map<Machine, Probe>,
  drop = false,
): Pick<ProjectPlan, 'chosen' | 'pause' | 'receivers' | 'outside'> {
  const at = (m: Machine) => probes.get(m)!.sync.get(i);
  const movers = chosen.flatMap((c) => c.mvOn);
  const oldFolders = new Set(movers.map((m) => at(m)?.from.folder).filter((f): f is string => !!f));
  // A folder that goes lands nowhere: nothing new pauses or comes anywhere.
  const newFolders = new Set(drop ? [] : movers.map((m) => at(m)?.to.folder).filter((f): f is string => !!f));
  const touched = new Set([...oldFolders, ...newFolders]);
  const pause = new Map<Machine, Set<string>>();
  for (const m of machines) {
    const folders = [at(m)?.from.folder, at(m)?.to.folder].filter((f): f is string => !!f && touched.has(f));
    if (folders.length) pause.set(m, new Set(folders));
  }
  const receivers = machines.filter((m) => {
    const f = at(m)?.to.folder;
    return !!f && newFolders.has(f) && !movers.includes(m);
  });
  const ids = new Set(machines.map((m) => probes.get(m)!.myId).filter((x): x is string => !!x));
  const peersOf = (folders: Set<string>) => {
    const out = new Map<string, string>();
    for (const m of machines)
      for (const f of folders)
        for (const p of probes.get(m)!.peers.get(f) ?? []) if (!ids.has(p.device)) out.set(p.device, p.name);
    return out;
  };
  const before = peersOf(oldFolders);
  const after = peersOf(newFolders);
  const outside: ProjectPlan['outside'] = [];
  for (const [d, name] of new Map([...before, ...after]))
    outside.push({
      name,
      gets: before.has(d) && after.has(d) ? 'own blocks' : before.has(d) ? 'deletion' : 'download',
    });
  return { chosen, pause, receivers, outside };
}

/** `within AI Projects`, `from A to B`, `out of A`, `into B`, `not in Syncthing`. */
function describeSyncthing(plan: ProjectPlan, i: number, probes: Map<Machine, Probe>, drop = false): string {
  const movers = plan.chosen.flatMap((c) => c.mvOn);
  const pick = (k: 'from' | 'to') =>
    [...new Set(movers.map((m) => probes.get(m)!.sync.get(i)?.[k].folder).filter((f): f is string => !!f))].join(', ');
  const from = pick('from');
  // A folder that goes lands nowhere.
  const to = drop ? '' : pick('to');
  if (!from && !to) return movers.every((m) => probes.get(m)!.caughtUp) ? 'not in Syncthing' : 'not known here';
  if (from && !to) return `out of ${from}`;
  if (!from && to) return `into ${to}`;
  return from === to ? `within ${from}` : `from ${from} to ${to}`;
}

function describeCopy(c: Copy, i: number, probes: Map<Machine, Probe>, here: Machine): string {
  const who = c.machines.map((m) => m.label).join(', ');
  const kind =
    c.kind === 'synced' ? 'synced between them' : c.kind === 'shared' ? 'one folder on a network disk' : 'its own';
  const g = probes.get(c.mvOn[0]!)!.git.get(i);
  const state = g
    ? `, ${g.head ? `commit ${g.head}` : 'no commit'}, ${g.dirty} uncommitted${
        g.committed ? `, last commit ${describeAge(new Date(g.committed * 1000))}` : ''
      }`
    : '';
  return `${who} — ${kind}${state}${c.machines.includes(here) ? '   ← where you are' : ''}`;
}

/** `zoxideScript` on each machine, said in one line: where paths moved, where it was skipped and why. */
function zoxideOn(machines: Machine[], mv: Planned, probes: Map<Machine, Probe>, deps: MoveDeps): void {
  const moved: string[] = [];
  const failed: string[] = [];
  for (const m of machines) {
    const there = probes.get(m)?.home ?? deps.home;
    const ran = runOn(
      m,
      zoxideScript(onMachine(mv.from, deps.home, there), onMachine(mv.to, deps.home, there), there),
      deps,
    );
    const out = ran?.stdout.trim() ?? '';
    const counts = /^(\d+) (\d+)$/.exec(out);
    if (!ran || ran.status !== 0) failed.push(`${m.label}${ran ? ` (exit ${ran.status})` : ' (no answer)'}`);
    else if (counts && (counts[1] !== '0' || counts[2] !== '0'))
      moved.push(`${m.label} ${counts[1]}${counts[2] !== '0' ? ` (${counts[2]} gone)` : ''}`);
  }
  if (moved.length) deps.log(`  zoxide: paths under it moved — ${moved.join(', ')}`);
  for (const f of failed) deps.log(`  ✗ zoxide on ${f}: its paths still lead to ${tilde(mv.from, deps.home)}`);
}

function runHook(h: MoveHook, mv: Planned, deps: MoveDeps): void {
  const status = deps.hook(h.command, { VDX_MOVE_FROM: mv.from, VDX_MOVE_TO: mv.to });
  deps.log(`${status === 0 ? '✓' : '✗'} ${h.name} (move.after)${status === 0 ? '' : ` — exit ${status}`}`);
}

export function defaultMoveDeps(base: {
  env: NodeJS.ProcessEnv;
  home: string;
  interactive: boolean;
  log: (line: string) => void;
  ask: (prompt: string) => string | null;
  sleep: (ms: number) => void;
  restart: MoveDeps['restart'];
}): MoveDeps {
  const shell = (script: string, extra: Record<string, string> = {}, capture = true) => {
    // From /: a probe started in the project would find its own processes working there.
    const res = spawnSync('sh', ['-c', script], {
      cwd: '/',
      env: { ...base.env, HOME: base.home, ...extra },
      encoding: 'utf8',
      stdio: capture ? ['ignore', 'pipe', 'ignore'] : ['ignore', 2, 2],
    });
    return { status: res.status ?? 1, stdout: res.stdout ?? '' };
  };
  return {
    ...base,
    sh: (script) => shell(script),
    ssh: (args) => {
      const res = spawnSync('ssh', args, { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
      if (at(res.error, 'code') === 'ENOENT') return null;
      return { status: res.status ?? 255, stdout: res.stdout ?? '' };
    },
    hook: (command, env) => shell(command, env, false).status,
    today: new Date().toLocaleDateString('sv-SE'),
  };
}
