import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describeWorkspace, forgetDescription } from './cmux.ts';
import { pidAlive } from './conversations.ts';
import { errorMessage } from './narrow.ts';

/**
 * `vdx ai --watch` — the cmux tab that shows every tmux session of the machines (crystal
 * cmux-sidebar-all-tmux-sessions, DL #2, #3). It runs in a tab of its own, the anchor of the cmux group «tmux»,
 * and every few seconds compares the tmux sessions of this machine and of the profile's others with what the
 * terminals of this seat show: a session no terminal here shows gets a tab in the group, attached with a plain
 * `tmux attach`; a session that ended has its tab closed. A mirror: a tab gone — closed, or its attach ended — is
 * opened again while the session runs; the person may move it to another group (DL #5). cmux, tmux and ssh come in
 * as functions — the passes are tested without them.
 */

/** A tmux session as the watcher sees it: where it runs, since when, its folder, the seats whose terminals show it. */
export interface WatchedSession {
  machine: string;
  session: string;
  /** `#{session_created}`, seconds: a session started again under the same name is another one. */
  created: number;
  path: string | null;
  /** `@vdx_topic` of the pane in view — a focused session's topic, 👑 HQ; undefined — its vdx does not say (< 0.86). */
  topic?: string | null;
  openAt: string[];
}

/** A tab the watcher opened: cmux's `id` of the workspace (its `ref` lives one run of cmux) and the session it shows. */
export interface WatchTab {
  /**
   * None yet: cmux's list did not have the tab right after `workspace create` answered — taken by its `ref` from
   * the list of a later pass (m3, 2026-12-01: three tabs open, none in the memory; DL #6).
   */
  id?: string;
  ref: string;
  key: string;
  /** A terminal of this seat showed its session since the tab opened: the attach took. */
  seen?: boolean;
  /** Passes since it opened with no terminal of this seat on its session. */
  passes?: number;
}

/** What the watcher keeps between its passes and its runs: its tabs, sessions not shown yet, tabs that did not attach. */
export interface WatchMemory {
  tabs: WatchTab[];
  /** Passes in a row a session has gone with no terminal of this seat on it. */
  unshown: Record<string, number>;
  /** Sessions whose tab did not attach: not opened again before this moment, ms. */
  retryAt?: Record<string, number>;
  /**
   * The group the person moved a session's tab to, by machine and session name — a session that comes back after a
   * reboot is another one under the same name. `at` — last seen there, ms.
   */
  groups?: Record<string, { name: string; at: number }>;
}

export const emptyMemory = (): WatchMemory => ({ tabs: [], unshown: {} });

/** One session, whatever its name says: the machine, the name and the moment it was created. */
export const keyOf = (s: { machine: string; session: string; created: number }): string =>
  `${s.machine}\t${s.session}\t${s.created}`;

/** A session by its place alone, whenever it was created: `<machine>\t<name>`. */
const placeOf = (key: string): string => key.split('\t').slice(0, 2).join('\t');

const machineOfKey = (key: string): string => key.split('\t')[0] ?? '';

/** Passes in a row with no terminal of this seat before a session gets a tab: a start attaches within one. */
const UNSHOWN_PASSES = 2;
/** Passes a new tab has to show its session; after them, the attach did not take. */
const ATTACH_PASSES = 2;
/** A tab whose attach did not take is opened again after this long, not at once — no tab after tab. */
const RETRY_MS = 300_000;
/** A session's group is remembered this long after its tab was last seen there. */
const GROUP_KEPT_MS = 7 * 86_400_000;

/**
 * One pass, decided from what the machines and cmux said (DL #3, #5, #6). The watcher is a mirror: every session of
 * the machines that no terminal of this seat shows gets one tab, and nothing the person does to a tab hides the
 * session — a tab gone is opened again (the owner, 2026-12-01: «на то оно и зеркало»). A machine that did not
 * answer says nothing: its sessions get no tab, its tabs are not closed. Only the machines read this pass (`fresh`)
 * move the counts: another machine is read every few passes, and a count on its old answer opened a tab for a
 * session attached since and closed a tab still attaching. `warm` — past the first seconds of the watcher's run:
 * after cmux restarts, `--restore` and `--tab` bring the tabs back first (п. 7), and the watcher opens nothing
 * before them.
 */
