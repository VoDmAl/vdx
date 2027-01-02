import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { shellQuote } from './ai.ts';
import { claudeConfigDir, type LiveSession, pidAlive, projectDirName } from './conversations.ts';
import { describeMemory, fixProjectMemory, memoryApplies, memoryState, moveConversations } from './memory.ts';
import {
  dropMoveState,
  forgetScript,
  logFile,
  type MoveItem,
  type MoveNote,
  type MoveSession,
  type MoveState,
  movesDir,
  noteScript,
  processStart,
  pruneLogs,
  readMoveState,
  writeMoveState,
} from './move-state.ts';
import {
  answered,
  backProblem,
  backScript,
  dropScript,
  EXIT_FAILED,
  EXIT_MOVED,
  linkScript,
  type Machine,
  type MoveDeps,
  mvProblem,
  mvScript,
  onMachine,
  outcome,
  repairScript,
  runOn,
  tilde,
  unlinkScript,
  within,
  zoxideScript,
} from './move-steps.ts';
import { errorMessage } from './narrow.ts';
import { finishOwn, prepareOwn, undoPrepared, verdict } from './own.ts';
import { settle, type SettleDeps, type Spot } from './settle.ts';
import { parseTrust, type Trust, trustScript } from './trust.ts';

/**
 * Carries out a move whose plan `carryOut` wrote down (move-state.ts): the sessions closed, what goes beside the
 * clones, the Syncthing folders paused on every machine, the `mv` on each, the folders resumed, then what Claude Code
 * and others file by the path, and the sessions again (move-finishes-or-rolls-back DL #2).
 *
 * However it ends, every machine is in the same state: a project whose `mv` failed on one goes back on all of them,
 * the failed one too, before the pause ends; where it could not go back, that machine's folders stay paused and the
 * command that goes on is named. The projects before it are finished, the ones after it have not begun.
 *
 * It runs in a process of its own, apart from the terminal and the session that asked for it, and notes each step
 * before it makes it: a process that was killed is followed by another one (`resumed`), which finishes or takes back
 * what had begun and begins nothing new.
 */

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
 * (claude-memory-in-project Sidetrack #18). null — they have it, else what the last line about the project says.
 */
export function carried(spots: Spot[], settling: SettleDeps, deps: MoveDeps): string | null {
  if (!spots.length) return null;
  const what = [...new Set(spots.map((s) => tilde(s.path, deps.home)))].join(', ');
  const done = settle(spots, what, settling);
  if (done.ok) return null;
  deps.log(`⚠ Syncthing has not carried what this machine wrote in ${what} to the others: ${done.why}`);
  return `the other machines do not have all of it yet (${done.why}) — no work on it there before they do`;
}

/** Where a project is once its `vdx take` or `vdx shelve` is through, as its last line says it. */
export const WHERE: Record<string, string> = { take: 'on the desk', shelve: 'on the shelf' };

/** "t23b@m3-2 on m3 (idle, conversation 11111111)". */
export function describeSession(machine: string, live: LiveSession): string {
  const where = live.tmux ? live.tmux.replace(/:.*$/, '') : `pid ${live.pid}`;
  return `${where} on ${machine} (${live.status ?? 'no status'}, conversation ${live.conversation.slice(0, 8)})`;
}

/**
 * Ends a session: checks the pid is still the agent, prints its mode (from the
 * process's environment, as `vdx ai` reads it), sends SIGTERM, waits up to 10 s, closes
 * its tmux pane. Exit 3 — the pid is not the agent any more; 1 — it did not end.
 */
function endScript(live: LiveSession, agent: string): string {
  const pane = live.tmux?.match(/\.(%\d+)$/)?.[1] ?? null;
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

/** Where `p` is once the projects have moved: under a moved folder, its new place; else where it was. */
function afterMoves(p: string, moved: MoveItem[]): string {
  const mv = moved.find((m) => within(p, m.from));
  return mv ? mv.to + p.slice(mv.from.length) : p;
}

function settingsChanged(root: string): boolean {
  const run = (args: string[]) => spawnSync('git', ['-C', root, ...args], { stdio: 'ignore' }).status;
  return (
    run(['ls-files', '--error-unmatch', '.claude/settings.json']) === 0 &&
    run(['diff', '--quiet', '--', '.claude/settings.json']) === 1
  );
}

/** The command that takes the projects again. */
export function commandFor(state: MoveState, items: MoveItem[], home: string): string {
  const words = items.map((m) => shellQuote(tilde(m.from, home)));
  const { folder, group } = state.command;
  if (folder !== undefined) words.push(shellQuote(tilde(folder, home)));
  if (group !== undefined) words.push('--in', shellQuote(group));
  if (state.command.leaveLink) words.push('--leave-link');
  return `vdx ${state.verb} ${words.join(' ')}`;
}

export const RESUME = 'vdx take --resume';

/** One move carried out, or gone on with: the state, saved at every step, and the machines by their labels. */
class Carry {
  private readonly state: MoveState;
  private readonly deps: MoveDeps;
  private readonly machines: Map<string, Machine>;
  private readonly settling: SettleDeps;

  constructor(state: MoveState, deps: MoveDeps) {
    this.state = state;
    this.deps = deps;
    this.machines = new Map(state.machines.map((m) => [m.label, m]));
    this.settling = settleDepsOf(deps);
  }

  run(resumed: boolean): number {
    const { state } = this;
    const { log } = this.deps;
    if (state.stage === 'prepare') {
      if (resumed || !this.prepare()) return this.callOff(resumed ? EXIT_MOVED : EXIT_FAILED);
      state.stage = 'move';
      this.save();
    }
    if (state.stage === 'move') {
      const begun = state.moves.some((mv) => mv.status === 'moving' || mv.status === 'backing');
      if ((!resumed || begun) && !this.pause()) {
        if (!resumed) return this.callOff(EXIT_FAILED);
        log(`✗ nothing more is done — once that is put right: ${RESUME}`);
        return EXIT_FAILED;
      }
      this.moveAll(resumed);
      const moved = this.moved();
      this.repairWorktrees(moved);
      this.carryTrust(moved);
      this.undoUnmoved();
      state.stage = 'after';
      this.save();
    } else if (state.moves.some((mv) => mv.status === 'backing')) {
      for (const [i, mv] of state.moves.entries()) if (mv.status === 'backing') this.putBack(mv, i);
      this.undoUnmoved();
    }
    this.resume();
    this.after();
    this.startAgain((mv) => (mv.status === 'moved' ? mv.to : mv.from));
    return this.end();
  }

  private save(): void {
    writeMoveState(this.state, this.deps);
  }

  private on(label: string, script: string) {
    return runOn(this.machines.get(label)!, script, this.deps);
  }

  private moved(): MoveItem[] {
    return this.state.moves.filter((mv) => mv.status === 'moved');
  }

  private place(p: string): string {
    return tilde(p, this.deps.home);
  }

  /** What of a project did not come out, and what follows from it: its last line says so. */
  private but(mv: MoveItem, what: string): void {
    (mv.but ??= []).push(what);
  }

  /** Nothing has moved: what was prepared is undone, the sessions start again where they were. */
  private callOff(code: number): number {
    for (const mv of this.state.moves) this.undo(mv);
    this.resume();
    this.startAgain((mv) => mv.from);
    this.deps.log('nothing moved');
    if (this.state.paused.length) return this.end();
    dropMoveState(this.state.id, this.deps);
    return code;
  }

  private undoUnmoved(): void {
    for (const mv of this.state.moves) if (!mv.status || mv.status === 'back') this.undo(mv);
  }

  private undo(mv: MoveItem): void {
    if (!mv.undo) return;
    undoPrepared(mv.undo, this.deps);
    delete mv.undo;
    this.save();
  }

  /** The sessions closed, what goes beside the clones made, Syncthing settled on the old places. */
  private prepare(): boolean {
    const { state, deps } = this;
    const { log } = deps;
    for (const f of state.sessions) {
      const ran = this.on(f.machine, endScript(f.live, state.agent));
      if (!ran || ran.status !== 0) {
        log(`✗ could not close ${describeSession(f.machine, f.live)}${outcome(ran)}`);
        return false;
      }
      const mode = ran.stdout.trim().split('\n').pop();
      f.mode = mode === 'focused' || mode === 'hq' || mode === 'mail' ? mode : 'plain';
      f.closed = true;
      this.save();
      log(`✓ closed ${describeSession(f.machine, f.live)}`);
    }
    for (const mv of state.moves) {
      if (!mv.prepare) continue;
      const done = prepareOwn(mv.prepare, state.today, deps, (undo) => {
        mv.undo = undo;
        this.save();
      });
      if (done) continue;
      delete mv.undo;
      return false;
    }
    // Again once the sessions are closed and the prepared steps made: the copies are one version on every machine that
    // moves them when the pause starts, so each mv makes the same thing everywhere. A folder that goes is deleted on
    // each machine: its copies need not be one version. What the prepared steps wrote beside the old places — scanned
    // here and on every machine with it: Syncthing may not watch that folder here (claude-memory-in-project
    // Sidetrack #18).
    const spots = [
      ...state.moves.flatMap((mv): Spot[] =>
        mv.stay || mv.drop ? [] : [{ path: mv.from, machines: this.boxes(mv.mvOn) }],
      ),
      ...[...new Set(state.moves.flatMap((mv) => (mv.undo ? mv.prepareWrites : [])))].map((p): Spot => ({
        path: p,
        machines: state.machines,
      })),
    ];
    const before = settle(spots, spots.map((s) => this.place(s.path)).join(', '), this.settling);
    if (before.ok) return true;
    log(`✗ Syncthing has not settled the folder(s) to move: ${before.why} — their copies may differ`);
    return false;
  }

  private boxes(labels: string[]): Machine[] {
    return labels.map((l) => this.machines.get(l)!);
  }

  /**
   * Every folder involved pauses on every machine that has it; the other machines get a note first. A folder is
   * written down as paused before it is: a machine lost on the way may have paused it.
   */
  private pause(): boolean {
    const { state, deps } = this;
    const { log } = deps;
    const labels = [...new Set(state.pause.map((p) => p.machine))];
    for (const label of labels.filter((l) => this.machines.get(l)!.host !== null)) {
      const note: MoveNote = {
        id: state.id,
        verb: state.verb,
        since: state.since,
        host: state.host,
        pid: state.pid,
        started: state.started,
        names: state.names,
        folders: state.pause.filter((p) => p.machine === label).map((p) => p.folder),
      };
      const ran = this.on(label, noteScript(note));
      if (ran && ran.status === 0) continue;
      log(`✗ could not note the move on ${label}${outcome(ran)}`);
      return false;
    }
    for (const p of state.pause) {
      const q = shellQuote(p.folder);
      if (!state.paused.some((x) => x.machine === p.machine && x.folder === p.folder)) state.paused.push(p);
      this.save();
      const ran = this.on(
        p.machine,
        `syncthing cli config folders ${q} paused set true && [ "$(syncthing cli config folders ${q} paused get)" = true ] || { syncthing cli config folders ${q} paused set false; exit 1; }`,
      );
      if (ran && ran.status === 0) {
        log(`⏸ ${p.folder} paused on ${p.machine}`);
        continue;
      }
      if (answered(ran)) state.paused = state.paused.filter((x) => x !== p);
      this.save();
      log(`✗ could not pause ${p.folder} on ${p.machine}${outcome(ran)}`);
      return false;
    }
    return true;
  }

  /** The paused folders go on, but on a machine where a project is half-way; its note goes with the last of them. */
  private resume(): void {
    const { state, deps } = this;
    const stuck = new Set(state.moves.flatMap((mv) => (mv.status === 'backing' ? (mv.stuckOn ?? []) : [])));
    for (const p of [...state.paused]) {
      if (stuck.has(p.machine)) continue;
      const set = `syncthing cli config folders ${shellQuote(p.folder)} paused set false`;
      const ran = this.on(p.machine, set);
      if (ran && ran.status === 0) {
        state.paused = state.paused.filter((x) => x !== p);
        this.save();
        deps.log(`▶ ${p.folder} resumed on ${p.machine}`);
      } else {
        state.failed = true;
        deps.log(`✗ ${p.folder} stays paused on ${p.machine} — resume it: ${set}`);
      }
    }
    for (const m of state.machines)
      if (m.host !== null && !stuck.has(m.label) && !state.paused.some((p) => p.machine === m.label)) {
        const ran = this.on(m.label, forgetScript(state.id));
        if (!ran || ran.status !== 0) {
          state.failed = true;
          deps.log(`✗ ${m.label} keeps a note of this move${outcome(ran)} — there: ${forgetScript(state.id)}`);
          for (const mv of this.moved())
            this.but(mv, `${m.label} keeps a note of this move, and the next one stops at it until the note goes`);
        }
      }
  }

  /** The projects in their order; the first that fails goes back and is the last. A resumed move begins none. */
  private moveAll(resumed: boolean): void {
    for (const [i, mv] of this.state.moves.entries()) {
      if (mv.status === 'moved' || mv.status === 'back') continue;
      if (mv.status === 'backing') {
        this.putBack(mv, i);
        continue;
      }
      if (resumed && !mv.status) continue;
      mv.status = 'moving';
      this.save();
      if (this.moveOne(mv, i)) {
        mv.status = 'moved';
        this.save();
        continue;
      }
      this.state.failed = true;
      this.putBack(mv, i);
      return;
    }
  }

  private moveOne(mv: MoveItem, i: number): boolean {
    const { state, deps } = this;
    const { log, home } = deps;
    const { id } = state;
    // vdx shelve: the link at the new place goes first, on every machine that has it; put back if the mv fails.
    for (const label of mv.unlinkOn) {
      const ran = this.on(label, unlinkScript(id, i, mv.shelf!.unlink!, home));
      if (ran && ran.status === 0) continue;
      log(`✗ ${mv.name}: the link ${this.place(mv.shelf!.unlink!.path)} on ${label} did not go${outcome(ran)}`);
      return false;
    }
    if (mv.drop) {
      // Every machine's copy is the repository it should be before any goes; else nothing goes, the kept is undone.
      for (const label of mv.mvOn) {
        const ran = this.on(label, dropScript(id, i, mv.from, home, true));
        if (ran && ran.status === 0) continue;
        const there = state.homes[label] ?? null;
        log(
          `✗ ${mv.name}: on ${label} ${tilde(onMachine(mv.from, home, there), there ?? home)} is no git repository${answered(ran) ? '' : ' — no answer'}; nothing goes`,
        );
        return false;
      }
      // What it kept is in the clone and beside it; from the first rm on it is all that is left of the folder.
      delete mv.undo;
      this.save();
      const gone: string[] = [];
      for (const label of mv.mvOn) {
        const ran = this.on(label, dropScript(id, i, mv.from, home));
        if (ran && ran.status === 0) gone.push(label);
        else {
          state.failed = true;
          log(
            `✗ ${mv.name}: not removed on ${label}${outcome(ran)} — there: rm -rf ${shellQuote(onMachine(mv.from, home, state.homes[label] ?? null))}`,
          );
          this.but(mv, `its old folder is still on ${label}, to be removed there by the line above`);
        }
      }
      if (gone.length) log(`✓ ${mv.name}: ${this.place(mv.from)} gone on ${gone.join(', ')}`);
    } else if (!mv.stay) {
      for (const label of mv.mvOn) {
        const ran = this.on(label, mvScript(id, i, mv.from, mv.to, home));
        if (ran && ran.status === 0) continue;
        log(`✗ ${mv.name}: mv on ${label} failed — ${mvProblem(ran)}`);
        return false;
      }
      log(`✓ ${mv.name}: ${this.place(mv.from)} → ${this.place(mv.to)} on ${mv.mvOn.join(', ')}`);
    }
    // Once every machine's mv is through: what goes back needs its old place free.
    if (mv.left) {
      const { path: at, target } = mv.left;
      const remedy = (label: string) => {
        const there = shellQuote(onMachine(at, home, state.homes[label] ?? null));
        return `on every machine: ln -s ${shellQuote(target)} ${there}`;
      };
      this.link(mv, i, mv.left, mv.mvOn, [], false, remedy, 'what calls it by its old place does not find it there');
    }
    // vdx take: the link on the shelf, on every machine that has the shelf — the project is in place either way.
    const link = mv.shelf?.link;
    if (link) {
      delete mv.undo;
      this.save();
      const makes = () => `vdx take ${shellQuote(mv.to)} makes it`;
      const means = 'the shelf there does not know it is on the desk';
      this.link(mv, i, link, mv.linkOn, mv.linkedOn, mv.shelf?.dropClone === true, makes, means);
    }
    return true;
  }

  /** The link on each machine of `on`, said in one line with those that have it (`linked`); one that fails is named. */
  private link(
    mv: MoveItem,
    i: number,
    link: { path: string; target: string },
    on: string[],
    linked: string[],
    dropClone: boolean,
    remedy: (label: string) => string,
    /** What follows where there is none. */
    means: string,
  ): void {
    const { state, deps } = this;
    const ok = [...linked];
    for (const label of on) {
      const ran = this.on(label, linkScript(state.id, i, link, dropClone, deps.home));
      if (ran && ran.status === 0) ok.push(label);
      else {
        state.failed = true;
        deps.log(`✗ ${mv.name}: no link ${this.place(link.path)} on ${label}${outcome(ran)} — ${remedy(label)}`);
        this.but(mv, `no link ${this.place(link.path)} on ${label}, ${means}`);
      }
    }
    const inOrder = state.machines.map((m) => m.label).filter((l) => ok.includes(l));
    if (ok.length) deps.log(`✓ ${mv.name}: link ${this.place(link.path)} → ${link.target} on ${inOrder.join(', ')}`);
  }

  /**
   * A project whose `mv` failed goes back on every machine where it began, the one it failed on too. Where it did not
   * go back the folders stay paused (`resume`), so Syncthing carries neither half to the others.
   */
  private putBack(mv: MoveItem, i: number): void {
    const { state, deps } = this;
    const { log, home } = deps;
    mv.status = 'backing';
    mv.stuckOn = [];
    this.save();
    for (const label of mv.drop || mv.stay ? [] : mv.mvOn) {
      const ran = this.on(label, backScript(state.id, i, mv.from, mv.to, home));
      const left = ran?.stdout.match(/^left (.+)$/m)?.[1];
      if (ran && ran.status === 0) {
        if (!ran.stdout.startsWith('untouched')) log(`  put back on ${label}`);
        if (left) log(`  ⚠ ${label}: files written there meanwhile stay in ${left}`);
        continue;
      }
      mv.stuckOn.push(label);
      log(
        `  ✗ not put back on ${label} — ${backProblem(ran)}; its folders stay paused: ${tilde(mv.to, home)} → ${tilde(mv.from, home)}, once that is put right: ${RESUME}`,
      );
    }
    for (const label of mv.unlinkOn.filter((l) => !mv.stuckOn!.includes(l))) {
      const link = mv.shelf!.unlink!;
      const ran = this.on(label, linkScript(state.id, i, link, false, home));
      log(
        ran && ran.status === 0
          ? `  the link ${this.place(link.path)} is back on ${label}`
          : `  ✗ the link ${this.place(link.path)} is not back on ${label}: ln -s ${shellQuote(link.target)} ${shellQuote(link.path)}`,
      );
    }
    if (!mv.stuckOn.length) {
      mv.status = 'back';
      delete mv.stuckOn;
    }
    this.save();
  }

  /** While the folders are paused, on every machine that moved one end: each fixes its own copy. */
  private repairWorktrees(moved: MoveItem[]): void {
    const { log, home } = this.deps;
    for (const { main, linked } of this.state.worktrees) {
      const ends = moved.filter((mv) => mv.from === main || linked.includes(mv.from));
      const newMain = afterMoves(main, moved);
      const newLinked = linked.map((w) => afterMoves(w, moved));
      const ok: string[] = [];
      for (const label of new Set(ends.flatMap((mv) => mv.mvOn))) {
        const ran = this.on(label, repairScript(newMain, newLinked, home));
        if (ran && ran.status === 0) ok.push(label);
        else {
          this.state.failed = true;
          log(
            `✗ worktrees of ${path.basename(main)} on ${label}: git worktree repair failed${outcome(ran)} — ` +
              `there: git -C ${shellQuote(newMain)} worktree repair ${newLinked.map((w) => shellQuote(w)).join(' ')}`,
          );
          for (const mv of ends.filter((x) => x.mvOn.includes(label)))
            this.but(mv, `on ${label} git does not find the worktrees of ${path.basename(main)}, see the ✗ line`);
        }
      }
      if (ok.length) log(`✓ worktrees of ${path.basename(main)}: links repaired on ${ok.join(', ')}`);
    }
  }

  /**
   * Claude Code's trust in the old places, on every machine: each has its own `.claude.json`. Asked again at the end
   * (`checkTrust`): a running Claude Code writes the file whole, from its memory.
   */
  private carryTrust(moved: MoveItem[]): void {
    const { state } = this;
    state.trusted = [];
    const items = moved.filter((mv) => !mv.stay);
    if (!items.length) return;
    const had = this.trustOn(items);
    for (const [label, trust] of had)
      for (const [k, t] of trust.entries())
        if (t.trust !== 'none') state.trusted.push({ machine: label, project: state.moves.indexOf(items[k]!) });
    this.save();
  }

  private trustOn(items: MoveItem[]): Map<string, { trust: Trust; why?: string }[]> {
    const out = new Map<string, { trust: Trust; why?: string }[]>();
    for (const m of this.state.machines) {
      const ran = this.on(m.label, trustScript(items, this.state.today, this.deps.home));
      out.set(m.label, answered(ran) ? parseTrust(ran.stdout, items.length) : items.map(() => ({ trust: 'failed' })));
    }
    return out;
  }

  private checkTrust(): void {
    const { state, deps } = this;
    const items = [...new Set(state.trusted.map((t) => t.project))].map((i) => state.moves[i]!);
    if (!items.length) return;
    const now = this.trustOn(items);
    for (const [k, mv] of items.entries()) {
      const had = state.trusted.filter((t) => state.moves[t.project] === mv).map((t) => t.machine);
      const ok = had.filter((l) => ['already', 'carried'].includes(now.get(l)![k]!.trust));
      if (ok.length)
        deps.log(`✓ ${mv.name}: Claude Code trusts the new folder, as it did the old one, on ${ok.join(', ')}`);
      for (const label of had.filter((l) => !ok.includes(l))) {
        const { trust, why } = now.get(label)![k]!;
        state.failed = true;
        deps.log(
          `✗ ${mv.name}: Claude Code on ${label} does not trust the new folder — ${
            trust === 'lost' ? 'a running Claude Code wrote over the record' : (why ?? 'no answer')
          }; there: vdx doctor --fix ${shellQuote(onMachine(mv.to, deps.home, state.homes[label] ?? null))}`,
        );
        this.but(
          mv,
          `Claude Code on ${label} asks about trust in the folder again, and a session in the background waits`,
        );
      }
    }
  }

  /**
   * This machine's own steps in the new places — its own beside the clone, back from beside it, the memory path — wait
   * until Syncthing on the machines that moved a place has seen every mv: else they make a second version of what the
   * other machines moved (claude-memory-in-project DL #31). A project in its place: every machine with it.
   */
  private after(): void {
    const { state, deps } = this;
    const { log, home } = deps;
    const items = this.moved().filter((mv) => !mv.done);
    const ctx = { env: deps.env, home };
    const fixesMemory = (mv: MoveItem) =>
      !mv.stay &&
      mv.fixMemory &&
      fs.existsSync(mv.to) &&
      memoryApplies(mv.to, ctx) &&
      memoryState(mv.to, ctx).kind === 'moved';
    const own = items.filter((mv) => (mv.finish && mv.finished !== 'done') || fixesMemory(mv));
    const spot = (mv: MoveItem): Spot => ({
      path: mv.to,
      machines: mv.stay ? state.machines : this.boxes(mv.mvOn),
    });
    const settled = state.paused.length
      ? { ok: false as const, why: `${state.paused.map((p) => `${p.folder} on ${p.machine}`).join(', ')} paused` }
      : settle(own.map(spot), own.map((mv) => this.place(mv.to)).join(', '), this.settling);
    const later = new Set(settled.ok ? [] : own);
    if (!settled.ok && own.length) {
      state.failed = true;
      log(`⚠ Syncthing has not settled the moved folder(s): ${settled.why}`);
    }
    // Where this machine wrote alone after the pause: scanned and carried before the command ends.
    const wrote: Spot[] = [];
    const projects = path.join(claudeConfigDir(deps.env, home), 'projects');
    for (const mv of items) {
      // What the project keeps beside it on the shelf, before the memory path is read: vdx take brings back
      // settings.local.json and an ignored .claude/memory/ first.
      if (later.has(mv) && mv.finish) {
        const undone = mv.finishLater ?? 'its own steps are not done';
        log(`⚠ ${mv.name}: ${undone}`);
        this.but(mv, undone);
      } else if (mv.finish && mv.finished !== 'done') {
        const again = mv.finished === 'begun';
        mv.finished = 'begun';
        this.save();
        const done = finishOwn(mv.finish, mv.to, state.today, again, deps, () => this.save());
        if (!done.ok) state.failed = true;
        for (const what of done.but ?? []) this.but(mv, what);
        if (done.note) mv.note = done.note;
        mv.finished = 'done';
        this.save();
        wrote.push(spot(mv), ...mv.finishWrites.map((p) => ({ path: p, machines: state.machines })));
      }
      if (!mv.stay) {
        // What Claude Code files by the path. The conversations first: without a memory path
        // set, `vdx doctor --fix` would not take them along.
        try {
          const old = path.join(projects, projectDirName(mv.from));
          if (fs.existsSync(old))
            log(`  ${moveConversations(old, path.join(projects, projectDirName(mv.to)), state.today)}`);
          // A second checkout that went: the clone it left its own in is not where its memory goes.
          if (!mv.drop && fs.existsSync(mv.to) && memoryApplies(mv.to, ctx)) {
            const memory = memoryState(mv.to, ctx);
            if (memory.kind === 'moved' && mv.fixMemory && later.has(mv)) {
              const fix = `once Syncthing has settled: vdx doctor --fix ${shellQuote(this.place(mv.to))}`;
              log(`  ⚠ the memory path still leads to the old place — ${fix}`);
              this.but(mv, `a session there finds none of its notes, the memory path leads to the old place — ${fix}`);
            } else if (memory.kind === 'moved' && mv.fixMemory) {
              const fixed = fixProjectMemory(mv.to, memory, ctx, {
                ask: () => null,
                log,
                today: state.today,
                personalHosts: state.personalHosts,
              });
              for (const line of fixed) if (!line.startsWith('sessions of this project')) log(`  ${line}`);
              wrote.push(spot(mv));
            }
            log(`  memory: ${describeMemory(memoryState(mv.to, ctx), ctx)}`);
            if (settingsChanged(mv.to))
              log('  commit .claude/settings.json with the project: the memory path in it moved');
          }
        } catch (e) {
          const fix = `vdx doctor --fix ${shellQuote(mv.to)}`;
          log(`  ✗ ${errorMessage(e)} — ${fix}`);
          this.but(
            mv,
            `its conversations or its notes may not be found in the new place (${errorMessage(e)}) — ${fix}`,
          );
        }
        for (const line of mv.after) log(`  ${line}`);
        this.zoxide(mv);
        for (const h of state.hooks) {
          const status = deps.hook(h.command, { VDX_MOVE_FROM: mv.from, VDX_MOVE_TO: mv.to });
          log(`${status === 0 ? '✓' : '✗'} ${h.name} (move.after)${status === 0 ? '' : ` — exit ${status}`}`);
          if (status !== 0)
            this.but(
              mv,
              `${h.name} (move.after) failed, exit ${status} — what it keeps by the path may still have the old one`,
            );
        }
      }
      mv.done = true;
      this.save();
    }
    this.checkTrust();
    // Before the sessions start again — one on another machine reads the memory path there — and before the command
    // says it is done: a folder Syncthing does not watch here (the shelf on m3) shows this machine's writes to the
    // others only at its next full rescan, a day later (infra-hq `settle-after-own-unscanned`, Sidetrack #18).
    const behind = carried(wrote, this.settling, deps);
    if (behind === null) return;
    state.failed = true;
    for (const mv of items.filter((x) => wrote.some((s) => s.path === x.to))) this.but(mv, behind);
  }

  /** `zoxideScript` on each machine, said in one line: where paths moved, where it failed. */
  private zoxide(mv: MoveItem): void {
    const { state, deps } = this;
    const moved: string[] = [];
    for (const { label } of state.machines) {
      const there = state.homes[label] ?? deps.home;
      const ran = this.on(
        label,
        zoxideScript(onMachine(mv.from, deps.home, there), onMachine(mv.to, deps.home, there), there),
      );
      const counts = /^(\d+) (\d+)$/.exec(ran?.stdout.trim() ?? '');
      if (!ran || ran.status !== 0) {
        deps.log(`  ✗ zoxide on ${label}${outcome(ran)}: its paths still lead to ${this.place(mv.from)}`);
        this.but(mv, `z on ${label} still goes to the old place`);
      } else if (counts && (counts[1] !== '0' || counts[2] !== '0'))
        moved.push(`${label} ${counts[1]}${counts[2] !== '0' ? ` (${counts[2]} gone)` : ''}`);
    }
    if (moved.length) deps.log(`  zoxide: paths under it moved — ${moved.join(', ')}`);
  }

  private startAgain(place: (mv: MoveItem) => string): void {
    const { state, deps } = this;
    for (const f of state.sessions) {
      if (!f.closed || f.again) continue;
      const mv = state.moves[f.project]!;
      if (mv.status === 'backing') {
        deps.log(`  ${describeSession(f.machine, f.live)}: not started — ${mv.name} is half-way`);
        continue;
      }
      f.again = true;
      this.save();
      this.startOne(f, place(mv));
    }
  }

  private startOne(f: MoveSession, at: string): void {
    const { deps } = this;
    const said = describeSession(f.machine, f.live);
    if (f.mode === 'mail') {
      deps.log(`  ${said}: the intercom session — the next letter starts it`);
      return;
    }
    const status = deps.restart({
      host: this.machines.get(f.machine)!.host,
      path: at,
      conversation: f.live.conversation,
      focused: f.mode === 'focused',
      hq: f.mode === 'hq',
    });
    deps.log(`${status === 0 ? '✓' : '✗'} started again: ${said}${status === 0 ? '' : ` — exit ${status}`}`);
    const mv = this.state.moves[f.project]!;
    if (status !== 0 && mv.status === 'moved') this.but(mv, `its session did not start again: ${said}`);
  }

  /**
   * The last lines: of each project that `vdx take` or `vdx shelve` moved, whether it is all right (Sidetrack #9); what
   * did not move. The state goes, unless a folder is still paused or a project half-way.
   */
  private end(): number {
    const { state, deps } = this;
    const { log, home } = deps;
    const where = WHERE[state.verb];
    for (const mv of where ? this.moved() : [])
      log(verdict(mv.name, mv.drop ? 'its clone on the shelf has all of its work' : where!, mv));
    const half = state.moves.filter((mv) => mv.status === 'backing');
    if (half.length || state.paused.length) {
      this.save();
      const folders = state.paused.map((p) => `${p.folder} on ${p.machine}`).join(', ');
      log(`⏸ not finished${folders ? `: ${folders} stay paused` : ''} — ${RESUME} goes on from here`);
      return EXIT_FAILED;
    }
    const back = state.moves.filter((mv) => mv.status === 'back');
    const not = state.moves.filter((mv) => mv.status !== 'moved');
    if (back.length)
      log(
        `not moved: ${not.map((mv) => mv.name).join(', ')} — once that is put right: ${commandFor(state, not, home)}`,
      );
    dropMoveState(state.id, deps);
    return state.failed ? EXIT_FAILED : EXIT_MOVED;
  }
}

/** The move carried out in this process, to its end; an earlier one had begun it when its state names a process. */
function carry(id: string, deps: MoveDeps): number {
  const state = readMoveState(id, deps);
  if (!state) {
    deps.log(`✗ no move ${id} in ${tilde(movesDir(deps), deps.home)}`);
    return EXIT_FAILED;
  }
  const resumed = state.pid !== null;
  state.pid = process.pid;
  state.started = processStart(process.pid);
  writeMoveState(state, deps);
  return new Carry(state, deps).run(resumed);
}

const ENDED = /^— ended: exit (\d+)$/;

/** `carry` in the process of its own: what it ends with is the last line of its log. */
export function carryApart(id: string, deps: MoveDeps): number {
  let code = EXIT_FAILED;
  try {
    code = carry(id, deps);
  } catch (e) {
    deps.log(`✗ ${errorMessage(e)}`);
    deps.log(`⏸ not finished — ${RESUME} goes on from here`);
  }
  deps.log(`— ended: exit ${code}`);
  return code;
}

/**
 * Starts the move, or goes on with it. At a terminal and from an agent's session alike it runs in a process apart
 * from this one, which shows what that one says: a closed terminal, `/clear` in the session, Ctrl-C end only the
 * showing (infra-hq `take-interrupted-paused-both`: a `take` in a session's background died with the session, two
 * machines stayed paused for twenty hours).
 */
export function start(state: MoveState, deps: MoveDeps): number {
  pruneLogs(deps);
  writeMoveState(state, deps);
  if (!deps.detach) return carry(state.id, deps);
  const log = logFile(state.id, deps);
  const from = fs.statSync(log, { throwIfNoEntry: false })?.size ?? 0;
  const before = state.pid;
  if (!deps.detach(state.id, log)) {
    deps.log('✗ the process that carries the move out did not start');
    if (state.pid === null) dropMoveState(state.id, deps);
    return EXIT_FAILED;
  }
  deps.log(
    `→ from here it goes on by itself: a closed terminal, Ctrl-C or /clear does not stop it. ${RESUME} shows it again; log: ${tilde(log, deps.home)}`,
  );
  return follow(state.id, deps, from, before);
}

const POLL_MS = 200;
const START_MS = 60_000;

/** Shows the log of a move until it ends, from byte `from`; its exit code. `before` — the process that had it earlier. */
export function follow(id: string, deps: MoveDeps, from = 0, before: number | null = null): number {
  const file = logFile(id, deps);
  let at = from;
  let code: number | null = null;
  const show = () => {
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (size <= at) return;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size - at);
    const read = fs.readSync(fd, buf, 0, buf.length, at);
    fs.closeSync(fd);
    // Whole lines only: the rest of one is read with its end.
    const upTo = buf.subarray(0, read).lastIndexOf('\n') + 1;
    at += upTo;
    for (const line of buf.toString('utf8', 0, upTo).split('\n').slice(0, -1)) {
      const end = ENDED.exec(line);
      if (end) code = Number(end[1]);
      else deps.log(line);
    }
  };
  const ended = () => code;
  for (let waited = 0; ; waited += POLL_MS) {
    show();
    if (ended() !== null) return ended()!;
    const state = readMoveState(id, deps);
    const pid = state && state.pid !== before ? state.pid : null;
    if (pid === null ? waited >= START_MS : !pidAlive(pid)) {
      // Its last lines may have come since the look.
      show();
      if (ended() !== null) return ended()!;
      deps.log(`✗ the process that carried the move out is gone before its end — ${RESUME} goes on from there`);
      return EXIT_FAILED;
    }
    deps.sleep(POLL_MS);
  }
}
