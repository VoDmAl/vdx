import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  type Environment,
  hostLabel,
  loadEnvironment,
  remotePathWord,
  resolveEnvironmentPath,
  expandHome,
  resolveProjectRoot,
  shellQuote,
} from './ai.ts';
import {
  claudeConfigDir,
  describeAge,
  LIVE_SESSIONS_SCRIPT,
  type LiveSession,
  parseMachineReport,
  runsInProject,
} from './conversations.ts';
import { personalHosts } from './memory.ts';
import { describeSession, RESUME, settleDepsOf, start } from './move-run.ts';
import {
  type MoveCommand,
  moveId,
  type MoveItem,
  type MoveSession,
  parseMoveId,
  type ShelfSteps,
  UNFINISHED_SH,
} from './move-state.ts';
import {
  describeStuck,
  DEV_SH,
  EXIT_MOVED,
  EXIT_REFUSED,
  EXIT_USAGE,
  type Going,
  type Machine,
  type MoveDeps,
  onMachine,
  parseStuck,
  realish,
  runOn,
  stuckScript,
  tilde,
  within,
} from './move-steps.ts';
import { at, dict, errorMessage, list, str } from './narrow.ts';
import type { Ending, Finish, Prepare } from './own.ts';
import { settle, type Spot } from './settle.ts';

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
 * one machine gets the other's deletion of the old path before its own `mv` (DL #19).
 * What comes after the questions is written down as a plan (move-state.ts) and carried
 * out by move-run.ts, in a process of its own.
 *
 * Copies: the machines of a synced folder hold one copy, each moves it, so what
 * Syncthing does not carry (`node_modules`, builds, a container's database) moves along;
 * a folder on a network disk or in a cloud folder is one copy everywhere, moved once;
 * any other folder is a machine's own copy. Copies whose new places Syncthing would merge
 * cannot all go: the person picks one, the others stay where they are (DL #22).
 */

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
   * it on the shelf.
   */
  finish?: Finish;
  /** What `finish` leaves undone when Syncthing does not settle, and the command that does it later. */
  finishLater?: string;
  /**
   * What `finish` writes on this machine besides the new place (`<place>.own/`): Syncthing here scans it with the new
   * place, and the other machines have it, before the command ends (Sidetrack #18).
   */
  finishWrites?: string[];
  /** What goes with a second clone or checkout and is kept nowhere: the last line names it. */
  gone?: Ending['gone'];
  /** false: the memory path stays as it is (`vdx shelve`: the shelf is an archive; the next take sets it). */
  fixMemory?: boolean;
  /** After the questions, before the pause, on this machine; undone when nothing moves. */
  prepare?: Prepare;
  /**
   * What `prepare` writes on this machine besides the old place (`<clone>.own/`, the clone a second checkout leaves its
   * refs in): settled with the old places before the pause (Sidetrack #18).
   */
  prepareWrites?: string[];
}

/** syncthing-caught-up's answer for one path on one machine. */
interface SyncAt {
  /** The Syncthing folder (its id) the path lies in; null — none. */
  folder: string | null;
  /**
   * 0 caught up, 1 changes on the way, 2 not in a Syncthing folder, 3 cannot tell, 4 a change made on that machine its
   * Syncthing has not scanned, 5 one it scanned and no other machine has (VERDICT_CODE).
   */
  code: number;
  /** Its own words for the verdict: a paused folder, one in error, a list of what is on its way it did not get. */
  why?: string;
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
  /** Moves this machine has a state or a note of: under way, or interrupted. */
  unfinished: string[];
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
export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'tcsh']);
/**
 * syncthing-caught-up's verdicts. The last two come for a file or a link only: of a
 * move's paths, for a new place or a link's place where one was and is gone. Neither refuses the move: it has the place
 * scanned and waits until the others have it, with the old places (`settle`; claude-memory-in-project DL #37).
 */
const VERDICT_CODE: Record<string, number> = {
  'caught-up': 0,
  ignored: 0,
  incoming: 1,
  outside: 2,
  unknown: 3,
  unscanned: 4,
  outgoing: 5,
};
/** What a machine's Syncthing has yet to do with its own last change at a place, by the code. */
const NOT_CARRIED: Record<number, string> = { 4: 'has not scanned', 5: 'has not sent' };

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

