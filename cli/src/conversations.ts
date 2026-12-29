import * as fs from 'node:fs';
import * as path from 'node:path';
import { at, dict, str } from './narrow.ts';
import {
  dropGone,
  readerId,
  readTranscript,
  transcriptCache,
  type TranscriptReader,
  utf8,
  whyUnread,
} from './transcript-cache.ts';

/**
 * Claude Code conversations of a project, and the machine each one was last
 * started on.
 *
 * Claude Code keeps a conversation as `<config>/projects/<dir>/<id>.jsonl`,
 * where `<dir>` is the working directory with every character other than a
 * letter or a digit turned into `-`. That folder may be synced between
 * machines (it is on the owner's: Syncthing), so the newest conversation of a
 * project can be another machine's — and `claude --continue` would take it
 * there, while that machine still writes to it.
 *
 * The transcript has no field for the machine. The machine comes from vdx
 * itself: `vdx ai --check`, run by the vdx plugin's SessionStart hook, names
 * it, and Claude Code keeps the hook's text in the transcript — on every
 * start, resume, /clear and compact. The last such line is where the
 * conversation was last started. Derived from the synced transcript, never
 * stored apart from it.
 *
 * A conversation from before vdx named the machine has no such line. For it
 * the machine's own `<config>/history.jsonl` answers half the question: it
 * records the conversation of every prompt typed here, and it is not synced
 * (the owner's Syncthing ignores it; unsynced setups have nothing to sync). A
 * conversation typed in here is this machine's; one never typed in here is
 * another machine's — which one, nothing says.
 */

/** The opening of `vdx ai --check`'s text; the label is an ssh destination from the other machines. */
const MACHINE_LINE_PREFIX = 'vdx ai: this machine is';
const MACHINE_LINE_RE = /^vdx ai: this machine is `([^`]+)`/m;
/** The opening of the line `vdx ai --check` adds in an intercom session (`vdx ai --intercom`). */
export const INTERCOM_LINE_PREFIX = "· this is the project's intercom session";
/** The opening of the line `vdx ai --check` adds in an HQ session (`vdx ai --hq`). */
export const HQ_LINE_PREFIX = "· this is the project's HQ session";
/** `vdx ai --check`'s line when an agent started the session (`@vdx_by`): the list marks it 🤖. */
export const STARTED_BY_LINE_PREFIX = '· this session was started by';
const STARTED_BY_RE = /^· this session was started by .*\(`@vdx_by` (hq|letter|agent)\)/m;
/** That line under its former name: older transcripts keep it, and their conversations stay the session's. */
const FORMER_INTERCOM_LINE_PREFIX = "· this is the project's mail session";
/**
 * A focused session's topic, on a line of its own: `vdx ai --check` and the vdx plugin's
 * prompt hook give it, and `--focused --conversation <id>` reads the last one back
 * (focused-topic DL #2). The topic is one line: `normalizeTopic` in ai.ts.
 */
const TOPIC_LINE_PREFIX = 'vdx ai: the topic of this focused session is';
const TOPIC_LINE_RE = /^vdx ai: the topic of this focused session is «(.+)»$/m;
/** A label read from a synced file goes to ssh: it must not be able to read as an option. */
const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function machineLine(label: string): string {
  return `${MACHINE_LINE_PREFIX} \`${label}\``;
}

export function topicLine(topic: string): string {
  return `${TOPIC_LINE_PREFIX} «${topic}»`;
}

/** A machine label vdx may hand to ssh as the destination. */
export function isMachineLabel(s: string): boolean {
  return LABEL_RE.test(s);
}

export function isConversationId(s: string): boolean {
  return ID_RE.test(s);
}

export interface Conversation {
  id: string;
  /** Last write — the file's mtime, which Syncthing carries over from the writer. */
  updated: Date;
  /** Where it was last started; null for a conversation from before vdx named the machine. */
  machine: string | null;
  /** A prompt was typed in it on this machine (history.jsonl). */
  typedHere: boolean;
  /** Claude's title for it, else the last prompt. */
  title: string | null;
  /** Last started as the project's mail session (`vdx ai --intercom`): not the person's to continue. */
  mail: boolean;
  /** Last started as the project's HQ session (`vdx ai --hq`): continued only by that session. */
  hq: boolean;
  /** Who last started it when not the person: the HQ session, a letter, an agent (`@vdx_by`, its start line). */
  by?: 'hq' | 'letter' | 'agent' | null;
  /** A focused conversation's last topic; null — it never had one. */
  topic: string | null;
  /** Begun by `/clear` in a running agent: the pane stayed, the conversation is a new one. */
  bornClear: boolean;
  /** Prompts the person typed: not a `!` command, a hook's text or a channel event. */
  typed: number;
  /**
   * When the person last said something in it — a turn the harness marks theirs (`turnOrigin: human`, or a
   * command they queued), never a compaction's summary, a meta entry or a subagent's; a start an agent made
   * (`@vdx_by`, an intercom session) does not count its opening prompt. A transcript from before the harness
   * marked turns: its last typed prompt. Null — nothing of theirs (vdx-ai-predictable Sidetrack #26).
   */
  personAt?: Date | null;
  /** Who spoke last: the person (no answer after their turn) or the session (its turn came after); null — nobody yet. */
  lastBy?: 'person' | 'session' | null;
  /**
   * A wrap skill (`session.wrap_skills` of the profile), a close or `vdx ai --done` ran, and nothing was typed after
   * it — at most the `!` command it handed over: the conversation is done (vdx-ai-predictable DL #3).
   */
  finished: boolean;
  /** When that wrap ran, by its entry's clock; null — not finished, or the entry carries no time. */
  finishedAt?: Date | null;
  /**
   * Left after a look: its last word in the machines' `history.jsonl` is `/clear`, more than a day after
   * anything was typed in it (vdx-ai-predictable Sidetrack #18). Not finished — no wrap ran — and not
   * taken as unfinished either. Set by `vdx ai`'s list, from every machine that answered.
   */
  leftAfterLook?: boolean;
  /**
   * Run by a program through the SDK (`claude -p`, the Python or TypeScript SDK: Claude Code's
   * `entrypoint` starts with `sdk`) — a review, a hook's agent — not a conversation of the person's.
   */
  automated: boolean;
}

