/**
 * Sweep animation: blade pose, contact pressure and reversal (flip) jitter.
 *
 * The blade is carried by the spindle lever, so blade angle = lever angle +
 * mount angle. Pressure along the blade comes from a beam on an elastic
 * foundation: the arm applies a point load at the blade centre, and the
 * integrated contact stiffness balances it, so the pressure is highest at the
 * centre, sags toward the ends, and is reduced wherever the blade curvature
 * pulls away from the glass (approximated here by the local glass curvature).
 * At the end of each stroke the blade rubber reverses its lean, which shows up
 * as a damped oscillation of the blade angle plus a pressure dip.
 */
import { clamp, clamp01, deg, rad } from './math';
import type { LinkageResult, SpindleSpec, SweepFrame, WiperScheme } from './types';
import { leverForCrank } from './kinematics';

export interface SweepOptions {
  /** frames per full double stroke */
  frames?: number;
  /** include the reversal jitter */
  flip?: boolean;
}

export interface BladePressureProfile {
  /** normalised positions along the blade 0..1 */
  s: number[];
  /** pressure, N/m (positive = contact) */
  p: number[];
  /** contact force, N */
  totalN: number;
  /** peak pressure, N/m */
  peak: number;
  /** mean pressure, N/m */
  mean: number;
}

/**
 * Pressure distribution for a blade of length L under a central arm load F.
 *
 * The blade is modelled as a beam on an elastic (Winkler) foundation with the
 * arm load applied at mid-span. The foundation pressure follows the beam
 * deflection, whose shape is the product of two decaying waves:
 *
 *   shape(x) = cosh(βx)·cos(β(L/2−|x|)) + cos(βx)·cosh(β(L/2−|x|))
 *
 * normalised by the value at the support. β = (k/4EI)^¼. This gives the classic
 * centre-heavy contact patch that sags toward both tips; an asymmetry term
 * models the arm offset, and a curvature term the glass crown.
 */
export function bladePressure(
  blade: SpindleSpec['blade'],
  opts: { asymmetry?: number; curvaturePenalty?: number; samples?: number } = {},
): BladePressureProfile {
  const n = opts.samples ?? 41;
  const L = Math.max(1e-4, blade.outerRadius - blade.innerRadius);
  const F = blade.armForceN;
  const k = blade.contactStiffness;
  const EI = Math.max(1e-6, blade.bladeEI);
  const beta = Math.pow(k / (4 * EI), 0.25);
  const half = L / 2;
  const bL = beta * half;
  const norm = Math.cosh(bL) * Math.cos(bL) + Math.cosh(bL) * Math.sin(bL);
  const denom = Math.max(1e-9, Math.abs(norm));
  const asym = opts.asymmetry ?? 0;
  const curv = opts.curvaturePenalty ?? 0;

  const s: number[] = [];
  const p: number[] = [];
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    const x = (u - 0.5) * L;
    const bx = beta * x;
    const bd = beta * (half - Math.abs(x));
    let shape: number;
    if (bL < 1e-3) {
      shape = Math.cos((Math.PI * x) / L); // very flexible: sinusoid
    } else {
      shape = (Math.cosh(bx) * Math.cos(bd) + Math.cos(bx) * Math.cosh(bd)) / denom;
    }
    // validity: inside the support width the shape is positive
    shape = Math.max(0.02, shape);
    const asymTerm = 1 + asym * (u - 0.5) * 2;
    const curvTerm = 1 - curv * Math.pow((u - 0.5) * 2, 2);
    s.push(u);
    p.push(shape * asymTerm * curvTerm);
  }
  const width = Math.max(1e-6, 2 * blade.halfWidth);
  let integral = 0;
  for (let i = 0; i < n; i++) {
    const w = i === 0 || i === n - 1 ? 0.5 : 1;
    integral += p[i] * w * (L / (n - 1));
  }
  const scale = integral > 1e-9 ? F / integral : 0;
  for (let i = 0; i < n; i++) p[i] = (p[i] * scale) / width;
  let total = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const w = i === 0 || i === n - 1 ? 0.5 : 1;
    total += p[i] * w * (L / (n - 1)) * width;
    peak = Math.max(peak, p[i]);
  }
  const mean = total / Math.max(L, 1e-6);
  return { s, p, totalN: total, peak, mean };
}

/** Normalise a pressure profile to 0..1 for colour bands. */
export function normalisedPressure(profile: BladePressureProfile): number[] {
  const peak = profile.peak > 1e-9 ? profile.peak : 1;
  return profile.p.map((v) => clamp01(v / peak));
}

/**
 * Blade angle along one double stroke.
 *
 * `t` runs 0..1 over the full cycle: out-stroke 0..0.5, return 0.5..1. The
 * lever angle follows the linkage exactly; the mount offset turns the blade
 * rubber over at each end (the "flip"), which is emulated with a damped
 * oscillation lasting `flipTime` at each reversal.
 */
