import {describe, expect, it, vi} from 'vitest';
import {buildGeneratedOfflineIndex, type GeneratedIndexInput} from '../../server/backtest/generatedOfflineIndex';
import {createGeneratedCorrectionStore as create, type GeneratedCorrectionBatch} from '../../server/backtest/generatedCorrectionStore';

const asOf = '2026-09-30';
const target = {asOf, universe:'GENERATED', interval:'1D', window:20} as const;
const dates = [3,4,7,8,9,10,11,14,15,16,17,18,21,22,23,24,25,28,29,30]
  .map(d=>'2026-09-'+String(d).padStart(2,'0'));
const query = {...target,trace:dates.map((_,i)=>i/19)};
function fixture(count=2): GeneratedIndexInput {
  const members = Array.from({length:count},(_,i)=>({symbolId:i+1,ticker:'GEN'+(i+1)}));
  const bars = dates.map((date,i)=>({date,close:100+i}));
  return {
    ...target, mode:'demo', source:'DETERMINISTIC_DEMO_V1',
    memberships:[{knownAt:'2026-09-12',effectiveFrom:asOf,effectiveUntil:'2026-10-01',expected:count,members}],
    // Deliberately share one history across instruments to expose alias bugs.
    series:members.map(m=>({...m,interval:'1D',bars})),
  };
}
function batch(expectedRevision:string,publishedOn='2026-10-03'): GeneratedCorrectionBatch {
  return {
    expectedRevision,publishedOn,expectedChanges:1,
    changes:[{symbolId:1,ticker:'GEN1',date:dates[10],previousClose:110,close:142}],
  };
}

