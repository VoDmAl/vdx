import * as fs from 'node:fs';
import * as path from 'node:path';
import { type Environment, shellQuote } from './ai.ts';
import { remoteParts } from './author.ts';
import {
  dropSet,
  hasShelveSets,
  keepOwn,
  keepSecondCheckout,
  keepSecondClone,
  otherSets,
  type Own,
  OWN_SUFFIX,
  ownOf,
  restoreOwn,
  stashAside,
  unknownGitEntries,
} from './own.ts';
import {
  carried,
  carryOut,
  EXIT_FAILED,
  EXIT_MOVED,
  EXIT_USAGE,
  expandHome,
  loadProfile,
  type MoveDeps,
  type Planned,
  profileMachines,
  projectRootOf,
  realish,
  settleDepsOf,
  type ShelfSteps,
  tilde,
  within,
  worktreeMain,
} from './move.ts';
import { settle, type Spot } from './settle.ts';

/**
 * `vdx take` and `vdx shelve` — a project from the shelf (every clone, by `<host>/<path from the remote>`) onto
 * the desk (projects at work, by name and the owner's groups) and back, on the mechanics of `vdx move`
 * (claude-memory-in-project DL #26–#28; nas-info `desk-and-shelf-take-shelve`).
 *
 * `take` leaves a relative link on the shelf at the project's place, so the shelf knows every project of the
 * desk that has a remote: where the project came from on the shelf, else at the second clone of its remote
 * (which goes, when nothing in it is its own), else at `<host>/<path from the remote>`. `shelve` puts the
 * project where the link to it is, else at `<host>/<path from the remote>`.
 */

/** How deep the shelf is walked for clones and links: host, groups, repo; clones are not walked into. */
const MAX_DEPTH = 6;

interface Remote {
  host: string;
  /** The path on the host, without `.git`. */
  path: string;
  /** host/path in lower case: two remotes of one repo compare equal. */
  key: string;
}

interface ShelfScan {
  clones: { path: string; key: string | null }[];
  links: { path: string; target: string }[];
}

/** The desk and the shelf from the profile (`move.desk`, `move.shelf`), or null after the reason is said. */
function deskAndShelf(verb: string, environment: Environment, deps: MoveDeps): { desk: string; shelf: string } | null {
  const desk = environment.move?.desk;
  const shelf = environment.move?.shelf;
  if (!desk || !shelf) {
    deps.log(
      `vdx ${verb}: the profile names no ${!desk ? 'desk (move.desk)' : 'shelf (move.shelf)'} — where projects at work and every clone live`,
    );
    return null;
  }
  return { desk: realish(expandHome(desk, deps.home)), shelf: realish(expandHome(shelf, deps.home)) };
}

/**
 * Remotes as `<host>/<path>`. A host without a dot is an ssh alias (`stash`, `github`): its HostName from
 * `ssh -G`. A dotted host stays as it is — the ssh config may point it at an address, not a name.
 */
function remotes(deps: MoveDeps): (url: string) => Remote | null {
  const hosts = new Map<string, string>();
  const real = (host: string): string => {
    if (host.includes('.')) return host;
    if (!hosts.has(host)) {
      const ran = deps.sh(`ssh -G ${shellQuote(host)} 2>/dev/null | sed -n 's/^hostname //p' | head -n 1`);
      hosts.set(host, ran?.stdout.trim() || host);
    }
    return hosts.get(host)!;
  };
  return (url) => {
    const parts = remoteParts(url.trim());
    const repoPath = parts.path.replace(/^\/+/, '');
    if (!parts.host || !repoPath) return null;
    const host = /^https?:\/\//i.test(url.trim()) ? parts.host : real(parts.host);
    return { host, path: repoPath, key: `${host}/${repoPath}`.toLowerCase() };
  };
}

