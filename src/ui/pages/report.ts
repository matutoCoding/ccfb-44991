/**
 * 报告 page: builds the full compliance report through the worker (with
 * screenshots captured from the chart), shows a printable summary, lists every
 * failing item, and exports HTML / CSV / JSON.
 */
import { store } from '../state';
import { el, clear, pct, nowLabel, toast, download, severityIcon, severityClass, onPageCleanup } from '../dom';
import { ChartRenderer } from '../chart';
import { analysisClient } from '../../worker/client';
import type { ReportData } from '../../core/types';

export function renderReportPage(root: HTMLElement) {
  clear(root);
  const scheme = store.selected;
  if (!scheme) {
    root.append(el('div', { class: 'empty', text: '请先选择一个方案' }));
    return;
  }
  const report = el('div', { class: 'report' });
  const inner = el('div', { class: 'report-inner' });
  report.append(inner);
  root.append(report);

  // offscreen chart used to capture report screenshots
  const shotHost = el('div', { style: { position: 'absolute', left: '-10000px', top: '0', width: '900px', height: '620px' } });
  root.append(shotHost);
  const shotCanvas = el('canvas', { style: { width: '900px', height: '620px' } }) as HTMLCanvasElement;
  shotHost.append(shotCanvas);
  const shotChart = new ChartRenderer(shotCanvas);

  const state = el('div', { class: 'empty' }, el('span', { class: 'spin' }), el('span', { text: '正在生成报告…' }));
  inner.append(el('h1', { text: '校核报告' }), state);

  const capture = async (): Promise<Record<string, string>> => {
    const shots: Record<string, string> = {};
    shotChart.setScheme(scheme);
    shotChart.resize();
    shotChart.fit();
    shotChart.setAnalysis(store.analysis?.coverage ?? null, store.analysis?.linkage ?? null);
    await nextFrame();
    shots.coverage = shotCanvas.toDataURL('image/png');
    shotChart.setLayers({ showCoverage: false, showLinkage: true, showZones: true, showSweep: true });
    await nextFrame();
    shots.linkage = shotCanvas.toDataURL('image/png');
    return shots;
  };

  const run = async () => {
    try {
      const shots = await capture();
      const data = await analysisClient.report(scheme, shots);
      store.setReport(data);
      renderReport(inner, data, scheme.name);
    } catch (err) {
      clear(inner);
      inner.append(
        el('h1', { text: '校核报告' }),
        el('div', { class: 'report-card' }, el('div', { class: 'v bad', text: '生成失败' }), el('div', { class: 'k', text: String(err instanceof Error ? err.message : err) })),
      );
    }
  };
  void run();

  const unsub = store.subscribe(() => {
    // re-run when the scheme changes underneath the report page
    if (store.selected?.id !== scheme.id) {
      store.setPage('report');
    }
  });
  onPageCleanup(() => {
    unsub();
    shotChart.destroy();
  });
}

function nextFrame(): Promise<void> {
  return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
}

