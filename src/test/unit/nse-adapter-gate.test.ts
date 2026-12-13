import {describe,expect,it,vi} from 'vitest';
import {assessNseAdapter as assess,nseAdapterFixture as fixture} from '../../server/data/nseAdapterGate';

function reject(packet:unknown) {
  const r=assess(packet);
  expect(['no-evidence','unverified','blocked']).toContain(r.status);
  expect(r.reasons.length).toBeGreaterThan(0);
  expect(r).toMatchObject({canFetch:false,canPublish:false,syntheticOnly:true});
  return r;
}

describe('NSE CM normalized contract rehearsal, never authorization',()=>{
  it('does not accept an assertion, site, API label, review flag or contract-shaped string as clearance',()=>{
    for (const v of [undefined,null,true,{}, {approved:true}, {contractRef:'public'},{mode:'real',entitled:true}]) {
      reject(v);
    }
    expect(assess({}).status).toBe('no-evidence');
    const valid=fixture();
    expect(assess({...valid,contractRef:'PAID.RETAIL'}).status).toBe('unverified');
    for (const patch of [{canPublish:true},{source:'YAHOO_PUBLIC_CHART'},{audience:'anyone'},
      {mode:'real'},{rights:true},{contractRef:'manual'},{credentials:'none'}]) reject({...valid,...patch});
  });

  it.each(['pilot','index','exchange'] as const)('reports bounded synthetic coverage for %s without granting access',scope=>{
    const network=vi.spyOn(globalThis,'fetch');
    for (const interval of ['1D','1m','5m'] as const) {
      const packet=fixture(scope,interval);
      const result=assess(packet);
      expect(result.status).toBe(scope==='pilot'?'fixture-pilot':'fixture-reconciled');
      expect(result).toMatchObject({canFetch:false,canPublish:false,syntheticOnly:true,reasons:[]});
      const expected=scope==='pilot'?3:scope==='index'?5:7;
      const excluded=scope==='exchange'?1:0;
      expect(result.coverage).toEqual({expected,evaluated:expected-excluded,excluded,missing:0});
      const n=scope==='pilot'?1:2;
      expect(packet.series[0].bars).toHaveLength(interval==='1D'?(n===1?120:321):n*(interval==='1m'?375:75));
      for (const part of [result,result.coverage,result.reasons]) expect(Object.isFrozen(part)).toBe(true);
    }
    expect(network).not.toHaveBeenCalled();
  });

  it('keeps permissions tied to exact contracted use and prevents replay from reviving an expired term',()=>{
    const a=fixture('index','5m');
    for (const key of a.evidence) reject({...a,evidence:a.evidence.filter(k=>k!==key)});
    for (const patch of [
      {evidence:[...a.evidence,'grant']},{evidence:fixture('exchange','5m').evidence},
      {contractRef:fixture('pilot','5m').contractRef},{scope:'exchange'},{interval:'1m'},
      {assessedOn:'2027-01-01'},{assessedOn:a.asOf},{assessedOn:'2026-07-31'},
    ]) reject({...a,...patch});
  });

  it('separates source time, knowledge clock, embargo and exact session date',()=>{
    const a=fixture('pilot','5m');
    for (const patch of [
      {asOf:'2026-08-04'},{asKnownOn:'2026-08-05T18:12:00+05:30'},{timezone:'UTC'},
      {embargoUntil:'2026-08-13T18:00:00+05:30'},{publishedAt:'2026-08-05T15:25:00+05:30'},
    ]) reject({...a,...patch});
    a.calendar[0].open='09:00';
    expect(reject(a).reasons).toContain('SESSION_CALENDAR');
  });

  it('detects an equal-size substitution, a rename and a future membership announcement',()=>{
    const a=fixture('index');
    const [before,after]=a.rosters;
    expect(before.members.map(m=>m.symbolId)).toEqual([1,2,3,4]);
    expect(after.members.map(m=>m.symbolId)).toEqual([1,2,3,5]);
    expect(before.members[0].ticker).not.toBe(after.members[0].ticker);
    expect(before.members[0].isin).toBe(after.members[0].isin);
    const revised={...after,members:[...after.members.slice(0,3),before.members[3]]};
    for (const bad of [revised,{...after,knownAt:'2026-08-11'},{...after,effectiveUntil:a.asOf}]) {
      expect(reject({...a,rosters:[before,bad]}).reasons).toContain('MEMBERSHIP');
    }
    a.series[0].bars[0].ticker=after.members[0].ticker;
    expect(reject(a).reasons).toContain('IDENTITY_OR_SERIES');
  });

  it('reconciles OHLC, quantity, ISIN, date, series and prior close against more than numeric validity',()=>{
    for (const patch of [
      {high:1},{open:Infinity},{close:0},{low:9000},{volume:-1},{volume:1.1},{series:'BE'},
      {previousClose:999},{close:110.75},{date:'2026-08-06'},{isin:'XZTEST000002'},
    ]) {
      const a=fixture();
      Object.assign(a.series[0].bars[0],patch);
      const r=reject(a);
      expect(r.coverage).toEqual({expected:3,evaluated:2,excluded:0,missing:1});
    }
  });

  it('does not conflate source cadence, delayed availability, cumulative volume or unsupported price adjustments',()=>{
    const a=fixture('exchange','5m');
    expect(a.series[0].bars[0]).toMatchObject({start:'09:15',end:'09:20'});
    expect(a.series[0].bars.at(-1)).toMatchObject({start:'15:25',end:'15:30'});
    for (const patch of [
      {volumeBasis:'cumulative'},{interval:'15m'},{source:'15_MIN_DELAYED'},{basis:'adjusted'},
      {actionPolicy:'unknown'},{actions:[{kind:'split',factor:2}]},{actions:[{kind:'dividend',amount:1}]},
    ]) reject({...a,...patch});
    const rows=a.series[0].bars;
    rows[1].volume+=rows[0].volume;
    expect(reject(a).reasons).toContain('SOURCE_RECONCILIATION');
    rows[1]=rows[0];
    expect(reject(a).reasons).toContain('GAP_OR_CADENCE');
  });

  it('keeps missing, excluded, extra and duplicate IDs distinct without silently reducing the denominator',()=>{
    const a=fixture('exchange');
    const omitted=a.series.pop()!;
    expect(reject(a).coverage).toEqual({expected:7,evaluated:5,excluded:1,missing:1});
    reject({...a,exclusions:[...a.exclusions,{symbolId:omitted.symbolId,reason:'fixture-suspension'}]});
    reject({...a,exclusions:[]});
    a.series.push(omitted,a.series[0]);
    expect(reject(a).coverage).toEqual({expected:7,evaluated:5,excluded:1,missing:1});
    a.series.pop();
    a.series.push({...omitted,symbolId:7});
    expect(reject(a).reasons).toContain('UNEXPECTED_SERIES');
    a.series.pop();
    a.series[0].bars.shift();
    expect(reject(a).coverage.missing).toBe(1);
  });
});
