import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { JobError, type ResearchPayload, type ResearchResult } from './manager';

interface WorkerMessage {
  type?: unknown;
  id?: unknown;
  result?: unknown;
  code?: unknown;
  message?: unknown;
  stage?: unknown;
}

interface PendingJob {
  resolve: (result: ResearchResult) => void;
  reject: (error: Error) => void;
  progress?: (stage: string) => void;
}

export interface PersistentExecutorOptions {
  workerPath?: string;
  maxOldGenerationSizeMb?: number;
}

export interface PersistentExecutor {
  execute: (payload: ResearchPayload, context: { signal: AbortSignal; progress: (stage: string) => void }) => Promise<ResearchResult>;
  warm: () => void;
  shutdown: () => Promise<void>;
}

/**
 * Bridges the job manager to one long-lived real-data worker thread. The web
 * thread only relays messages, so a full NSE parse or scan cannot block health
 * checks or unrelated HTTP requests.
 */
export function createPersistentExecutor(options: PersistentExecutorOptions = {}): PersistentExecutor {
  const workerPath = options.workerPath ?? path.resolve('dist/server/realWorker.cjs');
  const pending = new Map<string, PendingJob>();
  let worker: Worker | undefined;
  let stopping: Promise<void> | undefined;

  function failPending(error: Error): void {
    for (const task of pending.values()) task.reject(error);
    pending.clear();
  }

  function stopWorker(): Promise<void> {
    const current = worker;
    worker = undefined;
    if (!current) return stopping ?? Promise.resolve();
    let done: Promise<void>;
    done = current.terminate()
      .then(() => undefined, () => undefined)
      .finally(() => { if (stopping === done) stopping = undefined; });
    stopping = done;
    return done;
  }

  function spawn(): Worker {
    if (worker) return worker;
    const next = new Worker(workerPath, {
      resourceLimits: { maxOldGenerationSizeMb: options.maxOldGenerationSizeMb ?? 320 },
    });
    next.on('message', (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      const message = raw as WorkerMessage;
      if (typeof message.id !== 'string') return;
      const task = pending.get(message.id);
      if (!task) return;
      if (message.type === 'progress') {
        task.progress?.(String(message.stage ?? '').slice(0, 80));
        return;
      }
      if (message.type !== 'result' && message.type !== 'error') return;
      pending.delete(message.id);
      if (message.type === 'result') task.resolve(message.result as ResearchResult);
      else task.reject(new JobError(
        String(message.code ?? 'SIMULATION_FAILED'),
        String(message.message ?? 'Research job failed.').slice(0, 500),
      ));
    });
    next.on('error', () => {
      if (worker === next) worker = undefined;
      failPending(new JobError('WORKER_CRASHED', 'The computation worker crashed.'));
    });
    next.on('exit', () => {
      if (worker === next) worker = undefined;
      if (pending.size) failPending(new JobError('WORKER_EXITED', 'The computation worker exited before returning a result.'));
    });
    next.unref();
    worker = next;
    return next;
  }

  return {
    warm() {
      try { spawn().postMessage({ type: 'warm' }); }
      catch { /* Warm-up is best-effort; the first job still loads its data. */ }
    },

    async execute(payload, { signal, progress }) {
      if (signal.aborted) throw new JobError('JOB_CANCELLED', 'Work cancelled before execution.');
      if (stopping) await stopping;
      if (signal.aborted) throw new JobError('JOB_CANCELLED', 'Work cancelled before execution.');
      const activeWorker = spawn();
      const id = randomUUID();
      return await new Promise<ResearchResult>((resolve, reject) => {
        const finish = (action: () => void) => {
          signal.removeEventListener('abort', onAbort);
          action();
        };
        const onAbort = () => {
          const task = pending.get(id);
          if (!task) return;
          pending.delete(id);
          task.reject(new JobError('JOB_CANCELLED', 'Work cancelled.'));
          void stopWorker();
        };
        pending.set(id, {
          resolve: result => finish(() => resolve(result)),
          reject: error => finish(() => reject(error)),
          progress,
        });
        signal.addEventListener('abort', onAbort, { once: true });
        try {
          activeWorker.postMessage({ type: 'execute', id, payload });
        } catch {
          pending.delete(id);
          signal.removeEventListener('abort', onAbort);
          reject(new JobError('WORKER_UNAVAILABLE', 'The computation worker could not accept the job.'));
        }
      });
    },

    async shutdown() {
      failPending(new JobError('SHUTTING_DOWN', 'The computation worker is shutting down.'));
      await stopWorker();
      if (stopping) await stopping;
    },
  };
}
