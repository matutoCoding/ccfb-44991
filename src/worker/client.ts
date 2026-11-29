/**
 * Worker client: request/response bookkeeping, progress callbacks and
 * cancellation. The worker is created lazily and reused.
 */
import type { CompareResult, CoverageResult, LinkageResult, ReportData, WiperScheme } from '../core/types';
import type { CheckItem } from '../core/types';

export interface AnalyzePayload {
  schemeId: string;
  linkage: LinkageResult;
  coverage: CoverageResult;
  checks: CheckItem[];
}

export interface ComparePayload {
  compare: CompareResult;
  base: CoverageResult;
  other: CoverageResult;
}

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  onProgress?: (stage: string, fraction: number) => void;
};

export class AnalysisClient {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;

  private ensure(): Worker {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as
        | { type: 'progress'; id: number; stage: string; fraction: number }
        | { type: 'result'; id: number; kind: string; payload: unknown }
        | { type: 'error'; id: number; message: string };
      const p = this.pending.get(msg.id);
      if (!p) return;
      if (msg.type === 'progress') {
        p.onProgress?.(msg.stage, msg.fraction);
      } else if (msg.type === 'result') {
        this.pending.delete(msg.id);
        p.resolve(msg.payload);
      } else {
        this.pending.delete(msg.id);
        p.reject(new Error(msg.message));
      }
    };
    this.worker.onerror = (ev) => {
      for (const [, p] of this.pending) p.reject(new Error(ev.message || 'worker error'));
      this.pending.clear();
    };
    return this.worker;
  }

  private request<T>(msg: Record<string, unknown>, onProgress?: (stage: string, fraction: number) => void): { id: number; promise: Promise<T> } {
    const w = this.ensure();
    const id = this.nextId++;
    const promise = new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
    });
    w.postMessage({ ...msg, id });
    return { id, promise };
  }

  analyze(scheme: WiperScheme, onProgress?: (stage: string, fraction: number) => void): Promise<AnalyzePayload> {
    return this.request<AnalyzePayload>({ type: 'analyze', scheme }, onProgress).promise;
  }

  report(scheme: WiperScheme, shots: Record<string, string>, onProgress?: (stage: string, fraction: number) => void): Promise<ReportData> {
    return this.request<ReportData>({ type: 'report', scheme, shots }, onProgress).promise;
  }

  compare(base: WiperScheme, other: WiperScheme, onProgress?: (stage: string, fraction: number) => void): Promise<ComparePayload> {
    return this.request<ComparePayload>({ type: 'compare', base, other }, onProgress).promise;
  }

  cancel(id: number) {
    this.worker?.postMessage({ type: 'cancel', id });
    this.pending.delete(id);
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}

export const analysisClient = new AnalysisClient();