/** `remote.origin.url` from a repository's `.git/config`; null — none, or `.git` is not a folder. */
function originOf(repo: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(repo, '.git', 'config'), 'utf8');
  } catch {
    return null;
  }
  let inOrigin = false;
  for (const line of text.split('\n')) {
    const section = /^\s*\[(.+)\]\s*$/.exec(line);
    if (section) {
      inOrigin = /^remote\s+"origin"$/.test(section[1]!.trim());
      continue;
    }
    const url = inOrigin ? /^\s*url\s*=\s*(.+?)\s*$/.exec(line) : null;
    if (url) return url[1]!;
  }
  return null;
}

/** The project's origin, as git reads it (a worktree's too). */
function projectOrigin(root: string, deps: MoveDeps): string | null {
  const ran = deps.sh(`git -C ${shellQuote(root)} config --get remote.origin.url 2>/dev/null`);
  return ran && ran.status === 0 && ran.stdout.trim() ? ran.stdout.trim() : null;
}

/** The shelf's clones (with their origin) and links; a clone is not walked into, nor what keeps a project's own. */
function scanShelf(shelf: string, keyOf: (url: string) => Remote | null): ShelfScan {
  const out: ShelfScan = { clones: [], links: [] };
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === '.git' || e.name.startsWith('.st') || e.name.endsWith(OWN_SUFFIX)) continue;
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        try {
          out.links.push({ path: p, target: fs.readlinkSync(p) });
        } catch {
          // gone while walked
        }
        continue;
      }
      if (!e.isDirectory()) continue;
      if (fs.existsSync(path.join(p, '.git'))) {
        const url = originOf(p);
        out.clones.push({ path: p, key: url ? (keyOf(url)?.key ?? null) : null });
        continue;
      }
      if (depth < MAX_DEPTH) walk(p, depth + 1);
    }
  };
  walk(shelf, 1);
  return out;
}

/** `<shelf>/<host>/<path>`, each part spelled as a folder already there spells it (the volume may ignore case). */
function placeFor(shelf: string, remote: Remote): string {
  let at = shelf;
  for (const part of [remote.host, ...remote.path.split('/').filter(Boolean)]) {
    let name = part;
    try {
      name = fs.readdirSync(at).find((n) => n.toLowerCase() === part.toLowerCase()) ?? part;
    } catch {
      // not there yet
    }
    at = path.join(at, name);
  }
  return at;
}

/** Where a link leads, its existing part resolved through links. */
function linkLeadsTo(link: { path: string; target: string }): string {
  return realish(path.resolve(path.dirname(link.path), link.target));
}

/** "2 commits not on the server, 3 uncommitted, 1 stash" — what blocks replacing a clone; [] — nothing. */
function workOf(own: Own): string[] {
  const out: string[] = [];
  if (own.commits === null) out.push('git cannot tell which commits the server has');
  else if (own.commits) out.push(`${own.commits} commit(s) on no remote branch it knows`);
  if (own.uncommitted) out.push(`${own.uncommitted} uncommitted`);
  if (own.stashes) out.push(`${own.stashes} stash(es)`);
  return out;
}

/** A step's lines, under the project in the output; whether it went through. */
function said(result: { ok: boolean; lines: string[] }, deps: MoveDeps): boolean {
  for (const l of result.lines) deps.log(`  ${l}`);
  return result.ok;
}

function named(list: string[], max = 4): string {
  return list.length <= max ? list.join(', ') : `${list.slice(0, max).join(', ')} and ${list.length - max} more`;
}

/**
 * Before the pause: a second clone's ignored files, and what lies at the top of its `.git` that git does not know,
 * beside it; the undo removes them if the take does not happen.
 */
function keepBeside(clone: string, own: Own, extras: string[], deps: MoveDeps): (() => void) | null {
  const kept = keepSecondClone(clone, own, extras, deps.today, deps);
  if ('error' in kept) {
    deps.log(`✗ ${path.basename(clone)}: its files did not go beside it — ${kept.error}`);
    return null;
  }
  deps.log(
    `✓ ${path.basename(clone)}: ${named([...own.carried, ...extras.map((e) => `.git/${e}`)])} → ${tilde(kept.set, deps.home)}/`,
  );
  return () => dropSet(kept.set);
}

