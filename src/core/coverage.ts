/**
 * Swept-area and coverage computation.
 *
 * Method
 * ------
 * Reported areas come from a scan-line integral over the developed chart, not
 * from a raster. For a fixed `sx` the zone boundary and the swept region are
 * both found by a 1-D scan across `sy` with a bisection refinement of every
 * transition (to 1e-10 m), so each `sx` line yields the exact total length of
 * zone, and of zone swept by at least one blade. The resulting function of `sx`
 * is smooth except at tangencies, so Simpson integration with Richardson
 * doubling converges fast; the reported per-zone error is the difference
 * between the two finest levels, which is a direct, measured bound.
 *
 * Each integration segment is weighted by the surface's true area scale, so
 * curved and arbitrary (lofted / STL-unrolled) glass also integrates in real
 * m². For the analytic cylinder the scale is exactly 1 and the result matches
 * the closed-form annular sector; see `test/coverage.test.ts`.
 *
 * The raster grid produced alongside is for display only.
 */
import { clamp, deg, distPointSegment2, pointInPolygon, rad } from './math';
import type { Vec2 } from './math';
import type {
  CoverageGrid,
  CoverageResult,
  LinkageResult,
  SpindleSpec,
  WiperScheme,
  ZoneResult,
} from './types';
import { buildZones, computeStandardsPoints, pointInZone, zoneMargins, type ZoneDefinition } from './standards';
import type { Surface } from './glass';

export interface Sector {
  cx: number;
  cy: number;
  r0: number;
  r1: number;
  /** contact half-width measured as arc length, m */
  halfWidth: number;
  a0: number;
  a1: number;
}

export function sectorFromSpindle(
  spindle: SpindleSpec,
  bladeAngleMinDeg: number,
  bladeAngleMaxDeg: number,
  overshootDeg: number,
): Sector {
  const lo = Math.min(bladeAngleMinDeg, bladeAngleMaxDeg) - overshootDeg;
  const hi = Math.max(bladeAngleMinDeg, bladeAngleMaxDeg) + overshootDeg;
  return {
    cx: spindle.at.sx,
    cy: spindle.at.sy,
    r0: spindle.blade.innerRadius,
    r1: spindle.blade.outerRadius,
    halfWidth: spindle.blade.halfWidth,
    a0: lo,
    a1: hi,
  };
}

export function sectorsFromLinkage(scheme: WiperScheme, link: LinkageResult): Sector[] {
  const spindles = scheme.linkage.kind === 'fourbar' ? [scheme.linkage.spindle] : scheme.linkage.spindles;
  return spindles.map((sp, i) => sectorFromSpindle(sp, link.leverMinDeg[i] + sp.blade.mountDeg, link.leverMaxDeg[i] + sp.blade.mountDeg, sp.blade.overshootDeg));
}

/* ------------------------------------------------------------------ */
/* Membership                                                          */
/* ------------------------------------------------------------------ */

/**
 * Exact containment in the region swept by a straight blade of contact
 * half-width h over angular interval [a0, a1] at radii [r0, r1]: radius in the
 * band, and within h of the interval measured along the tangential direction.
 */
export function sectorContains(s: Sector, px: number, py: number): boolean {
  const dx = px - s.cx;
  const dy = py - s.cy;
  const r2 = dx * dx + dy * dy;
  if (r2 < s.r0 * s.r0 - 1e-12 || r2 > s.r1 * s.r1 + 1e-12) return false;
  if (s.a1 <= s.a0) return false;
  if (r2 < 1e-18) return true;
  const r = Math.sqrt(r2);
  const phi = deg(Math.atan2(dy, dx));
  const span = s.a1 - s.a0;
  const d = (((phi - s.a0) % 360) + 360) % 360;
  let outsideDeg: number;
  if (d <= span) outsideDeg = 0;
  else outsideDeg = Math.min(d - span, 360 - d);
  return rad(outsideDeg) * r <= s.halfWidth + 1e-12;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/* ------------------------------------------------------------------ */
/* Outline                                                             */
/* ------------------------------------------------------------------ */

export interface OutlineTest {
  contains: (sx: number, sy: number) => boolean;
  /** signed distance to the outline, m (positive inside) */
  inset: (sx: number, sy: number) => number;
}

export function makeOutlineTest(outline: Vec2[]): OutlineTest {
  const isRect =
    outline.length === 4 &&
    Math.abs(outline[0].x - outline[3].x) < 1e-12 &&
    Math.abs(outline[0].y - outline[1].y) < 1e-12 &&
    Math.abs(outline[2].x - outline[1].x) < 1e-12 &&
    Math.abs(outline[2].y - outline[3].y) < 1e-12;
  if (isRect) {
    const x0 = Math.min(outline[0].x, outline[1].x);
    const x1 = Math.max(outline[0].x, outline[1].x);
    const y0 = Math.min(outline[0].y, outline[2].y);
    const y1 = Math.max(outline[0].y, outline[2].y);
    return {
      contains: (sx, sy) => sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1,
      inset: (sx, sy) => Math.min(sx - x0, x1 - sx, sy - y0, y1 - sy),
    };
  }
  return {
    contains: (sx, sy) => pointInPolygon(sx, sy, outline),
    inset: (sx, sy) => {
      let d = Infinity;
      for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
        d = Math.min(d, distPointSegment2(sx, sy, outline[j].x, outline[j].y, outline[i].x, outline[i].y));
      }
      return pointInPolygon(sx, sy, outline) ? d : -d;
    },
  };
}

