/**
 * Data model for the wiper coverage verification system.
 * Coordinates: vehicle frame X forward, Y left, Z up, metres.
 *
 * Glass "development" chart: sx = arc length up the glass (m), sy = across the
 * glass (m, +left). Wiper layouts are edited in this chart, mirroring the
 * developed-view method of GB 11565 §5.2. Every grid cell carries its true area
 * scale from the 3D surface, so reported areas stay accurate on curved glass.
 */
import type { Vec3 } from './math';

export interface ChartPoint {
  sx: number;
  sy: number;
}

/** Cylinder whose axis runs along Y. `radius: null` means a flat plane. */
export interface GlassCylinderSpec {
  kind: 'cylinder';
  radius: number | null;
  /** rake of the surface from vertical, deg (0 = vertical glass) */
  rakeDeg: number;
  /** point on the glass at chart (0,0) */
  midX: number;
  midZ: number;
  /** extent up the glass, m */
  height: number;
  /** extent across the car, m */
  width: number;
  /** vehicle Y of the glass lateral centre */
  yOffset: number;
  thicknessMM: number;
}

export interface GlassSection {
  /** cross-section polyline in the vehicle XZ plane */
  points: Array<{ x: number; z: number }>;
  /** vehicle Y station of this section, m */
  y: number;
}

export interface GlassLoftSpec {
  kind: 'loft';
  sections: GlassSection[];
  thicknessMM: number;
}

export interface GlassStlSpec {
  kind: 'stl';
  /** triangle soup, 9 floats per triangle, metres */
  positions: number[];
  thicknessMM: number;
}

export type GlassSpec = GlassCylinderSpec | GlassLoftSpec | GlassStlSpec;

export interface VehicleSpec {
  label: string;
  /** R point, vehicle frame */
  rPoint: Vec3;
  /** design seat-back angle, deg (25 = GB 11562 base table) */
  seatBackDeg: number;
  /** horizontal seat adjustment range, mm (P point X correction) */
  seatRangeMM: number;
  /** overall width, mm (selects the FMVSS angle table) */
  overallWidthMM: number;
  /** true if the driver sits on the +Y side */
  driverLeft: boolean;
  /** optional A-pillar section polygons for the obstruction angle (chart coords) */
  pillars?: Array<{ side: 'left' | 'right'; poly: ChartPoint[] }>;
}

/** Four plane angles that bound a vision zone, per GB 11555 / FMVSS 104. */
export interface ZoneAngles {
  /** left vertical plane angle from X axis, deg */
  leftDeg: number;
  /** right vertical plane angle from X axis, deg */
  rightDeg: number;
  /** elevation above horizontal, deg */
  upDeg: number;
  /** depression below horizontal, deg */
  downDeg: number;
  enabled: boolean;
  /**
   * Interpret `rightDeg` as the mirror of the left boundary about the vehicle
   * longitudinal centre plane (GB 11555 B zone), rather than an angle about the
   * V line (GB 11555 A zone / FMVSS). When set, `rightDeg` is ignored.
   */
  mirrorRight?: boolean;
}

export interface ZoneSpec {
  A: ZoneAngles;
  B: ZoneAngles;
  C: ZoneAngles;
}

export interface FieldSpec {
  /** which standard the zone angles came from */
  preset: 'gb11555' | 'fmvss104' | 'custom';
  zones: ZoneSpec;
  /** minimum wiped coverage per zone, % */
  thresholds: { A: number; B: number; C: number };
  /** eyellipse percentile used for the eye model */
  eyePercentile: 95 | 99;
  showEyellipse: boolean;
  /** show the eye model and visibility diagnostics */
  checkEyeVisibility: boolean;
}

export interface BladeSpec {
  /** inner / outer contact radius on the glass, chart metres */
  innerRadius: number;
  outerRadius: number;
  /** contact half width, m */
  halfWidth: number;
  /** blade mounting angle relative to the lever, deg */
  mountDeg: number;
  /** pressure clips along the blade */
  clips: number;
  /** arm spring force at the blade, N */
  armForceN: number;
  /** blade bending stiffness EI, N m^2 */
  bladeEI: number;
  /** contact foundation stiffness, N/m^2 */
  contactStiffness: number;
  /** extra sweep at the reversal ends (inertia overshoot), deg */
  overshootDeg: number;
}

export interface SpindleSpec {
  id: string;
  /** spindle centre in chart coordinates */
  at: ChartPoint;
  /** lever length c, m */
  lever: number;
  /** lever angle at crank angle 0, deg (chart angle, 0 = +sx) */
  leverPhaseDeg: number;
  /** which of the two assembly branches to use */
  assembly: 'open' | 'crossed';
  blade: BladeSpec;
  color: string;
}

export interface Obstacle {
  at: ChartPoint;
  radius: number;
  label: string;
}

export interface FourBarSpec {
  kind: 'fourbar';
  motor: ChartPoint;
  /** crank length a, m */
  crank: number;
  /** coupler length b, m */
  coupler: number;
  crankPhaseDeg: number;
  crankSense: 1 | -1;
  linkThickness: number;
  pinRadius: number;
  spindle: SpindleSpec;
  obstacles: Obstacle[];
}

export interface OpposedSpec {
  kind: 'opposed';
  motor: ChartPoint;
  /** crank pin radius on the driving plate, m */
  crank: number;
  crankPhaseDeg: number;
  crankSense: 1 | -1;
  /** total distance between the two crank pins, m */
  pinSeparation: number;
  /** coupler length to each spindle */
  couplers: [number, number];
  linkThickness: number;
  pinRadius: number;
  spindles: [SpindleSpec, SpindleSpec];
  obstacles: Obstacle[];
}

