import { beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectDirName } from '../../src/conversations.ts';
import { ENOUGH_SESSIONS, type ProjectReport, renderPlugins, type Row, runPlugins } from '../../src/plugins.ts';
import { estimateTokens, serverItem, skillEntries, skillItem, toolItem } from '../../src/plugins-scan.ts';
import { tmpDir } from './tmp.ts';

/*
 * Entries as Claude Code 2.1.358 writes them (shapes read off a real transcript, 2026-12-28), with invented names.
 * `helper` has skills only, `watcher` works by hooks, `bridge` brings an MCP server.
 */
let home: string;
let project: string;
let clock: number;
let ids: number;

const line = (o: object) => JSON.stringify(o);
const stamp = () => new Date(Date.UTC(2026, 11, 1) + clock++ * 60_000).toISOString();
const uuid = () => `00000000-0000-4000-8000-${String(ids++).padStart(12, '0')}`;
const entry = (o: object) =>
  line({ parentUuid: null, isSidechain: false, ...o, uuid: uuid(), timestamp: stamp(), entrypoint: 'cli' });
const attachment = (a: object) => entry({ type: 'attachment', attachment: a });

const SKILLS: Record<string, string> = {
  'helper:tidy': 'Tidies a folder.\nTRIGGER when: the folder is a mess.',
  'helper:sort': 'Sorts what is in it.',
  'watcher:look': 'Looks at the log.',
  'anthropic-skills:slides': 'Makes slides.',
  'bundled-chart': 'Draws a chart. '.repeat(40),
};
const skillListing = (skills = SKILLS, isInitial = true) =>
  attachment({
    type: 'skill_listing',
    content: Object.entries(skills)
      .map(([name, text]) => `- ${name}: ${text}`)
      .join('\n'),
    names: Object.keys(skills),
    skillCount: Object.keys(skills).length,
    isInitial,
  });
const TOOLS = ['CronCreate', 'mcp__plugin_bridge_wire__call', 'mcp__screen__click', 'mcp__screen__type'];
const deferred = (tools = TOOLS) =>
  attachment({
    type: 'deferred_tools_delta',
    addedNames: tools,
    addedLines: tools,
    removedNames: [],
    surfacedDefinitions: [],
  });
const SCREEN_TEXT = 'Click only what the person asked for. '.repeat(20);
const instructions = (
  servers: Record<string, string> = { 'plugin:bridge:wire': '## wire\nCalls.', screen: SCREEN_TEXT },
) =>
  attachment({
    type: 'mcp_instructions_delta',
    addedNames: Object.keys(servers),
    addedBlocks: Object.values(servers),
    removedNames: [],
  });
const HOOK_COMMAND = '"${CLAUDE_PLUGIN_ROOT}/scripts/start.sh"';
const hookText = (text: string, command = HOOK_COMMAND) =>
  attachment({
    type: 'hook_success',
    hookName: 'SessionStart:startup',
    hookEvent: 'SessionStart',
    content: '',
    stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }),
    stderr: '',
    exitCode: 0,
    command,
  });
const shape = (tools: { name: string }[]) =>
  line({ type: 'api-request-shape', sessionId: 's', shapeHash: 'h', timestamp: stamp(), shape: { system: [], tools } });
const prompt = (text: string) => entry({ type: 'user', message: { role: 'user', content: text } });
const typed = (name: string) =>
  prompt(`<command-message>${name}</command-message>\n<command-name>/${name}</command-name>`);
