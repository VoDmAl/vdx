/**
 * "What next" of `vdx audit`: for an axis below its target, the first level it
 * does not meet and that level's requirement in words — only the part that is
 * missing — with the rubric's `hint` for it. An agent in a new project learns
 * the standard from this, not from an example it was shown
 * (docs/new-project-standard.md, Р1).
 */
import type { Ctx } from './facts.ts';
import { evalPredicate, evalVerdict, leafCall } from './evaluator.ts';
import { isDict, list, str } from './narrow.ts';
import type { Args } from './predicates.ts';
import type { Axis, LevelName, Predicate } from './rubric.ts';

export interface NextStep {
  level: LevelName;
  /** What the level requires that the project does not have, in words. */
  requires: string;
  /** How to get there, from the rubric. */
  hint?: string;
}

const LEVELS: LevelName[] = ['L1', 'L2', 'L3', 'L4'];

const above = (achieved: LevelName): LevelName[] => LEVELS.filter((L) => L > achieved);

/** A rubric value as text: a string as it is, anything else as JSON. */
const text = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v));
const code = (s: unknown): string => `\`${text(s)}\``;

function tasksList(args: Args): string {
  const ws = Array.isArray(args.tasks) ? (args.tasks as unknown[]).map(String) : ['test', 'check'];
  return ws.map(code).join(', ');
}

/** One leaf predicate in words. */
function leaf(name: string, args: Args): string {
  switch (name) {
    case 'has_file':
      return `file ${code(args.path)}`;
    case 'has_task':
      return `task ${code(args.task)}`;
    case 'has_task_matching':
      return `a task matching /${String(args.pattern)}/`;
    case 'package_present': {
      const eco = str(args.ecosystem);
      return (
        `package ${code(args.name)}` +
        (eco && eco !== 'any' ? ` (${eco})` : '') +
        (args.anywhere === true ? ' in any manifest of the repository' : '')
      );
    }
    case 'file_contains': {
      const paths = Array.isArray(args.paths) ? (args.paths as unknown[]).map(String) : [String(args.path)];
      return `${paths.map(code).join(' or ')} containing /${String(args.pattern)}/`;
    }
    case 'config_value': {
      const where = `${code(args.path)} ${code(args.jsonpath)}`;
      if (args.equals !== undefined) return `${where} = ${JSON.stringify(args.equals)}`;
      if (args.gte !== undefined) return `${where} ≥ ${text(args.gte)}`;
      if (args.pattern !== undefined) return `${where} matching /${text(args.pattern)}/`;
      return `${where} set`;
    }
    case 'tsc_flag':
      return `tsconfig ${code(args.name)}: ${JSON.stringify(args.equals ?? true)}`;
    case 'phpstan_level_at_least':
      return `phpstan level ≥ ${String(args.n)}`;
    case 'always_true':
      return 'nothing';
    case 'gha_tests_on_push':
      return 'GitHub Actions runs the tests on a push to main/master, failure not masked';
    case 'gha_runs_tasks':
      return `on that push CI calls the project's tasks ${tasksList(args)}`;
    case 'gha_test_matrix':
      return 'the testing job runs across a matrix';
    case 'gha_ship_needs_checks':
      return 'what CI deploys, releases or publishes waits (needs:) for a checking job';
    case 'branch_requires_checks':
      return "the hosting's default branch takes changes only after a check required of everyone";
    case 'git_hooks_arranged':
      return 'repository hooks, switched on by an install step';
    case 'git_hook_runs_task':
      return `pre-commit or pre-push calls ${tasksList(args)}`;
    case 'git_hook_covers_ci':
      return 'pre-push calls every task CI calls';
    case 'manifest_kind':
      return `\`kind = "${text(args.kind)}"\` in the manifest`;
    case 'deploy_not_by_hand':
      return 'deploy.php run by a workflow on a push to main, not by hand';
    case 'vercel_after_ci':
      return 'Vercel deploying from a workflow after the checks, not on every push';
    case 'deploy_calls_task':
      return `a call of the Deployer task ${code(args.task)} in deploy.php or in a workflow on a push to main`;
    case 'deploy_smokes_url':
      return 'the deploy asking the site at the url of the manifest and checking the answer (curl -f, http_code)';
    case 'tracked_file_contains':
      return `a tracked file containing /${text(args.pattern)}/`;
    case 'live_share_card':
      if (args.check === 'tags') return 'og:image, og:image:width and og:image:height on the live home page';
      return args.check === 'host'
        ? "the home page's og:image served by the site itself (url in the manifest)"
        : "the home page's og:image answering 200 image/png 1200×630 (url in the manifest)";
    default:
      return Object.keys(args).length > 0 ? `${name} ${JSON.stringify(args)}` : name;
  }
}

