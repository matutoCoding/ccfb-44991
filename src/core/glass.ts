/**
 * Glass surface models.
 *
 * All three glass sources (analytic cylinder, loft of section curves, STL mesh)
 * expose the same interface in "chart" coordinates:
 *   sx — arc length up the glass (m)
 *   sy — distance across the glass (m, +left / +Y)
 * The chart is what GB 11565 §5.2 calls the developed view: wipers are laid out
 * and drawn on it. Every sample reports `areaScale`, the true glass area per
 * unit chart area, so areas and coverage stay correct on curved or arbitrary
 * surfaces. For the analytic Y-axis cylinder areaScale is exactly 1.
 */
import type { ChartPoint, GlassCylinderSpec, GlassLoftSpec, GlassSpec, GlassStlSpec } from './types';
import { clamp, pointInPolygon, rad, v3, vadd, vcross, vdot, vlen, vnorm, vscale, vsub } from './math';
import type { Vec2, Vec3 } from './math';

export interface SurfaceSample {
  /** 3D point on the outer glass surface */
  p: Vec3;
  /** unit normal pointing away from the glass toward the driver (inward) */
  n: Vec3;
  /** true glass area per unit chart area (dimensionless) */
  areaScale: number;
  valid: boolean;
}

export interface SurfaceBounds {
  sx0: number;
  sy0: number;
  sx1: number;
  sy1: number;
}

export interface Surface {
  readonly spec: GlassSpec;
  bounds(): SurfaceBounds;
  sample(sx: number, sy: number): SurfaceSample;
  contains(sx: number, sy: number): boolean;
  /** outline in chart coords (closed polygon) */
  outline(): ChartPoint[];
  /**
   * Build a renderable triangle mesh of the glass with UV = normalised chart.
   * `segU`, `segV` only applies to parametric surfaces.
   */
  buildMesh(segU?: number, segV?: number): { positions: Float32Array; normals: Float32Array; uvs: Float32Array; indices: Uint32Array };
}

const DEFAULT_OUTLINE = (sx1: number, sy0: number, sy1: number): ChartPoint[] => [
  { sx: 0, sy: sy0 },
  { sx: sx1, sy: sy0 },
  { sx: sx1, sy: sy1 },
  { sx: 0, sy: sy1 },
];

function outlineOf(spec: GlassSpec, sx1: number, sy0: number, sy1: number): ChartPoint[] {
  const o = (spec as { outline?: ChartPoint[] }).outline;
  return o && o.length >= 3 ? o : DEFAULT_OUTLINE(sx1, sy0, sy1);
}

/* ------------------------------------------------------------------ */
/* Analytic cylinder with axis along Y                                 */
/* ------------------------------------------------------------------ */

export class CylinderSurface implements Surface {
  readonly spec: GlassCylinderSpec;
  /** point at chart (0, 0, yOffset) */
  private readonly p0: Vec3;
  /** tangent at chart sx = 0 (up the glass) */
  private readonly t0: Vec3;
  /** inward normal (toward driver) at sx = 0 */
  private readonly n0: Vec3;
  private readonly radius: number | null;

  constructor(spec: GlassCylinderSpec) {
    this.spec = spec;
    const r = rad(spec.rakeDeg);
    this.radius = spec.radius;
    this.p0 = v3(spec.midX, spec.yOffset, spec.midZ);
    this.t0 = v3(-Math.sin(r), 0, Math.cos(r));
    this.n0 = v3(-Math.cos(r), 0, -Math.sin(r));
  }

  bounds(): SurfaceBounds {
    const half = this.spec.width / 2;
    return {
      sx0: 0,
      sy0: this.spec.yOffset - half,
      sx1: this.spec.height,
      sy1: this.spec.yOffset + half,
    };
  }

  /** position on the centre-line at arc length s, plus its tangent */
  private arc(s: number): { p: Vec3; t: Vec3 } {
    const R = this.radius;
    if (R === null || Math.abs(R) > 1e6) {
      return { p: vadd(this.p0, vscale(this.t0, s)), t: this.t0 };
    }
    const a = s / R;
    const cosA = Math.cos(a);
    const sinA = Math.sin(a);
    // p = P0 + R n0 (1 - cos a) + R t0 sin a ; C = P0 + R n0
    const p = vadd(this.p0, vadd(vscale(this.n0, R * (1 - cosA)), vscale(this.t0, R * sinA)));
    const t = vnorm(vadd(vscale(this.n0, sinA), vscale(this.t0, cosA)));
    return { p, t };
  }

