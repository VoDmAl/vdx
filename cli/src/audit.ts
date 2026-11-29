import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Rubric, LevelName } from './rubric.ts';
import { findSubPackages, stackForDir, type Ctx } from './facts.ts';
import { evalPredicate } from './evaluator.ts';
import type { Override, VdxManifest } from './manifest.ts';
import { evalAxisDetailed, projectLevel, type AxisResult } from './scoring.ts';
import { cloneCheck } from './clone-checks.ts';
import { nextStep } from './next-step.ts';

/** An axis for stacks, in a project whose stack vdx does not know: not checked, and the way out (Р8). */
const STACK_UNKNOWN = 'stack unknown — the axis is for stacks';
const NAME_THE_STACK = 'the stack in the manifest: vdx init --stack <php|node|go|python|meta>';

function levelToInt(L: LevelName): number {
  return parseInt(L.slice(1), 10);
}

export interface AuditResult {
  baseline: string;
  stack: string;
  achieved_level: LevelName;
  per_axis: Array<AxisResult & { suppressed?: boolean; override_target?: LevelName }>;
  overrides: Override[];
  expired_overrides: string[];
  primary_subpackage?: string;
  /** `metadata.version` of the rubric the levels come from; the manifest's baseline may name another. */
  scored_with?: string;
  /** The project's class from the manifest, whose targets the axes took. */
  kind?: string;
}

/**
 * Резолвит ctx для stack-specific осей (с `applies_to`). Источник subpackage:
 *   1. manifest.primary_subpackage (explicit) — если папка существует.
 *   2. findSubPackages() auto-detect — только у корня без своего манифеста стека:
 *      ровно один subpackage совпадает с ctx.stack, или он в репо один. Корень со
 *      своим манифестом — сам проект; папка рядом с манифестом — снимок, инструмент
 *      или вендоренное дерево (vorobyev.name 2026-11-11: брался `legacy/`).
 *   3. fallback на root ctx.
 *
 * Возвращает `{ ctx, relPath }` где relPath — относительный путь либо null
 * (если subpackage не разрезолвился — будем использовать root). Файл, которого
 * нет в subpackage, ищется в корне (`fallbackRoot`): `.github/` и `.gitignore`
 * у репо одни.
 */
function resolveSubpackageCtx(ctx: Ctx, manifest: VdxManifest | null): { ctx: Ctx; relPath: string | null } {
  let relPath: string | null = null;
  let subpackageStack: string | null = null;

  if (manifest?.primary_subpackage) {
    const p = manifest.primary_subpackage;
    const abs = path.join(ctx.projectRoot, p);
    if (fs.existsSync(abs)) {
      relPath = p;
      subpackageStack = stackForDir(abs);
    } else {
      process.stderr.write(`warning: primary_subpackage "${p}" does not exist — falling back to root\n`);
    }
  } else if (stackForDir(ctx.projectRoot) === null) {
    const subs = findSubPackages(ctx.projectRoot);
    const matching = subs.filter((s) => s.stack === ctx.stack);
    if (matching.length === 1) {
      relPath = matching[0]!.relPath;
      subpackageStack = matching[0]!.stack;
    } else if (matching.length === 0 && subs.length === 1) {
      // O33: single sub-package with a stack different from ctx.stack —
      // adopt it so applies_to-axes for that stack can evaluate.
      relPath = subs[0]!.relPath;
      subpackageStack = subs[0]!.stack;
    }
  }

  if (!relPath) return { ctx, relPath: null };
  return {
    ctx: {
      projectRoot: path.join(ctx.projectRoot, relPath),
      stack: subpackageStack ?? ctx.stack,
      cache: new Map(),
      fallbackRoot: ctx.projectRoot,
    },
    relPath,
  };
}

/**
 * Ctx осей без `applies_to`. Корень мета-репо (без своего манифеста стека)
 * дочитывает недостающие файлы из subpackage: `engines` в `cli/package.json`
 * — тоже про воспроизводимость всего репо. У корня со своим манифестом
 * подстановки нет.
 */
function rootAxisCtx(ctx: Ctx, subpackage: Ctx, relPath: string | null): Ctx {
  if (!relPath || stackForDir(ctx.projectRoot) !== null) return ctx;
  return { ...ctx, cache: new Map(), fallbackRoot: subpackage.projectRoot };
}

