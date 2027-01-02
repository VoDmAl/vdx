import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as TOML from 'smol-toml';
import { planInit, renderPlanSummary, selectVerbTask } from '../../src/init.ts';
import { manifestTable } from '../../src/manifest.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(here, '..', 'fixtures');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-init-'));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return root;
}

const scripts = (...names: string[]) => JSON.stringify({ scripts: Object.fromEntries(names.map((n) => [n, 'true'])) });

describe('planInit: stack=unknown', () => {
  it('emits warning when autoDetectStack returns unknown without override', () => {
    const plan = planInit(path.join(FIXTURES, 'empty'));
    expect(plan.stack).toBe('unknown');
    expect(plan.stackOverridden).toBe(false);
    expect(plan.warnings.length).toBeGreaterThan(0);
    expect(plan.warnings[0]).toMatch(/unknown/);
    expect(plan.miseTomlContent).toMatch(/TODO\(vdx\)/);
  });

  it('respects --stack override and suppresses unknown warning', () => {
    const plan = planInit(path.join(FIXTURES, 'empty'), { stack: 'node' });
    expect(plan.stack).toBe('node');
    expect(plan.stackOverridden).toBe(true);
    expect(plan.warnings).toHaveLength(0);
    expect(plan.miseTomlContent).not.toMatch(/TODO\(vdx\)/);
    expect(plan.miseTomlContent).toMatch(/stack = "node"/);
  });
});

describe('planInit: stack=meta', () => {
  it('reports empty subpackages when none found', () => {
    const plan = planInit(path.join(FIXTURES, 'empty'), { stack: 'meta' });
    expect(plan.stack).toBe('meta');
    expect(plan.primarySubpackage).toBeNull();
    expect(plan.warnings.some((w) => /no nested manifest found/.test(w))).toBe(true);
  });

  it('resolves single subpackage and uses its tasks', () => {
    const plan = planInit(path.join(FIXTURES, 'meta-single-subpkg'), { stack: 'meta' });
    expect(plan.stack).toBe('meta');
    expect(plan.primarySubpackage).toBe('api');
    expect(plan.miseTomlContent).toMatch(/primary_subpackage = "api"/);
    const testMapping = plan.mappings.find((m) => m.verb === 'test');
    expect(testMapping?.runCommand).toBe('cd api && npm run test');
    const buildMapping = plan.mappings.find((m) => m.verb === 'build');
    expect(buildMapping?.runCommand).toBe('cd api && npm run build');
  });
});

describe('planInit: regular stacks (regression)', () => {
  it('node fixture detects vitest test task', () => {
    const plan = planInit(path.join(FIXTURES, 'node-with-vitest'));
    expect(plan.stack).toBe('node');
    expect(plan.stackOverridden).toBe(false);
    expect(plan.warnings).toHaveLength(0);
    const testMapping = plan.mappings.find((m) => m.verb === 'test');
    expect(testMapping?.runCommand).toBe('npm run test');
    expect(testMapping?.reason).toBe('exact');
  });
});

describe('planInit: where the manifest goes', () => {
  it('writes [_.vdx], the table mise leaves alone, and the reader finds it there', () => {
    const plan = planInit(path.join(FIXTURES, 'node-with-vitest'));
    expect(plan.miseTomlContent).toMatch(/^\[_\.vdx\]$/m);
    expect(plan.miseTomlContent).not.toMatch(/^\[vdx\]$/m);
    const found = manifestTable(TOML.parse(plan.miseTomlContent));
    expect(found?.place).toBe('_.vdx');
    expect(found?.table).toMatchObject({ schema_version: '0.2', stack: 'node' });
  });
});

