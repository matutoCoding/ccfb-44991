/**
 * 连杆设计 page: the chart view with the four-bar / opposed linkage, live
 * angle readouts, dead-point and interference diagnostics, and all the link
 * parameters. Every slider edits the stored scheme and re-runs the worker.
 */
import { store } from '../state';
import { el, clear, slider, fmt, fmtSigned, mm, checkbox, observeResize, onPageCleanup } from '../dom';
import { ChartRenderer, DEFAULT_LAYERS } from '../chart';
import type { FourBarSpec, OpposedSpec, WiperScheme } from '../../core/types';

export function renderLinkagePage(root: HTMLElement) {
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
  chart.setLayers({ showZones: true, showCoverage: false, showSweep: true });

  // ---- toolbar ----
  let layers = { ...DEFAULT_LAYERS, showCoverage: false, showResidual: false };
  toolbar.append(
    checkbox('玻面', layers.showSweep, (v) => chart.setLayers({ showSweep: v })),
    checkbox('连杆', layers.showLinkage, (v) => chart.setLayers({ showLinkage: v })),
    checkbox('刮片', layers.showBlades, (v) => chart.setLayers({ showBlades: v })),
    checkbox('视野区', layers.showZones, (v) => chart.setLayers({ showZones: v })),
    el('span', { class: 'sep' }),
    el('button', { text: '适应窗口', onclick: () => chart.fit() }),
    el('span', { class: 'sep' }),
    el('span', { class: 'muted', style: { fontSize: '11.5px' }, text: '拖动平移 · 滚轮缩放 · 点击轴心/电机选中' }),
  );

  // ---- inspector ----
  const spec = scheme.linkage;
  if (spec.kind === 'fourbar') renderFourBarInspector(inspector, spec, chart);
  else renderOpposedInspector(inspector, spec, chart);

  // crank scrubber
  const scrubWrap = el('div', { class: 'slider-group' });
  inspector.append(scrubWrap);
  const diagBox = el('div');
  inspector.append(diagBox);

  const layout = el('div', { class: 'page' });
  layout.append(el('div', { class: 'main' }, toolbar, canvasWrap), inspector);
  root.append(layout);

  // ---- wiring ----
  const updateDiag = () => {
    clear(diagBox);
    const a = store.analysis;
    if (!a || a.schemeId !== scheme.id || !a.linkage?.interference) return;
    const coll = a.linkage.interference.filter((r) => r.severity === 'collision');
    const near = a.linkage.interference.filter((r) => r.severity === 'near');
    const dead = a.linkage.deadPointsCrankDeg ?? [];
    const limits = a.linkage.assemblyLimitsCrankDeg ?? [];
    if (!coll.length && !near.length && !dead.length && !limits.length) {
      diagBox.append(el('h3', { text: '干涉 / 死点诊断' }), el('div', { class: 'muted', style: { fontSize: '12px' }, text: '未检出干涉与死点' }));
      return;
    }
    diagBox.append(el('h3', { text: '干涉 / 死点诊断' }));
    const list = el('div', { class: 'check-list' });
    for (const d of dead) {
      list.append(diagRow('bad', '死点', `曲柄角 ${d.toFixed(1)}°`, () => jumpToCrank(chart, d)));
    }
    for (const d of limits) {
      list.append(diagRow('bad', '无法装配', `曲柄角 ${d.toFixed(1)}° 处连杆无法闭合`, () => jumpToCrank(chart, d)));
    }
    for (const r of coll) {
      list.append(diagRow('bad', r.parts.join('×'), `${(r.clearance * 1000).toFixed(1)} mm @ ${r.crankDeg.toFixed(0)}° · ${r.note}`, () => jumpToCrank(chart, r.crankDeg)));
    }
    for (const r of near) {
      list.append(diagRow('warn', r.parts.join('×'), `间隙 ${(r.clearance * 1000).toFixed(1)} mm @ ${r.crankDeg.toFixed(0)}°`, () => jumpToCrank(chart, r.crankDeg)));
    }
    diagBox.append(list);
  };

  const updateHud = () => {
    clear(hud);
    const a = store.analysis;
    if (!a || a.schemeId !== scheme.id) {
      hud.append(el('div', { class: 'hud-card', text: a?.status === 'running' ? '计算中…' : '等待计算' }));
      return;
    }
    const L = a.linkage;
    if (!L.crankDeg) return;
    const card = el('div', { class: 'hud-card' });
    card.append(
      row('机构', scheme.linkage.kind === 'fourbar' ? '四连杆' : '对置式'),
      row('整周回转', L.fullRotation ? '是' : '否'),
      row('最小传动角', `${fmt(L.minTransmissionDeg, 1)}°`),
      row('死点', `${L.deadPointsCrankDeg.length} 处`),
      row('硬干涉', `${L.interference.filter((r) => r.severity === 'collision').length} 处`),
    );
    L.swingDeg.forEach((s, i) => card.append(row(`摆角 #${i + 1}`, `${fmt(s, 1)}°`)));
    hud.append(card);
    updateDiag();
  };

  const updateScrub = () => {
    clear(scrubWrap);
    doubleSlider(scrubWrap, scheme, chart);
  };

  const rerender = () => {
    chart.setAnalysis(store.analysis?.coverage ?? null, store.analysis?.linkage ?? null);
    updateHud();
  };

  const unsub = store.subscribe(rerender);
  onPageCleanup(unsub);

  updateScrub();
  rerender();
  observeResize(canvasWrap, () => chart.resize());
}

