/**
 * 雨水效果 page: the 3D view with rain droplets, water film, residual streaks
 * and oncoming-headlamp glare, all driven by the coverage raster so wiped areas
 * clear and unwiped areas stay wet.
 */
import { store } from '../state';
import { el, clear, slider, onPageCleanup } from '../dom';
import { View3D } from '../view3d';

export function renderRainPage(root: HTMLElement) {
  clear(root);
  const scheme = store.selected;
  if (!scheme) {
    root.append(el('div', { class: 'empty', text: '请先选择一个方案' }));
    return;
  }
  const wrap = el('div', { class: 'canvas-wrap', style: { position: 'relative' } });
  const hud = el('div', { class: 'overlay-hud' });
  wrap.append(hud);
  const toolbar = el('div', { class: 'toolbar' });
  const inspector = el('div', { class: 'inspector' });

  const layout = el('div', { class: 'page' });
  const main = el('div', { class: 'main' }, toolbar, wrap);
  layout.append(main, inspector);
  root.append(layout);

  const view = new View3D(wrap);
  view.setScheme(scheme);
  view.setOptions({
    rain: store.display.rain,
    film: store.display.film,
    headlight: store.display.headlight,
    night: store.display.night,
    speed: store.display.speed,
    running: store.display.running,
  });
  view.setAnalysis(store.analysis?.linkage ?? null, store.analysis?.coverage ?? null);

  // toolbar: camera presets + presets for rain scenarios
  const cameraSeg = el('div', { class: 'seg' });
  for (const p of [
    { id: 'iso' as const, label: '斜视' },
    { id: 'front' as const, label: '正前' },
    { id: 'side' as const, label: '侧视' },
    { id: 'driver' as const, label: '驾驶员视角' },
  ]) {
    cameraSeg.append(
      el('button', {
        text: p.label,
        onclick: () => {
          view.setCameraPreset(p.id);
          [...cameraSeg.children].forEach((c) => c.classList.remove('active'));
          (cameraSeg.children[[...cameraSeg.children].indexOf(cameraSeg.children[0])] as HTMLElement).classList.remove('active');
        },
      }),
    );
  }
  // mark the first as active
  (cameraSeg.children[0] as HTMLElement).classList.add('active');
  toolbar.append(el('span', { class: 'muted', text: '视角' }), cameraSeg, el('span', { class: 'sep' }), el('button', { text: '截图', onclick: () => capture() }));

  const capture = () => {
    const dataUrl = view.snapshot();
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${scheme.name}-雨水效果.png`;
    a.click();
    store.setReport(store.report);
    // keep the shot for the report
    scheme.shots = { ...(scheme.shots ?? {}), rain: dataUrl };
  };

  // scenario presets
  const presets = el('div', { class: 'slider-group' });
  presets.append(el('div', { class: 'title', text: '场景预设' }));
  const presetRow = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } });
  for (const p of [
    { label: '小雨白天', rain: 0.3, film: 0.2, headlight: 0, night: 0 },
    { label: '大雨白天', rain: 0.85, film: 0.6, headlight: 0, night: 0 },
    { label: '小雨夜间', rain: 0.4, film: 0.3, headlight: 0.6, night: 0.75 },
    { label: '大雨夜间', rain: 0.9, film: 0.7, headlight: 1, night: 0.9 },
  ]) {
    presetRow.append(
      el('button', {
        text: p.label,
        onclick: () => {
          store.setDisplay({ rain: p.rain, film: p.film, headlight: p.headlight, night: p.night });
          view.setOptions({ rain: p.rain, film: p.film, headlight: p.headlight, night: p.night });
        },
      }),
    );
  }
  presets.append(presetRow);

  inspector.append(
    el('h3', { text: '雨量与环境' }),
    presets,
    slider({
      label: '雨量',
      value: store.display.rain,
      min: 0,
      max: 1,
      step: 0.01,
      digits: 2,
      onInput: (v) => {
        store.setDisplay({ rain: v });
        view.setOptions({ rain: v });
      },
    }),
    slider({
      label: '水膜',
      value: store.display.film,
      min: 0,
      max: 1,
      step: 0.01,
      digits: 2,
      onInput: (v) => {
        store.setDisplay({ film: v });
        view.setOptions({ film: v });
      },
    }),
    slider({
      label: '残留水痕',
      value: store.display.residual,
      min: 0,
      max: 1,
      step: 0.01,
      digits: 2,
      onInput: (v) => store.setDisplay({ residual: v }),
    }),
    slider({
      label: '夜间程度',
      value: store.display.night,
      min: 0,
      max: 1,
      step: 0.01,
      digits: 2,
      onInput: (v) => {
        store.setDisplay({ night: v });
        view.setOptions({ night: v });
      },
    }),
    el('h3', { text: '对向车灯眩光' }),
    slider({
      label: '眩光强度',
      value: store.display.headlight,
      min: 0,
      max: 1,
      step: 0.01,
      digits: 2,
      onInput: (v) => {
        store.setDisplay({ headlight: v });
        view.setOptions({ headlight: v });
      },
    }),
    el('h3', { text: '刮刷' }),
    (() => {
      const seg = el('div', { class: 'seg' });
      for (const s of [
        { id: 'low' as const, label: '低速' },
        { id: 'high' as const, label: '高速' },
      ]) {
        seg.append(
          el('button', {
            class: store.display.speed === s.id ? 'active' : '',
            text: s.label,
            onclick: () => {
              store.setDisplay({ speed: s.id });
              view.setOptions({ speed: s.id });
              [...seg.children].forEach((c, i) => c.classList.toggle('active', i === (s.id === 'low' ? 0 : 1)));
            },
          }),
        );
      }
      return seg;
    })(),
    el('div', { style: { marginTop: '8px' } }, el('button', {
      text: store.display.running ? '⏸ 停止刮刷' : '▶ 开始刮刷',
      onclick: (ev: Event) => {
        const next = !store.display.running;
        store.setDisplay({ running: next });
        view.setOptions({ running: next });
        (ev.target as HTMLElement).textContent = next ? '⏸ 停止刮刷' : '▶ 开始刮刷';
      },
    })),
  );

  // HUD: current scenario
  const card = el('div', { class: 'hud-card' });
  card.append(
    el('div', { class: 'row' }, el('span', { class: 'k', text: '刮片' }), el('span', { class: 'v', text: `${scheme.linkage.kind === 'fourbar' ? 1 : 2} 片` })),
    el('div', { class: 'row' }, el('span', { class: 'k', text: '刮刷频率' }), el('span', { class: 'v', text: `${store.display.speed === 'high' ? scheme.speed.highCyclesPerMin : scheme.speed.lowCyclesPerMin} 次/min` })),
    el('div', { class: 'row' }, el('span', { class: 'k', text: '雨水贴合' }), el('span', { class: 'v', text: '按覆盖率遮罩' })),
  );
  hud.append(card);

  const legacy = el('div', { class: 'legend' }, el('div', { class: 'item' }, el('span', { class: 'k', text: '亮斑 = 玻璃上水滴反光' })), el('div', { class: 'item' }, el('span', { class: 'k', text: '眩光来自对向车灯' })));
  wrap.append(legacy);

  const unsub = store.subscribe(() => {
    const s = store.selected;
    if (!s) return;
    view.setAnalysis(store.analysis?.linkage ?? null, store.analysis?.coverage ?? null);
  });
  onPageCleanup(() => {
    unsub();
    view.dispose();
  });
  view.onFrame(() => {
    // HUD could show live blade angle; kept minimal for performance
  });
}
