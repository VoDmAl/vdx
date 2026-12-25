import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { type CloneDeps, type CloneInput, runClone } from '../../src/clone.ts';
import { EXIT_FAILED, EXIT_MOVED, EXIT_REFUSED, EXIT_USAGE } from '../../src/move-steps.ts';
import { tmpDir } from './tmp.ts';

// The server is a bare repository on this disk: git's insteadOf leads the addresses there, so origin keeps them as typed.
const SSH = 'ssh://git@git.example.com:7999/ftc/txauth.git';
const SAME = [
  SSH,
  'git@git.example.com:FTC/txauth.git',
  'https://git.example.com/scm/ftc/txauth.git',
  'https://user:secret@git.example.com/ftc/TXauth/',
];

let base: string;
let logs: string[];
let gitCalls: string[][];
const shelf = () => path.join(base, 'Working', 'repos');
const desk = () => path.join(base, 'Working', 'desk');
const place = () => path.join(shelf(), 'git.example.com', 'FTC', 'txauth');
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
const out = () => logs.join('\n');
/** Everything in Working but what is in the clones: a clone that broke off leaves none of it. */
const listing = () =>
  execFileSync('find', ['.', '-name', '.git', '-prune', '-o', '-print'], {
    cwd: path.join(base, 'Working'),
    encoding: 'utf8',
  })
    .split('\n')
    .sort()
    .join('\n');

const deps = (over: Partial<CloneDeps> = {}): CloneDeps => ({
  env: { VDX_ENVIRONMENT: path.join(base, 'env.yaml'), VDX_HOST: 'here' },
  home: base,
  interactive: false,
  log: (l) => logs.push(l),
  ask: () => null,
  sh: (script) => {
    const ran = spawnSync('sh', ['-c', script], { env: { ...process.env, HOME: base }, encoding: 'utf8' });
    return { status: ran.status ?? 1, stdout: ran.stdout };
  },
  ssh: () => null,
  hook: () => 0,
  restart: () => 0,
  sleep: () => {},
  today: '2026-12-24',
  git: (args) => {
    gitCalls.push(args);
    return spawnSync('git', args, { stdio: 'ignore' }).status ?? 1;
  },
  ...over,
});
const clone = (input: Partial<CloneInput> = {}, over: Partial<CloneDeps> = {}) =>
  runClone({ url: SSH, take: false, dryRun: false, ...input }, deps(over));
/** syncthing-caught-up answers this for every path, in the shape of its --json. */
const syncthing = (verdict: string, detail: string) => {
  const tool = path.join(base, '.local', 'bin', 'syncthing-caught-up');
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  const answer = JSON.stringify({ paths: [{ path: 'x', verdict, detail }], folders: {}, exit: 3 });
  fs.writeFileSync(tool, `#!/bin/sh\ncat <<'E'\n${answer}\nE\n`, { mode: 0o755 });
};