export function planPass(input: {
  seat: string;
  /** The machines whose sessions are known this pass — read now, or a few passes ago. */
  answered: string[];
  /** Of them, the machines read this very pass. */
  fresh: string[];
  sessions: WatchedSession[];
  /** The workspaces cmux has now. */
  workspaces: { id: string; ref: string }[];
  memory: WatchMemory;
  warm: boolean;
  now: number;
}): {
  open: WatchedSession[];
  /** Tabs to close: their session ended, another terminal here shows it, or the attach did not take. */
  close: WatchTab[];
  /** Gone from cmux after showing its session — closed, or its attach ended (an ssh that broke, a detach). */
  gone: WatchTab[];
  /** Another terminal of this seat shows its session: the mirror gives one — this tab closes. */
  doubled: WatchTab[];
  /** Its terminal went over to another session: left alone (the person may work there) and forgotten. */
  left: WatchTab[];
  /** It never showed its session — closed, or gone at once: opened again after RETRY_MS. */
  failed: WatchTab[];
  memory: WatchMemory;
} {
  const answered = new Set(input.answered);
  const fresh = new Set(input.fresh);
  const byKey = new Map(input.sessions.map((s) => [keyOf(s), s]));
  const known = (key: string) => answered.has(machineOfKey(key));
  const isFresh = (key: string) => fresh.has(machineOfKey(key));
  const ids = new Set(input.workspaces.map((w) => w.id));
  const idOfRef = new Map(input.workspaces.map((w) => [w.ref, w.id]));
  const tabs: WatchTab[] = [];
  const close: WatchTab[] = [];
  const gone: WatchTab[] = [];
  const doubled: WatchTab[] = [];
  const left: WatchTab[] = [];
  const failed: WatchTab[] = [];
  const retryAt: Record<string, number> = {};
  for (const [key, at] of Object.entries(input.memory.retryAt ?? {}))
    if (at > input.now && !(known(key) && !byKey.has(key))) retryAt[key] = at;
  for (const old of input.memory.tabs) {
    const id = old.id ?? idOfRef.get(old.ref);
    const tab = id ? { ...old, id } : old;
    const s = byKey.get(tab.key);
    // A tab cmux has not listed yet is taken as there: it counts its passes like any new one.
    if (tab.id && !ids.has(tab.id)) {
      if (s && !tab.seen) {
        // Its command ended at once — an ssh refused: cmux closes such a tab itself.
        failed.push(tab);
        retryAt[tab.key] = input.now + RETRY_MS;
      } else if (s) gone.push(tab);
      continue;
    }
    if (known(tab.key) && !s) {
      close.push(tab);
      continue;
    }
    if (!s) {
      tabs.push(tab);
      continue;
    }
    const here = s.openAt.filter((seat) => seat === input.seat).length;
    if (here > 1 && tab.seen) {
      close.push(tab);
      doubled.push(tab);
    } else if (here > 0) tabs.push({ ...tab, seen: true, passes: 0 });
    else if (tab.seen) left.push(tab);
    else if (!isFresh(tab.key)) tabs.push(tab);
    else if ((tab.passes ?? 0) + 1 >= ATTACH_PASSES) {
      // Never shown: the attach in it did not take — no dead tab left; tried again later.
      close.push(tab);
      failed.push(tab);
      retryAt[tab.key] = input.now + RETRY_MS;
    } else tabs.push({ ...tab, passes: (tab.passes ?? 0) + 1 });
  }
  const withTab = new Set(tabs.map((t) => t.key));
  const unshown: Record<string, number> = {};
  const open: WatchedSession[] = [];
  for (const s of input.sessions) {
    const key = keyOf(s);
    if (s.openAt.includes(input.seat) || withTab.has(key) || retryAt[key] !== undefined) continue;
    const before = input.memory.unshown[key];
    if (!isFresh(key)) {
      if (before !== undefined) unshown[key] = before;
      continue;
    }
    const passes = (before ?? 0) + 1;
    if (passes >= UNSHOWN_PASSES && input.warm) open.push(s);
    else unshown[key] = passes;
  }
  // The count of a machine that did not answer stays as it was.
  for (const [key, n] of Object.entries(input.memory.unshown)) if (!known(key)) unshown[key] = n;
  const groups = input.memory.groups ?? {};
  return { open, close, gone, doubled, left, failed, memory: { tabs, unshown, retryAt, groups } };
}

