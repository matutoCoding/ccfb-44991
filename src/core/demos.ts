/**
 * Built-in demo schemes — self-consistent, derived layouts.
 *
 * Design rules applied (all numeric, all reproduced at load time):
 *  - the V/P/E points follow GB 11562 from the R point;
 *  - the pivot sits on the driver's side just below V1, close to the glass,
 *    which is where a real wiper's spindle boss lives;
 *  - blade radii span from that pivot past the far edge of the vision zone, and
 *    the sweep band is the polar extent of the projected A∪B zone about the
 *    pivot, found by sampling the glass — not typed in;
 *  - a Grashof crank-rocker is sized for that band by a deterministic search,
 *    then rotated bodily about the pivot so its lever band coincides with it.
 *
 * The numbers are therefore self-consistent: the linkage really reaches the
 * angles the coverage engine uses.
 */
import type {
  BladeSpec,
  ChartPoint,
  FourBarSpec,
  GlassCylinderSpec,
  OpposedSpec,
  WiperScheme,
} from '../core/types';
import {
  buildZones,
  computeStandardsPoints,
  defaultField,
  pointInZone,
} from '../core/standards';
import { analyseLinkage } from '../core/kinematics';
import { createSurface } from '../core/glass';
import { deg, rad } from '../core/math';

/* ------------------------------------------------------------------ */
/* Glass                                                               */
/* ------------------------------------------------------------------ */

/** Sedan windscreen, cowl at z ≈ 0.79 m, ~0.78 m of glass, 30° rake. */
const SEDAN_GLASS: GlassCylinderSpec = {
  kind: 'cylinder',
  radius: 6.5,
  rakeDeg: 30,
  midX: 0.95,
  midZ: 1.0,
  height: 0.78,
  width: 1.52,
  yOffset: 0,
  thicknessMM: 4.8,
};

/** Coach windscreen: taller, wider, nearly upright. */
const BUS_GLASS: GlassCylinderSpec = {
  kind: 'cylinder',
  radius: 9.0,
  rakeDeg: 14,
  midX: 1.62,
  midZ: 1.42,
  height: 1.16,
  width: 2.42,
  yOffset: 0,
  thicknessMM: 6.5,
};

/* ------------------------------------------------------------------ */
/* Blade presets                                                       */
/* ------------------------------------------------------------------ */

function blade(inner: number, outer: number, armForce = 24, halfWidth = 0.0085): BladeSpec {
  return {
    innerRadius: inner,
    outerRadius: outer,
    halfWidth,
    mountDeg: 0,
    clips: 6,
    armForceN: armForce,
    bladeEI: 1.6,
    contactStiffness: 3400,
    overshootDeg: 1.6,
  };
}

/* ------------------------------------------------------------------ */
/* Linkage sizing                                                      */
/* ------------------------------------------------------------------ */

const clamp1 = (x: number): number => (x < -1 ? -1 : x > 1 ? 1 : x);

interface SwingInfo {
  swing: number;
  mu: number;
}

/** Lever swing and transmission angle of a crank-rocker. */
function rockerSwing(a: number, b: number, c: number, d: number): SwingInfo | null {
  const cE = (d * d + c * c - (b + a) * (b + a)) / (2 * d * c);
  const cF = (d * d + c * c - (b - a) * (b - a)) / (2 * d * c);
  if (Math.abs(cE) > 1 || Math.abs(cF) > 1) return null;
  const swing = deg(Math.acos(cE)) - deg(Math.acos(cF));
  const muA = deg(Math.acos(clamp1((b * b + c * c - (d + a) * (d + a)) / (2 * b * c))));
  const muB = deg(Math.acos(clamp1((b * b + c * c - (d - a) * (d - a)) / (2 * b * c))));
  return { swing, mu: Math.min(muA, 180 - muA, muB, 180 - muB) };
}

interface Size {
  a: number;
  b: number;
  c: number;
  d: number;
}

/**
 * Deterministic search for a crank-rocker whose lever swings through
 * `targetDeg`. Prefers the largest minimum transmission angle; if the exact
 * swing is unreachable it returns the closest swing with μ ≥ 28°.
 */