  sample(sx: number, sy: number): SurfaceSample {
    const { p, t } = this.arc(sx);
    const n = vnorm(vcross(v3(0, 1, 0), t));
    const b = this.bounds();
    const valid =
      sx >= b.sx0 - 1e-9 && sx <= b.sx1 + 1e-9 && sy >= b.sy0 - 1e-9 && sy <= b.sy1 + 1e-9;
    return {
      p: v3(p.x, sy, p.z),
      // vcross(Y, t) flips the sign depending on tangent; enforce inward-facing
      n: this.inward(n),
      areaScale: 1,
      valid,
    };
  }

  private inward(n: Vec3): Vec3 {
    // inward normal must have a component toward the driver: dot with n0 > 0
    return n.x * this.n0.x + n.y * this.n0.y + n.z * this.n0.z >= 0 ? n : vscale(n, -1);
  }

  contains(sx: number, sy: number): boolean {
    const b = this.bounds();
    if (sx < b.sx0 || sx > b.sx1 || sy < b.sy0 || sy > b.sy1) return false;
    const o = this.outline();
    if (o.length !== 4) return pointInPolygon(sx, sy, o.map((q) => ({ x: q.sx, y: q.sy })));
    return true;
  }

  outline(): ChartPoint[] {
    const b = this.bounds();
    return outlineOf(this.spec, b.sx1, b.sy0, b.sy1);
  }

  buildMesh(segU = 96, segV = 96) {
    return parametricMesh(this, segU, segV);
  }
}

/* ------------------------------------------------------------------ */
/* Loft of cross-section curves                                        */
/* ------------------------------------------------------------------ */

interface ResampledSection {
  y: number;
  xs: number[];
  zs: number[];
  length: number;
}

export class LoftSurface implements Surface {
  readonly spec: GlassLoftSpec;
  private sections: ResampledSection[] = [];
  private n = 0;
  private meanLength = 0;
  private yMin = 0;
  private yMax = 0;
  private syMin = 0;
  private syMax = 0;

  constructor(spec: GlassLoftSpec) {
    this.spec = spec;
    this.prepare();
  }

  private prepare() {
    const raw = this.spec.sections;
    if (raw.length < 2) throw new Error('Loft needs at least two sections');
    // common resolution: max point count
    const n = Math.max(...raw.map((s) => s.points.length));
    this.n = n;
    const resampled: ResampledSection[] = raw.map((s) => {
      const len = polylineLength(s.points);
      const xs: number[] = [];
      const zs: number[] = [];
      const N = n;
      for (let i = 0; i < N; i++) {
        const f = i / (N - 1);
        const t = f * len;
        const q = pointAtArc(s.points, t);
        xs.push(q.x);
        zs.push(q.z);
      }
      return { y: s.y, xs, zs, length: len };
    });
    resampled.sort((a, b) => a.y - b.y);
    this.sections = resampled;
    this.meanLength = resampled.reduce((a, s) => a + s.length, 0) / resampled.length;
    this.yMin = resampled[0].y;
    this.yMax = resampled[resampled.length - 1].y;
    const pad = 0;
    this.syMin = this.yMin + pad;
    this.syMax = this.yMax - pad;
  }

  bounds(): SurfaceBounds {
    return { sx0: 0, sy0: this.syMin, sx1: this.meanLength, sy1: this.syMax };
  }

  private rawPoint(sx: number, sy: number): Vec3 {
    const u = clamp(sx / this.meanLength, 0, 1) * (this.n - 1);
    const i0 = Math.min(this.n - 2, Math.floor(u));
    const fu = u - i0;
    // find section bracket
    const secs = this.sections;
    let j = 0;
    while (j < secs.length - 2 && sy > secs[j + 1].y) j++;
    const A = secs[j];
    const B = secs[j + 1];
    const dv = B.y - A.y;
    const fv = dv > 1e-9 ? clamp((sy - A.y) / dv, 0, 1) : 0;
    const lerpArr = (arr: number[]) => arr[i0] * (1 - fu) + arr[i0 + 1] * fu;
    const ax = lerpArr(A.xs);
    const az = lerpArr(A.zs);
    const bx = lerpArr(B.xs);
    const bz = lerpArr(B.zs);
    return v3(ax * (1 - fv) + bx * fv, sy, az * (1 - fv) + bz * fv);
  }