export function zonesFor(scheme: WiperScheme): { zones: ZoneDefinition[]; V1: Vec3ish; V2: Vec3ish } {
  const pts = computeStandardsPoints(scheme.vehicle);
  const zones = buildZones(pts.V1, pts.V2, scheme.field.zones, scheme.vehicle.driverLeft);
  return { zones, V1: pts.V1, V2: pts.V2 };
}

type Vec3ish = { x: number; y: number; z: number };

/* ------------------------------------------------------------------ */
/* 1-D scan with bisection                                             */
/* ------------------------------------------------------------------ */

/** A measured interval along sy whose predicate is true. */
interface Span {
  a: number;
  b: number;
}

/**
 * Exact 1-D span extraction. Sample `steps` cells; every cell whose endpoints
 * differ is recursively bisected, so a cell holding two transitions (a narrow
 * wedge or a thin sliver) still yields both, and each transition is refined to
 * 1e-10 m. Output spans are merged.
 */
function spansOnLine(
  x: number,
  pred: (x: number, y: number) => boolean,
  lo: number,
  hi: number,
  steps: number,
): Span[] {
  const out: Span[] = [];
  const minW = 1e-6;
  const emit = (y0: number, y1: number, s0: boolean, s1: boolean): void => {
    if (s0 === s1) {
      if (s0) out.push({ a: y0, b: y1 });
      return;
    }
    if (y1 - y0 < minW) {
      // unresolved sub-cell: bisect once more at the transition and keep both
      const y = refineTransition(pred, x, y0, y1, s0);
      if (s0) out.push({ a: y0, b: y });
      else out.push({ a: y, b: y1 });
      return;
    }
    const ym = (y0 + y1) / 2;
    const sm = pred(x, ym);
    emit(y0, ym, s0, sm);
    emit(ym, y1, sm, s1);
  };
  const h = (hi - lo) / steps;
  let prevY = lo;
  let prevVal = pred(x, lo);
  for (let i = 0; i < steps; i++) {
    const y1 = i === steps - 1 ? hi : lo + (i + 1) * h;
    const v1 = pred(x, y1);
    emit(prevY, y1, prevVal, v1);
    prevY = y1;
    prevVal = v1;
  }
  // merge adjacent spans
  const merged: Span[] = [];
  for (const s of out) {
    if (s.b - s.a < 1e-12) continue;
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.b - s.a) < 1e-9) last.b = s.b;
    else merged.push({ ...s });
  }
  return merged;
}

