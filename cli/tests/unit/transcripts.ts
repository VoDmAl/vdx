import * as fs from 'node:fs';
import * as path from 'node:path';
import { machineLine, projectDirName } from '../../src/conversations.ts';

/** Transcript lines in Claude Code's shape: the hook's text, a turn, the titles. */
export const hookLine = (text: string) =>
  JSON.stringify({
    type: 'attachment',
    attachment: {
      type: 'hook_additional_context',
      content: [text],
      hookName: 'SessionStart',
      hookEvent: 'SessionStart',
    },
  });
/**
 * A session-start hook's record at a resume, as Claude Code 2.1.333 wrote it in echelon's `92a14df1` (03.12): the
 * text only in `stdout`, the hook's JSON, and no `hook_additional_context` beside it.
 */
export const resumeHookLine = (text: string, json = true) =>
  JSON.stringify({
    type: 'attachment',
    attachment: {
      type: 'hook_success',
      hookName: 'SessionStart:resume',
      toolUseID: '8dbc9cf3-e262-4c70-84e3-f9ca2783ef41',
      hookEvent: 'SessionStart',
      content: '',
      stdout: json
        ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }) + '\n'
        : text + '\n',
      stderr: '',
      exitCode: 0,
      command: '"${CLAUDE_PLUGIN_ROOT}"/scripts/session-start.sh',
      durationMs: 4127,
    },
    timestamp: '2026-12-03T02:32:57.903Z',
  });
export const userLine = (text: string, entrypoint = 'cli') =>
  JSON.stringify({ type: 'user', entrypoint, message: { role: 'user', content: text } });
export const promptLine = (text: string) => JSON.stringify({ type: 'last-prompt', lastPrompt: text });
/** A slash command the person typed: `/clear`, `/vdm:wrap`. */
export const commandLine = (name: string) =>
  userLine(`<command-name>/${name}</command-name>\n<command-message>${name}</command-message>`);
/** A `!` command the person ran in the input line. */
export const bashLine = (command: string) => userLine(`<bash-input>${command}</bash-input>`);
/** The agent running a skill. */
export const skillLine = (skill: string) =>
  JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Skill', input: { skill } }] },
  });
/** The agent's Bash call, as Claude Code writes it. */
export const bashCallLine = (command: string) =>
  JSON.stringify({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'toolu_2', name: 'Bash', input: { command, description: 'x' } }],
    },
  });
/** The agent's text: one block per entry, as Claude Code writes them. */
export const replyLine = (text: string) =>
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
/** The agent's thinking; `shown` — Claude Code shows it on the screen as an update (`thinkingDisplay`). */
export const thinkingLine = (text: string, shown = true) =>
  JSON.stringify({
    type: 'assistant',
    ...(shown ? { thinkingDisplay: 'updates' } : {}),
    message: { role: 'assistant', content: [{ type: 'thinking', thinking: text, signature: 'x' }] },
  });
/** A compaction's summary, which Claude Code files as a user entry, untagged. */
export const compactLine = (text: string) =>
  JSON.stringify({ type: 'user', isCompactSummary: true, message: { role: 'user', content: text } });
/** A tool's result, which Claude Code files as a user entry. */
export const toolResultLine = (text: string) =>
  JSON.stringify({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: text }] },
  });
export const titleLine = (text: string) => JSON.stringify({ type: 'ai-title', aiTitle: text });
/**
 * A turn as the harness files it since it marks whose turns are whose: `turnOrigin` and `origin.kind` — `human`
 * for what the person typed, `task_notification` for a background task's news (fields as in a transcript of
 * 2026-11-27).
 */
export const turnLine = (text: string, at: string, origin = 'human') =>
  JSON.stringify({
    type: 'user',
    isSidechain: false,
    message: { role: 'user', content: text },
    timestamp: at,
    turnOrigin: origin,
    origin: { kind: origin === 'task_notification' ? 'task-notification' : origin },
  });
/** What the person typed while the agent worked: Claude Code files it as a queued command first. */
export const queuedLine = (text: string, at: string) =>
  JSON.stringify({
    type: 'attachment',
    isSidechain: false,
    timestamp: at,
    attachment: {
      type: 'queued_command',
      prompt: text,
      commandMode: 'prompt',
      origin: { kind: 'human' },
      timestamp: at,
    },
  });
export const startedOn = (machine: string) =>
  hookLine(`${machineLine(machine)}; the agent in this project is started with \`vdx ai\``);

export const ID = {
  a: 'aaaaaaaa-1111-4111-8111-111111111111',
  b: 'bbbbbbbb-2222-4222-8222-222222222222',
  c: 'cccccccc-3333-4333-8333-333333333333',
  d: 'dddddddd-4444-4444-8444-444444444444',
};

/** Write a conversation into `<config>/projects/<dir>/`, its mtime `minutesAgo` back. */
export function writeConversation(
  config: string,
  root: string,
  id: string,
  lines: string[],
  minutesAgo: number,
): string {
  const dir = path.join(config, 'projects', projectDirName(root));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  const t = new Date(Date.now() - minutesAgo * 60_000);
  fs.utimesSync(file, t, t);
  return file;
}

/** Prompts typed on this machine, as Claude Code records them in `<config>/history.jsonl`. */
export function writeHistory(config: string, project: string, ids: string[]): void {
  fs.mkdirSync(config, { recursive: true });
  const lines = ids.map((id) =>
    JSON.stringify({ display: 'hi', pastedContents: {}, timestamp: 1, project, sessionId: id }),
  );
  fs.appendFileSync(path.join(config, 'history.jsonl'), lines.join('\n') + '\n');
}
