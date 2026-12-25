import { beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { clonesIn, guardClone } from '../../src/clone-guard.ts';
import { tmpDir } from './tmp.ts';

const SSH = 'ssh://git@git.example.com:7999/ftc/txauth.git';

describe('vdx clone --hook', () => {
  const HOME = '/home/u';
  const folders = (command: string, cwd: string | null = '/w') =>
    clonesIn(command, { cwd, home: HOME, vars: { HOME, SP: '/tmp/sp' } }).map((c) => c.folder);

  it('reads the folder a clone makes out of the command', () => {
    for (const [command, folder] of [
      [`git clone ${SSH}`, '/w/txauth'],
      [`git clone ${SSH} "$HOME/AI Projects/GA/txauth"`, `${HOME}/AI Projects/GA/txauth`],
      [`git clone ${SSH} ~/AI\\ Projects/x`, `${HOME}/AI Projects/x`],
      [`mkdir -p /a && cd /a && git clone --depth 1 -b dev ${SSH} 2>&1 | tail -3`, '/a/txauth'],
      [`(cd /a; ls); git clone ${SSH}`, '/w/txauth'],
      [`git -C /a -c x.y=z clone ${SSH} b`, '/a/b'],
      [`D=/q/r\ngit clone ${SSH} "$D/t"`, '/q/r/t'],
      [`git clone ${SSH} \${SP}/t`, '/tmp/sp/t'],
      [`if true; then GIT_SSH_COMMAND='ssh -i k' timeout 60 git clone ${SSH}; fi`, '/w/txauth'],
      [`bash -c 'cd /b && git clone ${SSH}'`, '/b/txauth'],
      ['gh repo clone VoDmAl/vdx -- --depth 1', '/w/vdx'],
    ] as const)
      expect(folders(command), command).toEqual([folder]);
  });

  it('takes no text for a clone, and leaves what it cannot work out', () => {
    for (const command of [
      `echo "git clone ${SSH} /a"`,
      `git commit -m 'say git clone ${SSH} in the README'`,
      `cat > /x.md <<'EOF'\ngit clone ${SSH} /a\nEOF\nls`,
      `ssh lft 'git clone ${SSH} /a'`,
      `# git clone ${SSH} /a`,
      `git clone ${SSH} "$(mktemp -d)/x"`,
      `git clone ${SSH} "$UNSET/x"`,
      `cd "$UNSET" && git clone ${SSH}`,
      `git clone --mirror ${SSH} /a`,
      'git clone /srv/x.git /a',
      `VDX_CLONE_ANYWHERE=1 git clone ${SSH} /a`,
      `grep -rn "git clone" .`,
    ])
      expect(folders(command), command).toEqual([]);
  });

  // The test's home lies in the machine's temporary folder, where any clone is free: the guard is told of another one.
  const guard = (command: string, over: { cwd?: string; env?: NodeJS.ProcessEnv; shelf?: string } = {}) => {
    const answer = guardClone(
      JSON.stringify({
        tool_name: 'Bash',
        cwd: over.cwd ?? path.join(home, 'AI Projects', 'proj'),
        tool_input: { command },
      }),
      { move: { desk: path.join(home, 'desk'), shelf: over.shelf ?? path.join(home, 'repos') } },
      { env: over.env ?? {}, home, temporary: [path.join(home, 'tmp')] },
    );
    return answer === null
      ? null
      : (JSON.parse(answer) as { hookSpecificOutput: Record<string, string> }).hookSpecificOutput;
  };
  let home: string;
  beforeEach(() => {
    home = tmpDir('vdx-guard-home-');
    for (const d of ['repos', 'desk/GA', 'AI Projects/GA', 'AI Projects/proj/.git', 'AI Projects/plain'])
      fs.mkdirSync(path.join(home, d), { recursive: true });
    fs.symlinkSync(path.join(home, 'repos'), path.join(home, 'AI Projects', 'shelf-link'));
  });

  it('refuses a clone past the shelf and the desk and names the command, the group too', () => {
    const answer = guard(`git clone ${SSH} "$HOME/AI Projects/GA/txauth"`);
    expect(answer).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
    expect(answer!['permissionDecisionReason']).toContain('~/AI Projects/GA/txauth is past the shelf and the desk');
    expect(answer!['permissionDecisionReason']).toContain(`vdx clone ${SSH}`);
    expect(answer!['permissionDecisionReason']).toContain('--link GA');
    expect(guard(`git clone ${SSH} ../txauth`)).not.toBeNull();
    expect(guard(`cd ~ && git clone ${SSH}`)).not.toBeNull();
  });

  it('leaves the shelf, the desk, a temporary or hidden folder and a folder inside a project alone', () => {
    for (const command of [
      `git clone ${SSH} ~/repos/x/y`,
      `git clone ${SSH} ~/AI\\ Projects/shelf-link/y`,
      `git clone ${SSH} ~/desk/GA/y`,
      `git clone ${SSH} ~/tmp/scratchpad/y`,
      `git clone ${SSH} ~/.tmux/plugins/y`,
      `git clone ${SSH}`,
      `git clone ${SSH} vendor/y`,
      'git status',
    ])
      expect(guard(command), command).toBeNull();
    const plain = path.join(home, 'AI Projects', 'plain');
    expect(guard(`git clone ${SSH} sub`, { cwd: plain, env: { CLAUDE_PROJECT_DIR: plain } })).toBeNull();
    expect(guard(`git clone ${SSH} ~/x`, { env: { VDX_CLONE_ANYWHERE: '1' } })).toBeNull();
    // A session in the home itself makes no folder of it a project's.
    expect(guard(`git clone ${SSH} ~/x`, { env: { CLAUDE_PROJECT_DIR: home } })).not.toBeNull();
    expect(guard(`git clone ${SSH} ~/x`, { shelf: path.join(home, 'unmounted') })).toBeNull();
  });
});

// The plugin's hook as Claude Code runs it, with this checkout's vdx on PATH, or an older one.
describe('the plugin: the hook on git clone, the line at the start', { timeout: 30_000 }, () => {
  const plugin = path.resolve(__dirname, '..', '..', '..', 'plugin');
  const cli = path.resolve(__dirname, '..', '..', 'bin', 'vdx.cjs');
  let dir: string;
  const vdx = (body: string) => fs.writeFileSync(path.join(dir, 'bin', 'vdx'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const profile = (text: string) => fs.writeFileSync(path.join(dir, 'env.yaml'), text);
  const env = () => ({
    PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin`,
    HOME: dir,
    // Not /tmp: that one is free by its name.
    TMPDIR: path.join(dir, 'tmp'),
    VDX_ENVIRONMENT: path.join(dir, 'env.yaml'),
  });
  const hook = (command: string) => {
    const r = spawnSync('/bin/sh', [path.join(plugin, 'scripts', 'clone-place.sh')], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: '/', tool_name: 'Bash', tool_input: { command } }),
      encoding: 'utf8',
      env: env(),
    });
    expect([r.status, r.stderr], command).toEqual([0, '']);
    return r.stdout;
  };
  const STRAY = `git clone ${SSH} /srv/projects/txauth`;

  beforeEach(() => {
    dir = tmpDir('vdx-guard-');
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.mkdirSync(path.join(dir, 'repos'));
    vdx(`echo "$*" >> '${dir}/calls'; exec '${process.execPath}' '${cli}' "$@"`);
    profile('agent: { command: claude }\nmove: { desk: ~/desk, shelf: ~/repos }\n');
  });

  it('refuses the stray clone; a call that names none starts no vdx', () => {
    const answer = JSON.parse(hook(STRAY)) as { hookSpecificOutput: Record<string, string> };
    expect(answer.hookSpecificOutput['permissionDecision']).toBe('deny');
    expect(answer.hookSpecificOutput['permissionDecisionReason']).toContain(`vdx clone ${SSH}`);
    expect(hook(`git clone ${SSH} /tmp/txauth`)).toBe('');
    fs.rmSync(path.join(dir, 'calls'));
    expect(hook('git status && ls')).toBe('');
    expect(fs.existsSync(path.join(dir, 'calls'))).toBe(false);
  });

  it('says nothing with a vdx that has no clone yet, with none, and where the profile names no shelf', () => {
    // 0.86.0 on `vdx clone --hook`: the usage on stderr, exit 1.
    vdx('echo "vdx: unknown command \\"clone\\"" >&2; exit 1');
    expect(hook(STRAY)).toBe('');
    vdx(`exec '${process.execPath}' '${cli}' "$@"`);
    profile('agent: { command: claude }\n');
    expect(hook(STRAY)).toBe('');
    fs.rmSync(path.join(dir, 'bin', 'vdx'));
    expect(hook(STRAY)).toBe('');
  });

  it('hooks.json runs it before Bash, with a time limit', () => {
    const { hooks } = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks', 'hooks.json'), 'utf8')) as {
      hooks: Record<string, unknown>;
    };
    const command = '"${CLAUDE_PLUGIN_ROOT}"/scripts/clone-place.sh';
    expect(hooks['PreToolUse']).toEqual([{ matcher: 'Bash', hooks: [{ type: 'command', command, timeout: 10 }] }]);
  });

  it('vdx ai --check names vdx clone where the profile has a shelf that is here, and nowhere else', () => {
    const check = () =>
      spawnSync(process.execPath, [cli, 'ai', '--check', dir], { encoding: 'utf8', env: env() }).stdout;
    expect(check()).toContain('· a new clone: `vdx clone <url>`, not `git clone`');
    fs.rmdirSync(path.join(dir, 'repos'));
    expect(check()).toMatch(/^vdx ai: (?![\s\S]*vdx clone)/);
    fs.mkdirSync(path.join(dir, 'repos'));
    profile('agent: { command: claude }\n');
    expect(check()).toMatch(/^vdx ai: (?![\s\S]*vdx clone)/);
  });
});