/** A ref of the second clone the project lacks: its sha, its name (`refs/remotes/origin/legacy`). */
interface Ref {
  sha: string;
  ref: string;
}

const SECOND_CLONE_REFS = 'refs/vdx-second-clone';

/**
 * The second clone's refs the project lacks, in every namespace (claude-memory-in-project DL #30, #32): a ref to a
 * commit no ref of the project reaches; a tag, or a ref to anything but a commit, the project does not have as it is.
 * Not `refs/stash` (a clone with stash entries is its own, never replaced) nor a remote's `HEAD`
 * (`refs/remotes/<remote>/HEAD`); a `HEAD` in any other namespace goes, as `refs/shelf/was/<date>/HEAD` (infra-hq
 * `take-skips-any-head-ref`, Sidetrack #17). null — git could not tell.
 * `finamtrade-modules` lost 14 server branches, a tag and its master with the clone, `ktalk-summary` its
 * `refs/shelf/was/*`.
 */
function missingRefs(clone: string, project: string, deps: MoveDeps): Ref[] | null {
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
 * (and `<name>/` below it, when given), each read back. Returns the undo (the refs go), or null after the reason is
 * said.
 */
function keepRefs(clone: string, project: string, missing: Ref[], deps: MoveDeps, name?: string): (() => void) | null {
  const base = `${SECOND_CLONE_REFS}/${deps.today}${name ? `/${name}` : ''}`;
  const into = (r: Ref) => `${base}/${r.ref.slice('refs/'.length)}`;
  const git = (args: string[]) => deps.sh(`git -C ${shellQuote(project)} ${args.map(shellQuote).join(' ')} 2>&1`);
  const undo = () => {
    for (const r of missing) git(['update-ref', '-d', into(r)]);
  };
  const fetched = git([
    'fetch',
    '-q',
    '--no-tags',
    '--no-write-fetch-head',
    clone,
    ...missing.map((r) => `+${r.ref}:${into(r)}`),
  ]);
  const wrong = missing.filter((r) => git(['rev-parse', '-q', '--verify', into(r)])?.stdout.trim() !== r.sha);
  if (!fetched || fetched.status !== 0 || wrong.length) {
    undo();
    const why = fetched && fetched.status !== 0 ? fetched.stdout.trim().split('\n').pop() : '';
    deps.log(
      `✗ ${path.basename(clone)}: its refs did not go into ${path.basename(project)}${why ? ` — ${why}` : ''}; nothing moves`,
    );
    return null;
  }
  deps.log(`✓ ${path.basename(clone)}: ${missing.length} ref(s) → ${path.basename(project)} under ${base}/`);
  return undo;
}

/** The link `vdx take` leaves on the shelf for a project going to `to`, or null with the reason in `notes`. */
function takeLink(
  root: string,
  to: string,
  remote: Remote,
  places: { desk: string; shelf: string },
  scan: ShelfScan,
  deps: MoveDeps,
  planned: Planned,
): ShelfSteps | null {
  const { home } = deps;
  const notes = planned.notes!;
  const { desk, shelf } = places;
  const target = (at: string) => path.relative(path.dirname(at), to);
  const base = { root: shelf, replaceLinksInto: desk };
  // From the shelf: the link takes the project's own place.
  if (within(root, shelf)) return { ...base, link: { path: root, target: target(root) } };
  // Its link already: it follows the project.
  const ours = scan.links.filter((l) => linkLeadsTo(l) === root);
  if (ours.length > 1) {
    notes.push(`links to it on the shelf: ${named(ours.map((l) => tilde(l.path, home)))} — keep one; no link made`);
    return null;
  }
  if (ours.length === 1) return { ...base, link: { path: ours[0]!.path, target: target(ours[0]!.path) } };
  const same = scan.clones.filter((c) => c.key === remote.key);
  if (same.length > 1) {
    notes.push(`clones of its origin on the shelf: ${named(same.map((c) => tilde(c.path, home)))} — no link made`);
    return null;
  }
  if (same.length === 1) {
    const clone = same[0]!.path;
    const own = ownOf(clone, deps);
    const work = workOf(own);
    if (work.length) {
      notes.push(`second clone ${tilde(clone, home)}: ${work.join(', ')} — its own, left as it is; no link made`);
      return null;
    }
    const missing = missingRefs(clone, root, deps);
    if (!missing) {
      notes.push(
        `second clone ${tilde(clone, home)}: git cannot tell which of its refs the project has — left as it is; no link made`,
      );
      return null;
    }
    const extras = unknownGitEntries(clone);
    const beside = `${path.basename(clone)}${OWN_SUFFIX}/${deps.today} second clone/`;
    notes.push(
      `second clone ${tilde(clone, home)}: nothing of its own — the link takes its place${
        missing.length
          ? `; refs the project lacks go into it first, under ${SECOND_CLONE_REFS}/${deps.today}/: ${named(
              missing.map((r) => r.ref.slice('refs/'.length)),
            )}`
          : ''
      }${
        own.carried.length
          ? `; files git ignores, which Syncthing carries, go beside it into ${beside}: ${named(own.carried)}`
          : ''
      }${
        extras.length
          ? `; what lies in its .git and is not git's own goes beside it into ${beside}git/: ${named(extras)}`
          : ''
      }${own.skipped.length ? `; gone with it, as Syncthing does not carry them: ${named(own.skipped)}` : ''}`,
    );
    if (own.carried.length || extras.length) planned.prepareWrites = [`${clone}${OWN_SUFFIX}`];
    if (missing.length || own.carried.length || extras.length)
      planned.prepare = () => {
        const undoRefs = missing.length ? keepRefs(clone, root, missing, deps) : () => {};
        if (!undoRefs) return null;
        if (!own.carried.length && !extras.length) return undoRefs;
        const undoFiles = keepBeside(clone, own, extras, deps);
        if (!undoFiles) {
          undoRefs();
          return null;
        }
        return () => {
          undoFiles();
          undoRefs();
        };
      };
    return { ...base, link: { path: clone, target: target(clone) }, dropClone: true };
  }
  const place = placeFor(shelf, remote);
  let taken: fs.Stats | null = null;
  try {
    taken = fs.lstatSync(place);
  } catch {
    // free
  }
  if (taken) {
    const what = taken.isSymbolicLink()
      ? `a link to ${fs.readlinkSync(place)}`
      : fs.existsSync(path.join(place, '.git'))
        ? `a clone of ${originOf(place) ?? 'no origin'}`
        : 'not a clone';
    notes.push(`${tilde(place, home)} on the shelf is ${what} — no link made`);
    return null;
  }
  return { ...base, link: { path: place, target: target(place) } };
}

/**
 * `vdx move` of a project of the desk: its link on the shelf would go on leading to the old place — said in the
 * plan, with the command that moves the project and its link together.
 */
export function deskLinkNotes(root: string, environment: Environment, deps: MoveDeps): string[] {
  const { home } = deps;
  const desk = environment.move?.desk;
  const shelf = environment.move?.shelf;
  if (!desk || !shelf || !within(root, realish(expandHome(desk, home)))) return [];
  const at = realish(expandHome(shelf, home));
  if (!fs.existsSync(at)) return [];
  return scanShelf(at, () => null)
    .links.filter((l) => linkLeadsTo(l) === root)
    .map(
      (l) =>
        `shelf: the link ${tilde(l.path, home)} leads here and would lead to the old place — vdx take ${shellQuote(tilde(root, home))} --in <group> moves it with the link`,
    );
}

function badGroup(group: string): boolean {
  return group.trim() === '' || path.isAbsolute(group) || group.split('/').includes('..');
}

export function runTake(input: { sources: string[]; group?: string; dryRun: boolean }, deps: MoveDeps): number {
  const { log, home } = deps;
  const environment = loadProfile('take', deps);
  if (!environment) return EXIT_USAGE;
  const places = deskAndShelf('take', environment, deps);
  if (!places) return EXIT_USAGE;
  if (input.group !== undefined && badGroup(input.group)) {
    log(`vdx take: --in names a group on the desk (GA, SPACE/limex) — not ${JSON.stringify(input.group)}`);
    return EXIT_USAGE;
  }
  const folder = input.group === undefined ? places.desk : path.join(places.desk, input.group);
  const keyOf = remotes(deps);
  let scan: ShelfScan | null = null;
  const moves: Planned[] = [];
  const refusals: string[] = [];
  for (const src of input.sources) {
    const found = projectRootOf(src, deps);
    if ('refusal' in found) {
      refusals.push(found.refusal);
      continue;
    }
    const { root } = found;
    const to = path.join(folder, path.basename(root));
    if (to !== root && within(folder, root)) {
      refusals.push(`${tilde(folder, home)} lies inside ${tilde(root, home)}`);
      continue;
    }
    if (moves.some((m) => m.from === root || m.to === to)) {
      refusals.push(`${tilde(root, home)}: named twice, or another project has its name`);
      continue;
    }
    const notes: string[] = [];
    const planned: Planned = {
      name: path.basename(root),
      from: root,
      to,
      notes,
      ...(to === root ? { stay: true } : {}),
    };
    // A worktree: the shelf's link at its repository's place is its main project's (infra-hq
    // `take-worktrees-one-shelf-link`, Sidetrack #16).
    const main = worktreeMain(root);
    const url = main ? null : projectOrigin(root, deps);
    const remote = url ? keyOf(url) : null;
    if (main)
      notes.push(`a worktree of ${tilde(main, home)} — the link on the shelf is the main project's; none for it`);
    else if (!url) notes.push('no origin — it lives on the desk only, the shelf gets no link');
    else if (!remote) notes.push(`origin ${url} names no host and path — no link on the shelf`);
    else if (!fs.existsSync(places.shelf)) notes.push(`the shelf ${tilde(places.shelf, home)} is not here — no link`);
    else {
      scan ??= scanShelf(places.shelf, keyOf);
      const steps = takeLink(root, to, remote, places, scan, deps, planned);
      if (steps) planned.shelf = steps;
    }
    // What vdx shelve kept beside the project's place on the shelf comes back: taken from the shelf, after the move;
    // on the desk already, when its take could not bring it back (Syncthing had not settled, DL #31).
    const place = within(root, places.shelf) ? root : planned.shelf?.link?.path;
    if (place && hasShelveSets(place)) {
      notes.push(
        `its own, kept beside it by vdx shelve in ${path.basename(place)}${OWN_SUFFIX}/, comes back ${planned.stay ? 'into it' : 'after the move'}, once Syncthing has settled`,
      );
      planned.finish = () => said(restoreOwn(to, place, deps), deps);
      planned.finishWrites = [`${place}${OWN_SUFFIX}`];
      planned.finishLater = `its own stays beside it in ${tilde(place, home)}${OWN_SUFFIX}/ for now — once Syncthing has settled: vdx take ${shellQuote(tilde(to, home))}`;
    }
    if (within(root, places.shelf)) {
      const others = otherSets(root);
      if (others.length)
        notes.push(
          `beside it, and not brought back: ${named(others.map((o) => path.basename(o)))} in ${path.basename(root)}${OWN_SUFFIX}/`,
        );
    }
    if (planned.stay && !planned.shelf && !planned.finish) {
      log(`${planned.name}: on the desk already, in ${tilde(folder, home)}/ — ${notes.join('; ') || 'nothing to do'}`);
      continue;
    }
    moves.push(planned);
  }
  if (refusals.length) {
    for (const r of refusals) log(`vdx take: ${r}`);
    log('nothing moved');
    return EXIT_USAGE;
  }
  if (!moves.length) return 0;
  return carryOut({ verb: 'take', moves, environment, dryRun: input.dryRun, into: `${tilde(folder, home)}/` }, deps);
}

export function runShelve(input: { sources: string[]; dryRun: boolean }, deps: MoveDeps): number {
  const { log, home } = deps;
  const environment = loadProfile('shelve', deps);
  if (!environment) return EXIT_USAGE;
  const places = deskAndShelf('shelve', environment, deps);
  if (!places) return EXIT_USAGE;
  const { shelf } = places;
  const keyOf = remotes(deps);
  let scan: ShelfScan | null = null;
  const moves: Planned[] = [];
  // Clones on the shelf with their own inside — a shelve that stopped half-way, work done on the shelf: their own
  // goes beside them, as after a move; nothing moves (shelve-own-nested-entries, DL #29).
  const inPlace: { root: string; line: string }[] = [];
  const refusals: string[] = [];
  for (const src of input.sources) {
    const found = projectRootOf(src, deps);
    if ('refusal' in found) {
      refusals.push(found.refusal);
      continue;
    }
    const { root } = found;
    if (within(root, shelf)) {
      const mine = mineOf(ownOf(root, deps));
      if (!mine.length) log(`${tilde(root, home)} is on the shelf already, nothing of its own — nothing to do`);
      else if (!inPlace.some((p) => p.root === root))
        inPlace.push({
          root,
          line: `${tilde(root, home)} is on the shelf already — ⚠ its own: ${mine.join(', ')} — beside it in ${path.basename(root)}${OWN_SUFFIX}/${deps.today} shelve/; the clone goes onto the server branch; nothing moves`,
        });
      continue;
    }
    // A worktree on the shelf would hold its repository's place as if it were a clone.
    const main = worktreeMain(root);
    if (main) {
      refusals.push(
        `${tilde(root, home)}: a worktree of ${tilde(main, home)} — the shelf keeps clones, not worktrees; once its work is committed: git -C ${shellQuote(tilde(main, home))} worktree remove ${shellQuote(tilde(root, home))}`,
      );
      continue;
    }
    const url = projectOrigin(root, deps);
    const remote = url ? keyOf(url) : null;
    if (!url || !remote) {
      refusals.push(
        `${tilde(root, home)}: ${url ? `origin ${url} names no host and path` : 'no origin'} — the shelf keeps clones by their remote; a project without one lives on the desk`,
      );
      continue;
    }
    if (!fs.existsSync(shelf)) {
      refusals.push(`the shelf ${tilde(shelf, home)} is not here`);
      continue;
    }
    scan ??= scanShelf(shelf, keyOf);
    const ours = scan.links.filter((l) => linkLeadsTo(l) === root);
    if (ours.length > 1) {
      refusals.push(
        `${tilde(root, home)}: links to it on the shelf — ${named(ours.map((l) => tilde(l.path, home)))}; keep one`,
      );
      continue;
    }
    const steps: ShelfSteps = { root: shelf };
    let to: string;
    if (ours.length === 1) {
      to = ours[0]!.path;
      steps.unlink = { path: to, target: ours[0]!.target };
    } else {
      to = placeFor(shelf, remote);
      // A clone of it holds the place: this is a second checkout of that repository (DL #33).
      if (scan.clones.some((c) => c.path === to && c.key === remote.key)) {
        const planned = secondCheckout(root, to, deps);
        if (typeof planned === 'string') refusals.push(planned);
        else if (moves.some((m) => m.from === root)) refusals.push(`${tilde(root, home)}: named twice`);
        else moves.push(planned);
        continue;
      }
      if (fs.existsSync(to) || scan.links.some((l) => l.path === to)) {
        refusals.push(
          `${tilde(to, home)} on the shelf is taken${fs.existsSync(path.join(to, '.git')) ? ` by a clone of ${originOf(to) ?? 'no origin'}` : ''} — nothing moved`,
        );
        continue;
      }
    }
    if (moves.some((m) => m.from === root || m.to === to)) {
      refusals.push(`${tilde(root, home)}: named twice, or another project has its place`);
      continue;
    }
    const notes: string[] = [];
    const others = scan.clones.filter((c) => c.key === remote.key && c.path !== to);
    if (others.length)
      notes.push(`another clone of its origin on the shelf: ${named(others.map((c) => tilde(c.path, home)))}`);
    const own = ownOf(root, deps);
    const mine = mineOf(own);
    if (!mine.length)
      notes.push(
        `nothing of its own${own.skipped.length ? ` (Syncthing does not carry ${named(own.skipped)})` : ''} — it goes onto the shelf as it is`,
      );
    else
      notes.push(
        `⚠ its own: ${mine.join(', ')} — after the move, once Syncthing has settled, beside it in ${path.basename(to)}${OWN_SUFFIX}/${deps.today} shelve/; the clone goes onto the server branch`,
      );
    moves.push({
      name: path.basename(root),
      from: root,
      to,
      shelf: steps,
      notes,
      // What it holds of its own as read here, where Syncthing's index tells what it ignores (Sidetrack #11).
      ...(mine.length
        ? {
            finish: () => said(keepOwn(to, deps.today, deps, own), deps),
            finishWrites: [`${to}${OWN_SUFFIX}`],
            finishLater: `its own stays inside the clone for now — once Syncthing has settled: vdx shelve ${shellQuote(tilde(to, home))}`,
          }
        : {}),
      fixMemory: false,
    });
  }
  if (refusals.length) {
    for (const r of refusals) log(`vdx shelve: ${r}`);
    log('nothing moved');
    return EXIT_USAGE;
  }
  for (const p of inPlace) log(p.line);
  let code = moves.length
    ? carryOut({ verb: 'shelve', moves, environment, dryRun: input.dryRun, into: `${tilde(shelf, home)}/` }, deps)
    : EXIT_MOVED;
  if (!inPlace.length) return code;
  if (input.dryRun) {
    if (!moves.length) log('dry run: nothing changed');
    return code;
  }
  // The moves were refused (a check, the person's no): the clones on the shelf stay as they are too.
  if (code !== EXIT_MOVED && code !== EXIT_FAILED) return code;
  // One machine's steps in a clone the other machines have too: once Syncthing on them all settled on it (DL #31).
  const machines = profileMachines(environment, deps.env);
  const settling = settleDepsOf(deps);
  const wrote: Spot[] = [];
  for (const p of inPlace) {
    log(`${path.basename(p.root)}:`);
    const settled = settle([{ path: p.root, machines }], tilde(p.root, home), settling);
    if (!settled.ok) {
      log(
        `  ✗ Syncthing has not settled it: ${settled.why} — its own stays inside the clone; later: vdx shelve ${shellQuote(tilde(p.root, home))}`,
      );
      code = EXIT_FAILED;
      continue;
    }
    if (!said(keepOwn(p.root, deps.today, deps), deps)) code = EXIT_FAILED;
    wrote.push({ path: p.root, machines }, { path: `${p.root}${OWN_SUFFIX}`, machines });
  }
  // What keepOwn wrote here, on the other machines before the command ends (Sidetrack #18).
  if (!carried(wrote, settling, deps)) code = EXIT_FAILED;
  return code;
}

/** A name as one component of a ref: what git does not allow in it becomes `-`. */
function refName(name: string): string {
  return (
    name
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/\.{2,}/g, '.')
      .replace(/^[.-]+/, '')
      .replace(/\.lock$/, '-lock')
      .replace(/\.+$/, '') || 'checkout'
  );
}

