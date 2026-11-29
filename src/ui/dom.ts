/** Tiny DOM helpers: element creation, formatting, toasts, modal. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Array<Node | string | null | undefined | false>
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = String(v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v as object);
    else if (k === 'text') e.textContent = String(v);
    else if (k === 'html') e.innerHTML = String(v);
    else if (k.startsWith('on') && typeof v === 'function') {
      e.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'value') (e as HTMLInputElement).value = String(v);
    else e.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    e.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return e;
}

export function clear(node: HTMLElement) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function fmt(x: number, digits = 2): string {
  if (!Number.isFinite(x)) return '—';
  return x.toFixed(digits);
}

export function fmtSigned(x: number, digits = 1): string {
  if (!Number.isFinite(x)) return '—';
  const s = x.toFixed(digits);
  return x >= 0 ? `+${s}` : s;
}

export function pct(x: number, digits = 1): string {
  return `${x.toFixed(digits)}%`;
}

export function mm(x: number, digits = 1): string {
  return `${(x * 1000).toFixed(digits)} mm`;
}

let toastTimer = 0;
export function toast(message: string, kind: 'ok' | 'bad' = 'ok') {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();
  const t = el('div', { class: `toast ${kind === 'bad' ? 'bad' : ''}`, text: message });
  document.body.append(t);
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.remove(), 2600);
}

export function severityIcon(sev: 'pass' | 'fail' | 'warn' | 'info'): string {
  switch (sev) {
    case 'pass':
      return '✔';
    case 'fail':
      return '✘';
    case 'warn':
      return '▲';
    default:
      return 'ℹ';
  }
}

export function severityClass(sev: 'pass' | 'fail' | 'warn' | 'info'): 'ok' | 'bad' | 'warn' | 'info' {
  switch (sev) {
    case 'pass':
      return 'ok';
    case 'fail':
      return 'bad';
    case 'warn':
      return 'warn';
    default:
      return 'info';
  }
}

export function download(filename: string, content: string, mime = 'text/plain') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadDataUrl(filename: string, dataUrl: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
}

export function nowLabel(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function relativeTime(ts: number): string {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} 天前`;
  return nowLabel(ts).slice(0, 10);
}

export function debounce<T extends (...args: never[]) => void>(fn: T, ms: number): T {
  let timer = 0;
  return ((...args: never[]) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), ms);
  }) as T;
}

/** A labelled range control with a live numeric readout. */
export function slider(opts: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  digits?: number;
  hint?: string;
  onInput: (v: number) => void;
}): HTMLElement {
  const digits = opts.digits ?? 2;
  const readout = el('span', { class: 'value', text: `${opts.value.toFixed(digits)}${opts.unit ? ' ' + opts.unit : ''}` });
  const input = el('input', {
    type: 'range',
    min: String(opts.min),
    max: String(opts.max),
    step: String(opts.step),
    value: String(opts.value),
  }) as HTMLInputElement;
  input.addEventListener('input', () => {
    const v = Number(input.value);
    readout.textContent = `${v.toFixed(digits)}${opts.unit ? ' ' + opts.unit : ''}`;
    opts.onInput(v);
  });
  const wrap = el(
    'div',
    { class: 'field' },
    el('div', { class: 'row' }, el('span', { class: 'label', text: opts.label }), readout),
    input,
    opts.hint ? el('div', { class: 'hint', text: opts.hint }) : null,
  );
  return wrap;
}

export function checkbox(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const input = el('input', { type: 'checkbox' }) as HTMLInputElement;
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  return el('label', {}, input, el('span', { text: label }));
}

export function segmented<T extends string>(items: Array<{ id: T; label: string }>, active: T, onPick: (id: T) => void): HTMLElement {
  const wrap = el('div', { class: 'seg' });
  for (const it of items) {
    const b = el('button', { class: it.id === active ? 'active' : '', text: it.label, onclick: () => onPick(it.id) });
    wrap.append(b);
  }
  return wrap;
}

/**
 * ResizeObserver wrapper that coalesces callbacks into one rAF per frame and
 * ignores zero-size boxes, so redraws cannot feed back into layout changes.
 */
export function observeResize(target: Element, cb: () => void): ResizeObserver {
  let pending = 0;
  const obs = new ResizeObserver((entries) => {
    const r = entries[0]?.contentRect;
    if (!r || r.width < 2 || r.height < 2) return;
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => cb());
  });
  obs.observe(target);
  return obs;
}

/* ------------------------------------------------------------------ */
/* Page lifecycle                                                      */
/* ------------------------------------------------------------------ */

type Cleanup = () => void;
let pageCleanups: Cleanup[] = [];

/** Register teardown for the current page; run on the next page switch. */
export function onPageCleanup(fn: Cleanup) {
  pageCleanups.push(fn);
}

/** Tear down every registered cleanup (called by the shell before routing). */
export function runPageCleanups() {
  const list = pageCleanups;
  pageCleanups = [];
  for (const fn of list) {
    try {
      fn();
    } catch {
      /* a failed cleanup must not block navigation */
    }
  }
}
