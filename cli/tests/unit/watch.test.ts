import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { attachingSeat } from '../../src/ai.ts';
import {
  attachCommand,
  emptyMemory,
  findGroup,
  keyOf,
  parseCreated,
  parseWorkspaces,
  planPass,
  seenGroups,
  startWatch,
  watch,
  watcherRuns,
  type WatchConfig,
  type WatchDeps,
  type WatchedSession,
} from '../../src/watch.ts';

// The shapes of cmux 0.65.2's answers, from the owner's probe in a cmux tab on m3, 2026-11-28 (crystal
// cmux-sidebar-all-tmux-sessions, DL #3); the names are neutral.
const workspace = (id: string, ref: string, title: string, custom = false) => ({
  current_directory: '/Users/me/proj',
  custom_color: null,
  custom_title: custom ? title : null,
  description: null,
  has_custom_title: custom,
  id,
  index: 0,
  latest_conversation_message: null,
  listening_ports: [],
  pinned: false,
  ref,
  remote: { connected: false, terminal_tmux_session: null },
  selected: false,
  title,
});
const workspaceList = (...ws: ReturnType<typeof workspace>[]) =>
  JSON.stringify({ window_ref: 'window:1000050000', workspaces: ws }, null, 2);
const groupList = (...groups: { ref: string; name: string; members: string[] }[]) =>
  JSON.stringify({
    window_ref: 'window:1000050000',
    groups: groups.map((g) => ({
      anchor_workspace_is_generated: false,
      anchor_workspace_ref: g.members[0] ?? null,
      custom_color: null,
      is_collapsed: false,
      member_count: g.members.length,
      member_workspace_refs: g.members,
      name: g.name,
      ref: g.ref,
    })),
  });
const identify = (ref: string) =>
  JSON.stringify({ app: 'cmux', caller: { workspace_ref: ref, surface_ref: 'surface:1' }, version: '0.65.2' });

const session = (over: Partial<WatchedSession> = {}): WatchedSession => ({
  machine: 'm3',
  session: 'proj@m3',
  created: 1_800_000_000,
  path: null,
  openAt: [],
  ...over,
});

describe('cmux answers, as cmux 0.65.2 gives them', () => {
  it('the workspaces, the ref of a new one, a group by name', () => {
    expect(parseWorkspaces(workspaceList(workspace('A-1', 'workspace:1', 'HQ', true)))).toEqual([
      { id: 'A-1', ref: 'workspace:1', description: null },
    ]);
    expect(parseWorkspaces('Error: ERROR: Access denied')).toBeNull();
    // A notice on stderr comes in the same text: the JSON is still read.
    expect(
      parseWorkspaces(`${workspaceList(workspace('A-1', 'workspace:1', 'HQ'))}\nnotice: update available\n`),
    ).toEqual([{ id: 'A-1', ref: 'workspace:1', description: null }]);
    expect(parseCreated('OK workspace:1000050059\n')).toBe('workspace:1000050059');
    expect(parseCreated('OK workspace=workspace:12 window=window:1 index=3\n')).toBe('workspace:12');
    expect(parseCreated('Error: no such group')).toBeNull();
    const groups = groupList(
      { ref: 'workspace_group:1', name: 'HQ', members: ['workspace:1'] },
      { ref: 'workspace_group:2', name: 'tmux', members: ['workspace:7', 'workspace:8'] },
    );
    expect(findGroup(groups, 'tmux')).toEqual({ ref: 'workspace_group:2', members: ['workspace:7', 'workspace:8'] });
    expect(findGroup(groups, 'other')).toBeNull();
  });
});

