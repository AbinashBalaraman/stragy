import { createHash } from 'node:crypto';
import type { OHLCVBar } from '../../shared/strategy/types';
import { ALL_SYMBOLS, filterSymbolsByUniverse } from '../data/symbols';
import { getMarketSeries, MarketDataError, validateBars, validateDate, type MarketSeries } from '../data/marketSeries';

const SOURCE = 'DETERMINISTIC_DEMO_V1';
const OVERLAY_SOURCE = 'DETERMINISTIC_DEMO_V1_STAGED_OVERLAY';
const MAX_STAGED_SYMBOLS = 96;

const hash = (bars: OHLCVBar[]) => createHash('sha256').update(JSON.stringify(bars)).digest('hex');
const unique = (ids: readonly number[]) => new Set(ids).size === ids.length && ids.every(id => Number.isSafeInteger(id) && id > 0);
const failure = (message: string) => new MarketDataError('INVALID_DEMO_SNAPSHOT', message);

export interface GeneratedDemoCacheSnapshot {
  readonly baseThrough: string;
  readonly overlayThrough?: string;
  readonly size: number;
  read(symbolId: number, options: { asOf?: string; overlay?: boolean }): MarketSeries | undefined;
}

export interface StageGeneratedDemoCacheOptions {
  sqlite?: true;
  baseThrough: string;
  symbolIds: readonly number[];
  overlay?: { generatedSession: string; symbolIds: readonly number[] };
}

/** Fixed built-in smoke fixture; the request does not choose which cache entries exist. */
export function defaultGeneratedCacheFixture(): StageGeneratedDemoCacheOptions {
  const sort = <T extends {id:number}>(symbols:readonly T[]) => [...symbols].sort((a,b)=>a.id-b.id);
  const core=sort(filterSymbolsByUniverse('NIFTY_50')).slice(0,64);
  const nse=sort(filterSymbolsByUniverse('NSE')).slice(0,24);
  const bse=sort(filterSymbolsByUniverse('BSE')).slice(0,8);
  const ids=[...new Set([...core,...nse,...bse].map(symbol=>symbol.id))];
  if(!ids.length)ids.push(ALL_SYMBOLS[0].id);
  return Object.freeze({baseThrough:'2026-09-29',symbolIds:Object.freeze(ids),
    overlay:Object.freeze({generatedSession:'2026-09-30',symbolIds:Object.freeze(ids.slice(0,16))})});
}

function assertDemo(label: string, series: MarketSeries, symbolId: number) {
  if (series.provenance.source !== SOURCE || series.provenance.mode !== 'demo' ||
      series.provenance.symbolId !== symbolId || series.provenance.checksum !== hash(series.bars))
    throw failure('Invalid ' + label + ' generated data evidence.');
}

// Staging is deliberately separate from cache-only reads. This routine creates
// immutable demo fixtures only. It may not operate on an observed cache.
export function stageGeneratedDemoCache(options: StageGeneratedDemoCacheOptions,
  load?:(id:number,cutoff:string)=>MarketSeries): GeneratedDemoCacheSnapshot {
  if (options.sqlite && !load) throw failure('An explicit durable fixture cannot silently use regenerated samples.');
  const { baseThrough, symbolIds, overlay } = options;
  validateDate(baseThrough);
  if (!symbolIds.length || symbolIds.length > MAX_STAGED_SYMBOLS || !unique(symbolIds))
    throw failure('Stage 1–96 distinct generated-data symbol IDs.');
  if (overlay) {
    validateDate(overlay.generatedSession);
    if (overlay.generatedSession <= baseThrough || !overlay.symbolIds.length || !unique(overlay.symbolIds) ||
        overlay.symbolIds.some(id => !symbolIds.includes(id)))
      throw failure('The staged overlay must request a later session for an existing, distinct subset.');
  }
  const baseById = new Map<number, MarketSeries>();
  const overlayById = new Map<number, MarketSeries>();
  for (const id of symbolIds) {
    const base = load ? load(id,baseThrough) : getMarketSeries(id, {mode:'demo',asOf:baseThrough});
    assertDemo('base',base,id);
    baseById.set(id,base);
    if (!overlay?.symbolIds.includes(id)) continue;
    const after = load ? load(id,overlay.generatedSession) : getMarketSeries(id,{mode:'demo',asOf:overlay.generatedSession});
    assertDemo('overlay',after,id);
    if (after.provenance.adjustment !== base.provenance.adjustment ||
        after.provenance.calendarVersion !== base.provenance.calendarVersion ||
        after.provenance.asOf !== overlay.generatedSession ||
        after.bars.length !== base.bars.length+1 ||
        hash(after.bars.slice(0,-1)) !== base.provenance.checksum)
      throw failure('The overlay must append one exact consecutive generated session on the same instrument and adjustment basis.');
    overlayById.set(id,after);
  }

  return Object.freeze({ baseThrough, overlayThrough:overlay?.generatedSession, size:baseById.size,
    read(id:number,{asOf,overlay:withOverlay}:{asOf?:string;overlay?:boolean}):MarketSeries|undefined {
      if (asOf !== undefined) validateDate(asOf);
      const cutoff=asOf ?? (withOverlay ? overlay?.generatedSession : baseThrough);
      if (!cutoff || withOverlay && !overlay || cutoff > (!withOverlay ? baseThrough : overlay!.generatedSession))
        return undefined;
      const needsOverlay = Boolean(withOverlay && cutoff > baseThrough);
      // Missing overlay for this symbol means missing coverage at that session.
      // Do not substitute the old base observation and call it current.
      const data = needsOverlay ? overlayById.get(id) : baseById.get(id);
      if (!data) return undefined;
      const rows=data.bars.filter(bar=>bar.date<=cutoff);
      if (!rows.length) return undefined;
      const bars=validateBars(rows);
      for(const row of bars)Object.freeze(row);
      Object.freeze(bars);
      const warnings=['Generated demo fixture only. It is not an observed market cache, official exchange data, or NSE bhavcopy.'];
      if(needsOverlay)warnings.push('Staged generated append only. No split, bonus, or dividend adjustment inferred.');
      const last=bars.at(-1)!.date;
      const older=last<cutoff;
      if(older)warnings.push('Last generated session is earlier than the requested cutoff; no bar was fabricated for the requested date.');
      Object.freeze(warnings);
      const requestedRange=Object.freeze({end:cutoff}),actualRange=Object.freeze({start:bars[0].date,end:last});
      return Object.freeze({bars,provenance:Object.freeze({
        ...data.provenance, source:needsOverlay?OVERLAY_SOURCE:SOURCE, asOf:last, freshness:older?'stale-demo-cutoff':'fixed-demo',
        checksum:hash(bars), requestedRange, actualRange, warnings,
      })});
    },
  });
}
