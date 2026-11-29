/**
 * Chart canvas: the developed-glass 2D view where wipers are laid out. This is
 * the primary editing and diagnosis surface — GB 11565 §5.2 designs wipers on
 * exactly this kind of developed view. It draws the glass outline, the A/B/C
 * zones, the coverage raster, the sweep footprint, the linkage and the blades.
 */
import type { ChartPoint, CoverageResult, LinkageResult, WiperScheme } from '../core/types';
import { sectorContains } from '../core/coverage';
import { buildZones, computeStandardsPoints, pointInZone, zoneMargins } from '../core/standards';
import type { ZoneDefinition } from '../core/standards';
import { createSurface } from '../core/glass';
import { clamp, rad } from '../core/math';

export interface ChartView {
  /** world (chart) point at canvas centre */
  cx: number;
  cy: number;
  /** pixels per metre */
  scale: number;
  /** canvas size in CSS pixels */
  width: number;
  height: number;
  dpr: number;
}

export interface ChartLayerOptions {
  showZones: boolean;
  showCoverage: boolean;
  showSweep: boolean;
  showLinkage: boolean;
  showBlades: boolean;
  showPressure: boolean;
  showGrid: boolean;
  showResidual: boolean;
  /** highlight a specific zone or all */
  zoneFocus: 'all' | 'A' | 'B' | 'C';
}

export const DEFAULT_LAYERS: ChartLayerOptions = {
  showZones: true,
  showCoverage: true,
  showSweep: true,
  showLinkage: true,
  showBlades: true,
  showPressure: true,
  showGrid: true,
  showResidual: false,
  zoneFocus: 'all',
};

export class ChartRenderer {
  readonly canvas: HTMLCanvasElement;
  private ctx2d: CanvasRenderingContext2D;
  private view: ChartView = { cx: 0.3, cy: 0, scale: 500, width: 800, height: 600, dpr: 1 };
  private scheme: WiperScheme | null = null;
  private coverage: CoverageResult | null = null;
  private linkage: LinkageResult | null = null;
  private layers: ChartLayerOptions = { ...DEFAULT_LAYERS };
  private bladeDeg: number[] = [];
  private pressure: number[][] = [];
  private hover: { sx: number; sy: number } | null = null;
  private drag: { x: number; y: number; cx: number; cy: number } | null = null;
  private onHoverCb: ((p: ChartPoint | null) => void) | null = null;
  private onPickCb: ((kind: 'spindle' | 'motor' | 'blade', index: number) => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx2d = ctx;
    this.attachPanZoom();
    this.resize();
  }

  setScheme(scheme: WiperScheme) {
    this.scheme = scheme;
    this.fit();
  }

  setAnalysis(coverage: CoverageResult | null, linkage: LinkageResult | null) {
    this.coverage = coverage;
    this.linkage = linkage;
    this.draw();
  }

  setBladeFrame(bladeDeg: number[], pressure: number[][]) {
    this.bladeDeg = bladeDeg;
    this.pressure = pressure;
    this.draw();
  }

  setLayers(layers: Partial<ChartLayerOptions>) {
    this.layers = { ...this.layers, ...layers };
    this.draw();
  }

  onHover(cb: (p: ChartPoint | null) => void) {
    this.onHoverCb = cb;
  }

  onPick(cb: (kind: 'spindle' | 'motor' | 'blade', index: number) => void) {
    this.onPickCb = cb;
  }

  getView(): ChartView {
    return this.view;
  }

  /** Release the reusable offscreen bitmap (called when the page unloads). */
  destroy() {
    this.coverageBmp = null;
    this.coverageKey = '';
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    // Ignore zero-size boxes (e.g. before layout): setting the backing store
    // from a 0×0 rect and redrawing from inside a ResizeObserver callback can
    // otherwise spin the layout loop.
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const wpx = Math.round(rect.width * dpr);
    const hpx = Math.round(rect.height * dpr);
    if (this.canvas.width !== wpx) this.canvas.width = wpx;
    if (this.canvas.height !== hpx) this.canvas.height = hpx;
    this.view.width = rect.width;
    this.view.height = rect.height;
    this.view.dpr = dpr;
    this.draw();
  }

