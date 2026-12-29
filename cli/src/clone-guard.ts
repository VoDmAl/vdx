import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { type Environment, expandHome, shellQuote } from './ai.ts';
import { isRemoteUrl } from './clone.ts';
import { realish, tilde, within } from './move-steps.ts';
import { at, str } from './narrow.ts';

/**
 * `vdx clone --hook` — the vdx plugin's PreToolUse hook on Bash (clone-onto-shelf DL #5): a `git clone` whose folder
 * lies past the shelf and the desk is refused before it runs, with the command that puts it in its place. Refused, not
 * hinted at: the clone of 2026-12-07 was on three machines before anybody read a word about it.
 *
 * It judges only what it can read in the command. A folder it cannot work out, one in a temporary or hidden folder or
 * inside a project, a bare clone, a source that is no server — the clone runs.
 */

/** Before the command, or in the session's environment: the clone goes where it says. */
const ANYWHERE = 'VDX_CLONE_ANYWHERE';

interface Word {
  text: string;
  /** false: it holds something only the shell knows — `$(…)`, a variable not set here. */
  known: boolean;
}

/** Where a command line starts: its folder, null — not known; the home; the variables the shell has. */
interface Shell {
  cwd: string | null;
  home: string;
  vars: Record<string, string | undefined>;
  /** Set before the shell that runs the line: `X=1 bash -c '…'`. */
  own?: Record<string, string>;
}

/** One command of a line, as it runs. */
interface Ran {
  verb: string;
  args: Word[];
  cwd: string | null;
  /** The variables set before it, for it alone. */
  own: Record<string, string>;
}

export interface StrayClone {
  url: string | null;
  /** The folder the clone would make. */
  folder: string;
}

/** Words a command may stand behind. */
const BEFORE = new Set([
  'then',
  'do',
  'else',
  'if',
  'while',
  'until',
  '{',
  '!',
  'time',
  'command',
  'nohup',
  'sudo',
  'env',
  'exec',
]);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
/** Options of `git` and of `git clone` whose value is the next word. */
const GIT_VALUES = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
const CLONE_VALUES = new Set([
  ...['-b', '--branch', '-o', '--origin', '-u', '--upload-pack', '-c', '--config', '-j', '--jobs', '--depth'],
  ...['--reference', '--reference-if-able', '--shallow-since', '--shallow-exclude', '--template', '--filter'],
  ...['--separate-git-dir', '--server-option', '--bundle-uri', '--ref-format', '--revision'],
]);

/** A git call: its subcommand, the words after it, and the folder it is about (`-C`); null — not one. */
export function gitCall(ran: Ran): { sub: string; args: Word[]; base: string | null } | null {
  if (ran.verb !== 'git') return null;
  const { args } = ran;
  let base = ran.cwd;
  let i = 0;
  for (; args[i]?.text.startsWith('-'); i++) {
    const option = args[i]!.text;
    if (!GIT_VALUES.has(option)) continue;
    const value = args[++i];
    if (option === '-C')
      base = value?.known && (base || path.isAbsolute(value.text)) ? path.resolve(base ?? '/', value.text) : null;
  }
  return args[i] ? { sub: args[i]!.text, args: args.slice(i + 1), base } : null;
}

/** Every `git clone` and `gh repo clone` of a server's repository in a shell command, with the folder it makes. */
export function clonesIn(command: string, start: Shell): StrayClone[] {
  const found: StrayClone[] = [];
  const clone = (args: Word[], base: string | null, repoOf: (w: Word) => string | null) => {
    const rest: Word[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a.text === '--bare' || a.text === '--mirror') return;
      if (a.text === '--') continue;
      if (a.text.startsWith('-')) {
        if (CLONE_VALUES.has(a.text)) i++;
      } else rest.push(a);
    }
    const [source, dir] = rest;
    if (!source) return;
    const url = source.known ? repoOf(source) : null;
    if (source.known && !url) return;
    if (dir ? !dir.known : !url) return;
    const name = dir ? dir.text : path.basename(url!.replace(/\/+$/, '').replace(/^.*:/, '')).replace(/\.git$/, '');
    if (!path.isAbsolute(name) && !base) return;
    found.push({ url, folder: path.resolve(base ?? '/', name) });
  };
  commandsIn(command, start, (ran) => {
    if (ran.own[ANYWHERE]) return;
    const { verb, args, cwd } = ran;
    if (verb === 'gh' && args[0]?.text === 'repo' && args[1]?.text === 'clone')
      clone(args.slice(2), cwd, (w) =>
        isRemoteUrl(w.text) ? w.text : /^[\w.-]+\/[\w.-]+$/.test(w.text) ? `https://github.com/${w.text}.git` : null,
      );
    const git = gitCall(ran);
    if (git?.sub === 'clone') clone(git.args, git.base, (w) => (isRemoteUrl(w.text) ? w.text : null));
  });
  return found;
}

