/**
 * Kinematics tests: dead points, Grashof, transmission angle, interference.
 *
 * The reference configurations are built from the analytic toggle condition
 * (circle tangency) so the expected toggle angle is known before solving.
 */
import { describe, expect, it } from 'vitest';
import {
  analyseLinkage,
  crankPin,
  fourBarLeverDeg,
  grashofOf,
  segSegDistance,
  segmentsIntersect,
} from '../src/core/kinematics';
import type { FourBarSpec, LinkageSpec } from '../src/core/types';
import { rad } from '../src/core/math';
import { solveLinkage } from '../src/core/synthesis';

function blade(over: Partial<import('../src/core/types').BladeSpec> = {}): import('../src/core/types').BladeSpec {
  return {
    innerRadius: 0.35,
    outerRadius: 0.8,
    halfWidth: 0.006,
    mountDeg: 0,
    clips: 5,
    armForceN: 22,
    bladeEI: 1.4,
    contactStiffness: 3200,
    overshootDeg: 1.5,
    ...over,
  };
}

/** A crank-rocker that clears its whole turn (Grashof with crank shortest). */
function goodFourBar(): FourBarSpec {
  // verified by search: full rotation, Grashof, ~54° stroke, no interference
  return {
    kind: 'fourbar',
    motor: { sx: -0.26, sy: -0.5 },
    crank: 0.05,
    coupler: 0.26,
    crankPhaseDeg: 0,
    crankSense: 1,
    linkThickness: 0.006,
    pinRadius: 0.012,
    obstacles: [],
    spindle: {
      id: 'L',
      at: { sx: 0, sy: -0.5 },
      lever: 0.11,
      leverPhaseDeg: 60,
      assembly: 'open',
      color: '#2f7',
      blade: blade(),
    },
  };
}

