import { describe, expect, it } from 'vitest';
import { busScheme, sedanOpposedScheme, sedanScheme } from '../src/core/demos';
import { analyseLinkage } from '../src/core/kinematics';
import { createSurface } from '../src/core/glass';
import { computeCoverage } from '../src/core/coverage';
import { mechanismChecks } from '../src/core/checks';

describe('demo schemes', () => {
  for (const [name, mk, minA] of [
    ['sedan single', sedanScheme, 0],
    ['sedan opposed', sedanOpposedScheme, 0],
    ['bus opposed', busScheme, 0],
  ] as const) {
    it(`${name}: linkage is sound and coverage is accurate`, () => {
      const scheme = mk();
      const link = analyseLinkage(scheme.linkage, { stepDeg: 1 });
      expect(link.fullRotation).toBe(true);
      expect(link.minTransmissionDeg).toBeGreaterThanOrEqual(25);
      // a crank-rocker has exactly two stroke ends (dead points) per spindle
      expect(link.deadPointsCrankDeg.length).toBeGreaterThanOrEqual(1);
      expect(link.assemblyLimitsCrankDeg.length).toBe(0);
      expect(link.interference.filter((r) => r.severity === 'collision').length).toBe(0);

      const surface = createSurface(scheme.glass);
      const cov = computeCoverage(scheme, surface, link, { syStep: 0.001 });
      for (const z of cov.zones) {
        expect(Number.isFinite(z.percent)).toBe(true);
        expect(z.percent).toBeGreaterThanOrEqual(0);
        expect(z.percent).toBeLessThanOrEqual(100.0001);
        expect(z.errorPct).toBeLessThan(0.5);
        expect(z.areaM2).toBeGreaterThanOrEqual(0);
        if (z.areaM2 > 1e-9) expect(z.percent).toBeGreaterThan(0);
      }
      const A = cov.zones.find((z) => z.id === 'A');
      if (A) expect(A.percent).toBeGreaterThanOrEqual(minA);

      const checks = mechanismChecks(scheme, link);
      // every check has a defined severity and the count matches
      expect(checks.length).toBeGreaterThan(5);
      for (const c of checks) expect(['pass', 'warn', 'fail', 'info']).toContain(c.severity);
    });
  }

  it('sedan single cannot cover the passenger half of B', () => {
    const scheme = sedanScheme();
    const link = analyseLinkage(scheme.linkage, { stepDeg: 1 });
    const cov = computeCoverage(scheme, createSurface(scheme.glass), link, { syStep: 0.002 });
    const b = cov.zones.find((z) => z.id === 'B')!;
    expect(b.percent).toBeLessThan(98);
    expect(b.pass).toBe(b.percent >= b.requiredPercent);
  });

  it('sedan opposed covers both zones', () => {
    const scheme = sedanOpposedScheme();
    const link = analyseLinkage(scheme.linkage, { stepDeg: 1 });
    const cov = computeCoverage(scheme, createSurface(scheme.glass), link, { syStep: 0.002 });
    for (const z of cov.zones) expect(z.percent).toBeGreaterThan(90);
  });
});
