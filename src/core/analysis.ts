/**
 * Analysis pipeline: runs kinematics, coverage, checks and comparison in one
 * place so the worker and the tests share exactly the same code path.
 */
import type {
  CheckItem,
  CompareResult,
  CoverageResult,
  LinkageResult,
  ReportData,
  ReportItem,
  WiperScheme,
  ZoneResult,
} from './types';
import { analyseLinkage } from './kinematics';
import { createSurface, type Surface } from './glass';
import { computeCoverage } from './coverage';
import { mechanismChecks } from './checks';
import { buildZones, computeStandardsPoints, pointInZone } from './standards';

export interface AnalysisResult {
  linkage: LinkageResult;
  coverage: CoverageResult;
  checks: CheckItem[];
  surface: Surface;
  schemeId: string;
  computeMs: { linkage: number; coverage: number; total: number };
  zones: ZoneResult[];
}

export function analyseScheme(scheme: WiperScheme, opts: { syStep?: number; stepDeg?: number } = {}): AnalysisResult {
  const t0 = now();
  const linkage = analyseLinkage(scheme.linkage, { stepDeg: opts.stepDeg ?? 1 });
  const t1 = now();
  const surface = createSurface(scheme.glass);
  const coverage = computeCoverage(scheme, surface, linkage, { syStep: opts.syStep ?? 0.0015 });
  const checks = mechanismChecks(scheme, linkage);
  const t2 = now();
  return {
    linkage,
    coverage,
    checks,
    surface,
    schemeId: scheme.id,
    computeMs: { linkage: t1 - t0, coverage: t2 - t1, total: t2 - t0 },
    zones: coverage.zones,
  };
}

export function coverageChecks(cov: CoverageResult): CheckItem[] {
  const items: CheckItem[] = [];
  for (const z of cov.zones) {
    items.push({
      id: `cover.${z.id}`,
      label: `${z.id} 区刮刷覆盖率`,
      value: z.percent,
      unit: '%',
      limit: z.requiredPercent,
      pass: z.percent + 1e-9 >= z.requiredPercent,
      severity: z.percent + 1e-9 >= z.requiredPercent ? 'pass' : 'fail',
      detail:
        `${z.id} 区面积 ${z.areaM2.toFixed(4)} m²,刮到 ${z.wipedM2.toFixed(4)} m²,覆盖率 ${z.percent.toFixed(2)} %,` +
        `要求 ≥ ${z.requiredPercent} %,计算误差 ±${z.errorPct.toFixed(3)} pp`,
    });
  }
  // total wiped fraction of the glass, informational
  const pct = cov.glassAreaM2 > 1e-9 ? (100 * cov.totalWipedM2) / cov.glassAreaM2 : 0;
  items.push({
    id: 'cover.total',
    label: '整块玻璃刮刷面积占比',
    value: pct,
    unit: '%',
    limit: null,
    pass: true,
    severity: 'info',
    detail: `整块玻璃 ${cov.glassAreaM2.toFixed(3)} m²,刮到 ${cov.totalWipedM2.toFixed(3)} m²`,
  });
  return items;
}

/* ------------------------------------------------------------------ */
/* Comparison                                                          */
/* ------------------------------------------------------------------ */

function sampleNearest(grid: CoverageResult['grid'], sx: number, sy: number): number {
  const i = Math.round(((sx - grid.sx0) / (grid.sx1 - grid.sx0)) * (grid.nu - 1));
  const j = Math.round(((sy - grid.sy0) / (grid.sy1 - grid.sy0)) * (grid.nv - 1));
  if (i < 0 || i >= grid.nu || j < 0 || j >= grid.nv) return 0;
  return grid.wiped[j * grid.nu + i];
}

/**
 * Overlay two schemes on a common chart grid. Cells are classified
 * base-only / other-only / both / neither, so the UI can highlight exactly
 * where one layout wins or loses. Zone bits come from the base scheme.
 */
export function compareSchemes(
  base: { scheme: WiperScheme; cov: CoverageResult },
  other: { scheme: WiperScheme; cov: CoverageResult },
): CompareResult {
  const gb = base.cov.grid;
  const go = other.cov.grid;
  const sx0 = Math.max(gb.sx0, go.sx0);
  const sy0 = Math.max(gb.sy0, go.sy0);
  const sx1 = Math.min(gb.sx1, go.sx1);
  const sy1 = Math.min(gb.sy1, go.sy1);
  const nu = Math.min(gb.nu, go.nu);
  const nv = Math.min(gb.nv, go.nv);
  const mask = new Uint8Array(nu * nv);
  const zoneMask = new Uint8Array(nu * nv);
  const stats = {
    coverA: [0, 0] as [number, number],
    coverB: [0, 0] as [number, number],
    loseA: 0,
    gainA: 0,
    loseB: 0,
    gainB: 0,
  };
  const surface = createSurface(base.scheme.glass);
  const pts = computeStandardsPoints(base.scheme.vehicle);
  const zones = buildZones(pts.V1, pts.V2, base.scheme.field.zones, base.scheme.vehicle.driverLeft);
  const du = (sx1 - sx0) / Math.max(1, nu - 1);
  const dv = (sy1 - sy0) / Math.max(1, nv - 1);

  for (let j = 0; j < nv; j++) {
    const sy = sy0 + j * dv;
    for (let i = 0; i < nu; i++) {
      const sx = sx0 + i * du;
      const wb = sampleNearest(gb, sx, sy) > 0.5 ? 1 : 0;
      const wo = sampleNearest(go, sx, sy) > 0.5 ? 1 : 0;
      const m = wb | (wo << 1);
      mask[j * nu + i] = m;
      const s = surface.sample(sx, sy);
      let zm = 0;
      if (s.valid) {
        for (const z of zones) {
          if (pointInZone(s.p, z)) {
            zm |= z.id === 'A' ? 1 : z.id === 'B' ? 2 : 4;
          }
        }
      }
      zoneMask[j * nu + i] = zm;
      const inA = (zm & 1) !== 0;
      const inB = (zm & 2) !== 0;
      if (inA) {
        if (wb && !wo) stats.loseA++;
        if (!wb && wo) stats.gainA++;
      }
      if (inB) {
        if (wb && !wo) stats.loseB++;
        if (!wb && wo) stats.gainB++;
      }
    }
  }
  return {
    baseId: base.scheme.id,
    otherId: other.scheme.id,
    baseName: base.scheme.name,
    otherName: other.scheme.name,
    sx0,
    sy0,
    sx1,
    sy1,
    nu,
    nv,
    mask,
    zoneMask,
    stats,
  };
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */

function fmt(v: number | null, unit: string, digits = 2): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return `${v.toFixed(digits)}${unit ? ' ' + unit : ''}`;
}

