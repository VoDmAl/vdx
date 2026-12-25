import * as fs from 'node:fs';
import * as path from 'node:path';
import { expandHome, hostLabel, shellQuote } from './ai.ts';
import { FIND_CAUGHT_UP, loadProfile } from './move.ts';
import {
  EXIT_FAILED,
  EXIT_MOVED,
  EXIT_REFUSED,
  EXIT_USAGE,
  type MoveDeps,
  realish,
  tilde,
  within,
} from './move-steps.ts';
import { at, errorMessage, list, str } from './narrow.ts';
import { badGroup, CLONING, linkLeadsTo, originOf, placeFor, type Remote, remotes, scanShelf } from './shelf.ts';

/**
 * `vdx clone <url>` — a new clone straight onto its place on the shelf, `<shelf>/<host>/<path from the remote>`, or
 * onto the desk with its link on the shelf (clone-onto-shelf DL #3). A clone of the same remote that is there already
 * is named, and no second one is made, whatever form the address has.
 *
 * git clones into a folder beside the shelf, out of Syncthing, and the whole clone is renamed into its place: one that
 * broke off leaves nothing under the real name, and the other machines never see half of it.
 */

export interface CloneDeps extends MoveDeps {
  /** git with this argv, its progress and its questions on the person's terminal. Returns the exit status. */
  git: (args: string[]) => number;
}

export interface CloneInput {
  url: string;
  /** Onto the desk, for work: `<desk>/[<group>/]<repo>`, a link at its place on the shelf. */
  take: boolean;
  /** The group on the desk it is taken into. */
  group?: string;
  /** The clone stays on the shelf, and this group on the desk gets a link to it. */
  link?: string;
  dryRun: boolean;
}

/** `scheme://host/…` or `[user@]host:…` that git reaches over a network: neither a path on this machine nor `owner/repo`. */
export function isRemoteUrl(url: string): boolean {
  if (/^file:/i.test(url)) return false;
  return /^[a-z][a-z0-9+.-]*:\/\/[^/]/i.test(url) || /^[^/:\s-][^/:\s]*:(?!\/\/)./.test(url);
}

/** The address as a place on the shelf; null — it names none, or one outside the shelf. */
function remoteOf(url: string, deps: MoveDeps): Remote | null {
  const remote = isRemoteUrl(url) ? remotes(deps)(url) : null;
  if (!remote || /^[.-]/.test(remote.host)) return null;
  return remote.path.split('/').some((p) => p === '.' || p === '..') ? null : remote;
}

