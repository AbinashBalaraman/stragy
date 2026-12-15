import { runBacktest } from '../backtest/engine';
import { parseBacktestResult } from '../../shared/contracts/research';
import { sourceCommit } from '../buildInfo';
import type { BacktestPayload } from './manager';

/** Pure backtest payload execution shared by the worker and real-mode fast path. */
export function executeBacktestPayload(payload: BacktestPayload) {
  const result = runBacktest(payload.strategy, payload.bars, payload.options);
  result.provenance = payload.provenance;
  result.manifest = {
    schemaVersion: 2, sourceCommit: sourceCommit(), engineVersion: result.engineVersion,
    executionPolicy: result.executionPolicy, strategy: result.strategy, data: payload.provenance,
    initialCapital: result.metrics.initialCapital, seed: payload.options?.seed ?? 42,
    feeSchedule: payload.options?.feeSchedule?.id ?? 'illustrative-unverified',
    feeVerified: payload.options?.feeSchedule?.verified ?? false,
    assumptions: result.warnings, reconciliation: result.reconciliation,
  };
  return parseBacktestResult(result);
}