/** Nothing typed in it since `/clear`: a pane waiting for a first prompt, with nothing to continue. */
export function isEmpty(c: Conversation): boolean {
  return c.bornClear && c.typed === 0;
}

export function claudeConfigDir(env: NodeJS.ProcessEnv, home: string): string {
  const dir = env['CLAUDE_CONFIG_DIR']?.trim();
  return dir ? path.resolve(dir.replace(/^~(?=$|\/)/, home)) : path.join(home, '.claude');
}

/**
 * Whether Claude Code trusts a folder (2.1.308, claude-memory-in-project DL #13): its global
 * config, `.claude.json` in `CLAUDE_CONFIG_DIR` or the home directory, marks
 * `projects[<folder>].hasTrustDialogAccepted` for the folder or one above it — inside a git
 * checkout only up to the checkout's top. A start in a folder it does not trust stops on the
 * trust window until somebody answers. Null: the config cannot be read, nobody knows.
 */
export function claudeTrusts(
  folder: string,
  env: NodeJS.ProcessEnv,
  home: string,
  /** The folder was a checkout's top: told for one that moved away, whose `.git` is not there to see. */
  checkout = false,
): boolean | null {
  const dir = env['CLAUDE_CONFIG_DIR']?.trim();
  let projects: Record<string, unknown> | undefined;
  try {
    const file = path.join(dir ? path.resolve(dir.replace(/^~(?=$|\/)/, home)) : home, '.claude.json');
    projects = dict(at(JSON.parse(fs.readFileSync(file, 'utf8')), 'projects'));
  } catch {
    return null;
  }
  let d = path.resolve(folder);
  try {
    d = fs.realpathSync(d);
  } catch {
    // A folder that is not there is trusted by nothing but its own record.
  }
  let top: string | null = checkout ? d : null;
  for (let p = d; top === null; p = path.dirname(p)) {
    if (fs.existsSync(path.join(p, '.git'))) top = p;
    if (path.dirname(p) === p) break;
  }
  for (;;) {
    if (at(projects?.[d.normalize('NFC')], 'hasTrustDialogAccepted') === true) return true;
    const up = path.dirname(d);
    if (d === top || up === d) return false;
    d = up;
  }
}

export function projectDirName(projectRoot: string): string {
  return projectRoot.replace(/[^A-Za-z0-9]/g, '-');
}

/** The text of a user entry the person wrote, or a command; null — a tool's result or nothing. */
function userText(entry: unknown): string | null {
  // A compaction's summary is filed as a user entry, untagged: Claude Code wrote it, not the person.
  if (at(entry, 'isMeta') === true || at(entry, 'isCompactSummary') === true) return null;
  const content = at(entry, 'message', 'content');
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const parts = content as unknown[];
  if (parts.some((p) => at(p, 'type') === 'tool_result')) return null;
  return parts
    .map((p) => (at(p, 'type') === 'text' ? (str(at(p, 'text')) ?? '') : ''))
    .join(' ')
    .trim();
}

/** The skill an assistant entry ran, one per entry as Claude Code writes them; null — none. */
function skillRun(entry: unknown): string | null {
  const content = at(entry, 'message', 'content');
  if (!Array.isArray(content)) return null;
  for (const p of content as unknown[]) {
    if (at(p, 'type') === 'tool_use' && at(p, 'name') === 'Skill') return str(at(p, 'input', 'skill')) ?? null;
  }
  return null;
}

/**
 * `vdx ai … --close`, as a command of its own: a session ending itself (an intercom session); `--done`: a focused one
 * saying its work is done, its tab left to the person (hq-session-mode DL #14).
 */
const VDX_CLOSE_RE = /^(?:\w+=\S*\s+)*(?:\S*\/)?vdx\s+ai(?:\s+\S+)*?\s--(?:close|done)(?:\s|$)/;
/** `"<…>/intercom.sh" close` or `"$I" close`: an intercom session ending itself through vdm, which runs `vdx ai --close`. */
const INTERCOM_CLOSE_RE = /^(?:(?:ba)?sh\s+)?["']?(?:[^\s"']*\/)?(?:intercom\.sh|\$\{?\w+\}?)["']?\s+close(?:\s|$)/;

/**
 * The shell's commands of `command` as words: heredoc bodies gone, and a quoted span one word whose spaces and
 * separators are `_` — so a brief in `--prompt "…; vdx ai --close"` is not cut into a command.
 */
