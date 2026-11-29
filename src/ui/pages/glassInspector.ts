/**
 * 玻璃 / 视野区 inspector — shared by the field page. Lets the user:
 *  - swap the glass model (analytic cylinder / lofted section curves / STL);
 *  - edit the vehicle R point, seat-back angle, seat travel and width;
 *  - edit the A/B/C plane angles and the coverage thresholds;
 *  - choose the eye percentile.
 */
import { store } from '../state';
import { el, clear, slider, toast } from '../dom';
import { parseStl, normaliseStl, parseSectionText, resampleSection } from '../../core/io/glass';
import { defaultField } from '../../core/standards';
import type { GlassSection, ZoneAngles } from '../../core/types';

export function renderGlassInspector(host: HTMLElement) {
  clear(host);
  if (!host.dataset.importHooked) {
    host.dataset.importHooked = '1';
    window.addEventListener('glass-imported', () => renderGlassInspector(host));
  }
  const s = store.selected;
  if (!s) return;

  host.append(el('h3', { text: '玻璃模型' }));
  const glassSeg = el('div', { class: 'seg', style: { marginBottom: '8px' } });
  const kinds: Array<{ id: 'cylinder' | 'loft' | 'stl'; label: string }> = [
    { id: 'cylinder', label: '柱面' },
    { id: 'loft', label: '截面放样' },
    { id: 'stl', label: 'STL' },
  ];
  for (const k of kinds) {
    glassSeg.append(
      el('button', {
        class: s.glass.kind === k.id ? 'active' : '',
        text: k.label,
        onclick: () => switchGlass(k.id),
      }),
    );
  }
  host.append(glassSeg);

  if (s.glass.kind === 'cylinder') {
    host.append(
      slider({
        label: '曲率半径 (0 = 平面)',
        value: s.glass.radius ?? 0,
        min: 0,
        max: 20,
        step: 0.1,
        unit: 'm',
        digits: 1,
        onInput: (v) =>
          store.update((sc) => {
            if (sc.glass.kind === 'cylinder') sc.glass.radius = v < 0.5 ? null : v;
          }),
      }),
      slider({
        label: '后倾角',
        value: s.glass.rakeDeg,
        min: 0,
        max: 70,
        step: 0.5,
        unit: '°',
        digits: 1,
        onInput: (v) =>
          store.update((sc) => {
            if (sc.glass.kind === 'cylinder') sc.glass.rakeDeg = v;
          }),
      }),
      slider({
        label: '玻璃高度',
        value: s.glass.height,
        min: 0.3,
        max: 1.8,
        step: 0.01,
        unit: 'm',
        digits: 2,
        onInput: (v) =>
          store.update((sc) => {
            if (sc.glass.kind === 'cylinder') sc.glass.height = v;
          }),
      }),
      slider({
        label: '玻璃宽度',
        value: s.glass.width,
        min: 0.8,
        max: 2.8,
        step: 0.01,
        unit: 'm',
        digits: 2,
        onInput: (v) =>
          store.update((sc) => {
            if (sc.glass.kind === 'cylinder') sc.glass.width = v;
          }),
      }),
      slider({
        label: '下沿 X 位置',
        value: s.glass.midX,
        min: 0.3,
        max: 2.2,
        step: 0.01,
        unit: 'm',
        digits: 2,
        onInput: (v) =>
          store.update((sc) => {
            if (sc.glass.kind === 'cylinder') sc.glass.midX = v;
          }),
      }),
      slider({
        label: '下沿高度 Z',
        value: s.glass.midZ,
        min: 0.4,
        max: 1.8,
        step: 0.01,
        unit: 'm',
        digits: 2,
        onInput: (v) =>
          store.update((sc) => {
            if (sc.glass.kind === 'cylinder') sc.glass.midZ = v;
          }),
      }),
    );
  }
  // import buttons are always available: importing switches the model kind
  host.append(
    el(
      'div',
      { style: { display: 'flex', gap: '6px', marginTop: s.glass.kind === 'cylinder' ? '4px' : '6px' } },
      el('button', { text: '导入 STL', onclick: () => importStl() }),
      el('button', { text: '导入截面曲线', onclick: () => importSections() }),
    ),
  );
  if (s.glass.kind !== 'cylinder') {
    host.append(
      el('div', { class: 'field muted', style: { fontSize: '11px' }, text:
        s.glass.kind === 'stl'
          ? `STL 面片 ${(s.glass.positions.length / 9).toFixed(0)} 个。导入后自动展开为玻面图。`
          : `截面放样:${s.glass.sections.length} 条截面曲线。` }),
    );
  }

  host.append(el('h3', { text: '车辆基准' }));
  host.append(
    slider({
      label: 'R 点 X',
      value: s.vehicle.rPoint.x,
      min: -1.5,
      max: 3,
      step: 0.01,
      unit: 'm',
      digits: 2,
      onInput: (v) => store.update((sc) => { sc.vehicle.rPoint.x = v; }),
    }),
    slider({
      label: 'R 点 Y (驾驶员侧)',
      value: s.vehicle.rPoint.y,
      min: -1.2,
      max: 1.2,
      step: 0.01,
      unit: 'm',
      digits: 2,
      onInput: (v) => store.update((sc) => { sc.vehicle.rPoint.y = v; }),
    }),
    slider({
      label: 'R 点高度 Z',
      value: s.vehicle.rPoint.z,
      min: 0.3,
      max: 2,
      step: 0.01,
      unit: 'm',
      digits: 2,
      onInput: (v) => store.update((sc) => { sc.vehicle.rPoint.z = v; }),
    }),
    slider({
      label: '设计靠背角',
      value: s.vehicle.seatBackDeg,
      min: 5,
      max: 40,
      step: 1,
      unit: '°',
      digits: 0,
      onInput: (v) => store.update((sc) => { sc.vehicle.seatBackDeg = v; }),
    }),
    slider({
      label: '座椅水平调节范围',
      value: s.vehicle.seatRangeMM,
      min: 0,
      max: 240,
      step: 1,
      unit: 'mm',
      digits: 0,
      onInput: (v) => store.update((sc) => { sc.vehicle.seatRangeMM = v; }),
    }),
    slider({
      label: '车宽',
      value: s.vehicle.overallWidthMM,
      min: 1400,
      max: 2700,
      step: 10,
      unit: 'mm',
      digits: 0,
      onInput: (v) => store.update((sc) => { sc.vehicle.overallWidthMM = v; }),
    }),
  );

  host.append(el('h3', { text: '视野区预设 / 阈值' }));
  const presetSeg = el('div', { class: 'seg', style: { marginBottom: '8px' } });
  for (const p of [
    { id: 'gb11555' as const, label: 'GB 11555' },
    { id: 'fmvss104' as const, label: 'FMVSS 104' },
  ]) {
    presetSeg.append(
      el('button', {
        class: s.field.preset === p.id ? 'active' : '',
        text: p.label,
        onclick: () => {
          store.update((sc) => {
            sc.field = defaultField(p.id);
          });
          renderGlassInspector(host);
        },
      }),
    );
  }
  host.append(presetSeg);

  for (const id of ['A', 'B', 'C'] as const) {
    host.append(zoneEditor(s.field.zones[id], id, () => renderGlassInspector(host)));
  }
  host.append(
    slider({ label: 'A 区最低覆盖率', value: s.field.thresholds.A, min: 50, max: 100, step: 1, unit: '%', digits: 0, onInput: (v) => store.update((sc) => { sc.field.thresholds.A = v; }, { save: false }) }),
    slider({ label: 'B 区最低覆盖率', value: s.field.thresholds.B, min: 50, max: 100, step: 1, unit: '%', digits: 0, onInput: (v) => store.update((sc) => { sc.field.thresholds.B = v; }, { save: false }) }),
  );
}

