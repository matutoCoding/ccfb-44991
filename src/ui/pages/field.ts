/**
 * 视野区校核 page: coverage heat map on the glass, A / B / C boundaries,
 * per-zone percentages against the regulatory thresholds, the eye-point
 * geometry, and the two-scheme overlay comparison.
 */
import { store } from '../state';
import { el, clear, pct, fmt, observeResize, onPageCleanup } from '../dom';
import { ChartRenderer, DEFAULT_LAYERS } from '../chart';
import { analysisClient } from '../../worker/client';
import type { CompareResult } from '../../core/types';
import { computeStandardsPoints, buildZones, computeEyellipse, sampleEyellipse } from '../../core/standards';
import { renderGlassInspector } from './glassInspector';

export function renderFieldPage(root: HTMLElement) {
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
  let focus: 'all' | 'A' | 'B' | 'C' = 'all';
  chart.setLayers({ ...DEFAULT_LAYERS, showCoverage: true, showLinkage: false, showPressure: false, zoneFocus: focus });

  toolbar.append(
    el('span', { class: 'muted', text: '区域聚焦' }),
    (() => {
      const seg = el('div', { class: 'seg' });
      const ids: Array<'all' | 'A' | 'B' | 'C'> = ['all', 'A', 'B', 'C'];
      for (const id of ids) {
        seg.append(
          el('button', {
            class: id === focus ? 'active' : '',
            text: id === 'all' ? '全部' : `${id} 区`,
            onclick: () => {
              focus = id;
              chart.setLayers({ zoneFocus: id });
              [...seg.children].forEach((c, i) => c.classList.toggle('active', ids[i] === id));
            },
          }),
        );
      }
      return seg;
    })(),
    el('span', { class: 'sep' }),
    el(
      'label',
      {},
      (() => {
        const input = el('input', { type: 'checkbox' }) as HTMLInputElement;
        input.checked = false;
        input.addEventListener('change', () => {
          chart.setLayers({ showResidual: input.checked });
        });
        return input;
      })(),
      el('span', { text: '显示未刮区域' }),
    ),
    el('span', { class: 'sep' }),
    el('button', { text: '适应窗口', onclick: () => chart.fit() }),
  );

  // ---- inspector: tabbed (coverage | glass/field) ----
  const zoneCards = el('div');
  const eyeInfo = el('div');
  const compareBox = el('div');
  const coverageTab = el('div');
  coverageTab.append(el('h3', { text: '覆盖率' }), zoneCards, el('h3', { text: '眼点与视野区几何' }), eyeInfo, el('h3', { text: '方案叠加对比' }), compareBox);
  const glassTab = el('div');
  renderGlassInspector(glassTab);
  let tab: 'coverage' | 'glass' = 'coverage';
  const tabWrap = el('div', { class: 'seg', style: { margin: '0 0 10px' } });
  const refreshTabs = () => {
    clear(tabWrap);
    for (const t of [
      { id: 'coverage' as const, label: '覆盖率 / 对比' },
      { id: 'glass' as const, label: '玻璃 / 视野区' },
    ]) {
      tabWrap.append(el('button', { class: t.id === tab ? 'active' : '', text: t.label, onclick: () => { tab = t.id; refreshTabs(); } }));
    }
    clear(inspector);
    inspector.append(tabWrap);
    if (tab === 'coverage') inspector.append(coverageTab);
    else {
      renderGlassInspector(glassTab);
      inspector.append(glassTab);
    }
  };
  refreshTabs();

  const layout = el('div', { class: 'page' });
  layout.append(el('div', { class: 'main' }, toolbar, canvasWrap), inspector);
  root.append(layout);

  const updateZones = () => {
    clear(zoneCards);
    const a = store.analysis;
    if (!a || a.schemeId !== scheme.id || !a.coverage?.zones) {
      zoneCards.append(el('div', { class: 'muted', text: a?.status === 'running' ? '计算中…' : '等待计算' }));
      return;
    }
    for (const z of a.coverage.zones) {
      zoneCards.append(
        el(
          'div',
          { class: 'stat', style: { marginBottom: '8px' } },
          el('div', { class: 'k', text: `${z.id} 区 (要求 ≥ ${z.requiredPercent} %)` }),
          el('div', { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' } }, el('div', { class: `v ${z.pass ? 'ok' : 'bad'}`, text: pct(z.percent) }), el('span', { class: `badge ${z.pass ? 'ok' : 'bad'}`, text: z.pass ? '合格' : '不合格' })),
          el('div', { class: 'bar' }, el('i', { class: z.pass ? 'ok' : 'bad', style: { width: `${Math.min(100, z.percent)}%` } })),
          el('div', { class: 'sub', text: `刮到 ${z.wipedM2.toFixed(4)} / ${z.areaM2.toFixed(4)} m² · 计算误差 ±${z.errorPct.toFixed(3)} pp` }),
        ),
      );
    }
    clear(hud);
    const card = el('div', { class: 'hud-card' });
    card.append(
      el('div', { class: 'row' }, el('span', { class: 'k', text: '整块玻璃' }), el('span', { class: 'v', text: `${a.coverage.glassAreaM2.toFixed(3)} m²` })),
      el('div', { class: 'row' }, el('span', { class: 'k', text: '总刮刷面积' }), el('span', { class: 'v', text: `${a.coverage.totalWipedM2.toFixed(3)} m²` })),
      el('div', { class: 'row' }, el('span', { class: 'k', text: '计算耗时' }), el('span', { class: 'v', text: `${a.ms.toFixed(0)} ms` })),
    );
    hud.append(card);
  };

  const updateEye = () => {
    clear(eyeInfo);
    const pts = computeStandardsPoints(scheme.vehicle);
    const zones = buildZones(pts.V1, pts.V2, scheme.field.zones, scheme.vehicle.driverLeft);
    const eye = computeEyellipse(pts, scheme.field.eyePercentile);
    const samples = sampleEyellipse(eye, 64);
    const kv = el('div', { class: 'kv' });
    const add = (k: string, v: string) => kv.append(el('span', { class: 'k', text: k }), el('span', { class: 'v', text: v }));
    add('R 点', `(${fmt(scheme.vehicle.rPoint.x, 2)}, ${fmt(scheme.vehicle.rPoint.y, 2)}, ${fmt(scheme.vehicle.rPoint.z, 2)})`);
    add('V1', `(${fmt(pts.V1.x, 3)}, ${fmt(pts.V1.y, 3)}, ${fmt(pts.V1.z, 3)})`);
    add('V2', `(${fmt(pts.V2.x, 3)}, ${fmt(pts.V2.y, 3)}, ${fmt(pts.V2.z, 3)})`);
    add('P1', `(${fmt(pts.P1.x, 3)}, ${fmt(pts.P1.y, 3)}, ${fmt(pts.P1.z, 3)})`);
    add('E1–P1 距离', `${(pts.eyeRadiusM * 1000).toFixed(1)} mm`);
    add('眼椭圆', `${samples.length} 采样`);
    for (const z of zones) add(`${z.id} 区`, `${z.angles.leftDeg}° / ${z.angles.rightDeg}° / ↑${z.angles.upDeg}° / ↓${z.angles.downDeg}°`);
    eyeInfo.append(kv);
  };

  // ---- comparison ----
  let compareId: string | null = store.schemes.find((s) => s.id !== scheme.id)?.id ?? null;
  let compareResult: CompareResult | null = null;
  const cmpState = el('div', { class: 'muted', text: '选择第二个方案进行叠加对比' });
  const renderCompare = () => {
    clear(compareBox);
    // only schemes on the same glass can be overlaid meaningfully
    const glassKey = (g: typeof scheme.glass) =>
      g.kind === 'cylinder'
        ? `cyl:${g.radius ?? 'flat'}:${g.rakeDeg}:${g.height.toFixed(2)}:${g.width.toFixed(2)}:${g.midX.toFixed(2)}:${g.midZ.toFixed(2)}`
        : `${g.kind}:${g.thicknessMM}`;
    const options = store.schemes.filter((s) => s.id !== scheme.id && glassKey(s.glass) === glassKey(scheme.glass));
    if (!options.length) {
      compareBox.append(el('div', { class: 'muted', text: '没有使用相同风窗玻璃的其它方案。复制当前方案并修改布置后即可叠加对比。' }));
      return;
    }
    const select = el('select') as HTMLSelectElement;
    for (const o of options) {
      const opt = el('option', { value: o.id, text: o.name }) as HTMLOptionElement;
      select.append(opt);
    }
    select.value = compareId ?? options[0].id;
    select.addEventListener('change', () => {
      compareId = select.value;
      void runCompare();
    });
    compareBox.append(select, el('div', { style: { height: '8px' } }), cmpState);
    void runCompare();
  };

  const runCompare = async () => {
    const other = store.schemes.find((s) => s.id === compareId);
    if (!other) return;
    cmpState.className = 'muted';
    cmpState.textContent = '叠加计算中…';
    try {
      const res = await analysisClient.compare(scheme, other);
      compareResult = res.compare;
      chart.setCompare(compareResult);
      clear(cmpState);
      const st = compareResult.stats;
      const totalA = st.loseA + st.gainA;
      const totalB = st.loseB + st.gainB;
      cmpState.className = '';
      cmpState.append(
        el('div', { class: 'kv', style: { marginBottom: '6px' } },
          el('span', { class: 'k', text: 'A 区 本方案刮、对比不刮' }), el('span', { class: 'v', text: `${st.loseA} 格` }),
          el('span', { class: 'k', text: 'A 区 对比刮、本方案不刮' }), el('span', { class: 'v', text: `${st.gainA} 格` }),
          el('span', { class: 'k', text: 'B 区 本方案刮、对比不刮' }), el('span', { class: 'v', text: `${st.loseB} 格` }),
          el('span', { class: 'k', text: 'B 区 对比刮、本方案不刮' }), el('span', { class: 'v', text: `${st.gainB} 格` }),
        ),
        el('div', { class: 'muted', style: { fontSize: '11px' }, text: `差异区域已高亮:绿色=本方案独有,橙色=${other.name} 独有。总计 A 区 ${totalA} 格、B 区 ${totalB} 格差异` }),
      );
    } catch (err) {
      cmpState.className = 'bad';
      cmpState.textContent = `对比失败:${err instanceof Error ? err.message : err}`;
    }
  };

  const rerender = () => {
    chart.setScheme(store.selected ?? scheme);
    chart.setAnalysis(store.analysis?.coverage ?? null, store.analysis?.linkage ?? null);
    updateZones();
  };
  const unsub = store.subscribe(rerender);
  onPageCleanup(unsub);

  chart.setAnalysis(store.analysis?.coverage ?? null, store.analysis?.linkage ?? null);
  updateZones();
  updateEye();
  renderCompare();
  observeResize(canvasWrap, () => chart.resize());
}