function commandPieces(command: string): string[] {
  const kept: string[] = [];
  let heredoc: string | null = null;
  for (const line of command.split('\n')) {
    if (heredoc !== null) {
      if (line.trim() === heredoc) heredoc = null;
      continue;
    }
    kept.push(line);
    heredoc = line.match(/<<-?\s*['"]?(\w+)['"]?/)?.[1] ?? null;
  }
  const words = kept.join('\n').replace(/"[^"]*"|'[^']*'/g, (q) => q.slice(1, -1).replace(/[\s;&|]/g, '_'));
  return words.split(/\n|&&|\|\||;|\|/).map((s) => s.trim());
}

function isCloseCommand(command: string): boolean {
  return commandPieces(command).some((s) => VDX_CLOSE_RE.test(s) || INTERCOM_CLOSE_RE.test(s));
}

/** A `!` line of the person's, without its tags. */
const BASH_INPUT_RE = /^<bash-input>([\s\S]*?)<\/bash-input>/;

/**
 * The agent closed its own session, or marked it done, in a Bash call. Only a command that starts a piece of the line between
 * `&&`, `||`, `;` and `|` counts: the text of a brief or a heredoc that names `vdx ai --close` is no close
 * (t23b-program, 2026-11-25: an HQ session's step prompt said how the step ends itself; vdx-ai-list-owner-findings П. 2).
 */
function closeRun(entry: unknown): boolean {
  const content = at(entry, 'message', 'content');
  if (!Array.isArray(content)) return false;
  for (const p of content as unknown[]) {
    if (at(p, 'type') !== 'tool_use' || at(p, 'name') !== 'Bash') continue;
    if (isCloseCommand(str(at(p, 'input', 'command')) ?? '')) return true;
  }
  return false;
}

const COMMAND_RE = /<command-name>\/?([^<\s]+)<\/command-name>/;

/**
 * The texts of a session-start hook's record: `hook_additional_context` holds them as they are; at a resume the
 * harness may write them only in the `stdout` of `hook_success`, a hook's JSON (`hookSpecificOutput.additionalContext`)
 * or its plain text (echelon `vdx-by-line-in-resume-stdout`: `92a14df1`, 03.12 — a brief typed after a resume went as
 * the person's word). Anything else — none.
 */
export function startHookTexts(entry: unknown): string[] {
  const kind = at(entry, 'attachment', 'type');
  if (kind === 'hook_additional_context') {
    const content = at(entry, 'attachment', 'content');
    return (Array.isArray(content) ? (content as unknown[]) : [content]).filter(
      (p): p is string => typeof p === 'string',
    );
  }
  if (kind !== 'hook_success' || at(entry, 'attachment', 'hookEvent') !== 'SessionStart') return [];
  const out = str(at(entry, 'attachment', 'stdout'))?.trim();
  if (!out) return [];
  if (!out.startsWith('{')) return [out];
  try {
    const context = str(at(JSON.parse(out) as unknown, 'hookSpecificOutput', 'additionalContext'));
    return context ? [context] : [];
  } catch {
    return [];
  }
}

/** An entry of a transcript: its number in it — an order, not a clock — and its clock, ms; null — it carries none. */
type Mark = [entry: number, clock: number | null];

/** What a transcript says as far as it was read, line by line; plain JSON: it is kept between readings. */
interface TranscriptState {
  entries: number;
  machine: string | null;
  mail: boolean;
  hq: boolean;
  by: 'hq' | 'letter' | 'agent' | null;
  topic: string | null;
  aiTitle: string | null;
  lastPrompt: string | null;
  turns: boolean;
  bornClear: boolean;
  typed: number;
  entrypoint: string | null;
  /** The last run of every skill and command: which of them end a conversation, the profile says (`wrap_skills`). */
  ran: Record<string, Mark>;
  /** The last close, or `vdx ai --done`. */
  closed: Mark | null;
  /** The last prompt typed. */
  typedLast: Mark | null;
  // The person's last turn and the session's last word (vdx-ai-predictable Sidetrack #26). A start an agent made gives
  // its opening prompt as the person's: it is passed over once.
  person: Mark | null;
  marked: boolean;
  opening: boolean;
  sessionLast: number;
}

const startState = (): TranscriptState => ({
  entries: 0,
  machine: null,
  mail: false,
  hq: false,
  by: null,
  topic: null,
  aiTitle: null,
  lastPrompt: null,
  turns: false,
  bornClear: false,
  typed: 0,
  entrypoint: null,
  ran: {},
  closed: null,
  typedLast: null,
  person: null,
  marked: false,
  opening: false,
  sessionLast: -1,
});

/** One line of a transcript into what is known of it; `line` — a character per byte (transcript-cache.ts). */
function readLine(s: TranscriptState, line: string): void {
  const n = ++s.entries;
  // Cheap filters first: transcripts run to megabytes, and only these lines matter.
  const isHook =
    (line.includes('"hook_additional_context"') ||
      (line.includes('"hook_success"') && line.includes('SessionStart'))) &&
    (line.includes(MACHINE_LINE_PREFIX) || line.includes(TOPIC_LINE_PREFIX));
  const isTitle = line.includes('"ai-title"') || line.includes('"last-prompt"');
  const isUser = line.includes('"type":"user"');
  if (isUser) s.turns = true;
  const isTurn = isUser && !line.includes('"tool_result"');
  const isSkill = line.includes('"name":"Skill"');
  const isClose = line.includes('"name":"Bash"') && (line.includes('close') || line.includes('--done'));
  // The session's word: an assistant entry of this conversation, not a subagent's; counted, not read.
  if (!isUser && line.includes('"type":"assistant"') && !line.includes('"isSidechain":true')) s.sessionLast = n;
  const isHuman =
    line.includes('"turnOrigin":"human"') || (line.includes('"queued_command"') && line.includes('"human"'));
  if (!isHook && !isTitle && !isTurn && !isSkill && !isClose && !isHuman) return;
  let entry: unknown;
  try {
    entry = JSON.parse(utf8(line));
  } catch {
    return;
  }
  const type = at(entry, 'type');
  const title = str(at(entry, 'aiTitle'));
  const prompt = str(at(entry, 'lastPrompt'));
  const clock = (): number | null => {
    const t = Date.parse(str(at(entry, 'timestamp')) ?? '');
    return Number.isNaN(t) ? null : t;
  };
  // The person's turn, as the harness marks it: a prompt, a command, one queued while the agent worked.
  const human =
    (type === 'user' &&
      at(entry, 'turnOrigin') === 'human' &&
      at(entry, 'isMeta') !== true &&
      at(entry, 'isCompactSummary') !== true &&
      at(entry, 'isSidechain') !== true) ||
    (type === 'attachment' &&
      at(entry, 'attachment', 'type') === 'queued_command' &&
      at(entry, 'attachment', 'origin', 'kind') === 'human');
  if (human) {
    s.marked = true;
    if (s.opening) s.opening = false;
    else s.person = [n, clock() ?? s.person?.[1] ?? null];
  }
  if (type === 'user') {
    s.entrypoint ??= str(at(entry, 'entrypoint')) ?? null;
    const said = userText(entry);
    if (!said) return;
    const command = said.match(COMMAND_RE)?.[1];
    if (command === 'clear' && s.typed === 0) {
      s.bornClear = true;
      return;
    }
    if (command) s.ran[command] = [n, clock()];
    // The person's own `! vdx ai --done` marks the session as the agent's does.
    if (isCloseCommand(said.match(BASH_INPUT_RE)?.[1] ?? '')) s.closed = [n, clock()];
    // `!` commands, hooks' and channels' texts come tagged; a prompt the person typed does not.
    else if (!command && !said.startsWith('<')) {
      s.typed++;
      s.typedLast = [n, clock()];
    }
  } else if (type === 'assistant') {
    const skill = skillRun(entry);
    if (skill) s.ran[skill] = [n, clock()];
    if (closeRun(entry)) s.closed = [n, clock()];
  } else if (type === 'ai-title' && title !== undefined) s.aiTitle = title;
  else if (type === 'last-prompt' && prompt !== undefined) s.lastPrompt = prompt;
  else if (type === 'attachment') {
    for (const part of startHookTexts(entry)) {
      const label = part.match(MACHINE_LINE_RE)?.[1];
      if (label && LABEL_RE.test(label)) {
        s.machine = label;
        // The same text says whether that start was an intercom session's.
        s.mail = part.includes(INTERCOM_LINE_PREFIX) || part.includes(FORMER_INTERCOM_LINE_PREFIX);
        s.hq = part.includes(HQ_LINE_PREFIX);
        // The same start's: a start the person made says nothing, and an earlier agent's mark goes.
        s.by = (part.match(STARTED_BY_RE)?.[1] as 'hq' | 'letter' | 'agent' | undefined) ?? null;
        // Its opening prompt is the agent's or the letter's, though the harness marks it the person's.
        s.opening = s.by !== null || s.mail;
      }
      s.topic = part.match(TOPIC_LINE_RE)?.[1] ?? s.topic;
    }
  }
}

let reader: TranscriptReader<TranscriptState> | undefined;

/**
 * Read one transcript; null when nobody ever wrote in it — there is nothing to continue.
 * `wrapSkills` — the skills that end a conversation (`session.wrap_skills`), run by the agent
 * or typed as a command. `home` — with it, only what was written since the last reading is read
 * (transcript-cache.ts). `unread` gets the reason when the file is there and cannot be read.
 */
export function readConversation(
  file: string,
  updated: Date,
  wrapSkills: readonly string[] = [],
  { home, unread }: { home?: string; unread?: (why: string) => void } = {},
): Conversation | null {
  reader ??= { id: readerId(import.meta.url), start: startState, line: readLine };
  let s: TranscriptState;
  try {
    s = readTranscript(file, reader, home === undefined ? null : transcriptCache(home));
  } catch (e) {
    const why = whyUnread(e);
    if (why) unread?.(why);
    return null;
  }
  if (!s.turns) return null;
  // The last wrap or close and the last prompt typed: an order of entries, not of clocks.
  const typedAt = s.typedLast?.[0] ?? -1;
  let wrap: Mark = s.closed ?? [-1, null];
  for (const w of wrapSkills) {
    const ran = Object.hasOwn(s.ran, w) ? s.ran[w]! : wrap;
    if (ran[0] > wrap[0]) wrap = ran;
  }
  const finished = wrap[0] > typedAt;
  // Before the harness marked turns: the last prompt typed.
  const person = s.marked ? s.person : s.typedLast;
  const date = (ms: number | null | undefined) => (ms == null ? null : new Date(ms));
  return {
    id: path.basename(file, '.jsonl'),
    updated,
    machine: s.machine,
    typedHere: false,
    title: s.aiTitle ?? s.lastPrompt,
    mail: s.mail,
    hq: s.hq,
    by: s.by,
    topic: s.topic,
    bornClear: s.bornClear,
    typed: s.typed,
    personAt: date(person?.[1]),
    lastBy: !person && s.sessionLast < 0 ? null : s.sessionLast > (person?.[0] ?? -1) ? 'session' : 'person',
    finished,
    finishedAt: finished ? date(wrap[1]) : null,
    automated: s.entrypoint?.startsWith('sdk') === true,
  };
}

/** The last topic of the project's conversation `id`; null — none, or no such conversation here. */
export function conversationTopic(input: {
  env: NodeJS.ProcessEnv;
  home: string;
  projectRoot: string;
  id: string;
}): string | null {
  const roots = new Set([input.projectRoot]);
  try {
    roots.add(fs.realpathSync(input.projectRoot));
  } catch {
    /* the plain path is enough */
  }
  for (const root of roots) {
    const file = path.join(
      claudeConfigDir(input.env, input.home),
      'projects',
      projectDirName(root),
      `${input.id}.jsonl`,
    );
    const topic = readConversation(file, new Date(), [], { home: input.home })?.topic;
    if (topic) return topic;
  }
  return null;
}

/** Which of `ids` had a prompt typed in them on this machine. */
export function typedHere(env: NodeJS.ProcessEnv, home: string, ids: Set<string>): Set<string> {
  const found = new Set<string>();
  let text: string;
  try {
    text = fs.readFileSync(path.join(claudeConfigDir(env, home), 'history.jsonl'), 'utf8');
  } catch {
    return found;
  }
  for (const m of text.matchAll(/"sessionId":"([0-9a-f-]{36})"/g)) {
    if (ids.has(m[1]!)) found.add(m[1]!);
  }
  return found;
}

/** A conversation's marks in one machine's `history.jsonl`: when anything was last typed in it, when `/clear` last left it; 0 — never. */
export interface HistoryMarks {
  typed: number;
  cleared: number;
}

/**
 * The marks of `ids` in this machine's `history.jsonl`. `/clear` is written there with the id of the
 * conversation it leaves, and nowhere else: the transcript of that one gets no line, the new
 * conversation's has it with no link back (nas-info, 2026-11-13). The file stays on its machine.
 */
export function historyMarks(env: NodeJS.ProcessEnv, home: string, ids: Set<string>): Map<string, HistoryMarks> {
  const found = new Map<string, HistoryMarks>();
  let text: string;
  try {
    text = fs.readFileSync(path.join(claudeConfigDir(env, home), 'history.jsonl'), 'utf8');
  } catch {
    return found;
  }
  for (const line of text.split('\n')) {
    const id = line.match(/"sessionId":"([0-9a-f-]{36})"/)?.[1];
    if (!id || !ids.has(id)) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const stamp = at(entry, 'timestamp');
    const when = typeof stamp === 'number' ? stamp : 0;
    const display = at(entry, 'display');
    const marks = found.get(id) ?? { typed: 0, cleared: 0 };
    if (typeof display === 'string' && display.trim() === '/clear') marks.cleared = Math.max(marks.cleared, when);
    else marks.typed = Math.max(marks.typed, when);
    found.set(id, marks);
  }
  return found;
}

/** More than this between the last word typed and `/clear`: the person came back to look, not left in the middle. */
export const LOOK_GAP_MS = 86_400_000;

/**
 * Left after a look (the owner's choice, 2026-11-13): `/clear` the last word, more than a day after
 * anything typed. Nothing typed on any machine that answered: not judged — it may all be on one that did not.
 */
export function isLeftAfterLook(m: HistoryMarks | undefined): boolean {
  return !!m && m.typed > 0 && m.cleared - m.typed > LOOK_GAP_MS;
}

/** The marks of several machines, joined: the latest of each. */
export function joinMarks(into: Map<string, HistoryMarks>, more: Iterable<[string, HistoryMarks]>): void {
  for (const [id, m] of more) {
    const was = into.get(id) ?? { typed: 0, cleared: 0 };
    into.set(id, { typed: Math.max(was.typed, m.typed), cleared: Math.max(was.cleared, m.cleared) });
  }
}

interface ProjectInput {
  env: NodeJS.ProcessEnv;
  home: string;
  projectRoot: string;
}

/** The project's transcript files, newest first — Syncthing's conflict copies left out. */
export function conversationFiles(input: ProjectInput): { file: string; updated: Date; size: number }[] {
  const roots = new Set([input.projectRoot]);
  try {
    roots.add(fs.realpathSync(input.projectRoot));
  } catch {
    /* the plain path is enough */
  }
  const files: { file: string; updated: Date; size: number }[] = [];
  for (const root of roots) {
    const dir = path.join(claudeConfigDir(input.env, input.home), 'projects', projectDirName(root));
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      // `<id>.sync-conflict-….jsonl` is Syncthing's copy of a losing side, not a conversation.
      if (!name.endsWith('.jsonl') || !isConversationId(name.slice(0, -'.jsonl'.length))) continue;
      const file = path.join(dir, name);
      try {
        const st = fs.statSync(file);
        files.push({ file, updated: st.mtime, size: st.size });
      } catch {
        /* gone since the listing */
      }
    }
  }
  return files.sort((a, b) => b.updated.getTime() - a.updated.getTime());
}

/**
 * The folders a list reads — the live sessions' files and the project's transcripts — that are there and refuse to be
 * read, each with the reason in words. The readers take such a one for empty.
 */
export function unreadFolders(input: ProjectInput): string[] {
  const config = claudeConfigDir(input.env, input.home);
  const refusal = (dir: string): string | null => {
    try {
      fs.readdirSync(dir);
      return null;
    } catch (e) {
      const code = str(at(e, 'code')) ?? 'an error';
      return code === 'ENOENT' ? null : code;
    }
  };
  const sessions = path.join(config, 'sessions');
  const transcripts = path.join(config, 'projects', projectDirName(input.projectRoot));
  const why = [refusal(sessions), refusal(transcripts)];
  return [
    ...(why[0] ? [`cannot read ${sessions} (${why[0]}): agents that run outside tmux are not seen`] : []),
    ...(why[1] ? [`cannot read ${transcripts} (${why[1]}): the project's conversations are not listed`] : []),
  ];
}

/** A copy of a conversation's transcript on one machine: when it was last written (ms) and how long it is. */
export interface TranscriptCopy {
  mtime: number;
  size: number;
}

/**
 * Whether `theirs` is ahead of `ours` — two copies of one transcript on two machines, Syncthing between them
 * (vdx-ai-list-owner-findings DL #8). A transcript only grows: the longer copy is the newer one; of two the
 * same length, the one written later, past the 2 s a sync takes to carry the time over. No copy here — any
 * there is ahead. Never true both ways, so two machines never send a start to each other.
 */
export function copyAhead(theirs: TranscriptCopy, ours: TranscriptCopy | null): boolean {
  if (!ours) return true;
  return theirs.size > ours.size || (theirs.size === ours.size && theirs.mtime > ours.mtime + 2_000);
}

/**
 * The project's conversations, newest first; at most `limit` files are read — the rest stay
 * unread, `conversationFiles` counts them. `wrapSkills` as in readConversation. `unread` gets each
 * transcript that is there and cannot be read: it is no row, and the list has to say so.
 */
export function listConversations(
  input: ProjectInput & {
    limit?: number;
    wrapSkills?: readonly string[];
    unread?: (id: string, why: string) => void;
  },
): Conversation[] {
  const files = conversationFiles(input);
  if (input.limit === Infinity)
    dropGone(
      transcriptCache(input.home),
      files.map((f) => f.file),
    );
  const seen = new Set<string>();
  const out: Conversation[] = [];
  for (const f of files.slice(0, input.limit ?? 30)) {
    const c = readConversation(f.file, f.updated, input.wrapSkills, {
      home: input.home,
      unread: (why) => input.unread?.(path.basename(f.file, '.jsonl'), why),
    });
    if (c && !seen.has(c.id)) {
      seen.add(c.id);
      out.push(c);
    }
  }
  const typed = typedHere(input.env, input.home, seen);
  return out.map((c) => ({ ...c, typedHere: typed.has(c.id) }));
}

/**
 * The search of `vdx ai --find` and of `/<phrase>` at the list (vdx-ai-predictable P5): a phrase
 * left on a screen — after tmux fell, a piece of an old session — finds its conversation.
 *
 * Only what was said is searched: the person's prompts, the agent's text, and the updates Claude
 * Code shows on the screen as the agent works — `thinking` blocks of an entry with
 * `thinkingDisplay: "updates"` (10 931 of them in the owner's last 400 transcripts, 2026-10-31);
 * thinking it does not show is left out. A hook's text, a tool's result, a file read repeat
 * across conversations (one word of a phrase was in 42 of echelon's 72, 2026-10-30), and a
 * screen does not show them as said. Case, punctuation,
 * markdown and the screen's line breaks do not count: both sides keep their letters and digits,
 * and whatever stands between them is one space.
 */
export interface Found {
  id: string;
  file: string;
  updated: Date;
  /** How many replies in it have the phrase. */
  hits: number;
  /** The last of them: who said it, and the text around the phrase. */
  who: 'you' | 'agent';
  around: string;
}

const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}]/u;

