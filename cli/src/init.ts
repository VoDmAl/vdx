import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  Ctx,
  readJson,
  readToml,
  taskSources,
  autoDetectStack,
  findSubPackages,
  type SubPackage,
  type TaskSource,
} from './facts.ts';
import { at, dict } from './narrow.ts';

export const STANDARD_VERBS = ['up', 'down', 'build', 'test', 'check', 'fix'] as const;
export type Verb = (typeof STANDARD_VERBS)[number];

export const DEFAULT_BASELINE = 'github.com/VoDmAl/vdx-rubric-vodmal@v1.29.0';

const VERB_ALIASES: Record<Verb, string[]> = {
  up: ['docker:up', 'docker-up', 'docker:up:detached', 'start', 'dev', 'serve'],
  down: ['docker:down', 'docker-down', 'stop'],
  build: ['docker:build', 'build:prod', 'build-prod', 'build:dev', 'build-dev', 'build:assets', 'compile', 'dist'],
  test: [
    'phpunit',
    'pest',
    'test:unit',
    'test-unit',
    'test:unit:phpunit',
    'tests',
    'unit',
    'jest',
    'vitest',
    'mocha',
    'ava',
    'spec',
    'coverage',
  ],
  check: [
    'lint',
    'check:before:commit',
    'check:before:push',
    'check:config',
    'check:code:static',
    'check:code:lint',
    'typecheck',
    'tsc',
    'eslint',
    'prettier:check',
    'format:check',
    'qa',
    'phpstan',
    'psalm',
  ],
  fix: [
    'fix:ecs',
    'fix:rector',
    'format',
    'lint:fix',
    'eslint:fix',
    'prettier',
    'prettier:write',
    'prettier:fix',
    'format:write',
    'cs-fix',
    'cs:fix',
  ],
};

const VERB_PREFIX_GROUPS: Record<Verb, string[]> = {
  up: [],
  down: [],
  build: ['build:', 'build-'],
  test: ['test:', 'test-'],
  check: ['check:', 'check-'],
  fix: ['fix:', 'fix-'],
};

// Suffix-based monorepo fallback: lets us pick up `server:test`, `api:lint`, etc.
// when no exact/alias/prefix-group match exists.
const VERB_SUFFIX_GROUPS: Record<Verb, string[]> = {
  up: [':up', '-up'],
  down: [':down', '-down'],
  build: [':build', '-build'],
  test: [':test', '-test'],
  check: [':check', '-check', ':lint', ':typecheck'],
  fix: [':fix', '-fix', ':format'],
};

type MatchReason = 'exact' | 'alias' | 'prefix-group' | 'suffix-group' | 'not-found';

interface VerbMapping {
  verb: Verb;
  nativeTask: string | null;
  runCommand: string | null;
  reason: MatchReason;
  /** Other candidate tasks that also matched but weren't chosen — useful for tuning. */
  alternatives: string[];
}

export interface VerbMatch {
  task: string | null;
  reason: MatchReason;
  alternatives: string[];
}

export interface InitPlan {
  projectRoot: string;
  stack: string;
  /** Was `stack` derived from autoDetectStack (false) or supplied via --stack (true). */
  stackOverridden: boolean;
  /** Non-null only when stack === 'meta' and resolved a single nested manifest. */
  primarySubpackage: string | null;
  pkgManager: 'composer' | 'npm' | 'pnpm' | 'yarn' | null;
  tools: Record<string, string>;
  mappings: VerbMapping[];
  miseTomlPath: string;
  miseTomlContent: string;
  baseline: string;
  /** Human-readable advisories for the user — printed to stderr by the CLI. */
  warnings: string[];
}

/** By the lock file of the first of `dirs` that has one. */
function detectNodePackageManager(...dirs: string[]): 'pnpm' | 'yarn' | 'npm' {
  for (const dir of dirs) {
    if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
    if (fs.existsSync(path.join(dir, 'yarn.lock'))) return 'yarn';
    if (fs.existsSync(path.join(dir, 'package-lock.json'))) return 'npm';
  }
  return 'npm';
}

