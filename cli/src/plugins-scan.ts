import * as fs from 'node:fs';
import * as path from 'node:path';
import { startHookTexts } from './conversations.ts';
import { at, dict, isStringList, list, str } from './narrow.ts';

/**
 * What one Claude Code session was given at its start by plugins, MCP servers and skills, and what it called
 * (`vdx plugins`, plugins-by-project-class Sidetrack #3).
 *
 * The start is read from the harness's own records of it, before the first answer: `skill_listing`,
 * `deferred_tools_delta`, `mcp_instructions_delta`, `agent_listing_delta`, the tool schemas of the first
 * `api-request-shape`, and the texts of the session-start hooks. A server that connected later comes in a later
 * delta: its names count when they first appear.
 *
 * A transcript runs to gigabytes: it is read in pieces, a line at a time, and only the lines that matter are parsed.
 */

/** `plugin:echelon`, `mcp:playwright`, `skill:dataviz`. */
export type ItemKey = `${'plugin' | 'mcp' | 'skill'}:${string}`;

/** What a price is made of. */
type Part = 'skills' | 'tools' | 'instructions' | 'agents' | 'hooks';
/** Estimated tokens, by part. */
export type Price = Partial<Record<Part, number>>;

export function sumOf(price: Price): number {
  return Object.values(price).reduce((a, b) => a + b, 0);
}

export interface SessionScan {
  id: string;
  /** Any answer of the agent: a session without one says nothing about what it uses. */
  answered: boolean;
  /** Run by a program (`claude -p`, the SDK): its calls count, the session does not. */
  automated: boolean;
  /** First and last entry with a time, ISO. */
  from: string | null;
  to: string | null;
  /** The harness wrote down what the session started with; an older one did not. */
  hasStart: boolean;
  /** What each item cost at the start. */
  start: Map<ItemKey, Price>;
  /** MCP servers by their item, as Claude Code's menu names them: `claude.ai Claude Docs`. */
  servers: Map<ItemKey, string>;
  /** Skills the start lists, as named there. */
  skills: Set<string>;
  /** Session-start hook texts whose plugin is not known, estimated tokens. */
  unplacedHooks: number;
  /** Calls by the id of the call, so that a copy of an entry is not a second call. */
  calls: Map<string, { item: ItemKey; at: string | null }>;
  /** Slash commands the person typed, by the entry's id. */
  typed: Map<string, { command: string; at: string | null }>;
  /** What could not be read: the session's zero is then not a zero. */
  unread: string[];
}

/**
 * Characters per token, fitted on real transcripts (2026-11-29: 22 steps of one tool result
 * each, median error 5 % for Cyrillic; Latin — on the first step's total). An estimate, and labelled as one.
 */
export const LATIN_PER_TOKEN = 3.2;
export const CYRILLIC_PER_TOKEN = 1.64;

export function estimateTokens(text: string): number {
  const cyrillic = text.match(/[\u0400-\u04ff]/g)?.length ?? 0;
  return (text.length - cyrillic) / LATIN_PER_TOKEN + cyrillic / CYRILLIC_PER_TOKEN;
}

/** A server's name as tool names carry it: `claude.ai Claude Docs` → `claude_ai_Claude_Docs`. */
function serverSlug(server: string): string {
  return server.replace(/[^A-Za-z0-9_-]/g, '_');
}

/** The item an MCP server belongs to: a plugin's server (`plugin:<plugin>:<server>`) is the plugin's. */
export function serverItem(server: string): ItemKey {
  const own = server.match(/^plugin[:_]([^:_]+)[:_]/);
  return own ? `plugin:${own[1]!}` : `mcp:${serverSlug(server)}`;
}

/** The item of a tool, null for a tool of Claude Code itself. */
export function toolItem(tool: string): ItemKey | null {
  const server = tool.match(/^mcp__(.+?)__/)?.[1];
  return server ? serverItem(server) : null;
}

/** The skills of the person's claude.ai account carry this prefix and are no plugin. */
export const ACCOUNT_SKILLS = 'anthropic-skills:';