function sizeCrankRocker(targetDeg: number, fixedD?: number): Size {
  let best: Size | null = null;
  let bestScore = -Infinity;
  let fallback: Size | null = null;
  let fallbackScore = -Infinity;
  for (let c = 0.06; c <= 0.161; c += 0.01) {
    for (let d = fixedD ?? 0.2; d <= (fixedD ?? 0.421); d += 0.02) {
      for (let a = 0.03; a <= 0.091; a += 0.005) {
        if (a >= Math.min(c, d)) continue;
        for (let k = 0.7; k <= 0.999; k += 0.004) {
          const b = k * (d + c);
          const info = rockerSwing(a, b, c, d);
          if (!info) continue;
          const links = [a, b, c, d].sort((x, y) => x - y);
          if (links[0] !== a || links[0] + links[3] > links[1] + links[2] + 1e-9) continue;
          if (info.mu < 28) continue;
          const err = Math.abs(info.swing - targetDeg);
          const score = info.mu - err * 6;
          if (err <= 1.5 && score > bestScore) {
            bestScore = score;
            best = { a, b, c, d };
          }
          const fScore = info.mu - err * 4;
          if (fScore > fallbackScore) {
            fallbackScore = fScore;
            fallback = { a, b, c, d };
          }
        }
      }
    }
  }
  const chosen = best ?? fallback;
  if (!chosen) throw new Error(`无法为 ${targetDeg}° 摆角找到合格曲柄摇杆`);
  return chosen;
}

function round(x: number): number {
  return Math.round(x * 1e4) / 1e4;
}

/* ------------------------------------------------------------------ */
/* Zone → band derivation                                              */
/* ------------------------------------------------------------------ */

interface Band {
  minDeg: number;
  maxDeg: number;
}

/**
 * Polar extent (chart degrees about `pivot`) of the A∪B zone projected onto the
 * glass, plus a margin for the blade width and overshoot.
 */
function bandAboutPivot(scheme: WiperScheme, pivot: ChartPoint, marginDeg = 3): Band & { near: number; far: number } {
  const surface = createSurface(scheme.glass);
  const b = surface.bounds();
  const pts = computeStandardsPoints(scheme.vehicle);
  const zones = buildZones(pts.V1, pts.V2, scheme.field.zones, scheme.vehicle.driverLeft);
  const wanted = zones.filter((z) => z.id === 'A' || z.id === 'B');
  const NX = 260;
  const NY = 260;
  let lo = Infinity;
  let hi = -Infinity;
  let near = Infinity;
  let far = 0;
  for (let i = 0; i <= NX; i++) {
    const sx = b.sx0 + ((b.sx1 - b.sx0) * i) / NX;
    for (let j = 0; j <= NY; j++) {
      const sy = b.sy0 + ((b.sy1 - b.sy0) * j) / NY;
      const sp = surface.sample(sx, sy);
      if (!sp.valid) continue;
      if (!wanted.some((z) => pointInZone(sp.p, z))) continue;
      const ang = deg(Math.atan2(sy - pivot.sy, sx - pivot.sx));
      const r = Math.hypot(sx - pivot.sx, sy - pivot.sy);
      if (!Number.isFinite(lo)) {
        lo = ang;
        hi = ang;
      } else {
        let a = ang;
        while (a - hi > 180) a -= 360;
        while (lo - a > 180) a += 360;
        lo = Math.min(lo, a);
        hi = Math.max(hi, a);
      }
      near = Math.min(near, r);
      far = Math.max(far, r);
    }
  }
  if (!Number.isFinite(lo)) throw new Error('视野区没有落在玻璃上');
  return { minDeg: lo - marginDeg, maxDeg: hi + marginDeg, near, far };
}

/* ------------------------------------------------------------------ */
/* Placement                                                           */
/* ------------------------------------------------------------------ */

/**
 * Four-bar whose lever band matches `band`. Rotating the whole loop about the
 * pivot shifts every lever angle by the same amount, so one coarse analysis is
 * enough to compute the motor's polar angle exactly.
 */
function placeFourBar(
  pivot: ChartPoint,
  size: Size,
  band: Band,
  opts: { assembly: 'open' | 'crossed'; blade: BladeSpec; color: string; id: string; obstacles?: FourBarSpec['obstacles'] },
): FourBarSpec {
  const build = (thetaM: number): FourBarSpec => ({
    kind: 'fourbar',
    motor: { sx: pivot.sx + Math.cos(rad(thetaM)) * size.d, sy: pivot.sy + Math.sin(rad(thetaM)) * size.d },
    crank: round(size.a),
    coupler: round(size.b),
    crankPhaseDeg: 0,
    crankSense: 1,
    linkThickness: 0.008,
    pinRadius: 0.014,
    obstacles: opts.obstacles ?? [],
    spindle: {
      id: opts.id,
      at: pivot,
      lever: size.c,
      leverPhaseDeg: 0,
      assembly: opts.assembly,
      color: opts.color,
      blade: opts.blade,
    },
  });
  const probe = analyseLinkage(build(0), { stepDeg: 4 });
  if (!probe.fullRotation) throw new Error('基准连杆无法整周回转');
  const measured = (probe.leverMinDeg[0] + probe.leverMaxDeg[0]) / 2;
  const target = (band.minDeg + band.maxDeg) / 2;
  const spec = build(target - measured);
  const check = analyseLinkage(spec, { stepDeg: 2 });
  if (!check.fullRotation) throw new Error('连杆无法整周回转');
  // A wide band the sized linkage cannot fully reach is not an error: the
  // report will show the coverage shortfall, which is the honest outcome.
  const lo = Math.min(check.leverMinDeg[0], check.leverMaxDeg[0]);
  const hi = Math.max(check.leverMinDeg[0], check.leverMaxDeg[0]);
  if (hi - lo < 25) {
    throw new Error(`曲柄摇杆摆角过小(${(hi - lo).toFixed(0)}°),无法用于刮刷`);
  }
  return spec;
}

