import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { remotePathWord, shellQuote } from './ai.ts';
import { claudeTrusts } from './conversations.ts';
import { realish, STATE_SH } from './move-steps.ts';

/**
 * Claude Code's trust in a folder that moved (move-finishes-or-rolls-back; infra-hq `move-trust-every-machine`:
 * 28 of 31 moved projects on lft had none, as `vdx move` wrote it only where it ran). Claude Code keeps it by the
 * folder's path in `.claude.json`, one file per machine, which no one synchronises. The person's own answer for the
 * old place is written under the new one, on every machine that has it; a folder they never trusted stays so
 * (claude-memory-in-project DL #18).
 */

/**
 * Run by node on any machine, with pairs of an old and a new place. For each: `trust <n> none` — the old place was
 * not trusted there, `already`, `carried` — written and read back, `lost` — written, and another writer put its own
 * copy of the file in its place. Written through a link (the file may live in a synced folder), by a rename next to
 * it. A folder is trusted by its own record or one above it — in a git checkout only up to its top (claudeTrusts).
 */
const CARRY = `
const fs = require('fs'), path = require('path');
const args = process.argv.slice(1), home = process.env.HOME, dir = (process.env.CLAUDE_CONFIG_DIR || '').trim();
const real = (p) => { p = path.resolve(p); try { return fs.realpathSync(p); } catch { const up = path.dirname(p); return up === p ? p : path.join(real(up), path.basename(p)); } };
let file;
try { file = fs.realpathSync(path.join(dir ? path.resolve(dir.replace(/^~(?=$|\\/)/, home)) : home, '.claude.json')); } catch {}
const read = () => { const d = JSON.parse(fs.readFileSync(file, 'utf8')); if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error(file + ' holds no JSON object'); return d; };
const yes = (d, p) => ((d.projects || {})[p.normalize('NFC')] || {}).hasTrustDialogAccepted === true;
const trusts = (d, p, git) => {
  let top = git ? p : null;
  for (let x = path.dirname(p); !top; x = path.dirname(x)) { if (fs.existsSync(path.join(x, '.git'))) top = x; if (path.dirname(x) === x) break; }
  for (;;) { if (yes(d, p)) return true; const up = path.dirname(p); if (p === top || up === p) return false; p = up; }
};
for (let n = 0; n * 2 + 1 < args.length; n++) {
  const from = real(args[n * 2]), to = real(args[n * 2 + 1]), git = fs.existsSync(path.join(to, '.git'));
  let said = 'none';
  try {
    if (file) {
      const d = read();
      if (trusts(d, to, git)) said = 'already';
      else if (trusts(d, from, git)) {
        const ps = d.projects || {};
        ps[to.normalize('NFC')] = { ...(ps[from.normalize('NFC')] || {}), hasTrustDialogAccepted: true };
        d.projects = ps;
        const tmp = file + '.vdx-move-' + process.pid;
        fs.writeFileSync(tmp, JSON.stringify(d, null, 2), { mode: fs.statSync(file).mode });
        fs.renameSync(tmp, file);
        said = trusts(read(), to, git) ? 'carried' : 'lost';
      }
    }
  } catch (e) { said = 'failed ' + String((e && e.message) || e).split('\\n')[0]; }
  console.log('trust ' + n + ' ' + said);
}
`.trim();

const MOVED = 'moved';

/**
 * On one machine: the old places noted (`moved`, one line per move: date, old, new) — for `vdx doctor --fix`, should
 * the record not stay — then the trust carried.
 */
export function trustScript(pairs: { from: string; to: string }[], today: string, home: string): string {
  const words = pairs.map((p) => `${remotePathWord(p.from, home)} ${remotePathWord(p.to, home)}`);
  return [
    `${STATE_SH}; mkdir -p "$S"`,
    `note() { l=$(printf '%s\\t%s\\t%s' ${shellQuote(today)} "$1" "$2"); grep -qxF -- "$l" "$S/${MOVED}" 2>/dev/null || printf '%s\\n' "$l" >> "$S/${MOVED}"; }`,
    ...words.map((w) => `note ${w}`),
    `command -v node >/dev/null 2>&1 || { i=0; while [ $i -lt ${pairs.length} ]; do echo "trust $i failed no node there"; i=$((i + 1)); done; exit 0; }`,
    `node -e ${shellQuote(CARRY)} -- ${words.join(' ')}`,
  ].join('\n');
}

export type Trust = 'none' | 'already' | 'carried' | 'lost' | 'failed';

/** What `trustScript` said of each pair; a pair it did not name — failed. */
export function parseTrust(text: string, count: number): { trust: Trust; why?: string }[] {
  return Array.from({ length: count }, (_, n) => {
    const m = new RegExp(`^trust ${n} (none|already|carried|lost|failed)(?: (.*))?$`, 'm').exec(text);
    return m ? { trust: m[1] as Trust, ...(m[2] ? { why: m[2] } : {}) } : { trust: 'failed' as const };
  });
}

function movedFile(env: NodeJS.ProcessEnv, home: string): string {
  const state = env['XDG_STATE_HOME']?.trim();
  return path.join(state ? path.resolve(state) : path.join(home, '.local', 'state'), 'vdx', 'moves', MOVED);
}

/** Where the project was before vdx moved it here, as this machine noted it: the latest first. */
function oldPlaces(root: string, env: NodeJS.ProcessEnv, home: string): string[] {
  let text: string;
  try {
    text = fs.readFileSync(movedFile(env, home), 'utf8');
  } catch {
    return [];
  }
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  return text
    .split('\n')
    .flatMap((l) => {
      const [, from, to] = l.split('\t');
      return from && to && real(to) === real(root) ? [from] : [];
    })
    .reverse();
}

/** The old place this machine trusted, while it does not trust the project's new one; null — nothing to carry. */
export function trustToCarry(
  root: string,
  env: NodeJS.ProcessEnv,
  home: string,
  /** An old place known otherwise: the memory path still names it. */
  known: string[] = [],
): string | null {
  if (claudeTrusts(root, env, home) !== false) return null;
  const checkout = fs.existsSync(path.join(root, '.git'));
  const places = [...known, ...oldPlaces(root, env, home)];
  return places.find((p) => claudeTrusts(realish(p), env, home, checkout) === true) ?? null;
}

/** On this machine: the answer given for `from` under `to`; whether it is there now. */
export function carryTrustHere(from: string, to: string, env: NodeJS.ProcessEnv, home: string): boolean {
  const ran = spawnSync(process.execPath, ['-e', CARRY, '--', from, to], {
    env: { ...env, HOME: home },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const { trust } = parseTrust(ran.stdout ?? '', 1)[0]!;
  return trust === 'carried' || trust === 'already';
}