function npmCall(script: string, ...dirs: string[]): string {
  const pm = detectNodePackageManager(...dirs);
  return pm === 'yarn' ? `yarn ${script}` : `${pm} run ${script}`;
}

/** The command that calls `task` of the project at `root`, by the file that defines it. */
function callOf(task: string, source: TaskSource, root: string): string {
  switch (source) {
    case 'composer':
      return `composer ${task}`;
    case 'npm':
      return npmCall(task, root);
    case 'server':
      return `cd server && ${npmCall(task.slice('server:'.length), path.join(root, 'server'), root)}`;
    case 'make':
      return `make ${task}`;
    case 'mise':
      return `mise run ${task}`;
  }
}

/** What a task of mise.toml runs; null when it is not plain commands (only `depends`, a file, another task). */
function miseRun(ctx: Ctx, task: string): string | null {
  const def = at(readToml(ctx, 'mise.toml'), 'tasks', task);
  const run = dict(def)?.['run'] ?? def;
  const commands = Array.isArray(run) ? (run as unknown[]) : [run];
  return commands.length > 0 && commands.every((c): c is string => typeof c === 'string')
    ? commands.join(' && ')
    : null;
}

/** The stack's own runner first; mise.toml last: there the task may only wrap one of the others. */
function sourceOrder(stack: string): TaskSource[] {
  return stack === 'node'
    ? ['npm', 'server', 'composer', 'make', 'mise']
    : ['composer', 'npm', 'server', 'make', 'mise'];
}

/**
 * The commands that call `task`, the chosen one first. A task of the root's mise.toml
 * gives its own command: init writes that file over, and `mise run test` in the new
 * `[tasks.test]` would call itself.
 */
function commandsOf(task: string, ctx: Ctx, overwritesMise: boolean): string[] {
  const sources = taskSources(ctx).get(task) ?? [];
  const ordered = sourceOrder(ctx.stack).filter((s) => sources.includes(s));
  const out: string[] = [];
  for (const s of ordered) {
    if (s !== 'mise' || !overwritesMise) out.push(callOf(task, s, ctx.projectRoot));
    else if (out.length === 0) {
      const run = miseRun(ctx, task);
      if (run !== null) out.push(run);
    }
  }
  return out;
}

function pickPrefixGroup(prefixes: string[], tasks: Set<string>, verb: Verb): string | null {
  if (prefixes.length === 0) return null;
  // Prefer entries that look like a canonical "prod/dist/release" first, then any.
  const canonHints = ['prod', 'production', 'release', 'dist', 'all'];
  const candidates: string[] = [];
  for (const t of tasks) {
    for (const pfx of prefixes) {
      if (t.startsWith(pfx) && t !== verb) {
        candidates.push(t);
        break;
      }
    }
  }
  if (candidates.length === 0) return null;
  for (const hint of canonHints) {
    const hit = candidates.find((c) => c.toLowerCase().includes(hint));
    if (hit) return hit;
  }
  candidates.sort((a, b) => a.length - b.length);
  return candidates[0] ?? null;
}

function collectPrefixCandidates(prefixes: string[], tasks: Set<string>, verb: Verb): string[] {
  if (prefixes.length === 0) return [];
  const candidates: string[] = [];
  for (const t of tasks) {
    if (t === verb) continue;
    for (const pfx of prefixes) {
      if (t.startsWith(pfx)) {
        candidates.push(t);
        break;
      }
    }
  }
  return candidates;
}

function collectSuffixCandidates(suffixes: string[], tasks: Set<string>, verb: Verb): string[] {
  if (suffixes.length === 0) return [];
  const candidates: string[] = [];
  for (const t of tasks) {
    if (t === verb) continue;
    for (const sfx of suffixes) {
      if (t.endsWith(sfx)) {
        candidates.push(t);
        break;
      }
    }
  }
  return candidates;
}