function zoneEditor(z: ZoneAngles, id: 'A' | 'B' | 'C', refresh: () => void): HTMLElement {
  const wrap = el('div', { class: 'slider-group' });
  const head = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
    el('span', { class: 'title', style: { margin: '0' }, text: `${id} 区` }),
    (() => {
      const cb = el('input', { type: 'checkbox' }) as HTMLInputElement;
      cb.checked = z.enabled;
      cb.addEventListener('change', () => {
        store.update((sc) => {
          const target = id === 'A' ? sc.field.zones.A : id === 'B' ? sc.field.zones.B : sc.field.zones.C;
          target.enabled = cb.checked;
        });
        refresh();
      });
      return cb;
    })(),
  );
  wrap.append(head);
  if (z.enabled) {
    const sub = (label: string, key: 'leftDeg' | 'rightDeg' | 'upDeg' | 'downDeg', min: number, max: number) =>
      slider({
        label,
        value: z[key],
        min,
        max,
        step: 0.5,
        unit: '°',
        digits: 1,
        onInput: (v) =>
          store.update((sc) => {
            const target = id === 'A' ? sc.field.zones.A : id === 'B' ? sc.field.zones.B : sc.field.zones.C;
            target[key] = v;
          }, { save: false }),
      });
    wrap.append(sub('左', 'leftDeg', 0, 90), sub('右', 'rightDeg', 0, 90), sub('上仰', 'upDeg', 0, 30), sub('下俯', 'downDeg', 0, 30));
    if (z.mirrorRight) wrap.append(el('div', { class: 'hint muted', style: { fontSize: '10.5px' }, text: '右边界按车辆中心面镜像(GB 11555 B 区)' }));
  }
  return wrap;
}

