import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectDirName } from '../../src/conversations.ts';
import { tmpDir } from './tmp.ts';

const CLI_ROOT = path.resolve(__dirname, '..', '..');
const BIN = path.join(CLI_ROOT, 'bin', 'vdx.cjs');

function vdx(...args: string[]) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
}

function vdxEnv(env: NodeJS.ProcessEnv, ...args: string[]) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

describe('vdx --version', () => {
  it('prints the package version to stdout and exits 0', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(CLI_ROOT, 'package.json'), 'utf8')) as { version: string };
    const r = vdx('--version');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${pkg.version}\n`);
    expect(r.stderr).toBe('');
  });

  it('is listed in the usage', () => {
    const r = vdx();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('vdx --version');
  });
});

// On macOS a pipe takes Node's writes asynchronously, and `process.exit` right after a large write cuts it: the JSON of
// `vdx ai --list --json` for echelon came cut at 55 KB (2026-11-27), and `--report` — 50 KB there — is read over ssh
// the same way: cut, it would read as a machine with an older vdx.
describe('vdx ai output through a pipe comes whole', () => {
  it('--report of a project with many transcripts', () => {
    const dir = tmpDir('vdx-pipe-');
    try {
      const root = path.join(dir, 'proj');
      fs.mkdirSync(root);
      const transcripts = path.join(dir, 'cc', 'projects', projectDirName(root));
      fs.mkdirSync(transcripts, { recursive: true });
      // ~75 bytes of the report each: 1500 of them are well past a pipe's 64 KB.
      for (let i = 0; i < 1500; i++)
        fs.writeFileSync(
          path.join(transcripts, `${i.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000.jsonl`),
          '{"type":"user"}\n',
        );
      const profile = path.join(dir, 'env.yaml');
      fs.writeFileSync(profile, 'schema_version: "0.1"\nagent:\n  command: claude\nsession: {multiplexer: none}\n');
      const r = vdxEnv(
        { VDX_ENVIRONMENT: profile, CLAUDE_CONFIG_DIR: path.join(dir, 'cc'), VDX_HOST: 'm3', TMUX_TMPDIR: dir },
        'ai',
        root,
        '--report',
      );
      expect(r.status).toBe(0);
      expect(r.stdout.length).toBeGreaterThan(70_000);
      const report = JSON.parse(r.stdout) as { transcripts: unknown[] };
      expect(report.transcripts).toHaveLength(1500);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('vdx ai --help and unknown options', () => {
  // A profile whose agent would start for real: without a terminal runAi refuses
  // with "no terminal", so a run that should not have happened shows up as that.
  const env = () => {
    const dir = tmpDir('vdx-cli-');
    const profile = path.join(dir, 'env.yaml');
    fs.writeFileSync(profile, 'schema_version: "0.1"\nagent:\n  command: claude\n');
    return { VDX_HOST: 'zz-self', VDX_ENVIRONMENT: profile };
  };

  it('prints the help and exits 0, for --help and -h, starting nothing', () => {
    for (const args of [['--help'], ['-h'], [CLI_ROOT, '--help'], ['--dry-run', '-h']]) {
      const r = vdxEnv(env(), 'ai', ...args);
      expect(r.status, args.join(' ')).toBe(0);
      expect(r.stdout).toContain('Usage: vdx ai[@host]');
      expect(r.stdout).toContain('agent.when[]');
      expect(r.stdout).not.toContain('vdx ai — ');
      expect(r.stderr).toBe('');
    }
  });

  it('answers --help here, for any @host — nothing reaches ssh', () => {
    const r = vdxEnv(env(), 'ai@zz-elsewhere', '--help');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Usage: vdx ai[@host]');
    expect(r.stderr).toBe('');
  });

  it('--model is for --check alone: a start with it is refused, not started without it', () => {
    const r = vdx('ai', '--model', 'claude-one-5', '--dry-run');
    expect([r.status, r.stdout]).toEqual([2, '']);
    expect(r.stderr).toContain('--model goes with --check');
  });

  it('refuses an unknown option before the plan, even with --dry-run', () => {
    // After a bare flag, parseArgs takes `-x` for that flag's value.
    for (const bad of ['--hlep', '-x', '--version']) {
      for (const args of [
        [bad, '--dry-run'],
        ['--dry-run', bad],
      ]) {
        const r = vdxEnv(env(), 'ai', CLI_ROOT, ...args);
        expect(r.status, args.join(' ')).toBe(2);
        expect(r.stderr).toContain(`unknown option ${bad}`);
        expect(r.stderr).toContain('vdx ai --help');
        expect(r.stdout).toBe('');
      }
    }
  }, 30_000); // 6 starts of the CLI

  // `-y` is `--yes`, as Linux tools have it (vdx-ai-predictable DL #29), wherever it stands.
  it('-y is --yes: with --no-input, the usage error that names both', () => {
    for (const args of [
      ['-y', '--no-input'],
      ['--no-input', '-y'],
    ]) {
      const r = vdxEnv(env(), 'ai', CLI_ROOT, ...args);
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr).toContain('--yes answers every question, --no-input puts none — pick one');
    }
  }, 30_000);

  it('refuses a second path instead of dropping it', () => {
    const r = vdxEnv(env(), 'ai', CLI_ROOT, os.tmpdir(), '--dry-run');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(`unexpected argument ${os.tmpdir()}`);
    expect(r.stdout).toBe('');
  });

  it('--check takes only the path — no other flag, no @host', () => {
    for (const [cmd, ...args] of [
      ['ai', '--check', '--dry-run'],
      ['ai', '--restart', '--check'],
      ['ai@zz-elsewhere', '--check'],
    ]) {
      const r = vdxEnv(env(), cmd!, ...args);
      expect(r.status, [cmd, ...args].join(' ')).toBe(2);
      expect(r.stderr).toContain('--check takes only the project path');
      expect(r.stdout).toBe('');
    }
  }, 20_000); // 3 starts of the CLI

  it('--focused <word>: a folder, with no path named, is the path; any other word is the topic', () => {
    const dir = tmpDir('vdx-cli-focused-');
    const asPath = vdxEnv(env(), 'ai', '--focused', dir, '--dry-run');
    expect(asPath.status).toBe(0);
    expect(asPath.stdout).toContain(`vdx ai — ${dir}\n`);
    expect(asPath.stdout).toContain('topic:    — none');
    // --detach: a start, never a change of the topic of the session these tests may run in.
    // The profile has no tmux, and a topic lives in the tmux pane: refused, the topic named as such.
    for (const args of [
      [dir, '--focused', 'release 0.41'],
      [dir, '--focused', dir],
      ['--focused=release 0.41', dir],
    ]) {
      const r = vdxEnv(env(), 'ai', ...args, '--detach', '--dry-run');
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr).toContain("a topic lives in the agent's tmux pane");
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }, 20_000); // 4 starts of the CLI

  it('--beside goes with a new focused session only', () => {
    const id = '11111111-2222-4333-8444-555555555555';
    for (const args of [
      [CLI_ROOT, '--beside', '--dry-run'],
      [CLI_ROOT, '--focused', '--conversation', id, '--beside', '--dry-run'],
    ]) {
      const r = vdxEnv(env(), 'ai', ...args);
      expect([r.status, r.stdout], args.join(' ')).toEqual([2, '']);
      expect(r.stderr).toContain('--beside starts a new focused session next to those at work');
    }
  }, 20_000); // 2 starts of the CLI

  it('--prompt goes with --focused only, and takes text', () => {
    for (const args of [
      [CLI_ROOT, '--prompt', 'do it', '--dry-run'],
      [CLI_ROOT, '--focused', 'step', '--prompt', '  ', '--dry-run'],
    ]) {
      const r = vdxEnv(env(), 'ai', ...args);
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr).toContain('--prompt is the first message of a new focused session');
    }
  });

  it('still accepts --resume, a no-op since 0.13', () => {
    const r = vdxEnv(env(), 'ai', CLI_ROOT, '--resume', '--dry-run');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('vdx ai — ');
  });
});

describe('every command: --help, unknown options, stray arguments', () => {
  const COMMANDS = [
    'audit',
    'init',
    'publish',
    'push',
    'doctor',
    'ai',
    'clone',
    'up',
    'down',
    'build',
    'test',
    'check',
    'fix',
  ];
  // A project init would write mise.toml for and a verb would run in: if an
  // argument is misread, the command shows up as a file or as a mise run.
  let dir: string;
  const inDir = (...args: string[]) =>
    spawnSync(process.execPath, [BIN, ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, VDX_ENVIRONMENT: path.join(dir, 'none.yaml') },
    });

  beforeEach(() => {
    dir = tmpDir('vdx-cli-cmd-');
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"p","scripts":{"test":"echo hi"}}\n');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('vdx --help, -h and help print the usage to stdout and exit 0', () => {
    for (const flag of ['--help', '-h', 'help']) {
      const r = inDir(flag);
      expect(r.status, flag).toBe(0);
      expect(r.stdout).toContain('vdx <command> --help');
      expect(r.stderr).toBe('');
    }
  });

  it('a path after a flag that takes none keeps its place: vdx move --dry-run <project> <folder>', () => {
    fs.writeFileSync(path.join(dir, 'none.yaml'), 'agent: { command: claude }\n');
    const r = inDir('move', '--dry-run', path.join(dir, 'no-project'), path.join(dir, 'folder'));
    expect(r.stderr).toContain('no-project: no such folder');
    expect(r.stderr).not.toContain('/folder: no such folder');
  });

  it('names an unknown command', () => {
    const r = inDir('tset');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('unknown command "tset"');
  });

  it('<command> --help prints its usage and runs nothing', () => {
    for (const cmd of COMMANDS) {
      for (const flag of ['--help', '-h']) {
        const r = inDir(cmd, flag);
        expect(r.status, `${cmd} ${flag}`).toBe(0);
        expect(r.stdout.startsWith(`Usage: vdx ${cmd}`), `${cmd} ${flag}`).toBe(true);
        expect(r.stderr, `${cmd} ${flag}`).toBe('');
      }
    }
    expect(fs.existsSync(path.join(dir, 'mise.toml'))).toBe(false);
  }, 60_000); // 24 starts of the CLI, ~0.6 s each — past the default 5 s on a loaded machine

  it('<command> refuses an unknown option with exit 2 and runs nothing', () => {
    for (const cmd of COMMANDS) {
      const r = inDir(cmd, '--hlep');
      expect(r.status, cmd).toBe(2);
      expect(r.stderr, cmd).toContain(`vdx ${cmd}: unknown option --hlep`);
      expect(r.stderr, cmd).toContain(`vdx ${cmd} --help`);
      expect(r.stdout, cmd).toBe('');
    }
    expect(fs.existsSync(path.join(dir, 'mise.toml'))).toBe(false);
  }, 30_000); // 12 starts of the CLI

  it('refuses a stray argument and a value flag without its value', () => {
    for (const [args, message] of [
      [['doctor', '.', 'extra'], 'unexpected argument extra'],
      [['down', 'extra'], 'unexpected argument extra'],
      [['init', '.', 'extra'], 'unexpected argument extra'],
      [['audit', '--stack'], '--stack needs a value'],
      [['init', '--baseline', '--dry-run'], '--baseline needs a value'],
      [['ai', '--json'], '--json goes with --list'],
      [['ai', '--list', '--json', '--find', 'x'], '--json goes with --list (not --find)'],
    ] as const) {
      const r = inDir(...args);
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr).toContain(message);
    }
    expect(fs.existsSync(path.join(dir, 'mise.toml'))).toBe(false);
  });

  it('vdx push outside a repository: nowhere to push, exit 2', () => {
    const r = inDir('push');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('vdx push: HEAD is not on a branch');
  });

  it('gives back the path after a flag that takes no value', () => {
    const other = tmpDir('vdx-cli-other-');
    fs.writeFileSync(path.join(other, 'package.json'), '{"name":"other"}\n');
    const r = inDir('init', '--force', other);
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(other, 'mise.toml'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'mise.toml'))).toBe(false);
    fs.rmSync(other, { recursive: true, force: true });
  });
});

describe('vdx ai@host', () => {
  it('refuses a host that is not a host name — nothing reaches ssh', () => {
    for (const bad of ['-oProxyCommand=x', '', 'a b']) {
      const r = vdx(`ai@${bad}`, '--dry-run');
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('is not a host name');
    }
  });

  it("runs here when the host is this machine's own label", () => {
    const profile = path.join(tmpDir('vdx-cli-'), 'env.yaml');
    fs.writeFileSync(profile, 'schema_version: "0.1"\nagent:\n  command: claude\n');
    const r = vdxEnv({ VDX_HOST: 'zz-self', VDX_ENVIRONMENT: profile }, 'ai@zz-self', CLI_ROOT, '--dry-run');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('vdx ai — ');
    expect(r.stderr).not.toContain('→ zz-self');
  });
});

describe('vdx publish without a terminal', () => {
  it('releases nothing and names the command for the person’s terminal — before any check', () => {
    // A package in an empty directory: past the refusal the pre-flight would ask npm and git.
    const dir = tmpDir('vdx-cli-publish-');
    const pkg = '{"name":"p","version":"1.0.0"}\n';
    fs.writeFileSync(path.join(dir, 'package.json'), pkg);
    const r = spawnSync(process.execPath, [BIN, 'publish', 'minor'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('vdx publish: no terminal here');
    expect(r.stderr).toContain('Run it in your own terminal: vdx publish minor.');
    expect(r.stdout).toBe('');
    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).toBe(pkg);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
