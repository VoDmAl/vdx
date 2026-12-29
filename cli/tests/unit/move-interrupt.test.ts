import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { checkClaudeTrust, checkMoves, fixClaudeTrust } from '../../src/doctor.ts';
import { runMove } from '../../src/move.ts';
import { runResume, unfinishedMoves } from '../../src/move-resume.ts';
import { EXIT_FAILED, EXIT_MOVED, EXIT_REFUSED, type MoveDeps } from '../../src/move-steps.ts';
import {
  alive,
  base,
  bin,
  config,
  deps,
  ga,
  here,
  json,
  killedAt,
  killSteps,
  logs,
  m3,
  move,
  movesDir,
  notes,
  otherVolume,
  pausedLog,
  processGone,
  projDir,
  session,
  setUp,
  tearDown,
  tool,
  tree,
  write,
} from './two-machines.ts';

// However a move ends — a failed mv, a signal, a reboot — every machine is in the same state, and nothing stays paused
// unsaid (move-finishes-or-rolls-back; infra-hq `take-mv-fail-half-moved`, `take-interrupted-paused-both`).
beforeEach(setUp);
// Two moves and a process of its own in one test: past vitest's limit for the rest on a busy machine.
vi.setConfig({ testTimeout: 120_000 });
afterEach(() => {
  execFileSync('chmod', ['-R', 'u+rwx', base]);
  if (process.platform === 'darwin') execFileSync('chmod', ['-RN', base]);
  tearDown();
});

const both = () => [here, m3];
const said = () => logs.join('\n');
const second = (home: string) => path.join(home, 'AI Projects', 'second');
/** The step the counting begins with: the first pause. */
const PAUSE = (script: string) => script.includes('paused set true');
const PAUSED_ONCE = 'AI Projects true\nAI Projects false\n';
/** The text of a script that runs the `mv` of the first project. */
const isMv = (script: string) => script.includes('say "copied 0"') && script.includes('say "moved 0"');

/** The machine m3 as `deps` of a vdx that runs there: its home, its label; ssh leads here. */
function onM3(): Pick<MoveDeps, 'env' | 'home' | 'sh' | 'ssh'> {
  const d = deps();
  return {
    env: { ...d.env, VDX_HOST: 'm3', CLAUDE_CONFIG_DIR: config(m3) },
    home: m3,
    sh: (script) => d.ssh(['m3', script]),
    ssh: (args) => (args.at(-2) === 'here' ? d.sh(args.at(-1)!) : { status: 255, stdout: '' }),
  };
}

describe('what mv cannot delete refuses the move before anything changes', () => {
  const locked = (home: string) => path.join(projDir(home), 'node_modules');

  it('a folder without write permission on the other machine, whose new place is on another volume', () => {
    otherVolume(m3, 'GA');
    fs.chmodSync(locked(m3), 0o555);
    const before = both().map((h) => tree(h));
    for (const dryRun of [true, false]) {
      logs.length = 0;
      expect(move({}, dryRun)).toBe(EXIT_REFUSED);
      expect(said()).toContain(
        '✗ proj on m3 — mv would stop half-way: no write permission on node_modules — there: chmod',
      );
    }
    expect(both().map((h) => tree(h))).toEqual(before);
    expect(pausedLog(here) + pausedLog(m3)).toBe('');
  });

  it('a rename within a volume takes such a folder along: not refused', () => {
    fs.chmodSync(locked(m3), 0o555);
    expect(move()).toBe(EXIT_MOVED);
    expect(fs.existsSync(path.join(ga(m3), 'node_modules', 'x.js'))).toBe(true);
  });

  it.runIf(process.platform === 'darwin')(
    'an ACL that denies deleting, a uchg flag: each named with its remedy',
    () => {
      otherVolume(m3, 'GA');
      execFileSync('chmod', ['+a', `user:${process.env['USER']} deny delete`, locked(m3)]);
      write(path.join(projDir(m3), 'docs', 'kept file.md'), 'x');
      execFileSync('chflags', ['uchg', path.join(projDir(m3), 'docs', 'kept file.md')]);
      try {
        expect(move({}, true)).toBe(EXIT_REFUSED);
        expect(said()).toContain(`an ACL denies deleting node_modules — there: chmod -N '${locked(m3)}'`);
        expect(said()).toContain('a flag (uchg, schg) keeps docs/kept file.md — there: chflags nouchg');
        expect(fs.existsSync(projDir(here)) && fs.existsSync(projDir(m3))).toBe(true);
      } finally {
        execFileSync('chflags', ['-R', 'nouchg', projDir(m3)]);
      }
    },
  );
});