function renderReport(inner: HTMLElement, data: ReportData, schemeName: string) {
  clear(inner);
  inner.append(
    el('h1', { text: `雨刮刮刷区校核报告 · ${data.schemeName}` }),
    el('div', { class: 'subtitle' }, `${data.vehicle} · ${data.mechanism} · 生成于 ${nowLabel(data.generatedAt)}`),
  );

  // summary
  const grid = el('div', { class: 'summary-grid' });
  const sum = data.summary;
  grid.append(
    el('div', { class: 'report-card' }, el('div', { class: 'k', text: '校核项' }), el('div', { class: 'v', text: String(sum.total) })),
    el('div', { class: 'report-card' }, el('div', { class: 'k', text: '不合格' }), el('div', { class: `v ${sum.failed ? 'bad' : 'ok'}`, text: String(sum.failed) })),
    el('div', { class: 'report-card' }, el('div', { class: 'k', text: '警告' }), el('div', { class: `v ${sum.warnings ? 'warn' : ''}`, text: String(sum.warnings) })),
    el('div', { class: 'report-card' }, el('div', { class: 'k', text: '合格' }), el('div', { class: 'v ok', text: String(sum.passed) })),
  );
  inner.append(grid);

  // verdict banner
  const verdict = sum.failed === 0;
  inner.append(
    el(
      'div',
      {
        class: 'report-card',
        style: {
          marginTop: '10px',
          borderColor: verdict ? '#1d4d44' : '#5c2330',
          background: verdict ? 'rgba(11,31,28,0.6)' : 'rgba(38,13,19,0.6)',
        },
      },
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
        el('span', { style: { fontSize: '20px' }, text: verdict ? '✔' : '✘' }),
        el('div', {}, el('div', { style: { fontWeight: '600' }, text: verdict ? '全部合格' : `${sum.failed} 项不合格` }), el('div', { class: 'k', text: verdict ? '所有校核项满足要求' : '以下项目未满足法规或设计限制,需整改' })),
      ),
    ),
  );

  // zone table
  inner.append(el('h2', { text: '视野区覆盖率' }));
  inner.append(zonesTable(data));

  // benchmark
  if (data.benchmark) {
    inner.append(
      el('h2', { text: '精度基准' }),
      el(
        'div',
        { class: 'report-card' },
        el('div', { class: 'kv' },
          el('span', { class: 'k', text: '基准工况' }), el('span', { class: 'v', text: data.benchmark.caseName }),
          el('span', { class: 'k', text: '解析解' }), el('span', { class: 'v', text: pct(data.benchmark.analytic, 4) }),
          el('span', { class: 'k', text: '本系统计算' }), el('span', { class: 'v', text: pct(data.benchmark.computed, 4) }),
          el('span', { class: 'k', text: '误差' }), el('span', { class: 'v', text: `${data.benchmark.errorPct.toFixed(4)} pp` }),
        ),
      ),
    );
  }

  // failing items first
  const failing = data.items.filter((i) => !i.pass && i.severity === 'fail');
  const warnings = data.items.filter((i) => i.severity === 'warn');
  if (failing.length || warnings.length) {
    inner.append(el('h2', { text: '不合格 / 警告项' }));
    const list = el('div', { class: 'check-list' });
    for (const item of [...failing, ...warnings]) list.append(checkRow(item, data));
    inner.append(el('div', { class: 'report-card', style: { padding: '6px' } }, list));
  }

  // all items by section
  inner.append(el('h2', { text: '全部校核项' }));
  const sections: Array<ReportData['items'][number]['section']> = ['视野区', '连杆机构', '刮刷', '布置'];
  for (const sec of sections) {
    const items = data.items.filter((i) => i.section === sec);
    if (!items.length) continue;
    const table = el('table', { class: 'table' });
    const thead = el('thead');
    thead.append(el('tr', {}, el('th', { text: '' }), el('th', { text: '校核项' }), el('th', { class: 'num', text: '实测' }), el('th', { class: 'num', text: '限值' }), el('th', { text: '说明' })));
    const tbody = el('tbody');
    for (const it of items) {
      tbody.append(
        el('tr', {},
          el('td', { class: `ico ${severityClass(it.severity)}`, style: { color: `var(--${severityClass(it.severity) === 'ok' ? 'ok' : severityClass(it.severity) === 'bad' ? 'bad' : 'warn'})` }, text: severityIcon(it.severity) }),
          el('td', { text: it.label }),
          el('td', { class: 'num', text: it.value }),
          el('td', { class: 'num', text: it.limit }),
          el('td', { class: 'muted', text: it.detail }),
        ),
      );
    }
    table.append(thead, tbody);
    inner.append(el('h3', { style: { color: 'var(--fg-dim)', margin: '12px 0 4px', fontSize: '12px' }, text: sec }), el('div', { class: 'report-card', style: { padding: '0' } }, table));
  }

  // screenshots
  inner.append(el('h2', { text: '截图' }));
  const shots = el('div', { class: 'shot-grid' });
  if (data.shots.coverage) shots.append(el('div', { class: 'shot' }, el('img', { src: data.shots.coverage, alt: '覆盖率' }), el('div', { class: 'cap', text: '刮刷区覆盖率热力图 (玻璃展开图)' })));
  if (data.shots.linkage) shots.append(el('div', { class: 'shot' }, el('img', { src: data.shots.linkage, alt: '连杆' }), el('div', { class: 'cap', text: '连杆布置与视野区' })));
  if (data.shots.rain) shots.append(el('div', { class: 'shot' }, el('img', { src: data.shots.rain, alt: '雨水' }), el('div', { class: 'cap', text: '雨水 / 眩光效果' })));
  inner.append(shots);

  // export actions
  const actions = el(
    'div',
    { style: { display: 'flex', gap: '8px', marginTop: '24px', flexWrap: 'wrap' } },
    el('button', { class: 'primary', text: '导出 HTML 报告', onclick: () => exportHtml(data) }),
    el('button', { text: '导出 CSV', onclick: () => exportCsv(data) }),
    el('button', { text: '导出 JSON', onclick: () => download(`${data.schemeName}-report.json`, JSON.stringify(data, null, 2), 'application/json') }),
    el('button', { text: '重新生成', onclick: () => store.setPage('report') }),
  );
  inner.append(actions);
  inner.append(el('div', { class: 'muted', style: { marginTop: '10px', fontSize: '11px' }, text: `方案:${schemeName} · 报告生成器 v1.0 · 计算引擎基于 GB 11562 / GB 11555 / GB 11565 / FMVSS 104` }));
}

