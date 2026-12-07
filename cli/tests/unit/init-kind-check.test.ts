/**
 * Release 4 of the project standard (docs/new-project-standard.md, «Как audit
 * становится обязательным»): `vdx init --kind/--url` writes the class into the
 * manifest — into an existing mise.toml only the [_.vdx] block — and
 * `vdx audit --check` gives the plugin's hook one line: a project with a class
 * below its standard, a young repository without a manifest; silence otherwise.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as TOML from 'smol-toml';
import { auditCheck } from '../../src/audit-check.ts';
import { applyManifestKeys, planInit } from '../../src/init.ts';
import type { Axis, Rubric } from '../../src/rubric.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function dir(files: Record<string, string> = {}, opts: { git?: boolean; firstCommitAt?: string } = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-r4-'));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  if (opts.git) {
    execFileSync('git', ['-C', root, 'init', '-q']);
    if (opts.firstCommitAt) {
      const env = {
        ...process.env,
        GIT_AUTHOR_DATE: opts.firstCommitAt,
        GIT_COMMITTER_DATE: opts.firstCommitAt,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.org',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.org',
      };
      execFileSync('git', ['-C', root, 'commit', '-q', '--allow-empty', '--no-verify', '-m', 'first'], { env });
    }
  }
  return root;
}

const vdxTable = (text: string): Record<string, unknown> =>
  (TOML.parse(text) as { _: { vdx: Record<string, unknown> } })._.vdx;

describe('vdx init --kind --url', () => {
  it('a new mise.toml carries the class and the address', () => {
    const plan = planInit(dir({ 'composer.json': '{"scripts":{"test":"phpunit"}}' }), {
      kind: 'site',
      url: 'https://www.example.org',
    });
    expect(vdxTable(plan.miseTomlContent)).toMatchObject({ kind: 'site', url: 'https://www.example.org' });
  });
  it('an existing manifest: the keys are set in [_.vdx], tasks and comments stay', () => {
    const before = [
      '# my tasks',
      '[tasks.test]',
      'run = "composer test"',
      '',
      '[_.vdx]',
      'schema_version = "0.2"',
      'baseline = "github.com/VoDmAl/vdx-rubric-vodmal@v1.7.0"',
      'stack = "php"',
      'kind = "sandbox"',
      '',
      '[_.vdx.success_path]',
      'last_verified = "2026-10-24"',
      '',
    ].join('\n');
    const after = applyManifestKeys(before, { kind: 'site', url: 'https://www.example.org' }, 'php');
    expect(after).toContain('# my tasks');
    expect(after).toContain('[tasks.test]');
    const t = vdxTable(after);
    expect(t).toMatchObject({ kind: 'site', url: 'https://www.example.org', stack: 'php' });
    expect(after.match(/^kind = /gm)).toHaveLength(1);
    expect((t['success_path'] as Record<string, unknown>)['last_verified']).toBe('2026-10-24');
  });
  it('mise.toml without a manifest: a [_.vdx] block is appended, the tasks stay', () => {
    const after = applyManifestKeys('[tasks.test]\nrun = "composer test"\n', { kind: 'site' }, 'php');
    expect(after).toContain('[tasks.test]');
    expect(vdxTable(after)).toMatchObject({ kind: 'site', stack: 'php', schema_version: '0.2' });
  });
});

const docsAxis: Axis = {
  id: 'docs',
  class: 'supporting',
  storage: 'level',
  default_target: 'L4',
  levels: { L1: { requires: { has_file: 'README.md' } }, L2: { requires: { has_file: 'CLAUDE.md' } } },
};
const liveAxis: Axis = {
  id: 'site-share-card',
  class: 'supporting',
  storage: 'level',
  default_target: 'L3',
  applies_when: { manifest_kind: 'site' },
  levels: { L1: { requires: { live_share_card: { check: 'host' } } } },
};

function rubric(axes: Axis[]): Rubric {
  return {
    schema_version: '0.3',
    metadata: { name: 'test', version: '1.21.0' },
    scoring: { formula: 'weighted_two_class', supporting_threshold: 0.8 },
    levels: {
      L0: { name: 'L0', description: '' },
      L1: { name: 'L1', description: '' },
      L2: { name: 'L2', description: '' },
      L3: { name: 'L3', description: '' },
      L4: { name: 'L4', description: '' },
    },
    kinds: { site: { targets: { docs: 'L2', 'site-share-card': 'L1' } } },
    axes,
  };
}

const manifest = (extra: string) =>
  `[_.vdx]\nschema_version = "0.2"\nbaseline = "github.com/VoDmAl/vdx-rubric-vodmal@v1.21.0"\nstack = "php"\n${extra}`;

describe('vdx audit --check', () => {
  it('a site below its standard: one line, the first axis and its step', () => {
    const root = dir({ 'mise.toml': manifest('kind = "site"\n'), 'README.md': '' });
    const line = auditCheck(root, rubric([docsAxis]));
    expect(line).toMatch(/below the `site` standard on 1 axis/);
    expect(line).toContain('`docs` L2: file `CLAUDE.md`');
    expect(line).toContain('vdx audit');
  });
  it('at the standard: silent', () => {
    const root = dir({ 'mise.toml': manifest('kind = "site"\n'), 'README.md': '', 'CLAUDE.md': '' });
    expect(auditCheck(root, rubric([docsAxis]))).toBeNull();
  });
  it('a level that could not be checked is not "below": the live site without url', () => {
    const root = dir({ 'mise.toml': manifest('kind = "site"\n'), 'README.md': '', 'CLAUDE.md': '' });
    expect(auditCheck(root, rubric([docsAxis, liveAxis]))).toBeNull();
  });
  it('a manifest without a class: silent — an old project is not pushed', () => {
    const root = dir({ 'mise.toml': manifest(''), 'README.md': '' });
    expect(auditCheck(root, rubric([docsAxis]))).toBeNull();
  });
  it('a young repository without a manifest: the line names vdx init --kind', () => {
    expect(auditCheck(dir({}, { git: true }), rubric([docsAxis]))).toMatch(
      /new project without a vdx manifest.*vdx init --kind/,
    );
    const recent = new Date(Date.now() - 3 * 86400_000).toISOString();
    expect(auditCheck(dir({}, { git: true, firstCommitAt: recent }), rubric([docsAxis]))).toMatch(/vdx init --kind/);
  });
  it('the line names the classes of the set, a class the set adds too', () => {
    const r = rubric([docsAxis]);
    r.kinds = { site: {}, sandbox: {}, content: {} };
    expect(auditCheck(dir({}, { git: true }), r)).toContain(
      '`vdx init --kind <site|sandbox|content> [--url <address>]`',
    );
  });
  it('an old repository without a manifest, or no repository: silent', () => {
    expect(auditCheck(dir({}, { git: true, firstCommitAt: '2020-01-01T00:00:00Z' }), rubric([docsAxis]))).toBeNull();
    expect(auditCheck(dir({ 'README.md': '' }), rubric([docsAxis]))).toBeNull();
  });
});
