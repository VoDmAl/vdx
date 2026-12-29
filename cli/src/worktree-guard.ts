import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { remotePathWord, shellQuote } from './ai.ts';
import { commandsIn, gitCall } from './clone-guard.ts';
import { realish } from './move-steps.ts';
import { at, str } from './narrow.ts';

/**
 * The worktrees agents keep inside a project, `.claude/worktrees/<name>` (vdx-ai-predictable DL #39). Syncthing carries
 * `.git` between the machines, with the trees' records in `.git/worktrees`, and since 2026-12-26 not the trees'
 * files: a tree lives on one machine, and its record is on all of them.
 */
interface AgentTree {
  /** Its folder's: git may name the record otherwise. */
  name: string;
  folder: string;
  /** Its folder is on this machine. */
  here: boolean;
}

/** The agents' trees the records of a repository name; `common` — its `.git` folder. */
export function agentTrees(common: string): AgentTree[] {
  const records = path.join(common, 'worktrees');
  let names: string[];
  try {
    names = fs.readdirSync(records);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    try {
      const admin = path.join(records, name);
      const folder = path.dirname(path.resolve(admin, fs.readFileSync(path.join(admin, 'gitdir'), 'utf8').trim()));
      return folder.includes('/.claude/worktrees/')
        ? [{ name: path.basename(folder), folder, here: fs.existsSync(folder) }]
        : [];
    } catch {
      return [];
    }
  });
}

/** Before the command, or in the session's environment: it runs, whatever the other machines have. */
const ANYWAY = 'VDX_WORKTREE_ANYWAY';

interface Deps {
  env: NodeJS.ProcessEnv;
  home: string;
  /** The other machines of the profile. */
  machines: string[];
  /** Runs a script there; null or a status that is not 0 — no answer. */
  ask: (machine: string, script: string) => { status: number; stdout: string } | null;
}

function commonDir(folder: string): string | null {
  try {
    const args = ['-C', folder, 'rev-parse', '--path-format=absolute', '--git-common-dir'];
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/** Which of `trees` have their files on `machine`; null — it does not say (no answer, or the project is not there now). */
function treesOn(machine: string, main: string, trees: AgentTree[], deps: Deps): AgentTree[] | null {
  const word = (p: string) => remotePathWord(p, deps.home);
  const each = trees.map((t) => `[ -e ${word(path.join(t.folder, '.git'))} ] && echo yes || echo no`).join('; ');
  const res = deps.ask(machine, `[ -d ${word(path.join(main, '.git'))} ] || exit 9; ${each}`);
  if (!res || res.status !== 0) return null;
  const said = res.stdout.trim().split('\n');
  return said.length === trees.length ? trees.filter((_, i) => said[i] === 'yes') : null;
}

/**
 * The vdx plugin's PreToolUse hook on Bash, beside the clone guard (`vdx clone --hook`): a `git worktree prune` or
 * `git worktree remove` that would delete the record of a tree living on another machine is refused — the deletion
 * would go there by Syncthing, and the live tree, uncommitted work in it, would stop being a repository. The other
 * machines are asked, so a record nobody's files stand behind goes as git takes it.
 */
export function guardWorktree(hookInput: string, deps: Deps): string | null {
  if (deps.env[ANYWAY] || deps.machines.length === 0) return null;
  let input: unknown;
  try {
    input = JSON.parse(hookInput);
  } catch {
    return null;
  }
  const command = str(at(at(input, 'tool_input'), 'command'));
  if (!command) return null;
  let reason: string | null = null;
  commandsIn(
    command,
    { cwd: str(at(input, 'cwd')) ?? null, home: deps.home, vars: { ...deps.env, HOME: deps.home } },
    (ran) => {
      const git = reason || ran.own[ANYWAY] ? null : gitCall(ran);
      if (git?.sub !== 'worktree' || !git.base) return;
      const [op, ...args] = git.args;
      const flags = args.filter((a) => a.text.startsWith('-')).map((a) => a.text);
      const prune = op?.text === 'prune' && !flags.some((f) => f === '-n' || f === '--dry-run');
      if (!prune && op?.text !== 'remove') return;
      const common = commonDir(git.base);
      if (!common) return;
      const named = args.filter((a) => a.known && !a.text.startsWith('-')).map((a) => a.text);
      // git takes a tree by its path, or by the end of it that is its own.
      const isNamed = (t: AgentTree) =>
        named.some((n) => realish(path.resolve(git.base!, n)) === realish(t.folder) || t.folder.endsWith(`/${n}`));
      const doomed = agentTrees(common).filter((t) => (prune ? !t.here : isNamed(t)));
      if (doomed.length === 0) return;
      reason = refusal(doomed, path.dirname(common), deps);
    },
  );
  if (!reason) return null;
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  });
}

function refusal(doomed: AgentTree[], main: string, deps: Deps): string | null {
  const answers = deps.machines.map((machine) => ({ machine, trees: treesOn(machine, main, doomed, deps) }));
  const living = answers.flatMap(({ machine, trees }) => (trees ?? []).map((t) => ({ machine, t })));
  const silent = answers.filter((a) => a.trees === null).map((a) => a.machine);
  // A tree whose files are here is this machine's to remove, unless another one is known to have it as well.
  const unknown = silent.length ? doomed.filter((t) => !t.here && !living.some((l) => l.t === t)) : [];
  if (living.length === 0 && unknown.length === 0) return null;
  const list = (trees: AgentTree[]) => trees.map((t) => t.name).join(', ');
  const both = living.filter((l) => l.t.here);
  return [
    `vdx: not run — it deletes a worktree's record in .git, and Syncthing carries .git to every machine, though not the files of .claude/worktrees.`,
    ...living.map(({ machine, t }) => `${t.name}: its files are on ${machine}${t.here ? ' too' : ', not here'}.`),
    ...(unknown.length
      ? [
          `${list(unknown)}: not here, and ${silent.join(', ')} ${silent.length > 1 ? 'do' : 'does'} not say whether it is there.`,
        ]
      : []),
    'Without the record a live tree is no repository any more, and what is not committed in it has no other copy.',
    both.length
      ? `The copy here goes by its folder alone: rm -r ${both.map((l) => shellQuote(l.t.folder)).join(' ')} — look first: ` +
        'what `git status` shows in it may be the branch moved on there, not work of this machine.'
      : 'Leave the record; the tree is removed on its own machine, once its work is committed.',
    `If the user wants it all the same: ${ANYWAY}=1 before git.`,
  ].join(' ');
}
