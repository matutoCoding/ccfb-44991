/**
 * Glass import: STL (ASCII and binary) and section curves (loft).
 *
 * Both paths produce a `GlassSpec` in the vehicle frame so the rest of the
 * pipeline works unchanged. Units: STL coordinates are taken as metres; a
 * millimetre model can be scaled at import time.
 */

export interface StlParseResult {
  triangles: number;
  /** triangle soup, 9 floats per triangle */
  positions: Float32Array;
  /** model bounding box, m */
  bbox: { min: [number, number, number]; max: [number, number, number] };
  isBinary: boolean;
}

export function parseStl(buffer: ArrayBuffer): StlParseResult {
  // Binary STL: 80-byte header, uint32 count, then 50 bytes per triangle.
  const view = new DataView(buffer);
  const isBinary = buffer.byteLength >= 84 && view.getUint32(80, true) === (buffer.byteLength - 84) / 50;
  if (isBinary) {
    const count = view.getUint32(80, true);
    const positions = new Float32Array(count * 9);
    let off = 84;
    let p = 0;
    for (let i = 0; i < count; i++) {
      off += 12; // skip the facet normal
      for (let v = 0; v < 3; v++) {
        positions[p++] = view.getFloat32(off, true);
        positions[p++] = view.getFloat32(off + 4, true);
        positions[p++] = view.getFloat32(off + 8, true);
        off += 12;
      }
      off += 2; // attribute byte count
    }
    return { triangles: count, positions, bbox: bboxOf(positions), isBinary: true };
  }
  // ASCII STL
  const text = new TextDecoder().decode(buffer);
  const pts: number[] = [];
  const re = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    pts.push(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  const positions = new Float32Array(pts);
  return { triangles: Math.floor(positions.length / 9), positions, bbox: bboxOf(positions), isBinary: false };
}

function bboxOf(pos: Float32Array) {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], pos[i + k]);
      max[k] = Math.max(max[k], pos[i + k]);
    }
  }
  return { min, max };
}

/** Rescale / recentre a parsed STL into metres around the vehicle origin. */
export function normaliseStl(
  res: StlParseResult,
  opts: { scale: number; recentreXZ: boolean },
): Float32Array {
  const out = new Float32Array(res.positions.length);
  const cx = (res.bbox.min[0] + res.bbox.max[0]) / 2;
  const cz = (res.bbox.min[2] + res.bbox.max[2]) / 2;
  const cy = (res.bbox.min[1] + res.bbox.max[1]) / 2;
  for (let i = 0; i < res.positions.length; i += 3) {
    out[i] = (res.positions[i] - (opts.recentreXZ ? cx : 0)) * opts.scale;
    out[i + 1] = (res.positions[i + 1] - (opts.recentreXZ ? cy : 0)) * opts.scale;
    out[i + 2] = (res.positions[i + 2] - (opts.recentreXZ ? cz : 0)) * opts.scale;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Section curves                                                      */
/* ------------------------------------------------------------------ */

export interface SectionInput {
  /** vehicle Y station, m */
  y: number;
  /** cross-section points (X forward, Z up) */
  points: Array<{ x: number; z: number }>;
  /** optional label */
  label?: string;
}

/**
 * Parse a simple text format for section curves: one section per `S y`, then
 * `x z` pairs, one per line. Comments start with #.
 *
 *   S 0.0
 *   0.90 0.80
 *   0.95 1.00
 *   ...
 */
export function parseSectionText(text: string): SectionInput[] {
  const sections: SectionInput[] = [];
  let cur: SectionInput | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    if (/^S\b/i.test(line)) {
      const y = Number(line.split(/\s+/)[1]);
      if (!Number.isFinite(y)) continue;
      cur = { y, points: [] };
      sections.push(cur);
      continue;
    }
    const parts = line.split(/[\s,;]+/).map(Number);
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      if (!cur) {
        cur = { y: 0, points: [] };
        sections.push(cur);
      }
      cur.points.push({ x: parts[0], z: parts[1] });
    }
  }
  return sections.filter((s) => s.points.length >= 2);
}

/** Sample a section curve at N stations for the loft. */
export function resampleSection(sec: SectionInput, n: number): Array<{ x: number; z: number }> {
  const src = sec.points;
  if (src.length < 2) return src.slice();
  const cum: number[] = [0];
  for (let i = 1; i < src.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(src[i].x - src[i - 1].x, src[i].z - src[i - 1].z));
  }
  const total = cum[cum.length - 1];
  const out: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * total;
    let j = 1;
    while (j < cum.length - 1 && cum[j] < t) j++;
    const f = (t - cum[j - 1]) / Math.max(1e-9, cum[j] - cum[j - 1]);
    out.push({ x: src[j - 1].x + (src[j].x - src[j - 1].x) * f, z: src[j - 1].z + (src[j].z - src[j - 1].z) * f });
  }
  return out;
}
