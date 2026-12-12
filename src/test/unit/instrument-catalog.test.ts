import { describe, expect, it } from 'vitest';
import { instrumentCatalog } from '../../client/useInstruments';

const stock = {id:9, ticker:'RELIANCE', name:'Reliance Industries', sector:'Energy', exchange:'NSE', currentPrice:0, changePercent:0};

describe('instrument catalogue accepted by the workspace', () => {
  it('requires a declared source mode and identifiable, unambiguous instruments', () => {
    const valid = {mode:'real', symbols:[stock]};
    expect(instrumentCatalog.safeParse(valid).success).toBe(true);
    expect(instrumentCatalog.safeParse({...valid, mode:'unknown'}).success).toBe(false);
    for (const symbols of [[], [stock, stock], [{...stock, id:-1}], [{...stock, ticker:' '}]]) {
      expect(instrumentCatalog.safeParse({...valid, symbols}).success).toBe(false);
    }
  });
});