describe('a failed mv puts the project back on every machine, the one it failed on too', () => {
  /** m3's mv copies, then cannot delete: the folder is locked after the checks. */
  const lockedLate = (lock: () => void, over: Partial<MoveDeps> = {}) => {
    const { ssh } = deps(over);
    return (args: string[]) => {
      if (isMv(args.at(-1)!)) lock();
      return ssh(args);
    };
  };

  it('copied onto the other volume, the old place half deleted: both back, nothing in the new place, nothing paused', () => {
    otherVolume(m3, 'GA');
    write(path.join(projDir(m3), 'z', 'last.txt'), 'deleted before the rest stops it\n');
    const before = both().map((h) => tree(h));
    const locked = path.join(projDir(m3), 'node_modules');
    const ssh = lockedLate(() => fs.chmodSync(locked, 0o555));
    expect(move({ ssh })).toBe(EXIT_FAILED);
    expect(said()).toMatch(
      /✗ proj: mv on m3 failed — copied onto the other volume, but the old place did not go: .*ermission/,
    );
    expect(said()).toContain('  put back on here');
    expect(said()).toContain('  put back on m3');
    expect(said()).toContain('not moved: proj — once that is put right: vdx move');
    expect(fs.statSync(locked).mode & 0o777).toBe(0o555);
    fs.chmodSync(locked, 0o755);
    expect(both().map((h) => ({ ...tree(h), [path.join('AI Projects', 'GA')]: '' }))).toEqual(
      before.map((t) => ({ ...t, [path.join('AI Projects', 'GA')]: '' })),
    );
    for (const home of both()) {
      expect(pausedLog(home)).toBe(PAUSED_ONCE);
      expect(notes(home)).toEqual([]);
    }
  });

  it.runIf(process.platform === 'darwin')('the same with an ACL «deny delete», which the copy takes along', () => {
    otherVolume(m3, 'GA');
    const locked = path.join(projDir(m3), 'node_modules');
    const ssh = lockedLate(() => execFileSync('chmod', ['+a', `user:${process.env['USER']} deny delete`, locked]));
    const before = tree(m3);
    expect(move({ ssh })).toBe(EXIT_FAILED);
    expect(said()).toContain('  put back on m3');
    expect(tree(m3)).toEqual({ ...before, [path.join('AI Projects', 'GA')]: 'folder 755' });
    for (const home of both()) expect(pausedLog(home)).toBe(PAUSED_ONCE);
  });

  it.each([
    ['a new file', 'late.txt'],
    ['a file the copy has', 'x.js'],
  ])('%s written in the old place while it was deleted stays beside it, named', (_, name) => {
    otherVolume(m3, 'GA');
    const dir = path.join(projDir(m3), 'node_modules');
    tool(
      m3,
      'rm',
      `#!/bin/sh\nfor p; do :; done\n[ "$p" = "${projDir(m3)}" ] && echo late > "${dir}/${name}" && chmod 555 "${dir}"\nexec /bin/rm "$@"\n`,
    );
    expect(move()).toBe(EXIT_FAILED);
    const left = path.join(m3, 'AI Projects', '.proj.vdx-left');
    expect(said()).toContain(`⚠ m3: files written there meanwhile stay in ${left}`);
    expect(fs.readFileSync(path.join(left, 'node_modules', name), 'utf8')).toBe('late\n');
    expect(fs.existsSync(path.join(projDir(m3), 'README.md'))).toBe(true);
  });

  it('a file written in the old place after it was copied: nothing is deleted, the copy goes, the file stays', () => {
    otherVolume(m3, 'GA');
    const readme = path.join(projDir(m3), 'README.md');
    // The script looks for such files between the copy and the deletion.
    tool(
      m3,
      'find',
      `#!/bin/sh\ncase " $* " in (*" -newercm "*) echo later > '${readme}';; esac\nexec /usr/bin/find "$@"\n`,
    );
    const before = both().map((h) => tree(h));
    expect(move()).toBe(EXIT_FAILED);
    expect(said()).toContain(
      `✗ proj: mv on m3 failed — files were written in the old place after they were copied: ${readme}`,
    );
    const GA = path.join('AI Projects', 'GA');
    const rel = path.relative(m3, readme);
    expect({ ...tree(here), [GA]: '' }).toEqual({ ...before[0], [GA]: '' });
    expect({ ...tree(m3), [GA]: '' }).toEqual({ ...before[1], [GA]: '', [rel]: 'later\n' });
    for (const home of both()) expect(pausedLog(home)).toBe(PAUSED_ONCE);
  });

  it('the projects before it stay moved, the ones after it have not begun', () => {
    otherVolume(m3, 'GA');
    const third = (home: string) => path.join(home, 'AI Projects', 'third');
    for (const home of both())
      for (const p of [second(home), third(home)]) write(path.join(p, 'README.md'), 'another\n');
    const ssh = lockedLate(() => fs.chmodSync(path.join(projDir(m3), 'node_modules'), 0o555));
    const sources = [second(here), projDir(here), third(here)];
    const run = (over: Partial<MoveDeps>) =>
      runMove({ sources, folder: path.join(here, 'AI Projects', 'GA'), dryRun: false }, deps(over));
    expect(run({ ssh })).toBe(EXIT_FAILED);
    expect(said()).toContain('not moved: proj, third — once that is put right: vdx move');
    for (const home of both()) {
      expect(fs.readdirSync(path.join(home, 'AI Projects')).sort()).toEqual(['GA', 'proj', 'third']);
      expect(fs.readdirSync(path.join(home, 'AI Projects', 'GA'))).toEqual(['second']);
      expect(pausedLog(home)).toBe(PAUSED_ONCE);
    }
  });

  it('a machine lost in its mv: its folders stay paused and that is said; --resume puts it back and resumes them', () => {
    otherVolume(m3, 'GA');
    const { ssh } = deps();
    const before = both().map((h) => tree(h));
    let lost = false;
    expect(
      move({
        ssh: (args) => {
          if (lost) return { status: 255, stdout: '' };
          if (!isMv(args.at(-1)!)) return ssh(args);
          // Its mv runs on there; the answer does not come.
          ssh(args);
          lost = true;
          return { status: 255, stdout: '' };
        },
      }),
    ).toBe(EXIT_FAILED);
    expect(said()).toContain('✗ proj: mv on m3 failed — no answer');
    expect(said()).toContain('  put back on here');
    expect(said()).toContain('⏸ not finished: AI Projects on m3 stay paused — vdx take --resume goes on from here');
    expect(pausedLog(here)).toBe(PAUSED_ONCE);
    expect(pausedLog(m3)).toBe('AI Projects true\n');
    processGone();
    // Both machines know: there the pause, here what is half-way.
    const at = (d: Parameters<typeof unfinishedMoves>[0]) => checkMoves(() => unfinishedMoves(d));
    expect(at(onM3())?.message).toMatch(
      /⏸ AI Projects paused by an interrupted move of proj, since .*, started on here/,
    );
    expect(at(onM3())?.remedy).toBe('ssh here vdx take --resume');
    expect(at(deps())?.status).toBe('warning');
    expect(at(deps())?.remedy).toBe('vdx take --resume');
    // Another move waits for it.
    logs.length = 0;
    expect(move()).toBe(EXIT_REFUSED);
    expect(said()).toContain(
      '✗ a vdx move started on here has not ended, here and m3 wait for it — on here: vdx take --resume',
    );

    logs.length = 0;
    expect(runResume({ dryRun: false }, deps())).toBe(EXIT_FAILED);
    expect(said()).toContain('half-way, to be put back');
    expect(said()).toContain('  put back on m3');
    expect(pausedLog(m3)).toBe(PAUSED_ONCE);
    const ga = path.join('AI Projects', 'GA');
    expect(both().map((h) => ({ ...tree(h), [ga]: '' }))).toEqual(before.map((t) => ({ ...t, [ga]: '' })));
    for (const home of both()) expect(notes(home)).toEqual([]);
    expect(at(deps())).toBe(null);
  });
});

