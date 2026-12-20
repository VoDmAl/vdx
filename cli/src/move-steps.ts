import * as fs from 'node:fs';
import * as path from 'node:path';
import { remotePathWord, shellQuote } from './ai.ts';

/**
 * What `vdx move`, `vdx take` and `vdx shelve` do on one machine: the shell scripts of the steps, the machine
 * they run on, the paths. Each step that changes the disk notes what it began and what it finished in the machine's
 * own `${XDG_STATE_HOME:-~/.local/state}/vdx/moves/<id>.steps`, so the same script run again — after a signal, a
 * reboot, a lost connection — goes on from where the disk is, and the step back knows what is its to undo
 * (move-finishes-or-rolls-back DL #2).
 */

/** What a shell script printed and how it ended; null — the machine did not answer. */
export type Ran = { status: number; stdout: string } | null;

export interface MoveDeps {
  env: NodeJS.ProcessEnv;
  home: string;
  /** A person at a terminal can answer. */
  interactive: boolean;
  log: (line: string) => void;
  ask: (prompt: string) => string | null;
  /** A shell script on this machine, with HOME set to `home`. */
  sh: (script: string) => Ran;
  /** ssh with this argv; null when ssh is not on PATH. */
  ssh: (args: string[]) => Ran;
  /** A `move.after` command on this machine; its output goes to the person. Returns the exit status. */
  hook: (command: string, env: Record<string, string>) => number;
  /** Start the agent again in its conversation, in the new place: here (host null) or on `host`. */
  restart: (input: {
    host: string | null;
    path: string;
    conversation: string;
    focused: boolean;
    hq: boolean;
  }) => number;
  sleep: (ms: number) => void;
  today: string;
  /** How long to wait for Syncthing to catch up with a folder; default a minute. */
  syncWaitMs?: number;
  /** How long to wait for Syncthing to settle on a path two machines wrote (settle.ts); default 15 minutes. */
  settleWaitMs?: number;
  /**
   * Starts the process that carries the move out apart from this one — its own session, no child of it — with its
   * output in `log`; false — it did not start. Absent: the move is carried out in this process.
   */
  detach?: (id: string, log: string) => boolean;
}

export interface Machine {
  label: string;
  /** null — this machine. */
  host: string | null;
}

export const EXIT_MOVED = 0;
export const EXIT_USAGE = 2;
export const EXIT_REFUSED = 3;
export const EXIT_FAILED = 4;

/** ssh's own exit status: no connection, or it broke — whether the script ran to its end is not known. */
const SSH_LOST = 255;

/** The machine answered: the script ended there, whatever its status. */
export function answered(ran: Ran): ran is { status: number; stdout: string } {
  return !!ran && ran.status !== SSH_LOST;
}

/** " (exit 4)", or that the machine did not answer. */
export function outcome(ran: Ran): string {
  return answered(ran) ? ` (exit ${ran.status})` : ' — no answer';
}

export function runOn(m: Machine, script: string, deps: MoveDeps): Ran {
  if (m.host === null) return deps.sh(script);
  // A dead link is noticed in 30 s; the whole call has no limit: an `mv` onto another volume copies, for minutes
  // (restore-after-any-crash Sidetrack #4).
  return deps.ssh([
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=5',
    '-o',
    'ServerAliveInterval=10',
    '-o',
    'ServerAliveCountMax=3',
    m.host,
    `sh -c ${shellQuote(script)}`,
  ]);
}

/** `p` with its existing part resolved through links: the new folder may not be there yet. */
export function realish(p: string): string {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    const up = path.dirname(abs);
    return up === abs ? abs : path.join(realish(up), path.basename(abs));
  }
}

export function expandHome(p: string, home: string): string {
  return p.replace(/^~(?=$|\/)/, home);
}

export function tilde(p: string, home: string): string {
  return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}

export function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent + path.sep);
}