/**
 * What to ask syncthing-caught-up about a place where a link stands: it follows links, so of the link on the shelf it
 * said where the project on the desk lies, and `vdx shelve` moved the project into a shelf that was not paused
 * (claude-memory-in-project Sidetrack #21). A name beside the link, where nothing is, lies in the link's own folder.
 */
const PLACE_SH = `place() { if [ -L "$1" ]; then printf '%s\\n' "\${1%/*}/.vdx-place"; else printf '%s\\n' "$1"; fi; }`;

export const FIND_CAUGHT_UP =
  'c=$(command -v syncthing-caught-up 2>/dev/null) || c="$HOME/.local/bin/syncthing-caught-up"';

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
    DEV_SH,
    UNFINISHED_SH,
    PLACE_SH,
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
      `sd${i}=$(place "$d${i}")`,
    );
    const s = m.shelf;
    if (s) lines.push(`[ -d ${remotePathWord(s.root, home)} ] && echo "shelf ${i}"`);
    if (s?.link)
      lines.push(
        `l${i}=${remotePathWord(s.link.path, home)}`,
        `if [ -L "$l${i}" ]; then printf 'link ${i} %s\\n' "$(readlink "$l${i}")"; elif [ -e "$l${i}" ]; then echo "linktaken ${i}"; fi`,
        `sl${i}=$(place "$l${i}")`,
      );
  });
  // Not --fast: with files needed anywhere in the Syncthing folder it cannot tell whether
  // they lie in this one, and a busy folder always needs some (exit 3, 2026-10-27).
  const words = moves.map((m, i) => `"$o${i}" "$sd${i}"${m.shelf?.link ? ` "$sl${i}"` : ''}`).join(' ');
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
  const syncAt = (p: unknown): SyncAt => {
    const verdict = str(at(p, 'verdict')) ?? '';
    const code = VERDICT_CODE[verdict];
    const detail = str(at(p, 'detail'));
    return {
      folder: str(at(p, 'folder')) ?? null,
      code: code ?? 3,
      why:
        code === undefined && verdict
          ? `syncthing-caught-up answers "${verdict}", which this vdx does not know${detail ? `: ${detail}` : ''}`
          : detail,
    };
  };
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
    unfinished: [...text.matchAll(/^unfinished (\S+)$/gm)].map((m) => m[1]!).filter((id) => parseMoveId(id)),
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

/** " — <the reason>": without it a paused folder and a busy one read the same (clone-onto-shelf DL #2). */
const because = (s: SyncAt | undefined): string => (s?.why ? ` — ${s.why}` : '');

function caughtUpProblem(s: SyncAt | undefined): string | null {
  if (s?.code === 1) return 'Syncthing still has changes of the folder on the way';
  if (s?.code === 3) return `Syncthing cannot tell whether it has caught up with the folder${because(s)}`;
  return null;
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
    leaveLink?: boolean;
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
  return carryOut(
    {
      verb: 'move',
      command: { folder, ...(input.leaveLink ? { leaveLink: true } : {}) },
      moves,
      environment,
      dryRun: input.dryRun,
      into: `${tilde(folder, home)}/`,
    },
    deps,
  );
}

/**
 * `--leave-link`: the link a project leaves at its old place, one text for every machine — Syncthing would keep two
 * versions of links that differ. Under the home it is relative: the homes may be named differently. Null — nothing to
 * leave: the project stays, goes for good, or its link on the shelf takes that very place. A string — why it cannot be
 * one text.
 */
function leftLink(
  mv: Planned,
  homes: (string | null)[],
  home: string,
): { path: string; target: string } | string | null {
  if (mv.stay || mv.drop || mv.shelf?.link?.path === mv.from) return null;
  if (!within(mv.to, home)) return { path: mv.from, target: mv.to };
  if (within(mv.from, home)) return { path: mv.from, target: path.relative(path.dirname(mv.from), mv.to) };
  if (homes.some((h) => h !== null && h !== home))
    return `${mv.name}: --leave-link — the link at ${mv.from} would lead under a home named differently on each machine`;
  return { path: mv.from, target: mv.to };
}

/** A probe of a machine, or null — it does not answer. */
export function probeOn(m: Machine, moves: Planned[], deps: MoveDeps): Probe | null {
  const ran = runOn(m, probeScript(moves, deps.home), deps);
  return ran && ran.status === 0 ? parseProbe(ran.stdout, moves) : null;
}