  sample(sx: number, sy: number): SurfaceSample {
    const b = this.bounds();
    const valid =
      sx >= b.sx0 - 1e-9 && sx <= b.sx1 + 1e-9 && sy >= b.sy0 - 1e-9 && sy <= b.sy1 + 1e-9;
    const p = this.rawPoint(sx, sy);
    const hx = Math.max(1e-4, (b.sx1 - b.sx0) * 1e-3);
    const hy = Math.max(1e-4, (b.sy1 - b.sy0) * 1e-3);
    const pu = vsub(this.rawPoint(sx + hx, sy), this.rawPoint(sx - hx, sy));
    const pv = vsub(this.rawPoint(sx, sy + hy), this.rawPoint(sx, sy - hy));
    const cr = vcross(pu, pv);
    const jac = vlen(cr) / (4 * hx * hy);
    const n = vnorm(vscale(cr, -1)); // orient toward driver
    return { p, n, areaScale: jac, valid };
  }

  contains(sx: number, sy: number): boolean {
    const b = this.bounds();
    if (sx < b.sx0 || sx > b.sx1 || sy < b.sy0 || sy > b.sy1) return false;
    const o = this.outline();
    if (o.length !== 4) return pointInPolygon(sx, sy, o.map((q) => ({ x: q.sx, y: q.sy })));
    return true;
  }

  outline(): ChartPoint[] {
    const b = this.bounds();
    return outlineOf(this.spec, b.sx1, b.sy0, b.sy1);
  }

  buildMesh(segU = 96, segV = 96) {
    return parametricMesh(this, segU, segV);
  }
}

/* ------------------------------------------------------------------ */
/* STL mesh, unrolled about a Y-axis cylinder                          */
/* ------------------------------------------------------------------ */

interface ChartTri {
  /** chart coords of the three vertices */
  c: [number, number, number, number, number, number];
  /** 3D coords */
  p: [Vec3, Vec3, Vec3];
}

export class MeshSurface implements Surface {
  readonly spec: GlassStlSpec;
  private tris: ChartTri[] = [];
  private sx0 = 0;
  private sx1 = 1;
  private sy0 = 0;
  private sy1 = 1;
    private pe1: Vec3 = v3(1, 0, 0);
  private pe2: Vec3 = v3(0, 0, 1);
  private pn: Vec3 = v3(0, 1, 0);
  private pc: Vec3 = v3(0, 0, 0);
  /** bucket grid for point location */
  private bu = 1;
  private bv = 1;
  private buckets: number[][] = [];
  /** fallback outline: chart bounding rectangle */
  private outl: ChartPoint[] = [];

  constructor(spec: GlassStlSpec) {
    this.spec = spec;
    this.prepare();
  }