/** A path under this home as it is on a machine with home `there`; any other path as is. */
export function onMachine(p: string, home: string, there: string | null): string {
  const rel = path.relative(home, p);
  return there && !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join(there, rel) : p;
}

/**
 * The name a copy has until it is whole, next to its place: `.<name>.vdx-moving`. The paused folder keeps a half of it
 * from the other machines, no name does: Syncthing 2.1 carries what is in a folder called `.syncthing.…` (tried on
 * lft and m3, 2026-12-20).
 */
const PART = '.vdx-moving';
const LEFT = '.vdx-left';
const PART_PREFIX = '.';

/** A folder vdx makes while it copies: not a project, not a clone of the shelf. */
export function isPart(name: string): boolean {
  return name.startsWith(PART_PREFIX) && (name.endsWith(PART) || name.endsWith(LEFT));
}

/** Where a machine keeps the moves under way: `STATE_SH` in a script of any machine. */
export const STATE_SH = 'S="${XDG_STATE_HOME:-$HOME/.local/state}/vdx/moves"';

/** The folder's device number, and whether something — a link to nowhere too — is at a path. */
export const DEV_SH =
  'dev() { if [ "$(uname)" = Darwin ]; then stat -f %d "$1"; else stat -c %d "$1"; fi 2>/dev/null; }';

/**
 * `did`, `say` — the machine's notes of this move. `copy` — as `mv` onto another volume copies. `gone` — a copy vdx
 * made goes whatever protects it: an ACL, a flag or a read-only folder came along with the copy. `why` — what a
 * failed command said, three lines of it. `late` — the files of a folder written since the copy of project `$1` began
 * that are not in the copy as they are (`$L.$1`, made just before it, has the time).
 */
function prelude(id: string): string[] {
  return [
    `${STATE_SH}; L="$S/"${shellQuote(`${id}.steps`)}`,
    'did() { grep -qxF -- "$1" "$L" 2>/dev/null; }',
    'say() { mkdir -p "$S" && printf "%s\\n" "$1" >> "$L"; }',
    'there() { [ -e "$1" ] || [ -L "$1" ]; }',
    'why() { printf "%s\\n" "$1" | grep -v "not empty" | sed -n "1,3s/^/why /p"; }',
    DEV_SH,
    'copy() { if [ "$(uname)" = Darwin ]; then cp -PRp -- "$1" "$2"; else cp -a -- "$1" "$2"; fi; }',
    'unlock() { if [ "$(uname)" = Darwin ]; then chflags -R nouchg,nouappnd "$1"; chmod -RN "$1"; fi; find "$1" -type d ! -perm -700 -exec chmod u+rwx {} +; } 2>/dev/null',
    'gone() { there "$1" || return 0; rm -rf -- "$1" 2>/dev/null && return 0; unlock "$1"; rm -rf -- "$1"; }',
    'same() { if [ -L "$1" ]; then [ "$(readlink "$1")" = "$(readlink "$2")" ]; else cmp -s -- "$1" "$2"; fi; }',
    'late() { find "$2" \\( -type f -o -type l \\) -newercm "$L.$1" 2>/dev/null | while IFS= read -r x; do same "$x" "$3${x#"$2"}" || printf "%s\\n" "$x"; done; }',
  ];
}

const EXIT_TAKEN = 3;
const EXIT_NO_FOLDER = 5;
const EXIT_COPY = 10;
const EXIT_DELETE = 11;
const EXIT_LATE = 12;

/** Why a step did not go through: what its exit status means, and what the command in it said. */
function problem(ran: Ran, means: Record<number, string>): string {
  if (!answered(ran)) return 'no answer';
  const said = [...ran.stdout.matchAll(/^why (.+)$/gm)].map((m) => m[1]!).join('; ');
  const what = means[ran.status] ?? `exit ${ran.status}`;
  return said ? `${what}: ${said}` : what;
}