/** Every command a shell line runs, in its order — a `bash -c '…'` opened; what only the shell knows stays unknown. */
export function commandsIn(command: string, start: Shell, visit: (ran: Ran) => void): void {
  const vars = { ...start.vars };
  let cwd = start.cwd;
  const outer: (string | null)[] = [];
  let words: Word[] = [];

  const run = () => {
    const cmd = words;
    words = [];
    const own = { ...start.own };
    for (;;) {
      const w = cmd[0];
      if (!w) return;
      const set = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w.text);
      if (set) {
        own[set[1]!] = set[2]!;
        // Only a word of its own stays for the next commands; before a command it is that command's.
        if (cmd.every((x) => /^[A-Za-z_]\w*=/.test(x.text))) vars[set[1]!] = w.known ? set[2] : undefined;
      } else if (w.text === 'timeout') {
        cmd.shift();
        while (cmd[0]?.text.startsWith('-')) cmd.shift();
      } else if (w.text !== 'export' && !BEFORE.has(w.text)) break;
      cmd.shift();
    }
    const [head, ...args] = cmd;
    const verb = path.basename(head!.text);
    if (verb === 'cd' || verb === 'pushd') {
      const to = args.find((a) => !/^-./.test(a.text));
      if (!to) cwd = start.home;
      else if (!to.known || to.text === '-' || (!cwd && !path.isAbsolute(to.text))) cwd = null;
      else cwd = path.resolve(cwd ?? '/', to.text);
      return;
    }
    if (SHELLS.has(verb)) {
      const c = args.findIndex((a) => /^-[a-z]*c$/.test(a.text));
      const script = c < 0 ? undefined : args[c + 1];
      if (script) commandsIn(script.text, { cwd, home: start.home, vars, own }, visit);
      return;
    }
    visit({ verb, args, cwd, own });
  };

  // A here-document is another program's text, not commands.
  const s = command.replace(/(<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\2[^\n]*\n)(?:[\s\S]*?\n)??[ \t]*\3(?=\n|$)/g, '$1');
  let word: Word | null = null;
  let dropNext = false;
  const grow = (text: string, known = true) => {
    word ??= { text: '', known: true };
    word.text += text;
    word.known &&= known;
  };
  const endWord = () => {
    if (word && !dropNext) words.push(word);
    if (word) dropNext = false;
    word = null;
  };
  /** `$…` at `i`: grows the word, returns the index after it. */
  const expand = (i: number): number => {
    const v = /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/.exec(s.slice(i, i + 200));
    if (v) {
      const value = vars[(v[1] ?? v[2])!];
      grow(value ?? '', value !== undefined);
      return i + v[0].length;
    }
    const open = s[i + 1];
    if (open !== '(' && open !== '{') {
      grow('$', false);
      return i + 1;
    }
    const close = open === '(' ? ')' : '}';
    let depth = 0;
    let j = i + 1;
    for (; j < s.length; j++) {
      if (s[j] === open) depth++;
      else if (s[j] === close && --depth === 0) break;
    }
    grow('', false);
    return j + 1;
  };
  for (let i = 0; i < s.length;) {
    const c = s[i]!;
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      grow(s.slice(i + 1, end < 0 ? s.length : end));
      i = end < 0 ? s.length : end + 1;
    } else if (c === '"') {
      grow('');
      for (i++; i < s.length && s[i] !== '"';) {
        if (s[i] === '\\' && i + 1 < s.length) {
          if (s[i + 1] !== '\n') grow('$`"\\'.includes(s[i + 1]!) ? s[i + 1]! : s.slice(i, i + 2));
          i += 2;
        } else if (s[i] === '$') i = expand(i);
        else grow(s[i]!, s[i++] !== '`');
      }
      i++;
    } else if (c === '\\') {
      if (s[i + 1] !== '\n') grow(s[i + 1] ?? '');
      i += 2;
    } else if (c === '$') i = expand(i);
    else if (c === '~' && !word && /^(?:[/\s;&|)]|$)/.test(s.slice(i + 1, i + 2))) {
      grow(start.home);
      i++;
    } else if (c === '#' && !word) {
      const end = s.indexOf('\n', i);
      i = end < 0 ? s.length : end;
    } else if (c === ' ' || c === '\t') {
      endWord();
      i++;
    } else if (c === '<' || c === '>' || (c === '&' && s[i + 1] === '>')) {
      // A redirect: its descriptor and its file are no arguments.
      const fd: Word | null = word;
      if (fd && /^\d+$/.test((fd as Word).text)) word = null;
      endWord();
      i += /^[<>&|-]+/.exec(s.slice(i, i + 8))![0].length;
      dropNext = true;
    } else if (';&|\n()'.includes(c)) {
      endWord();
      dropNext = false;
      run();
      if (c === '(') outer.push(cwd);
      if (c === ')' && outer.length) cwd = outer.pop()!;
      i++;
    } else {
      grow(c, c !== '`');
      i++;
    }
  }
  endWord();
  run();
}

