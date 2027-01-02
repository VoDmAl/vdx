/**
 * Predicates of the site standard and of the path to users
 * (docs/new-project-standard.md, Р4, Р5, Р9):
 *
 * - `deploy_not_by_hand` — a Deployer recipe that no workflow on a push to main
 *   runs ships the working tree of whoever runs it, not a checked commit;
 * - `vercel_after_ci` — Vercel's git integration deploys every push unless a
 *   workflow does the deploy after the checks (or git deployments are off);
 * - `deploy_calls_task` — the recipe or the deploying workflow calls a Deployer
 *   task (`rollback`); its name in a comment or a message is no call;
 * - `deploy_smokes_url` — the deploy asks the site at the manifest's `url` and
 *   reads the answer: a CMS without a /healthz is smoke-tested by its own pages;
 * - `tracked_file_contains` — a pattern in any file git tracks, outside
 *   vendor/ and node_modules/ (templates live deep in a theme), Markdown aside:
 *   a note about the tags is not the tags;
 * - `live_share_card` — the home page at the manifest's `url`: it names the
 *   picture and its size (`tags`), the og:image is served by the site itself
 *   (`host`), and answers 200 image/png 1200×630 (`image`). Reads only; offline
 *   or without `url` — not checked.
 */
import { execFileSync } from 'node:child_process';
import { fileExists, readJson, readText, type Ctx } from './facts.ts';
import { readWorkflows } from './gha.ts';
import { at, str } from './narrow.ts';
import type { Args, No, Unknown, Verdict } from './predicates.ts';

/**
 * Every step of the workflows a push to main starts — masked ones too: "does CI run
 * the deploy" is not "does its failure fail the job" (`dep deploy:unlock … || true`
 * opens the sites' deploy step).
 */
function mainPushStepsAll(ctx: Ctx): Array<{ run?: string; uses?: string }> {
  return readWorkflows(ctx)
    .filter((wf) => wf.pushesMain)
    .flatMap((wf) => wf.jobs.flatMap((j) => j.steps));
}

function ciCommands(ctx: Ctx): string {
  return mainPushStepsAll(ctx)
    .map((s) => s.run ?? '')
    .join('\n');
}

function ciUses(ctx: Ctx): string {
  return mainPushStepsAll(ctx)
    .map((s) => s.uses ?? '')
    .join('\n');
}

export function deployNotByHand(_args: Args, ctx: Ctx): true | No {
  if (!fileExists(ctx, 'deploy.php')) return true;
  if (/\bdep\s+deploy\b/.test(ciCommands(ctx))) return true;
  return { no: 'deploy.php is run by hand: no workflow on a push to main runs `dep deploy`' };
}

const VERCEL_CONFIGS = ['vercel.json', '.vercel/project.json', 'apps/web/vercel.json'];

export function vercelAfterCi(_args: Args, ctx: Ctx): true | No {
  const config = VERCEL_CONFIGS.find((f) => fileExists(ctx, f));
  if (!config) return true;
  if (at(readJson(ctx, config), 'git', 'deploymentEnabled') === false) return true;
  if (/\bvercel\b[^\n]*\b(deploy|--prod)\b/.test(ciCommands(ctx)) || /vercel-action/.test(ciUses(ctx))) return true;
  return { no: `Vercel deploys every push (${config}), not after the checks` };
}

