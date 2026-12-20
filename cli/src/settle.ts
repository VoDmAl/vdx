import * as path from 'node:path';
import { remotePathWord, shellQuote } from './ai.ts';
import { at, dict, list, str } from './narrow.ts';

/**
 * Whether Syncthing on the machines that write a path has settled on it — the condition for a step one machine
 * makes there (claude-memory-in-project DL #31, infra-hq `move-syncthing-divergence`). Each of them scans the
 * path (`POST /rest/db/scan` returns once the scan is done); then, twice in a row: each has the index of every
 * other up to that one's sequence (`remoteSequence` in `/rest/db/status`), and none needs anything under the
 * path (`/rest/db/need`).
 *
 * Why: a path two machines both wrote — the `mv` of `vdx move` on each, in the pause — is one version only once
 * Syncthing has seen both writes. A machine's own git step there before its Syncthing scanned the move makes
 * concurrent versions with different content: sync-conflict copies, files coming back from the other machine. A
 * machine that only receives writes nothing and makes no conflict; it is not waited for.
 *
 * `syncthing-caught-up` says only that nothing is on its way here: a file another machine has not scanned yet is
 * invisible to it, and so is this machine's own unscanned one.
 */

interface Box {
  label: string;
  /** null — this machine. */
  host: string | null;
}

type Ran = { status: number; stdout: string } | null;

/** A path, and the machines whose copies of it must be one version. */
export interface Spot {
  path: string;
  machines: Box[];
}

export interface SettleDeps {
  /** This machine's home: a path under it is the same path under each machine's home. */
  home: string;
  run: (m: Box, script: string) => Ran;
  log: (line: string) => void;
  sleep: (ms: number) => void;
  /** How long to wait once each machine has scanned its paths; default 15 minutes. */
  waitMs?: number;
  now?: () => number;
  /** Each machine's Syncthing (device id, folders), read once for all the settles of one command. */
  known?: Map<string, Syncthing>;
}

/** A machine's Syncthing: its device id, its folders with their real paths, why its REST API cannot be asked. */
interface Syncthing {
  id: string | null;
  folders: { id: string; root: string }[];
  noApi: string | null;
}

export type Settled = { ok: true; waited: boolean } | { ok: false; why: string };

const WAIT_MS = 15 * 60_000;
const POLL_MS = 3_000;
const SAY_EVERY_MS = 30_000;
/** Settled this many polls in a row: one look could fall between a pull and its announcement. */
const STREAK = 2;
/** The need list read at most: m3 and lft wait for a few files, not for tens of thousands. */
const NEED_CAP = 50_000;

/**
 * The REST API of this machine's Syncthing, as `syncthing cli` reaches it: the address, TLS and key from its
 * config, one `gui dump-json`. The key goes to curl through stdin (`-K -`), never in the process list. `api` takes curl's arguments.
 * Prints `noapi <why>` and ends the script when there is none.
 */
const GUI = [
  "g=$(syncthing cli config gui dump-json 2>/dev/null | tr -d '\\n')",
  `k=$(printf '%s' "$g" | sed -n 's/.*"apiKey": *"\\([^"]*\\)".*/\\1/p'); a=$(printf '%s' "$g" | sed -n 's/.*"address": *"\\([^"]*\\)".*/\\1/p')`,
];
const API = [
  'command -v syncthing >/dev/null 2>&1 || { echo "noapi no syncthing command"; exit 0; }',
  'command -v curl >/dev/null 2>&1 || { echo "noapi no curl"; exit 0; }',
  ...GUI,
  '[ -n "$k" ] && [ -n "$a" ] || { echo "noapi syncthing cli does not answer"; exit 0; }',
  's=http; x=; u=',
  'case "$g" in (*\'"useTLS": true\'*) s=https; x=-k;; esac',
  'case "$a" in',
  '  (unix://*) u=${a#unix://}; a=localhost;;',
  '  (/*) u=$a; a=localhost;;',
  '  (0.0.0.0:*|:*) a="127.0.0.1:${a##*:}";;',
  '  ("[::]:"*) a="[::1]:${a##*:}";;',
  'esac',
  'api() { printf \'header = "X-API-Key: %s"\\n\' "$k" | curl -sS -K - $x ${u:+--unix-socket "$u"} "$@"; }',
];

/**
 * This machine's Syncthing device id, its folders (id, real path), each path, real as far as it exists — and
 * `noapi <why>` when its REST API cannot be reached: the folders still say whether the path is synced here.
 */
