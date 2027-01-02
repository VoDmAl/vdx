/**
 * The axes of the bundled set as sites without Docker, Traefik or a template of
 * their own meet them (set v1.29.0, docs/tasks/new-project-standard, DL #14): a
 * level asks for the thing, not for a file one stack happens to keep it in.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { audit } from '../../src/audit.ts';
import { BUNDLED_RUBRIC_PATH } from '../../src/defaults.ts';
import type { Ctx } from '../../src/facts.ts';
import { loadRubric } from '../../src/rubric.ts';

const rubric = loadRubric(BUNDLED_RUBRIC_PATH);
const url = 'https://www.example.org';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** The audit of a site made of `files`, one entry per axis; `home` is what its live home page answered, no request goes out. */
function site(files: Record<string, string>, home?: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-set-'));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  execFileSync('git', ['-C', root, 'init', '-q']);
  if (Object.keys(files).length > 0) execFileSync('git', ['-C', root, 'add', '-f', '--', ...Object.keys(files)]);
  const ctx: Ctx = { projectRoot: root, stack: 'php', cache: new Map(), kind: 'site', url };
  if (home !== undefined) {
    vi.stubEnv('VDX_OFFLINE', undefined);
    ctx.cache.set('site:live', { page: { status: 200, url, html: home }, image: null });
    ctx.cache.set('hosting:branch-requires-checks', { unknown: 'not asked in a test' });
  }
  const result = audit(rubric, ctx, [], 'x', { kind: 'site', url });
  return Object.fromEntries(result.per_axis.map((a) => [a.axis_id, a]));
}

const composer = (require: Record<string, string>) => JSON.stringify({ type: 'project', require });

describe('the bundled set on a site', () => {
  it('shared-infra-drift is about a local copy of Traefik: excluded without one', () => {
    expect(site({ 'README.md': '' })['shared-infra-drift']!.drift_kind).toBe('excluded');
    expect(site({ 'misc/traefik-global/README.md': '' })['shared-infra-drift']).toMatchObject({ achieved: 'L1' });
  });

  it('reproducibility L1: a project that vdx up starts, without Docker', () => {
    const mise = '[tasks.up]\nrun = "php artisan dev"\n';
    expect(site({ 'mise.toml': mise, 'composer.json': composer({ php: '^8.4' }) })['reproducibility']).toMatchObject({
      achieved: 'L3',
    });
  });

  it('observability: monolog comes with the framework, the SDK with its Laravel package', () => {
    expect(site({ 'composer.json': composer({ 'laravel/framework': '^13' }) })['observability']!.achieved).toBe('L2');
    expect(site({ 'composer.json': composer({ 'symfony/monolog-bundle': '^3' }) })['observability']!.achieved).toBe(
      'L2',
    );
    expect(
      site({ 'composer.json': composer({ 'laravel/framework': '^13', 'sentry/sentry-laravel': '^4' }) })[
        'observability'
      ]!.achieved,
    ).toBe('L3');
  });

  it('secrets-config L2: Symfony keeps the sample in the committed .env, the values in .env.local', () => {
    const symfony = { '.env': 'APP_ENV=dev\n', 'composer.json': composer({ 'symfony/framework-bundle': '^7' }) };
    expect(site({ ...symfony, '.gitignore': '/vendor/\n/.env.local\n' })['secrets-config']!.achieved).toBe('L2');
    expect(site({ ...symfony, '.gitignore': '/vendor/\n' })['secrets-config']!.achieved).toBe('L1');
    expect(site({ '.env': '', '.gitignore': '/.env.local\n' })['secrets-config']!.achieved).toBe('L1');
  });

  it('shared-infra L1: a service behind Traefik publishes no ports', () => {
    const compose = 'services:\n  app:\n    labels: ["traefik.enable=true"]\n';
    expect(site({ 'docker-compose.yml': compose })['shared-infra']!.achieved).toBe('L2');
  });

  it('site-deploy L2: the smoke test of the home page at the url of the manifest, no /healthz', () => {
    const recipe = "<?php\nrun('curl -fsS https://www.example.org/');\n";
    expect(site({ 'deploy.php': recipe })['site-deploy']).toMatchObject({ achieved: 'L2' });
    expect(site({ 'deploy.php': '<?php\n' })['site-deploy']).toMatchObject({ achieved: 'L1' });
  });

  it('site-deploy L3: a call of rollback; the word and deploy:rollback are not', () => {
    const recipe = (back: string) => `<?php\nrun('curl -fsS https://www.example.org/healthz');\n${back}\n`;
    expect(site({ 'deploy.php': recipe("invoke('rollback');") })['site-deploy']!.achieved).toBe('L3');
    expect(site({ 'deploy.php': recipe("invoke('deploy:rollback'); // rollback") })['site-deploy']!.achieved).toBe(
      'L2',
    );
  });

  it('site-share-card L1: the tags in a tracked template, or on the live home page', () => {
    const tags =
      '<meta property="og:image" content="https://cdn.example.net/a.jpg">' +
      '<meta property="og:image:width" content="800"><meta property="og:image:height" content="592">';
    expect(site({ 'page.php': tags })['site-share-card']!.achieved).toBe('L1');
    expect(site({ 'README.md': '' }, tags)['site-share-card']!.achieved).toBe('L1');
    expect(site({ 'README.md': '' }, '<html></html>')['site-share-card']).toMatchObject({
      achieved: 'L0',
      not_met: { level: 'L1', reason: 'the home page has no og:image' },
    });
  });

  it('site-share-card with no tags in the files, offline: not checked, rather than L0', () => {
    expect(site({ 'README.md': '' })['site-share-card']!.unknown).toMatchObject({ level: 'L1' });
  });
});