  private prepare() {
    const pos = this.spec.positions;
    if (pos.length < 9) throw new Error('STL has no triangles');
    // Develop onto the glass's own mean plane. Fitting a plane to the vertex
    // cloud and projecting orthogonally along its normal keeps near-planar
    // panes distortion-free (area scale ≈ 1); for a strongly curved pane the
    // per-triangle area scale recorded below keeps areas exact in any case.
    let cx = 0, cy = 0, cz = 0;
    const count = pos.length / 3;
    for (let i = 0; i < pos.length; i += 3) { cx += pos[i]; cy += pos[i + 1]; cz += pos[i + 2]; }
    cx /= count; cy /= count; cz /= count;
    // plane normal from the area-weighted vertex average of triangle normals
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i + 8 < pos.length; i += 9) {
      const ax = pos[i] - cx, ay = pos[i + 1] - cy, az = pos[i + 2] - cz;
      const bx = pos[i + 3] - cx, by = pos[i + 4] - cy, bz = pos[i + 5] - cz;
      const dx = pos[i + 6] - cx, dy = pos[i + 7] - cy, dz = pos[i + 8] - cz;
      // cross((b-a),(d-a))
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = dx - ax, vy = dy - ay, vz = dz - az;
      nx += uy * vz - uz * vy;
      ny += uz * vx - ux * vz;
      nz += ux * vy - uy * vx;
    }
    let nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    // in-plane basis: e1 = horizontal (mostly Y), e2 = up the glass
    const e1 = vnorm(v3(ny, -nx, 0));
    const e1b = Math.hypot(e1.x, e1.y, e1.z) < 1e-6 ? v3(1, 0, 0) : e1;
    const e2 = vnorm(vcross(v3(nx, ny, nz), e1b));
    const chartPts: Array<{ sx: number; sy: number; p: Vec3 }> = [];
    for (let i = 0; i < pos.length; i += 3) {
      const p = v3(pos[i], pos[i + 1], pos[i + 2]);
      const d = vsub(p, v3(cx, cy, cz));
      const sx = vdot(d, e2);
      const sy = vdot(d, e1b);
      chartPts.push({ sx, sy, p });
    }
    let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity;
    for (const q of chartPts) {
      sx0 = Math.min(sx0, q.sx); sx1 = Math.max(sx1, q.sx);
      sy0 = Math.min(sy0, q.sy); sy1 = Math.max(sy1, q.sy);
    }
    this.sx0 = sx0; this.sx1 = sx1; this.sy0 = sy0; this.sy1 = sy1;
    const shift = sx0;
    for (let t = 0; t + 2 < chartPts.length; t += 3) {
      const a = chartPts[t], b = chartPts[t + 1], c = chartPts[t + 2];
      this.tris.push({
        c: [a.sx - shift, a.sy, b.sx - shift, b.sy, c.sx - shift, c.sy],
        p: [a.p, b.p, c.p],
      });
    }
    this.sx0 = 0;
    this.sx1 -= shift;
    // store the projection basis so sample() can place points exactly
    this.pe1 = e1b; this.pe2 = e2; this.pn = v3(nx, ny, nz); this.pc = v3(cx, cy, cz);
    this.buckets = [];
    this.bu = 64;
    this.bv = 64;
    const n = this.bu * this.bv;
    this.buckets = Array.from({ length: n }, () => [] as number[]);
    this.tris.forEach((tri, ti) => {
      const minU = Math.min(tri.c[0], tri.c[2], tri.c[4]);
      const maxU = Math.max(tri.c[0], tri.c[2], tri.c[4]);
      const minV = Math.min(tri.c[1], tri.c[3], tri.c[5]);
      const maxV = Math.max(tri.c[1], tri.c[3], tri.c[5]);
      const i0 = this.bucketIndex(minU, minV, -1);
      const i1 = this.bucketIndex(maxU, maxV, 1);
      for (let j = Math.max(0, i0.y); j <= Math.min(this.bv - 1, i1.y); j++) {
        for (let i = Math.max(0, i0.x); i <= Math.min(this.bu - 1, i1.x); i++) {
          this.buckets[j * this.bu + i].push(ti);
        }
      }
    });
    this.outl = [
      { sx: this.sx0, sy: this.sy0 },
      { sx: this.sx1, sy: this.sy0 },
      { sx: this.sx1, sy: this.sy1 },
      { sx: this.sx0, sy: this.sy1 },
    ];
  }

  private bucketIndex(sx: number, sy: number, round: -1 | 1): { x: number; y: number } {
    const u = ((sx - this.sx0) / (this.sx1 - this.sx0)) * (this.bu - 1);
    const v = ((sy - this.sy0) / (this.sy1 - this.sy0)) * (this.bv - 1);
    const f = round < 0 ? Math.floor : Math.ceil;
    return { x: clamp(f(u), 0, this.bu - 1), y: clamp(f(v), 0, this.bv - 1) };
  }

  bounds(): SurfaceBounds {
    return { sx0: this.sx0, sy0: this.sy0, sx1: this.sx1, sy1: this.sy1 };
  }

  private locate(sx: number, sy: number): { ti: number; w: [number, number, number] } | null {
    const bi = this.bucketIndex(sx, sy, -1);
    const list = this.buckets[bi.y * this.bu + bi.x];
    if (!list) return null;
    for (const ti of list) {
      const c = this.tris[ti].c;
      const w = barycentric(sx, sy, c);
      if (w) return { ti, w };
    }
    return null;
  }

  sample(sx: number, sy: number): SurfaceSample {
    const hit = this.locate(sx, sy);
    if (!hit) {
      // outside the mesh: map through the mean plane so callers still get a
      // sensible position, flagged invalid
      const p = vadd(this.pc, vadd(vscale(this.pe2, sx), vscale(this.pe1, sy)));
      return { p, n: this.pn, areaScale: 1, valid: false };
    }
    const tri = this.tris[hit.ti];
    const [w0, w1, w2] = hit.w;
    const p = vadd(vadd(vscale(tri.p[0], w0), vscale(tri.p[1], w1)), vscale(tri.p[2], w2));
    // triangle normal in 3D, oriented toward -X (driver side)
    let n = vnorm(vcross(vsub(tri.p[1], tri.p[0]), vsub(tri.p[2], tri.p[0])));
    if (n.x > 0) n = vscale(n, -1);
    const areaChart = Math.abs(
      (tri.c[2] - tri.c[0]) * (tri.c[5] - tri.c[1]) - (tri.c[4] - tri.c[0]) * (tri.c[3] - tri.c[1]),
    ) / 2;
    const area3D = vlen(vcross(vsub(tri.p[1], tri.p[0]), vsub(tri.p[2], tri.p[0]))) / 2;
    const areaScale = areaChart > 1e-12 ? area3D / areaChart : 1;
    return { p, n, areaScale, valid: true };
  }

  contains(sx: number, sy: number): boolean {
    return this.locate(sx, sy) !== null;
  }

  outline(): ChartPoint[] {
    return this.outl;
  }

  buildMesh() {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const du = this.sx1 - this.sx0;
    const dv = this.sy1 - this.sy0;
    for (const tri of this.tris) {
      const idx = positions.length / 3;
      let n = vnorm(vcross(vsub(tri.p[1], tri.p[0]), vsub(tri.p[2], tri.p[0])));
      if (n.x > 0) n = vscale(n, -1);
      for (let k = 0; k < 3; k++) {
        positions.push(tri.p[k].x, tri.p[k].y, tri.p[k].z);
        normals.push(n.x, n.y, n.z);
        uvs.push((tri.c[k * 2] - this.sx0) / du, (tri.c[k * 2 + 1] - this.sy0) / dv);
      }
      indices.push(idx, idx + 1, idx + 2);
    }
    return {
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      uvs: new Float32Array(uvs),
      indices: new Uint32Array(indices),
    };
  }
}