function row(k: string, v: string): HTMLElement {
  return el('div', { class: 'row' }, el('span', { class: 'k', text: k }), el('span', { class: 'v', text: v }));
}

function doubleSlider(host: HTMLElement, scheme: WiperScheme, chart: ChartRenderer) {
  host.append(el('div', { class: 'title', text: '曲柄角 / 动画' }));
  const readout = el('span', { class: 'value', text: '0°' });
  const input = el('input', { type: 'range', min: '0', max: '360', step: '1', value: '0' }) as HTMLInputElement;
  let timer = 0;
  input.addEventListener('input', () => {
    const deg = Number(input.value);
    readout.textContent = `${deg.toFixed(0)}°`;
    chart.setCrank(deg);
    const L = store.analysis?.linkage;
    if (L && L.bladeDeg.length) {
      const idx = Math.max(0, Math.min(L.crankDeg.length - 1, Math.round((deg / 360) * (L.crankDeg.length - 1))));
      chart.setBladeFrame(
        L.bladeDeg.map((arr) => arr[idx]),
        [],
      );
    }
  });
  const playBtn = el('button', { text: '▶ 播放' });
  let playing = false;
  const tick = () => {
    if (!playing) return;
    const v = (Number(input.value) + 2) % 360;
    input.value = String(v);
    input.dispatchEvent(new Event('input'));
    timer = requestAnimationFrame(tick);
  };
  playBtn.addEventListener('click', () => {
    playing = !playing;
    playBtn.textContent = playing ? '⏸ 暂停' : '▶ 播放';
    if (playing) tick();
    else cancelAnimationFrame(timer);
  });
  host.append(el('div', { class: 'row' }, el('span', { class: 'label', text: '曲柄角' }), readout), input, el('div', { style: { marginTop: '6px' } }, playBtn));
  void scheme;
}

function renderFourBarInspector(host: HTMLElement, spec: FourBarSpec, chart: ChartRenderer) {
  host.append(el('h3', { text: '电机 / 曲柄' }));
  host.append(
    slider({
      label: '曲柄长 a',
      value: spec.crank,
      min: 0.02,
      max: 0.2,
      step: 0.001,
      unit: 'm',
      digits: 3,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'fourbar') s.linkage.crank = v;
        }, { save: false }),
    }),
    slider({
      label: '初相角',
      value: spec.crankPhaseDeg,
      min: -180,
      max: 180,
      step: 1,
      unit: '°',
      digits: 0,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'fourbar') s.linkage.crankPhaseDeg = v;
        }, { save: false }),
    }),
    el(
      'div',
      { class: 'field' },
      el('div', { class: 'row' }, el('span', { class: 'label', text: '旋转方向' })),
      (() => {
        const seg = el('div', { class: 'seg' });
        for (const sense of [1, -1] as const) {
          seg.append(
            el('button', {
              class: spec.crankSense === sense ? 'active' : '',
              text: sense === 1 ? '逆时针' : '顺时针',
              onclick: () => {
                store.update((s) => {
                  if (s.linkage.kind === 'fourbar') s.linkage.crankSense = sense;
                });
                rerenderInspector(host, chart);
              },
            }),
          );
        }
        return seg;
      })(),
    ),
  );

  host.append(el('h3', { text: '连杆 / 摆杆' }));
  host.append(
    slider({
      label: '连杆长 b',
      value: spec.coupler,
      min: 0.05,
      max: 0.7,
      step: 0.001,
      unit: 'm',
      digits: 3,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'fourbar') s.linkage.coupler = v;
        }, { save: false }),
    }),
    slider({
      label: '摆杆长 c',
      value: spec.spindle.lever,
      min: 0.04,
      max: 0.25,
      step: 0.001,
      unit: 'm',
      digits: 3,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'fourbar') s.linkage.spindle.lever = v;
        }, { save: false }),
    }),
    slider({
      label: '轴心 X',
      value: spec.spindle.at.sx,
      min: -0.4,
      max: 0.8,
      step: 0.005,
      unit: 'm',
      digits: 3,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'fourbar') s.linkage.spindle.at.sx = v;
        }, { save: false }),
    }),
    slider({
      label: '轴心 Y',
      value: spec.spindle.at.sy,
      min: -1.2,
      max: 1.2,
      step: 0.005,
      unit: 'm',
      digits: 3,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'fourbar') s.linkage.spindle.at.sy = v;
        }, { save: false }),
    }),
  );

  host.append(el('h3', { text: '刮片' }));
  host.append(
    slider({
      label: '内半径',
      value: spec.spindle.blade.innerRadius,
      min: 0.05,
      max: 0.6,
      step: 0.005,
      unit: 'm',
      digits: 3,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'fourbar') s.linkage.spindle.blade.innerRadius = v;
        }, { save: false }),
    }),
    slider({
      label: '外半径',
      value: spec.spindle.blade.outerRadius,
      min: 0.2,
      max: 1.4,
      step: 0.005,
      unit: 'm',
      digits: 3,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'fourbar') s.linkage.spindle.blade.outerRadius = v;
        }, { save: false }),
    }),
    slider({
      label: '安装角',
      value: spec.spindle.blade.mountDeg,
      min: -180,
      max: 180,
      step: 1,
      unit: '°',
      digits: 0,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'fourbar') s.linkage.spindle.blade.mountDeg = v;
        }, { save: false }),
    }),
  );
  void chart;
}