describe('known-on playback for generated close corrections',()=>{
  it('keeps the target fixed while the known-on date changes the ranking at the precise release boundary',()=>{
    const store = create(fixture(),'2026-10-01');
    const old = store.head();
    expect(()=>store.read(asOf)).toThrow('UNAVAILABLE_AT_KNOWLEDGE_DATE');
    expect(()=>store.read('2026-02-29')).toThrow('INVALID_KNOWLEDGE_DATE');
    const next = store.publish(batch(old.revision));
    expect(old.parentRevision).toBeNull();
    expect(next.parentRevision).toBe(old.revision);
    expect(store.read('2026-10-01')).toBe(old);
    expect(store.read('2026-10-02')).toBe(old);
    expect(store.read('2026-10-03')).toBe(next);
    expect(store.read('2026-12-31')).toBe(next);
    expect(store.head()).toBe(next);
    expect(old.search(query).matches[0].symbolId).toBe(1);
    expect(next.search(query)).toMatchObject({
      asOf, interval:'1D', mode:'demo', status:'complete', publishedOn:'2026-10-03',
      parentRevision:old.revision, revision:next.revision, membership:{knownAt:'2026-09-12'},
    });
    expect(next.search(query).matches[0].symbolId).toBe(2);
    expect(()=>next.search({...query,asOf:next.publishedOn})).toThrow('TARGET_MISMATCH');
    expect(()=>next.search({...query,interval:'5m'})).toThrow('UNSUPPORTED_INTERVAL');
  });

  it('refuses partial, extraneous, unrecognized, late-known or premature seed releases',()=>{
    const data = fixture();
    expect(()=>create(data,'2026-09-29')).toThrow('INVALID_PUBLICATION_DATE');
    expect(()=>create(data,'2026-09-31')).toThrow('INVALID_PUBLICATION_DATE');
    expect(()=>create({...data,series:data.series.slice(1)},asOf)).toThrow('INCOMPLETE_PROJECTION');
    const extra = {...data.series[0],symbolId:77,ticker:'OUTSIDE'};
    expect(()=>create({...data,series:[...data.series, extra]},asOf)).toThrow('INCOMPLETE_PROJECTION');
    expect(()=>create({...data,mode:'real'} as unknown as GeneratedIndexInput,asOf)).toThrow('INVALID_INDEX_INPUT');
    data.memberships[0].knownAt='2026-10-01';
    expect(()=>create(data,'2026-10-02')).toThrow('UNAVAILABLE_MEMBERSHIP');
  });

  it('retains no caller alias to seed, updates or the published index',()=>{
    const data = fixture();
    const store = create(data,asOf);
    const old = store.head();
    data.series[0].bars[10].close = 999;
    data.memberships[0].members[0].ticker = 'REPLACED';
    const correction = batch(old.revision);
    const next = store.publish(correction);
    correction.changes[0].close = 777;
    const replay = fixture();
    replay.series[0].bars = replay.series[0].bars.map((bar,i)=>i===10?{...bar,close:142}:bar);
    expect(next.manifest.checksum).toEqual(buildGeneratedOfflineIndex(replay).manifest.checksum);
    for (const value of [store,old,next,next.manifest,next.manifest.coverage.reasons,next.search(query).matches[0]]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
    expect(JSON.stringify(store.head())).not.toContain('bars');
    expect(store.read(asOf).manifest.checksum).toEqual(buildGeneratedOfflineIndex(fixture()).manifest.checksum);
  });

  it.each([
    ['bad symbol',{symbolId:9},'UNKNOWN_INSTRUMENT'],
    ['wrong ticker',{ticker:'GEN9'},'UNKNOWN_INSTRUMENT'],
    ['unknown prior',{previousClose:111},'STALE_CLOSE'],
    ['future close',{date:'2026-10-01'},'OUTSIDE_TARGET'],
    ['prior window',{date:'2026-09-01'},'OUTSIDE_TARGET'],
    ['weekend',{date:'2026-09-06'},'OUTSIDE_TARGET'],
    ['unchanged',{close:110},'UNCHANGED_CLOSE'],
    ['not finite',{close:NaN},'INVALID_CORRECTION'],
    ['zero',{close:0},'INVALID_CORRECTION'],
    ['intraday',{interval:'1m'},'INVALID_CORRECTION'],
    ['provider marker',{mode:'real'},'INVALID_CORRECTION'],
  ] as const)('rolls back the whole batch after a valid first item and %s second item',(_,fault,error)=>{
    const store = create(fixture(),asOf);
    const old = store.head();
    const change = batch(old.revision);
    const second = {...change.changes[0],symbolId:2,ticker:'GEN2', ...fault};
    expect(()=>store.publish({...change,expectedChanges:2,changes:[...change.changes,second]})).toThrow(error);
    expect(store.head()).toBe(old);
    expect(store.read(change.publishedOn)).toBe(old);
    expect(store.publish(change).parentRevision).toBe(old.revision);
  });

  it('rejects incomplete, duplicate and non-monotonic publications without consuming a revision',()=>{
    const store = create(fixture(),asOf);
    const before = store.head();
    const change = batch(before.revision);
    expect(()=>store.publish({...change,expectedChanges:2})).toThrow('PARTIAL_CORRECTION');
    expect(()=>store.publish({...change,expectedChanges:2,changes:[...change.changes,...change.changes]}))
      .toThrow('DUPLICATE_CORRECTION');
    for (const day of ['2026-09-29',asOf]) {
      expect(()=>store.publish({...change,publishedOn:day})).toThrow('NON_MONOTONIC_PUBLICATION');
    }
    expect(store.head()).toBe(before);
    const after = store.publish(change);
    expect(()=>store.publish(change)).toThrow('STALE_REVISION');
    expect(store.head()).toBe(after);
  });

  it('does not publish a syntactically valid correction that makes the candidate flat and coverage incomplete',()=>{
    const data = fixture(1);
    data.series[0].bars.forEach((b,i)=>b.close = i===10 ? 110 : 100);
    const store = create(data,asOf);
    const old = store.head();
    const correction = batch(old.revision);
    correction.changes[0].close = 100;
    expect(()=>store.publish(correction)).toThrow('INCOMPLETE_PROJECTION');
    expect(store.head()).toBe(old);
    correction.changes[0].close = 143;
    expect(store.publish(correction).parentRevision).toBe(old.revision);
  });

  it('distinguishes identical content after A → B → A, and rejects an old writer token',()=>{
    const store = create(fixture(),asOf);
    const old = store.head();
    const b = store.publish(batch(old.revision));
    const reverse = batch(b.revision,'2026-10-05');
    reverse.changes[0].previousClose=142;
    reverse.changes[0].close=110;
    const restored = store.publish(reverse);
    expect(restored.manifest.checksum).toBe(old.manifest.checksum);
    expect(restored.revision).not.toBe(old.revision);
    expect(()=>store.publish(batch(old.revision,'2026-10-06'))).toThrow('STALE_REVISION');
    expect(store.read('2026-10-04')).toBe(b);
    expect(store.head()).toBe(restored);
  });

  it('cannot clobber a publication interleaved during validation',()=>{
    const store = create(fixture(),asOf);
    const old = store.head();
    const losing = batch(old.revision,'2026-10-04');
    const winning = batch(old.revision);
    let ran = false;
    const reentrant = {...losing,get expectedRevision(){
      if (!ran) { ran=true; store.publish(winning); }
      return losing.expectedRevision;
    }};
    expect(()=>store.publish(reentrant)).toThrow('STALE_REVISION');
    expect(store.head().publishedOn).toBe(winning.publishedOn);
    expect(store.head().parentRevision).toBe(old.revision);
  });

  it('caps retained snapshots without evicting historical evidence',()=>{
    const store = create(fixture(1),asOf);
    const first = store.head();
    for (let d=1; d<=31; d++) {
      const update = batch(store.head().revision,'2026-10-'+String(d).padStart(2,'0'));
      update.changes[0].previousClose = 109+d;
      update.changes[0].close = 110+d;
      store.publish(update);
    }
    const last = store.head();
    expect(()=>store.publish(batch(last.revision,'2026-11-01'))).toThrow('SNAPSHOT_LIMIT');
    expect(store.head()).toBe(last);
    expect(store.read(asOf)).toBe(first);
  });

  it('replays the same atomic multi-stock correction in either order at fixture scale',()=>{
    const network = vi.spyOn(globalThis,'fetch');
    const data = fixture(2051);
    const a = create(data,asOf), b = create(data,asOf);
    const change = batch(a.head().revision);
    change.changes.push(
      {symbolId:2051,ticker:'GEN2051',date:asOf,previousClose:119,close:128},
      {symbolId:1,ticker:'GEN1',date:dates[1],previousClose:101,close:104},
    );
    change.expectedChanges = 3;
    const first = a.publish(change);
    const second = b.publish({...change,changes:[...change.changes].reverse()});
    expect(first.revision).toBe(second.revision);
    expect(first.manifest.coverage).toMatchObject({requested:2051,evaluated:2051,unavailable:0});
    expect(first.search(query)).toEqual(second.search(query));
    expect(a.read(asOf).search(query).matches[0].symbolId).toBe(1);
    expect(first.search(query).matches[0].symbolId).toBe(2);
    expect(network).not.toHaveBeenCalled();
  });
});
