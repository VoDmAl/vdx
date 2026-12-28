import * as fs from 'node:fs';
import * as path from 'node:path';
import { claudeConfigDir, conversationFiles } from './conversations.ts';
import { at, dict, isStringList, list, str } from './narrow.ts';
import {
  ACCOUNT_SKILLS,
  CYRILLIC_PER_TOKEN,
  type HookOwner,
  type ItemKey,
  LATIN_PER_TOKEN,
  type Price,
  pooled,
  scanSession,
  type SessionScan,
  startedByProgram,
  sumOf,
} from './plugins-scan.ts';

/**
 * `vdx plugins` (plugins-by-project-class Sidetrack #3): what each plugin, MCP server and skill costs a session of
 * a project at its start, and how many times the last sessions called it. A plugin is switched on once and nobody
 * sees either number again; what was never called gets a line «switch off?» with the move ready.
 *
 * It only reads: the transcripts, the names in Claude Code's config, the plugins' own files.
 */

/**
 * Sessions of the project the report looks back on. Thirty were three days of a busy project (2026-12-28), and
 * three days without a call say little; a hundred are about all Claude Code keeps of it (`cleanupPeriodDays`).
 */
export const DEFAULT_SESSIONS = 100;
/** Fewer sessions with the thing on than this say too little to call it unused. */
export const ENOUGH_SESSIONS = 10;
/** A thing none of this many newest sessions started with is off already. */
const STILL_ON = 5;
/** Below this many tokens a start a question costs more than it saves. */
const WORTH_ASKING = 100;
/** A thing called in no larger share of the projects that have it is asked about once, for all the others. */
const RARE = 0.1;
const FILES_AT_ONCE = 3;

type SkillOrigin = 'account' | 'own' | 'project' | 'bundled';

/**
 * Why a thing with no call is not offered to be switched off:
 * `unseen` — it works by hooks, a language server or commands in PATH, which leave no call;
 * `unknown` — it is not among the installed plugins, or its files are gone, so whether it does is not known;
 * `few` — too few sessions had it; `unread` — a transcript was not read, so a zero is not a zero;
 * `gone` — the newest sessions start without it; `small` — it costs next to nothing.
 */
type Kept = 'unseen' | 'unknown' | 'few' | 'unread' | 'gone' | 'small';

export interface Row {
  kind: 'plugin' | 'mcp' | 'skill';
  name: string;
  /** `<plugin>@<marketplace>`. */
  id?: string;
  origin?: SkillOrigin;
  /** Estimated tokens at the start of the newest session that had it; null — none did, it was only called. */
  tokens: number | null;
  /** What that price is made of. */
  parts?: Price;
  /** Sessions of the window that started with it. */
  sessions_on: number;
  calls: number;
  /** Sessions of the window, run by a program or not, that called it. */
  sessions_called: number;
  last_call: string | null;
  verdict: 'called' | 'switch-off?' | Kept;
  /** What works without a call, for `unseen`. */
  unseen?: string[];
}

interface Offer {
  /** What it is about, readable without the table. */
  text: string;
  names: string[];
  tokens: number;
  move: string;
}

export interface ProjectReport {
  project: string;
  /** Other paths of the same folder: the conversations of all of them are here. */
  also: string[];
  window: {
    /** Sessions asked for, and those found. */
    asked: number;
    sessions: number;
    /** Sessions a program ran in the same time: their calls count. */
    automated: number;
    from: string | null;
    to: string | null;
    /** The newest session whose start is on record, and what everything here cost it. */
    start: string | null;
    start_tokens: number;
  };
  unread: string[];
  /** Texts of plugins' session-start hooks whose plugin is not known, estimated tokens of the newest start. */
  unplaced_hooks: number;
  rows: Row[];
  offers: Offer[];
}

export interface PluginsReport {
  estimate: string;
  projects: ProjectReport[];
  /** With every project read: what none of them, or next to none, called — one line and one move for all. */
  everywhere: Offer[];
  /** Folders with conversations and no project here any more. */
  gone: string[];
}

