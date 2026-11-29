/**
 * The project's class (`kind` in the manifest) and the site standard
 * (docs/new-project-standard.md, Р2–Р5, Р9): `manifest_kind`, the targets of
 * `kinds.<class>`, every path to users waiting for a check, the share card.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { audit } from '../../src/audit.ts';
import { isUnknown } from '../../src/evaluator.ts';
import type { Ctx } from '../../src/facts.ts';
import { REGISTRY } from '../../src/predicates.ts';
import { judgeShareCard } from '../../src/site.ts';
import type { Axis, Rubric } from '../../src/rubric.ts';

/** The reason of a "no" verdict, or null for any other answer. */
const reason = (v: unknown): string | null => (v !== null && typeof v === 'object' && 'no' in v ? String(v.no) : null);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>, extra: Partial<Ctx> = {}, git = true): Ctx {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-site-'));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  if (git) {
    execFileSync('git', ['-C', root, 'init', '-q']);
    if (Object.keys(files).length > 0) execFileSync('git', ['-C', root, 'add', '--', ...Object.keys(files)]);
  }
  return { projectRoot: root, stack: 'php', cache: new Map(), ...extra };
}

const deployWorkflow = (deployCmd: string) => `
name: Automatic Deployment
on: { push: { branches: [master] } }
jobs:
  testing:
    runs-on: ubuntu-latest
    steps:
      - run: composer test
  deployment:
    needs: testing
    runs-on: [self-hosted, s02]
    steps:
      - run: ${deployCmd}
`;

describe('manifest_kind', () => {
  it('matches the kind the manifest names, and nothing without one', () => {
    expect(REGISTRY.manifest_kind!({ kind: 'site' }, repo({}, { kind: 'site' }))).toBe(true);
    expect(REGISTRY.manifest_kind!({ kind: 'site' }, repo({}, { kind: 'sandbox' }))).toBe(false);
    expect(REGISTRY.manifest_kind!({ kind: 'site' }, repo({}))).toBe(false);
  });
});

describe('deploy_not_by_hand — a Deployer recipe CI does not run ships the working tree', () => {
  it('deploy.php that a workflow on a push to main runs is not by hand', () => {
    const c = repo({
      'deploy.php': '<?php',
      '.github/workflows/deploy.yml': deployWorkflow('vendor/bin/dep deploy production'),
    });
    expect(REGISTRY.deploy_not_by_hand!({}, c)).toBe(true);
  });
  it('a deploy step opened by a masked unlock still runs the deploy from CI', () => {
    const step = `|\n          vendor/bin/dep deploy:unlock production || true\n          vendor/bin/dep deploy production -vvv`;
    const c = repo({ 'deploy.php': '<?php', '.github/workflows/deploy.yml': deployWorkflow(step) });
    expect(REGISTRY.deploy_not_by_hand!({}, c)).toBe(true);
  });
  it('deploy.php and no workflow running it is by hand, with the reason', () => {
    const v = REGISTRY.deploy_not_by_hand!({}, repo({ 'deploy.php': '<?php' }));
    expect(reason(v)).toMatch(/deploy\.php.*by hand/);
  });
  it('no recipe — nothing by hand', () => {
    expect(REGISTRY.deploy_not_by_hand!({}, repo({ 'README.md': '' }))).toBe(true);
  });
});

describe('vercel_after_ci — Vercel deploying every push is a path past the checks', () => {
  it('vercel.json and no workflow deploying to Vercel: no, with the reason', () => {
    const v = REGISTRY.vercel_after_ci!({}, repo({ 'vercel.json': '{}' }));
    expect(reason(v)).toMatch(/Vercel deploys every push/);
  });
  it('a workflow that deploys to Vercel after the checks', () => {
    const c = repo({ 'vercel.json': '{}', '.github/workflows/deploy.yml': deployWorkflow('npx vercel deploy --prod') });
    expect(REGISTRY.vercel_after_ci!({}, c)).toBe(true);
  });
  it('git deployments switched off in vercel.json', () => {
    expect(REGISTRY.vercel_after_ci!({}, repo({ 'vercel.json': '{"git":{"deploymentEnabled":false}}' }))).toBe(true);
  });
  it('no Vercel — nothing to say', () => {
    expect(REGISTRY.vercel_after_ci!({}, repo({}))).toBe(true);
  });
});