/** The item of a skill or an agent type: `<plugin>:<name>` is the plugin's; a folder's (`apps/web:deploy`) is not. */
export function skillItem(name: string): ItemKey {
  const plugin = name.match(/^([^:/]+):/)?.[1];
  return plugin && !name.startsWith(ACCOUNT_SKILLS) ? `plugin:${plugin}` : `skill:${name}`;
}

/** The listing cut by its names: an entry is `- <name>: <text>` or `- <name> (<alias>): <text>`, its text may have lines. */
export function skillEntries(content: string, names: readonly string[]): Map<string, string> {
  const starts: { name: string; from: number }[] = [];
  for (const m of content.matchAll(/^- ([^\s:(][^\n]*?)(?: \([^)\n]*\))?(?::(?= |$)|$)/gm))
    if (names.length === 0 || names.includes(m[1]!)) starts.push({ name: m[1]!, from: m.index });
  return new Map(starts.map((s, i) => [s.name, content.slice(s.from, starts[i + 1]?.from)]));
}

/** What a hook's command is, by the plugin whose `hooks.json` has it; null — nobody's, or more than one's. */
export type HookOwner = (command: string) => string | null;

const CHUNK = 1 << 20;
const NEWLINE = 0x0a;

/** Give `onLine` every line of the file, reading it in pieces: the largest transcript seen was 1.7 GB. */
async function eachLine(file: string, onLine: (line: Buffer) => void): Promise<void> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(CHUNK);
    let rest: Buffer[] = [];
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, CHUNK, null);
      if (bytesRead === 0) break;
      let from = 0;
      for (;;) {
        const end = chunk.subarray(0, bytesRead).indexOf(NEWLINE, from);
        if (end < 0) break;
        const piece = chunk.subarray(from, end);
        onLine(rest.length ? Buffer.concat([...rest, piece]) : piece);
        rest = [];
        from = end + 1;
      }
      // A copy: the chunk is written over by the next read.
      if (from < bytesRead) rest.push(Buffer.from(chunk.subarray(from, bytesRead)));
    }
    if (rest.length) onLine(Buffer.concat(rest));
  } finally {
    await handle.close();
  }
}

/** Marks by which a line is worth parsing. In a text inside JSON the quotes are escaped, so none of these is in one. */
const TOOL_USE = '"type":"tool_use"';
const ASSISTANT = '"type":"assistant"';
const COMMAND = '<command-name>';
const DELTAS = ['"type":"deferred_tools_delta"', '"type":"mcp_instructions_delta"', '"type":"skill_listing"'];
const AT_START = [
  '"type":"agent_listing_delta"',
  '"type":"api-request-shape"',
  '"type":"hook_success"',
  '"type":"hook_additional_context"',
];
/** How a text too long for the context begins there: a preview, and the file the whole of it went to. */
const CUT = '<persisted-output>';

function emptyScan(id: string): SessionScan {
  return {
    id,
    answered: false,
    automated: false,
    from: null,
    to: null,
    hasStart: false,
    start: new Map(),
    servers: new Map(),
    skills: new Set(),
    unplacedHooks: 0,
    calls: new Map(),
    typed: new Map(),
    unread: [],
  };
}

const TIME_RE = /"timestamp":"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/;