// --- what the deploy does, read from deploy.php and the workflows a push to main starts ---

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The recipe without its comments; a string keeps what looks like one (`'https://…'`). */
function recipeCode(ctx: Ctx): string {
  return (readText(ctx, 'deploy.php') ?? '').replace(
    /'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|\/\*[\s\S]*?\*\/|(?:\/\/|#(?!\[))[^\n]*/g,
    (m) => (/^['"]/.test(m) ? m : ''),
  );
}

/** The commands of the steps, without shell comments. */
const ciCode = (ctx: Ctx): string => ciCommands(ctx).replace(/(^|\s)#[^\n]*/g, '$1');

export function deployCallsTask(args: Args, ctx: Ctx): true | No {
  const task = str(args.task) ?? '';
  const name = `['"]${escapeRe(task)}['"]`;
  // `after('rollback', …)` hooks onto the task; only the second argument of a hook is run.
  const inRecipe = new RegExp(`\\binvoke\\(\\s*${name}|\\b(?:fail|after|before)\\(\\s*['"][^'"]+['"]\\s*,\\s*${name}`);
  const inStep = new RegExp(`^\\s*(?:php\\s+)?(?:\\S*/)?dep(?:\\s+-\\S+)*\\s+${escapeRe(task)}(?!\\S)`);
  if (inRecipe.test(recipeCode(ctx))) return true;
  if (
    ciCode(ctx)
      .split(/&&|\|\||;|\n|\|/)
      .some((c) => inStep.test(c))
  )
    return true;
  return { no: `no call of the Deployer task \`${task}\` in deploy.php or in a workflow on a push to main` };
}

/**
 * Lines of `code` that ask the site and read the answer: curl that fails on an HTTP
 * error or prints its code, at the site's address — written there, or held by a name
 * the code gave it (`set('public_url', …)`, `$base = get('public_url')`).
 */
function smokes(code: string, site: RegExp): boolean {
  const lines = code.split('\n');
  const names = new Set<string>();
  const holds = (line: string): boolean =>
    site.test(line) ||
    [...names].some((n) => new RegExp(`\\{\\{\\s*${n}\\s*\\}\\}|\\bget\\(\\s*['"]${n}['"]|\\$\\{?${n}\\b`).test(line));
  for (let before = -1; before !== names.size;) {
    before = names.size;
    for (const line of lines) {
      const name = line.match(/\bset\(\s*['"](\w+)['"]|\$(\w+)\s*=(?!=)|^\s*(?:export\s+)?(\w+)=/);
      if (name && holds(line)) names.add((name[1] ?? name[2] ?? name[3])!);
    }
  }
  return lines.some((l) => /\bcurl\b/.test(l) && /\s-[a-zA-Z]*f|\s--fail\b|http_code/.test(l) && holds(l));
}

export function deploySmokesUrl(_args: Args, ctx: Ctx): true | No {
  if (!ctx.url || !URL.canParse(ctx.url)) {
    return { no: 'no /healthz in the deploy, and no url in the manifest ([_.vdx] url) to look for a smoke test of' };
  }
  const host = new URL(ctx.url).host.replace(/^www\./, '');
  const site = new RegExp(`//(?:www\\.)?${escapeRe(host)}(?![\\w.:-])`);
  if (smokes(recipeCode(ctx), site) || smokes(ciCode(ctx), site)) return true;
  return { no: `no smoke test in the deploy: neither /healthz nor a checked request to ${host}` };
}

export function trackedFileContains(args: Args, ctx: Ctx): boolean {
  const pattern = str(args.pattern);
  if (!pattern) return false;
  try {
    execFileSync(
      'git',
      [
        '-C',
        ctx.projectRoot,
        'grep',
        '-q',
        '-I',
        '-E',
        pattern,
        '--',
        '.',
        ':(exclude,glob)**/vendor/**',
        ':(exclude,glob)**/node_modules/**',
        ':(exclude,glob)**/*.md',
      ],
      { stdio: ['ignore', 'ignore', 'ignore'] },
    );
    return true;
  } catch {
    // exit 1 — no match; outside git — nothing tracked
    return false;
  }
}

// --- the live share card ---

export interface PageProbe {
  status: number;
  /** The address after redirects: its host is the site's. */
  url: string;
  html: string;
}

export interface ImageProbe {
  status: number;
  type: string;
  width?: number;
  height?: number;
}

/** The content of the page's first `<meta property="…">` that has one. */
function metaContent(page: PageProbe, property: string): string | null {
  for (const tag of page.html.match(/<meta\b[^>]*>/gi) ?? []) {
    if (tag.match(/\bproperty\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase() !== property) continue;
    const content = tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1];
    if (content) return content;
  }
  return null;
}

/** The og:image of a page, absolute; null when it has none. */
function ogImage(page: PageProbe): string | null {
  const content = metaContent(page, 'og:image');
  if (!content) return null;
  try {
    return new URL(content.replace(/&amp;/g, '&'), page.url).href;
  } catch {
    return null;
  }
}

/** What the live answers say for `check`; `image` is the probe of the og:image, when one was asked. */
export function judgeShareCard(check: string, page: PageProbe, image: ImageProbe | null): true | No {
  if (page.status !== 200) return { no: `the home page answered ${page.status}` };
  const og = ogImage(page);
  if (!og) return { no: 'the home page has no og:image' };
  if (check === 'tags') {
    const missing = ['og:image:width', 'og:image:height'].filter((p) => metaContent(page, p) === null);
    return missing.length === 0 ? true : { no: `the home page has no ${missing.join(', ')}` };
  }
  if (check === 'host') {
    const site = new URL(page.url).host;
    const pic = new URL(og).host;
    return pic === site ? true : { no: `og:image is on ${pic}, the site is ${site}` };
  }
  if (!image) return { no: `og:image ${og} was not asked` };
  if (image.status !== 200) return { no: `og:image ${og} answered ${image.status}` };
  if (!image.type.startsWith('image/png')) return { no: `og:image ${og} is ${image.type || 'no type'}, not image/png` };
  if (image.width !== 1200 || image.height !== 630) {
    return { no: `og:image ${og} is ${image.width ?? '?'}×${image.height ?? '?'}, not 1200×630` };
  }
  return true;
}

// A child node does the request: the audit is synchronous and fetch is not (as hosting.ts).
const PROBE = `
const [mode, target] = process.argv.slice(1);
try {
  const r = await fetch(target, { redirect: 'follow', headers: { 'user-agent': 'vdx-audit' }, signal: AbortSignal.timeout(15000) });
  if (mode === 'page') {
    const html = (await r.text()).slice(0, 1 << 20);
    process.stdout.write(JSON.stringify({ status: r.status, url: r.url, html }));
  } else {
    const b = Buffer.from(await r.arrayBuffer());
    const png = b.length >= 24 && b.toString('latin1', 1, 4) === 'PNG';
    process.stdout.write(JSON.stringify({ status: r.status, type: r.headers.get('content-type') ?? '',
      ...(png ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : {}) }));
  }
} catch (e) {
  process.stdout.write(JSON.stringify({ error: String(e?.cause?.code ?? e?.cause?.message ?? e?.message ?? e) }));
}
`;

function probe(mode: 'page' | 'image', target: string): unknown {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', PROBE, mode, target], {
    encoding: 'utf8',
    timeout: 25_000,
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 4 << 20,
  });
  return JSON.parse(out);
}

/** The live probes of the site, once per context; unknown with the reason when they cannot be had. */
function liveProbes(ctx: Ctx): { page: PageProbe; image: ImageProbe | null } | Unknown {
  const key = 'site:live';
  if (ctx.cache.has(key)) return ctx.cache.get(key) as { page: PageProbe; image: ImageProbe | null } | Unknown;
  let result: { page: PageProbe; image: ImageProbe | null } | Unknown;
  try {
    const page = probe('page', ctx.url!);
    const err = str(at(page, 'error'));
    if (err) {
      result = { unknown: `the site did not answer: ${err}` };
    } else {
      const p = page as PageProbe;
      const og = p.status === 200 ? ogImage(p) : null;
      const img = og ? probe('image', og) : null;
      const imgErr = img ? str(at(img, 'error')) : undefined;
      result = imgErr
        ? { unknown: `og:image did not answer: ${imgErr}` }
        : { page: p, image: img as ImageProbe | null };
    }
  } catch (e) {
    result = { unknown: `the site was not asked: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` };
  }
  ctx.cache.set(key, result);
  return result;
}

export function liveShareCard(args: Args, ctx: Ctx): Verdict {
  if (!ctx.url) return { unknown: 'no url in the manifest ([_.vdx] url) — the live site is not known' };
  if (process.env.VDX_OFFLINE) return { unknown: 'VDX_OFFLINE is set — the site was not asked' };
  const live = liveProbes(ctx);
  if ('unknown' in live) return live;
  return judgeShareCard(str(args.check) ?? 'image', live.page, live.image);
}