describe('an interrupted move: --resume ends as the whole one does', () => {
  const two = (over: Partial<MoveDeps> = {}) =>
    runMove(
      { sources: [projDir(here), second(here)], folder: path.join(here, 'AI Projects', 'GA'), dryRun: false },
      deps(over),
    );
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });

  /** `proj` is a repository on both machines, `second` its worktree; both trusted on both. */
  beforeEach(() => {
    otherVolume(m3, 'GA');
    git(projDir(m3), 'init', '-q');
    git(projDir(m3), 'add', 'README.md');
    git(projDir(m3), 'commit', '-q', '-m', 'init');
    for (const home of both()) {
      git(projDir(home), 'worktree', 'add', '-q', '-b', 'side', second(home));
      const projects = Object.fromEntries([projDir, second].map((p) => [p(home), { hasTrustDialogAccepted: true }]));
      write(path.join(config(home), '.claude.json'), JSON.stringify({ projects }));
    }
  });

  /** Both moved on both machines, whole, with what goes by their path; nothing paused, nothing left of the move. */
  const moved = () => {
    for (const home of both()) {
      for (const [p, name] of [
        [projDir(home), 'proj'],
        [second(home), 'second'],
      ] as const) {
        const to = path.join(home, 'AI Projects', 'GA', name);
        expect(fs.existsSync(p), `${p} is gone`).toBe(false);
        expect(fs.readFileSync(path.join(to, 'README.md'), 'utf8')).toBe('proj\n');
        const trusted = json(path.join(config(home), '.claude.json'))['projects'] as Record<string, object>;
        expect(trusted[to], `${to} trusted`).toMatchObject({ hasTrustDialogAccepted: true });
      }
      expect(git(path.join(home, 'AI Projects', 'GA', 'second'), 'rev-parse', '--abbrev-ref', 'HEAD').toString()).toBe(
        'side\n',
      );
      expect(fs.readdirSync(path.join(home, 'AI Projects')).sort()).toEqual(['GA']);
      expect(fs.readdirSync(path.join(home, 'AI Projects', 'GA')).sort()).toEqual(['proj', 'second']);
      expect(pausedLog(home).trim().split('\n').at(-1)).toBe('AI Projects false');
      expect(notes(home)).toEqual([]);
    }
    expect(fs.readFileSync(path.join(base, 'hook.txt'), 'utf8')).toContain('second');
    expect(json(path.join(ga(here), '.claude', 'settings.json'))['autoMemoryDirectory']).toBe(
      `${ga(here)}/.claude/memory/`,
    );
  };

  it('the whole one', () => {
    expect(two()).toBe(EXIT_MOVED);
    moved();
  });

  // A pause, the rename here, the copy there, the second project, the links, the trust, the resume, the last steps.
  it.each(
    killSteps([
      [2, true],
      [3, false],
      [4, true],
      [6, true],
      [8, true],
      [11, false],
      [16, true],
    ]),
  )('killed at step %i of the pause and the move, made: %s', (n, made) => {
    const { over, steps: ran } = killedAt(n, made, PAUSE);
    let killed = false;
    try {
      two(over);
    } catch (e) {
      expect(String(e)).toContain('killed');
      killed = true;
      processGone();
    }
    if (!killed) return void expect(ran()).toBeLessThan(n);
    expect(notes(here)).toHaveLength(1);
    logs.length = 0;
    expect(runResume({ dryRun: false }, deps()), said()).toBe(EXIT_MOVED);
    expect(said()).toContain('interrupted: ');
    moved();
  });

  // The links of --leave-link: killed before, between and after the two of the first project, --resume makes the rest,
  // and the project it had not begun gets its own.
  it.each(
    killSteps([
      [5, false],
      [5, true],
      [6, false],
      [6, true],
      [7, true],
    ]),
  )('--leave-link, killed at step %i of the pause and the move, made: %s', (n, made) => {
    const { over } = killedAt(n, made, PAUSE);
    const folder = path.join(here, 'AI Projects', 'GA');
    const sources = [projDir(here), second(here)];
    expect(() => runMove({ sources, folder, leaveLink: true, dryRun: false }, deps(over))).toThrow('killed');
    processGone();
    logs.length = 0;
    expect(runResume({ dryRun: false }, deps()), said()).toBe(EXIT_MOVED);
    for (const home of both())
      for (const [p, name] of [
        [projDir(home), 'proj'],
        [second(home), 'second'],
      ] as const) {
        expect(fs.readlinkSync(p)).toBe(`GA/${name}`);
        expect(fs.readFileSync(path.join(p, 'README.md'), 'utf8')).toBe('proj\n');
        expect(pausedLog(home).trim().split('\n').at(-1)).toBe('AI Projects false');
        expect(notes(home)).toEqual([]);
      }
  });

  it('a session in the old place where the mv has not run: --resume names it and does nothing', () => {
    const { over } = killedAt(4, false, PAUSE);
    expect(() => two(over)).toThrow('killed');
    processGone();
    const before = both().map((h) => tree(h));
    const pid = session(m3, 'idle');
    expect(runResume({ dryRun: false }, deps())).toBe(EXIT_REFUSED);
    expect(said()).toMatch(/✗ a session works in ~\/AI Projects\/proj: pid \d+ on m3/);
    expect(alive(pid)).toBe(true);
    expect(both().map((h) => tree(h))).toEqual(before);
    expect(runResume({ dryRun: true }, deps())).toBe(EXIT_MOVED);
    expect(said()).toContain('proj under way; second not begun');
    expect(said()).toContain('dry run: nothing done');
  });

  it('nothing to go on with', () => {
    expect(runResume({ dryRun: false }, deps())).toBe(EXIT_MOVED);
    expect(said()).toContain('no interrupted move on this machine');
  });

  // The command itself, as a process: what a closed terminal, `/clear` in a session and a reboot do to it.
  describe('the process', () => {
    const CLI = path.resolve(__dirname, '..', '..', 'bin', 'vdx.cjs');
    const env = (home = here) => ({
      ...process.env,
      HOME: home,
      PATH: `${bin(home)}:${process.env['PATH']}`,
      CLAUDE_CONFIG_DIR: config(home),
      VDX_ENVIRONMENT: path.join(base, 'env.yaml'),
      VDX_HOST: home === here ? 'here' : 'm3',
      XDG_STATE_HOME: '',
    });
    const hold = () => path.join(base, 'hold');
    const held = () => path.join(base, 'held');
    const until = (what: string, done: () => boolean) => {
      for (let i = 0; i < 600; i++) {
        if (done()) return;
        execFileSync('sleep', ['0.1']);
      }
      throw new Error(`no ${what} in a minute`);
    };
    const state = () =>
      JSON.parse(fs.readFileSync(path.join(movesDir(here), notes(here)[0]!), 'utf8')) as { pid: number };

    /** ssh to m3, and an `mv` here that waits while `hold` is there. */
    beforeEach(() => {
      tool(
        here,
        'ssh',
        `#!/bin/sh\nfor last; do :; done\ncase " $* " in (*" m3 "*) ;; (*) exit 255;; esac\nexport HOME='${m3}' CLAUDE_CONFIG_DIR='${config(m3)}' PATH='${bin(m3)}':"$PATH"\nexec sh -c "$last"\n`,
      );
      tool(
        here,
        'mv',
        `#!/bin/sh\n[ -e '${hold()}' ] && : > '${held()}'\nwhile [ -e '${hold()}' ]; do sleep 0.1; done\nexec /bin/mv "$@"\n`,
      );
      write(hold(), '');
    });

    /** `vdx move` of both, up to the first `mv`. */
    const begin = () => {
      const child = spawn(
        process.execPath,
        [CLI, 'move', projDir(here), second(here), path.join(here, 'AI Projects', 'GA')],
        { env: env(), stdio: 'ignore' },
      );
      until('mv', () => fs.existsSync(held()));
      return child;
    };

    it('SIGHUP to it and to the one it started, in the mv of the first: both projects move, as without it', () => {
      const child = begin();
      const { pid } = state();
      expect(pid).not.toBe(child.pid);
      process.kill(child.pid!, 'SIGHUP');
      for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT'] as const) process.kill(pid, signal);
      fs.rmSync(hold());
      until('end of the move', () => notes(here).length === 0);
      moved();
    });

    it('killed in the mv of the first: doctor names it on both machines, --resume ends it', () => {
      const child = begin();
      const { pid } = state();
      const below = execFileSync('sh', ['-c', `pgrep -P ${pid} || true`], { encoding: 'utf8' })
        .split('\n')
        .filter(Boolean);
      for (const p of [child.pid!, pid, ...below.map(Number)]) process.kill(p, 'SIGKILL');
      until('its death', () => !alive(pid));
      fs.rmSync(hold());
      const vdx = (home: string, ...args: string[]) =>
        spawnSync(process.execPath, [CLI, ...args], { env: env(home), encoding: 'utf8', cwd: base });
      // The held mv may outlive its shell, and end: either way the first is not finished.
      const check = vdx(here, 'doctor', '--check').stdout;
      expect(check).toContain('⏸ AI Projects paused by an interrupted move of proj, second, since ');
      expect(check).toContain('`vdx take --resume`');
      const resumed = vdx(here, 'take', '--resume');
      expect(resumed.stderr).toContain('from here it goes on by itself');
      expect(resumed.status, resumed.stderr).toBe(EXIT_MOVED);
      moved();
      expect(vdx(here, 'doctor', '--check').stdout).not.toContain('⏸');
    });
  });
});