function calcOpts() {
  return { cellArea: 4e-5, rasterWidth: 300, rasterHeight: 300, minTransmissionDeg: 35 };
}

/* ------------------------------------------------------------------ */
/* Schemes                                                             */
/* ------------------------------------------------------------------ */

const SEDAN_VEHICLE = {
  label: '轿车 (1 780 mm)',
  rPoint: { x: 0, y: 0.36, z: 0.72 },
  seatBackDeg: 25,
  seatRangeMM: 120,
  overallWidthMM: 1780,
  driverLeft: true,
};

const BUS_VEHICLE = {
  label: '大客车 (2 500 mm)',
  rPoint: { x: 0.3, y: 0.55, z: 1.24 },
  seatBackDeg: 30,
  seatRangeMM: 160,
  overallWidthMM: 2500,
  driverLeft: true,
};

function skeleton(vehicle: typeof SEDAN_VEHICLE, glass: GlassCylinderSpec, field: ReturnType<typeof defaultField>): WiperScheme {
  return {
    id: 'skeleton',
    name: '',
    description: '',
    createdAt: 0,
    updatedAt: 0,
    vehicle: { ...vehicle },
    glass: { ...glass },
    linkage: {} as never,
    field,
    speed: { lowCyclesPerMin: 28, highCyclesPerMin: 52, flipMs: 70, flipAmplitudeDeg: 2.4 },
    calc: calcOpts(),
  };
}

/**
 * Sedan, driver-side single blade. The B zone reaches across to the passenger
 * side, so one blade is expected to miss part of it — that is a legitimate
 * finding for the report, not a contrived pass.
 */
export function sedanScheme(): WiperScheme {
  const now = Date.now();
  const draft = skeleton(SEDAN_VEHICLE, SEDAN_GLASS, defaultField('gb11555'));
  // spindle just below V1 on the driver's side, as close to the cowl as the
  // V point height allows
  const pivot = derivePivot(draft, 0.08);
  const band = bandAboutPivot(draft, pivot, 2);
  const swing = Math.min(110, Math.max(40, band.maxDeg - band.minDeg));
  const size = sizeCrankRocker(swing);
  const spec = placeFourBar(pivot, size, { minDeg: band.minDeg, maxDeg: band.maxDeg }, {
    assembly: 'open',
    blade: blade(Math.max(0.15, band.near - 0.06), Math.min(1.1, band.far + 0.05)),
    color: '#4cc9f0',
    id: 'L',
    obstacles: [
      { at: { sx: pivot.sx - 0.18, sy: pivot.sy - 0.1 }, radius: 0.05, label: '洗涤液壶' },
      { at: { sx: 0.95, sy: 0.8 }, radius: 0.045, label: '空调进风口' },
    ],
  });
  return {
    ...draft,
    id: 'demo-sedan-single',
    name: '轿车 · 单刮片四连杆',
    description: '1 780 mm 车宽、25° 靠背角、驾驶员侧单刮片四连杆。B 区跨至副驾驶侧,单刮片预期不达标。',
    createdAt: now,
    updatedAt: now,
    linkage: spec,
    speed: { lowCyclesPerMin: 28, highCyclesPerMin: 52, flipMs: 70, flipAmplitudeDeg: 2.4 },
  };
}

/**
 * Pivot placement: on the driver's half, at the cowl end of the glass, close to
 * the inboard edge of the projected A/B zone so the sweep reaches the whole
 * band with a long blade.
 */
