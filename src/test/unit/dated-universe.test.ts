import {describe,expect,it,vi} from 'vitest';
import {
  demoEventUniverse as demo, resolveDatedUniverse as resolve, type DatedUniverseInput,
} from '../../server/backtest/datedUniverse';

const date='2026-08-05';
function fixture():DatedUniverseInput {
  const first={effectiveFrom:'2026-07-01',effectiveUntil:'2026-08-03'};
  const second={effectiveFrom:'2026-08-03',effectiveUntil:'2026-09-01'};
  return {
    mode:'demo',universe:'LAB',interval:'1D',asOf:date,asKnownOn:date,
    releases:[{
      version:1,knownAt:'2026-06-20',
      periods:[{...first,expected:2,symbolIds:[1,2]},{...second,expected:2,symbolIds:[1,3]}],
      identities:[
        {...first,symbolId:1,ticker:'BIRD'}, {...second,symbolId:1,ticker:'BIRD-A'},
        {...first,symbolId:2,ticker:'SEA'}, {...second,symbolId:3,ticker:'BIRD'},
      ],
    }],
  };
}

describe('date-specific simulated roster and stable instrument identity',()=>{
  it('proves exactly which six names were eligible before and after the announced replacement and the late correction',()=>{
    const network=vi.spyOn(globalThis,'fetch');
    const original=['910001:EV01','910002:EV02','910003:EV03','910004:EV04','910005:EV05','910006:EV06'];
    const announced=['910001:EV01','910002:EVNEW','910003:EV03','910004:EV04','910005:EV05','910007:EV02'];
    const corrected=['910001:EV01','910002:EVNEW','910003:EV03','910004:EV04','910007:EV02','910008:EV08'];
    const truth=[
      ['2026-07-28','2026-07-28',1,original],
      ['2026-07-31','2026-07-31',2,original],
      ['2026-07-31','2026-08-12',3,original],
      ['2026-08-03','2026-08-03',2,announced],
      [date,date,2,announced],
      [date,'2026-08-10',2,announced],
      [date,'2026-08-11',2,announced],
      [date,'2026-08-12',3,corrected],
    ] as const;
    for (const [asOf,asKnownOn,version,want] of truth) {
      const result=demo(asOf,asKnownOn);
      expect(result).toMatchObject({
        mode:'demo',source:'GENERATED_ROSTER_V1',universe:'EVENT_DEMO',interval:'1D',asOf,asKnownOn,version,expected:6,
        knownAt:['2025-01-02','2026-07-29','2026-08-12'][version-1],
      });
      expect(result.members.map(m=>m.symbolId+':'+m.ticker)).toEqual(want);
    }
    expect(network).not.toHaveBeenCalled();
  });

  it('does not splice old prices of the renamed name into a replacement bearing the same ticker',()=>{
    const roster=demo(date,'2026-08-12');
    expect(roster.tickerOn(910002,'2026-07-31')).toBe('EV02');
    expect(roster.tickerOn(910002,'2026-08-03')).toBe('EVNEW');
    expect(roster.tickerOn(910007,'2026-07-31')).toBe('EV07');
    expect(roster.tickerOn(910007,'2026-08-03')).toBe('EV02');
    const original=new Map([[910002,101],[910007,225]]);
    const ev02=roster.members.find(m=>m.ticker==='EV02')!;
    expect(original.get(ev02.symbolId)).toBe(225);
    expect(roster.members.some(m=>m.symbolId===910005)).toBe(false);
    expect(roster.tickerOn(910005,date)).toBe('EV05'); // identity ≠ membership
  });

  it('selects by publication first and then effective date, not the other way round',()=>{
    const before=demo('2026-07-31','2026-08-12');
    const after=demo(date,'2026-08-12');
    expect(before.effectiveUntil).toBe(after.effectiveFrom);
    expect(before.releaseChecksum).toBe(after.releaseChecksum);
    expect(before.checksum).not.toBe(after.checksum);
    const repeat=demo(date,'2026-08-12');
    expect(structuredClone(repeat)).toEqual(structuredClone(after));
    expect(JSON.stringify(repeat)).not.toContain('tickerOn');
    expect(demo(date,'2026-08-11').releaseChecksum).not.toBe(after.releaseChecksum);
  });

  it('leaves no caller alias, no ordering dependence and no future publication in an earlier receipt',()=>{
    const data=fixture();
    const index=resolve(data);
    const reordered=data.releases[0];
    reordered.periods.reverse().forEach(p=>p.symbolIds.reverse());
    reordered.identities.reverse();
    expect(resolve(data).checksum).toBe(index.checksum);
    const future={knownAt:'2026-08-10',get periods(){throw new Error('UNPUBLISHED_PAYLOAD_READ');}};
    const result=resolve({...data,releases:[future,...data.releases]});
    expect(result.checksum).toBe(index.checksum);
    expect(JSON.stringify(result)).not.toContain('2026-08-10');
    reordered.identities[0].ticker='REVISED';
    expect(index.tickerOn(3,date)).toBe('BIRD');
    expect(resolve(data).releaseChecksum).not.toBe(index.releaseChecksum);
    for (const value of [index,index.members,index.members[0]]) expect(Object.isFrozen(value)).toBe(true);
  });

  it('never silently falls back through a later release with incomplete or ambiguous coverage',()=>{
    const data=fixture();
    const edition=structuredClone(data.releases[0]);
    edition.knownAt=date;
    edition.version=2;
    edition.periods.pop();
    data.releases.unshift(edition);
    expect(()=>resolve(data)).toThrow('ROSTER_OUTSIDE_COVERAGE');
    edition.version=1;
    expect(()=>resolve(data)).toThrow('AMBIGUOUS_ROSTER_RELEASE');
    edition.version=2;
    edition.knownAt=data.releases[1].knownAt;
    expect(()=>resolve(data)).toThrow('AMBIGUOUS_ROSTER_RELEASE');
    edition.version=3;
    edition.knownAt=date;
    expect(()=>resolve(data)).toThrow('AMBIGUOUS_ROSTER_RELEASE');
  });

  it.each(['2026-08-02','2026-08-04'])('refuses membership and identity overlap or gap at %s',boundary=>{
    const a=fixture(), b=fixture();
    // Keep #2's identity valid across the altered boundary so this isolates period validation.
    a.releases[0].identities[2].effectiveUntil='2026-08-10';
    a.releases[0].periods[0].effectiveUntil=boundary;
    b.releases[0].identities[0].effectiveUntil=boundary;
    expect(()=>resolve(a)).toThrow('ROSTER_GAP_OR_OVERLAP');
    expect(()=>resolve(b)).toThrow('IDENTITY_GAP_OR_OVERLAP');
  });

  it('spots unresolved identities for any portion of the declared period, even beyond the selected weekday',()=>{
    const data=fixture();
    data.releases[0].identities[3].effectiveUntil='2026-08-06';
    expect(()=>resolve(data)).toThrow('MISSING_MEMBER_IDENTITY');
    data.releases[0].identities.pop();
    expect(()=>resolve(data)).toThrow('MISSING_MEMBER_IDENTITY');
  });

  it('denies an active ticker collision with an out-of-roster instrument',()=>{
    const data=fixture();
    data.releases[0].identities.push({
      symbolId:4,ticker:'BIRD',effectiveFrom:'2026-08-04',effectiveUntil:'2026-08-07',
    });
    expect(()=>resolve(data)).toThrow('AMBIGUOUS_TICKER');
  });

  it('rejects duplicate participants even if the nominal member count matches',()=>{
    const data=fixture();
    data.releases[0].periods[1].symbolIds=[1,1];
    expect(()=>resolve(data)).toThrow('INVALID_MEMBER_COUNT');
    data.releases[0].periods[1].symbolIds=[1];
    expect(()=>resolve(data)).toThrow('INVALID_MEMBER_COUNT');
  });

  it('rejects an unavailable or invalid target rather than snapping to another day',()=>{
    const data=fixture();
    expect(()=>resolve({...data,asKnownOn:'2026-08-04'})).toThrow('INVALID_ROSTER_DATE');
    expect(()=>resolve({...data,asOf:'2026-08-01'})).toThrow('INVALID_ROSTER_DATE');
    expect(()=>resolve({...data,asOf:'2026-06-15',asKnownOn:'2026-06-15'})).toThrow('ROSTER_NOT_YET_KNOWN');
    expect(()=>resolve({...data,asOf:'2026-06-15'})).toThrow('ROSTER_OUTSIDE_COVERAGE');
    const selected=resolve(data);
    expect(()=>selected.tickerOn(1,'2026-08-06')).toThrow('INVALID_IDENTITY_DATE');
    expect(()=>selected.tickerOn(1,'2026-02-29')).toThrow('INVALID_IDENTITY_DATE');
    expect(()=>selected.tickerOn(2,date)).toThrow('IDENTITY_UNAVAILABLE');
    expect(()=>selected.tickerOn(3,'2026-07-28')).toThrow('IDENTITY_UNAVAILABLE');
  });

  it('prevents implicit intraday, provider and index data claims',()=>{
    const data=fixture();
    for (const patch of [{interval:'5m'},{interval:'1W'},{mode:'real'},{asOf:'2026-02-29'},{provider:'example'}]) {
      expect(()=>resolve({...data,...patch})).toThrow('INVALID_GENERATED_ROSTER');
    }
    data.releases[0].identities[2].ticker='^NSEI';
    expect(()=>resolve(data)).toThrow('INVALID_ROSTER_RELEASE');
  });
});
