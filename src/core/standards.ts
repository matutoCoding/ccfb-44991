/**
 * Regulatory geometry: V / P / E points, A / B / C vision zones, eyellipse.
 *
 * Sources
 *  - GB 11562-2025 (draft) §5.1–5.4: V, P, E point positions relative to R,
 *    seat-back and seat-travel corrections.
 *  - GB 11555-2025 §4: A / B zone planes through V1 and V2 (13°/20°, 3°/1°;
 *    17°/17°, 7°/5°).
 *  - FMVSS 104 S4.1.2 tables I–IV: A / B / C zone angles by vehicle width.
 *  - GB 11565-89 §4.2: wiped area ≥ 98 % of A and ≥ 80 % of B.
 *  - SAE J198 / J903: passenger car A 80 %, B 94 %, C 99 %; bus A 80 %, B 94 %.
 *
 * Angle convention: `leftDeg` / `rightDeg` are magnitudes measured from the
 * +X (forward) axis toward the *driver's* left and right respectively, in the
 * horizontal plane. `upDeg` / `downDeg` are elevations above / depressions
 * below the horizontal. This keeps the UI readable and lets the same preset
 * serve LHD and RHD vehicles.
 */
import { clamp, deg, rad, v3, vdot, vsub } from './math';
import type { Vec3 } from './math';
import type { FieldSpec, VehicleSpec, ZoneAngles } from './types';

/* ------------------------------------------------------------------ */
/* GB 11562 tables                                                     */
/* ------------------------------------------------------------------ */

const SEAT_BACK_TABLE: Array<[number, number, number]> = [
  [5, -186, 28],
  [6, -177, 27],
  [7, -167, 27],
  [8, -157, 27],
  [9, -147, 26],
  [10, -137, 25],
  [11, -128, 24],
  [12, -118, 23],
  [13, -109, 22],
  [14, -99, 21],
  [15, -90, 20],
  [16, -81, 18],
  [17, -72, 17],
  [18, -62, 15],
  [19, -53, 13],
  [20, -44, 11],
  [21, -35, 9],
  [22, -26, 7],
  [23, -18, 5],
  [24, -9, 3],
  [25, 0, 0],
  [26, 9, -3],
  [27, 17, -5],
  [28, 26, -8],
  [29, 34, -11],
  [30, 43, -14],
  [31, 51, -18],
  [32, 59, -21],
  [33, 67, -24],
  [34, 76, -28],
  [35, 84, -32],
  [36, 92, -35],
  [37, 100, -39],
  [38, 108, -43],
  [39, 115, -48],
  [40, 123, -52],
];

export function seatBackCorrection(angleDeg: number): { dx: number; dz: number } {
  const a = clamp(angleDeg, 5, 40);
  for (let i = 1; i < SEAT_BACK_TABLE.length; i++) {
    const [a1, x1, z1] = SEAT_BACK_TABLE[i];
    if (a <= a1) {
      const [a0, x0, z0] = SEAT_BACK_TABLE[i - 1];
      const f = a1 === a0 ? 0 : (a - a0) / (a1 - a0);
      return { dx: x0 + (x1 - x0) * f, dz: z0 + (z1 - z0) * f };
    }
  }
  const last = SEAT_BACK_TABLE[SEAT_BACK_TABLE.length - 1];
  return { dx: last[1], dz: last[2] };
}

export function seatRangeCorrection(rangeMM: number): number {
  if (rangeMM <= 108) return 0;
  if (rangeMM <= 120) return -13;
  if (rangeMM <= 132) return -22;
  if (rangeMM <= 145) return -32;
  if (rangeMM <= 158) return -42;
  return -48;
}

const mm = (x: number) => x / 1000;

export interface StandardsPoints {
  V1: Vec3;
  V2: Vec3;
  P1: Vec3;
  P2: Vec3;
  Pm: Vec3;
  eyes: { E1: Vec3; E2: Vec3; E3: Vec3; E4: Vec3 };
  eyeCenter: Vec3;
  corrections: { seatDxMM: number; seatDzMM: number; rangeDxMM: number };
  /** eye midpoint pair radius check, m (should equal 0.104) */
  eyeRadiusM: number;
}