export function createSurface(spec: GlassSpec): Surface {
  switch (spec.kind) {
    case 'cylinder':
      return new CylinderSurface(spec);
    case 'loft':
      return new LoftSurface(spec);
    case 'stl':
      return new MeshSurface(spec);
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function polylineLength(pts: Array<{ x: number; z: number }>): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  return l;
}

function pointAtArc(pts: Array<{ x: number; z: number }>, t: number): { x: number; z: number } {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    if (acc + seg >= t) {
      const f = seg > 1e-12 ? (t - acc) / seg : 0;
      return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f };
    }
    acc += seg;
  }
  return { ...pts[pts.length - 1] };
}

function barycentric(
  px: number,
  py: number,
  c: [number, number, number, number, number, number],
): [number, number, number] | null {
  const x0 = c[0];
  const y0 = c[1];
  const x1 = c[2];
  const y1 = c[3];
  const x2 = c[4];
  const y2 = c[5];
  const det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
  if (Math.abs(det) < 1e-15) return null;
  const w0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / det;
  const w1 = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / det;
  const w2 = 1 - w0 - w1;
  const eps = -1e-9;
  if (w0 < eps || w1 < eps || w2 < eps) return null;
  return [w0, w1, w2];
}

function parametricMesh(surface: Surface, segU: number, segV: number) {
  const b = surface.bounds();
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let j = 0; j <= segV; j++) {
    const fv = j / segV;
    const sy = b.sy0 + (b.sy1 - b.sy0) * fv;
    for (let i = 0; i <= segU; i++) {
      const fu = i / segU;
      const sx = b.sx0 + (b.sx1 - b.sx0) * fu;
      const s = surface.sample(sx, sy);
      positions.push(s.p.x, s.p.y, s.p.z);
      normals.push(s.n.x, s.n.y, s.n.z);
      uvs.push(fu, fv);
    }
  }
  const stride = segU + 1;
  for (let j = 0; j < segV; j++) {
    for (let i = 0; i < segU; i++) {
      const a = j * stride + i;
      const bb = a + 1;
      const cc = a + stride;
      const d = cc + 1;
      indices.push(a, cc, bb, bb, cc, d);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

/** Small helper used by the UI for chart-space rectangle tests. */
export function chartRect(b: SurfaceBounds): Vec2[] {
  return [
    { x: b.sx0, y: b.sy0 },
    { x: b.sx1, y: b.sy0 },
    { x: b.sx1, y: b.sy1 },
    { x: b.sx0, y: b.sy1 },
  ];
}