const unmet = (q: Predicate, ctx: Ctx): boolean => evalVerdict(q, ctx) !== true;

/** What of `p` is missing, in words; nested groups in parentheses. */
function describe(p: Predicate, ctx: Ctx, depth = 0): string {
  const call = leafCall(p);
  if (call) return leaf(call.name, call.args);
  if (!isDict(p)) return JSON.stringify(p);
  const group = (parts: string[], sep: string, lead = ''): string =>
    parts.length === 1 ? parts[0]! : depth === 0 && !lead ? parts.join(sep) : `${lead}(${parts.join(sep)})`;
  if ('all_of' in p) {
    const parts = list(p['all_of'])
      .filter((q) => unmet(q, ctx))
      .map((q) => describe(q, ctx, depth + 1));
    return group(parts, depth === 0 ? '; ' : ' and ');
  }
  if ('any_of' in p) {
    return group(
      list(p['any_of']).map((q) => describe(q, ctx, depth + 1)),
      ' | ',
      'one of ',
    );
  }
  if ('at_least_n_of' in p) {
    const { n, predicates } = p['at_least_n_of'] as { n: number; predicates: Predicate[] };
    const met = predicates.filter((q) => !unmet(q, ctx)).length;
    const missing = predicates.filter((q) => unmet(q, ctx)).map((q) => describe(q, ctx, depth + 1));
    return `${n - met} more of: ${missing.join(' | ')}`;
  }
  if ('not' in p) return `not ${describe(p['not'], ctx, depth + 1)}`;
  return JSON.stringify(p);
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** The next level of `axis` above `achieved`, or undefined when the axis defines none. */
export function nextStep(axis: Axis, ctx: Ctx, achieved: LevelName): NextStep | undefined {
  if (axis.storage === 'flags') {
    const impl = axis.stack_implementations?.[ctx.stack];
    if (!impl?.flags || !impl.level_thresholds) return undefined;
    const level = above(achieved).find((L) => impl.level_thresholds![L] !== undefined);
    if (!level) return undefined;
    let total = 0;
    let have = 0;
    const missing: string[] = [];
    for (const f of impl.flags) {
      total += f.weight;
      if (evalPredicate(f.predicate, ctx)) have += f.weight;
      else missing.push(`${f.id} (weight ${f.weight})`);
    }
    const ratio = total === 0 ? 0 : have / total;
    const requires = `flags weighing ${pct(impl.level_thresholds[level]!)} of the total (now ${pct(ratio)}); missing: ${missing.join(', ')}`;
    const hint = impl.hint ?? axis.levels?.[level]?.hint;
    return { level, requires, ...(hint ? { hint } : {}) };
  }
  for (const L of above(achieved)) {
    const lvl = axis.levels?.[L];
    if (!lvl) return undefined;
    if (lvl.not_required === true) continue;
    const requires = describe(lvl.requires, ctx);
    return { level: L, requires, ...(lvl.hint ? { hint: lvl.hint } : {}) };
  }
  return undefined;
}
