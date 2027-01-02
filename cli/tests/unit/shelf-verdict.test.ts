import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runMove } from '../../src/move.ts';
import { EXIT_FAILED, EXIT_MOVED, EXIT_REFUSED, type MoveDeps } from '../../src/move-steps.ts';
import { runShelve, runTake } from '../../src/shelf.ts';
import {
  allOnServer,
  bin,
  deps,
  desk,
  git,
  here,
  logs,
  m3,
  onShelf,
  pausedLog,
  projDir,
  scansLog,
  secondClone,
  setSync,
  setUp,
  setUpShelf,
  sh,
  tearDown,
  withServer,
  write,
} from './two-machines.ts';

// The owner of the first shelve of a work project, 2026-11-28: «правда по выводу не понять - ок или не ок». The last
// line of `vdx shelve` and `vdx take` says it (claude-memory-in-project Sidetrack #9).
beforeEach(() => {
  setUp();
  setUpShelf();
});
afterEach(tearDown);

const SET = '2026-10-27 shelve';
const SHELVED = '~/Working/repos/example.com/grp/proj';
const shelve = (source = projDir(here), over: Partial<MoveDeps> = {}, dryRun = false) =>
  runShelve({ sources: [source], dryRun }, deps(over));
const take = (source = onShelf(here), over: Partial<MoveDeps> = {}) =>
  runTake({ sources: [source], dryRun: false }, deps(over));
const last = () => logs.at(-1);
const back = () => path.join(desk(here), 'proj');
const inSet = (...p: string[]) => path.join(`${onShelf(here)}.own`, SET, ...p);
const read = (file: string) => fs.readFileSync(file, 'utf8');

