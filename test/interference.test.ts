import { describe, expect, it } from 'vitest';
import { analyseLinkage } from '../src/core/kinematics';
import type { FourBarSpec } from '../src/core/types';

function blade() {
  return { innerRadius: 0.2, outerRadius: 0.9, halfWidth: 0.0085, mountDeg: 0, clips: 6, armForceN: 22, bladeEI: 1.5, contactStiffness: 3300, overshootDeg: 1.6 };
}

describe('interference detection', () => {
  it('flags a link that overruns the spindle boss', () => {
    // Crank long enough that its circle sweeps across the pivot boss.
    const spec: FourBarSpec = {
      kind: 'fourbar',
      motor: { sx: 0, sy: 0 },
      crank: 0.18,
      coupler: 0.2,
      crankPhaseDeg: 0,
      crankSense: 1,
      linkThickness: 0.01,
      pinRadius: 0.04,
      obstacles: [],
      spindle: { id: 'S', at: { sx: 0.25, sy: 0 }, lever: 0.1, leverPhaseDeg: 90, assembly: 'open', color: '#fff', blade: blade() },
    };
    const r = analyseLinkage(spec, { stepDeg: 1 });
    expect(r.interference.some((x) => x.severity === 'collision')).toBe(true);
    // every collision carries a negative clearance
    for (const rec of r.interference.filter((x) => x.severity === 'collision')) {
      expect(rec.clearance).toBeLessThan(0);
    }
  });

  it('reports no collision when the layout is clear', () => {
    const spec: FourBarSpec = {
      kind: 'fourbar',
      motor: { sx: -0.26, sy: -0.5 },
      crank: 0.05,
      coupler: 0.26,
      crankPhaseDeg: 0,
      crankSense: 1,
      linkThickness: 0.006,
      pinRadius: 0.012,
      obstacles: [],
      spindle: { id: 'S', at: { sx: 0, sy: -0.5 }, lever: 0.11, leverPhaseDeg: 60, assembly: 'open', color: '#fff', blade: blade() },
    };
    const r = analyseLinkage(spec, { stepDeg: 1 });
    expect(r.interference.filter((x) => x.severity === 'collision').length).toBe(0);
  });

  it('finds the two stroke ends of a Grashof crank-rocker', () => {
    // A crank-rocker's lever reverses at exactly two crank angles; those are
    // its dead points. They must coincide with the lever-angle extrema.
    const spec: FourBarSpec = {
      kind: 'fourbar',
      motor: { sx: -0.26, sy: -0.5 },
      crank: 0.05,
      coupler: 0.26,
      crankPhaseDeg: 0,
      crankSense: 1,
      linkThickness: 0.006,
      pinRadius: 0.012,
      obstacles: [],
      spindle: { id: 'S', at: { sx: 0, sy: -0.5 }, lever: 0.11, leverPhaseDeg: 60, assembly: 'open', color: '#fff', blade: blade() },
    };
    const r = analyseLinkage(spec, { stepDeg: 0.5 });
    expect(r.fullRotation).toBe(true);
    expect(r.deadPointsCrankDeg.length).toBe(2);
    // the lever extremes must sit at the reported dead-point angles
    const finite = r.leverDeg[0].filter((v) => Number.isFinite(v));
    const lo = Math.min(...finite);
    const hi = Math.max(...finite);
    const leverAt = (th: number): number => {
      let best = 0;
      let bd = Infinity;
      for (let i = 0; i < r.crankDeg.length; i++) {
        const d = Math.abs(r.crankDeg[i] - th);
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      return r.leverDeg[0][best];
    };
    const values = r.deadPointsCrankDeg.map(leverAt).sort((a, b) => a - b);
    expect(Math.abs(values[0] - lo)).toBeLessThan(1.0);
    expect(Math.abs(values[1] - hi)).toBeLessThan(1.0);
  });
});
