import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  type AiDeps,
  type AiOptions,
  type ProcInfo,
  type Environment,
  EXIT_DRIFT,
  EXIT_LAUNCH_FAILED,
  EXIT_QUEUED,
  EXIT_OK,
  EXIT_USAGE,
  Tmux,
  commandLine,
  ensureAuthor,
  fallbackAgent,
  findAgentPanes,
  findOwnAgent,
  foldersWarning,
  hostLabel,
  isAgentProcess,
  listProcesses,
  loadEnvironment,
  mergeSettings,
  missingArgs,
  missingPart,
  onPath,
  parseEnvironment,
  parsePanes,
  parsePs,
  planLaunch,
  processFocused,
  processMode,
  processTree,
  projectIdentity,
  remoteAiArgs,
  remotePathWord,
  renderSessionName,
  freeSessionName,
  resolveProjectName,
  resolveEnvironmentPath,
  runAi,
  runAiCheck,
  runAiClose,
  runAiDone,
  runAiRemote,
  runAiReport,
  runAiRestore,
  runAiSessions,
  runAiState,
  runAiTab,
  STATE_OPTION,
  type RemoteReport,
  clientSeat,
  nameSeats,
  clientStdio,
  shellQuote,
  sshOutcome,
  handOffRestart,
  sleepSync,
  tmuxShellCommand,
  unreadableFolders,
  sharedTopicWords,
  openingHash,
  withoutPluginBins,
} from '../../src/ai.ts';
import type { ProjectHq } from '../../src/hq.ts';
import {
  projectDirName,
  type LiveSession,
  HQ_LINE_PREFIX,
  STARTED_BY_LINE_PREFIX,
  INTERCOM_LINE_PREFIX,
  machineLine,
  readConversation,
  topicLine,
} from '../../src/conversations.ts';
import {
  ID,
  bashLine,
  commandLine as slashLine,
  bashCallLine,
  hookLine,
  promptLine,
  replyLine,
  skillLine,
  startedOn,
  turnLine,
  userLine,
  writeConversation,
  writeHistory,
} from './transcripts.ts';
import { currentServer, socketDir, writeRecord } from '../../src/restore.ts';
import { dequeue, enqueue, queued } from '../../src/intercom-queue.ts';
import type { AgentFact } from '../../src/board.ts';
import { type CmuxPanel, type CmuxSnapshot, tabRecordDir } from '../../src/tabs.ts';
import type { PickerAnswer, PickerInput } from '../../src/picker.ts';
import { tmpDir } from './tmp.ts';

// Run from a focused or an HQ session, the tests carry its VDX_FOCUSED=1 or VDX_HQ=1 into the
// agents and tmux servers they start, and a plain start reads as one of those.
const runnerModes = ['VDX_FOCUSED', 'VDX_HQ', 'VDX_BY', 'VDX_BY_SESSION'].map(
  (name) => [name, process.env[name]] as const,
);
beforeAll(() => {
  for (const [name] of runnerModes) delete process.env[name];
});
afterAll(() => {
  for (const [name, value] of runnerModes) if (value !== undefined) process.env[name] = value;
});

// The tests' own tmux servers, `vdx-test[-<what>]-<pid>`. kill-server leaves the socket file behind.
const tmuxSocketDir = path.join(process.env['TMUX_TMPDIR'] || '/tmp', `tmux-${process.getuid?.() ?? ''}`);
function dropServer(tmux: Tmux, socket: string): void {
  killServer(tmux);
  fs.rmSync(path.join(tmuxSocketDir, socket), { force: true });
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};
/**
 * kill-server returns before the server is gone, and a new-session right after it can reach the dying
 * one: «server exited unexpectedly» — CI on node 24 failed so twice (2026-11-06, two different tests).
 * Wait for its process to end, up to 2 s.
 */
function killServer(tmux: Tmux): void {
  const pid = Number(tmux.tryRun(['display-message', '-p', '#{pid}'])?.trim());
  tmux.tryRun(['kill-server']);
  for (let i = 0; i < 100 && pid > 0 && alive(pid); i++) sleepSync(20);
}
// A run cut short (Ctrl-C, a timeout, a worker gone) never reaches its kill-server, and its server
// keeps a fake agent alive (vdx-ai Sidetrack #23): those of runs that are gone go first.
beforeAll(() => {
  let names: string[];
  try {
    names = fs.readdirSync(tmuxSocketDir);
  } catch {
    return;
  }
  for (const name of names) {
    const pid = /^vdx-test-(?:[a-z]+-)?(\d+)$/.exec(name)?.[1];
    if (pid && !alive(Number(pid))) dropServer(new Tmux(name), name);
  }
});

const OWNER_LIKE = `
schema_version: "0.1"
agent:
  command: claude
  args: [--dangerously-skip-permissions]
  resume_args: [--continue]
  when:
    - id: echelon-channel
      if: {config_value: {path: signals/sources.yaml, jsonpath: mail.watch}}
      args: [--dangerously-load-development-channels, plugin:echelon@echelon]
      confirm:
        - screen: "Loading development channels"
          keys: [Enter]
      wakes: true
session:
  multiplexer: tmux
  name: "{project}@{host}"
  machines: [lft, M3]
`;

describe('resolveEnvironmentPath', () => {
  let home: string;
  beforeEach(() => {
    home = tmpDir('vdx-ai-home-');
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('prefers $VDX_ENVIRONMENT and expands ~', () => {
    expect(resolveEnvironmentPath({ VDX_ENVIRONMENT: '~/sets/env.yaml' }, home)).toBe(
      path.join(home, 'sets', 'env.yaml'),
    );
  });

  it('falls back to ~/.vdx-environment.yaml when it exists', () => {
    expect(resolveEnvironmentPath({}, home)).toBeNull();
    fs.writeFileSync(path.join(home, '.vdx-environment.yaml'), '{}\n');
    expect(resolveEnvironmentPath({}, home)).toBe(path.join(home, '.vdx-environment.yaml'));
  });

  // The night of 2026-12-25: the profile is a link to a link onto an external disk, and the disk went.
  it('a link that leads nowhere is a profile that does not read, not a machine without one', () => {
    const disk = path.join(home, 'disk');
    fs.symlinkSync(path.join(disk, 'sets'), path.join(home, 'sets'));
    fs.symlinkSync(path.join(home, 'sets', 'env.yaml'), path.join(home, '.vdx-environment.yaml'));
    const profile = path.join(home, '.vdx-environment.yaml');
    expect(resolveEnvironmentPath({}, home)).toBe(profile);
    expect(missingPart(profile)).toBe(path.join(fs.realpathSync(home), 'disk'));
    expect(() => loadEnvironment(profile)).toThrow(
      `cannot read profile ${profile}: ENOENT — it leads to ${missingPart(profile)}, which is not there (a disk not mounted?)`,
    );
    fs.mkdirSync(path.join(disk, 'sets'), { recursive: true });
    fs.writeFileSync(path.join(disk, 'sets', 'env.yaml'), '{}\n');
    expect(missingPart(profile)).toBeNull();
    expect(loadEnvironment(profile)).toEqual({});
  });
});

describe.skipIf(process.getuid?.() === 0)('guarded folders (macOS)', () => {
  let home: string;
  beforeEach(() => {
    home = tmpDir('vdx-folders-');
    fs.mkdirSync(path.join(home, 'Downloads'), { mode: 0o000 });
    fs.mkdirSync(path.join(home, 'Desktop'));
  });
  afterEach(() => {
    fs.chmodSync(path.join(home, 'Downloads'), 0o755);
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('names a folder it cannot read; a missing one (Documents) is skipped', () => {
    expect(unreadableFolders(null, home)).toEqual([path.join(home, 'Downloads')]);
  });

  it.skipIf(!new Tmux().available())(
    'asks the tmux server — its sessions have its rights — and falls back without one',
    () => {
      const socket = `vdx-test-folders-${process.pid}`;
      const tmux = new Tmux(socket);
      try {
        expect(unreadableFolders(tmux, home)).toEqual([path.join(home, 'Downloads')]); // no server yet: this process
        tmux.run(['new-session', '-d', '-s', 'f', 'sleep 30']);
        expect(unreadableFolders(tmux, home)).toEqual([path.join(home, 'Downloads')]); // the server's own ls
      } finally {
        dropServer(tmux, socket);
      }
    },
  );

  it("one warning line and the fix: the profile's, else what works anywhere", () => {
    const d = [path.join(home, 'Downloads'), path.join(home, 'Desktop')];
    expect(foldersWarning(d, true, undefined, home)).toEqual([
      "⚠ this session cannot read ~/Downloads, ~/Desktop — macOS holds the denial in the tmux server; files there are out of the agent's reach",
      '  fix: restart the tmux server (it closes every session)',
    ]);
    expect(foldersWarning(d, true, 'run the fixer', home)[1]).toBe('  fix: run the fixer');
  });
});

describe('withoutPluginBins: the PATH an agent is started with', () => {
  it('drops the bins of plugins, of every version, and keeps the rest as it was', () => {
    const cache = '/home/u/.claude/plugins/cache/market/helper';
    const env = { HOME: '/home/u', PATH: `/a:${cache}/1.0.0/bin:/b::${cache}/1.1.0/bin:/a:/home/u/.claude/bin` };
    expect(withoutPluginBins(env)).toEqual({ HOME: '/home/u', PATH: '/a:/b::/a:/home/u/.claude/bin' });
    expect(env.PATH).toContain(cache); // the caller's own stays: its helpers are its session's
  });

  it('knows the cache of a config folder of its own', () => {
    const env = { CLAUDE_CONFIG_DIR: '/cfg', PATH: '/cfg/plugins/cache/m/p/1/bin:/cfg/plugins/bin:/a' };
    expect(withoutPluginBins(env)['PATH']).toBe('/cfg/plugins/bin:/a');
  });

  it('with nothing to drop, or no PATH at all, gives the same environment', () => {
    for (const env of [{ PATH: '/a:/b' }, {}]) expect(withoutPluginBins(env)).toBe(env);
  });
});

// The likeness of two topics: the words they share, by the start of the word (Sidetrack #19).
// hq-session-mode Sidetrack #8 (г): echelon takes the hash over the text as Python's `' '.join(text.split())` — the
// expected values are Python's own (3.14, 2026-12-22).
describe("openingHash: the fingerprint of a start's first prompt", () => {
  it('is sha256 over the text with its whitespace as Python splits it', () => {
    expect(openingHash(['Brief: do it'])).toBe('7f6bd92aef3dce3fd4b4a83051931a6c1b7887a71fe0a554bdc8eac4c1f20aa3');
    expect(openingHash(['  Brief:\n\n do\tit '])).toBe(openingHash(['Brief: do it']));
    expect(openingHash(['\u3000 Бриф:\n\n\tшаг\u00a02\x1c\u2028 итог\u2009— письмом \ufeffконец \r\n'])).toBe(
      '944b45866f22d23af6926c791fad78582c74333531aaff44944192a12693804f',
    );
    // A BOM at the edge is no whitespace to Python: it stays, though JavaScript's trim would take it.
    expect(openingHash(['\ufeff Brief \n'])).toBe('1bef48b1554f420baddec2076f810ad9074723f33f84b3e5ac027bf084fc5d6d');
  });

  it('none for no prompt', () => {
    expect(openingHash([])).toBeNull();
    expect(openingHash([' \n '])).toBeNull();
  });
});

describe('sharedTopicWords', () => {
  it('words of three letters and more, by their first five: «письмо» meets «письма»', () => {
    expect(sharedTopicWords('письмо echelon', 'Письма в ящике vdx')).toEqual(['письма']);
    expect(sharedTopicWords('release 0.58', 'docs for release')).toEqual(['release']);
  });
  it('short and empty words are no likeness', () => {
    expect(sharedTopicWords('для vdx', 'для echelon')).toEqual([]);
    expect(sharedTopicWords('a b', 'a b')).toEqual([]);
    expect(sharedTopicWords('search', 'other')).toEqual([]);
  });
});

describe('processFocused', () => {
  it('reads VDX_FOCUSED=1 from the environment of a running process', async () => {
    const run = (value: string) =>
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { env: { ...process.env, VDX_FOCUSED: value } });
    const focused = run('1');
    const plain = run('');
    try {
      await new Promise((r) => setTimeout(r, 500));
      expect(processFocused(focused.pid!)).toBe(true);
      expect(processFocused(plain.pid!)).toBe(false);
    } finally {
      focused.kill();
      plain.kill();
    }
  });

  it('processMode: VDX_HQ=1 is the HQ session; with VDX_FOCUSED=1 too, focused', async () => {
    const run = (env: NodeJS.ProcessEnv) =>
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { env: { ...process.env, ...env } });
    const hq = run({ VDX_HQ: '1', VDX_FOCUSED: '' });
    const both = run({ VDX_HQ: '1', VDX_FOCUSED: '1' });
    try {
      await new Promise((r) => setTimeout(r, 500));
      expect(processMode(hq.pid!)).toBe('hq');
      expect(processMode(both.pid!)).toBe('focused');
    } finally {
      for (const p of [hq, both]) p.kill();
    }
  });

  it('processMode: VDX_INTERCOM=1 is the intercom session; with VDX_FOCUSED=1 too, focused — deaf wins', async () => {
    const run = (env: NodeJS.ProcessEnv) =>
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { env: { ...process.env, ...env } });
    const mail = run({ VDX_INTERCOM: '1', VDX_FOCUSED: '' });
    const both = run({ VDX_INTERCOM: '1', VDX_FOCUSED: '1' });
    const plain = run({ VDX_INTERCOM: '', VDX_FOCUSED: '' });
    try {
      await new Promise((r) => setTimeout(r, 500));
      expect(processMode(mail.pid!)).toBe('mail');
      expect(processMode(both.pid!)).toBe('focused');
      expect(processMode(plain.pid!)).toBe('plain');
      expect(processFocused(mail.pid!)).toBe(false);
    } finally {
      for (const p of [mail, both, plain]) p.kill();
    }
  });
});

describe('parseEnvironment', () => {
  it('accepts the owner-shaped profile', () => {
    const env = parseEnvironment(OWNER_LIKE, 'p.yaml');
    expect(env.agent?.command).toBe('claude');
    expect(env.agent?.when?.[0]?.confirm?.[0]?.keys).toEqual(['Enter']);
    expect(env.session?.multiplexer).toBe('tmux');
  });

  it('takes *.<domain> in git.personal_hosts', () => {
    expect(
      parseEnvironment('git: {personal_hosts: ["*.zt.home.example", {host: "*.lab.home.example"}]}', 'p.yaml').git,
    ).toEqual({ personal_hosts: ['*.zt.home.example', { host: '*.lab.home.example' }] });
  });

  it('treats an empty document as an empty profile', () => {
    expect(parseEnvironment('', 'p.yaml')).toEqual({});
  });

  it.each([
    ['agent: {args: [x]}', 'agent.command'],
    ['agent: {command: claude, args: flag}', 'agent.args'],
    ['agent: {command: claude, intercom_args: "/vdm:intercom check"}', 'agent.intercom_args'],
    ['agent: {command: claude, hq_args: "/echelon:whatsup"}', 'agent.hq_args'],
    ['agent: {command: claude, when: [{id: a}]}', 'agent.when[0].if'],
    [
      'agent: {command: claude, when: [{id: a, if: true, confirm: [{screen: x, keys: []}]}]}',
      'agent.when[0].confirm[0].keys',
    ],
    ['session: {multiplexer: screen}', 'session.multiplexer'],
    ['session: {machines: m3}', 'session.machines'],
    ['session: {machines: [m3, -oProxyCommand=x]}', 'session.machines[1]'],
    ['agent: {command: claude, when: [{id: a, if: true, wakes: "true"}]}', 'agent.when[0].wakes'],
    ['agent: {command: claude, when: [{id: a, if: true, session: plain}]}', 'agent.when[0].session'],
    ['session: {folders_fix: ""}', 'session.folders_fix'],
    ['session: {wrap_skills: vdm:wrap}', 'session.wrap_skills'],
    ['session: {machine_icons: [m3]}', 'session.machine_icons'],
    ['session: {machine_icons: {"-oX": "🔹"}}', 'session.machine_icons.-oX'],
    ['session: {machine_icons: {m3: "m 3"}}', 'session.machine_icons.m3'],
    ['session: {machine_icons: {m3: "longmark"}}', 'session.machine_icons.m3'],
    ['git: {personal_hosts: ["git.*.example"]}', 'git.personal_hosts[0]'],
    ['git: {personal_hosts: ["*.example"]}', 'git.personal_hosts[0]'],
    ['git: {personal_hosts: [{host: "*"}]}', 'git.personal_hosts[0].host'],
    ['- just a list', 'top level'],
  ])('rejects %s naming %s', (yaml, key) => {
    expect(() => parseEnvironment(yaml, 'p.yaml')).toThrow(key);
  });
});

describe('clientSeat: which seat a terminal on a tmux session is at', () => {
  const procs = [
    { pid: 1, ppid: 0, args: '/sbin/launchd' },
    { pid: 50, ppid: 1, args: 'sshd-session: vdm@ttys004' },
    { pid: 51, ppid: 50, args: '-zsh' },
    { pid: 52, ppid: 51, args: 'node /opt/homebrew/bin/vdx ai' },
    { pid: 53, ppid: 52, args: 'tmux attach-session -t =proj@lft' },
    { pid: 60, ppid: 1, args: '/Applications/cmux.app/Contents/MacOS/cmux' },
    { pid: 61, ppid: 60, args: 'tmux attach-session -t =proj@lft' },
  ];
  it('the mark vdx ai gave it at the attach; else under sshd another machine; else this one', () => {
    expect(clientSeat(53, procs, 'lft', () => ['tmux', 'VDX_AI_SEAT=m3'])).toBe('m3');
    expect(clientSeat(53, procs, 'lft', () => null)).toBe('?');
    expect(clientSeat(61, procs, 'lft', () => ['tmux'])).toBe('lft');
    // A mark that would read as an option to ssh is no mark.
    expect(clientSeat(61, procs, 'lft', () => ['VDX_AI_SEAT=-oX'])).toBe('lft');
  });

  // m3, 2026-11-19: `echelon@m3` had a plain `ssh m3` from lft, and the list said only «open on m3» (DL #32).
  it('a plain ssh client: the address it came from, which the list names by the machine that has it', () => {
    const env = ['tmux', 'SSH_CONNECTION=10.147.17.21', '51234', '10.147.17.5', '22'];
    expect(clientSeat(53, procs, 'm3', () => env)).toBe('ssh:10.147.17.21');
    // `vdx ai` typed in that ssh session marked this machine — the mark is no seat there; another machine's is.
    expect(clientSeat(53, procs, 'm3', () => [...env, 'VDX_AI_SEAT=m3'])).toBe('ssh:10.147.17.21');
    expect(clientSeat(53, procs, 'm3', () => [...env, 'VDX_AI_SEAT=lft'])).toBe('lft');
    const agent = (openAt: string[]): AgentFact =>
      ({ machine: 'm3', session: 'echelon@m3', pid: 1, openAt }) as unknown as AgentFact;
    const owners = new Map([
      ['10.147.17.21', 'lft'],
      ['10.147.17.5', 'm3'],
    ]);
    expect(nameSeats([agent(['m3', 'ssh:10.147.17.21'])], owners)[0]!.openAt).toEqual(['m3', 'lft']);
    // An address no machine of the profile has: another machine, which not known.
    expect(nameSeats([agent(['ssh:192.0.2.9'])], owners)[0]!.openAt).toEqual(['?']);
  });
});

// Claude Code 2.1.331 takes the last of two --settings and drops the first silently (lft, 2026-11-24): the plugins
// a rule switched off came back once the HQ rule's idleCompaction followed (hq-session-mode Sidetrack #6).
describe('mergeSettings: one --settings of every rule that matched', () => {
  it('two rules give one flag with the keys of both, where the first stood, ahead of a flag that takes a list', () => {
    const profile = [
      'agent:',
      '  command: claude',
      '  args: [--x]',
      '  when:',
      '    - id: plugins',
      '      if: {has_file: vercel.json}',
      `      args: [--settings, '{"enabledPlugins": {"vercel@claude-plugins-official": true}}']`,
      '    - id: hq',
      '      if: {has_file: vercel.json}',
      `      args: [--settings, '{"idleCompaction":true,"env":{"A":"1"}}']`,
      '    - id: chan',
      '      if: {has_file: vercel.json}',
      '      args: [--dangerously-load-development-channels, plugin:x@y]',
      '',
    ].join('\n');
    const root = tmpDir('vdx-ai-settings-');
    fs.writeFileSync(path.join(root, 'vercel.json'), '{}');
    const env = parseEnvironment(profile, 'p.yaml');
    const p = planLaunch({
      environment: env,
      profilePath: 'p.yaml',
      agent: env.agent!,
      projectRoot: root,
      project: 'p',
      host: 'm3',
    });
    fs.rmSync(root, { recursive: true, force: true });
    expect(p.args).toEqual([
      '--x',
      '--settings',
      '{"enabledPlugins":{"vercel@claude-plugins-official":true},"idleCompaction":true,"env":{"A":"1"}}',
      '--dangerously-load-development-channels',
      'plugin:x@y',
    ]);
  });

  it('objects merge key by key; one key set twice — the later wins; the = form counts', () => {
    expect(
      mergeSettings([
        '--settings',
        '{"enabledPlugins":{"a":false},"env":{"K":"1"},"model":"x"}',
        '--settings={"enabledPlugins":{"b":true},"model":"y"}',
      ]),
    ).toEqual(['--settings', '{"enabledPlugins":{"a":false,"b":true},"env":{"K":"1"},"model":"y"}']);
  });

  it('one JSON value is left as the profile wrote it; a path is not merged', () => {
    const one = ['--settings', '{"idleCompaction": true}', '--y'];
    expect(mergeSettings(one)).toBe(one);
    const withPath = ['--settings', '/etc/claude.json', '--settings', '{"a":1}'];
    expect(mergeSettings(withPath)).toBe(withPath);
    expect(mergeSettings(['--settings', '/etc/claude.json', '--settings', '{"a":1}', '--settings', '{"b":2}'])).toEqual(
      ['--settings', '/etc/claude.json', '--settings', '{"a":1,"b":2}'],
    );
  });
});

describe('planLaunch', () => {
  let root: string;
  const env = parseEnvironment(OWNER_LIKE, 'p.yaml');
  const plan = () =>
    planLaunch({
      environment: env,
      profilePath: 'p.yaml',
      agent: env.agent!,
      projectRoot: root,
      project: 'proj',
      host: 'lft',
    });

  beforeEach(() => {
    root = tmpDir('vdx-ai-plan-');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('adds the channel flag and its prompt when the project declares mail.watch', () => {
    fs.mkdirSync(path.join(root, 'signals'));
    fs.writeFileSync(path.join(root, 'signals', 'sources.yaml'), 'mail:\n  watch:\n    zone: America/New_York\n');
    const p = plan();
    expect(p.args).toEqual([
      '--dangerously-skip-permissions',
      '--dangerously-load-development-channels',
      'plugin:echelon@echelon',
    ]);
    expect(p.matched).toEqual(['echelon-channel']);
    expect(p.confirm).toEqual([{ screen: 'Loading development channels', keys: ['Enter'] }]);
    expect(p.sessionName).toBe('proj@lft');
    expect(p.resumeArgs).toEqual(['--continue']);
    expect(p.machines).toEqual(['M3']); // this machine is not asked about itself
  });

  it('a focused session leaves out the rules that wake it — flag and prompt — and names them', () => {
    fs.mkdirSync(path.join(root, 'signals'));
    fs.writeFileSync(path.join(root, 'signals', 'sources.yaml'), 'mail:\n  watch:\n    zone: UTC\n');
    const p = planLaunch({
      environment: env,
      profilePath: 'p.yaml',
      agent: env.agent!,
      projectRoot: root,
      project: 'proj',
      host: 'lft',
      focused: true,
    });
    expect(p.focused).toBe(true);
    expect(p.args).toEqual(['--dangerously-skip-permissions']);
    expect(p.matched).toEqual([]);
    expect(p.skipped).toEqual(['echelon-channel']);
    expect(p.confirm).toEqual([]);
    expect(plan().focused).toBe(false);
  });

  it('the HQ session keeps the rules that wake it, has a session of its own and its first prompt', () => {
    fs.mkdirSync(path.join(root, 'signals'));
    fs.writeFileSync(path.join(root, 'signals', 'sources.yaml'), 'mail:\n  watch:\n    zone: UTC\n');
    const agent = { ...env.agent!, intercom_args: ['/mail'], hq_args: ['/echelon:whatsup'] };
    const mode = (over: { hq?: boolean; focused?: boolean; intercom?: boolean }) =>
      planLaunch({
        environment: env,
        profilePath: 'p.yaml',
        agent,
        projectRoot: root,
        project: 'proj',
        host: 'lft',
        ...over,
      });
    const p = mode({ hq: true });
    expect([p.hq, p.focused, p.intercom, p.sessionName, p.opening]).toEqual([
      true,
      false,
      false,
      'proj@lft-hq',
      ['/echelon:whatsup'],
    ]);
    expect(p.matched).toEqual(['echelon-channel']);
    expect(p.skipped).toEqual([]);
    // Asked for it with another mode: that mode, no HQ session.
    expect(mode({ hq: true, focused: true }).hq).toBe(false);
    expect(mode({ hq: true, intercom: true }).opening).toEqual(['/mail']);
    expect(mode({}).opening).toEqual([]);
  });

  it('the intercom session keeps the rules that wake it, has a session of its own and its first prompt', () => {
    fs.mkdirSync(path.join(root, 'signals'));
    fs.writeFileSync(path.join(root, 'signals', 'sources.yaml'), 'mail:\n  watch:\n    zone: UTC\n');
    const agent = { ...env.agent!, intercom_args: ['/vdm:intercom check'] };
    const mail = (over: { focused?: boolean } = {}) =>
      planLaunch({
        environment: env,
        profilePath: 'p.yaml',
        agent,
        projectRoot: root,
        project: 'proj',
        host: 'lft',
        intercom: true,
        ...over,
      });
    const p = mail();
    expect(p.intercom).toBe(true);
    expect(p.matched).toEqual(['echelon-channel']);
    expect(p.args).toContain('plugin:echelon@echelon');
    expect(p.opening).toEqual(['/vdm:intercom check']);
    expect(p.sessionName).toBe('proj@lft-intercom');
    // Asked for both, it is focused, as intercom reads it — no intercom session.
    const both = mail({ focused: true });
    expect([both.intercom, both.focused, both.sessionName, both.opening]).toEqual([false, true, 'proj@lft', []]);
    // A plain start does not carry the intercom session's first prompt.
    const plain = planLaunch({
      environment: env,
      profilePath: 'p.yaml',
      agent,
      projectRoot: root,
      project: 'proj',
      host: 'lft',
    });
    expect(plain.opening).toEqual([]);
  });

  // hq-session-mode DL #11: the owner's HQ sessions compact while idle, the rest of his sessions do not (2026-11-21).
  it('a rule with session: holds only in that kind of session, and elsewhere is neither matched nor left out', () => {
    fs.mkdirSync(path.join(root, 'signals'));
    fs.writeFileSync(path.join(root, 'signals', 'sources.yaml'), 'mail:\n  watch:\n    zone: UTC\n');
    const settings = '{"idleCompaction":true,"env":{"CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS":"350000"}}';
    const withRules = parseEnvironment(
      OWNER_LIKE.replace(
        '  when:\n',
        [
          '  when:',
          '    - id: hq-idle-compaction',
          '      if: {has_file: {path: signals/sources.yaml}}',
          '      session: hq',
          `      args: [--settings, '${settings}']`,
          '    - id: mail-only',
          '      if: true',
          '      session: intercom',
          '      args: [--mail-only]',
          '    - id: focused-only',
          '      if: true',
          '      session: focused',
          '      args: [--focused-only]',
          '',
        ].join('\n'),
      ),
      'p.yaml',
    );
    const mode = (over: { hq?: boolean; focused?: boolean; intercom?: boolean }) =>
      planLaunch({
        environment: withRules,
        profilePath: 'p.yaml',
        agent: withRules.agent!,
        projectRoot: root,
        project: 'proj',
        host: 'lft',
        ...over,
      });
    const hq = mode({ hq: true });
    expect(hq.args).toEqual([
      '--dangerously-skip-permissions',
      '--settings',
      settings,
      '--dangerously-load-development-channels',
      'plugin:echelon@echelon',
    ]);
    expect(hq.matched).toEqual(['hq-idle-compaction', 'echelon-channel']);
    const plain = mode({});
    expect(plain.args).toEqual([
      '--dangerously-skip-permissions',
      '--dangerously-load-development-channels',
      'plugin:echelon@echelon',
    ]);
    expect(plain.matched).toEqual(['echelon-channel']);
    expect(mode({ intercom: true }).matched).toEqual(['mail-only', 'echelon-channel']);
    const focused = mode({ focused: true });
    expect([focused.matched, focused.skipped]).toEqual([['focused-only'], ['echelon-channel']]);
    // Its `if` still decides: in a project with no sources.yaml the HQ session has no such flag.
    fs.rmSync(path.join(root, 'signals'), { recursive: true });
    expect(mode({ hq: true }).matched).toEqual([]);
  });

  it('leaves the flag out when sources.yaml has mail but no watch (the space-hq case)', () => {
    fs.mkdirSync(path.join(root, 'signals'));
    fs.writeFileSync(path.join(root, 'signals', 'sources.yaml'), 'mail:\n  config: mail.yaml\n');
    const p = plan();
    expect(p.args).toEqual(['--dangerously-skip-permissions']);
    expect(p.matched).toEqual([]);
    expect(p.confirm).toEqual([]);
  });

  it('defaults to no multiplexer and the bare project name without a session section', () => {
    const bare: Environment = { agent: { command: 'codex' } };
    const p = planLaunch({
      environment: bare,
      profilePath: null,
      agent: bare.agent!,
      projectRoot: root,
      project: 'proj',
      host: 'lft',
    });
    expect(p.multiplexer).toBe('none');
    expect(p.sessionName).toBe('proj');
    expect(p.args).toEqual([]);
    expect(p.machines).toEqual([]);
  });
});

describe('renderSessionName', () => {
  it('fills placeholders and replaces what tmux would replace', () => {
    expect(renderSessionName('{project}@{host}', { project: 'www.t23b.org', host: 'lft' })).toBe('www_t23b_org@lft');
  });

  it('refuses an unknown placeholder', () => {
    expect(() => renderSessionName('{projcet}', { project: 'x' })).toThrow('{projcet}');
  });
});

describe('freeSessionName', () => {
  const at = (...sessions: string[]) => sessions.map((session) => ({ pane: { session } }));
  it('the name itself when no agent of the project runs in it', () => {
    expect(freeSessionName('vdx@lft', [])).toBe('vdx@lft');
    expect(freeSessionName('vdx@lft', at('vdx@lft-2'))).toBe('vdx@lft');
  });
  it('next to running agents: the first numbered one free', () => {
    expect(freeSessionName('vdx@lft', at('vdx@lft'))).toBe('vdx@lft-2');
    // Two agents in one session (windows, before vdx-ai DL #36) still take one name.
    expect(freeSessionName('vdx@lft', at('vdx@lft', 'vdx@lft', 'vdx@lft-2'))).toBe('vdx@lft-3');
    expect(freeSessionName('vdx@lft', at('vdx@lft', 'vdx@lft-3'))).toBe('vdx@lft-2');
  });
  it('…and one no other terminal shows (vdx-ai-predictable Sidetrack #13)', () => {
    expect(freeSessionName('vdx@lft', [], new Set(['vdx@lft']))).toBe('vdx@lft-2');
    expect(freeSessionName('vdx@lft', at('vdx@lft'), new Set(['vdx@lft-2']))).toBe('vdx@lft-3');
  });
});

describe('handOffRestart', () => {
  it('runs vdx apart, in a session of its own, with the env it is given and its output in the file', () => {
    const dir = tmpDir('vdx-handoff-');
    try {
      const script = path.join(dir, 'fake-vdx.cjs');
      fs.writeFileSync(
        script,
        "const { execFileSync } = require('node:child_process');\n" +
          "const pgid = execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim();\n" +
          'console.log(JSON.stringify({ args: process.argv.slice(2), pane: process.env.VDX_AI_RESTART_PANE, own: pgid === String(process.pid) }));\n',
      );
      const log = path.join(dir, 'restart', 'x.log');
      const pid = handOffRestart(['ai', '/p', '--restart'], { ...process.env, VDX_AI_RESTART_PANE: '%9' }, log, script);
      expect(pid).toBeGreaterThan(0);
      for (let i = 0; i < 50 && !(fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('}')); i++)
        sleepSync(100);
      expect(JSON.parse(fs.readFileSync(log, 'utf8'))).toEqual({
        args: ['ai', '/p', '--restart'],
        pane: '%9',
        own: true,
      });
      expect(handOffRestart([], process.env, log, '')).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('clientStdio: the tmux client never gets /dev/tty (restore-after-any-crash DL #1)', () => {
  const ALIAS = 1;
  const OWN = 2;
  const device = () => {
    const dir = tmpDir('vdx-tty-');
    const f = path.join(dir, 'ttys010');
    fs.writeFileSync(f, '');
    return f;
  };
  it("a descriptor on /dev/tty gets the terminal's own device; the others are inherited", () => {
    const dev = device();
    const got = clientStdio({ aliasRdev: () => ALIAS, rdev: (fd) => (fd === 2 ? OWN : ALIAS), device: () => dev });
    expect(got).not.toBeNull();
    const [i, o, e] = got!.stdio;
    expect(typeof i).toBe('number');
    expect(o).toBe(i);
    expect(e).toBe('inherit');
    got!.close();
  });
  it('a terminal of its own, a pipe, or no device to name: nothing changes', () => {
    const dev = device();
    expect(clientStdio({ aliasRdev: () => ALIAS, rdev: () => OWN, device: () => dev })).toBeNull();
    expect(clientStdio({ aliasRdev: () => ALIAS, rdev: () => null, device: () => dev })).toBeNull();
    expect(clientStdio({ aliasRdev: () => ALIAS, rdev: () => ALIAS, device: () => null })).toBeNull();
    expect(clientStdio({ aliasRdev: () => null, rdev: () => ALIAS, device: () => dev })).toBeNull();
  });
});

describe('sshOutcome: a call cut by its time limit is no answer (restore-after-any-crash DL #7)', () => {
  it('255 for a timeout or a kill, null without ssh, the status otherwise', () => {
    const timedOut = Object.assign(new Error('spawnSync ssh ETIMEDOUT'), { code: 'ETIMEDOUT' });
    expect(sshOutcome({ status: null, signal: 'SIGTERM', stdout: 'partial', error: timedOut })).toEqual({
      status: 255,
      stdout: 'partial',
    });
    expect(sshOutcome({ status: null, signal: 'SIGKILL', stdout: '' })).toEqual({ status: 255, stdout: '' });
    const missing = Object.assign(new Error('spawnSync ssh ENOENT'), { code: 'ENOENT' });
    expect(sshOutcome({ status: null, error: missing })).toBeNull();
    expect(sshOutcome({ status: 4, stdout: 'x' })).toEqual({ status: 4, stdout: 'x' });
  });
});

describe('fallbackAgent', () => {
  it('takes the first known agent on PATH, with no flags', () => {
    expect(fallbackAgent((b) => b === 'codex')).toEqual({ command: 'codex' });
    expect(fallbackAgent(() => true)).toEqual({ command: 'claude' });
    expect(fallbackAgent(() => false)).toBeNull();
  });
});

describe('shell quoting', () => {
  const echoArgs = (line: string) => execFileSync('/bin/sh', ['-c', `printf '%s\\n' ${line}`], { encoding: 'utf8' });

  it('round-trips awkward arguments through sh', () => {
    const args = ['plain', 'with space', "it's", '$HOME', '', 'a"b', 'plugin:echelon@echelon', '=arch@lft', 'a=b'];
    expect(echoArgs(args.map(shellQuote).join(' '))).toBe(args.join('\n') + '\n');
  });

  it('quotes a word that starts with =: zsh expands a bare =word to a command path', () => {
    expect(shellQuote('=limeflow@lft-intercom')).toBe("'=limeflow@lft-intercom'");
    expect(shellQuote('--x=y')).toBe('--x=y');
    expect(new Tmux().attachHint('limeflow@lft-intercom')).toBe("tmux attach -t '=limeflow@lft-intercom'");
    expect(new Tmux('sock').attachHint('arch@lft')).toBe("tmux -L sock attach -t '=arch@lft'");
  });

  it('wraps the agent in a login shell that stays open after it exits, and says first which tmux session it is', () => {
    const line = commandLine('claude', ['--dangerously-skip-permissions']);
    const said = `printf '\\n[vdx] the agent quit: this pane is tmux session %s; detach: Ctrl-B d\\n' "$(tmux display-message -p '#S')"`;
    expect(tmuxShellCommand(line, '/bin/zsh')).toBe(
      `exec env DISABLE_AUTO_UPDATE=true /bin/zsh -lic ${shellQuote(`claude --dangerously-skip-permissions; ${said}; exec /bin/zsh -l`)}`,
    );
    expect(tmuxShellCommand(line, '/bin/zsh', false)).toBe(
      "exec env DISABLE_AUTO_UPDATE=true /bin/zsh -lic 'claude --dangerously-skip-permissions'",
    );
    expect(tmuxShellCommand(line, null)).toBe(line);
  });

  it('a JSON word for --settings reaches the agent as it is, through the login shell the pane runs', () => {
    const settings = '{"idleCompaction":true,"env":{"CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS":"350000"}}';
    const line = commandLine('printf', ['%s\\n', '--settings', settings]);
    const out = execFileSync('/bin/sh', ['-c', tmuxShellCommand(line, '/bin/sh', false)], {
      encoding: 'utf8',
      env: { PATH: process.env['PATH'], HOME: os.tmpdir() },
    });
    expect(out).toBe(`--settings\n${settings}\n`);
    expect(missingArgs(`/opt/homebrew/bin/claude --settings ${settings} --continue`, ['--settings', settings])).toEqual(
      [],
    );
  });
});

describe('process and pane matching', () => {
  const procs = parsePs(
    [
      '  100     1 -zsh',
      '  200   100 /usr/local/bin/claude --dangerously-skip-permissions --continue',
      '  300     1 /bin/zsh -lic claude --dangerously-skip-permissions; exec /bin/zsh -l',
      '  301   300 /usr/local/bin/claude --dangerously-skip-permissions --dangerously-load-development-channels plugin:echelon@echelon',
      '  400     1 -zsh',
      '  401   400 node /opt/homebrew/bin/codex --full-auto',
      '  500     1 -zsh',
      '  501   500 vim claude.md',
    ].join('\n'),
  );

  it('parses ps and walks the tree below a pane', () => {
    expect(procs).toHaveLength(8);
    expect(processTree(procs, 300).map((p) => p.pid)).toEqual([300, 301]);
  });

  it('recognises the agent directly or under an interpreter, not the wrapper or an editor', () => {
    const byPid = (pid: number) => procs.find((p) => p.pid === pid)!;
    expect(isAgentProcess(byPid(200), 'claude')).toBe(true);
    expect(isAgentProcess(byPid(300), 'claude')).toBe(false);
    expect(isAgentProcess(byPid(401), 'codex')).toBe(true);
    expect(isAgentProcess(byPid(501), 'claude')).toBe(false);
  });

  it('finds the project agent by pane working directory, including subdirectories', () => {
    const root = tmpDir('vdx-ai-panes-');
    const other = tmpDir('vdx-ai-other-');
    fs.mkdirSync(path.join(root, 'sub'));
    try {
      const panes = parsePanes(
        [
          `t23b-program@lft\t%1\t100\t${root}`,
          `ga-gap@lft\t%2\t300\t${path.join(root, 'sub')}`,
          `limeflow@lft\t%3\t400\t${other}`,
          `notes@lft\t%4\t500\t${root}`,
          // tmux knows no directory of it (its disk went): read as a path, that is the one vdx stands in.
          `gone@far\t%5\t200\t`,
        ].join('\n'),
      );
      expect(findAgentPanes(panes, procs, process.cwd(), 'claude')).toEqual([]);
      const found = findAgentPanes(panes, procs, root, 'claude');
      expect(found.map((f) => [f.pane.session, f.proc.pid])).toEqual([
        ['t23b-program@lft', 200],
        ['ga-gap@lft', 301],
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('reports the required args a running agent lacks', () => {
    const running = '/usr/local/bin/claude --dangerously-skip-permissions --continue';
    expect(
      missingArgs(running, [
        '--dangerously-skip-permissions',
        '--dangerously-load-development-channels',
        'plugin:echelon@echelon',
      ]),
    ).toEqual(['--dangerously-load-development-channels', 'plugin:echelon@echelon']);
    expect(missingArgs('agent --prompt be brief', ['be brief'])).toEqual([]);
  });

  it('does not take the words of the first prompt for flags of the agent (missing-args-reads-prompt)', () => {
    const required = ['--dangerously-skip-permissions', '--effort', 'xhigh', '--settings', '{"a":1}'];
    // `ps` joins argv with spaces: the prompt's edges are gone, and vdx puts it right after the command.
    const prompt = 'release --effort xhigh for all, --dangerously-skip-permissions stays';
    expect(
      missingArgs(`/opt/homebrew/bin/claude ${prompt} --dangerously-skip-permissions --settings {"a":1}`, required),
    ).toEqual(['--effort', 'xhigh']);
    expect(
      missingArgs(
        `/opt/homebrew/bin/claude ${prompt} --dangerously-skip-permissions --effort xhigh --settings {"a":1}`,
        required,
      ),
    ).toEqual([]);
    // Typed by hand, in an order of its own and with no prompt in front: every flag counts.
    expect(
      missingArgs('claude --effort xhigh --settings {"a":1} --dangerously-skip-permissions --continue', required),
    ).toEqual([]);
  });

  it('compares a flag with its value, and of two --effort the last, which is the one in force', () => {
    expect(missingArgs('claude --yes --effort low --note xhigh', ['--yes', '--effort', 'xhigh'])).toEqual([
      '--effort',
      'xhigh',
    ]);
    const intercom = ['--yes', '--effort', 'xhigh', '--effort', 'high'];
    expect(missingArgs('claude --yes --effort xhigh --effort high', intercom)).toEqual([]);
    expect(missingArgs('claude --yes --effort xhigh', intercom)).toEqual(['--effort', 'high']);
    expect(missingArgs('claude --yes --effort xhigh --effort high', ['--yes', '--effort', 'xhigh'])).toEqual([
      '--effort',
      'xhigh',
    ]);
  });
});

describe('projectIdentity and hostLabel', () => {
  let root: string;
  beforeEach(() => {
    root = tmpDir('vdx-ai-id-');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('uses the origin repository name, lowercased', () => {
    execFileSync('git', ['init', '-q', root]);
    execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'git@git.example.org:Global-Auth-Gap.git']);
    expect(projectIdentity(root)).toBe('global-auth-gap');
  });

  it('falls back to the directory name without an origin (the t23b-program case)', () => {
    execFileSync('git', ['init', '-q', root]);
    expect(projectIdentity(root)).toBe(path.basename(root));
  });

  it('takes $VDX_HOST over the hostname', () => {
    expect(hostLabel({ VDX_HOST: 'lft' })).toBe('lft');
    expect(hostLabel({})).toBe(os.hostname().split('.')[0]);
  });
});

describe('runAi without tmux', () => {
  let home: string;
  let root: string;
  let logs: string[];
  const deps = (over: Partial<AiDeps> = {}): AiDeps => ({
    env: { PATH: process.env['PATH'] },
    home,
    tmux: new Tmux(`vdx-test-unused-${process.pid}`),
    interactive: false,
    shell: '/bin/sh',
    log: (l) => logs.push(l),
    out: (t) => logs.push(t),
    onPath: () => false,
    processes: () => [],
    sleep: () => {},
    confirmTimeoutMs: 1000,
    ask: () => null,
    ...over,
  });
  const opts = { path: '', restart: false, fresh: false, detach: false, dryRun: false };

  beforeEach(() => {
    home = tmpDir('vdx-ai-home-');
    root = tmpDir('vdx-ai-root-');
    logs = [];
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('refuses when there is no profile and no known agent on PATH', () => {
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('no agent to start');
  });

  it('names the broken key of a bad profile', () => {
    const profile = path.join(home, 'env.yaml');
    fs.writeFileSync(profile, 'agent: {args: [x]}\n');
    expect(runAi({ ...opts, path: root }, deps({ env: { VDX_ENVIRONMENT: profile } }))).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('agent.command');
  });

  it('will not start an interactive agent without a terminal', () => {
    expect(runAi({ ...opts, path: root }, deps({ onPath: (b) => b === 'claude' }))).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('no terminal');
  });

  it('prints the plan on --dry-run: built-in default, plain agent, no tmux', () => {
    expect(runAi({ ...opts, path: root, dryRun: true }, deps({ onPath: (b) => b === 'codex' }))).toBe(EXIT_OK);
    const out = logs.join('\n');
    expect(out).toContain('profile:  none');
    expect(out).toContain('agent:    codex\n');
    expect(out).toContain('this terminal');
  });

  it('the plan’s `agent:` line ends with the level in force — vdm’s learn reads the last --effort there', () => {
    const profile = path.join(home, 'env.yaml');
    fs.writeFileSync(
      profile,
      [
        'schema_version: "0.1"',
        'agent:',
        '  command: claude',
        '  args: [--yes, --effort, xhigh]',
        '  intercom_args: ["check --effort low"]',
        '  when:',
        '    - id: intercom-effort',
        '      if: {not: {has_file: {path: .vdx-never}}}',
        '      session: intercom',
        '      args: [--effort, high]',
        'session: {multiplexer: tmux, name: "proj@{host}"}',
        '',
      ].join('\n'),
    );
    const line = (over: Partial<typeof opts> & { intercom?: boolean }) => {
      logs = [];
      expect(runAi({ ...opts, path: root, dryRun: true, ...over }, deps({ env: { VDX_ENVIRONMENT: profile } }))).toBe(
        EXIT_OK,
      );
      return /^ {2}agent: .*$/m.exec(logs.join('\n'))?.[0];
    };
    expect(line({})).toBe('  agent:    claude --yes --effort xhigh');
    expect(line({ intercom: true })).toBe(
      "  agent:    VDX_INTERCOM=1 claude 'check --effort low' --yes --effort xhigh --effort high",
    );
  });

  it('a topic needs tmux: refused before anything starts; a focused start without one goes on', () => {
    const claude = deps({ onPath: (b) => b === 'claude' });
    expect(runAi({ ...opts, path: root, focused: true, topic: 'release', dryRun: true }, claude)).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain("a topic lives in the agent's tmux pane (@vdx_topic)");
    expect(logs.join('\n')).toContain(`without a topic: vdx ai --focused ${root}`);
    logs = [];
    expect(runAi({ ...opts, path: root, focused: true, dryRun: true }, claude)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('topic:    — none: a topic lives in the tmux pane, and this start has none');
  });

  describe('in this terminal', () => {
    // Records its args; with --resume-me and no conversation it fails at once,
    // as `claude --continue` does (exit 1, "No conversation found to continue").
    const direct = () => {
      const agent = path.join(home, 'fake-agent');
      fs.writeFileSync(
        agent,
        [
          '#!/bin/sh',
          'echo "$*" >> "$(dirname "$0")/runs"',
          'case " $* " in *" --resume-me "*)',
          '  if [ -f "$(dirname "$0")/no-conversation" ]; then exit 1; fi;;',
          'esac',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      const profile = path.join(home, 'env.yaml');
      fs.writeFileSync(
        profile,
        `agent: {command: ${agent}, args: [--base], resume_args: [--resume-me]}\nsession: {multiplexer: none}\n`,
      );
      return deps({ env: { VDX_ENVIRONMENT: profile, PATH: process.env['PATH'] }, interactive: true });
    };
    const runs = () => fs.readFileSync(path.join(home, 'runs'), 'utf8').trim().split('\n');

    it('continues the last conversation by default', () => {
      expect(runAi({ ...opts, path: root }, direct())).toBe(EXIT_OK);
      expect(runs()).toEqual(['--base --resume-me']);
    });

    it("without tmux too, the agent gets no plugin bin of the starting session's PATH — at the second try as well", () => {
      const d = direct();
      const before = process.env['PATH'];
      const rest = (before ?? '')
        .split(':')
        .filter((dir) => !dir.includes('/.claude/plugins/cache/'))
        .join(':');
      const agent = path.join(home, 'fake-agent');
      const script = fs.readFileSync(agent, 'utf8');
      fs.writeFileSync(agent, script.replace('#!/bin/sh\n', '#!/bin/sh\necho "$PATH" >> "$(dirname "$0")/paths"\n'));
      fs.writeFileSync(path.join(home, 'no-conversation'), '');
      try {
        process.env['PATH'] = `${path.join(home, '.claude/plugins/cache/market/helper/1.0.0/bin')}:${rest}`;
        expect(runAi({ ...opts, path: root }, d)).toBe(EXIT_OK);
      } finally {
        process.env['PATH'] = before;
      }
      expect(fs.readFileSync(path.join(home, 'paths'), 'utf8').trim().split('\n')).toEqual([rest, rest]);
    });

    it('with nothing to resume, starts once more without the resume args', () => {
      const d = direct();
      fs.writeFileSync(path.join(home, 'no-conversation'), '');
      expect(runAi({ ...opts, path: root }, d)).toBe(EXIT_OK);
      expect(runs()).toEqual(['--base --resume-me', '--base']);
      expect(logs.join('\n')).toContain('nothing to resume — starting without --resume-me');
    });

    it('--new starts a new conversation', () => {
      expect(runAi({ ...opts, path: root, fresh: true }, direct())).toBe(EXIT_OK);
      expect(runs()).toEqual(['--base']);
    });

    it('macOS: a guarded folder the session cannot read is named before the start, and the agent starts anyway', () => {
      const d = direct();
      const downloads = path.join(home, 'Downloads');
      fs.mkdirSync(downloads, { mode: 0o000 });
      try {
        expect(runAi({ ...opts, path: root }, { ...d, platform: 'darwin' })).toBe(EXIT_OK);
        expect(logs).toContain(
          "⚠ this session cannot read ~/Downloads — macOS holds the denial for this terminal; files there are out of the agent's reach",
        );
        expect(runs()).toEqual(['--base --resume-me']);
        logs = [];
        const profile = path.join(home, 'env.yaml');
        fs.writeFileSync(
          profile,
          fs
            .readFileSync(profile, 'utf8')
            .replace('session: {multiplexer: none}', 'session: {multiplexer: none, folders_fix: "run the fixer"}'),
        );
        expect(runAi({ ...opts, path: root }, { ...d, platform: 'darwin' })).toBe(EXIT_OK);
        expect(logs).toContain('  fix: run the fixer');
        logs = [];
        expect(runAi({ ...opts, path: root }, { ...d, platform: 'linux' })).toBe(EXIT_OK);
        expect(logs.join('\n')).not.toContain('cannot read');
      } finally {
        fs.chmodSync(downloads, 0o755);
      }
    });

    it('--focused: VDX_FOCUSED=1 for the agent, and the rules that wake it left out', () => {
      const d = direct();
      const agent = path.join(home, 'fake-agent');
      fs.writeFileSync(agent, '#!/bin/sh\necho "${VDX_FOCUSED:-plain} $*" >> "$(dirname "$0")/runs"\n', {
        mode: 0o755,
      });
      fs.writeFileSync(path.join(root, 'marker'), '');
      fs.writeFileSync(
        path.join(home, 'env.yaml'),
        `agent: {command: ${agent}, args: [--base], when: [{id: chan, if: {has_file: {path: marker}}, args: [--chan], wakes: true}]}\n` +
          'session: {multiplexer: none}\n',
      );
      d.env['VDX_FOCUSED'] = '1'; // a shell inside a focused session: its mode is not passed on
      expect(runAi({ ...opts, path: root }, d)).toBe(EXIT_OK);
      expect(d.env['VDX_FOCUSED']).toBeUndefined();
      expect(runAi({ ...opts, path: root, focused: true }, d)).toBe(EXIT_OK);
      expect(runs()).toEqual(['plain --base --chan', '1 --base']);
    });
  });
});

describe('vdx ai picks the conversation to continue (Claude Code)', () => {
  let home: string;
  let root: string;
  let logs: string[];
  let sshCalls: { args: string[]; capture: boolean; timeoutMs?: number }[];
  let answers: string[];
  /** What another machine answers over ssh: its live session files; null — it does not answer. */
  let remoteLive: object[] | null;
  let remoteHome: string;
  let liveHere: LiveSession[];
  const opts = { path: '', restart: false, fresh: false, detach: false, dryRun: false };
  // The script is the last word of an ssh call, the machine the one before it.
  const asked = () => sshCalls.filter((c) => c.capture).map((c) => c.args[c.args.length - 1]);
  const remoteRuns = () => sshCalls.filter((c) => !c.capture).map((c) => c.args);

  beforeEach(() => {
    home = tmpDir('vdx-ai-conv-home-');
    root = tmpDir('vdx-ai-conv-root-');
    logs = [];
    sshCalls = [];
    answers = [];
    remoteLive = [];
    remoteHome = '/Users/elsewhere';
    liveHere = [];
    // The project's memory is inside it already: these tests are about the conversation.
    fs.mkdirSync(path.join(root, '.claude'));
    fs.writeFileSync(
      path.join(root, '.claude', 'settings.local.json'),
      JSON.stringify({ autoMemoryDirectory: `${fs.realpathSync(root)}/.claude/memory/` }),
    );
    // A `claude` that records its args and exits: what `vdx ai` ran it with.
    fs.mkdirSync(path.join(home, 'bin'));
    fs.writeFileSync(path.join(home, 'bin', 'claude'), '#!/bin/sh\necho "$*" >> "$(dirname "$0")/../runs"\n', {
      mode: 0o755,
    });
    fs.writeFileSync(
      path.join(home, 'env.yaml'),
      `agent: {command: ${path.join(home, 'bin', 'claude')}, args: [--base], resume_args: [--continue]}\nsession: {multiplexer: none}\n`,
    );
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });

  const deps = (over: Partial<AiDeps> = {}): AiDeps => ({
    env: {
      VDX_ENVIRONMENT: path.join(home, 'env.yaml'),
      VDX_HOST: 'lft',
      CLAUDE_CONFIG_DIR: path.join(home, 'cc'),
      PATH: process.env['PATH'],
      // The list's words are what the tests read: no bold titles at the terminal they pretend to be.
      NO_COLOR: '1',
    },
    home,
    tmux: new Tmux(`vdx-test-unused-${process.pid}`),
    interactive: true,
    shell: '/bin/sh',
    log: (l) => logs.push(l),
    out: (t) => logs.push(t),
    onPath: () => false,
    processes: () => [],
    sleep: () => {},
    confirmTimeoutMs: 1000,
    ask: () => answers.shift() ?? null,
    version: '0.19.0',
    ssh: (args, capture, timeoutMs) => {
      sshCalls.push({ args, capture, timeoutMs });
      if (!capture) return { status: 0, stdout: '' };
      if (!remoteLive) return { status: 255, stdout: '' };
      return { status: 0, stdout: [`home=${remoteHome}`, ...remoteLive.map((o) => JSON.stringify(o))].join('\n') };
    },
    liveHere: () => liveHere,
    ...over,
  });
  const conv = (id: string, machine: string | null, minutesAgo: number) =>
    writeConversation(
      path.join(home, 'cc'),
      root,
      id,
      [...(machine ? [startedOn(machine)] : []), userLine('hi'), promptLine(`prompt ${id.slice(0, 4)}`)],
      minutesAgo,
    );
  const runs = () => {
    const f = path.join(home, 'runs');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n') : [];
  };
  const text = () => logs.join('\n');

  it('a plain choice still names a machine that did not answer', () => {
    fs.writeFileSync(
      path.join(home, 'env.yaml'),
      `agent: {command: ${path.join(home, 'bin', 'claude')}, args: [--base], resume_args: [--continue]}\n` +
        'session: {multiplexer: none, machines: [m3]}\n',
    );
    conv(ID.a, 'lft', 30);
    remoteLive = null; // an ssh session here without the key agent: m3 refuses the key
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual([`--base --resume ${ID.a}`]);
    expect(text()).toContain('note: m3 does not answer over ssh — what runs there is not known');
  });

  it("passes over the intercom session's conversations: the person continues their own", () => {
    conv(ID.a, 'lft', 30);
    const mailStart = hookLine(`${machineLine('lft')}; …\n${INTERCOM_LINE_PREFIX} (\`vdx ai --intercom\`): …`);
    writeConversation(path.join(home, 'cc'), root, ID.b, [mailStart, userLine('/vdm:intercom check')], 5);
    answers = ['should not be read'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual([`--base --resume ${ID.a}`]);
    expect(answers).toHaveLength(1);
    // Named, it is opened all the same.
    expect(runAi({ ...opts, path: root, conversation: ID.b }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual([`--base --resume ${ID.a}`, `--base --resume ${ID.b}`]);
  });

  it("passes over the HQ session's conversations, and says so when there are no others", () => {
    const hqStart = hookLine(`${machineLine('lft')}; …\n${HQ_LINE_PREFIX} (\`vdx ai --hq\`): …`);
    writeConversation(path.join(home, 'cc'), root, ID.b, [hqStart, userLine('/echelon:whatsup')], 5);
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual(['--base']);
    expect(text()).toContain(
      "only the HQ session's conversations here (1; vdx ai --conversation <id> opens one) — starting a new one",
    );
    conv(ID.a, 'lft', 30);
    answers = ['should not be read'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual(['--base', `--base --resume ${ID.a}`]);
    expect(answers).toHaveLength(1);
  });

  it("a transcript with the line under its former name stays the intercom session's", () => {
    conv(ID.a, 'lft', 30);
    const mailStart = hookLine(
      `${machineLine('lft')}; …\n· this is the project's mail session (\`vdx ai --intercom\`): …`,
    );
    writeConversation(path.join(home, 'cc'), root, ID.b, [mailStart, userLine('/vdm:intercom check')], 5);
    answers = ['should not be read'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual([`--base --resume ${ID.a}`]);
    expect(answers).toHaveLength(1);
  });

  it("only the intercom session's conversations: a new one, and the line says they are there", () => {
    const mailStart = hookLine(`${machineLine('lft')}; …\n${INTERCOM_LINE_PREFIX} (\`vdx ai --intercom\`): …`);
    writeConversation(path.join(home, 'cc'), root, ID.b, [mailStart, userLine('/vdm:intercom check')], 5);
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual(['--base']);
    expect(text()).toContain(
      "only the intercom session's conversations here (1; vdx ai --conversation <id> opens one) — starting a new one",
    );
  });

  it("continues this machine's newest conversation and asks nothing when no other machine has one", () => {
    conv(ID.a, 'lft', 30);
    conv(ID.b, null, 60);
    writeHistory(path.join(home, 'cc'), root, [ID.b]); // typed in here before vdx named the machine
    answers = ['should not be read'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual([`--base --resume ${ID.a}`]);
    expect(answers).toHaveLength(1);
    expect(text()).toContain('continuing lft');
  });

  it('starts a new conversation when the project has none — not --continue', () => {
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual(['--base']);
    expect(text()).toContain('no conversation of this project yet');
  });

  it("Enter takes the newest overall; another machine's is continued on that machine, over ssh", () => {
    conv(ID.a, 'lft', 30);
    conv(ID.b, 'm3', 5);
    answers = [''];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual([]);
    expect(text()).toMatch(/1 {2}m3 +5 min ago +unfinished/);
    expect(text()).toMatch(/2 {2}lft +30 min ago +unfinished/);
    expect(text()).toContain('Enter → 1');
    // BatchMode, 5 s to connect, a dead link noticed, and the call itself cut at its limit (restore-after-any-crash DL #7).
    expect(sshCalls[0]!.args.slice(0, -1)).toEqual([
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=5',
      '-o',
      'ServerAliveInterval=10',
      '-o',
      'ServerAliveCountMax=3',
      'm3',
    ]);
    expect(sshCalls[0]!.timeoutMs).toBe(30_000);
    // The vdx there reports on the project; an older one, or none — the script of live sessions.
    expect(asked()).toEqual([expect.stringMatching(/^vdx ai .* --report 2>\/dev\/null \|\| sh -c .*sessions/)]);
    expect(remoteRuns()).toHaveLength(1);
    // The attach's own ssh options first (restore-after-any-crash DL #10), then the terminal, the machine, the script.
    expect(remoteRuns()[0]!.slice(-3, -1)).toEqual(['-t', 'm3']);
    expect(remoteRuns()[0]!.at(-1)).toContain(`exec vdx ai ${root} --conversation ${ID.b}`);
  });

  it('Ctrl-D at the question starts nothing — it is a cancel, not "no terminal"', () => {
    conv(ID.a, 'lft', 30);
    conv(ID.b, 'm3', 5);
    answers = []; // ask() answers null: end of input
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_LAUNCH_FAILED);
    expect(runs()).toEqual([]);
    expect(remoteRuns()).toEqual([]);
    expect(text()).toContain('no answer — nothing started');
  });

  it("a number picks this machine's conversation instead; n — a new one", () => {
    conv(ID.a, 'lft', 30);
    conv(ID.b, 'm3', 5);
    answers = ['2'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    answers = ['n'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual([`--base --resume ${ID.a}`, '--base']);
    expect(remoteRuns()).toEqual([]);
  });

  it('the other machine does not answer: vdx asks, and y continues the conversation here', () => {
    conv(ID.a, 'lft', 30);
    conv(ID.b, 'm3', 5);
    remoteLive = null;
    answers = ['', 'y'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(sshCalls).toHaveLength(1); // asked once; nothing run there
    // said under the list, before the person picks — not only after Enter
    expect(text()).toMatch(/ {2}note: m3 does not answer over ssh — what runs there is not known\n+ {2}Enter → 1/);
    expect(text()).toContain('m3 does not answer over ssh');
    expect(runs()).toEqual([`--base --resume ${ID.b}`]);
  });

  it('…and without a yes starts nothing', () => {
    conv(ID.b, 'm3', 5);
    remoteLive = null;
    answers = ['', ''];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_LAUNCH_FAILED);
    expect(runs()).toEqual([]);
    expect(text()).toContain('nothing started');
    expect(text()).toContain(`--conversation ${ID.b}`);
  });

  it("without a terminal: this machine's newest, and the other machine's named with the command for it", () => {
    conv(ID.a, 'lft', 30);
    conv(ID.b, 'm3', 5);
    answers = ['should not be read'];
    expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(answers).toHaveLength(1);
    expect(text()).toContain(`resume:   --resume ${ID.a}`);
    expect(text()).toContain('conversation: continuing lft');
    expect(text()).toContain(
      `note: m3 has a newer conversation bbbbbbbb — continue it there: vdx ai@m3 ${root} --conversation ${ID.b}`,
    );
  });

  it("with only another machine's conversation and no terminal, a new one here — never theirs", () => {
    conv(ID.b, 'm3', 5);
    expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(text()).toContain('resume:   —');
    expect(text()).toContain('no idle conversation of this machine — starting a new one');
  });

  it('a conversation of an unknown machine is never taken without a terminal (the t23b-program case)', () => {
    conv(ID.a, null, 300);
    conv(ID.b, null, 55);
    writeHistory(path.join(home, 'cc'), root, [ID.a]);
    expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(text()).toContain(`resume:   --resume ${ID.a}`);
    expect(text()).toContain('note: a newer conversation bbbbbbbb is of an unknown machine (never typed in here)');
  });

  it('…at a terminal it is offered, marked, and continued here only after a yes', () => {
    conv(ID.b, null, 55);
    answers = ['', 'y'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(text()).toMatch(/1 {2}\? +55 min ago +unfinished, machine unknown/);
    expect(runs()).toEqual([`--base --resume ${ID.b}`]);
    expect(sshCalls).toEqual([]); // no machine to ask: none is named
    answers = ['', ''];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_LAUNCH_FAILED);
    expect(runs()).toHaveLength(1);
  });

  it('--conversation continues that one and asks nothing', () => {
    conv(ID.a, 'lft', 30);
    conv(ID.b, 'm3', 5);
    expect(runAi({ ...opts, path: root, conversation: ID.c }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual([`--base --resume ${ID.c}`]);
    expect(sshCalls).toEqual([]);
  });

  it("the only agent of the project, running on another machine, is attached to there — even in a conversation not that machine's newest (P1)", () => {
    conv(ID.a, 'lft', 30);
    conv(ID.b, 'm3', 5);
    conv(ID.c, 'm3', 120);
    remoteLive = [{ pid: 10984, sessionId: ID.c, tmux: 'proj@m3:@25.%25', status: 'busy' }];
    answers = ['should not be read'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(answers).toHaveLength(1);
    expect(text()).toMatch(/the only agent of .* runs on m3 \(proj@m3\), and no terminal at your seat shows it/);
    expect(remoteRuns()).toHaveLength(1);
    expect(remoteRuns()[0]!.at(-1)).toContain(`--conversation ${ID.c}`);
    expect(runs()).toEqual([]);
  });

  it('a running session tells the machine of a conversation from before vdx named machines', () => {
    conv(ID.a, 'lft', 30);
    conv(ID.b, 'm3', 300);
    conv(ID.c, null, 5); // the t23b-program case: newest, never typed in here
    remoteLive = [{ pid: 10984, sessionId: ID.c, status: 'waiting' }];
    expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(text()).toContain(`resume:   --resume ${ID.a}`);
    expect(text()).toContain(
      `note: m3 has a newer conversation cccccccc, running on m3 now (pid 10984, waiting) — continue it there: vdx ai@m3 ${root} --conversation ${ID.c}`,
    );
  });

  it('a conversation running here outside tmux is continued only after a yes — two sessions would write to it', () => {
    conv(ID.a, 'lft', 30);
    liveHere = [{ pid: 4242, conversation: ID.a, tmux: null, status: 'busy', cwd: null }];
    // It runs in a terminal here: Enter passes it by (DL #2); picked, it asks.
    answers = ['1', ''];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_LAUNCH_FAILED);
    expect(text()).toMatch(/1 {2}pid 4242 on lft {2}⏳ working {2}prompt aaaa · open on lft \(here\)/);
    expect(text()).toContain('Enter → n');
    answers = ['1', 'y'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual([`--base --resume ${ID.a}`]);
  });

  it('…without a terminal it is not taken, and a machine that does not answer is named', () => {
    conv(ID.a, 'lft', 30);
    conv(ID.b, 'm3', 300);
    liveHere = [{ pid: 4242, conversation: ID.a, tmux: null, status: 'busy', cwd: null }];
    remoteLive = null;
    expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(text()).toContain('resume:   —');
    expect(text()).toContain('no idle conversation of this machine — starting a new one');
    expect(text()).toContain(
      'note: a newer conversation aaaaaaaa, running here now (pid 4242, busy) — not taken: it would have two sessions',
    );
    expect(text()).toContain('note: m3 does not answer over ssh — what runs there is not known');
  });

  it('started by `vdx ai@lft` from m3: lft goes by its name, and m3 is where the person is', () => {
    conv(ID.a, 'lft', 30);
    conv(ID.c, 'm3', 5);
    liveHere = [{ pid: 4242, conversation: ID.a, tmux: null, status: 'busy', cwd: null }];
    const d = deps();
    d.env['VDX_AI_FROM'] = 'm3';
    expect(runAi({ ...opts, path: root, dryRun: true }, d)).toBe(EXIT_OK);
    expect(text()).toContain('no idle conversation on lft — starting a new one');
    expect(text()).toContain('note: a newer conversation aaaaaaaa, running on lft now (pid 4242, busy) — not taken');
    // No `vdx ai@m3` for a person sitting at m3: that is ssh to itself.
    expect(text()).toContain(
      `note: m3 has a newer conversation cccccccc — continue it where you are: vdx ai ${root} --conversation ${ID.c}`,
    );
    expect(text()).not.toMatch(/\bhere\b/);
    expect(d.env['VDX_AI_FROM']).toBeUndefined(); // the agent started on lft does not inherit it
  });

  it('…and a conversation that runs on lft is asked about on lft, not "here"', () => {
    conv(ID.a, 'lft', 30);
    liveHere = [{ pid: 4242, conversation: ID.a, tmux: null, status: 'busy', cwd: null }];
    const questions: string[] = [];
    answers = ['', ''];
    const d = deps({ ask: (q) => (questions.push(q), answers.shift() ?? null) });
    d.env['VDX_AI_FROM'] = 'm3';
    expect(runAi({ ...opts, path: root }, d)).toBe(EXIT_LAUNCH_FAILED);
    // The only agent, and no terminal at m3 shows it: no list — straight to the question.
    expect(text()).toMatch(/the only agent of .* runs on lft \(pid 4242\), and no terminal at your seat shows it/);
    expect(questions[0]).toBe(
      `Continue aaaaaaaa on lft? It runs on lft right now (pid 4242); two sessions would write to it. [y/N]: `,
    );
    expect(text()).toContain(
      `nothing started. On lft: vdx ai@lft ${root} --conversation ${ID.a} · a new conversation: vdx ai@lft --new ${root}`,
    );
  });

  describe('the profile names the machines (session.machines)', () => {
    const agentOnM3 = (cwd: string, id: string = ID.c) => ({
      pid: 10984,
      sessionId: id,
      tmux: 'proj@m3:@25.%25',
      status: 'idle',
      cwd,
    });
    const asked = () => sshCalls.filter((c) => c.capture).map((c) => c.args[c.args.length - 2]);
    beforeEach(() => {
      fs.writeFileSync(
        path.join(home, 'env.yaml'),
        `agent: {command: ${path.join(home, 'bin', 'claude')}, args: [--base], resume_args: [--continue]}\n` +
          'session: {multiplexer: none, machines: [lft, m3]}\n',
      );
    });

    it('asks them even when no conversation names them — the t23b-program case', () => {
      conv(ID.a, 'lft', 300);
      conv(ID.c, null, 5); // started on m3 before vdx named machines; never typed in here
      remoteLive = [agentOnM3(root)];
      answers = ['should not be read'];
      expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
      expect(asked()).toEqual(['m3']); // never this machine
      expect(text()).toMatch(/the only agent of .* runs on m3 \(proj@m3\)/);
      expect(remoteRuns()[0]!.at(-1)).toContain(`--conversation ${ID.c}`);
      expect(runs()).toEqual([]);
    });

    // vdx-ai-predictable DL #34: a new conversation the person asked for is that — here as next to an agent here.
    it('--new while an agent of this project runs there: started here, nothing asked', () => {
      const proj = path.join(home, 'AI Projects', 'proj'); // m3 keeps it under its own home
      fs.mkdirSync(proj, { recursive: true });
      remoteLive = [agentOnM3(path.join(remoteHome, 'AI Projects', 'proj'))];
      // A fresh folder is asked about its Claude memory too: only that question.
      const questions: string[] = [];
      answers = [''];
      const d = deps({ ask: (q) => (questions.push(q), answers.shift() ?? null) });
      expect(runAi({ ...opts, path: proj, fresh: true }, d)).toBe(EXIT_OK);
      expect(questions.filter((q) => q.includes('anyway'))).toEqual([]);
      expect(text()).not.toContain('an agent of this project');
      expect(runs()).toEqual(['--base']);
      // With nobody to ask, the plan says the same.
      logs = [];
      expect(runAi({ ...opts, path: proj, fresh: true, dryRun: true }, deps({ interactive: false }))).toBe(EXIT_OK);
      expect(text()).not.toContain('an agent of this project');
      expect(runs()).toEqual(['--base']);
    });

    it('started by `vdx ai@lft` from m3: the agent on m3 is where the person is — its command has no ssh', () => {
      const proj = path.join(home, 'AI Projects', 'proj');
      fs.mkdirSync(proj, { recursive: true });
      remoteLive = [agentOnM3(path.join(remoteHome, 'AI Projects', 'proj'))];
      const d = deps({ interactive: false });
      d.env['VDX_AI_FROM'] = 'm3';
      expect(runAi({ ...opts, path: proj }, d)).toBe(EXIT_LAUNCH_FAILED);
      expect(text()).toContain(
        `an agent of this project is running on m3, where you are, now (proj@m3, idle) — attach: vdx ai '${path.join(remoteHome, 'AI Projects', 'proj')}'`,
      );
      expect(text()).toContain('a new conversation on lft needs a yes');
    });

    it('an agent outside tmux gets no command — `vdx ai` attaches only to one in tmux', () => {
      remoteLive = [{ ...agentOnM3(root), tmux: null }];
      expect(runAi({ ...opts, path: root }, deps({ interactive: false }))).toBe(EXIT_LAUNCH_FAILED);
      expect(logs).toContain('an agent of this project is running on m3 now (pid 10984, idle)');
    });

    it('a new conversation vdx picks itself, with nobody to ask: nothing starts, and the line says why', () => {
      remoteLive = [agentOnM3(root)];
      answers = ['should not be read'];
      expect(runAi({ ...opts, path: root }, deps({ interactive: false }))).toBe(EXIT_LAUNCH_FAILED);
      expect(answers).toHaveLength(1);
      expect(text()).toContain(
        'nothing started: an agent of this project runs on m3, and a new conversation here, on lft, needs a yes — at a terminal, or --yes',
      );
    });

    it('--no-input at a terminal puts no question: as with nobody to ask, and the line names --yes', () => {
      remoteLive = [agentOnM3(root)];
      answers = ['y'];
      expect(runAi({ ...opts, path: root, noInput: true }, deps())).toBe(EXIT_LAUNCH_FAILED);
      expect(answers).toEqual(['y']);
      expect(text()).toContain('needs a yes — at a terminal, or --yes');
      expect(runs()).toEqual([]);
    });

    it('--yes and --no-input together are a usage error, before anything', () => {
      expect(runAi({ ...opts, path: root, yes: true, noInput: true }, deps())).toBe(EXIT_USAGE);
      expect(text()).toContain('--yes answers every question, --no-input puts none — pick one');
      expect(runs()).toEqual([]);
    });

    it('--focused --detach while the project runs there: a session of its own, nobody asked — an HQ starts steps so', () => {
      remoteLive = [agentOnM3(root)];
      answers = ['should not be read'];
      expect(runAi({ ...opts, path: root, focused: true, detach: true }, deps())).toBe(EXIT_OK);
      expect(answers).toHaveLength(1);
      expect(runs()).toEqual(['--base']);
    });

    it('a project without conversations here, its agent running there: attached to there (P1) — not a new one here', () => {
      remoteLive = [agentOnM3(root)];
      answers = ['should not be read'];
      expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
      expect(text()).toMatch(/the only agent of .* runs on m3 \(proj@m3\)/);
      expect(remoteRuns()).toHaveLength(1);
      expect(remoteRuns()[0]!.at(-1)).toContain(`--conversation ${ID.c}`);
      expect(runs()).toEqual([]);
    });

    it('…without a terminal nothing starts: a new conversation here waits for a yes', () => {
      remoteLive = [agentOnM3(root)];
      expect(runAi({ ...opts, path: root }, deps({ interactive: false }))).toBe(EXIT_LAUNCH_FAILED);
      expect(text()).toContain('no conversation of this project yet');
      expect(text()).toContain('an agent of this project is running on m3 now');
      expect(remoteRuns()).toEqual([]);
      expect(runs()).toEqual([]);
    });

    it('with no idle conversation of this machine and no terminal, the new one waits for a yes too', () => {
      conv(ID.c, 'm3', 5);
      remoteLive = [agentOnM3(root)];
      expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
      expect(text()).toContain('no idle conversation of this machine — starting a new one');
      expect(text()).toContain(
        `conversation: an agent of this project is running on m3 now (proj@m3, idle) — there: vdx ai@m3 ${root}`,
      );
    });

    it('an agent of another project there is not in the way; a machine that does not answer is named', () => {
      remoteLive = [agentOnM3('/Users/elsewhere/AI Projects/other')];
      expect(runAi({ ...opts, path: root, fresh: true }, deps())).toBe(EXIT_OK);
      remoteLive = null;
      expect(runAi({ ...opts, path: root, fresh: true }, deps())).toBe(EXIT_OK);
      expect(runs()).toEqual(['--base', '--base']);
      expect(text()).toContain('note: m3 does not answer over ssh — what runs there is not known');
      expect(text()).not.toContain('an agent of this project');
    });
  });

  it('--conversation is refused for an agent that is not Claude Code', () => {
    fs.writeFileSync(
      path.join(home, 'env.yaml'),
      'agent: {command: codex, resume_args: [resume]}\nsession: {multiplexer: none}\n',
    );
    expect(runAi({ ...opts, path: root, conversation: ID.c }, deps())).toBe(EXIT_USAGE);
    expect(text()).toContain('--conversation names a Claude Code conversation');
  });

  it('another agent keeps the profile resume_args — vdx reads no conversations for it', () => {
    fs.writeFileSync(path.join(home, 'bin', 'codex'), fs.readFileSync(path.join(home, 'bin', 'claude')), {
      mode: 0o755,
    });
    fs.writeFileSync(
      path.join(home, 'env.yaml'),
      `agent: {command: ${path.join(home, 'bin', 'codex')}, args: [--base], resume_args: [resume, --last]}\nsession: {multiplexer: none}\n`,
    );
    conv(ID.b, 'm3', 5);
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(runs()).toEqual(['--base resume --last']);
  });

  describe('one list for a plain start (vdx-ai-predictable)', () => {
    const withWrap = () =>
      fs.writeFileSync(
        path.join(home, 'env.yaml'),
        `agent: {command: ${path.join(home, 'bin', 'claude')}, args: [--base], resume_args: [--continue]}\n` +
          'session: {multiplexer: none, machines: [m3], wrap_skills: [vdm:wrap]}\n',
      );
    /** What a vdx 0.44+ on m3 answers: its report on the project. */
    const report = (over: object = {}) =>
      deps({
        ssh: (args, capture) => {
          sshCalls.push({ args, capture });
          if (!capture) return { status: 0, stdout: '' };
          return {
            status: 0,
            stdout: JSON.stringify({
              vdx: '0.44.0',
              machine: 'm3',
              home: remoteHome,
              sessions: [],
              agents: [],
              typed: [],
              transcripts: [],
              ...over,
            }),
          };
        },
      });
    const agentThere = (over: object = {}) => ({
      machine: 'm3',
      session: 'proj@m3',
      pid: 10984,
      conversation: ID.c,
      status: 'idle',
      activeAt: Date.now() - 60_000,
      draft: 0,
      focused: false,
      topic: null,
      mail: false,
      openAt: [],
      title: 'On m3',
      empty: false,
      finished: false,
      ...over,
    });

    it('a finished conversation (wrap, nothing typed after) is not continued without asking; Enter passes it by', () => {
      withWrap();
      remoteLive = [];
      writeConversation(
        path.join(home, 'cc'),
        root,
        ID.a,
        [startedOn('lft'), userLine('work'), skillLine('vdm:wrap'), bashLine('sh /tmp/c.sh')],
        5,
      );
      conv(ID.b, 'lft', 60);
      answers = [''];
      expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
      expect(text()).toMatch(/1 {2}lft +5 min ago +✅ finished/);
      expect(text()).toMatch(/2 {2}lft .* unfinished/);
      expect(text()).toContain('Enter → 2');
      expect(runs()).toEqual([`--base --resume ${ID.b}`]);
    });

    it('a terminal over ssh with no seat mark (an attach of vdx before 0.44) is the other machine of two: here', () => {
      withWrap();
      conv(ID.a, 'lft', 30);
      answers = [''];
      const d = report({ agents: [agentThere({ openAt: ['m3', '?'] })] });
      expect(runAi({ ...opts, path: root }, d)).toBe(EXIT_OK);
      expect(text()).toMatch(/1 {2}proj@m3 {2}💤 idle {2}On m3 · open on lft \(here\)/);
      expect(text()).toContain('Enter → 2');
      expect(remoteRuns()).toEqual([]);
    });

    it("a program's SDK run is not listed; a conversation running there is no «not here yet»", () => {
      withWrap();
      conv(ID.a, 'lft', 30);
      writeConversation(path.join(home, 'cc'), root, ID.b, [userLine('Review this change', 'sdk-py')], 5);
      answers = ['n'];
      const running = { id: ID.c, mtime: Date.now(), size: 10_000_000 };
      const d = report({ agents: [agentThere({ openAt: ['lft'] })], transcripts: [running] });
      expect(runAi({ ...opts, path: root }, d)).toBe(EXIT_OK);
      expect(text()).not.toContain('bbbbbbbb');
      expect(text()).not.toContain('not here yet');
    });

    it('an agent a terminal at this seat shows is marked, and Enter does not take it (DL #2)', () => {
      withWrap();
      conv(ID.a, 'lft', 30);
      answers = [''];
      const d = report({ agents: [agentThere({ openAt: ['lft'] })] });
      expect(runAi({ ...opts, path: root }, d)).toBe(EXIT_OK);
      expect(text()).toMatch(/1 {2}proj@m3 {2}💤 idle {2}On m3 · open on lft \(here\)/);
      expect(text()).toContain('Enter → 2');
      expect(runs()).toEqual([`--base --resume ${ID.a}`]);
      expect(remoteRuns()).toEqual([]);
    });

    it("the other machine's report: its agents, the machine of a conversation typed there, a copy here that is behind", () => {
      withWrap();
      conv(ID.a, 'lft', 30);
      conv(ID.b, null, 40); // no machine line: typed on m3 (its history.jsonl)
      const behind = { id: ID.a, mtime: Date.now(), size: 10_000_000 }; // m3 wrote on since our copy
      answers = ['4'];
      const focused = agentThere({
        session: 'proj@m3-2',
        pid: 10985,
        conversation: ID.d,
        status: 'busy',
        activeAt: Date.now(),
        focused: true,
        topic: 'search',
        title: 'Focused',
      });
      const d = report({
        agents: [agentThere({ draft: 12, openAt: ['m3'] }), focused],
        typed: [ID.b],
        transcripts: [behind],
      });
      expect(runAi({ ...opts, path: root }, d)).toBe(EXIT_OK);
      expect(text()).toMatch(/1 {2}proj@m3-2 {2}⏳ working +🎯 {2}Focused/);
      expect(text()).toMatch(/2 {2}proj@m3 {4}💤 draft \(12 chars\) +On m3 · open on m3/);
      expect(text()).toMatch(/3 {2}m3 +30 min ago +not here yet from m3 — continues there/);
      expect(text()).toMatch(/4 {2}m3 +40 min ago +unfinished/);
      expect(text()).toContain('note: 1 conversation not here yet from another machine (sync behind)');
      expect(remoteRuns()[0]!.at(-1)).toContain(`--conversation ${ID.b}`);
      expect(runs()).toEqual([]);
    });

    it("left after a look — by the history.jsonl here, or by the other machine's report — and Enter passes them by", () => {
      withWrap();
      conv(ID.a, 'lft', 30);
      conv(ID.b, 'lft', 40);
      const day = 86_400_000;
      const now = Date.now();
      // Here: typed in ID.a five days ago, `/clear` in it now — the owner's look (Sidetrack #18).
      fs.writeFileSync(
        path.join(home, 'cc', 'history.jsonl'),
        [
          { display: 'go on', timestamp: now - 5 * day, sessionId: ID.a },
          { display: '/clear', timestamp: now - 60_000, sessionId: ID.a },
        ]
          .map((e) => JSON.stringify({ pastedContents: {}, project: root, ...e }))
          .join('\n') + '\n',
      );
      // There: ID.b was typed in on m3 three days ago and cleared there now; an older vdx would send no history.
      answers = [''];
      const d = report({
        history: [{ id: ID.b, typed: now - 3 * day, cleared: now - 120_000 }],
      });
      expect(runAi({ ...opts, path: root }, d)).toBe(EXIT_OK);
      expect(text()).toMatch(/lft +30 min ago +left after a look/);
      expect(text()).toMatch(/lft +40 min ago +left after a look/);
      expect(text()).not.toContain('unfinished');
      // Enter: neither is continued — a new conversation.
      expect(runs()).toEqual(['--base']);
    });

    // The owner on lft, 2026-11-26: «Если сессия была focused насколько правильно ее запуск такой — все настройки будут
    // восстановлены?» — a 🎯 row went on as a plain agent, with the channel flag and no topic (vdx-ai-list-owner-findings).
    describe('a row goes on as what it was', () => {
      const recording = (rule = '') => {
        fs.writeFileSync(
          path.join(home, 'bin', 'claude'),
          '#!/bin/sh\necho "F=$VDX_FOCUSED H=$VDX_HQ $*" >> "$(dirname "$0")/../runs"\n',
          { mode: 0o755 },
        );
        fs.writeFileSync(path.join(root, 'wake-me'), '');
        fs.writeFileSync(
          path.join(home, 'env.yaml'),
          `agent: {command: ${path.join(home, 'bin', 'claude')}, args: [--base], resume_args: [--continue], ` +
            `when: [{id: chan, if: {has_file: {path: wake-me}}, args: [--chan], wakes: true}${rule}]}\n` +
            'session: {multiplexer: none, wrap_skills: [vdm:wrap]}\n',
        );
      };
      // Finished and newest: the start asks, and the rows are picked by number.
      const wrapped = (id: string) =>
        writeConversation(
          path.join(home, 'cc'),
          root,
          id,
          [startedOn('lft'), userLine('done'), skillLine('vdm:wrap')],
          1,
        );
      const focusedConv = (id: string, minutesAgo: number) =>
        writeConversation(
          path.join(home, 'cc'),
          root,
          id,
          [startedOn('lft'), hookLine(topicLine('step 7')), userLine('hi')],
          minutesAgo,
        );

      it('a 🎯 row: focused, its topic back, the waking rule left out; the command under it says --focused', () => {
        recording();
        focusedConv(ID.a, 5);
        conv(ID.b, 'lft', 30);
        // Newest and unfinished: taken without a question — focused all the same.
        expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
        expect(runs()).toEqual([`F=1 H= --base --resume ${ID.a}`]);
        wrapped(ID.c);
        logs = [];
        expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
        expect(text()).toContain(`vdx ai ${shellQuote(root)} --focused --conversation ${ID.a}`);
        expect(text()).toContain(`vdx ai ${shellQuote(root)} --conversation ${ID.b}`);
        answers = ['3', '2'];
        expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
        expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
        // Not a 🎯 row: as it was, the waking rule kept.
        expect(runs().slice(1)).toEqual([`F= H= --base --chan --resume ${ID.b}`, `F=1 H= --base --resume ${ID.a}`]);
      });

      it('a focused conversation named without --focused: started as asked, and a line says how to have it focused', () => {
        recording();
        focusedConv(ID.a, 5);
        expect(runAi({ ...opts, path: root, conversation: ID.a }, deps())).toBe(EXIT_OK);
        expect(runs()).toEqual([`F= H= --base --chan --resume ${ID.a}`]);
        expect(text()).toContain(
          `note: ${ID.a.slice(0, 8)} was a focused conversation «step 7» — this start is not focused; ` +
            `focused again: vdx ai ${shellQuote(root)} --focused --conversation ${ID.a}`,
        );
        logs = [];
        expect(runAi({ ...opts, path: root, conversation: ID.a, focused: true }, deps())).toBe(EXIT_OK);
        expect(text()).not.toContain('was a focused conversation');
      });

      // DL #5: a past HQ conversation is found in «all conversations», 👑, and goes on as the HQ session.
      it('`a` lists the HQ session’s conversations with 👑; one picked goes on as the HQ session', () => {
        recording();
        const hqStart = hookLine(`${machineLine('lft')}; …\n${HQ_LINE_PREFIX} (\`vdx ai --hq\`): …`);
        writeConversation(path.join(home, 'cc'), root, ID.c, [hqStart, userLine('/echelon:whatsup')], 60);
        conv(ID.a, 'lft', 5);
        conv(ID.b, 'lft', 10);
        wrapped(ID.d);
        answers = ['a', '4'];
        expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
        expect(text()).toMatch(/\n {2}4 {2}lft .+ unfinished +👑\n/);
        expect(runs()).toEqual([`F= H=1 --base --chan --resume ${ID.c}`]);
      });
    });

    // The owner on lft, 2026-11-26: «было бы классно иметь возможность в not runs now сессии выбрать ГДЕ её запустить» —
    // and never on a copy Syncthing has not brought yet (vdx-ai-list-owner-findings П. 5, DL #8).
    describe('a conversation nobody runs goes on on a machine the person picks', () => {
      /** m3's copy of `file`: as it is here, or `more` bytes longer. */
      const copyOf = (id: string, file: string, more = 0) => {
        const st = fs.statSync(file);
        return { id, mtime: st.mtimeMs, size: st.size + more };
      };

      it("<n>@lft continues m3's conversation here, where its copy is as new; <n>@m3 — lft's on m3", () => {
        withWrap();
        const a = conv(ID.a, 'm3', 5);
        const b = conv(ID.b, 'lft', 30);
        answers = ['1@lft'];
        const d = () => report({ transcripts: [copyOf(ID.a, a), copyOf(ID.b, b)] });
        expect(runAi({ ...opts, path: root }, d())).toBe(EXIT_OK);
        expect(text()).toContain('<n>@<machine> on another machine');
        expect(text()).toContain(`continuing here: m3  5 min ago  ${ID.a.slice(0, 8)}`);
        expect(runs()).toEqual([`--base --resume ${ID.a}`]);
        expect(remoteRuns()).toEqual([]);
        answers = ['2@M3'];
        expect(runAi({ ...opts, path: root }, d())).toBe(EXIT_OK);
        expect(text()).toContain(`continuing on m3: lft  30 min ago  ${ID.b.slice(0, 8)}`);
        expect(remoteRuns()[0]!.at(-1)).toContain(`--conversation ${ID.b}`);
        expect(runs()).toHaveLength(1);
      });

      it('not on a machine whose copy is behind, or has none: the line says why, and the question comes again', () => {
        withWrap();
        const a = conv(ID.a, 'm3', 5);
        conv(ID.b, 'lft', 30);
        // m3 wrote on in ID.a since our copy; ID.b never reached m3.
        answers = ['1@lft', '2@m3', '3@m3', '1@nyc', 'n'];
        const d = report({ transcripts: [copyOf(ID.a, a, 4096)] });
        expect(runAi({ ...opts, path: root }, d)).toBe(EXIT_OK);
        expect(text()).toContain(
          `${ID.a.slice(0, 8)} does not go on on lft: its copy is behind m3's — Syncthing has not brought it yet`,
        );
        expect(text()).toContain(`${ID.b.slice(0, 8)} does not go on on m3: no copy yet — lft has it`);
        // A row past the list is not understood; a machine not in the profile is said so.
        expect(text()).toContain('1–2, <n>@<machine>, a, /<phrase>, n or f');
        expect(text()).toContain('nyc is not a machine of the profile: lft, m3');
        expect(runs()).toEqual(['--base']);
        expect(remoteRuns()).toEqual([]);
      });

      it('with a picker: ctrl-o asks the machine — each with its copy, the cursor on the other one; Esc — the list again', () => {
        withWrap();
        conv(ID.a, 'm3', 5);
        const b = conv(ID.b, 'lft', 30);
        const shown: PickerInput[] = [];
        const steps = ['ctrl-o', 'esc', 'ctrl-o', 'enter'];
        const pick = (input: PickerInput) => {
          shown.push(input);
          const step = steps.shift();
          if (step === 'esc') return null;
          if (step === 'ctrl-o')
            return { key: 'ctrl-o', index: input.items.findIndex((i) => i.text.includes('30 min ago')), query: '' };
          return { key: '', index: input.cursor, query: '' };
        };
        // ID.a never reached m3 — the machines are not compared for it here.
        const d = report({ transcripts: [copyOf(ID.b, b)] });
        expect(runAi({ ...opts, path: root }, { ...d, pick })).toBe(EXIT_OK);
        expect(shown[0]!.header.at(-1)).toContain('ctrl-o continues it on another machine');
        const machines = shown[1]!;
        expect(machines.header[0]).toBe(`${ID.b.slice(0, 8)} «prompt ${ID.b.slice(0, 4)}» — go on on which machine?`);
        expect(machines.items.map((i) => i.text)).toEqual([
          'lft (where you are)  its copy is the newest · it was last here',
          'm3  its copy is the newest',
        ]);
        expect(machines.cursor).toBe(1);
        expect(machines.items[1]!.detail).toEqual([`COPY      1 KB, written 30 min ago`]);
        // Esc there is back to the list, not out of it.
        expect(shown[2]!.items).toEqual(shown[0]!.items);
        expect(shown).toHaveLength(4);
        expect(remoteRuns()[0]!.at(-1)).toContain(`--conversation ${ID.b}`);
        expect(runs()).toEqual([]);
      });

      it('with a picker: ctrl-o on a running agent says Enter attaches to it', () => {
        withWrap();
        conv(ID.a, 'm3', 5);
        const steps = [1, null];
        const said: string[] = [];
        const pick = (input: PickerInput) => {
          said.push(input.header[0]!);
          const index = steps.shift();
          return index === null ? null : { key: 'ctrl-o', index: index!, query: '' };
        };
        // Open here: the list is shown, not attached to it at once.
        const d = report({ agents: [agentThere({ conversation: ID.c, openAt: ['lft'] })] });
        expect(runAi({ ...opts, path: root }, { ...d, pick })).toBe(EXIT_LAUNCH_FAILED);
        expect(said[1]).toBe(
          'that agent runs — Enter attaches to it; only a conversation nobody runs goes on on another machine',
        );
      });
    });

    // echelon's sheet of the HQs, «Начато, не доведено» (letter list-owner-last-turn; vdx-ai-predictable Sidetrack #26).
    it("--list --json: the list's rows for a program, with the person's last turn and who spoke last", () => {
      withWrap();
      const t1 = '2026-11-27T10:00:00.000Z';
      writeConversation(
        path.join(home, 'cc'),
        root,
        ID.a,
        [startedOn('lft'), turnLine('go', t1), replyLine('done')],
        30,
      );
      conv(ID.b, 'm3', 60); // from before the harness marked turns, with no clock
      const d = report({ agents: [agentThere({ status: 'busy', conversation: ID.c })] });
      expect(runAi({ ...opts, path: root, list: true, json: true }, d)).toBe(EXIT_OK);
      expect(logs.filter((l) => l.startsWith('{'))).toHaveLength(1);
      const json = JSON.parse(logs.find((l) => l.startsWith('{'))!) as {
        machine: string;
        seat: string;
        silent: string[];
        agents: Record<string, unknown>[];
        conversations: Record<string, unknown>[];
      };
      expect(json).toMatchObject({ machine: 'lft', seat: 'lft', silent: [] });
      expect(json.agents).toEqual([
        expect.objectContaining({
          machine: 'm3',
          session: 'proj@m3',
          conversation: ID.c,
          state: 'working',
          lastTurnBy: 'working',
        }),
      ]);
      expect(json.agents[0]!['command']).toMatch(new RegExp(`^vdx ai@m3 \\S+ --conversation ${ID.c}$`));
      expect(
        json.conversations.map((c) => [c['id'], c['machine'], c['state'], c['lastTurnBy'], c['lastPersonTurnAt']]),
      ).toEqual([
        [ID.a, 'lft', 'unfinished', 'session', t1],
        [ID.b, 'm3', 'unfinished', 'person', null],
      ]);
      // Nothing else on stdout: a program reads it whole.
      expect(text()).not.toContain('CONVERSATIONS NOBODY RUNS');
    });

    // t23b-program's HQ, 2026-12-24: asked for a line to work on a topic, it took the nearest row of `vdx ai --list` —
    // a conversation closed with a wrap two days before — and handed its `--conversation` line to the owner: «эта
    // сессия завершилась через wrap зачем ты мне ее дал?» (vdx-ai-predictable Sidetrack #31).
    describe('a finished conversation is not offered to go on with', () => {
      const wrapAt = '2026-12-22T15:04:05.000Z';
      const wrapLine = JSON.stringify({ ...JSON.parse(skillLine('vdm:wrap')), timestamp: wrapAt });
      const three = () => {
        withWrap();
        remoteLive = [];
        // Finished, focused on a topic; finished, plain; unfinished.
        writeConversation(
          path.join(home, 'cc'),
          root,
          ID.a,
          [startedOn('lft'), hookLine(topicLine("the owner's step 7")), userLine('work'), wrapLine],
          5,
        );
        writeConversation(path.join(home, 'cc'), root, ID.b, [startedOn('lft'), userLine('work'), wrapLine], 30);
        conv(ID.c, 'lft', 60);
      };
      const onTopic = () => `vdx ai ${shellQuote(root)} --focused ${shellQuote("the owner's step 7")}`;

      it('--list: under its row the start of a new session for that work, not its own line; a note says where that is', () => {
        three();
        expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
        expect(text()).toContain(`       finished — new work on its topic: ${onTopic()}`);
        expect(text()).toContain(`       finished — new work in a new session: vdx ai ${shellQuote(root)} --new`);
        expect(text()).not.toContain(`--conversation ${ID.a}`);
        expect(text()).not.toContain(`--conversation ${ID.b}`);
        // An unfinished one keeps its line.
        expect(text()).toContain(`       vdx ai ${shellQuote(root)} --conversation ${ID.c}`);
        expect(text()).toContain(
          'note: a ✅ finished conversation is not offered to go on with — its own line: resume_command in --list --json',
        );
        expect(runs()).toEqual([]);
      });

      it('--list with none finished: no such note', () => {
        withWrap();
        remoteLive = [];
        conv(ID.c, 'lft', 60);
        expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
        expect(text()).toContain(`       vdx ai ${shellQuote(root)} --conversation ${ID.c}`);
        expect(text()).not.toContain('resume_command');
      });

      it('--find with nobody to ask: the same under a finished conversation it found', () => {
        three();
        expect(runAi({ ...opts, path: root, find: 'work' }, deps({ interactive: false }))).toBe(EXIT_OK);
        expect(text()).toContain(`       finished — new work on its topic: ${onTopic()}`);
        expect(text()).not.toContain(`--conversation ${ID.a}`);
        expect(text()).not.toContain(`--conversation ${ID.b}`);
      });

      it('a start with nobody to ask names no finished conversation of another machine to continue there', () => {
        withWrap();
        conv(ID.c, 'lft', 60);
        writeConversation(path.join(home, 'cc'), root, ID.a, [startedOn('m3'), userLine('work'), wrapLine], 5);
        conv(ID.b, 'm3', 10);
        expect(runAi({ ...opts, path: root, dryRun: true }, report())).toBe(EXIT_OK);
        expect(text()).toContain(`resume:   --resume ${ID.c}`);
        expect(text()).toContain(`continue it there: vdx ai@m3 ${shellQuote(root)} --conversation ${ID.b}`);
        expect(text()).not.toContain(`--conversation ${ID.a}`);
      });

      it('--list --json: command starts a new session, resume_command is the conversation itself, finishedAt the wrap', () => {
        three();
        expect(runAi({ ...opts, path: root, list: true, json: true }, deps())).toBe(EXIT_OK);
        const json = JSON.parse(logs.find((l) => l.startsWith('{'))!) as { conversations: Record<string, unknown>[] };
        expect(
          json.conversations.map((c) => [c['id'], c['state'], c['finishedAt'], c['command'], c['resume_command']]),
        ).toEqual([
          [ID.a, 'finished', wrapAt, onTopic(), `vdx ai ${shellQuote(root)} --focused --conversation ${ID.a}`],
          [
            ID.b,
            'finished',
            wrapAt,
            `vdx ai ${shellQuote(root)} --new`,
            `vdx ai ${shellQuote(root)} --conversation ${ID.b}`,
          ],
          [
            ID.c,
            'unfinished',
            null,
            `vdx ai ${shellQuote(root)} --conversation ${ID.c}`,
            `vdx ai ${shellQuote(root)} --conversation ${ID.c}`,
          ],
        ]);
      });

      it('--conversation <its id>: opens as asked, and a line says first that it was finished, when, and where new work goes', () => {
        three();
        expect(runAi({ ...opts, path: root, conversation: ID.a, focused: true }, deps())).toBe(EXIT_OK);
        expect(text()).toContain(
          `note: ${ID.a.slice(0, 8)} was finished on ${new Date(wrapAt).toLocaleDateString('sv-SE')} — ` +
            `it opens as asked; new work on its topic goes to a new session: ${onTopic()}`,
        );
        expect(runs()).toEqual([`--base --resume ${ID.a}`]);
        logs = [];
        expect(runAi({ ...opts, path: root, conversation: ID.b }, deps())).toBe(EXIT_OK);
        expect(text()).toContain(
          `note: ${ID.b.slice(0, 8)} was finished on ${new Date(wrapAt).toLocaleDateString('sv-SE')} — ` +
            `it opens as asked; new work goes to a new session: vdx ai ${shellQuote(root)} --new`,
        );
        // An unfinished one: no such line.
        logs = [];
        expect(runAi({ ...opts, path: root, conversation: ID.c }, deps())).toBe(EXIT_OK);
        expect(text()).not.toContain('was finished');
        expect(runs().slice(1)).toEqual([`--base --resume ${ID.b}`, `--base --resume ${ID.c}`]);
      });
    });

    // The same check for a start that names its conversation (vdx-ai-list-owner-findings П. 5, DL #8).
    describe('--conversation <id>: not on a copy behind another machine, nor beside the agent writing it there', () => {
      it("m3's copy is ahead: at a terminal Enter continues it there; n starts nothing and names both commands", () => {
        withWrap();
        const a = conv(ID.a, 'lft', 30);
        const ahead = () =>
          report({ transcripts: [{ id: ID.a, mtime: Date.now(), size: fs.statSync(a).size + 3 * 1024 }] });
        answers = [''];
        expect(runAi({ ...opts, path: root, conversation: ID.a }, ahead())).toBe(EXIT_OK);
        expect(text()).toContain(
          `the copy of ${ID.a.slice(0, 8)} on lft is behind m3's by 3 KB — Syncthing has not brought it yet`,
        );
        expect(remoteRuns()[0]!.at(-1)).toContain(`--conversation ${ID.a}`);
        expect(runs()).toEqual([]);
        answers = ['n'];
        expect(runAi({ ...opts, path: root, conversation: ID.a, focused: true }, ahead())).toBe(EXIT_LAUNCH_FAILED);
        expect(text()).toMatch(
          new RegExp(
            `nothing started\\. On m3: vdx ai@m3 \\S+ --focused --conversation ${ID.a} · here, once Syncthing has brought it: vdx ai \\S+ --focused --conversation ${ID.a}`,
          ),
        );
        expect(remoteRuns()).toHaveLength(1);
        expect(runs()).toEqual([]);
      });

      it('no terminal: nothing starts; --yes goes there; --dry-run says what the start would ask', () => {
        withWrap();
        const a = conv(ID.a, 'lft', 30);
        const ahead = (over: Partial<AiDeps> = {}) => ({
          ...report({ transcripts: [{ id: ID.a, mtime: Date.now(), size: fs.statSync(a).size + 10 }] }),
          ...over,
        });
        expect(runAi({ ...opts, path: root, conversation: ID.a }, ahead({ interactive: false }))).toBe(
          EXIT_LAUNCH_FAILED,
        );
        expect(text()).toContain('nothing started — no terminal to ask. On m3: vdx ai@m3');
        expect(runAi({ ...opts, path: root, conversation: ID.a, dryRun: true }, ahead())).toBe(EXIT_OK);
        expect(text()).toContain(
          'conversation: the start asks to continue it on m3 instead (Enter — yes); with no terminal, nothing starts',
        );
        expect(remoteRuns()).toEqual([]);
        expect(runAi({ ...opts, path: root, conversation: ID.a, yes: true }, ahead())).toBe(EXIT_OK);
        expect(text()).toContain('Continue it on m3 instead? [Y/n]: y (--yes)');
        expect(remoteRuns()[0]!.at(-1)).toContain(`--conversation ${ID.a}`);
        expect(runs()).toEqual([]);
      });

      it('it runs on m3 right now: the question too; a copy here as new, or m3 silent — it goes on here', () => {
        withWrap();
        const a = conv(ID.a, 'lft', 30);
        const live = { pid: 10984, conversation: ID.a, tmux: 'proj@m3:@1.%1', status: 'busy', cwd: null };
        answers = ['n'];
        expect(runAi({ ...opts, path: root, conversation: ID.a }, report({ sessions: [live] }))).toBe(
          EXIT_LAUNCH_FAILED,
        );
        expect(text()).toContain(`${ID.a.slice(0, 8)} runs on m3 right now (proj@m3)`);
        expect(text()).toMatch(new RegExp(`On m3, where it runs: vdx ai@m3 \\S+ --conversation ${ID.a}$`, 'm'));
        expect(text()).not.toContain('once Syncthing has brought it');
        const st = fs.statSync(a);
        const same = report({ transcripts: [{ id: ID.a, mtime: st.mtimeMs, size: st.size }] });
        expect(runAi({ ...opts, path: root, conversation: ID.a }, same)).toBe(EXIT_OK);
        remoteLive = null;
        expect(runAi({ ...opts, path: root, conversation: ID.a }, deps())).toBe(EXIT_OK);
        expect(text()).toContain(
          `note: m3 does not answer over ssh — whether ${ID.a.slice(0, 8)} runs there, or its copy there is newer, is not known`,
        );
        expect(runs()).toEqual([`--base --resume ${ID.a}`, `--base --resume ${ID.a}`]);
        expect(remoteRuns()).toEqual([]);
      });
    });

    it('`a` shows every conversation; n starts a new one', () => {
      withWrap();
      remoteLive = [];
      for (const [i, id] of [
        ID.a,
        ID.b,
        ID.c,
        ID.d,
        '11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222',
      ].entries())
        conv(id, i % 2 ? 'lft' : 'm3', 10 + i);
      answers = ['a', 'n'];
      expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
      expect(text()).toContain('a all (1 more)');
      expect(text()).toMatch(/6 {2}lft +15 min ago +unfinished/);
      expect(runs()).toEqual(['--base']);
    });

    it('--list prints the list and starts nothing, asks nothing', () => {
      conv(ID.a, 'lft', 30);
      conv(ID.b, 'm3', 5);
      answers = ['should not be read'];
      expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
      expect(answers).toHaveLength(1);
      expect(text()).toMatch(/\n+nothing runs now\n+CONVERSATIONS NOBODY RUNS · \d+\n/);
      // Under each row, the command that reaches it from this seat (Sidetrack #7); no question, so no keys.
      expect(text()).toContain(`       vdx ai ${shellQuote(root)} --conversation ${ID.a}`);
      expect(text()).toContain(`       vdx ai@m3 ${shellQuote(root)} --conversation ${ID.b}`);
      expect(text()).not.toContain('Enter →');
      expect(runs()).toEqual([]);
      expect(remoteRuns()).toEqual([]);
    });

    describe('the search: `/<phrase>` at the question and --find (P5)', () => {
      const said = (id: string, machine: string, lines: string[], minutesAgo: number) =>
        writeConversation(path.join(home, 'cc'), root, id, [startedOn(machine), ...lines], minutesAgo);

      it('`/<phrase>` at the list: the conversations that have it — a wrapped one too; Enter continues it', () => {
        withWrap();
        remoteLive = [];
        conv(ID.a, 'm3', 5);
        said(
          ID.b,
          'lft',
          [userLine('go'), replyLine('Список для ответа готов: 17 незаявленных'), skillLine('vdm:wrap')],
          60,
        );
        answers = ['/nothing like it', '/17 НЕЗАЯВЛЕННЫХ', ''];
        expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
        expect(text()).toContain('Enter → 1 · /<phrase> find · n new · f new focused');
        expect(text()).toContain('has «nothing like it» — searched what you and the agent said in 2 conversations');
        expect(text()).toMatch(
          /— «17 НЕЗАЯВЛЕННЫХ» in 1 of 2 conversations\n+CONVERSATIONS NOBODY RUNS · 1\n+. 1 {2}lft .* ✅ finished/,
        );
        expect(text()).toContain('       agent: «Список для ответа готов: 17 незаявленных»');
        expect(runs()).toEqual([`--base --resume ${ID.b}`]);
        expect(remoteRuns()).toEqual([]);
      });

      // The owner, 2026-11-12 (Sidetrack #15): with fzf on PATH the list has a cursor — the same choices, as rows.
      const twoMachines = () => {
        withWrap();
        remoteLive = [];
        conv(ID.a, 'm3', 5);
        said(
          ID.b,
          'lft',
          [userLine('go'), replyLine('Список для ответа готов: 17 незаявленных'), skillLine('vdm:wrap')],
          60,
        );
      };

      it('with a picker: its key searches, nothing found is said above the rows, the row under the cursor is taken', () => {
        twoMachines();
        const shown: PickerInput[] = [];
        const searches = ['nothing like it', '17 НЕЗАЯВЛЕННЫХ'];
        const pick = (input: PickerInput) => {
          shown.push(input);
          const query = searches.shift();
          return query ? { key: 'ctrl-s', index: null, query } : { key: '', index: input.cursor, query: '' };
        };
        answers = ['should not be read'];
        expect(runAi({ ...opts, path: root }, deps({ pick }))).toBe(EXIT_OK);
        expect(answers).toHaveLength(1);
        expect(shown).toHaveLength(3);
        expect(shown[0]!.items.map((i) => i.text).slice(-2)).toEqual([
          '+ new conversation',
          '+ new focused conversation',
        ]);
        expect(shown[1]!.header[0]).toContain('has «nothing like it» — searched what you and the agent said');
        expect(shown[2]!.header[0]).toContain('«17 НЕЗАЯВЛЕННЫХ» in 1 of 2 conversations');
        expect(shown[2]!.items[shown[2]!.cursor]!.text).toMatch(/lft .* ✅ finished/);
        expect(shown[2]!.items[shown[2]!.cursor]!.detail.join('\n')).toContain(
          'FOUND\nagent: «Список для ответа готов: 17 незаявленных»',
        );
        // The plain list and its question are not shown next to the picker.
        expect(text()).not.toContain('Enter →');
        expect(runs()).toEqual([`--base --resume ${ID.b}`]);
      });

      it("with a picker: its command key prints the row's command and starts nothing", () => {
        twoMachines();
        const rows: (number | null)[] = [0, null];
        const said: string[] = [];
        const pick = (input: PickerInput) => {
          said.push(input.header[0]!);
          // A title first — it has no command, and the list comes again; then the row under the cursor.
          const index = rows.shift();
          return { key: 'ctrl-y', index: index === null ? input.cursor : index!, query: '' };
        };
        expect(runAi({ ...opts, path: root }, deps({ pick }))).toBe(EXIT_OK);
        expect(said[1]).toBe('that row has no command — it is not an agent or a conversation');
        expect(text()).toMatch(new RegExp(`vdx ai@m3 \\S+ --conversation ${ID.a}\\n`));
        expect(runs()).toEqual([]);
        expect(remoteRuns()).toEqual([]);
      });

      it('with a picker: Esc starts nothing; a picker that does not show leaves the plain list and its question', () => {
        twoMachines();
        expect(runAi({ ...opts, path: root }, deps({ pick: () => null }))).toBe(EXIT_LAUNCH_FAILED);
        expect(text()).toContain('nothing picked — nothing started');
        expect(runs()).toEqual([]);
        answers = ['n'];
        expect(runAi({ ...opts, path: root }, deps({ pick: () => 'failed' }))).toBe(EXIT_OK);
        expect(text()).toContain('note: fzf did not show the list — the plain one instead');
        expect(text()).toContain('Enter → 1 · /<phrase> find · n new · f new focused');
        expect(runs()).toEqual(['--base']);
      });

      it('--find at a terminal: the search first, where a plain start would continue without asking', () => {
        conv(ID.a, 'lft', 5);
        said(ID.b, 'lft', [userLine('the screen said: server exited unexpectedly')], 60);
        answers = [''];
        expect(runAi({ ...opts, path: root, find: 'server exited' }, deps())).toBe(EXIT_OK);
        expect(text()).toContain('you: «the screen said: server exited unexpectedly»');
        expect(runs()).toEqual([`--base --resume ${ID.b}`]);
      });

      it('--find with nobody to ask: printed with the command for each row; nothing asked or started', () => {
        remoteLive = [];
        conv(ID.a, 'lft', 5);
        said(ID.b, 'm3', [userLine('server exited unexpectedly')], 60);
        answers = ['should not be read'];
        expect(runAi({ ...opts, path: root, find: 'server exited' }, deps({ interactive: false }))).toBe(EXIT_OK);
        expect(text()).toContain(`       vdx ai@m3 ${shellQuote(root)} --conversation ${ID.b}`);
        expect(text()).not.toContain('Enter →');
        expect(answers).toHaveLength(1);
        expect(runs()).toEqual([]);
        expect(remoteRuns()).toEqual([]);
      });

      it('--find with --new, --focused or --conversation: refused, nothing started', () => {
        for (const over of [{ fresh: true }, { focused: true }, { conversation: ID.a }]) {
          expect(runAi({ ...opts, path: root, find: 'x', ...over }, deps())).toBe(EXIT_USAGE);
        }
        expect(text()).toContain('vdx ai: --find picks from the conversations it finds');
        expect(runs()).toEqual([]);
      });
    });

    it('--report: this machine on the project — live sessions, conversations typed here, its transcripts', () => {
      conv(ID.a, 'lft', 30);
      conv(ID.b, 'm3', 5);
      writeHistory(path.join(home, 'cc'), root, [ID.a]);
      liveHere = [{ pid: 4242, conversation: ID.a, tmux: null, status: 'busy', cwd: root }];
      const out: string[] = [];
      expect(runAiReport(root, deps({ out: (t) => out.push(t) }))).toBe(EXIT_OK);
      const r = JSON.parse(out.join('')) as RemoteReport;
      expect(r.machine).toBe('lft');
      expect(r.home).toBe(home);
      expect(r.sessions.map((l) => l.pid)).toEqual([4242]);
      expect(r.typed).toEqual([ID.a]);
      expect(r.transcripts.map((t) => t.id)).toEqual([ID.b, ID.a]);
      // Outside tmux, and still an agent of the project: the asking machine's list has a row for it.
      expect(r.agents.map((a) => [a.pid, a.session, a.openAt])).toEqual([[4242, null, ['lft']]]);
    });
  });
});

const tmuxAvailable = new Tmux().available();

describe.skipIf(!tmuxAvailable)('runAi in tmux (isolated server)', () => {
  const socket = `vdx-test-${process.pid}`;
  const tmux = new Tmux(socket);
  let base: string;
  let root: string;
  let profile: string;
  let logs: string[];

  const writeProfile = (args: string[], wakes = false, intercomArgs: string[] = [], hqArgs: string[] = []) =>
    fs.writeFileSync(
      profile,
      [
        'agent:',
        `  command: ${path.join(base, 'fake-agent')}`,
        `  args: [${args.join(', ')}]`,
        '  resume_args: [--resume-me]',
        ...(intercomArgs.length ? [`  intercom_args: [${intercomArgs.map((a) => JSON.stringify(a)).join(', ')}]`] : []),
        ...(hqArgs.length ? [`  hq_args: [${hqArgs.map((a) => JSON.stringify(a)).join(', ')}]`] : []),
        '  when:',
        '    - id: chan',
        '      if: {config_value: {path: signals/sources.yaml, jsonpath: mail.watch}}',
        ...(wakes ? ['      wakes: true'] : []),
        '      args: [--chan, plugin:x@y]',
        '      confirm:',
        '        - screen: "FAKE PROMPT"',
        '          keys: [Enter]',
        'session:',
        '  multiplexer: tmux',
        '  name: "{project}@{host}"',
        '',
      ].join('\n'),
    );

  const deps = (): AiDeps => ({
    env: { VDX_ENVIRONMENT: profile, VDX_HOST: 'testhost', PATH: process.env['PATH'] },
    home: base,
    tmux,
    interactive: false,
    shell: '/bin/sh',
    log: (l) => logs.push(l),
    out: (t) => logs.push(t),
    onPath,
    processes: listProcesses,
    // The fake agent is a /bin/sh script, and macOS hides the environment of its own binaries
    // from `ps -E`: the agent marks its mode itself. processFocused has its own test.
    agentFocused: (pid) => fs.existsSync(path.join(base, `focused-${pid}`)),
    agentMail: (pid) => fs.existsSync(path.join(base, `mail-${pid}`)),
    agentHq: (pid) => fs.existsSync(path.join(base, `hq-${pid}`)),
    sleep: sleepSync,
    confirmTimeoutMs: 10_000,
    ask: () => null,
  });
  const opts = { path: '', restart: false, fresh: false, detach: false, dryRun: false };
  const agentArgs = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent').map((f) => f.proc.args);

  beforeAll(() => {
    base = tmpDir('vdx-ai-tmux-');
    root = path.join(base, 'proj');
    fs.mkdirSync(path.join(root, 'signals'), { recursive: true });
    fs.writeFileSync(path.join(root, 'signals', 'sources.yaml'), 'mail:\n  watch: {zone: UTC}\n');
    // Behaves like claude with the channel flag: a prompt that leaves the screen
    // once answered; with --resume-me and no conversation it then quits, as
    // `claude --continue` does.
    fs.writeFileSync(
      path.join(base, 'fake-agent'),
      [
        '#!/bin/sh',
        '[ "$VDX_FOCUSED" = 1 ] && touch "$(dirname "$0")/focused-$$"',
        '[ "$VDX_INTERCOM" = 1 ] && touch "$(dirname "$0")/mail-$$"',
        '[ "$VDX_HQ" = 1 ] && touch "$(dirname "$0")/hq-$$"',
        'echo "FAKE PROMPT: press enter"',
        'read answer',
        "printf '\\033[2J\\033[H'",
        'case " $* " in *" --resume-me "*)',
        '  if [ -f "$(dirname "$0")/no-conversation" ]; then echo "No conversation found"; exit 1; fi;;',
        'esac',
        'echo "READY $*"',
        'while :; do sleep 1; done',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    profile = path.join(base, 'env.yaml');
  });

  beforeEach(() => {
    logs = [];
    // A start records the agents it sees, and the tests drop their servers: what one test left would
    // be another's agents tmux took down.
    fs.rmSync(path.join(base, '.local'), { recursive: true, force: true });
  });

  afterAll(() => {
    dropServer(tmux, socket);
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('starts the agent in a new session, continuing the conversation, answers the prompt, verifies its args', () => {
    writeProfile(['--base']);
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(tmux.hasSession('proj@testhost')).toBe(true);
    expect(logs.join('\n')).toContain('✓ answered "FAKE PROMPT" with Enter');
    expect(agentArgs()).toHaveLength(1);
    expect(agentArgs()[0]).toMatch(/fake-agent --base --chan plugin:x@y --resume-me$/);
    const pane = tmux.panes().find((p) => p.session === 'proj@testhost')!;
    expect(tmux.capture(pane.paneId)).toContain('READY --base --chan plugin:x@y --resume-me');
  });

  // An agent's Bash has the `bin` of every plugin it loaded in PATH. A session started from there got them, and a
  // chain of such starts kept the oldest version first: its helper ran with the newer version's hooks.
  it("starts the agent without the plugin bins of the starting session's PATH, on a server that has them too", () => {
    const other = new Tmux(`vdx-test-path-${process.pid}`);
    const project = path.join(base, 'path-proj');
    const stale = path.join(base, '.claude', 'plugins', 'cache', 'market', 'helper', '1.0.0', 'bin');
    const lookalike = path.join(base, 'bin');
    const said = path.join(base, 'agent-path');
    const before = process.env['PATH'];
    // Entries as the person's PATH has them, an empty one too: what is not a plugin's stays, in its order.
    const rest = [
      lookalike,
      ...(before ?? '').split(':').filter((d) => !d.includes('/.claude/plugins/cache/')),
      '',
    ].join(':');
    fs.mkdirSync(project);
    fs.writeFileSync(
      path.join(base, 'path-agent'),
      `#!/bin/sh\nprintf '%s\\n' "$PATH" >> ${shellQuote(said)}\nwhile :; do sleep 1; done\n`,
      { mode: 0o755 },
    );
    fs.writeFileSync(
      profile,
      `agent:\n  command: ${path.join(base, 'path-agent')}\nsession:\n  multiplexer: tmux\n  name: "{project}@{host}"\n`,
    );
    const paths = () => (fs.existsSync(said) ? fs.readFileSync(said, 'utf8').trim().split('\n') : []);
    const waitFor = (n: number) => {
      for (let i = 0; i < 50 && paths().length < n; i++) sleepSync(100);
      return paths();
    };
    // No login shell, and sh for the panes: the machine's own profile would add to PATH what is not looked at here.
    const own = (): AiDeps => ({ ...deps(), tmux: other, shell: null });
    try {
      // The server itself was started by an agent: its global PATH has the old bin.
      process.env['PATH'] = `${stale}:${rest}`;
      execFileSync('tmux', ['-L', other.socketName!, 'new-session', '-d', '-s', 'old', 'sleep 60'], {
        env: { ...process.env, SHELL: '/bin/sh' },
      });
      expect(other.run(['show-environment', '-g', 'PATH'])).toContain(stale);

      expect(runAi({ ...opts, path: project, detach: true }, own())).toBe(EXIT_OK);
      expect(waitFor(1)[0]).toBe(rest);
      // A restart respawns the pane: the same rule.
      expect(runAi({ ...opts, path: project, restart: true, detach: true }, own())).toBe(EXIT_OK);
      expect(waitFor(2)[1]).toBe(rest);
    } finally {
      process.env['PATH'] = before;
      dropServer(other, other.socketName!);
    }
  });

  it('is idempotent: a second run finds the running agent and starts nothing', () => {
    writeProfile(['--base']);
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('already running with the profile');
    expect(tmux.panes()).toHaveLength(1);
    // The plan says what the start does: it attaches, and names no new session.
    logs = [];
    expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('session:  tmux; attaches to "proj@testhost"');
  });

  it('reports drift and leaves the running agent alone without --restart', () => {
    writeProfile(['--base', '--extra']);
    const before = agentArgs();
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_DRIFT);
    expect(logs.join('\n')).toContain('running without --extra');
    expect(agentArgs()).toEqual(before);
    logs = [];
    expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(
      'session:  tmux; "proj@testhost" runs off the profile — at a terminal it asks: as is, or a restart',
    );
  });

  it('in a terminal, asks on drift: Enter takes the agent as it runs, q leaves it', () => {
    writeProfile(['--base', '--extra']);
    const before = agentArgs();
    const asked: string[] = [];
    const ask = (answer: string) => (prompt: string) => (asked.push(prompt), answer);

    expect(runAi({ ...opts, path: root, detach: true }, { ...deps(), interactive: true, ask: ask('') })).toBe(EXIT_OK);
    const out = logs.join('\n');
    expect(out).toMatch(/⚠ proj@testhost: \S*fake-agent is running without --extra\n/);
    expect(out).toContain(`q      leave it; later: vdx ai --restart ${shellQuote(root)}`);
    expect(out).toContain('→ proj@testhost: as is');
    expect(out).toContain('attach: ');
    expect(asked).toEqual(['Leave it as is? [Enter/r/q]: ']);
    expect(agentArgs()).toEqual(before);

    logs = [];
    expect(runAi({ ...opts, path: root, detach: true }, { ...deps(), interactive: true, ask: ask('q') })).toBe(
      EXIT_DRIFT,
    );
    expect(logs.join('\n')).toContain('nothing done');
    expect(agentArgs()).toEqual(before);
  });

  it('--restart replaces the agent in the same pane, resumes, and answers the prompt again', () => {
    writeProfile(['--base', '--extra']);
    const paneBefore = tmux.panes().map((p) => p.paneId);
    expect(runAi({ ...opts, path: root, restart: true }, deps())).toBe(EXIT_OK);
    expect(tmux.panes().map((p) => p.paneId)).toEqual(paneBefore);
    expect(agentArgs()[0]).toMatch(/fake-agent --base --extra --chan plugin:x@y --resume-me$/);
    expect(logs.join('\n')).toContain('✓ answered "FAKE PROMPT" with Enter');
  });

  it('in a terminal, r at the drift question restarts the agent with the profile', () => {
    writeProfile(['--base', '--extra', '--more']);
    const paneBefore = tmux.panes().map((p) => p.paneId);
    expect(runAi({ ...opts, path: root, detach: true }, { ...deps(), interactive: true, ask: () => 'r' })).toBe(
      EXIT_OK,
    );
    expect(tmux.panes().map((p) => p.paneId)).toEqual(paneBefore);
    expect(agentArgs()[0]).toMatch(/fake-agent --base --extra --more --chan plugin:x@y --resume-me$/);
    expect(logs.join('\n')).toContain('✓ answered "FAKE PROMPT" with Enter');
  });

  it('--restart with nothing to resume starts the agent again without the resume args', () => {
    writeProfile(['--base', '--extra']);
    fs.writeFileSync(path.join(base, 'no-conversation'), '');
    try {
      expect(runAi({ ...opts, path: root, restart: true }, deps())).toBe(EXIT_OK);
      const out = logs.join('\n');
      expect(out).toContain('not running in the pane');
      expect(out).toContain('nothing to resume — starting without --resume-me');
      expect(agentArgs()).toHaveLength(1);
      expect(agentArgs()[0]).toMatch(/fake-agent --base --extra --chan plugin:x@y$/);
    } finally {
      fs.rmSync(path.join(base, 'no-conversation'), { force: true });
    }
  }, 30_000); // "not running" is concluded after a 10 s wait

  it('finds the running agent outside tmux without a UTF-8 locale (ssh host vdx ai)', () => {
    writeProfile(['--base', '--extra']);
    const saved = {
      TMUX: process.env['TMUX'],
      LANG: process.env['LANG'],
      LC_ALL: process.env['LC_ALL'],
      LC_CTYPE: process.env['LC_CTYPE'],
    };
    delete process.env['TMUX'];
    delete process.env['LC_ALL'];
    delete process.env['LC_CTYPE'];
    process.env['LANG'] = 'C';
    try {
      expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
      expect(logs.join('\n')).toMatch(/running: {2}proj@testhost %\d+ — matches the profile/);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('--dry-run shows the plan and the running agent without touching it', () => {
    writeProfile(['--base', '--extra']);
    expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
    const out = logs.join('\n');
    expect(out).toContain('resume:   --resume-me');
    expect(out).toContain('matched:  chan');
    expect(out).toContain('confirm:  "FAKE PROMPT" → Enter');
    expect(out).toMatch(/running: {2}proj@testhost %\d+ — matches the profile/);
  });

  it('--new starts another agent next to the running one, in a new conversation, and leaves that one alone', () => {
    writeProfile(['--base', '--extra']);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const [running] = agents();
    expect(agents()).toHaveLength(1);
    expect(runAi({ ...opts, path: root, fresh: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(
      `note: proj@testhost keeps running ${path.join(base, 'fake-agent')} — ` +
        'starting another one next to it, in a new conversation',
    );
    expect(agents()).toHaveLength(2);
    const added = agents().find((a) => a.proc.pid !== running!.proc.pid)!;
    // A session of its own: a window in proj@testhost would move every terminal on it to the new one.
    expect(added.pane.session).toBe('proj@testhost-2');
    expect(tmux.run(['list-windows', '-t', '=proj@testhost', '-F', '#{pane_id}']).trim()).toBe(running!.pane.paneId);
    expect(added.proc.args).toMatch(/fake-agent --base --extra --chan plugin:x@y$/);
    expect(agents().find((a) => a.proc.pid === running!.proc.pid)?.proc.args).toBe(running!.proc.args);
    tmux.tryRun(['kill-pane', '-t', added.pane.paneId]);
  });

  // nas-info, 2026-11-11 (letter tmux-session-busy-remote-relay): on m3 `vdx ai --new` took nas-info@m3 — no agent
  // of the project in it, but its windows held ssh to the agents on lft, and another tab was on it. The window
  // vdx started there became that tab's too.
  it('a session another terminal shows is not taken for a new agent; one on the terminal vdx runs in is', () => {
    writeProfile(['--base']);
    killServer(tmux);
    const shell = tmux.newSession('proj@testhost', root, 'sleep 600');
    const seen = (clients: { session: string; pid: number }[]) => {
      const t = Object.create(tmux) as typeof tmux;
      t.clients = () => clients;
      return t;
    };
    const windows = (s: string) =>
      tmux
        .run(['list-windows', '-t', `=${s}`, '-F', '#{pane_id}'])
        .trim()
        .split('\n');
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');

    const shown = { ...deps(), tmux: seen([{ session: 'proj@testhost', pid: 1 }]) };
    expect(runAi({ ...opts, path: root, fresh: true, dryRun: true }, shown)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('session:  tmux; a new session is named "proj@testhost-2"');
    logs = [];
    expect(runAi({ ...opts, path: root, fresh: true, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('session:  tmux; a new window in "proj@testhost"');
    expect(agents()).toEqual([]);
    expect(runAi({ ...opts, path: root, fresh: true }, shown)).toBe(EXIT_OK);
    expect(agents().map((a) => a.pane.session)).toEqual(['proj@testhost-2']);
    expect(windows('proj@testhost')).toEqual([shell]);

    // Started inside tmux, in that very session: the one terminal on it is the person's own.
    tmux.tryRun(['kill-session', '-t', '=proj@testhost-2']);
    const d = deps();
    const inside = { ...d.env, TMUX: `/tmp/x,${currentServer(tmux)!.pid},0`, TMUX_PANE: shell };
    expect(
      runAi(
        { ...opts, path: root, fresh: true },
        { ...d, env: inside, tmux: seen([{ session: 'proj@testhost', pid: 1 }]) },
      ),
    ).toBe(EXIT_OK);
    expect(agents().map((a) => a.pane.session)).toEqual(['proj@testhost']);
    expect(logs.join('\n')).toContain('▶ proj@testhost (new window)');
  }, 30_000);

  // `echelon@m3`, 2026-12-02: `vdx ai` typed in the shell a pane kept after its agent quit took the terminal to the new
  // session; the old one stayed with that shell alone, and the watcher of cmux tabs gave it a tab (crystal
  // cmux-sidebar-all-tmux-sessions DL #7).
  it('typed in the shell its agent left: that session closes; one with its agent alive, or not vdx’s, stays', () => {
    writeProfile(['--base']);
    killServer(tmux);
    const person = Object.create(tmux) as typeof tmux;
    person.attach = () => 0;
    const has = (s: string) => tmux.tryRun(['has-session', '-t', `=${s}`]) !== null;
    const from = (session: string, cmd: string): NodeJS.ProcessEnv => {
      tmux.run(['new-session', '-d', '-s', session, '-c', root, cmd]);
      const pane = tmux.run(['list-panes', '-t', `=${session}`, '-F', '#{pane_id}']).trim();
      return { ...deps().env, TMUX: `/tmp/x,${currentServer(tmux)!.pid},0`, TMUX_PANE: pane };
    };
    const start = (env: NodeJS.ProcessEnv) =>
      runAi({ ...opts, path: root }, { ...deps(), interactive: true, tmux: person, env });

    // Its agent is alive (a `! vdx ai` typed in it), and a shell vdx did not start: both stay.
    const alive = from('alive@testhost', tmuxShellCommand('sleep 60', '/bin/sh'));
    const plain = from('plain@testhost', '/bin/sh');
    sleepSync(500);
    expect(start(alive)).toBe(EXIT_OK);
    expect(start(plain)).toBe(EXIT_OK);
    expect([has('alive@testhost'), has('plain@testhost')]).toEqual([true, true]);

    // Its agent quit: the pane is the login shell vdx leaves — that session goes once the terminal is moved.
    const left = from('left@testhost', tmuxShellCommand('true', '/bin/sh'));
    sleepSync(500);
    logs = [];
    expect(start(left)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('left@testhost holds only the shell its agent left');
    expect(has('left@testhost')).toBe(false);
    expect(has('proj@testhost')).toBe(true);
  }, 60_000);

  it('--restart --new replaces the agent in the same pane with a new conversation', () => {
    writeProfile(['--base', '--extra']);
    const paneBefore = tmux.panes().map((p) => p.paneId);
    // The agent's pane: the session may hold a shell beside it.
    const agentPane = findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent')[0]!.pane.paneId;
    expect(runAi({ ...opts, path: root, restart: true, fresh: true, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(`session:  tmux; restarts the agent in "proj@testhost" ${agentPane}`);
    expect(runAi({ ...opts, path: root, restart: true, fresh: true }, deps())).toBe(EXIT_OK);
    expect(tmux.panes().map((p) => p.paneId)).toEqual(paneBefore);
    expect(agentArgs()).toHaveLength(1);
    expect(agentArgs()[0]).toMatch(/fake-agent --base --extra --chan plugin:x@y$/);
  });

  it('after a reboot with nothing to resume, a plain start runs the agent without the resume args', () => {
    writeProfile(['--base', '--extra']);
    killServer(tmux);
    fs.writeFileSync(path.join(base, 'no-conversation'), '');
    try {
      expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain('nothing to resume — starting without --resume-me');
      expect(agentArgs()).toHaveLength(1);
      expect(agentArgs()[0]).toMatch(/fake-agent --base --extra --chan plugin:x@y$/);
    } finally {
      fs.rmSync(path.join(base, 'no-conversation'), { force: true });
    }
  }, 30_000); // "not running" is concluded after a 10 s wait

  it('--restart of a Claude Code agent resumes the conversation it is in, not the newest in the folder', () => {
    killServer(tmux);
    const claude = path.join(base, 'bin', 'claude');
    fs.mkdirSync(path.dirname(claude), { recursive: true });
    fs.copyFileSync(path.join(base, 'fake-agent'), claude);
    fs.chmodSync(claude, 0o755);
    fs.writeFileSync(
      profile,
      [
        'agent:',
        `  command: ${claude}`,
        '  args: [--base]',
        '  resume_args: [--continue]',
        '  when:',
        '    - id: chan',
        '      if: {config_value: {path: signals/sources.yaml, jsonpath: mail.watch}}',
        '      confirm: [{screen: "FAKE PROMPT", keys: [Enter]}]',
        'session: {multiplexer: tmux, name: "{project}@{host}"}',
        '',
      ].join('\n'),
    );
    const cc = path.join(base, 'cc');
    const d = (): AiDeps => ({ ...deps(), env: { ...deps().env, CLAUDE_CONFIG_DIR: cc } });
    try {
      expect(runAi({ ...opts, path: root }, d())).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain('no conversation of this project yet');
      const agent = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude')[0]!;
      fs.mkdirSync(path.join(cc, 'sessions'), { recursive: true });
      fs.writeFileSync(path.join(cc, 'sessions', `${agent.proc.pid}.json`), JSON.stringify({ sessionId: ID.c }));
      writeConversation(cc, root, ID.d, [startedOn('testhost'), userLine('newer, another session')], 0);
      expect(runAi({ ...opts, path: root, restart: true }, d())).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain('the agent is in conversation cccccccc — resuming it');
      expect(findAgentPanes(tmux.panes(), listProcesses(), root, 'claude').map((f) => f.proc.args)).toEqual([
        expect.stringMatching(new RegExp(`claude --base --resume ${ID.c}$`)),
      ]);
    } finally {
      killServer(tmux);
    }
  }, 30_000); // two starts, each answering the prompt and seeing the agent twice a second apart

  it('--detach in a folder Claude Code does not trust: refused — the agent would wait on the window unseen', () => {
    killServer(tmux);
    const claude = path.join(base, 'bin', 'claude');
    fs.mkdirSync(path.dirname(claude), { recursive: true });
    fs.copyFileSync(path.join(base, 'fake-agent'), claude);
    fs.chmodSync(claude, 0o755);
    fs.writeFileSync(
      profile,
      [
        'agent:',
        `  command: ${claude}`,
        '  args: [--base]',
        'session: {multiplexer: tmux, name: "{project}@{host}"}',
        '',
      ].join('\n'),
    );
    const cc = path.join(base, 'cc-trust');
    fs.mkdirSync(cc, { recursive: true });
    fs.writeFileSync(path.join(cc, '.claude.json'), JSON.stringify({ projects: {} }));
    const d = (): AiDeps => ({ ...deps(), env: { ...deps().env, CLAUDE_CONFIG_DIR: cc } });
    try {
      expect(runAi({ ...opts, path: root, detach: true }, d())).toBe(EXIT_LAUNCH_FAILED);
      expect(logs.join('\n')).toContain(`✗ Claude Code has not trusted ${root} yet`);
      expect(logs.join('\n')).toContain(
        `start it once at a terminal and answer the window: vdx ai ${shellQuote(root)}`,
      );
      expect(findAgentPanes(tmux.panes(), listProcesses(), root, 'claude')).toEqual([]);

      // The project moved, and its old place was trusted here: the answer is there to carry.
      logs.length = 0;
      const was = path.join(base, 'old-place');
      fs.writeFileSync(
        path.join(cc, '.claude.json'),
        JSON.stringify({ projects: { [was]: { hasTrustDialogAccepted: true } } }),
      );
      const moves = path.join(base, 'state-trust', 'vdx', 'moves');
      fs.mkdirSync(moves, { recursive: true });
      fs.writeFileSync(path.join(moves, 'moved'), `2026-12-20\t${was}\t${root}\n`);
      const moved = d();
      moved.env['XDG_STATE_HOME'] = path.join(base, 'state-trust');
      expect(runAi({ ...opts, path: root, detach: true }, moved)).toBe(EXIT_LAUNCH_FAILED);
      expect(logs.join('\n')).toContain(
        `it trusted ${was}, where the project was — carry that over: vdx doctor --fix ${shellQuote(root)}`,
      );
    } finally {
      killServer(tmux);
    }
  });

  it('--conversation attaches to the agent in it, or starts one next to the agents here', () => {
    killServer(tmux);
    const claude = path.join(base, 'bin', 'claude');
    fs.mkdirSync(path.dirname(claude), { recursive: true });
    fs.copyFileSync(path.join(base, 'fake-agent'), claude);
    fs.chmodSync(claude, 0o755);
    fs.writeFileSync(
      profile,
      [
        'agent:',
        `  command: ${claude}`,
        '  args: [--base]',
        '  resume_args: [--continue]',
        'session: {multiplexer: tmux, name: "{project}@{host}"}',
        '',
      ].join('\n'),
    );
    const cc = path.join(base, 'cc-conversation');
    fs.mkdirSync(path.join(cc, 'sessions'), { recursive: true });
    const d = (): AiDeps => ({ ...deps(), env: { ...deps().env, CLAUDE_CONFIG_DIR: cc } });
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    const inConversation = (pid: number, id: string) =>
      fs.writeFileSync(path.join(cc, 'sessions', `${pid}.json`), JSON.stringify({ sessionId: id }));
    try {
      expect(runAi({ ...opts, path: root, conversation: ID.c }, d())).toBe(EXIT_OK);
      const first = agents()[0]!;
      expect(first.proc.args).toMatch(new RegExp(`claude --base --resume ${ID.c}$`));
      inConversation(first.proc.pid, ID.c);

      // The agent in it: attached, nothing started.
      expect(runAi({ ...opts, path: root, conversation: ID.c }, d())).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain('already running with the profile');
      expect(agents()).toHaveLength(1);

      // Another conversation: a second agent next to it.
      logs = [];
      expect(runAi({ ...opts, path: root, conversation: ID.d }, d())).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain('starting another one next to it, in conversation dddddddd');
      expect(agents().map((a) => a.proc.args)).toEqual([
        first.proc.args,
        expect.stringMatching(new RegExp(`claude --base --resume ${ID.d}$`)),
      ]);

      // The second has no session file: it may be in any conversation — no third agent blindly.
      logs = [];
      expect(runAi({ ...opts, path: root, conversation: ID.a }, d())).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain('in a conversation vdx cannot read — attaching to it');
      expect(agents()).toHaveLength(2);
    } finally {
      killServer(tmux);
    }
  }, 30_000);

  it('r at the drift question resumes the conversation the agent is in, not the newest in the folder', () => {
    killServer(tmux);
    const claude = path.join(base, 'bin', 'claude');
    fs.mkdirSync(path.dirname(claude), { recursive: true });
    fs.copyFileSync(path.join(base, 'fake-agent'), claude);
    fs.chmodSync(claude, 0o755);
    const claudeProfile = (args: string) =>
      fs.writeFileSync(
        profile,
        [
          'agent:',
          `  command: ${claude}`,
          `  args: [${args}]`,
          '  resume_args: [--continue]',
          'session: {multiplexer: tmux, name: "{project}@{host}"}',
          '',
        ].join('\n'),
      );
    claudeProfile('--base');
    const cc = path.join(base, 'cc-drift');
    fs.mkdirSync(path.join(cc, 'sessions'), { recursive: true });
    const d = (): AiDeps => ({ ...deps(), env: { ...deps().env, CLAUDE_CONFIG_DIR: cc } });
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    try {
      expect(runAi({ ...opts, path: root, conversation: ID.c }, d())).toBe(EXIT_OK);
      fs.writeFileSync(path.join(cc, 'sessions', `${agents()[0]!.proc.pid}.json`), JSON.stringify({ sessionId: ID.c }));
      claudeProfile('--base, --extra');
      expect(runAi({ ...opts, path: root, detach: true }, { ...d(), interactive: true, ask: () => 'r' })).toBe(EXIT_OK);
      expect(agents().map((a) => a.proc.args)).toEqual([
        expect.stringMatching(new RegExp(`claude --base --extra --resume ${ID.c}$`)),
      ]);
    } finally {
      killServer(tmux);
    }
  }, 30_000);

  it('--new on a fresh start runs the agent without the resume args', () => {
    writeProfile(['--base', '--extra']);
    killServer(tmux);
    expect(runAi({ ...opts, path: root, fresh: true, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('resume:   —');
    expect(runAi({ ...opts, path: root, fresh: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).not.toContain('nothing to resume');
    expect(agentArgs()).toEqual([expect.stringMatching(/fake-agent --base --extra --chan plugin:x@y$/)]);
  });

  it('--focused starts a focused agent in a new conversation next to the running one; a plain start then picks', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    const plain = agents()[0]!;
    expect(plain.proc.args).toMatch(/fake-agent --base --chan plugin:x@y --resume-me$/);
    expect(deps().agentFocused!(plain.proc.pid)).toBe(false);

    // A new conversation, focused: no resume args, the channel flag left out; the plain agent runs on.
    expect(runAi({ ...opts, path: root, focused: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('starting another one next to it, in a new conversation');
    const focused = agents().find((a) => a.proc.pid !== plain.proc.pid)!;
    expect(focused.proc.args).toMatch(/fake-agent --base$/);
    expect(deps().agentFocused!(focused.proc.pid)).toBe(true);
    expect(agents().find((a) => a.proc.pid === plain.proc.pid)?.proc.args).toBe(plain.proc.args);

    // Two agents. In a terminal the person picks; the focused one is taken as it is.
    logs = [];
    const asked: string[] = [];
    const pick = { ...deps(), interactive: true, ask: (p: string) => (asked.push(p), '2') };
    expect(runAi({ ...opts, path: root, detach: true }, pick)).toBe(EXIT_OK);
    expect(asked).toEqual(['Which one? [1]: ']);
    expect(focused.pane.session).toBe('proj@testhost-2');
    expect(logs.join('\n')).toContain(`  2) proj@testhost-2 ${focused.pane.paneId} — focused`);
    expect(logs.join('\n')).toContain('already running with the profile, focused');

    // Without a terminal: the newest by the session file's start time.
    logs = [];
    const cc = path.join(base, 'cc-started');
    fs.mkdirSync(path.join(cc, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(cc, 'sessions', `${plain.proc.pid}.json`), JSON.stringify({ startedAt: 2000 }));
    fs.writeFileSync(path.join(cc, 'sessions', `${focused.proc.pid}.json`), JSON.stringify({ startedAt: 1000 }));
    const withStarts = { ...deps(), env: { ...deps().env, CLAUDE_CONFIG_DIR: cc } };
    expect(runAi({ ...opts, path: root }, withStarts)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(`taking the newest, proj@testhost ${plain.pane.paneId}`);

    // --restart guesses no agent to stop: without a terminal it names how to reach each (DL #18).
    logs = [];
    expect(runAi({ ...opts, path: root, focused: true, restart: true }, withStarts)).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('2 agents of this project run here, and nobody to ask which — nothing restarted');
    expect(logs.join('\n')).toContain(`at a terminal vdx ai --restart ${shellQuote(root)} asks which`);
    expect(agents().find((a) => a.pane.paneId === plain.pane.paneId)?.proc.pid).toBe(plain.proc.pid);

    // At a terminal --restart --focused replaces the agent picked with a new focused conversation.
    const atTerminal = { ...withStarts, interactive: true, ask: () => '' };
    expect(runAi({ ...opts, path: root, focused: true, restart: true, detach: true }, atTerminal)).toBe(EXIT_OK);
    const replaced = agents().find((a) => a.pane.paneId === plain.pane.paneId)!;
    expect(replaced.proc.args).toMatch(/fake-agent --base$/);
    expect(deps().agentFocused!(replaced.proc.pid)).toBe(true);
  }, 30_000);

  it('--focused <topic>: its tmux session carries it, a restart keeps it, its own agent changes it (focused-topic)', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const topicOf = (session: string) =>
      tmux.tryRun(['display-message', '-p', '-t', `=${session}:`, '#{@vdx_topic}'])?.trim() ?? '';
    // A shell tool of the agent `pid` — the agent's environment, VDX_FOCUSED=1 when it is focused.
    const inside = (pid: number, focused: boolean): AiDeps => ({
      ...deps(),
      env: { ...deps().env, ...(focused ? { VDX_FOCUSED: '1' } : {}) },
      processes: () => [...listProcesses(), { pid: 9_999_991, ppid: pid, args: 'node vdx ai' }],
      lag: () => null,
    });

    expect(runAi({ ...opts, path: root, focused: true, topic: 'release 0.41', dryRun: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('topic:    «release 0.41» (from --focused)');
    expect(agents()).toHaveLength(0);

    logs = [];
    expect(runAi({ ...opts, path: root, focused: true, topic: 'release 0.41' }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('🎯 topic «release 0.41» (from --focused)');
    const session = agents()[0]!.pane.session;
    expect(topicOf(session)).toBe('release 0.41');

    // A restart keeps its session's topic, and its session-start check gives it on a line of its own.
    logs = [];
    expect(runAi({ ...opts, path: root, focused: true, restart: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('🎯 topic «release 0.41» (kept from its tmux pane)');
    const focused = agents()[0]!;
    logs = [];
    expect(runAiCheck(root, inside(focused.proc.pid, true), 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('')).toContain(`\n${topicLine('release 0.41')}\n· keep the conversation in it`);

    // Its own agent names another topic: the session's changes, nothing starts.
    logs = [];
    const change = { ...opts, path: root, focused: true, topic: 'docs for 0.41' };
    expect(runAi({ ...change, dryRun: true }, inside(focused.proc.pid, true), 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('')).toContain(`${session}: the topic would be «docs for 0.41», was «release 0.41»`);
    expect(topicOf(session)).toBe('release 0.41');
    expect(runAi(change, inside(focused.proc.pid, true), 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(`✓ ${session}: the topic is «docs for 0.41», was «release 0.41»`);
    expect(topicOf(session)).toBe('docs for 0.41');
    expect(agents().map((a) => a.proc.pid)).toEqual([focused.proc.pid]);

    // A plain restart makes it a plain session: the topic goes with the mode.
    expect(runAi({ ...opts, path: root, restart: true }, deps())).toBe(EXIT_OK);
    expect(topicOf(session)).toBe('');
    const plain = agents()[0]!;
    logs = [];
    expect(runAi(change, inside(plain.proc.pid, false), 9_999_991)).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('this session is not focused');
    expect(logs.join('\n')).toContain(`vdx ai ${shellQuote(root)} --focused 'docs for 0.41' --detach`);
    expect(agents()).toHaveLength(1);
    // Focused with no topic: its check asks the agent to set one.
    logs = [];
    expect(runAiCheck(root, inside(plain.proc.pid, true), 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('')).toContain('· this focused session has no topic yet: take it from the user');

    // At a terminal a start asks; Ctrl-D starts nothing, Enter leaves it to the agent.
    const asked: string[] = [];
    const answering = (answer: string | null) => ({
      ...deps(),
      interactive: true,
      ask: (p: string) => (asked.push(p), answer),
    });
    logs = [];
    expect(runAi({ ...opts, path: root, focused: true, detach: true }, answering(null))).toBe(EXIT_LAUNCH_FAILED);
    expect(logs.join('\n')).toContain('no answer — nothing started');
    expect(agents()).toHaveLength(1);
    logs = [];
    expect(runAi({ ...opts, path: root, focused: true, detach: true }, answering(''))).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain("🎯 no topic yet — the agent takes it from the user's first message");
    expect(runAi({ ...opts, path: root, focused: true, detach: true }, answering('  the  typed\ttopic '))).toBe(
      EXIT_OK,
    );
    expect(logs.join('\n')).toContain('🎯 topic «the typed topic» (typed)');
    expect(asked).toEqual(
      Array(3).fill('Topic of this focused session [Enter: the agent takes it from your first message]: '),
    );
    const sessions = agents().map((a) => a.pane.session);
    expect(sessions.map(topicOf)).toEqual(['', '', 'the typed topic']);
  }, 60_000);

  // echelon, 2026-11-16: two focused agents in the windows of `echelon@lft`, and the second one's topic
  // took the place of the first's — its hook named another topic, letters on its own passed it by.
  it('two focused agents in one tmux session: each keeps a topic of its own', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const topicOf = (paneId: string) =>
      tmux.tryRun(['display-message', '-p', '-t', paneId, '#{@vdx_topic}'])?.trim() ?? '';
    const inside = (pid: number): AiDeps => ({
      ...deps(),
      env: { ...deps().env, VDX_FOCUSED: '1' },
      processes: () => [...listProcesses(), { pid: 9_999_991, ppid: pid, args: 'node vdx ai' }],
      lag: () => null,
    });

    expect(runAi({ ...opts, path: root, focused: true, topic: 'step 12b' }, deps())).toBe(EXIT_OK);
    const first = agents()[0]!;
    tmux.newWindow(first.pane.session, root, `VDX_FOCUSED=1 ${path.join(base, 'fake-agent')} --base`);
    let second: typeof first | undefined;
    for (let i = 0; i < 50 && !second; i++) {
      second = agents().find((a) => a.pane.paneId !== first.pane.paneId && deps().agentFocused!(a.proc.pid));
      if (!second) sleepSync(100);
    }
    expect(second!.pane.session).toBe(first.pane.session);

    expect(
      runAi({ ...opts, path: root, focused: true, topic: 'dvorobiev-ai' }, inside(second!.proc.pid), 9_999_991),
    ).toBe(EXIT_OK);
    expect(topicOf(second!.pane.paneId)).toBe('dvorobiev-ai');
    expect(topicOf(first.pane.paneId)).toBe('step 12b');
    logs = [];
    expect(runAiCheck(root, inside(first.proc.pid), 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('')).toContain(topicLine('step 12b'));
    logs = [];
    expect(runAiCheck(root, inside(second!.proc.pid), 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('')).toContain(topicLine('dvorobiev-ai'));
  }, 30_000);

  // The owner on lft, 2026-11-26: a session an agent started is not told from one of his own; the sign is 🤖, and
  // the cmux sidebar reads it from tmux (vdx-ai-list-owner-findings П. 3, DL #4).
  it('who started the agent: `@vdx_by` of its pane — hq, a letter, an agent, or empty for the person — and the check line', () => {
    writeProfile(['--base'], true, ['/first prompt']);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const byOf = (paneId: string) => tmux.tryRun(['display-message', '-p', '-t', paneId, '#{@vdx_by}'])?.trim() ?? '';
    const from = (env: NodeJS.ProcessEnv) => ({ ...deps(), env: { ...deps().env, ...env } });
    const inside = (pid: number): AiDeps => ({
      ...deps(),
      env: { ...deps().env, VDX_FOCUSED: '1' },
      processes: () => [...listProcesses(), { pid: 9_999_991, ppid: pid, args: 'node vdx ai' }],
      lag: () => null,
    });
    const newest = (before: string[]) => agents().find((a) => !before.includes(a.pane.paneId))!;

    let before = agents().map((a) => a.pane.paneId);
    expect(
      runAi(
        { ...opts, path: root, focused: true, topic: 'step', detach: true },
        from({ VDX_HQ: '1', CLAUDECODE: '1' }),
      ),
    ).toBe(EXIT_OK);
    const step = newest(before);
    expect(byOf(step.pane.paneId)).toBe('hq');
    logs = [];
    expect(runAiCheck(root, inside(step.proc.pid), 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('')).toContain(
      `${STARTED_BY_LINE_PREFIX} the project's HQ session (\`@vdx_by\` hq), not by the user; its first prompt: opening sha256:`,
    );

    before = agents().map((a) => a.pane.paneId);
    expect(runAi({ ...opts, path: root, focused: true, topic: 'other', detach: true }, from({ CLAUDECODE: '1' }))).toBe(
      EXIT_OK,
    );
    expect(byOf(newest(before).pane.paneId)).toBe('agent');

    before = agents().map((a) => a.pane.paneId);
    expect(runAi({ ...opts, path: root, intercom: true, detach: true }, from({ CLAUDECODE: '1' }))).toBe(EXIT_OK);
    expect(byOf(newest(before).pane.paneId)).toBe('letter');

    before = agents().map((a) => a.pane.paneId);
    expect(runAi({ ...opts, path: root, focused: true, topic: 'mine', detach: true }, deps())).toBe(EXIT_OK);
    const mine = newest(before);
    expect(byOf(mine.pane.paneId)).toBe('');
    logs = [];
    expect(runAiCheck(root, inside(mine.proc.pid), 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('')).not.toContain(STARTED_BY_LINE_PREFIX);
  }, 60_000);

  it('a window in a session that kept a topic from a vdx before 0.59: the new agent does not show it', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    tmux.newSession('proj@testhost', root, 'sleep 600');
    tmux.run(['set-option', '-t', '=proj@testhost:', '@vdx_topic', 'old one']);
    expect(runAi({ ...opts, path: root, focused: true }, deps())).toBe(EXIT_OK);
    const agent = findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent')[0]!;
    expect(agent.pane.session).toBe('proj@testhost');
    expect(tmux.tryRun(['display-message', '-p', '-t', agent.pane.paneId, '#{@vdx_topic}'])?.trim()).toBe('');
  }, 30_000);

  it('--focused --conversation <id> brings back the topic the conversation last had', () => {
    killServer(tmux);
    const claude = path.join(base, 'bin', 'claude');
    fs.mkdirSync(path.dirname(claude), { recursive: true });
    fs.copyFileSync(path.join(base, 'fake-agent'), claude);
    fs.chmodSync(claude, 0o755);
    fs.writeFileSync(
      profile,
      `agent: {command: ${claude}, resume_args: [--continue]}\nsession: {multiplexer: tmux, name: "{project}@{host}"}\n`,
    );
    const cc = path.join(base, 'cc-topic');
    writeConversation(cc, root, ID.c, [startedOn('testhost'), userLine('hi'), hookLine(topicLine('the old one'))], 5);
    const d = { ...deps(), env: { ...deps().env, CLAUDE_CONFIG_DIR: cc } };
    expect(runAi({ ...opts, path: root, focused: true, conversation: ID.c, dryRun: true }, d)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('topic:    «the old one» (from the conversation)');
    logs = [];
    expect(runAi({ ...opts, path: root, focused: true, conversation: ID.d, dryRun: true }, d)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain("topic:    — the agent takes it from the user's first message");
  });

  it('--intercom: the intercom session in a session of its own, one per project; the other starts leave it alone', () => {
    writeProfile(['--base'], true, ['/first prompt']);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    const plain = agents()[0]!;

    expect(runAi({ ...opts, path: root, intercom: true, focused: true }, deps())).toBe(EXIT_USAGE);
    expect(runAi({ ...opts, path: root, intercom: true, conversation: ID.c }, deps())).toBe(EXIT_USAGE);
    expect(agents()).toHaveLength(1);

    // VDX_INTERCOM=1, the first prompt right after the command, the waking rule kept, nothing resumed.
    logs = [];
    expect(runAi({ ...opts, path: root, intercom: true }, deps())).toBe(EXIT_OK);
    const mail = agents().find((a) => a.proc.pid !== plain.proc.pid)!;
    expect(mail.pane.session).toBe('proj@testhost-intercom');
    expect(deps().agentMail!(mail.proc.pid)).toBe(true);
    expect(mail.proc.args).toMatch(/fake-agent \/first prompt --base --chan plugin:x@y$/);
    expect(logs.join('\n')).toContain('✓ answered "FAKE PROMPT" with Enter');
    expect(logs.join('\n')).not.toContain('keeps running');

    // Asked again: the one running, never a second.
    logs = [];
    expect(runAi({ ...opts, path: root, intercom: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(
      '✓ proj@testhost-intercom: already running with the profile, the intercom session',
    );
    expect(agents()).toHaveLength(2);

    // A plain start, even in a terminal, takes the person's agent: no list of two.
    logs = [];
    const asked: string[] = [];
    const terminal = { ...deps(), interactive: true, ask: (p: string) => (asked.push(p), '2') };
    expect(runAi({ ...opts, path: root, detach: true }, terminal)).toBe(EXIT_OK);
    expect(asked).toEqual([]);
    expect(logs.join('\n')).toContain('✓ proj@testhost: already running with the profile —');
    logs = [];
    expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(
      `aside:    proj@testhost-intercom ${mail.pane.paneId} — the intercom session, left alone`,
    );

    // --close, run by a tool of the agent: refused in the person's session, the mail pane goes in its own.
    const toolOf = (agentPid: number) => () => [
      ...listProcesses(),
      { pid: 9_999_991, ppid: agentPid, args: 'node vdx ai --close' },
    ];
    const waitingOn = (session: string) =>
      tmux.tryRun(['show-options', '-qv', '-t', `=${session}:`, '@vdx_waiting'])?.trim() ?? '';
    logs = [];
    expect(runAiClose(root, 0, { ...deps(), processes: toolOf(plain.proc.pid) }, 9_999_991)).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('this is neither an intercom session');
    expect(agents()).toHaveLength(2);

    logs = [];
    // A project waits in the queue of intercom sessions (intercom-session-mode DL #13): the closing one's place is its.
    const waiting = path.join(base, 'queued-project');
    fs.mkdirSync(waiting, { recursive: true });
    enqueue(deps().home, waiting);
    const handed: { args: string[]; queued?: string; freeing?: string }[] = [];
    const handOff = (args: string[], env: NodeJS.ProcessEnv) => (
      handed.push({ args, queued: env['VDX_INTERCOM_QUEUED'], freeing: env['VDX_INTERCOM_FREEING'] }),
      4242
    );
    const closing = { ...deps(), processes: toolOf(mail.proc.pid), intercomLimit: 1, handOff };
    expect(runAiClose(root, 2, closing, 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('✓ 2 waiting for the user — shown on proj@testhost');
    expect(logs.join('\n')).toContain(
      `✓ proj@testhost-intercom ${mail.pane.paneId}: the intercom session closes in 2 s`,
    );
    expect(handed).toEqual([
      {
        args: ['ai', waiting, '--intercom', '--detach'],
        queued: '1',
        freeing: 'proj@testhost-intercom',
      },
    ]);
    expect(logs.join('\n')).toContain('↪ queued-project: queued ');
    dequeue(deps().home, waiting);
    expect(waitingOn('proj@testhost')).toBe('2');
    expect(agents()).toHaveLength(2); // not yet: the call returns first
    sleepSync(3_000);
    expect(agents().map((a) => a.proc.pid)).toEqual([plain.proc.pid]);
    // No shell left behind: the tab goes with the agent.
    expect(tmux.hasSession('proj@testhost-intercom')).toBe(false);

    // The next intercom session closes with nothing waiting: the mark goes.
    expect(runAi({ ...opts, path: root, intercom: true }, deps())).toBe(EXIT_OK);
    const next = agents().find((a) => a.proc.pid !== plain.proc.pid)!;
    expect(runAiClose(root, 0, { ...deps(), processes: toolOf(next.proc.pid) }, 9_999_991)).toBe(EXIT_OK);
    expect(waitingOn('proj@testhost')).toBe('');
    sleepSync(3_000);
    expect(agents()).toHaveLength(1);
  }, 60_000);

  it('--hq: a session of its own with its sign, one per project; the other starts leave it alone, --close too', () => {
    writeProfile(['--base'], true, [], ['/first prompt']);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const session = 'proj@testhost-hq';
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    const plain = agents()[0]!;

    expect(runAi({ ...opts, path: root, hq: true, focused: true }, deps())).toBe(EXIT_USAGE);
    expect(runAi({ ...opts, path: root, hq: true, intercom: true }, deps())).toBe(EXIT_USAGE);
    expect(agents()).toHaveLength(1);

    // VDX_HQ=1, the first prompt right after the command, the waking rule kept, nothing resumed.
    logs = [];
    expect(runAi({ ...opts, path: root, hq: true }, deps())).toBe(EXIT_OK);
    const hq = agents().find((a) => a.proc.pid !== plain.proc.pid)!;
    expect(hq.pane.session).toBe(session);
    expect(deps().agentHq!(hq.proc.pid)).toBe(true);
    expect(deps().agentMail!(hq.proc.pid)).toBe(false);
    expect(hq.proc.args).toMatch(/fake-agent \/first prompt --base --chan plugin:x@y$/);
    expect(tmux.tryRun(['display-message', '-p', '-t', `=${session}:`, '#{@vdx_topic}'])?.trim()).toBe('👑 HQ');
    expect(logs.join('\n')).not.toContain('keeps running');

    // Asked again: the one running, never a second.
    logs = [];
    expect(runAi({ ...opts, path: root, hq: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(`✓ ${session}: already running with the profile, the HQ session`);
    expect(agents()).toHaveLength(2);

    // A plain start, and --new, leave it alone; the plan names it.
    logs = [];
    const asked: string[] = [];
    const terminal = { ...deps(), interactive: true, ask: (p: string) => (asked.push(p), '2') };
    expect(runAi({ ...opts, path: root, detach: true }, terminal)).toBe(EXIT_OK);
    expect(asked).toEqual([]);
    expect(logs.join('\n')).toContain('✓ proj@testhost: already running with the profile —');
    logs = [];
    expect(runAi({ ...opts, path: root, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(`aside:    ${session} ${hq.pane.paneId} — the HQ session, left alone`);
    logs = [];
    expect(runAi({ ...opts, path: root, hq: true, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain("hq:       the project's HQ session; first: /first prompt");
    expect(logs.join('\n')).toContain("topic:    «👑 HQ» (the HQ session's sign)");
    expect(logs.join('\n')).toContain(`aside:    proj@testhost ${plain.pane.paneId} — not the HQ session, left alone`);

    // --close is not for it.
    logs = [];
    const toolOf = (agentPid: number) => () => [
      ...listProcesses(),
      { pid: 9_999_991, ppid: agentPid, args: 'node vdx ai --close' },
    ];
    expect(runAiClose(root, 0, { ...deps(), processes: toolOf(hq.proc.pid) }, 9_999_991)).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('this is neither an intercom session');
    sleepSync(2_500);
    expect(agents()).toHaveLength(2);

    // The drift of a changed profile is named with its own flag.
    writeProfile(['--base', '--more'], true, [], ['/first prompt']);
    logs = [];
    expect(runAi({ ...opts, path: root, hq: true }, deps())).toBe(EXIT_DRIFT);
    expect(logs.join('\n')).toContain(`vdx ai --restart --hq ${root}`);
  }, 60_000);

  it('--hq in a hand (its HQ is another project): asks to open that one, without a terminal refuses with its line', () => {
    writeProfile(['--base'], true, [], ['/first prompt']);
    killServer(tmux);
    const hqRoot = path.join(base, 'hqproj');
    fs.mkdirSync(hqRoot, { recursive: true });
    const said: ProjectHq[] = [];
    const hand = (answer: ProjectHq) => (r: string) => {
      const a = fs.realpathSync(r) === fs.realpathSync(root) ? answer : ({ kind: 'own' } as const);
      said.push(a);
      return a;
    };
    const asHand = hand({ kind: 'hand', hq: 'hqproj', root: hqRoot });
    const line = `vdx ai ${shellQuote(hqRoot)} --hq`;
    const sessions = () =>
      (tmux.tryRun(['list-sessions', '-F', '#{session_name}']) ?? '').split('\n').filter(Boolean).sort();

    // Nobody to ask: the refusal, its line and where the HQ is set; nothing started.
    expect(runAi({ ...opts, path: root, hq: true, detach: true }, { ...deps(), projectHq: asHand })).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('proj is a hand of hqproj (echelon hq)');
    expect(logs.join('\n')).toContain(
      `hqproj's HQ session: ${line} (whose hand a project is: head in echelon's mcp.yaml)`,
    );
    expect(sessions()).toEqual([]);

    // A dry run says what a start would do.
    logs = [];
    expect(runAi({ ...opts, path: root, hq: true, dryRun: true }, { ...deps(), projectHq: asHand })).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(`→ dry run: a start asks to open hqproj's HQ session instead — ${line}`);

    // No checkout of the HQ here: named, refused at a terminal too.
    logs = [];
    const asked: string[] = [];
    const terminal = (reply: string | null, projectHq: AiDeps['projectHq']) => ({
      ...deps(),
      interactive: true,
      projectHq,
      ask: (p: string) => (asked.push(p), reply),
    });
    const away = hand({ kind: 'hand', hq: 'hqproj', root: null });
    expect(runAi({ ...opts, path: root, hq: true, detach: true }, terminal('', away))).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('hqproj has no checkout on this machine — nothing started');
    expect(asked).toEqual([]);

    // At a terminal: n — nothing; Enter — the HQ's HQ session, and that project is not asked about again.
    logs = [];
    expect(runAi({ ...opts, path: root, hq: true, detach: true }, terminal('n', asHand))).toBe(EXIT_LAUNCH_FAILED);
    expect(asked).toEqual(["Open hqproj's HQ session instead? [Y/n]: "]);
    expect(sessions()).toEqual([]);
    logs = [];
    said.length = 0;
    expect(runAi({ ...opts, path: root, hq: true, detach: true }, terminal('', asHand))).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain(`→ hqproj: ${line}`);
    expect(sessions()).toEqual(['hqproj@testhost-hq']);
    expect(said.map((a) => a.kind)).toEqual(['hand', 'own']);

    // --yes answers it the same; --no-input refuses.
    logs = [];
    expect(runAi({ ...opts, path: root, hq: true, detach: true, yes: true }, terminal(null, asHand))).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain("Open hqproj's HQ session instead? [Y/n]: y (--yes)");
    expect(logs.join('\n')).toContain('✓ hqproj@testhost-hq: already running');
    expect(runAi({ ...opts, path: root, hq: true, detach: true, noInput: true }, terminal('', asHand))).toBe(
      EXIT_USAGE,
    );

    // Unknown — the access layer could not say: a note, and the start goes as it always did. A restart asks nothing.
    logs = [];
    const unknown = hand({ kind: 'unknown', note: 'echelon hq could not say whose HQ this project is (x)' });
    expect(runAi({ ...opts, path: root, hq: true, detach: true }, { ...deps(), projectHq: unknown })).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('note: echelon hq could not say whose HQ this project is (x)');
    expect(sessions()).toContain('proj@testhost-hq');
    said.length = 0;
    expect(
      runAi({ ...opts, path: root, hq: true, restart: true, detach: true }, { ...deps(), projectHq: asHand }),
    ).toBe(EXIT_OK);
    expect(said).toEqual([]);

    // A head that leads back: not followed round.
    logs = [];
    const loop = (r: string): ProjectHq =>
      fs.realpathSync(r) === fs.realpathSync(root)
        ? { kind: 'hand', hq: 'hqproj', root: hqRoot }
        : { kind: 'hand', hq: 'proj', root };
    expect(runAi({ ...opts, path: root, hq: true, detach: true }, terminal('', loop))).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('echelon names proj the HQ, and it leads back here — nothing started');
  }, 90_000);

  it('--focused <topic>: the topic is the first prompt; typed at the question, or with --conversation, it is not', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    const agentOf = (session: string) =>
      findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent').find((a) => a.pane.session === session)!;

    expect(runAi({ ...opts, path: root, focused: true, topic: 'релиз «0.49»' }, deps())).toBe(EXIT_OK);
    expect(agentOf('proj@testhost').proc.args).toMatch(/fake-agent релиз «0\.49» --base$/);

    // Next to it, with another topic: that one's first prompt.
    expect(runAi({ ...opts, path: root, focused: true, topic: 'second' }, deps())).toBe(EXIT_OK);
    expect(agentOf('proj@testhost-2').proc.args).toMatch(/fake-agent second --base$/);

    // A topic that would reach the agent as a flag stays a topic.
    logs = [];
    expect(runAi({ ...opts, path: root, focused: true, topic: '-x' }, deps())).toBe(EXIT_OK);
    expect(agentOf('proj@testhost-3').proc.args).toMatch(/fake-agent --base$/);
    expect(logs.join('\n')).toContain('does not go to the agent as a first prompt');
    expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost-3:', '#{@vdx_topic}'])?.trim()).toBe('-x');

    // Typed at the question: a topic, and no turn.
    killServer(tmux);
    const typed = Object.create(tmux) as typeof tmux;
    typed.attach = () => 0;
    expect(
      runAi({ ...opts, path: root, focused: true }, { ...deps(), interactive: true, tmux: typed, ask: () => 'typed' }),
    ).toBe(EXIT_OK);
    expect(agentOf('proj@testhost').proc.args).toMatch(/fake-agent --base$/);
    expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost:', '#{@vdx_topic}'])?.trim()).toBe('typed');
  }, 60_000);

  it('the intercom session the person started: --close leaves its pane, the line says it stays', () => {
    writeProfile(['--base'], true, ['/first prompt']);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const stays = (session: string) => tmux.tryRun(['show-options', '-qv', '-t', `=${session}:`, '@vdx_stays'])?.trim();
    const toolOf = (agentPid: number) => () => [
      ...listProcesses(),
      { pid: 9_999_991, ppid: agentPid, args: 'node vdx ai --close' },
    ];

    // Started for a letter: no mark, it ends itself.
    expect(runAi({ ...opts, path: root, intercom: true, detach: true }, deps())).toBe(EXIT_OK);
    const session = 'proj@testhost-intercom';
    expect(stays(session)).toBe('');
    const sent = agents()[0]!;
    logs = [];
    expect(runAiClose(root, 0, { ...deps(), processes: toolOf(sent.proc.pid) }, 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('the intercom session closes in 2 s');
    sleepSync(3_000);
    expect(agents()).toHaveLength(0);

    // From a terminal: marked, and --close only moves the number.
    const person = Object.create(tmux) as typeof tmux;
    person.attach = () => 0;
    expect(runAi({ ...opts, path: root, intercom: true }, { ...deps(), interactive: true, tmux: person })).toBe(
      EXIT_OK,
    );
    expect(stays(session)).toBe('1');
    const own = agents()[0]!;
    logs = [];
    expect(runAiClose(root, 0, { ...deps(), processes: toolOf(own.proc.pid) }, 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('it stays and waits for a wake');
    sleepSync(3_000);
    expect(agents().map((a) => a.proc.pid)).toEqual([own.proc.pid]);

    // What the agent is told at its start.
    logs = [];
    const inside: AiDeps = {
      ...deps(),
      env: { ...deps().env, VDX_INTERCOM: '1' },
      processes: toolOf(own.proc.pid),
      lag: () => null,
    };
    expect(runAiCheck(root, inside, 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('')).toContain(`${INTERCOM_LINE_PREFIX} (\`vdx ai --intercom\`)`);
    expect(logs.join('')).toContain('The user started this one, and it stays');
  }, 60_000);

  it('a focused session an HQ started with --detach ends itself with --close; one the person started stays', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const stays = (session: string) => tmux.tryRun(['show-options', '-qv', '-t', `=${session}:`, '@vdx_stays'])?.trim();
    const toolOf = (agentPid: number) => () => [
      ...listProcesses(),
      { pid: 9_999_991, ppid: agentPid, args: 'node vdx ai --close' },
    ];

    // A step an HQ started: no mark, and once its step is done it ends itself (vdx-ai-predictable Sidetrack #16).
    expect(runAi({ ...opts, path: root, focused: true, topic: 'step 1', detach: true }, deps())).toBe(EXIT_OK);
    const session = 'proj@testhost';
    expect(stays(session)).toBe('');
    const step = agents()[0]!;
    logs = [];
    expect(runAiClose(root, 0, { ...deps(), processes: toolOf(step.proc.pid) }, 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('the focused session closes in 2 s');
    sleepSync(3_000);
    expect(agents()).toHaveLength(0);

    // Started from a terminal: the person's — --close leaves it open.
    const person = Object.create(tmux) as typeof tmux;
    person.attach = () => 0;
    expect(
      runAi({ ...opts, path: root, focused: true, topic: 'mine' }, { ...deps(), interactive: true, tmux: person }),
    ).toBe(EXIT_OK);
    expect(stays(session)).toBe('1');
    const own = agents()[0]!;
    logs = [];
    expect(runAiClose(root, 0, { ...deps(), processes: toolOf(own.proc.pid) }, 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('the user started or joined this focused session — it stays open');
    sleepSync(3_000);
    expect(agents().map((a) => a.proc.pid)).toEqual([own.proc.pid]);
  }, 60_000);

  // hq-session-mode Sidetracks #7, #8 (а), (г): who started the step, from which session, and the fingerprint of the
  // first prompt it sent — read from the shell here, or brought by `vdx ai@<host>` from the machine it was typed on.
  it('the start marks its pane: @vdx_by, @vdx_by_session, @vdx_opening — and the check line names them', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const opt = (paneId: string, o: string) =>
      tmux.tryRun(['display-message', '-p', '-t', paneId, `#{${o}}`])?.trim() ?? '';
    const newest = (before: string[]) => agents().find((a) => !before.includes(a.pane.paneId))!;
    const inside = (pid: number): AiDeps => ({
      ...deps(),
      env: { ...deps().env, VDX_FOCUSED: '1' },
      processes: () => [...listProcesses(), { pid: 9_999_991, ppid: pid, args: 'node vdx ai' }],
      lag: () => null,
    });
    // The HQ session's pane on this server: the shell an HQ starts its step from.
    const hqPane = tmux.newSession('space-hq@testhost-hq', root, 'sleep 600');
    const server = tmux.run(['display-message', '-p', '-t', hqPane, '#{pid}']).trim();
    const fromHq: AiDeps = {
      ...deps(),
      env: { ...deps().env, VDX_HQ: '1', CLAUDECODE: '1', TMUX: `/tmp/sock,${server},0`, TMUX_PANE: hqPane },
    };

    let before = agents().map((a) => a.pane.paneId);
    expect(
      runAi(
        { ...opts, path: root, focused: true, topic: 'step', detach: true, prompt: '  Brief:\n\n do\tit ' },
        fromHq,
      ),
    ).toBe(EXIT_OK);
    const step = newest(before);
    expect(opt(step.pane.paneId, '@vdx_by')).toBe('hq');
    expect(opt(step.pane.paneId, '@vdx_by_session')).toBe(`space-hq@testhost-hq ${hqPane} testhost`);
    expect(opt(step.pane.paneId, '@vdx_opening')).toBe(openingHash(['Brief: do it']));
    logs = [];
    expect(runAiCheck(root, inside(step.proc.pid), 9_999_991)).toBe(EXIT_OK);
    const line = logs
      .join('')
      .split('\n')
      .find((l) => l.startsWith(STARTED_BY_LINE_PREFIX))!;
    // A reader of `(`@vdx_by` <who>)` — a vdx before this, echelon's STARTED_BY — reads it as before.
    expect(line).toMatch(/^· this session was started by .*\(`@vdx_by` (hq|letter|agent)\)/);
    expect(line).toMatch(/\(`@vdx_by` (\w+)\b/);
    expect(line).toContain(`tmux session \`space-hq@testhost-hq\` (pane ${hqPane}) on testhost`);
    expect(line).toContain(`opening sha256:${openingHash(['Brief: do it'])}`);

    // `vdx ai@testhost` from an agent on lft: ssh's shell here has no CLAUDECODE, the mark comes with the start, and
    // goes no further than its pane (18.12, mediko-hq's steps on m3).
    before = agents().map((a) => a.pane.paneId);
    const sshed: AiDeps = {
      ...deps(),
      env: { ...deps().env, VDX_BY: 'agent', VDX_BY_SESSION: 'mediko-hq@lft-hq %12 lft' },
    };
    expect(runAi({ ...opts, path: root, focused: true, topic: 'remote step', detach: true }, sshed)).toBe(EXIT_OK);
    const remote = newest(before);
    expect(opt(remote.pane.paneId, '@vdx_by')).toBe('agent');
    expect(opt(remote.pane.paneId, '@vdx_by_session')).toBe('mediko-hq@lft-hq %12 lft');
    expect(opt(remote.pane.paneId, '@vdx_opening')).toBe(openingHash(['remote step']));
    expect(sshed.env['VDX_BY']).toBeUndefined();
    expect(sshed.env['VDX_BY_SESSION']).toBeUndefined();

    // The person's start: every mark empty, and no hash in the check line.
    before = agents().map((a) => a.pane.paneId);
    expect(runAi({ ...opts, path: root, focused: true, topic: 'mine', detach: true }, deps())).toBe(EXIT_OK);
    const mine = newest(before);
    for (const o of ['@vdx_by', '@vdx_by_session', '@vdx_opening']) expect(opt(mine.pane.paneId, o)).toBe('');
  }, 60_000);

  // hq-session-mode Sidetrack #8 (б), echelon `vdx-by-respawn-branch`: the open pane restarted into a new conversation —
  // ♻ and `--restart --new` — is this start's, either way; one that goes on keeps who began it.
  it('a restart into a new conversation marks the pane anew, either way; one that goes on keeps the marks', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const opt = (paneId: string, o: string) =>
      tmux.tryRun(['display-message', '-p', '-t', paneId, `#{${o}}`])?.trim() ?? '';
    const agent: AiDeps = { ...deps(), env: { ...deps().env, CLAUDECODE: '1' } };

    expect(runAi({ ...opts, path: root, focused: true, topic: 'mine', detach: true }, deps())).toBe(EXIT_OK);
    const pane = agents()[0]!.pane.paneId;
    expect(opt(pane, '@vdx_by')).toBe('');

    // An agent restarts the person's session into a new conversation with its brief.
    expect(
      runAi(
        { ...opts, path: root, restart: true, fresh: true, focused: true, topic: 'step', prompt: 'the brief' },
        { ...agent, env: { ...agent.env } },
      ),
    ).toBe(EXIT_OK);
    expect(agents().map((a) => a.pane.paneId)).toEqual([pane]);
    expect(opt(pane, '@vdx_by')).toBe('agent');
    expect(opt(pane, '@vdx_opening')).toBe(openingHash(['the brief']));

    // The person restarts it, going on in its conversation: the start's marks stay.
    expect(runAi({ ...opts, path: root, restart: true }, deps())).toBe(EXIT_OK);
    expect(agents()[0]!.proc.args).toMatch(/--resume-me/);
    expect(opt(pane, '@vdx_by')).toBe('agent');

    // The person restarts the step's pane into a new conversation: it is theirs.
    expect(runAi({ ...opts, path: root, restart: true, fresh: true, focused: true, topic: 'mine again' }, deps())).toBe(
      EXIT_OK,
    );
    expect(agents().map((a) => a.pane.paneId)).toEqual([pane]);
    expect(opt(pane, '@vdx_by')).toBe('');
    expect(opt(pane, '@vdx_opening')).toBe('');
  }, 60_000);

  // hq-session-mode Sidetrack #11: the hash of the former prompt stayed, and its reader took the person's first turn off
  // as the step's brief.
  it('a session restarting itself into a new conversation: whose it is stays, the first prompt is the new one', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const opt = (paneId: string, o: string) =>
      tmux.tryRun(['display-message', '-p', '-t', paneId, `#{${o}}`])?.trim() ?? '';
    const focused = { ...opts, path: root, focused: true };
    const from = { CLAUDECODE: '1', VDX_BY: 'agent', VDX_BY_SESSION: 'plan-hq@far-hq %12 far' };
    expect(
      runAi(
        { ...focused, topic: 'step', prompt: 'the brief', detach: true },
        { ...deps(), env: { ...deps().env, ...from } },
      ),
    ).toBe(EXIT_OK);
    const pane = agents()[0]!.pane.paneId;
    const marks = () => ['@vdx_by', '@vdx_by_session', '@vdx_opening'].map((o) => opt(pane, o));
    expect(marks()).toEqual(['agent', 'plan-hq@far-hq %12 far', openingHash(['the brief'])]);
    // Handed off from the session itself (`handOffRestart`): the pane is named, the shell is still the agent's.
    const itself = (): AiDeps => ({
      ...deps(),
      env: { ...deps().env, CLAUDECODE: '1', VDX_AI_RESTART_PANE: pane },
    });
    const anew = { ...focused, restart: true, fresh: true };
    expect(runAi({ ...anew, topic: 'step', prompt: 'the second brief' }, itself())).toBe(EXIT_OK);
    expect(marks()).toEqual(['agent', 'plan-hq@far-hq %12 far', openingHash(['the second brief'])]);
    // No prompt goes: no hash of one that went before.
    expect(runAi(anew, itself())).toBe(EXIT_OK);
    expect(marks()).toEqual(['agent', 'plan-hq@far-hq %12 far', '']);

    // The person's session restarting itself is nobody's step: no hash, whatever the prompt.
    expect(runAi({ ...anew, topic: 'mine' }, deps())).toBe(EXIT_OK);
    expect(marks()).toEqual(['', '', '']);
    expect(runAi({ ...anew, topic: 'mine too' }, itself())).toBe(EXIT_OK);
    expect(marks()).toEqual(['', '', '']);
  }, 60_000);

  // intercom-session-mode Sidetrack #12; t23b-program `hq-step-closes-itself`, п. 2: a step the person writes in is
  // theirs. A wake from another session and the start's own first prompt are not their word.
  it('the person writes in a step an HQ started: --close leaves it open; a wake and the first prompt do not', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const stays = (session: string) => tmux.tryRun(['show-options', '-qv', '-t', `=${session}:`, '@vdx_stays'])?.trim();
    const toolOf = (agentPid: number) => () => [
      ...listProcesses(),
      { pid: 9_999_991, ppid: agentPid, args: 'node vdx ai --close' },
    ];
    const config = path.join(base, '.claude');
    const hq: AiDeps = { ...deps(), env: { ...deps().env, VDX_HQ: '1', CLAUDECODE: '1' } };
    const startLine = hookLine(
      `${machineLine('testhost')}; …\n${STARTED_BY_LINE_PREFIX} the project's HQ session (\`@vdx_by\` hq), not by the user.`,
    );
    const wake =
      'Another Claude session sent a message:\n📬 intercom: `x-outcome` from `echelon` — /vdm:intercom check';
    const step = (id: string, lines: string[]) => {
      expect(runAi({ ...opts, path: root, focused: true, topic: 'step', detach: true, prompt: 'Brief' }, hq)).toBe(
        EXIT_OK,
      );
      const a = agents().at(-1)!;
      fs.mkdirSync(path.join(config, 'sessions'), { recursive: true });
      fs.writeFileSync(path.join(config, 'sessions', `${a.proc.pid}.json`), JSON.stringify({ sessionId: id }));
      writeConversation(config, root, id, lines, 0);
      return a;
    };

    // Its brief, a wake, a task's notice: nobody wrote in it — it ends itself.
    const quiet = step(ID.a, [
      startLine,
      turnLine('Brief', '2026-12-22T10:00:00Z'),
      turnLine(wake, '2026-12-22T10:05:00Z', 'peer'),
      turnLine('<task-notification>done</task-notification>', '2026-12-22T10:06:00Z', 'task_notification'),
    ]);
    expect(
      runAiState(root, { ...deps(), env: { ...deps().env, TMUX: 'x', TMUX_PANE: quiet.pane.paneId } }, 9_999_991, ID.a),
    ).toBe(EXIT_OK);
    expect(stays(quiet.pane.session)).toBe('');
    logs = [];
    expect(runAiClose(root, 0, { ...deps(), processes: toolOf(quiet.proc.pid) }, 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('the focused session closes in 2 s');
    sleepSync(3_000);
    expect(agents()).toHaveLength(0);

    // The person wrote in it — in the turn that runs `--close`: it stays.
    const joined = step(ID.b, [
      startLine,
      turnLine('Brief', '2026-12-22T10:00:00Z'),
      turnLine(wake, '2026-12-22T10:05:00Z', 'peer'),
      turnLine('ок, жду утра', '2026-12-22T10:07:00Z'),
    ]);
    expect(stays(joined.pane.session)).toBe('');
    logs = [];
    expect(runAiClose(root, 0, { ...deps(), processes: toolOf(joined.proc.pid) }, 9_999_991)).toBe(EXIT_OK);
    expect(logs.join('\n')).toContain('the user wrote in this focused session — it is theirs now and stays open');
    expect(stays(joined.pane.session)).toBe('1');
    sleepSync(3_000);
    expect(agents().map((a) => a.proc.pid)).toEqual([joined.proc.pid]);
  }, 60_000);

  it('the person writes in a step: the turn-end hook marks it before anybody closes it', () => {
    writeProfile(['--base'], true);
    killServer(tmux);
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const stays = (session: string) => tmux.tryRun(['show-options', '-qv', '-t', `=${session}:`, '@vdx_stays'])?.trim();
    const config = path.join(base, '.claude');
    const agent: AiDeps = { ...deps(), env: { ...deps().env, CLAUDECODE: '1' } };
    expect(runAi({ ...opts, path: root, focused: true, topic: 'step', detach: true, prompt: 'Brief' }, agent)).toBe(
      EXIT_OK,
    );
    const a = agents()[0]!;
    writeConversation(
      config,
      root,
      ID.c,
      [
        hookLine(
          `${machineLine('testhost')}; …\n${STARTED_BY_LINE_PREFIX} an agent (\`@vdx_by\` agent), not by the user.`,
        ),
        turnLine('Brief', '2026-12-22T10:00:00Z'),
        turnLine('а что с lft?', '2026-12-22T10:07:00Z'),
      ],
      0,
    );
    const hook = { ...deps(), env: { ...deps().env, TMUX: 'x', TMUX_PANE: a.pane.paneId } };
    expect(runAiState(root, hook, 9_999_991, ID.c)).toBe(EXIT_OK);
    expect(stays(a.pane.session)).toBe('1');
  }, 60_000);

  describe('a start under way, the agent not among the processes yet', () => {
    const session = 'proj@testhost-intercom';
    const agents = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'fake-agent');
    const windows = (name = session) =>
      (tmux.tryRun(['list-windows', '-t', `=${name}:`, '-F', '#{pane_id}']) ?? '').trim().split('\n');
    /** What another `vdx ai` opens: the login shell, `seconds` of it, then the agent — as `zsh -lic` does. */
    const startedElsewhere = (seconds: number, mark = 'VDX_INTERCOM=1', name = session, keepShell = false) => {
      const login = path.join(base, 'slow-login');
      fs.writeFileSync(login, `#!/bin/sh\nsleep ${seconds}\nexec /bin/sh "$@"\n`, { mode: 0o755 });
      const line = `${mark} ${path.join(base, 'fake-agent')} '/first prompt' --base`;
      return tmux.newSession(name, root, tmuxShellCommand(line, login, keepShell));
    };

    beforeEach(() => {
      writeProfile(['--base'], true, ['/first prompt'], ['/first prompt']);
      killServer(tmux);
      logs = [];
    });

    it('a letter joins it: no second window, and it says so', () => {
      startedElsewhere(2);
      expect(runAi({ ...opts, path: root, intercom: true, detach: true }, deps())).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain(`✓ ${session}: another start got there first`);
      expect(windows()).toHaveLength(1);
      expect(agents()).toHaveLength(1);
    }, 30_000);

    it('tmux refuses the name to the one that looked too early: it joins too', () => {
      const late = Object.create(tmux) as typeof tmux;
      let looked = false;
      late.hasSession = (name) => {
        if (looked) return tmux.hasSession(name);
        looked = true;
        startedElsewhere(2);
        return false;
      };
      expect(runAi({ ...opts, path: root, intercom: true, detach: true }, { ...deps(), tmux: late })).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain(`✓ ${session}: another start got there first`);
      expect(windows()).toHaveLength(1);
      expect(agents()).toHaveLength(1);
    }, 30_000);

    it('the person who joins it from a terminal keeps it', () => {
      startedElsewhere(2);
      const person = Object.create(tmux) as typeof tmux;
      person.attach = () => 0;
      expect(runAi({ ...opts, path: root, intercom: true }, { ...deps(), interactive: true, tmux: person })).toBe(
        EXIT_OK,
      );
      expect(tmux.tryRun(['show-options', '-qv', '-t', `=${session}:`, '@vdx_stays'])?.trim()).toBe('1');
      expect(windows()).toHaveLength(1);
    }, 30_000);

    it('one with no agent in time is started over in its pane, not next to it', () => {
      const stuck = startedElsewhere(60);
      expect(runAi({ ...opts, path: root, intercom: true, detach: true }, { ...deps(), agentStartMs: 1_000 })).toBe(
        EXIT_OK,
      );
      expect(logs.join('\n')).toContain(
        `⚠ ${session} ${stuck}: no ${path.join(base, 'fake-agent')} after 1 s — starting it again`,
      );
      expect(windows()).toEqual([stuck]);
      expect(agents()).toHaveLength(1);
    }, 30_000);

    it('the start it waits for dies with its session: this one starts on its own', () => {
      startedElsewhere(60);
      let gone = false;
      const sleep = (ms: number) => {
        if (!gone) tmux.tryRun(['kill-session', '-t', `=${session}`]);
        gone = true;
        sleepSync(ms);
      };
      expect(runAi({ ...opts, path: root, intercom: true, detach: true }, { ...deps(), sleep })).toBe(EXIT_OK);
      expect(gone).toBe(true);
      expect(logs.join('\n')).toContain(`▶ ${session}: `);
      expect(windows()).toHaveLength(1);
      expect(agents()).toHaveLength(1);
    }, 30_000);

    it('a session left with no start in it takes the agent at once, in a window of its own', () => {
      tmux.newSession(session, root, 'sleep 60');
      const startedAt = Date.now();
      expect(runAi({ ...opts, path: root, intercom: true, detach: true }, deps())).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain(`▶ ${session} (new window)`);
      expect(windows()).toHaveLength(2);
      expect(agents()).toHaveLength(1);
      // settle takes about 2 s; a wait for a start nobody made would add its 10 s here.
      expect(Date.now() - startedAt).toBeLessThan(9_000);
    }, 30_000);

    it('--hq: the same, the shell that stays after the agent being no start', () => {
      startedElsewhere(2, 'VDX_HQ=1', 'proj@testhost-hq', true);
      expect(runAi({ ...opts, path: root, hq: true, detach: true }, deps())).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain('✓ proj@testhost-hq: another start got there first');
      expect(windows('proj@testhost-hq')).toHaveLength(1);
      expect(agents()).toHaveLength(1);
    }, 30_000);
  });

  // echelon, 2026-11-08: exit 4 «expected prompt not seen» over an empty pane, the channels prompt on it
  // seconds later, and the intercom session waiting on it with nobody at it.
  describe('a prompt that comes late', () => {
    const session = 'proj@testhost-intercom';
    /** A login shell as slow as `zsh -lic` on a busy machine. */
    const slowLogin = (seconds: number) => {
      const login = path.join(base, `slow-login-${seconds}`);
      fs.writeFileSync(login, `#!/bin/sh\nsleep ${seconds}\nexec /bin/sh "$@"\n`, { mode: 0o755 });
      return login;
    };

    beforeEach(() => {
      writeProfile(['--base'], true, ['/first prompt']);
      killServer(tmux);
      logs = [];
    });

    // infra-hq `intercom-session-machine-limit`, 2026-11-18: «лимит на машину у vdx» — over it, a queue, not a
    // refusal (intercom-session-mode DL #13).
    it("over the machine's limit a letter's intercom session is queued; with a place it starts, taking the queue's oldest", () => {
      // Another project's intercom session a letter started, and one the person keeps (not counted).
      tmux.newSession('other@testhost-intercom', root, 'sleep 600');
      tmux.newSession('kept@testhost-intercom', root, 'sleep 600');
      tmux.run(['set-option', '-t', '=kept@testhost-intercom:', '@vdx_stays', '1']);
      const handed: { args: string[]; queued?: string }[] = [];
      const handOff = (args: string[], env: NodeJS.ProcessEnv) => (
        handed.push({ args, queued: env['VDX_INTERCOM_QUEUED'] }),
        4242
      );
      const start = { ...opts, path: root, intercom: true, detach: true };
      expect(runAi(start, { ...deps(), intercomLimit: 1, handOff })).toBe(EXIT_QUEUED);
      const queuedLine =
        `⏸ queued: ${path.basename(root)} — 1 of 1 intercom sessions live on testhost, place 1; ` +
        'vdx starts it when one closes, and the letter waits in the inbox\n';
      const queuedLines = () => logs.filter((l) => l.startsWith('⏸'));
      expect(queuedLines()).toEqual([queuedLine]);
      // Queued again: the same line, its place kept, no second record.
      logs = [];
      expect(runAi(start, { ...deps(), intercomLimit: 1, handOff })).toBe(EXIT_QUEUED);
      expect(queuedLines()).toEqual([queuedLine]);
      expect(tmux.hasSession(session)).toBe(false);
      expect(queued(deps().home).map((q) => q.project)).toEqual([root]);

      // Another letter's project joins the queue behind it; a place frees, and the next start takes it.
      const later = path.join(base, 'later-project');
      fs.mkdirSync(later, { recursive: true });
      enqueue(deps().home, later);
      tmux.run(['kill-session', '-t', '=other@testhost-intercom']);
      logs = [];
      expect(runAi(start, { ...deps(), intercomLimit: 2, handOff })).toBe(EXIT_OK);
      expect(tmux.hasSession(session)).toBe(true);
      expect(handed).toEqual([{ args: ['ai', later, '--intercom', '--detach'], queued: '1' }]);
      expect(queued(deps().home).map((q) => q.project)).toEqual([later]);
      // A start the queue made moves it no further.
      tmux.run(['kill-session', '-t', `=${session}`]);
      handed.length = 0;
      expect(
        runAi(start, { ...deps(), intercomLimit: 3, handOff, env: { ...deps().env, VDX_INTERCOM_QUEUED: '1' } }),
      ).toBe(EXIT_OK);
      expect(handed).toEqual([]);
      dequeue(deps().home, later);
    }, 60_000);

    // ai-dev-plugins, `intercom-session-machine-limit-send-line`: an intercom session stood on «You've hit your
    // weekly limit» from 14.11, status waiting, no turn — counted, it would hold a place for good.
    it('an intercom session stalled on a waiting screen past 30 minutes holds no place; one just waiting does', () => {
      tmux.newSession('stuck@testhost-intercom', root, 'sleep 600');
      const panePid = tmux.panes().find((p) => p.session === 'stuck@testhost-intercom')!.panePid;
      const agentPid = 777_001;
      const sessions = path.join(deps().home, '.claude', 'sessions');
      fs.mkdirSync(sessions, { recursive: true });
      const waitingSince = (ms: number) =>
        fs.writeFileSync(
          path.join(sessions, `${agentPid}.json`),
          JSON.stringify({ sessionId: ID.a, status: 'waiting', statusUpdatedAt: Date.now() - ms }),
        );
      const d = {
        ...deps(),
        intercomLimit: 1,
        handOff: () => 4242,
        processes: () => [
          ...listProcesses(),
          { pid: agentPid, ppid: panePid, args: 'claude /vdm:intercom check --dangerously-skip-permissions' },
        ],
      };
      const start = { ...opts, path: root, intercom: true, detach: true };
      waitingSince(5 * 60_000);
      expect(runAi(start, d)).toBe(EXIT_QUEUED);
      expect(tmux.hasSession(session)).toBe(false);
      waitingSince(60 * 60_000);
      expect(runAi(start, d)).toBe(EXIT_OK);
      expect(tmux.hasSession(session)).toBe(true);
      fs.rmSync(path.join(sessions, `${agentPid}.json`));
      dequeue(deps().home, root);
    }, 60_000);

    it('a login shell slower than 5 s: the prompt is waited for while the start is under way', () => {
      const start = { ...opts, path: root, intercom: true, detach: true };
      expect(runAi(start, { ...deps(), shell: slowLogin(6) })).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain('✓ answered "FAKE PROMPT" with Enter');
    }, 40_000);

    it('the wait ends as the agent comes up: one more look answers the prompt', () => {
      const start = { ...opts, path: root, intercom: true, detach: true };
      expect(runAi(start, { ...deps(), shell: slowLogin(2), confirmTimeoutMs: 1_000 })).toBe(EXIT_OK);
      expect(logs.join('\n')).toContain('✓ answered "FAKE PROMPT" with Enter');
    }, 30_000);

    // global-auth-gap, 2026-11-23: on lft at load 23 the login shell took 39 s, and `--detach` said «claude is
    // not running» at 10 s over a start that brought the agent up later (intercom-session-mode Sidetrack #11).
    it('a login shell slower than 10 s: the agent is waited for while it runs', () => {
      const start = { ...opts, path: root, intercom: true, detach: true };
      expect(runAi(start, { ...deps(), shell: slowLogin(12), confirmTimeoutMs: 1_000 })).toBe(EXIT_OK);
      expect(logs.join('\n')).not.toContain('is not running in the pane');
      expect(logs.join('\n')).toContain('✓ answered "FAKE PROMPT" with Enter');
    }, 40_000);

    it('a start still under way at the end of the wait: said so, and not started again over it', () => {
      const start = { ...opts, path: root, detach: true };
      expect(runAi(start, { ...deps(), shell: slowLogin(60), confirmTimeoutMs: 1_000, agentStartMs: 11_000 })).toBe(
        EXIT_LAUNCH_FAILED,
      );
      const said = logs.join('\n');
      expect(said).toMatch(
        /is not up yet after 1[12] s: its start is still under way in %\d+ \(the login shell runs\)/,
      );
      expect(said).not.toContain('is not running in the pane');
      // With resume args a pane with no agent was started again, killing the start that was coming up.
      expect(said).not.toContain('nothing to resume');
      const panes = tmux.panes().filter((p) => p.session === 'proj@testhost');
      expect(panes).toHaveLength(1);
      expect(processTree(listProcesses(), panes[0]!.panePid).some((p) => p.args.includes('slow-login-60'))).toBe(true);
    }, 40_000);

    it('a detached start finds the agent on a prompt nobody answered: it answers it', () => {
      const line = `VDX_INTERCOM=1 ${path.join(base, 'fake-agent')} '/first prompt' --base --chan plugin:x@y`;
      const pane = tmux.newSession(session, root, tmuxShellCommand(line, '/bin/sh', false));
      for (let i = 0; i < 50 && !tmux.capture(pane)?.includes('FAKE PROMPT'); i++) sleepSync(100);
      expect(runAi({ ...opts, path: root, intercom: true, detach: true }, deps())).toBe(EXIT_OK);
      const out = logs.join('\n');
      expect(out).toContain(`✓ ${session}: already running with the profile, the intercom session`);
      expect(out).toContain('✓ answered "FAKE PROMPT" with Enter');
      expect(tmux.capture(pane)).toContain('READY');
    }, 30_000);
  });

  // nas-info, 2026-11-05: after cmux restarted, 16 of 22 tabs stayed out of their sessions (DL #19).
  // nas-info `vdx-list-all-tmux-sessions`: a session's row only attaches, starts nothing, leaves the other
  // terminals on it (vdx-ai-predictable DL #32).
  it('--attach <session>: this terminal onto that session as it is; no such session — nothing', () => {
    killServer(tmux);
    tmux.newSession('space-hq@testhost', root, 'sleep 600');
    const attached: string[] = [];
    const t = Object.create(tmux) as typeof tmux;
    t.attach = (name: string) => (attached.push(name), 0);
    const before = tmux.panes().length;
    expect(runAi({ ...opts, path: '.', attach: 'space-hq@testhost' }, { ...deps(), interactive: true, tmux: t })).toBe(
      EXIT_OK,
    );
    expect(attached).toEqual(['space-hq@testhost']);
    expect(tmux.panes()).toHaveLength(before);
    logs = [];
    expect(runAi({ ...opts, path: '.', attach: 'gone@testhost' }, { ...deps(), interactive: true, tmux: t })).toBe(
      EXIT_LAUNCH_FAILED,
    );
    expect(logs.join('\n')).toContain('✗ no tmux session gone@testhost on testhost — nothing to attach to');
    killServer(tmux);
  }, 30_000);

  describe('a cmux tab goes back into its session', () => {
    const session = 'proj@testhost';
    const record = (surface: string) => path.join(tabRecordDir(base), `${surface}.json`);
    /** The person's terminal: what it attaches to, and what the tab's record says meanwhile. */
    const terminal = (surface?: string, status = 0) => {
      const attached: { session: string; noted: unknown }[] = [];
      const t = Object.create(tmux) as typeof tmux;
      t.attach = (name: string) => {
        const f = surface ? record(surface) : null;
        attached.push({ session: name, noted: f && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null });
        return status;
      };
      return { t, attached };
    };
    const inTab = (surface: string | null, t: Tmux, extra: Record<string, string> = {}): AiDeps => ({
      ...deps(),
      interactive: true,
      tmux: t,
      env: { ...deps().env, ...(surface ? { CMUX_SURFACE_ID: surface } : {}), ...extra },
    });

    beforeAll(() => {
      writeProfile(['--base']);
      killServer(tmux);
      logs = [];
      expect(runAi({ ...opts, path: root, detach: true }, deps())).toBe(EXIT_OK);
    }, 30_000);
    beforeEach(() => fs.rmSync(tabRecordDir(base), { recursive: true, force: true }));

    it('vdx ai notes the session while it holds the attach in a cmux tab, and drops the note after', () => {
      const { t, attached } = terminal('SURF-1');
      expect(runAi({ ...opts, path: root }, inTab('SURF-1', t))).toBe(EXIT_OK);
      expect(attached).toHaveLength(1);
      expect(attached[0]).toMatchObject({ session, noted: { kind: 'here', surface: 'SURF-1', session, socket } });
      expect(fs.existsSync(record('SURF-1'))).toBe(false);
      // Inside tmux the tab is tmux's, not cmux's: nothing noted.
      const inner = terminal('SURF-1');
      expect(runAi({ ...opts, path: root }, inTab('SURF-1', inner.t, { TMUX: '/tmp/x,1,0' }))).toBe(EXIT_OK);
      expect(inner.attached).toEqual([{ session, noted: null }]);
    }, 30_000);

    // The owner, 2026-11-19: «было бы хорошо чтобы cmux запоминал рабочий каталог» — a `vdx ai '<path>'` typed
    // in a tab elsewhere left the tab there, and cmux opened it there again.
    it('in a cmux tab, cmux is told the project directory while vdx holds the attach', () => {
      const { t } = terminal('SURF-1');
      const calls: string[][] = [];
      const cmux = (args: string[]) => (calls.push(args), { status: 0, out: 'OK' });
      const env = { CMUX_WORKSPACE_ID: 'WS-9' };
      expect(runAi({ ...opts, path: root }, { ...inTab('SURF-1', t, env), cmux })).toBe(EXIT_OK);
      expect(calls).toEqual([
        [
          'rpc',
          'surface.report_pwd',
          JSON.stringify({ workspace_id: 'WS-9', surface_id: 'SURF-1', path: fs.realpathSync(root) }),
        ],
      ]);
      // Inside tmux the tab is tmux's: cmux is not told anything.
      calls.length = 0;
      const inner = terminal('SURF-1');
      expect(
        runAi({ ...opts, path: root }, { ...inTab('SURF-1', inner.t, { ...env, TMUX: '/tmp/x,1,0' }), cmux }),
      ).toBe(EXIT_OK);
      expect(calls).toEqual([]);
    }, 30_000);

    // lft, 2026-11-19: vdx attached 7 tabs, and cmux's own `cmux restore --surface` stood in the input of 4 of
    // their agents; nothing in cmux stops it for tmux (restore-after-any-crash DL #8, #9).
    it("a tab cmux brings back itself: --tab takes cmux's line off the terminal, then attaches", () => {
      fs.mkdirSync(tabRecordDir(base), { recursive: true });
      fs.writeFileSync(record('SURF-4'), JSON.stringify({ kind: 'here', surface: 'SURF-4', session, socket, at: 1 }));
      // The copy cmux makes of its snapshot at a start, named by the start (lft 2026-11-19, cmux 0.65.2).
      const history = path.join(base, 'Library', 'Application Support', 'cmux', 'session-history');
      const panel = (id: string, checkpointId: string) => ({
        id,
        stableSurfaceId: 'STABLE',
        terminal: {
          resumeBinding: {
            autoResume: true,
            checkpointId,
            command: `'tmux' 'attach' '-t' '${checkpointId}'`,
            kind: 'tmux',
            source: 'process-detected',
          },
        },
      });
      const startedCmux = (startedAt: number, checkpointId = `=${session}`) => {
        fs.rmSync(history, { recursive: true, force: true });
        fs.mkdirSync(history, { recursive: true });
        fs.writeFileSync(
          path.join(history, `session-com.cmuxterm.app-${startedAt}-w1-p1.json`),
          JSON.stringify({ windows: [{ tabManager: { workspaces: [{ panels: [panel('SURF-4', checkpointId)] }] } }] }),
        );
      };
      const taker = () => {
        const calls: number[] = [];
        return { calls, take: () => (calls.push(1), { taken: 'cmux restore --surface\r', waitedMs: 1200 }) };
      };
      startedCmux(Date.now() - 5_000);
      const { t, attached } = terminal('SURF-4');
      const took = taker();
      logs = [];
      expect(runAiTab('.', { ...inTab('SURF-4', t), takeCmuxLine: took.take })).toBe(EXIT_OK);
      expect(took.calls).toHaveLength(1);
      expect(attached.map((a) => a.session)).toEqual([session]);
      expect(logs.join('\n')).toContain(`↩ ${session}: back into the session this tab showed`);
      expect(fs.readFileSync(path.join(base, '.cache', 'vdx', 'tab.log'), 'utf8')).toMatch(
        new RegExp(`SURF-4 ${session} cmux line: "cmux restore --surface\\\\r" in 1200 ms\\n$`),
      );

      // Typed by a restore (VDX_TAB_NOW): cmux's line has run already — nothing to take.
      fs.writeFileSync(record('SURF-4'), JSON.stringify({ kind: 'here', surface: 'SURF-4', session, socket, at: 1 }));
      const now = taker();
      const typed = terminal('SURF-4');
      expect(runAiTab('.', { ...inTab('SURF-4', typed.t, { VDX_TAB_NOW: '1' }), takeCmuxLine: now.take })).toBe(
        EXIT_OK,
      );
      expect(now.calls).toEqual([]);
      expect(typed.attached.map((a) => a.session)).toEqual([session]);

      // cmux started long ago (m3, up since 2026-10-07): a new tab's first shell — cmux types nothing.
      startedCmux(Date.now() - 86_400_000);
      fs.writeFileSync(record('SURF-4'), JSON.stringify({ kind: 'here', surface: 'SURF-4', session, socket, at: 1 }));
      const old = taker();
      const later = terminal('SURF-4');
      expect(runAiTab('.', { ...inTab('SURF-4', later.t), takeCmuxLine: old.take })).toBe(EXIT_OK);
      expect(old.calls).toEqual([]);
      expect(later.attached.map((a) => a.session)).toEqual([session]);

      // No record — attached by hand, or its record gone: the attach cmux noticed is the tab's, vdx takes it.
      startedCmux(Date.now() - 5_000);
      const byHand = terminal('SURF-4');
      const hand = taker();
      expect(runAiTab('.', { ...inTab('SURF-4', byHand.t), takeCmuxLine: hand.take })).toBe(EXIT_OK);
      expect(hand.calls).toHaveLength(1);
      expect(byHand.attached).toMatchObject([{ session, noted: { kind: 'here', surface: 'SURF-4', session } }]);
      // Its session in a terminal here already: the person has it there; this tab stays as it is.
      const seen = terminal('SURF-4');
      seen.t.clients = () => [{ session, pid: 7001 }];
      expect(
        runAiTab('.', {
          ...inTab('SURF-4', seen.t),
          takeCmuxLine: taker().take,
          processes: () => [{ pid: 7001, ppid: 1, args: 'tmux attach-session -t =' + session }],
        }),
      ).toBe(EXIT_OK);
      expect(seen.attached).toEqual([]);
      // cmux noticed another session there: vdx goes back into its own record, as before.
      startedCmux(Date.now() - 5_000, '=other@testhost');
      fs.writeFileSync(record('SURF-4'), JSON.stringify({ kind: 'here', surface: 'SURF-4', session, socket, at: 1 }));
      const own = terminal('SURF-4');
      expect(runAiTab('.', { ...inTab('SURF-4', own.t), takeCmuxLine: taker().take })).toBe(EXIT_OK);
      expect(own.attached.map((a) => a.session)).toEqual([session]);
      fs.rmSync(path.join(base, 'Library'), { recursive: true, force: true });
      fs.rmSync(path.join(base, '.cache', 'vdx', 'tab.log'), { force: true });
    }, 30_000);

    it('gone down with cmux, the note stays: --tab goes back into that session, then drops it', () => {
      fs.mkdirSync(tabRecordDir(base), { recursive: true });
      fs.writeFileSync(record('SURF-2'), JSON.stringify({ kind: 'here', surface: 'SURF-2', session, socket, at: 1 }));
      const { t, attached } = terminal('SURF-2');
      logs = [];
      expect(runAiTab('.', inTab('SURF-2', t))).toBe(EXIT_OK);
      expect(attached.map((a) => a.session)).toEqual([session]);
      expect(logs.join('\n')).toContain(`↩ ${session}: back into the session this tab showed`);
      expect(fs.existsSync(record('SURF-2'))).toBe(false);

      // tmux refused the terminal («can't use /dev/tty», lft 2026-11-17): the note stays for the next try.
      fs.writeFileSync(record('SURF-2'), JSON.stringify({ kind: 'here', surface: 'SURF-2', session, socket, at: 1 }));
      const refused = terminal('SURF-2', 1);
      expect(runAiTab('.', inTab('SURF-2', refused.t))).toBe(1);
      expect(refused.attached.map((a) => a.session)).toEqual([session]);
      expect(fs.existsSync(record('SURF-2'))).toBe(true);
      fs.rmSync(record('SURF-2'));

      // No note — a new tab: nothing, and nothing said.
      logs = [];
      const none = terminal('SURF-3');
      expect(runAiTab('.', inTab('SURF-3', none.t))).toBe(EXIT_OK);
      expect(none.attached).toEqual([]);
      expect(logs).toEqual([]);

      // The session is not there (tmux fell, no restore yet): exit 4, the note stays for the next shell.
      fs.writeFileSync(
        record('SURF-4'),
        JSON.stringify({ kind: 'here', surface: 'SURF-4', session: 'proj@gone', socket, at: 1 }),
      );
      const gone = terminal('SURF-4');
      expect(runAiTab('.', inTab('SURF-4', gone.t))).toBe(EXIT_LAUNCH_FAILED);
      expect(logs.join('\n')).toContain('proj@gone, which this tab showed, is not running');
      expect(fs.existsSync(record('SURF-4'))).toBe(true);
      expect(runAiTab('.', { ...inTab('SURF-4', gone.t), interactive: false })).toBe(EXIT_USAGE);
    }, 30_000);

    it('a session on another machine: marked @vdx_tab by the vdx there, found by the mark over ssh', () => {
      // There: the vdx that `vdx ai@<host>` starts gets the tab's mark and puts it on its session.
      const there = terminal();
      expect(runAi({ ...opts, path: root }, inTab(null, there.t, { VDX_AI_CMUX: 'abc123' }))).toBe(EXIT_OK);
      const option = (o: string) => tmux.tryRun(['show-options', '-qv', '-t', `=${session}:`, o])?.trim();
      expect(option('@vdx_tab')).toBe('abc123');
      expect(option('@vdx_cmux')).toBe(''); // no topic: the topic's watcher has nothing to poll for
      // A second tab on the same session: both marks stay, the first tab still finds its session.
      const second = terminal();
      expect(runAi({ ...opts, path: root }, inTab(null, second.t, { VDX_AI_CMUX: 'def456' }))).toBe(EXIT_OK);
      expect(option('@vdx_tab')).toBe('abc123 def456');
      const back = terminal();
      expect(runAiTab('/somewhere', inTab(null, back.t, { VDX_AI_CMUX: 'abc123' }))).toBe(EXIT_OK);
      expect(back.attached.map((a) => a.session)).toEqual([session]);
      logs = [];
      expect(runAiTab('.', inTab(null, back.t, { VDX_AI_CMUX: 'fff999' }))).toBe(EXIT_LAUNCH_FAILED);
      expect(logs.join('\n')).toContain("carries this tab's mark");

      // Here, on the tab's machine: --tab runs `vdx ai@<host> <path> --tab` with the mark from the note.
      fs.mkdirSync(tabRecordDir(base), { recursive: true });
      fs.writeFileSync(
        record('SURF-5'),
        JSON.stringify({ kind: 'there', surface: 'SURF-5', host: 'm3', project: root, token: 'abc123', at: 1 }),
      );
      const calls: { script: string; noted: boolean }[] = [];
      const ssh = (args: string[]) => {
        calls.push({ script: args.at(-1)!, noted: fs.existsSync(record('SURF-5')) });
        return { status: 0, stdout: '' };
      };
      expect(runAiTab('.', { ...inTab('SURF-5', tmux), ssh })).toBe(EXIT_OK);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.script).toContain('export VDX_AI_CMUX=abc123; ');
      expect(calls[0]!.script).toMatch(/exec vdx ai \S+ --tab$/);
      expect(calls[0]!.noted).toBe(true);
      expect(fs.existsSync(record('SURF-5'))).toBe(false);
      // The attach there refused, or the connection dropped: the note stays.
      fs.writeFileSync(
        record('SURF-5'),
        JSON.stringify({ kind: 'there', surface: 'SURF-5', host: 'm3', project: root, token: 'abc123', at: 1 }),
      );
      expect(runAiTab('.', { ...inTab('SURF-5', tmux), ssh: () => ({ status: 255, stdout: '' }) })).toBe(255);
      expect(fs.existsSync(record('SURF-5'))).toBe(true);
      fs.rmSync(record('SURF-5'));

      // vdx ai@<host> itself, with a mark: the note while ssh runs, none after.
      const seen: unknown[] = [];
      const ssh2 = () => {
        seen.push(JSON.parse(fs.readFileSync(record('SURF-6'), 'utf8')));
        return { status: 0, stdout: '' };
      };
      expect(runAiRemote({ ...opts, path: root }, 'm3', { ...inTab('SURF-6', tmux), ssh: ssh2 }, 'lft', 'abc123')).toBe(
        EXIT_OK,
      );
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ kind: 'there', host: 'm3', token: 'abc123', surface: 'SURF-6' });
      expect(fs.existsSync(record('SURF-6'))).toBe(false);
    }, 30_000);
  });
});

describe.skipIf(!tmuxAvailable)('one list and empty sessions, Claude Code in tmux (isolated server)', () => {
  const socket = `vdx-test-board-${process.pid}`;
  const tmux = new Tmux(socket);
  let base: string;
  let root: string;
  let logs: string[];
  let answers: (string | null)[];
  const claude = () => path.join(base, 'bin', 'claude');
  const cc = () => path.join(base, 'cc');

  const deps = (): AiDeps => ({
    env: {
      VDX_ENVIRONMENT: path.join(base, 'env.yaml'),
      VDX_HOST: 'testhost',
      CLAUDE_CONFIG_DIR: cc(),
      PATH: process.env['PATH'],
      NO_COLOR: '1',
    },
    home: base,
    tmux,
    interactive: true,
    shell: '/bin/sh',
    log: (l) => logs.push(l),
    out: (t) => logs.push(t),
    onPath,
    processes: listProcesses,
    agentFocused: (pid) => fs.existsSync(path.join(base, `focused-${pid}`)),
    agentMail: (pid) => fs.existsSync(path.join(base, `mail-${pid}`)),
    agentHq: (pid) => fs.existsSync(path.join(base, `hq-${pid}`)),
    sleep: sleepSync,
    confirmTimeoutMs: 5_000,
    ask: () => answers.shift() ?? null,
    ssh: () => ({ status: 255, stdout: '' }),
    liveHere: () => [],
  });
  // `detach`: nothing attaches this test's terminal; the line names the session instead.
  const opts = { path: '', restart: false, fresh: false, detach: true, dryRun: false };
  const text = () => logs.join('\n');

  /** An agent in a session of its own, in conversation `id` — its session file as Claude Code keeps it. */
  const agentIn = (session: string, id: string, lines: string[]) => {
    tmux.newSession(session, root, `${claude()} --base`);
    let pane: ReturnType<typeof findAgentPanes>[number] | undefined;
    for (let i = 0; i < 50 && !pane; i++) {
      pane = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude').find((a) => a.pane.session === session);
      if (!pane) sleepSync(100);
    }
    fs.mkdirSync(path.join(cc(), 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(cc(), 'sessions', `${pane!.proc.pid}.json`),
      JSON.stringify({ pid: pane!.proc.pid, sessionId: id, status: 'idle', statusUpdatedAt: Date.now() }),
    );
    writeConversation(cc(), root, id, lines, 1);
    return pane!;
  };

  beforeAll(() => {
    base = tmpDir('vdx-ai-board-');
    root = path.join(base, 'proj');
    fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.claude', 'settings.local.json'),
      JSON.stringify({ autoMemoryDirectory: `${root}/.claude/memory/` }),
    );
    fs.mkdirSync(path.join(base, 'bin'));
    fs.writeFileSync(
      claude(),
      '#!/bin/sh\n[ "$VDX_FOCUSED" = 1 ] && touch "$(dirname "$0")/../focused-$$"\n' +
        '[ "$VDX_HQ" = 1 ] && touch "$(dirname "$0")/../hq-$$"\n' +
        '[ "$VDX_INTERCOM" = 1 ] && touch "$(dirname "$0")/../mail-$$"\nwhile :; do sleep 1; done\n',
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(base, 'env.yaml'),
      `agent: {command: ${claude()}, args: [--base], resume_args: [--continue], hq_args: ["/first"], intercom_args: ["/mail"]}\n` +
        'session: {multiplexer: tmux, name: "{project}@{host}", wrap_skills: [vdm:wrap]}\n',
    );
  });
  beforeEach(() => {
    logs = [];
    answers = [];
  });
  afterEach(() => {
    killServer(tmux);
    fs.rmSync(path.join(cc(), 'sessions'), { recursive: true, force: true });
    fs.rmSync(path.join(base, '.local'), { recursive: true, force: true });
  });
  afterAll(() => {
    dropServer(tmux, socket);
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('the only agent, open in no terminal: attached to without a question (P1)', () => {
    agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    answers = ['should not be read'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(answers).toHaveLength(1);
    expect(text()).toContain('the only agent of proj runs here (proj@testhost), and no terminal at your seat shows it');
    expect(text()).toContain('✓ proj@testhost: already running with the profile');
  });

  /** The live session file's facts, as `liveSessionsHere` reads them, with the tmux pane Claude Code notes there. */
  const live = (a: ReturnType<typeof agentIn>, id: string): LiveSession => ({
    pid: a.proc.pid,
    conversation: id,
    tmux: `${a.pane.session}:@1.${a.pane.paneId}`,
    status: 'idle',
    cwd: root,
  });
  const listed = (d: AiDeps) => {
    logs = [];
    expect(runAi({ ...opts, path: root, list: true, json: true }, d)).toBe(EXIT_OK);
    return JSON.parse(text()) as {
      agents: { session: string | null; mode: string | null; conversation: string }[];
      notRead: string[];
      silent: string[];
    };
  };

  // 2026-12-25: `--list` of an HQ's project wrote «nothing runs now» and `"agents":[]` beside the HQ session itself.
  describe('a list that could not read something says so, and shows what it can (DL #38)', () => {
    const unplugged = (d: AiDeps): AiDeps => {
      const gone = path.join(base, 'gone');
      fs.mkdirSync(gone, { recursive: true });
      const link = path.join(gone, '.vdx-environment.yaml');
      fs.rmSync(link, { force: true });
      fs.symlinkSync(path.join(base, 'disk', 'env.yaml'), link);
      return { ...d, home: gone, env: { ...d.env, VDX_ENVIRONMENT: '' }, onPath: (bin) => bin === 'claude' };
    };

    it('the profile on a disk that went: the agents in tmux are listed all the same, and the note names the disk', () => {
      const a = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
      fs.writeFileSync(path.join(base, `hq-${a.proc.pid}`), '');
      expect(runAi({ ...opts, path: root, list: true }, unplugged(deps()))).toBe(EXIT_OK);
      expect(text()).toContain('HQ SESSION');
      expect(text()).not.toContain('nothing runs now');
      expect(text()).toMatch(/note: cannot read profile .*ENOENT — it leads to .*\/disk, which is not there/);
      const json = listed(unplugged(deps()));
      expect(json.agents.map((x) => [x.session, x.mode])).toEqual([['proj@testhost', 'hq']]);
      expect(json.notRead).toHaveLength(1);
      expect(listed(deps()).notRead).toEqual([]);
    });

    it.skipIf(process.getuid?.() === 0)('a transcript that cannot be read: no row, and the note names it', () => {
      const file = writeConversation(cc(), root, ID.a, [userLine('kept away')], 5);
      writeConversation(cc(), root, ID.b, [userLine('in sight')], 5);
      fs.chmodSync(file, 0);
      try {
        const note = 'cannot read the transcript of conversation aaaaaaaa (EACCES): it is not listed';
        expect(listed(deps()).notRead).toEqual([note]);
        expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
        expect(text()).toContain(`note: ${note}`);
        expect(text()).not.toContain('nothing runs now');
      } finally {
        fs.chmodSync(file, 0o600);
      }
    });

    it('nobody runs and the profile does not read: not «nothing runs now»', () => {
      expect(runAi({ ...opts, path: root, list: true }, unplugged(deps()))).toBe(EXIT_OK);
      expect(text()).toContain('nothing seen running, but not everything could be read — see the notes');
      expect(text()).not.toContain('nothing runs now');
    });

    it('a start on such a profile: nothing without a terminal; at one a question, Enter starts nothing', () => {
      const asked: string[] = [];
      const at = (answer: string | null, interactive = true) => ({
        ...unplugged(deps()),
        interactive,
        ask: (q: string) => {
          asked.push(q);
          return answer;
        },
      });
      expect(runAi({ ...opts, path: root }, at(null, false))).toBe(EXIT_USAGE);
      expect(asked).toEqual([]);
      expect(text()).toContain('nothing started');
      expect(runAi({ ...opts, path: root }, at(''))).toBe(EXIT_USAGE);
      expect(asked).toEqual(['Start without it — a plain claude, no flags, no tmux? [y/N]: ']);
      expect(tmux.panes()).toEqual([]);
    });

    it('tmux does not answer: a live session its own file puts in tmux is a row, with a note', () => {
      const a = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
      const deaf = Object.create(tmux) as typeof tmux;
      deaf.panes = () => [];
      deaf.unread = () => 'error connecting to /tmp/tmux-0/default (Operation not permitted)';
      const json = listed({ ...deps(), tmux: deaf, liveHere: () => [live(a, ID.a)] });
      expect(json.agents.map((x) => [x.session, x.conversation])).toEqual([['proj@testhost', ID.a]]);
      expect(json.notRead).toEqual([
        "tmux does not answer (error connecting to /tmp/tmux-0/default (Operation not permitted)): what runs in it is known by Claude Code's session files alone",
      ]);
      // The other machine's list is told the same.
      logs = [];
      expect(runAiReport(root, { ...deps(), tmux: deaf, liveHere: () => [live(a, ID.a)] })).toBe(EXIT_OK);
      const report = JSON.parse(text()) as RemoteReport;
      expect(report.agents.map((x) => x.session)).toEqual(['proj@testhost']);
      expect(report.notRead).toHaveLength(1);
    });

    it('one row per agent: not a second for the pane seen, for a run inside it, nor for a pid that is another process now', () => {
      const a = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
      const inner = { ...live(a, ID.b), pid: 999_991 };
      const reused = { ...live(a, ID.c), pid: 999_990, tmux: 'proj@testhost-9:@9.%99' };
      const d = {
        ...deps(),
        liveHere: () => [live(a, ID.a), inner, reused],
        processes: () => [
          ...listProcesses(),
          { pid: 999_991, ppid: a.proc.pid, args: `${claude()} -p ok` },
          { pid: 999_990, ppid: 1, args: '/usr/sbin/somethingd' },
        ],
      };
      expect(listed(d).agents.map((x) => x.conversation)).toEqual([ID.a]);
      // tmux deaf, the run inside is still not a row of its own.
      const deaf = Object.create(tmux) as typeof tmux;
      deaf.panes = () => [];
      deaf.unread = () => 'server exited unexpectedly';
      expect(listed({ ...d, tmux: deaf }).agents.map((x) => x.conversation)).toEqual([ID.a]);
    });

    it("the intercom session here is a row, as another machine's is: it works on the project", () => {
      const a = agentIn('proj@testhost-intercom', ID.a, [startedOn('testhost'), userLine('/mail')]);
      fs.writeFileSync(path.join(base, `mail-${a.proc.pid}`), '');
      expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
      expect(text()).toContain('INTERCOM SESSION');
      expect(text()).toContain('not yours to attach');
      expect(text()).not.toContain('nothing runs now');
      expect(listed(deps()).agents.map((x) => x.mode)).toEqual(['intercom']);
    });
  });

  it('two agents: one list, and the one picked is attached to', () => {
    agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    agentIn('proj@testhost-2', ID.b, [startedOn('testhost'), userLine('other work')]);
    answers = ['2'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(text()).toMatch(
      /RUNNING NOW · 2\n+. 1 {2}proj@testhost(-2)? +💤 idle.*\n+. 2 {2}proj@testhost(-2)? +💤 idle/,
    );
    expect(text()).toMatch(/✓ proj@testhost(-2)?: already running with the profile/);
    expect(tmux.panes()).toHaveLength(2);
  });

  it('--new goes into an empty session — nothing typed since /clear — not into one more (P9)', () => {
    agentIn('proj@testhost', ID.a, [slashLine('clear'), startedOn('testhost')]);
    expect(runAi({ ...opts, path: root, fresh: true }, deps())).toBe(EXIT_OK);
    expect(text()).toContain('♻ proj@testhost: nothing typed in it since /clear — the new conversation goes there');
    expect(tmux.hasSession('proj@testhost-2')).toBe(false);
  });

  // echelon, 2026-11-17: two `--focused … --detach` seconds apart. The first agent had no transcript yet, so
  // it looked empty, and the second took its pane — the first session went with no trace.
  describe('two starts seconds apart', () => {
    /** An agent with its session file and no transcript yet, started at `startedAt`. */
    const noTranscript = (session: string, id: string, startedAt: number) => {
      tmux.newSession(session, root, `${claude()} --base`);
      let pane: ReturnType<typeof findAgentPanes>[number] | undefined;
      for (let i = 0; i < 50 && !pane; i++) {
        pane = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude').find((a) => a.pane.session === session);
        if (!pane) sleepSync(100);
      }
      fs.mkdirSync(path.join(cc(), 'sessions'), { recursive: true });
      fs.writeFileSync(
        path.join(cc(), 'sessions', `${pane!.proc.pid}.json`),
        JSON.stringify({ pid: pane!.proc.pid, sessionId: id, status: 'idle', statusUpdatedAt: Date.now(), startedAt }),
      );
      return pane!;
    };

    it('an agent started a moment ago is no empty place — its first message may not be written yet', () => {
      const first = noTranscript('proj@testhost', ID.a, Date.now());
      expect(runAi({ ...opts, path: root, focused: true, topic: 'second step' }, deps())).toBe(EXIT_OK);
      expect(text()).not.toContain('♻');
      expect(tmux.hasSession('proj@testhost-2')).toBe(true);
      const still = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude').find(
        (a) => a.pane.paneId === first.pane.paneId,
      );
      expect(still?.proc.pid).toBe(first.proc.pid);
    });

    it('…one that has sat empty for minutes still is', () => {
      noTranscript('proj@testhost', ID.a, Date.now() - 10 * 60_000);
      expect(runAi({ ...opts, path: root, focused: true, topic: 'second step' }, deps())).toBe(EXIT_OK);
      expect(text()).toContain('♻ proj@testhost: nothing typed in it since /clear');
      expect(tmux.hasSession('proj@testhost-2')).toBe(false);
    });

    it('a session where an agent is still starting is not taken for a window: the next name', () => {
      // The login shell's line names the agent before the agent shows among the processes.
      tmux.newSession('proj@testhost', root, `sleep 30; exec ${claude()} --base`);
      expect(runAi({ ...opts, path: root, fresh: true }, deps())).toBe(EXIT_OK);
      expect(tmux.hasSession('proj@testhost-2')).toBe(true);
      expect(tmux.panes().filter((p) => p.session === 'proj@testhost')).toHaveLength(1);
    });
  });

  /** An agent started focused, as `processFocused` would tell from its environment. */
  const focusedIn = (session: string, id: string, topic: string) => {
    const pane = agentIn(session, id, [startedOn('testhost'), userLine('work')]);
    fs.writeFileSync(path.join(base, `focused-${pane.proc.pid}`), '');
    tmux.run(['set-option', '-t', `=${session}:`, '@vdx_topic', topic]);
    return pane;
  };

  it('--focused "<topic>": the focused session on that topic is the one asked for, not one more (Sidetrack #7)', () => {
    // A plain session with the same topic in its option, first among the panes, is not a focused one.
    agentIn('proj@testhost', ID.b, [startedOn('testhost'), userLine('other')]);
    tmux.run(['set-option', '-t', '=proj@testhost:', '@vdx_topic', 'search']);
    focusedIn('proj@testhost-2', ID.a, 'search');
    expect(runAi({ ...opts, path: root, focused: true, topic: '  search ' }, deps())).toBe(EXIT_OK);
    expect(text()).toContain('→ proj@testhost-2 is the focused session on «search» — attaching to it');
    expect(tmux.hasSession('proj@testhost-3')).toBe(false);
    // Another topic: a new focused session next to them.
    logs = [];
    expect(runAi({ ...opts, path: root, focused: true, topic: 'other' }, deps())).toBe(EXIT_OK);
    expect(text()).not.toContain('is the focused session on');
    expect(tmux.hasSession('proj@testhost-3')).toBe(true);
  });

  // A topic typed from memory is rarely the same letter for letter (the owner, 2026-11-14; DL #29).
  describe('--focused: a topic is a search among the focused sessions running', () => {
    it('words alike are rows, and the row picked is attached to — its topic stays its own', () => {
      focusedIn('proj@testhost', ID.a, 'письма в ящике vdx');
      answers = ['1'];
      expect(runAi({ ...opts, path: root, focused: true, topic: 'письмо echelon' }, deps())).toBe(EXIT_OK);
      expect(answers).toEqual([]);
      expect(text()).toMatch(
        /focused sessions on a topic like «письмо echelon»:\n {2}1 {2}proj@testhost .*«письма в ящике vdx» {3}alike: письма\n {2}n {2}a new focused session «письмо echelon»/,
      );
      expect(tmux.hasSession('proj@testhost-2')).toBe(false);
      expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost:', '#{@vdx_topic}'])?.trim()).toBe(
        'письма в ящике vdx',
      );
    });

    // echelon's HQ names a step in a paragraph (2026-11-15): the row keeps to one line.
    it('a long topic is cut on its row, with …', () => {
      const step = `Шаг 12а очереди кода — ${'подробности шага, '.repeat(12)}конец`;
      focusedIn('proj@testhost', ID.a, step);
      answers = ['n'];
      expect(runAi({ ...opts, path: root, focused: true, topic: 'очередь шагов' }, deps())).toBe(EXIT_OK);
      expect(text()).toMatch(
        / {2}1 {2}proj@testhost +🎯 «Шаг 12а очереди кода — подробности[^»]{0,40}…» {3}alike: очереди/,
      );
      expect(text()).not.toContain('конец»');
    });

    it('…Enter is n: a new focused session on the topic asked', () => {
      focusedIn('proj@testhost', ID.a, 'письма в ящике vdx');
      answers = [''];
      expect(runAi({ ...opts, path: root, focused: true, topic: 'письмо echelon' }, deps())).toBe(EXIT_OK);
      expect(tmux.hasSession('proj@testhost-2')).toBe(true);
      expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost-2:', '#{@vdx_topic}'])?.trim()).toBe(
        'письмо echelon',
      );
    });

    it('no topic: every focused session is a row, and text typed is the new one’s topic — asked once', () => {
      focusedIn('proj@testhost', ID.a, 'search');
      answers = ['docs for 0.58'];
      expect(runAi({ ...opts, path: root, focused: true }, deps())).toBe(EXIT_OK);
      expect(answers).toEqual([]);
      expect(text()).toContain('  1  proj@testhost');
      expect(text()).not.toContain('Topic of this focused session');
      expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost-2:', '#{@vdx_topic}'])?.trim()).toBe(
        'docs for 0.58',
      );
    });

    // The owner, 2026-11-17: «нормального интерфейса тоже не было» — the one list had a cursor, this one not.
    describe('with a picker (fzf on PATH): the same rows with a cursor', () => {
      const picking = (answer: (input: PickerInput) => PickerAnswer | null | 'failed') => {
        const seen: PickerInput[] = [];
        return { seen, d: { ...deps(), pick: (input: PickerInput) => (seen.push(input), answer(input)) } };
      };

      it('the cursor starts on the new one; the text typed is its topic; a row attaches', () => {
        focusedIn('proj@testhost', ID.a, 'search');
        const typed = picking((input) => ({ key: '', index: input.cursor, query: '  docs  for 0.60 ' }));
        expect(runAi({ ...opts, path: root, focused: true }, typed.d)).toBe(EXIT_OK);
        const shown = typed.seen[0]!;
        expect(shown.header).toEqual(['focused sessions of proj running:']);
        expect(shown.items.map((i) => i.text)).toEqual([
          expect.stringMatching(/^proj@testhost +🎯 «search»/),
          expect.stringMatching(/^n {2}a new focused session$/),
        ]);
        expect(shown.cursor).toBe(1);
        expect(shown.typing).toBe('text');
        expect(answers).toEqual([]);
        expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost-2:', '#{@vdx_topic}'])?.trim()).toBe(
          'docs for 0.60',
        );
        logs = [];
        const row = picking(() => ({ key: '', index: 0, query: '' }));
        expect(runAi({ ...opts, path: root, focused: true }, row.d)).toBe(EXIT_OK);
        expect(text()).toContain('→ proj@testhost: attaching to it');
        expect(tmux.hasSession('proj@testhost-3')).toBe(false);
      });

      it('a topic asked is in the input line; fzf that did not show — the plain question', () => {
        focusedIn('proj@testhost', ID.a, 'письма в ящике vdx');
        const failed = picking(() => 'failed');
        answers = [''];
        expect(runAi({ ...opts, path: root, focused: true, topic: 'письмо echelon' }, failed.d)).toBe(EXIT_OK);
        expect(failed.seen[0]!.query).toBe('письмо echelon');
        expect(text()).toContain('note: fzf did not show the list — the plain one instead');
        expect(answers).toEqual([]);
        expect(tmux.hasSession('proj@testhost-2')).toBe(true);
      });
    });

    // DL #30: the topic is what lists show and senders compare; what to do goes apart from it.
    it('--prompt is the new one’s first message, apart from its topic', () => {
      expect(
        runAi({ ...opts, path: root, focused: true, topic: 'step 12', prompt: 'do the step', dryRun: true }, deps()),
      ).toBe(EXIT_OK);
      expect(text()).toContain('topic:    «step 12» (from --focused)');
      expect(text()).toContain('first:    do the step');
      logs = [];
      expect(runAi({ ...opts, path: root, focused: true, topic: 'step 12', prompt: 'do the step' }, deps())).toBe(
        EXIT_OK,
      );
      const agent = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude')[0]!;
      expect(agent.proc.args).toBe(`/bin/sh ${claude()} do the step --base`);
      expect(tmux.tryRun(['display-message', '-p', '-t', agent.pane.paneId, '#{@vdx_topic}'])?.trim()).toBe('step 12');
    });

    it('--yes: no row is taken — a new one, as before', () => {
      focusedIn('proj@testhost', ID.a, 'письма в ящике vdx');
      answers = ['1'];
      expect(runAi({ ...opts, path: root, focused: true, topic: 'письма echelon', yes: true }, deps())).toBe(EXIT_OK);
      expect(answers).toEqual(['1']);
      expect(text()).toContain('Which one? [Enter: n]: Enter (--yes)');
      expect(tmux.hasSession('proj@testhost-2')).toBe(true);
    });

    // An HQ, 2026-11-30: `--focused … --detach` started a second session on the work of a live one. The topics had no
    // word in common, both edited one file, and a commit of one took the other's unfinished edits (Sidetrack #28).
    describe('focused sessions at work are named before a new one starts, and with nobody to ask nothing starts', () => {
      const agentless = 9_999_991;
      const unattended = (over: Partial<AiDeps> = {}): AiDeps => ({ ...deps(), interactive: false, ...over });
      const step = { ...opts, focused: true, topic: "check.py isn't fast", prompt: 'make it faster' };

      it('a live one on any topic: exit 4, its topic, and the same line with --beside; with it, started after the topics', () => {
        focusedIn('proj@testhost', ID.a, 'Тесты быстрее минуты');
        expect(runAi({ ...step, path: root }, unattended(), agentless)).toBe(EXIT_LAUNCH_FAILED);
        expect(text()).toMatch(
          /⚠ focused sessions of proj running now:\n {2}proj@testhost {2}💤 idle {2}🎯 «Тесты быстрее минуты»/,
        );
        expect(text()).toContain('✗ nothing started: two sessions on one work');
        expect(text()).toContain(
          `the same start with --beside: vdx ai ${shellQuote(root)} --focused ${shellQuote(step.topic)} ` +
            `--prompt 'make it faster' --detach --beside`,
        );
        expect(tmux.hasSession('proj@testhost-2')).toBe(false);

        logs = [];
        expect(runAi({ ...step, path: root, beside: true }, unattended(), agentless)).toBe(EXIT_OK);
        expect(tmux.hasSession('proj@testhost-2')).toBe(true);
        expect(text().indexOf('«Тесты быстрее минуты»')).toBeGreaterThan(-1);
        expect(text().indexOf('«Тесты быстрее минуты»')).toBeLessThan(text().indexOf('▶ proj@testhost-2'));
      });

      it('--no-input at a terminal stops the same; a terminal is told, and goes on', () => {
        focusedIn('proj@testhost', ID.a, 'Тесты быстрее минуты');
        expect(runAi({ ...step, path: root, noInput: true }, deps(), agentless)).toBe(EXIT_LAUNCH_FAILED);
        expect(tmux.hasSession('proj@testhost-2')).toBe(false);
        logs = [];
        expect(runAi({ ...step, path: root }, deps(), agentless)).toBe(EXIT_OK);
        expect(text()).toContain('«Тесты быстрее минуты»');
        expect(tmux.hasSession('proj@testhost-2')).toBe(true);
      });

      it('--dry-run says that the start would stop, and shows the plan', () => {
        focusedIn('proj@testhost', ID.a, 'Тесты быстрее минуты');
        expect(runAi({ ...step, path: root, dryRun: true }, unattended(), agentless)).toBe(EXIT_OK);
        expect(text()).toContain('the start stops here: two sessions on one work');
        expect(text()).toContain('--detach --beside');
        expect(text()).toContain("topic:    «check.py isn't fast»");
      });

      it('one that is finished is named and stops nothing; an empty one is the place for the new one', () => {
        const done = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work'), skillLine('vdm:wrap')]);
        fs.writeFileSync(path.join(base, `focused-${done.proc.pid}`), '');
        tmux.run(['set-option', '-t', '=proj@testhost:', '@vdx_topic', 'step 1']);
        expect(runAi({ ...step, path: root }, unattended(), agentless)).toBe(EXIT_OK);
        expect(text()).toContain('✅ finished  🎯 «step 1»');
        expect(tmux.hasSession('proj@testhost-2')).toBe(true);
      });

      it('one started a moment ago, with no word in it yet, is at work: two steps in a row', () => {
        const first = agentIn('proj@testhost', ID.a, [startedOn('testhost')]);
        fs.rmSync(path.join(cc(), 'projects', projectDirName(root), `${ID.a}.jsonl`));
        fs.writeFileSync(path.join(base, `focused-${first.proc.pid}`), '');
        tmux.run(['set-option', '-t', '=proj@testhost:', '@vdx_topic', 'step 1']);
        const session = path.join(cc(), 'sessions', `${first.proc.pid}.json`);
        const file = JSON.parse(fs.readFileSync(session, 'utf8')) as Record<string, unknown>;
        fs.writeFileSync(session, JSON.stringify({ ...file, startedAt: Date.now() }));
        expect(runAi({ ...step, path: root }, unattended(), agentless)).toBe(EXIT_LAUNCH_FAILED);
        expect(text()).toContain('🎯 «step 1»');
      });

      it('the session that starts the new one is not in its own way', () => {
        const own = focusedIn('proj@testhost', ID.a, 'Тесты быстрее минуты');
        const env = { ...deps().env, VDX_BY: 'agent', VDX_BY_SESSION: `proj@testhost ${own.pane.paneId} testhost` };
        expect(runAi({ ...step, path: root }, unattended({ env }), agentless)).toBe(EXIT_OK);
        expect(text()).not.toContain('Тесты быстрее минуты');
        expect(tmux.hasSession('proj@testhost-2')).toBe(true);
      });
    });

    // lft, 2026-11-17: the list showed the two focused sessions on m3, `n` was typed — and a question
    // about those very two followed. `n` in a list is already the choice (vdx-ai DL #29).
    describe('agents of the project on another machine', () => {
      const remoteHome = '/Users/remote';
      type There = {
        pid: number;
        session: string;
        id: string;
        focused: boolean;
        topic?: string;
        title?: string;
        hq?: boolean;
        mail?: boolean;
        by?: 'hq' | 'letter' | 'agent';
      };
      /** At a terminal here, m3 running `agents` in the project; the attach is only noted. */
      const withM3 = (agents: There[], label = 'm3') => {
        const env = path.join(base, 'env-m3.yaml');
        fs.writeFileSync(
          env,
          `agent: {command: ${claude()}, args: [--base], resume_args: [--continue]}\n` +
            `session: {multiplexer: tmux, name: "{project}@{host}", machines: [${label}]}\n`,
        );
        const cwd = path.join(remoteHome, path.relative(base, root));
        const d = deps();
        return {
          ...d,
          env: { ...d.env, VDX_ENVIRONMENT: env },
          tmux: new (class extends Tmux {
            override attach(): number {
              return 0;
            }
          })(socket),
          ssh: (_args: string[], capture: boolean) =>
            !capture
              ? { status: 0, stdout: '' }
              : {
                  status: 0,
                  stdout: JSON.stringify({
                    vdx: '0.58.0',
                    machine: label,
                    home: remoteHome,
                    sessions: agents.map((a, i) => ({
                      pid: a.pid,
                      conversation: a.id,
                      tmux: `${a.session}:@${i}.%${i}`,
                      status: 'idle',
                      cwd,
                    })),
                    agents: agents.map((a) => ({
                      machine: label,
                      session: a.session,
                      pid: a.pid,
                      conversation: a.id,
                      status: 'idle',
                      activeAt: Date.now(),
                      draft: 0,
                      focused: a.focused,
                      topic: a.topic ?? null,
                      mail: a.mail ?? false,
                      hq: a.hq ?? false,
                      by: a.by ?? null,
                      openAt: [],
                      title: a.title ?? null,
                      empty: false,
                      finished: false,
                    })),
                    typed: [],
                    transcripts: [],
                  }),
                },
        };
      };
      // The run's own pid outside the process tree: under a live Claude Code (`claude`, as this profile names
      // the agent) a topic would read as a change of that session's topic.
      const NO_AGENT = 9_999_991;
      const ask = (d: AiDeps, questions: string[]): AiDeps => ({
        ...d,
        ask: (q) => (questions.push(q), answers.shift() ?? null),
      });

      it("with nobody to ask, the other machine's focused session stops the start too; a plain one there does not", () => {
        const step = { ...opts, path: root, focused: true, topic: 'step 2' };
        const there = withM3(
          [
            { pid: 20001, session: 'proj@mac2', id: ID.c, focused: true, topic: 'Нидерланды', title: 'Сверка цен' },
            { pid: 20002, session: 'proj@mac2-2', id: ID.d, focused: false, title: 'Сезон скидок' },
          ],
          'mac2',
        );
        expect(runAi(step, { ...there, interactive: false }, NO_AGENT)).toBe(EXIT_LAUNCH_FAILED);
        expect(text()).toContain('  proj@mac2  💤 idle  🎯 «Нидерланды» — Сверка цен');
        expect(text()).not.toContain('Сезон скидок');
        expect(tmux.hasSession('proj@testhost')).toBe(false);
      });

      it('a machine that does not answer, and what one could not read, are notes before the start', () => {
        const step = { ...opts, path: root, focused: true, topic: 'step 2' };
        const other = withM3([], 'mac2');
        const silent = { ...other, interactive: false, ssh: () => ({ status: 255, stdout: '' }) };
        expect(runAi(step, silent, NO_AGENT)).toBe(EXIT_OK);
        const note = 'note: mac2 does not answer over ssh: a focused session of proj there would not be seen here';
        expect(text()).toContain(note);
        expect(text().indexOf(note)).toBeLessThan(text().indexOf('▶ proj@testhost'));
        logs = [];
        const partly: AiDeps = {
          ...other,
          interactive: false,
          ssh: (args, capture) => {
            const res = other.ssh(args, capture);
            return {
              ...res,
              stdout: res.stdout.replace('"typed":', '"notRead":["tmux does not answer (x)"],"typed":'),
            };
          },
        };
        expect(runAi({ ...step, topic: 'step 3', beside: true }, partly, NO_AGENT)).toBe(EXIT_OK);
        expect(text()).toContain('note: mac2: tmux does not answer (x)');
      });

      it('the focused list showed them, and n is the yes: a new one here, not asked again', () => {
        const questions: string[] = [];
        const d = ask(
          withM3([
            { pid: 20001, session: 'proj@m3', id: ID.c, focused: true, topic: 'Нидерланды' },
            { pid: 20002, session: 'proj@m3-2', id: ID.d, focused: true, topic: 'Сезон скидок' },
          ]),
          questions,
        );
        answers = ['n'];
        expect(runAi({ ...opts, path: root, focused: true, detach: false }, d)).toBe(EXIT_OK);
        expect(text()).toMatch(/ {2}1 {2}proj@m3 +🎯 «Нидерланды»/);
        expect(questions).toEqual(['Which one, or the new one’s topic? [Enter: n]: ']);
        expect(text()).not.toContain('an agent of this project is running on m3');
        expect(tmux.hasSession('proj@testhost')).toBe(true);
      });

      it('…and a plain session the list did not show is not asked about either: nothing says it is the same work', () => {
        const questions: string[] = [];
        const d = ask(
          withM3([
            { pid: 20001, session: 'proj@m3', id: ID.c, focused: true, topic: 'Нидерланды' },
            { pid: 20002, session: 'proj@m3-2', id: ID.d, focused: false, title: 'Сезон скидок' },
          ]),
          questions,
        );
        answers = ['n'];
        expect(runAi({ ...opts, path: root, focused: true, detach: false }, d)).toBe(EXIT_OK);
        expect(questions).toEqual(['Which one, or the new one’s topic? [Enter: n]: ']);
        expect(tmux.hasSession('proj@testhost')).toBe(true);
      });

      // lft, 2026-12-03: the HQ session on m3 handed the person a line for a focused session on lft, and the
      // start asked about that very HQ session (vdx-ai-predictable DL #33).
      it('a topic, and only the HQ and intercom sessions or other work there: started, nothing asked', () => {
        const questions: string[] = [];
        const d = ask(
          withM3([
            { pid: 20001, session: 'proj@m3-hq', id: ID.c, focused: false, hq: true, title: 'выгрузка карт' },
            { pid: 20002, session: 'proj@m3-mail', id: ID.d, focused: false, mail: true, title: 'выгрузка карт' },
            { pid: 20003, session: 'proj@m3', id: ID.b, focused: false, title: 'Сезон скидок' },
          ]),
          questions,
        );
        expect(runAi({ ...opts, path: root, focused: true, topic: 'выгрузка карт', detach: false }, d, NO_AGENT)).toBe(
          EXIT_OK,
        );
        expect(questions).toEqual([]);
        expect(text()).not.toContain('an agent of this project');
        expect(tmux.hasSession('proj@testhost')).toBe(true);
      });

      it('a topic like the title of a plain session there: asked, and the line says what is alike', () => {
        const questions: string[] = [];
        const d = ask(
          withM3([{ pid: 20003, session: 'proj@m3', id: ID.b, focused: false, title: 'Выгрузка счетов' }]),
          questions,
        );
        answers = [''];
        expect(runAi({ ...opts, path: root, focused: true, topic: 'выгрузка карт', detach: false }, d, NO_AGENT)).toBe(
          EXIT_LAUNCH_FAILED,
        );
        expect(questions).toEqual(['Start a new conversation here, on testhost, anyway? [y/N]: ']);
        expect(text()).toContain(
          'an agent of this project is running on m3 now (proj@m3, idle), on «Выгрузка счетов» (alike: выгрузка)',
        );
        expect(tmux.hasSession('proj@testhost')).toBe(false);
      });

      // infra-hq `focused-start-agent-step-same-tree` (17.12): a step of an HQ's queue ran on m3, the person started a
      // focused session in the same tree on lft on another topic, and nothing was said.
      it('a step an agent runs there, on any topic: asked, and the line says why', () => {
        const questions: string[] = [];
        const d = ask(
          withM3([
            { pid: 20004, session: 'proj@m3-2', id: ID.b, focused: true, topic: 'Шаг 1 очереди', by: 'hq' },
            { pid: 20005, session: 'proj@m3-mail', id: ID.d, focused: false, mail: true, by: 'letter' },
          ]),
          questions,
        );
        answers = [''];
        expect(runAi({ ...opts, path: root, focused: true, topic: 'выгрузка карт', detach: false }, d, NO_AGENT)).toBe(
          EXIT_LAUNCH_FAILED,
        );
        expect(questions).toEqual(['Start a new conversation here, on testhost, anyway? [y/N]: ']);
        expect(text()).toContain(
          'an agent of this project is running on m3 now (proj@m3-2, idle), a step an agent started — «Шаг 1 очереди»; ' +
            '.git goes between the machines by Syncthing',
        );
        expect(text()).not.toContain('proj@m3-mail');
        expect(tmux.hasSession('proj@testhost')).toBe(false);
      });

      it('--new: neither the HQ session there nor a plain one is asked about', () => {
        const questions: string[] = [];
        const d = ask(
          withM3([
            { pid: 20001, session: 'proj@m3-hq', id: ID.c, focused: false, hq: true },
            { pid: 20003, session: 'proj@m3', id: ID.b, focused: false, title: 'Сезон скидок' },
          ]),
          questions,
        );
        expect(runAi({ ...opts, path: root, fresh: true, detach: false }, d)).toBe(EXIT_OK);
        expect(questions).toEqual([]);
        expect(text()).not.toContain('an agent of this project');
        expect(tmux.hasSession('proj@testhost')).toBe(true);
      });

      // Questions by a flag, as Linux tools have them (vdx-ai DL #29): --yes answers.
      it('--yes answers the question about alike work there itself — the person is not asked — and says so', () => {
        const questions: string[] = [];
        const d = ask(
          withM3([{ pid: 20003, session: 'proj@m3', id: ID.b, focused: false, title: 'Выгрузка счетов' }]),
          questions,
        );
        expect(
          runAi({ ...opts, path: root, focused: true, topic: 'выгрузка карт', detach: false, yes: true }, d, NO_AGENT),
        ).toBe(EXIT_OK);
        expect(questions).toEqual([]);
        expect(text()).toContain('Start a new conversation here, on testhost, anyway? [y/N]: y (--yes)');
        expect(tmux.hasSession('proj@testhost')).toBe(true);
      });
    });
  });

  // t23b-program, 2026-11-08: `! vdx ai --restart` typed in one session restarted the newest of three.
  describe('--restart from inside a session', () => {
    const three = () => [
      agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('one')]),
      agentIn('proj@testhost-2', ID.b, [startedOn('testhost'), userLine('two')]),
      agentIn('proj@testhost-3', ID.c, [startedOn('testhost'), userLine('three')]),
    ];
    /** This vdx as a process under the agent of `agentPid`: what `!` at its prompt runs. */
    const inside = (agentPid: number) => () => [
      ...listProcesses(),
      { pid: 9_999_991, ppid: agentPid, args: 'node vdx ai --restart' },
    ];
    const pids = () =>
      findAgentPanes(tmux.panes(), listProcesses(), root, 'claude')
        .map((a) => `${a.pane.session} ${a.proc.pid}`)
        .sort();

    it('is about that session: it goes on apart from its pane, and the restart handed on restarts that pane', () => {
      const middle = three()[1]!;
      const before = pids();
      const handed: { args: string[]; pane: string | undefined; log: string }[] = [];
      const d: AiDeps = {
        ...deps(),
        interactive: false,
        processes: inside(middle.proc.pid),
        handOff: (args, env, log) => (handed.push({ args, pane: env['VDX_AI_RESTART_PANE'], log }), 4242),
      };
      expect(runAi({ ...opts, path: root, restart: true, detach: false }, d, 9_999_991)).toBe(EXIT_OK);
      const logFile = path.join(base, '.cache', 'vdx', 'restart', 'proj@testhost-2.log');
      expect(handed).toEqual([{ args: ['ai', root, '--restart', '--detach'], pane: middle.pane.paneId, log: logFile }]);
      expect(text()).toContain(`↻ proj@testhost-2 ${middle.pane.paneId}: this is the session vdx runs in`);
      expect(text()).toContain(`(pid 4242) and stops now; what that says: ${logFile}`);
      expect(pids()).toEqual(before);

      // The restart handed on: that pane, in its conversation; the others as they were.
      logs = [];
      const env = { ...deps().env, VDX_AI_RESTART_PANE: middle.pane.paneId };
      expect(runAi({ ...opts, path: root, restart: true }, { ...deps(), interactive: false, env })).toBe(EXIT_OK);
      expect(text()).toContain(`↻ proj@testhost-2 ${middle.pane.paneId}: restarting — `);
      expect(text()).toContain(`--resume ${ID.b}`);
      const after = pids();
      const others = (l: string[]) => l.filter((x) => !x.startsWith('proj@testhost-2 '));
      expect(others(after)).toEqual(others(before));
      expect(after).not.toEqual(before);
    }, 30_000);

    it('with no session of its own and nobody to ask: no guess — the line for each', () => {
      three();
      const before = pids();
      expect(runAi({ ...opts, path: root, restart: true }, { ...deps(), interactive: false })).toBe(EXIT_USAGE);
      expect(text()).toContain('3 agents of this project run here, and nobody to ask which — nothing restarted');
      for (const id of [ID.a, ID.b, ID.c])
        expect(text()).toContain(`vdx ai --restart ${shellQuote(root)} --conversation ${id}`);
      expect(pids()).toEqual(before);
    }, 30_000);

    it('a focused one: a plain --restart would make it plain — nothing restarted, the lines that keep it', () => {
      const pane = focusedIn('proj@testhost', ID.a, 'search');
      const d = { ...deps(), interactive: false, processes: inside(pane.proc.pid) };
      expect(runAi({ ...opts, path: root, restart: true }, d, 9_999_991)).toBe(EXIT_USAGE);
      expect(text()).toContain(`focused, in this conversation: vdx ai --focused --restart ${shellQuote(root)}`);
      expect(text()).toContain(`focused, in a new conversation: vdx ai --focused --new --restart ${shellQuote(root)}`);
      expect(pids()).toEqual([`proj@testhost ${pane.proc.pid}`]);
    }, 30_000);

    // obsidianvault, 2026-11-15: a restart for a profile's flag brought the focused session back with its
    // topic and an empty conversation. «Ты должен был автоматом продолжить тему» (the owner, there).
    it('--focused --restart keeps the conversation the focused agent is in, and its topic; --new starts a new one', () => {
      const pane = focusedIn('proj@testhost', ID.a, 'Сезон скидок');
      const args = () => findAgentPanes(tmux.panes(), listProcesses(), root, 'claude').map((a) => a.proc.args);
      expect(runAi({ ...opts, path: root, focused: true, restart: true }, deps())).toBe(EXIT_OK);
      expect(text()).toContain(`the agent is in conversation ${ID.a.slice(0, 8)} — resuming it`);
      expect(args()).toEqual([`/bin/sh ${claude()} --base --resume ${ID.a}`]);
      expect(tmux.tryRun(['display-message', '-p', '-t', pane.pane.paneId, '#{@vdx_topic}'])?.trim()).toBe(
        'Сезон скидок',
      );
      logs = [];
      expect(runAi({ ...opts, path: root, focused: true, restart: true, fresh: true }, deps())).toBe(EXIT_OK);
      expect(args()).toEqual([`/bin/sh ${claude()} --base`]);
    }, 30_000);
  });

  /** A start from another machine (`vdx ai@testhost` from lft): what seat each attach marks its terminal with. */
  const fromLft = () => {
    const seats: Record<string, string | undefined> = {};
    const d = deps();
    const t = Object.create(tmux) as typeof tmux;
    t.attach = (session: string, _inside: boolean, env?: NodeJS.ProcessEnv) => {
      seats[session] = env?.['VDX_AI_SEAT'];
      return 0;
    };
    // A new environment for every start, as every vdx process has: a start drops VDX_AI_FROM from it.
    return { seats, deps: () => ({ ...d, tmux: t, env: { ...d.env, VDX_AI_FROM: 'lft' } }) };
  };

  it('a terminal from another machine attached to an agent is marked with that seat — a focused one too (2026-11-05)', () => {
    focusedIn('proj@testhost', ID.a, 'search');
    agentIn('proj@testhost-2', ID.b, [startedOn('testhost'), userLine('other')]);
    const from = fromLft();
    expect(runAi({ ...opts, detach: false, path: root, conversation: ID.a }, from.deps())).toBe(EXIT_OK);
    expect(runAi({ ...opts, detach: false, path: root, conversation: ID.b }, from.deps())).toBe(EXIT_OK);
    expect(from.seats).toEqual({ 'proj@testhost': 'lft', 'proj@testhost-2': 'lft' });
  });

  it('…and the start that goes on after `r` brought back what tmux took down', () => {
    const pane = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    hook(pane, ID.a);
    killServer(tmux);
    const from = fromLft();
    answers = [''];
    expect(runAi({ ...opts, detach: false, path: root }, from.deps())).toBe(EXIT_OK);
    expect(text()).toContain('✓ 1 back');
    expect(from.seats).toEqual({ 'proj@testhost': 'lft' });
  }, 30_000);

  it('…--focused restarts it focused, with the new topic', () => {
    agentIn('proj@testhost', ID.a, [slashLine('clear'), startedOn('testhost')]);
    expect(runAi({ ...opts, path: root, focused: true, topic: 'search' }, deps())).toBe(EXIT_OK);
    expect(text()).toContain('♻ proj@testhost');
    expect(tmux.hasSession('proj@testhost-2')).toBe(false);
    expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost:', '#{@vdx_topic}'])?.trim()).toBe('search');
    const now = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    expect(now).toHaveLength(1);
    expect(fs.existsSync(path.join(base, `focused-${now[0]!.proc.pid}`))).toBe(true);
  });

  it('…but not one with work in it: --new starts next to it', () => {
    agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    expect(runAi({ ...opts, path: root, fresh: true }, deps())).toBe(EXIT_OK);
    expect(text()).not.toContain('♻');
    expect(tmux.hasSession('proj@testhost-2')).toBe(true);
  });

  /** The vdx plugin's SessionStart hook in the agent's pane: `vdx ai --check` below the agent. */
  const hook = (pane: ReturnType<typeof agentIn>, id: string, env: NodeJS.ProcessEnv = {}, asked = root) => {
    const self = 999_999;
    const d = deps();
    runAiCheck(
      asked,
      {
        ...d,
        env: { ...d.env, ...env },
        out: () => {},
        processes: () => [...listProcesses(), { pid: self, ppid: pane.proc.pid, args: 'vdx ai --check' }],
        lag: () => null,
      },
      self,
      id,
    );
  };
  const records = () => {
    const dir = socketDir({}, base, socket);
    return fs.existsSync(dir) ? fs.readdirSync(dir).flatMap((s) => fs.readdirSync(path.join(dir, s))) : [];
  };

  /** `@vdx_state` of a tmux session, as the cmux sidebar reads it; '' — unset. */
  const stateOf = (session: string) =>
    tmux.tryRun(['show-options', '-qv', '-t', `=${session}:`, STATE_OPTION])?.trim() ?? '';
  /** The hook's environment in the agent's pane: tmux names the pane. */
  const inPane = (pane: ReturnType<typeof agentIn>) => ({ TMUX: `${base}/tmux,1,0`, TMUX_PANE: pane.pane.paneId });

  it('--check asked by hand about another folder leaves the record of the pane with its own project (Sidetrack #36)', () => {
    const pane = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    fs.mkdirSync(path.join(cc(), 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(cc(), 'sessions', `${pane.proc.pid}.json`),
      JSON.stringify({ sessionId: ID.a, cwd: root }),
    );
    const project = () => {
      const dir = path.join(socketDir({}, base, socket), fs.readdirSync(socketDir({}, base, socket))[0]!);
      return (JSON.parse(fs.readFileSync(path.join(dir, records()[0]!), 'utf8')) as { project: string }).project;
    };
    hook(pane, ID.a, inPane(pane));
    expect(project()).toBe(root);
    const other = path.join(base, 'other-folder');
    fs.mkdirSync(other);
    hook(pane, ID.a, inPane(pane), other);
    expect(project()).toBe(root);
    // A folder of the project is the project's.
    fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
    fs.writeFileSync(
      path.join(cc(), 'sessions', `${pane.proc.pid}.json`),
      JSON.stringify({ sessionId: ID.b, cwd: path.join(root, 'sub') }),
    );
    hook(pane, ID.b, inPane(pane));
    expect(records()).toHaveLength(1);
    expect(project()).toBe(root);
  });

  // A live probe on lft, 2026-12-24: a `claude` started from an agent's shell wrote its own conversation, mode and
  // folder over the record of the pane (restore-after-any-crash Sidetrack #7).
  it('a claude started from the agent of the pane leaves its record, state and start marks alone; it is told whose they are', () => {
    const pane = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    const id = pane.pane.paneId;
    tmux.run(['set-option', '-p', '-t', id, '@vdx_by', 'agent']);
    hook(pane, ID.a, inPane(pane));
    const file = () => {
      const dir = path.join(socketDir({}, base, socket), fs.readdirSync(socketDir({}, base, socket))[0]!);
      return fs.readFileSync(path.join(dir, records()[0]!), 'utf8');
    };
    const before = file();
    expect(before).toContain(ID.a);
    // The guest: its conversation is wrapped, and its environment is the outer one's.
    writeConversation(cc(), root, ID.b, [startedOn('testhost'), userLine('x'), skillLine('vdm:wrap')], 0);
    const d = deps();
    const said: string[] = [];
    const guest = {
      ...d,
      env: { ...d.env, ...inPane(pane), VDX_FOCUSED: '1' },
      out: (t: string) => said.push(t),
      processes: () => [
        ...listProcesses(),
        { pid: 999_990, ppid: pane.proc.pid, args: '/bin/zsh -c eval claude -p hi' },
        { pid: 999_991, ppid: 999_990, args: 'claude -p hi' },
        { pid: 999_992, ppid: 999_991, args: 'vdx ai --check' },
      ],
      lag: () => null,
    };
    const code = runAiCheck(root, guest, 999_992, ID.b);
    expect(file()).toBe(before);
    expect(stateOf('proj@testhost')).toBe('');
    expect(code).toBe(EXIT_OK);
    expect(said.join('')).toContain(`runs inside another agent's session (pid ${pane.proc.pid})`);
    expect(said.join('')).not.toMatch(/@vdx_by|the topic of this focused session|this session is focused/);
    expect(runAiState(root, guest, 999_992, ID.b)).toBe(EXIT_OK);
    expect(stateOf('proj@testhost')).toBe('');
  });

  it('…a script claude that runs the agent as its child is one agent: its record is written', () => {
    const pane = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    const d = deps();
    const wrapped = {
      ...d,
      env: { ...d.env, ...inPane(pane) },
      out: () => {},
      processes: () => [
        ...listProcesses(),
        { pid: 999_991, ppid: pane.proc.pid, args: '/opt/claude --base' },
        { pid: 999_992, ppid: 999_991, args: 'vdx ai --check' },
      ],
      lag: () => null,
    };
    runAiCheck(root, wrapped, 999_992, ID.a);
    expect(records()).toEqual([`${pane.pane.paneId.slice(1)}.json`]);
  });

  it('--done marks a focused session finished and closes nothing; any other session is refused', () => {
    const pane = agentIn('proj@testhost', ID.a, [
      startedOn('testhost'),
      hookLine(topicLine('step 5')),
      userLine('work'),
    ]);
    const d = deps();
    const inside = (focused: boolean) => ({
      ...d,
      env: { ...d.env, ...inPane(pane) },
      agentFocused: () => focused,
      processes: () => [...listProcesses(), { pid: 999_992, ppid: pane.proc.pid, args: 'vdx ai --done' }],
    });
    expect(runAiDone(root, inside(false), 999_992)).toBe(EXIT_USAGE);
    expect(text()).toContain('not a focused session');
    logs = [];
    expect(runAiDone(root, inside(true), 999_992)).toBe(EXIT_OK);
    expect(text()).toContain('is marked finished and stays open');
    expect(tmux.hasSession('proj@testhost')).toBe(true);
    // The call is in the transcript: the turn's end shows it, and the owner closing the tab leaves it finished.
    const call = bashCallLine(`vdx ai '${root}' --done`);
    writeConversation(
      cc(),
      root,
      ID.a,
      [startedOn('testhost'), hookLine(topicLine('step 5')), userLine('work'), call],
      0,
    );
    expect(runAiState(root, inside(true), 999_992, ID.a)).toBe(EXIT_OK);
    expect(stateOf('proj@testhost')).toBe('finished');
    tmux.run(['kill-session', '-t', '=proj@testhost']);
    logs = [];
    expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
    expect(text()).toMatch(/✅ finished +🎯 +step 5/);
    expect(text()).toContain(`finished — new work on its topic: vdx ai ${shellQuote(root)} --focused 'step 5'`);
    expect(text()).not.toContain(`--conversation ${ID.a}`);
  });

  it('@vdx_state for the cmux sidebar: SessionStart sets empty or finished from the transcript, unsets it for work (Sidetrack #4)', () => {
    const empty = agentIn('proj@testhost', ID.a, [slashLine('clear'), startedOn('testhost')]);
    const wrapped = agentIn('proj@testhost-2', ID.b, [
      startedOn('testhost'),
      userLine('work'),
      skillLine('vdm:wrap'),
      // A `!` line after the wrap — the commit it handed over — does not undo it, as in the list.
      bashLine('sh /tmp/c.sh'),
    ]);
    const working = agentIn('proj@testhost-3', ID.c, [startedOn('testhost'), userLine('work')]);
    tmux.run(['set-option', '-t', '=proj@testhost-3:', STATE_OPTION, 'finished']);
    hook(empty, ID.a, inPane(empty));
    hook(wrapped, ID.b, inPane(wrapped));
    hook(working, ID.c, inPane(working));
    expect(['proj@testhost', 'proj@testhost-2', 'proj@testhost-3'].map(stateOf)).toEqual(['empty', 'finished', '']);
    // The list says the same words of them.
    expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
    expect(text()).toMatch(/proj@testhost +🆕 empty/);
    expect(text()).toMatch(/proj@testhost-2 +✅ finished/);
  });

  it('…outside tmux the hook sets nothing', () => {
    const empty = agentIn('proj@testhost', ID.a, [slashLine('clear'), startedOn('testhost')]);
    hook(empty, ID.a);
    expect(stateOf('proj@testhost')).toBe('');
  });

  it('--state, from the Stop hook: the same from the transcript, the live conversation when none is named; prints nothing', () => {
    const pane = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    const self = 999_998;
    const d = deps();
    const state = (env: NodeJS.ProcessEnv, id?: string) =>
      runAiState(
        root,
        {
          ...d,
          env: { ...d.env, ...env },
          processes: () => [...listProcesses(), { pid: self, ppid: pane.proc.pid, args: 'vdx ai --state' }],
        },
        self,
        id,
      );
    tmux.run(['set-option', '-t', '=proj@testhost:', STATE_OPTION, 'empty']);
    expect(state(inPane(pane), ID.a)).toBe(EXIT_OK);
    expect(stateOf('proj@testhost')).toBe('');
    // The turn ran a wrap: its Stop names no conversation here, and the session file says which.
    writeConversation(cc(), root, ID.a, [startedOn('testhost'), userLine('work'), skillLine('vdm:wrap')], 0);
    expect(state(inPane(pane))).toBe(EXIT_OK);
    expect(stateOf('proj@testhost')).toBe('finished');
    // Outside tmux nothing changes — a pane id left in the environment without TMUX is not a pane.
    writeConversation(cc(), root, ID.a, [startedOn('testhost'), userLine('work')], 0);
    expect(state({ TMUX: '', TMUX_PANE: '' }, ID.a)).toBe(EXIT_OK);
    expect(state({ TMUX: '', TMUX_PANE: pane.pane.paneId }, ID.a)).toBe(EXIT_OK);
    expect(stateOf('proj@testhost')).toBe('finished');
    expect(text()).toBe('');
  });

  it('tmux fell: the list opens with what it took down, Enter brings it back, and the start goes on (P6)', () => {
    const pane = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    hook(pane, ID.a);
    expect(records()).toEqual([`${pane.pane.paneId.slice(1)}.json`]);
    killServer(tmux);
    answers = [''];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(text()).toContain('⚠ no tmux server runs here — before that 1 agent of proj ran:\n     proj@testhost\n');
    expect(text()).not.toContain('vdx ai --restore brings back');
    expect(text()).toContain('Enter → r · r bring back the agent tmux took down');
    expect(text()).toContain(`▶ proj@testhost: conversation ${ID.a.slice(0, 8)}`);
    expect(text()).toContain('✓ 1 back');
    // The start goes on from what runs now: the one agent of the project, shown by no terminal.
    expect(text()).toContain('the only agent of proj runs here (proj@testhost)');
    const now = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    expect(now.map((a) => [a.pane.session, a.proc.args])).toEqual([
      ['proj@testhost', `/bin/sh ${claude()} --base --resume ${ID.a}`],
    ]);
    // The old server's record is gone; the start that went on recorded the agent under the new one.
    expect(records()).toEqual([`${now[0]!.pane.paneId.slice(1)}.json`]);
  }, 30_000);

  it('a profile that does not read: nothing is brought back without its flags, and the record waits (DL #38)', () => {
    agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(records()).toHaveLength(1);
    killServer(tmux);
    logs = [];
    const link = path.join(base, 'gone-env.yaml');
    fs.symlinkSync(path.join(base, 'disk', 'env.yaml'), link);
    const unplugged = { ...deps(), onPath: (bin: string) => bin === 'claude' };
    unplugged.env = { ...unplugged.env, VDX_ENVIRONMENT: link };
    expect(runAiRestore(false, unplugged)).not.toBe(EXIT_OK);
    expect(text()).toContain(`✗ proj@testhost: cannot read profile ${link}`);
    expect(text()).toContain('not brought back; its record stays for the next restore');
    expect(tmux.panes()).toEqual([]);
    expect(records()).toHaveLength(1);
    expect(runAiRestore(false, deps())).toBe(EXIT_OK);
    expect(tmux.panes().map((p) => p.session)).toEqual(['proj@testhost']);
  }, 30_000);

  it('an agent the hook never recorded: the next vdx ai records it, and a restore brings it back (DL #12)', () => {
    agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    tmux.run(['set-option', '-t', '=proj@testhost:', '@vdx_topic', 'search']);
    expect(records()).toEqual([]);
    // --list and --dry-run write nothing.
    expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
    expect(records()).toEqual([]);
    expect(runAi({ ...opts, path: root }, { ...deps(), agentFocused: () => true })).toBe(EXIT_OK);
    expect(records()).toHaveLength(1);
    killServer(tmux);
    logs = [];
    expect(runAiRestore(false, deps())).toBe(EXIT_OK);
    expect(text()).toContain(`▶ proj@testhost: conversation ${ID.a.slice(0, 8)}, focused «search»`);
    expect(findAgentPanes(tmux.panes(), listProcesses(), root, 'claude').map((a) => a.proc.args)).toEqual([
      `/bin/sh ${claude()} --base --resume ${ID.a}`,
    ]);
  }, 30_000);

  // The owner, 2026-11-11: `vdx ai@lft --new` from m3 printed «tmux here», a whole paragraph of a topic and
  // `vdx ai --restore`, which on m3 brings back m3's (vdx-ai-predictable Sidetrack #10).
  it('a start past the list says what tmux took down from where the person sits, as the list names agents', () => {
    const topic =
      'Кристалл outgoing-vs-unread, Sidetrack #7 по DL #17: новая задача Jira и связь, переход без комментария';
    const a = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    tmux.run(['set-option', '-t', '=proj@testhost:', '@vdx_topic', topic]);
    hook(a, ID.a, { VDX_FOCUSED: '1' });
    hook(agentIn('proj@testhost-2', ID.b, [startedOn('testhost'), userLine('more')]), ID.b);
    killServer(tmux);
    const d = deps();
    expect(
      runAi({ ...opts, path: root, fresh: true, dryRun: true }, { ...d, env: { ...d.env, VDX_AI_FROM: 'm3' } }),
    ).toBe(EXIT_OK);
    expect(text()).toContain(
      '⚠ no tmux server runs on testhost — before that 2 agents of proj ran:\n' +
        `     proj@testhost  🎯 focused «${topic.slice(0, 50)}»\n     proj@testhost-2\n` +
        '  ssh testhost vdx ai --restore brings back both — each in its tmux session',
    );
  }, 30_000);

  it('--restore: every project, focused with its topic, an empty one as a place; one continued elsewhere left out', () => {
    const a = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    tmux.run(['set-option', '-t', '=proj@testhost:', '@vdx_topic', 'search']);
    hook(a, ID.a, { VDX_FOCUSED: '1' });
    hook(agentIn('proj@testhost-2', ID.b, [slashLine('clear'), startedOn('testhost')]), ID.b);
    hook(agentIn('proj@testhost-3', ID.c, [startedOn('testhost'), userLine('x'), startedOn('lft')]), ID.c);
    const other = path.join(base, 'other');
    fs.mkdirSync(other, { recursive: true });
    const server = currentServer(tmux)!;
    writeRecord({}, base, server, {
      session: 'other@testhost',
      pane: '%99',
      project: other,
      conversation: null,
      mode: 'plain',
      topic: null,
      pid: 1,
      written: Date.now(),
    });
    killServer(tmux);

    // The project's start says what tmux took down, of it and of the others, and how to bring all back.
    expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
    expect(text()).toMatch(
      /⚠ no tmux server runs here — before that 3 agents of proj ran, and 1 of other projects:\n+ {5}proj@testhost {2}🎯 focused «search»\n+ {5}proj@testhost-2 — empty, no work in it\n+ {5}proj@testhost-3\n/,
    );
    expect(text()).toContain('vdx ai --restore brings back all 4');

    logs = [];
    expect(runAiRestore(true, deps())).toBe(EXIT_OK);
    expect(text()).toContain('vdx ai --restore — 4 agents went down with the tmux server here; would start:');
    expect(text()).toContain(`  other@testhost: a new conversation — none to continue\n    ${claude()} --base\n`);
    expect(text()).toContain(
      `  proj@testhost: conversation ${ID.a.slice(0, 8)}, focused «search»\n    VDX_FOCUSED=1 ${claude()} --base --resume ${ID.a}\n`,
    );
    expect(text()).toContain(
      `  proj@testhost-2: a new conversation — nothing typed in ${ID.b.slice(0, 8)} since /clear`,
    );
    expect(text()).toContain(
      `· proj@testhost-3: not brought back — its conversation ${ID.c.slice(0, 8)} was continued on lft since`,
    );
    expect(tmux.panes()).toEqual([]);
    expect(records()).toHaveLength(4);

    logs = [];
    expect(runAiRestore(false, deps())).toBe(EXIT_OK);
    expect(text()).toContain('✓ 3 back (1 left out)');
    const sessions = tmux.panes().map((p) => p.session);
    expect(sessions.sort()).toEqual(['other@testhost', 'proj@testhost', 'proj@testhost-2']);
    const mine = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    const focusedNow = mine.find((x) => x.pane.session === 'proj@testhost')!;
    expect(focusedNow.proc.args).toContain(`--resume ${ID.a}`);
    expect(fs.existsSync(path.join(base, `focused-${focusedNow.proc.pid}`))).toBe(true);
    expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost:', '#{@vdx_topic}'])?.trim()).toBe('search');
    expect(mine.find((x) => x.pane.session === 'proj@testhost-2')!.proc.args).not.toContain('--resume');
    expect(records()).toEqual([]);

    logs = [];
    expect(runAiRestore(false, deps())).toBe(EXIT_OK);
    expect(text()).toContain('nothing to bring back');
  }, 60_000);

  // nas-info `projects-link-mount-race`, 2026-11-17: at login on lft `vdx ai --restore` can come before the
  // encrypted volume `Working`, where Claude Code's transcripts and some projects live; started then, Claude
  // Code writes no transcript, and a project there counted as gone lost its record for good.
  it('a volume not mounted at login: the restore waits for it; what has not come keeps its record', () => {
    const vol = path.join(base, 'Volumes');
    fs.mkdirSync(vol, { recursive: true });
    const vault = path.join(vol, 'Working', 'vault');
    hook(agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]), ID.a);
    writeRecord({}, base, currentServer(tmux)!, {
      session: 'vault@testhost',
      pane: '%98',
      project: vault,
      conversation: null,
      mode: 'plain',
      topic: null,
      pid: 1,
      written: Date.now(),
    });
    killServer(tmux);
    const stays = (sleep: () => void, env: Record<string, string> = {}): AiDeps => ({
      ...deps(),
      volumes: vol,
      sleep,
      env: { ...deps().env, ...env },
    });

    // Claude Code's transcripts lead nowhere: nothing starts, and every record stays.
    const cfg = path.join(base, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    fs.symlinkSync(path.join(vol, 'Locked', 'claude-projects'), path.join(cfg, 'projects'));
    const locked = { CLAUDE_CONFIG_DIR: cfg };
    expect(
      runAiRestore(
        false,
        stays(() => {}, locked),
      ),
    ).toBe(EXIT_LAUNCH_FAILED);
    // Named from the home directory: the test's home is `base`.
    expect(text()).toContain('⏳ ~/cfg/projects leads nowhere yet (');
    expect(text()).toContain(
      `✗ ~/cfg/projects leads nowhere after 600 s (${path.join(cfg, 'projects')} → ` +
        `${path.join(vol, 'Locked', 'claude-projects')}: ${path.join(vol, 'Locked')} is not mounted) — Claude Code ` +
        'would run without its transcripts; no agent started, their records stay',
    );
    expect(tmux.panes()).toEqual([]);
    expect(records()).toHaveLength(2);

    // The project's volume never comes: the other agent is back, the vault's record stays for the next restore.
    logs = [];
    expect(
      runAiRestore(
        false,
        stays(() => {}),
      ),
    ).toBe(EXIT_LAUNCH_FAILED);
    expect(text()).toContain(
      `✗ vault@testhost: ${vault} leads nowhere yet (${path.join(vol, 'Working')} is not mounted) — not brought back; ` +
        'its record stays for the next restore',
    );
    expect(text()).toContain('✗ 1 back (1 did not start)');
    expect(records()).toEqual(['98.json']); // the vault's: a record is named by its pane, %98

    // It comes while the restore waits: the vault's agent is back too.
    logs = [];
    expect(
      runAiRestore(
        false,
        stays(() => fs.mkdirSync(vault, { recursive: true })),
      ),
    ).toBe(EXIT_OK);
    expect(text()).toContain('✓ 1 back');
    expect(tmux.panes().map((p) => p.session)).toContain('vault@testhost');
    expect(records()).not.toContain('98.json');

    // A start, too, does not run Claude Code with its transcripts nowhere.
    logs = [];
    const start = { ...opts, path: root, fresh: true, detach: true };
    expect(
      runAi(
        start,
        stays(() => {}, locked),
      ),
    ).toBe(EXIT_LAUNCH_FAILED);
    expect(text()).toContain('— Claude Code would run without its transcripts; nothing started');
  }, 60_000);

  // The owner, 2026-11-12, in vdx on lft: «Я в проекте vdx нахожусь при чем тут echelon или ga-plugins?» — the
  // block with ⚠ stood first there, and both agents it named had no work in them (Sidetrack #15).
  it('agents of other projects only went down: one note under the list, with whether work was in them', () => {
    const work = agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
    hook(work, ID.a);
    hook(agentIn('proj@testhost-2', ID.b, [slashLine('clear'), startedOn('testhost')]), ID.b);
    hook(agentIn('proj@testhost-3', ID.c, [startedOn('testhost'), userLine('x'), skillLine('vdm:wrap')]), ID.c);
    killServer(tmux);
    const third = path.join(base, 'third');
    fs.mkdirSync(third, { recursive: true });
    const restore = 'vdx ai --restore brings back all 3, vdx ai --restore --forget drops them';
    expect(runAi({ ...opts, path: third, list: true }, deps())).toBe(EXIT_OK);
    expect(text()).not.toContain('⚠');
    expect(text()).toMatch(
      new RegExp(
        `nothing runs now\\n+ {2}note: no tmux server runs here; 3 agents of other projects \\(proj\\) went down with the last one, work in 1 of them — ${restore}\\n`.replace(
          'proj',
          path.basename(root),
        ),
      ),
    );
    // A start past the list says the same line, and no block.
    logs = [];
    expect(runAi({ ...opts, path: third, fresh: true, dryRun: true }, deps())).toBe(EXIT_OK);
    expect(text()).toContain(
      `note: no tmux server runs here; 3 agents of other projects (${path.basename(root)}) went down`,
    );
    expect(text()).not.toContain('⚠');
    // Their own project still opens with the block; each row says when no work was in it.
    logs = [];
    expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
    expect(text()).toMatch(
      /⚠ no tmux server runs here — before that 3 agents of proj ran:\n+ {5}proj@testhost\n+ {5}proj@testhost-2 — empty, no work in it\n+ {5}proj@testhost-3 — finished, no work in it\n+ {2}vdx ai --restore brings back all 3 — .*; --forget: drops them\n/,
    );
    expect(text()).not.toContain('note: no tmux server');
    // The one with work forgotten by hand: the note says no work was in any.
    const dir = socketDir({}, base, socket);
    for (const server of fs.readdirSync(dir))
      fs.rmSync(path.join(dir, server, `${work.pane.paneId.slice(1)}.json`), { force: true });
    logs = [];
    expect(runAi({ ...opts, path: third, list: true }, deps())).toBe(EXIT_OK);
    expect(text()).toContain(
      `2 agents of other projects (${path.basename(root)}) went down with the last one, no work in either — vdx ai --restore brings back both`,
    );
  }, 60_000);

  // The owner, 2026-11-17, after cmux restarted on lft and no tab went back: «не важно что случилось — cmux упал,
  // tmux упал, комп упал — один простой способ вернуть все назад» (restore-after-any-crash).
  describe('one restore for any fall: the cmux tabs that lost their sessions go back too', () => {
    const tabPanel = (surface: string, tty: string, tmuxSession: string | null = null): CmuxPanel => ({
      surface,
      workspace: 'WS-1',
      directory: root,
      title: `tab ${surface}`,
      tty,
      tmuxSession,
    });
    const snap = (panels: CmuxPanel[], startedAt: number | null = null): CmuxSnapshot => ({
      panels: new Map(panels.map((x) => [x.surface, x])),
      startedAt,
    });
    const noteTab = (surface: string, session: string, at = 1) => {
      fs.mkdirSync(tabRecordDir(base), { recursive: true });
      fs.writeFileSync(
        path.join(tabRecordDir(base), `${surface}.json`),
        JSON.stringify({ kind: 'here', surface, session, socket, at }),
      );
    };
    const noted = (surface: string) => fs.existsSync(path.join(tabRecordDir(base), `${surface}.json`));
    /** cmux here: its windows, what runs in front in each tab, and its command line — which sends the tab back. */
    const cmuxHere = (current: CmuxPanel[], before: CmuxPanel[] | null = null, startedAt: number | null = null) => {
      const front = new Map(current.map((x) => [x.tty!, ['-zsh']]));
      const calls: string[][] = [];
      return {
        calls,
        over: {
          tabsView: () => ({ current: snap(current), before: before && snap(before, startedAt), foreground: front }),
          cmux: (args: string[]) => {
            calls.push(args);
            const surface = args[args.indexOf('--surface') + 1];
            const tty = current.find((x) => x.surface === surface)?.tty;
            if (args[0] === 'send' && tty) front.set(tty, ['-zsh', 'node']);
            return { status: 0, out: 'OK' };
          },
          sleep: () => {},
        } satisfies Partial<AiDeps>,
      };
    };

    it('in a cmux tab: types `vdx ai --tab` into each tab at its shell whose session runs, and checks it took', () => {
      agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
      noteTab('SURF-A', 'proj@testhost');
      noteTab('SURF-B', 'proj@gone');
      noteTab('SURF-X', 'proj@testhost'); // its tab closed by hand, and not in cmux's windows before it started
      const c = cmuxHere([tabPanel('SURF-A', 'ttys901'), tabPanel('SURF-B', 'ttys902')], []);
      const d = { ...deps(), ...c.over, env: { ...deps().env, CMUX_SURFACE_ID: 'SURF-SELF' } };
      // --dry-run says it all and touches nothing.
      expect(runAiRestore(true, d)).toBe(EXIT_OK);
      expect(text()).toContain('↩ cmux tabs here: 1 tab to send back, 1 cannot go now\n');
      expect(text()).toContain('  ▶ proj@testhost: would type vdx ai --tab into its tab («tab SURF-A»)\n');
      expect(text()).toContain('  · proj@gone: not running — its tab waits for it\n');
      expect(text()).not.toContain('nothing to bring back');
      expect(c.calls).toEqual([]);
      expect(noted('SURF-X')).toBe(true);
      logs = [];
      expect(runAiRestore(false, d)).toBe(EXIT_OK);
      expect(c.calls).toEqual([
        ['send', '--workspace', 'WS-1', '--surface', 'SURF-A', '--', 'VDX_TAB_NOW=1 vdx ai --tab\\n'],
      ]);
      expect(text()).toContain('✓ 1 of 1 tab back in their sessions');
      expect(noted('SURF-X')).toBe(false);
      expect(noted('SURF-B')).toBe(true);
    });

    // lft, 2026-11-19: the tab of nas-info@lft stayed out of it — m3's `vdx ai@lft` showed the same session
    // (restore-after-any-crash DL #8).
    it('a session another machine shows is not shown here: its tab goes back; one a terminal here shows stays', () => {
      agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
      noteTab('SURF-A', 'proj@testhost');
      const c = cmuxHere([tabPanel('SURF-A', 'ttys901')], []);
      const viewedBy = (procs: ProcInfo[]) => {
        const t = Object.create(tmux) as typeof tmux;
        t.clients = () => [{ session: 'proj@testhost', pid: 7001 }];
        return {
          ...deps(),
          ...c.over,
          tmux: t,
          processes: () => procs,
          env: { ...deps().env, CMUX_SURFACE_ID: 'SURF-SELF' },
        };
      };
      const overSsh = [
        { pid: 7000, ppid: 1, args: 'sshd-session: vdm@ttys037' },
        { pid: 7001, ppid: 7000, args: 'tmux attach-session -t =proj@testhost' },
      ];
      expect(runAiRestore(true, viewedBy(overSsh))).toBe(EXIT_OK);
      expect(text()).toContain('  ▶ proj@testhost: would type vdx ai --tab into its tab («tab SURF-A»)\n');
      logs = [];
      const local = [
        { pid: 7000, ppid: 1, args: '-zsh' },
        { pid: 7001, ppid: 7000, args: 'tmux attach-session -t =proj@testhost' },
      ];
      expect(runAiRestore(true, viewedBy(local))).toBe(EXIT_OK);
      expect(text()).not.toContain('would type vdx ai --tab');
    });

    it('outside a cmux tab (tmux, the agent launchd starts): the tabs are named, and where to send them back from', () => {
      agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
      noteTab('SURF-A', 'proj@testhost');
      const c = cmuxHere([tabPanel('SURF-A', 'ttys901')]);
      expect(runAiRestore(false, { ...deps(), ...c.over })).toBe(EXIT_OK);
      expect(c.calls).toEqual([]);
      expect(text()).toContain('  ▶ proj@testhost: would type vdx ai --tab into its tab');
      expect(text()).toContain('run vdx ai --restore in a cmux tab outside tmux');
      expect(noted('SURF-A')).toBe(true);
    });

    it('a tab cmux lost: a new one opens on its record; --tab there takes that record for its own', () => {
      agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
      noteTab('SURF-G', 'proj@testhost', 500);
      const c = cmuxHere([], [tabPanel('SURF-G', 'ttys903')], 1000);
      const d = { ...deps(), ...c.over, env: { ...deps().env, CMUX_SURFACE_ID: 'SURF-SELF' } };
      // No terminal at the session in a test: the new tab did not take the attach, and that is said.
      expect(runAiRestore(false, d)).toBe(EXIT_LAUNCH_FAILED);
      expect(c.calls).toHaveLength(1);
      expect(c.calls[0]!.slice(0, 7)).toEqual([
        'new-workspace',
        '--cwd',
        root,
        '--name',
        'proj@testhost',
        '--env',
        'VDX_TAB_FROM=SURF-G',
      ]);
      expect(c.calls[0]![7]).toBe('--command');
      expect(c.calls[0]![8]).toMatch(/ ai --tab$/);
      expect(text()).toContain('proj@testhost: its tab did not take the attach');
      // The new tab's shell: VDX_TAB_FROM names the lost tab's record.
      const attached: string[] = [];
      const t = Object.create(tmux) as typeof tmux;
      t.attach = (name: string) => (attached.push(name), 0);
      const env = { ...deps().env, CMUX_SURFACE_ID: 'SURF-NEW', VDX_TAB_FROM: 'SURF-G' };
      expect(runAiTab('.', { ...deps(), tmux: t, env })).toBe(EXIT_OK);
      expect(attached).toEqual(['proj@testhost']);
      expect(noted('SURF-G')).toBe(false);
    });

    it('--tab typed by a restore does not wait for cmux, whose own line has run and missed', () => {
      agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
      noteTab('SURF-C', 'proj@testhost');
      const attached: string[] = [];
      const taken: number[] = [];
      const t = Object.create(tmux) as typeof tmux;
      t.attach = (name: string) => (attached.push(name), 0);
      const bound = { ...tabPanel('SURF-C', 'ttys904', 'proj@testhost'), resumes: true };
      const d = {
        ...deps(),
        tmux: t,
        tabsView: () => ({ current: snap([bound]), before: snap([bound], Date.now() - 5_000), foreground: new Map() }),
        takeCmuxLine: () => (taken.push(1), { taken: '', waitedMs: 5000 }),
        env: { ...deps().env, CMUX_SURFACE_ID: 'SURF-C' },
      };
      expect(runAiTab('.', d)).toBe(EXIT_OK);
      expect(taken).toHaveLength(1);
      expect(runAiTab('.', { ...d, env: { ...d.env, VDX_TAB_NOW: '1' } })).toBe(EXIT_OK);
      expect(taken).toHaveLength(1);
      expect(attached).toEqual(['proj@testhost', 'proj@testhost']);
    });

    it('after a reboot: a tab whose session is still coming back waits for it, and attaches', () => {
      hook(agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]), ID.a);
      killServer(tmux);
      noteTab('SURF-W', 'proj@testhost');
      const attached: string[] = [];
      const t = Object.create(tmux) as typeof tmux;
      t.attach = (name: string) => (attached.push(name), 0);
      const d = {
        ...deps(),
        tmux: t,
        env: { ...deps().env, CMUX_SURFACE_ID: 'SURF-W' },
        // The restore of whatever started tmux again brings it while the tab waits.
        sleep: () => void tmux.tryRun(['new-session', '-d', '-s', 'proj@testhost']),
      };
      expect(runAiTab('.', d)).toBe(EXIT_OK);
      expect(text()).toContain(
        '⏳ proj@testhost, which this tab showed, is coming back with the agents tmux took down',
      );
      expect(attached).toEqual(['proj@testhost']);
    });

    // lft, 2026-12-17 (nas-info `restore-silent-when-watcher-died`): cmux and the watcher gone, 12 tabs with them.
    it('the tabs a dead watcher held: it starts again in cmux, elsewhere the line; a session shown here is not one', () => {
      agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
      tmux.tryRun(['set-option', '-p', '-t', '=proj@testhost:', '@vdx_topic', '👑 HQ']);
      const stateFile = path.join(base, '.local', 'state', 'vdx', 'watch.json');
      const tab = (session: string) => ({ id: `W-${session}`, ref: 'workspace:9', key: `testhost\t${session}\t1` });
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const state = (pid: number, ...sessions: string[]) =>
        fs.writeFileSync(
          stateFile,
          JSON.stringify({ pid, started: 1, memory: { tabs: sessions.map(tab), unshown: {} } }),
        );
      const calls: string[][] = [];
      const cmux = (args: string[]) => (calls.push(args), { status: 0, out: 'OK workspace:70\n' });
      const inCmux = { ...deps(), cmux, env: { ...deps().env, CMUX_SURFACE_ID: 'SURF-SELF' } };
      const gone = '1 tab it held is gone while the sessions run: proj@testhost\n';
      state(2 ** 30, 'proj@testhost', 'ended@testhost');

      expect(runAiRestore(false, deps())).toBe(EXIT_OK);
      expect(text()).toContain(gone);
      expect(text()).toContain('run vdx ai --watch in a cmux tab outside tmux');
      expect(text()).not.toContain('nothing to bring back');
      expect(runAiRestore(true, inCmux)).toBe(EXIT_OK);
      expect(text()).toContain('▶ would start it');
      expect(calls).toEqual([]);
      expect(runAiRestore(false, inCmux)).toBe(EXIT_OK);
      expect(calls.map((c) => c.slice(0, 6))).toEqual([
        ['workspace', 'create', '--focus', 'false', '--env', 'VDX_WATCH=1'],
      ]);

      // Shown by a terminal here, or ended: nothing went missing.
      const nothing = (d: AiDeps) => {
        logs = [];
        expect(runAiRestore(false, d)).toBe(EXIT_OK);
        expect(text()).toContain('nothing to bring back');
      };
      const t = Object.create(tmux) as typeof tmux;
      t.clients = () => [{ session: 'proj@testhost', pid: 7001 }];
      nothing({ ...deps(), tmux: t, processes: () => [{ pid: 7001, ppid: 1, args: 'tmux attach' }] });
      state(2 ** 30, 'ended@testhost');
      nothing(deps());

      // What the watcher of another machine reads: the topic beside the session.
      const said: string[] = [];
      expect(runAiSessions({ ...deps(), out: (x) => void said.push(x) })).toBe(EXIT_OK);
      expect(JSON.parse(said.join(''))).toMatchObject({ sessions: [{ session: 'proj@testhost', topic: '👑 HQ' }] });
    });

    it('the other machines of the profile bring back theirs, asked once and never asking back', () => {
      const profile = path.join(base, 'env-machines.yaml');
      fs.writeFileSync(
        profile,
        fs
          .readFileSync(path.join(base, 'env.yaml'), 'utf8')
          .replace('wrap_skills: [vdm:wrap]', 'wrap_skills: [vdm:wrap], machines: [testhost, m3]'),
      );
      const scripts: string[] = [];
      const limits: (number | undefined)[] = [];
      const ssh = (args: string[], _capture: boolean, timeoutMs?: number) => {
        limits.push(timeoutMs);
        expect(args).toContain('ServerAliveInterval=10');
        scripts.push(`${args[args.length - 2]}: ${args[args.length - 1]}`);
        return {
          status: 0,
          stdout:
            'vdx ai --restore — 1 agent went down with the tmux server here\n✓ 1 back — attach: vdx ai <project>\n',
        };
      };
      const d = { ...deps(), ssh, env: { ...deps().env, VDX_ENVIRONMENT: profile } };
      expect(runAiRestore(false, d)).toBe(EXIT_OK);
      expect(scripts).toEqual(['m3: VDX_RESTORE_PEER=1 vdx ai --restore 2>&1']);
      // Cut at 10 min: a restore hung there must not hold this one, nor the tmux-server.sh that runs it (DL #7).
      expect(limits).toEqual([600_000]);
      expect(text()).toContain('  m3: ✓ 1 back — attach: vdx ai <project>');
      expect(text()).not.toContain('nothing to bring back');
      scripts.length = 0;
      expect(runAiRestore(false, { ...d, env: { ...d.env, VDX_RESTORE_PEER: '1' } })).toBe(EXIT_OK);
      expect(scripts).toEqual([]);
      logs = [];
      expect(runAiRestore(false, { ...d, ssh: () => ({ status: 255, stdout: '' }) })).toBe(EXIT_OK);
      expect(text()).toContain('· m3: does not answer over ssh');
    });

    it('a plain vdx ai in a cmux tab: the tabs that lost their sessions are on the list, and Enter sends them back', () => {
      agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]);
      noteTab('SURF-A', 'proj@testhost');
      const c = cmuxHere([tabPanel('SURF-A', 'ttys901')]);
      const t = Object.create(tmux) as typeof tmux;
      t.attach = () => 0;
      answers = [''];
      runAi(
        { ...opts, path: root },
        { ...deps(), ...c.over, tmux: t, env: { ...deps().env, CMUX_SURFACE_ID: 'SURF-SELF' } },
      );
      expect(text()).toContain('⚠ 1 tab here lost its session:\n     proj@testhost  («tab SURF-A»)');
      expect(text()).toContain('Enter → r · r return the cmux tab to its session: proj@testhost');
      expect(c.calls).toEqual([
        ['send', '--workspace', 'WS-1', '--surface', 'SURF-A', '--', 'VDX_TAB_NOW=1 vdx ai --tab\\n'],
      ]);
    });
  });

  it('--restore --forget: none is started, the records go, each named with whether work was in it', () => {
    hook(agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]), ID.a);
    const b = agentIn('proj@testhost-2', ID.b, [slashLine('clear'), startedOn('testhost')]);
    tmux.run(['set-option', '-t', '=proj@testhost-2:', '@vdx_topic', 'search']);
    hook(b, ID.b, { VDX_FOCUSED: '1' });
    killServer(tmux);
    const named = [
      `  proj@testhost (${path.basename(root)}): work in it; its conversation stays: vdx ai `,
      ` --conversation ${ID.a}`,
      `  proj@testhost-2 (${path.basename(root)}): focused «search» — empty, no work in it`,
    ];
    // --dry-run: what it would forget; nothing is forgotten.
    expect(runAiRestore(true, deps(), true)).toBe(EXIT_OK);
    expect(text()).toContain('vdx ai --restore --forget — 2 agents went down with the tmux server here; would forget:');
    for (const part of named) expect(text()).toContain(part);
    expect(records()).toHaveLength(2);
    logs = [];
    expect(runAiRestore(false, deps(), true)).toBe(EXIT_OK);
    expect(text()).toContain('2 agents went down with the tmux server here; forgotten, not brought back:');
    expect(records()).toEqual([]);
    expect(tmux.panes()).toEqual([]);
    // Nothing is left to say or to bring back.
    logs = [];
    expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
    expect(text()).not.toMatch(/⚠|went down/);
    expect(runAiRestore(true, deps())).toBe(EXIT_OK);
    expect(text()).toContain('nothing to bring back');
  }, 60_000);

  /** The HQ session in conversation `id`, started by vdx as it would be: its pane, with the mark on the agent. */
  const hqIn = (id: string) => {
    expect(runAi({ ...opts, path: root, hq: true }, deps())).toBe(EXIT_OK);
    const pane = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude').find(
      (a) => a.pane.session === 'proj@testhost-hq',
    )!;
    fs.mkdirSync(path.join(cc(), 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(cc(), 'sessions', `${pane.proc.pid}.json`),
      JSON.stringify({ pid: pane.proc.pid, sessionId: id, status: 'idle', statusUpdatedAt: Date.now() }),
    );
    writeConversation(
      cc(),
      root,
      id,
      [hookLine(`${machineLine('testhost')}; …\n${HQ_LINE_PREFIX} (\`vdx ai --hq\`): …`), userLine('/first')],
      1,
    );
    return pane;
  };

  it('--hq --restart keeps its conversation, no first prompt; with --new a new one, with it', () => {
    const before = hqIn(ID.a);
    expect(before.proc.args).toBe(`/bin/sh ${claude()} /first --base`);
    expect(runAi({ ...opts, path: root, hq: true, restart: true }, deps())).toBe(EXIT_OK);
    const resumed = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    expect(resumed.map((a) => [a.pane.session, a.proc.args])).toEqual([
      ['proj@testhost-hq', `/bin/sh ${claude()} --base --resume ${ID.a}`],
    ]);
    expect(fs.existsSync(path.join(base, `hq-${resumed[0]!.proc.pid}`))).toBe(true);
    // Its sign stays through the restart.
    expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost-hq:', '#{@vdx_topic}'])?.trim()).toBe('👑 HQ');
    fs.writeFileSync(
      path.join(cc(), 'sessions', `${resumed[0]!.proc.pid}.json`),
      JSON.stringify({ pid: resumed[0]!.proc.pid, sessionId: ID.a, status: 'idle', statusUpdatedAt: Date.now() }),
    );

    expect(runAi({ ...opts, path: root, hq: true, restart: true, fresh: true }, deps())).toBe(EXIT_OK);
    expect(findAgentPanes(tmux.panes(), listProcesses(), root, 'claude').map((a) => a.proc.args)).toEqual([
      `/bin/sh ${claude()} /first --base`,
    ]);
  }, 30_000);

  // The owner, 2026-12-02 (global-auth-gap on lft): the sheet's `--hq --conversation <id>` of a past HQ conversation
  // took him into the HQ session running in another one — «тут conversation id указан».
  it('--hq --conversation: back to it when none runs; with one in another, the named one goes on next to it', () => {
    const hqStart = hookLine(`${machineLine('testhost')}; …\n${HQ_LINE_PREFIX} (\`vdx ai --hq\`): …`);
    writeConversation(cc(), root, ID.b, [hqStart, userLine('/first')], 1);
    writeConversation(cc(), root, ID.c, [hqStart, userLine('the sheet again')], 60);
    expect(runAi({ ...opts, path: root, hq: true, conversation: ID.b }, deps())).toBe(EXIT_OK);
    const back = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    expect(back.map((a) => [a.pane.session, a.proc.args])).toEqual([
      ['proj@testhost-hq', `/bin/sh ${claude()} --base --resume ${ID.b}`],
    ]);
    const hq = back[0]!;
    fs.mkdirSync(path.join(cc(), 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(cc(), 'sessions', `${hq.proc.pid}.json`),
      JSON.stringify({ pid: hq.proc.pid, sessionId: ID.b, status: 'idle', statusUpdatedAt: Date.now() }),
    );
    logs = [];
    expect(runAi({ ...opts, path: root, hq: true, conversation: ID.c }, deps())).toBe(EXIT_OK);
    expect(text()).toContain(
      `note: proj@testhost-hq is the project's HQ session, in conversation ${ID.b.slice(0, 8)} — ${ID.c.slice(0, 8)} goes on ` +
        `next to it, not as the HQ session; the HQ session in it instead: vdx ai --hq --restart ${root} --conversation ${ID.c}`,
    );
    const now = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    expect(now.map((a) => [a.pane.session, a.proc.args]).sort()).toEqual([
      ['proj@testhost', `/bin/sh ${claude()} --base --resume ${ID.c}`],
      ['proj@testhost-hq', `/bin/sh ${claude()} --base --resume ${ID.b}`],
    ]);
    // The HQ session is the one it was; the other carries no HQ mark.
    expect(now.find((a) => a.pane.session === 'proj@testhost-hq')!.proc.pid).toBe(hq.proc.pid);
    const plain = now.find((a) => a.pane.session === 'proj@testhost')!;
    expect(fs.existsSync(path.join(base, `hq-${plain.proc.pid}`))).toBe(false);

    // Named without --hq, the conversation the HQ session is in: that agent, not a second one in it.
    logs = [];
    expect(runAi({ ...opts, path: root, conversation: ID.b }, deps())).toBe(EXIT_OK);
    expect(text()).toContain(
      `→ proj@testhost-hq is the project's HQ session, in ${ID.b.slice(0, 8)} — attaching to it`,
    );
    expect(text()).toContain('✓ proj@testhost-hq: already running with the profile, the HQ session');
    expect(findAgentPanes(tmux.panes(), listProcesses(), root, 'claude')).toHaveLength(2);
  }, 30_000);

  it('a past HQ conversation on the list, the HQ session running: Enter goes on with it next to it; its own is no row', () => {
    hqIn(ID.a);
    const hqStart = hookLine(`${machineLine('testhost')}; …\n${HQ_LINE_PREFIX} (\`vdx ai --hq\`): …`);
    // The newest of the conversations here (earlier tests of this block leave theirs): the first row of `a`.
    writeConversation(cc(), root, ID.c, [hqStart, userLine('the sheet again')], 0);
    logs = [];
    expect(runAi({ ...opts, path: root, list: true, json: true }, deps())).toBe(EXIT_OK);
    const listed = JSON.parse(logs.find((l) => l.startsWith('{'))!) as {
      conversations: { id: string; command: string }[];
    };
    expect(listed.conversations.map((c) => c.id)).not.toContain(ID.a);
    expect(listed.conversations.find((c) => c.id === ID.c)!.command).toBe(`vdx ai ${root} --hq --conversation ${ID.c}`);

    logs = [];
    answers = ['a', '2'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(text()).toContain(`${ID.c.slice(0, 8)} goes on next to it, not as the HQ session`);
    const now = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    expect(now.map((a) => [a.pane.session, a.proc.args]).sort()).toEqual([
      ['proj@testhost', `/bin/sh ${claude()} --base --resume ${ID.c}`],
      ['proj@testhost-hq', `/bin/sh ${claude()} /first --base`],
    ]);
  }, 30_000);

  it('--focused <topic> --conversation: the session gets the topic, the agent no new turn', () => {
    writeConversation(cc(), root, ID.b, [startedOn('testhost'), userLine('work')], 1);
    expect(runAi({ ...opts, path: root, focused: true, topic: 'back', conversation: ID.b }, deps())).toBe(EXIT_OK);
    const now = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    expect(now.map((a) => a.proc.args)).toEqual([`/bin/sh ${claude()} --base --resume ${ID.b}`]);
    expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost:', '#{@vdx_topic}'])?.trim()).toBe('back');
  }, 30_000);

  // The owner, 2026-11-05 (nas-info): plain `vdx ai` reaches the HQ session too; --hq only narrows the choice.
  it('the HQ session is a row of the list: its number attaches to it as it is; Enter does not lead there', () => {
    const hq = hqIn(ID.a);
    agentIn('proj@testhost', ID.b, [startedOn('testhost'), userLine('work')]);
    expect(runAi({ ...opts, path: root, list: true }, deps())).toBe(EXIT_OK);
    expect(text()).toContain('RUNNING NOW · 1');
    expect(text()).toMatch(/1 {2}proj@testhost +💤 idle/);
    expect(text()).toMatch(/HQ SESSION\n+ {2}2 {2}proj@testhost-hq {2}💤 idle +👑\n+ {7}vdx ai \S+ --hq\n/);

    // At a terminal its number takes it, in its mode: no drift, no second agent.
    logs = [];
    answers = ['2'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(text()).toContain(`✓ proj@testhost-hq: already running with the profile, the HQ session — ${hq.proc.args}`);
    expect(findAgentPanes(tmux.panes(), listProcesses(), root, 'claude')).toHaveLength(2);

    // Enter is the person's agent; with no terminal the HQ session is left to --hq.
    logs = [];
    answers = [''];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(text()).toContain('✓ proj@testhost: already running with the profile —');
    logs = [];
    expect(runAi({ ...opts, path: root }, { ...deps(), interactive: false })).toBe(EXIT_OK);
    expect(text()).toContain('✓ proj@testhost: already running with the profile —');
  }, 30_000);

  it('the HQ session alone, open in no terminal here: a choice — the list, not a silent start', () => {
    hqIn(ID.a);
    answers = ['1'];
    expect(runAi({ ...opts, path: root }, deps())).toBe(EXIT_OK);
    expect(answers).toHaveLength(0);
    expect(text()).toContain('✓ proj@testhost-hq: already running with the profile, the HQ session');
    expect(findAgentPanes(tmux.panes(), listProcesses(), root, 'claude')).toHaveLength(1);
  }, 30_000);

  it('--restore brings the HQ session back in its conversation, mode and sign — unless one runs now', () => {
    const pane = hqIn(ID.a);
    hook(pane, ID.a, { VDX_HQ: '1' });
    killServer(tmux);

    logs = [];
    expect(runAiRestore(true, deps())).toBe(EXIT_OK);
    expect(text()).toContain(
      `  proj@testhost-hq: conversation ${ID.a.slice(0, 8)}, the HQ session\n    VDX_HQ=1 ${claude()} --base --resume ${ID.a}\n`,
    );

    // Started by hand since, in another conversation: the one record does not make a second.
    logs = [];
    expect(runAi({ ...opts, path: root, hq: true }, deps())).toBe(EXIT_OK);
    expect(text()).toContain('vdx ai --restore brings back it');
    logs = [];
    expect(runAiRestore(false, deps())).toBe(EXIT_OK);
    expect(text()).toContain("· proj@testhost-hq: not brought back — the project's HQ session runs here now");
    expect(findAgentPanes(tmux.panes(), listProcesses(), root, 'claude')).toHaveLength(1);
    killServer(tmux);

    // With none running: back, marked, with its sign and no new turn.
    hook(hqIn(ID.a), ID.a, { VDX_HQ: '1' });
    killServer(tmux);
    logs = [];
    expect(runAiRestore(false, deps())).toBe(EXIT_OK);
    const now = findAgentPanes(tmux.panes(), listProcesses(), root, 'claude');
    expect(now.map((a) => [a.pane.session, a.proc.args])).toEqual([
      ['proj@testhost-hq', `/bin/sh ${claude()} --base --resume ${ID.a}`],
    ]);
    expect(fs.existsSync(path.join(base, `hq-${now[0]!.proc.pid}`))).toBe(true);
    expect(tmux.tryRun(['display-message', '-p', '-t', '=proj@testhost-hq:', '#{@vdx_topic}'])?.trim()).toBe('👑 HQ');
  }, 60_000);

  it("--restore brings back the intercom session the person started, to stay; a letter's is left out (DL #12)", () => {
    const session = 'proj@testhost-intercom';
    const staysOf = () => tmux.tryRun(['show-options', '-qv', '-t', `=${session}:`, '@vdx_stays'])?.trim() ?? '';
    const intercom = () =>
      findAgentPanes(tmux.panes(), listProcesses(), root, 'claude').filter((a) => a.pane.session === session);
    /** The intercom session as a letter starts it, in conversation `id`, recorded by its hook. */
    const fromLetter = (id: string) => {
      expect(runAi({ ...opts, path: root, intercom: true }, deps())).toBe(EXIT_OK);
      const pane = intercom()[0]!;
      fs.mkdirSync(path.join(cc(), 'sessions'), { recursive: true });
      fs.writeFileSync(
        path.join(cc(), 'sessions', `${pane.proc.pid}.json`),
        JSON.stringify({ pid: pane.proc.pid, sessionId: id, status: 'idle', statusUpdatedAt: Date.now() }),
      );
      writeConversation(cc(), root, id, [startedOn('testhost'), userLine('/mail')], 1);
      hook(pane, id, { VDX_INTERCOM: '1' });
      return pane;
    };

    // A letter's: the next letter starts one.
    expect(fromLetter(ID.a).proc.args).toBe(`/bin/sh ${claude()} /mail --base`);
    killServer(tmux);
    logs = [];
    expect(runAiRestore(true, deps())).toBe(EXIT_OK);
    expect(text()).toContain('nothing to bring back');

    // The person attaches to the running one: it stays, and its record says so.
    fromLetter(ID.a);
    const person = Object.create(tmux) as typeof tmux;
    person.attach = () => 0;
    expect(runAi({ ...opts, path: root, intercom: true, detach: false }, { ...deps(), tmux: person })).toBe(EXIT_OK);
    expect(staysOf()).toBe('1');
    killServer(tmux);
    logs = [];
    expect(runAiRestore(true, deps())).toBe(EXIT_OK);
    expect(text()).toContain(
      `  ${session}: conversation ${ID.a.slice(0, 8)}, the intercom session the user started\n` +
        `    VDX_INTERCOM=1 ${claude()} --base --resume ${ID.a}\n`,
    );

    // A letter started one since: no second, and that one stays now.
    fromLetter(ID.b);
    logs = [];
    expect(runAiRestore(false, deps())).toBe(EXIT_OK);
    expect(text()).toContain(
      `· ${session}: not brought back — the project's intercom session runs here now (${session}); marked to stay`,
    );
    expect(intercom()).toHaveLength(1);
    expect(staysOf()).toBe('1');

    // With none running: back in its conversation, no first prompt, marked to stay.
    killServer(tmux);
    logs = [];
    expect(runAiRestore(false, deps())).toBe(EXIT_OK);
    expect(text()).toContain('✓ 1 back');
    const now = intercom();
    expect(now.map((a) => a.proc.args)).toEqual([`/bin/sh ${claude()} --base --resume ${ID.b}`]);
    expect(fs.existsSync(path.join(base, `mail-${now[0]!.proc.pid}`))).toBe(true);
    expect(staysOf()).toBe('1');

    // A record without the mark — written by vdx before 0.52 — learns it at the next pass of vdx here.
    writeRecord({}, base, currentServer(tmux)!, {
      session,
      pane: now[0]!.pane.paneId,
      project: root,
      conversation: ID.b,
      mode: 'mail',
      topic: null,
      pid: now[0]!.proc.pid,
      written: Date.now(),
    });
    expect(runAiRestore(false, deps())).toBe(EXIT_OK);
    killServer(tmux);
    logs = [];
    expect(runAiRestore(true, deps())).toBe(EXIT_OK);
    expect(text()).toContain(`  ${session}: conversation ${ID.b.slice(0, 8)}, the intercom session the user started`);
  }, 60_000);

  /** A Tmux whose attach plays the terminal: `onAttach` decides what happens while it is attached. */
  const attaching = (onAttach: (n: number, t: Tmux) => number) => {
    const sessions: string[] = [];
    const t = new (class extends Tmux {
      override attach(session: string): number {
        sessions.push(session);
        return onAttach(sessions.length, this);
      }
    })(socket);
    return { t, sessions };
  };

  it('the tmux server falls under the attach: the terminal waits for its session and attaches again (DL #11)', () => {
    hook(agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]), ID.a);
    const { t, sessions } = attaching((n, self) => {
      if (n === 1) self.tryRun(['kill-server']);
      return n === 1 ? 1 : 0;
    });
    let restored = false;
    const d: AiDeps = {
      ...deps(),
      tmux: t,
      // The first wait is when something brings the agents back: here, a restore from another terminal.
      sleep: (ms) => {
        if (restored) return sleepSync(ms);
        restored = true;
        runAiRestore(false, { ...deps(), log: () => {} });
      },
    };
    expect(runAi({ ...opts, path: root, detach: false }, d)).toBe(EXIT_OK);
    expect(sessions).toEqual(['proj@testhost', 'proj@testhost']);
    expect(text()).toContain('⚠ the tmux server here fell under proj@testhost — waiting for it to come back');
    expect(text()).toContain('↻ proj@testhost is back — attaching');
    expect(findAgentPanes(tmux.panes(), listProcesses(), root, 'claude').map((a) => a.proc.args)).toEqual([
      `/bin/sh ${claude()} --base --resume ${ID.a}`,
    ]);
  }, 30_000);

  it('a detach leaves the server as it was: no wait; a fallen server with no record: said, no wait', () => {
    hook(agentIn('proj@testhost', ID.a, [startedOn('testhost'), userLine('work')]), ID.a);
    const detached = attaching(() => 0);
    expect(runAi({ ...opts, path: root, detach: false }, { ...deps(), tmux: detached.t })).toBe(EXIT_OK);
    expect(detached.sessions).toHaveLength(1);
    expect(text()).not.toContain('fell');

    fs.rmSync(path.join(base, '.local'), { recursive: true, force: true });
    logs = [];
    // The start records the agent before it attaches: the record goes with the server here.
    const fell = attaching((_, self) => {
      fs.rmSync(path.join(base, '.local'), { recursive: true, force: true });
      self.tryRun(['kill-server']);
      return 1;
    });
    expect(runAi({ ...opts, path: root, detach: false }, { ...deps(), tmux: fell.t })).toBe(1);
    expect(fell.sessions).toHaveLength(1);
    expect(text()).toContain(
      '⚠ the tmux server here fell, and vdx has no record of proj@testhost to bring it back — vdx ai starts it',
    );
  }, 30_000);
});

describe('vdx ai@host', () => {
  const opts: AiOptions = { path: '.', restart: false, fresh: false, detach: false, dryRun: false };

  it('maps a path under the local home to the remote home, anything else as is', () => {
    expect(remotePathWord('/Users/vdm', '/Users/vdm')).toBe('"$HOME"');
    expect(remotePathWord('/Users/vdm/AI Projects/vdx', '/Users/vdm')).toBe(`"$HOME"/'AI Projects/vdx'`);
    expect(remotePathWord('/Users/vdm2/x', '/Users/vdm')).toBe('/Users/vdm2/x');
    expect(remotePathWord('/opt/my proj', '/Users/vdm')).toBe(`'/opt/my proj'`);
  });

  // The row of a session in the list of `~` (vdx-ai-predictable DL #32): the vdx there attaches to it by name.
  it('--attach goes over with the session it names', () => {
    const base = { host: 'lft', from: 'm3', projectPath: '/h', home: '/h', version: '1.0.0', opts };
    expect(remoteAiArgs({ ...base, opts: { ...opts, attach: 'space-hq@lft' }, tty: true })[2]).toContain(
      '--attach space-hq@lft',
    );
  });

  it('asks ssh for a terminal only when it will attach', () => {
    const base = { host: 'm3', from: 'lft', projectPath: '/h/p', home: '/h', version: '1.0.0', opts };
    expect(remoteAiArgs({ ...base, tty: true }).slice(0, 2)).toEqual(['-t', 'm3']);
    expect(remoteAiArgs({ ...base, tty: false }).slice(0, 2)).toEqual(['-T', 'm3']);
    expect(remoteAiArgs({ ...base, opts: { ...opts, find: "it's here" }, tty: true })[2]).toContain(
      `--find 'it'\\''s here'`,
    );
    expect(remoteAiArgs({ ...base, opts: { ...opts, hq: true }, tty: true })[2]).toContain(' --hq');
  });

  // lft, 2026-11-19: `--tab` at a cmux shell's first prompt, TERM still cmux's xterm-ghostty — «missing or
  // unsuitable terminal: xterm-ghostty» from tmux on m3 (restore-after-any-crash DL #8).
  it('a terminal the machine there does not know attaches as xterm-256color', () => {
    const base = { host: 'm3', from: 'lft', projectPath: '/h/p', home: '/h', version: '1.0.0', opts };
    const script = remoteAiArgs({ ...base, tty: true })[2]!;
    expect(script.startsWith('infocmp "$TERM" >/dev/null 2>&1 || export TERM=xterm-256color; ')).toBe(true);
    expect(remoteAiArgs({ ...base, tty: false })[2]).not.toContain('TERM');
    // What the line does there, with the terminal there knows and with one it does not.
    const termThere = (term: string) =>
      spawnSync('sh', ['-c', `${script.split('; ')[0]}; echo "$TERM"`], {
        encoding: 'utf8',
        env: { ...process.env, TERM: term },
      }).stdout.trim();
    expect(termThere('xterm-ghostty-unknown-here')).toBe('xterm-256color');
    expect(termThere('vt100')).toBe('vt100');
  });

  // vdx-ai-predictable Sidetrack #32: agents quote the path for the space in `AI Projects`.
  it("a quoted '~/…' is the home of the machine the start goes to, not a folder ~ of this one", () => {
    const sent: string[] = [];
    const d = {
      env: {},
      home: '/h',
      interactive: false,
      version: '1.0.0',
      log: () => {},
      ssh: (a: string[]) => {
        sent.push(a.join(' '));
        return { status: 0, stdout: '' };
      },
    } as unknown as AiDeps;
    expect(runAiRemote({ ...opts, path: '~/AI Projects/x', fresh: true }, 'm3', d, 'lft')).toBe(0);
    expect(sent[0]).toContain(remotePathWord('/h/AI Projects/x', '/h'));
    expect(sent[0]).not.toContain('~');
    // A link under this home is not followed: that machine may have no such volume.
    const home = tmpDir('vdx-tilde-');
    fs.mkdirSync(path.join(home, 'volume', 'x'), { recursive: true });
    fs.symlinkSync(path.join(home, 'volume'), path.join(home, 'AI Projects'));
    expect(runAiRemote({ ...opts, path: '~/AI Projects/x' }, 'm3', { ...d, home }, 'lft')).toBe(0);
    expect(sent[1]).toContain(remotePathWord('/h/AI Projects/x', '/h'));
  });

  it('the line before ssh names every flag the vdx there gets (vdx-ai-predictable Sidetrack #10)', () => {
    const said: string[] = [];
    const d = {
      env: {},
      home: '/h',
      interactive: false,
      version: '1.0.0',
      log: (l: string) => said.push(l),
      ssh: () => ({ status: 0, stdout: '' }),
    } as unknown as AiDeps;
    expect(runAiRemote({ ...opts, path: '/h/p', fresh: true, focused: true, topic: 'two words' }, 'm3', d, 'lft')).toBe(
      0,
    );
    expect(said[0]).toMatch(/^→ m3: vdx ai \S+ --new --focused 'two words'$/);
  });

  // nas-info, 2026-11-25 (letter vdx-ai-reattach-after-ssh-drop): both stations slept past ssh's keepalive, and 11 cmux
  // tabs `vdx ai@lft` on m3 were bare shells by the time the owner came back; his word: «Давай попробуем
  // автоматически» (restore-after-any-crash Sidetrack #5, DL #10).
  describe('the link drops under an attach: back into the same session once the machine answers', () => {
    /**
     * ssh as the steps say: an attach — whether its link came up (ssh then runs LocalCommand) and its code; a
     * question to the machine — whether it answers.
     */
    const machine = (attaches: { up: boolean; status: number }[], answers: boolean[] = []) => {
      const said: string[] = [];
      const calls: { args: string[]; capture: boolean }[] = [];
      let slept = 0;
      const d = {
        env: {},
        home: '/h',
        interactive: true,
        version: '1.0.0',
        log: (l: string) => said.push(l),
        sleep: () => slept++,
        ssh: (args: string[], capture: boolean) => {
          calls.push({ args, capture });
          if (capture) return { status: (answers.shift() ?? true) ? 0 : 255, stdout: '' };
          const step = attaches.shift() ?? { up: true, status: 0 };
          const local = args.find((a) => a.startsWith('LocalCommand=touch '));
          if (step.up && local) {
            // As the person's shell runs it: the path in its quotes.
            spawnSync('sh', ['-c', local.slice('LocalCommand='.length)]);
          }
          return { status: step.status, stdout: '' };
        },
      } as unknown as AiDeps;
      const scripts = () => calls.filter((c) => !c.capture).map((c) => c.args.at(-1)!);
      return { d, said, calls, scripts, slept: () => slept };
    };

    it('a drop: asked until it answers, then `--tab` with the same mark — again after a second drop', () => {
      const m = machine(
        [
          { up: true, status: 255 },
          { up: true, status: 255 },
          { up: true, status: 0 },
        ],
        [false, false, true, true],
      );
      expect(runAiRemote({ ...opts, path: '/h/p', focused: true, topic: 'docs' }, 'lft', m.d, 'm3', 'abc123')).toBe(
        EXIT_OK,
      );
      const scripts = m.scripts();
      expect(scripts).toHaveLength(3);
      expect(scripts[0]).toMatch(/exec vdx ai \S+ --focused docs$/);
      for (const back of scripts.slice(1)) {
        expect(back).toContain('export VDX_AI_CMUX=abc123; ');
        expect(back).toMatch(/exec vdx ai \S+ --tab$/);
      }
      // Asked until it answered: two that did not, with a wait after each.
      expect(m.calls.filter((c) => c.capture).map((c) => c.args.at(-1))).toEqual(['true', 'true', 'true', 'true']);
      expect(m.slept()).toBe(2);
      expect(m.said).toContain(
        '⚠ the link to lft dropped — waiting for lft to answer, then back into the same session; Ctrl-C leaves',
      );
      expect(m.said).toContain('↻ lft answers — back into the session this terminal showed');
      // Its own keepalive, and the file LocalCommand touches is gone after each call.
      const first = m.calls[0]!.args;
      expect(first.slice(0, 4)).toEqual(['-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3']);
      const file = first
        .find((a) => a.startsWith('LocalCommand='))!
        .slice('LocalCommand=touch '.length)
        .replace(/^'|'$/g, '');
      expect(fs.existsSync(path.dirname(file))).toBe(false);
    });

    it('no link at all (it sleeps at the start), a detach, an error there: as before — no wait', () => {
      for (const step of [
        { up: false, status: 255 },
        { up: true, status: 0 },
        { up: true, status: 4 },
      ]) {
        const m = machine([step]);
        expect(runAiRemote({ ...opts, path: '/h/p' }, 'lft', m.d, 'm3', 'abc123')).toBe(step.status);
        expect(m.scripts()).toHaveLength(1);
        expect(m.calls.filter((c) => c.capture)).toEqual([]);
      }
    });

    it('the session there is gone: the `--tab` there says so, and nothing new starts', () => {
      const m = machine([
        { up: true, status: 255 },
        { up: true, status: 4 },
      ]);
      expect(runAiRemote({ ...opts, path: '/h/p' }, 'lft', m.d, 'm3', 'abc123')).toBe(EXIT_LAUNCH_FAILED);
      expect(m.scripts()).toHaveLength(2);
      expect(m.scripts()[1]).toMatch(/--tab$/);
    });

    it('without a mark (not a cmux tab) which session it showed is not known: one line with the way back', () => {
      const m = machine([{ up: true, status: 255 }]);
      expect(runAiRemote({ ...opts, path: '/h/p' }, 'lft', m.d, 'm3')).toBe(255);
      expect(m.said).toContain('⚠ the link to lft dropped — its tmux session there goes on; back: vdx ai@lft /h/p');
      expect(m.calls).toHaveLength(1);
    });

    it('no terminal (--detach, --dry-run, a script): no options of an attach, no wait', () => {
      const m = machine([{ up: true, status: 255 }]);
      expect(runAiRemote({ ...opts, path: '/h/p', detach: true }, 'lft', m.d, 'm3', 'abc123')).toBe(255);
      expect(m.calls[0]!.args[0]).toBe('-T');
      expect(m.calls).toHaveLength(1);
    });
  });

  // nas-info, 2026-11-11 (letter ai-peer-inside-tmux-nests): `vdx ai@lft --hq` typed in a pane of global-auth-gap@m3-hq
  // put lft's tmux client inside m3's — two status lines, the prefix taken by the outer one.
  describe('typed in a tmux pane here, to attach: no tmux inside tmux', () => {
    const inPane = (terminals: { session: string; pid: number; tty?: string }[], interactive = true) => {
      const ran: string[][] = [];
      const said: string[] = [];
      let sshed = false;
      const tmux = {
        socketName: null,
        tryRun: (args: string[]) => {
          ran.push(args);
          return args[0] === 'display-message' ? '4242\t1700000000\t/tmp/tmux-501/default\n' : '';
        },
        panes: () => [{ session: 'proj@m3-hq', paneId: '%7', panePid: 1, cwd: '/h' }],
        clients: () => terminals,
      };
      const d = {
        env: { TMUX: '/tmp/tmux-501/default,4242,3', TMUX_PANE: '%7' },
        home: '/h',
        interactive,
        version: '1.0.0',
        log: (l: string) => said.push(l),
        ssh: () => {
          sshed = true;
          return { status: 0, stdout: '' };
        },
        tmux,
      } as unknown as AiDeps;
      const status = runAiRemote({ ...opts, path: '/h/p', hq: true }, 'lft', d, 'm3');
      return { status, ran, said, sshed: () => sshed };
    };

    it("the terminal's tmux client gives way to the same command, run in the terminal itself", () => {
      const r = inPane([{ session: 'proj@m3-hq', pid: 9, tty: '/dev/ttys004' }]);
      expect(r.status).toBe(EXIT_OK);
      expect(r.sshed()).toBe(false);
      expect(r.ran).toContainEqual([
        'detach-client',
        '-t',
        '/dev/ttys004',
        '-E',
        expect.stringMatching(/^vdx ai@lft \S+ --hq$/),
      ]);
      expect(r.said[0]).toMatch(
        /^→ lft: vdx ai@lft \S+ --hq — in this terminal, in place of its tmux client; proj@m3-hq stays/,
      );
    });

    it('two terminals on the session: which one typed it is not known — nothing detached, the line says how', () => {
      const r = inPane([
        { session: 'proj@m3-hq', pid: 9, tty: '/dev/ttys004' },
        { session: 'proj@m3-hq', pid: 10, tty: '/dev/ttys042' },
      ]);
      expect(r.status).toBe(EXIT_LAUNCH_FAILED);
      expect(r.sshed()).toBe(false);
      expect(r.ran.some((a) => a[0] === 'detach-client')).toBe(false);
      expect(r.said[0]).toMatch(
        /tmux pane of proj@m3-hq, and lft's tmux would open inside it — nothing started; detach \(Ctrl-B d\)/,
      );
    });

    it('nobody to attach (no terminal, as with `!` in Claude Code): ssh as before', () => {
      const r = inPane([{ session: 'proj@m3-hq', pid: 9, tty: '/dev/ttys004' }], false);
      expect(r.sshed()).toBe(true);
      expect(r.ran.some((a) => a[0] === 'detach-client')).toBe(false);
    });
  });

  describe('the remote script, run by a shell against a stub vdx', () => {
    let dir: string;
    beforeAll(() => {
      dir = tmpDir('vdx-remote-');
      fs.mkdirSync(path.join(dir, 'bin'));
      fs.mkdirSync(path.join(dir, 'home', 'AI Projects', 'vdx'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'bin', 'vdx'),
        '#!/bin/sh\nif [ "$1" = --version ]; then [ -n "$STUB_VERSION" ] || exit 1; echo "$STUB_VERSION"; exit 0; fi\nprintf \'%s\\n\' "$@"\necho "from=$VDX_AI_FROM"\necho "by=$VDX_BY"\necho "bysession=$VDX_BY_SESSION"\n',
        { mode: 0o755 },
      );
    });
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    const run = (stubVersion: string, o = opts, start?: Parameters<typeof remoteAiArgs>[0]['start']) => {
      const script = remoteAiArgs({
        host: 'm3',
        from: 'lft',
        projectPath: '/Users/vdm/AI Projects/vdx',
        home: '/Users/vdm',
        version: '0.14.0',
        opts: o,
        tty: false,
        start,
      })[2]!;
      const res = spawnSync('/bin/sh', ['-c', script], {
        encoding: 'utf8',
        env: {
          PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin`,
          HOME: path.join(dir, 'home'),
          STUB_VERSION: stubVersion,
        },
      });
      const out = res.stdout.split('\n').filter(Boolean);
      return {
        args: out.filter((l) => !/^(from|by|bysession)=/.test(l)),
        from: out.find((l) => l.startsWith('from='))?.slice(5),
        by: out.find((l) => l.startsWith('by='))?.slice(3),
        bySession: out.find((l) => l.startsWith('bysession='))?.slice(10),
        note: res.stderr.trim(),
        status: res.status,
      };
    };

    it('runs vdx ai there with the path under its own home, path first, then the flags', () => {
      const r = run('0.14.0', { ...opts, fresh: true, restart: true });
      expect(r.args).toEqual(['ai', path.join(dir, 'home', 'AI Projects', 'vdx'), '--new', '--restart']);
      expect(r.note).toBe('');
      expect(r.status).toBe(0);
    });

    it('passes the conversation to continue there', () => {
      const r = run('0.14.0', { ...opts, conversation: ID.b });
      expect(r.args).toEqual(['ai', path.join(dir, 'home', 'AI Projects', 'vdx'), '--conversation', ID.b]);
    });

    it('names a different vdx version there', () => {
      expect(run('0.13.1').note).toBe('note: vdx on m3 is 0.13.1, here 0.14.0');
    });

    it('names a vdx that predates --version', () => {
      expect(run('').note).toBe('note: vdx on m3 is older than 0.13.1, here 0.14.0');
    });

    it('tells the vdx there which machine the person sits at', () => {
      expect(run('0.14.0').from).toBe('lft');
    });

    // hq-session-mode Sidetrack #8 (а): ssh's shell there has no CLAUDECODE — the start's mark goes with it.
    it("tells the vdx there who started it and from which session; the person's start, nothing", () => {
      const r = run('0.14.0', { ...opts, focused: true, detach: true }, { by: 'hq', from: 'mediko-hq@lft-hq %12 lft' });
      expect(r.by).toBe('hq');
      expect(r.bySession).toBe('mediko-hq@lft-hq %12 lft');
      expect(r.args).toEqual(['ai', path.join(dir, 'home', 'AI Projects', 'vdx'), '--focused', '--detach']);
      const odd = run('0.14.0', opts, { by: 'agent', from: "it's mine %3 lft" });
      expect(odd.bySession).toBe("it's mine %3 lft");
      const person = run('0.14.0', opts, { by: null, from: null });
      expect([person.by, person.bySession]).toEqual(['', '']);
    });

    it('passes --focused on', () => {
      expect(run('0.14.0', { ...opts, focused: true }).args).toEqual([
        'ai',
        path.join(dir, 'home', 'AI Projects', 'vdx'),
        '--focused',
      ]);
    });

    it('…with its topic as one word, after the path: there it is the topic, never the path', () => {
      expect(run('0.14.0', { ...opts, focused: true, topic: "release 0.41 — it's due" }).args).toEqual([
        'ai',
        path.join(dir, 'home', 'AI Projects', 'vdx'),
        '--focused',
        "release 0.41 — it's due",
      ]);
    });

    it('…and --beside: the start waits for it there', () => {
      const o = { ...opts, focused: true, topic: 'step 2', detach: true, beside: true };
      expect(run('0.14.0', o).args.slice(2)).toEqual(['--focused', 'step 2', '--detach', '--beside']);
    });
  });
});

describe('project name: mise.toml, then profile sources, then the repository name', () => {
  let dir: string;
  let project: string;
  let home: string;
  beforeEach(() => {
    dir = tmpDir('vdx-name-');
    project = path.join(dir, 'telegram.vorobyev.name');
    home = path.join(dir, 'home');
    fs.mkdirSync(project);
    fs.mkdirSync(path.join(home, 'reg'), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'reg', 'telegram.vorobyev.name.json'),
      JSON.stringify({ names: ['vodmalbot', 'bot'] }),
    );
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const resolve = (sources: { file: string; jsonpath: string }[], profileDir = home) =>
    resolveProjectName({ projectRoot: project, repo: 'telegram.vorobyev.name', sources, home, profileDir });
  const registry = { file: '~/reg/{repo}.json', jsonpath: 'names.0' };

  it('takes a profile source: {repo} and ~ expanded, a dot path into the file', () => {
    expect(resolve([registry])).toEqual({ name: 'vodmalbot', source: '~/reg/telegram.vorobyev.name.json names.0' });
  });

  it('prefers [vdx] name in the project mise.toml', () => {
    fs.writeFileSync(path.join(project, 'mise.toml'), '[vdx]\nname = "tgbot"\n');
    expect(resolve([registry])).toEqual({ name: 'tgbot', source: 'mise.toml [vdx] name' });
  });

  it('reads the name from [_.vdx] too, and says so', () => {
    fs.writeFileSync(path.join(project, 'mise.toml'), '[_.vdx]\nname = "tgbot"\n');
    expect(resolve([registry])).toEqual({ name: 'tgbot', source: 'mise.toml [_.vdx] name' });
  });

  it('skips a missing file or a value that is not a string, then falls back to the repository name', () => {
    const missing = { file: '~/reg/nope-{repo}.json', jsonpath: 'names.0' };
    const notString = { file: '~/reg/{repo}.json', jsonpath: 'names' };
    expect(resolve([missing, notString])).toEqual({ name: 'telegram.vorobyev.name', source: 'repository name' });
    expect(resolve([missing, registry]).name).toBe('vodmalbot');
  });

  it("reads a relative file from the profile's directory", () => {
    expect(resolve([{ file: 'reg/{repo}.json', jsonpath: 'names.1' }], home).name).toBe('bot');
  });

  it('rejects a malformed source in the profile', () => {
    const bad = (names: string) => () => parseEnvironment(`session:\n  project_names: ${names}\n`, 'p.yaml');
    expect(bad('x')).toThrow(/session.project_names must be a list/);
    expect(bad('[{file: "a.json"}]')).toThrow(/project_names\[0\].jsonpath/);
    expect(bad('[{file: "{project}.json", jsonpath: a}]')).toThrow(/unknown placeholder \{project\}/);
    expect(() => bad('[{file: "~/{repo}.json", jsonpath: names.0}]')()).not.toThrow();
  });
});

describe('vdx ai proposes an author where the repo has none', () => {
  const saved = { global: process.env['GIT_CONFIG_GLOBAL'], nosystem: process.env['GIT_CONFIG_NOSYSTEM'] };
  let dir: string;
  let target: string;
  let logs: string[];
  const git = (d: string, ...a: string[]) =>
    execFileSync('git', ['-C', d, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const localEmail = () => {
    try {
      return git(target, 'config', '--local', '--get', 'user.email');
    } catch {
      return null;
    }
  };
  const repo = (name: string, email?: string, remote?: string) => {
    const d = path.join(dir, name);
    fs.mkdirSync(d);
    git(d, 'init', '-q');
    if (remote) git(d, 'remote', 'add', 'origin', remote);
    if (email) {
      git(d, 'config', '--local', 'user.email', email);
      git(d, 'config', '--local', 'user.name', 'Me');
    }
    return d;
  };
  const deps = (answers: (string | null)[], interactive = true): AiDeps => ({
    env: {},
    home: dir,
    tmux: new Tmux(`vdx-test-unused-${process.pid}`),
    interactive,
    shell: '/bin/sh',
    log: (l) => logs.push(l),
    out: (t) => logs.push(t),
    onPath: () => false,
    processes: () => [],
    sleep: () => {},
    confirmTimeoutMs: 1000,
    ask: () => (answers.length ? answers.shift()! : null),
  });

  beforeEach(() => {
    dir = tmpDir('vdx-author-');
    fs.writeFileSync(path.join(dir, 'gitconfig'), '');
    process.env['GIT_CONFIG_GLOBAL'] = path.join(dir, 'gitconfig');
    process.env['GIT_CONFIG_NOSYSTEM'] = '1';
    repo('svc-a', 'me@work.example', 'git@gitlab.work:team/svc-a.git');
    repo('site', 'me@home.example', 'git@github.com:me/site.git');
    target = repo('svc-b', undefined, 'git@gitlab.work:team/svc-b.git');
    logs = [];
  });
  afterEach(() => {
    for (const [k, v] of [
      ['GIT_CONFIG_GLOBAL', saved.global],
      ['GIT_CONFIG_NOSYSTEM', saved.nosystem],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('Enter takes the first proposal and writes it into .git/config', () => {
    ensureAuthor(target, [dir], deps(['']), false);
    expect(localEmail()).toBe('me@work.example');
    expect(logs.join('\n')).toContain('1) Me <me@work.example>');
  });

  it('a number picks another proposal; an address is taken as typed', () => {
    ensureAuthor(target, [dir], deps(['2']), false);
    expect(localEmail()).toBe('me@home.example');
    git(target, 'config', '--local', '--unset', 'user.email');
    ensureAuthor(target, [dir], deps(['other@x.example']), false);
    expect(localEmail()).toBe('other@x.example');
  });

  it('s skips; an unclear answer is asked once more', () => {
    ensureAuthor(target, [dir], deps(['s']), false);
    expect(localEmail()).toBeNull();
    ensureAuthor(target, [dir], deps(['what', '']), false);
    expect(localEmail()).toBe('me@work.example');
  });

  it('without a terminal it only says how, and writes nothing', () => {
    ensureAuthor(target, [dir], deps([''], false), false);
    expect(localEmail()).toBeNull();
    expect(logs.join('\n')).toMatch(/set it: git -C .* config --local user.email me@work.example/);
  });

  it('--dry-run names the proposals and asks nothing', () => {
    ensureAuthor(target, [dir], deps([]), true);
    expect(logs.join('')).toContain(
      'author:   none — git refuses to commit here; would propose me@work.example, me@home.example',
    );
  });

  it('says nothing to change where the repo has an author', () => {
    ensureAuthor(path.join(dir, 'site'), [dir], deps(['2']), false);
    expect(logs).toEqual([]);
  });

  it('checks the profile key', () => {
    expect(() => parseEnvironment('git:\n  author_pool: x\n', 'p.yaml')).toThrow(/git.author_pool/);
    expect(() => parseEnvironment('git:\n  author_pool: ["~/AI Projects"]\n', 'p.yaml')).not.toThrow();
  });
});

describe('vdx ai --check: the session the agent itself runs in', () => {
  // The hook's chain: tmux pane shell → claude → sh (hook) → vdx (this process, pid 40).
  const chain = (claudeArgs: string) => [
    { pid: 10, ppid: 1, args: '/bin/zsh -lic claude --continue; exec /bin/zsh -l' },
    { pid: 20, ppid: 10, args: `/opt/homebrew/bin/claude ${claudeArgs}` },
    { pid: 30, ppid: 20, args: '/bin/sh /plugin/scripts/session-start.sh' },
    { pid: 40, ppid: 30, args: 'node /usr/local/bin/vdx ai --check' },
  ];
  let home: string;
  let root: string;
  let out: string[];
  let logs: string[];
  const deps = (procs: ReturnType<typeof chain>, env: NodeJS.ProcessEnv = {}): AiDeps => ({
    env: { VDX_ENVIRONMENT: path.join(home, 'env.yaml'), TMUX: '/tmp/tmux-501/default,1,0', ...env },
    home,
    tmux: new Tmux(`vdx-test-unused-${process.pid}`),
    interactive: false,
    shell: '/bin/sh',
    log: (l) => logs.push(l),
    out: (t) => out.push(t),
    onPath: () => false,
    processes: () => procs,
    sleep: () => {},
    confirmTimeoutMs: 1000,
    ask: () => null,
  });

  beforeEach(() => {
    home = tmpDir('vdx-ai-check-home-');
    root = tmpDir('vdx-ai-check-root-');
    fs.writeFileSync(path.join(home, 'env.yaml'), OWNER_LIKE);
    fs.mkdirSync(path.join(root, 'signals'));
    fs.writeFileSync(path.join(root, 'signals', 'sources.yaml'), 'mail:\n  watch:\n    zone: America/New_York\n');
    out = [];
    logs = [];
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('finds the nearest agent among the ancestors — not the shell that started it', () => {
    expect(findOwnAgent(chain('--x'), 40, 'claude')?.pid).toBe(20);
    expect(findOwnAgent(chain('--x'), 30, 'claude')?.pid).toBe(20);
    expect(findOwnAgent(chain('--x'), 20, 'claude')).toBeNull();
    expect(findOwnAgent(chain('--x'), 40, 'codex')).toBeNull();
  });

  it('says how the agent is launched and that the session matches', () => {
    const procs = chain(
      '--dangerously-skip-permissions --dangerously-load-development-channels plugin:echelon@echelon --continue',
    );
    expect(runAiCheck(root, deps(procs), 40)).toBe(EXIT_OK);
    const text = out.join('');
    expect(text).toContain('started with `vdx ai`');
    expect(text).toContain('agent.when[]');
    expect(text).toContain(path.join(home, 'env.yaml'));
    expect(text).toContain("✓ this session carries the profile's flags (profile conditions met here: echelon-channel)");
    expect(logs).toEqual([]);
  });

  it("a quoted '~/…' is a folder of the home (vdx-ai-predictable Sidetrack #32)", () => {
    fs.mkdirSync(path.join(home, 'AI Projects', 'x'), { recursive: true });
    expect(runAiCheck('~/AI Projects/x', deps(chain('--x')), 40)).toBe(EXIT_DRIFT);
    expect(logs).toEqual([]);
    expect(runAiCheck('~/AI Projects/none', deps(chain('--x')), 40)).toBe(EXIT_USAGE);
    expect(logs.join('')).toContain(`${path.join(home, 'AI Projects', 'none')} is not a directory`);
    // An agent's worktree of another machine: `git worktree list` names it here too (DL #39).
    logs = [];
    expect(runAiCheck(path.join(root, '.claude', 'worktrees', 'fix'), deps(chain('--x')), 40)).toBe(EXIT_USAGE);
    expect(logs.join('\n')).toContain('its files stay on the machine it was made on');
  });

  it('opens with the machine — the line vdx later reads back from the transcript', () => {
    const procs = chain('--dangerously-skip-permissions --continue');
    expect(runAiCheck(root, deps(procs, { VDX_HOST: 'm3' }), 40)).toBe(EXIT_DRIFT);
    const text = out.join('');
    expect(text.startsWith('vdx ai: this machine is `m3`;')).toBe(true);
    const file = path.join(home, `${ID.a}.jsonl`);
    fs.writeFileSync(file, [hookLine(text.trimEnd()), userLine('hi')].join('\n') + '\n');
    expect(readConversation(file, new Date())?.machine).toBe('m3');
  });

  it('a rule for the HQ session: missing from an HQ session is said, from a plain one it is not missing', () => {
    fs.writeFileSync(
      path.join(home, 'env.yaml'),
      OWNER_LIKE.replace(
        '  when:\n',
        '  when:\n    - id: hq-idle\n      if: true\n      session: hq\n      args: [--settings, \'{"idleCompaction":true}\']\n',
      ),
    );
    const plainArgs =
      '--dangerously-skip-permissions --dangerously-load-development-channels plugin:echelon@echelon --continue';
    expect(runAiCheck(root, deps(chain(plainArgs)), 40)).toBe(EXIT_OK);
    expect(out.join('')).toContain("✓ this session carries the profile's flags");
    out = [];
    expect(runAiCheck(root, deps(chain(plainArgs), { VDX_HQ: '1' }), 40)).toBe(EXIT_DRIFT);
    expect(out.join('')).toContain('✗ this session runs without --settings {"idleCompaction":true}');
    out = [];
    const hqArgs = `--dangerously-skip-permissions --settings {"idleCompaction":true} --dangerously-load-development-channels plugin:echelon@echelon --continue`;
    expect(runAiCheck(root, deps(chain(hqArgs), { VDX_HQ: '1' }), 40)).toBe(EXIT_OK);
    expect(out.join('')).toContain(
      "✓ this session carries the profile's flags (profile conditions met here: hq-idle, echelon-channel)",
    );
  });

  it('an HQ session on a model the profile sets no auto-compact window for says so (session-effort Sidetrack #2)', () => {
    const profile = (settings: string) =>
      fs.writeFileSync(
        path.join(home, 'env.yaml'),
        `agent:\n  command: claude\n  when:\n    - id: hq-idle\n      if: true\n      args: [--settings, '${settings}']\n`,
      );
    const WINDOW =
      '{"modelSettings":{"claude-one-5":{"autoCompactWindow":600000},"claude-two-5":{"effortLevel":"high"}}}';
    profile(WINDOW);
    const said = (model: string | undefined, env: NodeJS.ProcessEnv = { VDX_HQ: '1' }, conversation?: string) => {
      out = [];
      runAiCheck(root, deps(chain(`--settings ${WINDOW}`), env), 40, conversation, model);
      return (
        out
          .join('')
          .split('\n')
          .find((l) => l.startsWith('⚠')) ?? null
      );
    };
    const line = said('claude-two-5');
    expect(line).toContain('runs on claude-two-5, and the profile sets the auto-compact window for claude-one-5 only');
    expect(line).toContain(path.join(home, 'env.yaml'));
    // Claude Code takes these for one key.
    for (const same of ['claude-one-5', 'claude-one-5[1m]', 'claude-one-5-20261124', 'claude-one-5-20261124[1m]'])
      expect(said(same), same).toBeNull();
    for (const env of [{}, { VDX_FOCUSED: '1' }, { VDX_INTERCOM: '1' }]) expect(said('claude-two-5', env)).toBeNull();
    // A start names no model: the last answer's in the conversation, not Claude Code's own line after it.
    expect(said(undefined, { VDX_HQ: '1' }, ID.a)).toBeNull();
    const answer = (model: string) =>
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', model, content: [{ type: 'text', text: 'x' }] },
      });
    writeConversation(
      path.join(home, '.claude'),
      root,
      ID.a,
      [userLine('hi'), answer('claude-one-5'), answer('claude-three-5'), answer('<synthetic>')],
      1,
    );
    expect(said(undefined, { VDX_HQ: '1' }, ID.a)).toContain('runs on claude-three-5,');
    // No window for any model: nothing to compare with.
    profile('{"modelSettings":{"claude-one-5":{"effortLevel":"high"}}}');
    expect(said('claude-two-5')).toBeNull();
  });

  it('a profile that does not read: not «carries the flags», but why it is not known (DL #38)', () => {
    fs.rmSync(path.join(home, 'env.yaml'));
    fs.symlinkSync(path.join(home, 'disk', 'env.yaml'), path.join(home, 'env.yaml'));
    expect(runAiCheck(root, { ...deps(chain('--x')), onPath: (bin) => bin === 'claude' }, 40)).toBe(EXIT_DRIFT);
    const text = out.join('');
    expect(text).not.toContain('✓');
    expect(text).toContain(`✗ cannot read profile ${path.join(home, 'env.yaml')}`);
    expect(text).toContain("whether this session carries the profile's flags is not known");
    expect(text.startsWith('vdx ai: this machine is `')).toBe(true);
  });

  it('a focused session: says so, and the rule that wakes it is not missing', () => {
    expect(runAiCheck(root, deps(chain('--dangerously-skip-permissions --continue'), { VDX_FOCUSED: '1' }), 40)).toBe(
      EXIT_OK,
    );
    const text = out.join('');
    expect(text).toContain('· this session is focused (`vdx ai --focused`)');
    expect(text).toContain("the profile's echelon-channel is left out");
    // No tmux pane holds this agent: it has nowhere to keep a topic.
    expect(text).toContain("· it runs outside tmux, so it has no topic: a topic lives in the agent's tmux pane.");
    expect(text).toContain("✓ this session carries the profile's flags");
  });

  it("a topic line in the transcript: the last one is the conversation's topic", () => {
    const file = path.join(home, `${ID.a}.jsonl`);
    const prompt = (text: string) =>
      JSON.stringify({ type: 'attachment', attachment: { type: 'hook_additional_context', content: [text] } });
    fs.writeFileSync(
      file,
      [
        startedOn('lft'),
        userLine('hi'),
        prompt(`${topicLine('first')}\n· keep the conversation in it`),
        prompt(`${topicLine('the «second» one')}\n· keep the conversation in it`),
        userLine('more'),
      ].join('\n') + '\n',
    );
    expect(readConversation(file, new Date())?.topic).toBe('the «second» one');
    expect(readConversation(file, new Date())?.machine).toBe('lft');
    const plain = path.join(home, `${ID.b}.jsonl`);
    fs.writeFileSync(plain, [startedOn('lft'), userLine('hi')].join('\n') + '\n');
    expect(readConversation(plain, new Date())?.topic).toBeNull();
  });

  it('the intercom session: says what it is and how it ends; the transcript keeps it as a mail one', () => {
    const procs = chain(
      '--dangerously-skip-permissions --dangerously-load-development-channels plugin:echelon@echelon /vdm:intercom',
    );
    expect(runAiCheck(root, deps(procs, { VDX_INTERCOM: '1' }), 40)).toBe(EXIT_OK);
    const text = out.join('');
    expect(text).toContain(`${INTERCOM_LINE_PREFIX} (\`vdx ai --intercom\`)`);
    expect(text).toContain('`vdx ai --close`');
    expect(text).toContain('`vdx ai --close --waiting <n>`');
    expect(text).toContain("✓ this session carries the profile's flags");
    const file = path.join(home, `${ID.a}.jsonl`);
    fs.writeFileSync(file, [hookLine(text.trimEnd()), userLine('hi')].join('\n') + '\n');
    expect(readConversation(file, new Date())?.mail).toBe(true);

    // A restart of an intercom session starts a new conversation, it resumes none.
    out = [];
    expect(runAiCheck(root, deps(chain('--x'), { VDX_INTERCOM: '1' }), 40)).toBe(EXIT_DRIFT);
    expect(out.join('')).toContain(
      `\`vdx ai --intercom --restart ${root}\`: it stops this session and starts it again`,
    );
    expect(out.join('')).toContain(
      ", in a new conversation — before handing it over, run the project's wrap check (`/vdm:wrap` where vdm is installed)",
    );
    expect(out.join('')).not.toContain('resuming the conversation');
    // A focused one keeps its conversation (Sidetrack #22): no wrap first.
    out = [];
    expect(runAiCheck(root, deps(chain('--x'), { VDX_FOCUSED: '1' }), 40)).toBe(EXIT_DRIFT);
    expect(out.join('')).toContain(
      `\`vdx ai --focused --restart ${root}\`: it stops this session and starts it again with the profile's flags, in the conversation it is in.`,
    );
    expect(out.join('')).not.toContain('wrap check');
    // A restart that resumes keeps the chat: no wrap first.
    out = [];
    expect(runAiCheck(root, deps(chain('--x')), 40)).toBe(EXIT_DRIFT);
    expect(out.join('')).not.toContain('wrap check');
  });

  it('the HQ session: says what it is, names the line for a new topic; a restart resumes; the transcript keeps it', () => {
    const procs = chain(
      '--dangerously-skip-permissions --dangerously-load-development-channels plugin:echelon@echelon',
    );
    expect(runAiCheck(root, deps(procs, { VDX_HQ: '1' }), 40)).toBe(EXIT_OK);
    const text = out.join('');
    expect(text).toContain(`${HQ_LINE_PREFIX} (\`vdx ai --hq\`)`);
    expect(text).toContain(`\`vdx ai ${root} --focused "<topic>"\``);
    const file = path.join(home, `${ID.a}.jsonl`);
    fs.writeFileSync(file, [hookLine(text.trimEnd()), userLine('hi')].join('\n') + '\n');
    const c = readConversation(file, new Date());
    expect([c?.hq, c?.mail]).toEqual([true, false]);

    // Its restart keeps the conversation: nothing to wrap first.
    out = [];
    expect(runAiCheck(root, deps(chain('--x'), { VDX_HQ: '1' }), 40)).toBe(EXIT_DRIFT);
    expect(out.join('')).toContain(`\`vdx ai --hq --restart ${root}\`: it stops this session and starts it again`);
    expect(out.join('')).toContain('resuming the conversation');
    expect(out.join('')).not.toContain('wrap check');
  });

  it('a plain session is not a mail one in the transcript', () => {
    expect(runAiCheck(root, deps(chain('--dangerously-skip-permissions')), 40)).toBe(EXIT_DRIFT);
    const file = path.join(home, `${ID.b}.jsonl`);
    fs.writeFileSync(file, [hookLine(out.join('').trimEnd()), userLine('hi')].join('\n') + '\n');
    expect(readConversation(file, new Date())?.mail).toBe(false);
  });

  it('names the missing flag and the restart in tmux — for the user to run', () => {
    expect(runAiCheck(root, deps(chain('--dangerously-skip-permissions --continue')), 40)).toBe(EXIT_DRIFT);
    const text = out.join('');
    expect(text).toContain(
      '✗ this session runs without --dangerously-load-development-channels plugin:echelon@echelon (profile conditions met here: echelon-channel)',
    );
    expect(text).toContain(`\`vdx ai --restart ${root}\``);
    expect(text).toContain('resuming the conversation (--continue)');
    expect(text).toContain('Do not run it yourself');
  });

  it('outside tmux, tells the user to exit and run vdx ai — --restart cannot reach it', () => {
    const d = deps(chain('--dangerously-skip-permissions'), { TMUX: '' });
    expect(runAiCheck(root, d, 40)).toBe(EXIT_DRIFT);
    const text = out.join('');
    expect(text).toContain('outside tmux');
    expect(text).toContain(`exits it and runs \`vdx ai ${root}\``);
    expect(text).not.toContain('--restart');
  });

  it('plugins updated since the session loaded them — /reload-plugins or a restart, exit 3 (Sidetrack #24)', () => {
    const procs = chain(
      '--dangerously-skip-permissions --dangerously-load-development-channels plugin:echelon@echelon --continue',
    );
    const d = {
      ...deps(procs),
      lag: (pid: number) => (pid === 20 ? { claude: null, plugins: [{ name: 'vdm', version: '2.54.0' }] } : null),
    };
    expect(runAiCheck(root, d, 40)).toBe(EXIT_DRIFT);
    const text = out.join('');
    expect(text).toContain("✓ this session carries the profile's flags");
    expect(text).toContain(
      '✗ plugins updated since this session loaded them: vdm 2.54.0 — it still runs the ones it loaded.',
    );
    expect(text).toContain('`/reload-plugins`: it loads the installed plugins and keeps the conversation');
    expect(text).toContain(`\`vdx ai --restart ${root}\`: it stops this session and starts it again on the installed`);
  });

  it('an older Claude Code: a restart, not /reload-plugins — it does not update Claude Code', () => {
    const procs = chain(
      '--dangerously-skip-permissions --dangerously-load-development-channels plugin:echelon@echelon --continue',
    );
    const d = {
      ...deps(procs),
      lag: () => ({ claude: { runs: '2.1.294', installed: '2.1.304' }, plugins: [{ name: 'vdm', version: '2.54.0' }] }),
    };
    expect(runAiCheck(root, d, 40)).toBe(EXIT_DRIFT);
    const text = out.join('');
    expect(text).toContain(
      '✗ this session runs Claude Code 2.1.294 — 2.1.304 is installed; plugins updated since it loaded them: vdm 2.54.0.',
    );
    expect(text).not.toContain('/reload-plugins');
    expect(text).toContain('`vdx ai --restart');
  });

  it('missing flags and an older Claude Code: one restart fixes both', () => {
    const d = {
      ...deps(chain('--dangerously-skip-permissions --continue')),
      lag: () => ({ claude: { runs: '2.1.294', installed: '2.1.304' }, plugins: [] }),
    };
    expect(runAiCheck(root, d, 40)).toBe(EXIT_DRIFT);
    const text = out.join('');
    expect(text).toContain('✗ this session runs without --dangerously-load-development-channels');
    expect(text).toContain('✗ this session runs Claude Code 2.1.294 — 2.1.304 is installed.');
    expect(text).toContain("starts it again with the profile's flags, on the installed Claude Code and plugins");
    expect(text).not.toContain('✓');
  });

  it('without an agent among the ancestors, says so and compares nothing', () => {
    expect(runAiCheck(root, deps(chain('--x').filter((p) => p.pid !== 20)), 40)).toBe(EXIT_OK);
    const text = out.join('');
    expect(text).toContain('no claude among the ancestors');
    expect(text).not.toContain('✗');
  });

  it('prints nothing without a profile — the machine has no `vdx ai` to speak of', () => {
    fs.rmSync(path.join(home, 'env.yaml'));
    expect(runAiCheck(root, deps(chain('--x'), { VDX_ENVIRONMENT: '' }), 40)).toBe(EXIT_OK);
    expect(out).toEqual([]);
    expect(logs).toEqual([]);
  });
});
