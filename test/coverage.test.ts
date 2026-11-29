/**
 * Accuracy benchmark against a closed-form reference.
 *
 * A flat pane (null cylinder radius) raked 30° carries one blade from a pivot
 * sweeping a known angular interval over known radii. On a flat pane every zone
 * half-space is linear in the chart coordinates, so each zone becomes a convex
 * polygon, and the wiped part of it is the intersection of that polygon with an
 * annulus sector. The reference area is computed by clipping a very finely
 * segmented sector polygon (20 000 segments) against the zone planes —
 * completely independent of the scan-line integrator under test.
 */
import { describe, expect, it } from 'vitest';
import { CylinderSurface } from '../src/core/glass';
import { computeCoverage, sectorContains, sectorFromSpindle, type Sector } from '../src/core/coverage';
import { buildZones, computeStandardsPoints, type ZoneDefinition } from '../src/core/standards';
import type { GlassCylinderSpec, LinkageResult, WiperScheme } from '../src/core/types';
import { rad } from '../src/core/math';
import type { Vec2 } from '../src/core/math';

const GLASS: GlassCylinderSpec = {
  kind: 'cylinder',
  radius: null,
  rakeDeg: 30,
  midX: 0.9,
  midZ: 0.5,
  height: 0.62,
  width: 1.5,
  yOffset: 0,
  thicknessMM: 5,
};

const PIVOT = { sx: 0.0, sy: -0.45 };
const A0 = 40;
const A1 = 100;
const R0 = 0.3;
const R1 = 0.8;

function blankLinkage(leverMin: number[], leverMax: number[]): LinkageResult {
  return {
    crankDeg: [],
    leverDeg: leverMin.map(() => []),
    bladeDeg: [],
    transmissionDeg: [],
    leverMinDeg: leverMin,
    leverMaxDeg: leverMax,
    minTransmissionDeg: 60,
    minTransmissionCrankDeg: 0,
    deadPointsCrankDeg: [],
    assemblyLimitsCrankDeg: [],
    fullRotation: true,
    grashof: true,
    grashofNumbers: { s: 0.1, l: 0.5, p: 0.2, q: 0.3, satisfied: true },
    interference: [],
    ratio: [],
    swingDeg: leverMax.map((v, i) => v - leverMin[i]),
  };
}

function makeScheme(): WiperScheme {
  return {
    id: 'bench',
    name: 'bench',
    description: '',
    createdAt: 0,
    updatedAt: 0,
    vehicle: {
      label: 'bench',
      rPoint: { x: 0, y: 0, z: 0 },
      seatBackDeg: 25,
      seatRangeMM: 0,
      overallWidthMM: 1700,
      driverLeft: true,
    },
    glass: GLASS,
    linkage: {
      kind: 'fourbar',
      motor: { sx: -0.25, sy: -0.35 },
      crank: 0.09,
      coupler: 0.3,
      crankPhaseDeg: 0,
      crankSense: 1,
      linkThickness: 0.006,
      pinRadius: 0.01,
      obstacles: [],
      spindle: {
        id: 's1',
        at: PIVOT,
        lever: 0.12,
        leverPhaseDeg: 0,
        assembly: 'open',
        color: '#0af',
        blade: {
          innerRadius: R0,
          outerRadius: R1,
          halfWidth: 0,
          mountDeg: 0,
          clips: 5,
          armForceN: 20,
          bladeEI: 1.2,
          contactStiffness: 3000,
          overshootDeg: 0,
        },
      },
    },
    field: {
      preset: 'gb11555',
      zones: {
        A: { leftDeg: 13, rightDeg: 20, upDeg: 3, downDeg: 1, enabled: true },
        B: { leftDeg: 17, rightDeg: 17, upDeg: 7, downDeg: 5, enabled: false },
        C: { leftDeg: 15, rightDeg: 15, upDeg: 5, downDeg: 3, enabled: false },
      },
      thresholds: { A: 98, B: 80, C: 90 },
      eyePercentile: 95,
      showEyellipse: false,
      checkEyeVisibility: false,
    },
    speed: { lowCyclesPerMin: 30, highCyclesPerMin: 55, flipMs: 80, flipAmplitudeDeg: 2 },
    calc: { cellArea: 5e-5, rasterWidth: 120, rasterHeight: 120, minTransmissionDeg: 40 },
  };
}

/* ------------------------- polygon reference ------------------------- */

function clipHalfPlane(poly: Vec2[], a: number, b: number, c: number): Vec2[] {
  const out: Vec2[] = [];
  const inside = (p: Vec2) => a * p.x + b * p.y + c >= -1e-13;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const pin = inside(p);
    const qin = inside(q);
    if (pin) out.push(p);
    if (pin !== qin) {
      const dp = a * p.x + b * p.y + c;
      const dq = a * q.x + b * q.y + c;
      const t = dp / (dp - dq);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  }
  return out;
}

function polyArea(poly: Vec2[]): number {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    s += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y);
  }
  return Math.abs(s / 2);
}

function zoneChartPlanes(scheme: WiperScheme): Array<[number, number, number]> {
  const pts = computeStandardsPoints(scheme.vehicle);
  const zones = buildZones(pts.V1, pts.V2, scheme.field.zones, scheme.vehicle.driverLeft);
  const zone = zones.find((z) => z.id === 'A')!;
  const g = scheme.glass as GlassCylinderSpec;
  const rake = rad(g.rakeDeg);
  const cx = -Math.sin(rake);
  const cz = Math.cos(rake);
  return zone.planes.map((hs) => {
    const a = hs.n.x * cx + hs.n.z * cz;
    const b = hs.n.y;
    const c = hs.n.x * g.midX + hs.n.z * g.midZ - hs.d;
    return [a, b, c] as [number, number, number];
  });
}