/** `text` as the search compares it, and for each of its code units the index in `text` it came from. */
function fold(text: string): { s: string; from: number[] } {
  let s = '';
  const from: number[] = [];
  let gap = false;
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i)!);
    if (WORD_CHAR_RE.test(ch)) {
      if (gap && s) {
        s += ' ';
        from.push(i);
      }
      gap = false;
      const low = ch.toLowerCase();
      s += low;
      for (let k = 0; k < low.length; k++) from.push(i);
    } else gap = true;
    i += ch.length;
  }
  return { s, from };
}

/** What a phrase is searched as: its letters and digits; empty — it has none. */
function searchKey(phrase: string): string {
  return fold(phrase.normalize('NFC')).s;
}

/** What an entry says as a screen shows it: the person's prompt, the agent's text or update. */
function said(entry: unknown): { who: 'you' | 'agent'; text: string }[] {
  if (at(entry, 'isSidechain') === true) return [];
  const type = at(entry, 'type');
  if (type === 'user') {
    const text = userText(entry);
    // A hook's or a channel's text, a command, a `!` line come tagged; the person's prompt does not.
    return text && !text.startsWith('<') ? [{ who: 'you', text }] : [];
  }
  const content = at(entry, 'message', 'content');
  if (type !== 'assistant' || !Array.isArray(content)) return [];
  const updates = at(entry, 'thinkingDisplay') === 'updates';
  return (content as unknown[]).flatMap((p) => {
    const kind = at(p, 'type');
    const text =
      kind === 'text' ? str(at(p, 'text')) : kind === 'thinking' && updates ? str(at(p, 'thinking')) : undefined;
    return text ? [{ who: 'agent' as const, text }] : [];
  });
}