describe("Claude Code's trust goes along on every machine", () => {
  const projects = (home: string) =>
    json(path.join(config(home), '.claude.json'))['projects'] as Record<string, Record<string, unknown>>;

  it('where the old place was trusted the new one is, with its record; where it was not it stays untrusted', () => {
    write(
      path.join(config(m3), '.claude.json'),
      JSON.stringify({ projects: { [projDir(m3)]: { hasTrustDialogAccepted: true, allowedTools: ['Read'] } } }),
    );
    write(path.join(config(here), '.claude.json'), JSON.stringify({ projects: { [projDir(here)]: {} } }));
    expect(move()).toBe(EXIT_MOVED);
    expect(projects(m3)[ga(m3)]).toEqual({ hasTrustDialogAccepted: true, allowedTools: ['Read'] });
    expect(projects(here)[ga(here)]).toBeUndefined();
    expect(said()).toContain('✓ proj: Claude Code trusts the new folder, as it did the old one, on m3');
  });

  it('a record that a running Claude Code wrote over meanwhile is written again at the end', () => {
    const before = JSON.stringify({ projects: { [projDir(m3)]: { hasTrustDialogAccepted: true } } });
    write(path.join(config(m3), '.claude.json'), before);
    const { ssh } = deps();
    expect(
      move({
        ssh: (args) => {
          const ran = ssh(args);
          if (args.at(-1)!.includes('paused set false')) write(path.join(config(m3), '.claude.json'), before);
          return ran;
        },
      }),
    ).toBe(EXIT_MOVED);
    expect(projects(m3)[ga(m3)]).toEqual({ hasTrustDialogAccepted: true });
  });

  it('vdx doctor --fix carries it on a machine whose new place has none: the old place noted there was trusted', () => {
    const before = { projects: { [projDir(m3)]: { hasTrustDialogAccepted: true } } };
    write(path.join(config(m3), '.claude.json'), JSON.stringify(before));
    expect(move()).toBe(EXIT_MOVED);
    write(path.join(config(m3), '.claude.json'), JSON.stringify(before));
    const { env, home } = onM3();
    const check = () => checkClaudeTrust({ projectRoot: ga(m3) }, {}, { env, home });
    expect(check()?.message).toBe(`Claude Code trusts ${projDir(m3)}, where the project was, and not this folder`);
    expect(fixClaudeTrust(ga(m3), { env, home })).toEqual([`Claude Code trusts this folder, as it did ${projDir(m3)}`]);
    expect(projects(m3)[ga(m3)]).toEqual({ hasTrustDialogAccepted: true });
    expect(check()).toBe(null);
    // Never trusted in the old place: the window is the person's to answer.
    write(path.join(config(m3), '.claude.json'), JSON.stringify({ projects: { [projDir(m3)]: {} } }));
    expect(check()).toBe(null);
    expect(fixClaudeTrust(ga(m3), { env, home })).toEqual([]);
  });
});