function rectPoly(b: { sx0: number; sy0: number; sx1: number; sy1: number }): Vec2[] {
  return [
    { x: b.sx0, y: b.sy0 },
    { x: b.sx1, y: b.sy0 },
    { x: b.sx1, y: b.sy1 },
    { x: b.sx0, y: b.sy1 },
  ];
}

function sectorOutline(s: Sector, n: number): Vec2[] {
  const pts: Vec2[] = [];
  const a0 = rad(s.a0);
  const a1 = rad(s.a1);
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    pts.push({ x: s.cx + Math.cos(a) * s.r1, y: s.cy + Math.sin(a) * s.r1 });
  }
  for (let i = n; i >= 0; i--) {
    const a = a0 + ((a1 - a0) * i) / n;
    pts.push({ x: s.cx + Math.cos(a) * s.r0, y: s.cy + Math.sin(a) * s.r0 });
  }
  return pts;
}

describe('coverage accuracy vs closed-form', () => {
  it('sector membership matches the analytic annulus', () => {
    const spindle = (makeScheme().linkage as never as { spindle: never }).spindle;
    const sector = sectorFromSpindle(spindle, A0, A1, 0);
    const am = rad((A0 + A1) / 2);
    const rm = (R0 + R1) / 2;
    expect(sectorContains(sector, PIVOT.sx + Math.cos(am) * rm, PIVOT.sy + Math.sin(am) * rm)).toBe(true);
    expect(
      sectorContains(sector, PIVOT.sx + Math.cos(am) * (R1 + 0.01), PIVOT.sy + Math.sin(am) * (R1 + 0.01)),
    ).toBe(false);
    const outside = rad(A1 + 5);
    expect(sectorContains(sector, PIVOT.sx + Math.cos(outside) * rm, PIVOT.sy + Math.sin(outside) * rm)).toBe(false);
  });

  it('zone area and wiped area agree with the polygon reference within 0.5 %', () => {
    const scheme = makeScheme();
    const surface = new CylinderSurface(GLASS);
    const link = blankLinkage([A0], [A1]);
    const res = computeCoverage(scheme, surface, link, { syStep: 0.0005, rasterWidth: 120, rasterHeight: 120 });

    const planes = zoneChartPlanes(scheme);
    const b = surface.bounds();
    let zonePoly = rectPoly(b);
    for (const [a, bb, c] of planes) zonePoly = clipHalfPlane(zonePoly, a, bb, c);
    const zoneRef = polyArea(zonePoly);
    expect(zoneRef).toBeGreaterThan(0.005);

    const sector: Sector = { cx: PIVOT.sx, cy: PIVOT.sy, r0: R0, r1: R1, halfWidth: 0, a0: A0, a1: A1 };
    let wipedPoly = sectorOutline(sector, 20000);
    for (const [a, bb, c] of planes) wipedPoly = clipHalfPlane(wipedPoly, a, bb, c);
    const wipedRef = polyArea(wipedPoly);

    const zone = res.zones.find((z) => z.id === 'A')!;
    const zoneErr = Math.abs(zone.areaM2 - zoneRef) / zoneRef;
    const wipedErr = Math.abs(zone.wipedM2 - wipedRef) / wipedRef;
    const pctRef = (100 * wipedRef) / zoneRef;
    const pctErr = Math.abs(zone.percent - pctRef);

    console.log(
      `zone A : computed ${zone.areaM2.toFixed(6)} m², reference ${zoneRef.toFixed(6)} m² → ${(zoneErr * 100).toFixed(4)} %`,
    );
    console.log(
      `wiped  : computed ${zone.wipedM2.toFixed(6)} m², reference ${wipedRef.toFixed(6)} m² → ${(wipedErr * 100).toFixed(4)} %`,
    );
    console.log(
      `coverage: computed ${zone.percent.toFixed(4)} %, reference ${pctRef.toFixed(4)} % → ${pctErr.toFixed(4)} pp`,
    );

    expect(zoneErr).toBeLessThan(0.005);
    expect(wipedErr).toBeLessThan(0.005);
    expect(pctErr).toBeLessThan(0.5); // percentage points
  });

  it('the result is stable when the scan step is coarsened 20×', () => {
    const scheme = makeScheme();
    const surface = new CylinderSurface(GLASS);
    const link = blankLinkage([A0], [A1]);
    const coarse = computeCoverage(scheme, surface, link, { syStep: 0.02 });
    const fine = computeCoverage(scheme, surface, link, { syStep: 0.001 });
    const diffPct = Math.abs(coarse.zones[0].percent - fine.zones[0].percent);
    console.log(`scan-step sensitivity: ${diffPct.toExponential(2)} pp`);
    expect(diffPct).toBeLessThan(0.05);
  });

  it('a whole-pane zone matches the exact rectangle area', () => {
    const scheme = makeScheme();
    const surface = new CylinderSurface(GLASS);
    const b = surface.bounds();
    const whole: ZoneDefinition = {
      id: 'A',
      planes: [],
      edgeInset: 0,
      description: '',
      angles: scheme.field.zones.A,
    };
    const link = blankLinkage([A0], [A1]);
    const res = computeCoverage(scheme, surface, link, { zones: [whole], syStep: 0.002 });
    const exact = (b.sx1 - b.sx0) * (b.sy1 - b.sy0);
    const err = Math.abs(res.zones[0].areaM2 - exact) / exact;
    console.log(
      `whole glass: computed ${res.zones[0].areaM2.toFixed(6)} m², exact ${exact.toFixed(6)} m² → ${(err * 100).toFixed(5)} %`,
    );
    expect(err).toBeLessThan(0.005);
  });
});