const call = (id: string, name: string, input: object = {}, message = `msg_${id}`) =>
  entry({
    type: 'assistant',
    message: { id: message, role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${id}`, name, input }] },
  });
const answer = (text = 'Done.') =>
  entry({ type: 'assistant', message: { id: `msg_${ids}`, role: 'assistant', content: [{ type: 'text', text }] } });
const start = () => [hookText('Rules.'), prompt('Go.'), deferred(), instructions(), skillListing()];

const folder = (p = project) => path.join(home, '.claude', 'projects', projectDirName(p));
/** A session's transcript; the later it is written the newer it is. */
const session = (lines: string[], p = project, id = uuid()): string => {
  const file = path.join(folder(p), `${id}.jsonl`);
  fs.mkdirSync(folder(p), { recursive: true });
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const at = new Date(Date.UTC(2026, 11, 1) + clock++ * 60_000);
  fs.utimesSync(file, at, at);
  return file;
};
const sessions = (n: number, lines: () => string[] = () => [...start(), answer()]) =>
  Array.from({ length: n }, () => session(lines()));

const plugin = (name: string, files: Record<string, unknown> = {}) => {
  const dir = path.join(home, '.claude', 'plugins', 'cache', 'market', name, '1.0.0');
  const all = { '.claude-plugin/plugin.json': { name, version: '1.0.0' }, ...files };
  for (const [f, content] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), JSON.stringify(content));
  }
  return { [`${name}@market`]: [{ scope: 'user', installPath: dir, version: '1.0.0' }] };
};
const HOOKS = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: HOOK_COMMAND }] }] } };

const ctx = () => ({ env: {}, home });
const run = async (asked = 30, projects = [project]) => runPlugins({ projects, all: false, sessions: asked }, ctx());
const report = async (asked = 30): Promise<ProjectReport> => (await run(asked)).projects[0]!;
const row = (r: ProjectReport, name: string): Row | undefined => r.rows.find((x) => x.name === name);

beforeEach(() => {
  home = tmpDir('vdx-plugins-');
  project = path.join(home, 'work', 'app');
  clock = 0;
  ids = 0;
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [project]: {} } }));
  fs.writeFileSync(
    path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        ...plugin('helper'),
        ...plugin('watcher', { 'hooks/hooks.json': HOOKS }),
        ...plugin('bridge', { '.mcp.json': { mcpServers: { wire: {} } } }),
      },
    }),
  );
});

describe('whose a tool, a server and a skill is', () => {
  it("a plugin's server and skill are the plugin's, under every spelling Claude Code uses", () => {
    expect(serverItem('plugin:bridge:wire')).toBe('plugin:bridge');
    expect(toolItem('mcp__plugin_claude-helper_docs__get_page')).toBe('plugin:claude-helper');
    expect(serverItem('claude.ai Some Docs')).toBe('mcp:claude_ai_Some_Docs');
    expect(toolItem('mcp__claude_ai_Some_Docs__read')).toBe('mcp:claude_ai_Some_Docs');
    expect(toolItem('Bash')).toBeNull();
    expect(skillItem('helper:tidy')).toBe('plugin:helper');
    expect(skillItem('anthropic-skills:slides')).toBe('skill:anthropic-skills:slides');
    expect(skillItem('apps/web:deploy')).toBe('skill:apps/web:deploy');
  });

  it('cuts the listing at the names, though a text has lines and dashes of its own', () => {
    const text = '- a:b: One.\n- not a skill: said so\n  more\n- c (alias): Two.';
    expect([...skillEntries(text, ['a:b', 'c'])]).toEqual([
      ['a:b', '- a:b: One.\n- not a skill: said so\n  more\n'],
      ['c', '- c (alias): Two.'],
    ]);
  });
});

describe('the price at the start', () => {
  it('is what the session was told of each plugin, server and skill, by parts', async () => {
    const schema = { name: 'mcp__screen__shot', description: 'Takes a picture.', input_schema: { type: 'object' } };
    session([...start(), shape([{ name: 'Bash' }, schema]), answer()]);
    const r = await report();
    const tokens = (...texts: string[]) => Math.round(texts.reduce((n, t) => n + estimateTokens(t), 0));
    expect(row(r, 'helper')).toMatchObject({
      kind: 'plugin',
      id: 'helper@market',
      tokens: tokens(`- helper:tidy: ${SKILLS['helper:tidy']}\n- helper:sort: ${SKILLS['helper:sort']}\n`),
    });
    expect(row(r, 'screen')).toMatchObject({
      kind: 'mcp',
      parts: { tools: tokens(TOOLS[2]!, TOOLS[3]!, JSON.stringify(schema)), instructions: tokens(SCREEN_TEXT) },
    });
    expect(row(r, 'bridge')).toMatchObject({ kind: 'plugin', tokens: tokens(TOOLS[1]!, '## wire\nCalls.') });
    // The hook's text is the plugin's whose hooks.json has the command.
    expect(row(r, 'watcher')?.parts).toMatchObject({ hooks: tokens('Rules.') });
    expect(row(r, 'anthropic-skills:slides')).toMatchObject({ kind: 'skill', origin: 'account' });
    expect(r.unplaced_hooks).toBe(0);
    expect(r.window.start_tokens).toBeGreaterThan(0);
  });

  it('counts a thing once, though a compaction lists everything again, and a server that connected later', async () => {
    session([...start(), answer()]);
    const once = await report();
    session([
      ...start(),
      answer(),
      deferred(['mcp__late__go']),
      skillListing(SKILLS, false),
      deferred(),
      instructions(),
      hookText('Rules.'),
      hookText('Said after a compaction.', '"${CLAUDE_PLUGIN_ROOT}/later.sh"'),
      answer(),
    ]);
    const again = await report();
    expect(again.unplaced_hooks).toBe(0); // said later, not at the start
    for (const name of ['helper', 'watcher', 'bridge', 'screen'])
      expect(row(again, name)?.tokens, name).toBe(row(once, name)?.tokens);
    expect(row(again, 'late')?.tokens).toBe(Math.round(estimateTokens('mcp__late__go')));
  });

  it('takes a hook text as the session got it: a long one is cut to a preview, and the rest is in a file', async () => {
    const long = 'Rule after rule. '.repeat(3000);
    const cut = `<persisted-output>\nOutput too large (50KB). Full output saved to: /tmp/x.txt\n\nPreview (first 2KB):\n${long.slice(0, 2000)}\n...\n</persisted-output>`;
    const given = (content: string[]) =>
      attachment({ type: 'hook_additional_context', content, hookName: 'SessionStart', hookEvent: 'SessionStart' });
    const hooks = async () => row(await report(), 'watcher')?.parts?.hooks;
    // JSON on stdout: the entry of the hook has it whole, the next one what was given.
    session([hookText(long), given(['Of another hook.', cut]), ...start().slice(1), answer()]);
    expect(await hooks()).toBe(Math.round(estimateTokens(cut)));
    // Plain text on stdout: the hook's own entry has both.
    const plain = JSON.parse(hookText('')) as { attachment: object };
    session([
      line({ ...plain, attachment: { ...plain.attachment, stdout: long, content: cut } }),
      ...start().slice(1),
      answer(),
    ]);
    expect(await hooks()).toBe(Math.round(estimateTokens(cut)));
  });

  it("says how much of the hooks' text has no known plugin", async () => {
    session([hookText('Somebody says this. '.repeat(10), '"${CLAUDE_PLUGIN_ROOT}/gone.sh"'), ...start(), answer()]);
    const r = await run();
    expect(r.projects[0]!.unplaced_hooks).toBe(Math.round(estimateTokens('Somebody says this. '.repeat(10))));
    expect(renderPlugins(r, home)).toContain("tokens of session-start hooks: which plugin's, is not known");
  });
});

describe('the calls', () => {
  it('counts tools, skills run and typed, agents and those of subagents', async () => {
    const file = session([
      ...start(),
      typed('helper:tidy'),
      call('1', 'Skill', { skill: 'helper:sort' }),
      call('2', 'mcp__screen__click', { x: 1 }),
      call('3', 'Agent', { subagent_type: 'watcher:guard', prompt: 'x' }),
      call('4', 'Bash', { command: 'ls' }),
      typed('mcp'), // a command of Claude Code: no skill of that name is listed
      typed('bundled-chart'),
    ]);
    const below = path.join(file.slice(0, -'.jsonl'.length), 'subagents');
    fs.mkdirSync(below, { recursive: true });
    fs.writeFileSync(path.join(below, 'agent-a1.jsonl'), call('5', 'mcp__plugin_bridge_wire__call') + '\n');
    const r = await report();
    const calls = Object.fromEntries(r.rows.filter((x) => x.calls > 0).map((x) => [x.name, x.calls]));
    expect(calls).toEqual({ helper: 2, screen: 1, watcher: 1, bridge: 1, 'bundled-chart': 1 });
    expect(row(r, 'helper')).toMatchObject({ verdict: 'called', sessions_called: 1 });
    expect(row(r, 'mcp')).toBeUndefined();
  });

  it('counts a call once: a fork copies the entries, and one answer may have two calls', async () => {
    const both = [call('a', 'mcp__screen__click', {}, 'msg_one'), call('b', 'mcp__screen__type', {}, 'msg_one')];
    session([...start(), ...both]);
    session([...start(), ...both, call('c', 'mcp__screen__click')]);
    expect(row(await report(), 'screen')?.calls).toBe(3);
  });

  it('does not take a text that quotes a command or a call for one', async () => {
    session([
      ...start(),
      prompt('See <command-name>/helper:tidy</command-name> in the log.'),
      answer(call('q', 'mcp__screen__click')),
    ]);
    const r = await report();
    expect(row(r, 'helper')?.calls).toBe(0);
    expect(row(r, 'screen')?.calls).toBe(0);
  });

  it('finds a call past a line longer than a piece of the file it reads', async () => {
    session([...start(), answer('ы'.repeat(1_700_000)), call('z', 'mcp__screen__click')]);
    expect(row(await report(), 'screen')?.calls).toBe(1);
  });

  it('finds a call whose line two pieces of the file share', async () => {
    const [before, asked] = [start(), call('y', 'mcp__screen__click')];
    const head = Buffer.byteLength([...before, answer('')].join('\n') + '\n');
    // The call's line starts 100 bytes before the first piece ends.
    session([...before, answer('x'.repeat((1 << 20) - 100 - head)), asked, answer('z'.repeat(1 << 20))]);
    const r = await report();
    expect(r.unread).toEqual([]);
    expect(row(r, 'screen')?.calls).toBe(1);
  });

  it("counts a program's calls, and not its run as a session", async () => {
    sessions(3);
    const sdk = (l: string) => l.replace('"entrypoint":"cli"', '"entrypoint":"sdk-cli"');
    session([...start(), call('p', 'mcp__screen__click')].map(sdk));
    const r = await report();
    expect(r.window).toMatchObject({ sessions: 3, automated: 1 });
    expect(row(r, 'screen')).toMatchObject({ calls: 1, sessions_on: 3 });
  });
});

describe('what is offered to be switched off', () => {
  it('a thing never called, with the move for its kind; one that works by hooks is not', async () => {
    sessions(ENOUGH_SESSIONS);
    const r = await report();
    expect(row(r, 'watcher')).toMatchObject({ calls: 0, verdict: 'unseen', unseen: ['hooks'] });
    expect(row(r, 'screen')?.verdict).toBe('switch-off?');
    const moves: Record<string, string> = Object.fromEntries(r.offers.map((o) => [o.names[0]!, o.move]));
    expect(moves['screen']).toBe(
      '/mcp → screen → Disable, in a session of the project, on each machine it is worked on',
    );
    expect(moves['bundled-chart']).toBe(
      `"skillOverrides": {"bundled-chart":"user-invocable-only"} in ${path.join(project, '.claude/settings.json')}`,
    );
    expect(Object.keys(moves)).not.toContain('watcher@market');
    const text = renderPlugins(await run(), home);
    expect(text).toMatch(/watcher .* works by hooks: calls do not show it/);
    expect(text).toContain(`not called once in the ${ENOUGH_SESSIONS} sessions that had it`);
    expect(text).toContain('estimated from characters');
  });

  it('a plugin of skills only goes by a command, run in the project', async () => {
    const many = { ...SKILLS, 'helper:tidy': 'Tidies a folder. '.repeat(40) };
    sessions(ENOUGH_SESSIONS, () => [prompt('Go.'), skillListing(many), answer()]);
    expect((await report()).offers.find((o) => o.names[0] === 'helper@market')?.move).toBe(
      `cd ${project} && claude plugin disable helper@market --scope project`,
    );
  });

  it('few sessions are too little data, not a reason', async () => {
    sessions(ENOUGH_SESSIONS - 1);
    const r = await report();
    expect(row(r, 'screen')).toMatchObject({ calls: 0, verdict: 'few' });
    expect(r.offers).toEqual([]);
    expect(renderPlugins(await run(), home)).toContain('too little data');
  });

  it('a plugin that came yesterday is judged by the sessions that had it', async () => {
    sessions(ENOUGH_SESSIONS, () => [
      prompt('Go.'),
      skillListing({ 'bundled-chart': SKILLS['bundled-chart']! }),
      answer(),
    ]);
    sessions(2);
    const r = await report();
    expect(r.window.sessions).toBe(ENOUGH_SESSIONS + 2);
    expect(row(r, 'screen')).toMatchObject({ sessions_on: 2, verdict: 'few' });
    expect(row(r, 'bundled-chart')?.verdict).toBe('switch-off?');
  });

  it('a thing the newest sessions start without is off already', async () => {
    sessions(ENOUGH_SESSIONS);
    sessions(5, () => [prompt('Go.'), skillListing(), answer()]);
    const r = await report();
    expect(row(r, 'screen')?.verdict).toBe('gone');
    expect(r.offers.flatMap((o) => o.names)).not.toContain('screen');
  });

  it.skipIf(process.getuid?.() === 0)('a transcript that was not read makes no zero, and is named', async () => {
    const files = sessions(ENOUGH_SESSIONS + 1);
    fs.chmodSync(files[3]!, 0o000);
    try {
      const r = await report();
      expect(r.unread).toEqual([`${files[3]}: not read`]);
      expect(row(r, 'screen')).toMatchObject({ calls: 0, verdict: 'unread' });
      expect(r.offers).toEqual([]);
      expect(renderPlugins(await run(), home)).toContain(`✗ not read: ${files[3]}`);
    } finally {
      fs.chmodSync(files[3]!, 0o644);
    }
  });

  it('a broken line is a call it may have missed; the unfinished last one of a running session is not', async () => {
    const files = sessions(ENOUGH_SESSIONS);
    const cut = call('x', 'mcp__screen__click').slice(0, -9);
    fs.appendFileSync(files[0]!, cut);
    expect(row(await report(), 'screen')?.verdict).toBe('switch-off?');
    fs.appendFileSync(files[0]!, '\n' + answer() + '\n');
    const r = await report();
    expect(r.unread).toEqual([`${files[0]}: 1 line not JSON`]);
    expect(row(r, 'screen')?.verdict).toBe('unread');
  });
});

describe('which sessions are a project’s', () => {
  it('one moved onto the desk is one project: both names, the link and the folder', async () => {
    const desk = path.join(home, 'desk', 'app');
    session([...start(), call('old', 'mcp__screen__click')]); // under the old path, a folder then
    fs.mkdirSync(path.dirname(desk));
    fs.renameSync(project, desk);
    fs.symlinkSync(desk, project);
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [project]: {}, [desk]: {} } }));
    session([...start(), call('new', 'mcp__screen__click')], desk);
    // One conversation in both folders: the longer copy is the whole one, whichever was written later.
    const twice = [...start(), call('twice', 'mcp__screen__click')];
    session([...twice, call('more', 'mcp__screen__click')], project, '00000000-0000-4000-8000-0000000000aa');
    session(twice, desk, '00000000-0000-4000-8000-0000000000aa');
    for (const named of [project, desk]) {
      const [r] = (await run(30, [named])).projects;
      expect(r, named).toMatchObject({ project: desk, also: [project], window: { sessions: 3 } });
      expect(row(r!, 'screen')?.calls, named).toBe(4);
    }
    const all = await runPlugins({ projects: [], all: true, sessions: 30 }, ctx());
    expect(all.projects.map((p) => p.project)).toEqual([desk]);
  });

  it('--all takes a folder the config does not name, and says which are not here any more', async () => {
    const other = path.join(home, 'work', 'other');
    const erased = path.join(home, 'work', 'erased');
    fs.mkdirSync(other);
    const here = (p: string) =>
      line({ type: 'user', cwd: p, entrypoint: 'cli', message: { role: 'user', content: 'x' } });
    session([here(other), answer()], other);
    session([here(erased), answer()], erased);
    session([...start(), answer()]);
    const all = await runPlugins({ projects: [], all: true, sessions: 30 }, ctx());
    expect(all.projects.map((p) => p.project)).toEqual([project, other]);
    expect(all.gone).toEqual([erased]);
  });

  it('looks at the newest sessions it was asked for, and names the time they cover', async () => {
    session([...start(), call('early', 'mcp__screen__click')]);
    sessions(4);
    const r = await report(3);
    expect(r.window).toMatchObject({ asked: 3, sessions: 3 });
    expect(row(r, 'screen')?.calls).toBe(0);
    expect(r.window.from! < r.window.to!).toBe(true);
    expect(renderPlugins(await run(30), home)).toContain(
      '5 sessions, 2026-12-01 … 2026-12-01 — all there are, 30 asked for',
    );
  });
});

describe('what is called nowhere, over all projects', () => {
  const HELPER = { ...SKILLS, 'helper:tidy': 'Tidies a folder. '.repeat(40) };
  const begun = () => [prompt('Go.'), deferred(), instructions(), skillListing(HELPER)];
  /** `n` projects with `each` sessions; `more` — what the last session of a project does besides. */
  const projects = (n: number, each: number, more: (i: number) => string[] = () => []): string[] => {
    const dirs = Array.from({ length: n }, (_, i) => path.join(home, 'work', `p${i}`));
    for (const [i, dir] of dirs.entries()) {
      fs.mkdirSync(dir, { recursive: true });
      for (let k = 0; k < each; k++) session([...begun(), ...(k === each - 1 ? more(i) : []), answer()], dir);
    }
    fs.writeFileSync(
      path.join(home, '.claude.json'),
      JSON.stringify({ projects: Object.fromEntries(dirs.map((d) => [d, {}])) }),
    );
    return dirs;
  };
  const every = () => runPlugins({ projects: [], all: true, sessions: 30 }, ctx());
  const settings = () => path.join(home, '.claude', 'settings.json');

  it('is one line with one move, and no line in each project; one that works by hooks is not', async () => {
    projects(2, ENOUGH_SESSIONS);
    const all = await every();
    const moves: Record<string, string> = Object.fromEntries(all.everywhere.map((o) => [o.names[0]!, o.move]));
    expect(moves).toEqual({
      'helper@market': 'claude plugin disable helper@market --scope user',
      screen: `"deniedMcpServers": [{"serverName":"screen"}] in ${settings()}`,
      'bundled-chart': `"skillOverrides": {"bundled-chart":"user-invocable-only"} in ${settings()}`,
    });
    expect(all.everywhere[0]!.text).toContain(`${2 * ENOUGH_SESSIONS} sessions of 2 projects`);
    expect(all.projects.flatMap((p) => p.offers)).toEqual([]);
    expect(renderPlugins(all, home)).toMatch(/2 projects, 20 sessions[^]*Switch off for all of them\?[^]*screen/);
  });

  it('counts sessions over the projects: a few in each are enough together, fewer than that are not', async () => {
    projects(4, 3);
    expect((await every()).everywhere.map((o) => o.names[0])).toContain('screen');
    for (const d of [0, 1]) fs.rmSync(folder(path.join(home, 'work', `p${d}`)), { recursive: true });
    expect((await every()).everywhere).toEqual([]);
  });

  it('leaves to the project what is its own, or on in it alone, and a plugin of hooks whatever it costs', async () => {
    const LOUD = { 'watcher:look': 'Looks at the log. '.repeat(40), mine: 'Does our own thing. '.repeat(40) };
    const dirs = projects(3, ENOUGH_SESSIONS);
    for (const d of dirs) {
      fs.mkdirSync(path.join(d, '.claude', 'skills', 'mine'), { recursive: true });
      for (let k = 0; k < ENOUGH_SESSIONS; k++)
        session(
          [prompt('Go.'), ...(d === dirs[0] ? [deferred(), instructions()] : []), skillListing(LOUD), answer()],
          d,
        );
    }
    const all = await every();
    expect(all.everywhere).toEqual([]);
    const offered = all.projects.map((p) => p.offers.flatMap((o) => o.names));
    expect(offered).toEqual([expect.arrayContaining(['mine', 'screen']), ['mine'], ['mine']]);
    expect(all.projects.map((p) => row(p, 'watcher')?.verdict)).toEqual(['unseen', 'unseen', 'unseen']);
  });

  it('does not hide a skill for the user when a project has one of its own by that name', async () => {
    const dirs = projects(3, ENOUGH_SESSIONS, (i) => (i === 0 ? [call('b', 'Skill', { skill: 'bundled-chart' })] : []));
    fs.mkdirSync(path.join(dirs[0]!, '.claude', 'skills', 'bundled-chart'), { recursive: true });
    const all = await every();
    expect(row(all.projects[0]!, 'bundled-chart')).toMatchObject({ origin: 'project', calls: 1 });
    expect(all.everywhere.flatMap((o) => o.names)).not.toContain('bundled-chart');
    expect(all.projects.map((p) => p.offers.flatMap((o) => o.names))).toEqual([
      [],
      ['bundled-chart'],
      ['bundled-chart'],
    ]);
  });

  it('a plugin called in one project of ten stays there; in one of five it is asked project by project', async () => {
    const calls = (i: number) => (i === 3 ? [call('t', 'Skill', { skill: 'helper:tidy' })] : []);
    const dirs = projects(10, 2, calls);
    const helper = (await every()).everywhere.find((o) => o.names[0] === 'helper@market');
    expect(helper?.text).toContain('called only in p3 (1)');
    expect(helper?.move).toBe(
      'claude plugin disable helper@market --scope user && ' +
        `(cd ${dirs[3]!} && claude plugin enable helper@market --scope project)`,
    );
    for (const d of dirs.slice(5)) fs.rmSync(folder(d), { recursive: true });
    expect((await every()).everywhere.flatMap((o) => o.names)).not.toContain('helper@market');
  });

  it('a server called in one project of ten goes in the others: a denial for the user holds there too', async () => {
    projects(10, 2, (i) => (i === 3 ? [call('c', 'mcp__screen__click')] : []));
    const screen = (await every()).everywhere.find((o) => o.names[0] === 'screen');
    expect(screen?.text).toContain('called only in p3 (1)');
    expect(screen?.move).toBe('/mcp → screen → Disable, in a session of each of the other 9, on each machine');
  });

  it('nothing is said to be called nowhere while a transcript is not read, or when not all are asked for', async () => {
    const dirs = projects(2, ENOUGH_SESSIONS);
    expect((await run(30, dirs)).everywhere).toEqual([]);
    session([...begun(), '{"type":"assistant","message":{"content":[{"type":"tool_use","id"', answer()], dirs[1]);
    const all = await every();
    expect(all.projects.flatMap((p) => p.unread)).toHaveLength(1);
    expect(all.everywhere).toEqual([]);
    expect(all.projects.find((p) => p.project === dirs[0])?.offers.flatMap((o) => o.names)).toContain('screen');
  });
});

describe('vdx plugins', () => {
  const BIN = path.resolve(__dirname, '..', '..', 'bin', 'vdx.cjs');
  const vdx = (...args: string[]) =>
    spawnSync(process.execPath, [BIN, 'plugins', ...args], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: '' },
    });
  const tree = (dir: string): string[] =>
    fs.readdirSync(dir, { recursive: true, withFileTypes: true }).flatMap((e) => {
      const p = path.join(e.parentPath, e.name);
      return e.isFile() ? [`${p} ${fs.statSync(p).mtimeMs} ${fs.readFileSync(p, 'utf8').length}`] : [p];
    });

  it('prints a table or JSON, changes nothing, and gives away no value of the config', () => {
    sessions(ENOUGH_SESSIONS);
    fs.writeFileSync(
      path.join(home, '.claude.json'),
      JSON.stringify({ projects: { [project]: { mcpServers: { x: { env: { KEY: 'hush-hush' } } } } } }),
    );
    const before = tree(home);
    const table = vdx(project);
    const json = vdx(project, '--json');
    expect([table.status, json.status]).toEqual([0, 0]);
    expect(table.stdout).toContain('Switch off?');
    const parsed = JSON.parse(json.stdout) as { projects: ProjectReport[] };
    expect(parsed.projects[0]!.window.sessions).toBe(ENOUGH_SESSIONS);
    expect(table.stdout + table.stderr + json.stdout + json.stderr).not.toContain('hush-hush');
    expect(tree(home)).toEqual(before);
  });

  it('refuses a count that is none, a path that is not a folder, and --all with a project', () => {
    for (const [args, said] of [
      [[project, '--sessions', 'many'], '--sessions many is not a number of sessions'],
      [[path.join(home, 'nowhere')], 'is not a folder'],
      [['--all', project], '--all takes no project'],
    ] as const) {
      const r = vdx(...args);
      expect(r.status, said).toBe(2);
      expect(r.stderr).toContain(said);
    }
  });
});