export function bladeAngleAt(
  leverMin: number,
  leverMax: number,
  mountDeg: number,
  t: number,
  flip: { enabled: boolean; amplitudeDeg: number; flipMs: number; cycleMs: number },
): { angle: number; jitter: number; direction: number } {
  const tt = clamp01(t);
  const outStroke = tt < 0.5;
  const u = outStroke ? tt / 0.5 : (1 - tt) / 0.5; // 0..1..0
  const base = leverMin + (leverMax - leverMin) * u;
  const direction = outStroke ? 1 : -1;
  if (!flip.enabled || flip.amplitudeDeg <= 0) {
    return { angle: base + mountDeg, jitter: 0, direction };
  }
  // time since the last reversal, in ms
  const sinceMs = outStroke ? tt * flip.cycleMs : (tt - 0.5) * flip.cycleMs;
  const tau = Math.max(0, sinceMs) / Math.max(1, flip.flipMs);
  const decay = Math.exp(-2.6 * tau);
  const damped = Math.sin(2 * Math.PI * 1.6 * tau) * decay;
  // bias the flip direction: at the start of the out-stroke the blade is
  // trailing, at the start of the return stroke it leads
  const sign = outStroke ? 1 : -1;
  const amp = flip.amplitudeDeg * damped * sign;
  const jitter = Math.abs(damped);
  return { angle: base + mountDeg + amp, jitter, direction };
}

export function buildSweepFrames(
  scheme: WiperScheme,
  link: LinkageResult,
  opts: SweepOptions = {},
): SweepFrame[] {
  const frames = opts.frames ?? 96;
  const spindles = scheme.linkage.kind === 'fourbar' ? [scheme.linkage.spindle] : scheme.linkage.spindles;
  const cycleMs = 60000 / Math.max(1, scheme.speed.lowCyclesPerMin);
  const flipCfg = {
    enabled: opts.flip !== false,
    amplitudeDeg: scheme.speed.flipAmplitudeDeg,
    flipMs: scheme.speed.flipMs,
    cycleMs,
  };
  const out: SweepFrame[] = [];
  for (let f = 0; f <= frames; f++) {
    const t = f / frames;
    const blades: SweepFrame['blades'] = [];
    const bladeDeg: number[] = [];
    const direction: number[] = [];
    const pressure: number[][] = [];
    const flip: number[] = [];
    for (let i = 0; i < spindles.length; i++) {
      const sp = spindles[i];
      const { angle, jitter, direction: dir } = bladeAngleAt(
        link.leverMinDeg[i],
        link.leverMaxDeg[i],
        sp.blade.mountDeg,
        t,
        flipCfg,
      );
      const a = rad(angle);
      const cx = sp.at.sx;
      const cy = sp.at.sy;
      blades.push({
        sx0: cx + Math.cos(a) * sp.blade.innerRadius,
        sy0: cy + Math.sin(a) * sp.blade.innerRadius,
        sx1: cx + Math.cos(a) * sp.blade.outerRadius,
        sy1: cy + Math.sin(a) * sp.blade.outerRadius,
      });
      bladeDeg.push(angle);
      direction.push(dir);
      flip.push(jitter);
      // pressure varies along the stroke: highest at mid-stroke, dips at the
      // ends; curvature penalty grows toward one side because the glass is
      // curved, and asymmetry follows the stroke direction.
      const u = t < 0.5 ? t / 0.5 : (1 - t) / 0.5;
      const profile = bladePressure(sp.blade, {
        asymmetry: 0.16 * (u - 0.5) * 2 * dir,
        curvaturePenalty: 0.1,
        samples: 21,
      });
      pressure.push(normalisedPressure(profile));
    }
    out.push({
      t,
      crankDeg: t * 360,
      blades,
      bladeDeg,
      direction,
      pressure,
      flip,
    });
  }
  return out;
}

/** Mean contact pressure across the stroke, for the mechanism checks. */
export function meanContactPressure(scheme: WiperScheme): number[] {
  const spindles = scheme.linkage.kind === 'fourbar' ? [scheme.linkage.spindle] : scheme.linkage.spindles;
  return spindles.map((sp) => bladePressure(sp.blade).mean);
}

/** Peak pressure at the blade ends ratio (a proxy for chatter risk). */
export function endPressureRatio(blade: SpindleSpec['blade']): number {
  const prof = bladePressure(blade, { samples: 41 });
  const n = prof.p.length;
  const mid = prof.p[Math.floor(n / 2)];
  const end = (prof.p[0] + prof.p[n - 1]) / 2;
  return mid > 1e-9 ? end / mid : 0;
}

/**
 * Sweep the crank finely and return the lever angle at a given normalised
 * time — used by the animation loop in the UI so the blade follows the real
 * linkage rather than a linear ramp.
 */
export function leverAtTime(scheme: WiperScheme, t: number): number[] {
  return leverForCrank(scheme.linkage, (t * 360) % 360);
}

export function cycleDurationMs(speed: 'low' | 'high', scheme: WiperScheme): number {
  const cpm = speed === 'high' ? scheme.speed.highCyclesPerMin : scheme.speed.lowCyclesPerMin;
  return 60000 / Math.max(1, cpm);
}

export { deg, clamp };
