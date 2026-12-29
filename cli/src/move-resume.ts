import { hostLabel, shellQuote } from './ai.ts';
import type { Planned } from './move.ts';
import { probeOn, runMove, SHELLS } from './move.ts';
import { commandFor, describeSession, follow, RESUME, start } from './move-run.ts';
import { type MoveNote, moveNotes, type MoveState, readMoveState, runsHere, runsScript } from './move-state.ts';
import { answered, EXIT_MOVED, EXIT_REFUSED, type MoveDeps, runOn, tilde } from './move-steps.ts';
import { runsInProject } from './conversations.ts';
import { deskLinkNotes, runShelve, runTake } from './shelf.ts';

/**
 * A move that did not end: `vdx take --resume` goes on with it, `vdx doctor` names it on every machine whose folders
 * it keeps paused (move-finishes-or-rolls-back; infra-hq `take-interrupted-paused-both`).
 */

const since = (note: MoveNote) => {
  const at = new Date(note.since);
  return Number.isNaN(at.getTime()) ? note.since : at.toLocaleString('sv-SE').slice(0, 16);
};

/** "shop, shop-docs moved; shop-967 under way; shop-898 not begun". */
function progress(state: MoveState): string {
  const named = (what: string, of: MoveState['moves']) =>
    of.length ? [`${of.map((mv) => mv.name).join(', ')} ${what}`] : [];
  const { moves } = state;
  return [
    ...named(
      'moved',
      moves.filter((mv) => mv.status === 'moved'),
    ),
    ...named(
      'under way',
      moves.filter((mv) => mv.status === 'moving'),
    ),
    ...named(
      'half-way, to be put back',
      moves.filter((mv) => mv.status === 'backing'),
    ),
    ...named(
      'put back',
      moves.filter((mv) => mv.status === 'back'),
    ),
    ...named(
      'not begun',
      moves.filter((mv) => !mv.status),
    ),
  ].join('; ');
}

/**
 * Hours may have passed: whoever works now where the interrupted project goes on from — a session in its old place on
 * a machine whose `mv` has not run, a process on a folder that is copied and deleted — is named, and nothing is done.
 */
function inTheWay(state: MoveState, deps: MoveDeps): string[] {
  const half = state.moves.filter((mv) => mv.status === 'moving' || mv.status === 'backing');
  if (!half.length) return [];
  const planned: Planned[] = half.map((mv) => ({
    name: mv.name,
    from: mv.status === 'moving' ? mv.from : mv.to,
    to: mv.status === 'moving' ? mv.to : mv.from,
  }));
  const out: string[] = [];
  for (const m of state.machines) {
    const p = probeOn(m, planned, deps);
    if (!p) {
      out.push(`${m.label} does not answer over ssh`);
      continue;
    }
    for (const [i, mv] of planned.entries()) {
      if (!half[i]!.mvOn.includes(m.label) || !p.old.has(i)) continue;
      for (const live of p.sessions.filter((l) => runsInProject(l, p.home, mv.from, deps.home)))
        out.push(`a session works in ${tilde(mv.from, deps.home)}: ${describeSession(m.label, live)} — close it first`);
      for (const c of p.cwds.filter((x) => x.project === i && !SHELLS.has(x.command.replace(/^-/, ''))))
        out.push(`${c.command} (pid ${c.pid}) on ${m.label} works in ${tilde(mv.from, deps.home)} — stop it first`);
    }
  }
  return out;
}

/** The projects the interrupted command did not come to go through it anew, with its checks and its questions. */
function goOn(state: MoveState, deps: MoveDeps): number {
  const rest = state.moves.filter((mv) => !mv.status);
  if (!rest.length || state.failed) return EXIT_MOVED;
  const sources = rest.map((mv) => mv.from);
  deps.log(`→ the projects it had not begun: ${commandFor(state, rest, deps.home)}`);
  const { group, leaveLink } = state.command;
  if (state.verb === 'take') return runTake({ sources, group, leaveLink, dryRun: false }, deps);
  if (state.verb === 'shelve') return runShelve({ sources, dryRun: false }, deps);
  return runMove(
    {
      sources,
      folder: state.command.folder!,
      leaveLink,
      dryRun: false,
      notesFor: (root, environment) => deskLinkNotes(root, environment, deps),
    },
    deps,
  );
}