/** Read one transcript into `scan`; `main` false — a subagent's: its calls are the session's, its start is not. */
async function readInto(scan: SessionScan, file: string, main: boolean, hookOwner: HookOwner): Promise<void> {
  const seen = new Set<string>();
  let shaped = false;
  let broken = 0;
  /** The last line may be one the running session is still writing. */
  let lastBroken = false;
  /** The hooks' texts so far, and how to price one anew when the session got only a preview of it. */
  const told: { text: string; again: (given: string) => void }[] = [];

  /** Once for each thing named: a compaction lists everything again. */
  const price = (item: ItemKey | null, part: Part, thing: string, text: string) => {
    if (!item || seen.has(thing)) return;
    seen.add(thing);
    const so = scan.start.get(item) ?? {};
    scan.start.set(item, { ...so, [part]: (so[part] ?? 0) + estimateTokens(text) });
  };

  await eachLine(file, (line) => {
    lastBroken = false;
    if (line.length === 0) return;
    const has = (mark: string) => line.includes(mark);
    const assistant = has(ASSISTANT);
    const call = assistant && has(TOOL_USE);
    const command = !assistant && has(COMMAND) && has('"type":"user"');
    const delta = main && !assistant && DELTAS.some(has);
    const atStart = main && !scan.answered && !assistant && AT_START.some(has);
    if (main) {
      // Times and the entry point stand near an end of the line; the middle may be megabytes of a tool's result.
      const ends =
        line.length > 8192
          ? line.toString('latin1', 0, 4096) + '\n' + line.toString('latin1', line.length - 4096)
          : line.toString('latin1');
      const time = ends.match(TIME_RE)?.[1];
      if (time) {
        scan.from ??= time;
        scan.to = time;
      }
      if (ends.includes('"entrypoint":"sdk')) scan.automated = true;
    }
    if (assistant && main && line[0] === 0x7b) scan.answered = true;
    if (!call && !command && !delta && !atStart) return;

    let entry: unknown;
    try {
      entry = JSON.parse(line.toString('utf8'));
    } catch {
      broken++;
      lastBroken = true;
      return;
    }
    const when = str(at(entry, 'timestamp')) ?? null;
    const type = at(entry, 'type');

    if (type === 'assistant') {
      for (const block of list(at(entry, 'message', 'content'))) {
        if (at(block, 'type') !== 'tool_use') continue;
        const item = calledItem(str(at(block, 'name')) ?? '', at(block, 'input'));
        const id = str(at(block, 'id')) ?? `${str(at(entry, 'message', 'id')) ?? ''}/${str(at(entry, 'uuid')) ?? ''}`;
        if (item) scan.calls.set(id, { item, at: when });
      }
      return;
    }
    if (type === 'user') {
      const typed = typedCommand(entry);
      const id = str(at(entry, 'uuid'));
      if (typed && id) scan.typed.set(id, { command: typed, at: when });
      return;
    }
    if (type === 'api-request-shape') {
      if (shaped) return;
      shaped = true;
      for (const tool of list(at(entry, 'shape', 'tools'))) {
        const name = str(at(tool, 'name')) ?? '';
        price(toolItem(name), 'tools', `schema ${name}`, JSON.stringify(tool));
      }
      return;
    }
    const attachment = dict(at(entry, 'attachment'));
    if (!attachment) return;
    const names = isStringList(attachment['addedNames']) ? attachment['addedNames'] : [];
    switch (attachment['type']) {
      case 'skill_listing': {
        scan.hasStart = true;
        const listed = isStringList(attachment['names']) ? attachment['names'] : [];
        for (const [name, text] of skillEntries(str(attachment['content']) ?? '', listed)) {
          scan.skills.add(name);
          price(skillItem(name), 'skills', `skill ${name}`, text);
        }
        break;
      }
      case 'deferred_tools_delta': {
        scan.hasStart = true;
        const lines = list(attachment['addedLines']);
        names.forEach((name, i) => price(toolItem(name), 'tools', `tool ${name}`, str(lines[i]) ?? name));
        for (const surfaced of list(attachment['surfacedDefinitions'])) {
          const name = str(at(surfaced, 'name')) ?? '';
          price(toolItem(name), 'tools', `schema ${name}`, JSON.stringify(at(surfaced, 'definition')) ?? '');
        }
        break;
      }
      case 'mcp_instructions_delta': {
        const blocks = list(attachment['addedBlocks']);
        names.forEach((name, i) => {
          scan.servers.set(serverItem(name), name);
          price(serverItem(name), 'instructions', `instructions ${name}`, str(blocks[i]) ?? '');
        });
        break;
      }
      case 'agent_listing_delta': {
        const lines = list(attachment['addedLines']);
        list(attachment['addedTypes']).forEach((t, i) => {
          const name = str(t) ?? '';
          if (name.includes(':')) price(skillItem(name), 'agents', `agent ${name}`, str(lines[i]) ?? name);
        });
        break;
      }
      case 'hook_success': {
        const ran = str(attachment['command']) ?? '';
        const said = startHookTexts(entry).join('\n');
        if (!said) break;
        // Plain text is given as `content`; of a JSON answer, the entry after the hooks says what was.
        const text = str(attachment['content']) || said;
        const plugin = hookOwner(ran);
        const more = (given: string) => estimateTokens(given) - estimateTokens(text);
        if (plugin) {
          const item: ItemKey = `plugin:${plugin}`;
          if (seen.has(`hook ${ran}`)) break;
          price(item, 'hooks', `hook ${ran}`, text);
          const again = (given: string) => {
            const so = scan.start.get(item) ?? {};
            scan.start.set(item, { ...so, hooks: (so.hooks ?? 0) + more(given) });
          };
          told.push({ text, again });
        } else if (ran.includes('CLAUDE_PLUGIN_ROOT')) {
          scan.unplacedHooks += estimateTokens(text);
          told.push({ text, again: (given) => (scan.unplacedHooks += more(given)) });
        }
        break;
      }
      case 'hook_additional_context': {
        for (const given of startHookTexts(entry))
          if (given.startsWith(CUT)) told.find((t) => given.includes(t.text.slice(0, 100)))?.again(given);
        break;
      }
    }
  });
  if (lastBroken) broken--;
  if (broken > 0) scan.unread.push(`${file}: ${broken} line${broken === 1 ? '' : 's'} not JSON`);
}