export function selectVerbTask(verb: Verb, tasks: Set<string>): VerbMatch {
  // 1) exact match wins; siblings (aliases / prefix-group) reported as alternatives.
  if (tasks.has(verb)) {
    const alts = new Set<string>();
    for (const a of VERB_ALIASES[verb]) if (tasks.has(a)) alts.add(a);
    for (const c of collectPrefixCandidates(VERB_PREFIX_GROUPS[verb], tasks, verb)) alts.add(c);
    return { task: verb, reason: 'exact', alternatives: [...alts].sort() };
  }

  // 2) alias hit (curated common alternates per stack).
  const aliasHits = VERB_ALIASES[verb].filter((a) => tasks.has(a));
  if (aliasHits.length > 0) {
    const [chosen, ...rest] = aliasHits;
    return { task: chosen!, reason: 'alias', alternatives: rest.slice().sort() };
  }

  // 3) prefix-group with canonical hint (prod/release/all preferred, then shortest).
  const prefixCandidates = collectPrefixCandidates(VERB_PREFIX_GROUPS[verb], tasks, verb);
  if (prefixCandidates.length > 0) {
    const chosen = pickPrefixGroup(VERB_PREFIX_GROUPS[verb], tasks, verb)!;
    const alts = prefixCandidates.filter((c) => c !== chosen).sort();
    return { task: chosen, reason: 'prefix-group', alternatives: alts };
  }

  // 4) suffix-group (monorepo fallback: `server:test` -> verb 'test').
  const suffixCandidates = collectSuffixCandidates(VERB_SUFFIX_GROUPS[verb], tasks, verb);
  if (suffixCandidates.length > 0) {
    suffixCandidates.sort((a, b) => a.length - b.length);
    const [chosen, ...rest] = suffixCandidates;
    return { task: chosen!, reason: 'suffix-group', alternatives: rest.slice().sort() };
  }

  return { task: null, reason: 'not-found', alternatives: [] };
}

/**
 * `[tools]` of the new manifest. No php, whatever `require.php` says: mise builds it from
 * source, and without bison and re2c every `mise run` fails at the install.
 */
function collectTools(ctx: Ctx): Record<string, string> {
  const engines = at(readJson(ctx, 'package.json'), 'engines', 'node');
  const node = typeof engines === 'string' ? nodePin(engines) : null;
  return node ? { node } : {};
}

/**
 * The version `engines.node` names: `22`, `22.x`, `^22.11.0` (→ 22), `~22.11.0` (→ 22.11).
 * An open range has none: `>=18` says the oldest Node that will do, and a pin of 18 would
 * move the project to it.
 */
function nodePin(range: string): string | null {
  const m = range.trim().match(/^([\^~])?v?(\d+)(\.\d+)?(\.\d+)?(?:\.[x*])*$/);
  if (!m) return null;
  const [, op, major = '', minor = '', patch = ''] = m;
  if (op === '^') return major;
  return major + minor + (op === '~' ? '' : patch);
}

const VERB_DESCRIPTIONS: Record<Verb, string> = {
  up: 'Start the project locally',
  down: 'Stop the project',
  build: 'Build assets / artifacts',
  test: 'Run tests',
  check: 'Quality checks (read-only)',
  fix: 'Auto-fixes',
};

function quoteToml(s: string): string {
  // A TOML basic string escapes as JSON does; a command of several lines stays one string.
  return JSON.stringify(s);
}

