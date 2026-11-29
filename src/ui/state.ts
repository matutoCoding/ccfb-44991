/**
 * App state: the current scheme list, the selection, the latest analysis, and a
 * small pub/sub so pages can re-render when any of it changes.
 */
import type { CheckItem, CoverageResult, LinkageResult, ReportData, WiperScheme } from '../core/types';
import { listSchemes, putScheme, deleteScheme as dbDelete, duplicateScheme as dbDuplicate, seedIfEmpty } from '../core/storage';
import { demoSchemes } from '../core/demos';
import { analysisClient, type AnalyzePayload } from '../worker/client';

export type PageId = 'schemes' | 'linkage' | 'sweep' | 'field' | 'rain' | 'report';

export interface AnalysisState {
  schemeId: string;
  linkage: LinkageResult;
  coverage: CoverageResult;
  checks: CheckItem[];
  status: 'idle' | 'running' | 'done' | 'error';
  error?: string;
  progress: number;
  stage: string;
  ms: number;
}

type Listener = () => void;

class Store {
  schemes: WiperScheme[] = [];
  selectedId: string | null = null;
  page: PageId = 'schemes';
  analysis: AnalysisState | null = null;
  report: ReportData | null = null;
  compareWith: string | null = null;
  /** rain / display settings shared across pages */
  display = {
    rain: 0.55,
    film: 0.35,
    residual: 0.4,
    headlight: 0.35,
    night: 0,
    speed: 'low' as 'low' | 'high',
    running: true,
  };
  private listeners = new Set<Listener>();
  private analyzeTimer = 0;
  private analyzeSeq = 0;

  async init() {
    await seedIfEmpty(demoSchemes());
    this.schemes = await listSchemes();
    if (!this.selectedId && this.schemes.length) this.selectedId = this.schemes[0].id;
    this.emit();
    if (this.selectedId) await this.analyze(this.selectedId);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  get selected(): WiperScheme | null {
    return this.schemes.find((s) => s.id === this.selectedId) ?? null;
  }

  setPage(page: PageId) {
    this.page = page;
    this.emit();
  }

  select(id: string, analyze = true) {
    this.selectedId = id;
    this.report = null;
    this.emit();
    if (analyze) void this.analyze(id);
  }

  /** Schedule a re-analysis (coalesced while the user drags a slider). */
  scheduleAnalyze(delay = 90) {
    window.clearTimeout(this.analyzeTimer);
    this.analyzeTimer = window.setTimeout(() => {
      if (this.selectedId) void this.analyze(this.selectedId);
    }, delay);
  }

  async analyze(id: string) {
    const scheme = this.schemes.find((s) => s.id === id);
    if (!scheme) return;
    const seq = ++this.analyzeSeq;
    this.analysis = {
      schemeId: id,
      linkage: this.analysis?.linkage ?? ({} as LinkageResult),
      coverage: this.analysis?.coverage ?? ({} as CoverageResult),
      checks: this.analysis?.checks ?? [],
      status: 'running',
      progress: 0,
      stage: '排队',
      ms: 0,
    };
    this.emit();
    const t0 = performance.now();
    try {
      const payload = await analysisClient.analyze(scheme, (stage, fraction) => {
        if (seq !== this.analyzeSeq) return;
        if (this.analysis) {
          this.analysis.progress = fraction;
          this.analysis.stage = stage;
          this.emit();
        }
      });
      if (seq !== this.analyzeSeq) return;
      const p = payload as AnalyzePayload;
      this.analysis = {
        schemeId: id,
        linkage: p.linkage,
        coverage: p.coverage,
        checks: p.checks,
        status: 'done',
        progress: 1,
        stage: '完成',
        ms: performance.now() - t0,
      };
    } catch (err) {
      if (seq !== this.analyzeSeq) return;
      this.analysis = {
        schemeId: id,
        linkage: {} as LinkageResult,
        coverage: {} as CoverageResult,
        checks: [],
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
        progress: 0,
        stage: '错误',
        ms: 0,
      };
    }
    this.emit();
  }

  /** Mutate the selected scheme, persist it and trigger re-analysis. */
  update(mutator: (s: WiperScheme) => void, opts: { analyze?: boolean; save?: boolean } = {}) {
    const s = this.selected;
    if (!s) return;
    mutator(s);
    s.updatedAt = Date.now();
    this.schemes = [...this.schemes];
    this.emit();
    if (opts.save !== false) void putScheme(structuredClone(s));
    if (opts.analyze !== false) this.scheduleAnalyze();
  }

  async addScheme(scheme: WiperScheme) {
    await putScheme(scheme);
    this.schemes = await listSchemes();
    this.selectedId = scheme.id;
    this.emit();
    await this.analyze(scheme.id);
  }

  async duplicate(id: string): Promise<WiperScheme | undefined> {
    const src = this.schemes.find((s) => s.id === id);
    if (!src) return undefined;
    const newId = `scheme-${Date.now().toString(36)}`;
    const copy = await dbDuplicate(id, newId, `${src.name} 副本`);
    if (copy) {
      this.schemes = await listSchemes();
      this.selectedId = copy.id;
      this.emit();
      await this.analyze(copy.id);
    }
    return copy;
  }

  async remove(id: string) {
    await dbDelete(id);
    this.schemes = await listSchemes();
    if (this.selectedId === id) {
      this.selectedId = this.schemes[0]?.id ?? null;
      this.analysis = null;
      if (this.selectedId) await this.analyze(this.selectedId);
    }
    this.emit();
  }

  async saveCurrent() {
    const s = this.selected;
    if (s) await putScheme(structuredClone(s));
  }

  setDisplay(patch: Partial<Store['display']>) {
    this.display = { ...this.display, ...patch };
    this.emit();
  }

  setCompareWith(id: string | null) {
    this.compareWith = id;
    this.emit();
  }

  setReport(r: ReportData | null) {
    this.report = r;
    this.emit();
  }
}

export const store = new Store();
