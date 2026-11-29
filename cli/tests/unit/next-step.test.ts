/**
 * «Что дальше» — audit names the step to the next level of every axis below its
 * target, the requirement in words and the rubric's hint (new-project-standard,
 * ТЗ Р1); the header names the set it scored with (Р7); an unknown stack is
 * "not checked", not excluded (Р8).
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { audit } from '../../src/audit.ts';
import type { Ctx } from '../../src/facts.ts';
import { nextStep } from '../../src/next-step.ts';
import { reportMarkdown } from '../../src/report.ts';
import type { Axis, Rubric } from '../../src/rubric.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function project(files: Record<string, string>, stack = 'php'): Ctx {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-next-'));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return { projectRoot: root, stack, cache: new Map() };
}

const MISE = (...tasks: string[]) => tasks.map((t) => `[tasks.${t}]\nrun = "echo ${t}"\n`).join('\n');

const lifecycle: Axis = {
  id: 'lifecycle-interface',
  class: 'critical',
  storage: 'level',
  default_target: 'L4',
  levels: {
    L1: { requires: { has_task_matching: '.+' } },
    L2: {
      requires: {
        at_least_n_of: {
          n: 3,
          predicates: [{ has_task: 'up' }, { has_task: 'test' }, { has_task: 'check' }, { has_task: 'fix' }],
        },
      },
      hint: 'mise tasks over the project scripts — vdx init writes them',
    },
  },
};

const docs: Axis = {
  id: 'docs',
  class: 'supporting',
  storage: 'level',
  default_target: 'L4',
  levels: {
    L1: { requires: { has_file: 'README.md' } },
    L2: {
      requires: {
        all_of: [
          { any_of: [{ has_file: 'CLAUDE.md' }, { has_file: 'AGENTS.md' }] },
          { any_of: [{ has_file: 'CHANGELOG.md' }, { has_file: 'PROJECT_CHANGELOG.md' }] },
        ],
      },
    },
  },
};

const analysis: Axis = {
  id: 'static-analysis',
  class: 'critical',
  storage: 'flags',
  default_target: 'L4',
  applies_to: ['php'],
  stack_implementations: {
    php: {
      flags: [
        { id: 'phpstan_present', weight: 1, predicate: { has_file: 'phpstan.neon' } },
        { id: 'phpstan_strict_rules', weight: 1, predicate: { has_file: 'strict.txt' } },
      ],
      level_thresholds: { L1: 0.1, L2: 0.6, L3: 0.9 },
      hint: 'phpstan with strict rules, as telegram.vorobyev.name',
    },
  },
};

describe('nextStep — the next level of an axis, in words', () => {
  it('at_least_n_of names how many more and which', () => {
    const c = project({ 'mise.toml': MISE('test', 'check') });
    expect(nextStep(lifecycle, c, 'L1')).toEqual({
      level: 'L2',
      requires: '1 more of: task `up` | task `fix`',
      hint: 'mise tasks over the project scripts — vdx init writes them',
    });
  });
  it('all_of names only what is missing', () => {
    const c = project({ 'README.md': '', 'CLAUDE.md': '' });
    expect(nextStep(docs, c, 'L1')).toEqual({
      level: 'L2',
      requires: 'one of (file `CHANGELOG.md` | file `PROJECT_CHANGELOG.md`)',
    });
  });
  it('a flags axis names the share it needs and the flags missing', () => {
    const c = project({ 'phpstan.neon': '' });
    expect(nextStep(analysis, c, 'L1')).toEqual({
      level: 'L2',
      requires: 'flags weighing 60% of the total (now 50%); missing: phpstan_strict_rules (weight 1)',
      hint: 'phpstan with strict rules, as telegram.vorobyev.name',
    });
  });
  it('nothing above the top level the axis defines', () => {
    const c = project({ 'README.md': '', 'CLAUDE.md': '', 'CHANGELOG.md': '' });
    expect(nextStep(docs, c, 'L2')).toBeUndefined();
  });
});

function rubric(axes: Axis[]): Rubric {
  return {
    schema_version: '0.3',
    metadata: { name: 'test', version: '1.20.1' },
    scoring: { formula: 'weighted_two_class', supporting_threshold: 0.8 },
    levels: {
      L0: { name: 'L0', description: '' },
      L1: { name: 'L1', description: '' },
      L2: { name: 'L2', description: '' },
      L3: { name: 'L3', description: '' },
      L4: { name: 'L4', description: '' },
    },
    axes,
  };
}

describe('audit — what next, the set it scored with, an unknown stack', () => {
  it('an axis below its target carries next; an aligned one does not', () => {
    const c = project({ 'mise.toml': MISE('test', 'check'), 'README.md': '' });
    const r = audit(rubric([lifecycle, { ...docs, default_target: 'L1' }]), c, [], 'x@v1.20.1');
    const byId = Object.fromEntries(r.per_axis.map((a) => [a.axis_id, a]));
    expect(byId['lifecycle-interface']!.next?.requires).toBe('1 more of: task `up` | task `fix`');
    expect(byId['docs']!.next).toBeUndefined();
    expect(r.scored_with).toBe('1.20.1');
  });
  it('an unknown stack: an axis for stacks is not checked, and its next names the stack', () => {
    const c = project({ 'README.md': '' }, 'unknown');
    const a = audit(rubric([analysis]), c, [], 'x').per_axis[0]!;
    expect(a.drift_kind).toBe('gap');
    expect(a.unknown?.level).toBe('L1');
    expect(a.unknown?.reason).toMatch(/stack unknown/);
    expect(a.next?.requires).toMatch(/vdx init --stack/);
  });
  it('an unknown stack: a library-only axis (applies_when) stays excluded', () => {
    const c = project({ 'README.md': '' }, 'unknown');
    const lib = { ...analysis, id: 'release-artifact', applies_when: { has_file: 'composer.json' } };
    expect(audit(rubric([lib]), c, [], 'x').per_axis[0]!.drift_kind).toBe('excluded');
  });
  it('a known stack the axis is not for stays excluded', () => {
    const c = project({}, 'node');
    expect(audit(rubric([analysis]), c, [], 'x').per_axis[0]!.drift_kind).toBe('excluded');
  });
});

describe('report — What next and the header', () => {
  it('lists what next, with the hint', () => {
    const c = project({ 'mise.toml': MISE('test', 'check') });
    const md = reportMarkdown(audit(rubric([lifecycle]), c, [], 'github.com/VoDmAl/vdx-rubric-vodmal@v1.20.1'));
    expect(md).toContain('## What next');
    expect(md).toContain(
      '- `lifecycle-interface` L2: 1 more of: task `up` | task `fix` — mise tasks over the project scripts — vdx init writes them',
    );
  });
  it('a manifest pinning another version: the header names both and the baseline to write', () => {
    const c = project({});
    const md = reportMarkdown(audit(rubric([docs]), c, [], 'github.com/VoDmAl/vdx-rubric-vodmal@v1.7.0'));
    expect(md).toContain('- **Scored with**: set v1.20.1 — the manifest names v1.7.0');
    expect(md).toContain('`baseline = "github.com/VoDmAl/vdx-rubric-vodmal@v1.20.1"`');
  });
  it('no manifest: the header says so and names vdx init', () => {
    const md = reportMarkdown(audit(rubric([docs]), project({}), [], 'file:///x/vdx-rubric.yaml'));
    expect(md).toContain('- **Scored with**: set v1.20.1 — no manifest names a baseline: `vdx init`');
  });
  it('the same version: no line beyond the baseline', () => {
    const c = project({});
    const md = reportMarkdown(audit(rubric([docs]), c, [], 'github.com/VoDmAl/vdx-rubric-vodmal@v1.20.1'));
    expect(md).not.toContain('Scored with');
  });
});