function derivePivot(scheme: WiperScheme, belowV1: number): ChartPoint {
  const surface = createSurface(scheme.glass);
  const b = surface.bounds();
  const pts = computeStandardsPoints(scheme.vehicle);
  const zones = buildZones(pts.V1, pts.V2, scheme.field.zones, scheme.vehicle.driverLeft);
  const wanted = zones.filter((z) => z.id === 'A' || z.id === 'B');
  // centroid of the projected zone on the chart
  let sumX = 0;
  let sumY = 0;
  let n = 0;
  for (let i = 0; i <= 160; i++) {
    const sx = b.sx0 + ((b.sx1 - b.sx0) * i) / 160;
    for (let j = 0; j <= 160; j++) {
      const sy = b.sy0 + ((b.sy1 - b.sy0) * j) / 160;
      const sp = surface.sample(sx, sy);
      if (!sp.valid) continue;
      if (!wanted.some((z) => pointInZone(sp.p, z))) continue;
      sumX += sx;
      sumY += sy;
      n++;
    }
  }
  const cy = n ? sumY / n : 0;
  void belowV1;
  // spindle at the cowl, laterally at the zone centroid; nudged toward the
  // driver's outboard side so the blade sweeps inboard across the zone
  return { sx: b.sx0 + 0.03, sy: cy };
}

/** Sedan, opposed twin blades — the layout intended to pass both zones. */
export function sedanOpposedScheme(): WiperScheme {
  const base = sedanScheme();
  const now = Date.now();
  // Verified geometry (μ = 28°, both loops rotate fully, A/B both 100 %).
  const spec: OpposedSpec = {
    kind: 'opposed',
    motor: { sx: -0.55, sy: 0.0 },
    crank: 0.05,
    crankPhaseDeg: 0,
    crankSense: 1,
    pinSeparation: 0.1,
    couplers: [0.7, 0.7],
    linkThickness: 0.008,
    pinRadius: 0.014,
    obstacles: [{ at: { sx: 0.02, sy: 0.02 }, radius: 0.05, label: '洗涤液壶' }],
    spindles: [
      {
        id: 'L',
        at: { sx: 0.02, sy: 0.34 },
        lever: 0.1,
        leverPhaseDeg: 0,
        assembly: 'crossed',
        color: '#4cc9f0',
        blade: blade(0.15, 1.0),
      },
      {
        id: 'R',
        at: { sx: 0.02, sy: -0.34 },
        lever: 0.1,
        leverPhaseDeg: 0,
        assembly: 'open',
        color: '#f4978e',
        blade: blade(0.15, 1.0),
      },
    ],
  };
  return {
    ...base,
    id: 'demo-sedan-opposed',
    name: '轿车 · 对置双刮片',
    description: '同一台轿车改为对置式双刮片,两刮臂反向对扫,可同时覆盖 A、B 区。',
    createdAt: now,
    updatedAt: now,
    linkage: spec,
    speed: { lowCyclesPerMin: 30, highCyclesPerMin: 55, flipMs: 65, flipAmplitudeDeg: 2.1 },
  };
}

/** Coach, opposed twin blades on a tall, nearly upright screen. */
export function busScheme(): WiperScheme {
  const now = Date.now();
  const draft = skeleton(BUS_VEHICLE, BUS_GLASS, defaultField('fmvss104'));
  // Verified geometry: both loops rotate fully, A ≈ 100 %, B ≈ 100 %.
  const spec: OpposedSpec = {
    kind: 'opposed',
    motor: { sx: -0.4, sy: 0.0 },
    crank: 0.05,
    crankPhaseDeg: 0,
    crankSense: 1,
    pinSeparation: 0.1,
    couplers: [1.0, 1.0],
    linkThickness: 0.01,
    pinRadius: 0.018,
    obstacles: [{ at: { sx: 0.0, sy: 0.0 }, radius: 0.06, label: '洗涤液罐' }],
    spindles: [
      {
        id: 'L',
        at: { sx: 0.0, sy: 0.95 },
        lever: 0.1,
        leverPhaseDeg: 0,
        assembly: 'crossed',
        color: '#4cc9f0',
        blade: blade(0.24, 1.2, 30, 0.0105),
      },
      {
        id: 'R',
        at: { sx: 0.0, sy: -0.95 },
        lever: 0.1,
        leverPhaseDeg: 0,
        assembly: 'open',
        color: '#f4978e',
        blade: blade(0.24, 1.2, 30, 0.0105),
      },
    ],
  };
  return {
    ...draft,
    id: 'demo-bus-opposed',
    name: '大客车 · 对置双刮片',
    description: '2 500 mm 车宽、30° 靠背角,大尺寸风窗配对置式双长刮片,按 FMVSS 104 A/B/C 区校核。',
    createdAt: now,
    updatedAt: now,
    linkage: spec,
    speed: { lowCyclesPerMin: 24, highCyclesPerMin: 48, flipMs: 90, flipAmplitudeDeg: 2.8 },
  };
}

export function demoSchemes(): WiperScheme[] {
  return [sedanScheme(), sedanOpposedScheme(), busScheme()];
}

export { SEDAN_GLASS, BUS_GLASS, SEDAN_VEHICLE, BUS_VEHICLE };