export const mvProblem = (ran: Ran): string =>
  problem(ran, {
    [EXIT_TAKEN]: 'the new place is taken',
    [EXIT_NO_FOLDER]: 'the folder is not there',
    [EXIT_COPY]: 'the copy onto the other volume failed',
    [EXIT_DELETE]: 'copied onto the other volume, but the old place did not go',
    [EXIT_LATE]: 'files were written in the old place after they were copied',
  });

export const backProblem = (ran: Ran): string =>
  problem(ran, {
    [EXIT_NO_FOLDER]: 'it is in neither place',
    [EXIT_COPY]: 'the copy back failed',
    [EXIT_DELETE]: 'it is whole in the old place, but its copy in the new one did not go',
  });

/**
 * The `mv` of project `i`: a rename within a volume; onto another — a copy beside the new place, its rename into place
 * once it is whole, and the old place's deletion: what `mv` does there in one go, with each part told apart. Run
 * again, it goes on. Exit 0 — moved, now or before.
 */
export function mvScript(id: string, i: number, from: string, to: string, home: string): string {
  return [
    ...prelude(id),
    `f=${remotePathWord(from, home)}; t=${remotePathWord(to, home)}; d=\${t%/*}; p="$d/${PART_PREFIX}\${t##*/}${PART}"`,
    `did "moved ${i}" && exit 0`,
    `if did "copied ${i}"; then`,
    `  if there "$p"; then there "$t" && exit ${EXIT_TAKEN}; mv -- "$p" "$t" || exit 1; fi`,
    `elif did "rename ${i}" && ! there "$f" && there "$t"; then say "moved ${i}"; exit 0`,
    'else',
    `  there "$t" && exit ${EXIT_TAKEN}`,
    `  [ -d "$f" ] || exit ${EXIT_NO_FOLDER}`,
    '  e=$(mkdir -p "$d" 2>&1) || { why "$e"; exit 1; }',
    '  if [ "$(dev "$f")" = "$(dev "$d")" ]; then',
    `    say "rename ${i}" || exit 1`,
    '    e=$(mv -- "$f" "$t" 2>&1) || { why "$e"; exit 1; }',
    `    say "moved ${i}"; exit 0`,
    '  fi',
    `  say "copy ${i}" && : > "$L.${i}" || exit 1`,
    '  gone "$p"',
    `  e=$(copy "$f" "$p" 2>&1) || { why "$e"; gone "$p"; exit ${EXIT_COPY}; }`,
    `  there "$t" && { gone "$p"; exit ${EXIT_TAKEN}; }`,
    `  say "copied ${i}" && mv -- "$p" "$t" || exit 1`,
    'fi',
    // The copy may be hours old — a move gone on with — and the old place in use since.
    `e=$(late ${i} "$f" "$t"); [ -z "$e" ] || { why "$e"; exit ${EXIT_LATE}; }`,
    `say "delete ${i}" || exit 1`,
    `e=$(rm -rf -- "$f" 2>&1) || { why "$e"; exit ${EXIT_DELETE}; }`,
    `say "moved ${i}"`,
  ].join('\n');
}

/**
 * Project `i` back in its old place, whatever `mvScript` got to: an unfinished copy goes; a moved folder moves back;
 * a whole copy beside an old place half deleted goes back as a copy, put in place of what is left there. What is left
 * there and is not in the copy stays beside it, named (`left <path>`). Nothing this move did not make is touched:
 * prints `untouched` when its `mv` never began here, `back` when the folder is in its old place.
 */