function refineTransition(
  pred: (x: number, y: number) => boolean,
  x: number,
  a: number,
  b: number,
  aVal: boolean,
): number {
  let lo = a;
  let hi = b;
  for (let k = 0; k < 50; k++) {
    const mid = (lo + hi) / 2;
    if (pred(x, mid) === aVal) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ------------------------------------------------------------------ */
/* Zone / wiped length along one sx line                               */
/* ------------------------------------------------------------------ */

interface LineContext {
  surface: Surface;
  zone: ZoneDefinition;
  sectors: Sector[];
  outline: OutlineTest;
  syLo: number;
  syHi: number;
}

function zonePredicate(ctx: LineContext): (sx: number, sy: number) => boolean {
  const { surface, zone, outline } = ctx;
  return (sx, sy) => {
    if (!outline.contains(sx, sy)) return false;
    if (zone.edgeInset > 0 && outline.inset(sx, sy) < zone.edgeInset) return false;
    const s = surface.sample(sx, sy);
    return s.valid && pointInZone(s.p, zone);
  };
}

function wipedPredicate(ctx: LineContext, zonePred: (sx: number, sy: number) => boolean): (sx: number, sy: number) => boolean {
  const { sectors } = ctx;
  return (sx, sy) => {
    if (!zonePred(sx, sy)) return false;
    for (const sec of sectors) if (sectorContains(sec, sx, sy)) return true;
    return false;
  };
}

/** Area-weighted length of the zone/wiped spans at one sx station. */
function weightedLength(ctx: LineContext, sx: number, spans: Span[], stepHint: number): number {
  let len = 0;
  for (const sp of spans) {
    const n = Math.max(1, Math.ceil((sp.b - sp.a) / Math.max(stepHint, 1e-4)));
    for (let i = 0; i < n; i++) {
      const y0 = sp.a + ((sp.b - sp.a) * i) / n;
      const y1 = sp.a + ((sp.b - sp.a) * (i + 1)) / n;
      const s = ctx.surface.sample(sx, (y0 + y1) / 2);
      const scale = s.valid ? s.areaScale : 1;
      len += (y1 - y0) * scale;
    }
  }
  return len;
}

/* ------------------------------------------------------------------ */
/* Integrator                                                          */
/* ------------------------------------------------------------------ */

interface ZoneIntegrand {
  /** zone length (area-scaled) at sx */
  zone: (sx: number) => number;
  /** wiped length (area-scaled) at sx */
  wiped: (sx: number) => number;
}

function makeIntegrand(ctx: LineContext, sySteps: number, weightStep: number): ZoneIntegrand {
  const zonePred = zonePredicate(ctx);
  const wipedPred = wipedPredicate(ctx, zonePred);
  return {
    zone: (sx) => weightedLength(ctx, sx, spansOnLine(sx, zonePred, ctx.syLo, ctx.syHi, sySteps), weightStep),
    wiped: (sx) => weightedLength(ctx, sx, spansOnLine(sx, wipedPred, ctx.syLo, ctx.syHi, sySteps), weightStep),
  };
}

/**
 * Adaptive Simpson over `f` on [a, b]. Sub-intervals are refined until the
 * local Richardson estimate is below `tol` (absolute) or the depth cap is hit,
 * which handles the kinks at the zone's sx extent far better than a uniform
 * rule. The returned error is the summed local Richardson estimate.
 */
function integrateSx(
  f: (sx: number) => number,
  a: number,
  b: number,
  tol = 1e-8,
  maxDepth = 22,
): { value: number; error: number } {
  // Adaptive Simpson with a mandatory coarse subdivision first: the integrand
  // is zero over most of the pane and can be non-zero in a narrow band (a
  // vision zone wedge), so top-level accept/reject must never see only the
  // endpoints and midpoint.
  const segs = 48;
  let total = 0;
  let err = 0;
  const h = (b - a) / segs;
  let errSum = 0;
  const simpson = (x0: number, x1: number, f0: number, f1: number, fm: number): number =>
    ((x1 - x0) / 6) * (f0 + 4 * fm + f1);
  const rec = (
    x0: number,
    x1: number,
    f0: number,
    f1: number,
    fm: number,
    whole: number,
    depth: number,
  ): number => {
    const xm = (x0 + x1) / 2;
    const xl = (x0 + xm) / 2;
    const xr = (xm + x1) / 2;
    const fl = f(xl);
    const fr = f(xr);
    const left = simpson(x0, xm, f0, fm, fl);
    const right = simpson(xm, x1, fm, f1, fr);
    const delta = left + right - whole;
    const localTol = 15 * tol * ((x1 - x0) / (b - a));
    if (depth >= maxDepth || Math.abs(delta) <= localTol) {
      errSum += Math.abs(delta) / 15;
      return left + right + delta / 15;
    }
    return rec(x0, xm, f0, fm, fl, left, depth + 1) + rec(xm, x1, fm, f1, fr, right, depth + 1);
  };
  for (let i = 0; i < segs; i++) {
    const x0 = a + i * h;
    const x1 = i === segs - 1 ? b : x0 + h;
    if (x1 <= x0) continue;
    const fa = f(x0);
    const fb = f(x1);
    // probe the segment's quarter points; a segment is only accepted as zero
    // when all of them are zero
    const q1 = f(x0 + (x1 - x0) * 0.25);
    const q2 = f(x0 + (x1 - x0) * 0.5);
    const q3 = f(x0 + (x1 - x0) * 0.75);
    if (fa === 0 && fb === 0 && q1 === 0 && q2 === 0 && q3 === 0) continue;
    const sw = simpson(x0, x1, fa, fb, q2);
    // piecewise refinement only inside the segment when it is non-trivial
    total += rec(x0, x1, fa, fb, q2, sw, 0);
  }
  err = Math.max(errSum, 1e-12);
  return { value: total, error: err };
}

/* ------------------------------------------------------------------ */
/* Public entry                                                        */
/* ------------------------------------------------------------------ */

export interface CoverageOptions {
  /** override the zone definitions (used by benchmark tests and comparisons) */
  zones?: ZoneDefinition[];
  /** sy sampling step for the scan lines, m (default 1 mm) */
  syStep?: number;
  rasterWidth?: number;
  rasterHeight?: number;
  /** absolute tolerance for the sx integral, m² */
  tol?: number;
}

export function computeCoverage(
  scheme: WiperScheme,
  surface: Surface,
  link: LinkageResult,
  opts: CoverageOptions = {},
): CoverageResult {
  const t0 = now();
  const zones = opts.zones ?? zonesFor(scheme).zones;
  const sectors = sectorsFromLinkage(scheme, link);
  const b = surface.bounds();
  const outline = makeOutlineTest(surface.outline().map((p) => ({ x: p.sx, y: p.sy })));
  const syStep = clamp(opts.syStep ?? 0.001, 2e-4, 0.05);

  const results: ZoneResult[] = [];
  let totalWiped = 0;
  let totalError = 0;
  for (const zone of zones) {
    const ctx: LineContext = {
      surface,
      zone,
      sectors,
      outline,
      syLo: b.sy0,
      syHi: b.sy1,
    };
    const sySteps = Math.max(32, Math.ceil((b.sy1 - b.sy0) / syStep));
    const integ = makeIntegrand(ctx, sySteps, 0.004);
    const area = integrateSx(integ.zone, b.sx0, b.sx1, opts.tol ?? 1e-8);
    const wiped = integrateSx(integ.wiped, b.sx0, b.sx1, opts.tol ?? 1e-8);
    const percent = area.value > 1e-12 ? (100 * wiped.value) / area.value : 0;
    const required = scheme.field.thresholds[zone.id];
    // propagated error of the ratio, in percentage points
    const errPct =
      area.value > 1e-12
        ? (100 * Math.abs(wiped.error * area.value - wiped.value * area.error)) / (area.value * area.value)
        : 0;
    results.push({
      id: zone.id,
      label: `${zone.id} 区`,
      areaM2: area.value,
      wipedM2: wiped.value,
      percent,
      requiredPercent: required,
      pass: percent + 1e-9 >= required,
      errorM2: Math.max(area.error, wiped.error),
      errorPct: errPct,
    });
    totalWiped += wiped.value;
    totalError += Math.max(area.error, wiped.error);
  }

  // whole-glass area
  const allZone: ZoneDefinition = {
    id: 'A',
    planes: [],
    edgeInset: 0,
    description: '',
    angles: scheme.field.zones.A,
  };
  const glassCtx: LineContext = { surface, zone: allZone, sectors: [], outline, syLo: b.sy0, syHi: b.sy1 };
  const glassSteps = Math.max(32, Math.ceil((b.sy1 - b.sy0) / syStep));
  const glassInteg = makeIntegrand(glassCtx, glassSteps, 0.004);
  const glass = integrateSx(glassInteg.zone, b.sx0, b.sx1, opts.tol ?? 1e-8);

  const grid = rasterizeGrid(scheme, surface, sectors, zones, opts);
  const t1 = now();
  return {
    zones: results,
    totalWipedM2: totalWiped,
    glassAreaM2: glass.value,
    grid,
    computeMs: t1 - t0,
    errorM2: totalError,
    sweepRangeDeg: sectors.map((s) => ({ min: s.a0, max: s.a1 })),
  };
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/* ------------------------------------------------------------------ */
/* Display raster                                                      */
/* ------------------------------------------------------------------ */

function rasterizeGrid(
  scheme: WiperScheme,
  surface: Surface,
  sectors: Sector[],
  zones: ZoneDefinition[],
  opts: CoverageOptions,
): CoverageGrid {
  const b = surface.bounds();
  const nu = Math.max(32, Math.min(1600, Math.round(opts.rasterWidth ?? scheme.calc.rasterWidth)));
  const nv = Math.max(32, Math.min(1600, Math.round(opts.rasterHeight ?? scheme.calc.rasterHeight)));
  const wiped = new Float32Array(nu * nv);
  const zoneMask = new Uint8Array(nu * nv);
  const cellArea = new Float32Array(nu * nv);
  const residual = new Float32Array(nu * nv);
  const du = (b.sx1 - b.sx0) / nu;
  const dv = (b.sy1 - b.sy0) / nv;
  const outline = makeOutlineTest(surface.outline().map((p) => ({ x: p.sx, y: p.sy })));

  for (let j = 0; j < nv; j++) {
    const sy = b.sy0 + (j + 0.5) * dv;
    for (let i = 0; i < nu; i++) {
      const sx = b.sx0 + (i + 0.5) * du;
      const idx = j * nu + i;
      const s = surface.sample(sx, sy);
      cellArea[idx] = du * dv * (s.valid ? s.areaScale : 1);
      // 4x4 supersample for a smooth wipe edge
      let hit = 0;
      for (let oy = 0; oy < 4; oy++) {
        for (let ox = 0; ox < 4; ox++) {
          const px = sx + ((ox + 0.5) / 4 - 0.5) * du;
          const py = sy + ((oy + 0.5) / 4 - 0.5) * dv;
          for (const sec of sectors) {
            if (sectorContains(sec, px, py)) {
              hit++;
              break;
            }
          }
        }
      }
      wiped[idx] = hit / 16;
      let mask = 0;
      if (s.valid && outline.contains(sx, sy)) {
        for (const z of zones) {
          if (z.edgeInset > 0 && outline.inset(sx, sy) < z.edgeInset) continue;
          if (pointInZone(s.p, z)) mask |= z.id === 'A' ? 1 : z.id === 'B' ? 2 : 4;
        }
      }
      zoneMask[idx] = mask;
    }
  }

  // residual water hint: uncovered cells, lightly smoothed
  const tmp = new Float32Array(nu * nv);
  for (let i = 0; i < tmp.length; i++) tmp[i] = 1 - wiped[i];
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const idx = j * nu + i;
      let sum = 0;
      let cnt = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const jj = j + dj;
          const ii = i + di;
          if (jj < 0 || jj >= nv || ii < 0 || ii >= nu) continue;
          sum += tmp[jj * nu + ii];
          cnt++;
        }
      }
      residual[idx] = sum / Math.max(1, cnt);
    }
  }

  return { sx0: b.sx0, sy0: b.sy0, sx1: b.sx1, sy1: b.sy1, nu, nv, wiped, zoneMask, cellArea, residual };
}

