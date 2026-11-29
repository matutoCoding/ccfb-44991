/// <reference lib="webworker" />
/**
 * Analysis worker. All heavy computation (kinematics at 0.5° resolution,
 * coverage scan-line integration, interference sweep) runs here so the UI
 * stays responsive during slider drags.
 *
 * Message protocol:
 *   main → worker  { type: 'analyze', id, scheme }
 *                  { type: 'compare', id, base, other }
 *                  { type: 'cancel', id }
 *   worker → main  { type: 'progress', id, stage, fraction }
 *                  { type: 'result', id, payload }
 *                  { type: 'error', id, message }
 */
import type { WiperScheme } from '../core/types';
import { analyseLinkage } from '../core/kinematics';
import { createSurface } from '../core/glass';
import { computeCoverage } from '../core/coverage';
import { mechanismChecks } from '../core/checks';
import { coverageChecks } from '../core/analysis';
import { buildReport } from '../core/analysis';
import { compareSchemes } from '../core/analysis';

type InMessage =
  | { type: 'analyze'; id: number; scheme: WiperScheme; syStep?: number }
  | { type: 'report'; id: number; scheme: WiperScheme; shots: Record<string, string>; syStep?: number }
  | { type: 'compare'; id: number; base: WiperScheme; other: WiperScheme; syStep?: number }
  | { type: 'cancel'; id: number };

type OutMessage =
  | { type: 'progress'; id: number; stage: string; fraction: number }
  | { type: 'result'; id: number; kind: string; payload: unknown }
  | { type: 'error'; id: number; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let cancelled = new Set<number>();

function post(msg: OutMessage) {
  ctx.postMessage(msg);
}

function progress(id: number, stage: string, fraction: number) {
  post({ type: 'progress', id, stage, fraction });
}

function cancelledCheck(id: number) {
  return !cancelled.has(id);
}

ctx.onmessage = async (ev: MessageEvent<InMessage>) => {
  const msg = ev.data;
  if (msg.type === 'cancel') {
    cancelled.add(msg.id);
    return;
  }
  try {
    const syStep = 'syStep' in msg ? msg.syStep : undefined;
    if (msg.type === 'analyze') {
      progress(msg.id, 'kinematics', 0.05);
      const link = analyseLinkage(msg.scheme.linkage, { stepDeg: 0.5 });
      if (!cancelledCheck(msg.id)) return;
      progress(msg.id, 'coverage', 0.4);
      const surface = createSurface(msg.scheme.glass);
      const cov = computeCoverage(msg.scheme, surface, link, { syStep: syStep ?? 0.004 });
      if (!cancelledCheck(msg.id)) return;
      progress(msg.id, 'checks', 0.9);
      const checks = [...mechanismChecks(msg.scheme, link), ...coverageChecks(cov)];
      post({
        type: 'result',
        id: msg.id,
        kind: 'analyze',
        payload: { schemeId: msg.scheme.id, linkage: link, coverage: cov, checks },
      });
    } else if (msg.type === 'report') {
      progress(msg.id, 'kinematics', 0.05);
      const link = analyseLinkage(msg.scheme.linkage, { stepDeg: 0.5 });
      progress(msg.id, 'coverage', 0.35);
      const surface = createSurface(msg.scheme.glass);
      const cov = computeCoverage(msg.scheme, surface, link, { syStep: syStep ?? 0.003 });
      progress(msg.id, 'report', 0.85);
      const checks = mechanismChecks(msg.scheme, link);
      const analysis = {
        linkage: link,
        coverage: cov,
        checks,
        surface,
        schemeId: msg.scheme.id,
        computeMs: { linkage: 0, coverage: 0, total: 0 },
        zones: cov.zones,
      };
      const report = buildReport(msg.scheme, analysis, msg.shots);
      post({ type: 'result', id: msg.id, kind: 'report', payload: report });
    } else if (msg.type === 'compare') {
      progress(msg.id, 'base', 0.1);
      const linkB = analyseLinkage(msg.base.linkage, { stepDeg: 0.5 });
      const surfB = createSurface(msg.base.glass);
      const covB = computeCoverage(msg.base, surfB, linkB, { syStep: syStep ?? 0.002, rasterWidth: 360, rasterHeight: 360 });
      progress(msg.id, 'other', 0.5);
      const linkO = analyseLinkage(msg.other.linkage, { stepDeg: 0.5 });
      const surfO = createSurface(msg.other.glass);
      const covO = computeCoverage(msg.other, surfO, linkO, { syStep: syStep ?? 0.002, rasterWidth: 360, rasterHeight: 360 });
      progress(msg.id, 'compare', 0.9);
      const cmp = compareSchemes({ scheme: msg.base, cov: covB }, { scheme: msg.other, cov: covO });
      post({ type: 'result', id: msg.id, kind: 'compare', payload: { compare: cmp, base: covB, other: covO } });
    }
  } catch (err) {
    post({ type: 'error', id: msg.id, message: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) });
  } finally {
    cancelled.delete(msg.id);
  }
};

export {};
