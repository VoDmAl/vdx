import { beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { agentTrees, guardWorktree } from '../../src/worktree-guard.ts';
import { tmpDir } from './tmp.ts';

// Two machines with one project: `.git` is the same on both, a tree of .claude/worktrees is on one.
describe('git worktree prune and remove, with a tree on another machine (vdx-ai-predictable DL #39)', () => {
  let here: string;
  let far: string;
  let root: string;
  let asked: string[];
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: 'pipe' });
  const tree = (home: string, name: string) => path.join(home, 'desk', 'proj', '.claude', 'worktrees', name);
  const add = (name: string) => git('worktree', 'add', '-q', '-b', name, tree(here, name));
  /** What Syncthing makes of a tree made there: its record here, its files not. */
  const moveFar = (name: string) => {
    fs.mkdirSync(path.dirname(tree(far, name)), { recursive: true });
    fs.renameSync(tree(here, name), tree(far, name));
  };
  const guard = (command: string, over: { silent?: boolean; env?: NodeJS.ProcessEnv; machines?: string[] } = {}) => {
    const answer = guardWorktree(JSON.stringify({ tool_name: 'Bash', cwd: root, tool_input: { command } }), {
      env: over.env ?? {},
      home: here,
      machines: over.machines ?? ['far'],
      ask: (machine, script) => {
        asked.push(machine);
        if (over.silent) return { status: 255, stdout: '' };
        const r = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: far } });
        return { status: r.status ?? 1, stdout: r.stdout };
      },
    });
    if (answer === null) return null;
    const { hookSpecificOutput: said } = JSON.parse(answer) as { hookSpecificOutput: Record<string, string> };
    expect(said).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
    return said['permissionDecisionReason']!;
  };

  beforeEach(() => {
    here = fs.realpathSync(tmpDir('vdx-wt-here-'));
    far = fs.realpathSync(tmpDir('vdx-wt-far-'));
    root = path.join(here, 'desk', 'proj');
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(path.join(far, 'desk', 'proj', '.git'), { recursive: true });
    asked = [];
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one');
  });

  it('refuses the prune that deletes the record of a tree living there, and git would have deleted it', () => {
    add('fix-one');
    add('fix-two');
    moveFar('fix-two');
    expect(agentTrees(path.join(root, '.git')).map((t) => [t.name, t.here])).toEqual([
      ['fix-one', true],
      ['fix-two', false],
    ]);
    const why = guard('git fetch && git worktree prune -v');
    expect(why).toContain('fix-two: its files are on far, not here.');
    expect(why).not.toContain('fix-one');
    expect(why).toContain('VDX_WORKTREE_ANYWAY=1');
    expect(guard(`cd / && git -C ${root} worktree prune`)).toContain('fix-two');
    expect(guard(`git worktree remove --force .claude/worktrees/fix-two`)).toContain('fix-two');
    expect(guard('git worktree remove fix-two')).toContain('fix-two');
    // The record may have another name than the folder: a person sees the folder's.
    fs.renameSync(path.join(root, '.git', 'worktrees', 'fix-two'), path.join(root, '.git', 'worktrees', 'proj-2'));
    expect(guard('git worktree prune')).toContain('fix-two: its files are on far, not here.');
    git('worktree', 'prune');
    expect(agentTrees(path.join(root, '.git')).map((t) => t.name)).toEqual(['fix-one']);
  });

  it('a tree of one name on both: the copy here goes by its folder, not by the record', () => {
    add('fix-one');
    fs.cpSync(tree(here, 'fix-one'), tree(far, 'fix-one'), { recursive: true });
    const why = guard('git worktree remove .claude/worktrees/fix-one');
    expect(why).toContain('fix-one: its files are on far too.');
    expect(why).toContain(`rm -r ${tree(here, 'fix-one')} `);
    expect(why).toContain('`git status`');
  });

  it('a machine that does not answer, or has no project there now: refused only for a tree that is not here', () => {
    add('fix-one');
    add('fix-two');
    moveFar('fix-two');
    expect(guard('git worktree prune', { silent: true })).toContain(
      'fix-two: not here, and far does not say whether it is there.',
    );
    expect(guard('git worktree remove fix-one', { silent: true })).toBeNull();
    fs.rmSync(path.join(far, 'desk', 'proj', '.git'), { recursive: true });
    expect(guard('git worktree prune')).toContain('far does not say');
  });

  it('runs what deletes no such record, and asks nobody for it', () => {
    add('fix-one');
    for (const command of [
      'git worktree list',
      'git worktree prune',
      'git worktree prune --dry-run',
      'git worktree add ../x',
      'echo "git worktree prune"',
      `ssh far 'git worktree prune'`,
      'git -C "$UNSET" worktree prune',
    ])
      expect(guard(command), command).toBeNull();
    add('fix-two');
    moveFar('fix-two');
    expect(guard('git worktree prune -n')).toBeNull();
    expect(guard('VDX_WORKTREE_ANYWAY=1 git worktree prune')).toBeNull();
    expect(guard('git worktree prune', { env: { VDX_WORKTREE_ANYWAY: '1' } })).toBeNull();
    expect(guard('git worktree prune', { machines: [] })).toBeNull();
    expect(asked).toEqual([]);
    // Its files are nowhere: a record nobody needs goes.
    fs.rmSync(tree(far, 'fix-two'), { recursive: true });
    expect(guard('git worktree prune')).toBeNull();
    expect(asked).toEqual(['far']);
    // Agents' trees alone: any other lies where Syncthing carries it with the rest.
    git('worktree', 'add', '-q', '-b', 'plain', path.join(here, 'desk', 'proj-plain'));
    expect(guard('git worktree remove ../proj-plain')).toBeNull();
  });
});

