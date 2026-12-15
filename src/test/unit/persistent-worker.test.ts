import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPersistentExecutor, type PersistentExecutor } from '../../server/jobs/realWorkerClient';
import type { ResearchPayload, ResearchResult } from '../../server/jobs/manager';

const cleanup: { executors: PersistentExecutor[]; folders: string[] } = { executors: [], folders: [] };
afterEach(async () => {
  for (const executor of cleanup.executors.splice(0)) await executor.shutdown();
  for (const folder of cleanup.folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function fixtureWorker(): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'stragy-real-worker-'));
  cleanup.folders.push(folder);
  const file = path.join(folder, 'worker.cjs');
  await writeFile(file, `const { parentPort } = require('node:worker_threads');
parentPort.on('message', async (message) => {
  if (!message || message.type === 'warm') return;
  if (message.type !== 'execute') return;
  const { id, payload } = message;
  if (payload.kind === 'scan' && payload.universe === 'BLOCKED') {
    parentPort.postMessage({ type: 'error', id, code: 'SCAN_BUDGET_EXCEEDED', message: 'Choose NSE or NIFTY_50 instead.' });
    return;
  }
  parentPort.postMessage({ type: 'progress', id, stage: 'working' });
  if (payload.kind === 'scan' && payload.universe === 'SLOW') await new Promise(resolve => setTimeout(resolve, 5000));
  parentPort.postMessage({ type: 'result', id, result: { ok: true, kind: payload.kind ?? 'backtest', universe: payload.universe ?? null } });
});
`);
  return file;
}

const payload = { kind: 'scan', strategy: {} as never, universe: 'NIFTY_50', mode: 'real' } as ResearchPayload;

describe('persistent real-data worker executor', () => {
  it('returns worker results and forwards progress without blocking the caller', async () => {
    const executor = createPersistentExecutor({ workerPath: await fixtureWorker(), maxOldGenerationSizeMb: 64 });
    cleanup.executors.push(executor);
    const progress: string[] = [];
    const result = await executor.execute(payload, { signal: new AbortController().signal, progress: stage => progress.push(stage) });
    expect(result).toEqual({ ok: true, kind: 'scan', universe: 'NIFTY_50' });
    expect(progress).toEqual(['working']);
  });

  it('preserves typed worker errors and replaces the worker after a cancellation', async () => {
    const executor = createPersistentExecutor({ workerPath: await fixtureWorker(), maxOldGenerationSizeMb: 64 });
    cleanup.executors.push(executor);
    await expect(executor.execute({ ...payload, universe: 'BLOCKED' } as ResearchPayload, {
      signal: new AbortController().signal, progress: () => undefined,
    })).rejects.toMatchObject({ code: 'SCAN_BUDGET_EXCEEDED', message: 'Choose NSE or NIFTY_50 instead.' });

    const controller = new AbortController();
    const cancelled = executor.execute({ ...payload, universe: 'SLOW' } as ResearchPayload, {
      signal: controller.signal, progress: () => undefined,
    }).catch(error => error);
    controller.abort();
    expect((await cancelled).code).toBe('JOB_CANCELLED');

    const result = await executor.execute(payload, { signal: new AbortController().signal, progress: () => undefined }) as ResearchResult & { ok?: boolean };
    expect(result.ok).toBe(true);
  });
});