function renderOpposedInspector(host: HTMLElement, spec: OpposedSpec, chart: ChartRenderer) {
  host.append(el('h3', { text: '电机 / 曲柄板' }));
  host.append(
    slider({
      label: '曲柄销半径',
      value: spec.pinSeparation / 2,
      min: 0.02,
      max: 0.15,
      step: 0.001,
      unit: 'm',
      digits: 3,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'opposed') {
            s.linkage.pinSeparation = v * 2;
            s.linkage.crank = v;
          }
        }, { save: false }),
    }),
    slider({
      label: '初相角',
      value: spec.crankPhaseDeg,
      min: -180,
      max: 180,
      step: 1,
      unit: '°',
      digits: 0,
      onInput: (v) =>
        store.update((s) => {
          if (s.linkage.kind === 'opposed') s.linkage.crankPhaseDeg = v;
        }, { save: false }),
    }),
  );
  for (let i = 0; i < 2; i++) {
    host.append(el('h3', { text: `第 ${i + 1} 回路` }));
    host.append(
      slider({
        label: '连杆长',
        value: spec.couplers[i],
        min: 0.1,
        max: 1.4,
        step: 0.005,
        unit: 'm',
        digits: 3,
        onInput: (v) =>
          store.update((s) => {
            if (s.linkage.kind === 'opposed') s.linkage.couplers[i] = v;
          }, { save: false }),
      }),
      slider({
        label: '摆杆长',
        value: spec.spindles[i].lever,
        min: 0.04,
        max: 0.25,
        step: 0.001,
        unit: 'm',
        digits: 3,
        onInput: (v) =>
          store.update((s) => {
            if (s.linkage.kind === 'opposed') s.linkage.spindles[i].lever = v;
          }, { save: false }),
      }),
      slider({
        label: '轴心 Y',
        value: spec.spindles[i].at.sy,
        min: -1.4,
        max: 1.4,
        step: 0.005,
        unit: 'm',
        digits: 3,
        onInput: (v) =>
          store.update((s) => {
            if (s.linkage.kind === 'opposed') s.linkage.spindles[i].at.sy = v;
          }, { save: false }),
      }),
      slider({
        label: '外半径',
        value: spec.spindles[i].blade.outerRadius,
        min: 0.2,
        max: 1.5,
        step: 0.005,
        unit: 'm',
        digits: 3,
        onInput: (v) =>
          store.update((s) => {
            if (s.linkage.kind === 'opposed') s.linkage.spindles[i].blade.outerRadius = v;
          }, { save: false }),
      }),
    );
  }
  host.append(
    el('div', { class: 'field muted', text: '两回路相位相差 180°,刮臂对扫;修改任一杆长后实时重算。' }),
    el('div', { class: 'kv' }, el('span', { class: 'k', text: '电机位置' }), el('span', { class: 'v', text: `(${fmt(spec.motor.sx, 2)}, ${fmtSigned(spec.motor.sy, 2)})` })),
    el('div', { class: 'kv' }, el('span', { class: 'k', text: '销距' }), el('span', { class: 'v', text: mm(spec.pinSeparation) })),
  );
  void chart;
}

function rerenderInspector(host: HTMLElement, chart: ChartRenderer) {
  const s = store.selected;
  if (!s) return;
  clear(host);
  if (s.linkage.kind === 'fourbar') renderFourBarInspector(host, s.linkage, chart);
  else renderOpposedInspector(host, s.linkage, chart);
}

function jumpToCrank(chart: ChartRenderer, deg: number) {
  chart.setCrank(deg);
  const input = document.querySelector<HTMLInputElement>('.inspector .slider-group input[type=range]');
  if (input) {
    input.value = String(Math.round(deg));
    input.dispatchEvent(new Event('input'));
  }
}

function diagRow(kind: 'bad' | 'warn', title: string, detail: string, onClick: () => void): HTMLElement {
  return el(
    'div',
    { class: 'check-item', style: { cursor: 'pointer' }, onclick: onClick },
    el('div', { class: `ico ${kind === 'bad' ? 'bad' : 'warn'}`, text: kind === 'bad' ? '✘' : '▲' }),
    el('div', { class: 'txt' }, el('div', { class: 't' }, el('span', { class: 'n', text: title }), el('span', { class: 'val', text: '' })), el('div', { class: 'd', text: detail })),
  );
}
