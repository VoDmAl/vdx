import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMachineLabel, type LiveSession, pidAlive } from './conversations.ts';
import { shellQuote, type MoveHook } from './ai.ts';
import { at, dict, list, str } from './narrow.ts';
import type { Machine, MoveDeps } from './move-steps.ts';
import { STATE_SH } from './move-steps.ts';
import type { Ending, Finish, Prepare, Undo } from './own.ts';
import type { PersonalHost } from './memory.ts';

/**
 * A move under way, on disk: `${XDG_STATE_HOME:-~/.local/state}/vdx/moves/` (move-finishes-or-rolls-back DL #2).
 * On the machine it was started on `<id>.json` holds the whole plan and how far each part got — written before the
 * first change, rewritten at each step, gone at the end — so a process that a signal, a closed session or a reboot
 * took is followed by another one that goes on (`vdx take --resume`); `<id>.log` is what it said. Every other
 * machine whose Syncthing folders it pauses has a note under the same name while they are paused: `vdx doctor` there
 * names the pause and who made it.
 */

/** What every machine of a move keeps while its folders are paused. */
export interface MoveNote {
  id: string;
  verb: string;
  /** ISO time. */
  since: string;
  /** The machine it was started on, by its label. */
  host: string;
  /** The process that carries it out there, and when that process started; null — none has yet. */
  pid: number | null;
  started: string | null;
  names: string[];
  /** Syncthing folders it pauses on the machine that keeps the note. */
  folders: string[];
}

/** What `vdx take` and `vdx shelve` do on the shelf, on every machine that has it (see move.ts). */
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

/** One project of a move: what it is, and the steps its plan came to, machines by their labels; how it ended. */
export interface MoveItem extends Ending {
  name: string;
  from: string;
  to: string;
  stay: boolean;
  drop: boolean;
  shelf?: ShelfSteps;
  fixMemory: boolean;
  prepare?: Prepare;
  finish?: Finish;
  finishLater?: string;
  finishWrites: string[];
  prepareWrites: string[];
  /** Where its `mv` (or `rm`) runs. */
  mvOn: string[];
  /** Where the link at the new place goes first (`vdx shelve`), and where the shelf gets one (`vdx take`). */
  unlinkOn: string[];
  linkOn: string[];
  /** Where the shelf has its link already. */
  linkedOn: string[];
  /**
   * `--leave-link`: a link at the old place to the new one, the same text on every machine whose copy moved, made in
   * the pause — one made after it, on one machine, goes with the other's deletion of the old place.
   */
  left?: { path: string; target: string };
  /** Said once it has moved: the copies that stay, a memory path of another machine's own copy. */
  after: string[];

  /** How far it got; absent — nothing of it began. */
  status?: 'moving' | 'moved' | 'backing' | 'back';
  undo?: Undo;
  /** Machines where it is neither in its new place nor back in the old one: their folders stay paused. */
  stuckOn?: string[];
  finished?: 'begun' | 'done';
  done?: boolean;
}

/** A session of a project, closed before the move and started again after it. */
export interface MoveSession {
  machine: string;
  project: number;
  live: LiveSession;
  /** Read when it is closed: from its process's environment. */
  mode?: 'focused' | 'hq' | 'mail' | 'plain';
  closed?: boolean;
  again?: boolean;
}

/** The command that made the plan, for the projects an interrupted one did not come to. */
export interface MoveCommand {
  /** `vdx move`: the folder the projects go into. */
  folder?: string;
  /** `vdx take --in`. */
  group?: string;
  /** `--leave-link` of `vdx move` and `vdx take`. */
  leaveLink?: boolean;
}

export interface MoveState extends MoveNote {
  command: MoveCommand;
  /** `prepare` — nothing has moved; `move` — folders paused, projects moving; `after` — resumed, the rest of the steps. */
  stage: 'prepare' | 'move' | 'after';
  today: string;
  agent: string;
  machines: Machine[];
  /** Each machine's home directory. */
  homes: Record<string, string | null>;
  moves: MoveItem[];
  /** Syncthing folders to pause, per machine; and the ones this move has paused and not resumed. */
  pause: { machine: string; folder: string }[];
  paused: { machine: string; folder: string }[];
  /** git repositories whose worktree links the move cuts: the main one, its worktrees. */
  worktrees: { main: string; linked: string[] }[];
  sessions: MoveSession[];
  hooks: Pick<MoveHook, 'name' | 'command'>[];
  personalHosts: PersonalHost[];
  /** Each project's Claude Code trust is checked again at the end: projects, by machine, that had it in the old place. */
  trusted: { machine: string; project: number }[];
  failed: boolean;
}

type Ctx = Pick<MoveDeps, 'env' | 'home'>;

