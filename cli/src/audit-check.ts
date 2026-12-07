/**
 * `vdx audit --check` — the line the plugin's SessionStart hook gives the agent,
 * so that the standard reaches a new project from audit and not from an example
 * it was shown (docs/new-project-standard.md, «Как audit становится
 * обязательным»):
 *
 * - a project whose manifest names a class (`kind`) and is below that class's
 *   targets: one line — how many axes, the first one and its step;
 * - a git repository without a vdx manifest, with no commits or a first commit
 *   younger than 14 days: one line — `vdx init --kind`;
 * - anything else: silence. An old project without a class is not pushed: it
 *   takes the standard when `vdx init --kind` writes the class.
 *
 * Offline: the hook runs at every session start, so the hosting and the live
 * site are not asked — a level that could not be checked is not "below".
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { audit, type AuditResult } from './audit.ts';
import { autoDetectStack, type Ctx } from './facts.ts';
import { loadManifestAt, loadOverrides } from './manifest.ts';
import type { Rubric } from './rubric.ts';

const YOUNG_DAYS = 14;

/** The audit of a project as `vdx audit` runs it: its manifest, overrides and stack. */
export function auditProject(projectRoot: string, rubric: Rubric, rubricPath: string): AuditResult {
  const manifest = loadManifestAt(projectRoot)?.manifest ?? null;
  const ctx: Ctx = { projectRoot, stack: manifest?.stack || autoDetectStack(projectRoot), cache: new Map() };
  return audit(rubric, ctx, loadOverrides(projectRoot), manifest?.baseline ?? `file://${rubricPath}`, manifest);
}

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

/** The top of a git repository with no commits, or whose first commit is younger than 14 days. */
function youngRepository(root: string, now: number): boolean {
  if (!fs.existsSync(path.join(root, '.git'))) return false;
  const top = git(root, ['rev-parse', '--show-toplevel']);
  if (!top || fs.realpathSync(top) !== fs.realpathSync(root)) return false;
  const roots = git(root, ['log', '--max-parents=0', '--format=%ct', 'HEAD']);
  if (roots === null) return true; // no commits yet
  const first = Math.min(
    ...roots
      .split('\n')
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0),
  );
  return Number.isFinite(first) && now / 1000 - first < YOUNG_DAYS * 86400;
}

/** The classes come from the set, so a class the set adds is named without a release of its own. */
function newProjectLine(rubric: Rubric): string {
  const kinds = Object.keys(rubric.kinds ?? {});
  const kindArg = kinds.length > 0 ? ` --kind <${kinds.join('|')}>` : '';
  return (
    `vdx audit: a new project without a vdx manifest — \`vdx init${kindArg} [--url <address>]\` writes it, ` +
    'then `vdx audit` names the standard and what to do (skill vdx:new-project)'
  );
}

/** The hook's line for the project, or null when there is nothing to say. */
export function auditCheck(projectRoot: string, rubric: Rubric, rubricPath = '', now = Date.now()): string | null {
  const found = loadManifestAt(projectRoot);
  if (!found) return youngRepository(projectRoot, now) ? newProjectLine(rubric) : null;
  const kind = found.manifest.kind;
  if (!kind) return null;

  const before = process.env.VDX_OFFLINE;
  process.env.VDX_OFFLINE = '1';
  let result: AuditResult;
  try {
    result = auditProject(projectRoot, rubric, rubricPath);
  } finally {
    if (before === undefined) delete process.env.VDX_OFFLINE;
    else process.env.VDX_OFFLINE = before;
  }

  const below = result.per_axis.filter((a) => a.drift_kind === 'gap' && !a.unknown && !a.suppressed);
  if (below.length === 0) return null;
  const first = below.find((a) => a.class === 'critical') ?? below[0]!;
  const step = first.next
    ? `\`${first.axis_id}\` ${first.next.level}: ${first.next.requires}`
    : `\`${first.axis_id}\` (${first.achieved} of ${first.target})`;
  const n = below.length;
  return `vdx audit: below the \`${kind}\` standard on ${n} ${n === 1 ? 'axis' : 'axes'} — first ${step}; all of them, with what to do: \`vdx audit\``;
}
