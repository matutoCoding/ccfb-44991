/**
 * Linkage kinematics in the developed (chart) plane.
 *
 * Mechanisms
 *  - fourbar: one motor crank driving one spindle lever through a coupler.
 *  - opposed: one motor plate carrying two crank pins 180° apart, each pulling
 *    its own spindle lever through a coupler (the 对置式 layout).
 *
 * Everything is solved analytically (circle/segment intersection), so the
 * sweep bounds are exact rather than sampled guesses. Dead points and
 * interference are detected at fine angular resolution and then refined by
 * bisection, so no toggle is missed between samples.
 */
import { clamp, deg, mod, rad, v2, wrapPi } from './math';
import type { Vec2 } from './math';
import type {
  FourBarSpec,
  InterferenceRecord,
  LinkageResult,
  LinkageSpec,
  SpindleSpec,
} from './types';

export interface SolveSample {
  crankDeg: number;
  leverDeg: number[];
  transmissionDeg: number[];
  /** smallest clearance among all link pairs and obstacles, m (negative = overlap) */
  minClearance: number;
}

/** unit vector at chart angle a (deg): 0 = +sx, positive toward +sy */
export function dirChart(aDeg: number): Vec2 {
  const a = rad(aDeg);
  return { x: Math.cos(a), y: Math.sin(a) };
}

export function chartPointAdd(p: Vec2, d: Vec2, s: number): Vec2 {
  return { x: p.x + d.x * s, y: p.y + d.y * s };
}

/* ------------------------------------------------------------------ */
/* Circle-circle position solve                                        */
/* ------------------------------------------------------------------ */

export interface CircleHit {
  /** solution points */
  points: [Vec2, Vec2] | [Vec2] | [];
  /** foot distance along the centre line, m */
  x: number;
  /** half chord, m (>=0); 0 at tangency */
  h: number;
  /** centre distance, m */
  d: number;
}

/**
 * Intersect circle(centre c0, radius r0) with circle(centre c1, radius r1).
 * Returns up to two points, ordered (+perp, -perp).
 */
export function circleCircle(c0: Vec2, r0: number, c1: Vec2, r1: number): CircleHit {
  const dx = c1.x - c0.x;
  const dy = c1.y - c0.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-12) return { points: [], x: 0, h: 0, d };
  if (d > r0 + r1 + 1e-12) return { points: [], x: 0, h: 0, d };
  if (d < Math.abs(r0 - r1) - 1e-12) return { points: [], x: 0, h: 0, d };
  const ex = dx / d;
  const ey = dy / d;
  const x = (d * d + r0 * r0 - r1 * r1) / (2 * d);
  const h2 = r0 * r0 - x * x;
  const h = h2 > 0 ? Math.sqrt(h2) : 0;
  const base = { x: c0.x + ex * x, y: c0.y + ey * x };
  const px = -ey;
  const py = ex;
  if (h < 1e-12) return { points: [{ x: base.x, y: base.y }], x, h: 0, d };
  return {
    points: [
      { x: base.x + px * h, y: base.y + py * h },
      { x: base.x - px * h, y: base.y - py * h },
    ],
    x,
    h,
    d,
  };
}

/** Pick the branch-consistent solution. branch = +1 (open) / -1 (crossed). */
function pickBranch(hit: CircleHit, branch: 1 | -1): Vec2 | null {
  if (hit.points.length === 0) return null;
  if (hit.points.length === 1) return hit.points[0];
  return branch > 0 ? hit.points[0] : hit.points[1];
}

/* ------------------------------------------------------------------ */
/* Angle helpers                                                       */
/* ------------------------------------------------------------------ */

/** Angle of vector (from -> to) in chart convention, deg. */
function angleOf(from: Vec2, to: Vec2): number {
  return deg(Math.atan2(to.y - from.y, to.x - from.x));
}