describe('the plugin: the hook on git worktree', { timeout: 30_000 }, () => {
  it('clone-place.sh refuses the prune with the answer of the other machine, asked over ssh', () => {
    const home = fs.realpathSync(tmpDir('vdx-wt-hook-'));
    const root = path.join(home, 'desk', 'proj');
    const there = path.join(home, 'far-home');
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
    for (const d of [root, path.join(home, 'bin'), path.join(there, 'desk', 'proj', '.git')])
      fs.mkdirSync(d, { recursive: true });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one');
    git('worktree', 'add', '-q', '-b', 'fix', path.join(root, '.claude', 'worktrees', 'fix'));
    fs.mkdirSync(path.join(there, 'desk', 'proj', '.claude', 'worktrees'), { recursive: true });
    fs.renameSync(
      path.join(root, '.claude', 'worktrees', 'fix'),
      path.join(there, 'desk', 'proj', '.claude', 'worktrees', 'fix'),
    );
    const bin = (name: string, body: string) =>
      fs.writeFileSync(path.join(home, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    bin('vdx', `exec '${process.execPath}' '${path.resolve(__dirname, '..', '..', 'bin', 'vdx.cjs')}' "$@"`);
    bin('ssh', `for last; do :; done; HOME='${there}' exec /bin/sh -c "$last"`);
    fs.writeFileSync(path.join(home, 'env.yaml'), 'agent: { command: claude }\nsession: { machines: [near, far] }\n');
    const hook = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'clone-place.sh');
    const r = spawnSync('/bin/sh', [hook], {
      input: JSON.stringify({ cwd: root, tool_name: 'Bash', tool_input: { command: 'git worktree prune' } }),
      encoding: 'utf8',
      env: {
        PATH: `${path.join(home, 'bin')}:/usr/bin:/bin`,
        HOME: home,
        VDX_HOST: 'near',
        VDX_ENVIRONMENT: path.join(home, 'env.yaml'),
      },
    });
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.stdout).toContain('"permissionDecision":"deny"');
    expect(r.stdout).toContain('fix: its files are on far, not here.');
  });
});