/**
 * What the deletions of the move would stop at, on every machine, before anything changes: the old place where `mv`
 * copies onto another volume and then deletes, a second checkout or a second clone that goes; where `mv` only renames —
 * the folder itself (infra-hq `take-mv-fail-half-moved`).
 */
function stuckRefusals(
  moves: Planned[],
  plans: ProjectPlan[],
  machines: Machine[],
  probes: Map<Machine, Probe>,
  deps: MoveDeps,
): string[] {
  const { home } = deps;
  const out: string[] = [];
  for (const m of machines) {
    const p = probes.get(m)!;
    const going: (Going & { name: string })[] = moves.flatMap((mv, i) => {
      const link = mv.shelf?.link;
      return [
        ...(!mv.stay && plans[i]!.chosen.some((c) => c.mvOn.includes(m))
          ? [{ name: mv.name, path: mv.from, whole: mv.drop === true || p.otherVolume.has(i) }]
          : []),
        ...(link && mv.shelf?.dropClone && p.linkTaken.has(i)
          ? [{ name: `${mv.name}: its second clone`, path: link.path, whole: true }]
          : []),
      ];
    });
    if (!going.length) continue;
    const ran = runOn(m, stuckScript(going, home), deps);
    if (!ran || ran.status !== 0) {
      out.push(`${m.label}: no answer to what there cannot be deleted`);
      continue;
    }
    for (const [n, stuck] of parseStuck(ran.stdout))
      out.push(
        `${going[n]!.name} on ${m.label} — mv would stop half-way: ${describeStuck(stuck, onMachine(going[n]!.path, home, p.home))}`,
      );
  }
  return out;
}

/**
 * The checks on every machine, the plan, the questions; then the plan is written down and carried out (move-run.ts):
 * sessions closed, folders paused, `mv` (and the shelf's steps) on every machine, resumed; conversations, trust, memory
 * path, zoxide, `move.after`; sessions started again. Shared by `vdx move`, `vdx take` and `vdx shelve`.
 */
