import 'dotenv/config';
import { shareYahooBudget } from './src/server/data/yahooBudget';
import { parseConfig } from './src/server/config';

async function main() {
  const config = parseConfig();
  if (config.DATA_MODE === 'real' && config.MARKET_PROVIDER === 'yahoo') shareYahooBudget();
  process.env.DATA_MODE = config.DATA_MODE;
  process.env.AI_PROVIDER = config.AI_PROVIDER;
  const [{ createApp }, { JobManager }, { ResearchRepository }, scanExecutor, marketSnapshot, backtestExecutor] = await Promise.all([
    import('./src/server/app'), import('./src/server/jobs/manager'), import('./src/server/storage/repository'),
    import('./src/server/jobs/scanExecutor'), import('./src/server/backtest/marketSnapshot'), import('./src/server/jobs/backtestExecutor'),
  ]);
  const repository = await ResearchRepository.open({ filePath: config.STORAGE_MODE === 'local-file' ? config.STORAGE_PATH : undefined, maxRuns: config.MAX_STORED_RUNS });
  // Real Angel daily jobs are bounded and mostly async. Running them in the
  // web process lets the universe and daily-cache memory caches survive across
  // jobs instead of paying worker startup + repeated validation every request.
  const fastRealAngel = config.DATA_MODE === 'real' && config.MARKET_PROVIDER === 'angel';
  const jobs = new JobManager({
    maxQueue: config.MAX_QUEUE, maxMs: config.MAX_JOB_MS, maxRetained: config.MAX_STORED_RUNS,
    ...(fastRealAngel ? {
      executor: async (payload, { progress }) => {
        progress(payload.kind ?? 'backtest');
        if (payload.kind === 'scan') return scanExecutor.executeScanPayload(payload);
        if (payload.kind === 'market') return marketSnapshot.buildMarketSnapshot(payload.universe, payload.asOf, payload.mode);
        return backtestExecutor.executeBacktestPayload(payload);
      },
    } : {}),
  });
  const fixtureLab = process.env.STRAGY_FIXTURE_LAB === '1'
    ? await (await import('./src/server/data/fixtureLab')).prepareFixtureLab(config) : undefined;
  const app = await createApp({ config, fixtureLab, enableVite: config.NODE_ENV === 'development', jobs, repository });
  const server = app.listen(config.PORT, config.HOST, () => console.log(JSON.stringify({ event: 'server_ready', port: config.PORT, host: config.HOST, dataMode: config.DATA_MODE, persistence: config.STORAGE_MODE, liveTrading: false })));
  if (fastRealAngel) {
    // Best-effort startup warm-up: schema, instrument master, official NIFTY 50
    // membership and the 50-symbol daily cache are ready before the first scan.
    // Health is never blocked.
    void (async () => {
      const cache = await import('./src/server/data/dailyCache');
      const bhavcopy = await import('./src/server/data/bhavcopySnapshot');
      if (process.env.DATABASE_URL?.trim()) {
        await cache.ensureDailyCacheSchema().catch(() => undefined);
        await bhavcopy.ensureBhavcopySchema().catch(() => undefined);
      }
      void import('./src/server/data/angelSymbols').then(module => module.warmAngelInstrumentMaster()).catch(() => undefined);
      const universeModule = await import('./src/server/data/observedUniverse');
      const universe = await universeModule.resolveObservedUniverse('NIFTY_50');
      await cache.prefetchDailyCaches('angel', universe.symbols);
      void bhavcopy.loadBhavcopySnapshot().catch(() => undefined);
    })().catch(() => undefined);
  } else if (process.env.DATABASE_URL?.trim()) {
    void import('./src/server/data/dailyCache').then(module => module.ensureDailyCacheSchema()).catch(() => undefined);
  }
  let stopping = false;
  const stop = async () => {
    if (stopping) return; stopping = true;
    const deadline = setTimeout(() => process.exit(1), 5000); deadline.unref();
    await jobs.shutdown();
    server.close(async () => { await repository.close(); clearTimeout(deadline); process.exit(0); });
  };
  process.on('SIGTERM', () => { void stop(); }); process.on('SIGINT', () => { void stop(); });
  server.on('error', () => { console.error('Server could not start. Check host/port/configuration.'); process.exitCode = 1; void jobs.shutdown(); });
}
main().catch(() => { console.error('Startup failed. Check validated configuration, storage, and build artifacts. No provider login was attempted.'); process.exitCode = 1; });