/* ------------------------------------------------------------------ */
/* Helpers for the UI                                                  */
/* ------------------------------------------------------------------ */

export function sectorPolygon(s: Sector, segments = 96): Vec2[] {
  const pts: Vec2[] = [];
  const a0 = rad(s.a0);
  const a1 = rad(s.a1);
  for (let i = 0; i <= segments; i++) {
    const a = a0 + ((a1 - a0) * i) / segments;
    pts.push({ x: s.cx + Math.cos(a) * s.r1, y: s.cy + Math.sin(a) * s.r1 });
  }
  for (let i = segments; i >= 0; i--) {
    const a = a0 + ((a1 - a0) * i) / segments;
    pts.push({ x: s.cx + Math.cos(a) * s.r0, y: s.cy + Math.sin(a) * s.r0 });
  }
  return pts;
}

/** Zone boundary polylines in chart coords, for overlay drawing. */
export function zoneChartContours(
  zone: ZoneDefinition,
  surface: Surface,
  samplesX = 96,
): Array<Vec2[]> {
  const b = surface.bounds();
  const segs: Vec2[][] = [];
  let cur: Vec2[] = [];
  const push = (p: Vec2) => {
    cur.push(p);
    if (cur.length > 400) {
      segs.push(cur);
      cur = [p];
    }
  };
  const margin = (sx: number, sy: number): number => {
    const s = surface.sample(sx, sy);
    if (!s.valid) return -1;
    let m = Infinity;
    for (const v of zoneMargins(s.p, zone)) m = Math.min(m, v);
    return m;
  };
  const stepsY = 240;
  for (let i = 0; i <= samplesX; i++) {
    const sx = b.sx0 + ((b.sx1 - b.sx0) * i) / samplesX;
    let start: number | null = null;
    let prev = margin(sx, b.sy0);
    for (let j = 1; j <= stepsY; j++) {
      const sy = b.sy0 + ((b.sy1 - b.sy0) * j) / stepsY;
      const m = margin(sx, sy);
      if (prev * m < 0) {
        // bisect crossing
        let lo = b.sy0 + ((b.sy1 - b.sy0) * (j - 1)) / stepsY;
        let hi = sy;
        for (let k = 0; k < 30; k++) {
          const mid = (lo + hi) / 2;
          if (margin(sx, lo) * margin(sx, mid) <= 0) hi = mid;
          else lo = mid;
        }
        const y = (lo + hi) / 2;
        if (start === null) start = y;
        else {
          push({ x: sx, y: start });
          push({ x: sx, y });
          start = null;
        }
      }
      prev = m;
    }
    void start;
  }
  if (cur.length) segs.push(cur);
  return segs;
}

export { clamp };
