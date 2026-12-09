import { parseBacktestResult } from '../shared/contracts/research';
import type { BacktestResponse, TradeRecord } from '../shared/strategy/types';

const record = (v: unknown): Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {};
const string = (v: unknown) => typeof v === 'string' && v.trim() ? v : null;
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;
const range = (v: unknown) => { const r = record(v); return { start: string(r.start), end: string(r.end), asOf: string(r.asOf) }; };
const approx = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-10);

/** Net return per unit of entry notional, after both cash fees, not a portfolio return. */
export function netTradeReturnPct(t: TradeRecord): number | null {
  const entryNotional = t.entryPrice * t.quantity;
  return entryNotional > 0 ? (t.netPnl / entryNotional) * 100 : null;
}

export function summarizeAccounting(r: BacktestResponse) {
  const realizedNetPnl = r.trades.reduce((total, t) => total + t.netPnl, 0);
  const markedRemainder = r.metrics.netPnl - realizedNetPnl;
  const fills = r.ledger ?? null;
  const openQuantity = fills?.reduce((net, f) => net + (f.side === 'BUY' ? f.quantity : -f.quantity), 0) ?? null;
  return { realizedNetPnl, markedRemainder, openQuantity, fillCount: fills?.length ?? null,
    finalCash: fills ? fills.at(-1)?.cash ?? r.metrics.initialCapital : null };
}

/** Pure, deterministic snapshot of this completed result. Does not read the current draft,
 * a provider, mutable browser state or any runtime config. Unknown metadata is not exported. */
export function makeRunEvidence(input: BacktestResponse) {
  const r = parseBacktestResult(input);
  const { metrics } = r;
  const accounting = summarizeAccounting(r);
  if (!approx(metrics.finalEquity - metrics.initialCapital, metrics.netPnl) ||
      (r.reconciliation && (!approx(r.reconciliation.actualEquity, metrics.finalEquity) || !approx(r.reconciliation.expectedEquity, metrics.finalEquity))) ||
      r.trades.some(t => !approx(t.pnl - t.costs, t.netPnl)) ||
      r.ledger?.some(f => !['BUY', 'SELL'].includes(f.side)) ||
      (accounting.finalCash !== null && accounting.openQuantity !== null && !approx(accounting.finalCash + accounting.openQuantity * r.bars.at(-1)!.close, metrics.finalEquity)) ||
      (r.ledger && !approx(r.ledger.reduce((sum, f) => sum + f.fees, 0), r.costs.totalCharges))) {
    throw new Error('The run accounting does not reconcile. No file was created.');
  }
  const m = record(r.manifest), direct = record(r.provenance);
  const p = Object.keys(direct).length ? direct : record(m.data);
  const { monteCarlo: mc, trainTestSplit: split, sensitivityHeatmap: grid } = r.robustness;
  return {
    format: 'stragy.research-evidence', version: 1, runId: r.backtestId, executedAt: r.executedAt,
    units: { currency: 'INR', quantity: 'instrument units', pnlPercent: 'percent of entry notional', timestamps: 'UTC epoch milliseconds' },
    instrument: { id: r.symbol.id, ticker: r.symbol.ticker, exchange: r.symbol.exchange },
    strategy: r.strategy,
    dataset: { mode: p.mode === 'demo' || p.mode === 'real' ? p.mode : 'unverified', source: string(p.source), checksum: string(p.checksum),
      asOf: string(p.asOf), inputRange: range(p.actualRange), requestedWindow: range(p.requestWindow ?? p.requestedRange),
      evaluated: { start: r.bars[0].date, end: r.bars.at(-1)!.date, count: r.bars.length },
      warmupBars: number(p.warmupBars), warmupPolicy: string(p.warmupPolicy), adjustment: string(p.adjustment), calendar: string(p.calendarVersion) },
    execution: { engineVersion: r.engineVersion ?? string(m.engineVersion), executionPolicy: r.executionPolicy ?? string(m.executionPolicy),
      sourceCommit: string(m.sourceCommit), feeSchedule: string(m.feeSchedule), feeVerified: typeof m.feeVerified === 'boolean' ? m.feeVerified : null },
    metrics, costs: r.costs, accounting, reconciliation: r.reconciliation ?? null,
    diagnostics: { monteCarlo: { status: mc.status ?? null, reason: mc.reason ?? null, method: mc.method ?? null, seed: mc.seed ?? null,
      simulationsCount: mc.simulationsCount, returnIntervals: mc.percentileCurves.p50.length ? mc.percentileCurves.p50.length - 1 : null,
      p10TerminalEquity: mc.p10TerminalEquity, p50TerminalEquity: mc.p50TerminalEquity, p90TerminalEquity: mc.p90TerminalEquity,
      probDrawdownOver15: mc.probDrawdownOver15, probDrawdownOver25: mc.probDrawdownOver25 }, holdout: split, sensitivity: grid },
    fills: r.ledger ?? null, closedTrades: r.trades.map(t => ({ ...t, grossReturnPct: t.pnlPercent, netReturnPctOfEntryNotional: netTradeReturnPct(t) })),
    warnings: [...new Set([...(r.warnings ?? []), ...(Array.isArray(p.warnings) ? p.warnings.filter((w): w is string => typeof w === 'string') : [])])],
    limitations: ['Simulation only; not a forecast.', 'Raw provider bars and indicator arrays are not included. This is a result record, not a replay dataset.',
      'A dataset checksum identifies the reported input snapshot; it is not a signature or independent verification.'],
  };
}

type Evidence = ReturnType<typeof makeRunEvidence>;
type Cell = string | number | null;
function csvCell(v: Cell) {
  if (v === null) return '';
  if (typeof v === 'number') return String(v);
  // Keep untrusted text as text in spreadsheet viewers; negative numeric measurements stay numeric.
  const safe = /^\s*[=+@-]|^[\t\r\n]/.test(v) ? "'" + v : v;
  return '"' + safe.replaceAll('"', '""') + '"';
}

/** An explicit run row keeps provenance available even when no round trips closed. */
export function evidenceCsv(e: Evidence) {
  const context: Cell[] = [e.runId, e.instrument.ticker, e.dataset.mode, e.dataset.source, e.dataset.checksum, e.dataset.evaluated.start, e.dataset.evaluated.end];
  const header = ['row_type','run_id','symbol','data_mode','source','dataset_sha256','evaluation_start','evaluation_end','trade_id','entry_date','exit_date','quantity_units','entry_fill_inr','exit_fill_inr','gross_pnl_inr','cash_fees_inr','net_pnl_inr','gross_return_pct','net_return_pct_of_entry_notional','exit_reason'];
  const rows: Cell[][] = [['run', ...context, ...Array<null>(12).fill(null)], ...e.closedTrades.map(t => [
    'trade', ...context, t.id, t.entryDate, t.exitDate, t.quantity, t.entryPrice, t.exitPrice, t.pnl, t.costs, t.netPnl, t.grossReturnPct, t.netReturnPctOfEntryNotional, t.exitReason,
  ])];
  return [header, ...rows.map(row => row.map(csvCell))].map(row => row.join(',')).join('\r\n') + '\r\n';
}