/** The JSON object in what cmux said: its notices on stderr come in the same text (`runCmux`). */
const jsonIn = (out: string): unknown => JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));

/** A workspace as cmux lists it; `description` undefined — this cmux does not say, so nobody can tell whose it is. */
interface ListedWorkspace {
  id: string;
  ref: string;
  description?: string | null;
}

/** The workspaces in the output of `cmux workspace list --json` (cmux 0.65). */
export function parseWorkspaces(out: string): ListedWorkspace[] | null {
  try {
    const parsed = jsonIn(out) as { workspaces?: unknown };
    if (!Array.isArray(parsed.workspaces)) return null;
    return (parsed.workspaces as unknown[]).flatMap((w) => {
      const id = (w as { id?: unknown }).id;
      const ref = (w as { ref?: unknown }).ref;
      const said = (w as { description?: unknown }).description;
      const description = typeof said === 'string' || said === null ? { description: said } : {};
      return typeof id === 'string' && typeof ref === 'string' ? [{ id, ref, ...description }] : [];
    });
  } catch {
    return null;
  }
}

/** The ref cmux prints for a workspace it made: `OK workspace:1000050059`. */
export function parseCreated(out: string): string | null {
  return out.match(/\bOK (?:workspace=)?(workspace:\d+)/)?.[1] ?? null;
}

interface Group {
  name: string;
  ref: string;
  members: string[];
}

/** The groups in `cmux workspace-group list --json`: name, ref and the refs of the members. */
function parseGroups(out: string): Group[] {
  try {
    const parsed = jsonIn(out) as { groups?: unknown };
    if (!Array.isArray(parsed.groups)) return [];
    return (parsed.groups as { name?: unknown; ref?: unknown; member_workspace_refs?: unknown }[]).flatMap((g) => {
      if (typeof g.name !== 'string' || typeof g.ref !== 'string') return [];
      const members = Array.isArray(g.member_workspace_refs)
        ? g.member_workspace_refs.filter((m): m is string => typeof m === 'string')
        : [];
      return [{ name: g.name, ref: g.ref, members }];
    });
  } catch {
    return [];
  }
}

/** The group named `name` in `cmux workspace-group list --json`: its ref and the refs of its members. */
export function findGroup(out: string, name: string): { ref: string; members: string[] } | null {
  const g = parseGroups(out).find((x) => x.name === name);
  return g ? { ref: g.ref, members: g.members } : null;
}

/**
 * The groups the person keeps the sessions' tabs in, after a look at cmux: a tab in another group — that group; back
 * in the watcher's own — none. A tab in no group changes nothing: a cmux that is going down lets its groups go
 * before the watcher ends (lft, 2026-12-17: 16 tabs put back into their groups by hand).
 */
export function seenGroups(
  before: Record<string, { name: string; at: number }>,
  tabs: WatchTab[],
  workspaces: { id: string; ref: string }[],
  groups: Group[],
  now: number,
): Record<string, { name: string; at: number }> {
  const after = Object.fromEntries(Object.entries(before).filter(([, g]) => now - g.at < GROUP_KEPT_MS));
  const refOf = new Map(workspaces.map((w) => [w.id, w.ref]));
  for (const tab of tabs) {
    const ref = tab.id ? refOf.get(tab.id) : tab.ref;
    const group = ref ? groups.find((g) => g.members.includes(ref)) : undefined;
    if (!group) continue;
    if (group.name === WATCH_GROUP) delete after[placeOf(tab.key)];
    else after[placeOf(tab.key)] = { name: group.name, at: now };
  }
  return after;
}