function zonesTable(data: ReportData): HTMLElement {
  const table = el('table', { class: 'table' });
  const thead = el('thead');
  thead.append(el('tr', {}, el('th', { text: '区域' }), el('th', { class: 'num', text: '区域面积' }), el('th', { class: 'num', text: '刮到面积' }), el('th', { class: 'num', text: '覆盖率' }), el('th', { class: 'num', text: '要求' }), el('th', { text: '结论' })));
  const tbody = el('tbody');
  for (const z of data.zones) {
    tbody.append(
      el('tr', {},
        el('td', { text: `${z.id} 区` }),
        el('td', { class: 'num', text: `${z.areaM2.toFixed(4)} m²` }),
        el('td', { class: 'num', text: `${z.wipedM2.toFixed(4)} m²` }),
        el('td', { class: 'num', text: pct(z.percent, 2) }),
        el('td', { class: 'num', text: `≥ ${z.requiredPercent} %` }),
        el('td', {}, el('span', { class: `badge ${z.pass ? 'ok' : 'bad'}`, text: z.pass ? '合格' : '不合格' })),
      ),
    );
  }
  table.append(thead, tbody);
  return el('div', { class: 'report-card', style: { padding: '0' } }, table);
}

function checkRow(item: ReportData['items'][number], data: ReportData): HTMLElement {
  const cls = severityClass(item.severity);
  return el(
    'div',
    { class: 'check-item' },
    el('div', { class: `ico ${cls}`, text: severityIcon(item.severity) }),
    el(
      'div',
      { class: 'txt' },
      el('div', { class: 't' }, el('span', { class: 'n', text: `${item.section} · ${item.label}` }), el('span', { class: 'val', text: item.value })),
      el('div', { class: 'd', text: item.detail }),
    ),
    item.shotKey && data.shots[item.shotKey] ? el('img', { src: data.shots[item.shotKey], style: { width: '80px', borderRadius: '4px', border: '1px solid var(--line)' } }) : null,
  );
}