export interface PluginsCtx {
  env: NodeJS.ProcessEnv;
  home: string;
}

function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function real(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/** The paths Claude Code has worked in, by its own config: names only, the values may hold secrets. */
function configProjects(ctx: PluginsCtx): string[] {
  const dir = ctx.env['CLAUDE_CONFIG_DIR']?.trim() ? claudeConfigDir(ctx.env, ctx.home) : ctx.home;
  return Object.keys(dict(at(readJsonFile(path.join(dir, '.claude.json')), 'projects')) ?? {});
}

interface Plugin {
  id: string;
  name: string;
  /** What of it works without a call; null — its files were not found. */
  unseen: string[] | null;
  /** The commands of its hooks. */
  hooks: Set<string>;
}

/** Every string under a `command` key, at any depth. */
function commandsIn(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(commandsIn);
  const d = dict(v);
  if (!d) return [];
  return Object.entries(d).flatMap(([k, x]) => (k === 'command' && typeof x === 'string' ? [x] : commandsIn(x)));
}

/**
 * The installed plugins, by name. `unseen` is read from the plugin's folder and manifests: what is not a skill,
 * a command, an agent or an MCP server works without a call the transcript would have.
 */
function installedPlugins(ctx: PluginsCtx): Map<string, Plugin> {
  const plugins = path.join(claudeConfigDir(ctx.env, ctx.home), 'plugins');
  const on = dict(at(readJsonFile(path.join(claudeConfigDir(ctx.env, ctx.home), 'settings.json')), 'enabledPlugins'));
  const out = new Map<string, Plugin>();
  const installed = dict(at(readJsonFile(path.join(plugins, 'installed_plugins.json')), 'plugins')) ?? {};
  for (const [id, entries] of Object.entries(installed)) {
    const [name, marketplace] = [id.replace(/@.*$/, ''), id.replace(/^[^@]*@?/, '')];
    // Two marketplaces may have a plugin of one name: the one that is on is the one sessions have.
    if (out.has(name) && on?.[id] !== true) continue;
    const dir = list(entries)
      .map((e) => str(at(e, 'installPath')))
      .find((p) => p !== undefined && fs.existsSync(p));
    const listed = list(
      at(
        readJsonFile(path.join(plugins, 'marketplaces', marketplace, '.claude-plugin', 'marketplace.json')),
        'plugins',
      ),
    ).find((p) => at(p, 'name') === name);
    if (!dir) {
      out.set(name, { id, name, unseen: null, hooks: new Set() });
      continue;
    }
    const manifests = [readJsonFile(path.join(dir, '.claude-plugin', 'plugin.json')), listed];
    const declares = (key: string) => manifests.some((m) => at(m, key) !== undefined);
    const has = (...p: string[]) => fs.existsSync(path.join(dir, ...p));
    const hookFiles = [
      'hooks/hooks.json',
      ...manifests.flatMap((m) => {
        const h = at(m, 'hooks');
        return typeof h === 'string' ? [h] : isStringList(h) ? h : [];
      }),
    ];
    const hooks = new Set([
      ...hookFiles.flatMap((f) => commandsIn(readJsonFile(path.join(dir, f)))),
      ...manifests.flatMap((m) => commandsIn(at(m, 'hooks'))),
    ]);
    const unseen = [
      ...(hooks.size > 0 || has('hooks', 'hooks.json') || declares('hooks') ? ['hooks'] : []),
      ...(has('.lsp.json') || declares('lspServers') ? ['a language server'] : []),
      ...(has('bin') ? ['commands in PATH'] : []),
      ...(has('monitors') || declares('monitors') ? ['monitors'] : []),
      ...(has('output-styles') || declares('outputStyles') ? ['output styles'] : []),
    ];
    out.set(name, { id, name, unseen, hooks });
  }
  return out;
}

function hookOwner(plugins: ReadonlyMap<string, Plugin>): HookOwner {
  return (command) => {
    const owners = [...plugins.values()].filter((p) => p.hooks.has(command));
    return owners.length === 1 ? owners[0]!.name : null;
  };
}

function skillOrigin(name: string, project: string, ctx: PluginsCtx): SkillOrigin {
  if (name.startsWith(ACCOUNT_SKILLS)) return 'account';
  const under = (dir: string) =>
    fs.existsSync(path.join(dir, 'skills', name)) || fs.existsSync(path.join(dir, 'commands', `${name}.md`));
  if (under(path.join(project, '.claude'))) return 'project';
  return under(claudeConfigDir(ctx.env, ctx.home)) ? 'own' : 'bundled';
}

/** One word for a shell line; the path of a project may have spaces. */
function quoted(p: string): string {
  return /^[A-Za-z0-9_/.@+-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;
}

function moveOf(row: Row, project: string): string {
  if (row.kind === 'plugin')
    return `cd ${quoted(project)} && claude plugin disable ${row.id ?? row.name} --scope project`;
  // The server of Artifacts has a setting of its own; the others are switched in a menu, and Claude Code keeps the
  // choice in the machine's ~/.claude.json.
  if (row.name === 'claude-artifacts')
    return `"enableArtifact": false in ${path.join(project, '.claude/settings.json')}`;
  return `/mcp → ${row.name} → Disable, in a session of the project, on each machine it is worked on`;
}

/** The same move for every project at once, in the user's own settings; `callers` — where it stays. */
function moveForAll(row: Row, callers: readonly string[], others: number, settings: string): string {
  if (row.kind === 'plugin')
    return [
      `claude plugin disable ${row.id ?? row.name} --scope user`,
      ...callers.map((p) => `(cd ${quoted(p)} && claude plugin enable ${row.id ?? row.name} --scope project)`),
    ].join(' && ');
  // What the user's settings deny, no project gets back.
  if (row.name === 'claude-artifacts')
    return callers.length
      ? `"enableArtifact": false in .claude/settings.json of each of the other ${others}`
      : `"enableArtifact": false in ${settings}`;
  return callers.length
    ? `/mcp → ${row.name} → Disable, in a session of each of the other ${others}, on each machine`
    : `"deniedMcpServers": ${JSON.stringify([{ serverName: row.name }])} in ${settings}`;
}

const hidden = (names: readonly string[], settings: string) =>
  // Not `off`: that takes `/name` away from the person too, and frees no more of the start.
  `"skillOverrides": ${JSON.stringify(Object.fromEntries(names.map((n) => [n, 'user-invocable-only'])))} in ${settings}`;

const ORIGIN_TEXT: Record<SkillOrigin, string> = {
  bundled: "Claude Code's own skills",
  account: 'skills of the claude.ai account',
  own: 'skills of ~/.claude/skills',
  project: "the project's own skills",
};

const tokensText = (n: number) => `~${Math.round(n).toLocaleString('en-US').replace(/,/g, ' ')}`;
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function offersOf(rows: Row[], project: string): Offer[] {
  const idle = rows.filter((r) => r.verdict === 'switch-off?');
  const single = idle
    .filter((r) => r.kind !== 'skill')
    .map((r): Offer => ({
      text:
        `${r.kind === 'plugin' ? 'plugin' : 'MCP server'} ${r.name}: ${tokensText(r.tokens ?? 0)} tokens at every start, ` +
        `not called once in the ${r.sessions_on} sessions that had it`,
      names: [r.id ?? r.name],
      tokens: r.tokens ?? 0,
      move: moveOf(r, project),
    }));
  // A skill alone is a hundred tokens or so: one line for those of one origin.
  const grouped = (Object.keys(ORIGIN_TEXT) as SkillOrigin[]).flatMap((origin): Offer[] => {
    const of = idle.filter((r) => r.kind === 'skill' && r.origin === origin);
    const tokens = of.reduce((n, r) => n + (r.tokens ?? 0), 0);
    if (of.length === 0 || tokens < WORTH_ASKING) return [];
    return [
      {
        text:
          `${ORIGIN_TEXT[origin]}: ${of.length} of them, ${tokensText(tokens)} tokens at every start, ` +
          `not called once in the ${Math.min(...of.map((r) => r.sessions_on))} sessions or more that had them ` +
          `(hidden from Claude, /name stays)`,
        names: of.map((r) => r.name),
        tokens,
        move: hidden(
          of.map((r) => r.name),
          path.join(project, '.claude/settings.json'),
        ),
      },
    ];
  });
  return [...single, ...grouped].sort((a, b) => b.tokens - a.tokens);
}

const thing = (row: Row) => `${row.kind}:${row.name}`;

/** What no project called, or next to none: over all of them, so that one question takes the place of thirty. */
function everywhereOf(reports: readonly ProjectReport[], ctx: PluginsCtx): { offers: Offer[]; covered: Set<string> } {
  const covered = new Set<string>();
  // A transcript nobody read may hold the call.
  if (reports.some((p) => p.unread.length > 0)) return { offers: [], covered };
  const settings = path.join(claudeConfigDir(ctx.env, ctx.home), 'settings.json');
  // The user's settings go by a skill's name: they would hide a project's own skill of that name too.
  const own = new Set(reports.flatMap((p) => p.rows.filter((r) => r.origin === 'project').map(thing)));
  const things = new Map<string, { project: string; row: Row }[]>();
  for (const { project, rows } of reports)
    for (const row of rows)
      if (!own.has(thing(row))) things.set(thing(row), [...(things.get(thing(row)) ?? []), { project, row }]);
  const idle = [...things.values()].flatMap((all) => {
    const on = all.filter(({ row }) => row.calls > 0 || row.verdict !== 'gone');
    const callers = all.filter(({ row }) => row.calls > 0);
    const row = on.map((x) => x.row).sort((a, b) => (b.tokens ?? 0) - (a.tokens ?? 0))[0];
    const sessions = all.reduce((n, x) => n + x.row.sessions_on, 0);
    const kept =
      !row ||
      on.length < 2 ||
      sessions < ENOUGH_SESSIONS ||
      all.some((x) => x.row.verdict === 'unseen' || x.row.verdict === 'unknown') ||
      callers.length > (row.kind === 'skill' ? 0 : RARE * on.length) ||
      (row.kind !== 'skill' && (row.tokens ?? 0) < WORTH_ASKING);
    return kept ? [] : [{ row, on: on.length, sessions, callers }];
  });
  const where = (sessions: number, projects: number) =>
    `${count(sessions, 'session')} of ${count(projects, 'project')}`;
  const single = idle
    .filter(({ row }) => row.kind !== 'skill')
    .map(({ row, on, sessions, callers }): Offer => {
      covered.add(thing(row));
      const called = callers.map((c) => `${path.basename(c.project)} (${c.row.calls})`).join(', ');
      return {
        text:
          `${row.kind === 'plugin' ? 'plugin' : 'MCP server'} ${row.name}: ${tokensText(row.tokens ?? 0)} tokens at every ` +
          `start, ${called ? `called only in ${called}` : 'not called once'} — ${where(sessions, on)} had it`,
        names: [row.id ?? row.name],
        tokens: row.tokens ?? 0,
        move: moveForAll(
          row,
          callers.map((c) => c.project),
          on - callers.length,
          settings,
        ),
      };
    });
  const grouped = (Object.keys(ORIGIN_TEXT) as SkillOrigin[]).flatMap((origin): Offer[] => {
    const of = idle.filter(({ row }) => row.kind === 'skill' && row.origin === origin);
    const tokens = of.reduce((n, { row }) => n + (row.tokens ?? 0), 0);
    if (of.length === 0 || tokens < WORTH_ASKING) return [];
    for (const { row } of of) covered.add(thing(row));
    const names = of.map(({ row }) => row.name);
    const most = of.reduce((a, b) => (a.sessions > b.sessions ? a : b));
    return [
      {
        text:
          `${ORIGIN_TEXT[origin]}: ${of.length} of them, ${tokensText(tokens)} tokens at every start, not called once — ` +
          `up to ${where(most.sessions, most.on)} had them (hidden from Claude, /name stays)`,
        names,
        tokens,
        move: hidden(names, settings),
      },
    ];
  });
  return { offers: [...single, ...grouped].sort((a, b) => b.tokens - a.tokens), covered };
}

/** The report of one project from its sessions, newest first. */
function projectReport(input: {
  project: string;
  also: string[];
  asked: number;
  scans: SessionScan[];
  unread: string[];
  plugins: ReadonlyMap<string, Plugin>;
  ctx: PluginsCtx;
}): ProjectReport {
  const { scans, plugins, project } = input;
  const answered = scans.filter((s) => s.answered);
  const sessions = answered.filter((s) => !s.automated);
  const starts = sessions.filter((s) => s.hasStart);
  const unread = [...input.unread, ...scans.flatMap((s) => s.unread)];

  // A skill may be named without its plugin; `/mcp` and `/clear` are commands of Claude Code and no skill at all.
  const listed = new Set(answered.flatMap((s) => [...s.skills]));
  const short = new Map<string, string | null>();
  for (const name of listed) {
    const bare = name.replace(/^.*:/, '');
    if (bare !== name) short.set(bare, short.has(bare) ? null : name);
  }
  const resolved = (item: ItemKey): ItemKey => {
    const name = item.startsWith('skill:') ? item.slice('skill:'.length) : null;
    const full = name !== null && !listed.has(name) ? short.get(name) : null;
    return full && !full.startsWith(ACCOUNT_SKILLS) ? `plugin:${full.replace(/:.*$/, '')}` : item;
  };
  const typedItem = (command: string): ItemKey | null => {
    if (listed.has(command) || command.startsWith(ACCOUNT_SKILLS))
      return command.includes(':') && !command.startsWith(ACCOUNT_SKILLS)
        ? `plugin:${command.replace(/:.*$/, '')}`
        : `skill:${command}`;
    const plugin = command.match(/^([^:/]+):/)?.[1];
    if (plugin) return plugins.has(plugin) ? `plugin:${plugin}` : null;
    const item = resolved(`skill:${command}`);
    return item.startsWith('plugin:') ? item : null;
  };

  // One call is one call, though a resumed or forked conversation copies its entries into another file.
  const counted = new Set<string>();
  const called = new Map<ItemKey, { calls: number; sessions: Set<string>; last: string | null }>();
  const add = (id: string, item: ItemKey | null, when: string | null, session: string) => {
    if (!item || counted.has(id)) return;
    counted.add(id);
    const c = called.get(item) ?? { calls: 0, sessions: new Set<string>(), last: null };
    c.calls++;
    c.sessions.add(session);
    if (when && (!c.last || when > c.last)) c.last = when;
    called.set(item, c);
  };
  for (const s of answered) {
    for (const [id, c] of s.calls) add(id, resolved(c.item), c.at, s.id);
    for (const [id, t] of s.typed) add(id, typedItem(t.command), t.at, s.id);
  }

  const items = new Set<ItemKey>([...starts.flatMap((s) => [...s.start.keys()]), ...called.keys()]);
  const rows = [...items].map((item): Row => {
    const [kind, name] = [item.replace(/:.*$/, '') as Row['kind'], item.replace(/^[^:]*:/, '')];
    const having = starts.filter((s) => s.start.has(item));
    const price = having[0]?.start.get(item);
    const c = called.get(item);
    const plugin = kind === 'plugin' ? plugins.get(name) : undefined;
    const row: Row = {
      kind,
      name: having.map((s) => s.servers.get(item)).find((n) => n !== undefined && kind === 'mcp') ?? name,
      ...(plugin ? { id: plugin.id } : {}),
      ...(kind === 'skill' ? { origin: skillOrigin(name, project, input.ctx) } : {}),
      tokens: price ? Math.round(sumOf(price)) : null,
      ...(price ? { parts: Object.fromEntries(Object.entries(price).map(([part, n]) => [part, Math.round(n)])) } : {}),
      sessions_on: having.length,
      calls: c?.calls ?? 0,
      sessions_called: c?.sessions.size ?? 0,
      last_call: c?.last ?? null,
      verdict: 'called',
    };
    if (row.calls > 0) return row;
    const unseen = kind === 'plugin' ? (plugin?.unseen ?? null) : [];
    row.verdict = !starts.slice(0, STILL_ON).some((s) => s.start.has(item))
      ? 'gone'
      : unread.length > 0
        ? 'unread'
        : unseen === null
          ? 'unknown'
          : unseen.length > 0
            ? 'unseen'
            : having.length < ENOUGH_SESSIONS
              ? 'few'
              : kind !== 'skill' && (row.tokens ?? 0) < WORTH_ASKING
                ? 'small'
                : 'switch-off?';
    if (unseen?.length) row.unseen = unseen;
    return row;
  });
  const order = { plugin: 0, mcp: 1, skill: 2 };
  rows.sort((a, b) => order[a.kind] - order[b.kind] || (b.tokens ?? -1) - (a.tokens ?? -1) || b.calls - a.calls);

  const times = sessions.flatMap((s) => [s.from, s.to]).filter((t): t is string => t !== null);
  return {
    project,
    also: input.also,
    window: {
      asked: input.asked,
      sessions: sessions.length,
      automated: answered.length - sessions.length,
      from: times.length ? times.reduce((a, b) => (a < b ? a : b)) : null,
      to: times.length ? times.reduce((a, b) => (a > b ? a : b)) : null,
      start: starts[0]?.id ?? null,
      start_tokens: Math.round([...(starts[0]?.start.values() ?? [])].reduce((n, price) => n + sumOf(price), 0)),
    },
    unread,
    unplaced_hooks: Math.round(starts[0]?.unplacedHooks ?? 0),
    rows,
    offers: [],
  };
}

/** The paths of one folder: a project moved onto the desk left a link, and has conversations under both names. */
function pathsOf(root: string, known: readonly string[]): string[] {
  return known.filter((p) => p !== root && real(p) === root);
}

/** Read the sessions of a project and report on them. */
async function reportProject(
  input: { project: string; known: readonly string[]; asked: number; plugins: ReadonlyMap<string, Plugin> },
  ctx: PluginsCtx,
): Promise<ProjectReport> {
  const root = real(input.project) ?? path.resolve(input.project);
  const also = [...new Set([...pathsOf(root, input.known), path.resolve(input.project)])].filter((p) => p !== root);
  const byId = new Map<string, { file: string; updated: Date; size: number }>();
  for (const p of [root, ...also]) {
    for (const f of conversationFiles({ ...ctx, projectRoot: p })) {
      // One conversation in both folders: a transcript only grows, the longer copy is the whole one.
      const id = path.basename(f.file);
      if ((byId.get(id)?.size ?? -1) < f.size) byId.set(id, f);
    }
  }
  const newest = [...byId.values()].sort((a, b) => b.updated.getTime() - a.updated.getTime());
  const unread: string[] = [];
  const taken: string[] = [];
  let sessions = 0;
  // The newest `asked` sessions, and what programs ran in between: a call of theirs is a call.
  for (const f of newest) {
    if (sessions >= input.asked) break;
    const automated = startedByProgram(f.file);
    if (automated === null) unread.push(`${f.file}: not read`);
    else taken.push(f.file);
    if (automated !== true) sessions++;
  }
  const owner = hookOwner(input.plugins);
  const scans = await pooled(taken, FILES_AT_ONCE, (file) => scanSession(file, owner));
  return projectReport({ project: root, also, asked: input.asked, scans, unread, plugins: input.plugins, ctx });
}

/** The folder a transcript folder belongs to, by the `cwd` of its newest conversation; null — none says. */
function folderOf(dir: string): string | null {
  const files = fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.jsonl'))
    .map((n) => path.join(dir, n));
  for (const file of files) {
    try {
      const fd = fs.openSync(file, 'r');
      const head = Buffer.alloc(1 << 18);
      const n = fs.readSync(fd, head, 0, head.length, 0);
      fs.closeSync(fd);
      const cwd = head.toString('utf8', 0, n).match(/"cwd":("(?:[^"\\]|\\.)*")/)?.[1];
      if (cwd) return JSON.parse(cwd) as string;
    } catch {
      /* the next one */
    }
  }
  return null;
}

/** Every project with conversations here, one per folder however many paths it has, and the folders left without one. */
function allProjects(ctx: PluginsCtx, known: readonly string[]): { projects: string[]; gone: string[] } {
  const base = path.join(claudeConfigDir(ctx.env, ctx.home), 'projects');
  const roots = new Set(known.map(real).filter((p): p is string => p !== null));
  const projects = new Set<string>();
  const claimed = new Set<string>();
  const claim = (root: string) => {
    let any = false;
    for (const p of [root, ...pathsOf(root, known)])
      for (const f of conversationFiles({ ...ctx, projectRoot: p })) {
        claimed.add(path.dirname(f.file));
        any = true;
      }
    if (any) projects.add(root);
  };
  for (const root of roots) claim(root);
  const gone: string[] = [];
  for (const e of fs.existsSync(base) ? fs.readdirSync(base).sort() : []) {
    const dir = path.join(base, e);
    if (claimed.has(dir) || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    if (!fs.readdirSync(dir).some((n) => n.endsWith('.jsonl'))) continue;
    const folder = folderOf(dir);
    const root = folder && real(folder);
    if (root) claim(root);
    else gone.push(folder ?? dir);
  }
  return { projects: [...projects].sort(), gone };
}

export async function runPlugins(
  input: { projects: string[]; all: boolean; sessions: number },
  ctx: PluginsCtx,
  progress: (line: string) => void = () => {},
): Promise<PluginsReport> {
  const known = configProjects(ctx);
  const plugins = installedPlugins(ctx);
  const every = input.all ? allProjects(ctx, known) : { projects: input.projects, gone: [] };
  const projects: ProjectReport[] = [];
  for (const project of every.projects) {
    progress(project);
    projects.push(await reportProject({ project, known, asked: input.sessions, plugins }, ctx));
  }
  const everywhere = input.all ? everywhereOf(projects, ctx) : { offers: [], covered: new Set<string>() };
  for (const p of projects)
    p.offers = offersOf(
      p.rows.filter((row) => !everywhere.covered.has(thing(row))),
      p.project,
    );
  return {
    estimate:
      `tokens are estimated from characters (${LATIN_PER_TOKEN} Latin, ${CYRILLIC_PER_TOKEN} Cyrillic to a token), ` +
      `not counted by the API`,
    projects,
    everywhere: everywhere.offers,
    gone: every.gone,
  };
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '—');

const KEPT_TEXT: Record<Exclude<Kept, 'unseen'>, string> = {
  unknown: 'not among the installed plugins: whether it works by hooks is not known',
  few: `too little data: on in fewer than ${ENOUGH_SESSIONS} sessions`,
  unread: 'a transcript was not read: this is not a zero',
  gone: 'off already: the newest sessions start without it',
  small: 'costs next to nothing',
};

function note(row: Row): string {
  const hooks = row.parts?.hooks ? `${tokensText(row.parts.hooks)} of it — its hooks' texts` : '';
  return [why(row), hooks].filter(Boolean).join('; ');
}

function why(row: Row): string {
  if (row.verdict === 'called') return '';
  if (row.verdict === 'switch-off?') return 'switch off?';
  if (row.verdict === 'unseen') return `works by ${(row.unseen ?? []).join(', ')}: calls do not show it`;
  return KEPT_TEXT[row.verdict];
}

function table(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  // Numbers to the right, names and notes to the left.
  return rows.map((r) =>
    r
      .map((cell, i) => (i >= 2 && i <= 5 ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!)))
      .join('  ')
      .trimEnd(),
  );
}

function renderProject(r: ProjectReport, home: string): string {
  const tilde = (p: string) => (p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p);
  const w = r.window;
  const lines = [tilde(r.project) + (r.also.length ? `  (also ${r.also.map(tilde).join(', ')})` : '')];
  if (w.sessions === 0)
    return [...lines, '  no sessions here', ...r.unread.map((u) => `  ✗ not read: ${u}`)].join('\n');
  lines.push(
    `  ${count(w.sessions, 'session')}, ${day(w.from)} … ${day(w.to)}` +
      (w.sessions < w.asked ? ` — all there are, ${w.asked} asked for` : '') +
      (w.automated ? ` · ${w.automated} more run by a program, their calls counted` : '') +
      (w.start ? ` · ${tokensText(w.start_tokens)} tokens of all this at the newest start` : ''),
  );
  for (const u of r.unread) lines.push(`  ✗ not read: ${u}`);
  // Skills nobody called are named in the offers; here they are one row per origin.
  const quiet = (row: Row) => row.kind === 'skill' && row.calls === 0;
  const cells = (row: Row): string[] => [
    row.kind,
    row.name,
    row.tokens === null ? '—' : tokensText(row.tokens),
    String(row.calls),
    `${row.sessions_called}/${w.sessions + w.automated}`,
    day(row.last_call),
    note(row),
  ];
  const folded = (Object.keys(ORIGIN_TEXT) as SkillOrigin[]).flatMap((origin) => {
    const of = r.rows.filter((row) => quiet(row) && row.origin === origin && row.verdict !== 'gone');
    if (of.length === 0) return [];
    const offered = of.filter((row) => row.verdict === 'switch-off?').length;
    const kept = of.find((row) => row.verdict !== 'switch-off?');
    return [
      [
        'skill',
        `${of.length} of ${ORIGIN_TEXT[origin].replace(/^skills of /, '')}`,
        tokensText(of.reduce((n, row) => n + (row.tokens ?? 0), 0)),
        '0',
        `0/${w.sessions + w.automated}`,
        '—',
        [offered ? `switch off? — ${offered}` : '', kept ? `${of.length - offered}: ${why(kept)}` : '']
          .filter(Boolean)
          .join('; '),
      ],
    ];
  });
  lines.push(
    '',
    ...table([
      ['', '', 'start, tokens', 'calls', 'in sessions', 'last', ''],
      ...r.rows.filter((row) => !quiet(row)).map(cells),
      ...folded,
    ]).map((l) => `  ${l}`),
  );
  if (r.unplaced_hooks)
    lines.push('', `  ${tokensText(r.unplaced_hooks)} tokens of session-start hooks: which plugin's, is not known`);
  if (r.offers.length) {
    lines.push('', '  Switch off?');
    for (const o of r.offers) lines.push(`  · ${o.text}`, `      ${o.move}`);
  }
  return lines.join('\n');
}

export function renderPlugins(report: PluginsReport, home: string): string {
  const out = report.projects.map((p) => renderProject(p, home));
  if (report.everywhere.length) {
    const read = report.projects.filter((p) => p.window.sessions > 0);
    const sessions = read.reduce((n, p) => n + p.window.sessions, 0);
    out.unshift(
      [
        `${count(read.length, 'project')}, ${count(sessions, 'session')}. Switch off for all of them?`,
        ...report.everywhere.flatMap((o) => [`  · ${o.text}`, `      ${o.move}`]),
      ].join('\n'),
    );
  }
  if (report.gone.length) out.push(`Not reported, the folder is not here any more: ${report.gone.join(', ')}`);
  out.push(
    `The ${report.estimate}. A session starts with a plugin's skills, MCP tools and instructions, agents and hook texts;\n` +
      'what its hooks add later is not in the price. Calls: tools, skills (typed as /name too), agents; subagents included.',
  );
  return out.join('\n\n') + '\n';
}