// A word that starts with `=` is quoted: zsh, the shell of a cmux tab and of ssh there, takes a bare `=name` for the
// path of the command `name` — `tmux attach -t =main@m3` failed with «main@m3 not found» (2026-11-28).
const shellQuote = (s: string) =>
  /^[A-Za-z0-9_./:@%+-][A-Za-z0-9_./:=@%+-]*$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * What the tab of `s` runs: a plain `tmux attach` with this seat's mark, so the session counts as shown here and
 * carries no `@vdx_stays` (п. 2, п. 4); another machine's — through `ssh -t`, as `vdx ai@` does. A tab cmux opens
 * with a command has cmux's PATH, not the person's shell's: tmux and ssh go by their paths here (`tmux` — the one
 * the watcher found). A terminal tmux has no entry for — cmux's `xterm-ghostty` — is `xterm-256color`, here and
 * there. `exec`: the tab's shell gives way to it, and a detach ends the terminal.
 */
export function attachCommand(s: WatchedSession, here: string, seat: string, seatVar: string, tmux: string): string {
  const term = `infocmp "$TERM" >/dev/null 2>&1 || export TERM=xterm-256color; `;
  const target = shellQuote(`=${s.session}`);
  if (s.machine === here)
    return `${term}exec env ${seatVar}=${shellQuote(seat)} ${shellQuote(tmux)} attach -t ${target}`;
  const there = `${term}export ${seatVar}=${shellQuote(seat)}; exec tmux attach -t ${target}`;
  return `exec /usr/bin/ssh -t ${shellQuote(s.machine)} ${shellQuote(there)}`;
}

export interface WatchDeps {
  /** The cmux command line: status and what it said. */
  cmux: (args: string[]) => { status: number; out: string };
  /** This machine's sessions, null — tmux does not answer. */
  local: () => WatchedSession[] | null;
  /** Another machine's sessions (its `vdx ai --sessions`); null — it did not answer, or its vdx has no such report. */
  remote: (host: string) => WatchedSession[] | null;
  log: (line: string) => void;
  sleep: (ms: number) => void;
  now: () => number;
  /** Where the watcher keeps its memory and the pid of the one running. */
  stateFile: string;
  /** Where the descriptions vdx set on tabs are kept (`descriptionDir`). */
  descriptions: string;
  /** The process under this pid is a watcher (`watcherRuns`). */
  runs: (pid: number) => boolean;
  pid: number;
}

export interface WatchConfig {
  /** This machine, the seat, and the profile's others. */
  here: string;
  seat: string;
  machines: string[];
  /** The variable whose value is the seat in a tmux client's environment (`VDX_AI_SEAT`). */
  seatVar: string;
  /** tmux here, by its path: a tab cmux opens has cmux's PATH. */
  tmux: string;
  /** Between passes; another machine is asked every `remoteEvery` passes. */
  passMs: number;
  remoteEvery: number;
  /** After the start, before the first tab is opened. */
  warmMs: number;
  /** Passes to run; none — for good. */
  passes?: number;
}

interface StateFile {
  pid: number;
  started: number;
  workspace: string | null;
  memory: WatchMemory;
}

/** `node …/vdx ai --watch`, from a clone `node … src/index.ts ai --watch`; not its short `--watch --detach`. */
const WATCHER_COMMAND = /\bai --watch\s*$/;

/**
 * A watcher runs under this pid: the process is there and its command is a watcher's. The state file outlives a
 * reboot, and pids start over — any process under the old number passed for the watcher, and none started
 * (nas-info `watch-pid-reused-after-reboot`; DL #8). A `ps` that does not answer leaves it running: a second
 * watcher beside a live one doubles every tab.
 */
export function watcherRuns(pid: number): boolean {
  if (!pidAlive(pid)) return false;
  const ps = spawnSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 });
  if (ps.error || ps.status === null) return true;
  return WATCHER_COMMAND.test(ps.stdout.trim());
}

/** Where the watcher keeps its state: beside the cmux tabs' records (tabs.ts), this machine's, not synced. */
export function watchStateFile(home: string): string {
  return path.join(home, '.local', 'state', 'vdx', 'watch.json');
}

/**
 * The sessions whose tabs a watcher that ended kept: `<machine>\t<name>` — whenever created, a restore brings a
 * session back under its name. Null — a watcher runs, or none ran here, or it had no tabs.
 */
