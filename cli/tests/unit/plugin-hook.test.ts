import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readConversation, topicLine } from '../../src/conversations.ts';
import { ID, hookLine, userLine } from './transcripts.ts';

// The vdx plugin's SessionStart hook, run against a stub `vdx`.
const HOOK = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'session-start.sh');

// --version answers $STUB_VERSION ("old": fails, as before 0.13.1); every other
// call is logged, and `ai --check` prints two lines and exits 3 (drift).
const STUB = `#!/bin/sh
if [ "$1" = --version ]; then
  [ "$STUB_VERSION" = old ] && { echo usage >&2; exit 1; }
  echo "$STUB_VERSION"; exit 0
fi
echo "$*" >> "$STUB_LOG"
if [ "$1 $2" = "ai --check" ]; then
  [ -n "$STUB_SILENT" ] && exit 0
  printf 'vdx ai: started with "vdx ai"\\n✗ this session runs without --flag\\n'; exit 3
fi
if [ "$1 $2" = "doctor --check" ]; then
  [ -n "$STUB_HOOKS" ] && echo "$STUB_HOOKS"
  exit 0
fi
if [ "$1 $2" = "audit --check" ]; then
  [ -n "$STUB_STANDARD" ] && echo "$STUB_STANDARD"
  exit 0
fi
exit 0
`;