function renderMiseToml(
  tools: Record<string, string>,
  mappings: VerbMapping[],
  stack: string,
  baseline: string,
  primarySubpackage: string | null = null,
  classKeys: ManifestKeys = {},
): string {
  const out: string[] = [];
  out.push('# Generated by vdx init. The [_.vdx] block is metadata for vdx audit; mise leaves [_] alone.');
  out.push('# Lifecycle verbs follow the vdx contract: up/down/build/test/check/fix.');
  out.push('');

  if (stack === 'unknown' || stack === 'monorepo') {
    out.push(`# TODO(vdx): the detected stack is "${stack}". Name one (php/node/go/python/meta) and fill in`);
    out.push('#   [tasks.*] by hand, or write the file again: vdx init --stack <id> --force.');
    out.push('');
  }

  if (Object.keys(tools).length > 0) {
    out.push('[tools]');
    for (const [k, v] of Object.entries(tools)) {
      out.push(`${k} = ${quoteToml(v)}`);
    }
    out.push('');
  }

  for (const m of mappings) {
    if (!m.runCommand) continue;
    if (m.reason !== 'exact' || m.alternatives.length > 0) {
      const altPart = m.alternatives.length > 0 ? `; alt: ${m.alternatives.join(', ')}` : '';
      out.push(`# vdx: matched "${m.nativeTask}" via ${m.reason}${altPart}`);
    }
    out.push(`[tasks.${m.verb}]`);
    out.push(`description = ${quoteToml(VERB_DESCRIPTIONS[m.verb])}`);
    out.push(`run = ${quoteToml(m.runCommand)}`);
    out.push('');
  }

  out.push('[_.vdx]');
  out.push('schema_version = "0.2"');
  out.push(`baseline = ${quoteToml(baseline)}`);
  out.push(`stack = ${quoteToml(stack)}`);
  if (primarySubpackage) {
    out.push(`primary_subpackage = ${quoteToml(primarySubpackage)}`);
  }
  if (classKeys.kind) out.push(`kind = ${quoteToml(classKeys.kind)}`);
  if (classKeys.url) out.push(`url = ${quoteToml(classKeys.url)}`);
  const verbsList = mappings
    .filter((m) => m.runCommand)
    .map((m) => quoteToml(m.verb))
    .join(', ');
  out.push(`verbs = [${verbsList}]`);
  out.push('');

  return out.join('\n');
}