export function computeStandardsPoints(vehicle: VehicleSpec): StandardsPoints {
  const sa = seatBackCorrection(vehicle.seatBackDeg);
  const dx = mm(sa.dx);
  const dz = mm(sa.dz);
  const rangeDx = mm(seatRangeCorrection(vehicle.seatRangeMM));
  const R = vehicle.rPoint;
  const add = (x: number, y: number, z: number): Vec3 => v3(R.x + x, R.y + y, R.z + z);

  const V1 = add(0.068 + dx, -0.005, 0.665 + dz);
  const V2 = add(0.068 + dx, -0.005, 0.589 + dz);
  const P1 = add(0.035 + dx + rangeDx, -0.020, 0.627 + dz);
  const P2 = add(0.063 + dx + rangeDx, 0.047, 0.627 + dz);
  const Pm = add(0.04336 + dx + rangeDx, 0, 0.627 + dz);

  const eyes = eyePair(P1, P2, vehicle.driverLeft);
  const eyeCenter = v3(
    (eyes.E1.x + eyes.E2.x + eyes.E3.x + eyes.E4.x) / 4,
    (eyes.E1.y + eyes.E2.y + eyes.E3.y + eyes.E4.y) / 4,
    (eyes.E1.z + eyes.E2.z + eyes.E3.z + eyes.E4.z) / 4,
  );
  const eyeRadiusM = Math.hypot(eyes.E1.x - P1.x, eyes.E1.y - P1.y, eyes.E1.z - P1.z);

  return {
    V1,
    V2,
    P1,
    P2,
    Pm,
    eyes,
    eyeCenter,
    corrections: { seatDxMM: sa.dx, seatDzMM: sa.dz, rangeDxMM: seatRangeCorrection(vehicle.seatRangeMM) },
    eyeRadiusM,
  };
}

/** E1/E2 each 104 mm from P1, 65 mm apart, chord tilted 12.5° (GB 11562 fig. 7). */
function eyePair(P1: Vec3, P2: Vec3, driverLeft: boolean): { E1: Vec3; E2: Vec3; E3: Vec3; E4: Vec3 } {
  const r = 0.104;
  const halfChord = 0.065 / 2;
  const h = Math.sqrt(Math.max(0, r * r - halfChord * halfChord));
  const tilt = rad(12.5);
  const s = driverLeft ? 1 : -1;
  const u: Vec3 = { x: 0, y: s * Math.cos(tilt), z: Math.sin(tilt) };
  const pair = (P: Vec3): [Vec3, Vec3] => {
    const c: Vec3 = { x: P.x + h, y: P.y, z: P.z };
    return [
      { x: c.x + u.x * halfChord, y: c.y + u.y * halfChord, z: c.z + u.z * halfChord },
      { x: c.x - u.x * halfChord, y: c.y - u.y * halfChord, z: c.z - u.z * halfChord },
    ];
  };
  const [E1, E2] = pair(P1);
  const [E3, E4] = pair(P2);
  return { E1, E2, E3, E4 };
}

/* ------------------------------------------------------------------ */
/* Vision zones                                                        */
/* ------------------------------------------------------------------ */

export interface HalfSpace {
  /** unit normal pointing into the zone */
  n: Vec3;
  /** n·p >= d is inside */
  d: number;
}

export interface ZoneDefinition {
  id: 'A' | 'B' | 'C';
  planes: HalfSpace[];
  /** inset from the glass edge, m (B zone uses 25 mm) */
  edgeInset: number;
  description: string;
  angles: ZoneAngles;
}

const planeThrough = (point: Vec3, normal: Vec3): HalfSpace => ({ n: normal, d: vdot(normal, point) });

function norm(n: Vec3): Vec3 {
  const l = Math.hypot(n.x, n.y, n.z) || 1;
  return { x: n.x / l, y: n.y / l, z: n.z / l };
}

/**
 * Left vertical boundary: the plane through `v` whose horizontal trace makes
 * `angDeg` with +X toward +Y. Inside is the side between the two boundaries,
 * so the inward normal is (sin a, -cos a, 0) with a positive X component.
 */
export function verticalPlaneLeft(v: Vec3, angDeg: number): HalfSpace {
  const a = rad(angDeg);
  return planeThrough(v, norm(v3(Math.sin(a), -Math.cos(a), 0)));
}

/** Right vertical boundary: mirror of the left one about the X axis (LHD). */
export function verticalPlaneRight(v: Vec3, angDeg: number): HalfSpace {
  const a = rad(angDeg);
  return planeThrough(v, norm(v3(Math.sin(a), Math.cos(a), 0)));
}

/**
 * Right boundary obtained by mirroring the left plane about the vehicle
 * longitudinal centre plane y = 0. Used by the GB 11555 B zone, whose right
 * plane is defined as the mirror of its left plane about that centre plane.
 */
export function mirrorRightPlane(v: Vec3, angDeg: number): HalfSpace {
  const a = rad(angDeg);
  // left plane through v with normal (sin a, -cos a); mirrored about y = 0 it
  // becomes the plane through (v.x, -v.y, v.z) with normal (sin a, cos a)
  const mirrored: Vec3 = { x: v.x, y: -v.y, z: v.z };
  return planeThrough(mirrored, norm(v3(Math.sin(a), Math.cos(a), 0)));
}

/** Upper plane through V1 sloping up `upDeg` going forward; inside is below it. */
export function upperPlane(v: Vec3, upDeg: number): HalfSpace {
  const a = rad(upDeg);
  return planeThrough(v, norm(v3(Math.sin(a), 0, -Math.cos(a))));
}

/** Lower plane through V2 sloping down `downDeg` going forward; inside is above it. */
export function lowerPlane(v: Vec3, downDeg: number): HalfSpace {
  const a = rad(downDeg);
  return planeThrough(v, norm(v3(Math.sin(a), 0, Math.cos(a))));
}