function limitStr(v: number | null, unit: string, cmp: '≥' | '≤' | '' = '≥'): string {
  if (v === null) return '—';
  return `${cmp}${v}${unit ? ' ' + unit : ''}`;
}

export function buildReport(
  scheme: WiperScheme,
  analysis: AnalysisResult,
  shots: Record<string, string> = {},
  benchmark?: ReportData['benchmark'],
): ReportData {
  const items: ReportItem[] = [];
  const push = (c: CheckItem, section: ReportItem['section'], shotKey?: string) => {
    items.push({
      id: c.id,
      section,
      label: c.label,
      value: fmt(c.value, c.unit),
      limit: c.id.startsWith('cover.') ? limitStr(c.limit, c.unit) : c.limit === null ? '—' : limitStr(c.limit, c.unit),
      pass: c.pass,
      severity: c.severity,
      detail: c.detail,
      shotKey,
    });
  };
  for (const c of coverageChecks(analysis.coverage)) push(c, '视野区', 'coverage');
  for (const c of analysis.checks) {
    const section: ReportItem['section'] = c.id.startsWith('wipe.') ? '刮刷' : c.id.startsWith('blade.') ? '刮刷' : '连杆机构';
    push(c, section, c.id.startsWith('mech.') ? 'linkage' : undefined);
  }
  // geometry sanity: spindle inside the glass, blade inside the glass
  items.push(...layoutItems(scheme));

  const failed = items.filter((i) => !i.pass && i.severity === 'fail').length;
  const warnings = items.filter((i) => i.severity === 'warn').length;
  const passed = items.filter((i) => i.pass).length;

  return {
    generatedAt: Date.now(),
    schemeId: scheme.id,
    schemeName: scheme.name,
    vehicle: scheme.vehicle.label,
    mechanism: scheme.linkage.kind === 'fourbar' ? '四连杆' : '对置式',
    items,
    summary: { total: items.length, failed, warnings, passed },
    zones: analysis.zones,
    linkage: analysis.linkage,
    benchmark,
    shots,
  };
}

function layoutItems(scheme: WiperScheme): ReportItem[] {
  const spindles = scheme.linkage.kind === 'fourbar' ? [scheme.linkage.spindle] : scheme.linkage.spindles;
  const surface = createSurface(scheme.glass);
  const b = surface.bounds();
  const items: ReportItem[] = [];
  spindles.forEach((sp, i) => {
    const inside =
      sp.at.sx >= b.sx0 - 0.02 && sp.at.sx <= b.sx1 + 0.02 && sp.at.sy >= b.sy0 - 0.02 && sp.at.sy <= b.sy1 + 0.02;
    items.push({
      id: `layout.spindle.${i}`,
      section: '布置',
      label: `刮臂轴位置 #${i + 1}`,
      value: `(${sp.at.sx.toFixed(2)}, ${sp.at.sy.toFixed(2)}) m`,
      limit: '玻璃附近',
      pass: inside,
      severity: inside ? 'pass' : 'warn',
      detail: inside ? '刮臂轴位于玻璃投影区内或紧邻边缘' : '刮臂轴离玻璃投影区较远,布置需复核',
    });
    // the blade reaches the far side of the pane if its outer radius covers
    // the distance from the pivot to the farthest glass corner
    const reach = sp.blade.outerRadius;
    const farthest = Math.max(
      Math.hypot(b.sx1 - sp.at.sx, b.sy0 - sp.at.sy),
      Math.hypot(b.sx1 - sp.at.sx, b.sy1 - sp.at.sy),
      Math.hypot(b.sx0 - sp.at.sx, b.sy0 - sp.at.sy),
      Math.hypot(b.sx0 - sp.at.sx, b.sy1 - sp.at.sy),
    );
    const covers = reach >= farthest * 0.85;
    items.push({
      id: `layout.bladeReach.${i}`,
      section: '布置',
      label: `刮片扫掠半径 #${i + 1}`,
      value: `${sp.blade.innerRadius.toFixed(2)}–${sp.blade.outerRadius.toFixed(2)} m`,
      limit: '—',
      pass: covers,
      severity: covers ? 'pass' : 'warn',
      detail: covers ? '扫掠半径足以覆盖玻璃主要区域' : '扫掠半径偏小,玻璃远端可能刮不到',
    });
  });
  return items;
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