const AROUND = 72;

/** The text from `start` to `end` with what stands around it, up to AROUND characters, on one line. */
function around(text: string, start: number, end: number): string {
  const room = Math.max(0, AROUND - (end - start));
  // Not between the halves of a character outside the BMP (an emoji).
  const whole = (i: number) => (/[\udc00-\udfff]/.test(text[i] ?? '') ? i + 1 : i);
  const a = whole(Math.max(0, Math.min(start - Math.floor(room / 2), text.length - AROUND)));
  const b = whole(Math.min(text.length, a + AROUND));
  const piece = text.slice(a, b).replace(/\s+/g, ' ').trim();
  return `${a > 0 ? '…' : ''}${piece}${b < text.length ? '…' : ''}`;
}

/**
 * The project's conversations whose replies have `phrase`, newest first; null — the phrase has
 * no letters or digits to search for.
 */
export function findInConversations(input: ProjectInput & { phrase: string }): Found[] | null {
  const key = searchKey(input.phrase);
  if (!key) return null;
  // Each word of the phrase stands in the file as it was said, whatever its case: a cheap test of
  // a whole file. Then only the lines the longest word is on are read as JSON. Without the `u`
  // flag: six times faster on echelon's 389 MB, and Cyrillic still matches in any case.
  const words = [...new Set(key.split(' '))].sort((a, b) => b.length - a.length);
  const wordRes = words.map((w) => new RegExp(w, 'i'));
  const lineRe = new RegExp(words[0]!, 'gi');
  const out: Found[] = [];
  const seen = new Set<string>();
  for (const f of conversationFiles(input)) {
    const id = path.basename(f.file, '.jsonl');
    if (seen.has(id)) continue;
    let text: string;
    try {
      text = fs.readFileSync(f.file, 'utf8');
    } catch {
      continue;
    }
    if (!wordRes.every((re) => re.test(text))) continue;
    let hits = 0;
    let last: { who: 'you' | 'agent'; around: string } | null = null;
    lineRe.lastIndex = 0;
    for (let m = lineRe.exec(text); m; m = lineRe.exec(text)) {
      const end = text.indexOf('\n', m.index);
      const line = text.slice(text.lastIndexOf('\n', m.index) + 1, end < 0 ? text.length : end);
      lineRe.lastIndex = end < 0 ? text.length : end;
      if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
      // A tool's result, or a call with no text beside it: nothing said there.
      if (line.includes('"type":"tool_result"')) continue;
      if (line.includes('"type":"tool_use"') && !line.includes('"type":"text"') && !line.includes('"thinking"'))
        continue;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      for (const { who, text: reply } of said(entry)) {
        const t = reply.normalize('NFC');
        const { s, from } = fold(t);
        const p = s.lastIndexOf(key);
        if (p < 0) continue;
        hits++;
        const e = from[p + key.length - 1]!;
        last = { who, around: around(t, from[p]!, e + String.fromCodePoint(t.codePointAt(e)!).length) };
      }
    }
    if (!last) continue;
    seen.add(id);
    out.push({ id, file: f.file, updated: f.updated, hits, ...last });
  }
  return out;
}