function switchGlass(kind: 'cylinder' | 'loft' | 'stl') {
  const s = store.selected;
  if (!s) return;
  if (kind === s.glass.kind) return;
  if (kind === 'cylinder') {
    store.update((sc) => {
      sc.glass = { kind: 'cylinder', radius: 6.5, rakeDeg: 30, midX: 0.95, midZ: 1.0, height: 0.78, width: 1.52, yOffset: 0, thicknessMM: 4.8 };
    });
  } else if (kind === 'loft') {
    // build a loft from the current cylinder by sampling three sections
    store.update((sc) => {
      const base = sc.glass as Extract<typeof sc.glass, { kind: 'cylinder' }>;
      const radius = base.radius ?? 6.5;
      const rake = (base.rakeDeg * Math.PI) / 180;
      const sections: GlassSection[] = [];
      for (const f of [-0.5, 0, 0.5]) {
        const y = f * base.width;
        const pts: Array<{ x: number; z: number }> = [];
        for (let i = 0; i <= 12; i++) {
          const sx = (i / 12) * base.height;
          // bulge the section laterally by a small crown so the loft is 3-D
          const crown = 0.02 * (1 - f * f) * Math.sin((i / 12) * Math.PI);
          const a = sx / radius;
          const px = base.midX + Math.sin(rake) * sx * 0 + radius * Math.sin(a) * Math.cos(rake) + crown;
          const pz = base.midZ + radius * (1 - Math.cos(a)) * Math.cos(rake) + sx * Math.cos(rake);
          pts.push({ x: px, z: pz });
        }
        sections.push({ y, points: pts });
      }
      sc.glass = { kind: 'loft', sections, thicknessMM: base.thicknessMM };
    });
    toast('已由柱面生成截面放样');
  }
}

function importStl() {
  const input = el('input', { type: 'file', accept: '.stl,model/stl' }) as HTMLInputElement;
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseStl(buf);
      if (!parsed.triangles) throw new Error('未找到三角面片');
      // Heuristic: if the model is huge, assume millimetres.
      const span = parsed.bbox.max[0] - parsed.bbox.min[0];
      const scale = span > 50 ? 0.001 : 1;
      const pos = normaliseStl(parsed, { scale, recentreXZ: true });
      store.update((sc) => {
        sc.glass = { kind: 'stl', positions: Array.from(pos), thicknessMM: 5 };
      });
      toast(`已导入 STL:${parsed.triangles} 面片(${parsed.isBinary ? '二进制' : 'ASCII'},比例 ×${scale})`);
      window.dispatchEvent(new CustomEvent('glass-imported'));
    } catch (err) {
      toast(`STL 导入失败:${err instanceof Error ? err.message : err}`, 'bad');
    }
  });
  input.click();
}

function importSections() {
  const text = window.prompt(
    '粘贴截面曲线文本 (每条截面以 S <y> 开头,随后每行 "x z";单位 m):\n\nS 0.0\n0.90 0.85\n0.92 1.10\n0.88 1.35\nS 0.6\n0.95 0.85\n0.97 1.10\n0.93 1.35\nS -0.6\n0.86 0.85\n0.88 1.10\n0.84 1.35',
  );
  if (!text) return;
  try {
    const secs = parseSectionText(text);
    if (secs.length < 2) throw new Error('至少需要两条截面曲线');
    const sections: GlassSection[] = secs.map((s) => ({ y: s.y, points: resampleSection(s, 24) }));
    store.update((sc) => {
      sc.glass = { kind: 'loft', sections, thicknessMM: 5 };
    });
    toast(`已导入 ${sections.length} 条截面曲线`);
    window.dispatchEvent(new CustomEvent('glass-imported'));
  } catch (err) {
    toast(`截面导入失败:${err instanceof Error ? err.message : err}`, 'bad');
  }
}

