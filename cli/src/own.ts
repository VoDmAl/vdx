import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { shellQuote } from './ai.ts';
import { type MoveDeps, tilde } from './move-steps.ts';

/**
 * What is a project's own, not its repo's — commits no remote branch has, stashes, uncommitted and
 * untracked files, files git ignores that Syncthing carries — kept beside its clone on the shelf, in
 * `<place>.own/<date> shelve/`, so the shelf stays a mirror of the server and the next `vdx take` brings it
 * all back (claude-memory-in-project DL #27, the owner 2026-11-22: «взял поработал вернул … через месяц могу
 * снова взять в работу и хочется чтобы ничего не потерялось»). A second clone's ignored files, whose place a
 * link takes, go into `<place>.own/<date> second clone/`.
 *
 * Nothing in the project is removed before what goes beside it is written and read back: the bundle by
 * `git bundle verify`, the files by `diff -r`.
 */

export const OWN_SUFFIX = '.own';

/** What in a repository is its own: what the server does not have, and what git ignores. */
export interface Own {
  /** Commits on its branches (or HEAD) that no remote branch has; null — git could not tell. */
  commits: number | null;
  /** Changed and untracked files (git status). */
  uncommitted: number;
  stashes: number;
  /** Files and folders git ignores that Syncthing carries — they would be lost with the folder. */
  carried: string[];
  /** Ones Syncthing does not carry (node_modules and the like): each machine's own. */
  skipped: string[];
}

/** What a set beside the clone holds, in its `state.json`. */
interface OwnState {
  kind: 'shelve' | 'second clone' | 'second checkout';
  date: string;
  /** Where the project was when the set was made. */
  from: string;
  /** The branch checked out then; null — HEAD was detached. */
  branch: string | null;
  head: string | null;
  /** Branches with commits no remote branch has: in the bundle as they were. */
  branches: string[];
  /** Every stash entry, newest first, as `refs/vdx-own/stash/<n>` in the bundle. */
  stashes: { sha: string; message: string }[];
  /** The uncommitted work, made the newest stash entry at the shelve. */
  work: boolean;
  /** A detached HEAD with commits of its own: `refs/vdx-own/head` in the bundle. */
  detached: boolean;
  files: string[];
  skipped: string[];
  /** Entries at the top of the clone's `.git` that are not git's own, copied into `<set>/git/` (DL #32). */
  git?: string[];
  /** A second checkout's: where its refs went in the clone on the shelf (`refs/vdx-second-clone/<date>/<name>`). */
  refs?: string;
}

type Sh = MoveDeps['sh'];

/**
 * What git itself keeps at the top of a `.git` folder (gitrepository-layout, and the files of an operation under
 * way). Anything else there is somebody's: `shelf-was-<date>.patch` of nas-info's unstick, a Syncthing conflict copy,
 * an editor's file (claude-memory-in-project DL #32; the shelf of m3, 512 clones, 2026-12-04).
 */
const GIT_OWN = new Set([
  'objects',
  'refs',
  'packed-refs',
  'HEAD',
  'config',
  'config.worktree',
  'branches',
  'description',
  'hooks',
  'index',
  'info',
  'remotes',
  'logs',
  'shallow',
  'commondir',
  'modules',
  'worktrees',
  'lfs',
  'rr-cache',
  'sequencer',
  'rebase-merge',
  'rebase-apply',
  'FETCH_HEAD',
  'ORIG_HEAD',
  'MERGE_HEAD',
  'MERGE_MSG',
  'MERGE_MODE',
  'MERGE_RR',
  'AUTO_MERGE',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'REBASE_HEAD',
  'BISECT_LOG',
  'BISECT_START',
  'BISECT_TERMS',
  'BISECT_EXPECTED_REV',
  'BISECT_ANCESTORS_OK',
  'BISECT_NAMES',
  'BISECT_RUN',
  'BISECT_HEAD',
  'COMMIT_EDITMSG',
  'TAG_EDITMSG',
  'SQUASH_MSG',
  'NOTES_EDITMSG',
  'NOTES_MERGE_PARTIAL',
  'NOTES_MERGE_REF',
  'NOTES_MERGE_WORKTREE',
  'EDIT_DESCRIPTION',
  'gc.log',
  'gc.pid',
  'fsmonitor--daemon',
  'fsmonitor--daemon.ipc',
  'gitk.cache',
]);

/** The entries at the top of `<repo>/.git` that are not git's own; stale locks and gitstatus' temporary files are. */
export function unknownGitEntries(repo: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(repo, '.git'));
  } catch {
    return [];
  }
  return names
    .filter(
      (n) => !GIT_OWN.has(n) && !n.startsWith('sharedindex.') && !n.endsWith('.lock') && !n.startsWith('.gitstatus.'),
    )
    .sort();
}

/** What git said of a step that failed: its first `error:` or `fatal:` line, with the paths it lists under it. */
function gitReason(stderr: string): string {
  const lines = stderr.split('\n').filter((l) => l.trim() && !/^(hint|warning):/.test(l));
  const at = Math.max(
    0,
    lines.findIndex((l) => /^(error|fatal):/.test(l)),
  );
  const first = lines[at]?.trim() ?? '';
  const under = lines
    .slice(at + 1)
    .filter((l) => l.startsWith('\t'))
    .map((l) => l.trim());
  return first.endsWith(':') && under.length ? `${first} ${named(under)}` : first;
}

/** Between what git printed and what it said on stderr, in the output of a git that failed. */
const SAID = '\u0001';

/**
 * git in the repository, each argument quoted — branch names, shas and messages come from the repository and from
 * state.json in a synced folder, and git allows `$`, `;`, `(` in a branch name. A read does not write the index
 * (`--no-optional-locks`: a synced folder). `why` — git's reason, when it failed: a ✗ line without one told nobody
 * what to put right (claude-memory-in-project Sidetrack #9). `env` — assignments before git, quoted by the caller.
 */
function gitIn(repo: string, sh: Sh, env = '') {
  return (args: string[], read = true): { ok: boolean; out: string; why: string } => {
    const git = `LC_ALL=C ${env}git ${read ? '--no-optional-locks ' : ''}${args.map(shellQuote).join(' ')}`;
    const ran = sh(
      `cd ${shellQuote(repo)} && { e=$( { ${git}; } 2>&1 >&3 ); s=$?; } 3>&1 && { [ $s = 0 ] || printf '\\001%s' "$e"; exit $s; }`,
    );
    const text = ran?.stdout ?? '';
    const ok = !!ran && ran.status === 0;
    const cut = ok ? -1 : text.lastIndexOf(SAID);
    return {
      ok,
      out: (cut < 0 ? text : text.slice(0, cut)).trim(),
      why: ok ? '' : gitReason(cut < 0 ? '' : text.slice(cut + 1)) || 'git gave no reason',
    };
  };
}

/** Removes every ref under `prefix`, one `update-ref -d` each. */
function dropRefs(git: ReturnType<typeof gitIn>, prefix: string): void {
  for (const ref of git(['for-each-ref', '--format=%(refname)', prefix]).out.split('\n').filter(Boolean))
    git(['update-ref', '-d', ref], false);
}

const SHA = /^[0-9a-f]{40,64}$/;