export function exportHtml(data: ReportData) {
  const rows = data.items
    .map(
      (i) =>
        `<tr class="${!i.pass ? 'bad' : ''}"><td>${i.section}</td><td>${escapeHtml(i.label)}</td><td class="n">${escapeHtml(i.value)}</td><td class="n">${escapeHtml(i.limit)}</td><td>${i.pass ? '合格' : i.severity === 'warn' ? '警告' : '不合格'}</td><td>${escapeHtml(i.detail)}</td></tr>`,
    )
    .join('');
  const zones = data.zones
    .map((z) => `<tr class="${z.pass ? '' : 'bad'}"><td>${z.id} 区</td><td class="n">${z.areaM2.toFixed(4)} m²</td><td class="n">${z.wipedM2.toFixed(4)} m²</td><td class="n">${z.percent.toFixed(2)} %</td><td class="n">≥ ${z.requiredPercent} %</td><td>${z.pass ? '合格' : '不合格'}</td></tr>`)
    .join('');
  const shots = Object.entries(data.shots)
    .map(([k, v]) => `<div class="shot"><img src="${v}" alt="${k}"/><div class="cap">${{ coverage: '刮刷覆盖率热力图', linkage: '连杆布置与视野区', rain: '雨水 / 眩光效果' }[k] ?? k}</div></div>`)
    .join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>雨刮刮刷区校核报告 - ${escapeHtml(data.schemeName)}</title>
<style>
body{font:14px/1.6 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;max-width:1080px;margin:32px auto;padding:0 20px;color:#1a2433;background:#fff}
h1{font-size:22px;margin-bottom:2px}h2{font-size:14px;letter-spacing:.08em;text-transform:uppercase;color:#6b7c96;margin:26px 0 8px;border-bottom:1px solid #e3e9f2;padding-bottom:4px}
.sub{color:#6b7c96;margin-bottom:20px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.card{border:1px solid #e3e9f2;border-radius:8px;padding:10px 14px}
.card .k{font-size:12px;color:#6b7c96}.card .v{font-size:22px;font-weight:600}
.bad-v{color:#c0344a}.ok-v{color:#1d8f78}
table{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0}
th,td{border:1px solid #e3e9f2;padding:6px 9px;text-align:left;vertical-align:top}
th{background:#f5f8fc;color:#4a5b73;font-weight:600}
td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
tr.bad td{background:#fff2f4}
.shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}
.shot{border:1px solid #e3e9f2;border-radius:8px;overflow:hidden}.shot img{width:100%;display:block}.shot .cap{font-size:12px;color:#6b7c96;padding:6px 10px}
.verdict{padding:12px 16px;border-radius:8px;margin:12px 0;font-weight:600}
.verdict.ok{background:#edf9f5;color:#1d8f78;border:1px solid #bfe8dd}
.verdict.bad{background:#fff2f4;color:#c0344a;border:1px solid #f5c6cf}
@media print{body{margin:0}h2{break-after:avoid}.shot{break-inside:avoid}}
</style></head><body>
<h1>雨刮刮刷区校核报告 · ${escapeHtml(data.schemeName)}</h1>
<div class="sub">${escapeHtml(data.vehicle)} · ${escapeHtml(data.mechanism)} · 生成于 ${nowLabel(data.generatedAt)}</div>
<div class="cards">
<div class="card"><div class="k">校核项</div><div class="v">${data.summary.total}</div></div>
<div class="card"><div class="k">不合格</div><div class="v ${data.summary.failed ? 'bad-v' : 'ok-v'}">${data.summary.failed}</div></div>
<div class="card"><div class="k">警告</div><div class="v">${data.summary.warnings}</div></div>
<div class="card"><div class="k">合格</div><div class="v ok-v">${data.summary.passed}</div></div>
</div>
<div class="verdict ${data.summary.failed ? 'bad' : 'ok'}">${data.summary.failed ? `✘ ${data.summary.failed} 项不合格,需整改` : '✔ 全部校核项合格'}</div>
<h2>视野区覆盖率</h2>
<table><thead><tr><th>区域</th><th>区域面积</th><th>刮到面积</th><th>覆盖率</th><th>要求</th><th>结论</th></tr></thead><tbody>${zones}</tbody></table>
<h2>全部校核项</h2>
<table><thead><tr><th>类别</th><th>校核项</th><th>实测</th><th>限值</th><th>结论</th><th>说明</th></tr></thead><tbody>${rows}</tbody></table>
<h2>截图</h2>
<div class="shots">${shots}</div>
<p style="color:#98a6ba;font-size:12px;margin-top:32px">计算引擎基于 GB 11562 / GB 11555 / GB 11565 / FMVSS 104 · 报告生成器 v1.0</p>
</body></html>`;
  download(`${data.schemeName}-校核报告.html`, html, 'text/html');
  toast('HTML 报告已导出');
}

function exportCsv(data: ReportData) {
  const head = ['类别', '校核项', '实测', '限值', '结论', '说明'];
  const lines = [head.join(',')];
  for (const it of data.items) {
    lines.push([it.section, it.label, it.value, it.limit, it.pass ? '合格' : it.severity === 'warn' ? '警告' : '不合格', it.detail].map(csvCell).join(','));
  }
  lines.push('');
  lines.push('区域,区域面积(m2),刮到面积(m2),覆盖率(%),要求(%),结论');
  for (const z of data.zones) lines.push([`${z.id}区`, z.areaM2.toFixed(4), z.wipedM2.toFixed(4), z.percent.toFixed(3), String(z.requiredPercent), z.pass ? '合格' : '不合格'].join(','));
  download(`${data.schemeName}-校核数据.csv`, '﻿' + lines.join('\n'), 'text/csv;charset=utf-8');
  toast('CSV 已导出');
}

function csvCell(s: string): string {
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