export function planInit(
  projectRoot: string,
  opts: { baseline?: string; stack?: string; kind?: string; url?: string } = {},
): InitPlan {
  const detectedStack = autoDetectStack(projectRoot);
  const stackOverridden = opts.stack !== undefined && opts.stack !== detectedStack;
  const stack = opts.stack ?? detectedStack;
  const warnings: string[] = [];

  // For meta-stack — try to resolve a single nested subpackage and scan it for tasks.
  let primarySubpackage: string | null = null;
  let scanRoot = projectRoot;
  let scanStack = stack;

  if (stack === 'meta') {
    const subs: SubPackage[] = findSubPackages(projectRoot);
    if (subs.length === 1) {
      primarySubpackage = subs[0]!.relPath;
      scanRoot = path.join(projectRoot, primarySubpackage);
      scanStack = subs[0]!.stack;
    } else if (subs.length === 0) {
      warnings.push(
        'stack="meta", and no nested manifest found: verbs[] of mise.toml stays empty. Fill in [tasks.*] by hand.',
      );
    } else {
      const list = subs.map((s) => `${s.relPath}(${s.stack})`).join(', ');
      warnings.push(
        `stack="meta", and several subpackages: ${list}. ` +
          'None is taken as primary_subpackage: name it in the [_.vdx] block by hand.',
      );
    }
  } else if (!stackOverridden && (detectedStack === 'unknown' || detectedStack === 'monorepo')) {
    if (detectedStack === 'unknown') {
      warnings.push(
        'The stack is unknown: no manifest in the root and no subpackages. ' +
          'Pass --stack <id> (php|node|go|python|meta), or edit mise.toml by hand.',
      );
    } else {
      const subs = findSubPackages(projectRoot);
      const list = subs.map((s) => `${s.relPath}(${s.stack})`).join(', ');
      warnings.push(
        `The project is a monorepo: ${list}. ` +
          'Pass --stack <id> to choose one stack, or --stack meta and name primary_subpackage.',
      );
    }
  }

  const scanCtx: Ctx = { projectRoot: scanRoot, stack: scanStack, cache: new Map() };
  const tasks = new Set(taskSources(scanCtx).keys());

  const mappings: VerbMapping[] = STANDARD_VERBS.map((verb) => {
    const sel = selectVerbTask(verb, tasks);
    const commands = sel.task ? commandsOf(sel.task, scanCtx, primarySubpackage === null) : [];
    const [runCommand, ...others] =
      primarySubpackage === null ? commands : commands.map((c) => `cd ${primarySubpackage} && ${c}`);
    if (runCommand === undefined) {
      return { verb, nativeTask: null, runCommand: null, reason: 'not-found', alternatives: [] };
    }
    return {
      verb,
      nativeTask: sel.task,
      runCommand,
      reason: sel.reason,
      // The same name in another file is named by its call: the name alone would say nothing.
      alternatives: [...others, ...sel.alternatives],
    };
  });

  // [tools] is read from the root whatever the subpackage: a meta project keeps its
  // tool versions in the root's mise.toml.
  const rootCtx: Ctx = { projectRoot, stack, cache: new Map() };
  const tools = collectTools(rootCtx);
  const baseline = opts.baseline ?? DEFAULT_BASELINE;
  const miseTomlContent = renderMiseToml(tools, mappings, stack, baseline, primarySubpackage, {
    ...(opts.kind ? { kind: opts.kind } : {}),
    ...(opts.url ? { url: opts.url } : {}),
  });

  let pkgManager: InitPlan['pkgManager'] = null;
  const pmStack = primarySubpackage ? scanStack : stack;
  const pmRoot = primarySubpackage ? scanRoot : projectRoot;
  if (pmStack === 'php') pkgManager = 'composer';
  else if (pmStack === 'node') pkgManager = detectNodePackageManager(pmRoot);

  return {
    projectRoot,
    stack,
    stackOverridden,
    primarySubpackage,
    pkgManager,
    tools,
    mappings,
    miseTomlPath: path.join(projectRoot, 'mise.toml'),
    miseTomlContent,
    baseline,
    warnings,
  };
}

/** The class and the live site of a project, for its manifest (docs/new-project-standard.md, Р2, Р5). */
export interface ManifestKeys {
  kind?: string;
  url?: string;
}

/**
 * `vdx init --kind/--url` on a mise.toml that is there: the keys are set in its
 * manifest table, `[_.vdx]` (or the older `[vdx]`), and nothing else changes —
 * tasks, comments, subtables stay. Without a manifest table one is appended:
 * schema, the current baseline, the stack and the keys.
 */
export function applyManifestKeys(text: string, keys: ManifestKeys, stack: string): string {
  const set = Object.entries(keys).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '');
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^\s*\[\s*(_\.vdx|vdx)\s*\]\s*(#.*)?$/.test(l));
  if (start < 0) {
    const block = [
      '[_.vdx]',
      'schema_version = "0.2"',
      `baseline = ${quoteToml(DEFAULT_BASELINE)}`,
      `stack = ${quoteToml(stack)}`,
      ...set.map(([k, v]) => `${k} = ${quoteToml(v)}`),
      '',
    ];
    const base = text === '' || text.endsWith('\n') ? text : `${text}\n`;
    return base + (base.trim() ? '\n' : '') + block.join('\n');
  }
  let end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  for (const [k, v] of set) {
    const line = `${k} = ${quoteToml(v)}`;
    const re = new RegExp(`^\\s*${k}\\s*=`);
    const at = lines.slice(start + 1, end).findIndex((l) => re.test(l));
    if (at >= 0) {
      lines[start + 1 + at] = line;
    } else {
      let ins = end;
      while (ins > start + 1 && lines[ins - 1]!.trim() === '') ins--;
      lines.splice(ins, 0, line);
      end++;
    }
  }
  return lines.join('\n');
}

