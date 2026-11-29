/**
 * 刮刷运动 page: animated double-stroke sweep with contact-pressure colour
 * band on the blade, reversal (flip) jitter, low / high speed selection and a
 * pressure profile plot.
 */
import { store } from '../state';
import { el, clear, slider, observeResize, onPageCleanup } from '../dom';
import { ChartRenderer, DEFAULT_LAYERS, pressureColor } from '../chart';
import { bladePressure, normalisedPressure } from '../../core/sweep';
import type { LinkageResult, WiperScheme } from '../../core/types';

export function renderSweepPage(root: HTMLElement) {
  clear(root);
  const scheme = store.selected;
  if (!scheme) {
    root.append(el('div', { class: 'empty', text: '请先选择一个方案' }));
    return;
  }
  const canvasWrap = el('div', { class: 'canvas-wrap' });
  const canvas = el('canvas') as HTMLCanvasElement;
  canvasWrap.append(canvas);
  const hud = el('div', { class: 'overlay-hud' });
  canvasWrap.append(hud);

  const toolbar = el('div', { class: 'toolbar' });
  const inspector = el('div', { class: 'inspector' });

  const chart = new ChartRenderer(canvas);
  chart.setScheme(scheme);
  chart.setLayers({ ...DEFAULT_LAYERS, showCoverage: false, showLinkage: false, showSweep: true, showPressure: true });

  let playing = true;
  let speed: 'low' | 'high' = store.display.speed;
  let t = 0;
  let last = performance.now();
  let raf = 0;

  // ---- toolbar ----
  const playBtn = el('button', { class: 'primary', text: '⏸ 暂停' });
  playBtn.addEventListener('click', () => {
    playing = !playing;
    playBtn.textContent = playing ? '⏸ 暂停' : '▶ 播放';
  });
  const speedSeg = el('div', { class: 'seg' });
  for (const s of [
    { id: 'low' as const, label: `低速 ${scheme.speed.lowCyclesPerMin} 次/min` },
    { id: 'high' as const, label: `高速 ${scheme.speed.highCyclesPerMin} 次/min` },
  ]) {
    speedSeg.append(
      el('button', {
        class: speed === s.id ? 'active' : '',
        text: s.label,
        onclick: () => {
          speed = s.id;
          store.setDisplay({ speed });
          [...speedSeg.children].forEach((c, i) => c.classList.toggle('active', i === (s.id === 'low' ? 0 : 1)));
        },
      }),
    );
  }
  toolbar.append(playBtn, el('span', { class: 'sep' }), speedSeg, el('span', { class: 'sep' }), el('button', { text: '适应窗口', onclick: () => chart.fit() }));

  // ---- pressure plot ----
  const plot = el('canvas', { style: { width: '100%', height: '120px', display: 'block' } }) as HTMLCanvasElement;
  const plotWrap = el('div', { class: 'slider-group' }, el('div', { class: 'title', text: '接触压力沿刮片分布' }), plot);
  const legend = el(
    'div',
    { class: 'slider-group' },
    el('div', { class: 'title', text: '压力色带' }),
    el(
      'div',
      { style: { display: 'flex', height: '12px', borderRadius: '3px', overflow: 'hidden' } },
      ...Array.from({ length: 40 }, (_, i) => el('div', { style: { flex: '1', background: pressureColor(i / 39) } })),
    ),
    el('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '10.5px', color: 'var(--fg-faint)', marginTop: '3px' } }, el('span', { text: '低' }), el('span', { text: '高' })),
  );

  inspector.append(el('h3', { text: '动画' }), plotWrap, legend);
  inspector.append(el('h3', { text: '翻转参数' }));
  inspector.append(
    slider({
      label: '翻转阻尼时间',
      value: scheme.speed.flipMs,
      min: 10,
      max: 300,
      step: 5,
      unit: 'ms',
      digits: 0,
      hint: '刮片在换向瞬间的橡胶翻转衰减时间',
      onInput: (v) =>
        store.update((s) => {
          s.speed.flipMs = v;
        }, { save: false, analyze: false }),
    }),
    slider({
      label: '翻转抖动幅值',
      value: scheme.speed.flipAmplitudeDeg,
      min: 0,
      max: 8,
      step: 0.1,
      unit: '°',
      digits: 1,
      onInput: (v) =>
        store.update((s) => {
          s.speed.flipAmplitudeDeg = v;
        }, { save: false, analyze: false }),
    }),
    slider({
      label: '高速档频率',
      value: scheme.speed.highCyclesPerMin,
      min: 20,
      max: 80,
      step: 1,
      unit: '次/min',
      digits: 0,
      onInput: (v) =>
        store.update((s) => {
          s.speed.highCyclesPerMin = v;
        }, { save: false, analyze: false }),
    }),
    slider({
      label: '低速档频率',
      value: scheme.speed.lowCyclesPerMin,
      min: 8,
      max: 55,
      step: 1,
      unit: '次/min',
      digits: 0,
      onInput: (v) =>
        store.update((s) => {
          s.speed.lowCyclesPerMin = v;
        }, { save: false, analyze: false }),
    }),
  );

  const layout = el('div', { class: 'page' });
  layout.append(el('div', { class: 'main' }, toolbar, canvasWrap), inspector);
  root.append(layout);

  const unsub = store.subscribe(() => {
    chart.setScheme(store.selected ?? scheme);
    chart.setAnalysis(store.analysis?.coverage ?? null, store.analysis?.linkage ?? null);
  });
  onPageCleanup(() => {
    unsub();
    cancelAnimationFrame(raf);
  });

  chart.setAnalysis(store.analysis?.coverage ?? null, store.analysis?.linkage ?? null);

  const drawPressure = (profA: number[], profB?: number[]) => {
    const ctx = plot.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = plot.getBoundingClientRect();
    plot.width = Math.max(1, rect.width * dpr);
    plot.height = Math.max(1, rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width;
    const h = rect.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(120,150,190,0.22)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = (h * i) / 4;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    const prof = profA;
    if (prof.length < 2) return;
    // filled area with the same colour ramp
    for (let i = 0; i < prof.length - 1; i++) {
      const x0 = (i / (prof.length - 1)) * w;
      const x1 = ((i + 1) / (prof.length - 1)) * w;
      const y0 = h - prof[i] * (h - 8) - 4;
      const y1 = h - prof[i + 1] * (h - 8) - 4;
      ctx.fillStyle = pressureColor((prof[i] + prof[i + 1]) / 2);
      ctx.beginPath();
      ctx.moveTo(x0, h);
      ctx.lineTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x1, h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(235,245,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    prof.forEach((v, i) => {
      const x = (i / (prof.length - 1)) * w;
      const y = h - v * (h - 8) - 4;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    // second blade's profile, dashed
    if (profB && profB.length > 1) {
      ctx.strokeStyle = 'rgba(255, 168, 211, 0.9)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      profB.forEach((v, i) => {
        const x = (i / (profB.length - 1)) * w;
        const y = h - v * (h - 8) - 4;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }
  };

  const spindles = scheme.linkage.kind === 'fourbar' ? [scheme.linkage.spindle] : scheme.linkage.spindles;
  const baseProfiles = spindles.map((sp) => normalisedPressure(bladePressure(sp.blade, { curvaturePenalty: 0.1 })));

  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const L: LinkageResult | undefined = store.analysis?.linkage;
    if (!L || !L.crankDeg?.length) return;
    const cpm = speed === 'high' ? scheme.speed.highCyclesPerMin : scheme.speed.lowCyclesPerMin;
    const cycle = Math.max(0.4, 60 / cpm);
    if (playing) t += dt / cycle;
    const phase = t % 1;
    // crank angle chosen so the lever spans the band in a smooth out-and-back
    const u = phase < 0.5 ? phase / 0.5 : (1 - phase) / 0.5;
    const crank = phase * 360;
    chart.setCrank(crank);
    const idx = Math.max(0, Math.min(L.crankDeg.length - 1, Math.round((crank / 360) * (L.crankDeg.length - 1))));
    const edge = Math.max(0, 1 - Math.min(u, 1 - u) * 16);
    const jitterAmp = scheme.speed.flipAmplitudeDeg * edge;
    const jitter = Math.sin(now * 0.045) * jitterAmp;
    const degs = L.bladeDeg.map((arr) => {
      const v = arr[idx];
      return Number.isFinite(v) ? v + jitter : 0;
    });
    const prof = baseProfiles.map((p) => {
      // compression of the contact patch at the reversal
      const squeeze = 1 - 0.22 * edge;
      return p.map((v) => v * squeeze);
    });
    chart.setBladeFrame(degs, prof);
    drawPressure(prof[0], prof[1]);

    clear(hud);
    const card = el('div', { class: 'hud-card' });
    card.append(
      el('div', { class: 'row' }, el('span', { class: 'k', text: '行程' }), el('span', { class: 'v', text: phase < 0.5 ? '向外刮' : '返回刮' })),
      el('div', { class: 'row' }, el('span', { class: 'k', text: '曲柄角' }), el('span', { class: 'v', text: `${crank.toFixed(0)}°` })),
      el('div', { class: 'row' }, el('span', { class: 'k', text: '频率' }), el('span', { class: 'v', text: `${cpm} 次/min` })),
      ...degs.map((d, i) =>
        el('div', { class: 'row' }, el('span', { class: 'k', text: `刮片 #${i + 1}` }), el('span', { class: 'v', text: `${d.toFixed(1)}°` })),
      ),
      el(
        'div',
        { class: 'row' },
        el('span', { class: 'k', text: '翻转抖动' }),
        el('span', { class: 'v', text: jitterAmp > 0.05 ? `±${Math.abs(jitter).toFixed(2)}°` : '—' }),
      ),
    );
    hud.append(card);
  };
  raf = requestAnimationFrame(frame);
  observeResize(canvasWrap, () => {
    chart.resize();
    drawPressure(baseProfiles[0], baseProfiles[1]);
  });
  requestAnimationFrame(() => drawPressure(baseProfiles[0], baseProfiles[1]));
  void ({} as WiperScheme);
}
