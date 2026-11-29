/**
 * Four-bar synthesis.
 *
 * Given the motor centre, the spindle pivot, the lever length and the two
 * extreme lever directions, the crank radius and coupler length follow from
 * the two toggle configurations:
 *
 *   extended:  |M - B1| = r + b
 *   folded:    |M - B2| = b - r
 *
 * so r = (d1 - d2)/2 and b = (d1 + d2)/2. The linkage therefore reaches the
 * requested stroke exactly, and the crank rotates continuously (crank-rocker)
 * whenever the crank is the shortest link. The same relation is used for each
 * loop of the opposed layout, with the crank pin orbit radius shared.
 */
import { deg, rad } from './math';
import type { ChartPoint } from './types';

export interface SynthesisResult {
  /** crank radius (or half pin separation for the opposed layout), m */
  crank: number;
  /** coupler length, m */
  coupler: number;
  /** Grashof check */
  grashof: boolean;
  /** lever angle range actually reachable, deg */
  achievable: [number, number];
  /** which extreme is the extended configuration */
  extended: 'min' | 'max';
}

function dist(a: ChartPoint, b: ChartPoint): number {
  return Math.hypot(b.sx - a.sx, b.sy - a.sy);
}

function tip(pivot: ChartPoint, c: number, psiDeg: number): ChartPoint {
  const a = rad(psiDeg);
  return { sx: pivot.sx + Math.cos(a) * c, sy: pivot.sy + Math.sin(a) * c };
}

/**
 * Solve crank radius r and coupler b from two desired lever extremes.
 * `extended` says which extreme sits in the extended (r+b) configuration.
 */
export function solveLinkage(
  motor: ChartPoint,
  pivot: ChartPoint,
  lever: number,
  psiA: number,
  psiB: number,
  extended: 'min' | 'max',
): { crank: number; coupler: number } {
  const B1 = tip(pivot, lever, psiA);
  const B2 = tip(pivot, lever, psiB);
  const d1 = dist(motor, B1);
  const d2 = dist(motor, B2);
  const dExt = extended === 'min' ? d1 : d2;
  const dFold = extended === 'min' ? d2 : d1;
  const crank = (dExt - dFold) / 2;
  const coupler = (dExt + dFold) / 2;
  return { crank: Math.abs(crank), coupler };
}

/** Synthesise and pick the assembly branch that actually spans the stroke. */
export function synthesizeLever(
  motor: ChartPoint,
  pivot: ChartPoint,
  lever: number,
  psiMin: number,
  psiMax: number,
  d: number,
): SynthesisResult {
  const lightest = Math.hypot(pivot.sx - motor.sx, pivot.sy - motor.sy);
  let best: SynthesisResult | null = null;
  for (const extended of ['min', 'max'] as const) {
    const { crank, coupler } = solveLinkage(motor, pivot, lever, psiMin, psiMax, extended);
    if (crank <= 1e-6 || coupler <= 1e-6) continue;
    // Grashof: crank shortest and s + l <= p + q
    const links = [crank, coupler, lever, lightest].sort((x, y) => x - y);
    const grashof = links[0] === crank && links[0] + links[3] <= links[1] + links[2] + 1e-9;
    const res: SynthesisResult = {
      crank,
      coupler,
      grashof,
      achievable: [psiMin, psiMax],
      extended,
    };
    if (!best || (res.grashof && !best.grashof)) best = res;
  }
  if (!best) throw new Error('无法反求连杆:摆角或杆长不合法');
  void d;
  return best;
}

/**
 * Shared-pin opposed synthesis: pick the crank pin radius that reaches the
 * first spindle's extremes, then solve each coupler for its own spindle.
 */
export function synthesizeOpposed(
  motor: ChartPoint,
  pivots: [ChartPoint, ChartPoint],
  levers: [number, number],
  strokes: [[number, number], [number, number]],
): { pinRadius: number; couplers: [number, number] } {
  const first = synthesizeLever(motor, pivots[0], levers[0], strokes[0][0], strokes[0][1], 0);
  const couplers: [number, number] = [first.coupler, 0];
  // second coupler from the two toggle distances with the same pin radius
  const B1 = tip(pivots[1], levers[1], strokes[1][0]);
  const B2 = tip(pivots[1], levers[1], strokes[1][1]);
  const d1 = dist(motor, B1);
  const d2 = dist(motor, B2);
  const dExt = Math.max(d1, d2);
  couplers[1] = dExt - first.crank;
  return { pinRadius: first.crank, couplers };
}

/** Distance between two chart points, exported for the UI. */
export function chartDistance(a: ChartPoint, b: ChartPoint): number {
  return dist(a, b);
}

export { deg };
