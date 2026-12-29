import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseEnvironment, shellQuote } from '../../src/ai.ts';
import { projectDirName } from '../../src/conversations.ts';
import { runMove } from '../../src/move.ts';
import {
  EXIT_FAILED,
  EXIT_MOVED,
  EXIT_REFUSED,
  EXIT_USAGE,
  type MoveDeps,
  zoxideScript,
} from '../../src/move-steps.ts';
import { ownOf } from '../../src/own.ts';
import { deskLinkNotes, runShelve, runTake } from '../../src/shelf.ts';
import { runResume } from '../../src/move-resume.ts';
import {
  alive,
  base,
  bin,
  caughtUp,
  config,
  CONVERSATION,
  deps,
  ga,
  git,
  here,
  ID,
  json,
  killedAt,
  killSteps,
  logs,
  m3,
  move,
  notes,
  pausedLog,
  processGone,
  projDir,
  restarts,
  scansLog,
  session,
  setSync,
  setUp,
  syncedFolder,
  tearDown,
  tool,
  write,
} from './two-machines.ts';

beforeEach(setUp);
afterEach(tearDown);

describe('vdx move', () => {
  it('--dry-run names what moves, where the folder is and the sessions found — and moves nothing', () => {
    session(here, 'idle');
    expect(move({}, true)).toBe(EXIT_MOVED);
    const out = logs.join('\n');
    expect(out).toContain('proj: ~/AI Projects/proj → ~/AI Projects/GA/proj');
    expect(out).toContain('folder on: here, m3');
    expect(out).toMatch(/session: pid \d+ on here \(idle, conversation 11111111\)/);
    expect(out).toContain('then: recorder (move.after)');
    expect(out).toContain('Syncthing: within AI Projects');
    expect(out).toContain('paused while it moves: AI Projects on here; AI Projects on m3');
    expect(out).toContain('vodmal-nas-nyc (outside the profile) — rebuilds it from the blocks it has');
    expect(fs.existsSync(projDir(here))).toBe(true);
    expect(fs.existsSync(projDir(m3))).toBe(true);
    expect(pausedLog(here) + pausedLog(m3)).toBe('');
  });

  it('moves the folder on both machines and takes along conversations, trust, memory path; runs move.after', () => {
    const from = projDir(here);
    const to = ga(here);
    expect(move()).toBe(EXIT_MOVED);
    for (const home of [here, m3]) {
      expect(fs.existsSync(projDir(home))).toBe(false);
      // What Syncthing would not carry moved with the folder on each machine.
      expect(fs.existsSync(path.join(ga(home), 'node_modules', 'x.js'))).toBe(true);
    }
    expect(fs.existsSync(path.join(config(here), 'projects', projectDirName(to), `${CONVERSATION}.jsonl`))).toBe(true);
    expect(fs.existsSync(path.join(config(here), 'projects', projectDirName(from)))).toBe(false);
    const projects = json(path.join(config(here), '.claude.json'))['projects'] as Record<string, unknown>;
    expect(projects[to]).toEqual({ hasTrustDialogAccepted: true, allowedTools: ['Bash(ls)'] });
    expect(json(path.join(to, '.claude', 'settings.json'))['autoMemoryDirectory']).toBe(`${to}/.claude/memory/`);
    expect(fs.readFileSync(path.join(base, 'hook.txt'), 'utf8').trim()).toBe(`${from}|${to}`);
    const out = logs.join('\n');
    expect(out).toContain('✓ proj: ~/AI Projects/proj → ~/AI Projects/GA/proj on here, m3');
    expect(out).toContain('Claude Code trusts the new folder, as it did the old one');
    expect(out).toContain('commit .claude/settings.json with the project');
    expect(out).toContain('✓ recorder (move.after)');
    // The folder paused on both machines for both mv, and resumed (DL #19).
    for (const home of [here, m3]) expect(pausedLog(home)).toBe('AI Projects true\nAI Projects false\n');
    expect(out.indexOf('⏸ AI Projects paused on m3')).toBeLessThan(out.indexOf('✓ proj:'));
    expect(out.indexOf('▶ AI Projects resumed on m3')).toBeGreaterThan(out.indexOf('✓ proj:'));
  });

  it('an idle session is closed after the yes and started again in the new place, same conversation', () => {
    const pid = session(m3, 'idle');
    expect(move()).toBe(EXIT_MOVED);
    expect(alive(pid)).toBe(false);
    expect(restarts).toEqual([{ host: 'm3', path: ga(here), conversation: CONVERSATION, focused: false, hq: false }]);
  });

  it('a session in a turn, or waiting for an answer, refuses the move: nothing closed, nothing moved', () => {
    const busy = session(here, 'busy');
    const waiting = session(m3, 'waiting');
    expect(move()).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toMatch(/not idle: pid \d+ on here \(busy/);
    expect(logs.join('\n')).toMatch(/not idle: pid \d+ on m3 \(waiting/);
    expect(alive(busy) && alive(waiting)).toBe(true);
    expect(fs.existsSync(projDir(here)) && fs.existsSync(projDir(m3))).toBe(true);
  });

  it('an idle session without a terminal, or a no, refuses the move', () => {
    session(here, 'idle');
    expect(move({ interactive: false })).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain('run vdx move in a terminal');
    expect(move({ ask: () => 'n' })).toBe(EXIT_REFUSED);
    expect(fs.existsSync(projDir(here))).toBe(true);
  });

  it('the new place taken on another machine refuses the move', () => {
    write(path.join(ga(m3), 'x'), 'x');
    expect(move()).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain('~/AI Projects/GA/proj is taken on m3');
    expect(fs.existsSync(projDir(here))).toBe(true);
  });

  it('another machine that does not answer refuses the move', () => {
    expect(move({ ssh: () => ({ status: 255, stdout: '' }) })).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain('m3 does not answer over ssh');
    expect(fs.existsSync(projDir(here))).toBe(true);
  });

  it('Syncthing: changes on the way are waited for', () => {
    caughtUp(m3, 1);
    expect(move({ sleep: () => caughtUp(m3, 0) })).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain('Syncthing on m3 has changes on the way — waiting');
  });

  it('Syncthing scans the whole folder: said before the path waits behind that scan', () => {
    fs.writeFileSync(path.join(bin(m3), 'settle.json'), JSON.stringify({ state: 'scanning' }));
    expect(move()).toBe(EXIT_MOVED);
    const out = logs.join('\n');
    expect(out).toContain('… Syncthing on m3 is scanning the whole folder of ~/AI Projects/proj; its turn comes after');
    expect(out).not.toContain('Syncthing on here is scanning');
    expect(out).toContain('✓ Syncthing on here, m3: ~/AI Projects/proj — one version on each');
  });

  it('Syncthing: the copies settle before the pause — each machine scans the old place, the other index is waited for', () => {
    fs.writeFileSync(path.join(bin(m3), 'settle.json'), JSON.stringify({ lag: 3 }));
    expect(move()).toBe(EXIT_MOVED);
    const out = logs.join('\n');
    expect(out).toContain('… Syncthing on here, m3: ~/AI Projects/proj — m3 has not yet what here announced; waiting');
    expect(out).toContain('✓ Syncthing on here, m3: ~/AI Projects/proj — one version on each');
    expect(out.indexOf('one version on each')).toBeLessThan(out.indexOf('⏸ AI Projects paused'));
    for (const home of [here, m3])
      expect(fs.readFileSync(path.join(bin(home), 'scans.log'), 'utf8')).toContain('AI Projects|proj\n');
    // The API's key goes to curl through stdin, not on its command line.
    expect(fs.readFileSync(path.join(bin(here), 'curl-stdin.log'), 'utf8')).toContain('X-API-Key: test-key');
  });

  it('Syncthing that does not settle, or cannot be asked, refuses the move before a session is closed', () => {
    fs.writeFileSync(path.join(bin(m3), 'settle.json'), JSON.stringify({ need: ['proj/README.md'], needPolls: 1000 }));
    const pid = session(here, 'idle');
    expect(move({ settleWaitMs: 0 })).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain(
      '✗ Syncthing has not settled the folder(s) to move: 1 file(s) on the way to m3, proj/README.md among them',
    );
    expect(alive(pid)).toBe(true);
    expect(fs.existsSync(projDir(here)) && fs.existsSync(projDir(m3))).toBe(true);
    expect(pausedLog(here) + pausedLog(m3)).toBe('');
    logs.length = 0;
    fs.writeFileSync(path.join(bin(m3), 'settle.json'), '{}');
    fs.writeFileSync(path.join(bin(m3), 'no-api'), '');
    expect(move()).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain('Syncthing on m3 cannot be asked: syncthing cli does not answer');
    expect(fs.existsSync(projDir(here))).toBe(true);
  });

  it('Syncthing: "cannot tell" refuses the move', () => {
    caughtUp(m3, 3);
    expect(move()).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain('proj on m3: Syncthing cannot tell');
  });

  it('outside Syncthing on both machines: each moves its own copy, nothing pauses', () => {
    syncedFolder(here, null);
    syncedFolder(m3, null);
    expect(move()).toBe(EXIT_MOVED);
    const out = logs.join('\n');
    expect(out).toContain('Syncthing: not in Syncthing');
    expect(out).toContain('✓ proj: ~/AI Projects/proj → ~/AI Projects/GA/proj on here, m3');
    expect(out).toContain(`on m3: its copy's memory path — vdx doctor --fix ${shellQuote(ga(m3))}`);
    expect(pausedLog(here) + pausedLog(m3)).toBe('');
  });

  it('into Syncthing with a copy on each machine: one goes, picked at the terminal; the other stays', () => {
    // Only the new folder is synced: the old copies are each machine's own.
    syncedFolder(here, path.join(here, 'AI Projects', 'GA'));
    syncedFolder(m3, path.join(m3, 'AI Projects', 'GA'));
    git(projDir(m3), 'init', '-q');
    expect(move({ interactive: false })).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain('which copy goes is asked in a terminal');
    logs.length = 0;
    const asked: string[] = [];
    expect(move({ ask: (q) => (asked.push(q), q.startsWith('Which copy') ? '2' : '') })).toBe(EXIT_MOVED);
    expect(asked[0]).toBe('Which copy of proj goes? [1]: ');
    const out = logs.join('\n');
    expect(out).toMatch(/1\) here — its own, commit [0-9a-f]+, \d+ uncommitted, last commit .*← where you are/);
    expect(out).toContain('2) m3 — its own, no commit, ');
    expect(out).toContain('Syncthing: into GA');
    // m3's copy went; here keeps its own and gets the project through Syncthing.
    expect(fs.existsSync(ga(m3)) && !fs.existsSync(projDir(m3))).toBe(true);
    expect(fs.existsSync(projDir(here)) && !fs.existsSync(ga(here))).toBe(true);
    expect(out).toContain(
      `here keeps its own copy in ${projDir(here)}; once the project has come there through Syncthing, remove it`,
    );
    expect(pausedLog(m3)).toBe('GA true\nGA false\n');
  });

  it('out of Syncthing: a peer outside the profile would lose the project — a yes first', () => {
    const outside = path.join(here, 'Outside');
    const run = (over: Partial<MoveDeps> = {}) =>
      runMove({ sources: [projDir(here)], folder: outside, dryRun: false }, deps(over));
    expect(run()).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain('Syncthing: out of AI Projects');
    expect(logs.join('\n')).toContain('vodmal-nas-nyc (outside the profile) — Syncthing deletes the project there');
    expect(fs.existsSync(projDir(here))).toBe(true);
    expect(run({ interactive: false })).toBe(EXIT_REFUSED);
    logs.length = 0;
    expect(run({ ask: (q) => (q.includes('deletes the project') ? 'y' : '') })).toBe(EXIT_MOVED);
    for (const home of [here, m3]) {
      expect(fs.existsSync(path.join(home, 'Outside', 'proj', 'node_modules', 'x.js'))).toBe(true);
      expect(pausedLog(home)).toBe('AI Projects true\nAI Projects false\n');
    }
  });

  it('a folder on a network disk is one copy: moved once, from the machine you are at', () => {
    syncedFolder(here, null);
    syncedFolder(m3, null);
    for (const home of [here, m3])
      tool(
        home,
        'df',
        '#!/bin/sh\necho "Filesystem 512-blocks Used Available Capacity Mounted on"\necho "//vdm@nas/share 1 1 1 1% /Volumes/share"\n',
      );
    expect(move()).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain('✓ proj: ~/AI Projects/proj → ~/AI Projects/GA/proj on here\n');
    expect(fs.existsSync(projDir(m3))).toBe(true);
  });

  it('a container that mounts the project refuses the move; a process working in it is named', () => {
    write(path.join(bin(m3), 'containers'), `c1\t/db\t${path.join(projDir(m3), 'data')}\n`);
    write(
      path.join(bin(here), 'lsof.txt'),
      `p4242\nR1\ncnode\nfcwd\nn${projDir(here)}/web\np4243\nR1\nc-zsh\nfcwd\nn${projDir(here)}\np4244\nR1\nczsh\nfcwd\nn${projDir(here)}\n`,
    );
    expect(move()).toBe(EXIT_REFUSED);
    const out = logs.join('\n');
    expect(out).toContain(`container db on m3 mounts ${path.join(projDir(m3), 'data')} — stop it first`);
    expect(out).toContain('working in it on here: node 4242, zsh ×2 — they go on in the new place');
  });

  it('a folder that cannot be paused, or no syncthing command, moves nothing', () => {
    fs.writeFileSync(path.join(bin(m3), 'syncthing-fails'), '');
    expect(move()).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain(
      'proj on m3: no syncthing command there — AI Projects cannot be paused while it moves',
    );
    fs.rmSync(path.join(bin(m3), 'syncthing-fails'));
    // It answers its id, but the pause does not take: what was paused is resumed.
    fs.writeFileSync(path.join(bin(m3), 'pause-fails'), '');
    logs.length = 0;
    expect(move()).toBe(EXIT_FAILED);
    expect(logs.join('\n')).toContain('✗ could not pause AI Projects on m3');
    expect(pausedLog(here)).toBe('AI Projects true\nAI Projects false\n');
    expect(fs.existsSync(projDir(here)) && fs.existsSync(projDir(m3))).toBe(true);
  });

  it('a failed mv on another machine puts this one back and starts the sessions in the old place', () => {
    // A file where m3's new folder should be: its mkdir -p fails.
    write(path.join(m3, 'AI Projects', 'GA'), 'not a folder');
    session(here, 'idle');
    expect(move()).toBe(EXIT_FAILED);
    expect(fs.existsSync(projDir(here))).toBe(true);
    expect(fs.existsSync(ga(here))).toBe(false);
    expect(logs.join('\n')).toContain('put back on here');
    expect(restarts).toEqual([
      { host: null, path: projDir(here), conversation: CONVERSATION, focused: false, hq: false },
    ]);
    for (const home of [here, m3]) expect(pausedLog(home)).toBe('AI Projects true\nAI Projects false\n');
  });

  // git keeps a worktree's links as absolute paths, both ways (limeflow and its seven, 2026-11-14).
  describe('a repository with a worktree', () => {
    const wt = (home: string) => path.join(home, 'AI Projects', 'proj-wt');
    const head = (dir: string) => git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').toString().trim();
    beforeEach(() => {
      git(projDir(m3), 'init', '-q');
      git(projDir(m3), 'add', 'README.md');
      git(projDir(m3), 'commit', '-q', '-m', 'init');
      for (const h of [here, m3]) git(projDir(h), 'worktree', 'add', '-q', '-b', 'side', wt(h));
    });

    it('both moved: the plan names the link, and git worktree repair keeps it on both machines', () => {
      const run = (dryRun: boolean) =>
        runMove({ sources: [projDir(here), wt(here)], folder: path.join(here, 'AI Projects', 'GA'), dryRun }, deps());
      expect(run(true)).toBe(EXIT_MOVED);
      expect(logs.join('\n')).toContain(
        'worktrees: proj-wt — git keeps them by absolute paths; after the mv: git worktree repair',
      );
      expect(logs.join('\n')).toContain('a worktree of ~/AI Projects/proj — its link is repaired after the mv');
      logs.length = 0;
      expect(run(false)).toBe(EXIT_MOVED);
      expect(logs.join('\n')).toContain('✓ worktrees of proj: links repaired on here, m3');
      for (const h of [here, m3]) {
        const moved = path.join(h, 'AI Projects', 'GA', 'proj-wt');
        expect(head(moved)).toBe('side');
        expect(git(ga(h), 'worktree', 'list', '--porcelain').toString()).toContain(`worktree ${moved}\n`);
      }
    });

    it('the main moved alone: the worktree where it was finds it again', () => {
      expect(move()).toBe(EXIT_MOVED);
      expect(logs.join('\n')).toContain('✓ worktrees of proj: links repaired on here, m3');
      for (const h of [here, m3]) {
        expect(head(wt(h))).toBe('side');
        expect(git(ga(h), 'worktree', 'list', '--porcelain').toString()).toContain(`worktree ${wt(h)}\n`);
      }
    });
  });

  it('a folder inside the project, or one already there, is a usage error', () => {
    expect(
      runMove({ sources: [path.join(projDir(here), '.claude')], folder: path.join(here, 'x'), dryRun: false }, deps()),
    ).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain("name the project's own folder");
    expect(runMove({ sources: [projDir(here)], folder: path.join(here, 'AI Projects'), dryRun: false }, deps())).toBe(
      EXIT_USAGE,
    );
  });
});

// vdx take / vdx shelve (claude-memory-in-project DL #26–#28): each machine's desk and shelf under its own
// ~/Working, three Syncthing folders on each; the project's origin is on example.com.
// Each command runs on two fake machines through shells, with up to four Syncthing settles since 0.83.1: a test of
// two commands went past 20 s on a loaded station (load 14, 2026-12-06).
describe('vdx take and vdx shelve', { timeout: 60_000 }, () => {
  const desk = (home: string) => path.join(home, 'Working', 'desk');
  const shelf = (home: string) => path.join(home, 'Working', 'repos');
  const onShelf = (home: string) => path.join(shelf(home), 'example.com', 'grp', 'proj');
  const ORIGIN = 'git@example.com:grp/proj.git';
  const take = (input: { sources?: string[]; group?: string } = {}, over: Partial<MoveDeps> = {}, dryRun = false) =>
    runTake({ sources: [projDir(here)], group: 'GA', dryRun, ...input }, deps(over));
  const shelve = (sources: string[], dryRun = false) => runShelve({ sources, dryRun }, deps());
  /** A clone of the project's server on both shelves, its origin the project's. */
  const secondClone = () => {
    const server = path.join(base, 'server.git');
    execFileSync('git', ['clone', '-q', '--bare', projDir(here), server]);
    execFileSync('git', ['clone', '-q', server, onShelf(here)]);
    git(onShelf(here), 'remote', 'set-url', 'origin', ORIGIN);
    fs.cpSync(onShelf(here), onShelf(m3), { recursive: true });
  };

  beforeEach(() => {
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
  });

  it('take: onto the desk group on every machine, the same relative link on every shelf, the shelf paused too', () => {
    expect(take()).toBe(EXIT_MOVED);
    for (const home of [here, m3]) {
      expect(fs.existsSync(projDir(home))).toBe(false);
      expect(fs.existsSync(path.join(desk(home), 'GA', 'proj', 'README.md'))).toBe(true);
      expect(fs.readlinkSync(onShelf(home))).toBe('../../../desk/GA/proj');
      expect(fs.existsSync(path.join(onShelf(home), 'README.md'))).toBe(true);
      expect(pausedLog(home)).toContain('repos true');
      expect(pausedLog(home)).toContain('repos false');
    }
    const out = logs.join('\n');
    expect(out).toContain('vdx take — 1 project(s) → ~/Working/desk/GA/');
    expect(out).toContain('shelf: link ~/Working/repos/example.com/grp/proj → ../../../desk/GA/proj, on here, m3');
    expect(out).toContain('✓ proj: link ~/Working/repos/example.com/grp/proj → ../../../desk/GA/proj on here, m3');
  });

  it('take --dry-run: the plan with the link, nothing made', () => {
    expect(take({}, {}, true)).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain('dry run: nothing moved');
    for (const home of [here, m3]) {
      expect(fs.existsSync(projDir(home))).toBe(true);
      expect(fs.existsSync(onShelf(home))).toBe(false);
    }
  });

  it('take: a second clone with nothing of its own gives its place to the link on every machine', () => {
    secondClone();
    expect(take()).toBe(EXIT_MOVED);
    for (const home of [here, m3]) {
      expect(fs.lstatSync(onShelf(home)).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(path.join(onShelf(home), 'README.md'))).toBe(true);
    }
    expect(logs.join('\n')).toContain('second clone ~/Working/repos/example.com/grp/proj: nothing of its own');
  });

  it('take: branches and tags of a second clone that the project lacks go into the project before the link', () => {
    secondClone();
    // As finamtrade-modules (infra-hq take-second-clone-refs): a server branch only the clone knows, a tag.
    const clone = onShelf(here);
    const server = path.join(base, 'server.git');
    git(clone, 'checkout', '-q', '-b', 'legacy');
    write(path.join(clone, 'old.txt'), 'old\n');
    git(clone, 'add', 'old.txt');
    git(clone, 'commit', '-q', '-m', 'legacy work');
    const legacy = git(clone, 'rev-parse', 'HEAD').toString().trim();
    git(clone, 'push', '-q', server, 'legacy');
    git(clone, 'fetch', '-q', server, '+refs/heads/*:refs/remotes/origin/*');
    git(clone, 'checkout', '-q', '-');
    git(clone, 'branch', '-q', '-D', 'legacy');
    git(clone, 'tag', '-a', 'hotfix-1', '-m', 'hotfix', 'HEAD');
    const tag = git(clone, 'rev-parse', 'refs/tags/hotfix-1').toString().trim();
    fs.rmSync(onShelf(m3), { recursive: true });
    fs.cpSync(clone, onShelf(m3), { recursive: true });

    expect(take({}, {}, true)).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain(
      'nothing of its own — the link takes its place; refs the project lacks go into it first, under refs/vdx-second-clone/2026-10-27/: remotes/origin/legacy, tags/hotfix-1',
    );
    logs.length = 0;
    expect(take()).toBe(EXIT_MOVED);
    const project = path.join(desk(here), 'GA', 'proj');
    const ref = (name: string) =>
      git(project, 'rev-parse', `refs/vdx-second-clone/2026-10-27/${name}`).toString().trim();
    expect(ref('remotes/origin/legacy')).toBe(legacy);
    expect(ref('tags/hotfix-1')).toBe(tag);
    expect(git(project, 'tag').toString().trim()).toBe('');
    for (const home of [here, m3]) expect(fs.lstatSync(onShelf(home)).isSymbolicLink()).toBe(true);
    expect(logs.join('\n')).toContain('✓ proj: 2 ref(s) → proj under refs/vdx-second-clone/2026-10-27/');
  });

  it("take: a second clone's refs in every namespace, and what git does not know in its .git, go along", () => {
    secondClone();
    const clone = onShelf(here);
    // As nas-info's shelf-unstick left them (infra-hq move-syncthing-divergence): its own under refs/shelf/was/, a patch.
    write(path.join(clone, 'was.txt'), 'was\n');
    git(clone, 'add', 'was.txt');
    git(clone, 'commit', '-q', '-m', 'was');
    const was = git(clone, 'rev-parse', 'HEAD').toString().trim();
    git(clone, 'update-ref', 'refs/shelf/was/2026-11-22/main', was);
    git(clone, 'reset', '-q', '--hard', 'HEAD~1');
    // A HEAD in a namespace of its own is a ref like any (infra-hq take-skips-any-head-ref): multi-bot lost one.
    write(path.join(clone, 'head.txt'), 'head\n');
    git(clone, 'add', 'head.txt');
    git(clone, 'commit', '-q', '-m', 'was head');
    const wasHead = git(clone, 'rev-parse', 'HEAD').toString().trim();
    git(clone, 'update-ref', 'refs/shelf/was/2026-11-22/HEAD', wasHead);
    git(clone, 'reset', '-q', '--hard', 'HEAD~1');
    expect(git(clone, 'symbolic-ref', 'refs/remotes/origin/HEAD').toString()).toContain('refs/remotes/origin/');
    write(path.join(clone, '.git', 'shelf-was-x.patch'), 'diff\n');
    write(path.join(clone, '.git', '.gitstatus.abc'), 'tmp\n');
    fs.rmSync(onShelf(m3), { recursive: true });
    fs.cpSync(clone, onShelf(m3), { recursive: true });
    expect(take({}, {}, true)).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain(
      "under refs/vdx-second-clone/2026-10-27/: shelf/was/2026-11-22/HEAD, shelf/was/2026-11-22/main; what lies in its .git and is not git's own goes beside it into proj.own/2026-10-27 second clone/git/: shelf-was-x.patch",
    );
    expect(take()).toBe(EXIT_MOVED);
    const project = path.join(desk(here), 'GA', 'proj');
    expect(
      git(project, 'rev-parse', 'refs/vdx-second-clone/2026-10-27/shelf/was/2026-11-22/main').toString().trim(),
    ).toBe(was);
    expect(
      git(project, 'rev-parse', 'refs/vdx-second-clone/2026-10-27/shelf/was/2026-11-22/HEAD').toString().trim(),
    ).toBe(wasHead);
    expect(sh(project, 'git for-each-ref refs/vdx-second-clone/2026-10-27/remotes')).toBe('');
    const kept = `${clone}.own/2026-10-27 second clone`;
    expect(fs.readFileSync(path.join(kept, 'git', 'shelf-was-x.patch'), 'utf8')).toBe('diff\n');
    expect(fs.existsSync(path.join(kept, 'git', '.gitstatus.abc'))).toBe(false);
    expect(json(path.join(kept, 'state.json'))['git']).toEqual(['shelf-was-x.patch']);
    for (const home of [here, m3]) expect(fs.lstatSync(onShelf(home)).isSymbolicLink()).toBe(true);
    // What went beside the clone here, before the pause, Syncthing scanned on each machine (Sidetrack #18).
    for (const home of [here, m3]) expect(scansLog(home)).toContain('repos|example.com/grp/proj.own\n');
  });

  it('take: Syncthing not settled after the prepared steps — they are undone, nothing moves, the session starts again', () => {
    secondClone();
    const clone = onShelf(here);
    const server = path.join(base, 'server.git');
    git(clone, 'checkout', '-q', '-b', 'legacy');
    git(clone, 'commit', '-q', '--allow-empty', '-m', 'legacy work');
    git(clone, 'push', '-q', server, 'legacy');
    git(clone, 'fetch', '-q', server, '+refs/heads/*:refs/remotes/origin/*');
    git(clone, 'checkout', '-q', '-');
    git(clone, 'branch', '-q', '-D', 'legacy');
    fs.rmSync(onShelf(m3), { recursive: true });
    fs.cpSync(clone, onShelf(m3), { recursive: true });
    // The first settle (before the questions) passes; after the refs went into the project m3 falls behind.
    fs.writeFileSync(path.join(bin(m3), 'settle.json'), JSON.stringify({ lagFrom: 4 }));
    session(here, 'idle');
    expect(take({}, { settleWaitMs: 0 })).toBe(EXIT_FAILED);
    const out = logs.join('\n');
    expect(out).toContain('✓ proj: 1 ref(s) → proj under refs/vdx-second-clone/2026-10-27/');
    expect(out).toContain('✗ Syncthing has not settled the folder(s) to move: m3 has not yet what here announced');
    expect(sh(projDir(here), 'git for-each-ref refs/vdx-second-clone')).toBe('');
    expect(pausedLog(here) + pausedLog(m3)).toBe('');
    for (const home of [here, m3]) expect(fs.lstatSync(onShelf(home)).isDirectory()).toBe(true);
    expect(restarts.map((r) => r.path)).toEqual([projDir(here)]);
  });

  it('take: a second clone with its own work is left as it is, and no link is made', () => {
    secondClone();
    write(path.join(onShelf(here), 'draft.txt'), 'mine\n');
    expect(take()).toBe(EXIT_MOVED);
    for (const home of [here, m3]) {
      expect(fs.lstatSync(onShelf(home)).isDirectory()).toBe(true);
      expect(fs.existsSync(path.join(desk(home), 'GA', 'proj'))).toBe(true);
    }
    expect(fs.existsSync(path.join(onShelf(here), 'draft.txt'))).toBe(true);
    expect(logs.join('\n')).toContain('1 uncommitted — its own, left as it is; no link made');
  });

  it("take from the shelf: the link takes the project's own place there", () => {
    for (const home of [here, m3]) {
      fs.mkdirSync(path.dirname(onShelf(home)), { recursive: true });
      fs.renameSync(projDir(home), onShelf(home));
    }
    expect(take({ sources: [onShelf(here)], group: undefined })).toBe(EXIT_MOVED);
    for (const home of [here, m3]) {
      expect(fs.readlinkSync(onShelf(home))).toBe('../../../desk/proj');
      expect(fs.existsSync(path.join(desk(home), 'proj', 'README.md'))).toBe(true);
    }
  });

  // A tool of move.after looked for itself by the old path, and every session's hooks went by it for the 25 minutes of
  // the scan after the move.
  describe('--leave-link: the old place leads to the new one', () => {
    const run = (input: Partial<Parameters<typeof runTake>[0]> = {}, over: Partial<MoveDeps> = {}) =>
      runTake({ sources: [projDir(here)], group: 'GA', leaveLink: true, dryRun: false, ...input }, deps(over));
    const old = (home: string) => fs.readlinkSync(projDir(home));

    it('the same link on every machine, made before the first folder is resumed, there for move.after', () => {
      const seen: string[][] = [];
      const d = deps();
      const look = () =>
        seen.push([here, m3].map((h) => (fs.existsSync(path.join(projDir(h), 'README.md')) ? old(h) : '')));
      const sh = (script: string) => {
        if (script.includes('paused set false') && !script.includes('paused set true')) look();
        return d.sh(script);
      };
      const hook = (command: string, env: Record<string, string>) => {
        look();
        return d.hook(command, env);
      };
      expect(run({}, { sh, hook }), logs.join('\n')).toBe(EXIT_MOVED);
      const link = '../Working/desk/GA/proj';
      expect(seen.length).toBeGreaterThan(1);
      for (const at of seen) expect(at).toEqual([link, link]);
      for (const home of [here, m3]) expect(fs.readlinkSync(onShelf(home))).toBe('../../../desk/GA/proj');
      expect(logs.join('\n')).toContain(`✓ proj: link ~/AI Projects/proj → ${link} on here, m3`);
    });

    it('--dry-run names it and makes none; without the key the old place is empty and the plan says nothing of it', () => {
      expect(run({ dryRun: true })).toBe(EXIT_MOVED);
      const line = 'old place: a link stays — ~/AI Projects/proj → ../Working/desk/GA/proj, on here, m3';
      expect(logs.join('\n')).toContain(line);
      for (const home of [here, m3]) expect(fs.lstatSync(projDir(home)).isDirectory()).toBe(true);
      logs.length = 0;
      expect(run({ leaveLink: false })).toBe(EXIT_MOVED);
      expect(logs.join('\n')).not.toContain('old place: a link');
      for (const home of [here, m3]) expect(fs.lstatSync(projDir(home), { throwIfNoEntry: false })).toBeUndefined();
    });

    it('a desk outside the home: the link has its path whole', () => {
      const out = path.join(base, 'disk');
      const env = path.join(base, 'env.yaml');
      fs.writeFileSync(env, fs.readFileSync(env, 'utf8').replace('desk: ~/Working/desk', `desk: ${out}`));
      expect(run({ dryRun: true }), logs.join('\n')).toBe(EXIT_MOVED);
      expect(logs.join('\n')).toContain(`a link stays — ~/AI Projects/proj → ${out}/GA/proj, on here, m3`);
    });

    it('taken from the shelf: the one link, the shelf has it at that very place', () => {
      for (const home of [here, m3]) {
        fs.mkdirSync(path.dirname(onShelf(home)), { recursive: true });
        fs.renameSync(projDir(home), onShelf(home));
      }
      expect(run({ sources: [onShelf(here)], group: undefined })).toBe(EXIT_MOVED);
      for (const home of [here, m3]) expect(fs.readlinkSync(onShelf(home))).toBe('../../../desk/proj');
      expect(logs.join('\n')).not.toContain('old place: a link');
    });

    it('the mv fails on the other machine: the project is back on both, no link in its way', () => {
      fs.mkdirSync(path.join(desk(m3), 'GA'));
      fs.chmodSync(path.join(desk(m3), 'GA'), 0o500);
      try {
        expect(run()).toBe(EXIT_FAILED);
      } finally {
        fs.chmodSync(path.join(desk(m3), 'GA'), 0o700);
      }
      for (const home of [here, m3]) {
        expect(fs.lstatSync(projDir(home)).isDirectory()).toBe(true);
        expect(fs.existsSync(path.join(projDir(home), 'node_modules', 'x.js'))).toBe(true);
      }
      expect(logs.join('\n')).toContain("vdx take '~/AI Projects/proj' --in GA --leave-link");
    });

    it('something is at the old place again: it stays, and the command that makes the link is named', () => {
      const d = deps();
      const ssh = (args: string[]) => {
        const ran = d.ssh(args);
        if (args.at(-1)!.includes('say "moved 0"')) write(path.join(projDir(m3), 'log.txt'), 'written meanwhile\n');
        return ran;
      };
      expect(run({}, { ssh })).toBe(EXIT_FAILED);
      expect(fs.readFileSync(path.join(projDir(m3), 'log.txt'), 'utf8')).toBe('written meanwhile\n');
      expect(logs.join('\n')).toMatch(
        /✗ proj: no link ~\/AI Projects\/proj on m3 \(exit 3\) — on every machine: ln -s .*Working\/desk\/GA\/proj/,
      );
    });
  });

  it('take of a project in its place: the missing link only, on the machine that lacks it; then nothing to do', () => {
    expect(take()).toBe(EXIT_MOVED);
    fs.unlinkSync(onShelf(m3));
    logs.length = 0;
    expect(take({ sources: [path.join(desk(here), 'GA', 'proj')] })).toBe(EXIT_MOVED);
    expect(fs.readlinkSync(onShelf(m3))).toBe('../../../desk/GA/proj');
    expect(logs.join('\n')).toContain('— stays where it is');
    logs.length = 0;
    expect(take({ sources: [path.join(desk(here), 'GA', 'proj')] })).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain('nothing to do: every project is in its place');
  });

  it('take into another group: the project moves on the desk and its link follows', () => {
    expect(take()).toBe(EXIT_MOVED);
    expect(take({ sources: [path.join(desk(here), 'GA', 'proj')], group: 'SPACE' })).toBe(EXIT_MOVED);
    for (const home of [here, m3]) expect(fs.readlinkSync(onShelf(home))).toBe('../../../desk/SPACE/proj');
  });

  it('take: a project without origin goes onto the desk only; --in must name a group inside the desk', () => {
    git(projDir(here), 'remote', 'remove', 'origin');
    expect(take()).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain('no origin — it lives on the desk only');
    expect(fs.existsSync(path.join(shelf(here), 'example.com'))).toBe(false);
    expect(take({ group: '../x' })).toBe(EXIT_USAGE);
  });

  it('shelve: in place of its link on every machine; the link goes first', () => {
    withServer();
    expect(take()).toBe(EXIT_MOVED);
    expect(shelve([path.join(desk(here), 'GA', 'proj')])).toBe(EXIT_MOVED);
    for (const home of [here, m3]) {
      expect(fs.lstatSync(onShelf(home)).isDirectory()).toBe(true);
      expect(fs.existsSync(path.join(onShelf(home), 'README.md'))).toBe(true);
      expect(fs.existsSync(path.join(desk(home), 'GA', 'proj'))).toBe(false);
    }
    expect(logs.join('\n')).toContain(
      'shelf: the link ~/Working/repos/example.com/grp/proj → ../../../desk/GA/proj goes',
    );
  });

  it('shelve without a link: at <host>/<path> of its origin; refused without origin, or where a clone stands', () => {
    withServer();
    expect(shelve([projDir(here)])).toBe(EXIT_MOVED);
    for (const home of [here, m3]) expect(fs.existsSync(path.join(onShelf(home), 'README.md'))).toBe(true);
    expect(shelve([onShelf(here)])).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain('is on the shelf already, nothing of its own — nothing to do');
  });

  it('shelve refuses a project without origin, and a place a clone of another repository holds', () => {
    git(projDir(here), 'remote', 'remove', 'origin');
    expect(shelve([projDir(here)])).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('no origin — the shelf keeps clones by their remote');
    git(projDir(here), 'remote', 'add', 'origin', ORIGIN);
    secondClone();
    git(onShelf(here), 'remote', 'set-url', 'origin', 'git@example.com:other/x.git');
    logs.length = 0;
    expect(shelve([projDir(here)])).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('on the shelf is taken by a clone of git@example.com:other/x.git');
    expect(fs.existsSync(projDir(here))).toBe(true);
  });

  it('shelve of a second checkout whose place a clone of it holds: what the clone lacks goes into it and beside it; the checkout goes', () => {
    secondClone();
    // As finra-compliance-lifesaver (infra-hq shelve-second-clone-place-taken): files in the index, vendor ignored.
    const root = projDir(here);
    write(path.join(root, '.git', 'info', 'exclude'), 'vendor/\nnode_modules/\n');
    write(path.join(root, 'vendor', 'autoload.php'), '<?php\n');
    write(path.join(root, '.idea', 'a.xml'), '<a/>\n');
    git(root, 'add', '.idea/a.xml');
    write(path.join(root, '.git', 'shelf-was-x.patch'), 'diff\n');
    // m3's copy is the same repository, as Syncthing keeps it.
    fs.rmSync(projDir(m3), { recursive: true });
    fs.cpSync(root, projDir(m3), { recursive: true });
    const clone = onShelf(here);
    const branches = sh(clone, "git for-each-ref --format='%(refname)' refs/heads");

    expect(shelve([root], true)).toBe(EXIT_MOVED);
    let out = logs.join('\n');
    expect(out).toContain(
      'proj: ~/AI Projects/proj — goes; the clone ~/Working/repos/example.com/grp/proj keeps what is its own',
    );
    expect(out).toMatch(
      /second checkout: a clone of it holds its place ~\/Working\/repos\/example\.com\/grp\/proj on the shelf — it goes on every machine that has it; ⚠ what the clone lacks goes first — into the clone under refs\/vdx-second-clone\/2026-10-27\/proj\/: \d+ uncommitted \(the index too\); files git ignores, which Syncthing carries, beside the clone into proj\.own\/2026-10-27 second checkout proj\/: .*vendor.*; what lies in its \.git and is not git's own, into proj\.own\/2026-10-27 second checkout proj\/git\/: shelf-was-x\.patch/,
    );
    expect(out).not.toContain('paused while it moves: repos');
    expect(out).toContain('Syncthing: out of AI Projects');
    expect(fs.existsSync(root)).toBe(true);

    logs.length = 0;
    expect(shelve([root])).toBe(EXIT_MOVED);
    for (const home of [here, m3]) {
      expect(fs.existsSync(projDir(home))).toBe(false);
      expect(pausedLog(home)).toContain('AI Projects true');
      expect(pausedLog(home)).not.toContain('repos');
    }
    const set = `${clone}.own/2026-10-27 second checkout proj`;
    expect(fs.readFileSync(path.join(set, 'files', 'vendor', 'autoload.php'), 'utf8')).toBe('<?php\n');
    expect(fs.readFileSync(path.join(set, 'git', 'shelf-was-x.patch'), 'utf8')).toBe('diff\n');
    const state = json(path.join(set, 'state.json'));
    expect([state['kind'], state['work'], state['refs']]).toEqual([
      'second checkout',
      true,
      'refs/vdx-second-clone/2026-10-27/proj',
    ]);
    expect(fs.readFileSync(path.join(set, 'README'), 'utf8')).toContain(
      'git stash apply --index refs/vdx-second-clone/2026-10-27/proj/vdx-own/stash/0',
    );
    // The uncommitted work, the index with it, is a stash entry in the clone; the clone itself is as it was.
    const stash = 'refs/vdx-second-clone/2026-10-27/proj/vdx-own/stash/0';
    expect(sh(clone, `git diff --name-only ${stash}^1 ${stash}^2`)).toBe('.idea/a.xml');
    expect(sh(clone, 'git status --porcelain')).toBe('');
    expect(sh(clone, "git for-each-ref --format='%(refname)' refs/heads")).toBe(branches);
    out = logs.join('\n');
    expect(out).toContain('✓ proj: ~/AI Projects/proj gone on here, m3');
    // The clone and what is beside it, written here only, Syncthing scanned on each machine before the pause.
    for (const home of [here, m3]) {
      expect(scansLog(home)).toContain('repos|example.com/grp/proj\n');
      expect(scansLog(home)).toContain('repos|example.com/grp/proj.own\n');
    }
    // Taken later, the clone names the set it does not bring back.
    logs.length = 0;
    expect(take({ sources: [clone], group: undefined }, {}, true)).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain('beside it, and not brought back: 2026-10-27 second checkout proj in proj.own/');
  });

  it('shelve of a second checkout, Syncthing cannot tell about its clone: refused with the reason it gives', () => {
    secondClone();
    // The refusal of 2026-12-07 (infra-hq new-clone-onto-shelf) named no reason: a paused folder read as any other.
    setSync(m3, (c) => (c.toCode = 3));
    setSync(m3, (c) => (c.why = 'папка на паузе: Syncthing её сейчас не синхронизирует'));
    expect(shelve([projDir(here)], true)).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain(
      '✗ proj on m3: Syncthing cannot tell about the new place ~/Working/repos/example.com/grp/proj — папка на паузе: Syncthing её сейчас не синхронизирует',
    );
    setSync(m3, (c) => (c.toCode = 0));
    logs.length = 0;
    expect(shelve([projDir(here)], true)).toBe(EXIT_MOVED);
  });

  it('shelve of a second checkout with worktrees: refused, and one whose files are elsewhere is named', () => {
    secondClone();
    const root = projDir(here);
    for (const n of ['one', 'two'])
      git(root, 'worktree', 'add', '-q', '-b', n, path.join(root, '.claude', 'worktrees', n));
    // As Syncthing leaves it on the machine the tree was not made on: the record, not the files (DL #39).
    fs.rmSync(path.join(root, '.claude', 'worktrees', 'two'), { recursive: true });
    expect(shelve([root], true)).not.toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain(
      'git worktree remove them first, two on the machine that has its files: they are not here; nothing moved',
    );
  });

  it('shelve of a second checkout that does not happen: its work back in it, nothing left in the clone or beside it', () => {
    secondClone();
    const root = projDir(here);
    write(path.join(root, '.idea', 'a.xml'), '<a/>\n');
    git(root, 'add', '.idea/a.xml');
    fs.writeFileSync(path.join(bin(m3), 'pause-fails'), '');
    expect(shelve([root])).toBe(EXIT_FAILED);
    expect(logs.join('\n')).toContain('✗ could not pause AI Projects on m3');
    expect(sh(root, 'git diff --cached --name-only')).toBe('.idea/a.xml');
    expect(sh(root, 'git stash list')).toBe('');
    expect(sh(root, 'git for-each-ref refs/vdx-own')).toBe('');
    expect(sh(onShelf(here), 'git for-each-ref refs/vdx-second-clone')).toBe('');
    expect(fs.existsSync(`${onShelf(here)}.own`)).toBe(false);
  });

  it('shelve of a second checkout: a copy that is no repository on another machine — nothing goes anywhere', () => {
    secondClone();
    const root = projDir(here);
    write(path.join(root, '.idea', 'a.xml'), '<a/>\n');
    git(root, 'add', '.idea/a.xml');
    expect(shelve([root])).toBe(EXIT_FAILED);
    expect(logs.join('\n')).toContain('✗ proj: on m3 ~/AI Projects/proj is no git repository; nothing goes');
    for (const home of [here, m3]) expect(fs.existsSync(projDir(home))).toBe(true);
    expect(sh(root, 'git diff --cached --name-only')).toBe('.idea/a.xml');
    expect(sh(onShelf(here), 'git for-each-ref refs/vdx-second-clone')).toBe('');
  });

  /** The project's origin a real server: its branches are on origin, the upstream set; the URL stays example.com. */
  const withServer = (): string => {
    const root = projDir(here);
    const server = path.join(base, 'server.git');
    execFileSync('git', ['clone', '-q', '--bare', root, server]);
    git(root, 'remote', 'set-url', 'origin', server);
    git(root, 'fetch', '-q', 'origin');
    const branch = git(root, 'symbolic-ref', '--short', 'HEAD').toString().trim();
    git(root, 'branch', '-q', `--set-upstream-to=origin/${branch}`);
    git(root, 'remote', 'set-url', 'origin', ORIGIN);
    return branch;
  };
  const sh = (cwd: string, script: string) => execFileSync('sh', ['-c', script], { cwd, encoding: 'utf8' }).trim();

  it('shelve keeps its own beside the clone, which goes onto the server branch; take brings all of it back', () => {
    const branch = withServer();
    const root = projDir(here);
    write(path.join(root, '.gitignore'), '.env\nnode_modules/\n');
    git(root, 'add', '.gitignore');
    git(root, 'commit', '-q', '-m', 'own commit');
    write(path.join(root, '.env'), 'SECRET=1\n');
    write(path.join(root, 'README.md'), 'changed\n');
    expect(shelve([root])).toBe(EXIT_MOVED);
    const clone = onShelf(here);
    const set = `${clone}.own/2026-10-27 shelve`;
    expect(sh(clone, 'git status --porcelain')).toBe('');
    expect(sh(clone, 'git rev-parse HEAD')).toBe(sh(clone, `git rev-parse origin/${branch}`));
    expect(fs.existsSync(path.join(clone, '.env'))).toBe(false);
    expect(fs.readFileSync(path.join(set, 'files', '.env'), 'utf8')).toBe('SECRET=1\n');
    expect(sh(clone, `git bundle verify -q '${set}/work.bundle' && echo ok`)).toBe('ok');
    expect(fs.existsSync(path.join(set, 'README'))).toBe(true);
    const out = logs.join('\n');
    expect(out).toContain('⚠ its own: 1 commit(s) on no remote branch it knows');
    expect(out).toMatch(
      /⚠ its own — 1 commit\(s\) on .*, \d+ uncommitted, .*\.env.* — kept beside it in proj\.own\/2026-10-27 shelve\//,
    );
    expect(out).toContain(`the clone is on origin/${branch}, as the server has it`);

    logs.length = 0;
    expect(take({ sources: [clone], group: undefined })).toBe(EXIT_MOVED);
    const back = path.join(desk(here), 'proj');
    expect(fs.readFileSync(path.join(back, '.env'), 'utf8')).toBe('SECRET=1\n');
    expect(fs.readFileSync(path.join(back, 'README.md'), 'utf8')).toBe('changed\n');
    expect(sh(back, 'git log -1 --format=%s')).toBe('own commit');
    expect(sh(back, 'git symbolic-ref --short HEAD')).toBe(branch);
    expect(fs.existsSync(path.join(back, 'node_modules', 'x.js'))).toBe(true);
    expect(sh(back, 'git stash list')).toBe('');
    expect(fs.existsSync(`${clone}.own`)).toBe(false);
    expect(logs.join('\n')).toContain('✓ 2026-10-27 shelve: its own is back in the project');
  });

  it('shelve: its own goes beside the clone once Syncthing settled the move; not settled — it stays inside, named', () => {
    withServer();
    const root = projDir(here);
    write(path.join(root, '.gitignore'), '.env\nnode_modules/\n');
    git(root, 'add', '.gitignore');
    git(root, 'commit', '-q', '-m', 'own commit');
    write(path.join(root, '.env'), 'SECRET=1\n');
    for (const home of [here, m3])
      fs.writeFileSync(path.join(bin(home), 'settle.json'), JSON.stringify({ lagAfterPause: true }));
    expect(runShelve({ sources: [root], dryRun: false }, deps({ settleWaitMs: 0 }))).toBe(EXIT_FAILED);
    const clone = onShelf(here);
    expect(logs.join('\n')).toContain(
      "⚠ proj: its own stays inside the clone for now — once Syncthing has settled: vdx shelve '~/Working/repos/example.com/grp/proj'",
    );
    expect(fs.existsSync(path.join(clone, '.env'))).toBe(true);
    expect(fs.existsSync(`${clone}.own`)).toBe(false);
    // After the resume each machine scanned the new place.
    for (const home of [here, m3])
      expect(fs.readFileSync(path.join(bin(home), 'scans.log'), 'utf8')).toContain('repos|example.com/grp/proj\n');
    // Settled later: vdx shelve of the clone on the shelf puts its own beside it.
    for (const home of [here, m3]) fs.writeFileSync(path.join(bin(home), 'settle.json'), '{}');
    logs.length = 0;
    expect(shelve([clone])).toBe(EXIT_MOVED);
    expect(fs.readFileSync(path.join(`${clone}.own/2026-10-27 shelve`, 'files', '.env'), 'utf8')).toBe('SECRET=1\n');
    expect(fs.existsSync(path.join(clone, '.env'))).toBe(false);
  });

  it('take: its own comes back once Syncthing settled; not settled — vdx take of it on the desk brings it back', () => {
    withServer();
    const root = projDir(here);
    write(path.join(root, '.gitignore'), '.env\nnode_modules/\n');
    git(root, 'add', '.gitignore');
    git(root, 'commit', '-q', '-m', 'own commit');
    write(path.join(root, '.env'), 'SECRET=1\n');
    expect(shelve([root])).toBe(EXIT_MOVED);
    const clone = onShelf(here);
    for (const home of [here, m3]) {
      fs.rmSync(path.join(bin(home), 'paused.log'));
      fs.writeFileSync(path.join(bin(home), 'settle.json'), JSON.stringify({ lagAfterPause: true }));
    }
    logs.length = 0;
    expect(runTake({ sources: [clone], dryRun: false }, deps({ settleWaitMs: 0 }))).toBe(EXIT_FAILED);
    const back = path.join(desk(here), 'proj');
    expect(fs.existsSync(path.join(back, '.env'))).toBe(false);
    expect(logs.join('\n')).toContain(
      "⚠ proj: its own stays beside it in ~/Working/repos/example.com/grp/proj.own/ for now — once Syncthing has settled: vdx take '~/Working/desk/proj'",
    );
    for (const home of [here, m3]) {
      fs.rmSync(path.join(bin(home), 'paused.log'));
      fs.writeFileSync(path.join(bin(home), 'settle.json'), '{}');
    }
    logs.length = 0;
    expect(take({ sources: [back], group: undefined })).toBe(EXIT_MOVED);
    expect(fs.readFileSync(path.join(back, '.env'), 'utf8')).toBe('SECRET=1\n');
    expect(sh(back, 'git log -1 --format=%s')).toBe('own commit');
    expect(fs.existsSync(`${clone}.own`)).toBe(false);
    expect(logs.join('\n')).toContain('— stays where it is');
    // Its link is on both shelves already: nothing pauses for it.
    for (const home of [here, m3]) expect(pausedLog(home)).toBe('');
  });

  // infra-hq settle-after-own-unscanned: the shelf of m3 is not watched, its rescan is daily — the own beside the clone
  // reached lft only after a scan of the path.
  it('shelve: what keepOwn wrote here, Syncthing scans on each machine before the command ends', () => {
    withServer();
    write(path.join(projDir(here), 'draft.txt'), 'mine\n');
    expect(shelve([projDir(here)])).toBe(EXIT_MOVED);
    expect(fs.existsSync(`${onShelf(here)}.own/2026-10-27 shelve/state.json`)).toBe(true);
    for (const home of [here, m3]) expect(scansLog(home)).toContain('repos|example.com/grp/proj.own\n');
  });

  it('shelve: what keepOwn wrote here, m3 does not get in time — named, and the command does not end as done', () => {
    withServer();
    write(path.join(projDir(here), 'draft.txt'), 'mine\n');
    const set = 'example.com/grp/proj.own/2026-10-27 shelve/state.json';
    fs.writeFileSync(path.join(bin(m3), 'settle.json'), JSON.stringify({ need: [set], needPolls: 1000 }));
    expect(runShelve({ sources: [projDir(here)], dryRun: false }, deps({ settleWaitMs: 0 }))).toBe(EXIT_FAILED);
    expect(fs.existsSync(`${onShelf(here)}.own/2026-10-27 shelve/state.json`)).toBe(true);
    expect(logs.join('\n')).toContain(
      `⚠ Syncthing has not carried what this machine wrote in ~/Working/repos/example.com/grp/proj, ~/Working/repos/example.com/grp/proj.own to the others: 1 file(s) on the way to m3, ${set} among them`,
    );
  });

  // infra-hq take-worktrees-one-shelf-link: limeflow and six worktrees, one command — each would have made the link.
  describe('a project with worktrees', () => {
    const wt = (home: string, n: number) => path.join(home, 'AI Projects', `proj-wt${n}`);
    const onDesk = (home: string, name: string) => path.join(desk(home), 'GA', name);
    beforeEach(() => {
      git(projDir(m3), 'init', '-q');
      git(projDir(m3), 'add', 'README.md');
      git(projDir(m3), 'commit', '-q', '-m', 'init');
      for (const h of [here, m3])
        for (const n of [1, 2]) git(projDir(h), 'worktree', 'add', '-q', '-b', `side${n}`, wt(h, n));
    });

    it('taken in one command: one link on the shelf, to the main project; git knows the new places; shelve refuses a worktree', () => {
      const all = { sources: [projDir(here), wt(here, 1), wt(here, 2)] };
      expect(take(all, {}, true)).toBe(EXIT_MOVED);
      const out = logs.join('\n');
      expect(out).toContain(
        "a worktree of ~/AI Projects/proj — the link on the shelf is the main project's; none for it",
      );
      expect(out.match(/shelf: link /g)).toHaveLength(1);
      expect(out).toContain('shelf: link ~/Working/repos/example.com/grp/proj → ../../../desk/GA/proj, on here, m3');
      logs.length = 0;
      expect(take(all)).toBe(EXIT_MOVED);
      for (const home of [here, m3]) {
        expect(fs.readlinkSync(onShelf(home))).toBe('../../../desk/GA/proj');
        expect(fs.readdirSync(path.dirname(onShelf(home)))).toEqual(['proj']);
        const list = git(onDesk(home, 'proj'), 'worktree', 'list', '--porcelain').toString();
        for (const n of [1, 2]) expect(list).toContain(`worktree ${onDesk(home, `proj-wt${n}`)}\n`);
      }
      logs.length = 0;
      expect(shelve([onDesk(here, 'proj-wt1')])).toBe(EXIT_USAGE);
      expect(logs.join('\n')).toContain(
        'proj-wt1: a worktree of ~/Working/desk/GA/proj — the shelf keeps clones, not worktrees',
      );
      // A line to paste: git does not read a quoted `~`.
      expect(logs.join('\n')).toContain(`git -C ${onDesk(here, 'proj')} worktree remove ${onDesk(here, 'proj-wt1')}`);
      expect(fs.existsSync(onDesk(here, 'proj-wt1'))).toBe(true);
    });

    it('a worktree taken after its main project leaves the link to the main as it is', () => {
      expect(take()).toBe(EXIT_MOVED);
      logs.length = 0;
      expect(take({ sources: [wt(here, 1)] })).toBe(EXIT_MOVED);
      expect(logs.join('\n')).toContain(
        "a worktree of ~/Working/desk/GA/proj — the link on the shelf is the main project's; none for it",
      );
      for (const home of [here, m3]) {
        expect(fs.readlinkSync(onShelf(home))).toBe('../../../desk/GA/proj');
        expect(git(onDesk(home, 'proj'), 'worktree', 'list', '--porcelain').toString()).toContain(
          `worktree ${onDesk(home, 'proj-wt1')}\n`,
        );
      }
    });
  });

  describe('interrupted at a step of it, --resume ends as the whole one does', () => {
    /** Killed at its `n`-th step once the plan is written, then gone on with. */
    const interrupted = (n: number, made: boolean, run: (over: Partial<MoveDeps>) => number) => {
      const { over, steps } = killedAt(n, made, () => notes(here).length > 0);
      try {
        run(over);
      } catch (e) {
        expect(String(e)).toContain('killed');
        processGone();
        logs.length = 0;
        expect(runResume({ dryRun: false }, deps()), logs.join('\n')).toBe(EXIT_MOVED);
        return;
      }
      expect(steps()).toBeLessThan(n);
    };
    const ended = () => {
      for (const home of [here, m3]) {
        expect(notes(home)).toEqual([]);
        for (const f of ['AI Projects', 'desk', 'repos']) {
          const last = pausedLog(home)
            .split('\n')
            .filter((l) => l.startsWith(`${f} `))
            .at(-1);
          expect([undefined, `${f} false`]).toContain(last);
        }
      }
    };

    it.each(
      killSteps([
        [3, false],
        [12, true],
        [17, true],
      ]),
    )('take, a second clone with a tag of its own: step %i, made: %s', { timeout: 120_000 }, (n, made) => {
      secondClone();
      git(onShelf(here), 'tag', '-a', 'hotfix-1', '-m', 'hotfix', 'HEAD');
      const tag = git(onShelf(here), 'rev-parse', 'refs/tags/hotfix-1').toString();
      fs.rmSync(onShelf(m3), { recursive: true });
      fs.cpSync(onShelf(here), onShelf(m3), { recursive: true });
      interrupted(n, made, (over) => take({}, over));
      for (const home of [here, m3]) {
        expect(fs.existsSync(projDir(home))).toBe(false);
        expect(fs.existsSync(path.join(desk(home), 'GA', 'proj', 'node_modules', 'x.js'))).toBe(true);
        expect(fs.readlinkSync(onShelf(home))).toBe('../../../desk/GA/proj');
      }
      const project = path.join(desk(here), 'GA', 'proj');
      expect(git(project, 'rev-parse', 'refs/vdx-second-clone/2026-10-27/tags/hotfix-1').toString()).toBe(tag);
      ended();
    });

    /** A commit, a changed file and an ignored one that the server has not. */
    const withOwn = () => {
      const branch = withServer();
      const root = projDir(here);
      write(path.join(root, '.gitignore'), '.env\nnode_modules/\n');
      git(root, 'add', '.gitignore');
      git(root, 'commit', '-q', '-m', 'own commit');
      write(path.join(root, '.env'), 'SECRET=1\n');
      write(path.join(root, 'README.md'), 'changed\n');
      return branch;
    };

    // From the 37th on it puts its own beside the clone: taken back or finished.
    it.each(
      killSteps([
        [3, true],
        [24, true],
        [45, false],
        [56, true],
        [60, true],
      ]),
    )('shelve, with work of its own: step %i, made: %s', { timeout: 120_000 }, (n, made) => {
      const branch = withOwn();
      interrupted(n, made, (over) => runShelve({ sources: [projDir(here)], dryRun: false }, deps(over)));
      for (const home of [here, m3]) {
        expect(fs.existsSync(projDir(home))).toBe(false);
        expect(fs.existsSync(path.join(onShelf(home), 'README.md'))).toBe(true);
      }
      const clone = onShelf(here);
      const set = `${clone}.own/2026-10-27 shelve`;
      expect(fs.readdirSync(`${clone}.own`)).toEqual(['2026-10-27 shelve']);
      expect(sh(clone, 'git status --porcelain')).toBe('');
      expect(sh(clone, 'git stash list')).toBe('');
      expect(sh(clone, 'git for-each-ref refs/vdx-own')).toBe('');
      expect(sh(clone, 'git rev-parse HEAD')).toBe(sh(clone, `git rev-parse origin/${branch}`));
      expect(fs.readFileSync(path.join(set, 'files', '.env'), 'utf8')).toBe('SECRET=1\n');
      expect(fs.existsSync(path.join(set, 'files', 'node_modules', 'x.js'))).toBe(true);
      expect(sh(clone, `git bundle verify -q '${set}/work.bundle' 2>&1 && echo ok`)).toContain('ok');
      expect(json(path.join(set, 'state.json'))).toMatchObject({ work: true, branches: [branch] });
      ended();
    });

    it.each(
      killSteps([
        [20, true],
        [46, false],
        [52, true],
        [57, true],
      ]),
    )('take, its own back from beside the clone: step %i, made: %s', { timeout: 120_000 }, (n, made) => {
      const branch = withOwn();
      expect(shelve([projDir(here)])).toBe(EXIT_MOVED);
      const clone = onShelf(here);
      interrupted(n, made, (over) => take({ sources: [clone] }, over));
      const back = path.join(desk(here), 'GA', 'proj');
      expect(fs.readFileSync(path.join(back, '.env'), 'utf8')).toBe('SECRET=1\n');
      expect(fs.readFileSync(path.join(back, 'README.md'), 'utf8')).toBe('changed\n');
      expect(sh(back, 'git log -1 --format=%s')).toBe('own commit');
      expect(sh(back, 'git symbolic-ref --short HEAD')).toBe(branch);
      expect(fs.existsSync(path.join(back, 'node_modules', 'x.js'))).toBe(true);
      expect(sh(back, 'git stash list')).toBe('');
      expect(sh(back, 'git for-each-ref refs/vdx-own')).toBe('');
      expect(fs.existsSync(`${clone}.own`)).toBe(false);
      expect(fs.lstatSync(clone).isSymbolicLink()).toBe(true);
      ended();
    });

    it('shelve, its own whole beside the clone, the clone used since: what is there now goes into a set of its own', () => {
      withOwn();
      const { over } = killedAt(1, true, (s) => s.includes("'stash' 'clear'") || s.includes('git stash clear'));
      expect(() => runShelve({ sources: [projDir(here)], dryRun: false }, deps(over))).toThrow('killed');
      processGone();
      const clone = onShelf(here);
      write(path.join(clone, '.env'), 'SECRET=2\n');
      logs.length = 0;
      expect(runResume({ dryRun: false }, deps())).toBe(EXIT_MOVED);
      expect(logs.join('\n')).toContain('holds its own as it was before the interruption');
      const env = (set: string) => fs.readFileSync(path.join(`${clone}.own`, set, 'files', '.env'), 'utf8');
      expect(env('2026-10-27 shelve')).toBe('SECRET=1\n');
      expect(env('2026-10-27 shelve 2')).toBe('SECRET=2\n');
      ended();
    });
  });

  it('a branch named with shell syntax goes beside the clone and comes back as a name, run by nobody', () => {
    withServer();
    const root = projDir(here);
    const name = 'own$(touch${IFS}pwned)';
    git(root, 'checkout', '-q', '-b', name);
    write(path.join(root, 'f.txt'), 'f\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'on a strange branch');
    expect(shelve([root])).toBe(EXIT_MOVED);
    expect(take({ sources: [onShelf(here)], group: undefined })).toBe(EXIT_MOVED);
    const back = path.join(desk(here), 'proj');
    expect(sh(back, 'git symbolic-ref --short HEAD')).toBe(name);
    for (const dir of [base, here, back, onShelf(here), '/'])
      expect(fs.existsSync(path.join(dir, 'pwned'))).toBe(false);
  });

  it('take: a set whose state.json names a file outside the project leaves it, and the set stays', () => {
    withServer();
    const root = projDir(here);
    write(path.join(root, '.gitignore'), '.env\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'ignore');
    write(path.join(root, '.env'), 'SECRET=1\n');
    expect(shelve([root])).toBe(EXIT_MOVED);
    const set = `${onShelf(here)}.own/2026-10-27 shelve`;
    const state = json(path.join(set, 'state.json'));
    write(path.join(set, 'files', '..', '..', 'escape.txt'), 'x\n');
    fs.writeFileSync(
      path.join(set, 'state.json'),
      JSON.stringify({ ...state, files: [...(state['files'] as string[]), '../../escape.txt'] }),
    );
    expect(take({ sources: [onShelf(here)], group: undefined })).toBe(EXIT_FAILED);
    expect(fs.existsSync(path.join(desk(here), 'proj', '..', '..', 'escape.txt'))).toBe(false);
    expect(fs.existsSync(path.join(desk(here), 'proj', '.env'))).toBe(true);
    expect(fs.existsSync(set)).toBe(true);
    expect(logs.join('\n')).toContain('../../escape.txt (not a path inside the project)');
  });

  it('shelve of a project with nothing of its own: no set beside it', () => {
    withServer();
    const root = projDir(here);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'all of it');
    git(root, 'push', '-q', path.join(base, 'server.git'), 'HEAD');
    git(root, 'fetch', '-q', path.join(base, 'server.git'), '+refs/heads/*:refs/remotes/origin/*');
    expect(shelve([root])).toBe(EXIT_MOVED);
    expect(fs.existsSync(`${onShelf(here)}.own`)).toBe(false);
    expect(logs.join('\n')).toContain('nothing of its own');
  });

  /** The project, all of it committed and on its server: nothing of its own. */
  const allOnServer = () => {
    withServer();
    const root = projDir(here);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'all of it');
    git(root, 'push', '-q', path.join(base, 'server.git'), 'HEAD');
    git(root, 'fetch', '-q', path.join(base, 'server.git'), '+refs/heads/*:refs/remotes/origin/*');
    return root;
  };

  it('ownOf: an entry inside a folder of the list goes with the folder', () => {
    // As git 2.56 lists developer-portal-directus (infra-hq shelve-own-nested-entries, 2026-12-04).
    const stdout = [
      'commits 0',
      'uncommitted 0',
      'stashes 0',
      'carried .claude',
      'carried .claude/memory',
      'carried .claude/settings.local.json',
      'carried .claude-old',
      'skipped .claude/cache',
      'skipped node_modules',
      'skipped node_modules/.cache',
      'carried node_modules/keep.txt',
    ].join('\n');
    const own = ownOf('/x', { sh: () => ({ status: 0, stdout }) } as unknown as MoveDeps);
    expect(own.carried).toEqual(['.claude', '.claude-old', 'node_modules/keep.txt']);
    expect(own.skipped).toEqual(['node_modules']);
  });

  it('shelve: a folder git ignores whole goes beside the clone once, with what git lists inside it', () => {
    const root = allOnServer();
    // Nothing of .claude/ under git, as in developer-portal-directus: git lists the folder and what is inside.
    git(root, 'rm', '-r', '-q', '--cached', '.claude');
    fs.rmSync(path.join(root, '.claude'), { recursive: true });
    write(path.join(root, '.gitignore'), '/.claude/memory/\n**/.claude/settings.local.json\n');
    git(root, 'add', '.gitignore');
    git(root, 'commit', '-q', '-m', 'ignore');
    git(root, 'push', '-q', path.join(base, 'server.git'), 'HEAD');
    git(root, 'fetch', '-q', path.join(base, 'server.git'), '+refs/heads/*:refs/remotes/origin/*');
    write(path.join(root, '.claude', 'memory', 'MEMORY.md'), '- note\n');
    write(path.join(root, '.claude', 'settings.local.json'), '{}\n');
    expect(shelve([root])).toBe(EXIT_MOVED);
    const set = `${onShelf(here)}.own/2026-10-27 shelve`;
    expect(json(path.join(set, 'state.json'))['files']).toEqual(['.claude']);
    expect(fs.readFileSync(path.join(set, 'files', '.claude', 'memory', 'MEMORY.md'), 'utf8')).toBe('- note\n');
    expect(fs.existsSync(path.join(set, 'files', '.claude', 'memory', 'memory'))).toBe(false);
    expect(fs.existsSync(path.join(onShelf(here), '.claude'))).toBe(false);
    expect(take({ sources: [onShelf(here)], group: undefined })).toBe(EXIT_MOVED);
    const back = path.join(desk(here), 'proj');
    expect(fs.readFileSync(path.join(back, '.claude', 'memory', 'MEMORY.md'), 'utf8')).toBe('- note\n');
    expect(fs.readFileSync(path.join(back, '.claude', 'settings.local.json'), 'utf8')).toBe('{}\n');
  });

  it('shelve and take carry a link to nowhere as a link: inside an ignored folder, and one already in place', () => {
    const root = allOnServer();
    // As trading-tools-bookmap (infra-hq shelve-own-broken-link): a local package whose target is not on this machine.
    git(root, 'rm', '-r', '-q', '--cached', 'node_modules');
    write(path.join(root, '.gitignore'), 'node_modules/\ncurrent\n');
    git(root, 'add', '.gitignore');
    git(root, 'commit', '-q', '-m', 'ignore');
    git(root, 'push', '-q', path.join(base, 'server.git'), 'HEAD');
    git(root, 'fetch', '-q', path.join(base, 'server.git'), '+refs/heads/*:refs/remotes/origin/*');
    fs.symlinkSync('../../lft-bookmap-client', path.join(root, 'node_modules', 'lft-bookmap-client'));
    fs.symlinkSync('/nowhere/current', path.join(root, 'current'));
    expect(shelve([root])).toBe(EXIT_MOVED);
    const files = `${onShelf(here)}.own/2026-10-27 shelve/files`;
    expect(fs.readlinkSync(path.join(files, 'node_modules', 'lft-bookmap-client'))).toBe('../../lft-bookmap-client');
    expect(fs.readlinkSync(path.join(files, 'current'))).toBe('/nowhere/current');
    // Syncthing brought the link back into the clone before the take: the same link — back, not a conflict.
    fs.symlinkSync('/nowhere/current', path.join(onShelf(here), 'current'));
    logs.length = 0;
    expect(take({ sources: [onShelf(here)], group: undefined })).toBe(EXIT_MOVED);
    const back = path.join(desk(here), 'proj');
    expect(fs.readlinkSync(path.join(back, 'node_modules', 'lft-bookmap-client'))).toBe('../../lft-bookmap-client');
    expect(fs.readlinkSync(path.join(back, 'current'))).toBe('/nowhere/current');
    expect(logs.join('\n')).toContain('✓ 2026-10-27 shelve: its own is back in the project');
  });

  it('take: a link to elsewhere already in place stays, and the set keeps its own link, named', () => {
    const root = allOnServer();
    write(path.join(root, '.gitignore'), 'current\n');
    git(root, 'add', '.gitignore');
    git(root, 'commit', '-q', '-m', 'ignore');
    git(root, 'push', '-q', path.join(base, 'server.git'), 'HEAD');
    git(root, 'fetch', '-q', path.join(base, 'server.git'), '+refs/heads/*:refs/remotes/origin/*');
    fs.symlinkSync('/nowhere/current', path.join(root, 'current'));
    expect(shelve([root])).toBe(EXIT_MOVED);
    fs.symlinkSync('/nowhere/other', path.join(onShelf(here), 'current'));
    logs.length = 0;
    expect(take({ sources: [onShelf(here)], group: undefined })).toBe(EXIT_FAILED);
    expect(fs.readlinkSync(path.join(desk(here), 'proj', 'current'))).toBe('/nowhere/other');
    expect(fs.readlinkSync(`${onShelf(here)}.own/2026-10-27 shelve/files/current`)).toBe('/nowhere/current');
    expect(logs.join('\n')).toContain('✗ 2026-10-27 shelve: not back — current;');
  });

  it('shelve of a clone on the shelf with its own inside: it goes beside the clone, nothing moves', () => {
    const root = allOnServer();
    expect(shelve([root])).toBe(EXIT_MOVED);
    const clone = onShelf(here);
    write(path.join(clone, 'draft.txt'), 'on the shelf\n');
    logs.length = 0;
    expect(shelve([clone], true)).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain(
      '~/Working/repos/example.com/grp/proj is on the shelf already — ⚠ its own: 1 uncommitted — beside it in proj.own/2026-10-27 shelve/',
    );
    expect(logs.join('\n')).toContain('dry run: nothing changed');
    expect(fs.existsSync(path.join(clone, 'draft.txt'))).toBe(true);
    logs.length = 0;
    expect(shelve([clone])).toBe(EXIT_MOVED);
    expect(fs.existsSync(path.join(clone, 'draft.txt'))).toBe(false);
    expect(sh(clone, 'git status --porcelain')).toBe('');
    expect(fs.existsSync(`${clone}.own/2026-10-27 shelve/work.bundle`)).toBe(true);
    for (const home of [here, m3]) expect(scansLog(home)).toContain('repos|example.com/grp/proj.own\n');
    expect(logs.join('\n')).not.toContain('vdx shelve —');
    logs.length = 0;
    expect(shelve([clone])).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain('is on the shelf already, nothing of its own — nothing to do');
    expect(take({ sources: [clone], group: undefined })).toBe(EXIT_MOVED);
    expect(fs.readFileSync(path.join(desk(here), 'proj', 'draft.txt'), 'utf8')).toBe('on the shelf\n');
  });

  it('shelve without a server branch: its own stays inside the clone, untouched, and is named', () => {
    write(path.join(projDir(here), 'draft.txt'), 'mine\n');
    expect(shelve([projDir(here)])).toBe(EXIT_MOVED);
    expect(fs.existsSync(path.join(onShelf(here), 'draft.txt'))).toBe(true);
    expect(fs.existsSync(`${onShelf(here)}.own`)).toBe(false);
    expect(logs.join('\n')).toContain('⚠ its own stays inside the clone: no server branch to put it on');
  });

  it('take: a second clone with ignored files only — they go beside it, the link takes its place', () => {
    secondClone();
    write(path.join(onShelf(here), '.gitignore'), '.env\n');
    git(onShelf(here), 'add', '.gitignore');
    git(onShelf(here), 'commit', '-q', '-m', 'ignore');
    git(onShelf(here), 'push', '-q', path.join(base, 'server.git'), 'HEAD');
    git(onShelf(here), 'fetch', '-q', path.join(base, 'server.git'), '+refs/heads/*:refs/remotes/origin/*');
    write(path.join(onShelf(here), '.env'), 'CLONE=1\n');
    fs.rmSync(onShelf(m3), { recursive: true });
    fs.cpSync(onShelf(here), onShelf(m3), { recursive: true });
    expect(take()).toBe(EXIT_MOVED);
    const kept = `${onShelf(here)}.own/2026-10-27 second clone`;
    expect(fs.readFileSync(path.join(kept, 'files', '.env'), 'utf8')).toBe('CLONE=1\n');
    for (const home of [here, m3]) expect(fs.lstatSync(onShelf(home)).isSymbolicLink()).toBe(true);
    expect(logs.join('\n')).toContain(
      'files git ignores, which Syncthing carries, go beside it into proj.own/2026-10-27 second clone/: .env',
    );
  });

  it('vdx move of a desk project names its link on the shelf, which would lead to the old place', () => {
    expect(take()).toBe(EXIT_MOVED);
    const from = path.join(desk(here), 'GA', 'proj');
    const d = deps();
    logs.length = 0;
    expect(
      runMove(
        {
          sources: [from],
          folder: path.join(desk(here), 'SPACE'),
          dryRun: true,
          notesFor: (root, environment) => deskLinkNotes(root, environment, d),
        },
        d,
      ),
    ).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain(
      "shelf: the link ~/Working/repos/example.com/grp/proj leads here and would lead to the old place — vdx take '~/Working/desk/GA/proj' --in <group> moves it with the link",
    );
  });

  it('the profile takes move.desk and move.shelf as paths', () => {
    expect(parseEnvironment('move:\n  desk: /d\n  shelf: /s\n', 'p').move?.desk).toBe('/d');
    expect(() => parseEnvironment('move:\n  desk: [x]\n', 'p')).toThrow('move.desk must be a path');
  });
});

describe('move.after in the profile', () => {
  it('takes a list of named commands; a command is required', () => {
    expect(parseEnvironment('move:\n  after:\n    - name: e\n      command: x\n', 'p').move?.after).toHaveLength(1);
    expect(() => parseEnvironment('move:\n  after:\n    - name: e\n', 'p')).toThrow('move.after[0].command');
    expect(() => parseEnvironment('move: [x]\n', 'p')).toThrow('move must be a mapping');
  });
});

// nas-info `vdx-move-zoxide-paths` (2026-11-19), the owner: «vdx move не помешает научить ещё и в "z" находить и
// менять пути». A fake zoxide keeps its list in a file and logs what it is asked.
describe("zoxide's paths follow the move", () => {
  let dir: string;
  beforeEach(() => (dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-zoxide-')))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const run = (script: string, withZoxide = true) => {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, 'zoxide'),
      '#!/bin/sh\ncase "$1" in\n  query) cat "$ZO_LIST";;\n  add|remove) echo "$*" >> "$ZO_LOG";;\nesac\n',
      { mode: 0o755 },
    );
    const res = spawnSync('sh', ['-c', script], {
      encoding: 'utf8',
      env: {
        PATH: withZoxide ? `${bin}:/usr/bin:/bin` : '/usr/bin:/bin',
        HOME: dir,
        ZO_LIST: path.join(dir, 'list'),
        ZO_LOG: path.join(dir, 'log'),
      },
    });
    const log = fs.existsSync(path.join(dir, 'log')) ? fs.readFileSync(path.join(dir, 'log'), 'utf8') : '';
    return { out: res.stdout.trim(), log };
  };

  it('moves the old place and its subfolders with their scores; drops one gone; leaves others alone', () => {
    const from = path.join(dir, 'AI Projects', 'proj');
    const to = path.join(dir, 'repos', 'proj');
    fs.mkdirSync(path.join(to, 'cli', 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'list'),
      [
        `2529.2 ${from}`,
        `  40.0 ${from}/cli/src`,
        `   4.0 ${from}/gone`,
        `   8.0 ${from}-other`,
        `  12.5 ${path.join(dir, 'elsewhere')}`,
      ].join('\n') + '\n',
    );
    const r = run(zoxideScript(from, to, dir));
    expect(r.out).toBe('2 1');
    expect(r.log.split('\n').filter(Boolean)).toEqual([
      `add --score 2529.2 -- ${to}`,
      `remove -- ${from}`,
      `add --score 40.0 -- ${to}/cli/src`,
      `remove -- ${from}/cli/src`,
      `remove -- ${from}/gone`,
    ]);
  });

  it('a link left at the old place is not the old place: the paths move', () => {
    const from = path.join(dir, 'old');
    const to = path.join(dir, 'new');
    fs.mkdirSync(to);
    fs.symlinkSync('new', from);
    fs.writeFileSync(path.join(dir, 'list'), `  10.0 ${from}\n`);
    expect(run(zoxideScript(from, to, dir)).out).toBe('1 0');
  });

  it('skips a machine without zoxide, without the new place, or that keeps its copy in the old place', () => {
    const from = path.join(dir, 'old');
    const to = path.join(dir, 'new');
    expect(run(zoxideScript(from, to, dir), false).out).toBe('skip no zoxide');
    expect(run(zoxideScript(from, to, dir)).out).toBe('skip not here');
    fs.mkdirSync(to);
    fs.mkdirSync(from);
    expect(run(zoxideScript(from, to, dir)).out).toBe('skip the old place stays');
    expect(run(zoxideScript(from, to, dir)).log).toBe('');
  });
});