/** What the hook hands the session: `hookSpecificOutput.additionalContext` of its JSON. */
const contextOf = (stdout: string): string =>
  (JSON.parse(stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;

const eventOf = (stdout: string): string =>
  (JSON.parse(stdout) as { hookSpecificOutput: { hookEventName: string } }).hookSpecificOutput.hookEventName;

describe('plugin SessionStart hook', () => {
  let dir: string;
  let bin: string;
  let nodeBin: string;
  let log: string;
  // Node from a folder of its own: its install folder holds a global vdx on a machine that has one.
  const run = (env: Record<string, string>, withVdx = true, input = '') =>
    spawnSync('/bin/sh', [HOOK], {
      encoding: 'utf8',
      input,
      env: {
        PATH: [...(withVdx ? [bin] : []), nodeBin, '/usr/bin', '/bin'].join(':'),
        STUB_LOG: log,
        CLAUDE_PROJECT_DIR: '/projects/my project',
        ...env,
      },
    });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-hook-'));
    bin = path.join(dir, 'bin');
    log = path.join(dir, 'calls.log');
    nodeBin = path.join(dir, 'node-bin');
    fs.mkdirSync(bin);
    fs.mkdirSync(nodeBin);
    fs.symlinkSync(process.execPath, path.join(nodeBin, 'node'));
    fs.writeFileSync(path.join(bin, 'vdx'), STUB, { mode: 0o755 });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('hands the check to the agent as additionalContext', () => {
    for (const version of ['0.18.0', '0.19.2', '0.21.1']) {
      fs.rmSync(log, { force: true });
      const r = run({ STUB_VERSION: version });
      expect(r.status, version).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual({
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: 'vdx ai: started with "vdx ai"\n✗ this session runs without --flag',
        },
      });
      expect(calls()).toBe('ai --check /projects/my project\n');
    }
  });

  it('from 0.22 adds the hooks that do not run here, after the launch check', () => {
    for (const [version, audit] of [
      ['0.22.0', ''],
      ['1.0.0', 'audit --check /projects/my project\n'],
    ] as const) {
      fs.rmSync(log, { force: true });
      const r = run({ STUB_VERSION: version, STUB_HOOKS: 'vdx doctor: git hooks — husky off' });
      expect(contextOf(r.stdout), version).toBe(
        'vdx ai: started with "vdx ai"\n✗ this session runs without --flag\nvdx doctor: git hooks — husky off',
      );
      expect(calls(), version).toBe(`ai --check /projects/my project\ndoctor --check /projects/my project\n${audit}`);
    }
    // nothing from ai --check: the hooks line stands alone
    const r = run({ STUB_VERSION: '0.22.0', STUB_SILENT: '1', STUB_HOOKS: 'vdx doctor: personal hooks — off' });
    expect(contextOf(r.stdout)).toBe('vdx doctor: personal hooks — off');
  });

  it('from 0.76 adds the line of audit --check — the standard of the class, a new project without a manifest', () => {
    const line = 'vdx audit: below the `site` standard on 2 axes — first `ci` L4: …';
    const r = run({ STUB_VERSION: '0.76.0', STUB_SILENT: '1', STUB_STANDARD: line });
    expect(contextOf(r.stdout)).toBe(line);
    expect(calls()).toContain('audit --check /projects/my project');
  });

  it('never asks audit --check of a vdx older than 0.76 — it would print the whole report', () => {
    run({ STUB_VERSION: '0.75.0', STUB_STANDARD: 'x' });
    expect(calls()).not.toContain('audit');
  });

  it('never asks doctor --check of a vdx older than 0.22 — it would print the whole report', () => {
    run({ STUB_VERSION: '0.21.1', STUB_HOOKS: 'x' });
    expect(calls()).not.toContain('doctor');
  });

  it('never calls `vdx ai` on a vdx that would take --check for a launch', () => {
    for (const version of ['0.15.0', '0.17.0', 'old']) {
      const r = run({ STUB_VERSION: version });
      expect(r.status, version).toBe(0);
      expect(r.stdout, version).toBe('');
      expect(calls(), version).toBe('');
    }
  });

  it("from 0.46 names the conversation the hook's input says starts — for the record of the tmux pane", () => {
    const input = JSON.stringify({ session_id: ID.a, source: 'clear', hook_event_name: 'SessionStart' });
    run({ STUB_VERSION: '0.46.0' }, true, input);
    expect(calls()).toBe(
      `ai --check /projects/my project --conversation ${ID.a}\ndoctor --check /projects/my project\n`,
    );
    // An older vdx refuses a flag next to --check; input that names no conversation adds none.
    for (const [version, text] of [
      ['0.45.0', input],
      ['0.46.0', '{"session_id": "../x"}'],
      ['0.46.0', 'not json'],
      ['0.46.0', ''],
    ]) {
      fs.rmSync(log, { force: true });
      expect(run({ STUB_VERSION: version! }, true, text).status, `${version} ${text}`).toBe(0);
      expect(calls().split('\n')[0], `${version} ${text}`).toBe('ai --check /projects/my project');
    }
  });

  it('from 0.88 names the model too, when the input has one — after a compact (session-effort Sidetrack #2)', () => {
    const check = (version: string, input: object) => {
      fs.rmSync(log, { force: true });
      expect(run({ STUB_VERSION: version }, true, JSON.stringify(input)).status).toBe(0);
      return calls().split('\n')[0];
    };
    const plain = `ai --check /projects/my project --conversation ${ID.a}`;
    const compact = { session_id: ID.a, source: 'compact', model: 'claude-one-5[1m]' };
    expect(check('0.88.0', compact)).toBe(`${plain} --model claude-one-5[1m]`);
    expect(check('0.87.0', compact)).toBe(plain);
    expect(check('0.88.0', { session_id: ID.a, source: 'startup' })).toBe(plain);
    expect(check('0.88.0', { ...compact, model: 'x; rm' })).toBe(plain);
  });

  it('is silent without vdx, and when the check has nothing to say', () => {
    expect(run({ STUB_VERSION: '0.18.0' }, false).stdout).toBe('');
    expect(run({ STUB_VERSION: '0.18.0', STUB_SILENT: '1' }).stdout).toBe('');
    expect(run({ STUB_VERSION: '0.22.0', STUB_SILENT: '1' }).stdout).toBe('');
  });
});

// The vdx plugin's UserPromptSubmit hook: a focused session's topic with every message.
const TOPIC_HOOK = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'focused-topic.sh');