/** The project a folder lies in: the nearest folder above it with `.git` — but not the home, nor one that holds it. */
function inProject(folder: string, home: string): boolean {
  for (let dir = path.dirname(folder); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (within(home, dir)) return false;
    if (fs.existsSync(path.join(dir, '.git'))) return true;
  }
  return false;
}

/** The hook's answer to Claude Code: a refusal as JSON, or null — the command runs. */
export function guardClone(
  hookInput: string,
  environment: Environment,
  deps: { env: NodeJS.ProcessEnv; home: string; temporary?: string[] },
): string | null {
  const { env } = deps;
  const temporary = deps.temporary ?? [os.tmpdir(), env['TMPDIR'], '/tmp', '/var/tmp', '/var/folders'];
  const home = realish(deps.home);
  if (env[ANYWHERE]) return null;
  if (!environment.move?.shelf) return null;
  const shelf = realish(expandHome(environment.move.shelf, deps.home));
  // A shelf that is not mounted takes no clone: nothing better to offer.
  if (!fs.existsSync(shelf)) return null;
  const desk = environment.move.desk ? realish(expandHome(environment.move.desk, deps.home)) : null;
  let input: unknown;
  try {
    input = JSON.parse(hookInput);
  } catch {
    return null;
  }
  const command = str(at(at(input, 'tool_input'), 'command'));
  if (!command) return null;
  const project = env['CLAUDE_PROJECT_DIR'] ? realish(env['CLAUDE_PROJECT_DIR']) : null;
  const free = [shelf, ...(desk ? [desk] : []), ...temporary].filter((p): p is string => !!p).map(realish);
  // A project without git is one too; the home, where a session may run as well, is not.
  if (project && !within(home, project)) free.push(project);
  const stray = clonesIn(command, {
    cwd: str(at(input, 'cwd')) ?? null,
    home: deps.home,
    vars: { ...env, HOME: deps.home },
  }).find((c) => {
    const folder = realish(c.folder);
    if (free.some((root) => within(folder, root) && folder !== project)) return false;
    // ~/.tmux/plugins and the like: a tool's own place.
    if (folder.split(path.sep).some((part) => part.startsWith('.'))) return false;
    return !inProject(folder, home);
  });
  if (!stray) return null;
  const group = path.basename(path.dirname(stray.folder));
  const known = !!desk && fs.existsSync(path.join(desk, group));
  const into = known ? shellQuote(group) : '<group>';
  const cmd = `vdx clone ${stray.url ? shellQuote(stray.url) : '<url>'}`;
  const reason =
    `vdx: not cloned — ${tilde(realish(stray.folder), home)} is past the shelf and the desk, where every clone lives, and Syncthing ` +
    `would carry a second copy to every machine. Run \`${cmd}\`: it clones onto the shelf (${tilde(shelf, home)}/<host>/<group>/<repo>), ` +
    `or names the clone already there, and prints its folder` +
    (desk
      ? `; \`--link ${into}\` adds a link in that group on the desk, \`--take\` or \`--in ${into}\` puts it onto the desk for work`
      : '') +
    `. A throwaway clone goes into a temporary folder. If the user wants it exactly there: ${ANYWHERE}=1 before git.`;
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  });
}