describe('selectVerbTask: reason classification', () => {
  it('exact match wins, sibling aliases reported as alternatives', () => {
    const tasks = new Set(['build', 'build-prod', 'build-dev']);
    const r = selectVerbTask('build', tasks);
    expect(r.task).toBe('build');
    expect(r.reason).toBe('exact');
    expect(r.alternatives).toEqual(['build-dev', 'build-prod']);
  });

  it('alias fallback when verb name absent', () => {
    const tasks = new Set(['phpunit', 'vitest']);
    const r = selectVerbTask('test', tasks);
    expect(r.task).toBe('phpunit');
    expect(r.reason).toBe('alias');
    expect(r.alternatives).toContain('vitest');
  });

  it('prefix-group picks canonical hint (build:prod) via alias before prefix-group fires', () => {
    const tasks = new Set(['build:dev', 'build:prod', 'build:assets']);
    const r = selectVerbTask('build', tasks);
    expect(r.reason).toBe('alias');
    expect(r.task).toBe('build:prod');
    expect(r.alternatives).toEqual(['build:assets', 'build:dev']);
  });

  it('prefix-group fires when no alias matches', () => {
    const tasks = new Set(['build:cache', 'build:docs', 'build:db:migrations']);
    const r = selectVerbTask('build', tasks);
    expect(r.reason).toBe('prefix-group');
    expect(r.task).toBeTruthy();
    expect(r.alternatives.length).toBeGreaterThan(0);
  });

  it('suffix-group catches monorepo `server:test`', () => {
    const tasks = new Set(['server:test', 'docker:up']);
    const r = selectVerbTask('test', tasks);
    expect(r.task).toBe('server:test');
    expect(r.reason).toBe('suffix-group');
    expect(r.alternatives).toEqual([]);
  });

  it('suffix-group picks shortest when multiple monorepo packages have same verb', () => {
    const tasks = new Set(['server:test', 'admin-api:test']);
    const r = selectVerbTask('test', tasks);
    expect(r.reason).toBe('suffix-group');
    expect(r.task).toBe('server:test');
    expect(r.alternatives).toEqual(['admin-api:test']);
  });

  it('returns not-found when no candidate exists', () => {
    const tasks = new Set(['docker:up', 'docker:down']);
    const r = selectVerbTask('fix', tasks);
    expect(r.task).toBeNull();
    expect(r.reason).toBe('not-found');
    expect(r.alternatives).toEqual([]);
  });
});

describe('planInit: monorepo with server/ subdir', () => {
  it('maps verbs across root docker:* and server:test via suffix-group', () => {
    const plan = planInit(path.join(FIXTURES, 'node-monorepo-with-server'));
    const byVerb = Object.fromEntries(plan.mappings.map((m) => [m.verb, m]));
    expect(byVerb.up?.runCommand).toBe('npm run docker:up');
    expect(byVerb.up?.reason).toBe('alias');
    // The root has no script server:test; the one matched is `test` of server/package.json.
    expect(byVerb.test?.runCommand).toBe('cd server && npm run test');
    expect(byVerb.test?.reason).toBe('suffix-group');
    expect(byVerb.check?.runCommand).toBeNull();
    expect(byVerb.check?.reason).toBe('not-found');
  });
});

