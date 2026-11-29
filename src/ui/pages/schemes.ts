/**
 * Scheme list page. Shows every stored scheme with its live compliance status,
 * and allows create / duplicate / delete / import / export.
 */
import { store } from '../state';
import { el, clear, toast, relativeTime, download, pct, severityIcon, severityClass } from '../dom';
import { demoSchemes, sedanScheme, sedanOpposedScheme, busScheme } from '../../core/demos';
import type { WiperScheme } from '../../core/types';
import { analyseLinkage } from '../../core/kinematics';
import { createSurface } from '../../core/glass';
import { computeCoverage } from '../../core/coverage';

export function renderSchemesPage(root: HTMLElement) {
  clear(root);
  const list = el('div', { class: 'scheme-list' });
  const detail = el('div', { class: 'report' });
  const left = el(
    'div',
    { class: 'sidebar', style: { width: '320px', minWidth: '320px' } },
    el(
      'div',
      { class: 'sidebar-head' },
      el('h2', { text: `方案 (${store.schemes.length})` }),
      el(
        'div',
        { style: { display: 'flex', gap: '6px' } },
        el('button', { class: 'primary', text: '新建', onclick: () => createNew() }),
      ),
    ),
    list,
    el(
      'div',
      { style: { padding: '8px', borderTop: '1px solid var(--line-soft)', display: 'flex', gap: '6px' } },
      el('button', { text: '导入', onclick: () => importScheme() }),
      el('button', { text: '恢复示例', onclick: () => restoreDemos() }),
    ),
  );

  for (const s of store.schemes) {
    const active = s.id === store.selectedId;
    const item = el(
      'div',
      { class: `scheme-item ${active ? 'active' : ''}`, onclick: () => store.select(s.id) },
      el(
        'div',
        { class: 'name' },
        el('span', { text: s.name }),
        active ? el('span', { class: 'badge info', text: '当前' }) : null,
      ),
      el('div', { class: 'desc', text: s.description || '—' }),
      el(
        'div',
        { class: 'meta' },
        el('span', { text: s.linkage.kind === 'fourbar' ? '四连杆' : '对置式' }),
        el('span', { text: '·' }),
        el('span', { text: relativeTime(s.updatedAt) }),
      ),
    );
    list.append(item);
  }

  const s = store.selected;
  if (!s) {
    detail.append(el('div', { class: 'empty', text: '还没有方案,点击左侧「新建」或「恢复示例」' }));
  } else {
    detail.append(renderDetail(s));
  }

  root.append(left, detail);
}

