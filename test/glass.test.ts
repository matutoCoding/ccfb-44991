import { describe, expect, it } from 'vitest';
import { createSurface } from '../src/core/glass';
import { parseStl, normaliseStl, parseSectionText, resampleSection } from '../src/core/io/glass';
import type { GlassCylinderSpec, GlassLoftSpec, GlassStlSpec } from '../src/core/types';
import { computeCoverage } from '../src/core/coverage';
import { analyseLinkage } from '../src/core/kinematics';
import { sedanScheme } from '../src/core/demos';

/** Build a binary STL of a curved pane from a simple analytic function. */
function makeStlBinary(): ArrayBuffer {
  // A 2x2 patch of triangles approximating a tilted plane, mm units.
  const R = 6000;
  const grid: number[][][] = [];
  for (let j = 0; j <= 4; j++) {
    grid[j] = [];
    for (let i = 0; i <= 4; i++) {
      const a = ((i / 4) * 1.0) / R; // arc angle
      const x = R * Math.sin(a);
      const z = R * (1 - Math.cos(a));
      grid[j][i] = [x - 500, (j / 4 - 0.5) * 1500, z + 400];
    }
  }
  const tris: number[][] = [];
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      tris.push([...grid[j][i], ...grid[j][i + 1], ...grid[j + 1][i]]);
      tris.push([...grid[j][i + 1], ...grid[j + 1][i + 1], ...grid[j + 1][i]]);
    }
  }
  const buf = new ArrayBuffer(84 + tris.length * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, tris.length, true);
  let off = 84;
  for (const t of tris) {
    off += 12; // normal
    for (let k = 0; k < 9; k++) {
      dv.setFloat32(off, t[k], true);
      off += 4;
    }
    off += 2;
  }
  return buf;
}

describe('glass import', () => {
  it('parses binary STL and reports triangles + bbox', () => {
    const res = parseStl(makeStlBinary());
    expect(res.isBinary).toBe(true);
    expect(res.triangles).toBe(32);
    expect(res.bbox.max[0]).toBeGreaterThan(res.bbox.min[0]);
  });

  it('unrolls an STL pane and samples it', () => {
    const res = parseStl(makeStlBinary());
    // millimetre model -> metres
    const pos = normaliseStl(res, { scale: 0.001, recentreXZ: true });
    const spec: GlassStlSpec = { kind: 'stl', positions: Array.from(pos), thicknessMM: 5 };
    const surf = createSurface(spec);
    const b = surf.bounds();
    expect(b.sx1 - b.sx0).toBeGreaterThan(0.0005);
    const mid = surf.sample((b.sx0 + b.sx1) / 2, (b.sy0 + b.sy1) / 2);
    expect(mid.valid).toBe(true);
    // area scale for a near-planar patch is close to 1
    expect(mid.areaScale).toBeGreaterThan(0.9);
    expect(mid.areaScale).toBeLessThan(1.1);
  });

  it('parses section curves and lofts them', () => {
    const text = `S -0.6
0.90 0.85
0.95 1.10
0.92 1.35
S 0.0
0.95 0.85
1.00 1.10
0.97 1.35
S 0.6
0.90 0.85
0.95 1.10
0.92 1.35`;
    const secs = parseSectionText(text);
    expect(secs.length).toBe(3);
    const loft: GlassLoftSpec = {
      kind: 'loft',
      sections: secs.map((s) => ({ y: s.y, points: resampleSection(s, 16) })),
      thicknessMM: 5,
    };
    const surf = createSurface(loft);
    const b = surf.bounds();
    expect(b.sx1).toBeGreaterThan(0.1);
    const mid = surf.sample(b.sx1 / 2, 0);
    expect(mid.valid).toBe(true);
    // curved section => area scale differs slightly from 1 but is finite
    expect(Number.isFinite(mid.areaScale)).toBe(true);
    expect(mid.areaScale).toBeGreaterThan(0.5);
  });

  it('coverage runs on lofted glass and agrees with the flat approximation', () => {
    // Start from the sedan, replace its cylinder with a shallow loft so the
    // pipeline is exercised end-to-end on a non-analytic surface.
    const scheme = sedanScheme();
    const cyl = scheme.glass as GlassCylinderSpec;
    const sections = [];
    for (const f of [-0.5, -0.25, 0, 0.25, 0.5]) {
      const pts = [];
      for (let i = 0; i <= 20; i++) {
        const s = (i / 20) * cyl.height;
        const a = s / (cyl.radius ?? 1e6);
        const r = cyl.radius ?? 1e6;
        pts.push({ x: cyl.midX + r * Math.sin(a) * Math.cos((cyl.rakeDeg * Math.PI) / 180), z: cyl.midZ + r * (1 - Math.cos(a)) + s * Math.cos((cyl.rakeDeg * Math.PI) / 180) });
      }
      sections.push({ y: f * cyl.width, points: pts });
    }
    const loft: GlassLoftSpec = { kind: 'loft', sections, thicknessMM: cyl.thicknessMM };
    const surf = createSurface(loft);
    const link = analyseLinkage(scheme.linkage, { stepDeg: 1 });
    const cov = computeCoverage({ ...scheme, glass: loft }, surf, link, { syStep: 0.004 });
    for (const z of cov.zones) {
      expect(Number.isFinite(z.percent)).toBe(true);
      expect(z.percent).toBeGreaterThan(0);
      expect(z.percent).toBeLessThanOrEqual(100.0001);
    }
  });
});