function locateScript(paths: string[], home: string, known: boolean): string {
  return [
    ...(known
      ? []
      : [
          'command -v syncthing >/dev/null 2>&1 || { echo "noapi no syncthing command"; exit 0; }',
          'command -v curl >/dev/null 2>&1 || echo "noapi no curl"',
          ...GUI,
          '[ -n "$k" ] && [ -n "$a" ] || echo "noapi syncthing cli does not answer"',
          `printf 'myid %s\\n' "$(syncthing cli show system 2>/dev/null | sed -n 's/.*"myID": *"\\([^"]*\\)".*/\\1/p' | head -n 1)"`,
          'syncthing cli config folders list 2>/dev/null | while IFS= read -r id; do',
          '  p=$(syncthing cli config folders "$id" path get 2>/dev/null) || continue',
          // Syncthing keeps a path under home as `~/…`.
          '  case "$p" in ("~"|"~/"*) p="$HOME${p#"~"}";; esac',
          '  p=$(cd "$p" 2>/dev/null && pwd -P) || continue',
          `  printf 'folder %s\\t%s\\n' "$id" "$p"`,
          'done',
        ]),
    'r() { (cd "$1" 2>/dev/null && pwd -P) || { d=$(cd "$(dirname "$1")" 2>/dev/null && pwd -P) && printf \'%s/%s\\n\' "$d" "$(basename "$1")"; }; }',
    ...paths.map((p, i) => `printf 'real ${i} %s\\n' "$(r ${remotePathWord(p, home)})"`),
    'exit 0',
  ].join('\n');
}

/** A scan of each (folder, path in it), each call back when the scan is done; a folder that is starting is tried again. */
function scanScript(scans: { i: number; folder: string; rel: string }[]): string {
  return [
    ...API,
    'scan() {',
    '  n=0',
    '  while :; do',
    `    c=$(api -o /dev/null -w '%{http_code}' -m 3600 -X POST -G --data-urlencode "folder=$2" --data-urlencode "sub=$3" "$s://$a/rest/db/scan")`,
    '    [ "$c" = 200 ] && { echo "scanned $1"; return; }',
    '    n=$((n + 1)); [ $n -ge 5 ] && { echo "unscanned $1 $c"; return; }',
    '    sleep 2',
    '  done',
    '}',
    ...scans.map((s) => `scan ${s.i} ${shellQuote(s.folder)} ${shellQuote(s.rel)}`),
    'exit 0',
  ].join('\n');
}

/** The folders Syncthing is scanning now, one to a line. */
function scanningScript(folders: string[]): string {
  return [
    ...API,
    `for id in ${folders.map(shellQuote).join(' ')}; do`,
    '  j=$(api -m 60 -G --data-urlencode "folder=$id" "$s://$a/rest/db/status" | tr -d \'\\n\')',
    `  case "$j" in (*'"state": "scan'*) printf 'scanning %s\\n' "$id";; esac`,
    'done',
    'exit 0',
  ].join('\n');
}

/** Each folder's status, one line of JSON; and what it needs, when it needs anything. */
function checkScript(folders: string[]): string {
  return [
    ...API,
    `for id in ${folders.map(shellQuote).join(' ')}; do`,
    '  j=$(api -m 60 -G --data-urlencode "folder=$id" "$s://$a/rest/db/status" | tr -d \'\\n\')',
    `  printf 'status %s\\t%s\\n' "$id" "$j"`,
    `  n=$(printf '%s' "$j" | sed -n 's/.*"needTotalItems": *\\([0-9]*\\).*/\\1/p')`,
    '  if [ "${n:-0}" -gt 0 ]; then',
    `    [ "$n" -gt ${NEED_CAP} ] && n=${NEED_CAP}`,
    `    printf 'need %s\\t' "$id"`,
    '    api -m 300 -G --data-urlencode "folder=$id" --data-urlencode page=1 --data-urlencode "perpage=$n" "$s://$a/rest/db/need" | tr -d \'\\n\'',
    '    echo',
    '  fi',
    'done',
    'exit 0',
  ].join('\n');
}

/** Where a path lies in Syncthing on one machine. */
interface Place {
  folder: string;
  /** Inside the folder, `/`-separated, NFC as Syncthing's index has it; '' — the folder itself. */
  rel: string;
}

interface Located {
  id: string | null;
  /** Per path index: its place, or null — not in a Syncthing folder there. */
  places: (Place | null)[];
  noApi: string | null;
}