describe('plugin UserPromptSubmit hook: the topic of a focused session', () => {
  let dir: string;
  let bin: string;
  let log: string;
  const run = (env: Record<string, string>) =>
    spawnSync('/bin/sh', [TOPIC_HOOK], {
      encoding: 'utf8',
      env: {
        PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
        STUB_LOG: log,
        CLAUDE_PROJECT_DIR: "/projects/it's mine",
        VDX_FOCUSED: '1',
        TMUX_PANE: '%7',
        ...env,
      },
    });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-topic-hook-'));
    bin = path.join(dir, 'bin');
    log = path.join(dir, 'calls.log');
    fs.mkdirSync(bin);
    // tmux answers the session's option; vdx only its version.
    fs.writeFileSync(
      path.join(bin, 'tmux'),
      '#!/bin/sh\necho "tmux $*" >> "$STUB_LOG"\nprintf \'%s\\n\' "$STUB_TOPIC"\n',
      {
        mode: 0o755,
      },
    );
    fs.writeFileSync(path.join(bin, 'vdx'), '#!/bin/sh\necho "vdx $*" >> "$STUB_LOG"\necho "$STUB_VERSION"\n', {
      mode: 0o755,
    });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('outside a focused session, or outside tmux, it runs nothing and says nothing', () => {
    expect(run({ VDX_FOCUSED: '', STUB_TOPIC: 'x' }).stdout).toBe('');
    expect(run({ TMUX_PANE: '', STUB_TOPIC: 'x' }).stdout).toBe('');
    expect(calls()).toBe('');
  });

  it('brings the topic on a line of its own — the one vdx reads back from the transcript — and what to do off it', () => {
    // Claude Code runs hooks under the user's UTF-8 locale; macOS /bin/sh (bash 3.2) then read the first byte
    // of » as part of $topic, and the topic came out as «U+FFFD (focused-topic Sidetrack #1).
    const utf8 = run({ STUB_TOPIC: 'релиз 0.41 «тема» $HOME `x`', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' });
    expect(contextOf(utf8.stdout).split('\n')[0]).toBe(topicLine('релиз 0.41 «тема» $HOME `x`'));
    fs.rmSync(log, { force: true });
    const r = run({ STUB_TOPIC: 'релиз 0.41 «тема» $HOME `x`' });
    expect(r.status).toBe(0);
    const text = contextOf(r.stdout);
    expect(text.split('\n')[0]).toBe(topicLine('релиз 0.41 «тема» $HOME `x`'));
    expect(text).toContain('«🎯 off topic «<the topic>»»');
    expect(text).toContain('a topic longer than a few words by its first words and «…»');
    expect(text).toContain(`run \`vdx ai '/projects/it'\\''s mine' --focused "<topic>"\``);
    // Off the topic: the line the user copies, ready — and not one to run here.
    expect(text).toContain(`\`vdx ai '/projects/it'\\''s mine' --focused "<the topic you suggest>"\``);
    expect(text).toContain("here it would change this session's topic");
    // The first review (focused-topic, 2026-11-13): «что дальше» and «закрываем? wrap?» were marked off the
    // topic; the agent put 🎯 on its own finds and on letters, and twice in one answer.
    expect(text).toContain('a question about this session itself (what next, what is left, whether to wrap it up)');
    expect(text).toContain("The 🎯 line answers a message of the user's, once per answer");
    // A topic of the user's says what happened, not only what the session is about (focused-topic-hook-budget #1).
    expect(text).toContain('A topic the user gave is their first message: read it as content');
    expect(text).not.toContain('--new');
    expect(r.stdout).toContain('"hookEventName":"UserPromptSubmit"');
    expect(calls()).toBe('tmux -u display-message -p -t %7 #{@vdx_topic}\n');
    const file = path.join(dir, `${ID.a}.jsonl`);
    fs.writeFileSync(file, [hookLine(text), userLine('hi')].join('\n') + '\n');
    expect(readConversation(file, new Date())?.topic).toBe('релиз 0.41 «тема» $HOME `x`');
  });

  it('a long topic goes in once: what to do with it still reaches the session (focused-topic-hook-budget)', () => {
    // Claude Code shows a hook's output in full up to ~10 000 characters (the longest seen whole: 9 793), the
    // rest goes to a file with a 2 KB preview. A topic of 6.6 KB, quoted three times, made 21 KB (echelon,
    // 2026-11-24). Bytes, not characters: there are no fewer of them.
    const topic = Array(120).fill('Шаг 40а очереди кода — план этапа.').join(' ');
    expect(Buffer.byteLength(topic)).toBeGreaterThan(7000);
    const text = contextOf(run({ STUB_TOPIC: topic, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' }).stdout);
    expect(Buffer.byteLength(text)).toBeLessThan(9793);
    expect(text.split(topic).length - 1).toBe(1);
    const [first, second] = text.split('\n');
    expect(first).toBe(topicLine(topic));
    expect(second).toMatch(
      /^· Keep the conversation in it\..*run `vdx ai .* --focused "<topic>"` \(it changes this session's topic and nothing else\)\.$/,
    );
  });

  it('no topic yet: asks the agent to set one — only of a vdx that takes it', () => {
    const asked = contextOf(run({ STUB_TOPIC: '', STUB_VERSION: '0.41.0' }).stdout);
    expect(asked).toContain('· This focused session has no topic yet');
    // A topic is what other agents compare: a title, not the user's words (vdx-ai-predictable DL #30).
    expect(asked).toContain(
      "a title of a few words (what the session is about, as other agents will compare it), not the user's sentence and not an instruction",
    );
    for (const version of ['0.40.0', ''])
      expect(run({ STUB_TOPIC: '', STUB_VERSION: version }).stdout, version).toBe('');
  });
});

// The vdx plugin's @vdx_state hooks (UserPromptSubmit, Stop, SessionEnd), against stub tmux and vdx.
const STATE_HOOK = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'session-state.sh');

describe('plugin @vdx_state hooks: the state the cmux sidebar shows (vdx-ai-predictable Sidetrack #4)', () => {
  let dir: string;
  let bin: string;
  let log: string;
  const run = (event: string, env: Record<string, string> = {}, input = '') =>
    spawnSync('/bin/sh', [STATE_HOOK, event], {
      encoding: 'utf8',
      input,
      env: {
        PATH: [bin, '/usr/bin', '/bin'].join(':'),
        STUB_LOG: log,
        CLAUDE_PROJECT_DIR: "/projects/it's mine",
        TMUX: '/tmp/tmux-501/default,1,0',
        TMUX_PANE: '%7',
        STUB_VERSION: '0.50.0',
        ...env,
      },
    });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
  /** The Stop hook leaves its work in the background: wait until the log holds `n` lines. */
  const settle = (n: number) => {
    for (let i = 0; i < 100 && calls().split('\n').filter(Boolean).length < n; i++) spawnSync('/bin/sleep', ['0.05']);
    return calls();
  };
  const stopInput = JSON.stringify({ session_id: ID.a, hook_event_name: 'Stop', stop_hook_active: false });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-state-hook-'));
    bin = path.join(dir, 'bin');
    log = path.join(dir, 'calls.log');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\necho "tmux $*" >> "$STUB_LOG"\n', { mode: 0o755 });
    fs.writeFileSync(
      path.join(bin, 'vdx'),
      '#!/bin/sh\nif [ "$1" = --version ]; then echo "$STUB_VERSION"; exit 0; fi\necho "vdx $*" >> "$STUB_LOG"\n',
      { mode: 0o755 },
    );
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('a prompt, and the end of the session, unset the option of the pane’s session — nothing computed, nothing said', () => {
    for (const event of ['prompt', 'end']) {
      fs.rmSync(log, { force: true });
      const r = run(event, {}, JSON.stringify({ session_id: ID.a, prompt: 'go on' }));
      expect(r.status, event).toBe(0);
      expect(r.stdout + r.stderr, event).toBe('');
      expect(calls(), event).toBe('tmux set-option -u -t %7 @vdx_state\n');
    }
  });

  // restore-after-any-crash Sidetrack #7: a claude an agent started from its shell has the pane's TMUX_PANE too.
  it("in a claude run by another agent's shell it does nothing; under one agent, or above the tmux server, it works", () => {
    const ps = (rows: string[]) =>
      fs.writeFileSync(
        path.join(bin, 'ps'),
        `#!/bin/sh\nhook=$(/bin/ps -o ppid= -p $$ | tr -d ' ')\ncat <<EOF\n$hook 90 /bin/sh\n${rows.join('\n')}\nEOF\n`,
        { mode: 0o755 },
      );
    const PIDS = ['90 80 /x/Claude Code/claude', '80 70 /bin/zsh'];
    // The hook asks about its parent: this process.
    const parent = `${process.pid} 90 node`;
    ps([parent, ...PIDS, '70 60 claude', '60 1 tmux']);
    for (const event of ['prompt', 'end', 'stop']) expect(run(event, {}, stopInput).status, event).toBe(0);
    spawnSync('/bin/sleep', ['0.3']);
    expect(calls()).toBe('');
    ps([parent, ...PIDS, '70 60 tmux', '60 1 claude']);
    run('prompt', {}, stopInput);
    expect(calls()).toBe('tmux set-option -u -t %7 @vdx_state\n');
  });

  it('the end of a turn computes it again with vdx ai --state, for the conversation the hook names', () => {
    const r = run('stop', {}, stopInput);
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toBe('');
    expect(settle(1)).toBe(`vdx ai --state /projects/it's mine --conversation ${ID.a}\n`);
    fs.rmSync(log, { force: true });
    run('stop', {}, '{"hook_event_name":"Stop"}');
    expect(settle(1)).toBe(`vdx ai --state /projects/it's mine\n`);
  });

  it('…only of a vdx that has --state (0.50): an older one refuses it, and before 0.16 would start an agent', () => {
    for (const version of ['0.49.3', '0.15.0', '']) {
      fs.rmSync(log, { force: true });
      expect(run('stop', { STUB_VERSION: version }, stopInput).status, version).toBe(0);
      spawnSync('/bin/sleep', ['0.3']);
      expect(calls(), version).toBe('');
    }
  });

  it('outside tmux, without tmux or vdx, or with no event it knows, it does nothing', () => {
    for (const [event, env] of [
      ['prompt', { TMUX: '' }],
      ['stop', { TMUX_PANE: '' }],
      ['bogus', {}],
    ] as const) {
      const r = run(event, env, stopInput);
      expect(r.status, event).toBe(0);
    }
    fs.rmSync(path.join(bin, 'vdx'));
    expect(run('stop', {}, stopInput).status).toBe(0);
    spawnSync('/bin/sleep', ['0.3']);
    expect(calls()).toBe('');
  });
});

// The vdx plugin's hook on an agent whose Claude Code file an update erased (agent-binary-replaced).
const BINARY_HOOK = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'agent-binary.sh');

describe('plugin hook: the agent runs on a file an update of claude-code erased (agent-binary-replaced)', () => {
  let dir: string;
  let log: string;
  /**
   * The hook under a real process named `claude` — a copy of bash — that first does to its own file what
   * `brew upgrade` does: renames the version's folder to `….upgrading` and erases it (`erase`).
   */
  const run = (event: string, input: object, opts: { erase?: boolean; env?: Record<string, string> } = {}) => {
    const version = path.join(dir, '2.1.1');
    const command = [
      ...(opts.erase === false ? [] : [`mv '${version}' '${version}.upgrading'`, `rm '${version}.upgrading/claude'`]),
      `/bin/sh '${BINARY_HOOK}' ${event}`,
      'true', // so bash does not exec the hook in its own place
    ].join('; ');
    return spawnSync(path.join(dir, 'claude'), ['-c', command], {
      encoding: 'utf8',
      input: JSON.stringify(input),
      env: {
        PATH: [path.join(dir, 'bin'), path.dirname(process.execPath), '/usr/sbin', '/usr/bin', '/bin'].join(':'),
        STUB_LOG: log,
        STUB_VERSION: '0.86.0',
        CLAUDE_PROJECT_DIR: "/projects/it's mine",
        TMUX: '/tmp/tmux-501/default,1,0',
        ...opts.env,
      },
    });
  };
  const prompt = { hook_event_name: 'UserPromptSubmit', prompt: 'go on' };
  // The forms Claude Code 2.1.355 gives a refusal: a failed call's `error`, and the stdout of a command that went on.
  const failed = (tool: string, error: string) => ({
    hook_event_name: 'PostToolUseFailure',
    tool_name: tool,
    tool_input: {},
    error,
  });
  const bash = (stdout: string, command = 'ls ~/Downloads | head') => ({
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: { command },
    tool_response: { stdout, stderr: '', interrupted: false, isImage: false },
  });

  const install = () => {
    fs.rmSync(path.join(dir, '2.1.1.upgrading'), { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, '2.1.1'));
    const binary = path.join(dir, '2.1.1', 'claude');
    fs.copyFileSync('/bin/bash', binary);
    fs.chmodSync(binary, 0o755);
    // macOS kills a copy of its own bash until the copy has a signature of its own.
    if (process.platform === 'darwin') spawnSync('/usr/bin/codesign', ['-f', '-s', '-', binary]);
    fs.rmSync(path.join(dir, 'claude'), { force: true });
    fs.symlinkSync(binary, path.join(dir, 'claude'));
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-binary-hook-')));
    log = path.join(dir, 'calls.log');
    fs.mkdirSync(path.join(dir, 'bin'));
    install();
    fs.writeFileSync(path.join(dir, 'bin', 'vdx'), '#!/bin/sh\necho "vdx $*" >> "$STUB_LOG"\necho "$STUB_VERSION"\n', {
      mode: 0o755,
    });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('a message: names the erased file and hands over the restart, on the yes of the user', () => {
    const r = run('prompt', prompt);
    expect(r.stderr).toBe('');
    expect(eventOf(r.stdout)).toBe('UserPromptSubmit');
    const text = contextOf(r.stdout);
    expect(text).toContain(`${path.join(dir, '2.1.1.upgrading', 'claude')}`);
    expect(text).toContain('an update of claude-code erased');
    expect(text).toContain(`\`vdx ai --restart '/projects/it'\\''s mine'\``);
    expect(text).toContain('Never restart without that yes');
  });

  it('the file is there: nothing said, on a message or on a refusal', () => {
    for (const [event, input] of [
      ['prompt', prompt],
      ['tool', failed('Read', "EPERM: operation not permitted, open '/x'")],
    ] as const) {
      const r = run(event, input, { erase: false });
      expect(r.status, event).toBe(0);
      expect(r.stdout + r.stderr, event).toBe('');
    }
  });

  it('the restart is the one of the session’s mode', () => {
    for (const [env, line] of [
      [{ VDX_FOCUSED: '1' }, 'vdx ai --focused --restart '],
      [{ VDX_HQ: '1' }, 'vdx ai --hq --restart '],
      [{ VDX_INTERCOM: '1' }, 'vdx ai --intercom --restart '],
    ] as const) {
      expect(contextOf(run('prompt', prompt, { env }).stdout), line).toContain(`\`${line}'/projects/`);
      install();
    }
  });

  it('outside tmux, or with a vdx that restarts another session (before 0.59): the user exits and starts it', () => {
    const text = contextOf(run('prompt', prompt, { env: { TMUX: '' } }).stdout);
    expect(text).not.toContain('--restart');
    expect(text).toContain(`exits this session and runs \`vdx ai '/projects/it'\\''s mine'\``);
  });

  it('an older vdx: the same way out', () => {
    expect(contextOf(run('prompt', prompt, { env: { STUB_VERSION: '0.58.0' } }).stdout)).not.toContain('--restart');
  });

  it('a call refused with EPERM: the cause is the erased file, not the rights of macOS — on the first refusal', () => {
    const r = run('tool', failed('Bash', 'Exit code 1\nls: /Users/me/Downloads/: Operation not permitted'));
    expect(r.stderr).toBe('');
    expect(eventOf(r.stdout)).toBe('PostToolUseFailure');
    expect(contextOf(r.stdout)).toContain('do not send the user to System Settings');
    expect(contextOf(r.stdout)).toContain('--restart');
  });

  it('…and one a pipe hid from the exit code', () => {
    const r = run('tool', bash('ls: /Users/me/Downloads/: Operation not permitted\n'));
    expect(eventOf(r.stdout)).toBe('PostToolUse');
    expect(contextOf(r.stdout)).toContain('do not send the user to System Settings');
  });

  it('a call that was not refused says nothing: another error, or the words only in the command', () => {
    const other = run('tool', failed('Bash', 'Exit code 1\nnpm ERR! missing script'));
    expect(other.stdout + other.stderr).toBe('');
  });

  it('…the words in the command alone are no refusal', () => {
    const r = run('tool', bash('src/ai.ts:12\n', 'grep -rl "Operation not permitted" src'));
    expect(r.stdout + r.stderr).toBe('');
  });

  it('hooks.json runs it on a message, on Bash and on every failed call, each with a time limit', () => {
    const file = path.resolve(__dirname, '..', '..', '..', 'plugin', 'hooks', 'hooks.json');
    type Entry = { matcher?: string; hooks: { command: string; timeout?: number }[] };
    const { hooks } = JSON.parse(fs.readFileSync(file, 'utf8')) as { hooks: Record<string, Entry[]> };
    const of = (event: string) =>
      (hooks[event] ?? []).flatMap((e) =>
        e.hooks.filter((h) => h.command.includes('agent-binary.sh')).map((h) => [e.matcher, h.command, h.timeout]),
      );
    const command = (event: string) => `"\${CLAUDE_PLUGIN_ROOT}"/scripts/agent-binary.sh ${event}`;
    expect(of('UserPromptSubmit')).toEqual([[undefined, command('prompt'), 5]]);
    expect(of('PostToolUse')).toEqual([['Bash', command('tool'), 5]]);
    expect(of('PostToolUseFailure')).toEqual([[undefined, command('tool'), 5]]);
  });
});
