import { useEffect, useState } from 'react';
import { z } from 'zod';
import { SymbolSchema } from '../shared/contracts/research';

export const instrumentCatalog = z.object({
  mode: z.enum(['real', 'demo']),
  symbols: z.array(SymbolSchema).min(1).max(10000).refine(items =>
    items.every(item => item.ticker.trim() && item.name.trim()) &&
    new Set(items.map(item => item.id)).size === items.length),
});

type Catalog = z.infer<typeof instrumentCatalog>;
type State = {status: 'loading' | 'unavailable'} | {status: 'ready'; catalog: Catalog};

/** A catalogue identifies a symbol; only a completed request establishes price coverage. */
export function useInstruments() {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State>({ status: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setState({status: 'unavailable'});
    }, 15000);
    void (async () => {
      try {
        const response = await fetch('/api/symbols', {signal: controller.signal});
        if (!response.ok) throw new Error('Instrument list unavailable');
        const catalog = instrumentCatalog.parse(await response.json());
        if (!controller.signal.aborted) setState({status: 'ready', catalog});
      } catch {
        if (!controller.signal.aborted) setState({status: 'unavailable'});
      } finally {
        window.clearTimeout(timeout);
      }
    })();
    return () => {controller.abort(); window.clearTimeout(timeout);};
  }, [attempt]);

  return {
    status: state.status,
    symbols: state.status === 'ready' ? state.catalog.symbols : [],
    dataMode: state.status === 'ready' ? state.catalog.mode : 'unknown' as const,
    retry: () => {
      if (state.status !== 'unavailable') return;
      setState({status: 'loading'});
      setAttempt(value => value + 1);
    },
  };
}