  /** Fit the glass to the viewport. */
  fit() {
    if (!this.scheme) return;
    const surface = createSurface(this.scheme.glass);
    const b = surface.bounds();
    const w = b.sx1 - b.sx0;
    const h = b.sy1 - b.sy0;
    const pad = 0.88;
    const scale = Math.min((this.view.width * pad) / Math.max(w, 0.2), (this.view.height * pad) / Math.max(h, 0.2));
    this.view.scale = scale;
    this.view.cx = (b.sx0 + b.sx1) / 2;
    this.view.cy = (b.sy0 + b.sy1) / 2;
    this.draw();
  }

  /* --- coordinate transforms --- */

  private toScreen(sx: number, sy: number): { x: number; y: number } {
    return {
      x: this.view.width / 2 + (sx - this.view.cx) * this.view.scale,
      // +sy (driver's left) drawn to the left, matching a driver's view
      y: this.view.height / 2 - (sy - this.view.cy) * this.view.scale,
    };
  }

  private toChart(px: number, py: number): ChartPoint {
    return {
      sx: this.view.cx + (px - this.view.width / 2) / this.view.scale,
      sy: this.view.cy - (py - this.view.height / 2) / this.view.scale,
    };
  }

  /* --- interaction --- */

  private attachPanZoom() {
    const c = this.canvas;
    c.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const rect = c.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const before = this.toChart(px, py);
      const factor = Math.exp(-ev.deltaY * 0.0015);
      this.view.scale = clamp(this.view.scale * factor, 80, 6000);
      const after = this.toChart(px, py);
      this.view.cx += before.sx - after.sx;
      this.view.cy += before.sy - after.sy;
      this.draw();
    }, { passive: false });
    c.addEventListener('pointerdown', (ev) => {
      const rect = c.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const hit = this.pickAt(px, py);
      if (hit && this.onPickCb) {
        this.onPickCb(hit.kind, hit.index);
        return;
      }
      this.drag = { x: px, y: py, cx: this.view.cx, cy: this.view.cy };
      c.setPointerCapture(ev.pointerId);
    });
    c.addEventListener('pointermove', (ev) => {
      const rect = c.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      if (this.drag) {
        this.view.cx = this.drag.cx - (px - this.drag.x) / this.view.scale;
        this.view.cy = this.drag.cy + (py - this.drag.y) / this.view.scale;
        this.draw();
        return;
      }
      const p = this.toChart(px, py);
      this.hover = p;
      this.onHoverCb?.(p);
      this.draw();
    });
    c.addEventListener('pointerup', (ev) => {
      this.drag = null;
      try {
        c.releasePointerCapture(ev.pointerId);
      } catch {
        /* ignore */
      }
    });
    c.addEventListener('pointerleave', () => {
      this.hover = null;
      this.onHoverCb?.(null);
      this.draw();
    });
  }

  private pickAt(px: number, py: number): { kind: 'spindle' | 'motor' | 'blade'; index: number } | null {
    if (!this.scheme) return null;
    const p = this.toChart(px, py);
    const tol = 14 / this.view.scale;
    const spindles = this.scheme.linkage.kind === 'fourbar' ? [this.scheme.linkage.spindle] : this.scheme.linkage.spindles;
    for (let i = 0; i < spindles.length; i++) {
      if (Math.hypot(p.sx - spindles[i].at.sx, p.sy - spindles[i].at.sy) < tol) return { kind: 'spindle', index: i };
    }
    const m = this.scheme.linkage.motor;
    if (Math.hypot(p.sx - m.sx, p.sy - m.sy) < tol) return { kind: 'motor', index: 0 };
    return null;
  }

  /* --- drawing --- */

  draw() {
    const ctx = this.ctx2d;
    const { width: w, height: h, dpr } = this.view;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    // background
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#0b1220');
    bg.addColorStop(1, '#080d16');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    if (!this.scheme) return;
    const surface = createSurface(this.scheme.glass);
    const b = surface.bounds();

    if (this.layers.showGrid) this.drawGrid(b);
    this.drawGlass(surface.outline(), b);
    if (this.layers.showCoverage && this.coverage) this.drawCoverageOverlay(this.coverage);
    if (this.compare) this.drawCompareDiff(this.compare);
    if (this.layers.showZones) this.drawZones();
    if (this.layers.showSweep) this.drawSweepFootprint();
    if (this.layers.showLinkage) this.drawLinkage();
    if (this.layers.showBlades) this.drawBlades();
    this.drawSpindles();
    this.drawHover();
    this.drawScaleBar();
  }

  private drawGrid(b: { sx0: number; sy0: number; sx1: number; sy1: number }) {
    const ctx = this.ctx2d;
    const step = 0.1;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(120,160,220,0.10)';
    ctx.beginPath();
    const x0 = Math.floor(Math.min(b.sx0, this.view.cx - this.view.width / this.view.scale / 2) / step) * step;
    const x1 = Math.max(b.sx1, this.view.cx + this.view.width / this.view.scale / 2);
    const y0 = Math.min(b.sy0, this.view.cy - this.view.height / this.view.scale / 2);
    const y1 = Math.max(b.sy1, this.view.cy + this.view.height / this.view.scale / 2);
    for (let x = x0; x <= x1; x += step) {
      const a = this.toScreen(x, y0);
      const bb = this.toScreen(x, y1);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(bb.x, bb.y);
    }
    for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) {
      const a = this.toScreen(x0, y);
      const bb = this.toScreen(x1, y);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(bb.x, bb.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawGlass(outline: ChartPoint[], b: { sx0: number; sy0: number; sx1: number; sy1: number }) {
    const ctx = this.ctx2d;
    const isRect = outline.length === 4;
    ctx.save();
    ctx.beginPath();
    if (isRect) {
      const p0 = this.toScreen(b.sx0, b.sy1);
      const p1 = this.toScreen(b.sx1, b.sy0);
      const r = 14;
      roundRect(ctx, p0.x, p0.y, p1.x - p0.x, p1.y - p0.y, r);
      ctx.fillStyle = 'rgba(120,170,230,0.06)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(140,190,255,0.55)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      outline.forEach((p, i) => {
        const s = this.toScreen(p.sx, p.sy);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(120,170,230,0.06)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(140,190,255,0.55)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();
    // dimension labels
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(150,190,235,0.55)';
    const bl = this.toScreen(b.sx0, b.sy0);
    ctx.fillText(`玻璃 ${(b.sx1 - b.sx0).toFixed(2)} m × ${(b.sy1 - b.sy0).toFixed(2)} m`, bl.x + 8, bl.y - 8);
  }

  private coverageBmp: HTMLCanvasElement | null = null;
  private coverageKey = '';

  private drawCoverageOverlay(cov: CoverageResult) {
    const g = cov.grid;
    const cellW = this.view.scale * ((g.sx1 - g.sx0) / g.nu);
    const cellH = this.view.scale * ((g.sy1 - g.sy0) / g.nv);
    if (cellW < 0.02 || cellH < 0.02) return;
    // build (or reuse) an RGBA bitmap at grid resolution, then draw it with
    // bilinear scaling so coverage reads as a wash rather than blocks
    const key = `${g.nu}x${g.nv}:${g.sx1.toFixed(4)}:${this.layers.zoneFocus}:${cov.computeMs}`;
    if (!this.coverageBmp) this.coverageBmp = document.createElement('canvas');
    if (this.coverageKey !== key) {
      this.coverageKey = key;
      const bmp = this.coverageBmp;
      bmp.width = g.nu;
      bmp.height = g.nv;
      const bctx = bmp.getContext('2d');
      if (!bctx) return;
      const img = bctx.createImageData(g.nu, g.nv);
      const bit = this.layers.zoneFocus === 'A' ? 1 : this.layers.zoneFocus === 'B' ? 2 : this.layers.zoneFocus === 'C' ? 4 : 0;
      for (let j = 0; j < g.nv; j++) {
        for (let i = 0; i < g.nu; i++) {
          const idx = j * g.nu + i;
          const w = g.wiped[idx];
          const mask = g.zoneMask[idx];
          const o = ((g.nv - 1 - j) * g.nu + i) * 4;
          if (bit && (mask & bit) === 0) continue;
          if (w > 0.02) {
            // teal for wiped, amber for partial
            const t = Math.min(1, w);
            const r = Math.round(240 * (1 - t) + 46 * t);
            const gg = Math.round(170 * (1 - t) + 204 * t);
            const bb = Math.round(60 * (1 - t) + 170 * t);
            img.data[o] = r;
            img.data[o + 1] = gg;
            img.data[o + 2] = bb;
            img.data[o + 3] = Math.round(70 + 110 * t);
          }
        }
      }
      bctx.putImageData(img, 0, 0);
    }
    const ctx = this.ctx2d;
    const p0 = this.toScreen(g.sx0, g.sy1);
    const p1 = this.toScreen(g.sx1, g.sy0);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // clip to the pane
    const bounds = this.scheme ? createSurface(this.scheme.glass).bounds() : { sx0: g.sx0, sy0: g.sy0, sx1: g.sx1, sy1: g.sy1 };
    const q0 = this.toScreen(bounds.sx0, bounds.sy1);
    const q1 = this.toScreen(bounds.sx1, bounds.sy0);
    ctx.beginPath();
    ctx.rect(q0.x, q0.y, q1.x - q0.x, q1.y - q0.y);
    ctx.clip();
    ctx.globalAlpha = 0.85;
    ctx.drawImage(this.coverageBmp, p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
    ctx.restore();
  }

  private drawCompareDiff(cmp: import('../core/types').CompareResult) {
    const ctx = this.ctx2d;
    const du = (cmp.sx1 - cmp.sx0) / Math.max(1, cmp.nu - 1);
    const dv = (cmp.sy1 - cmp.sy0) / Math.max(1, cmp.nv - 1);
    const cellW = du * this.view.scale + 0.8;
    const cellH = dv * this.view.scale + 0.8;
    if (cellW < 0.3 || cellH < 0.3) return;
    ctx.save();
    for (let j = 0; j < cmp.nv; j++) {
      const sy = cmp.sy0 + j * dv;
      for (let i = 0; i < cmp.nu; i++) {
        const m = cmp.mask[j * cmp.nu + i];
        if (m === 3 || m === 0) continue;
        const zm = cmp.zoneMask[j * cmp.nu + i];
        if ((zm & 3) === 0) continue; // only inside A or B
        const sx = cmp.sx0 + i * du;
        const p = this.toScreen(sx, sy);
        ctx.fillStyle = m === 1 ? 'rgba(46, 204, 170, 0.5)' : 'rgba(255, 150, 80, 0.5)';
        ctx.fillRect(p.x - cellW / 2, p.y - cellH / 2, cellW, cellH);
      }
    }
    ctx.restore();
  }

  private buildZones(): ZoneDefinition[] {
    if (!this.scheme) return [];
    const pts = computeStandardsPoints(this.scheme.vehicle);
    return buildZones(pts.V1, pts.V2, this.scheme.field.zones, this.scheme.vehicle.driverLeft);
  }

  private drawZones() {
    if (!this.scheme) return;
    const zones = this.buildZones();
    const surface = createSurface(this.scheme.glass);
    const b = surface.bounds();
    const colors: Record<string, string> = { A: '255,105,120', B: '255,196,90', C: '120,180,255' };
    for (const z of zones) {
      if (this.layers.zoneFocus !== 'all' && this.layers.zoneFocus !== z.id) continue;
      const ctx = this.ctx2d;
      ctx.save();
      ctx.lineWidth = 1.6;
      ctx.setLineDash(z.id === 'A' ? [] : [6, 4]);
      ctx.strokeStyle = `rgba(${colors[z.id]},0.9)`;
      const nx = 220;
      const ny = 220;
      // draw the zone boundary by marching along sy lines and joining
      // crossing points on a fine lattice
      const inside: boolean[][] = [];
      for (let i = 0; i <= nx; i++) {
        inside[i] = [];
        const sx = b.sx0 + ((b.sx1 - b.sx0) * i) / nx;
        for (let j = 0; j <= ny; j++) {
          const sy = b.sy0 + ((b.sy1 - b.sy0) * j) / ny;
          const s = surface.sample(sx, sy);
          inside[i][j] = s.valid && pointInZone(s.p, z);
        }
      }
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= nx; i++) {
        // walk each column; connect consecutive inside runs as vertical segments
        let j = 0;
        while (j <= ny) {
          if (!inside[i][j]) {
            j++;
            continue;
          }
          let jj = j;
          while (jj + 1 <= ny && inside[i][jj + 1]) jj++;
          const sx = b.sx0 + ((b.sx1 - b.sx0) * i) / nx;
          const y0 = b.sy0 + ((b.sy1 - b.sy0) * j) / ny;
          const y1 = b.sy0 + ((b.sy1 - b.sy0) * jj) / ny;
          const p0 = this.toScreen(sx, y0);
          const p1 = this.toScreen(sx, y1);
          if (!started) {
            ctx.moveTo(p0.x, p0.y);
            started = true;
          } else ctx.lineTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          j = jj + 1;
        }
      }
      ctx.stroke();
      ctx.restore();
      // label at the zone's in-glass centroid
      let cx = 0;
      let cy = 0;
      let n = 0;
      for (let i = 0; i <= nx; i += 2) {
        for (let j = 0; j <= ny; j += 2) {
          if (!inside[i][j]) continue;
          cx += b.sx0 + ((b.sx1 - b.sx0) * i) / nx;
          cy += b.sy0 + ((b.sy1 - b.sy0) * j) / ny;
          n++;
        }
      }
      if (n > 0) {
        const p = this.toScreen(cx / n, cy / n);
        ctx.save();
        ctx.font = 'bold 13px system-ui, sans-serif';
        ctx.fillStyle = `rgba(${colors[z.id]},1)`;
        ctx.fillText(`${z.id} 区`, p.x + 4, p.y - 4);
        ctx.restore();
      }
    }
  }

  private drawSweepFootprint() {
    if (!this.scheme || !this.linkage) return;
    const spindles = this.scheme.linkage.kind === 'fourbar' ? [this.scheme.linkage.spindle] : this.scheme.linkage.spindles;
    const ctx = this.ctx2d;
    spindles.forEach((sp, i) => {
      const lo = this.linkage!.leverMinDeg[i] + sp.blade.mountDeg - sp.blade.overshootDeg;
      const hi = this.linkage!.leverMaxDeg[i] + sp.blade.mountDeg + sp.blade.overshootDeg;
      const r0 = sp.blade.innerRadius;
      const r1 = sp.blade.outerRadius;
      ctx.save();
      ctx.beginPath();
      const steps = 72;
      for (let k = 0; k <= steps; k++) {
        const a = rad(lo + ((hi - lo) * k) / steps);
        const p = this.toScreen(sp.at.sx + Math.cos(a) * r1, sp.at.sy + Math.sin(a) * r1);
        if (k === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      for (let k = steps; k >= 0; k--) {
        const a = rad(lo + ((hi - lo) * k) / steps);
        const p = this.toScreen(sp.at.sx + Math.cos(a) * r0, sp.at.sy + Math.sin(a) * r0);
        ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.fillStyle = hexA(sp.color, 0.06);
      ctx.fill();
      ctx.strokeStyle = hexA(sp.color, 0.5);
      ctx.lineWidth = 1.2;
      ctx.setLineDash([]);
      ctx.stroke();
      ctx.restore();
    });
  }

  private drawLinkage() {
    if (!this.scheme || !this.linkage) return;
    const spec = this.scheme.linkage;
    const ctx = this.ctx2d;
    ctx.save();
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    const L = this.linkage;
    const i = 0;
    // red-flag any part that collides anywhere in the cycle (干涉标红)
    const flagged = new Set<string>();
    for (const r of L.interference ?? []) {
      if (r.severity === 'collision') for (const p of r.parts) flagged.add(p);
    }
    const crankNow = this.currentCrankDeg();
    const collidingNow = new Set<string>();
    for (const r of L.interference ?? []) {
      if (r.severity === 'collision' && Math.abs(((r.crankDeg - crankNow + 540) % 360) - 180) < 6) {
        for (const p of r.parts) collidingNow.add(p);
      }
    }
    const linkColor = (name: string, normal: string): string => {
      if (collidingNow.has(name)) return '#ff3b5c';
      if (flagged.has(name)) return '#ff8a9a';
      return normal;
    };
    if (spec.kind === 'fourbar') {
      const th = this.currentCrankDeg();
      const lever = L.leverDeg[0];
      const mm = (a: number, bb: number) => this.toScreen(a, bb);
      // find the lever angle nearest the current crank
      const idx = Math.min(L.crankDeg.length - 1, Math.round((th / 360) * (L.crankDeg.length - 1)));
      const psi = Number.isFinite(lever[idx]) ? lever[idx] : Number.NaN;
      const A = crankPinPoint(spec.motor, spec.crank, spec.crankPhaseDeg, spec.crankSense, th);
      const pA = mm(A.sx, A.sy);
      const pM = mm(spec.motor.sx, spec.motor.sy);
      if (Number.isFinite(psi)) {
        const Bx = spec.spindle.at.sx + Math.cos(rad(psi)) * spec.spindle.lever;
        const By = spec.spindle.at.sy + Math.sin(rad(psi)) * spec.spindle.lever;
        const pB = mm(Bx, By);
        ctx.strokeStyle = linkColor('曲柄', '#8fb7ff');
        line(ctx, pM, pA);
        ctx.strokeStyle = linkColor('连杆', '#ffd166');
        line(ctx, pA, pB);
        ctx.strokeStyle = linkColor('摆杆', hexA(spec.spindle.color, 0.9));
        line(ctx, pB, mm(spec.spindle.at.sx, spec.spindle.at.sy));
      } else {
        ctx.strokeStyle = linkColor('曲柄', '#8fb7ff');
        line(ctx, pM, pA);
      }
      circle(ctx, pA.x, pA.y, 4.5, '#ffd166');
      circle(ctx, pM.x, pM.y, 5.5, '#8fb7ff');
    } else {
      const th = this.currentCrankDeg();
      const halfSep = spec.pinSeparation / 2;
      const pM = this.toScreen(spec.motor.sx, spec.motor.sy);
      for (let k = 0; k < 2; k++) {
        const pin = crankPinPoint(spec.motor, halfSep, spec.crankPhaseDeg, spec.crankSense, th + (k === 1 ? 180 : 0));
        const pPin = this.toScreen(pin.sx, pin.sy);
        const sp = spec.spindles[k];
        const idx = Math.min(L.crankDeg.length - 1, Math.round((th / 360) * (L.crankDeg.length - 1)));
        const psi = L.leverDeg[k][idx];
        ctx.strokeStyle = linkColor(`曲柄${k + 1}`, 'rgba(143,183,255,0.6)');
        line(ctx, pM, pPin);
        if (Number.isFinite(psi)) {
          const Bx = sp.at.sx + Math.cos(rad(psi)) * sp.lever;
          const By = sp.at.sy + Math.sin(rad(psi)) * sp.lever;
          const pB = this.toScreen(Bx, By);
          ctx.strokeStyle = linkColor(`连杆${k + 1}`, k === 0 ? '#ffd166' : '#ffa8d3');
          line(ctx, pPin, pB);
          ctx.strokeStyle = linkColor(`摆杆${k + 1}`, hexA(sp.color, 0.85));
          line(ctx, pB, this.toScreen(sp.at.sx, sp.at.sy));
        }
        circle(ctx, pPin.x, pPin.y, 4, k === 0 ? '#ffd166' : '#ffa8d3');
      }
      circle(ctx, pM.x, pM.y, 6, '#8fb7ff');
    }
    void i;
    ctx.restore();
  }

  private currentCrankDeg(): number {
    // the animation sets bladeDeg, but the linkage frame needs the crank; the UI
    // drives this through setCrank below when animating
    return this.crankOverride ?? 0;
  }

  private crankOverride: number | null = null;
  private compare: import('../core/types').CompareResult | null = null;

  setCompare(cmp: import('../core/types').CompareResult | null) {
    this.compare = cmp;
    this.draw();
  }

  setCrank(deg: number) {
    this.crankOverride = deg;
    this.draw();
  }

  private drawBlades() {
    if (!this.scheme) return;
    const spindles = this.scheme.linkage.kind === 'fourbar' ? [this.scheme.linkage.spindle] : this.scheme.linkage.spindles;
    const ctx = this.ctx2d;
    spindles.forEach((sp, i) => {
      const deg = this.bladeDeg[i] ?? sp.blade.mountDeg;
      const a = rad(deg);
      const p0 = this.toScreen(sp.at.sx + Math.cos(a) * sp.blade.innerRadius, sp.at.sy + Math.sin(a) * sp.blade.innerRadius);
      const p1 = this.toScreen(sp.at.sx + Math.cos(a) * sp.blade.outerRadius, sp.at.sy + Math.sin(a) * sp.blade.outerRadius);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(3, sp.blade.halfWidth * 2 * this.view.scale);
      ctx.strokeStyle = 'rgba(235,245,255,0.95)';
      line(ctx, p0, p1);
      if (this.layers.showPressure && this.pressure[i]?.length) {
        // colour-band the blade by contact pressure
        const prof = this.pressure[i];
        const n = prof.length;
        for (let k = 0; k < n - 1; k++) {
          const t0 = k / (n - 1);
          const t1 = (k + 1) / (n - 1);
          const r0 = sp.blade.innerRadius + (sp.blade.outerRadius - sp.blade.innerRadius) * t0;
          const r1 = sp.blade.innerRadius + (sp.blade.outerRadius - sp.blade.innerRadius) * t1;
          const q0 = this.toScreen(sp.at.sx + Math.cos(a) * r0, sp.at.sy + Math.sin(a) * r0);
          const q1 = this.toScreen(sp.at.sx + Math.cos(a) * r1, sp.at.sy + Math.sin(a) * r1);
          ctx.lineWidth = Math.max(3, sp.blade.halfWidth * 2 * this.view.scale);
          ctx.strokeStyle = pressureColor((prof[k] + prof[k + 1]) / 2);
          line(ctx, q0, q1);
        }
      }
      ctx.restore();
      // spindle index tag near the outer end
      ctx.save();
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.fillStyle = hexA(sp.color, 0.95);
      ctx.fillText(`#${i + 1}`, p1.x + 6, p1.y - 4);
      ctx.restore();
      // clips
      ctx.save();
      for (let c = 1; c < sp.blade.clips; c++) {
        const r = sp.blade.innerRadius + ((sp.blade.outerRadius - sp.blade.innerRadius) * c) / sp.blade.clips;
        const p = this.toScreen(sp.at.sx + Math.cos(a) * r, sp.at.sy + Math.sin(a) * r);
        circle(ctx, p.x, p.y, 2, 'rgba(255,255,255,0.65)');
      }
      ctx.restore();
    });
  }

  private drawSpindles() {
    if (!this.scheme) return;
    const spindles = this.scheme.linkage.kind === 'fourbar' ? [this.scheme.linkage.spindle] : this.scheme.linkage.spindles;
    const ctx = this.ctx2d;
    spindles.forEach((sp) => {
      const p = this.toScreen(sp.at.sx, sp.at.sy);
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(10,20,35,0.9)';
      ctx.fill();
      ctx.strokeStyle = hexA(sp.color, 0.95);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = hexA(sp.color, 1);
      ctx.fill();
      ctx.restore();
    });
    // motor
    const m = this.scheme.linkage.motor;
    const pm = this.toScreen(m.sx, m.sy);
    ctx.save();
    ctx.beginPath();
    ctx.arc(pm.x, pm.y, 10, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10,20,35,0.9)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(143,183,255,0.9)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(pm.x - 5, pm.y);
    ctx.lineTo(pm.x + 5, pm.y);
    ctx.moveTo(pm.x, pm.y - 5);
    ctx.lineTo(pm.x, pm.y + 5);
    ctx.stroke();
    ctx.restore();
  }

  private drawHover() {
    if (!this.hover || !this.scheme) return;
    const ctx = this.ctx2d;
    const p = this.toScreen(this.hover.sx, this.hover.sy);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(p.x - 8, p.y);
    ctx.lineTo(p.x + 8, p.y);
    ctx.moveTo(p.x, p.y - 8);
    ctx.lineTo(p.x, p.y + 8);
    ctx.stroke();
    ctx.restore();
  }

  private drawScaleBar() {
    const ctx = this.ctx2d;
    const metres = niceScale(120 / this.view.scale);
    const px = metres * this.view.scale;
    const x = 18;
    const y = this.view.height - 22;
    ctx.save();
    ctx.strokeStyle = 'rgba(200,220,245,0.7)';
    ctx.fillStyle = 'rgba(200,220,245,0.8)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + px, y);
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y + 4);
    ctx.moveTo(x + px, y - 4);
    ctx.lineTo(x + px, y + 4);
    ctx.stroke();
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(`${metres} m`, x, y - 8);
    ctx.restore();
  }
}

/* --- small helpers --- */

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function line(ctx: CanvasRenderingContext2D, a: { x: number; y: number }, b: { x: number; y: number }) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function hexA(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Light pressure = blue, heavy = red (a perceptual ramp). */
export function pressureColor(t: number): string {
  const v = clamp(t, 0, 1);
  const stops: Array<[number, [number, number, number]]> = [
    [0, [40, 80, 180]],
    [0.35, [40, 180, 190]],
    [0.65, [230, 200, 70]],
    [1, [230, 70, 60]],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      const f = (v - t0) / (t1 - t0 || 1);
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * f);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
      return `rgb(${r},${g},${b})`;
    }
  }
  return 'rgb(230,70,60)';
}

function niceScale(v: number): number {
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1e-6))));
  const n = v / pow;
  const step = n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10;
  return step * pow;
}

function crankPinPoint(
  motor: ChartPoint,
  a: number,
  phase: number,
  sense: number,
  thetaDeg: number,
): ChartPoint {
  const ang = rad(phase + sense * thetaDeg);
  return { sx: motor.sx + Math.cos(ang) * a, sy: motor.sy + Math.sin(ang) * a };
}

export { zoneMargins, sectorContains };
