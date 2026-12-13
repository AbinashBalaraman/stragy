import {describe, expect, it, vi} from 'vitest';
import {
  buildGeneratedOfflineIndex as build,
  type GeneratedIndexInput,
  type GeneratedIndexQuery,
} from '../../server/backtest/generatedOfflineIndex';

const asOf = '2026-09-30';
const target = {asOf, window:20, universe:'FIXTURE_NSE', interval:'1D'} as const;
const sessions = [3,4,7,8,9,10,11,14,15,16,17,18,21,22,23,24,25,28,29,30]
  .map(day => '2026-09-' + String(day).padStart(2,'0'));
const trace = sessions.map((_,i)=>i / 19);
const query: GeneratedIndexQuery = {...target,trace};
function fixture(n=3): GeneratedIndexInput {
  const members = Array.from({length:n},(_,i)=>({symbolId:i+1,ticker:'TEST'+(i+1)}));
  return {
    ...target, source:'DETERMINISTIC_DEMO_V1', mode:'demo',
    memberships:[{knownAt:'2026-09-20',effectiveFrom:asOf,effectiveUntil:'2027-03-31',members,expected:n}],
    series:members.map(m=>({
      ...m, interval:'1D',
      bars:sessions.map((date,i)=>({date,close:100+(m.symbolId===1 ? -i : i)})),
    })),
  };
}