export function backScript(id: string, i: number, from: string, to: string, home: string): string {
  const beside = (suffix: string) => `"\${f%/*}/${PART_PREFIX}\${f##*/}${suffix}"`;
  return [
    ...prelude(id),
    `f=${remotePathWord(from, home)}; t=${remotePathWord(to, home)}; p="\${t%/*}/${PART_PREFIX}\${t##*/}${PART}"`,
    `q=${beside(PART)}; r=${beside(LEFT)}`,
    `did "rename ${i}" || did "copy ${i}" || { echo untouched; exit 0; }`,
    `did "back ${i}" && { echo back; exit 0; }`,
    // Until its deletion begins the old place is whole, with what was written there since; the copy goes. What stands
    // at the new place before the copy got its name is not this move's.
    `if there "$f" && ! did "delete ${i}"; then`,
    `  if did "copied ${i}" && ! there "$p"; then e=$(gone "$t" 2>&1) || { why "$e"; exit ${EXIT_DELETE}; }; fi`,
    `  gone "$p"; say "back ${i}"; echo back; exit 0`,
    'fi',
    'gone "$p"',
    `if there "$t" && ! did "whole ${i}"; then`,
    '  if ! there "$f" && ! there "$r" && [ "$(dev "$t")" = "$(dev "${f%/*}")" ]; then',
    '    e=$(mv -- "$t" "$f" 2>&1) || { why "$e"; exit 1; }',
    '  else',
    '    gone "$q"',
    `    e=$(copy "$t" "$q" 2>&1) || { why "$e"; gone "$q"; exit ${EXIT_COPY}; }`,
    '    if there "$f"; then',
    '      if [ "$(uname)" = Darwin ]; then chflags nouchg,nouappnd "$f"; chmod -N "$f"; fi 2>/dev/null',
    '      [ -w "$f" ] || chmod u+w "$f" 2>/dev/null',
    '      e=$(mv -- "$f" "$r" 2>&1) || { why "$e"; gone "$q"; exit 1; }',
    '    fi',
    '    e=$(mv -- "$q" "$f" 2>&1) || { why "$e"; exit 1; }',
    '  fi',
    'fi',
    `there "$f" || exit ${EXIT_NO_FOLDER}`,
    `say "whole ${i}"`,
    'if there "$r"; then',
    `  if [ -z "$(late ${i} "$r" "$f")" ] && (cd "$r" && find . ! -type d) | while IFS= read -r x; do there "$f/$x" || exit 1; done; then gone "$r"; else printf "left %s\\n" "$r"; fi`,
    'fi',
    `e=$(gone "$t" 2>&1) || { why "$e"; exit ${EXIT_DELETE}; }`,
    `say "back ${i}"; echo back`,
  ].join('\n');
}

/**
 * A link at `link.path`, made on this machine: a link already there goes first; something else only when it is
 * the second clone that goes (`drop`, a clone: `.git` in it) — else exit 3, nothing touched.
 */
export function linkScript(
  id: string,
  i: number,
  link: { path: string; target: string },
  drop: boolean,
  home: string,
): string {
  return [
    ...prelude(id),
    `l=${remotePathWord(link.path, home)}`,
    `[ -L "$l" ] && [ "$(readlink "$l")" = ${shellQuote(link.target)} ] && exit 0`,
    'if [ -L "$l" ]; then rm "$l" || exit 1',
    `elif [ -e "$l" ]; then ${
      drop
        ? `[ -e "$l/.git" ] || did "clone ${i}" || exit 3; say "clone ${i}"; e=$(rm -rf -- "$l" 2>&1) || { why "$e"; exit 1; }`
        : 'exit 3'
    }; fi`,
    `mkdir -p "\${l%/*}" && ln -s ${shellQuote(link.target)} "$l"`,
  ].join('\n');
}

/** The link at the new place goes, if it is still a link with this target; else exit 3. */
export function unlinkScript(id: string, i: number, link: { path: string; target: string }, home: string): string {
  return [
    ...prelude(id),
    `l=${remotePathWord(link.path, home)}`,
    `[ -L "$l" ] || { did "unlink ${i}" && exit 0; exit 3; }`,
    `[ "$(readlink "$l")" = ${shellQuote(link.target)} ] || exit 3`,
    `say "unlink ${i}" && rm "$l"`,
  ].join('\n');
}