export function writeInit(plan: InitPlan, opts: { force: boolean }): void {
  if (fs.existsSync(plan.miseTomlPath) && !opts.force) {
    throw new Error(`mise.toml is there already: ${plan.miseTomlPath}. --force writes over it.`);
  }
  fs.writeFileSync(plan.miseTomlPath, plan.miseTomlContent, 'utf8');
}

export function renderPlanSummary(plan: InitPlan, opts: { verbose?: boolean } = {}): string {
  const verbose = opts.verbose === true;
  const mapped = plan.mappings.filter((m) => m.runCommand).length;
  const total = plan.mappings.length;
  const unmatched = plan.mappings.filter((m) => !m.runCommand).map((m) => m.verb);

  if (!verbose) {
    const lines: string[] = [];
    lines.push(
      `vdx init: stack=${plan.stack}${plan.stackOverridden ? ' (via --stack)' : ''}, ${mapped}/${total} verbs mapped`,
    );
    if (plan.primarySubpackage) lines.push(`  primary subpackage: ${plan.primarySubpackage}`);
    if (unmatched.length > 0) {
      lines.push(`  not mapped: ${unmatched.join(', ')} (add [tasks.X] in mise.toml manually)`);
    }
    return lines.join('\n') + '\n';
  }

  const lines: string[] = [];
  lines.push(`# vdx init plan`);
  lines.push('');
  lines.push(`- **Project**: ${plan.projectRoot}`);
  lines.push(`- **Stack**: ${plan.stack}${plan.stackOverridden ? ' (via --stack)' : ''}`);
  if (plan.primarySubpackage) {
    lines.push(`- **Primary subpackage**: ${plan.primarySubpackage}`);
  }
  if (plan.pkgManager) lines.push(`- **Package manager**: ${plan.pkgManager}`);
  lines.push(`- **Baseline**: ${plan.baseline}`);
  if (plan.warnings.length > 0) {
    lines.push('');
    lines.push('## ⚠ Warnings');
    lines.push('');
    for (const w of plan.warnings) lines.push(`- ${w}`);
  }
  if (Object.keys(plan.tools).length > 0) {
    const toolStr = Object.entries(plan.tools)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
    lines.push(`- **Tools**: ${toolStr}`);
  }
  lines.push('');
  lines.push('## Verb mappings');
  lines.push('');
  lines.push('| Verb | Native task | Reason | Generated `run` |');
  lines.push('|------|-------------|--------|-----------------|');
  for (const m of plan.mappings) {
    if (m.runCommand) {
      lines.push(`| \`${m.verb}\` | \`${m.nativeTask}\` | ${m.reason} | \`${m.runCommand}\` |`);
    } else {
      lines.push(`| \`${m.verb}\` | _(not found)_ | not-found | _(skipped)_ |`);
    }
  }
  lines.push('');
  const withAlts = plan.mappings.filter((m) => m.alternatives.length > 0);
  if (withAlts.length > 0) {
    lines.push('### Alternatives considered');
    lines.push('');
    for (const m of withAlts) {
      const alts = m.alternatives.map((a) => `\`${a}\``).join(', ');
      lines.push(`- \`${m.verb}\` chose \`${m.nativeTask}\` (${m.reason}); also matched: ${alts}`);
    }
    lines.push('');
  }
  if (unmatched.length > 0) {
    lines.push(`> Not mapped: ${unmatched.join(', ')}. Add \`[tasks.<verb>]\` to \`mise.toml\` by hand.`);
    lines.push('');
  }
  lines.push('## Generated mise.toml');
  lines.push('');
  lines.push('```toml');
  lines.push(plan.miseTomlContent);
  lines.push('```');
  return lines.join('\n') + '\n';
}