describe('planPass: a mirror — which sessions get a tab, which tabs go (DL #3, #5, #6)', () => {
  const pass = (over: Partial<Parameters<typeof planPass>[0]>) =>
    planPass({
      seat: 'm3',
      answered: ['m3', 'lft'],
      fresh: ['m3', 'lft'],
      sessions: [],
      workspaces: [],
      memory: emptyMemory(),
      warm: true,
      now: 1_000_000,
      ...over,
    });
  const ws = (...ids: string[]) => ids.map((id, i) => ({ id, ref: `workspace:${9 + i}` }));

  it('a session no terminal here shows: a tab on its second pass, never while the watch is new; one shown here — none', () => {
    const s = session();
    const first = pass({ sessions: [s, session({ session: 'other@m3', openAt: ['m3'] })] });
    expect(first.open).toEqual([]);
    expect(first.memory.unshown).toEqual({ [keyOf(s)]: 1 });
    expect(pass({ sessions: [s], memory: first.memory, warm: false }).open).toEqual([]);
    expect(pass({ sessions: [s], memory: first.memory }).open).toEqual([s]);
    // Shown on another machine's terminal only: not shown here.
    const there = session({ machine: 'lft', session: 'proj@lft', openAt: ['lft'] });
    expect(pass({ sessions: [there], memory: { ...emptyMemory(), unshown: { [keyOf(there)]: 1 } } }).open).toEqual([
      there,
    ]);
  });

  it('the session ended: its tab closes; the tab gone while the session runs: the session gets a tab again', () => {
    const s = session();
    const tab = { id: 'W-1', ref: 'workspace:9', key: keyOf(s), seen: true };
    const memory = { ...emptyMemory(), tabs: [tab] };
    expect(pass({ sessions: [], workspaces: ws('W-1'), memory }).close).toEqual([tab]);
    // Closed by the person, or its attach ended — an ssh that broke, a detach: a mirror has no «closed» (DL #5).
    const p1 = pass({ sessions: [s], memory });
    expect(p1.gone).toEqual([tab]);
    expect(p1.memory.tabs).toEqual([]);
    expect(p1.memory).not.toHaveProperty('closed');
    expect(p1.open).toEqual([]);
    expect(pass({ sessions: [s], memory: p1.memory }).open).toEqual([s]);
  });

  it('a tab gone without ever showing its session: its attach ended at once — tried again after a pause', () => {
    const s = session();
    const p = pass({
      sessions: [s],
      memory: { ...emptyMemory(), tabs: [{ id: 'W-1', ref: 'workspace:9', key: keyOf(s) }] },
    });
    expect(p.failed).toEqual([expect.objectContaining({ id: 'W-1' })]);
    expect(p.close).toEqual([]);
    expect(pass({ sessions: [s], memory: { ...p.memory, unshown: { [keyOf(s)]: 5 } } }).open).toEqual([]);
    expect(
      pass({ sessions: [s], memory: { ...p.memory, unshown: { [keyOf(s)]: 1 } }, now: 1_000_000 + 301_000 }).open,
    ).toEqual([s]);
  });

  it('another terminal here shows the session: its tab closes — one per session; the session is not opened again', () => {
    const s = session({ openAt: ['m3', 'lft', 'm3'] });
    const tab = { id: 'W-1', ref: 'workspace:9', key: keyOf(s), seen: true };
    const p = pass({ sessions: [s], workspaces: ws('W-1'), memory: { ...emptyMemory(), tabs: [tab] } });
    expect(p.doubled).toEqual([tab]);
    expect(p.close).toEqual([tab]);
    expect(p.memory.tabs).toEqual([]);
    expect(pass({ sessions: [session({ openAt: ['m3', 'lft'] })], memory: p.memory }).open).toEqual([]);
    // A terminal of another machine is not one of this seat: the tab stays.
    const one = pass({
      sessions: [session({ openAt: ['m3', 'lft'] })],
      workspaces: ws('W-1'),
      memory: { ...emptyMemory(), tabs: [tab] },
    });
    expect(one.close).toEqual([]);
    expect(one.memory.tabs).toEqual([{ ...tab, passes: 0 }]);
  });

  it('a machine that did not answer: its tabs stay, its sessions wait', () => {
    const there = session({ machine: 'lft', session: 'proj@lft' });
    const tab = { id: 'W-2', ref: 'workspace:10', key: keyOf(there) };
    const p = pass({
      answered: ['m3'],
      fresh: ['m3'],
      sessions: [],
      workspaces: ws('W-2'),
      memory: { tabs: [tab], unshown: { [keyOf(there)]: 1 } },
    });
    expect(p.close).toEqual([]);
    expect(p.memory.tabs).toEqual([tab]);
    expect(p.memory.unshown).toEqual({ [keyOf(there)]: 1 });
  });

  // lft is read every third pass: a count on its old answer opened a tab for a session attached since, and took a
  // tab still attaching over ssh for one that never would (2026-12-01, DL #6).
  it('another machine read passes ago: its sessions and its new tabs keep their counts until it is read again', () => {
    const there = session({ machine: 'lft', session: 'proj@lft' });
    const stale = { fresh: ['m3'], sessions: [there] };
    let m = emptyMemory();
    for (let i = 0; i < 3; i++) {
      const p = pass({ ...stale, memory: m });
      expect(p.open).toEqual([]);
      m = p.memory;
    }
    expect(m.unshown).toEqual({});
    const tab = { id: 'W-3', ref: 'workspace:11', key: keyOf(there) };
    m = { ...emptyMemory(), tabs: [tab] };
    for (let i = 0; i < 3; i++) {
      const p = pass({ ...stale, workspaces: ws('W-3'), memory: m });
      expect(p.close).toEqual([]);
      m = p.memory;
    }
    expect(m.tabs).toEqual([tab]);
    expect(pass({ sessions: [{ ...there, openAt: ['m3'] }], workspaces: ws('W-3'), memory: m }).memory.tabs).toEqual([
      { ...tab, seen: true, passes: 0 },
    ]);
  });

  it('a new tab has two passes to attach: its session is not opened twice meanwhile; never shown — closed, retried later', () => {
    const s0 = session();
    const tab = { id: 'W-1', ref: 'workspace:9', key: keyOf(s0) };
    const p1 = pass({ sessions: [s0], workspaces: ws('W-1'), memory: { ...emptyMemory(), tabs: [tab] } });
    expect(p1.open).toEqual([]);
    expect(p1.close).toEqual([]);
    const p2 = pass({ sessions: [s0], workspaces: ws('W-1'), memory: p1.memory });
    expect(p2.failed).toEqual([expect.objectContaining({ id: 'W-1' })]);
    expect(p2.close).toEqual(p2.failed);
    let m = p2.memory;
    for (let i = 0; i < 3; i++) {
      const p = pass({ sessions: [s0], memory: m, now: 1_000_000 + i * 5_000 });
      expect(p.open).toEqual([]);
      m = p.memory;
    }
    const later = pass({ sessions: [s0], memory: { ...m, unshown: { [keyOf(s0)]: 1 } }, now: 1_000_000 + 301_000 });
    expect(later.open).toEqual([s0]);
  });

  // m3, 2026-12-01: three tabs the watcher opened were in cmux, and its memory was empty — the list asked right after
  // `workspace create` did not have them yet (DL #6).
  it('a tab cmux did not list yet: kept by its ref, its id taken from a later list', () => {
    const s0 = session();
    const pending = { ref: 'workspace:9', key: keyOf(s0) };
    const p1 = pass({ sessions: [s0], workspaces: [], memory: { ...emptyMemory(), tabs: [pending] } });
    expect(p1.open).toEqual([]);
    expect(p1.memory.tabs).toEqual([{ ...pending, passes: 1 }]);
    const p2 = pass({ sessions: [{ ...s0, openAt: ['m3'] }], workspaces: ws('W-1'), memory: p1.memory });
    expect(p2.memory.tabs).toEqual([{ id: 'W-1', ref: 'workspace:9', key: keyOf(s0), seen: true, passes: 0 }]);
    // Then the session ends: the tab it knows by id closes.
    expect(pass({ sessions: [], workspaces: ws('W-1'), memory: p2.memory }).close).toEqual([p2.memory.tabs[0]]);
  });

  it('its terminal went over to another session: the tab is left as it is and forgotten; the session gets a new one', () => {
    const s0 = session();
    const tab = { id: 'W-1', ref: 'workspace:9', key: keyOf(s0), seen: true };
    const left = pass({ sessions: [s0], workspaces: ws('W-1'), memory: { ...emptyMemory(), tabs: [tab] } });
    expect(left.left).toEqual([tab]);
    expect(left.close).toEqual([]);
    expect(left.memory.tabs).toEqual([]);
    expect(pass({ sessions: [s0], workspaces: ws('W-1'), memory: left.memory }).open).toEqual([s0]);
  });
});

