/**
 * Mechanism checks: links, toggles, transmission angle, interference, stroke,
 * blade overlap and the wipe-rate requirements of GB 15085 / FMVSS 104.
 */
import { clamp, deg } from './math';
import type { CheckItem, LinkageResult, SpindleSpec, WiperScheme } from './types';
import { meanContactPressure, endPressureRatio } from './sweep';

function mk(
  id: string,
  label: string,
  value: number | null,
  unit: string,
  limit: number | null,
  pass: boolean,
  detail: string,
  severity?: CheckItem['severity'],
): CheckItem {
  return {
    id,
    label,
    value,
    unit,
    limit,
    pass,
    severity: severity ?? (pass ? 'pass' : 'fail'),
    detail,
  };
}

export function mechanismChecks(scheme: WiperScheme, link: LinkageResult): CheckItem[] {
  const items: CheckItem[] = [];
  const spindles = scheme.linkage.kind === 'fourbar' ? [scheme.linkage.spindle] : scheme.linkage.spindles;

  // 1. full rotation
  items.push(
    mk(
      'mech.fullRotation',
      '曲柄整周回转',
      link.fullRotation ? 1 : 0,
      '',
      1,
      link.fullRotation,
      link.fullRotation
        ? '曲柄可连续回转 360°,机构无装配死区'
        : '存在无法装配的曲柄角,机构无法整周回转(死点/卡滞)',
    ),
  );

  // 2. Grashof
  const g = link.grashofNumbers;
  items.push(
    mk(
      'mech.grashof',
      'Grashof 条件 (双曲柄/曲柄摇杆)',
      g.s + g.l,
      'm',
      g.p + g.q,
      g.satisfied,
      `s+l=${(g.s + g.l).toFixed(3)} m ${g.satisfied ? '≤' : '>'} p+q=${(g.p + g.q).toFixed(3)} m ` +
        `(s=${g.s.toFixed(3)}, l=${g.l.toFixed(3)})`,
    ),
  );

  // 3. dead points: stroke ends are normal for a crank-rocker; a jam is a
  // dead point where the lever cannot pass through (transmission angle → 0).
  const strokeEnds = link.deadPointsCrankDeg;
  const jams = link.assemblyLimitsCrankDeg;
  items.push(
    mk(
      'mech.deadPoints',
      '行程端点 (死点)',
      strokeEnds.length,
      '处',
      null,
      true,
      strokeEnds.length === 0
        ? '一圈回转内未检出死点'
        : `检出 ${strokeEnds.length} 处行程端点／死点:曲柄角 ${strokeEnds.map((a) => a.toFixed(1) + '°').join(', ')}(曲柄摇杆在摇杆换向处的正常死点)`,
      strokeEnds.length === 0 ? 'pass' : 'info',
    ),
  );
  items.push(
    mk(
      'mech.jam',
      '卡死点 (机构无法通过)',
      jams.length,
      '处',
      0,
      jams.length === 0,
      jams.length === 0
        ? '未检出卡死点'
        : `曲柄角 ${jams.map((a) => a.toFixed(1) + '°').join(', ')} 处传动角趋零、机构无法越过`,
      jams.length === 0 ? 'pass' : 'fail',
    ),
  );

  // 4. transmission angle
  const minTrans = link.minTransmissionDeg;
  const transLimit = scheme.calc.minTransmissionDeg;
  items.push(
    mk(
      'mech.transmission',
      '最小传动角',
      minTrans,
      '°',
      transLimit,
      minTrans >= transLimit,
      `最小传动角 ${minTrans.toFixed(2)}°(曲柄 ${link.minTransmissionCrankDeg.toFixed(1)}°),` +
        `要求 ≥ ${transLimit}°`,
      minTrans >= transLimit ? 'pass' : minTrans >= transLimit - 5 ? 'warn' : 'fail',
    ),
  );

  // 5. interference
  const collisions = link.interference.filter((r) => r.severity === 'collision' && !isBladeSweep(r));
  const nearMisses = link.interference.filter((r) => r.severity === 'near');
  const bladeSweep = link.interference.filter((r) => r.severity === 'blade');
  items.push(
    mk(
      'mech.interference',
      '杆件/附件干涉',
      collisions.length,
      '处',
      0,
      collisions.length === 0,
      collisions.length === 0
        ? `无硬干涉${nearMisses.length ? `,${nearMisses.length} 处间隙过小` : ''}`
        : collisions
            .slice(0, 4)
            .map((r) => `${r.parts.join('×')}@${r.crankDeg.toFixed(0)}°(${(r.clearance * 1000).toFixed(1)}mm)`)
            .join('; '),
    ),
  );
  if (bladeSweep.length) {
    items.push(
      mk(
        'mech.bladeSweep',
        '刮片扫掠干涉',
        bladeSweep.length,
        '处',
        0,
        false,
        bladeSweep
          .slice(0, 3)
          .map((r) => `${r.parts.join('×')}@${r.crankDeg.toFixed(0)}°`)
          .join('; '),
        'fail',
      ),
    );
  } else {
    items.push(mk('mech.bladeSweep', '刮片扫掠干涉', 0, '处', 0, true, '两刮片扫掠互不重叠'));
  }

  // 6. stroke (swing) angle
  spindles.forEach((_sp, i) => {
    const swing = link.swingDeg[i];
    const ok = swing > 20 && swing < 160;
    items.push(
      mk(
        `mech.swing.${i}`,
        `刮臂摆角 #${i + 1}`,
        swing,
        '°',
        null,
        ok,
        `摆角 ${swing.toFixed(1)}°(过大易造成端部抖动)`,
        ok ? 'pass' : 'warn',
      ),
    );
  });

  // 7. wipe frequency (GB 15085 §4.1.3 / FMVSS 104 S4.1.1)
  const hi = scheme.speed.highCyclesPerMin;
  const lo = scheme.speed.lowCyclesPerMin;
  const hiOk = hi >= 45;
  items.push(
    mk(
      'wipe.high',
      '高速档刮刷频率',
      hi,
      '次/min',
      45,
      hiOk,
      `高速 ${hi} 次/min,要求 ≥ 45 次/min`,
      hiOk ? 'pass' : 'fail',
    ),
  );
  const loOk = lo >= 10 && lo <= 55;
  items.push(
    mk(
      'wipe.low',
      '低速档刮刷频率',
      lo,
      '次/min',
      10,
      loOk,
      `低速 ${lo} 次/min,要求 10–55 次/min`,
      loOk ? 'pass' : 'fail',
    ),
  );
  const diff = hi - lo;
  items.push(
    mk(
      'wipe.diff',
      '高低速频率差',
      diff,
      '次/min',
      15,
      diff >= 15,
      `频率差 ${diff.toFixed(0)} 次/min,要求 ≥ 15`,
      diff >= 15 ? 'pass' : 'fail',
    ),
  );

  // 8. pressure / contact
  const pressures = meanContactPressure(scheme);
  spindles.forEach((sp, i) => {
    const ratio = endPressureRatio(sp.blade);
    const ok = ratio > 0.35;
    items.push(
      mk(
        `blade.pressureEnd.${i}`,
        `刮片端部压力比 #${i + 1}`,
        ratio,
        '',
        0.35,
        ok,
        `端部/中部压力比 ${(ratio * 100).toFixed(0)}%(过低易跳刷、刮不净)`,
        ok ? 'pass' : 'warn',
      ),
    );
    void pressures[i];
  });

  // 9. blade tangential speed at the tip (drives the flip jitter)
  spindles.forEach((sp, i) => {
    const speed = tipSpeed(scheme, sp, link, i);
    const ok = speed < 4.5;
    items.push(
      mk(
        `blade.tipSpeed.${i}`,
        `刮片端部线速度 #${i + 1}`,
        speed,
        'm/s',
        4.5,
        ok,
        `高速档端部线速度 ${speed.toFixed(2)} m/s(过高会加剧翻转抖动与保留条纹)`,
        ok ? 'pass' : 'warn',
      ),
    );
  });

  // 10. coverage of spindle (symmetry of stroke)
  spindles.forEach((_sp, i) => {
    const lo = link.leverMinDeg[i];
    const hi = link.leverMaxDeg[i];
    const ok = Number.isFinite(lo) && Number.isFinite(hi) && hi > lo;
    items.push(
      mk(
        `mech.span.${i}`,
        `摆杆有效转角 #${i + 1}`,
        hi - lo,
        '°',
        0,
        ok,
        `摆杆自 ${lo.toFixed(1)}° 到 ${hi.toFixed(1)}°`,
        ok ? 'pass' : 'fail',
      ),
    );
  });

  return items;
}

function isBladeSweep(r: { parts: [string, string] }): boolean {
  return r.parts.every((p) => p.startsWith('刮片'));
}

/** Blade tip tangential speed at the selected high speed, m/s. */
function tipSpeed(scheme: WiperScheme, sp: SpindleSpec, link: LinkageResult, i: number): number {
  const cpm = scheme.speed.highCyclesPerMin;
  const cycleSec = 60 / Math.max(1, cpm);
  const swingRad = (link.swingDeg[i] * Math.PI) / 180;
  // two strokes per cycle; mean angular speed over a stroke
  const omega = (2 * swingRad) / cycleSec;
  return omega * sp.blade.outerRadius;
}

/** Compact list of failing items for the status bar. */
export function failingItems(items: CheckItem[]): CheckItem[] {
  return items.filter((it) => !it.pass);
}

export { clamp, deg };