export function audit(
  rubric: Rubric,
  ctx: Ctx,
  overrides: Override[],
  baselineRef: string,
  manifest: VdxManifest | null = null,
): AuditResult {
  const suppressed = new Set<string>();
  const overrideByAxis = new Map<string, Override>();
  const expired: string[] = [];
  const today = new Date().toISOString().slice(0, 10);

  for (const ov of overrides) {
    overrideByAxis.set(ov.axis, ov);
    if (ov.suppress) suppressed.add(ov.axis);
    if (ov.until && ov.until < today) expired.push(ov.axis);
  }

  // The class and the live site, from the manifest, for every axis context (Р2, Р5).
  const fromManifest = {
    ...(manifest?.kind ? { kind: manifest.kind } : {}),
    ...(manifest?.url ? { url: manifest.url } : {}),
  };
  const withManifest = { ...ctx, ...fromManifest };
  const resolved = resolveSubpackageCtx(withManifest, manifest);
  const subpackageCtx = { ...resolved.ctx, ...fromManifest };
  const subpackagePath = resolved.relPath;
  const rootCtx = rootAxisCtx(withManifest, subpackageCtx, subpackagePath);
  // A class's targets stand in for the axes' defaults; an override still wins (Р3).
  const classTargets = manifest?.kind ? rubric.kinds?.[manifest.kind]?.targets : undefined;
  const targetOf = (axis: Rubric['axes'][number]): LevelName =>
    (overrideByAxis.get(axis.id)?.target as LevelName) ?? classTargets?.[axis.id] ?? axis.default_target;

  const perAxis: AuditResult['per_axis'] = [];
  for (const axis of rubric.axes) {
    if (suppressed.has(axis.id)) {
      perAxis.push({
        axis_id: axis.id,
        class: axis.class,
        achieved: 'L0',
        target: targetOf(axis),
        drift_kind: 'aligned',
        suppressed: true,
      });
      continue;
    }
    const evalCtx = axis.applies_to ? subpackageCtx : rootCtx;
    // A library-only axis (applies_when) stays excluded in a project that is no library, stack or not.
    if (
      axis.applies_to &&
      evalCtx.stack === 'unknown' &&
      !(axis.applies_when && !evalPredicate(axis.applies_when, evalCtx))
    ) {
      perAxis.push({
        axis_id: axis.id,
        class: axis.class,
        achieved: 'L0',
        target: targetOf(axis),
        drift_kind: 'gap',
        unknown: { level: 'L1', reason: STACK_UNKNOWN },
        next: { level: 'L1', requires: NAME_THE_STACK },
      });
      continue;
    }
    if (axis.applies_to && !axis.applies_to.includes(evalCtx.stack)) {
      perAxis.push({
        axis_id: axis.id,
        class: axis.class,
        achieved: 'L0',
        target: targetOf(axis),
        drift_kind: 'excluded',
      });
      continue;
    }
    if (axis.applies_when && !evalPredicate(axis.applies_when, evalCtx)) {
      perAxis.push({
        axis_id: axis.id,
        class: axis.class,
        achieved: 'L0',
        target: targetOf(axis),
        drift_kind: 'excluded',
      });
      continue;
    }
    const { achieved, not_required, unknown, not_met } = evalAxisDetailed(axis, evalCtx);
    const ov = overrideByAxis.get(axis.id);
    const target = targetOf(axis);
    const drift: 'aligned' | 'gap' | 'over' =
      levelToInt(achieved) === levelToInt(target)
        ? 'aligned'
        : levelToInt(achieved) < levelToInt(target)
          ? 'gap'
          : 'over';
    const entry: AuditResult['per_axis'][number] = {
      axis_id: axis.id,
      class: axis.class,
      achieved,
      target,
      drift_kind: drift,
    };
    if (ov?.target) entry.override_target = ov.target as LevelName;
    if (not_required) entry.not_required = not_required;
    if (unknown) entry.unknown = unknown;
    if (not_met) entry.not_met = not_met;
    if (drift === 'gap') {
      const next = nextStep(axis, evalCtx, achieved);
      if (next) entry.next = next;
    }
    if (axis.clone_check) {
      const c = cloneCheck(axis.clone_check, ctx.projectRoot);
      if (c && c.status !== 'ok') entry.note = c.remedy ? `${c.message} → ${c.remedy}` : c.message;
    }
    perAxis.push(entry);
  }

  const overall = projectLevel(perAxis, rubric, suppressed);

  const result: AuditResult = {
    baseline: baselineRef,
    stack: ctx.stack,
    achieved_level: overall,
    per_axis: perAxis,
    overrides,
    expired_overrides: expired,
    scored_with: rubric.metadata.version,
    ...(manifest?.kind ? { kind: manifest.kind } : {}),
  };
  if (subpackagePath) result.primary_subpackage = subpackagePath;
  return result;
}
