import { parentPort, workerData } from 'node:worker_threads';
import { executeScanPayload } from './scanExecutor';
import { executeBacktestPayload } from './backtestExecutor';
import { buildMarketSnapshot } from '../backtest/marketSnapshot';
import { redact } from '../config';
import { closeDailyCache } from '../data/dailyCache';
import type { ResearchPayload } from './manager';
async function main() {
  const payload = workerData as ResearchPayload;
  parentPort?.postMessage({ type: 'progress', stage: payload.kind ?? 'backtest' });
  if (payload.kind === 'scan') {
    try {
      const result = await executeScanPayload(payload);
      parentPort?.postMessage({ type:'result',result });
    } finally {
      await closeDailyCache();
    }
    return;
  }
  if (payload.kind === 'market') {
    const result = await buildMarketSnapshot(payload.universe, payload.asOf, payload.mode);
    parentPort?.postMessage({ type:'result',result }); return;
  }
  parentPort?.postMessage({ type: 'result', result: executeBacktestPayload(payload) });
}
main().catch(error => {
  const typed = error as { code?: string; message?: string };
  parentPort?.postMessage({ type: 'error', code: typed.code ?? 'SIMULATION_FAILED', message: redact(typed.message ?? 'Research simulation failed.').slice(0, 500) });
});