/** A second checkout's folder goes: only a git repository (`.git` a folder in it), else exit 3; `check` — only that. */
export function dropScript(id: string, i: number, from: string, home: string, check = false): string {
  return [
    ...prelude(id),
    `p=${remotePathWord(from, home)}`,
    `if did "drop ${i}"; then there "$p" || exit 0; else [ -d "$p/.git" ] || exit 3; fi`,
    ...(check ? [] : [`say "drop ${i}" || exit 1`, 'e=$(rm -rf -- "$p" 2>&1) || { why "$e"; exit 1; }']),
  ].join('\n');
}

/** Run in the main repository's place: the links of every worktree there, both ends; a missing one is passed by. */
export function repairScript(main: string, worktrees: string[], home: string): string {
  const words = worktrees.map((w) => remotePathWord(w, home)).join(' ');
  return `cd ${remotePathWord(main, home)} 2>/dev/null || exit 0; set --; for w in ${words}; do [ -e "$w" ] && set -- "$@" "$w"; done; git worktree repair "$@" >/dev/null`;
}

/** A folder whose deletion, or rename, is looked into before anything changes. */
export interface Going {
  path: string;
  /** What in it must go: all of it — a copy onto another volume, then its deletion, or an `rm` — or only its name. */
  whole: boolean;
}

/** What on a machine will not go, and why: an ACL that denies it, a flag, a folder without write permission. */
export interface Stuck {
  path: string;
  by: 'acl' | 'flag' | 'mode';
}

/**
 * What in each folder the user cannot delete, though `cp` reads it: an ACL entry that denies them `delete` (of the
 * file or folder) or `delete_child` (of a folder's entries), a `uchg`/`schg`/`uappnd`/`sappnd` flag, a folder with
 * entries and no write permission. `mv` onto another volume copies all and then stops there half-way (a project on
 * lft, 2026-12-07: three `node_modules` with `user:vdm deny delete`). ACLs and flags are macOS's; a folder without
 * write permission is everybody's. Prints `stuck <n> <acl|flag|mode> <path>`.
 */
export function stuckScript(going: Going[], home: string): string {
  return [
    'me=$(id -un); u="|user:$me|group:everyone|"; for g in $(id -Gn); do u="${u}group:$g|"; done',
    // `ls -lde`: the path is the line from the folder looked into on; its ACL entries come below, ` 0: user:vdm deny delete`.
    `acls() { R="$3" LC_ALL=C awk -v n="$1" -v u="$u" -v want="$2" '/^ [0-9]+: /{ if (index(u, "|" $2 "|") && match($0, " deny " want)) print "stuck " n " acl " p; next } { p=substr($0, index($0, ENVIRON["R"])) }'; }`,
    'mac() { [ "$(uname)" = Darwin ]; }',
    'look() {',
    '  [ -e "$2" ] || return 0',
    '  if mac; then',
    '    LC_ALL=C ls -lde "${2%/*}" 2>/dev/null | acls "$1" ".*delete_child" "${2%/*}"',
    '    find "$2" $3 -acl -exec ls -lde {} + 2>/dev/null | acls "$1" "$4" "$2"',
    '    find "$2" $3 -flags +uchg,schg,uappnd,sappnd 2>/dev/null | sed "s/^/stuck $1 flag /"',
    '  fi',
    // A rename into another folder rewrites the folder's own `..`: macOS asks for write permission on it.
    '  [ -w "$2" ] || printf "stuck %s mode %s\\n" "$1" "$2"',
    `  [ -n "$3" ] || find "$2" -mindepth 1 -type d ! -empty \\( ! -user "$me" -o ! -perm -200 \\) -exec sh -c 'n=$1; shift; for d; do [ -w "$d" ] || printf "stuck %s mode %s\\n" "$n" "$d"; done' sh "$1" {} + 2>/dev/null`,
    '}',
    // A folder that only changes its name: its own `delete`; what is inside goes along.
    ...going.map(
      (g, n) =>
        `look ${n} ${remotePathWord(g.path, home)} ${g.whole ? `'' ".*delete"` : `'-maxdepth 0' "(.*,)?delete(,|$)"`}`,
    ),
    'exit 0',
  ].join('\n');
}

