import { isMainThread, parentPort } from 'node:worker_threads';
import { buildMarketSnapshot } from '../backtest/marketSnapshot';
import { redact } from '../config';
import { ensureBhavcopySchema, loadBhavcopySnapshot } from '../data/bhavcopySnapshot';
import { ensureDailyCacheSchema, prefetchDailyCaches } from '../data/dailyCache';
import { MarketDataError } from '../data/marketSeries';
import { resolveObservedUniverse } from '../data/observedUniverse';
import { executeBacktestPayload } from './backtestExecutor';
import { JobError, type ResearchPayload } from './manager';
import { executeScanPayload } from './scanExecutor';

/**
 * Persistent real-data executor.
 *
 * Full NSE bhavcopy parsing and scans are CPU-heavy on Render's free instance.
 * Keeping them in a long-lived worker keeps the web event loop and Render's
 * 5-second health check responsive while still reusing module caches across
 * jobs instead of paying a cold snapshot load for every request.
 */
if (!isMainThread && parentPort) {
  const port = parentPort;
  let warming: Promise<void> | undefined;

  const warm = (): Promise<void> => {
    if (!warming) {
      warming = (async () => {
        if (process.env.DATABASE_URL?.trim()) {
          await Promise.all([
            ensureDailyCacheSchema().catch(() => undefined),
            ensureBhavcopySchema().catch(() => undefined),
          ]);
        }
        await Promise.allSettled([
          (async () => {
            void import('../data/angelSymbols').then(module => module.warmAngelInstrumentMaster()).catch(() => undefined);
            const universe = await resolveObservedUniverse('NIFTY_50');
            await prefetchDailyCaches('angel', universe.symbols);
          })(),
          loadBhavcopySnapshot().catch(() => undefined),
        ]);
      })().catch(() => undefined);
    }
    return warming;
  };

  const progress = (id: string, stage: string) => {
    try { port.postMessage({ type: 'progress', id, stage: String(stage).slice(0, 80) }); }
    catch { /* parent process is gone */ }
  };

  port.on('message', (message: unknown) => {
    void (async () => {
      if (!message || typeof message !== 'object') return;
      const command = message as { type?: unknown; id?: unknown; payload?: unknown };
      if (command.type === 'warm') { await warm(); return; }
      if (command.type !== 'execute' || typeof command.id !== 'string' || !command.payload || typeof command.payload !== 'object') return;
      const id = command.id;
      const payload = command.payload as ResearchPayload;
      try {
        progress(id, payload.kind ?? 'backtest');
        let result;
        if (payload.kind === 'scan') result = await executeScanPayload(payload);
        else if (payload.kind === 'market') result = await buildMarketSnapshot(payload.universe, payload.asOf, payload.mode);
        else result = executeBacktestPayload(payload);
        port.postMessage({ type: 'result', id, result });
      } catch (error) {
        const typed = error instanceof JobError || error instanceof MarketDataError ? error : undefined;
        port.postMessage({
          type: 'error',
          id,
          code: typed?.code ?? 'WORKER_FAILED',
          message: typed ? redact(typed.message).slice(0, 500) : 'The computation worker did not complete.',
        });
      }
    })();
  });
}
