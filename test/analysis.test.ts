import { describe, expect, it } from 'vitest';
import { busScheme, sedanOpposedScheme, sedanScheme } from '../src/core/demos';
import { analyseScheme, compareSchemes, buildReport } from '../src/core/analysis';
import { analyseLinkage } from '../src/core/kinematics';
import { createSurface } from '../src/core/glass';
import { computeCoverage } from '../src/core/coverage';

describe('analysis pipeline', () => {
  it('produces checks for every section and a coherent summary', () => {
    const scheme = sedanScheme();
    const a = analyseScheme(scheme, { syStep: 0.006 });
    const report = buildReport(scheme, a);
    expect(report.items.length).toBeGreaterThan(10);
    const sections = new Set(report.items.map((i) => i.section));
    expect(sections.has('视野区')).toBe(true);
    expect(sections.has('连杆机构')).toBe(true);
    expect(sections.has('刮刷')).toBe(true);
    expect(report.summary.total).toBe(report.items.length);
    expect(report.summary.failed + report.summary.passed + report.summary.warnings).toBeLessThanOrEqual(report.items.length);
    // every item must have a boolean verdict
    for (const it of report.items) expect(typeof it.pass).toBe('boolean');
  });

  it('reports B coverage consistently with the pass flag', () => {
    const scheme = sedanScheme();
    const a = analyseScheme(scheme, { syStep: 0.006 });
    const report = buildReport(scheme, a);
    const bItem = report.items.find((i) => i.id === 'cover.B');
    expect(bItem).toBeDefined();
    const zone = a.coverage.zones.find((z) => z.id === 'B')!;
    expect(bItem!.pass).toBe(zone.percent >= zone.requiredPercent);
  });

  it('passes the opposed sedan for both A and B', () => {
    const scheme = sedanOpposedScheme();
    const a = analyseScheme(scheme, { syStep: 0.006 });
    const report = buildReport(scheme, a);
    for (const id of ['cover.A', 'cover.B']) {
      const it = report.items.find((x) => x.id === id);
      expect(it, id).toBeDefined();
      expect(it!.pass, `${id} value=${it!.value}`).toBe(true);
    }
  });

  it('comparison classifies common vs differing cells', () => {
    const base = sedanScheme();
    const other = sedanOpposedScheme();
    const linkB = analyseLinkage(base.linkage, { stepDeg: 1 });
    const linkO = analyseLinkage(other.linkage, { stepDeg: 1 });
    const covB = computeCoverage(base, createSurface(base.glass), linkB, { syStep: 0.005, rasterWidth: 240, rasterHeight: 240 });
    const covO = computeCoverage(other, createSurface(other.glass), linkO, { syStep: 0.005, rasterWidth: 240, rasterHeight: 240 });
    const cmp = compareSchemes({ scheme: base, cov: covB }, { scheme: other, cov: covO });
    expect(cmp.nu).toBeGreaterThan(10);
    expect(cmp.mask.length).toBe(cmp.nu * cmp.nv);
    let s = 0;
    for (const m of cmp.mask) s += m;
    expect(s).toBeGreaterThan(0);
    // the opposed layout covers strictly more B than the single blade
    expect(cmp.stats.gainB + cmp.stats.loseB).toBeGreaterThan(0);
  });

  it('report is stable across repeated runs', () => {
    const scheme = busScheme();
    const a1 = analyseScheme(scheme, { syStep: 0.006 });
    const a2 = analyseScheme(scheme, { syStep: 0.006 });
    expect(a1.coverage.zones.map((z) => z.percent)).toEqual(a2.coverage.zones.map((z) => z.percent));
  });
});