describe('attachCommand: a plain tmux attach with the seat’s mark', () => {
  it('here — tmux; another machine — through ssh -t, a terminal it does not know as xterm-256color; valid sh', () => {
    // A tab cmux opens has cmux's PATH: tmux and ssh by their paths; cmux's TERM is unknown to tmux (2026-11-28).
    const here = attachCommand(session({ session: "it's@m3" }), 'm3', 'm3', 'VDX_AI_SEAT', '/opt/homebrew/bin/tmux');
    expect(here).toBe(
      `infocmp "$TERM" >/dev/null 2>&1 || export TERM=xterm-256color; exec env VDX_AI_SEAT=m3 /opt/homebrew/bin/tmux attach -t '=it'\\''s@m3'`,
    );
    const there = attachCommand(session({ machine: 'lft', session: 'proj@lft' }), 'm3', 'm3', 'VDX_AI_SEAT', '/x/tmux');
    expect(there).toMatch(/^exec \/usr\/bin\/ssh -t lft '/);
    expect(there).toContain(
      `export TERM=xterm-256color; export VDX_AI_SEAT=m3; exec tmux attach -t '\\''=proj@lft'\\''`,
    );
    for (const line of [here, there]) expect(spawnSync('sh', ['-n', '-c', line]).status).toBe(0);
  });
});

// The owner's first run in cmux, 2026-11-28: nine tabs, and not one attached — zsh, the shell of a cmux tab, took the
// bare `=main@m3` of `tmux attach -t =main@m3` for the path of a command «main@m3»: «main@m3 not found».
describe.skipIf(spawnSync('zsh', ['-fc', 'true']).status !== 0)('attachCommand in zsh, the shell that runs it', () => {
  it('the target reaches tmux as =<session>, here and in the script for the other machine', () => {
    const words = (line: string) =>
      spawnSync(
        'zsh',
        ['-fc', line.replace(/exec env /, 'print -r -- env ').replace(/exec tmux /, 'print -r -- tmux ')],
        {
          encoding: 'utf8',
        },
      );
    const here = words(attachCommand(session(), 'm3', 'm3', 'VDX_AI_SEAT', '/opt/homebrew/bin/tmux'));
    expect(here.stderr).toBe('');
    expect(here.stdout.trim()).toBe('env VDX_AI_SEAT=m3 /opt/homebrew/bin/tmux attach -t =proj@m3');
    // The other machine's script, as its shell gets it from ssh.
    const there = attachCommand(session({ machine: 'lft', session: 'proj@lft' }), 'm3', 'm3', 'VDX_AI_SEAT', '/x/tmux');
    const script = spawnSync('zsh', ['-fc', `print -r -- ${there.replace(/^exec \/usr\/bin\/ssh -t lft /, '')}`], {
      encoding: 'utf8',
    }).stdout.trim();
    const remote = words(script);
    expect(remote.stderr).toBe('');
    expect(remote.stdout.trim()).toBe('tmux attach -t =proj@lft');
  });
});

describe('watch: one watcher, its group, its passes (with cmux, tmux and ssh as functions)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-watch-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const config: WatchConfig = {
    here: 'm3',
    seat: 'm3',
    machines: ['m3', 'lft'],
    seatVar: 'VDX_AI_SEAT',
    tmux: '/opt/homebrew/bin/tmux',
    passMs: 5_000,
    remoteEvery: 3,
    warmMs: 0,
    passes: 3,
  };
  /**
   * A cmux with the watcher's tab, the group made on its first ask, and the tabs it opens; what was asked of it.
   * `lag` — lists asked after a create before the new tab is in them.
   */
  const fakeCmux = (lag = 0, others: { ref: string; name: string; members: string[] }[] = []) => {
    const calls: string[][] = [];
    const tabs: ReturnType<typeof workspace>[] = [workspace('OWN', 'workspace:50', 'watch')];
    const listedFrom = new Map<string, number>();
    let lists = 0;
    let group: { ref: string; name: string; members: string[] } | null = null;
    let next = 60;
    const cmux = (args: string[]) => {
      calls.push(args);
      const [a, b] = args;
      if (a === 'identify') return { status: 0, out: identify('workspace:50') };
      if (a === 'workspace-group' && b === 'list')
        return { status: 0, out: groupList(...(group ? [group] : []), ...others) };
      if (a === 'workspace-group' && b === 'create' && args[3] !== 'tmux') {
        others.push({ ref: `workspace_group:${70 + others.length}`, name: args[3]!, members: [args[5]!] });
        return { status: 0, out: 'OK\n' };
      }
      if (a === 'workspace-group' && b === 'create') {
        group = { ref: 'workspace_group:5', name: 'tmux', members: ['workspace:50'] };
        return { status: 0, out: 'OK workspace_group:5\n' };
      }
      if (a === 'workspace' && b === 'list') {
        lists++;
        return { status: 0, out: workspaceList(...tabs.filter((t) => (listedFrom.get(t.id) ?? 0) <= lists)) };
      }
      if (a === 'workspace' && b === 'create') {
        const ref = `workspace:${next++}`;
        others.find((g) => g.ref === args[args.indexOf('--group') + 1])?.members.push(ref);
        tabs.push(workspace(`ID-${ref}`, ref, 'zsh'));
        listedFrom.set(`ID-${ref}`, lists + 1 + lag);
        return { status: 0, out: `OK ${ref}\n` };
      }
      if (a === 'workspace-action') {
        const tab = tabs.find((t) => t.id === args[2]) as { description: string | null } | undefined;
        if (tab) tab.description = args[4] === 'set-description' ? args[6]! : null;
      }
      return { status: 0, out: '' };
    };
    const describedBy = () => calls.filter((c) => c[0] === 'workspace-action').map((c) => c.slice(2));
    return { cmux, calls, tabs, others, describedBy };
  };
  const deps = (over: Partial<WatchDeps>): WatchDeps => ({
    cmux: () => ({ status: 1, out: '' }),
    local: () => [],
    remote: () => null,
    log: () => {},
    sleep: () => {},
    now: () => 1_000,
    stateFile: path.join(dir, 'watch.json'),
    descriptions: path.join(dir, 'descriptions'),
    runs: () => false,
    pid: 4242,
    ...over,
  });

  it("makes the group «tmux» with its own tab as the anchor, opens a tab there for a session nobody's terminal here shows", () => {
    const { cmux, calls } = fakeCmux();
    const said: string[] = [];
    const lft = session({ machine: 'lft', session: 'proj@lft', openAt: ['lft'] });
    const shown = session({ session: 'shown@m3', openAt: ['m3'] });
    // lft is read on passes 0 and 3: its session gets the tab on the second read.
    const code = watch(
      { ...config, passes: 4 },
      deps({ cmux, local: () => [shown], remote: () => [lft], log: (l) => said.push(l) }),
    );
    expect(code).toBe(0);
    expect(calls).toContainEqual(['workspace-group', 'create', '--name', 'tmux', '--from', 'workspace:50']);
    const creates = calls.filter((c) => c[0] === 'workspace' && c[1] === 'create');
    expect(creates).toHaveLength(1);
    expect(creates[0]).toEqual([
      'workspace',
      'create',
      '--focus',
      'false',
      '--group',
      'workspace_group:5',
      '--command',
      expect.stringMatching(/^exec \/usr\/bin\/ssh -t lft '.*exec tmux attach -t .*=proj@lft.*'$/),
    ]);
    expect(creates[0]).not.toContain('--name');
    expect(said.some((l) => l.includes('proj@lft: no terminal here showed it'))).toBe(true);
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'watch.json'), 'utf8')) as {
      pid: number;
      memory: { tabs: { id: string; key: string }[] };
    };
    expect(state.pid).toBe(4242);
    expect(state.memory.tabs).toEqual([expect.objectContaining({ id: 'ID-workspace:60', key: keyOf(lft) })]);
  });

  // m3, 2026-12-01: the watcher's memory was empty while three of its tabs were open — the list asked right after
  // `workspace create` did not have them yet; and three sessions of lft stood in `closed` for good (DL #5, #6).
  it('a tab cmux lists a pass later is remembered by its ref; a memory with «closed» from before 0.77 hides nothing', () => {
    const lft = session({ machine: 'lft', session: 'proj@lft' });
    fs.writeFileSync(
      path.join(dir, 'watch.json'),
      JSON.stringify({
        pid: 99,
        started: 1,
        workspace: 'workspace:50',
        memory: { tabs: [], closed: [keyOf(lft)], unshown: { [keyOf(lft)]: 1 } },
      }),
    );
    const { cmux, calls } = fakeCmux(1);
    let shown = false;
    const remote = () => [{ ...lft, openAt: shown ? ['m3'] : [] }];
    const log: string[] = [];
    const code = watch({ ...config, remoteEvery: 1, passes: 1 }, deps({ cmux, remote, log: (l) => log.push(l) }));
    expect(code).toBe(0);
    expect(calls.filter((c) => c[0] === 'workspace' && c[1] === 'create')).toHaveLength(1);
    const read = () =>
      JSON.parse(fs.readFileSync(path.join(dir, 'watch.json'), 'utf8')) as {
        memory: { tabs: { id?: string; ref: string }[]; closed?: unknown };
      };
    expect(read().memory.closed).toBeUndefined();
    expect(read().memory.tabs).toEqual([{ ref: 'workspace:60', key: keyOf(lft) }]);
    // The next run, the tab attached: its id from the list, and no second tab.
    shown = true;
    expect(watch({ ...config, remoteEvery: 1, passes: 2 }, deps({ cmux, remote, pid: 4243 }))).toBe(0);
    expect(calls.filter((c) => c[0] === 'workspace' && c[1] === 'create')).toHaveLength(1);
    expect(read().memory.tabs).toEqual([
      { id: 'ID-workspace:60', ref: 'workspace:60', key: keyOf(lft), seen: true, passes: 0 },
    ]);
    expect(log.some((l) => l.includes('cmux did not open'))).toBe(false);
  });

  it('a second watcher while the first runs: says where, and asks cmux nothing', () => {
    fs.writeFileSync(
      path.join(dir, 'watch.json'),
      JSON.stringify({ pid: 99, started: 1, workspace: 'workspace:50', memory: emptyMemory() }),
    );
    const { cmux, calls } = fakeCmux();
    const said: string[] = [];
    expect(watch(config, deps({ cmux, runs: (pid) => pid === 99, log: (l) => said.push(l) }))).toBe(0);
    expect(said).toEqual(['vdx ai --watch already runs (pid 99, tab workspace:50)']);
    expect(calls).toEqual([]);
  });

  it("--watch --detach (the line in ~/.zshrc): the watcher's tab once — not while one runs, not twice in a minute", () => {
    const calls: string[][] = [];
    const cmux = (args: string[]) => (calls.push(args), { status: 0, out: 'OK workspace:70\n' });
    const stateFile = path.join(dir, 'watch.json');
    let now = Date.now();
    const start = (alive: (pid: number) => boolean) =>
      startWatch({ cmux, log: () => {}, stateFile, runs: alive, now: () => now });
    expect(start(() => false)).toBe(0);
    expect(calls).toEqual([['workspace', 'create', '--focus', 'false', '--env', 'VDX_WATCH=1']]);
    // Every tab of a cmux just started asks at once: one tab.
    expect(start(() => false)).toBe(0);
    expect(calls).toHaveLength(1);
    // A minute on, with no watcher running, it is asked again; while one runs — never.
    now += 61_000;
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ pid: 99, started: 1, workspace: 'workspace:70', memory: emptyMemory() }),
    );
    expect(start((pid) => pid === 99)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(start(() => false)).toBe(0);
    expect(calls).toHaveLength(2);
  });

  // m3, 2026-12-21: `ps` printed past node's 1 MiB, listProcesses threw ENOBUFS, and the watcher was gone.
  it('a pass that throws: said once, the watch goes on, and the next pass that reads opens the tab', () => {
    const { cmux, calls } = fakeCmux();
    const said: string[] = [];
    let pass = 0;
    const local = () => {
      if (pass++ < 2) throw new Error('spawnSync ps ENOBUFS');
      return [session()];
    };
    expect(watch({ ...config, passes: 4 }, deps({ cmux, local, log: (l) => said.push(l) }))).toBe(0);
    expect(said.filter((l) => l.includes('ENOBUFS'))).toEqual([
      '  ✗ a pass failed — spawnSync ps ENOBUFS; the watch goes on, the next pass in 5 s',
    ]);
    expect(calls.filter((c) => c[0] === 'workspace' && c[1] === 'create')).toHaveLength(1);
  });

  // nas-info `watch-tabs-without-description`: a watcher's tab had neither 👑 HQ nor the topic.
  it('a tab carries the topic of its session and follows it; one the person set, or an unknown topic, is left alone', () => {
    const c = fakeCmux();
    let pass = 0;
    const long = 'я'.repeat(201);
    const topics = [undefined, null, 'a_b', 'a_b', 'a_b', long, 'next', 'next', null];
    // The person's own words from the seventh pass on: neither a new topic nor none touches them.
    const mine = () => void ((c.tabs[1] as { description: string | null }).description = 'my own words');
    const local = () => {
      const topic = topics[pass++];
      if (pass === 7) mine();
      return [session({ openAt: pass > 2 ? ['m3'] : [], ...(topic === undefined ? {} : { topic }) })];
    };
    const kept = () => fs.readdirSync(path.join(dir, 'descriptions'));
    expect(watch({ ...config, passes: 6 }, deps({ cmux: c.cmux, local }))).toBe(0);
    const id = 'ID-workspace:60';
    // Python's cut in nas-info's cmux-topics.py: 200 characters and «…».
    expect(c.describedBy()).toEqual([
      [id, '--action', 'set-description', '--description', 'a\\_b'],
      [id, '--action', 'set-description', '--description', `${'я'.repeat(200)}…`],
    ]);
    expect(kept()).toHaveLength(1);
    expect(watch({ ...config, passes: 3 }, deps({ cmux: c.cmux, local, pid: 4243 }))).toBe(0);
    expect(c.describedBy()).toHaveLength(2);
  });

  it('a description the person removed stays removed while the topic is the same; no topic — ours goes', () => {
    const c = fakeCmux();
    let topic: string | null = 'one';
    let shown = false;
    const local = () => [session({ topic, openAt: shown ? ['m3'] : [] })];
    watch({ ...config, passes: 2 }, deps({ cmux: c.cmux, local }));
    shown = true;
    watch({ ...config, passes: 1 }, deps({ cmux: c.cmux, local }));
    expect(c.describedBy()).toHaveLength(1);
    (c.tabs[1] as { description: string | null }).description = null;
    watch({ ...config, passes: 2 }, deps({ cmux: c.cmux, local }));
    expect(c.describedBy()).toHaveLength(1);
    topic = 'two';
    watch({ ...config, passes: 1 }, deps({ cmux: c.cmux, local }));
    topic = null;
    watch({ ...config, passes: 1 }, deps({ cmux: c.cmux, local }));
    expect(c.describedBy().map((x) => x.slice(2))).toEqual([
      ['set-description', '--description', 'one'],
      ['set-description', '--description', 'two'],
      ['clear-description'],
    ]);
    expect(fs.readdirSync(path.join(dir, 'descriptions'))).toEqual([]);
  });

  // lft, 2026-12-17: every tab closed with cmux, and the owner put 16 back into their groups by hand.
  it('a tab comes back in the group the person kept it in — by name, made again when cmux lost it', () => {
    const hq = { ref: 'workspace_group:8', name: 'HQ', members: [] as string[] };
    const c = fakeCmux(0, [hq]);
    let created = 1;
    let shown = false;
    const local = () => [session({ created, openAt: shown ? ['m3'] : [] })];
    const run = (passes: number) => watch({ ...config, remoteEvery: 1, passes }, deps({ cmux: c.cmux, local }));
    run(2);
    shown = true;
    hq.members.push('workspace:60');
    run(1);
    // cmux gone with its tabs and groups; the session back after a reboot — another one under the same name.
    c.tabs.splice(1);
    c.others.splice(0);
    created = 2;
    shown = false;
    run(2);
    const creates = c.calls.filter((x) => x[0] === 'workspace' && x[1] === 'create');
    expect(creates).toHaveLength(2);
    expect(creates[0]).toContain('workspace_group:5');
    expect(creates[1]).not.toContain('--group');
    expect(c.calls).toContainEqual(['workspace-group', 'create', '--name', 'HQ', '--from', 'workspace:61']);
    expect(c.others).toEqual([{ ref: 'workspace_group:70', name: 'HQ', members: ['workspace:61'] }]);
    // The group there again: the next one goes into it.
    c.tabs.splice(1);
    created = 3;
    run(2);
    expect(c.calls.filter((x) => x[1] === 'create' && x[0] === 'workspace')[2]).toContain('workspace_group:70');
  });

  it('seenGroups: back in «tmux» — forgotten; in no group — kept; a week unseen — forgotten', () => {
    const tab = { id: 'W-1', ref: 'workspace:9', key: keyOf(session()) };
    const place = 'm3\tproj@m3';
    const ws = [{ id: 'W-1', ref: 'workspace:9' }];
    const seen = (before: Record<string, { name: string; at: number }>, name: string | null, now = 1_000) =>
      seenGroups(before, [tab], ws, name ? [{ name, ref: 'g', members: ['workspace:9'] }] : [], now);
    const inHq = seen({}, 'HQ');
    expect(inHq).toEqual({ [place]: { name: 'HQ', at: 1_000 } });
    expect(seen(inHq, null)).toEqual(inHq);
    expect(seen(inHq, 'tmux')).toEqual({});
    expect(seen(inHq, null, 1_000 + 8 * 86_400_000)).toEqual({});
  });

  it('cmux that does not say which tab this is: exit 4, nothing opened', () => {
    const said: string[] = [];
    expect(watch(config, deps({ cmux: () => ({ status: 1, out: 'Error' }), log: (l) => said.push(l) }))).toBe(4);
    expect(said[0]).toContain('cmux did not say which tab this is');
  });
});