/**
 * `vdx shelve` of a second checkout whose place on the shelf a clone of the same repository holds (DL #33,
 * infra-hq `shelve-second-clone-place-taken`): before the pause, its uncommitted work and stash entries become refs,
 * every ref of it the clone lacks goes into the clone under `refs/vdx-second-clone/<date>/<name>/`, its ignored files
 * and unknown `.git` entries beside the clone; then the folder goes on every machine that has it. A string — why not.
 */
function secondCheckout(root: string, clone: string, deps: MoveDeps): Planned | string {
  const { home } = deps;
  const where = tilde(root, home);
  let dotGit: fs.Stats | null = null;
  try {
    dotGit = fs.statSync(path.join(root, '.git'));
  } catch {
    // none
  }
  if (!dotGit?.isDirectory())
    return `${where}: its .git is not a folder (a worktree?), and a clone of it holds its place ${tilde(clone, home)} — nothing moved`;
  try {
    if (fs.readdirSync(path.join(root, '.git', 'worktrees')).length)
      return `${where}: it has worktrees, and it would go — git worktree remove them first; nothing moved`;
  } catch {
    // no worktrees
  }
  const own = ownOf(root, deps);
  if (own.commits === null) return `${where}: git cannot tell what of it is its own — nothing moved`;
  const missing = missingRefs(root, clone, deps);
  if (!missing)
    return `${where}: git cannot tell which of its refs the clone ${tilde(clone, home)} has — nothing moved`;
  const extras = unknownGitEntries(root);
  const name = refName(path.basename(root));
  const refs = `${SECOND_CLONE_REFS}/${deps.today}/${name}`;
  const beside = `${path.basename(clone)}${OWN_SUFFIX}/${deps.today} second checkout ${name}/`;
  const work = [
    ...(own.uncommitted ? [`${own.uncommitted} uncommitted (the index too)`] : []),
    ...(own.stashes ? [`${own.stashes} stash(es)`] : []),
  ];
  const kept = [
    missing.length || work.length
      ? `into the clone under ${refs}/: ${named([...missing.map((r) => r.ref.slice('refs/'.length)), ...work])}`
      : '',
    own.carried.length
      ? `files git ignores, which Syncthing carries, beside the clone into ${beside}: ${named(own.carried)}`
      : '',
    extras.length ? `what lies in its .git and is not git's own, into ${beside}git/: ${named(extras)}` : '',
  ].filter(Boolean);
  const notes = [
    `second checkout: a clone of it holds its place ${tilde(clone, home)} on the shelf — it goes on every machine that has it; ${
      kept.length ? `⚠ what the clone lacks goes first — ${kept.join('; ')}` : 'the clone has all of it'
    }${own.skipped.length ? `; gone with it, as Syncthing does not carry them: ${named(own.skipped)}` : ''}`,
  ];
  const prepare = (): (() => void) | null => {
    const label = path.basename(root);
    const aside = stashAside(root, own, deps.today, deps);
    if (!aside) {
      deps.log(`✗ ${label}: git stash could not take its uncommitted work; nothing moves`);
      return null;
    }
    const now = missingRefs(root, clone, deps);
    if (!now) {
      aside.undo();
      deps.log(`✗ ${label}: git cannot tell which of its refs the clone has; nothing moves`);
      return null;
    }
    const undoRefs = now.length ? keepRefs(root, clone, now, deps, name) : () => {};
    if (!undoRefs) {
      aside.undo();
      return null;
    }
    if (!now.length && !own.carried.length && !extras.length)
      return () => {
        undoRefs();
        aside.undo();
      };
    const set = keepSecondCheckout(root, clone, { own, extras, aside, refs, name }, deps.today, deps);
    if ('error' in set) {
      undoRefs();
      aside.undo();
      deps.log(`✗ ${label}: its files did not go beside the clone — ${set.error}; nothing moves`);
      return null;
    }
    deps.log(
      `✓ ${label}: state.json${own.carried.length || extras.length ? ' and its files' : ''} → ${tilde(set.set, home)}/`,
    );
    return () => {
      dropSet(set.set);
      undoRefs();
      aside.undo();
    };
  };
  return {
    name: path.basename(root),
    from: root,
    to: clone,
    drop: true,
    notes,
    prepare,
    // The checkout goes: what it left in the clone and beside it is all there is of it (Sidetrack #18).
    ...(kept.length ? { prepareWrites: [clone, `${clone}${OWN_SUFFIX}`] } : {}),
    fixMemory: false,
  };
}

/** What `vdx shelve` names as the project's own in its plan; [] — nothing goes beside the clone. */
function mineOf(own: Own): string[] {
  return [...workOf(own), ...(own.carried.length ? [`git ignores ${named(own.carried)}`] : [])];
}