export function buildZones(
  V1: Vec3,
  V2: Vec3,
  zones: { A: ZoneAngles; B: ZoneAngles; C: ZoneAngles },
  driverLeft: boolean,
  glassEdgeInsetB = 0.025,
): ZoneDefinition[] {
  const s = driverLeft ? 1 : -1;
  const defs: ZoneDefinition[] = [];
  for (const id of ['A', 'B', 'C'] as const) {
    const z = zones[id];
    if (!z.enabled) continue;
    // driver's left is +Y for LHD; mirror for RHD
    const left = verticalPlaneLeft(V1, s * z.leftDeg);
    const right = z.mirrorRight
      ? mirrorRightPlane(V1, s * z.leftDeg)
      : verticalPlaneRight(V1, s * z.rightDeg);
    const upper = upperPlane(V1, z.upDeg);
    const lower = lowerPlane(V2, z.downDeg);
    const rightLabel = z.mirrorRight ? '车辆中心面镜像' : `${z.rightDeg}°`;
    const desc = `${id}区：左 ${z.leftDeg}° / 右 ${rightLabel} / 上仰 ${z.upDeg}° / 下俯 ${z.downDeg}°`;
    defs.push({ id, planes: [left, right, upper, lower], edgeInset: id === 'B' ? glassEdgeInsetB : 0, description: desc, angles: z });
  }
  return defs;
}

export function pointInZone(p: Vec3, zone: ZoneDefinition, eps = 1e-9): boolean {
  for (const hs of zone.planes) if (vdot(hs.n, p) < hs.d - eps) return false;
  return true;
}

/** Signed margins to each plane; min margin >= 0 means inside. */
export function zoneMargins(p: Vec3, zone: ZoneDefinition): number[] {
  return zone.planes.map((hs) => vdot(hs.n, p) - hs.d);
}

/* ------------------------------------------------------------------ */
/* Eyellipse                                                           */
/* ------------------------------------------------------------------ */

export interface Eyellipse {
  center: Vec3;
  semiX: number;
  semiY: number;
  semiZ: number;
  label: string;
}

export function computeEyellipse(points: StandardsPoints, percentile: 95 | 99): Eyellipse {
  const k = percentile === 95 ? 1 : 1.18;
  return {
    center: points.eyeCenter,
    semiX: 0.34 * k,
    semiY: 0.09 * k,
    semiZ: 0.065 * k,
    label: `${percentile} 百分位眼椭圆`,
  };
}

export function sampleEyellipse(e: Eyellipse, count: number): Vec3[] {
  const out: Vec3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const z = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const th = golden * i;
    out.push({
      x: e.center.x + e.semiX * r * Math.cos(th),
      y: e.center.y + e.semiY * r * Math.sin(th),
      z: e.center.z + e.semiZ * z,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Presets                                                             */
/* ------------------------------------------------------------------ */

export const GB_A: ZoneAngles = { leftDeg: 13, rightDeg: 20, upDeg: 3, downDeg: 1, enabled: true };
export const GB_B: ZoneAngles = { leftDeg: 17, rightDeg: 17, upDeg: 7, downDeg: 5, enabled: true, mirrorRight: true };
export const GB_C: ZoneAngles = { leftDeg: 15, rightDeg: 15, upDeg: 5, downDeg: 3, enabled: false };

export const FMVSS_A: ZoneAngles = { leftDeg: 17, rightDeg: 53, upDeg: 9, downDeg: 5, enabled: true };
export const FMVSS_B: ZoneAngles = { leftDeg: 14, rightDeg: 51, upDeg: 5, downDeg: 3, enabled: true };
export const FMVSS_C: ZoneAngles = { leftDeg: 8, rightDeg: 15, upDeg: 4, downDeg: 1, enabled: true };

export function defaultField(preset: 'gb11555' | 'fmvss104'): FieldSpec {
  if (preset === 'fmvss104') {
    return {
      preset,
      zones: { A: { ...FMVSS_A }, B: { ...FMVSS_B }, C: { ...FMVSS_C } },
      thresholds: { A: 80, B: 94, C: 99 },
      eyePercentile: 95,
      showEyellipse: true,
      checkEyeVisibility: true,
    };
  }
  return {
    preset,
    zones: { A: { ...GB_A }, B: { ...GB_B }, C: { ...GB_C } },
    thresholds: { A: 98, B: 80, C: 90 },
    eyePercentile: 95,
    showEyellipse: true,
    checkEyeVisibility: true,
  };
}

/** Angle between two vectors, deg. */
export function angleBetween(a: Vec3, b: Vec3): number {
  const la = Math.hypot(a.x, a.y, a.z);
  const lb = Math.hypot(b.x, b.y, b.z);
  if (la < 1e-12 || lb < 1e-12) return 0;
  return deg(Math.acos(clamp(vdot(a, b) / (la * lb), -1, 1)));
}

export { vsub };