/** Similarity transform: rotate/translate a lever phase into a measured angle. */
function unwrapSeries(values: number[]): number[] {
  const out: number[] = [];
  let prev: number | null = null;
  let turns = 0;
  for (const v of values) {
    if (!Number.isFinite(v)) {
      out.push(v);
      continue;
    }
    if (prev === null) {
      out.push(v);
      prev = v;
      continue;
    }
    const raw = v + turns * 360;
    const d = raw - prev;
    if (d > 180) turns -= 1;
    else if (d < -180) turns += 1;
    const corrected = v + turns * 360;
    out.push(corrected);
    prev = corrected;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Four-bar solve                                                      */
/* ------------------------------------------------------------------ */

interface FourBarGeometry {
  motor: Vec2;
  pivot: Vec2;
  a: number;
  b: number;
  c: number;
  d: number;
  phase: number;
  sense: number;
  assembly: 'open' | 'crossed';
}

function fourBarGeometry(spec: FourBarSpec): FourBarGeometry {
  const motor = { x: spec.motor.sx, y: spec.motor.sy };
  const pivot = { x: spec.spindle.at.sx, y: spec.spindle.at.sy };
  return {
    motor,
    pivot,
    a: spec.crank,
    b: spec.coupler,
    c: spec.spindle.lever,
    d: Math.hypot(pivot.x - motor.x, pivot.y - motor.y),
    phase: spec.crankPhaseDeg,
    sense: spec.crankSense,
    assembly: spec.spindle.assembly,
  };
}

/** Crank-pin position for a crank angle in deg. */
export function crankPin(motor: Vec2, a: number, phase: number, sense: number, thetaDeg: number): Vec2 {
  const ang = phase + sense * thetaDeg;
  const u = dirChart(ang);
  return { x: motor.x + u.x * a, y: motor.y + u.y * a };
}

/** Closed-form lever angle (deg) for a crank angle; NaN when not assemblable. */
export function fourBarLeverDeg(g: FourBarGeometry, thetaDeg: number): number {
  const A = crankPin(g.motor, g.a, g.phase, g.sense, thetaDeg);
  const hit = circleCircle(A, g.b, g.pivot, g.c);
  const B = pickBranch(hit, g.assembly === 'open' ? 1 : -1);
  if (!B) return NaN;
  return angleOf(g.pivot, B);
}

/** Transmission angle at the lever joint, deg in [0,180]. */
export function fourBarTransmission(g: FourBarGeometry, thetaDeg: number, leverDeg: number): number {
  if (!Number.isFinite(leverDeg)) return NaN;
  const A = crankPin(g.motor, g.a, g.phase, g.sense, thetaDeg);
  const u = dirChart(leverDeg);
  const B = { x: g.pivot.x + u.x * g.c, y: g.pivot.y + u.y * g.c };
  const vBA = { x: A.x - B.x, y: A.y - B.y };
  const vBO = { x: g.pivot.x - B.x, y: g.pivot.y - B.y };
  const lb = Math.hypot(vBA.x, vBA.y);
  const lo = Math.hypot(vBO.x, vBO.y);
  if (lb < 1e-12 || lo < 1e-12) return NaN;
  let cosMu = (vBA.x * vBO.x + vBA.y * vBO.y) / (lb * lo);
  cosMu = clamp(cosMu, -1, 1);
  return deg(Math.acos(cosMu));
}

/** Grashof numbers. */
export function grashofOf(a: number, b: number, c: number, d: number) {
  const links = [a, b, c, d].slice().sort((p, q) => p - q);
  const s = links[0];
  const l = links[3];
  const p = links[1];
  const q = links[2];
  return { s, l, p, q, satisfied: s + l <= p + q + 1e-12 };
}

/* ------------------------------------------------------------------ */
/* General linkage solve (both mechanisms)                             */
/* ------------------------------------------------------------------ */

export interface LinkageSolveOptions {
  /** angular step for the crank, deg */
  stepDeg?: number;
  /** interference clearance below which a "near" warning is raised, m */
  nearClearance?: number;
}

export interface LinkageFrame {
  thetaDeg: number;
  /** lever angle per spindle, deg; NaN when unassemblable */
  leverDeg: number[];
  /** blade angle per spindle, deg */
  bladeDeg: number[];
  /** transmission angle per spindle, deg */
  transmissionDeg: number[];
  /** crank pin positions and lever end positions for interference */
  links: Link2D[];
  /** blade segments for interference */
  blades: BladeSegment[];
  /** obstacle list */
  obstacles: Array<{ at: Vec2; radius: number; label: string }>;
  /** host spindle positions */
  pivots: Vec2[];
  /** global min clearance per spindle, and per pair */
  minClearance: number;
  collisions: InterferenceRecord[];
}

export interface Link2D {
  a: Vec2;
  b: Vec2;
  half: number;
  name: string;
  spindle: number;
  /** mechanism layer: 0 crank (below the glass), 1 coupler, 2 lever (above) */
  layer: 0 | 1 | 2;
  /** out-of-plane index; the opposed layout runs its two loops on separate
   *  planes either side of the crank plate, so cross-plane parts never touch */
  plane: 0 | 1;
}

export interface BladeSegment {
  a: Vec2;
  b: Vec2;
  half: number;
  name: string;
  spindle: number;
  plane: 0 | 1;
}

function specPivots(spec: LinkageSpec): Vec2[] {
  if (spec.kind === 'fourbar') return [{ x: spec.spindle.at.sx, y: spec.spindle.at.sy }];
  return spec.spindles.map((s) => ({ x: s.at.sx, y: s.at.sy }));
}

function specSpindles(spec: LinkageSpec): SpindleSpec[] {
  return spec.kind === 'fourbar' ? [spec.spindle] : spec.spindles;
}

/** Build link geometry and blade segments for a given crank angle. */
export function buildFrame(spec: LinkageSpec, thetaDeg: number, leverDeg: number[]): LinkageFrame {
  const pivots = specPivots(spec);
  const spindles = specSpindles(spec);
  const links: Link2D[] = [];
  const blades: BladeSegment[] = [];
  const half = spec.linkThickness / 2;

  if (spec.kind === 'fourbar') {
    const g = fourBarGeometry(spec);
    const A = crankPin(g.motor, g.a, g.phase, g.sense, thetaDeg);
    links.push({ a: g.motor, b: A, half, name: '曲柄', spindle: 0, layer: 0, plane: 0 });
    const B = Number.isFinite(leverDeg[0]) ? chartPointAdd(g.pivot, dirChart(leverDeg[0]), g.c) : null;
    if (B) {
      links.push({ a: A, b: B, half, name: '连杆', spindle: 0, layer: 1, plane: 0 });
      links.push({ a: g.pivot, b: B, half, name: '摆杆', spindle: 0, layer: 2, plane: 0 });
      blades.push(bladeSegment(spec.spindle, leverDeg[0], 0));
    }
  } else {
    const M = { x: spec.motor.sx, y: spec.motor.sy };
    const halfSep = spec.pinSeparation / 2;
    for (let i = 0; i < 2; i++) {
      const pin = crankPin(M, halfSep, spec.crankPhaseDeg, spec.crankSense, thetaDeg + (i === 1 ? 180 : 0));
      links.push({ a: M, b: pin, half, name: `曲柄${i + 1}`, spindle: i, layer: 0, plane: i as 0 | 1 });
      if (Number.isFinite(leverDeg[i])) {
        const piv = pivots[i];
        const B = chartPointAdd(piv, dirChart(leverDeg[i]), spindles[i].lever);
        links.push({ a: pin, b: B, half, name: `连杆${i + 1}`, spindle: i, layer: 1, plane: i as 0 | 1 });
        links.push({ a: piv, b: B, half, name: `摆杆${i + 1}`, spindle: i, layer: 2, plane: i as 0 | 1 });
        blades.push(bladeSegment(spindles[i], leverDeg[i], i));
      }
    }
  }

  return {
    thetaDeg,
    leverDeg,
    bladeDeg: spindles.map((s, i) =>
      Number.isFinite(leverDeg[i]) ? leverDeg[i] + effectiveMount(s, leverDeg[i]) : NaN,
    ),
    transmissionDeg: [],
    links,
    blades,
    obstacles: spec.obstacles.map((o) => ({
      at: { x: o.at.sx, y: o.at.sy },
      radius: o.radius,
      label: o.label,
    })),
    pivots,
    minClearance: Infinity,
    collisions: [],
  };
}

/** Blade mount angle; the blade is carried by the lever and adds its mount offset. */
function effectiveMount(s: SpindleSpec, _leverDeg: number): number {
  return s.blade.mountDeg;
}

function bladeSegment(s: SpindleSpec, leverDeg: number, spindle: number): BladeSegment {
  const pivot = { x: s.at.sx, y: s.at.sy };
  const ang = leverDeg + s.blade.mountDeg;
  const u = dirChart(ang);
  return {
    a: chartPointAdd(pivot, u, s.blade.innerRadius),
    b: chartPointAdd(pivot, u, s.blade.outerRadius),
    half: s.blade.halfWidth,
    name: `刮片${spindle + 1}`,
    spindle,
    plane: spindle as 0 | 1,
  };
}

/* ------------------------------------------------------------------ */
/* Geometric distances                                                 */
/* ------------------------------------------------------------------ */

export function segSegDistance(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): number {
  if (segmentsIntersect(a0, a1, b0, b1)) return 0;
  return Math.min(
    pointSegDistance(a0, b0, b1),
    pointSegDistance(a1, b0, b1),
    pointSegDistance(b0, a0, a1),
    pointSegDistance(b1, a0, a1),
  );
}

export function pointSegDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-18) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function orient(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

export function segmentsIntersect(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): boolean {
  const o1 = orient(a0, a1, b0);
  const o2 = orient(a0, a1, b1);
  const o3 = orient(b0, b1, a0);
  const o4 = orient(b0, b1, a1);
  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  const on = (p: Vec2, q: Vec2, r: Vec2) =>
    Math.abs(orient(p, q, r)) < 1e-12 &&
    r.x >= Math.min(p.x, q.x) - 1e-12 &&
    r.x <= Math.max(p.x, q.x) + 1e-12 &&
    r.y >= Math.min(p.y, q.y) - 1e-12 &&
    r.y <= Math.max(p.y, q.y) + 1e-12;
  return (
    (Math.abs(o1) < 1e-12 && on(a0, a1, b0)) ||
    (Math.abs(o2) < 1e-12 && on(a0, a1, b1)) ||
    (Math.abs(o3) < 1e-12 && on(b0, b1, a0)) ||
    (Math.abs(o4) < 1e-12 && on(b0, b1, a1))
  );
}

/** Capsule-capsule clearance. */
export function capsuleClearance(l1: { a: Vec2; b: Vec2; half: number }, l2: { a: Vec2; b: Vec2; half: number }): number {
  return segSegDistance(l1.a, l1.b, l2.a, l2.b) - l1.half - l2.half;
}

export function circleSegClearance(c: Vec2, r: number, seg: { a: Vec2; b: Vec2; half: number }): number {
  return pointSegDistance(c, seg.a, seg.b) - r - seg.half;
}

/* ------------------------------------------------------------------ */
/* Full mechanism analysis                                             */
/* ------------------------------------------------------------------ */

export function analyseLinkage(spec: LinkageSpec, opts: LinkageSolveOptions = {}): LinkageResult {
  const step = opts.stepDeg ?? 0.5;
  const near = opts.nearClearance ?? 3e-3;
  const spindles = specSpindles(spec);
  const nSpindles = spindles.length;
  const count = Math.round(360 / step);
  const crankDeg: number[] = [];
  const leverDeg: number[][] = Array.from({ length: nSpindles }, () => []);
  const bladeDeg: number[][] = Array.from({ length: nSpindles }, () => []);
  const transmissionDeg: number[][] = Array.from({ length: nSpindles }, () => []);
  const ratio: number[][] = Array.from({ length: nSpindles }, () => []);
  const collisions: InterferenceRecord[] = [];
  const collisionSeen = new Set<string>();

  for (let i = 0; i <= count; i++) {
    const th = i * step;
    crankDeg.push(th);
    const { lever, trans } = solveAngles(spec, th);
    for (let s = 0; s < nSpindles; s++) {
      leverDeg[s].push(lever[s]);
      transmissionDeg[s].push(trans[s]);
      bladeDeg[s].push(Number.isFinite(lever[s]) ? lever[s] + spindles[s].blade.mountDeg : NaN);
    }
    // interference at this pose (any spindle assemblable)
    if (lever.some((v) => Number.isFinite(v))) {
      const frame = buildFrame(spec, th, lever);
      for (const rec of detectCollisions(frame, spec, near)) {
        const key = `${rec.parts[0]}|${rec.parts[1]}|${rec.severity}`;
        if (!collisionSeen.has(key)) {
          collisionSeen.add(key);
          collisions.push(rec);
        }
      }
    }
  }

  // unwrap lever series and compute the velocity ratio (finite difference)
  for (let s = 0; s < nSpindles; s++) {
    const u = unwrapSeries(leverDeg[s]);
    leverDeg[s] = u;
    for (let i = 0; i < u.length; i++) {
      const ip = (i - 1 + (u.length - 1)) % (u.length - 1);
      const inx = (i + 1) % (u.length - 1);
      if (!Number.isFinite(u[i]) || !Number.isFinite(u[ip]) || !Number.isFinite(u[inx])) {
        ratio[s].push(NaN);
      } else {
        ratio[s].push((u[inx] - u[ip]) / (2 * step));
      }
    }
  }

  const leverMinDeg = leverDeg.map((arr) => minFinite(arr));
  const leverMaxDeg = leverDeg.map((arr) => maxFinite(arr));

  // transmission angle minimum (use 180 - mu when mu > 90)
  let minTrans = Infinity;
  let minTransCrank = 0;
  const deadPoints: number[] = [];
  for (let s = 0; s < nSpindles; s++) {
    for (let i = 0; i < transmissionDeg[s].length; i++) {
      const mu = transmissionDeg[s][i];
      if (!Number.isFinite(mu)) continue;
      const eff = Math.min(mu, 180 - mu);
      if (eff < minTrans) {
        minTrans = eff;
        minTransCrank = crankDeg[i];
      }
    }
  }
  // exact toggles and assembly limits
  const limits: number[] = [];
  for (let s = 0; s < nSpindles; s++) {
    const sc = scanToggles(spec, s);
    for (const c of sc.toggles) deadPoints.push(c);
    for (const c of sc.limits) limits.push(c);
  }
  deadPoints.sort((a, b) => a - b);
  const uniqDead = dedupeAngles(deadPoints, 0.35);
  const uniqLimits = dedupeAngles(limits, 0.35);

  const fullRotation = leverDeg.every((arr) => arr.every((v) => Number.isFinite(v)));
  const gr = spec.kind === 'fourbar' ? grashofFourBar(spec) : grashofOpposed(spec);

  return {
    crankDeg,
    leverDeg,
    bladeDeg,
    transmissionDeg,
    leverMinDeg,
    leverMaxDeg,
    minTransmissionDeg: Number.isFinite(minTrans) ? minTrans : 0,
    minTransmissionCrankDeg: minTransCrank,
    deadPointsCrankDeg: uniqDead,
    assemblyLimitsCrankDeg: uniqLimits,
    fullRotation,
    grashof: gr.satisfied,
    grashofNumbers: gr,
    interference: collisions,
    ratio,
    swingDeg: leverDeg.map((arr, s) => {
      void s;
      const finite = arr.filter((v) => Number.isFinite(v));
      return finite.length ? Math.max(...finite) - Math.min(...finite) : 0;
    }),
  };
}

function solveAngles(spec: LinkageSpec, thetaDeg: number): { lever: number[]; trans: number[] } {
  if (spec.kind === 'fourbar') {
    const g = fourBarGeometry(spec);
    const psi = fourBarLeverDeg(g, thetaDeg);
    return { lever: [psi], trans: [fourBarTransmission(g, thetaDeg, psi)] };
  }
  const M = { x: spec.motor.sx, y: spec.motor.sy };
  const halfSep = spec.pinSeparation / 2;
  const lever: number[] = [];
  const trans: number[] = [];
  for (let i = 0; i < 2; i++) {
    const s = spec.spindles[i];
    const pin = crankPin(M, halfSep, spec.crankPhaseDeg, spec.crankSense, thetaDeg + (i === 1 ? 180 : 0));
    const piv = { x: s.at.sx, y: s.at.sy };
    const hit = circleCircle(pin, spec.couplers[i], piv, s.lever);
    const B = pickBranch(hit, s.assembly === 'open' ? 1 : -1);
    if (!B) {
      lever.push(NaN);
      trans.push(NaN);
      continue;
    }
    const psi = angleOf(piv, B);
    lever.push(psi);
    const vBA = { x: pin.x - B.x, y: pin.y - B.y };
    const vBO = { x: piv.x - B.x, y: piv.y - B.y };
    const lb = Math.hypot(vBA.x, vBA.y);
    const lo = Math.hypot(vBO.x, vBO.y);
    const cosMu = lb > 1e-12 && lo > 1e-12 ? clamp((vBA.x * vBO.x + vBA.y * vBO.y) / (lb * lo), -1, 1) : 1;
    trans.push(deg(Math.acos(cosMu)));
  }
  return { lever, trans };
}

interface ToggleScan {
  /** true dead points: the coupler is tangent to the lever circle (stroke ends) */
  toggles: number[];
  /** angles where the loop cannot close at all */
  limits: number[];
}

/**
 * Dead points of a four-bar or one opposed loop.
 *
 * The lever reaches a stroke end exactly when the coupler is tangent to the
 * lever circle, i.e. the crank-pin-to-pivot distance equals b + c (extended)
 * or |b − c| (folded). For the opposed layout the two loops run 180° apart.
 *
 * Assembly limits (the loop not closing at all) are reported separately so a
 * mechanism that merely cannot finish a turn is not confused with one whose
 * lever reverses.
 */
function scanToggles(spec: LinkageSpec, spindle: number): ToggleScan {
  const out: ToggleScan = { toggles: [], limits: [] };
  const step = 0.25;
  const N = Math.round(360 / step);
  // Determine whether the crank can complete a full turn at all.
  let openCount = 0;
  for (let i = 0; i < N; i++) {
    const { lever } = solveAngles(spec, i * step);
    if (Number.isFinite(lever[spindle])) openCount++;
  }
  const fullTurn = openCount === N;
  if (!fullTurn) {
    // The mechanism dead-stops where the loop stops closing: those are the
    // assembly limits, and they are what must be flagged.
    for (let i = 0; i < N; i++) {
      const a = solveAngles(spec, i * step).lever[spindle];
      const b = solveAngles(spec, (i + 1) * step).lever[spindle];
      if (Number.isFinite(a) !== Number.isFinite(b)) {
        out.limits.push((i + 0.5) * step);
      }
    }
    out.limits = dedupe(out.limits.map((a) => mod(a, 360)), 1.5);
    return out;
  }
  // Stroke ends are where the lever angle reaches a local extremum, i.e. the
  // lever's angular rate changes sign. Sample the lever angle arithmetically
  // (not the unwrapped linkage analysis, which already splits there) and find
  // sign changes of dpsi/dtheta.
  const leverAt = (th: number): number => {
    const { lever } = solveAngles(spec, th);
    return lever[spindle];
  };
  const angles: number[] = [];
  for (let i = 0; i <= N; i++) angles.push(leverAt(i * step));
  // unwrap
  const unwrapped: number[] = [];
  let prev: number | null = null;
  let turns = 0;
  for (const a of angles) {
    if (!Number.isFinite(a)) {
      unwrapped.push(NaN);
      continue;
    }
    if (prev === null) {
      unwrapped.push(a);
      prev = a;
      continue;
    }
    let raw = a + turns * 360;
    const d = raw - prev;
    if (d > 180) {
      turns -= 1;
      raw = a + turns * 360;
    } else if (d < -180) {
      turns += 1;
      raw = a + turns * 360;
    }
    unwrapped.push(raw);
    prev = raw;
  }
  // derivative sign changes = stroke ends
  const sub = (a: number, b: number): number => {
    let d = b - a;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    return d;
  };
  let prevSlope = sub(unwrapped[0], unwrapped[1]);
  for (let i = 1; i < N; i++) {
    const nextSlope = sub(unwrapped[i], unwrapped[i + 1]);
    if (Number.isFinite(prevSlope) && Number.isFinite(nextSlope) && prevSlope * nextSlope < 0) {
      out.toggles.push(refineExtremum((t) => leverAt(t), (i - 1) * step, (i + 1) * step));
    }
    prevSlope = nextSlope;
  }
  // a genuine jam is a stroke end where the mechanism cannot continue: the
  // lever stops and the crank still drives it, so the transmission angle is
  // essentially zero there.
  for (const t of out.toggles) {
    const { trans } = solveAngles(spec, t);
    const mu = trans[spindle];
    if (Number.isFinite(mu) && Math.min(mu, 180 - mu) < 6) out.limits.push(t);
  }
  out.toggles = dedupe(out.toggles.map((a) => mod(a, 360)), 1.5);
  out.limits = dedupe(out.limits.map((a) => mod(a, 360)), 1.5);
  return out;
}

/** Find a lever-angle extremum by ternary search on the angle itself. */
function refineExtremum(f: (t: number) => number, a: number, b: number): number {
  // golden-section maximisation of |f| is wrong; we want the extremum of the
  // (wrapped) angle. Use the midpoint of the bracket after ternary search on
  // the wrapped angle relative to the bracket midpoint.
  let lo = a;
  let hi = b;
  const mid = (lo + hi) / 2;
  const ref = f(mid);
  const rel = (t: number): number => unwrapRel(f(t), ref);
  const g = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - g * (hi - lo);
  let x2 = lo + g * (hi - lo);
  let v1 = rel(x1);
  let v2 = rel(x2);
  const wantMax = rel(b) < rel(a) ? true : false;
  for (let k = 0; k < 60; k++) {
    const better = wantMax ? v1 > v2 : v1 < v2;
    if (better) {
      hi = x2; x2 = x1; v2 = v1;
      x1 = hi - g * (hi - lo); v1 = rel(x1);
    } else {
      lo = x1; x1 = x2; v1 = v2;
      x2 = lo + g * (hi - lo); v2 = rel(x2);
    }
  }
  return (lo + hi) / 2;
}

function unwrapRel(v: number, ref: number): number {
  let d = v - ref;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}



function dedupe(list: number[], tol: number): number[] {
  const out: number[] = [];
  for (const a of list) if (!out.some((b) => Math.abs(wrapPi(rad(a - b))) < rad(tol))) out.push(a);
  return out.sort((x, y) => x - y);
}





function dedupeAngles(list: number[], tol: number): number[] {
  const out: number[] = [];
  for (const a of list) {
    if (!out.some((b) => Math.abs(wrapPi(rad(a - b))) < rad(tol))) out.push(a);
  }
  return out.sort((x, y) => x - y);
}

function minFinite(arr: number[]): number {
  let m = Infinity;
  for (const v of arr) if (Number.isFinite(v) && v < m) m = v;
  return Number.isFinite(m) ? m : NaN;
}

function maxFinite(arr: number[]): number {
  let m = -Infinity;
  for (const v of arr) if (Number.isFinite(v) && v > m) m = v;
  return Number.isFinite(m) ? m : NaN;
}

function grashofFourBar(spec: FourBarSpec) {
  const g = fourBarGeometry(spec);
  return grashofOf(g.a, g.b, g.c, g.d);
}

function grashofOpposed(spec: LinkageSpec & { kind: 'opposed' }) {
  // report the worse of the two loops
  const M = { x: spec.motor.sx, y: spec.motor.sy };
  let worst = { s: 0, l: 0, p: 0, q: 0, satisfied: true };
  for (let i = 0; i < 2; i++) {
    const s = spec.spindles[i];
    const piv = { x: s.at.sx, y: s.at.sy };
    const d = Math.hypot(piv.x - M.x, piv.y - M.y);
    const gr = grashofOf(spec.pinSeparation / 2, spec.couplers[i], s.lever, d);
    if (!gr.satisfied) worst = gr;
  }
  if (worst.s === 0) {
    const s = spec.spindles[0];
    const piv = { x: s.at.sx, y: s.at.sy };
    const d = Math.hypot(piv.x - M.x, piv.y - M.y);
    worst = grashofOf(spec.pinSeparation / 2, spec.couplers[0], s.lever, d);
  }
  return worst;
}

/* ------------------------------------------------------------------ */
/* Interference                                                        */
/* ------------------------------------------------------------------ */

function detectCollisions(frame: LinkageFrame, spec: LinkageSpec, near: number): InterferenceRecord[] {
  const recs: InterferenceRecord[] = [];
  const links = frame.links;
  // non-adjacent link pairs: crank vs lever of the same loop, and links of
  // different loops (opposed mechanism), plus lever vs lever.
  for (let i = 0; i < links.length; i++) {
    for (let j = i + 1; j < links.length; j++) {
      const l1 = links[i];
      const l2 = links[j];
      if (isAdjacent(l1, l2)) continue;
      // Crank and lever of the same loop sit on parallel planes and never
      // touch; only pairs one layer apart can interfere in 3-D. The opposed
      // layout's two loops run on separate planes, so their parts never meet.
      if (l1.plane !== l2.plane) continue;
      if (Math.abs(l1.layer - l2.layer) !== 1) continue;
      const c = capsuleClearance(l1, l2);
      if (c < near) {
        recs.push({
          crankDeg: frame.thetaDeg,
          parts: [l1.name, l2.name],
          clearance: c,
          severity: c < 0 ? 'collision' : 'near',
          note: c < 0 ? '杆件空间重叠' : '杆件间隙过小',
        });
      }
    }
  }
  // links vs fixed obstacles
  for (const link of links) {
    for (const o of frame.obstacles) {
      const c = circleSegClearance(o.at, o.radius, link);
      if (c < near) {
        recs.push({
          crankDeg: frame.thetaDeg,
          parts: [link.name, o.label],
          clearance: c,
          severity: c < 0 ? 'collision' : 'near',
          note: c < 0 ? `与固定障碍 ${o.label} 重叠` : `与 ${o.label} 间隙过小`,
        });
      }
    }
  }
  // blades vs obstacles, blades vs blades
  for (const blade of frame.blades) {
    for (const o of frame.obstacles) {
      const c = circleSegClearance(o.at, o.radius, blade);
      if (c < near) {
        recs.push({
          crankDeg: frame.thetaDeg,
          parts: [blade.name, o.label],
          clearance: c,
          severity: c < 0 ? 'collision' : 'blade',
          note: c < 0 ? `刮片扫掠与 ${o.label} 重叠` : `刮片与 ${o.label} 间隙过小`,
        });
      }
    }
  }
  for (let i = 0; i < frame.blades.length; i++) {
    for (let j = i + 1; j < frame.blades.length; j++) {
      if (frame.blades[i].plane !== frame.blades[j].plane) continue;
      const c = capsuleClearance(frame.blades[i], frame.blades[j]);
      if (c < near) {
        recs.push({
          crankDeg: frame.thetaDeg,
          parts: [frame.blades[i].name, frame.blades[j].name],
          clearance: c,
          severity: c < 0 ? 'collision' : 'blade',
          note: c < 0 ? '两刮片扫掠重叠' : '两刮片间隙过小',
        });
      }
    }
  }
  // spindle pivots vs links (a link sweeping over a spindle boss)
  for (const link of links) {
    for (const piv of frame.pivots) {
      const c = circleSegClearance(piv, spec.pinRadius, link);
      if (c < 0 && !endsAt(link, piv)) {
        recs.push({
          crankDeg: frame.thetaDeg,
          parts: [link.name, '主轴座'],
          clearance: c,
          severity: 'collision',
          note: '杆件与主轴座干涉',
        });
      }
    }
  }
  return recs;
}

function isAdjacent(a: Link2D, b: Link2D): boolean {
  const near = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-9;
  return near(a.a, b.a) || near(a.a, b.b) || near(a.b, b.a) || near(a.b, b.b);
}

function endsAt(link: Link2D, p: Vec2): boolean {
  return Math.hypot(link.a.x - p.x, link.a.y - p.y) < 1e-9 || Math.hypot(link.b.x - p.x, link.b.y - p.y) < 1e-9;
}

/* ------------------------------------------------------------------ */
/* Sweep range from the linkage                                        */
/* ------------------------------------------------------------------ */

export interface SweepLimits {
  /** minima / maxima of the lever angle per spindle, deg (branch-unwrapped) */
  min: number[];
  max: number[];
}

export function sweepLimits(link: LinkageResult, spindleCount: number): SweepLimits {
  const min: number[] = [];
  const max: number[] = [];
  for (let s = 0; s < spindleCount; s++) {
    min.push(link.leverMinDeg[s]);
    max.push(link.leverMaxDeg[s]);
  }
  return { min, max };
}

/** Crank angle for a given normalised cycle time, with dwell-free rotation. */
export function crankAt(t: number, phaseDeg = 0): number {
  return mod(t * 360 + phaseDeg, 360);
}

/** Solve a lever angle for arbitrary phase; used by the sweep builder. */
export function leverForCrank(spec: LinkageSpec, thetaDeg: number): number[] {
  return solveAngles(spec, thetaDeg).lever;
}

export { v2 };