const saved = { global: process.env['GIT_CONFIG_GLOBAL'], path: process.env['PATH'] };
let server: string;
beforeAll(() => {
  const dir = tmpDir('vdx-clone-server-');
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'README.md'), 'txauth\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'init');
  server = path.join(dir, 'server.git');
  execFileSync('git', ['clone', '-q', '--bare', seed, server], { stdio: 'ignore' });
});
beforeEach(() => {
  base = fs.realpathSync(tmpDir('vdx-clone-'));
  logs = [];
  gitCalls = [];
  fs.writeFileSync(
    path.join(base, 'gitconfig'),
    `[url "${server}"]\n${SAME.map((u) => `\tinsteadOf = ${u}\n`).join('')}`,
  );
  process.env['GIT_CONFIG_GLOBAL'] = path.join(base, 'gitconfig');
  // The shelf spells the group its own way, as FTC on the stations.
  fs.mkdirSync(path.join(shelf(), 'git.example.com', 'FTC'), { recursive: true });
  fs.mkdirSync(path.join(desk(), 'GA'), { recursive: true });
  fs.writeFileSync(path.join(base, 'env.yaml'), 'move:\n  desk: ~/Working/desk\n  shelf: ~/Working/repos\n');
  // The station's own syncthing-caught-up is not asked: the tests' one is in ~/.local/bin, or none.
  process.env['PATH'] = (saved.path ?? '')
    .split(':')
    .filter((d) => !fs.existsSync(path.join(d, 'syncthing-caught-up')))
    .join(':');
});
afterEach(() => {
  process.env['PATH'] = saved.path;
  if (saved.global === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
  else process.env['GIT_CONFIG_GLOBAL'] = saved.global;
});

describe('vdx clone', { timeout: 30_000 }, () => {
  it('onto <shelf>/<host>/<group>/<repo>, the group as the shelf spells it; cloned beside the shelf, nothing left there', () => {
    expect(clone()).toEqual({ code: EXIT_MOVED, path: place() });
    expect(fs.readFileSync(path.join(place(), 'README.md'), 'utf8')).toBe('txauth\n');
    expect(git(place(), 'config', 'remote.origin.url')).toBe(SSH);
    expect(git(place(), 'status', '--porcelain')).toBe('');
    // git itself never wrote in the shelf, which Syncthing carries.
    expect(gitCalls[0]!.at(-1)!.startsWith(shelf() + path.sep)).toBe(false);
    expect(listing()).not.toContain('.vdx-clone-');
  });

  it('a clone of the same remote is there: named with its state, no second one, in every form of the address', () => {
    clone();
    fs.writeFileSync(path.join(place(), 'draft.txt'), 'x');
    const before = listing();
    gitCalls = [];
    for (const url of SAME) {
      logs = [];
      expect(clone({ url }), url).toEqual({ code: EXIT_MOVED, path: place() });
      expect(out(), url).toContain('is cloned already, not cloned again: ~/Working/repos/git.example.com/FTC/txauth');
      expect(out(), url).toMatch(/— main at [0-9a-f]+ of \d{4}-\d\d-\d\d, 1 uncommitted/);
      expect(out(), url).not.toContain('secret');
    }
    expect(gitCalls).toEqual([]);
    expect(listing()).toBe(before);
  });

  it('a clone under another name on the shelf, and one on the desk without a link, are found by their remote', () => {
    clone();
    const odd = path.join(shelf(), 'old-name');
    fs.renameSync(place(), odd);
    expect(clone()).toEqual({ code: EXIT_MOVED, path: odd });
    const work = path.join(desk(), 'GA', 'auth');
    fs.renameSync(odd, work);
    expect(clone()).toEqual({ code: EXIT_MOVED, path: work });
    expect(gitCalls).toHaveLength(1);
  });

  it('a clone that broke off leaves nothing, neither in the place nor beside the shelf', () => {
    const before = listing();
    const half = (args: string[]) => {
      fs.mkdirSync(path.join(args.at(-1)!, '.git', 'objects'), { recursive: true });
      return 128;
    };
    expect(clone({}, { git: half })).toEqual({ code: EXIT_FAILED });
    expect(out()).toContain('git clone ended with 128 — nothing is left of it');
    expect(listing()).toBe(before);
  });

  it("the folder of a killed clone goes with the next one; a live one's stays", () => {
    const dead = path.join(base, 'Working', '.vdx-clone-here-99999999');
    const live = path.join(base, 'Working', `.vdx-clone-here-${process.ppid}`);
    for (const d of [dead, live]) fs.mkdirSync(path.join(d, 'half'), { recursive: true });
    expect(clone().code).toBe(EXIT_MOVED);
    expect([fs.existsSync(dead), fs.existsSync(live)]).toEqual([false, true]);
  });

  it('a place taken while git cloned stays as it is', () => {
    const other = (args: string[]) => {
      const code = spawnSync('git', args, { stdio: 'ignore' }).status ?? 1;
      fs.mkdirSync(place(), { recursive: true });
      return code;
    };
    expect(clone({}, { git: other }).code).toBe(EXIT_FAILED);
    expect(out()).toContain('was taken while git cloned');
    expect(fs.readdirSync(place())).toEqual([]);
    expect(listing()).not.toContain('.vdx-clone-');
  });

  it('--in: onto the desk group, with the relative link on the shelf', () => {
    const work = path.join(desk(), 'GA', 'txauth');
    expect(clone({ group: 'GA' })).toEqual({ code: EXIT_MOVED, path: work });
    expect(fs.lstatSync(work).isDirectory()).toBe(true);
    expect(fs.readlinkSync(place())).toBe('../../../desk/GA/txauth');
    expect(fs.realpathSync(place())).toBe(work);
    // Asked again: it is the one on the desk.
    expect(clone({ take: true })).toEqual({ code: EXIT_MOVED, path: work });
  });

  it('--take of a clone on the shelf: not moved, the vdx take command named', () => {
    clone();
    expect(clone({ group: 'GA' })).toEqual({ code: EXIT_REFUSED, path: place() });
    expect(out()).toContain("vdx take '~/Working/repos/git.example.com/FTC/txauth' --in GA");
    expect(fs.lstatSync(place()).isDirectory()).toBe(true);
  });

  it('--link: the clone on the shelf, a relative link in the group — for a clone that was there too', () => {
    const link = path.join(desk(), 'GA', 'txauth');
    expect(clone({ link: 'GA' })).toEqual({ code: EXIT_MOVED, path: place() });
    expect(fs.readlinkSync(link)).toBe('../../repos/git.example.com/FTC/txauth');
    fs.unlinkSync(link);
    expect(clone({ link: 'GA' }).code).toBe(EXIT_MOVED);
    expect(fs.realpathSync(link)).toBe(place());
    expect(clone({ link: 'GA' }).code).toBe(EXIT_MOVED);
    expect(out()).toContain('is there already');
  });

  it('--dry-run changes nothing and says where it goes', () => {
    const before = listing();
    expect(clone({ dryRun: true, group: 'GA' })).toEqual({ code: EXIT_MOVED });
    expect(out()).toContain('git.example.com/ftc/txauth → ~/Working/desk/GA/txauth');
    expect(out()).toContain('dry run: nothing cloned');
    expect([listing(), gitCalls]).toEqual([before, []]);
  });

  it('refuses what is no address of a server, a place outside the shelf, and both keys at once', () => {
    for (const url of [
      '/tmp/x.git',
      './x',
      'owner/repo',
      'file:///tmp/x',
      'git@git.example.com:../../x.git',
      'https://git.example.com/../../x',
    ])
      expect(clone({ url }), url).toEqual({ code: EXIT_USAGE });
    expect(clone({ take: true, link: 'GA' })).toEqual({ code: EXIT_USAGE });
    expect(clone({ group: '../GA' })).toEqual({ code: EXIT_USAGE });
    expect(gitCalls).toEqual([]);
  });

  it('refuses a taken place, one inside another clone, and a shelf that is not mounted', () => {
    fs.mkdirSync(place());
    expect(clone()).toEqual({ code: EXIT_REFUSED });
    expect(out()).toContain('is taken');
    fs.rmdirSync(place());
    fs.mkdirSync(path.join(shelf(), 'git.example.com', 'FTC', '.git'));
    expect(clone()).toEqual({ code: EXIT_REFUSED });
    expect(out()).toContain('would lie inside ~/Working/repos/git.example.com/FTC');
    fs.rmSync(shelf(), { recursive: true });
    expect(clone()).toEqual({ code: EXIT_REFUSED });
    expect(out()).toContain('is its volume mounted?');
    expect(fs.existsSync(shelf())).toBe(false);
  });

  it('a clone on its way here through Syncthing is waited for; a paused folder is named, and the clone goes on', () => {
    syncthing('incoming', 'едут 3 файлов');
    expect(clone()).toEqual({ code: EXIT_REFUSED });
    expect(out()).toContain(
      'Syncthing is bringing something to ~/Working/repos/git.example.com/FTC/txauth (едут 3 файлов)',
    );
    syncthing('unknown', 'папка на паузе');
    expect(clone().code).toBe(EXIT_MOVED);
    expect(out()).toContain('Syncthing cannot tell about ~/Working/repos/git.example.com/FTC/txauth (папка на паузе)');
  });
});
