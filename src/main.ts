/**
 * Application shell: top bar, navigation and page routing.
 */
import './styles.css';
import { store, type PageId } from './ui/state';
import { el, clear, runPageCleanups } from './ui/dom';
import { renderSchemesPage } from './ui/pages/schemes';
import { renderLinkagePage } from './ui/pages/linkage';
import { renderSweepPage } from './ui/pages/sweep';
import { renderFieldPage } from './ui/pages/field';
import { renderRainPage } from './ui/pages/rain';
import { renderReportPage } from './ui/pages/report';

const PAGES: Array<{ id: PageId; label: string }> = [
  { id: 'schemes', label: '方案列表' },
  { id: 'linkage', label: '连杆设计' },
  { id: 'sweep', label: '刮刷运动' },
  { id: 'field', label: '视野区校核' },
  { id: 'rain', label: '雨水效果' },
  { id: 'report', label: '报告' },
];

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('#app not found');

const nav = el('div', { class: 'nav' });
const status = el('div', { class: 'status' });
const body = el('div', { class: 'body' });
const main = el('div', { class: 'main' });

let currentPage: PageId | null = null;
let currentSchemeId: string | null = null;

function renderNav() {
  clear(nav);
  for (const p of PAGES) {
    nav.append(
      el('button', {
        class: store.page === p.id ? 'active' : '',
        text: p.label,
        onclick: () => store.setPage(p.id),
      }),
    );
  }
}

function renderStatus() {
  clear(status);
  const a = store.analysis;
  const scheme = store.selected;
  if (a?.status === 'running') {
    status.append(el('span', { class: 'spin' }), el('span', { text: '计算中…' }));
    return;
  }
  if (a?.status === 'error') {
    status.append(el('span', { class: 'chip bad', text: '计算错误' }));
    return;
  }
  if (!a || !scheme) {
    status.append(el('span', { class: 'chip', text: '无方案' }));
    return;
  }
  const zoneChips = (a.coverage?.zones ?? []).map((z) =>
    el('span', { class: `chip ${z.pass ? 'ok' : 'bad'}`, text: `${z.id} ${z.percent.toFixed(1)}%` }),
  );
  const coll = a.linkage?.interference?.filter((r) => r.severity === 'collision').length ?? 0;
  const ends = a.linkage?.deadPointsCrankDeg?.length ?? 0;
  const jams = a.linkage?.assemblyLimitsCrankDeg?.length ?? 0;
  status.append(
    ...zoneChips,
    // stroke ends are normal for a crank-rocker: neutral, not a failure
    el('span', {
      class: `chip ${ends === 0 ? 'ok' : ''}`,
      title: '行程端点(曲柄摇杆在摇杆换向处的正常死点)',
      text: `行程端点 ${ends}`,
    }),
    el('span', {
      class: `chip ${jams === 0 ? 'ok' : 'bad'}`,
      title: '卡死点(机构无法通过)',
      text: `卡死 ${jams}`,
    }),
    el('span', {
      class: `chip ${coll === 0 ? 'ok' : 'bad'}`,
      text: `干涉 ${coll}`,
    }),
    el('span', { class: 'chip', text: `${a.ms.toFixed(0)} ms` }),
  );
}

function renderPage() {
  if (store.page === currentPage && store.selectedId === currentSchemeId) return;
  currentPage = store.page;
  currentSchemeId = store.selectedId;
  runPageCleanups();
  clear(main);
  const host = el('div', { class: 'page' });
  main.append(host);
  switch (store.page) {
    case 'schemes':
      host.className = 'page';
      renderSchemesPage(host);
      break;
    case 'linkage':
      renderLinkagePage(host);
      break;
    case 'sweep':
      renderSweepPage(host);
      break;
    case 'field':
      renderFieldPage(host);
      break;
    case 'rain':
      renderRainPage(host);
      break;
    case 'report':
      renderReportPage(host);
      break;
  }
}

// top bar
const topbar = el(
  'header',
  { class: 'topbar' },
  el('div', { class: 'brand' }, el('span', { class: 'dot' }), el('span', { text: '雨刮刮刷区校核' })),
  nav,
  el('span', { class: 'spacer' }),
  status,
);
body.append(main);
app.append(topbar, body);

store.subscribe(() => {
  renderNav();
  renderStatus();
  renderPage();
});

// boot
void store.init();