function renderDetail(s: WiperScheme): HTMLElement {
  const inner = el('div', { class: 'report-inner' });
  inner.append(
    el('h1', { text: s.name }),
    el(
      'div',
      { class: 'subtitle' },
      `${s.vehicle.label} · ${s.linkage.kind === 'fourbar' ? '四连杆' : '对置式'} · 更新于 ${relativeTime(s.updatedAt)}`,
    ),
  );

  // quick compliance summary computed live
  const summary = el('div', { class: 'summary-grid' });
  try {
    const link = analyseLinkage(s.linkage, { stepDeg: 1.5 });
    const surface = createSurface(s.glass);
    const cov = computeCoverage(s, surface, link, { syStep: 0.004, rasterWidth: 160, rasterHeight: 160 });
    for (const z of cov.zones) {
      summary.append(
        el(
          'div',
          { class: 'report-card' },
          el('div', { class: 'k', text: `${z.id} 区覆盖率 (要求 ≥ ${z.requiredPercent}%)` }),
          el('div', { class: `v ${z.pass ? 'ok' : 'bad'}`, text: pct(z.percent) }),
          el('div', { class: 'k', text: `${z.wipedM2.toFixed(3)} / ${z.areaM2.toFixed(3)} m²` }),
          el('div', { class: 'bar' }, el('i', { class: z.pass ? 'ok' : 'bad', style: { width: `${Math.min(100, z.percent)}%` } })),
        ),
      );
    }
    summary.append(
      el(
        'div',
        { class: 'report-card' },
        el('div', { class: 'k', text: '最小传动角' }),
        el('div', { class: `v ${link.minTransmissionDeg >= s.calc.minTransmissionDeg ? 'ok' : 'bad'}`, text: `${link.minTransmissionDeg.toFixed(1)}°` }),
        el('div', { class: 'k', text: `要求 ≥ ${s.calc.minTransmissionDeg}°` }),
      ),
      el(
        'div',
        { class: 'report-card' },
        el('div', { class: 'k', text: '死点 / 干涉' }),
        el(
          'div',
          { class: `v ${link.deadPointsCrankDeg.length === 0 && link.interference.every((r) => r.severity !== 'collision') ? 'ok' : 'bad'}` },
          `${link.deadPointsCrankDeg.length} / ${link.interference.filter((r) => r.severity === 'collision').length}`,
        ),
        el('div', { class: 'k', text: '死点处数 / 硬干涉处数' }),
      ),
    );
  } catch (err) {
    summary.append(el('div', { class: 'report-card' }, el('div', { class: 'k', text: '计算失败' }), el('div', { class: 'v bad', text: '!' }), el('div', { class: 'k', text: String(err) })));
  }
  inner.append(el('h2', { text: '校核摘要' }), summary);

  inner.append(
    el('h2', { text: '方案参数' }),
    el(
      'div',
      { class: 'report-card' },
      (() => {
        const kv = el('div', { class: 'kv', style: { gridTemplateColumns: 'auto 1fr auto 1fr' } });
        const spindles = s.linkage.kind === 'fourbar' ? [s.linkage.spindle] : s.linkage.spindles;
        const rows: Array<[string, string]> = [
          ['车宽', `${s.vehicle.overallWidthMM} mm`],
          ['靠背角', `${s.vehicle.seatBackDeg}°`],
          ['玻璃', `${s.glass.kind === 'cylinder' ? (s.glass.radius === null ? '平面' : '柱面') : s.glass.kind === 'loft' ? '截面放样' : 'STL'}`],
          ['刮臂数', `${spindles.length}`],
          ['高速频率', `${s.speed.highCyclesPerMin} 次/min`],
          ['低速频率', `${s.speed.lowCyclesPerMin} 次/min`],
          ['A 区阈值', `${s.field.thresholds.A} %`],
          ['B 区阈值', `${s.field.thresholds.B} %`],
        ];
        for (const [k, v] of rows) kv.append(el('span', { class: 'k', text: k }), el('span', { class: 'v', text: v }));
        return kv;
      })(),
    ),
  );

  inner.append(
    el(
      'div',
      { style: { display: 'flex', gap: '8px', marginTop: '18px', flexWrap: 'wrap' } },
      el('button', { class: 'primary', text: '进入连杆设计', onclick: () => store.setPage('linkage') }),
      el('button', { text: '刮刷运动', onclick: () => store.setPage('sweep') }),
      el('button', { text: '视野校核', onclick: () => store.setPage('field') }),
      el('button', { text: '报告', onclick: () => store.setPage('report') }),
      el('span', { class: 'spacer' }),
      el('button', { text: '复制', onclick: async () => toast(`已复制为 ${(await store.duplicate(s.id))?.name ?? ''}`) }),
      el('button', { text: '导出 JSON', onclick: () => download(`${s.name}.json`, JSON.stringify(s, null, 2), 'application/json') }),
      el('button', {
        class: 'danger',
        text: '删除',
        onclick: async () => {
          if (store.schemes.length <= 1) {
            toast('至少保留一个方案', 'bad');
            return;
          }
          await store.remove(s.id);
          toast('已删除');
        },
      }),
    ),
  );

  return inner;
}

function createNew() {
  const base = sedanScheme();
  const names = ['轿车 · 新方案', '大客车 · 新方案', '对置式 · 新方案'];
  const choice = window.prompt(`选择模板:\n1. ${names[0]}\n2. ${names[1]}\n3. ${names[2]}\n(输入 1–3)`, '1');
  if (!choice) return;
  let scheme: WiperScheme;
  if (choice.trim() === '2') scheme = busScheme();
  else if (choice.trim() === '3') scheme = sedanOpposedScheme();
  else scheme = base;
  scheme = structuredClone(scheme);
  scheme.id = `scheme-${Date.now().toString(36)}`;
  scheme.name = `${scheme.name.replace(/ · .*/, '')} · 方案 ${store.schemes.length + 1}`;
  scheme.createdAt = Date.now();
  scheme.updatedAt = Date.now();
  void store.addScheme(scheme).then(() => toast('已创建方案'));
}

function importScheme() {
  const input = el('input', { type: 'file', accept: '.json,application/json' }) as HTMLInputElement;
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as WiperScheme;
      if (!parsed.linkage || !parsed.glass || !parsed.vehicle) throw new Error('缺少必需字段');
      parsed.id = `scheme-${Date.now().toString(36)}`;
      parsed.updatedAt = Date.now();
      await store.addScheme(parsed);
      toast('导入成功');
    } catch (err) {
      toast(`导入失败:${err instanceof Error ? err.message : err}`, 'bad');
    }
  });
  input.click();
}

async function restoreDemos() {
  const demos = demoSchemes();
  for (const d of demos) {
    if (store.schemes.some((s) => s.id === d.id)) continue;
    await store.addScheme(d);
  }
  toast('示例方案已恢复');
  void severityIcon;
  void severityClass;
}