export function movesDir({ env, home }: Ctx): string {
  const state = env['XDG_STATE_HOME']?.trim();
  return path.join(state ? path.resolve(state) : path.join(home, '.local', 'state'), 'vdx', 'moves');
}

const ID = /^(move|take|shelve)-(.+)-(\d{8}T\d{6}Z)$/;

export function moveId(verb: string, host: string, now: Date): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  return `${verb}-${host}-${stamp}`;
}

/** An id as `moveId` makes it: the verb, the machine it was started on. */
export function parseMoveId(id: string): { verb: string; host: string } | null {
  const m = ID.exec(id);
  return m && isMachineLabel(m[2]!) ? { verb: m[1]!, host: m[2]! } : null;
}

const stateFile = (id: string, ctx: Ctx) => path.join(movesDir(ctx), `${id}.json`);
export const logFile = (id: string, ctx: Ctx) => path.join(movesDir(ctx), `${id}.log`);

export function writeMoveState(state: MoveState, ctx: Ctx): void {
  const file = stateFile(state.id, ctx);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/** The move's state on the machine it was started on; null — none, or a note of another machine's. */
export function readMoveState(id: string, ctx: Ctx): MoveState | null {
  try {
    const data: unknown = JSON.parse(fs.readFileSync(stateFile(id, ctx), 'utf8'));
    return Array.isArray(at(data, 'moves')) ? (data as MoveState) : null;
  } catch {
    return null;
  }
}

/** The move is over on this machine: its state and its notes of the steps go, the log stays. */
export function dropMoveState(id: string, ctx: Ctx): void {
  const dir = movesDir(ctx);
  const steps = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith(`${id}.steps`)) : [];
  for (const f of [stateFile(id, ctx), ...steps.map((n) => path.join(dir, n))]) fs.rmSync(f, { force: true });
}

const LOG_DAYS = 30;

/** Logs of moves long over go. */
export function pruneLogs(ctx: Ctx): void {
  const dir = movesDir(ctx);
  const old = Date.now() - LOG_DAYS * 86_400_000;
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names.filter((x) => x.endsWith('.log') && ID.test(x.slice(0, -4)))) {
    const at = fs.statSync(path.join(dir, n), { throwIfNoEntry: false });
    if (at && at.mtimeMs < old) fs.rmSync(path.join(dir, n), { force: true });
  }
}

/** The moves this machine has a state or a note of, the oldest first. */
export function moveNotes(ctx: Ctx): MoveNote[] {
  const dir = movesDir(ctx);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .flatMap((n): MoveNote[] => {
      const id = n.endsWith('.json') ? n.slice(0, -5) : '';
      const of = parseMoveId(id);
      if (!of) return [];
      let data: unknown;
      try {
        data = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      } catch {
        data = null;
      }
      const texts = (key: string) => list(at(data, key)).flatMap((x) => str(x) ?? []);
      const pid = at(data, 'pid');
      return [
        {
          id,
          verb: of.verb,
          host: of.host,
          since: str(at(data, 'since')) ?? '',
          pid: typeof pid === 'number' ? pid : null,
          started: str(at(data, 'started')) ?? null,
          names: texts('names'),
          folders: dict(data) ? texts('folders') : [],
        },
      ];
    })
    .sort((a, b) => a.since.localeCompare(b.since));
}

/** When the process started, as ps says it; null — no such process. */
export function processStart(pid: number): string | null {
  try {
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/** The process that carries the move out still runs — asked on the machine it was started on. */
export function runsHere(note: MoveNote): boolean {
  return note.pid !== null && pidAlive(note.pid) && processStart(note.pid) === note.started;
}

/** `runsHere` for another machine: prints `runs`, or nothing. */
export function runsScript(note: MoveNote): string {
  if (note.pid === null) return 'exit 0';
  return `[ "$(LC_ALL=C ps -o lstart= -p ${note.pid} 2>/dev/null | sed 's/^ *//; s/ *$//')" = ${shellQuote(note.started ?? '')} ] && echo runs; exit 0`;
}

/** Leaves the note on another machine, before its folders are paused. */
export function noteScript(note: MoveNote): string {
  return `${STATE_SH}; mkdir -p "$S" && printf '%s\\n' ${shellQuote(JSON.stringify(note))} > "$S/"${shellQuote(`${note.id}.json`)}`;
}

/** The note and the notes of the steps go from another machine: nothing of the move is left to do there. */
export function forgetScript(id: string): string {
  return `${STATE_SH}; rm -f "$S/"${shellQuote(`${id}.json`)} "$S/"${shellQuote(`${id}.steps`)}*`;
}

/** In a probe of a machine: each move it has a state or a note of, `unfinished <id>`. */
export const UNFINISHED_SH = `${STATE_SH}; for n in "$S"/*.json; do [ -f "$n" ] && { n=\${n##*/}; echo "unfinished \${n%.json}"; }; done`;