function lstat(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

/** Clones of the remote on the shelf and on the desk, by their real folders. */
function clonesOf(remote: Remote, roots: string[], deps: MoveDeps): string[] {
  const keyOf = remotes(deps);
  const found = new Set<string>();
  for (const root of roots) {
    const scan = scanShelf(root, keyOf);
    for (const c of scan.clones) if (c.key === remote.key) found.add(c.path);
    for (const l of scan.links) {
      const to = linkLeadsTo(l);
      const url = found.has(to) ? null : originOf(to);
      if (url && keyOf(url)?.key === remote.key) found.add(to);
    }
  }
  return [...found];
}

/** "master at 9f4b170 of 2020-01-31, 3175 uncommitted": what one would read in a clone that was there before. */
function stateOf(clone: string, deps: MoveDeps): string {
  const ran = deps.sh(
    `cd ${shellQuote(clone)} && export GIT_OPTIONAL_LOCKS=0 && { git symbolic-ref -q --short HEAD || echo 'a detached HEAD'; } && { git log -1 --format='%h of %cs' 2>/dev/null || echo 'no commit'; } && git status --porcelain | wc -l`,
  );
  const [branch, commit, dirty] = ran?.stdout.split('\n').map((l) => l.trim()) ?? [];
  if (!branch || !commit) return 'git cannot read it';
  return `${branch} at ${commit}${Number(dirty) ? `, ${dirty} uncommitted` : ''}`;
}

/** What Syncthing here says of paths about to be written: on their way here already, or why it cannot tell. */
function syncthingOn(paths: string[], deps: MoveDeps): { path: string; verdict: string; why: string }[] {
  const ran = deps.sh(`${FIND_CAUGHT_UP}; [ -x "$c" ] && "$c" --json ${paths.map(shellQuote).join(' ')}`);
  let data: unknown;
  try {
    data = JSON.parse(ran?.stdout ?? '');
  } catch {
    return [];
  }
  return list(at(data, 'paths')).map((p, i) => ({
    path: paths[i] ?? '',
    verdict: str(at(p, 'verdict')) ?? '',
    why: str(at(p, 'detail')) ?? '',
  }));
}

/** A folder between the shelf and the place that is a clone or a link: what goes under it would lie inside a project. */
function insideOf(place: string, shelf: string): string | null {
  for (let dir = path.dirname(place); within(dir, shelf) && dir !== shelf; dir = path.dirname(dir)) {
    if (lstat(dir)?.isSymbolicLink() || lstat(path.join(dir, '.git'))) return dir;
  }
  return null;
}

/**
 * Where git clones before the rename: beside the root, on its volume — out of its Syncthing folder; a root that is a
 * volume's top, or whose parent is not ours to write, has it inside.
 */
function cloningIn(root: string, env: NodeJS.ProcessEnv): string {
  const name = `${CLONING}${hostLabel(env)}-`;
  let base = root;
  const beside = path.dirname(root);
  try {
    fs.accessSync(beside, fs.constants.W_OK);
    if (fs.statSync(beside).dev === fs.statSync(root).dev) base = beside;
  } catch {
    // inside, then
  }
  // What a clone killed with no time to clean up left here, on this machine.
  for (const left of fs.readdirSync(base).filter((n) => n.startsWith(name))) {
    const pid = Number(left.slice(name.length));
    if (Number.isInteger(pid) && pid > 0 && !alive(pid))
      fs.rmSync(path.join(base, left), { recursive: true, force: true });
  }
  return path.join(base, `${name}${process.pid}`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return at(e, 'code') === 'EPERM';
  }
}

/** A relative link, as `vdx take` makes them: the same on every machine that has the desk and the shelf side by side. */
function makeLink(link: string, to: string): void {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(path.relative(path.dirname(link), to), link);
}

/** The exit code, and the clone's folder when there is one: the new clone, or the one that was there. */
export function runClone(input: CloneInput, deps: CloneDeps): { code: number; path?: string } {
  const { log, home } = deps;
  const refuse = (code: number, why: string) => {
    log(`vdx clone: ${why}`);
    log('nothing cloned');
    return { code };
  };
  const environment = loadProfile('clone', deps);
  if (!environment) return { code: EXIT_USAGE };
  const real = (p: string | undefined) => (p ? realish(expandHome(p, home)) : null);
  const shelf = real(environment.move?.shelf);
  const desk = real(environment.move?.desk);
  if (!shelf) return refuse(EXIT_USAGE, 'the profile names no shelf (move.shelf) — where every clone lives');
  const toDesk = input.take || input.group !== undefined;
  if (toDesk && input.link !== undefined)
    return refuse(
      EXIT_USAGE,
      '--link leaves the clone on the shelf, --take and --in put it onto the desk — one of them',
    );
  if ((toDesk || input.link !== undefined) && !desk) return refuse(EXIT_USAGE, 'the profile names no desk (move.desk)');
  for (const g of [input.group, input.link])
    if (g !== undefined && badGroup(g))
      return refuse(EXIT_USAGE, `a group on the desk (GA, SPACE/limex) — not ${JSON.stringify(g)}`);
  const remote = remoteOf(input.url, deps);
  if (!remote)
    return refuse(
      EXIT_USAGE,
      'not an address of a repository on a server (git@host:group/repo.git, https://host/group/repo)',
    );
  // Not made here: a shelf that is missing is a volume that is not mounted.
  for (const root of [shelf, ...(desk && (toDesk || input.link !== undefined) ? [desk] : [])])
    if (!fs.existsSync(root)) return refuse(EXIT_REFUSED, `${tilde(root, home)} is not here — is its volume mounted?`);

  const name = `${remote.host}/${remote.path}`;
  const place = placeFor(shelf, remote);
  const repo = path.basename(place);
  const groupLink = input.link === undefined ? null : path.join(desk!, input.link, repo);
  /** The link in the group: made, there already, or why not. */
  const linkInGroup = (to: string): boolean => {
    if (!groupLink) return true;
    const said = `${tilde(groupLink, home)} → ${path.relative(path.dirname(groupLink), to)}`;
    if (lstat(groupLink)?.isSymbolicLink() && realish(groupLink) === to) {
      log(`  link ${said} is there already`);
      return true;
    }
    if (lstat(groupLink)) {
      log(`  ✗ ${tilde(groupLink, home)} is taken — no link made`);
      return false;
    }
    if (input.dryRun) {
      log(`  link ${said}`);
      return true;
    }
    try {
      makeLink(groupLink, to);
    } catch (e) {
      log(`  ✗ link ${said}: ${errorMessage(e)}`);
      return false;
    }
    log(`  ✓ link ${said}`);
    return true;
  };

  const there = clonesOf(remote, [shelf, ...(desk && fs.existsSync(desk) ? [desk] : [])], deps);
  if (there.length) {
    const first = there.includes(place) ? place : there[0]!;
    log(`${name} is cloned already, not cloned again: ${tilde(first, home)} — ${stateOf(first, deps)}`);
    for (const other of there.filter((p) => p !== first))
      log(`  one more clone of it: ${tilde(other, home)} — ${stateOf(other, deps)}`);
    const onDesk = !!desk && within(first, desk);
    if (toDesk && !onDesk) {
      const into = input.group === undefined ? '' : ` --in ${shellQuote(input.group)}`;
      log(`  it is on the shelf; onto the desk: vdx take ${shellQuote(tilde(first, home))}${into}`);
      return { code: EXIT_REFUSED, path: first };
    }
    return { code: linkInGroup(first) ? EXIT_MOVED : EXIT_FAILED, path: first };
  }

  const inside = insideOf(place, shelf);
  if (inside)
    return refuse(EXIT_REFUSED, `${tilde(place, home)} would lie inside ${tilde(inside, home)}, a clone or a link`);
  const dest = toDesk ? path.join(desk!, input.group ?? '', repo) : place;
  for (const p of new Set([place, dest, ...(groupLink ? [groupLink] : [])]))
    if (lstat(p)) {
      const url = originOf(p);
      return refuse(EXIT_REFUSED, `${tilde(p, home)} is taken${url ? ' by a clone of another repository' : ''}`);
    }
  for (const s of syncthingOn([...new Set([place, dest])], deps)) {
    if (s.verdict === 'incoming')
      return refuse(
        EXIT_REFUSED,
        `Syncthing is bringing something to ${tilde(s.path, home)} (${s.why}) — look again once it is here`,
      );
    if (s.verdict === 'unknown')
      log(
        `note: Syncthing cannot tell about ${tilde(s.path, home)} (${s.why}) — a clone made on another machine may not be seen here`,
      );
  }

  const shelfLink = toDesk ? `${tilde(place, home)} → ${path.relative(path.dirname(place), dest)}` : null;
  log(`${name} → ${tilde(dest, home)}`);
  if (input.dryRun) {
    if (shelfLink) log(`  link ${shelfLink}`);
    linkInGroup(dest);
    log('dry run: nothing cloned');
    return { code: EXIT_MOVED };
  }

  let cloning: string | null = null;
  try {
    cloning = cloningIn(toDesk ? desk! : shelf, deps.env);
    fs.mkdirSync(cloning);
    const whole = path.join(cloning, repo);
    const status = deps.git(['clone', '--', input.url, whole]);
    if (status !== 0) {
      log(`✗ git clone ended with ${status} — nothing is left of it`);
      return { code: EXIT_FAILED };
    }
    // Another clone may have come there meanwhile; a rename onto an empty folder would take its place.
    if (lstat(dest)) {
      log(`✗ ${tilde(dest, home)} was taken while git cloned — nothing is left of this clone`);
      return { code: EXIT_FAILED };
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(whole, dest);
  } catch (e) {
    log(`✗ ${errorMessage(e)} — nothing is left of this clone`);
    return { code: EXIT_FAILED };
  } finally {
    if (cloning) fs.rmSync(cloning, { recursive: true, force: true });
  }
  log(`✓ ${tilde(dest, home)} — ${stateOf(dest, deps)}`);
  if (shelfLink) {
    try {
      makeLink(place, dest);
      log(`  ✓ link ${shelfLink}`);
    } catch (e) {
      log(`  ✗ link ${shelfLink}: ${errorMessage(e)} — vdx take ${shellQuote(tilde(dest, home))} makes it`);
      return { code: EXIT_FAILED, path: dest };
    }
  }
  return { code: linkInGroup(dest) ? EXIT_MOVED : EXIT_FAILED, path: dest };
}