function sameMachine(a: string | null, b: string | null): boolean {
  return (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
}

/** The machine a conversation belongs to: its last start, else this one if typed in here; null — unknown. */
export function machineOf(c: Conversation, host: string): string | null {
  return c.machine ?? (c.typedHere ? host : null);
}

/** The newest conversation of each machine (unknown counts as one), newest first. */
export function latestPerMachine(
  conversations: Conversation[],
  machine: (c: Conversation) => string | null,
): Conversation[] {
  const out: Conversation[] = [];
  for (const c of [...conversations].sort((a, b) => b.updated.getTime() - a.updated.getTime())) {
    if (!out.some((o) => sameMachine(machine(o), machine(c)))) out.push(c);
  }
  return out;
}

/**
 * The conversation a running Claude Code process is in, from its session file
 * `<config>/sessions/<pid>.json` — it follows /clear. That folder is per
 * machine, so the pid is this machine's.
 */
export function liveConversationId(env: NodeJS.ProcessEnv, home: string, pid: number): string | null {
  try {
    const data: unknown = JSON.parse(
      fs.readFileSync(path.join(claudeConfigDir(env, home), 'sessions', `${pid}.json`), 'utf8'),
    );
    const id = str(at(data, 'sessionId'));
    return id !== undefined && isConversationId(id) ? id : null;
  } catch {
    return null;
  }
}

/** A running Claude Code process as its session file has it; null — no file, or not one of its. */
export function liveSessionFile(
  env: NodeJS.ProcessEnv,
  home: string,
  pid: number,
): {
  conversation: string;
  status: string | null;
  activeAt: number | null;
  startedAt: number | null;
  /** The folder it was started in; a `cd` in it does not change it. */
  cwd: string | null;
} | null {
  try {
    const data: unknown = JSON.parse(
      fs.readFileSync(path.join(claudeConfigDir(env, home), 'sessions', `${pid}.json`), 'utf8'),
    );
    const id = str(at(data, 'sessionId'));
    if (id === undefined || !isConversationId(id)) return null;
    const num = (v: unknown) => (typeof v === 'number' ? v : null);
    return {
      conversation: id,
      status: str(at(data, 'status')) ?? null,
      activeAt: num(at(data, 'statusUpdatedAt')) ?? num(at(data, 'updatedAt')),
      startedAt: num(at(data, 'startedAt')),
      cwd: str(at(data, 'cwd')) ?? null,
    };
  } catch {
    return null;
  }
}

/** The project's conversation `id` as read here; null — no such transcript here. */
export function lastModel(input: ProjectInput & { id: string }): string | null {
  const file = conversationFiles(input).find((f) => path.basename(f.file) === `${input.id}.jsonl`)?.file;
  if (!file) return null;
  let lines: string[];
  try {
    lines = fs.readFileSync(file, 'utf8').split('\n');
  } catch {
    return null;
  }
  for (const line of lines.reverse()) {
    if (!line.includes('"assistant"')) continue;
    try {
      const entry: unknown = JSON.parse(line);
      const model = at(entry, 'type') === 'assistant' ? str(at(at(entry, 'message'), 'model')) : undefined;
      // `<synthetic>` — Claude Code's own line, an API error in place of an answer.
      if (model && !model.startsWith('<')) return model;
    } catch {
      /* cut while it is written */
    }
  }
  return null;
}

export function conversationById(
  input: ProjectInput & { id: string; wrapSkills?: readonly string[] },
): Conversation | null {
  const roots = new Set([input.projectRoot]);
  try {
    roots.add(fs.realpathSync(input.projectRoot));
  } catch {
    /* the plain path is enough */
  }
  for (const root of roots) {
    const file = path.join(
      claudeConfigDir(input.env, input.home),
      'projects',
      projectDirName(root),
      `${input.id}.jsonl`,
    );
    let updated: Date;
    try {
      updated = fs.statSync(file).mtime;
    } catch {
      continue;
    }
    const c = readConversation(file, updated, input.wrapSkills, { home: input.home });
    if (c) return { ...c, typedHere: typedHere(input.env, input.home, new Set([c.id])).has(c.id) };
  }
  return null;
}

/** When a running Claude Code process started (ms), from the same session file; null — not known. */
export function liveStartedAt(env: NodeJS.ProcessEnv, home: string, pid: number): number | null {
  try {
    const file = path.join(claudeConfigDir(env, home), 'sessions', `${pid}.json`);
    const started = at(JSON.parse(fs.readFileSync(file, 'utf8')), 'startedAt');
    return typeof started === 'number' ? started : null;
  } catch {
    return null;
  }
}

/** A Claude Code process running right now, and the conversation it is in. */
export interface LiveSession {
  pid: number;
  conversation: string;
  /** `session:@window.%pane`, when it runs in tmux. */
  tmux: string | null;
  /** Claude Code's own word for it: `busy`, `waiting`, … */
  status: string | null;
  /** The directory it was started in — on its own machine. */
  cwd: string | null;
}

/** Session files, one JSON object per line — a file read here, or the output of LIVE_SESSIONS_SCRIPT. */
function parseLiveSessions(text: string): LiveSession[] {
  const out: LiveSession[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let data: Record<string, unknown> | undefined;
    try {
      data = dict(JSON.parse(line));
    } catch {
      continue;
    }
    const pid = data?.['pid'];
    const conversation = str(data?.['sessionId']);
    if (typeof pid !== 'number' || !Number.isInteger(pid) || conversation === undefined) continue;
    if (!isConversationId(conversation)) continue;
    out.push({
      pid,
      conversation,
      tmux: str(data?.['tmux']) ?? null,
      status: str(data?.['status']) ?? null,
      cwd: str(data?.['cwd']) ?? null,
    });
  }
  return out;
}

/** `~/AI Projects/x` for a path under `home`; any other path as is. */
function fromHome(p: string, home: string): string {
  const rel = path.relative(home, p);
  if (rel === '') return '~';
  return rel.startsWith('..') || path.isAbsolute(rel) ? p : `~/${rel}`;
}

/**
 * The session runs in the project: its directory is the project's root or
 * below it. Paths of two machines are compared from their homes — `vdx
 * ai@<host>` puts a project under the same place in the other home; with that
 * home unknown, as they are.
 */
export function runsInProject(live: LiveSession, liveHome: string | null, projectRoot: string, home: string): boolean {
  if (!live.cwd) return false;
  const cwd = liveHome ? fromHome(live.cwd, liveHome) : live.cwd;
  const root = liveHome ? fromHome(projectRoot, home) : projectRoot;
  return cwd === root || cwd.startsWith(root.endsWith('/') ? root : `${root}/`);
}

/** The process `pid` runs — maybe as another user's. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return at(e, 'code') === 'EPERM';
  }
}

/**
 * Prints the session file of every Claude Code process alive on the machine it
 * runs on, one per line — what `vdx ai` asks another machine over ssh. Claude
 * removes the file of a process that ended, but not after a crash or a reboot:
 * the pid is checked. `<pid>.sync-conflict-….json` is not a session file.
 * The first line, `home=<dir>`, places the sessions' directories in that
 * machine's home (see runsInProject).
 */
export const LIVE_SESSIONS_SCRIPT =
  'printf "home=%s\\n" "$HOME"; ' +
  'd="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/sessions"; for f in "$d"/*.json; do ' +
  'p=${f##*/}; p=${p%.json}; case $p in ""|*[!0-9]*) continue;; esac; ' +
  'kill -0 "$p" 2>/dev/null && tr -d "\\n" < "$f" && echo; done; exit 0';

/** Claude Code processes alive on this machine. */
export function liveSessionsHere(
  env: NodeJS.ProcessEnv,
  home: string,
  alive: (pid: number) => boolean = pidAlive,
): LiveSession[] {
  const dir = path.join(claudeConfigDir(env, home), 'sessions');
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const lines: string[] = [];
  for (const name of names) {
    const pid = name.match(/^(\d+)\.json$/)?.[1];
    if (!pid || !alive(Number(pid))) continue;
    try {
      lines.push(fs.readFileSync(path.join(dir, name), 'utf8').replace(/\n/g, ''));
    } catch {
      /* ended since the listing */
    }
  }
  return parseLiveSessions(lines.join('\n'));
}

/** What another machine runs right now: its home and the Claude Code sessions alive there. */
export interface MachineReport {
  home: string | null;
  sessions: LiveSession[];
}

/** The output of LIVE_SESSIONS_SCRIPT. */
export function parseMachineReport(text: string): MachineReport {
  return { home: text.match(/^home=(.+)$/m)?.[1] ?? null, sessions: parseLiveSessions(text) };
}

/**
 * "running on m3 now (t23b-program@m3, waiting)" — where a live session is, for
 * a person choosing; `place` is the machine as they see it: "here", "on m3".
 */
export function describeLive(place: string, live: LiveSession): string {
  const where = live.tmux ? live.tmux.replace(/:.*$/, '') : `pid ${live.pid}`;
  return `running ${place} now (${where}${live.status ? `, ${live.status}` : ''})`;
}

/** "3 min ago", "yesterday 14:05", "2026-09-30 14:05" — for a person choosing. */
export function describeAge(when: Date, now: Date = new Date()): string {
  const min = Math.round((now.getTime() - when.getTime()) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hh = String(when.getHours()).padStart(2, '0');
  const mm = String(when.getMinutes()).padStart(2, '0');
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(when)) / 86_400_000);
  if (days === 0) return `today ${hh}:${mm}`;
  if (days === 1) return `yesterday ${hh}:${mm}`;
  const date = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}`;
  return `${date} ${hh}:${mm}`;
}

export function describeConversation(c: Conversation, machine: string | null, now: Date = new Date()): string {
  const title = c.title ? ` «${c.title.replace(/\s+/g, ' ').trim().slice(0, 60)}»` : '';
  return `${machine ?? '?'}  ${describeAge(c.updated, now)}  ${c.id.slice(0, 8)}${title}`;
}