// nas-info `watch-pid-reused-after-reboot`: pids start over after a reboot, and watch.json does not. Real processes.
describe('the pid in watch.json: a watcher, or whoever took its number', () => {
  const VDX = path.resolve(__dirname, '..', '..', 'bin', 'vdx.cjs');
  let home: string;
  let project: string;
  const started: ReturnType<typeof spawn>[] = [];
  const run = (cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) => {
    const child = spawn(cmd, args, { stdio: 'ignore', ...opts });
    started.push(child);
    return child.pid!;
  };
  const until = (check: () => boolean, ms = 15_000) => {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end) spawnSync('sleep', ['0.1']);
    return check();
  };
  const cwdOf = (pid: number) =>
    fs.existsSync(`/proc/${pid}/cwd`)
      ? fs.readlinkSync(`/proc/${pid}/cwd`)
      : spawnSync('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn'], { encoding: 'utf8' }).stdout.match(
          /^n(.*)$/m,
        )?.[1];
  const stateFile = () => path.join(home, '.local', 'state', 'vdx', 'watch.json');
  const state = () => JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as { pid: number };
  const writePid = (pid: number) => {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify({ pid, started: 1, workspace: null, memory: emptyMemory() }));
  };
  const cmuxCalls = () => fs.readFileSync(path.join(home, 'cmux.log'), 'utf8');
  /** A cmux tab with a home, a tmux server and a cmux of its own. */
  const env = (): NodeJS.ProcessEnv => ({
    PATH: process.env['PATH'],
    HOME: home,
    TMUX_TMPDIR: home,
    CMUX_SURFACE_ID: 'SURF-1',
    CMUX_BUNDLED_CLI_PATH: path.join(home, 'cmux'),
    VDX_OFFLINE: '1',
  });
  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-watcher-')));
    project = path.join(home, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(home, 'cmux.log'), '');
    fs.writeFileSync(
      path.join(home, 'cmux'),
      `#!/bin/sh\necho "$*" >> "$HOME/cmux.log"\ncase "$1 $2" in\n` +
        `identify*) echo '${identify('workspace:50')}';;\n` +
        `'workspace-group list') echo '${groupList({ ref: 'workspace_group:5', name: 'tmux', members: ['workspace:50'] })}';;\n` +
        `'workspace list') echo '{"workspaces":[]}';;\n` +
        `'workspace create') echo 'OK workspace:70';;\nesac\n`,
      { mode: 0o755 },
    );
  });
  afterEach(() => {
    for (const c of started.splice(0)) c.kill('SIGKILL');
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('watcherRuns: a watcher by its command, from the package and from a clone; no other process', () => {
    const like = (...args: string[]) => run(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', '--', ...args]);
    expect(watcherRuns(like('/opt/bin/vdx', 'ai', '--watch'))).toBe(true);
    expect(watcherRuns(like('src/index.ts', 'ai', '--watch'))).toBe(true);
    expect(watcherRuns(like('/opt/bin/vdx', 'ai', '--watch', '--detach'))).toBe(false);
    expect(watcherRuns(run('sleep', ['30']))).toBe(false);
    expect(watcherRuns(2 ** 30)).toBe(false);
  });

  it('starts over the pid of another process, stands in no project, and a second one gives way to it', () => {
    writePid(run('sleep', ['30']));
    const pid = run(process.execPath, [VDX, 'ai', '--watch'], { cwd: project, env: env() });
    expect(until(() => state().pid === pid)).toBe(true);
    expect(cwdOf(pid)).toBe(home);
    // watch.json has the fields a vdx before 0.86 wrote: beside a live watcher nothing starts.
    const vdx = (...args: string[]) =>
      spawnSync(process.execPath, [VDX, 'ai', '--watch', ...args], { env: env(), encoding: 'utf8', timeout: 15_000 });
    expect(vdx().stderr).toContain(`already runs (pid ${pid}`);
    expect(vdx('--detach').status).toBe(0);
    expect(cmuxCalls()).not.toContain('workspace create');
  }, 60_000);

  it('--detach over the pid of another process opens the tab: by the line in ~/.zshrc, without one — with a command', () => {
    writePid(run('sleep', ['30']));
    const detach = () => spawnSync(process.execPath, [VDX, 'ai', '--watch', '--detach'], { env: env() }).status;
    expect(detach()).toBe(0);
    expect(cmuxCalls()).toMatch(/^workspace create --focus false --env VDX_WATCH=1 --command .*ai --watch\n$/);
    fs.rmSync(`${stateFile()}.start`);
    fs.writeFileSync(path.join(home, 'cmux.log'), '');
    fs.writeFileSync(path.join(home, '.zshrc'), 'if [[ $VDX_WATCH == 1 ]]; then vdx ai --watch; fi\n');
    expect(detach()).toBe(0);
    expect(cmuxCalls()).toBe('workspace create --focus false --env VDX_WATCH=1\n');
  }, 60_000);
});

// `vdx ai --hq` on m3, 2026-12-01: 7 s between its new-session and its attach, and the watcher gave the session a tab of
// its own meanwhile — a second one beside the HQ tab (DL #6).
describe('attachingSeat: a start under way marks its session as shown at its seat', () => {
  it('the seat while the mark is fresh; none when it is old, from the future, or not a machine', () => {
    const now = 1_800_000_000_000;
    expect(attachingSeat(`m3 ${now - 7_000}`, now)).toBe('m3');
    expect(attachingSeat(`lft ${now - 179_000}`, now)).toBe('lft');
    expect(attachingSeat(`m3 ${now - 181_000}`, now)).toBeNull();
    expect(attachingSeat(`m3 ${now + 5_000}`, now)).toBeNull();
    expect(attachingSeat('', now)).toBeNull();
    expect(attachingSeat(`ssh:10.0.0.2 ${now}`, now)).toBeNull();
  });
});