/** `vdx move|take|shelve --resume`: the interrupted move of this machine goes on; one that runs is shown. */
export function runResume(input: { dryRun: boolean }, deps: MoveDeps): number {
  const { log } = deps;
  const notes = moveNotes(deps);
  const here = hostLabel(deps.env);
  const note = notes.find((n) => n.host === here) ?? notes[0];
  if (!note) {
    log('no interrupted move on this machine');
    return EXIT_MOVED;
  }
  if (note.host !== here) {
    log(
      `vdx ${note.verb} of ${note.names.join(', ')} was started on ${note.host}, ${since(note)} — it goes on there: ssh ${note.host} ${RESUME}`,
    );
    return EXIT_REFUSED;
  }
  const state = readMoveState(note.id, deps);
  if (!state) {
    log(`✗ the state of the move ${note.id} does not read — its log is beside it, in ~/.local/state/vdx/moves/`);
    return EXIT_REFUSED;
  }
  const running = runsHere(note);
  log(
    `vdx ${state.verb} started ${since(note)}, ${running ? 'running' : state.pid === null ? 'not begun' : 'interrupted'}: ${progress(state)}`,
  );
  if (state.paused.length) log(`  paused: ${state.paused.map((p) => `${p.folder} on ${p.machine}`).join(', ')}`);
  if (input.dryRun) {
    log('dry run: nothing done');
    return EXIT_MOVED;
  }
  if (running) return follow(state.id, deps);
  const blocks = inTheWay(state, deps);
  if (blocks.length) {
    for (const b of blocks) log(`✗ ${b}`);
    log(`nothing done — then: ${RESUME}`);
    return EXIT_REFUSED;
  }
  const code = start(state, deps);
  // Its state is still there: not finished, said.
  if (readMoveState(state.id, deps)) return code;
  return Math.max(code, goOn(state, deps));
}

/** What `vdx doctor` says of a move this machine has a state or a note of. */
export interface Unfinished {
  running: boolean | null;
  message: string;
  remedy?: string;
}

/** This machine's Syncthing folders paused now, of the ones named; one it does not answer about is as the note says. */
function pausedNow(folders: string[], deps: Pick<MoveDeps, 'sh'>): string[] {
  return folders.filter((f) => {
    const ran = deps.sh(`syncthing cli config folders ${shellQuote(f)} paused get 2>/dev/null`);
    return ran?.stdout.trim() !== 'false';
  });
}

/**
 * The moves this machine has a state or a note of, as they are now: the process that carries one out is looked for on
 * the machine it was started on, the paused folders are asked of Syncthing here — somebody may have resumed them.
 */
export function unfinishedMoves(deps: Pick<MoveDeps, 'env' | 'home' | 'sh' | 'ssh'>): Unfinished[] {
  const here = hostLabel(deps.env);
  return moveNotes(deps).map((note) => {
    const local = note.host === here;
    let running: boolean | null = local ? runsHere(note) : null;
    if (!local) {
      const ran = runOn({ label: note.host, host: note.host }, runsScript(note), deps as MoveDeps);
      if (answered(ran) && ran.status === 0) running = ran.stdout.trim() === 'runs';
    }
    const paused = pausedNow(note.folders, deps);
    const what = `${note.verb} of ${note.names.join(', ')}`;
    const when = `since ${since(note)}${local ? '' : `, started on ${note.host}`}`;
    if (running)
      return {
        running,
        message: `${paused.length ? `⏸ ${paused.join(', ')} paused while ` : ''}vdx ${what} runs, ${when}`,
      };
    const ended = running === null ? `a ${what} that may have been interrupted` : `an interrupted ${what}`;
    return {
      running,
      message: paused.length
        ? `⏸ ${paused.join(', ')} paused by ${ended}, ${when} — until it ends Syncthing carries nothing there`
        : `${ended}, ${when}, is not finished`,
      remedy: local ? RESUME : `ssh ${shellQuote(note.host)} ${RESUME}`,
    };
  });
}