describe('the last line of vdx shelve', { timeout: 60_000 }, () => {
  it('nothing of its own: on the shelf, nothing lost', () => {
    allOnServer();
    expect(shelve()).toBe(EXIT_MOVED);
    expect(last()).toBe('✓ proj: on the shelf, nothing lost');
  });

  it('its own beside the clone: nothing lost, and where it is', () => {
    withServer();
    write(path.join(projDir(here), 'draft.txt'), 'mine\n');
    expect(shelve()).toBe(EXIT_MOVED);
    expect(last()).toBe(
      `✓ proj: on the shelf, nothing lost — its own is beside it in proj.own/${SET}/, vdx take brings it back`,
    );
  });

  it('git refuses the server branch: its reason in the ✗ line, and what follows in the last one', () => {
    const branch = withServer();
    write(path.join(projDir(here), 'draft.txt'), 'mine\n');
    const hook = path.join(projDir(here), '.git', 'hooks', 'post-checkout');
    write(hook, '#!/bin/sh\necho "error: Entry \'AGENTS.md\' not uptodate. Cannot merge." >&2\nexit 1\n');
    fs.chmodSync(hook, 0o755);
    expect(shelve()).toBe(EXIT_FAILED);
    const why = "error: Entry 'AGENTS.md' not uptodate. Cannot merge.";
    expect(logs.join('\n')).toContain(`✗ git checkout origin/${branch} failed: ${why} — the clone stays on ${branch}`);
    expect(last()).toBe(
      `⚠ proj: on the shelf, but: the clone is not on origin/${branch} (${why}), and the shelf does not update it until it is (its own is beside it in proj.own/${SET}/, vdx take brings it back)`,
    );
  });

  it('git cannot put the work aside: its reason, and the work still inside the clone', () => {
    withServer();
    write(path.join(projDir(here), 'draft.txt'), 'mine\n');
    write(path.join(projDir(here), '.git', 'index.lock'), '');
    expect(shelve()).toBe(EXIT_FAILED);
    expect(logs.join('\n')).toMatch(
      /✗ git stash could not take the uncommitted work: .*index\.lock.*File exists.* — its own stays inside the clone, as it was/,
    );
    expect(last()).toMatch(
      /^⚠ proj: on the shelf, but: its own is still inside the clone, .*index\.lock.*nothing of it/,
    );
    expect(read(path.join(onShelf(here), 'draft.txt'))).toBe('mine\n');
  });

  it('a file that does not copy beside the clone: the reason of the copy', () => {
    withServer();
    write(path.join(projDir(here), '.gitignore'), '.env\n');
    write(path.join(projDir(here), '.env'), 'SECRET=1\n');
    fs.chmodSync(path.join(projDir(here), '.env'), 0o000);
    expect(shelve()).toBe(EXIT_FAILED);
    expect(logs.join('\n')).toMatch(/✗ \.env did not copy: .*Permission denied/);
    expect(read(path.join(onShelf(here), '.gitignore'))).toBe('.env\n');
  });

  it('no server branch: on the shelf, but with its own inside', () => {
    write(path.join(projDir(here), 'draft.txt'), 'mine\n');
    expect(shelve()).toBe(EXIT_MOVED);
    expect(last()).toMatch(
      /^⚠ proj: on the shelf, but: its own is still inside the clone, no server branch to put it on/,
    );
  });

  it('Syncthing has not settled: its own is inside the clone, with the command that puts it beside later', () => {
    withServer();
    write(path.join(projDir(here), 'draft.txt'), 'mine\n');
    for (const home of [here, m3])
      fs.writeFileSync(path.join(bin(home), 'settle.json'), JSON.stringify({ lagAfterPause: true }));
    expect(shelve(projDir(here), { settleWaitMs: 0 })).toBe(EXIT_FAILED);
    expect(last()).toBe(
      `⚠ proj: on the shelf, but: its own stays inside the clone for now — once Syncthing has settled: vdx shelve '${SHELVED}'`,
    );
  });

  it('the other machine has not got it all: named, and not to be worked on there yet', () => {
    withServer();
    write(path.join(projDir(here), 'draft.txt'), 'mine\n');
    const need = [`example.com/grp/proj.own/${SET}/state.json`];
    fs.writeFileSync(path.join(bin(m3), 'settle.json'), JSON.stringify({ need, needPolls: 1000 }));
    expect(shelve(projDir(here), { settleWaitMs: 0 })).toBe(EXIT_FAILED);
    expect(last()).toMatch(
      /^⚠ proj: on the shelf, but: the other machines do not have all of it yet \(1 file\(s\) on the way to m3, .*\) — no work on it there before they do \(its own is beside it/,
    );
  });

  it('a move.after command that failed is in it', () => {
    allOnServer();
    expect(shelve(projDir(here), { hook: () => 3 })).toBe(EXIT_MOVED);
    expect(last()).toBe(
      '⚠ proj: on the shelf, but: recorder (move.after) failed, exit 3 — what it keeps by the path may still have the old one',
    );
  });

  it('a second checkout: its clone has its work; what went with the folder is named', () => {
    secondClone();
    write(path.join(projDir(here), '.gitignore'), 'node_modules/\n');
    fs.writeFileSync(path.join(bin(here), 'ignored.txt'), 'proj/node_modules\n');
    fs.rmSync(projDir(m3), { recursive: true });
    expect(shelve()).toBe(EXIT_MOVED);
    expect(last()).toBe(
      '✓ proj: its clone on the shelf has all of its work, nothing lost; deleted with the folder, as git ignores it and Syncthing does not carry it: node_modules',
    );
  });

  it('a clone on the shelf already: the same line', () => {
    allOnServer();
    expect(shelve()).toBe(EXIT_MOVED);
    write(path.join(onShelf(here), 'draft.txt'), 'mine\n');
    logs.length = 0;
    expect(shelve(onShelf(here))).toBe(EXIT_MOVED);
    expect(last()).toBe(
      `✓ proj: on the shelf, nothing lost — its own is beside it in proj.own/${SET}/, vdx take brings it back`,
    );
    write(path.join(onShelf(here), 'draft2.txt'), 'mine\n');
    for (const home of [here, m3]) fs.writeFileSync(path.join(bin(home), 'settle.json'), JSON.stringify({ lag: 1000 }));
    expect(shelve(onShelf(here), { settleWaitMs: 0 })).toBe(EXIT_FAILED);
    expect(last()).toMatch(/^⚠ proj: on the shelf, but: its own is still inside the clone, .*has not yet what/);
  });

  // The link's place was asked through the link: the desk's folder answered, and the shelf went on syncing while the
  // project came into it on both machines (Sidetrack #21).
  it('from the desk to the place of its link: the shelf pauses with the desk', () => {
    allOnServer();
    expect(take(projDir(here))).toBe(EXIT_MOVED);
    expect(last()).toBe('✓ proj: on the desk, nothing lost');
    for (const home of [here, m3]) fs.rmSync(path.join(bin(home), 'paused.log'));
    logs.length = 0;
    expect(shelve(back())).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain('Syncthing: from desk to repos');
    for (const home of [here, m3]) expect(pausedLog(home)).toBe('desk true\nrepos true\ndesk false\nrepos false\n');
  });
});

describe('vdx take brings the uncommitted work back', { timeout: 60_000 }, () => {
  /** On the shelf, its own beside it: a changed file, one staged, two untracked. */
  const shelved = () => {
    withServer();
    const root = projDir(here);
    write(path.join(root, 'README.md'), 'changed\n');
    write(path.join(root, 'staged.txt'), 'staged\n');
    git(root, 'add', 'staged.txt');
    write(path.join(root, 'notes', 'a.txt'), 'shelved a\n');
    write(path.join(root, 'notes', 'b c.txt'), 'shelved b\n');
    expect(shelve()).toBe(EXIT_MOVED);
    logs.length = 0;
  };
  const restored = () => {
    expect(read(path.join(back(), 'README.md'))).toBe('changed\n');
    expect(sh(back(), 'git diff --cached --name-only')).toBe('staged.txt');
    expect(read(path.join(back(), 'notes', 'b c.txt'))).toBe('shelved b\n');
    expect(sh(back(), 'git stash list')).toBe('');
  };

  it('all of it: on the desk, nothing lost', () => {
    shelved();
    expect(take()).toBe(EXIT_MOVED);
    restored();
    expect(last()).toBe('✓ proj: on the desk, nothing lost — its own is back in it');
  });

  // After the first shelve of 2026-11-28 Syncthing brought the untracked files back into the clone.
  it('untracked files of it are there already, the same: the rest comes back beside them', () => {
    shelved();
    write(path.join(onShelf(here), 'notes', 'a.txt'), 'shelved a\n');
    expect(take()).toBe(EXIT_MOVED);
    restored();
    expect(read(path.join(back(), 'notes', 'a.txt'))).toBe('shelved a\n');
    expect(fs.existsSync(`${onShelf(here)}.own`)).toBe(false);
    expect(last()).toBe('✓ proj: on the desk, nothing lost — its own is back in it');
  });

  it('every untracked file is there already, the same', () => {
    shelved();
    write(path.join(onShelf(here), 'notes', 'a.txt'), 'shelved a\n');
    write(path.join(onShelf(here), 'notes', 'b c.txt'), 'shelved b\n');
    expect(take()).toBe(EXIT_MOVED);
    restored();
    expect(last()).toBe('✓ proj: on the desk, nothing lost — its own is back in it');
  });

  it.each([
    ['the shelved', () => path.join(back(), 'notes', 'a.txt'), 'shelved a\n'],
    ["the project's", () => inSet('files', 'notes', 'a.txt'), 'written since\n'],
  ])('another one is there: it stays as it is, both named, the rest comes back; then %s is kept', (_, drop, kept) => {
    shelved();
    write(path.join(onShelf(here), 'notes', 'a.txt'), 'written since\n');
    expect(take()).toBe(EXIT_FAILED);
    restored();
    expect(read(path.join(back(), 'notes', 'a.txt'))).toBe('written since\n');
    expect(read(inSet('files', 'notes', 'a.txt'))).toBe('shelved a\n');
    expect(last()).toBe(
      `⚠ proj: on the desk, but: notes/a.txt in the project is not the one shelved: the project's stays as it is, the shelved one is in ${SHELVED}.own/${SET}/files/ — keep one, delete the other, then vdx take '~/Working/desk/proj'`,
    );
    // One deleted: the same command brings what is left, and does not bring the rest a second time.
    fs.rmSync(drop());
    write(path.join(back(), 'README.md'), 'worked on since\n');
    logs.length = 0;
    expect(take(back())).toBe(EXIT_MOVED);
    expect(read(path.join(back(), 'notes', 'a.txt'))).toBe(kept);
    expect(read(path.join(back(), 'README.md'))).toBe('worked on since\n');
    expect(sh(back(), 'git stash list')).toBe('');
    expect(fs.existsSync(`${onShelf(here)}.own`)).toBe(false);
    expect(last()).toBe('✓ proj: on the desk, nothing lost — its own is back in it');
  });

  it('git cannot apply it: nothing of the tree changes, the reason and the stash entry are named', () => {
    shelved();
    write(path.join(onShelf(here), 'README.md'), 'written since\n');
    expect(take()).toBe(EXIT_MOVED);
    expect(read(path.join(back(), 'README.md'))).toBe('written since\n');
    expect(sh(back(), 'git stash list')).toContain('stash@{0}');
    expect(last()).toMatch(
      /^⚠ proj: on the desk, but: the uncommitted work is not in the files, it is whole in stash@\{0\}: git could not apply it \(error: .*README\.md.*\)/,
    );
  });

  it('a stash entry of the person, newer than the shelved work, is not taken for it', () => {
    shelved();
    write(path.join(onShelf(here), 'other.txt'), 'theirs\n');
    git(onShelf(here), 'stash', 'push', '-q', '-u', '-m', 'theirs');
    expect(take()).toBe(EXIT_MOVED);
    expect(read(path.join(back(), 'README.md'))).toBe('changed\n');
    expect(sh(back(), 'git stash list --format=%gs')).toContain('theirs');
  });
});

describe('Syncthing has not carried a change at the new place yet', { timeout: 60_000 }, () => {
  const GA = () => path.join(here, 'AI Projects', 'GA');
  const move = (over: Partial<MoveDeps> = {}, dryRun = false) =>
    runMove({ sources: [projDir(here)], folder: GA(), dryRun }, deps(over));

  // syncthing-caught-up 2026-12-21: `unscanned` and `outgoing`, read as «cannot tell» (Sidetrack #19).
  it.each([
    ['unscanned', 'has not scanned'],
    ['outgoing', 'has not sent'],
  ])('%s: the plan says it, the move has the place scanned and waits for the others, then moves', (verdict, said) => {
    setSync(m3, (c) => (c.verdicts = { 'GA/proj': verdict }));
    expect(move({}, true)).toBe(EXIT_MOVED);
    expect(logs.join('\n')).toContain(
      `Syncthing on m3 ${said} its last change at ~/AI Projects/GA/proj — scanned and waited for before the move`,
    );
    expect(logs.join('\n')).not.toContain('cannot tell');
    expect(scansLog(here) + scansLog(m3)).toBe('');
    expect(move()).toBe(EXIT_MOVED);
    for (const home of [here, m3]) expect(scansLog(home)).toContain('AI Projects|GA/proj\n');
    expect(fs.existsSync(path.join(GA(), 'proj', 'README.md'))).toBe(true);
  });

  it('not carried in time: refused with the reason, nothing moved', () => {
    setSync(m3, (c) => (c.verdicts = { 'GA/proj': 'outgoing' }));
    fs.writeFileSync(path.join(bin(m3), 'settle.json'), JSON.stringify({ lag: 1000 }));
    expect(move({ settleWaitMs: 0 })).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toMatch(
      /✗ Syncthing has not settled .*~\/AI Projects\/GA\/proj: m3 has not yet what here announced/,
    );
    expect(fs.existsSync(projDir(here))).toBe(true);
  });

  it('a verdict this vdx does not know is named, not «cannot tell» alone', () => {
    setSync(m3, (c) => (c.verdicts = { 'GA/proj': 'sideways' }));
    expect(move()).toBe(EXIT_REFUSED);
    expect(logs.join('\n')).toContain('syncthing-caught-up answers "sideways", which this vdx does not know');
  });
});