function parseLocate(text: string, count: number, known?: Syncthing): Located & { syncthing: Syncthing } {
  const folders: { id: string; root: string }[] = [];
  const real = new Map<number, string>();
  let id: string | null = null;
  let noApi: string | null = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('noapi ')) noApi = line.slice('noapi '.length);
    const m = /^myid (\S*)$/.exec(line);
    if (m) id = m[1] || null;
    const f = /^folder ([^\t]+)\t(.+)$/.exec(line);
    if (f) folders.push({ id: f[1]!, root: f[2]!.normalize('NFC') });
    const r = /^real (\d+) (.+)$/.exec(line);
    if (r) real.set(Number(r[1]), r[2]!.normalize('NFC'));
  }
  if (known) {
    folders.push(...known.folders);
    id = known.id;
    noApi = known.noApi;
  }
  // Nested folders: the longest root that holds the path.
  folders.sort((a, b) => b.root.length - a.root.length);
  const places = Array.from({ length: count }, (_, i): Place | null => {
    const p = real.get(i);
    if (!p) return null;
    const f = folders.find((x) => p === x.root || p.startsWith(x.root.replace(/\/$/, '') + '/'));
    return f ? { folder: f.id, rel: p === f.root ? '' : path.relative(f.root, p).split(path.sep).join('/') } : null;
  });
  return { id, places, noApi, syncthing: { id, folders, noApi } };
}

interface FolderState {
  sequence: number;
  /** Device id → that device's sequence, as this machine has its index. */
  remote: Map<string, number>;
  state: string;
  /** Names it needs (when it needs any); null — the list was not read. */
  need: string[] | null;
  needTotal: number;
}

function parseCheck(text: string): Map<string, FolderState> {
  const out = new Map<string, FolderState>();
  for (const line of text.split('\n')) {
    const s = /^status ([^\t]+)\t(.*)$/.exec(line);
    if (s) {
      let data: unknown;
      try {
        data = JSON.parse(s[2]!);
      } catch {
        continue;
      }
      const remote = new Map<string, number>();
      for (const [dev, seq] of Object.entries(dict(at(data, 'remoteSequence')) ?? {}))
        if (typeof seq === 'number') remote.set(dev, seq);
      const sequence = at(data, 'sequence');
      const needTotal = at(data, 'needTotalItems');
      out.set(s[1]!, {
        sequence: typeof sequence === 'number' ? sequence : -1,
        remote,
        state: str(at(data, 'state')) ?? '',
        need: null,
        needTotal: typeof needTotal === 'number' ? needTotal : 0,
      });
      continue;
    }
    const n = /^need ([^\t]+)\t(.*)$/.exec(line);
    if (n) {
      let data: unknown;
      try {
        data = JSON.parse(n[2]!);
      } catch {
        continue;
      }
      const st = out.get(n[1]!);
      if (st)
        st.need = ['progress', 'queued', 'rest'].flatMap((part) =>
          list(at(data, part)).flatMap((f) => {
            const name = str(at(f, 'name'));
            return name ? [name.normalize('NFC')] : [];
          }),
        );
    }
  }
  return out;
}