describe('planInit: the command calls the task where it is defined', () => {
  const runs = (files: Record<string, string>) =>
    Object.fromEntries(planInit(project(files)).mappings.map((m) => [m.verb, m.runCommand]));

  it('a PHP site with a frontend: build and test of package.json are npm scripts, not composer ones', () => {
    const files = {
      'composer.json': scripts('build:assets', 'build:prod', 'test:unit', 'test:e2e', 'check'),
      'package.json': scripts('build', 'test'),
      'package-lock.json': '{}',
    };
    expect(runs(files)).toMatchObject({ build: 'npm run build', test: 'npm run test', check: 'composer check' });
  });
  it('the lock file names the runner of package.json in a PHP project too', () => {
    const files = { 'composer.json': scripts('check'), 'package.json': scripts('build') };
    expect(runs({ ...files, 'yarn.lock': '' })).toMatchObject({ build: 'yarn build', check: 'composer check' });
    expect(runs({ ...files, 'pnpm-lock.yaml': '' })).toMatchObject({ build: 'pnpm run build' });
  });
  it('a Makefile target is called with make, whatever the stack', () => {
    const makefile = 'up:\n\tdocker compose up -d\ntest:\n\tgo test ./...\n';
    expect(runs({ 'go.mod': 'module x\n', Makefile: makefile })).toMatchObject({ up: 'make up', test: 'make test' });
    expect(runs({ 'composer.json': scripts('test'), Makefile: makefile })).toMatchObject({
      up: 'make up',
      test: 'composer test',
    });
  });
  it("a name two files define: the stack's own runner is chosen, the other is named in alternatives", () => {
    const both = { 'composer.json': scripts('test'), 'package.json': scripts('test'), 'package-lock.json': '{}' };
    const plan = planInit(project(both));
    const test = plan.mappings.find((m) => m.verb === 'test')!;
    expect(test.runCommand).toBe('composer test');
    expect(test.alternatives).toEqual(['npm run test']);
    expect(plan.miseTomlContent).toContain('# vdx: matched "test" via exact; alt: npm run test');
  });
  it('a script of server/package.json alone runs in server/', () => {
    const files = { 'package.json': scripts('docker:up'), 'server/package.json': scripts('test') };
    expect(runs(files)).toMatchObject({ up: 'npm run docker:up', test: 'cd server && npm run test' });
  });
  it('a task of the mise.toml that init writes over keeps its own command: calling it would call itself', () => {
    const files = { 'composer.json': scripts(), 'mise.toml': '[tasks.test]\nrun = "phpunit --testdox"\n' };
    expect(runs(files)).toMatchObject({ test: 'phpunit --testdox' });
  });
  it('a task of a subpackage is called with its own runner', () => {
    const files = { 'README.md': '', 'api/composer.json': scripts('test'), 'api/mise.toml': '[tasks.up]\nrun = "x"\n' };
    const plan = planInit(project(files), { stack: 'meta' });
    const byVerb = Object.fromEntries(plan.mappings.map((m) => [m.verb, m.runCommand]));
    expect(byVerb).toMatchObject({ test: 'cd api && composer test', up: 'cd api && mise run up' });
  });
});

describe('planInit: [tools] pins what the project runs on, or nothing', () => {
  const tools = (files: Record<string, string>) => planInit(project(files)).tools;

  it('no php: mise builds it from source, and >=8.2 is not a version', () => {
    const plan = planInit(project({ 'composer.json': '{"require":{"php":">=8.2"}}' }));
    expect(plan.tools).toEqual({});
    expect(plan.miseTomlContent).not.toContain('[tools]');
  });
  it('node: the version engines names', () => {
    const node = (v: string) => tools({ 'package.json': JSON.stringify({ engines: { node: v } }) });
    expect(node('22')).toEqual({ node: '22' });
    expect(node('22.11.0')).toEqual({ node: '22.11.0' });
    expect(node('22.x')).toEqual({ node: '22' });
    expect(node('^22.11.0')).toEqual({ node: '22' });
    expect(node('~22.11.0')).toEqual({ node: '22.11' });
  });
  it('node: an open range names the oldest that will do, not the one in use — no pin', () => {
    const node = (v: string) => tools({ 'package.json': JSON.stringify({ engines: { node: v } }) });
    for (const range of ['>=18', '>=18 <23', '18 || 20', '*', 'lts/*']) expect(node(range)).toEqual({});
  });
});

describe('vdx init speaks English', () => {
  it('the verbs it did not find: what to add, in the same language as the rest', () => {
    const text = renderPlanSummary(planInit(project({ 'composer.json': scripts('test') })), { verbose: true });
    expect(text).toContain('> Not mapped: up, down, build, check, fix. Add `[tasks.<verb>]` to `mise.toml` by hand.');
  });
  it('no Cyrillic in any plan: summary, warnings, the generated file', () => {
    const plans = [
      planInit(path.join(FIXTURES, 'empty')),
      planInit(path.join(FIXTURES, 'empty'), { stack: 'meta' }),
      planInit(path.join(FIXTURES, 'meta-single-subpkg'), { stack: 'meta' }),
      planInit(project({ 'a/composer.json': scripts('test'), 'b/package.json': scripts('test') })),
      planInit(project({ 'a/composer.json': '{}', 'b/composer.json': '{}' }), { stack: 'meta' }),
    ];
    for (const plan of plans) {
      const said = [renderPlanSummary(plan, { verbose: true }), renderPlanSummary(plan), ...plan.warnings].join('\n');
      expect(said).not.toMatch(/[а-яё]/i);
    }
  });
});