export function carryOut(
  input: {
    verb: string;
    command: MoveCommand;
    moves: Planned[];
    environment: Environment;
    dryRun: boolean;
    into: string;
  },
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
  for (const m of machines) {
    const p = probeOn(m, moves, deps);
    if (!p) {
      log(
        `vdx ${input.verb}: ${m.label} does not answer over ssh — its sessions and its copy of the folder cannot be checked; nothing moved`,
      );
      return EXIT_REFUSED;
    }
    probes.set(m, p);
  }
  // One move at a time: what an interrupted one left — folders paused, a project half-way — is put right first. The
  // other checks would name only what follows from it.
  const unfinished = new Set(machines.flatMap((m) => probes.get(m)!.unfinished));
  for (const id of unfinished) {
    const { verb, host } = parseMoveId(id)!;
    const on = machines.filter((m) => probes.get(m)!.unfinished.includes(id)).map((m) => m.label);
    log(
      `✗ a vdx ${verb} started on ${host} has not ended, ${on.join(' and ')} wait${on.length > 1 ? '' : 's'} for it — on ${host}: ${RESUME} goes on with it`,
    );
  }
  if (unfinished.size) {
    log('nothing moved');
    return EXIT_REFUSED;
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
      const again = probeOn(m, moves, deps);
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
  const left = moves.map((mv, i) => {
    const homes = mvOn(i).map((m) => probes.get(m)!.home);
    const link = input.command.leaveLink ? leftLink(mv, homes, home) : null;
    if (typeof link !== 'string') return link;
    refusals.push(link);
    return null;
  });

  const sessions: MoveSession[] = [];
  const lines: string[][] = moves.map(() => []);
  /** New places where a machine's own change has not gone to the others: settled with the old places. */
  const places: Spot[] = [];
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
    for (const [place, k] of [
      [mv.to, 'to'],
      [mv.shelf?.link?.path, 'link'],
    ] as const) {
      const late = place ? machines.filter((m) => NOT_CARRIED[sync(m, i)?.[k]?.code ?? 0]) : [];
      if (!place || !late.length) continue;
      const folder = sync(late[0]!, i)![k]!.folder;
      places.push({ path: place, machines: machines.filter((m) => sync(m, i)?.[k]?.folder === folder) });
      for (const m of late)
        lines[i]!.push(
          `Syncthing on ${m.label} ${NOT_CARRIED[sync(m, i)![k]!.code]} its last change at ${tilde(place, home)} — scanned and waited for before the move`,
        );
    }
    for (const m of movers) {
      const p = caughtUpProblem(sync(m, i)?.from);
      if (p) refusals.push(`${mv.name} on ${m.label}: ${p}`);
    }
    for (const m of [...new Set([...movers, ...plan.receivers])]) {
      const code = sync(m, i)?.to.code;
      if (code === 1) refusals.push(`${mv.name} on ${m.label}: Syncthing has something on the way to the new place`);
      if (code === 3)
        refusals.push(
          `${mv.name} on ${m.label}: Syncthing cannot tell about the new place ${tilde(mv.to, home)}${because(sync(m, i)?.to)}`,
        );
    }
    for (const [m, folders] of plan.pause)
      if (!probes.get(m)!.myId)
        refusals.push(
          `${mv.name} on ${m.label}: no syncthing command there — ${[...folders].join(', ')} cannot be paused while it moves`,
        );
    for (const m of at) {
      const p = probes.get(m)!;
      const ours = p.sessions.filter((live) => runsInProject(live, p.home, mv.from, home));
      for (const live of ours) sessions.push({ machine: m.label, project: i, live });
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
        lines[i]!.push(`another volume on ${m.label}: mv copies, then deletes — slow`);
  });
  // git worktree links, by absolute paths: repaired after the mv (worktreeGroups).
  const worktrees = worktreeGroups(moves.filter((mv) => !mv.stay && !mv.drop));
  if (!refusals.length) refusals.push(...stuckRefusals(moves, plans, machines, probes, deps));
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
  for (const s of busy)
    refusals.push(`a session of ${moves[s.project]!.name} is not idle: ${describeSession(s.machine, s.live)}`);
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
    if (left[i])
      log(
        `    old place: a link stays — ${tilde(left[i].path, home)} → ${left[i].target}, on ${mvOn(i)
          .map((m) => m.label)
          .join(', ')}; vdx does not remove it later`,
      );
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
    for (const s of sessions.filter((x) => x.project === i)) log(`    session: ${describeSession(s.machine, s.live)}`);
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
    if (plans.some((p) => p.pick))
      log(
        `dry run: which copy goes is asked at the move; Enter takes 1${deps.interactive ? '' : ' — asked in a terminal only: without one the move refuses'}`,
      );
    log('dry run: nothing moved');
    return EXIT_MOVED;
  }

  // Syncthing has settled the folders to move on the machines that move them, before anything is asked or closed: a
  // busy Syncthing (a rescan after the last pause) is waited for here, while the sessions still run (DL #31).
  const settling = settleDepsOf(deps);
  const toMove = [
    ...moves.flatMap((mv, i): Spot[] => (mv.stay || mv.drop ? [] : [{ path: mv.from, machines: mvOn(i) }])),
    ...places,
  ];
  const what = toMove.map((s) => tilde(s.path, home)).join(', ');
  const ready = settle(toMove, what, settling);
  if (!ready.ok) {
    const also = places.length ? ` and ${places.map((s) => tilde(s.path, home)).join(', ')}` : '';
    log(`✗ Syncthing has not settled the folder(s) to move${also}: ${ready.why} — their copies may differ`);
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

  const now = new Date();
  const labels = (of: Machine[]) => of.map((m) => m.label);
  const items = moves.map((mv, i): MoveItem => {
    const plan = plans[i]!;
    const unlink = mv.shelf?.unlink;
    const link = mv.shelf?.link;
    const shelves = link ? machines.filter((m) => probes.get(m)!.shelf.has(i)) : [];
    const linked = shelves.filter((m) => probes.get(m)!.link.get(i) === link!.target);
    return {
      name: mv.name,
      from: mv.from,
      to: mv.to,
      stay: mv.stay === true,
      drop: mv.drop === true,
      ...(mv.shelf ? { shelf: mv.shelf } : {}),
      fixMemory: mv.fixMemory !== false,
      ...(mv.prepare ? { prepare: mv.prepare } : {}),
      ...(mv.finish ? { finish: mv.finish } : {}),
      ...(mv.finishLater ? { finishLater: mv.finishLater } : {}),
      finishWrites: mv.finishWrites ?? [],
      prepareWrites: mv.prepareWrites ?? [],
      mvOn: labels(mvOn(i)),
      unlinkOn: unlink ? labels(machines.filter((m) => probes.get(m)!.destLink.get(i) === unlink.target)) : [],
      linkOn: labels(shelves.filter((m) => !linked.includes(m))),
      linkedOn: labels(linked),
      ...(left[i] ? { left: left[i] } : {}),
      ...(mv.gone ? { gone: mv.gone } : {}),
      after: staysBehind(mv, i, plan, mvOn(i), here, probes, home),
    };
  });
  return start(
    {
      id: moveId(input.verb, here.label, now),
      verb: input.verb,
      since: now.toISOString(),
      host: here.label,
      pid: null,
      started: null,
      names: moves.map((mv) => mv.name),
      folders: [...new Set(plans.flatMap((p) => [...(p.pause.get(here) ?? [])]))],
      command: input.command,
      stage: 'prepare',
      today: deps.today,
      agent,
      machines,
      homes: Object.fromEntries(machines.map((m) => [m.label, probes.get(m)!.home])),
      moves: items,
      pause: machines.flatMap((m) =>
        [...new Set(plans.flatMap((p) => [...(p.pause.get(m) ?? [])]))].map((folder) => ({
          machine: m.label,
          folder,
        })),
      ),
      paused: [],
      worktrees: [...worktrees].map(([main, linked]) => ({ main, linked: [...linked] })),
      sessions,
      hooks: hooks.map((h) => ({ name: h.name, command: h.command })),
      personalHosts: personalHosts(environment.git?.personal_hosts),
      trusted: [],
      failed: false,
    },
    deps,
  );
}