function minutes(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60 ? `${s % 60}s` : ''}`;
}

/**
 * Waits until Syncthing on each spot's machines settled on its path: each scanned it, each has the others' index,
 * none needs anything under it. A machine where the path lies in no Syncthing folder, or in a folder no other of
 * them shares, has nothing to settle. `what` names the paths in the lines said while it waits.
 */
export function settle(spots: Spot[], what: string, deps: SettleDeps): Settled {
  const now = deps.now ?? Date.now;
  const start = now();
  const limit = deps.waitMs ?? WAIT_MS;
  const machines = [...new Set(spots.flatMap((s) => s.machines))];
  if (machines.length < 2 && spots.every((s) => s.machines.length < 2)) return { ok: true, waited: false };
  const paths = [...new Set(spots.map((s) => s.path))];
  const pathsOf = (m: Box) => paths.filter((p) => spots.some((s) => s.path === p && s.machines.includes(m)));

  // Where each path lies on each machine.
  const located = new Map<Box, Located>();
  for (const m of machines) {
    const mine = pathsOf(m);
    const known = deps.known?.get(m.label);
    const ran = deps.run(m, locateScript(mine, deps.home, !!known));
    if (!ran || ran.status !== 0) return { ok: false, why: `${m.label} does not answer over ssh` };
    const loc = parseLocate(ran.stdout, mine.length, known);
    deps.known?.set(m.label, loc.syncthing);
    const places: (Place | null)[] = paths.map((p) => (mine.includes(p) ? loc.places[mine.indexOf(p)]! : null));
    located.set(m, { ...loc, places });
  }
  // Per path: the machines that share its folder with another of them.
  interface Group {
    path: string;
    folder: string;
    members: { m: Box; rel: string }[];
  }
  const groups: Group[] = [];
  for (const [k, p] of paths.entries()) {
    const byFolder = new Map<string, { m: Box; rel: string }[]>();
    for (const s of spots.filter((x) => x.path === p))
      for (const m of s.machines) {
        const place = located.get(m)!.places[k];
        if (!place) continue;
        const members = byFolder.get(place.folder) ?? [];
        if (!members.some((x) => x.m === m)) members.push({ m, rel: place.rel });
        byFolder.set(place.folder, members);
      }
    for (const [folder, members] of byFolder) if (members.length > 1) groups.push({ path: p, folder, members });
  }
  if (!groups.length) return { ok: true, waited: false };
  const members = [...new Set(groups.flatMap((g) => g.members.map((x) => x.m)))];
  for (const m of members) {
    const l = located.get(m)!;
    if (l.noApi) return { ok: false, why: `Syncthing on ${m.label} cannot be asked: ${l.noApi}` };
    if (!l.id) return { ok: false, why: `Syncthing on ${m.label} names no device id` };
  }
  const labels = members.map((m) => m.label).join(', ');

  let waited = false;
  // Each machine scans its paths: what it wrote is in its index, and a rescan after a pause is over. That rescan is of
  // the whole folder and the paths wait behind it: ten minutes of a shelf of 1.2M files, said before it, not after.
  for (const m of members) {
    const scans = groups.flatMap((g, i) =>
      g.members.filter((x) => x.m === m).map((x) => ({ i, folder: g.folder, rel: x.rel })),
    );
    const busy = deps.run(m, scanningScript([...new Set(scans.map((s) => s.folder))]));
    if (busy?.stdout.includes('scanning ')) {
      deps.log(`… Syncthing on ${m.label} is scanning the whole folder of ${what}; its turn comes after that, waiting`);
      waited = true;
    }
    const ran = deps.run(m, scanScript(scans));
    if (!ran || ran.status !== 0) return { ok: false, why: `${m.label} does not answer over ssh` };
    const failed = [...ran.stdout.matchAll(/^unscanned (\d+) (\S*)$/gm)];
    if (failed.length || !ran.stdout.includes('scanned'))
      return {
        ok: false,
        why: `Syncthing on ${m.label} did not scan ${groups[Number(failed[0]?.[1] ?? 0)]!.path}${failed[0]?.[2] ? ` (HTTP ${failed[0][2]})` : ''}`,
      };
  }

  // Counted from here: the scans may have stood behind one of the whole folder for longer than the limit itself.
  const scanned = now();
  let streak = 0;
  let said = 0;
  for (;;) {
    const states = new Map<Box, Map<string, FolderState>>();
    let why: string | null = null;
    for (const m of members) {
      const folders = [...new Set(groups.filter((g) => g.members.some((x) => x.m === m)).map((g) => g.folder))];
      const ran = deps.run(m, checkScript(folders));
      if (!ran || ran.status !== 0) {
        why = `${m.label} does not answer over ssh`;
        break;
      }
      states.set(m, parseCheck(ran.stdout));
    }
    for (const g of groups) {
      if (why) break;
      for (const x of g.members) {
        const st = states.get(x.m)!.get(g.folder);
        if (!st || st.sequence < 0) {
          why = `Syncthing on ${x.m.label} gave no status of ${g.folder}`;
          break;
        }
        if (st.state === 'error' || st.state === '') {
          why = `${g.folder} on ${x.m.label} is ${st.state || 'not running (paused?)'}`;
          break;
        }
        for (const y of g.members.filter((o) => o !== x)) {
          const yId = located.get(y.m)!.id!;
          const theirs = states.get(y.m)!.get(g.folder)!;
          // A device the folder is not shared with has no entry: the two are not one copy.
          if (!st.remote.has(yId)) continue;
          if (st.remote.get(yId)! < theirs.sequence) {
            why = `${x.m.label} has not yet what ${y.m.label} announced`;
            break;
          }
        }
        if (why) break;
        if (st.needTotal > 0) {
          if (st.need === null) {
            why = `${x.m.label} needs ${st.needTotal} file(s) of ${g.folder} and did not say which`;
            break;
          }
          const under = st.need.filter((n) => x.rel === '' || n === x.rel || n.startsWith(`${x.rel}/`));
          if (under.length) {
            why = `${under.length} file(s) on the way to ${x.m.label}, ${under[0]} among them`;
            break;
          }
          if (st.need.length < st.needTotal && st.needTotal > NEED_CAP) {
            why = `${x.m.label} needs ${st.needTotal} file(s) of ${g.folder}, more than vdx reads`;
            break;
          }
        }
      }
    }
    if (!why) {
      streak++;
      if (streak >= STREAK) {
        if (waited) deps.log(`✓ Syncthing on ${labels}: ${what} — one version on each (${minutes(now() - start)})`);
        return { ok: true, waited };
      }
    } else streak = 0;
    const elapsed = now() - start;
    if (why && now() - scanned >= limit) return { ok: false, why: `${why} — after ${minutes(elapsed)}` };
    if (why && (!waited || elapsed - said >= SAY_EVERY_MS)) {
      deps.log(`… Syncthing on ${labels}: ${what} — ${why}; waiting (${minutes(elapsed)})`);
      said = elapsed;
      waited = true;
    }
    deps.sleep(POLL_MS);
  }
}