describe('one target-only generated index',()=>{
  it('ranks the exact match before an inverted line; ties break by id, not input order',()=>{
    const network = vi.spyOn(globalThis, 'fetch');
    const data = fixture();
    data.series.reverse();
    const index = build(data);
    const {matches,coverage,status,start,asOf:end} = index.search(query);
    expect({start,end,status}).toEqual({start:sessions[0],end:asOf,status:'complete'});
    expect(coverage).toMatchObject({evaluated:3,requested:3,unavailable:0});
    expect(matches.map(m=>m.symbolId)).toEqual([2,3,1]);
    expect(matches[0].score).toBeCloseTo(100,10);
    expect(matches[2].score).toBeLessThan(30);
    expect(index.search({...query,limit:1}).matches).toEqual(matches.slice(0,1));
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects data tied to unverified provenance and index symbols',()=>{
    const data = fixture();
    for (const patch of [{source:'OBSERVED'},{mode:'real'},{source:undefined},{dataUrl:'no-input'}]) {
      expect(()=>build({...data,...patch})).toThrow('INVALID_INDEX_INPUT');
    }
    data.memberships[0].members[2].ticker='^NSEI';
    expect(()=>build(data)).toThrow('INVALID_INDEX_INPUT');
  });

  it('captures the declared known members for one session, not earlier, later or late-revised rows',()=>{
    const data = fixture();
    const current = data.memberships[0];
    const baseline = build(data);
    const another = {...current,members:[{symbolId:999,ticker:'OTHER'}],expected:1};
    data.memberships.unshift({...another,effectiveFrom:'2025-01-01',effectiveUntil:asOf});
    data.memberships.push({...another,knownAt:'2026-10-01'}, {...another,effectiveFrom:'2026-10-01'});
    data.series.push({...data.series[1],...another.members[0]});
    const index = build(data);
    expect(index.search(query)).toEqual(baseline.search(query));
    expect(index.manifest.membership).toEqual({
      knownAt:current.knownAt,effectiveFrom:current.effectiveFrom,effectiveUntil:current.effectiveUntil,
    });
  });

  it('does not reuse a discontinued membership before its successor was knowable',()=>{
    const data = fixture();
    data.memberships.push({...data.memberships[0],effectiveFrom:'2026-04-01',effectiveUntil:asOf});
    data.memberships[0].knownAt='2026-10-01';
    expect(()=>build(data)).toThrow('UNAVAILABLE_MEMBERSHIP');
    data.memberships[0].knownAt=asOf;
    expect(build(data).manifest.status).toBe('complete');
    data.memberships[1].effectiveUntil='2026-10-01';
    expect(()=>build(data)).toThrow('AMBIGUOUS_MEMBERSHIP');
  });

  it('fails closed on duplicate identifiers or missing declared members',()=>{
    const data = fixture();
    const m = data.memberships[0];
    m.expected++;
    expect(()=>build(data)).toThrow('INVALID_MEMBERSHIP');
    m.expected--;
    m.members[0].symbolId = 2;
    expect(()=>build(data)).toThrow('INVALID_MEMBERSHIP');
    m.members[0].symbolId = 1;
    m.members[0].ticker = 'TEST2';
    expect(()=>build(data)).toThrow('INVALID_MEMBERSHIP');
  });

  it('accounts for each excluded member once, without padding or substituting',()=>{
    const data = fixture(11);
    const rows = data.series;
    rows.pop();
    rows.push({...rows[1]});
    rows[2].ticker='ALIEN';
    rows[3].bars[0].close=Number.NaN;
    rows[4].bars.shift();
    rows[5].bars[4].date=rows[5].bars[3].date;
    rows[6].bars.pop();
    rows[7].bars[19].date='2026-10-01';
    rows[8].bars.forEach(r=>r.close=121.12);
    const mixed = rows.map((r,i)=>i===9?{...r,interval:'5m'}:r);
    const result = build({...data,series:mixed}).search(query);
    expect(result.status).toBe('partial');
    expect(result.coverage).toEqual({
      requested:11,evaluated:1,unavailable:10,
      reasons:{missing:1,duplicate:1,identity:1,interval:1,invalid:1,history:1,gap:1,stale:1,future:1,flat:1},
    });
    expect(result.matches.map(m=>m.symbolId)).toEqual([1]);
  });

  it('does not report a negative match when no eligible input survived',()=>{
    const data = fixture(1);
    data.series = [];
    const result = build(data).search(query);
    expect(result).toMatchObject({status:'unavailable',matches:[],coverage:{evaluated:0,unavailable:1}});
  });

  it('refuses a weekend target, impossible target and mismatched query cutoffs',()=>{
    const data = fixture(1);
    expect(()=>build({...data,asOf:'2026-10-03'})).toThrow('NON_SESSION_TARGET');
    expect(()=>build({...data,asOf:'2026-02-29'})).toThrow('INVALID_INDEX_INPUT');
    const index = build(data);
    for (const change of [{asOf:'2026-09-29'},{window:40},{universe:'OTHER'}]) {
      expect(()=>index.search({...query,...change})).toThrow('TARGET_MISMATCH');
    }
  });

  it.each(['1m','5m','15m','1M','1W','60','intraday'])('never promotes daily data to %s',interval=>{
    const data = fixture(1);
    expect(()=>build({...data,interval})).toThrow('UNSUPPORTED_INTERVAL');
    expect(()=>build(data).search({...query,interval})).toThrow('UNSUPPORTED_INTERVAL');
    const wrong = build({...data,series:[{...data.series[0],interval}]});
    expect(wrong.manifest.coverage.reasons.interval).toBe(1);
    expect(wrong.search(query).matches).toEqual([]);
  });

  it('validates input traces and top-k limits before scoring',()=>{
    const index = build(fixture());
    for (const patch of [{trace:[0,1]}, {trace:[...trace,Infinity]}, {trace:[...trace,-0.01]},
      {trace:Array(129).fill(0)}, {limit:9}, {limit:0}, {limit:2.5}]) {
      expect(()=>index.search({...query,...patch})).toThrow('INVALID_QUERY');
    }
    expect(()=>index.search({...query,trace:Array(30).fill(.25)})).toThrow('FLAT_TRACE');
  });

  it('freezes the snapshot and output; mutations of input cannot change a retained search',()=>{
    const data = fixture();
    const index = build(data);
    const result = index.search(query);
    const original = structuredClone(result);
    data.memberships[0].members[1].ticker='CHANGED';
    data.series[1].bars[0].close=17;
    expect(Object.isFrozen(index)).toBe(true);
    expect(Object.isFrozen(index.manifest.membership)).toBe(true);
    expect(Object.isFrozen(index.manifest.coverage.reasons)).toBe(true);
    expect(Object.isFrozen(result.matches[0])).toBe(true);
    expect(JSON.stringify(index)).not.toContain('TEST1');
    expect(result.matches[0]).not.toHaveProperty('vector');
    expect(index.search(query)).toEqual(original);
  });

  it('reordered inputs are idempotent, a price restatement changes identity even at the same scale',()=>{
    const data = fixture();
    const digest = build(data).manifest.checksum;
    data.memberships[0].members.reverse();
    data.series.reverse();
    expect(build(data).manifest.checksum).toBe(digest);
    data.series[0].bars.forEach(b=>b.close*=2);
    expect(build(data).manifest.checksum).not.toBe(digest);
  });
});