export type LinkageSpec = FourBarSpec | OpposedSpec;

export interface WiperScheme {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  vehicle: VehicleSpec;
  glass: GlassSpec;
  linkage: LinkageSpec;
  field: FieldSpec;
  speed: {
    lowCyclesPerMin: number;
    highCyclesPerMin: number;
    /** blade reversal (flip) dwell, ms */
    flipMs: number;
    /** reversal jitter amplitude, deg */
    flipAmplitudeDeg: number;
  };
  calc: {
    /** target area for adaptive coverage leaves, m^2 */
    cellArea: number;
    /** display raster resolution */
    rasterWidth: number;
    rasterHeight: number;
    /** minimum transmission angle, deg */
    minTransmissionDeg: number;
  };
  shots?: Record<string, string>;
}

export type Severity = 'fail' | 'warn' | 'info' | 'pass';

export interface CheckItem {
  id: string;
  label: string;
  value: number | null;
  unit: string;
  limit: number | null;
  pass: boolean;
  severity: Severity;
  detail: string;
}

export interface ZoneResult {
  id: 'A' | 'B' | 'C';
  label: string;
  areaM2: number;
  wipedM2: number;
  percent: number;
  requiredPercent: number;
  pass: boolean;
  /** integration error bound, m^2 */
  errorM2: number;
  /** propagated error of the coverage percentage, percentage points */
  errorPct: number;
}

export interface LinkageResult {
  /** crank angle samples, deg */
  crankDeg: number[];
  /** lever angles per spindle, deg; NaN where not assemblable */
  leverDeg: number[][];
  /** blade angles per spindle, deg */
  bladeDeg: number[][];
  transmissionDeg: number[][];
  leverMinDeg: number[];
  leverMaxDeg: number[];
  minTransmissionDeg: number;
  minTransmissionCrankDeg: number;
  /** crank angles of exact toggle / dead points, deg */
  deadPointsCrankDeg: number[];
  /** crank angles where the loop cannot close at all, deg */
  assemblyLimitsCrankDeg: number[];
  fullRotation: boolean;
  grashof: boolean;
  /** sum of links, for the Grashof report */
  grashofNumbers: { s: number; l: number; p: number; q: number; satisfied: boolean };
  interference: InterferenceRecord[];
  /** dpsi/dtheta per spindle at each sample */
  ratio: number[][];
  /** largest lever swing, deg */
  swingDeg: number[];
}

export interface InterferenceRecord {
  crankDeg: number;
  parts: [string, string];
  /** closest distance, m (negative = overlap) */
  clearance: number;
  severity: 'collision' | 'near' | 'blade';
  note: string;
}

export interface SweepFrame {
  t: number;
  crankDeg: number;
  /** blade segments in chart coords per spindle */
  blades: Array<{ sx0: number; sy0: number; sx1: number; sy1: number }>;
  bladeDeg: number[];
  direction: number[];
  /** normalised contact pressure along the blade (0..1) */
  pressure: number[][];
  /** reversal jitter 0..1 per spindle */
  flip: number[];
}

export interface CoverageGrid {
  sx0: number;
  sy0: number;
  sx1: number;
  sy1: number;
  nu: number;
  nv: number;
  /** wiped coverage fraction per cell 0..1, v-major rows */
  wiped: Float32Array;
  /** zone bits per cell: 1=A, 2=B, 4=C */
  zoneMask: Uint8Array;
  /** true area per cell, m^2 */
  cellArea: Float32Array;
  /** residual water hint 0..1 per cell */
  residual: Float32Array;
}

export interface CoverageResult {
  zones: ZoneResult[];
  totalWipedM2: number;
  glassAreaM2: number;
  grid: CoverageGrid;
  computeMs: number;
  /** true area sampling error bound, m^2 */
  errorM2: number;
  /** sweep ranges actually used, deg per spindle */
  sweepRangeDeg: Array<{ min: number; max: number }>;
}

export interface MechanismResult {
  linkage: LinkageResult;
  checks: CheckItem[];
  bladeEnvelope: Array<{ spindle: number; inner: ChartPoint[]; outer: ChartPoint[] }>;
  envelopeAreaM2: number;
}

export interface ReportItem {
  id: string;
  section: '视野区' | '连杆机构' | '刮刷' | '布置';
  label: string;
  value: string;
  limit: string;
  pass: boolean;
  severity: Severity;
  detail: string;
  shotKey?: string;
}

export interface ReportData {
  generatedAt: number;
  schemeId: string;
  schemeName: string;
  vehicle: string;
  mechanism: string;
  items: ReportItem[];
  summary: { total: number; failed: number; warnings: number; passed: number };
  zones: ZoneResult[];
  linkage: LinkageResult;
  benchmark?: { caseName: string; analytic: number; computed: number; errorPct: number };
  shots: Record<string, string>;
}

export interface CompareResult {
  baseId: string;
  otherId: string;
  baseName: string;
  otherName: string;
  /** bounds of the comparison grid (chart coords) */
  sx0: number;
  sy0: number;
  sx1: number;
  sy1: number;
  nu: number;
  nv: number;
  /** 0 none, 1 base only, 2 other only, 3 both */
  mask: Uint8Array;
  /** zone bits per cell of the base grid */
  zoneMask: Uint8Array;
  stats: {
    coverA: [number, number];
    coverB: [number, number];
    loseA: number;
    gainA: number;
    loseB: number;
    gainB: number;
  };
}