describe('tracked_file_contains — any tracked file, outside vendor/ and node_modules/', () => {
  it('a template deep in a theme counts', () => {
    const c = repo({
      'user/themes/x/templates/partials/og.html.twig': '<meta property="og:image:width" content="1200">',
    });
    expect(REGISTRY.tracked_file_contains!({ pattern: 'og:image:width' }, c)).toBe(true);
  });
  it('vendor/ does not, nor an untracked file', () => {
    const c = repo({ 'vendor/a/b.twig': 'og:image:width' });
    fs.writeFileSync(path.join(c.projectRoot, 'loose.twig'), 'og:image:width');
    expect(REGISTRY.tracked_file_contains!({ pattern: 'og:image:width' }, c)).toBe(false);
  });
});

describe('live_share_card — needs the url, asks the live site', () => {
  it('no url in the manifest: not checked, and why', () => {
    const v = REGISTRY.live_share_card!({ check: 'image' }, repo({}));
    expect(isUnknown(v) && v.unknown).toMatch(/no url in the manifest/);
  });
  it('VDX_OFFLINE: not checked', () => {
    const before = process.env.VDX_OFFLINE;
    process.env.VDX_OFFLINE = '1';
    try {
      const v = REGISTRY.live_share_card!({ check: 'host' }, repo({}, { url: 'https://example.org' }));
      expect(isUnknown(v) && v.unknown).toMatch(/VDX_OFFLINE/);
    } finally {
      if (before === undefined) delete process.env.VDX_OFFLINE;
      else process.env.VDX_OFFLINE = before;
    }
  });
});

describe('judgeShareCard — what the live answers mean', () => {
  const page = (html: string, url = 'https://www.example.org/') => ({ status: 200, url, html });
  const OG = '<meta property="og:image" content="/og/home.png?v=1">';
  it('host: the picture on the site host, any path', () => {
    expect(judgeShareCard('host', page(OG), null)).toBe(true);
    const signed = '<meta property="og:image" content="https://www.example.org/og-image?_hash=a&pageId=1">';
    expect(judgeShareCard('host', page(signed), null)).toBe(true);
  });
  it('host: the generator host is not the site', () => {
    const gen = '<meta property="og:image" content="https://og-image-generator-vodmal.vercel.app/api/x/default">';
    expect(reason(judgeShareCard('host', page(gen), null))).toMatch(/og-image-generator-vodmal\.vercel\.app/);
  });
  it('no og:image on the home page', () => {
    expect(judgeShareCard('host', page('<html></html>'), null)).toEqual({ no: 'the home page has no og:image' });
  });
  it('image: 200, image/png, 1200×630', () => {
    expect(judgeShareCard('image', page(OG), { status: 200, type: 'image/png', width: 1200, height: 630 })).toBe(true);
    expect(
      reason(judgeShareCard('image', page(OG), { status: 200, type: 'image/jpeg', width: 1200, height: 630 })),
    ).toMatch(/image\/jpeg/);
    expect(
      reason(judgeShareCard('image', page(OG), { status: 200, type: 'image/png', width: 800, height: 600 })),
    ).toMatch(/800×600/);
  });
});

const axis = (id: string): Axis => ({
  id,
  class: 'supporting',
  storage: 'level',
  default_target: 'L4',
  levels: { L1: { requires: { has_file: 'README.md' } }, L2: { requires: { has_file: 'docs' } } },
});

function rubric(): Rubric {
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
    kinds: { site: { description: 'a site', targets: { docs: 'L1' } } },
    axes: [axis('docs'), { ...axis('site-only'), applies_when: { manifest_kind: 'site' } }],
  };
}

describe('audit — the class from the manifest', () => {
  it('a site: the target from kinds.site, the site-only axis evaluated, kind in the result', () => {
    const r = audit(rubric(), repo({ 'README.md': '' }), [], 'x', { kind: 'site', url: 'https://example.org' });
    const byId = Object.fromEntries(r.per_axis.map((a) => [a.axis_id, a]));
    expect(byId['docs']).toMatchObject({ achieved: 'L1', target: 'L1', drift_kind: 'aligned' });
    expect(byId['site-only']!.drift_kind).not.toBe('excluded');
    expect(r.kind).toBe('site');
  });
  it('no kind: default targets, the site-only axis excluded', () => {
    const r = audit(rubric(), repo({ 'README.md': '' }), [], 'x', null);
    const byId = Object.fromEntries(r.per_axis.map((a) => [a.axis_id, a]));
    expect(byId['docs']!.target).toBe('L4');
    expect(byId['site-only']!.drift_kind).toBe('excluded');
  });
});