/** Said once the project has moved: the copies that stay where they were, a memory path vdx does not set from here. */
function staysBehind(
  mv: Planned,
  i: number,
  plan: ProjectPlan,
  movers: Machine[],
  here: Machine,
  probes: Map<Machine, Probe>,
  home: string,
): string[] {
  if (mv.stay) return [];
  const folderOn = (m: Machine) => probes.get(m)!.sync.get(i)?.to.folder ?? null;
  const there = (m: Machine, p: string) => onMachine(p, home, probes.get(m)!.home);
  return [
    // A copy Syncthing does not keep together with this machine's has a memory path of its own.
    ...movers
      .filter((m) => m !== here && (!folderOn(m) || folderOn(m) !== folderOn(here)))
      .map((m) => `on ${m.label}: its copy's memory path — vdx doctor --fix ${shellQuote(there(m, mv.to))}`),
    ...plan.copies
      .filter((c) => !plan.chosen.includes(c))
      .flatMap((c) => c.machines)
      .map((m) => {
        const old = there(m, mv.from);
        return plan.receivers.includes(m)
          ? `${m.label} keeps its own copy in ${old}; once the project has come there through Syncthing, remove it: rm -rf ${shellQuote(old)}`
          : `${m.label} keeps its own copy in ${old}`;
      }),
  ];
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
    if (at?.code === 3) refusals.push(`${mv.name} on ${m.label}: Syncthing cannot tell about ${place}${because(at)}`);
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

/** A step's output whole: the list of a project's untracked files goes past the 1 MB spawnSync keeps by itself. */
const MAX_OUTPUT = 256 * 1024 * 1024;

export function defaultMoveDeps(base: {
  env: NodeJS.ProcessEnv;
  home: string;
  interactive: boolean;
  log: (line: string) => void;
  ask: (prompt: string) => string | null;
  sleep: (ms: number) => void;
  restart: MoveDeps['restart'];
  detach?: MoveDeps['detach'];
}): MoveDeps {
  const shell = (script: string, extra: Record<string, string> = {}, capture = true) => {
    // From /: a probe started in the project would find its own processes working there.
    const res = spawnSync('sh', ['-c', script], {
      cwd: '/',
      env: { ...base.env, HOME: base.home, ...extra },
      encoding: 'utf8',
      maxBuffer: MAX_OUTPUT,
      stdio: capture ? ['ignore', 'pipe', 'ignore'] : ['ignore', 2, 2],
    });
    return { status: res.status ?? 1, stdout: res.stdout ?? '' };
  };
  return {
    ...base,
    sh: (script) => shell(script),
    ssh: (args) => {
      const res = spawnSync('ssh', args, {
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
        maxBuffer: MAX_OUTPUT,
      });
      if (at(res.error, 'code') === 'ENOENT') return null;
      return { status: res.status ?? 255, stdout: res.stdout ?? '' };
    },
    hook: (command, env) => shell(command, env, false).status,
    today: new Date().toLocaleDateString('sv-SE'),
  };
}