/** A file of state.json: a path inside the project — not absolute, no `..` (state.json lies in a synced folder). */
function insideProject(e: string): boolean {
  return e !== '' && !path.isAbsolute(e) && !e.split(/[\\/]/).includes('..');
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Reads what is a repository's own, on this machine. Whether Syncthing carries an ignored entry —
 * `syncthing cli debug file` of the Syncthing folder it lies in; no answer counts as carried.
 */
export function ownOf(repo: string, deps: MoveDeps): Own {
  const ran = deps.sh(
    [
      `cd ${shellQuote(repo)} || exit 1`,
      'g() { git --no-optional-locks "$@" 2>/dev/null; }',
      'printf "commits %s\\n" "$(g rev-list --count HEAD --branches --not --remotes || echo -)"',
      'printf "uncommitted %s\\n" "$(g status --porcelain | wc -l | tr -d " ")"',
      'printf "stashes %s\\n" "$(g stash list | wc -l | tr -d " ")"',
      // The Syncthing folder of the repository: its id, then the repository's path inside it (two lines).
      'here=$(pwd -P)',
      'f=$(syncthing cli config folders list 2>/dev/null | while IFS= read -r id; do',
      '  p=$(syncthing cli config folders "$id" path get 2>/dev/null) || continue',
      // Syncthing keeps a path under home as `~/…`.
      '  case "$p" in ("~"|"~/"*) p="$HOME${p#"~"}";; esac',
      '  p=$(cd "$p" 2>/dev/null && pwd -P) || continue',
      '  case "$here/" in ("$p"/*) printf "%s\\n%s\\n" "$id" "${here#"$p"}";; esac',
      'done | head -n 2)',
      'id=$(printf "%s\\n" "$f" | sed -n 1p); rel=$(printf "%s\\n" "$f" | sed -n 2p); rel=${rel#/}',
      'g ls-files --others --ignored --exclude-standard --directory | while IFS= read -r e; do',
      '  e=${e%/}',
      '  if [ -n "$id" ] && out=$(syncthing cli debug file "$id" "${rel:+$rel/}$e" 2>/dev/null); then',
      '    case "$out" in (*\'"ignored": true\'*) echo "skipped $e";; (*) echo "carried $e";; esac',
      '  else echo "carried $e"; fi',
      'done',
    ].join('\n'),
  );
  const own: Own = { commits: null, uncommitted: 0, stashes: 0, carried: [], skipped: [] };
  for (const line of (ran?.stdout ?? '').split('\n')) {
    const m = /^(commits|uncommitted|stashes|carried|skipped) (.*)$/.exec(line);
    if (!m) continue;
    const v = m[2]!;
    if (m[1] === 'carried' || m[1] === 'skipped') own[m[1]].push(v);
    else if (m[1] === 'commits') own.commits = /^\d+$/.test(v) ? Number(v) : null;
    else own[m[1] as 'uncommitted' | 'stashes'] = Number(v) || 0;
  }
  if (!ran || ran.status !== 0) own.commits = null;
  return outermost(own);
}

/**
 * git lists a folder all of whose files it ignores and, with it, each ignored entry inside (git 2.56:
 * `.claude/`, `.claude/memory/`, `.claude/settings.local.json`), and `cp -pR` of the folder inside its copy put
 * `.claude/memory/memory/` there (infra-hq `shelve-own-nested-entries`, 2026-12-04). An entry inside a carried
 * folder goes with it; a skipped one inside a skipped folder is named by it; a carried one inside a skipped
 * folder stays — nothing else copies it.
 */
function outermost(own: Own): Own {
  const inside = (e: string, folders: string[]) => folders.some((f) => e.startsWith(`${f}/`));
  return {
    ...own,
    carried: own.carried.filter((e) => !inside(e, own.carried)),
    skipped: own.skipped.filter((e) => !inside(e, own.carried) && !inside(e, own.skipped)),
  };
}

/** A new set's folder in `<place>.own/`: `<date> <kind>`, then ` 2`, ` 3` on the same day. */
function newSet(place: string, kind: OwnState['kind'], today: string, label?: string): string {
  const base = path.join(`${place}${OWN_SUFFIX}`, `${today} ${kind}${label ? ` ${label}` : ''}`);
  let dir = base;
  for (let n = 2; fs.existsSync(dir); n++) dir = `${base} ${n}`;
  return dir;
}

/**
 * `diff -rq` that reads a link as a link: `cp -pR` copies a link as a link, and a link whose target is not on this
 * machine (`node_modules/<local package>`) is no error (infra-hq `shelve-own-broken-link`, 2026-12-04). GNU and
 * Apple diff both take the flag.
 */
const same = (a: string, b: string) => `diff -rq --no-dereference ${shellQuote(a)} ${shellQuote(b)} >/dev/null`;

/** Whether anything is at `p`, a link to nowhere included (`fs.existsSync` follows the link). */
function present(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Copies a file or folder and reads the copy back; null — done, else why not. */
function copied(from: string, to: string, sh: Sh): string | null {
  const ran = sh(
    `{ mkdir -p ${shellQuote(path.dirname(to))} && cp -pR ${shellQuote(from)} ${shellQuote(to)}; } 2>&1 && { ${same(from, to)} || { echo 'the copy differs from it'; exit 1; }; }`,
  );
  if (ran && ran.status === 0) return null;
  return ran?.stdout.trim().split('\n')[0] || 'cp gave no reason';
}

/** Copies the entries (files or folders, relative to `repo`) into `<set>/files/`, and reads them back. */
function copyFiles(repo: string, entries: string[], set: string, sh: Sh): string | null {
  for (const e of entries) {
    const why = copied(path.join(repo, e), path.join(set, 'files', e), sh);
    if (why) return `${e} did not copy: ${why}`;
  }
  return null;
}

/** Copies entries at the top of `<repo>/.git` into `<set>/git/`, and reads them back. */
function copyGit(repo: string, names: string[], set: string, sh: Sh): string | null {
  for (const n of names) {
    const why = copied(path.join(repo, '.git', n), path.join(set, 'git', n), sh);
    if (why) return `.git/${n} did not copy: ${why}`;
  }
  return null;
}

function readme(state: OwnState): string {
  if (state.kind === 'second checkout')
    return [
      `What was ${state.from}'s own when vdx shelve let it go (${state.date}): a second checkout of the clone beside`,
      `this folder, whose place it would have taken. vdx take does not bring it back.`,
      '',
      `Its refs the clone lacked are in the clone, under ${state.refs}/: branches, tags, and its stash entries as`,
      `vdx-own/stash/<n> (newest first; with "work": true, entry 0 is what was uncommitted, the index too).`,
      '',
      'By hand, in a checkout of the clone:',
      `  git checkout -b <name> ${state.refs}/heads/<branch>                  # its branch (state.json: "branch")`,
      `  git stash apply --index ${state.refs}/vdx-own/stash/0                # the uncommitted work`,
      '  cp -pR <this folder>/files/. <checkout>/                            # files git ignores',
      '',
      ...(state.git?.length
        ? [`git/ holds what lay at the top of its .git and is not git's own: ${state.git.join(', ')}.`, '']
        : []),
    ].join('\n');
  return [
    `What was ${state.from}'s own when it went onto the shelf (${state.kind}, ${state.date}) — not its repo's.`,
    'vdx take of the project brings it back and removes this folder once all of it is back.',
    '',
    'By hand, in the project:',
    '  git fetch <this folder>/work.bundle "refs/*:refs/vdx-own/back/*"   # branches and stash entries',
    '  git stash store -m "<message>" <sha>                                 # each stash, oldest first (state.json)',
    '  git stash pop --index                                                # the uncommitted work, if "work": true',
    '  cp -pR <this folder>/files/. <project>/                              # files git ignores',
    '',
    ...(state.git?.length
      ? [`git/ holds what lay at the top of its .git and is not git's own: ${state.git.join(', ')}.`, '']
      : []),
    'state.json names the branch that was checked out, the branches and stashes in the bundle, the files.',
    '',
  ].join('\n');
}

/** A set that did not come out whole goes, and `<place>.own/` with it when nothing else is there. */
function dropSet(set: string): void {
  fs.rmSync(set, { recursive: true, force: true });
  try {
    fs.rmdirSync(path.dirname(set));
  } catch {
    // other sets are there
  }
}

function writeState(set: string, state: OwnState): void {
  fs.mkdirSync(set, { recursive: true });
  fs.writeFileSync(path.join(set, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  fs.writeFileSync(path.join(set, 'README'), readme(state));
}

/**
 * `vdx take`, before the pause: a second clone's ignored files that Syncthing carries, beside its place, so the
 * link can take it. Returns the set's folder, or null after the reason is said.
 */
function keepSecondClone(
  clone: string,
  own: Own,
  gitExtras: string[],
  today: string,
  deps: MoveDeps,
  onSet: (set: string) => void,
): { set: string } | { error: string } {
  const set = newSet(clone, 'second clone', today);
  onSet(set);
  const state: OwnState = {
    kind: 'second clone',
    date: today,
    from: clone,
    branch: null,
    head: null,
    branches: [],
    stashes: [],
    work: false,
    detached: false,
    files: own.carried,
    skipped: own.skipped,
    git: gitExtras,
  };
  try {
    writeState(set, state);
  } catch (e) {
    dropSet(set);
    return { error: `${set}: ${String(e)}` };
  }
  const failed = copyFiles(clone, own.carried, set, deps.sh) ?? copyGit(clone, gitExtras, set, deps.sh);
  if (!failed) return { set };
  dropSet(set);
  return { error: failed };
}

/** What `stashAside` set aside in a repository; `undoPrepared` puts it back. */
interface Aside {
  branch: string | null;
  head: string | null;
  stashes: { sha: string; message: string }[];
  work: boolean;
  detached: boolean;
}

/**
 * `vdx shelve` of a second checkout, before the pause: its uncommitted work (untracked files and the index with it)
 * becomes the newest stash entry; each stash entry a ref `refs/vdx-own/stash/<n>`, a detached HEAD with commits no
 * ref has `refs/vdx-own/head` — so that every bit of it is a ref the clone on the shelf can fetch (DL #33). A string —
 * why git stash failed, nothing changed.
 */
function stashAside(repo: string, own: Own, today: string, deps: MoveDeps): Aside | string {
  const git = gitIn(repo, deps.sh);
  const branch = git(['symbolic-ref', '-q', '--short', 'HEAD']);
  const head = git(['rev-parse', 'HEAD']);
  let work = false;
  if (own.uncommitted) {
    const put = git(['stash', 'push', '--include-untracked', '-m', `vdx shelve ${today}`], false);
    if (!put.ok) return put.why;
    work = true;
  }
  const stashes = git(['stash', 'list', '--format=%H%x09%gs'])
    .out.split('\n')
    .filter(Boolean)
    .map((l) => ({ sha: l.split('\t')[0]!, message: l.split('\t').slice(1).join('\t') }));
  stashes.forEach((s, n) => git(['update-ref', `refs/vdx-own/stash/${n}`, s.sha], false));
  // Detached: its HEAD as a ref; the clone fetches it only when it lacks that commit.
  const detached = !branch.ok;
  if (detached) git(['update-ref', 'refs/vdx-own/head', 'HEAD'], false);
  return {
    branch: branch.ok ? branch.out : null,
    head: head.ok ? head.out : null,
    stashes,
    work,
    detached,
  };
}

/**
 * `vdx shelve` of a second checkout, before the pause: its ignored files that Syncthing carries and what lies in its
 * `.git` unknown to git, beside the clone on the shelf in `<clone>.own/<date> second checkout <name>/`, with
 * `state.json` and a README that says where its refs went.
 */
function keepSecondCheckout(
  repo: string,
  clone: string,
  input: { own: Own; extras: string[]; aside: Aside; refs: string; name: string },
  today: string,
  deps: MoveDeps,
  onSet: (set: string) => void,
): { set: string } | { error: string } {
  const set = newSet(clone, 'second checkout', today, input.name);
  onSet(set);
  const state: OwnState = {
    kind: 'second checkout',
    date: today,
    from: repo,
    branch: input.aside.branch,
    head: input.aside.head,
    branches: [],
    stashes: input.aside.stashes,
    work: input.aside.work,
    detached: input.aside.detached,
    files: input.own.carried,
    skipped: input.own.skipped,
    git: input.extras,
    refs: input.refs,
  };
  try {
    writeState(set, state);
  } catch (e) {
    dropSet(set);
    return { error: `${set}: ${String(e)}` };
  }
  const failed = copyFiles(repo, input.own.carried, set, deps.sh) ?? copyGit(repo, input.extras, set, deps.sh);
  if (!failed) return { set };
  dropSet(set);
  return { error: failed };
}

/** The server branch to put the clone on: the current branch's upstream, else origin's HEAD. */
function serverBranch(git: ReturnType<typeof gitIn>): { local: string; remote: string } | null {
  const up = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const head = up.ok && up.out ? up : git(['rev-parse', '--abbrev-ref', 'origin/HEAD']);
  if (!head.ok || !head.out || head.out === 'origin/HEAD') return null;
  const slash = head.out.indexOf('/');
  return slash > 0 ? { local: head.out.slice(slash + 1), remote: head.out } : null;
}

/**
 * How far `keepOwn` got, kept with the move: an interrupted one is taken back while nothing has gone from the clone,
 * and finished once the set is whole.
 */
interface Kept {
  set: string;
  /** The newest stash entry before the uncommitted work became one. */
  before: string;
  /** Everything is in the set and read back: from here on the clone loses its own. */
  whole?: { server: { local: string; remote: string }; said: string };
}

/** The clone as it was before an interrupted `keepOwn`: its set goes, the uncommitted work comes out of the stash. */
function takeBackOwn(repo: string, kept: Kept, today: string, deps: MoveDeps): void {
  const git = gitIn(repo, deps.sh);
  dropSet(kept.set);
  dropRefs(git, 'refs/vdx-own');
  const top = git(['stash', 'list', '-1', '--format=%H %gs']).out;
  if (top.endsWith(`vdx shelve ${today}`) && top.split(' ')[0] !== kept.before)
    git(['stash', 'pop', '-q', '--index'], false);
}

/**
 * Whether a whole set holds all that is the clone's own now — hours may have passed since it was made: the branches at
 * the same commits, no other stash entry, nothing uncommitted, what is left of the ignored files as it was copied.
 */
function inSet(repo: string, set: string, state: OwnState, deps: MoveDeps): boolean {
  const git = gitIn(repo, deps.sh);
  const bundle = path.join(set, 'work.bundle');
  const heads = fs.existsSync(bundle) ? git(['bundle', 'list-heads', bundle]).out.split('\n') : [];
  const unpushed = (ref: string) => git(['rev-list', '-1', ref, '--not', '--remotes']).out !== '';
  const branches = git(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads']);
  if (!branches.ok || branches.out.split('\n').some((l) => l && unpushed(l.split(' ')[1]!) && !heads.includes(l)))
    return false;
  if (!git(['symbolic-ref', '-q', 'HEAD']).ok && unpushed('HEAD') && git(['rev-parse', 'HEAD']).out !== state.head)
    return false;
  const stashes = git(['stash', 'list', '--format=%H']).out.split('\n').filter(Boolean);
  if (stashes.some((sha) => !state.stashes.some((x) => x.sha === sha))) return false;
  const status = git(['status', '--porcelain']);
  if (!status.ok || status.out) return false;
  return state.files.every((e) => {
    const [now, copy] = [path.join(repo, e), path.join(set, 'files', e)];
    if (!present(now)) return true;
    const ran = deps.sh(
      [
        `out=$(diff -rq --no-dereference ${shellQuote(now)} ${shellQuote(copy)} 2>/dev/null); [ $? -lt 2 ] || exit 1`,
        `printf '%s\\n' "$out" | grep -v -F ${shellQuote(`Only in ${copy}`)} | grep -q . && exit 1`,
        'exit 0',
      ].join('\n'),
    );
    return !!ran && ran.status === 0;
  });
}

/** How a project's own fared: lines for the person, and what its last line says (`verdict`). */
export interface Finished extends Ending {
  ok: boolean;
  lines: string[];
}

/** What the last line about a project says besides where it is now (claude-memory-in-project Sidetrack #9). */
export interface Ending {
  /** What did not come out, each with what follows from it. */
  but?: string[];
  /** Where its own is now. */
  note?: string;
  /** What went with a clone or a checkout that was deleted: git ignores it and Syncthing does not carry it. */
  gone?: { with: string; names: string[] };
}

/** The last line about a project: all right, or what is not and what follows from that. */
export function verdict(name: string, where: string, { but = [], note, gone }: Ending): string {
  const went = gone?.names.length
    ? `; deleted with ${gone.with}, as git ignores it and Syncthing does not carry it: ${named(gone.names)}`
    : '';
  return but.length
    ? `⚠ ${name}: ${where}, but: ${but.join('; ')}${note ? ` (${note})` : ''}${went}`
    : `✓ ${name}: ${where}, nothing lost${note ? ` — ${note}` : ''}${went}`;
}

/** All of it is in the set: the clone goes onto the server branch, clean. Can be run again. */
function clearOwn(repo: string, kept: Kept, state: OwnState, deps: MoveDeps): Finished {
  const git = gitIn(repo, deps.sh);
  const { server, said } = kept.whole!;
  dropRefs(git, 'refs/vdx-own');
  if (state.stashes.length) git(['stash', 'clear'], false);
  for (const e of state.files) deps.sh(`rm -rf ${shellQuote(path.join(repo, e))}`);
  const note = `its own is beside it in ${path.basename(path.dirname(kept.set))}/${path.basename(kept.set)}/, vdx take brings it back`;
  const onto = git(['checkout', '-q', '-B', server.local, server.remote], false);
  if (!onto.ok)
    return {
      ok: false,
      lines: [
        said,
        `✗ git checkout ${server.remote} failed: ${onto.why} — the clone stays on ${state.branch ?? 'HEAD'}`,
      ],
      but: [`the clone is not on ${server.remote} (${onto.why}), and the shelf does not update it until it is`],
      note,
    };
  for (const b of state.branches.filter((x) => x !== server.local)) git(['branch', '-q', '-D', b], false);
  return { ok: true, lines: [said, `the clone is on ${server.remote}, as the server has it`], note };
}

/**
 * `vdx shelve`, after the move, on this machine: what is the project's own goes beside it, then the clone goes
 * onto the server branch, clean. Lines for the person; ok false — a step failed, and what stays is said.
 */
function keepOwn(
  repo: string,
  today: string,
  deps: MoveDeps,
  /**
   * What the plan read as its own at the old place: there Syncthing's index tells what it ignores, on the shelf
   * right after the move it does not yet (Sidetrack #11). Read again when not given.
   */
  known: Own | undefined,
  progress: { kept?: Kept },
  note: () => void,
): Finished {
  /** Its own did not go beside the clone: nothing of it is lost, and the shelf cannot bring the clone up to date. */
  const inside = (why: string) => [
    `its own is still inside the clone, ${why}: nothing of it is lost, and the shelf does not update the clone meanwhile`,
  ];
  if (progress.kept) {
    const { kept } = progress;
    if (kept.whole) {
      const state = JSON.parse(fs.readFileSync(path.join(kept.set, 'state.json'), 'utf8')) as OwnState;
      if (inSet(repo, kept.set, state, deps)) return clearOwn(repo, kept, state, deps);
      deps.log(
        `  ⚠ ${kept.set} holds its own as it was before the interruption; what is there now goes into a set of its own`,
      );
    } else takeBackOwn(repo, kept, today, deps);
    delete progress.kept;
    note();
  }
  const own = known ?? ownOf(repo, deps);
  if (own.commits === null)
    return {
      ok: false,
      lines: [`✗ git cannot tell what of ${repo} is its own — it stays inside the clone`],
      but: inside('git cannot tell what is its own'),
    };
  if (!own.commits && !own.uncommitted && !own.stashes && !own.carried.length)
    return {
      ok: true,
      lines: [`nothing of its own${own.skipped.length ? ` (Syncthing does not carry ${own.skipped.join(', ')})` : ''}`],
    };
  const git = gitIn(repo, deps.sh);
  // Without a server branch the clone has nowhere to go: its own stays inside, untouched.
  const server = serverBranch(git);
  if (!server)
    return {
      ok: true,
      lines: [
        '⚠ its own stays inside the clone: no server branch to put it on (no upstream, no origin/HEAD) — git fetch there, then vdx take and vdx shelve again',
      ],
      but: inside('no server branch to put it on'),
    };
  const set = newSet(repo, 'shelve', today);
  const kept: Kept = { set, before: git(['rev-parse', '-q', '--verify', 'refs/stash']).out };
  progress.kept = kept;
  note();
  /** `stashed` — why the uncommitted work did not come out of the stash again. */
  const stays = (why: string, stashed = '') => {
    dropSet(set);
    delete progress.kept;
    note();
    const as = stashed ? `, its uncommitted work in stash@{0} (git: ${stashed})` : ', as it was';
    return {
      ok: false,
      lines: [
        `✗ ${why} — its own stays inside the clone${as}; once that is fixed, vdx shelve ${shellQuote(tilde(repo, deps.home))} puts it beside`,
      ],
      but: inside(`${why}${stashed ? `, its uncommitted work in stash@{0}` : ''}`),
    };
  };
  const branch = git(['symbolic-ref', '-q', '--short', 'HEAD']);
  const head = git(['rev-parse', 'HEAD']);
  const branches = git(['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
    .out.split('\n')
    .filter((b) => b && git(['rev-list', '-1', `refs/heads/${b}`, '--not', '--remotes']).out !== '');
  const detached = !branch.ok && git(['rev-list', '-1', 'HEAD', '--not', '--remotes']).out !== '';
  // The uncommitted work becomes the newest stash entry; untracked files with it.
  let work = false;
  if (own.uncommitted) {
    const put = git(['stash', 'push', '--include-untracked', '-m', `vdx shelve ${today}`], false);
    if (!put.ok) return stays(`git stash could not take the uncommitted work: ${put.why}`);
    work = true;
  }
  const undoWork = () => (work ? git(['stash', 'pop', '-q', '--index'], false).why : '');
  const stashes = git(['stash', 'list', '--format=%H%x09%gs'])
    .out.split('\n')
    .filter(Boolean)
    .map((l) => ({ sha: l.split('\t')[0]!, message: l.split('\t').slice(1).join('\t') }));
  stashes.forEach((s, n) => git(['update-ref', `refs/vdx-own/stash/${n}`, s.sha], false));
  if (detached) git(['update-ref', 'refs/vdx-own/head', 'HEAD'], false);
  const refs = [
    ...branches.map((b) => `refs/heads/${b}`),
    ...(stashes.length || detached ? ['--glob=refs/vdx-own'] : []),
  ];
  const dropTemp = () => dropRefs(git, 'refs/vdx-own');
  fs.mkdirSync(set, { recursive: true });
  if (refs.length) {
    const bundle = path.join(set, 'work.bundle');
    const made = git(['bundle', 'create', '-q', bundle, ...refs, '--not', '--remotes'], false);
    const read = made.ok ? git(['bundle', 'verify', '-q', bundle]) : made;
    if (!read.ok) {
      dropTemp();
      return stays(`the bundle of its commits did not verify: ${read.why}`, undoWork());
    }
  }
  const state: OwnState = {
    kind: 'shelve',
    date: today,
    from: repo,
    branch: branch.ok ? branch.out : null,
    head: head.ok ? head.out : null,
    branches,
    stashes,
    work,
    detached,
    files: own.carried,
    skipped: own.skipped,
  };
  writeState(set, state);
  const failed = copyFiles(repo, own.carried, set, deps.sh);
  if (failed) {
    dropTemp();
    return stays(failed, undoWork());
  }
  // All of it is beside the clone: now the clone goes onto the server branch, clean.
  const said = `⚠ its own — ${[
    ...(own.commits
      ? [`${own.commits} commit(s) on ${branches.length ? branches.join(', ') : 'a detached HEAD'}`]
      : []),
    ...(work ? [`${own.uncommitted} uncommitted`] : []),
    ...(stashes.length - (work ? 1 : 0) > 0 ? [`${stashes.length - (work ? 1 : 0)} stash(es)`] : []),
    ...(own.carried.length ? [own.carried.join(', ')] : []),
  ].join(
    ', ',
  )} — kept beside it in ${path.basename(path.dirname(set))}/${path.basename(set)}/; vdx take brings it back`;
  kept.whole = { server, said };
  note();
  return clearOwn(repo, kept, state, deps);
}

/** A set that is back in the project, while it is deleted. */
const GONE = '.vdx-gone';

function namesIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** The sets of kind `shelve` beside a place, oldest first. */
function shelveSets(place: string): string[] {
  const dir = `${place}${OWN_SUFFIX}`;
  return namesIn(dir)
    .filter((n) => / shelve( \d+)?$/.test(n) && fs.existsSync(path.join(dir, n, 'state.json')))
    .sort()
    .map((n) => path.join(dir, n));
}

/** Sets beside a place that `vdx take` does not bring back: a second clone's. */
export function otherSets(place: string): string[] {
  const dir = `${place}${OWN_SUFFIX}`;
  return namesIn(dir)
    .filter((n) => !/ shelve( \d+)?$/.test(n) && !n.endsWith(GONE))
    .map((n) => path.join(dir, n));
}

export function hasShelveSets(place: string): boolean {
  return shelveSets(place).length > 0;
}

/** An untracked file of a stash entry (its third parent holds them). */
interface Untracked {
  mode: string;
  sha: string;
  path: string;
}

/** How many paths go to one git: a command line has a limit, a project has thousands of files. */
const PATHS_AT_ONCE = 200;

function inParts<T>(all: T[]): T[][] {
  return Array.from({ length: Math.ceil(all.length / PATHS_AT_ONCE) }, (_, k) =>
    all.slice(k * PATHS_AT_ONCE, (k + 1) * PATHS_AT_ONCE),
  );
}

/** Which of the files are in the project as the stash entry has them: the same content and mode, a link as a link. */
function alreadyThere(repo: string, files: Untracked[], git: ReturnType<typeof gitIn>): Set<string> {
  const out = new Set<string>();
  const regular: Untracked[] = [];
  for (const f of files) {
    const st = fs.lstatSync(path.join(repo, f.path));
    if (f.mode === '120000') {
      if (!st.isSymbolicLink()) continue;
      const to = fs.readlinkSync(path.join(repo, f.path), 'buffer');
      const sum = createHash(f.sha.length === 40 ? 'sha1' : 'sha256');
      if (sum.update(`blob ${to.length}\0`).update(to).digest('hex') === f.sha) out.add(f.path);
    } else if (st.isFile() && ((st.mode & 0o100) !== 0) === (f.mode === '100755')) regular.push(f);
  }
  for (const part of inParts(regular)) {
    // One sha to a line, in the order asked; a file it cannot read fails them all: then none counts as the same.
    const shas = git(['hash-object', '--', ...part.map((f) => f.path)]);
    if (shas.ok) shas.out.split('\n').forEach((sha, k) => sha === part[k]?.sha && out.add(part[k].path));
  }
  return out;
}

/**
 * The uncommitted work out of its stash entry into the files. `git stash pop` stops at an untracked file that is there
 * already, its tracked half done — and there they are when Syncthing brought them from another machine (the first
 * shelve, 2026-11-28). So: an untracked file the project has stays as it is; the rest is applied without it; one that
 * differs from the shelved one goes into `<set>/files/`, and `hold` puts it on the set's list before the entry goes: a
 * process killed right after the drop leaves it named. null — done, else why git could not: the entry stays whole.
 */
function workBack(
  repo: string,
  set: string,
  sha: string,
  /** An earlier process may have applied it and not got to the drop. */
  again: boolean,
  hold: (files: string[]) => void,
  deps: MoveDeps,
): string | null {
  const git = gitIn(repo, deps.sh);
  const entry = () => `stash@{${git(['stash', 'list', '--format=%H']).out.split('\n').indexOf(sha)}}`;
  const listed = git(['ls-tree', '-r', '-z', `${sha}^3`]);
  const untracked = (listed.ok ? listed.out.split('\0') : []).flatMap((l): Untracked[] => {
    const m = /^(\d+) \S+ ([0-9a-f]+)\t([\s\S]+)$/.exec(l);
    return m ? [{ mode: m[1]!, sha: m[2]!, path: m[3]! }] : [];
  });
  const there = untracked.filter((f) => present(path.join(repo, f.path)));
  if (!there.length) {
    const popped = git(['stash', 'pop', '-q', '--index', entry()], false);
    return popped.ok ? null : popped.why;
  }
  const same = alreadyThere(repo, there, git);
  const differ = there.map((f) => f.path).filter((p) => !same.has(p));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-own-'));
  try {
    // An index of its own, and a name for the commits below: they are never anyone's work, only what git applies.
    const who = ['AUTHOR', 'COMMITTER'].map((w) => `GIT_${w}_NAME=vdx GIT_${w}_EMAIL=vdx@localhost `).join('');
    const aside = gitIn(repo, deps.sh, `GIT_INDEX_FILE=${shellQuote(path.join(tmp, 'index'))} ${who}`);
    const run = (steps: string[][]) => {
      for (const s of steps) {
        const ran = aside(s, false);
        if (!ran.ok) return ran;
      }
      return null;
    };
    const applied = again && there.length === untracked.length && git(['diff', '--quiet', sha]).ok;
    if (!applied) {
      const failed = run([
        ['read-tree', `${sha}^3`],
        ...inParts(there).map((part) => ['update-index', '--force-remove', '--', ...part.map((f) => f.path)]),
      ]);
      if (failed) return failed.why;
      const commit = (tree: string, ...parents: string[]) =>
        aside(['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', 'vdx take'], false);
      const rest = commit(aside(['write-tree'], false).out);
      const work = commit(`${sha}^{tree}`, `${sha}^1`, `${sha}^2`, rest.out);
      if (!rest.ok || !work.ok) return (rest.ok ? work : rest).why;
      const done = git(['stash', 'apply', '-q', '--index', work.out], false);
      if (!done.ok) return done.why;
    }
    if (differ.length) {
      const failed = run([
        ['read-tree', `${sha}^3`],
        ...inParts(differ).map((part) => [
          'checkout-index',
          '-f',
          `--prefix=${path.join(set, 'files')}/`,
          '--',
          ...part,
        ]),
      ]);
      const lacks = differ.filter((p) => !present(path.join(set, 'files', p)));
      if (failed || lacks.length)
        return `all but ${named(differ)} is in the files; the shelved ${differ.length > 1 ? 'ones' : 'one'} did not go into ${set}${failed ? `: ${failed.why}` : ''}`;
      hold(differ);
    }
    git(['stash', 'drop', '-q', entry()], false);
    return null;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * `vdx take` of a project from the shelf, after the move: each set its `vdx shelve` kept beside its old place
 * comes back into the project — branches (one that went another way meanwhile: `<branch>-shelved-<date>`), stash
 * entries, the uncommitted work (`workBack`; when git cannot apply it the entry stays, named), the files git
 * ignores (one already there and different stays in the set, named). A set is removed only when all of it is back;
 * until then its state.json names only what is not, so the next take does not bring the rest a second time.
 * Can be run again after an interruption: what came back is told from what did not.
 */
function restoreOwn(
  repo: string,
  place: string,
  deps: MoveDeps,
  progress: { popping?: string[] },
  note: () => void,
): Finished {
  const git = gitIn(repo, deps.sh);
  const lines: string[] = [];
  const but: string[] = [];
  let ok = true;
  for (const gone of namesIn(`${place}${OWN_SUFFIX}`).filter((n) => n.endsWith(GONE)))
    fs.rmSync(path.join(`${place}${OWN_SUFFIX}`, gone), { recursive: true, force: true });
  for (const set of shelveSets(place)) {
    let state: OwnState;
    try {
      state = JSON.parse(fs.readFileSync(path.join(set, 'state.json'), 'utf8')) as OwnState;
    } catch {
      lines.push(`✗ ${set}: no readable state.json — left as it is`);
      but.push(`its own did not come back, no readable state.json in ${tilde(set, deps.home)}/: it is there whole`);
      ok = false;
      continue;
    }
    if (!DATE.test(state.date)) {
      lines.push(`✗ ${set}: state.json names no date — left as it is`);
      but.push(`its own did not come back, no date in the state.json of ${tilde(set, deps.home)}/: it is there whole`);
      ok = false;
      continue;
    }
    const left: string[] = [];
    /** What is not back yet: the set's state.json names only that from now on. */
    const rest: OwnState = {
      ...state,
      branch: null,
      branches: [],
      stashes: [],
      work: false,
      detached: false,
      files: [],
    };
    /** Files the project has another version of: it keeps its own, the set the shelved one. */
    const differ: string[] = [];
    const bundle = path.join(set, 'work.bundle');
    if (fs.existsSync(bundle) && (state.branches.length || state.stashes.length || state.detached || state.branch)) {
      const verified = git(['bundle', 'verify', '-q', bundle]);
      const fetched = verified.ok ? git(['fetch', '-q', bundle, 'refs/*:refs/vdx-own/back/*'], false) : verified;
      if (!fetched.ok) {
        lines.push(`✗ ${path.basename(set)}: the bundle did not come back: ${fetched.why} — the set stays`);
        but.push(`its own did not come back (${fetched.why}): it is whole in ${tilde(set, deps.home)}/`);
        ok = false;
        continue;
      }
      for (const name of state.branches) {
        const sha = git(['rev-parse', '-q', '--verify', `refs/vdx-own/back/heads/${name}`]).out;
        if (!SHA.test(sha) || name.startsWith('-') || !git(['check-ref-format', '--branch', name]).ok) {
          left.push(`branch ${name}`);
          rest.branches.push(name);
          continue;
        }
        const local = git(['rev-parse', '-q', '--verify', `refs/heads/${name}`]);
        if (!local.ok) git(['branch', '-q', name, sha], false);
        else if (git(['merge-base', '--is-ancestor', local.out, sha]).ok) {
          const current = git(['symbolic-ref', '-q', '--short', 'HEAD']).out === name;
          const onto = git(current ? ['merge', '-q', '--ff-only', sha] : ['branch', '-q', '-f', name, sha], false);
          if (!onto.ok) {
            left.push(`branch ${name} (${onto.why})`);
            rest.branches.push(name);
          }
        } else if (!git(['merge-base', '--is-ancestor', sha, local.out]).ok) {
          const aside = `${name}-shelved-${state.date}`;
          git(['branch', '-q', '-f', aside, sha], false);
          lines.push(`${name} went another way on the server meanwhile — its own commits are on ${aside}`);
          but.push(`${name} went another way on the server meanwhile: its own commits are on ${aside}, to be merged`);
        }
      }
      if (state.detached)
        git(['branch', '-q', '-f', `shelved-head-${state.date}`, 'refs/vdx-own/back/vdx-own/head'], false);
      if (state.branch && git(['symbolic-ref', '-q', '--short', 'HEAD']).out !== state.branch) {
        const valid = !state.branch.startsWith('-') && git(['check-ref-format', '--branch', state.branch]).ok;
        const onto = valid ? git(['checkout', '-q', state.branch], false) : null;
        if (!onto?.ok) {
          left.push(`checkout ${state.branch}${onto ? ` (${onto.why})` : ''}`);
          rest.branch = state.branch;
        }
      }
      // Stash entries, oldest first, so the newest is stash@{0} again.
      const before = git(['stash', 'list', '--format=%H']).out.split('\n');
      const popped = progress.popping?.includes(set) === true && !before.includes(state.stashes[0]?.sha ?? '');
      for (let n = state.stashes.length - 1; n >= 0; n--) {
        const s = state.stashes[n]!;
        // Back since an interrupted take.
        if (before.includes(s.sha) || (n === 0 && popped)) continue;
        if (!SHA.test(s.sha) || !git(['stash', 'store', '-m', s.message, s.sha], false).ok) {
          left.push(`stash ${s.message}`);
          rest.stashes.unshift(s);
          rest.work ||= n === 0 && state.work;
        }
      }
      const work = state.stashes[0];
      // Not in the list — not stored, and named in `left`: what is on top then is somebody else's.
      if (state.work && work && !popped && !rest.work) {
        const again = progress.popping?.includes(set) === true;
        if (!again) progress.popping = [...(progress.popping ?? []), set];
        note();
        // On the list of files from here on: below each is told from the one in the project, and stays in the set.
        const hold = (files: string[]) => {
          state.files = [...state.files, ...files.filter((f) => !state.files.includes(f))];
          writeState(set, state);
        };
        const failed = workBack(repo, set, work.sha, again, hold, deps);
        if (failed !== null) {
          const at = `stash@{${git(['stash', 'list', '--format=%H']).out.split('\n').indexOf(work.sha)}}`;
          const why = `git could not apply it (${failed})`;
          lines.push(`⚠ the uncommitted work is not in the files: ${why} — it is whole in ${at} (${work.message})`);
          but.push(
            `the uncommitted work is not in the files, it is whole in ${at}: ${why}; once that is put right: git stash pop --index ${shellQuote(at)}`,
          );
        }
      }
      dropRefs(git, 'refs/vdx-own/back');
    }
    for (const e of state.files) {
      if (!insideProject(e)) {
        left.push(`${e} (not a path inside the project)`);
        rest.files.push(e);
        continue;
      }
      const from = path.join(set, 'files', e);
      const to = path.join(repo, e);
      const taken = present(to);
      // The person kept the project's and deleted the shelved one: nothing to bring back.
      if (taken && !present(from)) continue;
      const ran = taken
        ? deps.sh(same(from, to))
        : // Under a name of its own until it is whole: half a copy would read as a different one there.
          deps.sh(
            `rm -rf ${shellQuote(`${to}.vdx-part`)}; mkdir -p ${shellQuote(path.dirname(to))} && cp -pR ${shellQuote(from)} ${shellQuote(`${to}.vdx-part`)} && mv ${shellQuote(`${to}.vdx-part`)} ${shellQuote(to)}`,
          );
      if (ran && ran.status === 0) continue;
      if (taken) differ.push(e);
      else {
        left.push(e);
        rest.files.push(e);
      }
    }
    if (left.length || differ.length) {
      const where = tilde(set, deps.home);
      rest.files.push(...differ);
      writeState(set, rest);
      lines.push(`✗ ${path.basename(set)}: not back — ${[...left, ...differ].join(', ')}; the set stays in ${set}`);
      if (left.length) but.push(`not back: ${left.join(', ')} — in ${where}/`);
      if (differ.length)
        but.push(
          differ.length > 1
            ? `${named(differ)} in the project are not the ones shelved: the project's stay as they are, the shelved ones are in ${where}/files/ — keep one of each, delete the other, then vdx take ${shellQuote(tilde(repo, deps.home))}`
            : `${differ[0]} in the project is not the one shelved: the project's stays as it is, the shelved one is in ${where}/files/ — keep one, delete the other, then vdx take ${shellQuote(tilde(repo, deps.home))}`,
        );
      ok = false;
      continue;
    }
    fs.renameSync(set, `${set}${GONE}`);
    fs.rmSync(`${set}${GONE}`, { recursive: true, force: true });
    lines.push(`✓ ${path.basename(set)}: its own is back in the project`);
  }
  try {
    fs.rmdirSync(`${place}${OWN_SUFFIX}`);
  } catch {
    // other sets stay, or none was there
  }
  return { ok, lines, but, ...(ok && !but.length && lines.length ? { note: 'its own is back in it' } : {}) };
}

/** A ref of the second clone the project lacks: its sha, its name (`refs/remotes/origin/legacy`). */
export interface Ref {
  sha: string;
  ref: string;
}

export const SECOND_CLONE_REFS = 'refs/vdx-second-clone';

/**
 * The second clone's refs the project lacks, in every namespace (claude-memory-in-project DL #30, #32): a ref to a
 * commit no ref of the project reaches; a tag, or a ref to anything but a commit, the project does not have as it is.
 * Not `refs/stash` (a clone with stash entries is its own, never replaced) nor a remote's `HEAD`
 * (`refs/remotes/<remote>/HEAD`); a `HEAD` in any other namespace goes, as `refs/shelf/was/<date>/HEAD` (infra-hq
 * `take-skips-any-head-ref`, Sidetrack #17). null — git could not tell.
 * `finamtrade-modules` lost 14 server branches, a tag and its master with the clone, `ktalk-summary` its
 * `refs/shelf/was/*`.
 */
export function missingRefs(clone: string, project: string, deps: MoveDeps): Ref[] | null {
  const p = shellQuote(project);
  const exact = `[ "$(git -C ${p} --no-optional-locks rev-parse -q --verify "$ref" 2>/dev/null)" = "$sha" ] || echo "missing $sha $ref"`;
  const ran = deps.sh(
    [
      `cd ${shellQuote(clone)} || exit 1`,
      `refs=$(git --no-optional-locks for-each-ref --format='%(objectname) %(objecttype) %(refname)') || exit 1`,
      'printf "%s\\n" "$refs" | while read -r sha type ref; do',
      '  [ -n "$ref" ] || continue',
      '  case "$ref" in',
      '    (refs/remotes/*/HEAD|refs/stash) ;;',
      `    (refs/tags/*) ${exact};;`,
      `    (*) if [ "$type" != commit ]; then ${exact}`,
      `        elif git -C ${p} cat-file -e "$sha^{commit}" 2>/dev/null && [ -z "$(git -C ${p} --no-optional-locks rev-list -n 1 "$sha" --not --all 2>/dev/null)" ]; then :`,
      '        else echo "missing $sha $ref"; fi;;',
      '  esac',
      'done',
      'echo done',
    ].join('\n'),
  );
  const lines = (ran?.stdout ?? '').split('\n');
  if (!ran || ran.status !== 0 || !lines.includes('done')) return null;
  return lines.flatMap((l) => {
    const m = /^missing ([0-9a-f]{40,64}) (refs\/\S+)$/.exec(l);
    return m ? [{ sha: m[1]!, ref: m[2]! }] : [];
  });
}

/**
 * Before the pause: the refs one clone has and another lacks go into the other under `refs/vdx-second-clone/<date>/`
 * (and `<name>/` below it, when given), each read back. Whether all did; when not, none stays and the reason is said.
 */
function keepRefs(clone: string, project: string, missing: Ref[], base: string, deps: MoveDeps): boolean {
  const git = gitOut(project, deps);
  const fetched = git([
    'fetch',
    '-q',
    '--no-tags',
    '--no-write-fetch-head',
    clone,
    ...missing.map((r) => `+${r.ref}:${keptRef(base, r)}`),
  ]);
  const wrong = missing.filter((r) => git(['rev-parse', '-q', '--verify', keptRef(base, r)])?.stdout.trim() !== r.sha);
  if (!fetched || fetched.status !== 0 || wrong.length) {
    dropKept({ repo: project, names: missing.map((r) => keptRef(base, r)) }, deps);
    const why = fetched && fetched.status !== 0 ? fetched.stdout.trim().split('\n').pop() : '';
    deps.log(
      `✗ ${path.basename(clone)}: its refs did not go into ${path.basename(project)}${why ? ` — ${why}` : ''}; nothing moves`,
    );
    return false;
  }
  deps.log(`✓ ${path.basename(clone)}: ${missing.length} ref(s) → ${path.basename(project)} under ${base}/`);
  return true;
}

const keptRef = (base: string, r: Ref) => `${base}/${r.ref.slice('refs/'.length)}`;

const gitOut = (repo: string, deps: MoveDeps) => (args: string[]) =>
  deps.sh(`git -C ${shellQuote(repo)} ${args.map(shellQuote).join(' ')} 2>&1`);

function dropKept(kept: { repo: string; names: string[] }, deps: MoveDeps): void {
  for (const ref of kept.names) gitOut(kept.repo, deps)(['update-ref', '-d', ref]);
}

export function named(list: string[], max = 4): string {
  return list.length <= max ? list.join(', ') : `${list.slice(0, max).join(', ')} and ${list.length - max} more`;
}

/**
 * What goes beside a clone on the shelf, or into it, before the pause (`vdx take` of a project whose second clone gives
 * its place to the link; `vdx shelve` of a second checkout). Data, not a function: the process that does it is not the
 * one that planned it (move-finishes-or-rolls-back DL #2).
 */
export type Prepare =
  | { kind: 'second clone'; clone: string; project: string; refs: Ref[]; own: Own; extras: string[] }
  | { kind: 'second checkout'; checkout: string; clone: string; own: Own; extras: string[]; name: string };

/** What a `Prepare` made: noted before it is made, undone when nothing moves. */
export interface Undo {
  sets: string[];
  refs: { repo: string; names: string[] }[];
  /** The checkout whose uncommitted work became a stash entry, and its newest entry before that. */
  aside?: { repo: string; message: string; before: string };
}

/** Undoes what was prepared; what was noted and not made is passed by. */
export function undoPrepared(undo: Undo, deps: MoveDeps): void {
  for (const set of undo.sets) dropSet(set);
  for (const kept of undo.refs) dropKept(kept, deps);
  if (!undo.aside) return;
  const git = gitIn(undo.aside.repo, deps.sh);
  dropRefs(git, 'refs/vdx-own');
  const top = git(['stash', 'list', '-1', '--format=%H %gs']).out;
  if (top.endsWith(undo.aside.message) && top.split(' ')[0] !== undo.aside.before)
    git(['stash', 'pop', '-q', '--index'], false);
}

/** Does the steps before the pause; `note` keeps each undo before its step. false — failed, said and undone. */
export function prepareOwn(p: Prepare, today: string, deps: MoveDeps, note: (undo: Undo) => void): boolean {
  const undo: Undo = { sets: [], refs: [] };
  const fail = (why?: string) => {
    if (why) deps.log(why);
    undoPrepared(undo, deps);
    return false;
  };
  const kept = (repo: string, base: string, refs: Ref[]) => {
    undo.refs.push({ repo, names: refs.map((r) => keptRef(base, r)) });
    note(undo);
  };
  const onSet = (set: string) => {
    undo.sets.push(set);
    note(undo);
  };
  if (p.kind === 'second clone') {
    const base = `${SECOND_CLONE_REFS}/${today}`;
    if (p.refs.length) {
      kept(p.project, base, p.refs);
      if (!keepRefs(p.clone, p.project, p.refs, base, deps)) return fail();
    }
    if (!p.own.carried.length && !p.extras.length) return true;
    const label = path.basename(p.clone);
    const made = keepSecondClone(p.clone, p.own, p.extras, today, deps, onSet);
    if ('error' in made) return fail(`✗ ${label}: its files did not go beside it — ${made.error}`);
    deps.log(
      `✓ ${label}: ${named([...p.own.carried, ...p.extras.map((e) => `.git/${e}`)])} → ${tilde(made.set, deps.home)}/`,
    );
    return true;
  }
  const label = path.basename(p.checkout);
  const base = `${SECOND_CLONE_REFS}/${today}/${p.name}`;
  undo.aside = {
    repo: p.checkout,
    message: `vdx shelve ${today}`,
    before: gitIn(p.checkout, deps.sh)(['rev-parse', '-q', '--verify', 'refs/stash']).out,
  };
  note(undo);
  const aside = stashAside(p.checkout, p.own, today, deps);
  if (typeof aside === 'string')
    return fail(`✗ ${label}: git stash could not take its uncommitted work: ${aside}; nothing moves`);
  const now = missingRefs(p.checkout, p.clone, deps);
  if (!now) return fail(`✗ ${label}: git cannot tell which of its refs the clone has; nothing moves`);
  if (now.length) {
    kept(p.clone, base, now);
    if (!keepRefs(p.checkout, p.clone, now, base, deps)) return fail();
  }
  if (!now.length && !p.own.carried.length && !p.extras.length) return true;
  const made = keepSecondCheckout(
    p.checkout,
    p.clone,
    { own: p.own, extras: p.extras, aside, refs: base, name: p.name },
    today,
    deps,
    onSet,
  );
  if ('error' in made) return fail(`✗ ${label}: its files did not go beside the clone — ${made.error}; nothing moves`);
  deps.log(
    `✓ ${label}: state.json${p.own.carried.length || p.extras.length ? ' and its files' : ''} → ${tilde(made.set, deps.home)}/`,
  );
  return true;
}

/**
 * After the move, on this machine, once Syncthing settled on the new place (DL #31): what the project keeps beside it
 * on the shelf — `vdx take` brings it back, `vdx shelve` puts it there.
 */
export type Finish = { kind: 'restore'; place: string; popping?: string[] } | { kind: 'keep'; own: Own; kept?: Kept };

/**
 * `again` — an earlier process began it: what is its own is read anew, part of it may be beside the clone already.
 * `note` keeps `f` as it stands, before each step that could not be told from its result later.
 */
export function finishOwn(
  f: Finish,
  project: string,
  today: string,
  again: boolean,
  deps: MoveDeps,
  note: () => void = () => {},
): Finished {
  const done =
    f.kind === 'restore'
      ? restoreOwn(project, f.place, deps, f, note)
      : keepOwn(project, today, deps, again ? undefined : f.own, f, note);
  for (const l of done.lines) deps.log(`  ${l}`);
  return done;
}
