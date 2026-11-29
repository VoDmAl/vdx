import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGISTRY } from '../../src/predicates.ts';
import type { Ctx } from '../../src/facts.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(here, '..', 'fixtures');

function mkCtx(fixture: string, stack = 'node'): Ctx {
  return {
    projectRoot: path.join(FIXTURES, fixture),
    stack,
    cache: new Map(),
  };
}

describe('has_file', () => {
  it('returns true for existing file', () => {
    expect(REGISTRY.has_file!({ path: 'package.json' }, mkCtx('node-with-vitest'))).toBe(true);
  });
  it('returns true for existing directory', () => {
    expect(REGISTRY.has_file!({ path: 'tests' }, mkCtx('node-with-vitest'))).toBe(true);
  });
  it('returns false for missing path', () => {
    expect(REGISTRY.has_file!({ path: 'nonexistent.json' }, mkCtx('node-with-vitest'))).toBe(false);
  });
  it('returns false in empty project', () => {
    expect(REGISTRY.has_file!({ path: 'package.json' }, mkCtx('empty'))).toBe(false);
  });
  // APFS finds `Tests` for `tests`, ext4 does not: the level must not depend on the machine.
  it('takes each segment in the case it is written', () => {
    const ctx = mkCtx('node-with-vitest');
    expect(REGISTRY.has_file!({ path: 'Package.json' }, ctx)).toBe(false);
    expect(REGISTRY.has_file!({ path: 'Tests/.gitkeep' }, ctx)).toBe(false);
    expect(REGISTRY.has_file!({ path: './tests/.gitkeep' }, ctx)).toBe(true);
    expect(REGISTRY.file_contains!({ path: 'PACKAGE.JSON', pattern: '"vitest"' }, ctx)).toBe(false);
  });
});

describe('has_task', () => {
  it('finds task from package.json scripts', () => {
    expect(REGISTRY.has_task!({ task: 'test' }, mkCtx('node-with-vitest'))).toBe(true);
  });
  it('returns false for missing task', () => {
    expect(REGISTRY.has_task!({ task: 'deploy' }, mkCtx('node-with-vitest'))).toBe(false);
  });
});

describe('has_task_matching', () => {
  it('matches by regex', () => {
    expect(REGISTRY.has_task_matching!({ pattern: '^test:' }, mkCtx('node-with-vitest'))).toBe(true);
  });
  it('returns false for no match', () => {
    expect(REGISTRY.has_task_matching!({ pattern: '^deploy:' }, mkCtx('node-with-vitest'))).toBe(false);
  });
  it('survives invalid regex', () => {
    expect(REGISTRY.has_task_matching!({ pattern: '[invalid(' }, mkCtx('node-with-vitest'))).toBe(false);
  });
});

describe('package_present', () => {
  it('npm devDependency', () => {
    expect(REGISTRY.package_present!({ name: 'vitest', ecosystem: 'npm' }, mkCtx('node-with-vitest'))).toBe(true);
  });
  it('npm dependency', () => {
    expect(REGISTRY.package_present!({ name: 'lodash', ecosystem: 'npm' }, mkCtx('node-with-vitest'))).toBe(true);
  });
  it('ecosystem any falls through to all', () => {
    expect(REGISTRY.package_present!({ name: 'vitest', ecosystem: 'any' }, mkCtx('node-with-vitest'))).toBe(true);
  });
  it('composer dependency', () => {
    expect(
      REGISTRY.package_present!({ name: 'phpstan/phpstan', ecosystem: 'composer' }, mkCtx('php-with-phpstan', 'php')),
    ).toBe(true);
  });
  it('missing package', () => {
    expect(REGISTRY.package_present!({ name: 'nonexistent', ecosystem: 'npm' }, mkCtx('node-with-vitest'))).toBe(false);
  });
});