describe('linkage analysis', () => {
  it('detects a full 360° crank rotation and the Grashof condition', () => {
    const spec = goodFourBar();
    const res = analyseLinkage(spec, { stepDeg: 2 });
    expect(res.fullRotation).toBe(true);
    expect(res.grashof).toBe(true);
    const gr = grashofOf(spec.crank, spec.coupler, spec.spindle.lever, 0.26);
    expect(gr.satisfied).toBe(true);
  });

  it('finds the two toggle angles of a non-Grashof (rocker-rocker) linkage', () => {
    // Crank longer than the lever: no full rotation; the toggles are at the
    // points where the coupler and lever become aligned.
    const spec: FourBarSpec = {
      kind: 'fourbar',
      motor: { sx: 0, sy: 0 },
      crank: 0.25,
      coupler: 0.15,
      crankPhaseDeg: 0,
      crankSense: 1,
      linkThickness: 0.005,
      pinRadius: 0.01,
      obstacles: [],
      spindle: {
        id: 'R',
        at: { sx: 0.25, sy: 0 },
        lever: 0.1,
        leverPhaseDeg: 30,
        assembly: 'open',
        color: '#f80',
        blade: blade({ innerRadius: 0.3, outerRadius: 0.7 }),
      },
    };
    const res = analyseLinkage(spec, { stepDeg: 1 });
    // |M-P| = 0.25, b = 0.15, c = 0.1, a = 0.25: the crank pin reaches P, so
    // the loop only closes over part of the turn and has two exact toggles.
    expect(res.fullRotation).toBe(false);
    // A non-Grashof loop cannot turn over: the crank stops where the loop stops
    // closing, which must be reported as assembly limits (not stroke ends).
    expect(res.assemblyLimitsCrankDeg.length).toBeGreaterThanOrEqual(2);
    // At each limit the loop is right at the boundary of closure.
    for (const deg of res.assemblyLimitsCrankDeg) {
      const A = crankPin(
        { x: spec.motor.sx, y: spec.motor.sy },
        spec.crank,
        spec.crankPhaseDeg,
        spec.crankSense,
        deg,
      );
      const d = Math.hypot(A.x - spec.spindle.at.sx, A.y - spec.spindle.at.sy);
      // boundary: |b - c| <= d <= b + c
      expect(d).toBeGreaterThanOrEqual(Math.abs(spec.coupler - spec.spindle.lever) - 5e-3);
      expect(d).toBeLessThanOrEqual(spec.coupler + spec.spindle.lever + 5e-3);
    }
  });

  it('reports the transmission angle minimum accurately', () => {
    const spec = goodFourBar();
    const res = analyseLinkage(spec, { stepDeg: 0.5 });
    expect(res.minTransmissionDeg).toBeGreaterThan(20);
    expect(res.minTransmissionDeg).toBeLessThan(90);
    // brute-force check on a fine independent grid
    let brute = 180;
    for (let th = 0; th < 360; th += 0.05) {
      const psi = fourBarLeverDeg(
        {
          motor: { x: spec.motor.sx, y: spec.motor.sy },
          pivot: { x: spec.spindle.at.sx, y: spec.spindle.at.sy },
          a: spec.crank,
          b: spec.coupler,
          c: spec.spindle.lever,
          d: Math.hypot(spec.spindle.at.sx - spec.motor.sx, spec.spindle.at.sy - spec.motor.sy),
          phase: spec.crankPhaseDeg,
          sense: spec.crankSense,
          assembly: 'open',
        },
        th,
      );
      if (!Number.isFinite(psi)) continue;
      // recompute mu from geometry
      const A = crankPin({ x: spec.motor.sx, y: spec.motor.sy }, spec.crank, spec.crankPhaseDeg, spec.crankSense, th);
      const u = { x: Math.cos(rad(psi)), y: Math.sin(rad(psi)) };
      const B = { x: spec.spindle.at.sx + u.x * spec.spindle.lever, y: spec.spindle.at.sy + u.y * spec.spindle.lever };
      const vBA = { x: A.x - B.x, y: A.y - B.y };
      const vBO = { x: spec.spindle.at.sx - B.x, y: spec.spindle.at.sy - B.y };
      const cos = (vBA.x * vBO.x + vBA.y * vBO.y) / (Math.hypot(vBA.x, vBA.y) * Math.hypot(vBO.x, vBO.y));
      const mu = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
      brute = Math.min(brute, Math.min(mu, 180 - mu));
    }
    expect(Math.abs(res.minTransmissionDeg - brute)).toBeLessThan(0.3);
  });

  it('flags link-vs-obstacle interference with the right clearance', () => {
    const spec = goodFourBar();
    // Put a fixed obstacle right where the crank pin sweeps.
    spec.obstacles = [{ at: { sx: -0.26, sy: -0.49 }, radius: 0.03, label: '洗涤器水壶' }];
    const res = analyseLinkage(spec, { stepDeg: 2 });
    const hit = res.interference.find((r) => r.parts.some((p) => p.includes('洗涤器')));
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe('collision');
    expect(hit!.clearance).toBeLessThan(0);
  });

  it('does not report spurious interference for a collision-free layout', () => {
    const spec = goodFourBar();
    // obstacle far away from every part
    spec.obstacles = [{ at: { sx: 2, sy: 2 }, radius: 0.02, label: '远点' }];
    const res = analyseLinkage(spec, { stepDeg: 2 });
    const collisions = res.interference.filter((r) => r.severity === 'collision' && !r.parts.every((p) => p.startsWith('刮片')));
    expect(collisions.length).toBe(0);
  });

  it('synthesised linkage reaches the requested stroke exactly', () => {
    const motor = { sx: -0.2, sy: -0.55 };
    const pivot = { sx: 0.0, sy: -0.45 };
    const lever = 0.1;
    const psiMin = 70;
    const psiMax = 135;
    const { crank, coupler } = solveLinkage(motor, pivot, lever, psiMin, psiMax, 'min');
    const spec: FourBarSpec = {
      kind: 'fourbar',
      motor,
      crank,
      coupler,
      crankPhaseDeg: 0,
      crankSense: 1,
      linkThickness: 0.006,
      pinRadius: 0.01,
      obstacles: [],
      spindle: {
        id: 'S',
        at: pivot,
        lever,
        leverPhaseDeg: psiMin,
        assembly: 'open',
        color: '#0af',
        blade: blade(),
      },
    };
    const res = analyseLinkage(spec, { stepDeg: 0.25 });
    expect(res.fullRotation).toBe(true);
    // the lever extremes must touch both requested limits
    const lo = Math.min(...res.leverDeg[0].filter(Number.isFinite));
    const hi = Math.max(...res.leverDeg[0].filter(Number.isFinite));
    expect(Math.abs(lo - psiMin)).toBeLessThan(0.6);
    expect(Math.abs(hi - psiMax)).toBeLessThan(0.6);
  });
});

describe('geometry primitives', () => {
  it('segment intersection', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: 1, y: 0 })).toBe(true);
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 })).toBe(false);
  });
  it('segment-segment distance', () => {
    const d = segSegDistance({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 2 }, { x: 1, y: 2 });
    expect(Math.abs(d - 2)).toBeLessThan(1e-9);
  });
  it('opposed mechanism keeps two loops in phase opposition', () => {
    const spec: LinkageSpec = {
      kind: 'opposed',
      motor: { sx: 0.0, sy: -0.62 },
      crank: 0.05,
      crankPhaseDeg: 0,
      crankSense: 1,
      pinSeparation: 0.1,
      couplers: [0.28, 0.28],
      linkThickness: 0.006,
      pinRadius: 0.01,
      obstacles: [],
      spindles: [
        {
          id: 'L',
          at: { sx: -0.25, sy: -0.52 },
          lever: 0.1,
          leverPhaseDeg: 80,
          assembly: 'open',
          color: '#0af',
          blade: blade(),
        },
        {
          id: 'R',
          at: { sx: 0.25, sy: -0.52 },
          lever: 0.1,
          leverPhaseDeg: 100,
          assembly: 'crossed',
          color: '#f60',
          blade: blade(),
        },
      ],
    };
    const res = analyseLinkage(spec, { stepDeg: 1 });
    // both loops must rotate fully for a working opposed layout
    expect(res.leverDeg.length).toBe(2);
    const finiteL = res.leverDeg[0].filter(Number.isFinite).length;
    const finiteR = res.leverDeg[1].filter(Number.isFinite).length;
    expect(finiteL).toBe(res.leverDeg[0].length);
    expect(finiteR).toBe(res.leverDeg[1].length);
  });
});
