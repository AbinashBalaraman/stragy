import 'dotenv/config';
import { shareYahooBudget } from './src/server/data/yahooBudget';
import { parseConfig } from './src/server/config';

async function main() {
  const config = parseConfig();
  if (config.DATA_MODE === 'real' && config.MARKET_PROVIDER === 'yahoo') shareYahooBudget();
  process.env.DATA_MODE = config.DATA_MODE;
  process.env.AI_PROVIDER = config.AI_PROVIDER;
  const [{ createApp }, { JobManager }, { ResearchRepository }] = await Promise.all([
    import('./src/server/app'), import('./src/server/jobs/manager'), import('./src/server/storage/repository'),
  ]);
  const repository = await ResearchRepository.open({ filePath: config.STORAGE_MODE === 'local-file' ? config.STORAGE_PATH : undefined, maxRuns: config.MAX_STORED_RUNS });
  const jobs = new JobManager({ maxQueue: config.MAX_QUEUE, maxMs: config.MAX_JOB_MS, maxRetained: config.MAX_STORED_RUNS });
  const fixtureLab = process.env.STRAGY_FIXTURE_LAB === '1'
    ? await (await import('./src/server/data/fixtureLab')).prepareFixtureLab(config) : undefined;
  const app = await createApp({ config, fixtureLab, enableVite: config.NODE_ENV === 'development', jobs, repository });
  if (process.env.DATABASE_URL?.trim()) {
    // One schema check on the web process; workers skip DDL on every job.
    void import('./src/server/data/dailyCache').then(module => module.ensureDailyCacheSchema()).catch(() => undefined);
  }
  const server = app.listen(config.PORT, config.HOST, () => console.log(JSON.stringify({ event: 'server_ready', port: config.PORT, host: config.HOST, dataMode: config.DATA_MODE, persistence: config.STORAGE_MODE, liveTrading: false })));
  if (config.DATA_MODE === 'real' && config.MARKET_PROVIDER === 'angel') {
    // Best-effort: the first scan should not pay the 40 MB instrument-master
    // download or the official NIFTY 50 membership check. The resolvers
    // deduplicate concurrent loads, so health is not blocked.
    void import('./src/server/data/angelSymbols').then(module => module.warmAngelInstrumentMaster()).catch(() => undefined);
    void import('./src/server/data/observedUniverse').then(module => module.resolveObservedUniverse('NIFTY_50')).catch(() => undefined);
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
