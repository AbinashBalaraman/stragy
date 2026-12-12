import { getEnvironmentData, setEnvironmentData } from 'node:worker_threads';

const key = 'stragy.yahoo.requestBudget';
const nextSlot = 0;
const pauseUntil = 1;

function newBudget(): BigInt64Array {
  return new BigInt64Array(new SharedArrayBuffer(2 * BigInt64Array.BYTES_PER_ELEMENT));
}

/** Install once before launching any workers. Each job inherits the same two timestamps.
 * No market data or credentials are shared, and a process restart starts a new budget. */
export function shareYahooBudget(): void {
  if (!getEnvironmentData(key)) setEnvironmentData(key, newBudget());
}

export function yahooBudget(intervalMs: number) {
  const shared = getEnvironmentData(key);
  const state = shared instanceof BigInt64Array ? shared : newBudget();
  return {
    retryAt: () => Number(Atomics.load(state, pauseUntil)),
    pause(until: number) {
      const end = BigInt(until);
      let current = Atomics.load(state, pauseUntil);
      while (current < end) {
        const previous = Atomics.compareExchange(state, pauseUntil, current, end);
        if (previous === current) return;
        current = previous;
      }
    },
    // Claim a slot only when sending. An aborted request does not leave behind
    // a reservation that holds up the next market snapshot.
    delay() {
      const now = BigInt(Date.now());
      const next = Atomics.load(state, nextSlot);
      if (next > now) return Number(next - now);
      const previous = Atomics.compareExchange(state, nextSlot, next, now + BigInt(intervalMs));
      return previous === next ? 0 : Math.max(1, Number(previous - now));
    },
  };
}