describe('package_present anywhere — a manifest of the repository, not only the root (new-project-standard, Р6)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  /** A git repository with these files tracked; `untracked` stay on disk only. */
  function repo(files: Record<string, string>, untracked: Record<string, string> = {}): Ctx {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-anywhere-'));
    dirs.push(root);
    for (const [rel, body] of Object.entries({ ...files, ...untracked })) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), body);
    }
    execFileSync('git', ['-C', root, 'init', '-q']);
    if (Object.keys(files).length > 0) execFileSync('git', ['-C', root, 'add', '--', ...Object.keys(files)]);
    return { projectRoot: root, stack: 'php', cache: new Map() };
  }
  const composer = (req: Record<string, string>) => JSON.stringify({ require: req });
  const SENTRY = { name: 'sentry/sentry', ecosystem: 'composer', anywhere: true };

  it('a CMS plugin that requires the SDK counts; without anywhere it does not', () => {
    const c = repo({
      'composer.json': composer({ 'getgrav/grav-core': '*' }),
      'user/plugins/sentry/composer.json': composer({ 'sentry/sentry': '^4.19' }),
    });
    expect(REGISTRY.package_present!(SENTRY, c)).toBe(true);
    expect(REGISTRY.package_present!({ name: 'sentry/sentry', ecosystem: 'composer' }, c)).toBe(false);
  });
  it('package.json of a subfolder counts for npm', () => {
    const c = repo({ 'web/package.json': JSON.stringify({ dependencies: { '@sentry/node': '^8' } }) });
    expect(REGISTRY.package_present!({ name: '@sentry/node', ecosystem: 'npm', anywhere: true }, c)).toBe(true);
  });
  it('vendor/ and node_modules/ are other projects, even tracked', () => {
    const c = repo({
      'vendor/acme/lib/composer.json': composer({ 'sentry/sentry': '*' }),
      'node_modules/x/package.json': JSON.stringify({ dependencies: { '@sentry/node': '*' } }),
    });
    expect(REGISTRY.package_present!(SENTRY, c)).toBe(false);
    expect(REGISTRY.package_present!({ name: '@sentry/node', ecosystem: 'npm', anywhere: true }, c)).toBe(false);
  });
  it('an untracked manifest is not the repository', () => {
    const c = repo({ 'composer.json': composer({}) }, { 'scratch/composer.json': composer({ 'sentry/sentry': '*' }) });
    expect(REGISTRY.package_present!(SENTRY, c)).toBe(false);
  });
  it('outside git it reads the root, as without anywhere', () => {
    expect(
      REGISTRY.package_present!(
        { name: 'phpstan/phpstan', ecosystem: 'composer', anywhere: true },
        mkCtx('php-with-phpstan', 'php'),
      ),
    ).toBe(true);
  });
});

describe('file_contains', () => {
  it('matches pattern in file', () => {
    expect(REGISTRY.file_contains!({ path: 'package.json', pattern: '"vitest"' }, mkCtx('node-with-vitest'))).toBe(
      true,
    );
  });
  it('returns false when pattern absent', () => {
    expect(
      REGISTRY.file_contains!({ path: 'package.json', pattern: 'nonexistent-token' }, mkCtx('node-with-vitest')),
    ).toBe(false);
  });
  it('returns false for missing file', () => {
    expect(REGISTRY.file_contains!({ path: 'missing.json', pattern: 'x' }, mkCtx('node-with-vitest'))).toBe(false);
  });
  it('accepts paths[] form', () => {
    expect(
      REGISTRY.file_contains!(
        { paths: ['missing.json', 'package.json'], pattern: '"vitest"' },
        mkCtx('node-with-vitest'),
      ),
    ).toBe(true);
  });
});

describe('tsc_flag', () => {
  it('strict: true matches when set', () => {
    expect(REGISTRY.tsc_flag!({ name: 'strict', equals: true }, mkCtx('node-with-vitest'))).toBe(true);
  });
  it('default equals: true', () => {
    expect(REGISTRY.tsc_flag!({ name: 'strict' }, mkCtx('node-with-vitest'))).toBe(true);
  });
  it('false when flag absent', () => {
    expect(REGISTRY.tsc_flag!({ name: 'noUncheckedIndexedAccess', equals: true }, mkCtx('node-with-vitest'))).toBe(
      false,
    );
  });
  it('false when tsconfig missing', () => {
    expect(REGISTRY.tsc_flag!({ name: 'strict' }, mkCtx('empty'))).toBe(false);
  });
});

describe('phpstan_level_at_least', () => {
  it('reads max level', () => {
    expect(REGISTRY.phpstan_level_at_least!({ n: 9 }, mkCtx('php-with-phpstan', 'php'))).toBe(true);
  });
  it('level threshold gate', () => {
    expect(REGISTRY.phpstan_level_at_least!({ n: 10 }, mkCtx('php-with-phpstan', 'php'))).toBe(false);
  });
  it('returns false when phpstan config missing', () => {
    expect(REGISTRY.phpstan_level_at_least!({ n: 1 }, mkCtx('empty'))).toBe(false);
  });
});

describe('always_true / command_succeeds / config_value', () => {
  it('always_true', () => {
    expect(REGISTRY.always_true!({}, mkCtx('empty'))).toBe(true);
  });
  it('command_succeeds is a stub returning false', () => {
    expect(REGISTRY.command_succeeds!({}, mkCtx('empty'))).toBe(false);
  });
  it('config_value: present on existing path', () => {
    expect(REGISTRY.config_value!({ path: 'package.json', jsonpath: 'name' }, mkCtx('node-with-vitest'))).toBe(true);
  });
  it('config_value: equals match', () => {
    expect(
      REGISTRY.config_value!(
        { path: 'package.json', jsonpath: 'name', equals: 'fixture-node-with-vitest' },
        mkCtx('node-with-vitest'),
      ),
    ).toBe(true);
  });
  it('config_value: missing path returns false', () => {
    expect(REGISTRY.config_value!({ path: 'package.json', jsonpath: 'no.such.key' }, mkCtx('node-with-vitest'))).toBe(
      false,
    );
  });
});