export function deadWatcher(file: string, runs: (pid: number) => boolean): { pid: number; places: Set<string> } | null {
  const state = readState(file);
  if (!state || !state.memory.tabs?.length || runs(state.pid)) return null;
  return { pid: state.pid, places: new Set(state.memory.tabs.map((t) => placeOf(t.key))) };
}

export const isPlace = (places: Set<string>, s: WatchedSession): boolean => places.has(placeOf(keyOf(s)));

function readState(file: string): StateFile | null {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8')) as StateFile;
    return typeof s.pid === 'number' && s.memory ? s : null;
  } catch {
    return null;
  }
}

function writeState(file: string, state: StateFile): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state));
  } catch {
    /* the memory is a convenience: the passes go on without it */
  }
}

const WATCH_GROUP = 'tmux';

/** Set on the watcher's own tab: a tab cmux brings back after a restart knows it is that one (`--watch --detach`). */
export const WATCH_ENV_VAR = 'VDX_WATCH';

/** A start asked this long ago or less is still under way: every tab of a cmux just started asks at once. */
const START_LOCK_MS = 60_000;

/**
 * `vdx ai --watch --detach`, for the line in `~/.zshrc` that runs in every new shell of cmux: a watcher runs, or
 * another shell asked for its tab in the last minute — nothing; else the watcher's tab, opened without focus and
 * marked VDX_WATCH=1: the same line there runs `vdx ai --watch` (so does a tab with the mark that cmux brings back
 * after a restart). `command` — what the tab runs where `~/.zshrc` has no such line: without it the tab would stay
 * empty (Sidetrack #3). Returns at once.
 */
export function startWatch(
  deps: Pick<WatchDeps, 'cmux' | 'log' | 'stateFile' | 'runs' | 'now'> & { command?: string | undefined },
): number {
  const before = readState(deps.stateFile);
  if (before && deps.runs(before.pid)) return 0;
  const lock = `${deps.stateFile}.start`;
  try {
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    if (fs.existsSync(lock) && deps.now() - fs.statSync(lock).mtimeMs > START_LOCK_MS) fs.rmSync(lock, { force: true });
    fs.closeSync(fs.openSync(lock, 'wx'));
  } catch {
    return 0;
  }
  const res = deps.cmux([
    ...['workspace', 'create', '--focus', 'false', '--env', `${WATCH_ENV_VAR}=1`],
    ...(deps.command ? ['--command', deps.command] : []),
  ]);
  if (res.status !== 0 || !parseCreated(res.out)) {
    deps.log(`✗ vdx ai --watch --detach: cmux did not open the watcher's tab — ${res.out.trim().split('\n')[0] ?? ''}`);
    return 4;
  }
  deps.log(`vdx ai --watch: its tab opened (${parseCreated(res.out)})`);
  return 0;
}

/**
 * The watcher's run: one per machine, in its own cmux tab, the anchor of the group «tmux». The exit code: 0 — the
 * passes ran (or another watcher runs, said so); 4 — cmux refused what the watcher needs.
 */