/** What `stuckScript` printed, per folder, each path once. */
export function parseStuck(text: string): Map<number, Stuck[]> {
  const out = new Map<number, Stuck[]>();
  for (const m of text.matchAll(/^stuck (\d+) (acl|flag|mode) (.+)$/gm)) {
    const n = Number(m[1]);
    const all = out.get(n) ?? [];
    if (!all.some((s) => s.path === m[3])) all.push({ path: m[3]!, by: m[2] as Stuck['by'] });
    out.set(n, all);
  }
  return out;
}

const STUCK_SAID = 3;

/** "an ACL denies deleting apps/a/node_modules — there: chmod -N …", each cause with its remedy. */
export function describeStuck(stuck: Stuck[], root: string): string {
  return (['acl', 'flag', 'mode'] as const)
    .flatMap((by) => {
      const of = stuck.filter((s) => s.by === by).map((s) => s.path);
      if (!of.length) return [];
      const few = of.length <= STUCK_SAID;
      const words = (few ? of : [root]).map(shellQuote).join(' ');
      const [what, fix] = {
        acl: ['an ACL denies deleting', `chmod ${few ? '-N' : '-RN'} ${words}`],
        flag: ['a flag (uchg, schg) keeps', `chflags ${few ? '' : '-R '}nouchg,noschg,nouappnd,nosappnd ${words}`],
        mode: ['no write permission on', few ? `chmod u+w ${words}` : `find ${words} -type d -exec chmod u+w {} +`],
      }[by];
      const shown = of.slice(0, STUCK_SAID).map((p) => (p !== root && within(p, root) ? path.relative(root, p) : p));
      return [`${what} ${shown.join(', ')}${few ? '' : ` and ${of.length - STUCK_SAID} more`} — there: ${fix}`];
    })
    .join('; ');
}

/**
 * zoxide's paths under the old place, moved to the new one with their scores — on a machine whose copy moved
 * (nas-info `vdx-move-zoxide-paths`, the owner 2026-11-19: «vdx move не помешает научить ещё и в "z" находить и
 * менять пути»). zoxide 0.10 hides paths that are gone (`--all` shows them) and adds none that is not there, so
 * it runs after the machine's own `mv`. Prints `<moved> <dropped>` (a subfolder gone with the move is dropped), or
 * `skip <why>`: no zoxide, the new place not on this machine, the old one still there (a copy that stays).
 */
export function zoxideScript(from: string, to: string, home: string): string {
  return [
    'command -v zoxide >/dev/null 2>&1 || { echo "skip no zoxide"; exit 0; }',
    `from=${remotePathWord(from, home)}; to=${remotePathWord(to, home)}`,
    '[ -d "$to" ] || { echo "skip not here"; exit 0; }',
    '[ -e "$from" ] && { echo "skip the old place stays"; exit 0; }',
    'list=$(zoxide query --list --score --all 2>/dev/null)',
    'moved=0; dropped=0',
    'while IFS= read -r line; do',
    '  s=${line#"${line%%[! ]*}"}; score=${s%% *}; p=${s#* }',
    '  case "$p" in "$from"|"$from"/*)',
    '    new="$to${p#"$from"}"',
    '    if [ -d "$new" ] && zoxide add --score "$score" -- "$new"; then moved=$((moved + 1)); else dropped=$((dropped + 1)); fi',
    '    zoxide remove -- "$p";;',
    '  esac',
    'done <<EOF',
    '$list',
    'EOF',
    'echo "$moved $dropped"',
  ].join('\n');
}