/** The item a tool call is a call of; null — a tool of Claude Code itself. */
function calledItem(tool: string, input: unknown): ItemKey | null {
  if (tool === 'Skill') {
    const skill = str(at(input, 'skill'))?.replace(/^\//, '');
    return skill ? skillItem(skill) : null;
  }
  if (tool === 'Agent' || tool === 'Task') {
    const type = str(at(input, 'subagent_type'));
    return type?.includes(':') ? skillItem(type) : null;
  }
  if (tool === 'ReadMcpResourceTool' || tool === 'ListMcpResourcesTool') {
    const server = str(at(input, 'server'));
    return server ? serverItem(server) : null;
  }
  return toolItem(tool);
}

/** A slash command as the person typed it, without its slash; null — another text, one that quotes the tag too. */
function typedCommand(entry: unknown): string | null {
  if (at(entry, 'isMeta') === true) return null;
  const content = at(entry, 'message', 'content');
  const text = typeof content === 'string' ? content : list(content).map((p) => str(at(p, 'text')) ?? '')[0];
  if (!text?.trimStart().startsWith('<command-')) return null;
  return text.match(/<command-name>\/?([^<\s]+)<\/command-name>/)?.[1] ?? null;
}

/** Every `.jsonl` below `dir`; a folder that is not there has none, one that cannot be read is said. */
function transcriptsBelow(dir: string, unread: string[]): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    if (at(e, 'code') !== 'ENOENT') unread.push(`${dir}: ${str(at(e, 'code')) ?? 'not read'}`);
    return [];
  }
  return entries.flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return transcriptsBelow(p, unread);
    return e.name.endsWith('.jsonl') && !e.name.includes('.sync-conflict-') ? [p] : [];
  });
}

/** A session: its transcript and those of its subagents, `<id>/subagents/**`. */
export async function scanSession(file: string, hookOwner: HookOwner): Promise<SessionScan> {
  const scan = emptyScan(path.basename(file, '.jsonl'));
  const below = transcriptsBelow(path.join(file.slice(0, -'.jsonl'.length), 'subagents'), scan.unread);
  for (const f of [file, ...below]) {
    try {
      await readInto(scan, f, f === file, hookOwner);
    } catch (e) {
      scan.unread.push(`${f}: ${str(at(e, 'code')) ?? 'not read'}`);
    }
  }
  return scan;
}

/** Whether a program ran the session, by the start of its transcript; null — it cannot be read. */
export function startedByProgram(file: string): boolean | null {
  const head = Buffer.alloc(1 << 18);
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const n = fs.readSync(fd, head, 0, head.length, 0);
    return (
      head
        .toString('latin1', 0, n)
        .match(/"entrypoint":"([^"]+)"/)?.[1]
        ?.startsWith('sdk') === true
    );
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** `work` over `items`, at most `width` at a time, the results in the items' order. */
export async function pooled<T, R>(items: readonly T[], width: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await work(items[i]!);
      }
    }),
  );
  return out;
}