export function watch(config: WatchConfig, deps: WatchDeps): number {
  const before = readState(deps.stateFile);
  if (before && before.pid !== deps.pid && deps.runs(before.pid)) {
    deps.log(`vdx ai --watch already runs (pid ${before.pid}${before.workspace ? `, tab ${before.workspace}` : ''})`);
    return 0;
  }
  const own = (() => {
    const res = deps.cmux(['identify']);
    try {
      return (JSON.parse(res.out) as { caller?: { workspace_ref?: string } }).caller?.workspace_ref ?? null;
    } catch {
      return null;
    }
  })();
  if (!own) {
    deps.log('✗ vdx ai --watch: cmux did not say which tab this is (cmux identify)');
    return 4;
  }
  const group = ensureGroup(own, deps);
  if (!group) {
    deps.log(`✗ vdx ai --watch: cmux did not make the group «${WATCH_GROUP}»`);
    return 4;
  }
  const started = deps.now();
  // Its tabs from a run before, while cmux is the same: one cmux no longer has is simply forgotten. A memory
  // written before 0.77 also held `closed` — the tabs closed by hand, which a mirror has not (DL #5): dropped.
  const kept = before?.memory;
  let memory: WatchMemory = kept
    ? { tabs: kept.tabs ?? [], unshown: kept.unshown ?? {}, retryAt: kept.retryAt ?? {}, groups: kept.groups ?? {} }
    : emptyMemory();
  const firstList = parseWorkspaces(deps.cmux(['workspace', 'list', '--json']).out);
  if (firstList) {
    const ids = new Set(firstList.map((w) => w.id));
    const refs = new Set(firstList.map((w) => w.ref));
    memory = { ...memory, tabs: memory.tabs.filter((t) => (t.id ? ids.has(t.id) : refs.has(t.ref))) };
  }
  const others = config.machines.filter((m) => m !== config.here);
  deps.log(
    `vdx ai --watch: the tmux sessions of ${[config.here, ...others].join(', ')} that no terminal here shows get a tab ` +
      `in the group «${WATCH_GROUP}» — a mirror: a tab closed while its session runs comes back, move it to any ` +
      `group instead. Ctrl-C ends the watch`,
  );
  let remoteCache = new Map<string, WatchedSession[] | null>();
  const silentSaid = new Set<string>();
  // A pass that throws is a pass missed, not the end of the watch: m3, 2026-12-21 — `ps` printed past node's
  // 1 MiB once, and the watcher was gone until the person saw it. Said once while it keeps failing alike.
  let failSaid: string | null = null;
  // The topic each tab was last given in this run: set when the topic changes, not on every pass — nas-info's
  // `cmux-topics.py` writes the same tabs, and reads another machine's topics later than this does.
  const described = new Map<string, string | null>();
  const forgetTab = (tab: WatchTab) => {
    if (!tab.id) return;
    described.delete(tab.id);
    forgetDescription(deps.descriptions, tab.id);
  };
  for (let pass = 0; config.passes === undefined || pass < config.passes; pass++) {
    if (pass > 0) deps.sleep(config.passMs);
    try {
      const sessions: WatchedSession[] = [];
      const answered: string[] = [];
      const fresh: string[] = [];
      const local = deps.local();
      if (local) {
        sessions.push(...local);
        answered.push(config.here);
        fresh.push(config.here);
      }
      const asked = pass % config.remoteEvery === 0;
      if (asked) remoteCache = new Map(others.map((m) => [m, deps.remote(m)]));
      for (const m of others) {
        const theirs = remoteCache.get(m) ?? null;
        if (theirs) {
          sessions.push(...theirs);
          answered.push(m);
          if (asked) fresh.push(m);
          silentSaid.delete(m);
        } else if (!silentSaid.has(m)) {
          deps.log(`  ${m} does not answer (or its vdx is older than --sessions): its sessions wait`);
          silentSaid.add(m);
        }
      }
      const list = parseWorkspaces(deps.cmux(['workspace', 'list', '--json']).out);
      if (!list) continue;
      const plan = planPass({
        seat: config.seat,
        answered,
        fresh,
        sessions,
        workspaces: list,
        memory,
        warm: deps.now() - started >= config.warmMs,
        now: deps.now(),
      });
      memory = plan.memory;
      for (const tab of plan.gone)
        deps.log(
          `  ${label(tab.key)}: its tab is gone while the session runs — a new one if no terminal here shows it`,
        );
      for (const tab of plan.doubled) deps.log(`  ${label(tab.key)}: another terminal here shows it — its tab closed`);
      for (const tab of plan.left)
        deps.log(
          `  ${label(tab.key)}: its tab went over to another session — left as it is, the session gets a new one`,
        );
      for (const tab of plan.failed)
        deps.log(`  ✗ ${label(tab.key)}: its tab did not attach — tried again in ${RETRY_MS / 60_000} min`);
      for (const tab of [...plan.gone, ...plan.failed, ...plan.close]) forgetTab(tab);
      const byKey = new Map(sessions.map((s) => [keyOf(s), s]));
      const describe = (tab: WatchTab, topic: string | null | undefined) => {
        const now = list.find((w) => w.id === tab.id)?.description;
        if (!tab.id || topic === undefined || now === undefined || described.get(tab.id) === topic) return;
        const { cmux, descriptions: dir } = deps;
        if (describeWorkspace({ workspace: tab.id, now, topic, dir, cmux })) described.set(tab.id, topic);
      };
      for (const tab of memory.tabs) describe(tab, byKey.get(tab.key)?.topic);
      // The person's now: the topic of the session it showed goes with it.
      for (const tab of plan.left) {
        describe(tab, null);
        if (tab.id) described.delete(tab.id);
      }
      // Asked as often as the other machines, and before a tab opens.
      let groups: Group[] = [];
      if (asked || plan.open.length > 0) {
        groups = parseGroups(deps.cmux(['workspace-group', 'list', '--json']).out);
        memory.groups = seenGroups(memory.groups ?? {}, memory.tabs, list, groups, deps.now());
      }
      const quiet = new Set([...plan.doubled, ...plan.failed]);
      for (const tab of plan.close) {
        deps.cmux(['workspace', 'close', tab.ref]);
        if (!quiet.has(tab)) deps.log(`  ${label(tab.key)}: the session ended — its tab closed`);
      }
      for (const s of plan.open) {
        // The group the person kept this session's tab in; gone with a cmux that fell — made again from the new tab.
        const wanted = memory.groups?.[placeOf(keyOf(s))]?.name ?? WATCH_GROUP;
        const into = wanted === WATCH_GROUP ? group : groups.find((g) => g.name === wanted)?.ref;
        const args = [
          'workspace',
          'create',
          '--focus',
          'false',
          ...(into ? ['--group', into] : []),
          ...(s.machine === config.here && s.path && isDir(s.path) ? ['--cwd', s.path] : []),
          '--command',
          attachCommand(s, config.here, config.seat, config.seatVar, config.tmux),
        ];
        const res = deps.cmux(args);
        const ref = res.status === 0 ? parseCreated(res.out) : null;
        if (!ref) {
          deps.log(`  ✗ ${label(keyOf(s))}: cmux did not open its tab — ${res.out.trim().split('\n')[0] ?? ''}`);
          continue;
        }
        if (!into) {
          deps.cmux(['workspace-group', 'create', '--name', wanted, '--from', ref]);
          groups = parseGroups(deps.cmux(['workspace-group', 'list', '--json']).out);
        }
        // Its `id` now if cmux's list has the tab already; else a later pass takes it by `ref` (DL #6).
        const id = parseWorkspaces(deps.cmux(['workspace', 'list', '--json']).out)?.find((w) => w.ref === ref)?.id;
        memory.tabs.push({ ...(id ? { id } : {}), ref, key: keyOf(s) });
        deps.log(`  ${label(keyOf(s))}: no terminal here showed it — a tab in «${wanted}»`);
      }
      writeState(deps.stateFile, { pid: deps.pid, started, workspace: own, memory });
      failSaid = null;
    } catch (e) {
      const why = errorMessage(e).split('\n')[0] ?? '';
      if (why !== failSaid)
        deps.log(`  ✗ a pass failed — ${why}; the watch goes on, the next pass in ${config.passMs / 1000} s`);
      failSaid = why;
    }
  }
  return 0;
}

/** `<session>` or `<session> (<machine>)` when its name does not say the machine. */
function label(key: string): string {
  const [machine = '', session = ''] = key.split('\t');
  return session.endsWith(`@${machine}`) || session.includes(`@${machine}-`) ? session : `${session} (${machine})`;
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The group «tmux» with this tab in it — found by name, or made with this tab as its anchor. Null — cmux refused. */
function ensureGroup(own: string, deps: WatchDeps): string | null {
  const list = () => findGroup(deps.cmux(['workspace-group', 'list', '--json']).out, WATCH_GROUP);
  let found = list();
  if (!found) {
    deps.cmux(['workspace-group', 'create', '--name', WATCH_GROUP, '--from', own]);
    found = list();
  } else if (!found.members.includes(own)) {
    deps.cmux(['workspace-group', 'add', '--group', found.ref, '--workspace', own]);
  }
  return found?.ref ?? null;
}
