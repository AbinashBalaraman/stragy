import { stageGeneratedDemoCache } from '../backtest/demoCacheSnapshot';
import { scanStagedGeneratedDemo, scanUniverseAsync } from '../backtest/scanner';
import { JobError, type ScanPayload } from './manager';

/** Scan worker entry used by production and generated fixture integration tests. */
export async function executeScanPayload(payload: ScanPayload) {
  if (!payload.demoCache) return scanUniverseAsync(payload.strategy,payload.universe,{mode:payload.mode,asOf:payload.asOf,
    limit:payload.limit,offset:payload.offset,demoSymbolIds:payload.demoSymbolIds});
  if (payload.mode !== 'demo' || payload.demoSymbolIds || payload.offset ||
      payload.demoCache.scope.universe !== payload.universe || payload.demoCache.scope.asOf !== payload.asOf)
    throw new JobError('INVALID_DEMO_SCOPE','A staged fixture may be scanned only by a matching generated-data job.');
  const snapshot=payload.demoCache.fixture.sqlite
    ? (await import('../data/fixtureLab')).readFixtureSnapshot(payload.demoCache.fixture)
    : stageGeneratedDemoCache(payload.demoCache.fixture);
  return scanStagedGeneratedDemo(payload.strategy,snapshot,payload.demoCache.scope).result;
}
